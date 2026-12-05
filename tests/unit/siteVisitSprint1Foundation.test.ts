import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  canSiteVisitRolePerform,
  evaluateSiteVisitAccess,
  hasActiveSiteVisitSubscription,
  isSiteVisitEligibleAccount,
  resolveAllSiteVisitPlanOffers,
  resolveSiteVisitPlanOffer,
} from "../../src/lib/siteVisitEntitlements";
import { resolveAuthoritativeLineItem } from "../../src/server/pricingCatalog";
import { buildSubscriptionLifecyclePatch } from "../../src/server/subscriptionLifecycle";
import { resolveVerifiedSubscriptionTarget } from "../../src/server/stripeSubscriptionGuards";
import { SERVER_OWNED_PROTECTED_KEYS } from "../../src/server/authorization";
import {
  activatePlatinumIncludedSoloCommand,
  assertSiteVisitWritePermitted,
  getSiteVisitEntitlementsCommand,
  startSiteVisitTrialCommand,
  updateSiteVisitCompanySettingsCommand,
} from "../../src/server/siteVisitFoundation";
import { isProInvoiceUser } from "../../src/services/invoiceService";

function createInMemoryDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, structuredClone(v));
  }

  const makeDocRef = (col: string, id: string) => {
    const key = `${col}/${id}`;
    return {
      id,
      path: key,
      async get() {
        const data = store.get(key);
        return {
          exists: data !== undefined,
          id,
          data: () => (data ? structuredClone(data) : undefined),
        };
      },
      async set(val: Record<string, any>, opts?: { merge?: boolean }) {
        const prev = opts?.merge ? store.get(key) || {} : {};
        store.set(key, structuredClone({ ...prev, ...val }));
      },
      async update(val: Record<string, any>) {
        const prev = store.get(key);
        if (!prev) throw new Error(`Doc ${key} not found`);
        store.set(key, structuredClone({ ...prev, ...val }));
      },
    };
  };

  return {
    store,
    collection(col: string) {
      return {
        doc: (id: string) => makeDocRef(col, id),
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        get: (ref: any) => ref.get(),
        set: (ref: any, val: any, opts?: any) => ref.set(val, opts),
        update: (ref: any, val: any) => ref.update(val),
        create: (ref: any, val: any) => ref.set(val),
      };
      return fn(tx);
    },
  };
}

