import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  calculateCanonicalGothamPlan,
  DEFAULT_GOTHAM_PRICING_CONFIG,
  resolveGothamPricingConfig,
} from "../../src/lib/gothamPricing";
import { calculateGothamSaaSPlan } from "../../src/services/subscriptionService";
import {
  calculateGothamSaaSPlanServer,
  resolveAuthoritativeLineItem,
  SERVER_PRICING_CATALOG,
} from "../../src/server/pricingCatalog";
import { resolveTraderSubscriptionTiers } from "../../src/lib/billingSubscriptionHelpers";
import { resolveTier } from "../../src/lib/useEntitlements";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function makeMockFirestore(docs: Record<string, Record<string, any>> = {}) {
  return {
    collection(colName: string) {
      return {
        doc(docId: string) {
          const key = `${colName}/${docId}`;
          const data = docs[key];
          return {
            async get() {
              return {
                exists: Boolean(data),
                data: () => data,
              };
            },
          };
        },
      };
    },
  };
}

describe("Phase 3 Remediation — Quoting, Paid Add-ons, Subscriptions, Escrow & Invoicing", () => {
  describe("P3-01: Shared canonical Gotham B2B SaaS pricing & dead stub removal", () => {
    it("matches client and server chargeAmountPence to the exact penny across all tiers & billing cycles", () => {
      const cases: Array<[number, "monthly" | "annual"]> = [
        [15, "monthly"],
        [15, "annual"], // 15 * 4.50 * 12 * 0.85 = £688.50 (68850p) — previously drifted to £689 on server!
        [100, "monthly"],
        [100, "annual"],
        [250, "monthly"],
        [250, "annual"],
        [1500, "monthly"],
        [1500, "annual"],
      ];

      for (const [doors, cycle] of cases) {
        const clientPlan = calculateGothamSaaSPlan(doors, cycle);
        const serverPlan = calculateGothamSaaSPlanServer(doors, cycle);
        expect(clientPlan.chargeAmountPence).toBe(serverPlan.chargeAmountPence);
        expect(clientPlan.ratePerDoor).toBe(serverPlan.ratePerDoor);
        expect(clientPlan.totalUnits).toBe(serverPlan.doorsCount);
      }

      const fifteenAnnual = calculateCanonicalGothamPlan(15, "annual");
      expect(fifteenAnnual.chargeAmountPence).toBe(68850);
      expect(fifteenAnnual.annualTotal).toBe(688.5);
    });

    it("propagates dynamic Admin globalConfig Gotham overrides identically on client and server", () => {
      const customConfig = {
        paidAddons: {
          gothamSaaS: {
            starterRatePerDoor: 5.0,
            growthRatePerDoor: 3.75,
            enterpriseRatePerDoor: 2.25,
            annualDiscountRate: 0.2,
          },
        },
      };

      const resolved = resolveGothamPricingConfig(customConfig);
      expect(resolved.starterRatePerDoor).toBe(5.0);
      expect(resolved.annualDiscountRate).toBe(0.2);

      const clientPlan = calculateGothamSaaSPlan(200, "annual", customConfig);
      const serverPlan = calculateGothamSaaSPlanServer(200, "annual", customConfig);
      expect(clientPlan.ratePerDoor).toBe(3.75);
      expect(clientPlan.chargeAmountPence).toBe(serverPlan.chargeAmountPence);
      expect(serverPlan.chargeAmountPence).toBe(Math.round(200 * 3.75 * 100 * 12 * 0.8));

      // Invalid values safely fall back to canonical defaults
      const fallback = resolveGothamPricingConfig({
        paidAddons: { gothamSaaS: { starterRatePerDoor: -5, annualDiscountRate: 0.99 } },
      });
      expect(fallback.starterRatePerDoor).toBe(DEFAULT_GOTHAM_PRICING_CONFIG.starterRatePerDoor);
      expect(fallback.annualDiscountRate).toBe(DEFAULT_GOTHAM_PRICING_CONFIG.annualDiscountRate);
    });

    it("removes the dead getSubscriptionStatus stub from subscriptionService.ts", () => {
      const src = readSource("src/services/subscriptionService.ts");
      expect(src).not.toContain("getSubscriptionStatus");
      expect(src).not.toContain("Placeholder logic");
    });
  });

  describe("P3-02: Live Admin sync for tier commissions, quotas, Site Visit Team & Exclusive Leads copy", () => {
    it("rewrites static commission % and monthly quote limits in tier descriptions and features when Admin edits global_tiers", () => {
      const adminEditedGlobalTiers = {
        providerModels: {
          one_off_trades: {
            tiers: {
              payg: {
                price: 0,
                commission: 0.04, // Admin lowered 5% -> 4%
                maxQuotes: 20, // Admin raised 10 -> 20
                description: "Start risk-free. 5% Platform Commission.",
                features: ["Up to 10 Quotes / Month", "5% Platform Commission"],
              },
              pro: {
                price: 24.99,
                commission: 2.75, // Percentage format
                maxQuotes: "unlimited",
                features: ["Up to 50 Quotes / Month", "Reduced 3.5% Commission"],
              },
            },
          },
        },
      };

      const tiers = resolveTraderSubscriptionTiers(adminEditedGlobalTiers, null, false);
      const freeTier = tiers.find((t) => t.rawKey === "payg");
      const proTier = tiers.find((t) => t.rawKey === "pro");

      expect(freeTier?.commission).toBe(4);
      expect(freeTier?.description).toBe("Start risk-free. 4% Platform Commission.");
      expect(freeTier?.features).toContain("Up to 20 Quotes / Month");
      expect(freeTier?.features).toContain("4% Platform Commission");

      expect(proTier?.price).toBe(24.99);
      expect(proTier?.commission).toBe(2.75);
      expect(proTier?.features).toContain("Unlimited Quotes");
      expect(proTier?.features).toContain("Reduced 2.75% Commission");
    });

    it("removes hardcoded Site Visit Team (£79/mo) and 30-minute Exclusive Leads copy from BillingManager.tsx", () => {
      const billingSrc = readSource("src/components/BillingManager.tsx");
      expect(billingSrc).not.toContain("Site Visit Team (£79/mo)");
      expect(billingSrc).toContain("siteVisitTeamPriceLabel");
      expect(billingSrc).not.toContain("Get 30-minute advance notifications");
      expect(billingSrc).toContain("exclusiveEarlyMinutes");
    });
  });

  describe("P3-03: Full AnyTrader paid-product checkout matrix & entitlement parity", () => {
    it("resolves authoritative pricing for all AnyTrader catalog products while ignoring tampered client unit_amount", async () => {
      const mockDb = makeMockFirestore({
        "users/trader_1": {
          uid: "trader_1",
          role: "tradesperson",
          tier: "payg",
          subscriptionStatus: "active",
        },
        "platform_config/global": {
          paidAddons: {
            bookkeeping: { enabled: true, monthlyPriceGbp: 9.99 },
            siteVisit: { enabled: true, soloPriceGbp: 19, proPriceGbp: 39, teamPriceGbp: 79 },
          },
        },
      });

      const directProducts: Array<{ body: any; expectedPence: number }> = [
        {
          body: { priceId: "price_pro", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_pro.amountPence,
        },
        {
          body: { priceId: "price_premium", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_premium.amountPence,
        },
        {
          body: { priceId: "price_platinum", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_platinum.amountPence,
        },
        {
          body: { priceId: "price_landlord", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_landlord.amountPence,
        },
        {
          body: { priceId: "price_exclusive_leads", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_exclusive_leads.amountPence,
        },
        {
          body: { priceId: "price_video_pro", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_video_pro.amountPence,
        },
        {
          body: { priceId: "price_appointments", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_appointments.amountPence,
        },
        {
          body: { priceId: "price_site_visit_solo", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_site_visit_solo.amountPence,
        },
        {
          body: { priceId: "price_site_visit_pro", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_site_visit_pro.amountPence,
        },
        {
          body: { priceId: "price_site_visit_team", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_site_visit_team.amountPence,
        },
        {
          body: { priceId: "price_bookkeeping_addon", price_data: { unit_amount: 1 } },
          expectedPence: SERVER_PRICING_CATALOG.price_bookkeeping_addon.amountPence,
        },
        {
          body: {
            priceId: "price_gotham_saas",
            price_data: { unit_amount: 1 },
            metadata: { type: "gotham_saas", gothamDoorsCount: "100", gothamBillingCycle: "monthly" },
          },
          expectedPence: 45000,
        },
        {
          body: {
            priceId: "price_ad_wallet_topup",
            price_data: { unit_amount: 1 },
            metadata: { type: "ad_wallet_topup", topupAmount: 50 },
          },
          expectedPence: 5000,
        },
        {
          body: {
            price_data: { unit_amount: 1 },
            metadata: { type: "banner_ad", durationDays: 7 },
          },
          expectedPence: 1400,
        },
      ];

      for (const item of directProducts) {
        const result = await resolveAuthoritativeLineItem(item.body, "trader_1", mockDb);
        expect(result.authoritativeAmountPence).toBe(item.expectedPence);
      }
    });

    it("revokes founding-member Silver entitlements when subscriptionStatus is terminal in useEntitlements.ts", () => {
      expect(
        resolveTier({
          isFoundingMember: true,
          tier: "Free Trial",
          subscriptionStatus: "canceled",
        })
      ).toBe("PAYG");
      expect(
        resolveTier({
          isFoundingMember: true,
          tier: "Free Trial",
          subscriptionStatus: "active",
        })
      ).toBe("Silver Professional");
    });
  });

  describe("P3-04: Zero dead client-computed unit_amount fields in AnyTrader checkout callers", () => {
    it("removes unused client unit_amount from all AnyTrader checkout components", () => {
      const clientCheckoutFiles = [
        "src/components/BillingManager.tsx",
        "src/components/TradesDashboard.tsx",
        "src/components/Portfolio.tsx",
        "src/components/Profile.tsx",
        "src/components/TraderVideoVerificationCard.tsx",
        "src/components/anytrader/GothamHousingPortal.tsx",
        "src/components/TraderAdStudio.tsx",
        "src/components/TradesBannerAdStudio.tsx",
        "src/components/PostJobWizard.tsx",
        "src/components/JobDetails.tsx",
      ];

      for (const relPath of clientCheckoutFiles) {
        const src = readSource(relPath);
        expect(src, `${relPath} still sends client unit_amount`).not.toContain("unit_amount:");
      }
    });
  });
});
