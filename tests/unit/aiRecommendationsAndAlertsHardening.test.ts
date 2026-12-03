import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  isJobStrictMatch,
  filterEligibleRecommendedJobs,
  selectUnnotifiedEmergencyJobs,
  isScheduleWindowActive,
  isExclusiveGatingEnabled,
} from "../../src/services/traderNotificationEngine.ts";

describe("Phase A5: AI Recommended Jobs & Background Match Notifications Hardening", () => {
  const nowMs = Date.parse("2026-11-30T10:00:00.000Z");

  const plumberTrader = {
    uid: "trader_a5_plumber",
    role: "tradesperson",
    capabilities: ["tradesperson"],
    trades: ["Plumbing"],
    category: "Plumbing",
    postcode: "SW1A 1AA",
    lat: 51.501,
    lng: -0.141,
    serviceRadius: 15,
    matchNotificationSettings: {
      schedule: "every_5_hours",
      radiusMiles: 15,
      bypassEmergency: true,
      soundEnabled: true,
    },
    hasExclusiveAddon: false,
  };

  const baseOpenPlumbingJob = {
    id: "job_plumb_1",
    title: "Fix leaking kitchen sink trap",
    description: "Small leak under kitchen sink U-bend",
    category: "Plumbing",
    status: "open",
    homeownerId: "homeowner_other",
    postcodeArea: "SW1A",
    lat: 51.503,
    lng: -0.142,
    quoteCount: 1,
    exclusiveUntil: null,
  };

  describe("1. Strict Eligibility Filter (isJobStrictMatch & filterEligibleRecommendedJobs)", () => {
    it("matches a valid open local job in the trader's exact trade", () => {
      const res = isJobStrictMatch(baseOpenPlumbingJob, plumberTrader, 15, { nowMs });
      expect(res.isMatch).toBe(true);
    });

    it("excludes self-posted jobs, already-quoted jobs, full 5-quote jobs, and other-trader direct jobs", () => {
      const jobs = [
        baseOpenPlumbingJob,
        { ...baseOpenPlumbingJob, id: "job_self", homeownerId: "trader_a5_plumber" },
        { ...baseOpenPlumbingJob, id: "job_quoted" },
        { ...baseOpenPlumbingJob, id: "job_full", quoteCount: 5 },
        { ...baseOpenPlumbingJob, id: "job_direct_other", targetTradespersonId: "trader_someone_else" },
        { ...baseOpenPlumbingJob, id: "job_wrong_trade", category: "Roofing", title: "Replace slate tiles" },
      ];

      const eligible = filterEligibleRecommendedJobs(jobs, plumberTrader, {
        quotedJobIds: new Set(["job_quoted"]),
        nowMs,
      });

      expect(eligible.map((j) => j.id)).toEqual(["job_plumb_1"]);
    });

    it("blocks uncertified traders from regulated Gas Safe jobs", () => {
      const gasBoilerJob = {
        ...baseOpenPlumbingJob,
        id: "job_gas_boiler",
        category: "Gas & Heating",
        title: "Gas boiler installation & CP12 safety certificate",
        description: "Install new combi gas boiler and issue Gas Safe CP12 certificate",
        requiredCertifications: ["Gas Safe Registered"],
      };
      const gasTraderUncertified = {
        ...plumberTrader,
        trades: ["Gas & Heating"],
        category: "Gas & Heating",
        verifiedBadges: [],
        certifications: [],
      };

      const res = isJobStrictMatch(gasBoilerJob, gasTraderUncertified, 15, { nowMs });
      expect(res.isMatch).toBe(false);
    });

    it("respects platform_config exclusive leads toggle during active exclusiveUntil windows", () => {
      const exclusiveJob = {
        ...baseOpenPlumbingJob,
        id: "job_excl_1",
        exclusiveUntil: new Date(nowMs + 20 * 60_000).toISOString(),
      };

      // Enabled by default -> non-addon trader blocked
      expect(isExclusiveGatingEnabled({ paywallEnabled: true })).toBe(true);
      expect(
        isJobStrictMatch(exclusiveJob, plumberTrader, 15, {
          sysConfig: { paywallEnabled: true, paidAddons: { exclusiveLeads: { enabled: true } } },
          nowMs,
        }).isMatch
      ).toBe(false);

      // Admin disabled exclusiveLeads addon -> non-addon trader allowed
      expect(
        isExclusiveGatingEnabled({ paywallEnabled: true, paidAddons: { exclusiveLeads: { enabled: false } } })
      ).toBe(false);
      expect(
        isJobStrictMatch(exclusiveJob, plumberTrader, 15, {
          sysConfig: { paywallEnabled: true, paidAddons: { exclusiveLeads: { enabled: false } } },
          nowMs,
        }).isMatch
      ).toBe(true);
    });
  });

  describe("2. Emergency Deduplication & Schedule Windows", () => {
    it("deduplicates emergency bypass alerts across persisted and session seen IDs", () => {
      const matched = [
        { id: "emerg_old_persisted", urgency: "emergency" },
        { id: "emerg_old_session", isEmergency: true },
        { id: "emerg_brand_new", urgency: "emergency" },
        { id: "std_job", urgency: "standard" },
      ];

      const unnotified = selectUnnotifiedEmergencyJobs(
        matched,
        ["emerg_old_persisted"],
        new Set(["emerg_old_session"])
      );
      expect(unnotified.map((j) => j.id)).toEqual(["emerg_brand_new"]);
    });

    it("evaluates periodic and digest schedules accurately and suppresses silent mode", () => {
      const nineAm = new Date(2026, 10, 30, 9, 0, 0);
      const threePm = new Date(2026, 10, 30, 15, 0, 0);
      const sixHoursBeforeNineAm = nineAm.getTime() - 6 * 3600_000;
      const twoHoursBeforeNineAm = nineAm.getTime() - 2 * 3600_000;
      const fourteenHoursBeforeNineAm = nineAm.getTime() - 14 * 3600_000;

      expect(isScheduleWindowActive("silent_in_app_only", 0, nineAm)).toBe(false);
      expect(isScheduleWindowActive("every_5_hours", sixHoursBeforeNineAm, nineAm)).toBe(true);
      expect(isScheduleWindowActive("every_5_hours", twoHoursBeforeNineAm, nineAm)).toBe(false);
      expect(isScheduleWindowActive("morning_8am", fourteenHoursBeforeNineAm, nineAm)).toBe(true);
      expect(isScheduleWindowActive("morning_8am", fourteenHoursBeforeNineAm, threePm)).toBe(false);
      expect(isScheduleWindowActive("afternoon_2pm", fourteenHoursBeforeNineAm, threePm)).toBe(true);
    });
  });

  describe("3. Security Rules, Cache Resilience & Modal Preservation Guards", () => {
    it("permits owner-only /users/{userId}/recommendations/{recId} cache access in firestore.rules", () => {
      const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
      expect(rules).toContain("match /recommendations/{recId}");
      expect(rules).toContain("allow read, write: if isOwner(userId) || isAdmin();");
    });

    it("wraps cache operations safely in TradesDashboard and preserves dedup timestamps in TraderNotificationPreferencesModal", () => {
      const dashSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/TradesDashboard.tsx"),
        "utf8"
      );
      const modalSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/TraderNotificationPreferencesModal.tsx"),
        "utf8"
      );
      const geminiSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/services/geminiServer.ts"),
        "utf8"
      );

      expect(dashSrc).toContain("filterEligibleRecommendedJobs");
      expect(dashSrc).toContain("[AI Recommendations] Cache read skipped:");
      expect(dashSrc).toContain("[AI Recommendations] Cache write skipped:");
      expect(dashSrc).toContain("parseTimestampToMs(job.boostExpiresAt)");

      const notifHelpersSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/notificationPreferencesHelpers.ts"),
        "utf8"
      );

      expect(modalSrc).toContain("normalizeMatchNotificationSettings");
      expect(notifHelpersSrc).toContain("notifiedEmergencyJobIds");
      expect(notifHelpersSrc).toContain("lastNotifiedAt");
      expect(modalSrc).toContain("Alert Sound & Vibration");
      expect(modalSrc).toContain('url: "/job-feed"');

      expect(geminiSrc).toContain("j.postcodeArea || j.postcode");
      expect(geminiSrc).toContain("j.distanceMiles");
    });
  });
});
