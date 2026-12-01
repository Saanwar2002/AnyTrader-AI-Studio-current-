import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import {
  createFlashDealCommand,
  updateFlashDealCommand,
  deleteFlashDealCommand,
  MAX_ACTIVE_FLASH_DEALS_PER_TRADER,
} from "../../src/server/flashDealsEngine.ts";
import { executeCreateJobCommand } from "../../src/server/createJobCommand.ts";
import { executeInviteTraderToJobCommand } from "../../src/server/stage1Commands.ts";
import { CanonicalIdentity } from "../../src/server/identity.ts";
import {
  getEffectiveDailyClaimCount,
  getDealCapacityInfo,
  isDealActive,
  isDealExpired,
  isDealPaused,
  isDealSoldOut,
} from "../../src/lib/flashDeals.ts";
import { BadRequestError, ConflictError, ForbiddenError } from "../../src/server/httpErrors.ts";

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
        if (!prev) throw new Error(`Document not found: ${fullPath}`);
        store.set(fullPath, structuredClone({ ...prev, ...updates }));
      },
      async delete() {
        store.delete(fullPath);
      },
      collection(subCol: string) {
        return makeCollectionRef(`${fullPath}/${subCol}`);
      },
    };
  };

  const makeCollectionRef = (colPath: string): any => {
    const filters: Array<{ field: string; op: string; value: any }> = [];

    const queryObj: any = {
      doc(id?: string) {
        const docId = id || `auto_${++autoCounter}`;
        return makeDocRef(colPath, docId);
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
          if (hasWritten) {
            throw new Error("Firestore transactions require all reads to be executed before all writes.");
          }
          return ref.get();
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
            if (!prev) throw new Error(`Missing doc on tx.update: ${ref.path}`);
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

describe("Phase A1: Quiet Period Off-Peak Flash Deals Hardening", () => {
  const homeownerA: CanonicalIdentity = {
    uid: "homeowner_a",
    accountType: "consumer",
    capabilities: ["homeowner"],
    verification: { status: "verified", credentials: [] },
    subscription: { tierId: "PAYG", status: "active", isFoundingMember: false },
  };

  const homeownerB: CanonicalIdentity = {
    uid: "homeowner_b",
    accountType: "consumer",
    capabilities: ["homeowner"],
    verification: { status: "verified", credentials: [] },
    subscription: { tierId: "PAYG", status: "active", isFoundingMember: false },
  };

  const traderIdentity: CanonicalIdentity = {
    uid: "trader_1",
    accountType: "service_provider",
    capabilities: ["tradesperson", "homeowner"],
    verification: { status: "verified", credentials: [] },
    subscription: { tierId: "gold_pro", status: "active", isFoundingMember: false },
  };

  let db: ReturnType<typeof createInMemoryFirestore>;

  beforeEach(() => {
    db = createInMemoryFirestore({
      "users/trader_1": {
        uid: "trader_1",
        role: "tradesperson",
        name: "Sam Spark",
        businessName: "SparkSafe Electrical Ltd",
        primaryCategory: "Electrical",
        city: "Bristol",
        postcode: "BS1 4DJ",
        rating: 4.9,
        totalReviews: 42,
        acceptingNewWork: true,
        isDisabled: false,
      },
      "users/homeowner_a": {
        uid: "homeowner_a",
        role: "homeowner",
        name: "Alice Home",
      },
      "users/homeowner_b": {
        uid: "homeowner_b",
        role: "homeowner",
        name: "Bob Home",
      },
      "users/trader_disabled": {
        uid: "trader_disabled",
        role: "tradesperson",
        name: "Disabled Dan",
        isDisabled: true,
      },
      "users/trader_paused": {
        uid: "trader_paused",
        role: "tradesperson",
        name: "Paused Pete",
        acceptingNewWork: false,
      },
      "settings/global_tiers": {
        paywallEnabled: false,
      },
    });
  });

  describe("1. Server-Authoritative Creation Validation & Spam Cap", () => {
    it("rejects homeowners, disabled traders, and traders not accepting new work", async () => {
      await expect(
        createFlashDealCommand({
          db,
          authUid: "homeowner_a",
          payload: { service: "Boiler Service", discountPercentage: 20, dayOfWeek: "Tuesday" },
        })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        createFlashDealCommand({
          db,
          authUid: "trader_disabled",
          payload: { service: "Boiler Service", discountPercentage: 20, dayOfWeek: "Tuesday" },
        })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        createFlashDealCommand({
          db,
          authUid: "trader_paused",
          payload: { service: "Boiler Service", discountPercentage: 20, dayOfWeek: "Tuesday" },
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it("validates discount bounds (5-70%), positive price, rounds discountedPrice, and stamps server trader snapshot", async () => {
      await expect(
        createFlashDealCommand({
          db,
          authUid: "trader_1",
          payload: { service: "EICR Test", discountPercentage: 95, dayOfWeek: "Tuesday" },
        })
      ).rejects.toThrow(BadRequestError);

      await expect(
        createFlashDealCommand({
          db,
          authUid: "trader_1",
          payload: { service: "EICR Test", discountPercentage: 20, originalPrice: -50, dayOfWeek: "Tuesday" },
        })
      ).rejects.toThrow(BadRequestError);

      const now = new Date("2026-11-30T10:00:00Z");
      const res = await createFlashDealCommand({
        db,
        authUid: "trader_1",
        now,
        payload: {
          service: "EICR Safety Inspection",
          discountPercentage: 15,
          originalPrice: 129.99,
          dayOfWeek: "Tuesday",
          maxClaims: 3,
          // Client tries to spoof rating and traderName — must be ignored
          rating: 5.0,
          traderName: "Fake Name",
        },
      });

      expect(res.success).toBe(true);
      expect(res.deal.traderName).toBe("Sam Spark");
      expect(res.deal.traderBusinessName).toBe("SparkSafe Electrical Ltd");
      expect(res.deal.rating).toBe(4.9);
      expect(res.deal.totalReviews).toBe(42);
      expect(res.deal.discountedPrice).toBe(110.49);
      expect(res.deal.claimResetDate).toBe("2026-11-30");
      expect(res.deal.status).toBe("active");
    });

    it("enforces MAX_ACTIVE_FLASH_DEALS_PER_TRADER (5 active deals)", async () => {
      for (let i = 0; i < MAX_ACTIVE_FLASH_DEALS_PER_TRADER; i++) {
        await createFlashDealCommand({
          db,
          authUid: "trader_1",
          payload: { service: `Off-Peak Service ${i + 1}`, discountPercentage: 20, dayOfWeek: "Tuesday" },
        });
      }

      await expect(
        createFlashDealCommand({
          db,
          authUid: "trader_1",
          payload: { service: "Deal Number Six", discountPercentage: 20, dayOfWeek: "Tuesday" },
        })
      ).rejects.toThrow(BadRequestError);
    });
  });

  describe("2. Transactional Deal Management (Edit, Slots, Pause, Revocation Lock)", () => {
    it("supports full edit, blocks add_slots on Unlimited deals, and blocks non-admin edits on admin-revoked deals", async () => {
      const created = await createFlashDealCommand({
        db,
        authUid: "trader_1",
        payload: {
          service: "Consumer Unit Check",
          discountPercentage: 20,
          originalPrice: 200,
          dayOfWeek: "Wednesday",
          maxClaims: null,
        },
      });

      // Adding slots to an Unlimited deal must fail cleanly (no shrinking to 3!)
      await expect(
        updateFlashDealCommand({
          db,
          authUid: "trader_1",
          dealId: created.dealId,
          payload: { action: "add_slots", delta: 3 },
        })
      ).rejects.toThrow(BadRequestError);

      // Full edit updates service, discount, rounded price, and cap
      const edited = await updateFlashDealCommand({
        db,
        authUid: "trader_1",
        dealId: created.dealId,
        payload: {
          action: "edit",
          service: "Fuse Board Safety Check",
          discountPercentage: 25,
          originalPrice: 180,
          maxClaims: 2,
          dayOfWeek: "Weekdays",
        },
      });
      expect(edited.deal.service).toBe("Fuse Board Safety Check");
      expect(edited.deal.discountedPrice).toBe(135);
      expect(edited.deal.maxClaims).toBe(2);

      // Non-owner cannot edit or delete
      await expect(
        updateFlashDealCommand({
          db,
          authUid: "homeowner_a",
          dealId: created.dealId,
          payload: { action: "toggle_pause" },
        })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        deleteFlashDealCommand({
          db,
          authUid: "homeowner_a",
          dealId: created.dealId,
        })
      ).rejects.toThrow(ForbiddenError);

      // Admin revocation locks deal against trader self-resuming
      const stored = db.store.get(`flash_deals/${created.dealId}`)!;
      stored.revokedByAdmin = true;
      stored.status = "paused";
      stored.isActive = false;

      await expect(
        updateFlashDealCommand({
          db,
          authUid: "trader_1",
          dealId: created.dealId,
          payload: { action: "toggle_pause" },
        })
      ).rejects.toThrow(ForbiddenError);
    });
  });

  describe("3. Atomic Claiming Inside executeCreateJobCommand & Anti-Spoofing / Rollover", () => {
    it("atomically claims the last slot, overwrites spoofed client discount/price, blocks duplicate homeowner claim & overselling", async () => {
      const day1 = new Date("2026-11-30T11:00:00Z");
      const created = await createFlashDealCommand({
        db,
        authUid: "trader_1",
        now: day1,
        payload: {
          service: "Full Boiler Service",
          discountPercentage: 20,
          originalPrice: 100,
          dayOfWeek: "All Week",
          maxClaims: 1,
        },
      });

      // Homeowner A attempts to spoof 90% off / £10 price on claimedDeal
      const jobRes = await executeCreateJobCommand({
        identity: homeownerA,
        db: db as any,
        idempotencyKey: "idem_flash_claim_01",
        rawPayload: {
          title: "Book Off-Peak Boiler Service",
          description: "Claiming your weekday off-peak offer please.",
          category: "Electrical",
          postcode: "BS1 4DJ",
          targetTradespersonId: "trader_1",
          isDirectQuote: true,
          claimedDeal: {
            id: created.dealId,
            discountPercentage: 90,
            discountedPrice: 10,
            originalPrice: 100,
          },
        },
      });

      const jobDoc = db.store.get(`jobs/${jobRes.jobId}`)!;
      expect(jobDoc.claimedDeal.verifiedByServer).toBe(true);
      expect(jobDoc.claimedDeal.discountPercentage).toBe(20);
      expect(jobDoc.claimedDeal.discountedPrice).toBe(80);
      expect(jobDoc.claimedDeal.traderId).toBe("trader_1");

      const updatedDeal = db.store.get(`flash_deals/${created.dealId}`)!;
      expect(updatedDeal.claimedCount).toBe(1);
      expect(updatedDeal.status).toBe("sold_out");
      expect(updatedDeal.isActive).toBe(false);

      // Homeowner B trying to claim the same sold-out deal today must get 409 ConflictError
      await expect(
        executeCreateJobCommand({
          identity: homeownerB,
          db: db as any,
          idempotencyKey: "idem_flash_claim_02",
          rawPayload: {
            title: "Second homeowner claim attempt",
            description: "Trying to book the same sold out offer.",
            category: "Electrical",
            postcode: "BS1 4DJ",
            targetTradespersonId: "trader_1",
            isDirectQuote: true,
            claimedDeal: { id: created.dealId },
          },
        })
      ).rejects.toThrow(ConflictError);
    });

    it("prevents same-day rival slot-draining by the same homeowner & blocks trader self-claiming", async () => {
      const created = await createFlashDealCommand({
        db,
        authUid: "trader_1",
        payload: {
          service: "Tap Replacement",
          discountPercentage: 15,
          dayOfWeek: "All Week",
          maxClaims: 5,
        },
      });

      // Trader cannot claim own deal
      await expect(
        executeCreateJobCommand({
          identity: traderIdentity,
          db: db as any,
          idempotencyKey: "idem_flash_self_01",
          rawPayload: {
            title: "Self claim attempt",
            description: "Trader attempting to claim own deal.",
            category: "Electrical",
            postcode: "BS1 4DJ",
            targetTradespersonId: "trader_1",
            isDirectQuote: true,
            claimedDeal: { id: created.dealId },
          },
        })
      ).rejects.toThrow(ForbiddenError);

      // First claim by homeowner A succeeds
      await executeCreateJobCommand({
        identity: homeownerA,
        db: db as any,
        idempotencyKey: "idem_flash_legit_01",
        rawPayload: {
          title: "Legitimate claim",
          description: "Booking tap replacement with discount.",
          category: "Electrical",
          postcode: "BS1 4DJ",
          targetTradespersonId: "trader_1",
          isDirectQuote: true,
          claimedDeal: { id: created.dealId },
        },
      });

      // Second claim on the same UTC day by homeowner A is rejected (anti-slot-draining)
      await expect(
        executeCreateJobCommand({
          identity: homeownerA,
          db: db as any,
          idempotencyKey: "idem_flash_drain_02",
          rawPayload: {
            title: "Duplicate drain attempt",
            description: "Trying to claim the same deal twice in one day.",
            category: "Electrical",
            postcode: "BS1 4DJ",
            targetTradespersonId: "trader_1",
            isDirectQuote: true,
            claimedDeal: { id: created.dealId },
          },
        })
      ).rejects.toThrow(ConflictError);

      expect(db.store.get(`flash_deals/${created.dealId}`)!.claimedCount).toBe(1);
    });

    it("automatically rolls over daily cap on a new UTC day & reactivates sold_out deals", async () => {
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const created = await createFlashDealCommand({
        db,
        authUid: "trader_1",
        now: yesterday,
        payload: {
          service: "Drain Unblocking",
          discountPercentage: 25,
          dayOfWeek: "All Week",
          maxClaims: 1,
        },
      });

      // Simulate it sold out yesterday
      const dealRec = db.store.get(`flash_deals/${created.dealId}`)!;
      dealRec.claimedCount = 1;
      dealRec.status = "sold_out";
      dealRec.isActive = false;

      // Helper utilities should immediately show fresh capacity today
      expect(getEffectiveDailyClaimCount(dealRec)).toBe(0);
      expect(isDealSoldOut(dealRec)).toBe(false);
      expect(isDealActive(dealRec)).toBe(true);
      expect(getDealCapacityInfo(dealRec).remaining).toBe(1);

      // Homeowner A can claim it cleanly today
      await executeCreateJobCommand({
        identity: homeownerA,
        db: db as any,
        idempotencyKey: "idem_flash_rollover_01",
        rawPayload: {
          title: "Next-day rolled over claim",
          description: "Booking rolled over off-peak deal today.",
          category: "Electrical",
          postcode: "BS1 4DJ",
          targetTradespersonId: "trader_1",
          isDirectQuote: true,
          claimedDeal: { id: created.dealId },
        },
      });

      const afterTodayClaim = db.store.get(`flash_deals/${created.dealId}`)!;
      expect(afterTodayClaim.claimedCount).toBe(1);
      expect(afterTodayClaim.status).toBe("sold_out");
    });

    it("atomically claims a Flash Deal when inviting a trader to an existing open job", async () => {
      const created = await createFlashDealCommand({
        db,
        authUid: "trader_1",
        payload: {
          service: "Outdoor Socket Install",
          discountPercentage: 20,
          originalPrice: 150,
          dayOfWeek: "All Week",
          maxClaims: 1,
        },
      });

      db.store.set("jobs/existing_open_job", {
        id: "existing_open_job",
        homeownerId: "homeowner_a",
        status: "open",
        title: "Need garden socket fitted",
        invitedTraderIds: [],
      });

      const inviteRes = await executeInviteTraderToJobCommand({
        db: db as any,
        identity: homeownerA,
        jobId: "existing_open_job",
        traderId: "trader_1",
        claimedDealId: created.dealId,
      });

      expect(inviteRes.success).toBe(true);
      expect(inviteRes.claimedDeal?.discountedPrice).toBe(120);
      expect(db.store.get("jobs/existing_open_job")!.claimedDeal.verifiedByServer).toBe(true);
      expect(db.store.get(`flash_deals/${created.dealId}`)!.status).toBe("sold_out");
      expect(db.store.get(`flash_deals/${created.dealId}`)!.claimedCount).toBe(1);
    });
  });

  describe("4. Client Helper Guards & Firestore Rules Security", () => {
    it("strictly treats revoked, account-deleted, and expired deals as inactive", () => {
      const nowMs = Date.parse("2026-11-30T12:00:00Z");
      expect(isDealPaused({ status: "paused_account_deleted" })).toBe(true);
      expect(isDealActive({ status: "paused_account_deleted" }, nowMs)).toBe(false);
      expect(isDealActive({ status: "active", revokedByAdmin: true }, nowMs)).toBe(false);
      expect(isDealExpired({ status: "active", expiresAt: "2026-11-29T23:59:59Z" }, nowMs)).toBe(true);
      expect(isDealActive({ status: "active", expiresAt: "2026-11-29T23:59:59Z" }, nowMs)).toBe(false);
      expect(isDealActive({ status: "active", expiresAt: "2026-12-05T23:59:59Z" }, nowMs)).toBe(true);
    });

    it("locks flash_deals direct client writes in firestore.rules and removes maxBookings typo", () => {
      const rules = fs.readFileSync(path.resolve(__dirname, "../../firestore.rules"), "utf8");
      const idx = rules.indexOf("match /flash_deals/{dealId}");
      expect(idx).toBeGreaterThan(-1);
      const block = rules.slice(idx, idx + 600);
      expect(block).toContain("allow read: if true;");
      expect(block).toContain("allow create, update, delete: if isAdmin();");
      expect(block).not.toContain("maxBookings");
    });
  });
});
