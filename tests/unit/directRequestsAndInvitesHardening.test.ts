import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  mergeAndSortDirectRequests,
  isTraderInvitedToJob,
  hasTraderDeclinedJob,
  isExclusiveDirectJob,
} from "../../src/lib/directRequests";
import {
  executeInviteTraderToJobCommand,
  executeDeclineJobInviteCommand,
  executeOpenDirectJobToPublicCommand,
} from "../../src/server/stage1Commands";
import { executeCreateJobCommand } from "../../src/server/createJobCommand";
import { executeQuoteCommand } from "../../src/server/quoteCommands";
import { assertCanAccessJob } from "../../src/server/authorization";

function createInMemoryDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, JSON.parse(JSON.stringify(v)));
  }

  let autoCounter = 1;

  const makeDocRef = (docPath: string): any => ({
    path: docPath,
    id: docPath.split("/").pop()!,
    get: async () => {
      const data = store.get(docPath);
      return {
        exists: data !== undefined,
        id: docPath.split("/").pop()!,
        data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
      };
    },
    set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
      const existing = opts?.merge ? store.get(docPath) || {} : {};
      store.set(docPath, JSON.parse(JSON.stringify({ ...existing, ...data })));
    },
    update: async (data: Record<string, any>) => {
      const existing = store.get(docPath) || {};
      store.set(docPath, JSON.parse(JSON.stringify({ ...existing, ...data })));
    },
    delete: async () => {
      store.delete(docPath);
    },
    collection: (sub: string) => makeCollectionRef(`${docPath}/${sub}`),
  });

  const makeCollectionRef = (colPath: string): any => {
    const filters: Array<{ field: string; op: string; value: any }> = [];
    const buildQuery = (currentFilters: typeof filters): any => ({
      doc: (id?: string) => makeDocRef(`${colPath}/${id || `auto_${autoCounter++}`}`),
      add: async (data: Record<string, any>) => {
        const id = `auto_${autoCounter++}`;
        const ref = makeDocRef(`${colPath}/${id}`);
        await ref.set(data);
        return ref;
      },
      where: (field: string, op: string, value: any) =>
        buildQuery([...currentFilters, { field, op, value }]),
      limit: () => buildQuery(currentFilters),
      get: async () => {
        const prefix = `${colPath}/`;
        const docs: any[] = [];
        for (const [k, v] of store.entries()) {
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          if (rest.includes("/")) continue;
          let match = true;
          for (const f of currentFilters) {
            const val = v[f.field];
            if (f.op === "==" && val !== f.value) match = false;
            if (f.op === "in" && (!Array.isArray(f.value) || !f.value.includes(val))) match = false;
          }
          if (match) {
            docs.push({
              id: rest,
              ref: makeDocRef(k),
              data: () => JSON.parse(JSON.stringify(v)),
            });
          }
        }
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    });
    return buildQuery(filters);
  };

  return {
    store,
    collection: (colPath: string) => makeCollectionRef(colPath),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (refOrQuery: any) => refOrQuery.get(),
        set: (ref: any, data: any, opts?: any) => {
          const existing = opts?.merge ? store.get(ref.path) || {} : {};
          store.set(ref.path, JSON.parse(JSON.stringify({ ...existing, ...data })));
        },
        update: (ref: any, data: any) => {
          const existing = store.get(ref.path) || {};
          store.set(ref.path, JSON.parse(JSON.stringify({ ...existing, ...data })));
        },
        delete: (ref: any) => {
          store.delete(ref.path);
        },
      };
      return fn(tx);
    },
  };
}

