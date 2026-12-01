/**
 * Flash Deals Capacity, Daily Reset, Expiry & Status Utilities
 */

export interface FlashDeal {
  id: string;
  traderId: string;
  traderName: string;
  traderBusinessName?: string;
  traderAvatarUrl?: string;
  service: string;
  category?: string;
  discountPercentage: number;
  originalPrice?: number | null;
  discountedPrice?: number | null;
  dayOfWeek: string;
  description?: string;
  status: "active" | "sold_out" | "paused" | "paused_account_deleted" | "expired" | string;
  isActive?: boolean;
  active?: boolean;
  revokedByAdmin?: boolean;
  maxClaims?: number | null; // null or undefined means unlimited
  claimedCount?: number; // default 0
  claimResetDate?: string; // YYYY-MM-DD (UTC) for automatic daily capacity reset
  expiresAt?: string | null;
  createdAt: string;
  updatedAt?: string;
  city?: string;
  postcode?: string;
  rating?: number;
  totalReviews?: number;
}

export const getUtcDateKey = (nowMs: number = Date.now()): string => {
  return new Date(nowMs).toISOString().slice(0, 10);
};

export const parseDealTimestampMs = (raw: any): number | null => {
  if (!raw) return null;
  if (typeof raw?.toMillis === "function") return raw.toMillis();
  if (typeof raw?.seconds === "number") return raw.seconds * 1000;
  const ms = Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : null;
};

export const isDealExpired = (deal: any, nowMs: number = Date.now()): boolean => {
  if (!deal) return false;
  if (deal.status === "expired") return true;
  const expMs = parseDealTimestampMs(deal.expiresAt);
  return expMs !== null && expMs <= nowMs;
};

/**
 * Returns today's effective claim count, automatically rolling over to 0
 * when the deal's stored claimResetDate is from a previous UTC day.
 */
export const getEffectiveDailyClaimCount = (deal: any, nowMs: number = Date.now()): number => {
  if (!deal) return 0;
  const rawCount = Number(deal.claimedCount);
  if (!Number.isFinite(rawCount) || rawCount <= 0) return 0;
  const todayUtc = getUtcDateKey(nowMs);
  if (typeof deal.claimResetDate === "string" && deal.claimResetDate.trim().length === 10 && deal.claimResetDate !== todayUtc) {
    return 0;
  }
  return Math.max(0, Math.floor(rawCount));
};

export const isDealPaused = (deal: any): boolean => {
  if (!deal) return false;
  if (deal.revokedByAdmin === true) {
    return true;
  }
  const status = String(deal.status || "").toLowerCase();
  if (status === "paused" || status === "paused_account_deleted" || status === "revoked" || status === "disabled") {
    return true;
  }
  if (status === "sold_out") {
    return false;
  }
  if (deal.isActive === false || deal.active === false) {
    return true;
  }
  return false;
};

export const isDealSoldOut = (deal: any, nowMs: number = Date.now()): boolean => {
  if (!deal) return false;
  const todayUtc = getUtcDateKey(nowMs);
  const rolledOverToNewDay =
    typeof deal.claimResetDate === "string" &&
    deal.claimResetDate.trim().length === 10 &&
    deal.claimResetDate !== todayUtc;

  if (deal.status === "sold_out" && !rolledOverToNewDay) return true;
  if (deal.maxClaims === null || deal.maxClaims === "unlimited" || deal.maxClaims === 0) return false;
  const max = typeof deal.maxClaims === "number" && deal.maxClaims > 0 ? deal.maxClaims : 5;
  const claims = getEffectiveDailyClaimCount(deal, nowMs);
  return claims >= max;
};

export const isDealActive = (deal: any, nowMs: number = Date.now()): boolean => {
  if (!deal) return false;
  if (isDealPaused(deal)) return false;
  if (isDealExpired(deal, nowMs)) return false;
  if (isDealSoldOut(deal, nowMs)) return false;
  const status = String(deal.status || "active").toLowerCase();
  // Allow sold_out only if it automatically rolled over to a fresh day (already verified !isDealSoldOut above)
  return status === "active" || status === "sold_out";
};

export const getRemainingSlots = (deal: any, nowMs: number = Date.now()): number | null => {
  if (!deal) return 5;
  if (deal.maxClaims === null || deal.maxClaims === "unlimited" || deal.maxClaims === 0) {
    return null; // Unlimited
  }
  const max = typeof deal.maxClaims === "number" && deal.maxClaims > 0 ? deal.maxClaims : 5;
  const claims = getEffectiveDailyClaimCount(deal, nowMs);
  return Math.max(0, max - claims);
};

export interface DealCapacityInfo {
  max: number | null;
  claimed: number;
  remaining: number | null;
  isUnlimited: boolean;
  isSoldOut: boolean;
  isExpired: boolean;
  progressPct: number;
  badgeText: string;
  statusText: string;
}

