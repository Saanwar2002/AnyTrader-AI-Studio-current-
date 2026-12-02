import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  buildTruthfulDefaultBio,
  filterRelevantDemandGaps,
  getCoachPayoutStatus,
  getCoachVideoStatus,
  isAllowedCoachAction,
  normalizeCoachSkillsToSave,
  normalizeCoachStateResponse,
  sanitizeDemandGapItems,
} from "../../src/lib/profileCoachHelpers";
import { MAX_OFFERINGS_ITEMS } from "../../src/lib/profileOfferingsAndBadges";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.join(ROOT, relPath), "utf8");

describe("Phase C17: AI Profile Optimizer / Readiness Coach Hardening", () => {
  describe("1. Coach State Normalization & Action Allowlist", () => {
    it("hydrates both top-level and nested state payloads cleanly", () => {
      const topLevel = normalizeCoachStateResponse({
        success: true,
        acknowledgedSuggestionIds: ["sug_bio_short", "sug_bio_short"],
        dismissedSuggestionIds: ["sug_sub_tradeos_pro"],
        lastAuditedAt: "2026-12-02T09:00:00.000Z",
        lastHealthScore: 84.6,
      });
      expect(topLevel.acknowledgedSuggestionIds).toEqual(["sug_bio_short"]);
      expect(topLevel.dismissedSuggestionIds).toEqual(["sug_sub_tradeos_pro"]);
      expect(topLevel.lastHealthScore).toBe(85);
      expect(topLevel.lastAuditedAt).toBe("2026-12-02T09:00:00.000Z");

      const nested = normalizeCoachStateResponse({
        success: true,
        state: {
          acknowledgedSuggestionIds: ["sug_skills_gap"],
          dismissedSuggestionIds: ["sug_customer_faqs"],
          lastHealthScore: 92,
        },
      });
      expect(nested.acknowledgedSuggestionIds).toEqual(["sug_skills_gap"]);
      expect(nested.dismissedSuggestionIds).toEqual(["sug_customer_faqs"]);
      expect(nested.lastHealthScore).toBe(92);
    });

    it("enforces strict coach action allowlist", () => {
      expect(isAllowedCoachAction("acknowledge")).toBe(true);
      expect(isAllowedCoachAction("dismiss")).toBe(true);
      expect(isAllowedCoachAction("record_audit")).toBe(true);
      expect(isAllowedCoachAction("reset_dismissed")).toBe(true);
      expect(isAllowedCoachAction("delete_all")).toBe(false);
      expect(isAllowedCoachAction("")).toBe(false);
      expect(isAllowedCoachAction(null)).toBe(false);
    });
  });

  describe("2. Truthful Video, Payout & Default Bio Helpers", () => {
    it("never marks pending or rejected video credentials as Verified", () => {
      const pending = getCoachVideoStatus({
        videoVerificationUrl: "https://storage.googleapis.com/bucket/video.mp4",
        videoVerificationStatus: "pending",
        isVideoVerified: true, // stale boolean must be overridden
      });
      expect(pending.isVerified).toBe(false);
      expect(pending.status).toBe("pending");
      expect(pending.label).toBe("Under Review");

      const rejected = getCoachVideoStatus({
        videoVerificationUrl: "https://storage.googleapis.com/bucket/video.mp4",
        videoVerificationStatus: "rejected",
      });
      expect(rejected.isVerified).toBe(false);
      expect(rejected.status).toBe("rejected");
      expect(rejected.label).toBe("Action Needed");

      const verified = getCoachVideoStatus({
        videoVerificationUrl: "https://storage.googleapis.com/bucket/video.mp4",
        videoVerificationStatus: "verified",
        videoVerified: true,
      });
      expect(verified.isVerified).toBe(true);
      expect(verified.status).toBe("verified");
      expect(verified.label).toBe("Verified (+35 pts)");
    });

    it("distinguishes connected, incomplete, and unconfigured Stripe payouts", () => {
      expect(getCoachPayoutStatus({})).toEqual({
        state: "not_connected",
        label: "Not Connected",
        isReady: false,
      });
      expect(getCoachPayoutStatus({ stripeAccountId: "acct_123" })).toEqual({
        state: "incomplete",
        label: "Finish Setup",
        isReady: false,
      });
      expect(
        getCoachPayoutStatus({ stripeAccountId: "acct_123", payoutsEnabled: true })
      ).toEqual({
        state: "connected",
        label: "Connected",
        isReady: true,
      });
    });

    it("builds truthful default bios without fabricating insurance/emergency claims or leaking full postcodes", () => {
      const unverifiedBio = buildTruthfulDefaultBio({
        trades: ["Plumbing & Heating"],
        city: "London",
        postcode: "SW1A 1AA",
        publicLiabilityVerified: false,
        insuranceVerified: false,
        isAvailableForEmergency: false,
      });
      expect(unverifiedBio.length).toBeLessThanOrEqual(300);
      expect(unverifiedBio).toContain("SW1A");
      expect(unverifiedBio).not.toContain("1AA");
      expect(unverifiedBio.toLowerCase()).not.toContain("insured");
      expect(unverifiedBio.toLowerCase()).not.toContain("emergency");

      const verifiedEmergencyBio = buildTruthfulDefaultBio({
        trades: ["Electrical"],
        city: "Bristol",
        postcode: "BS1 4ST",
        publicLiabilityVerified: true,
        isAvailableForEmergency: true,
      });
      expect(verifiedEmergencyBio.length).toBeLessThanOrEqual(300);
      expect(verifiedEmergencyBio).toContain("Verified Public Liability Insurance");
      expect(verifiedEmergencyBio).toContain("emergency call-outs");
      expect(verifiedEmergencyBio).not.toContain("4ST");
    });
  });

  describe("3. Sanitized Local Demand Gaps & Bounded Skill Normalization", () => {
    it("sanitizes demand gap records, strips ignored items/PII, and sorts by searchCount", () => {
      const clean = sanitizeDemandGapItems([
        { id: "ignored_1", query: "boiler repair", status: "ignored", searchCount: 50, userId: "secret-uid" },
        { id: "ev_charger", query: "ev charger installation", searchCount: 12, postcodeArea: "sw1a", userId: "u1" },
        { id: "heat_pump", query: "air source heat pump", searchCount: 25, suggestedCategory: "Plumbing & Heating", userId: "u2" },
        { id: "short", query: "ab", searchCount: 100 },
      ]);
      expect(clean).toHaveLength(2);
      expect(clean[0].query).toBe("air source heat pump");
      expect(clean[0].searchCount).toBe(25);
      expect((clean[0] as any).userId).toBeUndefined();
      expect(clean[1].postcodeArea).toBe("SW1A");
    });

    it("filters demand gaps strictly to matching trade categories and skips existing services", () => {
      const gaps = sanitizeDemandGapItems([
        { id: "boiler_servicing", query: "boiler servicing", searchCount: 18, suggestedCategory: "Plumbing & Heating" },
        { id: "radiator_bleed", query: "radiator replacement", searchCount: 11, suggestedCategory: "Plumbing & Heating" },
        { id: "roof_tiles", query: "slate roof repair", searchCount: 30, suggestedCategory: "Roofing" },
      ]);

      const relevant = filterRelevantDemandGaps(
        gaps,
        ["Plumbing & Heating"],
        ["Boiler Servicing"]
      );
      expect(relevant.map((g) => g.query)).toEqual(["radiator replacement"]);
    });

    it("normalizes confirmed coach skills with deduplication and MAX_OFFERINGS_ITEMS cap", () => {
      const existing = Array.from({ length: MAX_OFFERINGS_ITEMS - 1 }, (_, i) => `Service ${i + 1}`);
      const merged = normalizeCoachSkillsToSave(existing, ["service 1", "New Skill A", "New Skill B"]);
      expect(merged.length).toBe(MAX_OFFERINGS_ITEMS);
      expect(merged).toContain("New Skill A");
      expect(merged).not.toContain("service 1");
    });
  });

  describe("4. Static Regression Guards Across Server, Gemini, Services & UI Components", () => {
    it("server.ts mounts /api/profile/coach/demand-gaps and returns nested + top-level state", () => {
      const src = readRepoFile("server.ts");
      expect(src).toContain('app.get("/api/profile/coach/demand-gaps"');
      expect(src).toContain("reset_dismissed");
      expect(src).toContain("lastHealthScore");
      expect(src).toContain("return res.json({ success: true, ...nextState, state: nextState });");
    });

    it("geminiServer.ts polishBio uses DEFAULT_FAST_AI_MODEL (gemini-4-hydrogen) with truthfulness guardrails", () => {
      const src = readRepoFile("src/services/geminiServer.ts");
      const fnStart = src.indexOf("export async function polishBio");
      const fnSlice = src.slice(fnStart, fnStart + 1400);
      expect(fnSlice).toContain("DEFAULT_FAST_AI_MODEL");
      expect(fnSlice).not.toContain("gemini-2.5-flash");
      expect(fnSlice).toContain("Never invent insurance");
    });

    it("aiProfileOptimizationService.ts uses canonical trader role, server demand gaps, truthful bio & rates/FAQs checks", () => {
      const src = readRepoFile("src/services/aiProfileOptimizationService.ts");
      expect(src).toContain("isTradeProviderAccount");
      expect(src).toContain("fetchCoachDemandGaps");
      expect(src).toContain("buildTruthfulDefaultBio");
      expect(src).toContain("getCoachVideoStatus");
      expect(src).toContain("summarizeTraderDocumentHealth");
      expect(src).toContain("hasConfiguredStandardRates");
      expect(src).toContain("sanitizeFaqsList");
      expect(src).not.toContain('profile.role === "trader"');
      expect(src).not.toContain("12% split fees");
      expect(src).not.toContain("fetchUnmatchedSearches");
    });

    it("AiProfileOptimizerSection.tsx uses getApiUrl, normalizeCoachStateResponse, SPA navigate, and real anchors", () => {
      const src = readRepoFile("src/components/AiProfileOptimizerSection.tsx");
      expect(src).toContain('getApiUrl("/api/profile/coach/state")');
      expect(src).toContain('getApiUrl("/api/profile/coach/acknowledge")');
      expect(src).toContain("normalizeCoachStateResponse");
      expect(src).toContain("useNavigate");
      expect(src).toContain('navigate("/billing")');
      expect(src).toContain('navigate("/ad-studio")');
      expect(src).toContain("handleRestoreDismissed");
      expect(src).toContain('"trader-video-verification"');
      expect(src).toContain('"portfolio"');
      expect(src).toContain('"rates"');
      expect(src).toContain('"faqs"');
      expect(src).not.toContain('window.location.href = "/ad-studio"');
      expect(src).not.toContain('"Auto-Close"');
    });

    it("all Profile Coach target anchor IDs exist in Profile sub-components", () => {
      expect(readRepoFile("src/components/TraderVideoVerificationCard.tsx")).toContain(
        'id="trader-video-verification"'
      );
      expect(readRepoFile("src/components/profile/BioOfferingsCard.tsx")).toContain(
        'id="portfolio"'
      );
      expect(readRepoFile("src/components/profile/RatesFaqsCard.tsx")).toContain('id="rates"');
      expect(readRepoFile("src/components/profile/RatesFaqsCard.tsx")).toContain('id="faqs"');
      expect(readRepoFile("src/components/profile/TrustVerificationCard.tsx")).toContain(
        'id="verification"'
      );
      expect(readRepoFile("src/components/Profile.tsx")).toContain(
        'item.path === "#payments" ? "payments"'
      );
    });
  });
});
