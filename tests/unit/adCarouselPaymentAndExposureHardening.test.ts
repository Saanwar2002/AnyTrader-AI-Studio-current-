import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import {
  clearAdEventDedupCacheForTests,
  createBannerAdCommand,
  deleteAdCommand,
  moderateAdCommand,
  toggleAdActiveCommand,
  topUpAdCampaignCommand,
  trackSponsoredAdEventCommand,
} from "../../src/server/adEngine";
import {
  hasActiveAdPaymentCoverage,
  isAdEligibleForPublicProjection,
  sanitizeAdToPublicAd,
} from "../../src/server/projectionSync";

function createInMemoryDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, { ...v });
  }

  const applyPayload = (existing: Record<string, any> | undefined, payload: Record<string, any>) => {
    const next = { ...(existing || {}) };
    for (const [k, v] of Object.entries(payload)) {
      if (v && typeof v === "object" && (v.constructor?.name === "NumericIncrementTransform" || typeof (v as any).operand === "number")) {
        const delta = Number((v as any).operand || 0);
        next[k] = Number(next[k] || 0) + delta;
      } else {
        next[k] = v;
      }
    }
    return next;
  };

  const makeDocRef = (colName: string, docId: string) => {
    const key = `${colName}/${docId}`;
    return {
      id: docId,
      path: key,
      async get() {
        const data = store.get(key);
        return {
          exists: data !== undefined,
          id: docId,
          data: () => (data ? { ...data } : undefined),
        };
      },
      async set(payload: Record<string, any>, opts?: { merge?: boolean }) {
        if (opts?.merge && store.has(key)) {
          store.set(key, applyPayload(store.get(key), payload));
        } else {
          store.set(key, applyPayload(undefined, payload));
        }
      },
      async update(payload: Record<string, any>) {
        store.set(key, applyPayload(store.get(key), payload));
      },
      async delete() {
        store.delete(key);
      },
    };
  };

  let autoCounter = 0;
  const db: any = {
    _store: store,
    collection(colName: string) {
      return {
        doc(docId?: string) {
          const id = docId || `auto_${++autoCounter}`;
          return makeDocRef(colName, id);
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, payload: Record<string, any>, opts?: { merge?: boolean }) {
          if (opts?.merge && store.has(ref.path)) {
            store.set(ref.path, applyPayload(store.get(ref.path), payload));
          } else {
            store.set(ref.path, applyPayload(undefined, payload));
          }
        },
        update(ref: any, payload: Record<string, any>) {
          store.set(ref.path, applyPayload(store.get(ref.path), payload));
        },
        delete(ref: any) {
          store.delete(ref.path);
        },
      };
      return fn(tx);
    },
  };
  return db;
}

