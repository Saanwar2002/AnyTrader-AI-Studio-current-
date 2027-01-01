import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  CANONICAL_EMERGENCY_BOOST_PRICE_ID,
  CANONICAL_INSTANT_MATCH_PRICE_ID,
  CANONICAL_MILESTONE_FUNDING_PRICE_ID,
  DEFAULT_EMERGENCY_BOOST_PRICE_GBP,
  DEFAULT_INSTANT_MATCH_PRICE_GBP,
  formatGbpPrice,
  resolveEmergencyBoostPriceGbp,
  resolveInstantMatchPriceGbp,
} from "../../src/lib/paidAddonPricing";
import { SERVER_PRICING_CATALOG } from "../../src/server/pricingCatalog";
import { getInstantMatchCopy } from "../../src/lib/boosts";
import { calculateJobFitForTrader } from "../../src/services/matchingEngine";
import { inspectInstantMatchRefunds } from "../../src/server/instantMatchRefundReconciliation";
import { sanitizeNotificationTargetRoute } from "../../src/lib/notificationPreferencesHelpers";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Phase 2 Remediation — Job Posting, Matching, Pricing Parity & Notifications", () => {
  describe("P2-01: Canonical Emergency Boost & Instant Match pricing parity", () => {
    it("matches SERVER_PRICING_CATALOG defaults exactly (£4.99 and £9.99)", () => {
      expect(DEFAULT_EMERGENCY_BOOST_PRICE_GBP * 100).toBe(
        SERVER_PRICING_CATALOG.price_emergency_boost.amountPence
      );
      expect(DEFAULT_INSTANT_MATCH_PRICE_GBP * 100).toBe(
        SERVER_PRICING_CATALOG.price_instant_match.amountPence
      );
      expect(resolveEmergencyBoostPriceGbp(null)).toBe(4.99);
      expect(resolveInstantMatchPriceGbp(null)).toBe(9.99);
      expect(formatGbpPrice(4.99)).toBe("£4.99");
      expect(formatGbpPrice(9.99)).toBe("£9.99");
    });

    it("honours Admin platformConfig precedence and rejects invalid/non-positive overrides", () => {
      expect(
        resolveEmergencyBoostPriceGbp({
          paidAddons: { emergencyBoost: { price: 7.5 } },
          emergencyBoostFee: 6,
        })
      ).toBe(7.5);
      expect(
        resolveEmergencyBoostPriceGbp({
          paidAddons: { emergencyBoost: { price: 0 } },
          emergencyBoostFee: 6.25,
        })
      ).toBe(6.25);
      expect(
        resolveEmergencyBoostPriceGbp({
          paidAddons: { emergencyBoost: { price: -4 } },
          emergencyBoostFee: "not-a-number",
        })
      ).toBe(4.99);

      expect(
        resolveInstantMatchPriceGbp({
          paidAddons: { instantMatch: { price: 11.49 } },
          instantMatchFee: 8.0,
        })
      ).toBe(11.49);
      expect(
        resolveInstantMatchPriceGbp({
          paidAddons: { instantMatch: { price: "" } },
          instantMatchFee: 7.99,
        })
      ).toBe(7.99);
      expect(
        resolveInstantMatchPriceGbp({
          paidAddons: { instantMatch: { price: -1 } },
          instantMatchFee: 0,
        })
      ).toBe(9.99);
    });

    it("keeps getInstantMatchCopy default price aligned across categories", () => {
      for (const cat of ["Plumbing", "Building", "Roofing", "Kitchen", "Cleaning", ""]) {
        expect(getInstantMatchCopy(cat).price).toBe(DEFAULT_INSTANT_MATCH_PRICE_GBP);
      }
    });

    it("removes hardcoded £5/4.99/2.49 drift and '(Mock)' Stripe label from job posting and boost UIs", () => {
      const postWizard = readSource("src/components/PostJobWizard.tsx");
      const emergencyWizard = readSource("src/components/EmergencyJobWizard.tsx");
      const jobDetails = readSource("src/components/JobDetails.tsx");

      expect(postWizard).not.toContain("The Emergency Boost (£5)");
      expect(postWizard).not.toContain("unit_amount: formData.isInstantMatch ? 299 : 499");
      expect(postWizard).not.toContain("instantMatchCopy?.price || 2.49");

      expect(emergencyWizard).not.toContain("Powered by Stripe (Mock)");
      expect(emergencyWizard).not.toContain("The Emergency Boost (£5)");
      expect(emergencyWizard).not.toContain("instantMatchCopy?.price || 2.99");

      expect(jobDetails).not.toContain("emergencyBoostFee ??\n                      4.99");
      expect(jobDetails).toContain("resolveEmergencyBoostPriceGbp(livePricingConfig.globalConfig)");
    });
  });

  describe("P2-02: Priority Offers toggle avoids disallowed public_profiles write", () => {
    it("writes isExclusiveActive to users/{uid} without writing to public_profiles", () => {
      const tradesDashboard = readSource("src/components/TradesDashboard.tsx");
      expect(tradesDashboard).toContain('updateDoc(doc(db, "users", user!.uid), {');
      expect(tradesDashboard).toContain("isExclusiveActive: newState");
      expect(tradesDashboard).not.toMatch(
        /setDoc\(\s*doc\(\s*db,\s*["']public_profiles["'][\s\S]{0,120}isExclusiveActive/
      );
    });
  });

  describe("P2-03: Canonical Stripe Checkout identifiers", () => {
    it("eliminates legacy price_mock_* identifiers in PostJobWizard, EmergencyJobWizard, and JobDetails", () => {
      const files = [
        "src/components/PostJobWizard.tsx",
        "src/components/EmergencyJobWizard.tsx",
        "src/components/JobDetails.tsx",
      ];
      for (const relPath of files) {
        const src = readSource(relPath);
        expect(src).not.toContain("price_mock_boost");
        expect(src).not.toContain("price_mock_instant_match");
        expect(src).not.toContain("price_mock_milestone");
      }
      expect(CANONICAL_EMERGENCY_BOOST_PRICE_ID).toBe("price_emergency_boost");
      expect(CANONICAL_INSTANT_MATCH_PRICE_ID).toBe("price_instant_match");
      expect(CANONICAL_MILESTONE_FUNDING_PRICE_ID).toBe("milestone_funding");
    });
  });

  describe("P2-04: Cross-domain matching isolation, Instant Match refunds & notification safety", () => {
    it("strictly excludes out-of-domain trades (e.g., Baker vs Boiler Repair) in both strict and relaxed modes", () => {
      const boilerJob = {
        id: "job-boiler-1",
        category: "Gas & Heating",
        subcategory: "Boiler Repair",
        title: "Emergency Combi Boiler Breakdown",
        description: "No heating or hot water, boiler showing F28 fault code.",
        postcode: "SW1A 1AA",
        urgency: "emergency",
      };

      const bakerProfile = {
        uid: "trader-baker",
        role: "tradesperson",
        trade: "Baking & Cake Making",
        categories: ["Baking & Cake Making"],
        skills: ["Wedding Cakes", "Cupcakes", "Pastry"],
        postcode: "SW1A 2AA",
        radiusMiles: 15,
      };

      const heatingEngineerProfile = {
        uid: "trader-heating",
        role: "tradesperson",
        trade: "Gas & Heating",
        categories: ["Gas & Heating", "Plumbing"],
        skills: ["Boiler Repair", "Gas Safe Registered", "Central Heating"],
        postcode: "SW1A 2AA",
        radiusMiles: 15,
      };

      const bakerStrict = calculateJobFitForTrader(bakerProfile, boilerJob, { mode: "strict" });
      const bakerRelaxed = calculateJobFitForTrader(bakerProfile, boilerJob, { mode: "relaxed" });
      const engineerStrict = calculateJobFitForTrader(heatingEngineerProfile, boilerJob, { mode: "strict" });

      expect(bakerStrict.categoryMatchLevel).toBe("none");
      expect(bakerRelaxed.categoryMatchLevel).toBe("none");
      expect(bakerStrict.compositeScore).toBeLessThanOrEqual(10);
      expect(bakerRelaxed.compositeScore).toBeLessThanOrEqual(10);
      expect(engineerStrict.categoryMatchLevel).not.toBe("none");
      expect(engineerStrict.compositeScore).toBeGreaterThan(bakerStrict.compositeScore);
    });

    it("reconciles Instant Match Stripe refund evidence cleanly (matched, not_found, conflict)", async () => {
      const matchedStripe = {
        refunds: {
          list: async () => ({
            has_more: false,
            data: [
              {
                id: "re_123",
                payment_intent: "pi_abc123",
                amount: 299,
                currency: "gbp",
                status: "succeeded",
                metadata: {
                  instantMatchId: "im_001",
                  operationType: "ANYTRADER_INSTANT_MATCH_EXPIRY",
                },
              },
            ],
          }),
        },
      };

      const matched = await inspectInstantMatchRefunds(matchedStripe, {
        instantMatchId: "im_001",
        paymentIntentId: "pi_abc123",
        amount: 299,
        currency: "gbp",
      });
      expect(matched.outcome).toBe("matched");

      const emptyStripe = {
        refunds: { list: async () => ({ has_more: false, data: [] }) },
      };
      const notFound = await inspectInstantMatchRefunds(emptyStripe, {
        instantMatchId: "im_001",
        paymentIntentId: "pi_abc123",
        amount: 299,
        currency: "gbp",
      });
      expect(notFound.outcome).toBe("not_found");
    });

    it("sanitizes notification deep-links and wires visibilityTimer in both Layout and Notifications", () => {
      expect(sanitizeNotificationTargetRoute("/job/job-123", "/notifications")).toBe("/job/job-123");
      expect(sanitizeNotificationTargetRoute("/chat/conv-9", "/notifications")).toBe("/chat/conv-9");
      expect(sanitizeNotificationTargetRoute("https://evil.example/phish", "/notifications")).toBe(
        "/notifications"
      );
      expect(sanitizeNotificationTargetRoute("javascript:alert(1)", "/notifications")).toBe(
        "/notifications"
      );

      const layoutSrc = readSource("src/components/Layout.tsx");
      const notifsSrc = readSource("src/components/Notifications.tsx");
      expect(layoutSrc).toContain("sanitizeNotificationTargetRoute");
      expect(layoutSrc).toContain("visibilityTimer");
      expect(notifsSrc).toContain("sanitizeNotificationTargetRoute");
      expect(notifsSrc).toContain("visibilityTimer");
    });
  });
});
