import { textContainsTokenMatch } from "./fuzzyMatch";
import {
  computeJobTraderDistance,
  extractJobDate,
  parseTimestampToMs,
} from "./unifiedJobMatching";

export function isActiveTraderQuote(quote: Record<string, any> | null | undefined): boolean {
  if (!quote) return false;
  const status = String(quote.status || "pending").toLowerCase();
  return !["withdrawn", "rejected", "cancelled"].includes(status);
}

export function isJobBoostActive(
  job: Record<string, any> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!job || job.isBoosted !== true) return false;
  const expMs = parseTimestampToMs(job.boostExpiresAt);
  if (expMs !== null) {
    return nowMs < expMs;
  }
  return true;
}

export function getJobPostedTimestampMs(job: Record<string, any> | null | undefined): number {
  if (!job) return 0;
  return (
    parseTimestampToMs(job.postedDate) ??
    parseTimestampToMs(job.createdAt) ??
    parseTimestampToMs(job.updatedAt) ??
    0
  );
}

export function resolveQueryCategoriesForTrader(
  rawCategories: string[],
  resolveCanonical: (term: string) => string | null | undefined
): string[] {
  const canonicalSet = new Set<string>();
  for (const raw of rawCategories || []) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) continue;
    const resolved = resolveCanonical(trimmed);
    if (resolved && resolved.trim()) {
      canonicalSet.add(resolved.trim());
    } else {
      canonicalSet.add(trimmed);
    }
  }
  const list = Array.from(canonicalSet);
  // Firestore `in` supports up to 10 safely (if trader has >10 categories, return empty to avoid silent truncation)
  if (list.length === 0 || list.length > 10) return [];
  return list;
}

export function matchesUrgencySelection(
  job: Record<string, any>,
  urgencyFilter: string,
  nowMs: number = Date.now()
): boolean {
  if (!urgencyFilter || urgencyFilter === "any") return true;
  const u = String(job?.urgency || "").toLowerCase();
  if (urgencyFilter === "emergency") {
    return u === "emergency" || u === "asap" || u === "urgent" || job?.isEmergency === true;
  }
  if (urgencyFilter === "this_week") {
    return u === "this_week";
  }
  if (urgencyFilter === "flexible") {
    return u === "flexible" || u === "routine";
  }
  if (urgencyFilter === "this_month") {
    const thirtyDaysFromNow = nowMs + 30 * 24 * 60 * 60 * 1000;
    const resolvedJobDate = extractJobDate(job);
    if (resolvedJobDate) {
      const jobDateMs = parseTimestampToMs(resolvedJobDate);
      return jobDateMs !== null && jobDateMs >= nowMs - 24 * 60 * 60 * 1000 && jobDateMs <= thirtyDaysFromNow;
    }
    return ["flexible", "routine", "this_week", "asap", "urgent"].includes(u);
  }
  return u === urgencyFilter.toLowerCase();
}

export function matchesPriceSelection(job: Record<string, any>, priceFilter: string): boolean {
  if (!priceFilter || priceFilter === "any") return true;
  const min = Number(job?.estimateMin || 0);
  const max = Number(job?.estimateMax || 0);
  const effectiveMax = max > 0 ? max : min;
  const effectiveMin = min > 0 ? min : max;
  if (effectiveMin <= 0 && effectiveMax <= 0) {
    return false;
  }
  if (priceFilter === "under_500") return effectiveMax <= 500;
  if (priceFilter === "500_2000") {
    return (effectiveMin >= 500 && effectiveMin <= 2000) || (effectiveMax >= 500 && effectiveMax <= 2000);
  }
  if (priceFilter === "2000_5000") {
    return (effectiveMin >= 2000 && effectiveMin <= 5000) || (effectiveMax >= 2000 && effectiveMax <= 5000);
  }
  if (priceFilter === "over_5000") return effectiveMin >= 5000 || effectiveMax >= 5000;
  return true;
}

