/**
 * Phase B10 — Recurring Service Contracts Helpers
 *
 * Shared, pure utilities for safely parsing recurring schedule dates across
 * Firestore Timestamps / ISO strings / plain objects, computing zero-drift
 * cycle due dates, resolving dual-role counterparties, validating allowed
 * actions, and sorting recurring schedules consistently across all UI views.
 */

export const RECURRING_FREQUENCIES = [
  "weekly",
  "fortnightly",
  "monthly",
  "quarterly",
] as const;

export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

export const RECURRING_STATUSES = [
  "pending_approval",
  "active",
  "paused",
  "declined",
  "cancelled",
] as const;

export type RecurringStatus = (typeof RECURRING_STATUSES)[number];

export type RecurringAction =
  | "accept"
  | "decline"
  | "withdraw"
  | "pause"
  | "resume"
  | "cancel";

export interface RecurringScheduleLike {
  id?: string;
  originalJobId?: string;
  lastGeneratedJobId?: string;
  homeownerId?: string;
  userId?: string;
  tradespersonId?: string;
  traderId?: string;
  participants?: string[];
  title?: string;
  category?: string;
  postcode?: string;
  frequency?: string;
  amount?: number;
  status?: string;
  proposedBy?: string;
  lastJobGeneratedAt?: unknown;
  nextScheduledDate?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function normalizeRecurringFrequency(raw: unknown): RecurringFrequency | null {
  const value = String(raw || "").trim().toLowerCase();
  if (
    value === "weekly" ||
    value === "fortnightly" ||
    value === "monthly" ||
    value === "quarterly"
  ) {
    return value;
  }
  return null;
}

export function getRecurringFrequencyDays(frequency: unknown): number {
  switch (normalizeRecurringFrequency(frequency)) {
    case "weekly":
      return 7;
    case "fortnightly":
      return 14;
    case "quarterly":
      return 90;
    case "monthly":
    default:
      return 30;
  }
}

export function formatRecurringFrequencyLabel(frequency: unknown): string {
  switch (normalizeRecurringFrequency(frequency)) {
    case "weekly":
      return "Weekly";
    case "fortnightly":
      return "Fortnightly";
    case "quarterly":
      return "Quarterly";
    case "monthly":
    default:
      return "Monthly";
  }
}

export function formatRecurringStatusLabel(status: unknown): string {
  const normalized = String(status || "").trim().toLowerCase();
  switch (normalized) {
    case "pending_approval":
      return "Pending Approval";
    case "active":
      return "Active";
    case "paused":
      return "Paused";
    case "declined":
      return "Declined";
    case "cancelled":
      return "Cancelled";
    default:
      return normalized ? normalized.replace(/_/g, " ") : "Unknown";
  }
}

/**
 * Safely parses Firestore Timestamps, serialized { seconds / _seconds } objects,
 * Date instances, epoch numbers, or ISO date strings. Never returns Invalid Date.
 */
export function parseRecurringDateSafe(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, any>;
    if (typeof obj.toDate === "function") {
      try {
        const d = obj.toDate();
        if (d instanceof Date && !Number.isNaN(d.getTime())) return d;
      } catch {
        // fall through
      }
    }
    const seconds =
      typeof obj.seconds === "number"
        ? obj.seconds
        : typeof obj._seconds === "number"
        ? obj._seconds
        : null;
    if (seconds !== null && Number.isFinite(seconds)) {
      const parsed = new Date(seconds * 1000);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
  }
  return null;
}

/**
 * Computes the next scheduled cycle due date strictly from the authoritative
 * `lastJobGeneratedAt` (or `createdAt` fallback) + `frequencyDays`.
 */
export function computeRecurringCycleDueDate(
  schedule: RecurringScheduleLike,
  fallbackNow: Date = new Date()
): Date {
  const baseDate =
    parseRecurringDateSafe(schedule.lastJobGeneratedAt) ||
    parseRecurringDateSafe(schedule.createdAt) ||
    fallbackNow;
  const frequencyDays = getRecurringFrequencyDays(schedule.frequency);
  return new Date(baseDate.getTime() + frequencyDays * MS_PER_DAY);
}

/**
 * Computes a display-ready next visit date for UI components, preferring the
 * stored `nextScheduledDate` when valid and falling back to cycle calculation.
 */
export function getDisplayNextVisitDate(
  schedule: RecurringScheduleLike,
  fallbackNow: Date = new Date()
): Date | null {
  const status = String(schedule.status || "").toLowerCase();
  if (status === "cancelled" || status === "declined") {
    return null;
  }
  const explicitNext = parseRecurringDateSafe(schedule.nextScheduledDate);
  if (explicitNext) return explicitNext;
  return computeRecurringCycleDueDate(schedule, fallbackNow);
}

/**
 * Determines whether an active recurring schedule is due for generation within
 * the configured lead window (default: 3 days ahead of scheduled visit).
 */
export function isRecurringScheduleDue(
  schedule: RecurringScheduleLike,
  now: Date = new Date(),
  leadDays: number = 3
): { due: boolean; nextJobDate: Date; dateStamp: string } {
  const nextJobDate = computeRecurringCycleDueDate(schedule, now);
  const dateStamp = nextJobDate.toISOString().slice(0, 10);
  if (String(schedule.status || "").toLowerCase() !== "active") {
    return { due: false, nextJobDate, dateStamp };
  }
  const leadWindowCutoff = new Date(now.getTime() + leadDays * MS_PER_DAY);
  return {
    due: nextJobDate <= leadWindowCutoff,
    nextJobDate,
    dateStamp,
  };
}

/**
 * Computes the zero-drift post-generation anchor date and following visit date.
 * - Early generation (nextJobDate > now): preserves exact cadence (zero drift).
 * - Overdue generation (nextJobDate <= now): resets cadence from `now` to avoid
 *   retroactive spin-loop bursts.
 */
export function computeNextCycleAnchors(
  nextJobDate: Date,
  frequency: unknown,
  now: Date = new Date()
): { anchorDate: Date; followingVisitDate: Date } {
  const anchorMs = Math.max(now.getTime(), nextJobDate.getTime());
  const anchorDate = new Date(anchorMs);
  const frequencyDays = getRecurringFrequencyDays(frequency);
  const followingVisitDate = new Date(anchorMs + frequencyDays * MS_PER_DAY);
  return { anchorDate, followingVisitDate };
}

/**
 * Resolves the authenticated user's exact role within a recurring schedule
 * using participant IDs rather than account-level role (supports dual-role traders
 * who also hire other tradespeople as homeowners).
 */
export function getRecurringScheduleRoleForUser(
  schedule: RecurringScheduleLike,
  currentUid: string | null | undefined
): "homeowner" | "tradesperson" | null {
  if (!currentUid) return null;
  const homeownerId = schedule.homeownerId || schedule.userId || null;
  const tradespersonId = schedule.tradespersonId || schedule.traderId || null;
  if (homeownerId === currentUid) return "homeowner";
  if (tradespersonId === currentUid) return "tradesperson";
  return null;
}

/**
 * Resolves the counterparty UID for notifications and UI labeling without
 * relying on the user's global profile role.
 */
export function resolveRecurringCounterpartyId(
  schedule: RecurringScheduleLike,
  currentUid: string | null | undefined
): string | null {
  if (!currentUid) return null;
  const homeownerId = schedule.homeownerId || schedule.userId || null;
  const tradespersonId = schedule.tradespersonId || schedule.traderId || null;
  if (homeownerId === currentUid && tradespersonId && tradespersonId !== currentUid) {
    return tradespersonId;
  }
  if (tradespersonId === currentUid && homeownerId && homeownerId !== currentUid) {
    return homeownerId;
  }
  if (
    Array.isArray(schedule.participants) &&
    schedule.participants.includes(currentUid)
  ) {
    const other = schedule.participants.find((uid) => typeof uid === "string" && uid !== currentUid);
    if (other) return other;
  }
  return null;
}

/**
 * Returns the exact set of lifecycle actions permitted for `currentUid` on this schedule.
 */
export function getAllowedRecurringActions(
  schedule: RecurringScheduleLike,
  currentUid: string | null | undefined
): RecurringAction[] {
  if (!currentUid) return [];
  const role = getRecurringScheduleRoleForUser(schedule, currentUid);
  const isParticipant =
    role !== null ||
    (Array.isArray(schedule.participants) && schedule.participants.includes(currentUid));
  if (!isParticipant) return [];

  const status = String(schedule.status || "").toLowerCase();
  if (status === "pending_approval") {
    if (schedule.proposedBy && schedule.proposedBy === currentUid) {
      return ["withdraw"];
    }
    return ["accept", "decline"];
  }
  if (status === "active") {
    return ["pause", "cancel"];
  }
  if (status === "paused") {
    return ["resume", "cancel"];
  }
  return [];
}

/**
 * Returns true if a recurring schedule is still open/non-terminal (blocks duplicate proposals on the same job).
 */
export function isOpenRecurringStatus(status: unknown): boolean {
  const normalized = String(status || "").toLowerCase();
  return (
    normalized === "pending_approval" ||
    normalized === "active" ||
    normalized === "paused"
  );
}

function getScheduleSortRank(
  schedule: RecurringScheduleLike,
  currentUid?: string | null
): number {
  const status = String(schedule.status || "").toLowerCase();
  if (status === "pending_approval") {
    if (currentUid && schedule.proposedBy && schedule.proposedBy !== currentUid) {
      return 0; // Requires this user's immediate approval
    }
    return 1; // Waiting on counterparty
  }
  if (status === "active") return 2;
  if (status === "paused") return 3;
  if (status === "declined") return 4;
  return 5; // cancelled / unknown
}

/**
 * Sorts recurring schedules so proposals requiring the current user's decision
 * appear first, followed by waiting proposals, active contracts, paused contracts,
 * and closed history.
 */
export function sortRecurringSchedules<T extends RecurringScheduleLike>(
  schedules: T[],
  currentUid?: string | null
): T[] {
  return [...schedules].sort((a, b) => {
    const rankDiff = getScheduleSortRank(a, currentUid) - getScheduleSortRank(b, currentUid);
    if (rankDiff !== 0) return rankDiff;
    const timeA =
      parseRecurringDateSafe(a.updatedAt)?.getTime() ||
      parseRecurringDateSafe(a.createdAt)?.getTime() ||
      0;
    const timeB =
      parseRecurringDateSafe(b.updatedAt)?.getTime() ||
      parseRecurringDateSafe(b.createdAt)?.getTime() ||
      0;
    return timeB - timeA;
  });
}