export const getDealCapacityInfo = (deal: any, nowMs: number = Date.now()): DealCapacityInfo => {
  if (!deal) {
    return {
      max: 5,
      claimed: 0,
      remaining: 5,
      isUnlimited: false,
      isSoldOut: false,
      isExpired: false,
      progressPct: 0,
      badgeText: "🔥 5 of 5 Left",
      statusText: "5 bookings max per day",
    };
  }

  const expired = isDealExpired(deal, nowMs);
  const isExplicitUnlimited = deal.maxClaims === null || deal.maxClaims === "unlimited" || deal.maxClaims === 0;
  const claimed = getEffectiveDailyClaimCount(deal, nowMs);

  if (isExplicitUnlimited) {
    const soldOut = expired || isDealSoldOut(deal, nowMs);
    return {
      max: null,
      claimed,
      remaining: null,
      isUnlimited: true,
      isSoldOut: soldOut,
      isExpired: expired,
      progressPct: 0,
      badgeText: expired ? "⏱️ Offer Ended" : soldOut ? "🔴 Sold Out" : "⚡ Unlimited Deals",
      statusText: expired ? "Offer has expired" : soldOut ? "Deal paused / closed" : "No daily booking limit",
    };
  }

  const max = typeof deal.maxClaims === "number" && deal.maxClaims > 0 ? deal.maxClaims : 5;
  const remaining = expired ? 0 : Math.max(0, max - claimed);
  const soldOut = expired || isDealSoldOut(deal, nowMs) || remaining === 0;
  const progressPct = Math.min(100, Math.round((claimed / max) * 100));

  let badgeText = `🔥 ${remaining} of ${max} Left`;
  if (expired) {
    badgeText = "⏱️ Offer Ended";
  } else if (soldOut) {
    badgeText = `🔴 Sold Out (${max}/${max} Today)`;
  } else if (remaining === 1) {
    badgeText = `🔥 Only 1 Left (Max ${max}/day)`;
  } else {
    badgeText = `🔥 ${remaining} of ${max} Left (Cap: ${max}/day)`;
  }

  return {
    max,
    claimed,
    remaining,
    isUnlimited: false,
    isSoldOut: soldOut,
    isExpired: expired,
    progressPct,
    badgeText,
    statusText: expired
      ? "Offer has expired"
      : soldOut
      ? `Daily limit of ${max} reached (resets tomorrow)`
      : `${remaining} of ${max} spots remaining today`,
  };
};

export const FLASH_DEAL_SCHEDULE_OPTIONS = [
  { value: "All Week", label: "🔥 All Week (Every Day · Mon - Sun)", shortLabel: "All Week" },
  { value: "Weekdays", label: "💼 Weekdays Only (Mon - Fri)", shortLabel: "Weekdays" },
  { value: "Weekend", label: "⚡ Weekend Only (Sat & Sun)", shortLabel: "Weekend" },
  { value: "Monday", label: "📅 Monday", shortLabel: "Monday" },
  { value: "Tuesday", label: "📅 Tuesday", shortLabel: "Tuesday" },
  { value: "Wednesday", label: "📅 Wednesday", shortLabel: "Wednesday" },
  { value: "Thursday", label: "📅 Thursday", shortLabel: "Thursday" },
  { value: "Friday", label: "📅 Friday", shortLabel: "Friday" },
  { value: "Saturday", label: "📅 Saturday", shortLabel: "Saturday" },
  { value: "Sunday", label: "📅 Sunday", shortLabel: "Sunday" },
];

export const isDealApplicableOnDay = (dealDayOfWeek: string | undefined | null, targetDayName: string): boolean => {
  if (!dealDayOfWeek) return true; // Default to applicable if not specified
  const d = dealDayOfWeek.trim().toLowerCase();
  const target = targetDayName.trim().toLowerCase();

  if (
    d === "all week" ||
    d === "every day" ||
    d === "all week (mon - sun)" ||
    d === "all week (mon – sun)" ||
    d === "any day" ||
    d.includes("all week")
  ) {
    return true;
  }

  if (d === "weekdays" || d === "weekdays only" || d.includes("mon - fri") || d.includes("mon – fri")) {
    return ["monday", "tuesday", "wednesday", "thursday", "friday"].includes(target);
  }

  if (d === "weekend" || d === "weekend only" || (d.includes("sat") && d.includes("sun"))) {
    return ["saturday", "sunday"].includes(target);
  }

  return d === target || d.startsWith(target);
};

export const formatDealScheduleText = (dayOfWeek: string | undefined | null): string => {
  if (!dayOfWeek) return "Flash Deal";
  const d = dayOfWeek.trim().toLowerCase();
  if (d === "all week" || d.includes("all week") || d === "every day") return "All Week";
  if (d === "weekdays" || d === "weekdays only" || d.includes("mon - fri") || d.includes("mon – fri")) return "Weekdays";
  if (d === "weekend" || d === "weekend only" || (d.includes("sat") && d.includes("sun"))) return "Weekends";
  if (d.endsWith("s")) return dayOfWeek;
  return `${dayOfWeek}s`;
};

export const formatDealBadgeText = (dayOfWeek: string | undefined | null): string => {
  if (!dayOfWeek) return "⚡ Flash Deal";
  const d = dayOfWeek.trim().toLowerCase();
  if (d === "all week" || d.includes("all week") || d === "every day") return "⚡ All Week Deal";
  if (d === "weekdays" || d === "weekdays only" || d.includes("mon - fri") || d.includes("mon – fri")) return "⚡ Weekdays (Mon-Fri)";
  if (d === "weekend" || d === "weekend only" || (d.includes("sat") && d.includes("sun"))) return "⚡ Weekend Only";
  return `⚡ Off-Peak ${dayOfWeek}`;
};
