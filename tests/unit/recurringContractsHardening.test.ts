import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  computeNextCycleAnchors,
  computeRecurringCycleDueDate,
  formatRecurringFrequencyLabel,
  formatRecurringStatusLabel,
  getAllowedRecurringActions,
  getDisplayNextVisitDate,
  getRecurringFrequencyDays,
  getRecurringScheduleRoleForUser,
  isOpenRecurringStatus,
  isRecurringScheduleDue,
  normalizeRecurringFrequency,
  parseRecurringDateSafe,
  resolveRecurringCounterpartyId,
  sortRecurringSchedules,
} from "../../src/lib/recurringContractsHelpers";
import {
  proposeRecurringScheduleCommand,
  updateRecurringScheduleStatusCommand,
} from "../../src/server/recurringContractsEngine";
import { executeGenerateRecurringJobCommand } from "../../src/server/stage1Commands";

function createMockDb(initialDocs: Record<string, any> = {}) {
  const store = new Map<string, any>();
  for (const [k, v] of Object.entries(initialDocs)) {
    store.set(k, JSON.parse(JSON.stringify(v)));
  }

  let autoCounter = 1;

  const makeDocRef = (docPath: string): any => ({
    id: docPath.split("/").pop()!,
    path: docPath,
    async get() {
      const data = store.get(docPath);
      return {
        id: docPath.split("/").pop()!,
        exists: data !== undefined,
        data: () => (data !== undefined ? JSON.parse(JSON.stringify(data)) : undefined),
      };
    },
    collection(subName: string) {
      return makeCollectionRef(`${docPath}/${subName}`);
    },
  });

  const makeCollectionRef = (colPath: string): any => ({
    doc(id?: string) {
      const docId = id || `auto_${autoCounter++}`;
      return makeDocRef(`${colPath}/${docId}`);
    },
    where(field: string, op: string, value: any) {
      return {
        async get() {
          const docs: any[] = [];
          for (const [key, data] of store.entries()) {
            const parts = key.split("/");
            if (parts.slice(0, -1).join("/") !== colPath) continue;
            if (op === "==" && data?.[field] === value) {
              docs.push({
                id: parts[parts.length - 1],
                exists: true,
                data: () => JSON.parse(JSON.stringify(data)),
              });
            }
          }
          return { docs, empty: docs.length === 0 };
        },
      };
    },
  });

  const db: any = {
    store,
    collection(name: string) {
      return makeCollectionRef(name);
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const stagedWrites: Array<() => void> = [];
      let writeSeen = false;

      const tx = {
        async get(ref: any) {
          if (writeSeen) {
            throw new Error("Firestore transactions require all reads to be executed before all writes.");
          }
          return ref.get();
        },
        set(ref: any, data: any, options?: { merge?: boolean }) {
          writeSeen = true;
          stagedWrites.push(() => {
            if (options?.merge && store.has(ref.path)) {
              store.set(ref.path, { ...store.get(ref.path), ...JSON.parse(JSON.stringify(data)) });
            } else {
              store.set(ref.path, JSON.parse(JSON.stringify(data)));
            }
          });
        },
        update(ref: any, data: any) {
          writeSeen = true;
          stagedWrites.push(() => {
            const existing = store.get(ref.path);
            if (!existing) throw new Error(`Cannot update missing document: ${ref.path}`);
            store.set(ref.path, { ...existing, ...JSON.parse(JSON.stringify(data)) });
          });
        },
        delete(ref: any) {
          writeSeen = true;
          stagedWrites.push(() => {
            store.delete(ref.path);
          });
        },
      };

      const result = await fn(tx);
      for (const apply of stagedWrites) apply();
      return result;
    },
  };

  return db;
}

