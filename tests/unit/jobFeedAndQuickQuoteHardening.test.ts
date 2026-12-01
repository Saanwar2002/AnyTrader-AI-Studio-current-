import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildQuickQuoteMilestones,
  formatJobBudgetRange,
  formatUrgencyLabel,
  getJobPostedTimestampMs,
  isActiveTraderQuote,
  isJobBoostActive,
  mapAiUrgencyToFilter,
  matchesPriceSelection,
  matchesSavedFilter,
  matchesUrgencySelection,
  resolveQueryCategoriesForTrader,
  sortJobFeedItems,
} from "../../src/lib/jobFeedHelpers";

describe("Phase B7 — Job Feed & QuickQuote Hardening", () => {
  describe("isActiveTraderQuote", () => {
    it("treats pending, accepted, and shortlisted quotes as active", () => {
      expect(isActiveTraderQuote({ status: "pending", amount: 250 })).toBe(true);
      expect(isActiveTraderQuote({ status: "accepted", amount: 500 })).toBe(true);
      expect(isActiveTraderQuote({ amount: 180 })).toBe(true);
    });

    it("excludes withdrawn, rejected, and cancelled quotes so traders can re-quote", () => {
      expect(isActiveTraderQuote({ status: "withdrawn", amount: 250 })).toBe(false);
      expect(isActiveTraderQuote({ status: "rejected", amount: 250 })).toBe(false);
      expect(isActiveTraderQuote({ status: "cancelled", amount: 250 })).toBe(false);
      expect(isActiveTraderQuote(null)).toBe(false);
    });
  });

  describe("isJobBoostActive", () => {
    it("recognizes active boosts and unpins expired boosts", () => {
      const now = Date.parse("2026-12-01T12:00:00Z");
      expect(
        isJobBoostActive(
          { isBoosted: true, boostExpiresAt: "2026-12-01T14:00:00Z" },
          now
        )
      ).toBe(true);
      expect(
        isJobBoostActive(
          { isBoosted: true, boostExpiresAt: "2026-12-01T10:00:00Z" },
          now
        )
      ).toBe(false);
      expect(isJobBoostActive({ isBoosted: false }, now)).toBe(false);
      expect(isJobBoostActive({ isBoosted: true }, now)).toBe(true);
    });
  });

  describe("getJobPostedTimestampMs & sortJobFeedItems", () => {
    it("parses ISO strings on public_job_cards as well as Firestore Timestamps", () => {
      const isoJob = { id: "iso", postedDate: "2026-12-01T10:30:00.000Z" };
      const tsJob = { id: "ts", createdAt: { seconds: 1796117400 } };
      expect(getJobPostedTimestampMs(isoJob)).toBe(Date.parse("2026-12-01T10:30:00.000Z"));
      expect(getJobPostedTimestampMs(tsJob)).toBe(1796117400 * 1000);
    });

    it("sorts ISO-dated jobs accurately for newest and match tie-breaks, and unpins expired boosts", () => {
      const now = Date.parse("2026-12-01T12:00:00Z");
      const jobs = [
        {
          id: "older-expired-boost",
          isBoosted: true,
          boostExpiresAt: "2026-12-01T08:00:00Z",
          postedDate: "2026-12-01T07:00:00Z",
        },
        {
          id: "newest-standard",
          isBoosted: false,
          postedDate: "2026-12-01T11:45:00Z",
        },
        {
          id: "active-boost",
          isBoosted: true,
          boostExpiresAt: "2026-12-01T15:00:00Z",
          postedDate: "2026-12-01T09:00:00Z",
        },
        {
          id: "mid-standard",
          isBoosted: false,
          postedDate: "2026-12-01T10:00:00Z",
        },
      ];

      const newestOrder = sortJobFeedItems(jobs, { sortBy: "newest", nowMs: now }).map((j) => j.id);
      expect(newestOrder).toEqual([
        "active-boost",
        "newest-standard",
        "mid-standard",
        "older-expired-boost",
      ]);

      const matchOrder = sortJobFeedItems(jobs, {
        sortBy: "match",
        nowMs: now,
        matchScores: {
          "newest-standard": { compositeScore: 80 },
          "mid-standard": { compositeScore: 80 },
          "older-expired-boost": { compositeScore: 95 },
          "active-boost": { compositeScore: 50 },
        },
      }).map((j) => j.id);
      expect(matchOrder).toEqual([
        "active-boost",
        "older-expired-boost",
        "newest-standard",
        "mid-standard",
      ]);
    });

    it("places jobs with missing completion time estimates at the bottom when sorting by completion", () => {
      const jobs = [
        { id: "missing", postedDate: "2026-12-01T11:00:00Z" },
        { id: "two-days", estimatedCompletionTime: "2", estimatedCompletionTimeUnit: "days", postedDate: "2026-12-01T10:00:00Z" },
        { id: "three-hours", estimatedCompletionTime: "3", estimatedCompletionTimeUnit: "hours", postedDate: "2026-12-01T09:00:00Z" },
      ];
      const order = sortJobFeedItems(jobs, { sortBy: "completion" }).map((j) => j.id);
      expect(order).toEqual(["three-hours", "two-days", "missing"]);
    });
  });

  describe("resolveQueryCategoriesForTrader", () => {
    it("expands trade synonyms to canonical category names and deduplicates", () => {
      const map: Record<string, string> = {
        Plumber: "Plumbing & Heating",
        "Boiler Repair": "Plumbing & Heating",
        Electrician: "Electrical",
      };
      const resolved = resolveQueryCategoriesForTrader(
        ["Plumber", "Boiler Repair", "Electrician"],
        (term) => map[term] || null
      );
      expect(resolved).toEqual(["Plumbing & Heating", "Electrical"]);
    });

    it("returns an empty array when >10 canonical categories to prevent silent Firestore in-query truncation", () => {
      const many = Array.from({ length: 11 }, (_, i) => `Category ${i + 1}`);
      expect(resolveQueryCategoriesForTrader(many, (t) => t)).toEqual([]);
    });
  });

  describe("Urgency, Price, Saved Filters & AI Urgency Mapping", () => {
    it("handles this_month, emergency/urgent/asap, and routine/flexible consistently", () => {
      const now = Date.parse("2026-12-01T12:00:00Z");
      expect(matchesUrgencySelection({ urgency: "urgent" }, "emergency", now)).toBe(true);
      expect(matchesUrgencySelection({ urgency: "routine" }, "flexible", now)).toBe(true);
      expect(matchesUrgencySelection({ urgency: "specific_date", jobDate: "2026-12-15" }, "this_month", now)).toBe(true);
      expect(matchesUrgencySelection({ urgency: "specific_date", jobDate: "2027-03-15" }, "this_month", now)).toBe(false);
    });

    it("excludes unpriced (0/0) jobs from strict price buckets", () => {
      expect(matchesPriceSelection({ estimateMin: 0, estimateMax: 0 }, "under_500")).toBe(false);
      expect(matchesPriceSelection({ estimateMin: 150, estimateMax: 350 }, "under_500")).toBe(true);
      expect(matchesPriceSelection({ estimateMin: 0, estimateMax: 6000 }, "over_5000")).toBe(true);
      expect(matchesPriceSelection({ estimateMin: 0, estimateMax: 0 }, "any")).toBe(true);
    });

    it("evaluates saved filters including distanceFilter and this_month", () => {
      const now = Date.parse("2026-12-01T12:00:00Z");
      const nearJob = {
        id: "near",
        title: "Boiler service needed",
        description: "Annual check",
        category: "Plumbing & Heating",
        urgency: "specific_date",
        jobDate: "2026-12-10",
        estimateMin: 100,
        estimateMax: 200,
        location: { lat: 51.5074, lng: -0.1278 },
      };
      const farJob = {
        ...nearJob,
        id: "far",
        location: { lat: 53.4808, lng: -2.2426 }, // Manchester (~163 miles away)
      };

      const savedFilter = {
        searchTerm: "boiler",
        categories: ["Plumbing & Heating"],
        urgencyFilter: "this_month",
        priceFilter: "under_500",
        distanceFilter: "20",
      };

      const opts = {
        profile: { location: { lat: 51.509, lng: -0.118 } },
        userCoords: { lat: 51.509, lng: -0.118 },
        nowMs: now,
      };

      expect(matchesSavedFilter(nearJob, savedFilter, opts)).toBe(true);
      expect(matchesSavedFilter(farJob, savedFilter, opts)).toBe(false);
    });

    it("maps AI natural-language urgency strings to valid feed filter values", () => {
      expect(mapAiUrgencyToFilter("urgent")).toBe("emergency");
      expect(mapAiUrgencyToFilter("ASAP")).toBe("emergency");
      expect(mapAiUrgencyToFilter("this week")).toBe("this_week");
      expect(mapAiUrgencyToFilter("within_month")).toBe("this_month");
      expect(mapAiUrgencyToFilter("flexible")).toBe("flexible");
      expect(mapAiUrgencyToFilter("unknown")).toBeNull();
    });
  });

  describe("Formatting & QuickQuote Milestones", () => {
    it("formats urgency labels cleanly without raw snake_case or Invalid Date", () => {
      expect(formatUrgencyLabel({ urgency: "this_week" })).toBe("This Week");
      expect(formatUrgencyLabel({ urgency: "specific_date", jobDate: "not-a-date" })).toBe("Specific Date");
      expect(formatUrgencyLabel({ urgency: "specific_date", jobDate: "2026-12-20" })).toContain("Date:");
    });

    it("formats budget ranges cleanly and replaces 0-0 with Open Budget", () => {
      expect(formatJobBudgetRange({ estimateMin: 0, estimateMax: 0 })).toEqual({
        label: "Open Budget",
        hasRange: false,
      });
      expect(formatJobBudgetRange({ estimateMin: 250, estimateMax: 450 })).toEqual({
        label: "£250 - £450",
        hasRange: true,
      });
      expect(formatJobBudgetRange({ estimateMin: 300, estimateMax: 0 })).toEqual({
        label: "From £300",
        hasRange: true,
      });
    });

    it("generates penny-exact milestones with zero floating point drift", () => {
      const small = buildQuickQuoteMilestones(199.99);
      expect(small).toHaveLength(1);
      expect(small[0].amount).toBe(199.99);

      const large = buildQuickQuoteMilestones(499.99);
      expect(large).toHaveLength(3);
      const sumPence = large.reduce((acc, m) => acc + Math.round(m.amount * 100), 0);
      expect(sumPence).toBe(49999);
    });
  });

  describe("Static UI Contract Safeguards", () => {
    it("declares all React hooks in QuickQuoteModal before conditional early return", () => {
      const modalSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/job-feed/QuickQuoteModal.tsx"),
        "utf8"
      );
      const returnIdx = modalSrc.indexOf("if (!isOpen || !job) return null;");
      expect(returnIdx).toBeGreaterThan(-1);
      const afterEarlyReturn = modalSrc.slice(returnIdx);
      expect(afterEarlyReturn).not.toMatch(/\buseState\s*\(/);
      expect(afterEarlyReturn).not.toMatch(/\buseEffect\s*\(/);
      expect(afterEarlyReturn).not.toMatch(/\buseMemo\s*\(/);
    });

    it("wires JobFeed with 2-arg onQuoteSubmitted, isTradeProvider, UID-based direct isolation, and ISO timestamps", () => {
      const feedSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/JobFeed.tsx"),
        "utf8"
      );
      expect(feedSrc).toContain("onQuoteSubmitted={(jobId, submittedQuote) =>");
      expect(feedSrc).toContain("isTraderInvitedToJob(job, user?.uid)");
      expect(feedSrc).toContain("evaluateCertificationEligibility(profile, job).eligible");
      expect(feedSrc).toContain("getJobPostedTimestampMs(job)");
      expect(feedSrc).not.toContain('profile?.role === "tradesperson"');
      expect(feedSrc).not.toContain('profile?.role !== "tradesperson"');
      expect(feedSrc).not.toContain("createdAt?.seconds");
    });
  });
});