export function matchesSavedFilter(
  job: Record<string, any>,
  savedFilter: Record<string, any>,
  options?: {
    profile?: any;
    userCoords?: { lat: number; lng: number } | null;
    nowMs?: number;
  }
): boolean {
  if (!savedFilter) return true;

  if (savedFilter.searchTerm && String(savedFilter.searchTerm).trim() !== "") {
    const term = String(savedFilter.searchTerm).toLowerCase().trim();
    const inTitle = textContainsTokenMatch(job.title || "", term);
    const inDesc = textContainsTokenMatch(job.description || "", term);
    const inCat = String(job.category || "").toLowerCase().includes(term);
    const inJobNo = String(job.jobNo || "").toLowerCase().includes(term);
    if (!inTitle && !inDesc && !inCat && !inJobNo) return false;
  }

  const fCats: string[] = Array.isArray(savedFilter.categories)
    ? savedFilter.categories
    : savedFilter.category
    ? [savedFilter.category]
    : [];
  if (fCats.length > 0 && !fCats.includes(job.category)) {
    return false;
  }

  if (savedFilter.urgencyFilter && savedFilter.urgencyFilter !== "any") {
    if (!matchesUrgencySelection(job, savedFilter.urgencyFilter, options?.nowMs)) {
      return false;
    }
  }

  if (savedFilter.priceFilter && savedFilter.priceFilter !== "any") {
    if (!matchesPriceSelection(job, savedFilter.priceFilter)) {
      return false;
    }
  }

  if (savedFilter.distanceFilter && savedFilter.distanceFilter !== "any") {
    const maxDist = Number(savedFilter.distanceFilter);
    if (!Number.isNaN(maxDist) && maxDist > 0) {
      const distEval = computeJobTraderDistance(options?.profile, job, options?.userCoords || null);
      if (distEval.distanceMiles !== null) {
        if (distEval.distanceMiles > maxDist) return false;
      } else if (options?.userCoords || options?.profile?.postcode) {
        return false;
      }
    }
  }

  return true;
}

export function mapAiUrgencyToFilter(aiUrgency?: string | null): string | null {
  if (!aiUrgency) return null;
  const norm = String(aiUrgency).trim().toLowerCase();
  if (["emergency", "asap", "urgent", "immediate", "today"].includes(norm)) return "emergency";
  if (["this_week", "this week", "soon", "within_week"].includes(norm)) return "this_week";
  if (["this_month", "this month", "within_month"].includes(norm)) return "this_month";
  if (["flexible", "routine", "standard", "low"].includes(norm)) return "flexible";
  return null;
}