describe("Phase B10 — Recurring Service Contracts Hardening", () => {
  describe("1. Pure Helpers (Dates, Zero-Drift Cadence, Dual-Role Counterparty, Actions, Sorting)", () => {
    it("parses Firestore Timestamps, serialized seconds, Date instances, and ISO strings safely", () => {
      const iso = "2026-12-10T09:00:00.000Z";
      expect(parseRecurringDateSafe(iso)?.toISOString()).toBe(iso);
      expect(parseRecurringDateSafe(new Date(iso))?.toISOString()).toBe(iso);
      expect(parseRecurringDateSafe({ toDate: () => new Date(iso) })?.toISOString()).toBe(iso);
      expect(parseRecurringDateSafe({ seconds: Math.floor(Date.parse(iso) / 1000) })?.toISOString()).toBe(iso);
      expect(parseRecurringDateSafe({ _seconds: Math.floor(Date.parse(iso) / 1000) })?.toISOString()).toBe(iso);
      expect(parseRecurringDateSafe("not-a-date")).toBeNull();
      expect(parseRecurringDateSafe(null)).toBeNull();
    });

    it("normalizes and maps all supported cadences including quarterly", () => {
      expect(normalizeRecurringFrequency("WEEKLY")).toBe("weekly");
      expect(normalizeRecurringFrequency("fortnightly")).toBe("fortnightly");
      expect(normalizeRecurringFrequency("monthly")).toBe("monthly");
      expect(normalizeRecurringFrequency("quarterly")).toBe("quarterly");
      expect(normalizeRecurringFrequency("daily")).toBeNull();

      expect(getRecurringFrequencyDays("weekly")).toBe(7);
      expect(getRecurringFrequencyDays("fortnightly")).toBe(14);
      expect(getRecurringFrequencyDays("monthly")).toBe(30);
      expect(getRecurringFrequencyDays("quarterly")).toBe(90);

      expect(formatRecurringFrequencyLabel("quarterly")).toBe("Quarterly");
      expect(formatRecurringStatusLabel("pending_approval")).toBe("Pending Approval");
    });

    it("detects due ISO-timestamped schedules accurately and prevents early-generation schedule drift", () => {
      const now = new Date("2026-12-15T12:00:00.000Z");
      // Last generated 5 days ago on weekly schedule -> next due in 2 days (within 3-day lead window)
      const schedule = {
        status: "active",
        frequency: "weekly",
        lastJobGeneratedAt: "2026-12-10T12:00:00.000Z",
      };
      const dueCheck = isRecurringScheduleDue(schedule, now, 3);
      expect(dueCheck.due).toBe(true);
      expect(dueCheck.dateStamp).toBe("2026-12-17");

      // Zero-drift anchor: generating 2 days early anchors to 2026-12-17 so following visit is 2026-12-24 (not 2026-12-22!)
      const { anchorDate, followingVisitDate } = computeNextCycleAnchors(
        dueCheck.nextJobDate,
        "weekly",
        now
      );
      expect(anchorDate.toISOString().slice(0, 10)).toBe("2026-12-17");
      expect(followingVisitDate.toISOString().slice(0, 10)).toBe("2026-12-24");

      // Overdue schedule resets anchor to now (prevents historical spin-loop)
      const overdueDue = computeRecurringCycleDueDate(
        { frequency: "weekly", lastJobGeneratedAt: "2026-11-01T12:00:00.000Z" },
        now
      );
      const overdueAnchors = computeNextCycleAnchors(overdueDue, "weekly", now);
      expect(overdueAnchors.anchorDate.toISOString()).toBe(now.toISOString());
      expect(overdueAnchors.followingVisitDate.toISOString().slice(0, 10)).toBe("2026-12-22");
    });

    it("resolves counterparties accurately for dual-role tradespeople acting as homeowners", () => {
      const schedule = {
        homeownerId: "trader_acting_as_homeowner",
        tradespersonId: "hired_gardener",
        participants: ["trader_acting_as_homeowner", "hired_gardener"],
      };
      expect(getRecurringScheduleRoleForUser(schedule, "trader_acting_as_homeowner")).toBe("homeowner");
      expect(resolveRecurringCounterpartyId(schedule, "trader_acting_as_homeowner")).toBe("hired_gardener");
      expect(getRecurringScheduleRoleForUser(schedule, "hired_gardener")).toBe("tradesperson");
      expect(resolveRecurringCounterpartyId(schedule, "hired_gardener")).toBe("trader_acting_as_homeowner");
      expect(resolveRecurringCounterpartyId(schedule, "stranger")).toBeNull();
    });

    it("computes allowed actions per lifecycle status and proposer role, and sorts actionable items first", () => {
      const pendingFromTrader = {
        id: "s1",
        status: "pending_approval",
        homeownerId: "home_1",
        tradespersonId: "trader_1",
        proposedBy: "trader_1",
      };
      expect(getAllowedRecurringActions(pendingFromTrader, "trader_1")).toEqual(["withdraw"]);
      expect(getAllowedRecurringActions(pendingFromTrader, "home_1")).toEqual(["accept", "decline"]);
      expect(getAllowedRecurringActions({ ...pendingFromTrader, status: "active" }, "trader_1")).toEqual(["pause", "cancel"]);
      expect(getAllowedRecurringActions({ ...pendingFromTrader, status: "paused" }, "home_1")).toEqual(["resume", "cancel"]);
      expect(getAllowedRecurringActions({ ...pendingFromTrader, status: "cancelled" }, "home_1")).toEqual([]);
      expect(getDisplayNextVisitDate({ ...pendingFromTrader, status: "cancelled" })).toBeNull();
      expect(isOpenRecurringStatus("pending_approval")).toBe(true);
      expect(isOpenRecurringStatus("declined")).toBe(false);

      const sorted = sortRecurringSchedules(
        [
          { id: "cancelled", status: "cancelled", proposedBy: "home_1" },
          { id: "active", status: "active", proposedBy: "home_1" },
          { id: "mine_pending", status: "pending_approval", proposedBy: "home_1" },
          { id: "action_needed", status: "pending_approval", proposedBy: "trader_1" },
        ],
        "home_1"
      );
      expect(sorted.map((s) => s.id)).toEqual(["action_needed", "mine_pending", "active", "cancelled"]);
    });
  });

  describe("2. Server-Authoritative Proposal Command (proposeRecurringScheduleCommand)", () => {
    it("derives authoritative price from accepted quote, sets pending_approval, locks job, and notifies counterparty", async () => {
      const db = createMockDb({
        "jobs/job_1": {
          id: "job_1",
          title: "Lawn & Hedge Maintenance",
          category: "Gardening & Landscaping",
          postcode: "SW1A 1AA",
          status: "completed",
          homeownerId: "home_1",
          acceptedTradespersonId: "trader_1",
          acceptedQuoteId: "quote_1",
          amount: 95,
        },
        "jobs/job_1/quotes/quote_1": {
          id: "quote_1",
          amount: 110,
          status: "accepted",
        },
        "users/trader_1": {
          uid: "trader_1",
          isDisabled: false,
        },
      });

      const res = await proposeRecurringScheduleCommand({
        db,
        identity: { uid: "trader_1", accountType: "service_provider" } as any,
        input: {
          originalJobId: "job_1",
          frequency: "fortnightly",
          // Even if an attacker tries to sneak amount/status via raw body, server ignores them
          ...({ amount: 9999, status: "active" } as any),
        },
      });

      expect(res.success).toBe(true);
      expect(res.schedule.status).toBe("pending_approval");
      expect(res.schedule.amount).toBe(110); // Authoritative acceptedQuote amount
      expect(res.schedule.proposedBy).toBe("trader_1");
      expect(res.schedule.nextScheduledDate).toBeTruthy();

      // Parent job receives lock
      expect(db.store.get("jobs/job_1")?.activeRecurringScheduleId).toBe(res.scheduleId);

      // Counterparty (homeowner) receives notification linking to /profile#recurring
      const notifs = Array.from(db.store.entries())
        .filter(([k]) => k.startsWith("notifications/"))
        .map(([, v]) => v);
      expect(notifs).toHaveLength(1);
      expect(notifs[0].userId).toBe("home_1");
      expect(notifs[0].link).toBe("/profile#recurring");

      // Duplicate proposal on the same job is rejected with ConflictError
      await expect(
        proposeRecurringScheduleCommand({
          db,
          identity: { uid: "home_1", accountType: "consumer" } as any,
          input: { originalJobId: "job_1", frequency: "monthly" },
        })
      ).rejects.toThrow(/already exists/i);
    });

    it("rejects non-participants, ineligible job statuses, and disabled tradespeople", async () => {
      const db = createMockDb({
        "jobs/job_open": {
          id: "job_open",
          status: "open",
          homeownerId: "home_1",
          acceptedTradespersonId: "trader_1",
          amount: 80,
        },
        "jobs/job_done": {
          id: "job_done",
          status: "completed",
          homeownerId: "home_1",
          acceptedTradespersonId: "trader_disabled",
          amount: 80,
        },
        "users/trader_disabled": {
          uid: "trader_disabled",
          isDisabled: true,
        },
      });

      await expect(
        proposeRecurringScheduleCommand({
          db,
          identity: { uid: "home_1", accountType: "consumer" } as any,
          input: { originalJobId: "job_open", frequency: "weekly" },
        })
      ).rejects.toThrow(/accepted, in-progress, or completed/i);

      await expect(
        proposeRecurringScheduleCommand({
          db,
          identity: { uid: "stranger_9", accountType: "consumer" } as any,
          input: { originalJobId: "job_done", frequency: "weekly" },
        })
      ).rejects.toThrow(/only the homeowner or assigned tradesperson/i);

      await expect(
        proposeRecurringScheduleCommand({
          db,
          identity: { uid: "home_1", accountType: "consumer" } as any,
          input: { originalJobId: "job_done", frequency: "weekly" },
        })
      ).rejects.toThrow(/currently unavailable/i);
    });
  });

  describe("3. Server-Authoritative Lifecycle Transitions (updateRecurringScheduleStatusCommand)", () => {
    it("blocks proposer self-approval, allows counterparty accept -> pause -> resume -> cancel, and locks terminal states", async () => {
      const db = createMockDb({
        "jobs/job_life": {
          id: "job_life",
          activeRecurringScheduleId: "sched_life",
        },
        "recurring_schedules/sched_life": {
          id: "sched_life",
          originalJobId: "job_life",
          title: "Monthly Gutter Cleaning",
          frequency: "monthly",
          amount: 75,
          status: "pending_approval",
          homeownerId: "home_1",
          tradespersonId: "trader_1",
          participants: ["home_1", "trader_1"],
          proposedBy: "trader_1",
        },
        "users/trader_1": { uid: "trader_1", isDisabled: false },
      });

      // Proposer cannot self-approve!
      await expect(
        updateRecurringScheduleStatusCommand({
          db,
          identity: { uid: "trader_1", accountType: "service_provider" } as any,
          scheduleId: "sched_life",
          input: { action: "accept" },
        })
      ).rejects.toThrow(/cannot approve your own/i);

      // Stranger cannot mutate
      await expect(
        updateRecurringScheduleStatusCommand({
          db,
          identity: { uid: "stranger_x", accountType: "consumer" } as any,
          scheduleId: "sched_life",
          input: { action: "accept" },
        })
      ).rejects.toThrow(/only participants/i);

      // Counterparty (homeowner) accepts
      const accepted = await updateRecurringScheduleStatusCommand({
        db,
        identity: { uid: "home_1", accountType: "consumer" } as any,
        scheduleId: "sched_life",
        input: { action: "accept" },
      });
      expect(accepted.status).toBe("active");
      expect(accepted.nextScheduledDate).toBeTruthy();

      // Pause
      const paused = await updateRecurringScheduleStatusCommand({
        db,
        identity: { uid: "trader_1", accountType: "service_provider" } as any,
        scheduleId: "sched_life",
        input: { action: "pause" },
      });
      expect(paused.status).toBe("paused");

      // Resume sends accurate "resumed" notification
      const resumed = await updateRecurringScheduleStatusCommand({
        db,
        identity: { uid: "trader_1", accountType: "service_provider" } as any,
        scheduleId: "sched_life",
        input: { action: "resume" },
      });
      expect(resumed.status).toBe("active");

      const notifsAfterResume = Array.from(db.store.entries())
        .filter(([k]) => k.startsWith("notifications/"))
        .map(([, v]) => v);
      expect(notifsAfterResume.some((n) => /resumed/i.test(n.message) && n.userId === "home_1")).toBe(true);

      // Cancel clears parent job lock
      const cancelled = await updateRecurringScheduleStatusCommand({
        db,
        identity: { uid: "home_1", accountType: "consumer" } as any,
        scheduleId: "sched_life",
        input: { action: "cancel" },
      });
      expect(cancelled.status).toBe("cancelled");
      expect(db.store.get("jobs/job_life")?.activeRecurringScheduleId).toBeNull();

      // Terminal state cannot be reopened
      await expect(
        updateRecurringScheduleStatusCommand({
          db,
          identity: { uid: "home_1", accountType: "consumer" } as any,
          scheduleId: "sched_life",
          input: { action: "resume" },
        })
      ).rejects.toThrow(/already cancelled/i);
    });
  });

  describe("4. Hardened Recurring Job Generation (executeGenerateRecurringJobCommand)", () => {
    it("stamps assignedTraderId, quote jobTitle/jobCategory, nextScheduledDate, and syncs dateOverrides to users & public_profiles", async () => {
      const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
      const db = createMockDb({
        "recurring_schedules/sched_gen": {
          id: "sched_gen",
          status: "active",
          title: "Window Cleaning",
          category: "Window Cleaning",
          postcode: "E1 6AN",
          frequency: "weekly",
          amount: 60,
          homeownerId: "home_g1",
          tradespersonId: "trader_g1",
          participants: ["home_g1", "trader_g1"],
          lastJobGeneratedAt: fiveDaysAgo,
        },
        "users/trader_g1": {
          uid: "trader_g1",
          tier: "payg",
          dateOverrides: {},
        },
        "public_profiles/trader_g1": {
          uid: "trader_g1",
          dateOverrides: {},
        },
      });

      const res = await executeGenerateRecurringJobCommand({
        db,
        identity: { uid: "trader_g1", accountType: "service_provider" } as any,
        scheduleId: "sched_gen",
      });

      expect(res.generated).toBe(true);
      const job = db.store.get(`jobs/${res.jobId}`);
      const quote = db.store.get(`jobs/${res.jobId}/quotes/${res.quoteId}`);
      const pinDoc = db.store.get(`job_arrival_pins/${res.jobId}`);
      const updatedSchedule = db.store.get("recurring_schedules/sched_gen");

      expect(job.assignedTraderId).toBe("trader_g1");
      expect(quote.jobTitle).toBe("[Recurring] Window Cleaning");
      expect(quote.jobCategory).toBe("Window Cleaning");
      expect(pinDoc.pin).toMatch(/^\d{4}$/);
      expect(updatedSchedule.nextScheduledDate).toBeTruthy();
      expect(updatedSchedule.generatedCount).toBe(1);

      // Calendar dateOverrides synced on both private users doc and public_profiles projection
      expect(db.store.get("users/trader_g1").dateOverrides[job.scheduledDate]).toBe("booked");
      expect(db.store.get("public_profiles/trader_g1").dateOverrides[job.scheduledDate]).toBe("booked");
    });

    it("skips generation when assigned tradesperson is disabled or suspended", async () => {
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
      const db = createMockDb({
        "recurring_schedules/sched_susp": {
          id: "sched_susp",
          status: "active",
          title: "Pool Service",
          frequency: "weekly",
          amount: 90,
          homeownerId: "home_s1",
          tradespersonId: "trader_susp",
          participants: ["home_s1", "trader_susp"],
          lastJobGeneratedAt: tenDaysAgo,
        },
        "users/trader_susp": {
          uid: "trader_susp",
          accountStatus: "suspended",
        },
      });

      const res = await executeGenerateRecurringJobCommand({
        db,
        identity: { uid: "home_s1", accountType: "consumer" } as any,
        scheduleId: "sched_susp",
      });

      expect(res.generated).toBe(false);
      expect(res.reason).toBe("trader_unavailable");
    });
  });

  describe("5. Static Regression & Firestore Security Rule Lock Guards", () => {
    const root = process.cwd();

    it("locks recurring_schedules writes in firestore.rules to server-authoritative admin only", () => {
      const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
      const blockStart = rules.indexOf("match /recurring_schedules/{scheduleId}");
      expect(blockStart).toBeGreaterThan(-1);
      const blockEnd = rules.indexOf("\n    }", blockStart);
      const block = rules.slice(blockStart, blockEnd > blockStart ? blockEnd + 6 : blockStart + 2000);
      expect(block).toContain("allow create, update, delete: if isAdmin();");
      expect(block).not.toMatch(/allow create:\s*if isSignedIn/);
      expect(block).not.toMatch(/allow update:\s*if isSignedIn/);
      expect(block).not.toMatch(/allow delete:\s*if isSignedIn/);
    });

    it("verifies JobDetails and Profile use server routes instead of direct Firestore recurring writes", () => {
      const jobDetails = fs.readFileSync(path.join(root, "src/components/JobDetails.tsx"), "utf8");
      const profile = fs.readFileSync(path.join(root, "src/components/Profile.tsx"), "utf8");
      const stage1 = fs.readFileSync(path.join(root, "src/server/stage1Commands.ts"), "utf8");

      expect(jobDetails).toContain("/api/recurring-schedules");
      expect(jobDetails).not.toContain('doc(db, "recurring_schedules", scheduleId)');

      expect(profile).toContain("/api/recurring-schedules/${encodeURIComponent(scheduleId)}/status");
      expect(profile).toContain("RecurringContractsCard");
      expect(profile).not.toContain('doc(db, "recurring_schedules", scheduleId)');

      expect(stage1).toContain("crypto.randomInt(1000, 10000)");
    });
  });
});