describe("AnyTrader Advertising Carousel — Payment-Bypass Hardening & Exposure Upgrades", () => {
  beforeEach(() => {
    clearAdEventDedupCacheForTests();
  });

  describe("1. Strict Active Payment Coverage Gate (projectionSync)", () => {
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    it("rejects unpaid, refunded, failed, disputed, or chargeback ads from public_ads", () => {
      for (const badStatus of ["unpaid", "refunded", "failed", "disputed", "chargeback", "cancelled"]) {
        const ad = {
          isActive: true,
          approvalStatus: "approved",
          billingCycle: "fixed_banner",
          isTraderAd: true,
          paidAmountGbp: 25,
          totalCost: 25,
          endDate: futureDate,
          paymentStatus: badStatus,
        };
        expect(hasActiveAdPaymentCoverage(ad)).toBe(false);
        expect(isAdEligibleForPublicProjection(ad)).toBe(false);
      }
    });

    it("rejects fixed_banner / trader_promo ads with £0 paid amount or missing/expired endDate", () => {
      const zeroCost = {
        isActive: true,
        approvalStatus: "approved",
        billingCycle: "fixed_banner",
        isTraderAd: true,
        paidAmountGbp: 0,
        totalCost: 0,
        endDate: futureDate,
        paymentStatus: "paid",
      };
      const noEndDate = {
        isActive: true,
        approvalStatus: "approved",
        billingCycle: "fixed_banner",
        isTraderAd: true,
        paidAmountGbp: 35,
        totalCost: 35,
        paymentStatus: "paid",
      };
      const expired = {
        isActive: true,
        approvalStatus: "approved",
        billingCycle: "fixed_banner",
        isTraderAd: true,
        paidAmountGbp: 35,
        totalCost: 35,
        endDate: pastDate,
        paymentStatus: "paid",
      };

      expect(isAdEligibleForPublicProjection(zeroCost)).toBe(false);
      expect(isAdEligibleForPublicProjection(noEndDate)).toBe(false);
      expect(isAdEligibleForPublicProjection(expired)).toBe(false);
    });

    it("rejects prepaid ads with sub-CPC dust balance (closing the free-exposure dust loophole)", () => {
      const dustAd = {
        isActive: true,
        approvalStatus: "approved",
        billingCycle: "prepaid",
        prepaidBalance: 0.4,
        costPerDisplay: 1.0,
        totalBudget: 100,
        totalSpend: 99.6,
        paymentStatus: "paid",
      };
      expect(hasActiveAdPaymentCoverage(dustAd)).toBe(false);
      expect(isAdEligibleForPublicProjection(dustAd)).toBe(false);

      const exactOneClickAd = {
        ...dustAd,
        prepaidBalance: 1.0,
        totalSpend: 99.0,
      };
      expect(hasActiveAdPaymentCoverage(exactOneClickAd)).toBe(true);
      expect(isAdEligibleForPublicProjection(exactOneClickAd)).toBe(true);
    });

    it("projects safe non-PII trader display snapshot & paymentVerified without leaking private financials", () => {
      const sanitized = sanitizeAdToPublicAd("ad-paid-1", {
        title: "Apex Plumbing Ltd",
        description: "24/7 Boiler & Leak Repair",
        isActive: true,
        approvalStatus: "approved",
        billingCycle: "fixed_banner",
        isTraderAd: true,
        paidAmountGbp: 35,
        totalCost: 35,
        endDate: futureDate,
        paymentStatus: "paid",
        advertiserUid: "secret-uid-123",
        prepaidBalance: 99,
        totalBudget: 500,
        costPerDisplay: 0.85,
        autoTopUpEnabled: true,
        postcodeArea: "SW3",
        lat: 51.49,
        lng: -0.16,
        promotionRadius: 15,
        avatarUrl: "https://example.com/avatar.jpg",
        businessName: "Apex Plumbing Ltd",
        primaryTrade: "Plumbing & Heating",
        rating: 4.9,
        totalReviews: 42,
        callOutFee: 65,
        isAvailableForEmergency: true,
      });

      expect(sanitized.paymentVerified).toBe(true);
      expect(sanitized.hasAvailableBudget).toBe(true);
      expect(sanitized.avatarUrl).toBe("https://example.com/avatar.jpg");
      expect(sanitized.primaryTrade).toBe("Plumbing & Heating");
      expect(sanitized.rating).toBe(4.9);
      expect(sanitized.totalReviews).toBe(42);
      expect(sanitized.postcodeArea).toBe("SW3");
      expect((sanitized as any).advertiserUid).toBeUndefined();
      expect((sanitized as any).prepaidBalance).toBeUndefined();
      expect((sanitized as any).totalBudget).toBeUndefined();
      expect((sanitized as any).costPerDisplay).toBeUndefined();
      expect((sanitized as any).autoTopUpEnabled).toBeUndefined();
    });
  });

  describe("2. Paid Banner Creation, Geo Snapshot & Ledger Audit Trail", () => {
    it("deducts adWalletBalance, stamps paid metadata & trader snapshot, and writes ad_billing_events", async () => {
      const db = createInMemoryDb({
        "users/trader-1": {
          name: "Sam Sparks",
          businessName: "Sparks Electrical Ltd",
          isVerified: true,
          adWalletBalance: 50,
          postcode: "SW3 4AA",
          lat: 51.49,
          lng: -0.16,
          primaryTrade: "Electrical",
          rating: 4.8,
          totalReviews: 19,
          avatarUrl: "https://example.com/sparks.png",
          isAvailableForEmergency: true,
        },
      });

      const res = await createBannerAdCommand({
        db,
        authUid: "trader-1",
        headline: "Certified EICR & Rewiring Experts",
        durationDays: 7,
        targetCategories: ["Electrical"],
      });

      expect(res.success).toBe(true);
      expect(res.totalCost).toBe(14);
      expect(db._store.get("users/trader-1").adWalletBalance).toBe(36);
      expect(res.approvalStatus).toBe("pending_review");

      const createdAd = db._store.get(`advertisements/${res.adId}`);
      expect(createdAd.paymentStatus).toBe("paid");
      expect(createdAd.paidAmountGbp).toBe(14);
      expect(createdAd.paymentSource).toBe("ad_wallet");
      expect(createdAd.postcodeArea).toBe("SW3");
      expect(createdAd.lat).toBe(51.49);
      expect(createdAd.lng).toBe(-0.16);
      expect(createdAd.primaryTrade).toBe("Electrical");
      expect(createdAd.rating).toBe(4.8);
      expect(createdAd.totalReviews).toBe(19);
      expect(createdAd.targetProfileId).toBe("trader-1");

      // Not yet in public_ads until approved
      expect(db._store.has(`public_ads/${res.adId}`)).toBe(false);

      // Ledger record written
      const ledgerEntries = [...db._store.entries()].filter(([k]) => k.startsWith("ad_billing_events/"));
      expect(ledgerEntries.length).toBe(1);
      expect(ledgerEntries[0][1].eventType).toBe("banner_purchase");
      expect(ledgerEntries[0][1].amount).toBe(14);
    });
  });

  describe("3. Moderation: Duration Shift on Approval, Payment Gate & Idempotent Rejection Refund", () => {
    it("grants full paid duration from first approval and publishes verified public_ads", async () => {
      const oldCreated = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
      const oldEnd = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000).toISOString();
      const db = createInMemoryDb({
        "users/trader-1": {
          isVerified: true,
          adWalletBalance: 15,
          primaryTrade: "Electrical",
          rating: 4.9,
          totalReviews: 25,
        },
        "advertisements/ad-banner-1": {
          advertiserUid: "trader-1",
          title: "Sparks Electrical Ltd",
          description: "24/7 Emergency Electrician",
          billingCycle: "fixed_banner",
          isTraderAd: true,
          durationDays: 7,
          totalCost: 35,
          paidAmountGbp: 35,
          paymentStatus: "paid",
          approvalStatus: "pending_review",
          isActive: false,
          startDate: oldCreated,
          endDate: oldEnd,
        },
      });

      const beforeMs = Date.now();
      const res = await moderateAdCommand({
        db,
        adminUid: "admin-1",
        adId: "ad-banner-1",
        decision: "approve",
      });

      expect(res.success).toBe(true);
      expect(res.approvalStatus).toBe("approved");
      expect(res.isActive).toBe(true);

      const ad = db._store.get("advertisements/ad-banner-1");
      const newEndMs = Date.parse(ad.endDate);
      const expectedMinEndMs = beforeMs + 6.9 * 24 * 60 * 60 * 1000;
      expect(newEndMs).toBeGreaterThan(expectedMinEndMs);
      expect(ad.activatedAt).toBeTruthy();

      const pub = db._store.get("public_ads/ad-banner-1");
      expect(pub).toBeDefined();
      expect(pub.paymentVerified).toBe(true);
      expect(pub.isActive).toBe(true);
    });

    it("blocks activation on approval when CPC campaign has £0 unpaid balance", async () => {
      const db = createInMemoryDb({
        "users/trader-2": { isVerified: true },
        "advertisements/ad-unpaid-cpc": {
          advertiserUid: "trader-2",
          title: "Unfunded Campaign",
          billingCycle: "prepaid",
          isTraderAd: true,
          prepaidBalance: 0,
          costPerDisplay: 1.0,
          paymentStatus: "unpaid",
          approvalStatus: "pending_review",
          isActive: false,
        },
      });

      const res = await moderateAdCommand({
        db,
        adminUid: "admin-1",
        adId: "ad-unpaid-cpc",
        decision: "approve",
      });

      expect(res.approvalStatus).toBe("approved");
      expect(res.isActive).toBe(false);
      const ad = db._store.get("advertisements/ad-unpaid-cpc");
      expect(ad.pauseReason).toBe("awaiting_payment");
      expect(db._store.has("public_ads/ad-unpaid-cpc")).toBe(false);
    });

    it("atomically refunds paid fixed_banner to adWalletBalance on rejection — and never double-refunds", async () => {
      const db = createInMemoryDb({
        "users/trader-3": {
          isVerified: true,
          adWalletBalance: 10,
        },
        "advertisements/ad-reject-1": {
          advertiserUid: "trader-3",
          title: "Rejected Banner",
          billingCycle: "fixed_banner",
          isTraderAd: true,
          durationDays: 7,
          totalCost: 35,
          paidAmountGbp: 35,
          paymentStatus: "paid",
          approvalStatus: "pending_review",
          isActive: false,
        },
      });

      const first = await moderateAdCommand({
        db,
        adminUid: "admin-1",
        adId: "ad-reject-1",
        decision: "reject",
        reason: "Unverified trade claim",
      });
      expect(first.approvalStatus).toBe("rejected");
      expect(first.isActive).toBe(false);
      expect(db._store.get("users/trader-3").adWalletBalance).toBe(45);
      expect(db._store.get("advertisements/ad-reject-1").paymentStatus).toBe("refunded");
      expect(db._store.get("advertisements/ad-reject-1").refundedOnRejection).toBe(true);

      // Repeat reject call must NOT double-refund
      await moderateAdCommand({
        db,
        adminUid: "admin-1",
        adId: "ad-reject-1",
        decision: "reject",
        reason: "Duplicate reject",
      });
      expect(db._store.get("users/trader-3").adWalletBalance).toBe(45);
    });
  });

  describe("4. Toggle Activation Payment Enforcement & Atomic Deletion", () => {
    it("blocks non-admin toggle activation when paymentStatus is unpaid/refunded or prepaid balance < CPC", async () => {
      const db = createInMemoryDb({
        "advertisements/ad-refunded": {
          advertiserUid: "trader-1",
          approvalStatus: "approved",
          billingCycle: "fixed_banner",
          isTraderAd: true,
          paidAmountGbp: 35,
          paymentStatus: "refunded",
          endDate: new Date(Date.now() + 86400000).toISOString(),
          isActive: false,
        },
        "advertisements/ad-dust": {
          advertiserUid: "trader-1",
          approvalStatus: "approved",
          billingCycle: "prepaid",
          isTraderAd: true,
          prepaidBalance: 0.5,
          costPerDisplay: 1.0,
          paymentStatus: "paid",
          isActive: false,
        },
      });

      await expect(
        toggleAdActiveCommand({ db, authUid: "trader-1", adId: "ad-refunded" })
      ).rejects.toThrow(/verified payment/i);

      await expect(
        toggleAdActiveCommand({ db, authUid: "trader-1", adId: "ad-dust" })
      ).rejects.toThrow(/insufficient balance/i);
    });

    it("deleteAdCommand atomically removes both /advertisements and /public_ads and blocks non-owners", async () => {
      const db = createInMemoryDb({
        "advertisements/ad-del-1": {
          advertiserUid: "trader-1",
          title: "My Promo",
          isActive: true,
        },
        "public_ads/ad-del-1": {
          adId: "ad-del-1",
          title: "My Promo",
          isActive: true,
        },
      });

      await expect(
        deleteAdCommand({ db, authUid: "attacker-99", adId: "ad-del-1" })
      ).rejects.toThrow(/Unauthorized/i);

      const res = await deleteAdCommand({ db, authUid: "trader-1", adId: "ad-del-1" });
      expect(res.deleted).toBe(true);
      expect(db._store.has("advertisements/ad-del-1")).toBe(false);
      expect(db._store.has("public_ads/ad-del-1")).toBe(false);
    });
  });

  describe("5. Event Tracking: Impressions, Self-View Filter, Sub-CPC Dust Pause & Auto-Top-Up Signal", () => {
    it("tracks impressions with 60s dedup and excludes advertiser self-impressions", async () => {
      const futureDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
      const db = createInMemoryDb({
        "advertisements/ad-live-1": {
          advertiserUid: "trader-1",
          title: "Live Paid Banner",
          billingCycle: "fixed_banner",
          isTraderAd: true,
          paidAmountGbp: 35,
          totalCost: 35,
          paymentStatus: "paid",
          approvalStatus: "approved",
          isActive: true,
          endDate: futureDate,
          impressions: 0,
        },
      });

      const selfView = await trackSponsoredAdEventCommand({
        db,
        adId: "ad-live-1",
        eventType: "impression",
        viewerUid: "trader-1",
      });
      expect(selfView.tracked).toBe(false);
      expect(selfView.reason).toBe("self_click_ignored");

      const firstView = await trackSponsoredAdEventCommand({
        db,
        adId: "ad-live-1",
        eventType: "impression",
        viewerUid: "homeowner-1",
      });
      expect(firstView.tracked).toBe(true);
      expect(db._store.get("advertisements/ad-live-1").impressions).toBe(1);

      const dupView = await trackSponsoredAdEventCommand({
        db,
        adId: "ad-live-1",
        eventType: "impression",
        viewerUid: "homeowner-1",
      });
      expect(dupView.tracked).toBe(false);
      expect(dupView.reason).toBe("duplicate_throttled");
    });

    it("pauses & retracts prepaid campaign immediately when remaining balance drops below 1 CPC and flags auto-top-up", async () => {
      const db = createInMemoryDb({
        "advertisements/ad-cpc-low": {
          advertiserUid: "trader-1",
          title: "Low Balance CPC",
          billingCycle: "prepaid",
          isTraderAd: true,
          prepaidBalance: 1.5,
          costPerDisplay: 1.0,
          totalBudget: 100,
          totalSpend: 10,
          paymentStatus: "paid",
          approvalStatus: "approved",
          isActive: true,
          autoTopUpEnabled: true,
          autoTopUpThreshold: 5,
          autoTopUpAmount: 25,
          clicks: 0,
        },
        "public_ads/ad-cpc-low": {
          adId: "ad-cpc-low",
          isActive: true,
          paymentVerified: true,
        },
      });

      const res = await trackSponsoredAdEventCommand({
        db,
        adId: "ad-cpc-low",
        eventType: "click",
        viewerUid: "homeowner-2",
      });

      expect(res.tracked).toBe(true);
      expect(res.billed).toBe(true);
      expect(res.chargeAmount).toBe(1);
      expect(res.remainingBalance).toBe(0.5);
      // £0.50 < £1.00 CPC -> MUST pause immediately and retract public_ads
      expect(res.pausedByCap).toBe(true);
      expect(res.shouldTriggerAutoTopUp).toBe(true);
      expect(db._store.get("advertisements/ad-cpc-low").isActive).toBe(false);
      expect(db._store.has("public_ads/ad-cpc-low")).toBe(false);
    });

    it("topUpAdCampaignCommand stamps paid status and requires >= 1 CPC before activating", async () => {
      const db = createInMemoryDb({
        "users/trader-1": { adWalletBalance: 50 },
        "advertisements/ad-cpc-topup": {
          advertiserUid: "trader-1",
          title: "CPC Topup Test",
          billingCycle: "prepaid",
          isTraderAd: true,
          prepaidBalance: 0,
          costPerDisplay: 1.0,
          totalBudget: 0,
          totalSpend: 0,
          paymentStatus: "unpaid",
          approvalStatus: "approved",
          isActive: false,
          pausedByAdvertiser: false,
        },
      });

      const res = await topUpAdCampaignCommand({
        db,
        authUid: "trader-1",
        adId: "ad-cpc-topup",
        amount: 20,
        resumeAfterTopup: true,
      });

      expect(res.success).toBe(true);
      expect(res.prepaidBalance).toBe(20);
      expect(res.isActive).toBe(true);
      expect(db._store.get("advertisements/ad-cpc-topup").paymentStatus).toBe("paid");
      expect(db._store.has("public_ads/ad-cpc-topup")).toBe(true);
    });
  });

  describe("6. Static Security & UI Contract Verification", () => {
    it("firestore.rules blocks client tampering with paymentStatus, paidAmountGbp, placement, targetProfileId, and geo fields", () => {
      const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf-8");
      const adBlockStart = rules.indexOf("match /advertisements/{adId}");
      const adBlock = rules.slice(adBlockStart, adBlockStart + 2500);
      for (const lockedKey of [
        "'paymentStatus'",
        "'paidAmountGbp'",
        "'paymentSource'",
        "'paymentVerified'",
        "'placement'",
        "'targetProfileId'",
        "'promotionRadius'",
        "'dailyDisplayLimit'",
      ]) {
        expect(adBlock).toContain(lockedKey);
      }
    });

    it("PartnerAdvertisement preserves exact min-h-[150px] sm:min-h-[140px] card size, fail-closed paymentVerified check, and 1-tap Get Quote CTA", () => {
      const comp = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/shared/PartnerAdvertisement.tsx"),
        "utf-8"
      );
      expect(comp).toContain("min-h-[150px] sm:min-h-[140px]");
      expect(comp).toContain("ad.paymentVerified !== false");
      expect(comp).toContain("Get Quote");
      expect(comp).toContain("targetTradespersonId");
      expect(comp).toContain('eventType: "impression"');
      // Must NOT fetch 150 public_profiles on every dashboard render
      expect(comp).not.toContain('collection(db, "public_profiles"), limit(150)');
    });
  });
});