describe("Site Visit to Invoice — Sprint 1 Commercial Foundation & Security", () => {
  describe("1. Strict AnyTrader Tradesperson & Trade Business Eligibility Gate", () => {
    it("allows AnyTrader tradespeople, contractors, consultants, and trade businesses", () => {
      expect(isSiteVisitEligibleAccount({ role: "tradesperson" })).toBe(true);
      expect(isSiteVisitEligibleAccount({ role: "contractor" })).toBe(true);
      expect(isSiteVisitEligibleAccount({ role: "consultant" })).toBe(true);
      expect(isSiteVisitEligibleAccount({ role: "business", businessLayer: "trades" })).toBe(true);
    });

    it("strictly blocks homeowners, landlords, property-only businesses, AnyRoller drivers/passengers, anonymous, and disabled users", () => {
      expect(isSiteVisitEligibleAccount({ role: "homeowner" })).toBe(false);
      expect(isSiteVisitEligibleAccount({ role: "landlord" })).toBe(false);
      expect(isSiteVisitEligibleAccount({ role: "business", businessLayer: "properties" })).toBe(false);
      expect(isSiteVisitEligibleAccount({ role: "driver" })).toBe(false);
      expect(isSiteVisitEligibleAccount({ role: "fleet_driver" })).toBe(false);
      expect(isSiteVisitEligibleAccount({ role: "passenger" })).toBe(false);
      expect(isSiteVisitEligibleAccount({ role: "tradesperson", portal: "rides" })).toBe(false);
      expect(isSiteVisitEligibleAccount({ role: "tradesperson", isAnonymous: true })).toBe(false);
      expect(isSiteVisitEligibleAccount({ role: "tradesperson", isDisabled: true })).toBe(false);
    });
  });

  describe("2. Dynamic Pricing, Gold/Platinum Discounts & Admin Overrides", () => {
    it("applies standard rates (£19 / £39 / £79) for Free PAYG and Silver Professional traders", () => {
      const paygOffers = resolveAllSiteVisitPlanOffers({ role: "tradesperson", tier: "payg" });
      expect(paygOffers.map((o) => o.effectiveMonthlyPriceGbp)).toEqual([19, 39, 79]);
      expect(paygOffers.every((o) => o.discountPct === 0)).toBe(true);

      const silverOffers = resolveAllSiteVisitPlanOffers({
        role: "tradesperson",
        tier: "pro",
        subscriptionStatus: "active",
      });
      expect(silverOffers.map((o) => o.effectiveMonthlyPriceGbp)).toEqual([19, 39, 79]);
    });

    it("applies 25% Gold Elite member discount (£14.25 / £29.25 / £59.25)", () => {
      const goldOffers = resolveAllSiteVisitPlanOffers({
        role: "tradesperson",
        tier: "premium",
        subscriptionStatus: "active",
      });
      expect(goldOffers.map((o) => o.effectiveMonthlyPriceGbp)).toEqual([14.25, 29.25, 59.25]);
      expect(goldOffers.every((o) => o.discountPct === 25)).toBe(true);
    });

    it("grants Platinum Enterprise Solo included (£0/mo) and 40% off Pro (£23.40) & Team (£47.40)", () => {
      const platOffers = resolveAllSiteVisitPlanOffers({
        role: "business",
        tier: "platinum",
        subscriptionStatus: "active",
      });
      expect(platOffers[0].effectiveMonthlyPriceGbp).toBe(0);
      expect(platOffers[0].includedViaPlatinum).toBe(true);
      expect(platOffers[1].effectiveMonthlyPriceGbp).toBe(23.4);
      expect(platOffers[1].discountPct).toBe(40);
      expect(platOffers[2].effectiveMonthlyPriceGbp).toBe(47.4);
      expect(platOffers[2].discountPct).toBe(40);
    });

    it("respects live Admin Control Panel pricing and discount overrides", () => {
      const customConfig = {
        paidAddons: {
          siteVisit: {
            enabled: true,
            soloPriceGbp: 24,
            proPriceGbp: 48,
            teamPriceGbp: 90,
            goldDiscountPct: 20,
            platinumSoloIncluded: false,
            platinumDiscountPct: 35,
          },
        },
      };
      const goldSolo = resolveSiteVisitPlanOffer(
        "solo",
        { role: "tradesperson", tier: "premium", subscriptionStatus: "active" },
        customConfig
      );
      expect(goldSolo.effectiveMonthlyPriceGbp).toBe(19.2); // 24 * 0.8

      const platSolo = resolveSiteVisitPlanOffer(
        "solo",
        { role: "tradesperson", tier: "platinum", subscriptionStatus: "active" },
        customConfig
      );
      expect(platSolo.includedViaPlatinum).toBe(false);
      expect(platSolo.effectiveMonthlyPriceGbp).toBe(15.6); // 24 * 0.65
    });

    it("enforces server-authoritative checkout pricing & blocks ineligible callers or client price tampering", async () => {
      const db = createInMemoryDb({
        "users/gold_trader": {
          role: "tradesperson",
          tier: "premium",
          subscriptionStatus: "active",
        },
        "users/plat_trader": {
          role: "tradesperson",
          tier: "platinum",
          subscriptionStatus: "active",
        },
        "users/homeowner_1": {
          role: "homeowner",
        },
        "users/driver_1": {
          role: "driver",
        },
      });

      // Gold trader attempting to tamper price down to £1 gets authoritative £29.25 (2925p) for Pro
      const goldPro = await resolveAuthoritativeLineItem(
        {
          priceId: "price_site_visit_pro",
          price_data: { unit_amount: 100 },
        },
        "gold_trader",
        db
      );
      expect(goldPro.authoritativeAmountPence).toBe(2925);
      expect(goldPro.metadata.siteVisitPlan).toBe("pro");
      expect(goldPro.metadata.appliedDiscountPct).toBe("25");

      // Platinum trader purchasing Solo is directed to £0 included activation instead of Stripe Checkout
      await expect(
        resolveAuthoritativeLineItem({ priceId: "price_site_visit_solo" }, "plat_trader", db)
      ).rejects.toThrow(/already included at £0\/mo/i);

      // Homeowner and Driver are strictly rejected
      await expect(
        resolveAuthoritativeLineItem({ priceId: "price_site_visit_solo" }, "homeowner_1", db)
      ).rejects.toThrow(/exclusively available/i);
      await expect(
        resolveAuthoritativeLineItem({ priceId: "price_site_visit_solo" }, "driver_1", db)
      ).rejects.toThrow(/exclusively available/i);
    });
  });

  describe("3. Atomic 28-Day No-Card Trial, Platinum Included Solo & Read-Only Lock", () => {
    it("starts a single 28-day trial (10-invoice cap), blocks re-trial, and enforces read-only lock on expiry or cap", async () => {
      const startMs = Date.UTC(2026, 11, 1, 10, 0, 0);
      const db = createInMemoryDb({
        "users/trader_1": {
          role: "tradesperson",
          tier: "payg",
        },
      });

      const started = await startSiteVisitTrialCommand({ db, uid: "trader_1", nowMs: startMs });
      expect(started.success).toBe(true);
      expect(started.invoiceLimit).toBe(10);
      expect(started.seatLimit).toBe(3);
      expect(started.access.isTrial).toBe(true);
      expect(started.access.canCreateVisitOrInvoice).toBe(true);
      expect(started.access.trialDaysRemaining).toBe(28);

      // Second trial attempt strictly rejected (one trial per account forever)
      await expect(
        startSiteVisitTrialCommand({ db, uid: "trader_1", nowMs: startMs + 1000 })
      ).rejects.toThrow(/already been used/i);

      // Simulate reaching 10-invoice trial cap -> read-only lock active, historical records readable
      const userData = db.store.get("users/trader_1")!;
      userData.siteVisitInvoicesCreatedThisPeriod = 10;
      const capEval = evaluateSiteVisitAccess(userData, null, startMs + 2 * 86400_000);
      expect(capEval.isReadOnlyLocked).toBe(true);
      expect(capEval.lockReason).toBe("trial_cap_reached");
      expect(capEval.canCreateVisitOrInvoice).toBe(false);
      expect(capEval.canReadHistoricalRecords).toBe(true);

      await expect(
        assertSiteVisitWritePermitted({ db, businessId: "trader_1", nowMs: startMs + 2 * 86400_000 })
      ).rejects.toThrow(/10-invoice trial cap/i);

      // Simulate Day 29 expiry with < 10 invoices -> read-only lock active
      userData.siteVisitInvoicesCreatedThisPeriod = 3;
      const expiredEval = evaluateSiteVisitAccess(userData, null, startMs + 29 * 86400_000);
      expect(expiredEval.isReadOnlyLocked).toBe(true);
      expect(expiredEval.lockReason).toBe("trial_expired");
      expect(expiredEval.canReadHistoricalRecords).toBe(true);
    });

    it("activates Platinum included Solo (£0/mo) and revokes cleanly if Platinum membership ends", async () => {
      const db = createInMemoryDb({
        "users/plat_biz": {
          role: "business",
          businessLayer: "trades",
          tier: "platinum",
          subscriptionStatus: "active",
        },
      });

      const res = await activatePlatinumIncludedSoloCommand({ db, uid: "plat_biz" });
      expect(res.success).toBe(true);
      expect(res.access.activePlan).toBe("solo");
      expect(res.access.isIncludedViaPlatinum).toBe(true);
      expect(res.access.canCreateVisitOrInvoice).toBe(true);

      // If Platinum subscription is cancelled, included Solo transitions to read-only lock
      const userData = db.store.get("users/plat_biz")!;
      userData.subscriptionStatus = "canceled";
      const downgraded = evaluateSiteVisitAccess(userData, null);
      expect(downgraded.isEntitled).toBe(false);
      expect(downgraded.isReadOnlyLocked).toBe(true);
      expect(downgraded.canReadHistoricalRecords).toBe(true);
    });

    it("enforces company settings validation (HMRC VAT guard & paid-only overage opt-in)", async () => {
      const db = createInMemoryDb({
        "users/trader_vat": {
          role: "tradesperson",
          vatRegistered: false,
          siteVisitPlan: "trial",
          siteVisitStatus: "trialing",
          siteVisitTrialEndsAt: new Date(Date.now() + 10 * 86400_000).toISOString(),
        },
      });

      await expect(
        updateSiteVisitCompanySettingsCommand({
          db,
          uid: "trader_vat",
          payload: { defaultVatScheme: "standard" },
        })
      ).rejects.toThrow(/HMRC VAT/i);

      await expect(
        updateSiteVisitCompanySettingsCommand({
          db,
          uid: "trader_vat",
          payload: { siteVisitOverageEnabled: true },
        })
      ).rejects.toThrow(/active paid Stripe subscription/i);

      const saved = await updateSiteVisitCompanySettingsCommand({
        db,
        uid: "trader_vat",
        payload: { invoicePrefix: "SV-26-", paymentTermsDays: 30, invoiceFooter: "Thanks!" },
      });
      expect(saved.companySettings.invoicePrefix).toBe("SV-26-");
      expect(saved.companySettings.paymentTermsDays).toBe(30);
      expect(saved.companySettings.nextInvoiceNumber).toBe(1);
    });

    it("returns full entitlement state for eligible traders and ineligible state for homeowners", async () => {
      const db = createInMemoryDb({
        "users/t1": { role: "tradesperson", tier: "payg" },
        "users/h1": { role: "homeowner" },
      });
      const traderResp = await getSiteVisitEntitlementsCommand({ db, uid: "t1" });
      expect(traderResp.eligible).toBe(true);
      expect(traderResp.offers).toHaveLength(3);

      const homeResp = await getSiteVisitEntitlementsCommand({ db, uid: "h1" });
      expect(homeResp.eligible).toBe(false);
      expect(homeResp.offers).toHaveLength(0);
    });
  });

  describe("4. Existing Invoicing Alignment, Team Sub-Roles, Lifecycle & Security Rules", () => {
    it("aligns Pro Branded Invoicing entitlement (isProInvoiceUser) with active Site Visit trial/paid plans", () => {
      const freeWithTrial = {
        role: "tradesperson",
        tier: "payg",
        siteVisitPlan: "trial",
        siteVisitStatus: "trialing",
        siteVisitTrialEndsAt: new Date(Date.now() + 7 * 86400_000).toISOString(),
      };
      expect(hasActiveSiteVisitSubscription(freeWithTrial)).toBe(true);
      expect(isProInvoiceUser(freeWithTrial)).toBe(true);

      const freeWithExpiredTrial = {
        ...freeWithTrial,
        siteVisitTrialEndsAt: new Date(Date.now() - 86400_000).toISOString(),
      };
      expect(hasActiveSiteVisitSubscription(freeWithExpiredTrial)).toBe(false);
      expect(isProInvoiceUser(freeWithExpiredTrial)).toBe(false);
    });

    it("enforces business team operational sub-role matrix", () => {
      expect(canSiteVisitRolePerform("owner", "manage_billing")).toBe(true);
      expect(canSiteVisitRolePerform("office_admin", "manage_billing")).toBe(false);
      expect(canSiteVisitRolePerform("office_admin", "approve_send_void_invoice")).toBe(true);
      expect(canSiteVisitRolePerform("engineer", "create_site_visit")).toBe(true);
      expect(canSiteVisitRolePerform("engineer", "approve_send_void_invoice")).toBe(false);
      expect(canSiteVisitRolePerform("accountant", "export_accounting")).toBe(true);
      expect(canSiteVisitRolePerform("accountant", "create_site_visit")).toBe(false);
    });

    it("protects all siteVisit* fields from mass-assignment and supports Stripe cancel/reactivate lifecycle", () => {
      expect(SERVER_OWNED_PROTECTED_KEYS.has("siteVisitPlan")).toBe(true);
      expect(SERVER_OWNED_PROTECTED_KEYS.has("siteVisitStatus")).toBe(true);
      expect(SERVER_OWNED_PROTECTED_KEYS.has("siteVisitTrialConsumedAt")).toBe(true);
      expect(SERVER_OWNED_PROTECTED_KEYS.has("siteVisitInvoiceLimit")).toBe(true);

      const activePatch = buildSubscriptionLifecyclePatch("site_visit", {
        status: "active",
        cancel_at_period_end: false,
        current_period_end: Math.floor(Date.now() / 1000) + 86400 * 30,
      });
      expect(activePatch.hasSiteVisitAddon).toBe(true);
      expect(activePatch.siteVisitStatus).toBe("active");

      const deletedPatch = buildSubscriptionLifecyclePatch("site_visit", { status: "canceled" }, true);
      expect(deletedPatch.hasSiteVisitAddon).toBe(false);
      expect(deletedPatch.siteVisitPlan).toBe("none");

      const verified = resolveVerifiedSubscriptionTarget({
        userData: {
          siteVisitSubscriptionId: "sub_sv_123",
          siteVisitStatus: "active",
          siteVisitCancelAtPeriodEnd: false,
        },
        requestedType: "site_visit",
        action: "cancel",
      });
      expect(verified.subscriptionType).toBe("site_visit");
      expect(verified.subscriptionId).toBe("sub_sv_123");
    });

    it("verifies hardened Firestore & Storage rules protect all Site Visit collections and unified invoices", () => {
      const firestoreRules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
      const storageRules = fs.readFileSync(path.resolve("storage.rules"), "utf8");

      expect(firestoreRules).toContain("function isSiteVisitBusinessMember(businessId)");
      expect(firestoreRules).toContain("match /site_visit_team_members/{membershipId}");
      expect(firestoreRules).toContain("match /site_visit_customers/{customerId}");
      expect(firestoreRules).toContain("match /price_book_items/{itemId}");
      expect(firestoreRules).toContain("match /site_visits/{visitId}");
      expect(firestoreRules).toContain("match /invoice_payments/{paymentId}");
      expect(firestoreRules).toContain("match /whatsapp_consents/{consentId}");
      expect(firestoreRules).toContain("match /integration_connections/{connectionId}");
      expect(firestoreRules).toContain("request.resource.data.get('source', 'manual') != 'site_visit'");

      expect(storageRules).toContain("function isSiteVisitBusinessMemberInNamedDb(businessId)");
      expect(storageRules).toContain("match /site_visits/{businessId}/{visitId}/{allPaths=**}");
    });
  });
});
