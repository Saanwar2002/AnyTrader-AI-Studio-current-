import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  VIDEO_PRO_MATCH_SCORE_POINTS,
  countPeriodQuotesSafely,
  formatBillingPeriodDate,
  formatQuotaDisplay,
  isTerminalSubscriptionStatus,
  isTrustedStripeOrAppRedirectUrl,
  normalizeCanonicalTraderTier,
  parseFirestoreTimestampToMs,
  resolveAddonSubscriptionState,
  resolveCommissionCapGbp,
  resolveEffectiveTraderTier,
  resolveFreeTierAccountEligibility,
  resolveTierQuotaConfig,
  resolveTraderSubscriptionTiers,
} from "../../src/lib/billingSubscriptionHelpers";

describe("Phase D21 — Billing, Subscription Tiers & Usage Quotas Hardening", () => {
  describe("Tier normalization & effective tier resolution", () => {
    it("normalizes all platform tier aliases consistently", () => {
      expect(normalizeCanonicalTraderTier(undefined)).toBe("payg");
      expect(normalizeCanonicalTraderTier("Free Explorer")).toBe("payg");
      expect(normalizeCanonicalTraderTier("pro")).toBe("pro");
      expect(normalizeCanonicalTraderTier("Silver Professional")).toBe("pro");
      expect(normalizeCanonicalTraderTier("Founding PRO")).toBe("pro");
      expect(normalizeCanonicalTraderTier("Gold Elite")).toBe("premium");
      expect(normalizeCanonicalTraderTier("premium")).toBe("premium");
      expect(normalizeCanonicalTraderTier("Platinum Enterprise")).toBe("platinum");
      expect(normalizeCanonicalTraderTier("Enterprise Powerhouse")).toBe("platinum");
    });

    it("handles both US 'canceled' and UK 'cancelled' terminal statuses case-insensitively", () => {
      expect(isTerminalSubscriptionStatus("canceled")).toBe(true);
      expect(isTerminalSubscriptionStatus("CANCELLED")).toBe(true);
      expect(isTerminalSubscriptionStatus(" unpaid ")).toBe(true);
      expect(isTerminalSubscriptionStatus("incomplete_expired")).toBe(true);
      expect(isTerminalSubscriptionStatus("free")).toBe(true);
      expect(isTerminalSubscriptionStatus("active")).toBe(false);
      expect(isTerminalSubscriptionStatus("trialing")).toBe(false);
    });

    it("resolves display names cleanly without raw slugs and downgrades terminal subscriptions to Free Explorer", () => {
      expect(
        resolveEffectiveTraderTier({ tierId: "pro", subscriptionStatus: "active" })
      ).toMatchObject({
        canonicalTier: "pro",
        displayName: "Silver Professional",
        isTerminal: false,
        isPaidActive: true,
      });

      expect(
        resolveEffectiveTraderTier({ tierId: "premium", subscriptionStatus: "CANCELLED" })
      ).toMatchObject({
        canonicalTier: "payg",
        displayName: "Free Explorer",
        isTerminal: true,
        isPaidActive: false,
      });

      expect(
        resolveEffectiveTraderTier({ isFoundingMember: true, tierId: "Free Trial" })
      ).toMatchObject({
        canonicalTier: "pro",
        displayName: "Founding PRO",
        isFoundingPro: true,
        isPaidActive: true,
      });
    });

    it("unifies globalTiers and applies Founding PRO £9.99 pricing without duplicating features", () => {
      const globalTiers = {
        providerModels: {
          one_off_trades: {
            commissionCapGbp: 200,
            tiers: {
              payg: { price: 0, commission: 0.05, maxQuotes: 10, maxAcceptedQuotes: 2 },
              pro: { price: 19.99, commission: 0.035, maxQuotes: 50, maxAcceptedQuotes: 15 },
              premium: { price: 49.99, commission: 0.025, maxQuotes: 9999, maxAcceptedQuotes: 9999 },
            },
          },
        },
      };

      const standard = resolveTraderSubscriptionTiers(globalTiers, null, false);
      expect(standard.map((t) => t.name)).toEqual([
        "Free Explorer",
        "Silver Professional",
        "Gold Elite",
      ]);
      expect(standard[2].maxQuotes).toBeNull(); // 9999 normalized to unlimited (null)

      const founding = resolveTraderSubscriptionTiers(globalTiers, null, true);
      const foundingPro = founding.find((t) => t.rawKey === "pro");
      expect(foundingPro?.name).toBe("Founding PRO");
      expect(foundingPro?.price).toBe(9.99);
      expect(foundingPro?.features.some((f) => f.includes("Lifetime Discount Locked"))).toBe(true);

      expect(resolveCommissionCapGbp(globalTiers, null)).toBe(200);
    });
  });

  describe("Usage quota calculation (Firestore Timestamps + ISO strings)", () => {
    it("parses Firestore Timestamps, serialized seconds, Date objects, ISO strings, and epoch numbers", () => {
      const expected = Date.parse("2026-12-02T10:00:00.000Z");
      expect(parseFirestoreTimestampToMs({ toMillis: () => expected })).toBe(expected);
      expect(parseFirestoreTimestampToMs({ seconds: Math.floor(expected / 1000), nanoseconds: 0 })).toBe(expected);
      expect(parseFirestoreTimestampToMs("2026-12-02T10:00:00.000Z")).toBe(expected);
      expect(parseFirestoreTimestampToMs(new Date(expected))).toBe(expected);
      expect(parseFirestoreTimestampToMs(expected)).toBe(expected);
      expect(parseFirestoreTimestampToMs(null)).toBe(0);
    });

    it("counts both Firestore Timestamp and ISO-string quotes within the current month accurately", () => {
      const now = new Date("2026-12-15T12:00:00.000Z");
      const quotes = [
        // Server-authoritative quote written with ISO string this month
        { createdAt: "2026-12-03T09:15:00.000Z", status: "accepted" },
        // Client/Firestore Timestamp quote this month
        { createdAt: { toMillis: () => Date.parse("2026-12-10T14:00:00.000Z") }, status: "pending" },
        // Previous month quote (must be excluded in monthly mode, included in lifetime mode)
        { createdAt: "2026-11-28T18:00:00.000Z", status: "accepted" },
      ];

      expect(countPeriodQuotesSafely(quotes, { isLifetime: false, now })).toEqual({
        quotes: 2,
        acceptedQuotes: 1,
      });

      expect(countPeriodQuotesSafely(quotes, { isLifetime: true, now })).toEqual({
        quotes: 3,
        acceptedQuotes: 2,
      });
    });

    it("resolves quota config across slug tierIds and formats unlimited limits cleanly without NaN or /9999", () => {
      const quota = resolveTierQuotaConfig({ tierId: "pro", subscriptionStatus: "active" });
      expect(quota).toMatchObject({
        canonicalTier: "pro",
        displayName: "Silver Professional",
        maxQuotes: 50,
        maxAcceptedQuotes: 15,
      });

      expect(formatQuotaDisplay(4, 10)).toEqual({
        text: "4 / 10",
        percent: 40,
        isAtLimit: false,
        isUnlimited: false,
      });
      expect(formatQuotaDisplay(10, 10).isAtLimit).toBe(true);
      expect(formatQuotaDisplay(7, null)).toEqual({
        text: "7 / Unlimited",
        percent: 100,
        isAtLimit: false,
        isUnlimited: true,
      });
      expect(formatQuotaDisplay(3, 9999)).toEqual({
        text: "3 / Unlimited",
        percent: 100,
        isAtLimit: false,
        isUnlimited: true,
      });
    });
  });

  describe("Add-on state, redirect URL validation & free-tier eligibility", () => {
    it("derives add-on subscription statuses while ignoring canceled/cancelled add-ons", () => {
      const state = resolveAddonSubscriptionState({
        hasExclusiveAddon: true,
        exclusiveSubscriptionStatus: "active",
        exclusiveCancelAtPeriodEnd: true,
        hasVerifiedVideoProSubscription: true,
        videoProSubscriptionStatus: "cancelled",
        hasAppointmentsAddon: true,
        appointmentsSubscriptionStatus: "active",
        isLandlord: true,
        homeownerSubscriptionStatus: "active",
      });

      expect(state.isExclusiveActive).toBe(true);
      expect(state.isExclusiveCanceling).toBe(true);
      expect(state.isVideoProActive).toBe(false);
      expect(state.isVideoProCanceling).toBe(false);
      expect(state.isAppointmentsActive).toBe(true);
      expect(state.isLandlordProActive).toBe(true);
    });

    it("validates Stripe and same-origin redirect URLs while rejecting malicious or untrusted redirects", () => {
      const origin = "https://app.anytrader.uk";
      expect(isTrustedStripeOrAppRedirectUrl("https://checkout.stripe.com/c/pay/cs_test_123", origin)).toBe(true);
      expect(isTrustedStripeOrAppRedirectUrl("https://billing.stripe.com/p/session/bps_123", origin)).toBe(true);
      expect(isTrustedStripeOrAppRedirectUrl("https://connect.stripe.com/setup/e/acct_123", origin)).toBe(true);
      expect(isTrustedStripeOrAppRedirectUrl("https://app.anytrader.uk/billing?setup=success", origin)).toBe(true);
      expect(isTrustedStripeOrAppRedirectUrl("javascript:alert(1)", origin)).toBe(false);
      expect(isTrustedStripeOrAppRedirectUrl("https://evil-stripe.com/checkout", origin)).toBe(false);
      expect(isTrustedStripeOrAppRedirectUrl("http://checkout.stripe.com/pay", origin)).toBe(false);
    });

    it("allows property-only business accounts to select Standard free tier and contractor accounts to select Free Explorer", () => {
      expect(
        resolveFreeTierAccountEligibility({ role: "homeowner" }, "standard")
      ).toEqual({ allowed: true, bucket: "homeowner" });

      // Property-only business (B2B landlord/housing association without trade provider capability)
      expect(
        resolveFreeTierAccountEligibility(
          { role: "business", businessLayer: "properties" },
          "Standard Homeowner"
        )
      ).toEqual({ allowed: true, bucket: "homeowner" });

      // Property-only business must NOT be allowed to select trader payg tier
      expect(
        resolveFreeTierAccountEligibility(
          { role: "business", businessLayer: "properties" },
          "payg"
        ).allowed
      ).toBe(false);

      // Contractor account must be allowed to select Free Explorer / payg
      expect(
        resolveFreeTierAccountEligibility({ role: "contractor" }, "Free Explorer")
      ).toEqual({ allowed: true, bucket: "trader" });

      // Tradesperson must NOT be allowed to select paid pro tier via select-free-tier
      expect(
        resolveFreeTierAccountEligibility({ role: "tradesperson" }, "pro").allowed
      ).toBe(false);
    });

    it("formats UK billing period dates safely", () => {
      expect(formatBillingPeriodDate(undefined)).toBe("End of current period");
      expect(formatBillingPeriodDate("not-a-date")).toBe("End of current period");
      expect(formatBillingPeriodDate("2026-12-31T00:00:00.000Z")).toContain("2026");
    });
  });

  describe("Static source hardening regression checks", () => {
    const readFile = (relPath: string) =>
      fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");

    it("eliminates stale +35 video boost claims across pricingCatalog and BillingManager", () => {
      expect(VIDEO_PRO_MATCH_SCORE_POINTS).toBe(25);
      const catalogSrc = readFile("src/server/pricingCatalog.ts");
      const billingSrc = readFile("src/components/BillingManager.tsx");
      expect(catalogSrc).not.toContain("+35 match score");
      expect(billingSrc).not.toContain("+35 AI Match Score");
      expect(catalogSrc).toContain("+25 reputation match score points");
    });

    it("ensures BillingManager has no false-positive add-on activation toasts, uses getApiUrl, dialog a11y, and onSnapshot error handlers", () => {
      const billingSrc = readFile("src/components/BillingManager.tsx");
      expect(billingSrc).not.toContain("Priority Exclusive Offers Active!");
      expect(billingSrc).not.toContain("Verified Video Pro Active!");
      expect(billingSrc).not.toContain("Appointment System Active!");
      expect(billingSrc).toContain("useDialogA11y");
      expect(billingSrc).toContain("renderCancelConfirmModal");
      expect(billingSrc).toContain("getApiUrl(");
      expect(billingSrc).toContain("countPeriodQuotesSafely");
      expect(billingSrc).toContain("Failed to sync platform_config/global_tiers:");
    });

    it("ensures Profile.tsx maps defaultPaymentMethodId, counts ISO+Timestamp quotes safely, and uses accessible dialogs", () => {
      const profileSrc = readFile("src/components/Profile.tsx");
      expect(profileSrc).toContain("countPeriodQuotesSafely");
      expect(profileSrc).toContain("resolveTierQuotaConfig");
      expect(profileSrc).toContain("defaultPaymentMethodId");
      expect(profileSrc).toContain("checkoutDialogRef");
      expect(profileSrc).toContain("cancelSubDialogRef");
    });

    it("ensures server.ts /api/select-free-tier uses canonical eligibility and terminal status helpers", () => {
      const serverSrc = readFile("server.ts");
      expect(serverSrc).toContain("resolveFreeTierAccountEligibility(userData, tierName)");
      expect(serverSrc).toContain("isTerminalSubscriptionStatus(");
    });
  });
});
