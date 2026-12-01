import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import {
  evaluateInstantMatchCandidate,
  respondToInstantMatchAttempt,
  updateInstantMatchSettingsCommand,
} from "../../src/server/instantMatchEligibility.ts";
import {
  processSearchingInstantMatch,
  expireAndRefundInstantMatch,
} from "../../instantMatchWorker.ts";
import { BadRequestError, ForbiddenError } from "../../src/server/httpErrors.ts";

function createInMemoryFirestore(initial: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [key, val] of Object.entries(initial)) {
    store.set(key, structuredClone(val));
  }
  let autoCounter = 0;

  const makeDocRef = (colPath: string, docId: string): any => {
    const fullPath = `${colPath}/${docId}`;
    return {
      id: docId,
      path: fullPath,
      async get() {
        const data = store.get(fullPath);
        return {
          exists: data !== undefined,
          id: docId,
          ref: makeDocRef(colPath, docId),
          data: () => (data ? structuredClone(data) : undefined),
        };
      },
      async set(data: Record<string, any>, opts?: { merge?: boolean }) {
        const prev = opts?.merge ? store.get(fullPath) || {} : {};
        store.set(fullPath, structuredClone({ ...prev, ...data }));
      },
      async update(updates: Record<string, any>) {
        const prev = store.get(fullPath);
        if (!prev) throw new Error(`Missing doc: ${fullPath}`);
        store.set(fullPath, structuredClone({ ...prev, ...updates }));
      },
      async delete() {
        store.delete(fullPath);
      },
    };
  };

  const makeCollectionRef = (colPath: string): any => {
    const filters: Array<{ field: string; op: string; value: any }> = [];
    const queryObj: any = {
      doc(id?: string) {
        return makeDocRef(colPath, id || `auto_${++autoCounter}`);
      },
      where(field: string, op: string, value: any) {
        filters.push({ field, op, value });
        return queryObj;
      },
      limit() {
        return queryObj;
      },
      async get() {
        const prefix = `${colPath}/`;
        const docs: any[] = [];
        for (const [k, v] of store.entries()) {
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          if (rest.includes("/")) continue;
          const matches = filters.every((f) => {
            if (f.op === "==") return v[f.field] === f.value;
            if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(v[f.field]);
            return true;
          });
          if (matches) {
            docs.push({
              id: rest,
              ref: makeDocRef(colPath, rest),
              data: () => structuredClone(v),
            });
          }
        }
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
    return queryObj;
  };

  return {
    store,
    collection(name: string) {
      return makeCollectionRef(name);
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      let hasWritten = false;
      const pendingOps: Array<() => void> = [];
      const tx = {
        async get(ref: any) {
          if (hasWritten) throw new Error("Reads must precede writes in Firestore transactions.");
          return ref.get();
        },
        create(ref: any, data: Record<string, any>) {
          hasWritten = true;
          pendingOps.push(() => {
            if (store.has(ref.path)) throw new Error(`Already exists: ${ref.path}`);
            store.set(ref.path, structuredClone(data));
          });
        },
        set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
          hasWritten = true;
          pendingOps.push(() => {
            const prev = opts?.merge ? store.get(ref.path) || {} : {};
            store.set(ref.path, structuredClone({ ...prev, ...data }));
          });
        },
        update(ref: any, updates: Record<string, any>) {
          hasWritten = true;
          pendingOps.push(() => {
            const prev = store.get(ref.path);
            if (!prev) throw new Error(`Missing doc on update: ${ref.path}`);
            store.set(ref.path, structuredClone({ ...prev, ...updates }));
          });
        },
        delete(ref: any) {
          hasWritten = true;
          pendingOps.push(() => {
            store.delete(ref.path);
          });
        },
      };
      const result = await fn(tx);
      for (const op of pendingOps) op();
      return result;
    },
  };
}

