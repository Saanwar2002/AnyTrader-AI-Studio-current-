import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import {
  MAX_DAY_RATE_GBP,
  MAX_EXTRA_INFO_LENGTH,
  MAX_FAQ_ANSWER_LENGTH,
  MAX_FAQ_QUESTION_LENGTH,
  MAX_PROFILE_FAQS,
  MAX_STANDARD_RATE_GBP,
  formatCallOutFeeDisplay,
  formatCompactRateLabel,
  formatDayRateDisplay,
  formatHourlyRateDisplay,
  formatTypicalPricingSummary,
  hasConfiguredStandardRates,
  resolveInstantMatchRates,
  resolveStandardRates,
  sanitizeFaqsList,
  sanitizeMiniProfilePricingForPublic,
  validateAndNormalizeStandardRates,
  validateFaqsBeforeSave,
} from "../../src/lib/ratesAndFaqsHelpers";
import { sanitizePublicProfilePayload } from "../../src/lib/publicProfileProjection";
import { buildSanitizedPublicProfileProjection } from "../../src/server/accountLifecycle";

describe("Phase C15 — Standard Rates, Mini-Profile Pricing & Customer FAQs Hardening", () => {
  describe("1. Canonical Standard Rates & Instant Match Resolution (Zero Fake Defaults)", () => {
    it("distinguishes explicit £0 Free call-out from unset rates without fabricating £45/hr or £0/hr", () => {
      const emptyProfile = {};
      const emptyRates = resolveStandardRates(emptyProfile);
      expect(emptyRates).toEqual({
        callOutFee: null,
        hourlyRate: null,
        dayRate: null,
        extraInfo: "",
      });
      expect(hasConfiguredStandardRates(emptyProfile)).toBe(false);
      expect(formatCallOutFeeDisplay(emptyRates.callOutFee, "Not set")).toBe("Not set");
      expect(formatHourlyRateDisplay(emptyRates.hourlyRate, "On request")).toBe("On request");
      expect(formatDayRateDisplay(emptyRates.dayRate, "Not set")).toBe("Not set");
      expect(formatCompactRateLabel(emptyProfile)).toBe("Free quotes");
      expect(formatTypicalPricingSummary(emptyProfile)).toBe("Free Quotes");

      const freeCallOutProfile = {
        miniProfilePricing: { callOutFee: 0, hourlyRate: 65, dayRate: 380, extraInfo: "Excludes parts." },
      };
      const freeRates = resolveStandardRates(freeCallOutProfile);
      expect(freeRates).toEqual({
        callOutFee: 0,
        hourlyRate: 65,
        dayRate: 380,
        extraInfo: "Excludes parts.",
      });
      expect(hasConfiguredStandardRates(freeCallOutProfile)).toBe(true);
      expect(formatCallOutFeeDisplay(freeRates.callOutFee)).toBe("Free");
      expect(formatHourlyRateDisplay(freeRates.hourlyRate)).toBe("£65/hr");
      expect(formatDayRateDisplay(freeRates.dayRate)).toBe("£380/day");
      expect(formatCompactRateLabel(freeCallOutProfile)).toBe("No call-out • £65/hr");
      expect(formatTypicalPricingSummary(freeCallOutProfile)).toBe("Free / £65/hr");
    });

    it("treats legacy 0 hourly/day rate placeholders and negative/corrupt values as unset", () => {
      const legacyZeroProfile = {
        miniProfileSettings: { callOutFee: -20, hourlyRate: 0, dayRate: 0, extraInfo: "  Clean work  " },
      };
      const resolved = resolveStandardRates(legacyZeroProfile);
      expect(resolved.callOutFee).toBeNull();
      expect(resolved.hourlyRate).toBeNull();
      expect(resolved.dayRate).toBeNull();
      expect(resolved.extraInfo).toBe("Clean work");
      expect(formatCompactRateLabel(legacyZeroProfile)).toBe("Free quotes");
    });

    it("resolves Instant Match emergency rates truthfully without fake £50/hr or £0 fallbacks", () => {
      const unsetIm = resolveInstantMatchRates({});
      expect(unsetIm).toEqual({
        enabled: false,
        callOutFee: null,
        hourlyRate: null,
        terms: "",
      });

      const activeIm = resolveInstantMatchRates({
        isAvailableForInstantMatch: true,
        instantMatchPricing: { callOutFee: 0, hourlyRate: 95, terms: "1-hour minimum charge." },
      });
      expect(activeIm).toEqual({
        enabled: true,
        callOutFee: 0,
        hourlyRate: 95,
        terms: "1-hour minimum charge.",
      });
    });
  });

  describe("2. Standard Rates Validation & Normalization", () => {
    it("accepts explicit £0 call-out, optional blank rates, and builds a synchronized Firestore patch", () => {
      const result = validateAndNormalizeStandardRates({
        callOutFee: "0",
        hourlyRate: "72.5",
        dayRate: "",
        extraInfo: "  Free written estimates for all boiler installations.  ",
      });

      expect(result.valid).toBe(true);
      expect(result.normalized).toEqual({
        callOutFee: 0,
        hourlyRate: 72.5,
        dayRate: null,
        extraInfo: "Free written estimates for all boiler installations.",
      });
      expect(result.firestorePatch).toEqual({
        miniProfileSettings: {
          callOutFee: 0,
          hourlyRate: 72.5,
          dayRate: null,
          extraInfo: "Free written estimates for all boiler installations.",
        },
        miniProfilePricing: {
          callOutFee: 0,
          hourlyRate: 72.5,
          dayRate: null,
          extraInfo: "Free written estimates for all boiler installations.",
        },
        callOutFee: 0,
        hourlyRate: 72.5,
        dayRate: null,
        extraInfo: "Free written estimates for all boiler installations.",
      });
    });

    it("rejects negative fees, £0 hourly rates, excessive amounts, and overlong notes", () => {
      expect(validateAndNormalizeStandardRates({ callOutFee: "-10" }).valid).toBe(false);
      expect(validateAndNormalizeStandardRates({ callOutFee: String(MAX_STANDARD_RATE_GBP + 1) }).valid).toBe(false);
      expect(validateAndNormalizeStandardRates({ hourlyRate: "0" }).valid).toBe(false);
      expect(validateAndNormalizeStandardRates({ hourlyRate: "-50" }).valid).toBe(false);
      expect(validateAndNormalizeStandardRates({ dayRate: String(MAX_DAY_RATE_GBP + 1) }).valid).toBe(false);
      expect(
        validateAndNormalizeStandardRates({
          extraInfo: "A".repeat(MAX_EXTRA_INFO_LENGTH + 1),
        }).valid
      ).toBe(false);
    });
  });

  describe("3. Customer FAQs Sanitization & Pre-Save Validation", () => {
    it("deduplicates case-insensitively, truncates extreme strings, and caps FAQs at 15", () => {
      const raw = [
        { id: "1", question: "  Do you offer free quotes? ", answer: " Yes, always. " },
        { id: "2", question: "do you offer free quotes?", answer: "Duplicate should be dropped." },
        { id: "3", question: "", answer: "Missing question" },
        {
          id: "4",
          question: "Q".repeat(MAX_FAQ_QUESTION_LENGTH + 40),
          answer: "A".repeat(MAX_FAQ_ANSWER_LENGTH + 90),
        },
        ...Array.from({ length: 20 }, (_, i) => ({
          id: `bulk_${i}`,
          question: `Question number ${i + 1}?`,
          answer: `Answer number ${i + 1}.`,
        })),
      ];

      const cleaned = sanitizeFaqsList(raw);
      expect(cleaned).toHaveLength(MAX_PROFILE_FAQS);
      expect(cleaned[0]).toEqual({
        id: "1",
        question: "Do you offer free quotes?",
        answer: "Yes, always.",
      });
      expect(cleaned[1].question).toHaveLength(MAX_FAQ_QUESTION_LENGTH);
      expect(cleaned[1].answer).toHaveLength(MAX_FAQ_ANSWER_LENGTH);
    });

    it("blocks saving half-filled or duplicate FAQ rows instead of silently discarding trader work", () => {
      const halfFilled = validateFaqsBeforeSave([
        { id: "f1", question: "Do you work weekends?", answer: "" },
      ]);
      expect(halfFilled.valid).toBe(false);
      expect(halfFilled.error).toContain("both a question and an answer");

      const duplicate = validateFaqsBeforeSave([
        { id: "f1", question: "Are you insured?", answer: "Yes, £5m cover." },
        { id: "f2", question: "  are you insured? ", answer: "Yes." },
      ]);
      expect(duplicate.valid).toBe(false);
      expect(duplicate.error).toContain("Duplicate FAQ");

      const validWithBlankRow = validateFaqsBeforeSave([
        { id: "f1", question: "Are you insured?", answer: "Yes, £5m public liability." },
        { id: "f2", question: "   ", answer: "   " },
      ]);
      expect(validWithBlankRow.valid).toBe(true);
      expect(validWithBlankRow.cleaned).toHaveLength(1);
    });
  });

  describe("4. Public Profile Projection, Server Projection & Firestore Rules Parity", () => {
    it("sanitizes FAQs and mini-profile rates inside sanitizePublicProfilePayload", () => {
      const projected = sanitizePublicProfilePayload({
        callOutFee: 0,
        hourlyRate: -40,
        dayRate: 420,
        extraInfo: "  Materials billed at trade cost.  ",
        miniProfileSettings: {
          callOutFee: 0,
          hourlyRate: 75,
          dayRate: 999999,
          extraInfo: "Transparent pricing",
          maliciousKey: "strip-me",
        },
        faqs: [
          { id: "a", question: "  Weekend work? ", answer: " Yes " },
          { id: "b", question: "weekend work?", answer: "Duplicate" },
        ],
      });

      expect(projected.callOutFee).toBe(0);
      expect(projected.hourlyRate).toBeNull();
      expect(projected.dayRate).toBe(420);
      expect(projected.extraInfo).toBe("Materials billed at trade cost.");
      expect(projected.miniProfileSettings).toEqual({
        callOutFee: 0,
        hourlyRate: 75,
        dayRate: null,
        extraInfo: "Transparent pricing",
      });
      expect(projected.faqs).toEqual([{ id: "a", question: "Weekend work?", answer: "Yes" }]);
      expect(sanitizeMiniProfilePricingForPublic(null)).toBeNull();
    });

    it("preserves standard rates and FAQs during server-side buildSanitizedPublicProfileProjection", () => {
      const serverProjected = buildSanitizedPublicProfileProjection("trader_c15", {
        name: "Apex Plumbing",
        role: "tradesperson",
        callOutFee: 45,
        hourlyRate: 70,
        dayRate: 400,
        extraInfo: "Gas Safe registered.",
        miniProfilePricing: { callOutFee: 45, hourlyRate: 70, dayRate: 400, extraInfo: "Gas Safe registered." },
        faqs: [{ id: "q1", question: "Do you give warranties?", answer: "Yes, 12 months." }],
      });

      expect(serverProjected?.callOutFee).toBe(45);
      expect(serverProjected?.hourlyRate).toBe(70);
      expect(serverProjected?.dayRate).toBe(400);
      expect(serverProjected?.extraInfo).toBe("Gas Safe registered.");
      expect(serverProjected?.miniProfilePricing).toEqual({
        callOutFee: 45,
        hourlyRate: 70,
        dayRate: 400,
        extraInfo: "Gas Safe registered.",
      });
      expect(serverProjected?.faqs).toEqual([
        { id: "q1", question: "Do you give warranties?", answer: "Yes, 12 months." },
      ]);
    });

    it("enforces rate and FAQ bounds in firestore.rules and syncs both to public_profiles in UI", () => {
      const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
      expect(rules).toContain("function isValidOptionalRate(val, maxVal)");
      expect(rules).toContain("function isValidMiniProfilePricingMap(m)");
      expect(rules).toContain("function isValidFaqsList(list)");
      expect(rules).toContain("isValidFaqsList(request.resource.data.faqs)");
      expect(rules).toContain("isValidMiniProfilePricingMap(request.resource.data.miniProfilePricing)");

      const profileSrc = fs.readFileSync(path.resolve("src/components/Profile.tsx"), "utf8");
      expect(profileSrc).toContain("const handleSaveMiniProfileRates = async () =>");
      expect(profileSrc).toContain("sanitizePublicProfilePayload({ faqs: cleanedFaqs })");
      expect(profileSrc).toContain("validateAndNormalizeStandardRates(miniProfileDraft)");

      const ratesCardSrc = fs.readFileSync(path.resolve("src/components/profile/RatesFaqsCard.tsx"), "utf8");
      expect(ratesCardSrc).toContain('id="rates"');
      expect(ratesCardSrc).toContain('id="faqs"');
      expect(ratesCardSrc).not.toContain('"£45/hr"');
      expect(ratesCardSrc).not.toContain('"£50/hr"');

      const publicProfileSrc = fs.readFileSync(path.resolve("src/components/PublicProfile.tsx"), "utf8");
      expect(publicProfileSrc).toContain('id="rates"');
      expect(publicProfileSrc).toContain("Standard Rates &amp; Pricing Guide");
      expect(publicProfileSrc).toContain("const isOpen = openFaqIds.includes(faqId);");
      expect(publicProfileSrc).not.toContain("|| (profile.faqs?.length || 0) <= 3");
      expect(publicProfileSrc).not.toContain('profile.rating?.toFixed(1) || "5.0"');

      const findTradesSrc = fs.readFileSync(path.resolve("src/components/FindTrades.tsx"), "utf8");
      expect(findTradesSrc).toContain("formatCompactRateLabel");
      expect(findTradesSrc).toContain("formatTypicalPricingSummary");
      expect(findTradesSrc).not.toContain("tp.callOutFee ?? 0");
      expect(findTradesSrc).not.toContain("tp.hourlyRate ?? 0");
      expect(findTradesSrc).not.toContain("selectedMapTrader.callOutFee ?? 0");
    });
  });
});
