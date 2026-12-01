import { describe, it, expect, beforeEach } from "vitest";
import {
  scoreAndSelectTopPromotedAds,
  fairShuffleByUid,
  traderBelongsToCategory,
} from "../../src/lib/adFairness";
import { matchTraderWithSearchQuery, textContainsTokenMatch } from "../../src/lib/fuzzyMatch";
import {
  clearAdEventDedupCacheForTests,
  createCpcCampaignCommand,
  moderateAdCommand,
  trackSponsoredAdEventCommand,
} from "../../src/server/adEngine";
import {
  hasReachedDailyAdCap,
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

  let autoCounter = 0;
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

describe("Find a Trader Search-Feed Promoted Profiles — Fairness, Matching & Anti-Abuse Hardening", () => {
  beforeEach(() => {
    clearAdEventDedupCacheForTests();
  });

  describe("1. Fair 15-Minute Rotation & 1-Slot-Per-Trader Cap", () => {
    it("genuinely rotates Top 3 slots across all eligible paying traders across 15-min buckets", () => {
      const futureDate = new Date(Date.now() + 14 * 86400000).toISOString();
      const tradersMap = new Map<string, any>();
      const ads: any[] = [];

      for (let i = 1; i <= 8; i++) {
        const uid = `trader-fair-${i}`;
        tradersMap.set(uid, {
          uid,
          name: `Pro Plumber ${i}`,
          trades: ["Plumbing & Heating"],
          rating: 4.8,
          verificationStatus: "verified",
          postcode: "SW3 4AA",
          lat: 51.49,
          lng: -0.16,
        });
        ads.push({
          id: `ad-fair-${i}`,
          targetProfileId: uid,
          title: `Pro Plumber ${i}`,
          description: "Boiler service & leak repairs",
          placement: "search_feed",
          targetRole: "homeowner",
          targetCategories: ["Plumbing & Heating"],
          promotionRadius: "20",
          isActive: true,
          approvalStatus: "approved",
          hasAvailableBudget: true,
          paymentVerified: true,
          endDate: futureDate,
          deliveryCount: 10,
        });
      }

      const seenInSlot1 = new Set<string>();
      const seenInTop3 = new Set<string>();
      const baseMs = Date.UTC(2026, 10, 30, 8, 0, 0);

      for (let bucket = 0; bucket < 32; bucket++) {
        const top = scoreAndSelectTopPromotedAds({
          ads,
          tradespeopleByUid: tradersMap,
          viewerRole: "homeowner",
          selectedCategory: "Plumbing & Heating",
          viewerPostcode: "SW3 1AA",
          nowMs: baseMs + bucket * 15 * 60 * 1000,
          maxSlots: 3,
          bucketMinutes: 15,
          matchTraderSearch: (tp, q) => matchTraderWithSearchQuery(tp, q, []),
          textTokenMatch: textContainsTokenMatch,
        });
        expect(top.length).toBe(3);
        seenInSlot1.add(top[0].uid);
        top.forEach((c) => seenInTop3.add(c.uid));
      }

      // Every trader should appear in Top 3, and multiple different traders should win Slot #1
      expect(seenInTop3.size).toBe(8);
      expect(seenInSlot1.size).toBeGreaterThanOrEqual(5);
    });

    it("enforces max 1 promoted slot per trader UID even when one trader creates 3 active campaigns", () => {
      const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
      const tradersMap = new Map<string, any>([
        ["greedy-trader", { uid: "greedy-trader", name: "Greedy Electric", trades: ["Electrical"], rating: 5.0, postcode: "SW3 1AA" }],
        ["fair-trader-2", { uid: "fair-trader-2", name: "Spark Two", trades: ["Electrical"], rating: 4.9, postcode: "SW3 2AA" }],
      ]);

      const ads = [
        { id: "ad-g1", targetProfileId: "greedy-trader", title: "Camp 1", description: "Rewiring", placement: "search_feed", isActive: true, approvalStatus: "approved", hasAvailableBudget: true, paymentVerified: true, endDate: futureDate },
        { id: "ad-g2", targetProfileId: "greedy-trader", title: "Camp 2", description: "EICR", placement: "search_feed", isActive: true, approvalStatus: "approved", hasAvailableBudget: true, paymentVerified: true, endDate: futureDate },
        { id: "ad-g3", targetProfileId: "greedy-trader", title: "Camp 3", description: "Fusebox", placement: "search_feed", isActive: true, approvalStatus: "approved", hasAvailableBudget: true, paymentVerified: true, endDate: futureDate },
        { id: "ad-f2", targetProfileId: "fair-trader-2", title: "Spark Two", description: "Electrical", placement: "search_feed", isActive: true, approvalStatus: "approved", hasAvailableBudget: true, paymentVerified: true, endDate: futureDate },
      ];

      const selected = scoreAndSelectTopPromotedAds({
        ads,
        tradespeopleByUid: tradersMap,
        viewerRole: "homeowner",
        selectedCategory: "Electrical",
        matchTraderSearch: (tp, q) => matchTraderWithSearchQuery(tp, q, []),
        textTokenMatch: textContainsTokenMatch,
      });

      expect(selected.length).toBe(2);
      expect(new Set(selected.map((s) => s.uid)).size).toBe(2);
    });

    it("fairShuffleByUid uses full UID hash instead of single first character", () => {
      const items = [
        { uid: "samePrefix_alpha" },
        { uid: "samePrefix_beta" },
        { uid: "samePrefix_gamma" },
        { uid: "samePrefix_delta" },
      ];
      const baseMs = Date.UTC(2026, 10, 30, 10, 0, 0);
      const firstWinners = new Set<string>();
      for (let i = 0; i < 16; i++) {
        const res = fairShuffleByUid(items, baseMs + i * 15 * 60 * 1000, 15);
        firstWinners.add(res[0].uid);
      }
      expect(firstWinners.size).toBeGreaterThanOrEqual(3);
    });
  });

  describe("2. Matching Precision: Description Keywords, Anti-Category-Hijacking, Explicit Postcode & targetRole", () => {
    const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();

    it("matches typed search words against ad.description and blocks category hijacking", () => {
      const tradersMap = new Map<string, any>([
        ["plumber-1", { uid: "plumber-1", name: "Bob Pipes", primaryTrade: "Plumbing & Heating", trades: ["Plumbing & Heating"], rating: 4.9, postcode: "SW3 1AA" }],
        ["painter-hijack", { uid: "painter-hijack", name: "Pete Paint", primaryTrade: "Painting & Decorating", trades: ["Painting & Decorating"], rating: 5.0, postcode: "SW3 1AA" }],
      ]);

      const ads = [
        {
          id: "ad-plumber",
          targetProfileId: "plumber-1",
          title: "Bob Pipes Ltd",
          description: "Specialist underfloor heating & Worcester Bosch servicing",
          placement: "search_feed",
          targetCategories: ["Plumbing & Heating"],
          isActive: true,
          approvalStatus: "approved",
          hasAvailableBudget: true,
          paymentVerified: true,
          endDate: futureDate,
        },
        {
          id: "ad-hijack",
          targetProfileId: "painter-hijack",
          title: "Pete Paint",
          description: "Trying to hijack plumbing category",
          placement: "search_feed",
          targetCategories: ["Plumbing & Heating"],
          isActive: true,
          approvalStatus: "approved",
          hasAvailableBudget: true,
          paymentVerified: true,
          endDate: futureDate,
        },
      ];

      // Matches keyword that only exists in ad.description ("Worcester")
      const byDescription = scoreAndSelectTopPromotedAds({
        ads,
        tradespeopleByUid: tradersMap,
        viewerRole: "homeowner",
        searchQuery: "Worcester",
        selectedCategory: "Plumbing & Heating",
        matchTraderSearch: (tp, q) => matchTraderWithSearchQuery(tp, q, []),
        textTokenMatch: textContainsTokenMatch,
      });
      expect(byDescription.map((c) => c.uid)).toEqual(["plumber-1"]);

      // Even without searchQuery, painter-hijack MUST NOT appear under Plumbing & Heating
      const byCategoryOnly = scoreAndSelectTopPromotedAds({
        ads,
        tradespeopleByUid: tradersMap,
        viewerRole: "homeowner",
        selectedCategory: "Plumbing & Heating",
        matchTraderSearch: (tp, q) => matchTraderWithSearchQuery(tp, q, []),
        textTokenMatch: textContainsTokenMatch,
      });
      expect(byCategoryOnly.map((c) => c.uid)).toEqual(["plumber-1"]);
      expect(traderBelongsToCategory({ primaryTrade: "Plumbing & Heating" }, "Plumbing & Heating")).toBe(true);
    });

    it("enforces explicit homeowner postcode filter even on nationwide ads and enforces targetRole", () => {
      const tradersMap = new Map<string, any>([
        ["local-sw3", { uid: "local-sw3", name: "Chelsea Sparks", trades: ["Electrical"], postcode: "SW3 4AA", lat: 51.49, lng: -0.16 }],
        ["edinburgh-nw", { uid: "edinburgh-nw", name: "Edinburgh Nationwide Sparks", trades: ["Electrical"], postcode: "EH1 1AA", lat: 55.95, lng: -3.19 }],
      ]);

      const ads = [
        {
          id: "ad-local",
          targetProfileId: "local-sw3",
          title: "Chelsea Sparks",
          description: "Local electricians",
          placement: "search_feed",
          targetRole: "homeowner",
          promotionRadius: "15",
          isActive: true,
          approvalStatus: "approved",
          hasAvailableBudget: true,
          paymentVerified: true,
          endDate: futureDate,
        },
        {
          id: "ad-far-nationwide",
          targetProfileId: "edinburgh-nw",
          title: "Edinburgh Nationwide",
          description: "Nationwide electricians",
          placement: "search_feed",
          targetRole: "homeowner",
          promotionRadius: "nationwide",
          isActive: true,
          approvalStatus: "approved",
          hasAvailableBudget: true,
          paymentVerified: true,
          endDate: futureDate,
        },
        {
          id: "ad-b2b-only",
          targetProfileId: "local-sw3",
          title: "Trade Only Promo",
          description: "Subcontracting",
          placement: "search_feed",
          targetRole: "tradesperson",
          promotionRadius: "15",
          isActive: true,
          approvalStatus: "approved",
          hasAvailableBudget: true,
          paymentVerified: true,
          endDate: futureDate,
        },
      ];

      // Explicit SW3 filter blocks Edinburgh nationwide ad
      const homeownerRes = scoreAndSelectTopPromotedAds({
        ads,
        tradespeopleByUid: tradersMap,
        viewerRole: "homeowner",
        postcodeFilterEnabled: true,
        postcodeFilterValue: "SW3",
        matchTraderSearch: (tp, q) => matchTraderWithSearchQuery(tp, q, []),
        textTokenMatch: textContainsTokenMatch,
      });
      expect(homeownerRes.map((c) => c.adId)).toEqual(["ad-local"]);

      // Tradesperson viewer sees only the tradesperson-targeted campaign
      const traderRes = scoreAndSelectTopPromotedAds({
        ads,
        tradespeopleByUid: tradersMap,
        viewerRole: "tradesperson",
        postcodeFilterEnabled: true,
        postcodeFilterValue: "SW3",
        matchTraderSearch: (tp, q) => matchTraderWithSearchQuery(tp, q, []),
        textTokenMatch: textContainsTokenMatch,
      });
      expect(traderRes.map((c) => c.adId)).toEqual(["ad-b2b-only"]);
    });
  });

  describe("3. Backend CPC Creation, Upfront Wallet Funding, Anti-Hijacking & Rejection Refunds", () => {
    it("honors budget alias, rejects unauthorized trade category targeting, funds upfront from wallet, and refunds on rejection", async () => {
      const db = createInMemoryDb({
        "users/trader-elec": {
          name: "Volt Pro",
          trades: ["Electrical"],
          primaryTrade: "Electrical",
          subscriptionType: "pro",
          isVerified: true,
          adWalletBalance: 300,
          postcode: "SW3 1AA",
        },
      });

      // Rejects unauthorized cross-trade category targeting
      await expect(
        createCpcCampaignCommand({
          db,
          authUid: "trader-elec",
          title: "Fake Plumber",
          description: "Trying to hijack plumbing",
          placement: "search_feed",
          targetCategories: ["Plumbing & Heating"],
          budget: 250,
        })
      ).rejects.toThrow(/registered on your profile/i);

      // Honors budget: 250 and funds upfront from adWalletBalance
      const created = await createCpcCampaignCommand({
        db,
        authUid: "trader-elec",
        title: "Volt Pro Emergency Electricians",
        description: "EICR, EV chargers & 24/7 fault finding",
        placement: "search_feed",
        targetCategories: ["Electrical"],
        budget: 250,
        fundFromWallet: true,
      });

      expect(created.totalBudget).toBe(250);
      expect(created.prepaidBalance).toBe(250);
      expect(created.paymentStatus).toBe("paid");
      expect(created.fundedUpfront).toBe(true);
      expect(db._store.get("users/trader-elec").adWalletBalance).toBe(50);

      // Rejecting upfront-funded CPC refunds £250 back to adWalletBalance idempotently
      await moderateAdCommand({
        db,
        adminUid: "admin-1",
        adId: created.adId,
        decision: "reject",
        reason: "Needs clearer wording",
      });
      expect(db._store.get("users/trader-elec").adWalletBalance).toBe(300);
      expect(db._store.get(`advertisements/${created.adId}`).prepaidBalance).toBe(0);
      expect(db._store.get(`advertisements/${created.adId}`).paymentStatus).toBe("refunded");

      // Second reject does not double-refund
      await moderateAdCommand({
        db,
        adminUid: "admin-1",
        adId: created.adId,
        decision: "reject",
        reason: "Duplicate",
      });
      expect(db._store.get("users/trader-elec").adWalletBalance).toBe(300);
    });
  });

  describe("4. Persistent 15-Min Click-Fraud Dedup, Daily Cap Retraction & Search-Feed Impressions", () => {
    it("blocks repeat clicks across server restarts via Firestore /ad_click_dedup within 15 minutes and allows after 16 minutes", async () => {
      const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();
      const t0 = new Date(Date.UTC(2026, 10, 30, 12, 0, 0));
      const db = createInMemoryDb({
        "advertisements/ad-cpc-fraud": {
          advertiserUid: "trader-1",
          title: "Trusted Roofer",
          billingCycle: "prepaid",
          isTraderAd: true,
          prepaidBalance: 50,
          costPerDisplay: 1.0,
          totalBudget: 100,
          totalSpend: 0,
          paymentStatus: "paid",
          approvalStatus: "approved",
          isActive: true,
          endDate: futureDate,
          clicks: 0,
          searchFeedClicks: 0,
          dailyClicks: 0,
          dailyDisplayLimit: 100,
          dailyResetDate: "2026-11-30",
        },
      });

      const c1 = await trackSponsoredAdEventCommand({
        db,
        adId: "ad-cpc-fraud",
        eventType: "click",
        placement: "search_feed",
        viewerUid: "competitor-1",
        now: t0,
      });
      expect(c1.tracked).toBe(true);
      expect(c1.chargeAmount).toBe(1);

      // Simulate server restart / second Cloud Run instance by wiping in-memory cache
      clearAdEventDedupCacheForTests();

      // 5 minutes later -> STILL blocked by persistent Firestore ad_click_dedup!
      const c2 = await trackSponsoredAdEventCommand({
        db,
        adId: "ad-cpc-fraud",
        eventType: "click",
        placement: "search_feed",
        viewerUid: "competitor-1",
        now: new Date(t0.getTime() + 5 * 60 * 1000),
      });
      expect(c2.tracked).toBe(false);
      expect(c2.billed).toBe(false);
      expect(c2.reason).toBe("duplicate_throttled");
      expect(db._store.get("advertisements/ad-cpc-fraud").prepaidBalance).toBe(49);

      // 16 minutes later -> legitimate new click is billed
      const c3 = await trackSponsoredAdEventCommand({
        db,
        adId: "ad-cpc-fraud",
        eventType: "click",
        placement: "search_feed",
        viewerUid: "competitor-1",
        now: new Date(t0.getTime() + 16 * 60 * 1000),
      });
      expect(c3.tracked).toBe(true);
      expect(c3.billed).toBe(true);
      expect(db._store.get("advertisements/ad-cpc-fraud").prepaidBalance).toBe(48);
    });

    it("retracts public_ads immediately when dailyDisplayLimit is reached and tracks searchFeedImpressions", async () => {
      const t0 = new Date(Date.UTC(2026, 10, 30, 14, 0, 0));
      const futureDate = new Date(t0.getTime() + 7 * 86400000).toISOString();
      const db = createInMemoryDb({
        "advertisements/ad-daily-cap": {
          advertiserUid: "trader-cap",
          title: "Daily Capped Plumber",
          billingCycle: "prepaid",
          isTraderAd: true,
          prepaidBalance: 50,
          costPerDisplay: 1.0,
          totalBudget: 200,
          totalSpend: 99,
          paymentStatus: "paid",
          approvalStatus: "approved",
          isActive: true,
          endDate: futureDate,
          clicks: 99,
          impressions: 20,
          searchFeedImpressions: 20,
          dailyClicks: 99,
          dailyDisplayLimit: 100,
          dailyResetDate: "2026-11-30",
        },
        "public_ads/ad-daily-cap": {
          id: "ad-daily-cap",
          isActive: true,
          paymentVerified: true,
        },
      });

      // Impression increments searchFeedImpressions
      const imp = await trackSponsoredAdEventCommand({
        db,
        adId: "ad-daily-cap",
        eventType: "impression",
        placement: "search_feed",
        viewerUid: "homeowner-view-1",
        now: t0,
      });
      expect(imp.tracked).toBe(true);
      expect(db._store.get("advertisements/ad-daily-cap").searchFeedImpressions).toBe(21);

      // 100th click hits dailyDisplayLimit -> immediately retracts public_ads!
      const click100 = await trackSponsoredAdEventCommand({
        db,
        adId: "ad-daily-cap",
        eventType: "click",
        placement: "search_feed",
        viewerUid: "homeowner-click-100",
        now: t0,
      });
      expect(click100.tracked).toBe(true);
      expect(click100.pausedByCap).toBe(true);
      expect(db._store.has("public_ads/ad-daily-cap")).toBe(false);

      const adAfter = db._store.get("advertisements/ad-daily-cap");
      expect(hasReachedDailyAdCap(adAfter, t0.getTime())).toBe(true);
      expect(isAdEligibleForPublicProjection(adAfter, t0.getTime())).toBe(false);

      // Sanitized projection carries non-financial deliveryCount for fair pacing
      const pubSample = sanitizeAdToPublicAd("sample", { ...adAfter, dailyClicks: 5 });
      expect(pubSample.deliveryCount).toBe(121);
    });
  });
});