describe("Phase A6 — Incoming Direct Requests & 1-on-1 Invites Hardening", () => {
  it("1. merges targetTradespersonId + invitedTraderIds, excludes declined/closed/self jobs, and sorts pending before quoted", () => {
    const merged = mergeAndSortDirectRequests({
      traderUid: "trader_2",
      targetJobs: [
        {
          id: "job_quoted",
          title: "Quoted Direct Job",
          status: "quoted",
          homeownerId: "home_1",
          targetTradespersonId: "trader_2",
          createdAt: "2026-11-30T10:00:00.000Z",
        },
        {
          id: "job_declined",
          title: "Declined Direct Job",
          status: "open",
          homeownerId: "home_1",
          targetTradespersonId: "trader_2",
          declinedTraderIds: ["trader_2"],
          createdAt: "2026-11-30T11:00:00.000Z",
        },
      ],
      invitedJobs: [
        {
          id: "job_secondary_invite",
          title: "Secondary Invited Job",
          status: "open",
          homeownerId: "home_2",
          targetTradespersonId: "trader_1",
          invitedTraderIds: ["trader_1", "trader_2"],
          createdAt: "2026-11-30T09:00:00.000Z",
        },
        {
          id: "job_quoted",
          title: "Quoted Direct Job",
          status: "quoted",
          homeownerId: "home_1",
          targetTradespersonId: "trader_2",
          invitedTraderIds: ["trader_2"],
          createdAt: "2026-11-30T10:00:00.000Z",
        },
        {
          id: "job_closed",
          title: "Already Accepted",
          status: "accepted",
          homeownerId: "home_2",
          invitedTraderIds: ["trader_2"],
          createdAt: "2026-11-30T12:00:00.000Z",
        },
        {
          id: "job_self",
          title: "Self Posted",
          status: "open",
          homeownerId: "trader_2",
          invitedTraderIds: ["trader_2"],
          createdAt: "2026-11-30T12:00:00.000Z",
        },
      ],
      activeQuotes: [
        { id: "q1", jobId: "job_quoted", amount: 340, status: "pending" },
      ],
    });

    expect(merged.map((m) => m.job.id)).toEqual(["job_secondary_invite", "job_quoted"]);
    expect(merged[0].hasQuoted).toBe(false);
    expect(merged[1].hasQuoted).toBe(true);
    expect(merged[1].myQuoteAmount).toBe(340);
    expect(isTraderInvitedToJob(merged[0].job, "trader_2")).toBe(true);
    expect(hasTraderDeclinedJob({ declinedTraderIds: ["trader_2"] }, "trader_2")).toBe(true);
    expect(isExclusiveDirectJob(merged[0].job)).toBe(true);
  });

  it("2. executeCreateJobCommand stamps invitedTraderIds on direct requests and blocks self-targeting", async () => {
    const db = createInMemoryDb({
      "users/home_1": { uid: "home_1", role: "homeowner", name: "Alice" },
      "users/trader_1": { uid: "trader_1", role: "tradesperson", businessName: "Ace Plumbers" },
    });

    const created = await executeCreateJobCommand({
      db: db as any,
      identity: {
        uid: "home_1",
        accountType: "consumer",
        capabilities: ["homeowner"],
        roles: ["homeowner"],
      } as any,
      rawPayload: {
        title: "Fix kitchen radiator valve",
        description: "Leaking TRV valve in the kitchen needs replacement this week.",
        category: "Plumbing & Heating",
        postcode: "SW1A 1AA",
        urgency: "standard",
        targetTradespersonId: "trader_1",
        targetTradespersonName: "Ace Plumbers",
        isDirectQuote: true,
      },
      idempotencyKey: "direct_create_key_001",
    });

    expect(created.job.targetTradespersonId).toBe("trader_1");
    expect(created.job.invitedTraderIds).toEqual(["trader_1"]);
    expect(created.job.isDirectQuote).toBe(true);
    // Private direct request must NOT be projected to public_job_cards
    expect(db.store.has(`public_job_cards/${created.jobId}`)).toBe(false);

    // Self-targeting must be rejected
    await expect(
      executeCreateJobCommand({
        db: db as any,
        identity: {
          uid: "trader_1",
          accountType: "service_provider",
          capabilities: ["tradesperson", "homeowner"],
          roles: ["tradesperson", "homeowner"],
        } as any,
        rawPayload: {
          title: "Self direct quote test",
          description: "Testing that a trader cannot directly request themselves.",
          category: "Plumbing & Heating",
          postcode: "SW1A 1AA",
          urgency: "standard",
          targetTradespersonId: "trader_1",
        },
        idempotencyKey: "direct_create_self_002",
      })
    ).rejects.toThrow(/cannot send a direct quote request to yourself/i);
  });

  it("3. executeInviteTraderToJobCommand preserves multi-invites and blocks unavailable/disabled/declined traders", async () => {
    const db = createInMemoryDb({
      "jobs/job_1": {
        id: "job_1",
        homeownerId: "home_1",
        status: "open",
        urgency: "standard",
        targetTradespersonId: "trader_1",
        targetTradespersonName: "Primary Pro",
      },
      "users/trader_2": { uid: "trader_2", businessName: "Second Pro Ltd", acceptingNewWork: true },
      "users/trader_paused": { uid: "trader_paused", businessName: "Paused Pro", acceptingNewWork: false },
      "users/trader_disabled": { uid: "trader_disabled", businessName: "Banned Pro", isDisabled: true },
    });

    const invite2 = await executeInviteTraderToJobCommand({
      db,
      identity: { uid: "home_1", accountType: "consumer" } as any,
      jobId: "job_1",
      traderId: "trader_2",
    });

    expect(invite2.success).toBe(true);
    expect(invite2.invitedTraderIds).toEqual(["trader_1", "trader_2"]);
    expect(invite2.targetTradespersonId).toBe("trader_1");

    await expect(
      executeInviteTraderToJobCommand({
        db,
        identity: { uid: "home_1", accountType: "consumer" } as any,
        jobId: "job_1",
        traderId: "trader_paused",
      })
    ).rejects.toThrow(/not accepting new work/i);

    await expect(
      executeInviteTraderToJobCommand({
        db,
        identity: { uid: "home_1", accountType: "consumer" } as any,
        jobId: "job_1",
        traderId: "trader_disabled",
      })
    ).rejects.toThrow(/currently unavailable/i);
  });

  it("4. executeQuoteCommand allows secondary invitedTraderIds to quote, blocks uninvited traders, and blocks declined traders", async () => {
    const db = createInMemoryDb({
      "jobs/job_multi": {
        id: "job_multi",
        homeownerId: "home_1",
        status: "open",
        title: "Bathroom Re-tiling",
        category: "Tiling",
        targetTradespersonId: "trader_1",
        invitedTraderIds: ["trader_1", "trader_2", "trader_declined"],
        declinedTraderIds: ["trader_declined"],
        quoteCount: 5, // Even at 5 quotes, explicitly invited trader_2 is exempt
      },
      "users/trader_2": { uid: "trader_2", role: "tradesperson", name: "Trader Two", verified: true },
      "users/trader_stranger": { uid: "trader_stranger", role: "tradesperson", name: "Stranger" },
      "users/trader_declined": { uid: "trader_declined", role: "tradesperson", name: "Declined Trader" },
    });

    // Secondary invited trader_2 succeeds!
    const quoteRes = await executeQuoteCommand({
      db,
      identity: { uid: "trader_2", accountType: "service_provider", capabilities: ["tradesperson"] } as any,
      command: {
        type: "CreateQuote",
        payload: {
          jobId: "job_multi",
          amount: 450,
          message: "Happy to complete your bathroom tiling next week.",
          paymentPreference: "fixed_price",
          quoteScope: "full_project",
        },
      },
      idempotencyKey: "quote_secondary_invite_001",
    });
    expect(quoteRes.success).toBe(true);

    // Uninvited stranger is blocked
    await expect(
      executeQuoteCommand({
        db,
        identity: { uid: "trader_stranger", accountType: "service_provider", capabilities: ["tradesperson"] } as any,
        command: {
          type: "CreateQuote",
          payload: {
            jobId: "job_multi",
            amount: 400,
            message: "Trying to intercept private direct request.",
          },
        },
        idempotencyKey: "quote_stranger_002",
      })
    ).rejects.toThrow(/exclusively to another tradesperson/i);

    // Declined trader is blocked
    await expect(
      executeQuoteCommand({
        db,
        identity: { uid: "trader_declined", accountType: "service_provider", capabilities: ["tradesperson"] } as any,
        command: {
          type: "CreateQuote",
          payload: {
            jobId: "job_multi",
            amount: 420,
            message: "Changed my mind after declining.",
          },
        },
        idempotencyKey: "quote_declined_003",
      })
    ).rejects.toThrow(/previously declined/i);
  });

  it("5. executeDeclineJobInviteCommand records decline idempotently, notifies homeowner, blocks re-invite and uninvited callers", async () => {
    const db = createInMemoryDb({
      "jobs/job_dec": {
        id: "job_dec",
        homeownerId: "home_1",
        title: "Boiler Service",
        status: "open",
        targetTradespersonId: "trader_1",
        invitedTraderIds: ["trader_1", "trader_2"],
      },
      "users/trader_2": { uid: "trader_2", businessName: "North London Gas", acceptingNewWork: true },
      "users/stranger": { uid: "stranger", businessName: "Random Co" },
    });

    // Uninvited caller blocked
    await expect(
      executeDeclineJobInviteCommand({
        db,
        identity: { uid: "stranger", accountType: "service_provider" } as any,
        jobId: "job_dec",
        reason: "fully_booked",
      })
    ).rejects.toThrow(/not invited/i);

    // Invited secondary trader declines
    const res1 = await executeDeclineJobInviteCommand({
      db,
      identity: { uid: "trader_2", accountType: "service_provider" } as any,
      jobId: "job_dec",
      reason: "fully_booked",
      note: "Booked solid for 2 weeks.",
    });
    expect(res1.success).toBe(true);
    expect(res1.alreadyDeclined).toBe(false);
    expect(res1.declinedTraderIds).toContain("trader_2");

    const updatedJob = db.store.get("jobs/job_dec");
    expect(updatedJob?.declinedInvites?.trader_2?.reason).toBe("fully_booked");
    expect(updatedJob?.declinedInvites?.trader_2?.note).toBe("Booked solid for 2 weeks.");

    // Homeowner notification written
    const notifications = Array.from(db.store.entries()).filter(([k]) => k.startsWith("notifications/"));
    expect(notifications.length).toBe(1);
    expect(notifications[0][1].userId).toBe("home_1");
    expect(notifications[0][1].jobId).toBe("job_dec");

    // Idempotent repeat decline
    const res2 = await executeDeclineJobInviteCommand({
      db,
      identity: { uid: "trader_2", accountType: "service_provider" } as any,
      jobId: "job_dec",
      reason: "fully_booked",
    });
    expect(res2.alreadyDeclined).toBe(true);

    // Homeowner cannot spam re-invite to a trader who declined
    await expect(
      executeInviteTraderToJobCommand({
        db,
        identity: { uid: "home_1", accountType: "consumer" } as any,
        jobId: "job_dec",
        traderId: "trader_2",
      })
    ).rejects.toThrow(/previously declined/i);
  });

  it("6. executeOpenDirectJobToPublicCommand converts declined direct job to public and creates public_job_cards projection", async () => {
    const db = createInMemoryDb({
      "jobs/job_pub": {
        id: "job_pub",
        homeownerId: "home_1",
        title: "Repair Garden Fence",
        description: "3 panels blown down",
        category: "Fencing",
        postcode: "SW1A 1AA",
        status: "open",
        targetTradespersonId: "trader_1",
        targetTradespersonName: "Fence Pro",
        isDirectQuote: true,
        isDirectJob: true,
        visibility: "direct",
        declinedTraderIds: ["trader_1"],
      },
    });

    // Non-owner blocked
    await expect(
      executeOpenDirectJobToPublicCommand({
        db,
        identity: { uid: "trader_1", accountType: "service_provider" } as any,
        jobId: "job_pub",
      })
    ).rejects.toThrow(/only the job owner/i);

    const opened = await executeOpenDirectJobToPublicCommand({
      db,
      identity: { uid: "home_1", accountType: "consumer" } as any,
      jobId: "job_pub",
    });
    expect(opened.success).toBe(true);
    expect(opened.visibility).toBe("public");

    const updated = db.store.get("jobs/job_pub");
    expect(updated?.targetTradespersonId).toBeNull();
    expect(updated?.isDirectQuote).toBe(false);
    expect(updated?.visibility).toBe("public");
    expect(db.store.has("public_job_cards/job_pub")).toBe(true);
    expect(db.store.get("public_job_cards/job_pub")?.targetTradespersonId).toBeUndefined();
  });

  it("7. assertCanAccessJob protects open private direct jobs from uninvited third parties while allowing invitedTraderIds", () => {
    const privateDirectJob = {
      id: "job_priv",
      homeownerId: "home_1",
      status: "open",
      isDirectQuote: true,
      targetTradespersonId: "trader_1",
      invitedTraderIds: ["trader_1", "trader_2"],
    };

    expect(() => assertCanAccessJob({ uid: "home_1" } as any, privateDirectJob)).not.toThrow();
    expect(() => assertCanAccessJob({ uid: "trader_1" } as any, privateDirectJob)).not.toThrow();
    expect(() => assertCanAccessJob({ uid: "trader_2" } as any, privateDirectJob)).not.toThrow();
    expect(() => assertCanAccessJob({ uid: "uninvited_trader" } as any, privateDirectJob)).toThrow(
      /do not have permission/i
    );

    const publicOpenJob = {
      id: "job_open_pub",
      homeownerId: "home_1",
      status: "open",
    };
    expect(() => assertCanAccessJob({ uid: "any_trader" } as any, publicOpenJob)).not.toThrow();
  });

  it("8. firestore.rules, PostJobWizard.tsx, and PublicProfile.tsx enforce Phase A6 security & UX invariants", () => {
    const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf-8");
    expect(rules).toContain("function isJobAssignedTradesperson(jobData)");
    expect(rules).toContain("function isJobInvitedTradesperson(jobData)");
    expect(rules).toContain("request.auth.uid in jobData.get('invitedTraderIds', [])");
    expect(rules).toContain("'invitedTraderIds', 'declinedTraderIds', 'declinedInvites'");
    expect(rules).toContain("isJobAssignedTradesperson(resource.data) &&");

    const wizard = fs.readFileSync(path.resolve("src/components/PostJobWizard.tsx"), "utf-8");
    expect(wizard).toContain("{ jobId: currentJobId }");

    const pubProfile = fs.readFileSync(path.resolve("src/components/PublicProfile.tsx"), "utf-8");
    const inviteApiIdx = pubProfile.indexOf("/api/jobs/${encodeURIComponent(job.id)}/invite-trader");
    const convCreateIdx = pubProfile.indexOf("collection(db, \"conversations\")", inviteApiIdx > -1 ? inviteApiIdx : 0);
    expect(inviteApiIdx).toBeGreaterThan(-1);
    expect(convCreateIdx).toBeGreaterThan(inviteApiIdx);
    expect(pubProfile).toContain("[id]: 1,");
  });
});