export function formatUrgencyLabel(job: Record<string, any>): string {
  const u = String(job?.urgency || "").toLowerCase();
  if (u === "specific_date" && job?.jobDate) {
    const ms = parseTimestampToMs(job.jobDate);
    if (ms) {
      return `Date: ${new Date(ms).toLocaleDateString("en-GB")}`;
    }
  }
  if (u === "emergency") return "Emergency";
  if (u === "asap" || u === "urgent") return "ASAP";
  if (u === "this_week") return "This Week";
  if (u === "this_month") return "This Month";
  if (u === "routine") return "Routine";
  if (u === "flexible" || !u) return "Flexible";
  return u
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function formatJobBudgetRange(job: Record<string, any>): {
  label: string;
  hasRange: boolean;
} {
  const min = Number(job?.estimateMin || 0);
  const max = Number(job?.estimateMax || 0);
  if (min > 0 && max > 0) {
    return { label: min === max ? `£${min}` : `£${min} - £${max}`, hasRange: true };
  }
  if (min > 0) {
    return { label: `From £${min}`, hasRange: true };
  }
  if (max > 0) {
    return { label: `Up to £${max}`, hasRange: true };
  }
  return { label: "Open Budget", hasRange: false };
}

export function sortJobFeedItems(
  jobs: Record<string, any>[],
  options: {
    sortBy: "match" | "newest" | "urgency" | "completion";
    matchScores?: Record<string, { compositeScore?: number }>;
    nowMs?: number;
  }
): Record<string, any>[] {
  const { sortBy, matchScores = {}, nowMs = Date.now() } = options;

  return [...jobs].sort((a, b) => {
    // 1. Active boosted emergency jobs go to top (expired boosts do NOT pin forever)
    const aBoost = isJobBoostActive(a, nowMs);
    const bBoost = isJobBoostActive(b, nowMs);
    if (aBoost && !bBoost) return -1;
    if (!aBoost && bBoost) return 1;

    // 2. Best Match sort
    if (sortBy === "match") {
      const scoreA = matchScores[a.id]?.compositeScore || 0;
      const scoreB = matchScores[b.id]?.compositeScore || 0;
      if (scoreA !== scoreB) {
        return scoreB - scoreA;
      }
      return getJobPostedTimestampMs(b) - getJobPostedTimestampMs(a);
    }

    // 3. Newest sort (handles ISO strings, Firestore Timestamps, and numbers)
    if (sortBy === "newest") {
      return getJobPostedTimestampMs(b) - getJobPostedTimestampMs(a);
    }

    // 4. Urgency sort
    if (sortBy === "urgency") {
      const urgencyOrder = ["emergency", "asap", "urgent", "this_week", "specific_date", "this_month", "flexible", "routine"];
      const indexA = urgencyOrder.indexOf(String(a.urgency || "").toLowerCase());
      const indexB = urgencyOrder.indexOf(String(b.urgency || "").toLowerCase());
      const rankDiff = (indexA === -1 ? 99 : indexA) - (indexB === -1 ? 99 : indexB);
      if (rankDiff !== 0) return rankDiff;
      return getJobPostedTimestampMs(b) - getJobPostedTimestampMs(a);
    }

    // 5. Completion time sort (missing completion estimates sort to bottom, not 0 hours)
    if (sortBy === "completion") {
      const getHours = (val: any, unit: string) => {
        const num = parseFloat(val);
        if (!Number.isFinite(num) || num <= 0) return Number.POSITIVE_INFINITY;
        const u = String(unit || "hours").toLowerCase();
        if (u.startsWith("day")) return num * 24;
        if (u.startsWith("week")) return num * 168;
        return num;
      };
      const hoursA = getHours(a.estimatedCompletionTime, a.estimatedCompletionTimeUnit);
      const hoursB = getHours(b.estimatedCompletionTime, b.estimatedCompletionTimeUnit);
      if (hoursA !== hoursB) return hoursA - hoursB;
      return getJobPostedTimestampMs(b) - getJobPostedTimestampMs(a);
    }

    return 0;
  });
}

export function buildQuoteMilestonesForDepositTerm(
  amountGbp: number,
  depositTerm?: string | null
): Array<{
  id: string;
  title: string;
  amount: number;
  description: string;
}> {
  const totalPence = Math.round(Number(amountGbp || 0) * 100);
  const totalGbp = totalPence / 100;
  if (totalGbp < 400) {
    return [
      {
        id: "m1",
        title: "Service Delivery",
        amount: totalGbp,
        description: "Full job service completion",
      },
    ];
  }

  const normalizedTerm = String(depositTerm || "").trim().toLowerCase();
  if (normalizedTerm === "0_percent_completion") {
    return [
      {
        id: "m1",
        title: "Final Completion & Handover",
        amount: totalGbp,
        description: "100% payable upon completion and homeowner sign-off (0% upfront deposit)",
      },
    ];
  }

  if (normalizedTerm === "25_percent_upfront") {
    const m1Pence = Math.round(totalPence * 0.25);
    const m2Pence = totalPence - m1Pence;
    return [
      {
        id: "m1",
        title: "Upfront Deposit & Materials (25%)",
        amount: m1Pence / 100,
        description: "25% upfront deposit for materials and commencement",
      },
      {
        id: "m2",
        title: "Final Completion & Handover (75%)",
        amount: m2Pence / 100,
        description: "Remaining 75% payable upon final completion and sign-off",
      },
    ];
  }

  if (normalizedTerm === "50_percent_milestone") {
    const m1Pence = Math.round(totalPence * 0.5);
    const m2Pence = totalPence - m1Pence;
    return [
      {
        id: "m1",
        title: "Stage 1 Commencement / Mid-way (50%)",
        amount: m1Pence / 100,
        description: "50% stage milestone for materials and initial progress",
      },
      {
        id: "m2",
        title: "Final Completion & Handover (50%)",
        amount: m2Pence / 100,
        description: "Final 50% payable upon completion and homeowner sign-off",
      },
    ];
  }

  // Default 3-stage Project Track split (30% / 40% / 30%) when no specific deposit structure is supplied
  const m1Pence = Math.floor(totalPence * 0.3);
  const m2Pence = Math.floor(totalPence * 0.4);
  const m3Pence = totalPence - m1Pence - m2Pence;

  return [
    {
      id: "m1",
      title: "Commencement & Materials",
      amount: m1Pence / 100,
      description: "Commencement and initial materials",
    },
    {
      id: "m2",
      title: "Mid-way Progress",
      amount: m2Pence / 100,
      description: "Mid-way milestone verification",
    },
    {
      id: "m3",
      title: "Final Completion & Handover",
      amount: m3Pence / 100,
      description: "Final delivery and customer sign-off",
    },
  ];
}

export function buildQuickQuoteMilestones(
  amountGbp: number,
  depositTerm?: string | null
): Array<{
  id: string;
  title: string;
  amount: number;
  description: string;
}> {
  return buildQuoteMilestonesForDepositTerm(amountGbp, depositTerm);
}
