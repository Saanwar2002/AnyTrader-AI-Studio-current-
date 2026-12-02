import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildRollingSixMonthBuckets,
  computeHomeownerAnalytics,
  computeSafePercentage,
  computeTraderAnalytics,
  formatCurrencyGbp,
  parseAnalyticsTimestampMs,
  resolveJobMonetaryValue,
} from "../../src/lib/jobAnalyticsHelpers";

describe("Phase D18 — Job Analytics Hardening", () => {
  describe("resolveJobMonetaryValue & NaN-safe helpers", () => {
    it("never returns NaN when estimateMin or estimateMax are missing or malformed", () => {
      expect(resolveJobMonetaryValue({})).toBe(0);
      expect(resolveJobMonetaryValue({ estimateMin: undefined, estimateMax: undefined })).toBe(0);
      expect(resolveJobMonetaryValue({ estimateMin: 300 })).toBe(300);
      expect(resolveJobMonetaryValue({ estimateMax: 450 })).toBe(450);
      expect(resolveJobMonetaryValue({ estimateMin: 200, estimateMax: 400 })).toBe(300);
      expect(resolveJobMonetaryValue({ estimateMin: "not-a-number", estimateMax: NaN })).toBe(0);
    });

    it("prioritizes finalAmount and agreedPrice over estimate ranges", () => {
      expect(
        resolveJobMonetaryValue({
          finalAmount: 850,
          agreedPrice: 800,
          estimateMin: 400,
          estimateMax: 600,
        })
      ).toBe(850);

      expect(
        resolveJobMonetaryValue({
          agreedPrice: 1250.5,
          estimateMin: 900,
          estimateMax: 1100,
        })
      ).toBe(1250.5);

      expect(
        resolveJobMonetaryValue({
          acceptedQuoteAmount: "£620",
        })
      ).toBe(620);
    });

    it("computes safe percentages without NaN or >100% overflow", () => {
      expect(computeSafePercentage(0, 0)).toBe(0);
      expect(computeSafePercentage(5, 0)).toBe(0);
      expect(computeSafePercentage(-10, 100)).toBe(0);
      expect(computeSafePercentage(15000, 5000)).toBe(100);
      expect(computeSafePercentage(1, 4)).toBe(25);
      expect(computeSafePercentage(2, 3)).toBe(66.7);
    });

    it("formats GBP amounts safely without NaN", () => {
      expect(formatCurrencyGbp(0)).toBe("£0");
      expect(formatCurrencyGbp(-45)).toBe("£0");
      expect(formatCurrencyGbp(Number.NaN)).toBe("£0");
      expect(formatCurrencyGbp(1250)).toBe("£1,250");
      expect(formatCurrencyGbp(1250.5)).toBe("£1,250.50");
    });

    it("parses Firestore Timestamps, seconds objects, ISO strings, and epoch numbers", () => {
      const iso = "2026-11-15T10:00:00.000Z";
      const expected = Date.parse(iso);
      expect(parseAnalyticsTimestampMs(iso)).toBe(expected);
      expect(parseAnalyticsTimestampMs({ toMillis: () => expected })).toBe(expected);
      expect(parseAnalyticsTimestampMs({ seconds: Math.floor(expected / 1000) })).toBe(expected);
      expect(parseAnalyticsTimestampMs(Math.floor(expected / 1000))).toBe(expected);
      expect(parseAnalyticsTimestampMs(null)).toBeNull();
      expect(parseAnalyticsTimestampMs("invalid-date")).toBeNull();
    });

    it("builds 6 rolling UTC calendar month buckets across year boundaries", () => {
      const feb2026 = Date.UTC(2026, 1, 15); // Feb 15, 2026
      const buckets = buildRollingSixMonthBuckets(feb2026);
      expect(buckets).toHaveLength(6);
      expect(buckets.map((b) => b.key)).toEqual([
        "2025-09",
        "2025-10",
        "2025-11",
        "2025-12",
        "2026-01",
        "2026-02",
      ]);
      expect(buckets.map((b) => b.label)).toEqual([
        "Sep",
        "Oct",
        "Nov",
        "Dec",
        "Jan",
        "Feb",
      ]);
    });
  });

  describe("computeTraderAnalytics", () => {
    const fixedNow = Date.UTC(2026, 11, 2); // Dec 2, 2026

    it("handles empty trader data cleanly without NaN or fabricated metrics", () => {
      const result = computeTraderAnalytics({
        jobs: [],
        quotes: [],
        invoices: [],
        nowMs: fixedNow,
      });

      expect(result.totalEarned).toBe(0);
      expect(result.paidInvoicesTotal).toBe(0);
      expect(result.outstandingInvoicesTotal).toBe(0);
      expect(result.winRatePercent).toBe(0);
      expect(result.avgQuoteValue).toBe(0);
      expect(result.periodEarningsTotal).toBe(0);
      expect(result.categoryBreakdown).toEqual([]);
      expect(result.monthlySeries).toHaveLength(6);
      expect(result.insight.title).toMatch(/Track Record/i);
    });

    it("dedupes paid invoices linked to completed jobs, ignores void invoices, and caps category sharePercent at 100%", () => {
      const jobs = [
        {
          id: "job-1",
          status: "completed",
          category: "Heating & Boilers",
          agreedPrice: 6500,
          completedAt: "2026-11-10T12:00:00.000Z",
        },
        // Duplicate ID should be deduped safely
        {
          id: "job-1",
          status: "completed",
          category: "Heating & Boilers",
          agreedPrice: 6500,
          completedAt: "2026-11-10T12:00:00.000Z",
        },
        {
          id: "job-2",
          status: "completed",
          category: "Plumbing",
          finalAmount: 900,
          completedAt: "2026-12-01T09:00:00.000Z",
        },
        {
          id: "job-3",
          status: "in_progress",
          category: "Plumbing",
          agreedPrice: 1200,
          createdAt: "2026-12-01T14:00:00.000Z",
        },
      ];

      const invoices = [
        // Linked to job-1 -> must NOT double-count £6,500
        {
          id: "inv-1",
          jobId: "job-1",
          status: "paid",
          totalAmount: 6500,
          paidAt: "2026-11-12T10:00:00.000Z",
        },
        // Standalone manual paid invoice -> SHOULD count
        {
          id: "inv-2",
          status: "paid",
          category: "Electrical",
          totalAmount: 450,
          paidAt: "2026-10-05T10:00:00.000Z",
        },
        // Void invoice -> MUST be ignored
        {
          id: "inv-3",
          status: "void",
          totalAmount: 9999,
          createdAt: "2026-11-01T10:00:00.000Z",
        },
        // Outstanding invoice -> tracked separately
        {
          id: "inv-4",
          status: "sent",
          totalAmount: 350,
          createdAt: "2026-11-28T10:00:00.000Z",
        },
      ];

      const quotes = [
        { id: "q-1", status: "accepted", amount: 6500, createdAt: "2026-11-01T08:00:00.000Z" },
        { id: "q-2", status: "accepted", amount: 900, createdAt: "2026-11-25T08:00:00.000Z" },
        { id: "q-3", status: "pending", amount: 1200, createdAt: "2026-12-01T08:00:00.000Z" },
        { id: "q-4", status: "rejected", amount: 600, createdAt: "2026-10-12T08:00:00.000Z" },
      ];

      const result = computeTraderAnalytics({ jobs, quotes, invoices, nowMs: fixedNow });

      // £6,500 (inv-1 for job-1) + £450 (inv-2 standalone) + £900 (job-2 uninvoiced) = £7,850
      expect(result.paidInvoicesTotal).toBe(6950);
      expect(result.totalEarned).toBe(7850);
      expect(result.outstandingInvoicesTotal).toBe(350);
      expect(result.activePipelineValue).toBe(1200);

      expect(result.totalQuotes).toBe(4);
      expect(result.acceptedQuotes).toBe(2);
      expect(result.pendingQuotes).toBe(1);
      expect(result.rejectedQuotes).toBe(1);
      expect(result.winRatePercent).toBe(50);
      expect(result.avgQuoteValue).toBe(2300);

      expect(result.jobStatusCounts).toEqual({
        completed: 2,
        inProgress: 1,
        other: 0,
        total: 3,
      });

      expect(result.periodEarningsTotal).toBe(7850);
      expect(result.periodQuotesSentTotal).toBe(4);
      expect(result.periodQuotesWonTotal).toBe(2);

      // Top category > £5,000 must still cap at 100%
      expect(result.categoryBreakdown[0].name).toBe("Heating & Boilers");
      expect(result.categoryBreakdown[0].amount).toBe(6500);
      expect(result.categoryBreakdown[0].sharePercent).toBe(100);
      expect(result.categoryBreakdown.every((c) => c.sharePercent <= 100 && c.sharePercent >= 0)).toBe(true);
    });
  });

  describe("computeHomeownerAnalytics", () => {
    const fixedNow = Date.UTC(2026, 11, 2); // Dec 2, 2026

    it("handles empty homeowner jobs cleanly with zero NaN and zero fabricated savings", () => {
      const result = computeHomeownerAnalytics({ jobs: [], nowMs: fixedNow });
      expect(result.totalSpent).toBe(0);
      expect(result.avgJobCost).toBe(0);
      expect(result.totalJobs).toBe(0);
      expect(result.totalQuotesReceived).toBe(0);
      expect(result.avgQuotesPerJob).toBe(0);
      expect(result.categoryBreakdown).toEqual([]);
      expect(result.monthlySeries).toHaveLength(6);
      expect(result.insight.body).not.toContain("£240");
    });

    it("computes real spend, quote averages, status counts, and category bars accurately", () => {
      const jobs = [
        {
          id: "hj-1",
          status: "completed",
          category: "Roofing",
          agreedPrice: 7200,
          quoteCount: 4,
          createdAt: "2026-10-03T10:00:00.000Z",
          completedAt: "2026-10-20T10:00:00.000Z",
        },
        {
          id: "hj-2",
          status: "completed",
          category: "Plumbing",
          estimateMin: 200,
          estimateMax: 400,
          quoteCount: 2,
          createdAt: "2026-11-04T10:00:00.000Z",
          completedAt: "2026-11-08T10:00:00.000Z",
        },
        {
          id: "hj-3",
          status: "in_progress",
          category: "Plumbing",
          agreedPrice: 500,
          quoteCount: 3,
          createdAt: "2026-12-01T10:00:00.000Z",
        },
        {
          id: "hj-4",
          status: "posted",
          category: "Electrical",
          quoteCount: 0,
          createdAt: "2026-12-02T08:00:00.000Z",
        },
      ];

      const result = computeHomeownerAnalytics({ jobs, nowMs: fixedNow });

      expect(result.totalSpent).toBe(7500);
      expect(result.committedSpend).toBe(500);
      expect(result.avgJobCost).toBe(3750);
      expect(result.totalJobs).toBe(4);
      expect(result.totalQuotesReceived).toBe(9);
      expect(result.avgQuotesPerJob).toBe(2.3);
      expect(result.statusCounts).toEqual({
        completed: 2,
        inProgress: 1,
        pending: 1,
        cancelled: 0,
        total: 4,
      });
      expect(result.periodSpendTotal).toBe(7500);
      expect(result.periodQuotesTotal).toBe(9);
      expect(result.categoryBreakdown[0]).toMatchObject({
        name: "Roofing",
        amount: 7200,
        count: 1,
        sharePercent: 100,
      });
    });
  });

  describe("Analytics.tsx static regression guards", () => {
    const analyticsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/Analytics.tsx"),
      "utf-8"
    );

    it("removes all fabricated demo data and mock calculations", () => {
      expect(analyticsSrc).not.toContain("Mock calculation");
      expect(analyticsSrc).not.toContain("savedVsMarket");
      expect(analyticsSrc).not.toContain("4.2h");
      expect(analyticsSrc).not.toContain("£9,700");
      expect(analyticsSrc).not.toContain("£240");
      expect(analyticsSrc).not.toContain('name: "Oct", spend: 1200');
      expect(analyticsSrc).not.toContain("AI Price Check");
    });

    it("is role-aware for tradespeople/businesses and homeowners", () => {
      expect(analyticsSrc).toContain("isTradeProviderAccount");
      expect(analyticsSrc).toContain('where("acceptedTradespersonId", "==", user.uid)');
      expect(analyticsSrc).toContain('where("assignedTraderId", "==", user.uid)');
      expect(analyticsSrc).toContain('collectionGroup(db, "quotes")');
      expect(analyticsSrc).toContain('where("tradespersonId", "==", user.uid)');
      expect(analyticsSrc).toContain('collection(db, "invoices")');
      expect(analyticsSrc).toContain('where("traderId", "==", user.uid)');
      expect(analyticsSrc).toContain('where("homeownerId", "==", user.uid)');
    });

    it("wires all three interactive tabs and AGENTS.md compliant styling", () => {
      expect(analyticsSrc).toContain('activeTab === "primary"');
      expect(analyticsSrc).toContain('activeTab === "quotes"');
      expect(analyticsSrc).toContain('activeTab === "categories"');
      expect(analyticsSrc).toContain("border-white/20");
      expect(analyticsSrc).not.toContain("text-slate-400");
      expect(analyticsSrc).not.toContain("border-orange-100");
    });
  });
});
