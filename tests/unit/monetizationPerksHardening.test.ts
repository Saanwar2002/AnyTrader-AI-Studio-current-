import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  FLEXIPAY_DEFAULT_AMOUNT,
  FLEXIPAY_MAX_AMOUNT,
  FLEXIPAY_MIN_AMOUNT,
  buildPartnerLeadDedupeKey,
  calculateFlexiPayPlan,
  clampFlexiPayAmount,
  formatGbpExact,
  resolveTraderMonetizationConfig,
  sanitizeCampaignPerk,
} from "../../src/lib/monetizationPerksHelpers";

describe("Phase D19 — Trader Monetization Banners, Partner Perks & BNPL Hardening", () => {
  describe("FlexiPay BNPL calculator helpers", () => {
    it("clamps repair amounts strictly into the £1,000–£25,000 range", () => {
      expect(clampFlexiPayAmount(500)).toBe(FLEXIPAY_MIN_AMOUNT);
      expect(clampFlexiPayAmount(999)).toBe(FLEXIPAY_MIN_AMOUNT);
      expect(clampFlexiPayAmount(999999)).toBe(FLEXIPAY_MAX_AMOUNT);
      expect(clampFlexiPayAmount("£4,500")).toBe(4500);
      expect(clampFlexiPayAmount("")).toBe(FLEXIPAY_DEFAULT_AMOUNT);
      expect(clampFlexiPayAmount(Number.NaN)).toBe(FLEXIPAY_DEFAULT_AMOUNT);
    });

    it("computes 0% APR plans for 3 and 6 months with zero floating-point negative interest drift", () => {
      const plan3 = calculateFlexiPayPlan({ repairAmount: 2500, termMonths: 3 });
      expect(plan3.apr).toBe(0);
      expect(plan3.monthlyPayment).toBe(833.33);
      expect(plan3.totalRepayable).toBe(2500);
      expect(plan3.totalInterest).toBe(0);

      const plan6 = calculateFlexiPayPlan({ repairAmount: 3000, termMonths: 6 });
      expect(plan6.apr).toBe(0);
      expect(plan6.monthlyPayment).toBe(500);
      expect(plan6.totalRepayable).toBe(3000);
      expect(plan6.totalInterest).toBe(0);
    });

    it("computes representative APR plans for 12, 24, and 36 months accurately", () => {
      const plan12 = calculateFlexiPayPlan({ repairAmount: 2400, termMonths: 12 });
      expect(plan12.apr).toBe(4.9);
      expect(plan12.monthlyPayment).toBeGreaterThan(200);
      expect(plan12.totalRepayable).toBeGreaterThan(2400);
      expect(plan12.totalInterest).toBeGreaterThan(0);

      const plan24 = calculateFlexiPayPlan({ repairAmount: 5000, termMonths: 24 });
      expect(plan24.apr).toBe(7.9);
      expect(plan24.totalInterest).toBeGreaterThan(plan12.totalInterest);

      const plan36 = calculateFlexiPayPlan({ repairAmount: 10000, termMonths: 36 });
      expect(plan36.apr).toBe(9.9);
      expect(plan36.totalRepayable).toBeGreaterThan(10000);
    });

    it("formats exact GBP currency values safely", () => {
      expect(formatGbpExact(2500)).toBe("£2,500.00");
      expect(formatGbpExact(833.33)).toBe("£833.33");
      expect(formatGbpExact(-10)).toBe("£0.00");
      expect(formatGbpExact(Number.NaN)).toBe("£0.00");
    });
  });

  describe("resolveTraderMonetizationConfig", () => {
    it("resolves live admin pricing, feature flags, and canonical trader video status", () => {
      const cfg = resolveTraderMonetizationConfig(
        {
          flexiPayMode: "live",
          paidAddons: {
            verifiedVideoPro: { enabled: true, monthlyPrice: 19.5 },
            materialsAffiliate: { minPercent: 4, maxPercent: 6, tradeDiscountPercent: 7.5 },
          },
        },
        {
          videoVerificationStatus: "verified",
          videoVerificationUrl: "https://storage.googleapis.com/anytrader/videos/v1.mp4",
          isVideoPro: true,
          videoProSubscriptionStatus: "active",
        }
      );

      expect(cfg.flexiPayMode).toBe("live");
      expect(cfg.videoProEnabled).toBe(true);
      expect(cfg.videoProMonthlyPrice).toBe(19.5);
      expect(cfg.isVideoVerified).toBe(true);
      expect(cfg.isVideoProActive).toBe(true);
      expect(cfg.materialsAffiliateMinPct).toBe(4);
      expect(cfg.materialsAffiliateMaxPct).toBe(6);
      expect(cfg.materialsTradeDiscountPct).toBe(7.5);
    });

    it("respects disabled Video Pro flag and canceled subscription statuses", () => {
      const cfg = resolveTraderMonetizationConfig(
        {
          flexiPayMode: "off",
          paidAddons: {
            verifiedVideoPro: { enabled: false, monthlyPrice: -5 },
          },
        },
        {
          videoVerificationStatus: "pending",
          videoVerified: true, // stale legacy flag without verified status must NOT pass
          isVideoPro: true,
          videoProSubscriptionStatus: "canceled",
        }
      );

      expect(cfg.flexiPayMode).toBe("off");
      expect(cfg.videoProEnabled).toBe(false);
      expect(cfg.videoProMonthlyPrice).toBe(15);
      expect(cfg.isVideoVerified).toBe(false);
      expect(cfg.isVideoProActive).toBe(false);
    });
  });

  describe("sanitizeCampaignPerk & partner lead dedupe", () => {
    it("accepts active campaigns with HTTPS or safe internal links and rejects unsafe schemes", () => {
      const okExternal = sanitizeCampaignPerk({
        id: "camp-1",
        partnerId: "partner-1",
        status: "active",
        title: "Trade Van Insurance Offer",
        description: "Save on commercial van cover",
        url: "https://partner.example.co.uk/offer?ref=anytrader",
      });
      expect(okExternal).not.toBeNull();
      expect(okExternal?.isExternal).toBe(true);
      expect(okExternal?.link).toBe("https://partner.example.co.uk/offer?ref=anytrader");

      const okInternal = sanitizeCampaignPerk({
        id: "camp-2",
        status: "active",
        title: "Internal Promo",
        url: "/ad-studio",
      });
      expect(okInternal).not.toBeNull();
      expect(okInternal?.isExternal).toBe(false);
      expect(okInternal?.link).toBe("/ad-studio");

      // Unsafe URL schemes & protocol-relative URLs must be rejected
      expect(
        sanitizeCampaignPerk({
          id: "bad-js",
          status: "active",
          title: "XSS",
          url: "javascript:alert(1)",
        })
      ).toBeNull();

      expect(
        sanitizeCampaignPerk({
          id: "bad-data",
          status: "active",
          title: "Data URI",
          url: "data:text/html,<script>alert(1)</script>",
        })
      ).toBeNull();

      expect(
        sanitizeCampaignPerk({
          id: "bad-proto-rel",
          status: "active",
          title: "Protocol Relative",
          url: "//evil.test/phish",
        })
      ).toBeNull();

      expect(
        sanitizeCampaignPerk({
          id: "bad-http",
          status: "active",
          title: "Plain HTTP External",
          url: "http://insecure-partner.test/deal",
        })
      ).toBeNull();

      expect(
        sanitizeCampaignPerk({
          id: "paused-camp",
          status: "paused",
          title: "Paused Offer",
          url: "https://valid.test/deal",
        })
      ).toBeNull();
    });

    it("produces deterministic UTC daily dedupe keys for partner leads", () => {
      const day1 = Date.UTC(2026, 11, 2, 10, 0, 0);
      const day1Later = Date.UTC(2026, 11, 2, 23, 55, 0);
      const day2 = Date.UTC(2026, 11, 3, 0, 5, 0);

      const k1 = buildPartnerLeadDedupeKey("camp_123", "user_abc", day1);
      const k2 = buildPartnerLeadDedupeKey("camp_123", "user_abc", day1Later);
      const k3 = buildPartnerLeadDedupeKey("camp_123", "user_abc", day2);

      expect(k1).toBe("camp_123__user_abc__2026-12-02");
      expect(k2).toBe(k1);
      expect(k3).toBe("camp_123__user_abc__2026-12-03");
    });
  });

  describe("Static regression guards across Phase D19 files", () => {
    const bannersSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/TraderMonetizationBanners.tsx"),
      "utf-8"
    );
    const perksSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/PartnerPerks.tsx"),
      "utf-8"
    );
    const bnplSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/BnplFinancingModal.tsx"),
      "utf-8"
    );
    const dashboardSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/TradesDashboard.tsx"),
      "utf-8"
    );
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), "server.ts"), "utf-8");

    it("hardens TraderMonetizationBanners with dynamic config, truthful +25 boost, and accessible modals", () => {
      expect(bannersSrc).toContain("resolveTraderMonetizationConfig");
      expect(bannersSrc).toContain("useDialogA11y");
      expect(bannersSrc).toContain("+25 reputation match score points");
      expect(bannersSrc).not.toContain("+35 match score");
      expect(bannersSrc).not.toContain("+35 Match Score");
      expect(bannersSrc).not.toContain("£15.00 / month");
      expect(bannersSrc).toContain("/profile#trader-video-verification");
      expect(dashboardSrc).toContain("/profile#trader-video-verification");
    });

    it("hardens PartnerPerks against unauthenticated reads, unsafe URLs, and popup-blocking async clicks", () => {
      expect(perksSrc).toContain("if (!user?.uid)");
      expect(perksSrc).toContain("sanitizeCampaignPerk");
      expect(perksSrc).not.toContain("await trackClick");
      expect(perksSrc).not.toContain("await generateLead");
      expect(perksSrc).toContain("/profile#verification");
      expect(perksSrc).toContain("View All");
    });

    it("hardens BnplFinancingModal and server partner-leads daily deduplication", () => {
      expect(bnplSrc).toContain("calculateFlexiPayPlan");
      expect(bnplSrc).toContain("FLEXIPAY_MIN_AMOUNT");
      expect(bnplSrc).toContain("FLEXIPAY_MAX_AMOUNT");
      expect(bnplSrc).toContain("useDialogA11y");
      expect(bnplSrc).not.toContain("Math.max(500");

      expect(serverSrc).toContain("buildPartnerLeadDedupeKey(campaignId, caller.uid)");
      expect(serverSrc).toContain("existingLeadSnap.exists");
    });
  });
});
