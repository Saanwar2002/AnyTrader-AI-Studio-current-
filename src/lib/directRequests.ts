import { PUBLIC_OPEN_JOB_STATUSES } from "./marketplaceContracts";

export type DeclineInviteReasonCode =
  | "fully_booked"
  | "outside_area"
  | "outside_specialty"
  | "budget_mismatch"
  | "other";

export const DECLINE_INVITE_REASONS: ReadonlyArray<{
  code: DeclineInviteReasonCode;
  label: string;
}> = [
  { code: "fully_booked", label: "Fully booked / unavailable" },
  { code: "outside_area", label: "Outside my service area" },
  { code: "outside_specialty", label: "Outside my trade specialty" },
  { code: "budget_mismatch", label: "Outside my typical job scope/budget" },
  { code: "other", label: "Other reason" },
] as const;

export function getDeclineReasonLabel(code?: string | null): string {
  const found = DECLINE_INVITE_REASONS.find((r) => r.code === code);
  return found ? found.label : "Unavailable to quote";
}

function toTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? 0 : val.getTime();
  if (typeof val?.toMillis === "function") {
    try {
      return val.toMillis();
    } catch {
      return 0;
    }
  }
  if (typeof val?.toDate === "function") {
    try {
      return val.toDate().getTime();
    } catch {
      return 0;
    }
  }
  if (typeof val?.seconds === "number") {
    return val.seconds * 1000;
  }
  if (typeof val === "string") {
    const parsed = Date.parse(val);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

export function getPrimaryTargetedTraderId(job: Record<string, any> | null | undefined): string | null {
  if (!job) return null;
  const raw =
    job.targetTradespersonId ||
    job.targetTraderId ||
    job.targetProId ||
    job.directTraderId ||
    job.requestedTraderId ||
    null;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export function getInvitedTraderIds(job: Record<string, any> | null | undefined): string[] {
  if (!job) return [];
  const ids = new Set<string>();
  const primary = getPrimaryTargetedTraderId(job);
  if (primary) ids.add(primary);
  if (Array.isArray(job.invitedTraderIds)) {
    for (const entry of job.invitedTraderIds) {
      if (typeof entry === "string" && entry.trim()) {
        ids.add(entry.trim());
      }
    }
  }
  return Array.from(ids);
}

export function isTraderInvitedToJob(
  job: Record<string, any> | null | undefined,
  traderUid: string | null | undefined
): boolean {
  if (!job || !traderUid) return false;
  return getInvitedTraderIds(job).includes(traderUid);
}

export function isExclusiveDirectJob(job: Record<string, any> | null | undefined): boolean {
  if (!job) return false;
  const visibility = String(job.visibility || "").toLowerCase();
  return Boolean(
    job.isDirectQuote === true ||
      job.isDirectJob === true ||
      visibility === "direct" ||
      visibility === "private" ||
      getPrimaryTargetedTraderId(job)
  );
}

export function hasTraderDeclinedJob(
  job: Record<string, any> | null | undefined,
  traderUid: string | null | undefined
): boolean {
  if (!job || !traderUid) return false;
  if (Array.isArray(job.declinedTraderIds) && job.declinedTraderIds.includes(traderUid)) {
    return true;
  }
  if (job.declinedInvites && typeof job.declinedInvites === "object" && job.declinedInvites[traderUid]) {
    return true;
  }
  return false;
}

export interface MergedDirectRequestItem {
  job: Record<string, any>;
  hasQuoted: boolean;
  myQuoteAmount: number | null;
  myQuoteStatus: string | null;
}

/**
 * Merges incoming direct requests from both `targetTradespersonId == uid` and
 * `invitedTraderIds array-contains uid`, filters to open non-declined non-self jobs,
 * and sorts unquoted pending requests first (newest-first), then already-quoted requests.
 */
export function mergeAndSortDirectRequests(options: {
  targetJobs: Record<string, any>[];
  invitedJobs: Record<string, any>[];
  traderUid: string;
  activeQuotes?: Record<string, any>[];
}): MergedDirectRequestItem[] {
  const { targetJobs, invitedJobs, traderUid, activeQuotes = [] } = options;
  if (!traderUid) return [];

  const openStatuses = new Set<string>(PUBLIC_OPEN_JOB_STATUSES.map((s) => s.toLowerCase()));
  const quoteByJobId = new Map<string, Record<string, any>>();
  for (const q of activeQuotes) {
    const jid = String(q?.jobId || "").trim();
    const st = String(q?.status || "").toLowerCase();
    if (jid && !["withdrawn", "rejected"].includes(st)) {
      quoteByJobId.set(jid, q);
    }
  }

  const byId = new Map<string, Record<string, any>>();
  for (const list of [targetJobs, invitedJobs]) {
    for (const job of list || []) {
      const id = String(job?.id || "").trim();
      if (!id) continue;
      if (!byId.has(id)) {
        byId.set(id, job);
      } else {
        // Merge fields in case one snapshot is newer
        const prev = byId.get(id)!;
        const prevMs = toTimestampMs(prev.updatedAt || prev.createdAt || prev.postedDate);
        const nextMs = toTimestampMs(job.updatedAt || job.createdAt || job.postedDate);
        if (nextMs >= prevMs) {
          byId.set(id, job);
        }
      }
    }
  }

  const items: MergedDirectRequestItem[] = [];
  for (const job of byId.values()) {
    const status = String(job.status || "open").toLowerCase();
    if (!openStatuses.has(status)) continue;

    const ownerUid = job.homeownerId || job.userId || job.ownerId || job.posterId;
    if (ownerUid && ownerUid === traderUid) continue;

    if (!isTraderInvitedToJob(job, traderUid)) continue;
    if (hasTraderDeclinedJob(job, traderUid)) continue;

    const existingQuote = quoteByJobId.get(job.id);
    items.push({
      job,
      hasQuoted: Boolean(existingQuote),
      myQuoteAmount:
        existingQuote && typeof existingQuote.amount === "number"
          ? existingQuote.amount
          : existingQuote?.amount
          ? Number(existingQuote.amount)
          : null,
      myQuoteStatus: existingQuote?.status ? String(existingQuote.status) : null,
    });
  }

  items.sort((a, b) => {
    // Pending (unquoted) requests always appear before already-quoted requests
    if (a.hasQuoted !== b.hasQuoted) {
      return a.hasQuoted ? 1 : -1;
    }
    const aMs = toTimestampMs(a.job.createdAt || a.job.postedDate || a.job.updatedAt);
    const bMs = toTimestampMs(b.job.createdAt || b.job.postedDate || b.job.updatedAt);
    return bMs - aMs;
  });

  return items;
}
