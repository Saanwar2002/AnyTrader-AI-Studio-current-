import { parseTimestampToMs } from "./unifiedJobMatching";

export type QuoteFilterTab =
  | "all"
  | "pending"
  | "accepted"
  | "rejected"
  | "recurring"
  | "requote_requested"
  | "withdrawn";

export type TradeJobFilterTab = "all" | "active" | "completed" | "disputed";

export function normalizeQuoteRecord(
  docId: string,
  data: Record<string, any> | null | undefined,
  parentJobId?: string | null
): Record<string, any> {
  const safe = data || {};
  const jobId = String(safe.jobId || parentJobId || "").trim();
  const status = String(safe.status || "pending").trim().toLowerCase();
  return {
    ...safe,
    id: docId,
    jobId,
    status,
  };
}

export function matchesQuoteFilterTab(
  quote: Record<string, any> | null | undefined,
  filterTab: string
): boolean {
  if (!quote) return false;
  if (filterTab === "all") return true;
  const status = String(quote.status || "pending").trim().toLowerCase();
  if (filterTab === "pending") {
    return status === "pending" || status === "requoted" || status === "submitted";
  }
  return status === filterTab.toLowerCase();
}

export function getQuoteStatusDisplay(rawStatus: unknown): {
  label: string;
  tone: "green" | "red" | "amber" | "blue" | "slate";
} {
  const status = String(rawStatus || "pending").trim().toLowerCase();
  if (status === "accepted") return { label: "Accepted", tone: "green" };
  if (status === "rejected") return { label: "Rejected", tone: "red" };
  if (status === "withdrawn") return { label: "Withdrawn", tone: "slate" };
  if (status === "requote_requested") return { label: "Requote Requested", tone: "amber" };
  if (status === "requoted") return { label: "Revised Quote", tone: "blue" };
  return { label: "Pending", tone: "amber" };
}

export function sortQuotesByNewest<T extends Record<string, any>>(quotes: T[]): T[] {
  return [...quotes].sort((a, b) => {
    const aMs = parseTimestampToMs(a.createdAt) ?? parseTimestampToMs(a.updatedAt) ?? 0;
    const bMs = parseTimestampToMs(b.createdAt) ?? parseTimestampToMs(b.updatedAt) ?? 0;
    return bMs - aMs;
  });
}

export function formatQuoteTimestampGb(ts: unknown): string {
  const ms = parseTimestampToMs(ts);
  if (!ms) return "Recently";
  return new Date(ms).toLocaleDateString("en-GB");
}

export function formatQuoteIsoDate(ts: unknown): string {
  const ms = parseTimestampToMs(ts);
  if (!ms) return new Date().toISOString();
  return new Date(ms).toISOString();
}

export function normalizeTradeJobStatus(job: Record<string, any> | null | undefined): string {
  return String(job?.status || "").trim().toLowerCase();
}

export function matchesTradeJobFilterTab(
  job: Record<string, any> | null | undefined,
  filterTab: TradeJobFilterTab
): boolean {
  if (!job || job.clientDeleted === true) return false;
  if (filterTab === "all") return true;
  const st = normalizeTradeJobStatus(job);
  if (filterTab === "active") {
    return ["accepted", "in_progress", "awaiting_confirmation", "scheduled"].includes(st);
  }
  if (filterTab === "completed") {
    return ["completed", "paid", "closed"].includes(st);
  }
  if (filterTab === "disputed") {
    return ["disputed", "cancelled"].includes(st);
  }
  return true;
}

export function mergeAndSortAssignedTradeJobs<T extends Record<string, any>>(
  lists: T[][]
): T[] {
  const map = new Map<string, T>();
  for (const list of lists) {
    for (const item of list || []) {
      if (!item || !item.id || item.clientDeleted === true) continue;
      const existing = map.get(item.id);
      if (!existing) {
        map.set(item.id, item);
      } else {
        const prevMs = parseTimestampToMs(existing.updatedAt) ?? 0;
        const nextMs = parseTimestampToMs(item.updatedAt) ?? 0;
        if (nextMs >= prevMs) {
          map.set(item.id, item);
        }
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const aMs =
      parseTimestampToMs(a.acceptedAt) ??
      parseTimestampToMs(a.updatedAt) ??
      parseTimestampToMs(a.createdAt) ??
      parseTimestampToMs(a.postedDate) ??
      0;
    const bMs =
      parseTimestampToMs(b.acceptedAt) ??
      parseTimestampToMs(b.updatedAt) ??
      parseTimestampToMs(b.createdAt) ??
      parseTimestampToMs(b.postedDate) ??
      0;
    return bMs - aMs;
  });
}

export function formatRelativeTimeSafe(date: unknown, nowMs: number = Date.now()): string {
  const tsMs = parseTimestampToMs(date);
  if (!tsMs) return "Recently";
  const diffInMs = nowMs - tsMs;
  if (diffInMs < 60_000) return "Just now";
  const diffInMins = Math.floor(diffInMs / 60_000);
  if (diffInMins < 60) return `${diffInMins}m ago`;
  const diffInHours = Math.floor(diffInMins / 60);
  if (diffInHours < 24) return `${diffInHours}h ago`;
  const diffInDays = Math.floor(diffInHours / 24);
  if (diffInDays < 7) return `${diffInDays}d ago`;
  return new Date(tsMs).toLocaleDateString("en-GB");
}

export interface TradeJobBannerInfo {
  variant: "disputed" | "cancelled" | "completed" | "in_progress" | "needs_confirmation" | "scheduled" | "instant_match" | "emergency";
  title: string;
  badge: string;
}

export function getTradeJobHeaderBanner(job: Record<string, any> | null | undefined): TradeJobBannerInfo {
  const status = normalizeTradeJobStatus(job);
  if (status === "disputed") {
    return {
      variant: "disputed",
      title: "Dispute Open • Resolution Required",
      badge: "Disputed",
    };
  }
  if (status === "cancelled") {
    return {
      variant: "cancelled",
      title: "Job Cancelled",
      badge: "Cancelled",
    };
  }
  if (["completed", "paid", "closed"].includes(status)) {
    return {
      variant: "completed",
      title: "Completed Job",
      badge: "Completed",
    };
  }
  if (status === "in_progress") {
    return {
      variant: "in_progress",
      title: "Work In Progress",
      badge: "Active",
    };
  }

  // Accepted / active states
  const isEmergency = job?.urgency === "emergency" || job?.isEmergency === true;
  const isInstantMatch = Boolean(job?.isInstantMatchAccepted || job?.boostTier === "instant_match" || job?.isInstantMatch);

  if (status === "accepted" && job?.isConfirmedByTradesperson === false) {
    return {
      variant: "needs_confirmation",
      title: "Action Required • Confirm Start Date",
      badge: "Needs Confirm",
    };
  }
  if (isInstantMatch) {
    return {
      variant: "instant_match",
      title: "Instant Match Dispatch • Assigned",
      badge: "Instant Match",
    };
  }
  if (isEmergency) {
    return {
      variant: "emergency",
      title: "Emergency Job • Assigned Dispatch",
      badge: "Urgent",
    };
  }

  const schedMs = parseTimestampToMs(job?.scheduledDate || job?.jobDate);
  if (schedMs) {
    return {
      variant: "scheduled",
      title: `Confirmed • Scheduled ${new Date(schedMs).toLocaleDateString("en-GB")}`,
      badge: "Scheduled",
    };
  }
  return {
    variant: "scheduled",
    title: "Assigned Trade Job",
    badge: status ? status.replace(/_/g, " ") : "Assigned",
  };
}