describe("Phase A2: Instant Match Emergency Dispatch Hardening", () => {
  let db: ReturnType<typeof createInMemoryFirestore>;

  beforeEach(() => {
    db = createInMemoryFirestore({
      "users/trader_1": {
        uid: "trader_1",
        role: "tradesperson",
        name: "Sam Spark",
        businessName: "SparkSafe 24/7",
        isVerified: true,
        status: "active",
        trades: ["Electrical"],
        postcode: "SW1A 1AA",
        coverageRadiusMiles: 15,
      },
      "public_profiles/trader_1": {
        uid: "trader_1",
        acceptingNewWork: true,
        isAvailableForInstantMatch: false,
      },
      "users/homeowner_1": {
        uid: "homeowner_1",
        role: "homeowner",
        name: "Alice Owner",
      },
      "users/trader_disabled": {
        uid: "trader_disabled",
        role: "tradesperson",
        isDisabled: true,
      },
    });
  });

  describe("1. Server-Authoritative Instant Match Settings & Pricing Sync", () => {
    it("rejects homeowners and disabled accounts from configuring Instant Match", async () => {
      await expect(
        updateInstantMatchSettingsCommand({
          db,
          authUid: "homeowner_1",
          payload: { enabled: true, callOutFee: 50, hourlyRate: 80 },
        })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        updateInstantMatchSettingsCommand({
          db,
          authUid: "trader_disabled",
          payload: { enabled: true, callOutFee: 50, hourlyRate: 80 },
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it("supports £0 call-out fee, rejects invalid/negative rates, and atomically syncs users + public_profiles", async () => {
      await expect(
        updateInstantMatchSettingsCommand({
          db,
          authUid: "trader_1",
          payload: { enabled: true },
        })
      ).rejects.toThrow(BadRequestError);

      await expect(
        updateInstantMatchSettingsCommand({
          db,
          authUid: "trader_1",
          payload: { enabled: true, callOutFee: -10, hourlyRate: 85 },
        })
      ).rejects.toThrow(BadRequestError);

      await expect(
        updateInstantMatchSettingsCommand({
          db,
          authUid: "trader_1",
          payload: { enabled: true, callOutFee: 0, hourlyRate: 0 },
        })
      ).rejects.toThrow(BadRequestError);

      const saved = await updateInstantMatchSettingsCommand({
        db,
        authUid: "trader_1",
        payload: {
          enabled: true,
          callOutFee: 0,
          hourlyRate: 95,
          terms: "No call-out fee within 5 miles. Parts extra.",
        },
      });

      expect(saved.success).toBe(true);
      expect(saved.isAvailableForInstantMatch).toBe(true);
      expect(saved.instantMatchPricing).toEqual({
        callOutFee: 0,
        hourlyRate: 95,
        terms: "No call-out fee within 5 miles. Parts extra.",
      });
      expect(db.store.get("users/trader_1")!.isAvailableForInstantMatch).toBe(true);
      expect(db.store.get("users/trader_1")!.emergencyHourlyRate).toBe(95);
      expect(db.store.get("public_profiles/trader_1")!.isAvailableForInstantMatch).toBe(true);
      expect(db.store.get("public_profiles/trader_1")!.instantMatchPricing.callOutFee).toBe(0);
    });
  });

  describe("2. Strict Opt-In & Self-Match Eligibility Defenses", () => {
    it("blocks un-opted-in traders when imRequireOptIn is true and blocks self-job matching", () => {
      const unOptedTrader = {
        uid: "t_unopted",
        role: "tradesperson",
        isVerified: true,
        trades: ["Electrical"],
        postcode: "SW1A 1AA",
        coverageRadiusMiles: 15,
      };
      const optInResult = evaluateInstantMatchCandidate(
        "t_unopted",
        unOptedTrader,
        null,
        { imRequireOptIn: true },
        { jobCategory: "Electrical", jobPostcode: "SW1A 1AA" }
      );
      expect(optInResult.eligible).toBe(false);
      expect(optInResult.rejectionReason).toBe("instant_match_opt_in_required");

      const selfOwnerTrader = {
        ...unOptedTrader,
        isAvailableForInstantMatch: true,
      };
      const selfResult = evaluateInstantMatchCandidate(
        "t_unopted",
        selfOwnerTrader,
        null,
        { imRequireOptIn: true },
        { jobCategory: "Electrical", jobPostcode: "SW1A 1AA", homeownerId: "t_unopted" }
      );
      expect(selfResult.eligible).toBe(false);
      expect(selfResult.rejectionReason).toBe("self_job_owner");
    });
  });

  describe("3. Authoritative Accept Pricing Stamping & Self-Accept Block", () => {
    it("stamps agreed preset pricing, isInstantMatchAccepted, and arrival PIN onto job & match, and blocks self-accept", async () => {
      db.store.set("users/trader_1", {
        ...db.store.get("users/trader_1")!,
        isAvailableForInstantMatch: true,
        instantMatchPricing: { callOutFee: 45, hourlyRate: 85, terms: "Excludes parts" },
      });
      db.store.set("jobs/job_im_ok", {
        id: "job_im_ok",
        homeownerId: "homeowner_1",
        status: "open",
        title: "Power outage in kitchen",
      });
      db.store.set("instant_matches/im_ok", {
        id: "im_ok",
        jobId: "job_im_ok",
        customerId: "homeowner_1",
        status: "searching",
        currentAttempt: 1,
      });
      db.store.set("instant_match_attempts/im_ok_1", {
        id: "im_ok_1",
        instantMatchId: "im_ok",
        attemptNumber: 1,
        traderId: "trader_1",
        status: "pending",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });

      const accepted = await respondToInstantMatchAttempt({
        db,
        uid: "trader_1",
        attemptId: "im_ok_1",
        action: "accept",
      });

      expect(accepted.status).toBe("accepted");
      const jobDoc = db.store.get("jobs/job_im_ok")!;
      expect(jobDoc.status).toBe("accepted");
      expect(jobDoc.isInstantMatchAccepted).toBe(true);
      expect(jobDoc.instantMatchStatus).toBe("matched");
      expect(jobDoc.instantMatchPricing).toEqual({
        callOutFee: 45,
        hourlyRate: 85,
        terms: "Excludes parts",
      });
      expect(db.store.get("job_arrival_pins/job_im_ok")!.verificationPin).toMatch(/^\d{4}$/);
      expect(db.store.get("instant_matches/im_ok")!.matchedTraderName).toBe("SparkSafe 24/7");

      // Self-accept guard
      db.store.set("jobs/job_self", { id: "job_self", homeownerId: "trader_1", status: "open" });
      db.store.set("instant_matches/im_self", { id: "im_self", jobId: "job_self", status: "searching" });
      db.store.set("instant_match_attempts/im_self_1", {
        id: "im_self_1",
        instantMatchId: "im_self",
        traderId: "trader_1",
        status: "pending",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });

      await expect(
        respondToInstantMatchAttempt({
          db,
          uid: "trader_1",
          attemptId: "im_self_1",
          action: "accept",
        })
      ).rejects.toThrow(/cannot accept your own/i);
    });
  });

  describe("4. Worker Closed-Job Halt & Homeowner Expiry Notification", () => {
    it("stops dispatching immediately when underlying job was cancelled", async () => {
      db.store.set("jobs/job_cancelled", { id: "job_cancelled", homeownerId: "homeowner_1", status: "cancelled" });
      db.store.set("instant_matches/im_cancel", {
        id: "im_cancel",
        jobId: "job_cancelled",
        customerId: "homeowner_1",
        status: "searching",
        currentAttempt: 0,
      });

      const matchRef = db.collection("instant_matches").doc("im_cancel");
      const outcome = await processSearchingInstantMatch(db, matchRef, db.store.get("instant_matches/im_cancel")!);
      expect(outcome.action).toBe("expired");
      expect(db.store.get("instant_matches/im_cancel")!.status).toBe("expired");
    });

    it("syncs job instantMatchStatus='expired' and notifies homeowner on automatic refund expiry", async () => {
      db.store.set("jobs/job_exp", { id: "job_exp", homeownerId: "homeowner_1", status: "open" });
      db.store.set("instant_matches/im_exp", {
        id: "im_exp",
        jobId: "job_exp",
        customerId: "homeowner_1",
        status: "searching",
        stripePaymentIntentId: "pi_test123456",
        chargeAmountPence: 299,
        currency: "gbp",
      });

      const matchRef = db.collection("instant_matches").doc("im_exp");
      await expireAndRefundInstantMatch(db as any, matchRef, null, "no_eligible_traders");

      expect(db.store.get("jobs/job_exp")!.instantMatchStatus).toBe("expired");
      const notifs = Array.from(db.store.entries())
        .filter(([k]) => k.startsWith("notifications/"))
        .map(([, v]) => v);
      expect(notifs.some((n) => n.userId === "homeowner_1" && n.type === "instant_match_expired")).toBe(true);
    });
  });

  describe("5. Frontend Global Alert & Placeholder Hygiene", () => {
    const root = path.resolve(__dirname, "../..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    it("removes hardcoded fake distance/address placeholders from InstantMatchTraderAlert", () => {
      const alertSrc = read("src/components/InstantMatchTraderAlert.tsx");
      expect(alertSrc).not.toContain("0.8 miles away");
      expect(alertSrc).not.toContain("123 Maple Street");
      expect(alertSrc).not.toContain('"Burst Pipe"');
      expect(alertSrc).toContain("playSound");
    });

    it("mounts GlobalInstantMatchOverlay in Layout.tsx and renders live IM radar on open jobs in JobDetails.tsx", () => {
      const layoutSrc = read("src/components/Layout.tsx");
      expect(layoutSrc).toContain("<GlobalInstantMatchOverlay />");
      const jobDetailsSrc = read("src/components/JobDetails.tsx");
      expect(jobDetailsSrc).toContain('job.status === "open" || job.status === "posted"');
      expect(jobDetailsSrc).toContain("instant_matches");
    });
  });
});
