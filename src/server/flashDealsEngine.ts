import crypto from "crypto";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "./httpErrors.ts";
import {
  FLASH_DEAL_SCHEDULE_OPTIONS,
  getEffectiveDailyClaimCount,
  getUtcDateKey,
  isDealExpired,
  isDealPaused,
} from "../lib/flashDeals.ts";
import { isTradeProviderAccount } from "../lib/accountRoles.ts";

export const MAX_ACTIVE_FLASH_DEALS_PER_TRADER = 5;
export const MIN_FLASH_DEAL_DISCOUNT_PCT = 5;
export const MAX_FLASH_DEAL_DISCOUNT_PCT = 70;
export const MAX_FLASH_DEAL_DAILY_CAP = 200;
export const MAX_FLASH_DEAL_ORIGINAL_PRICE_GBP = 50_000;
export const MAX_FLASH_DEAL_EXPIRY_DAYS = 90;

const ALLOWED_SCHEDULES = new Set(FLASH_DEAL_SCHEDULE_OPTIONS.map((o) => o.value));

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function sanitizeOptionalPrice(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > MAX_FLASH_DEAL_ORIGINAL_PRICE_GBP) {
    throw new BadRequestError(
      `Typical price must be a positive number up to £${MAX_FLASH_DEAL_ORIGINAL_PRICE_GBP.toLocaleString()}.`
    );
  }
  return roundMoney(num);
}

function sanitizeMaxClaims(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "" || raw === "unlimited") {
    return null;
  }
  const num = Math.floor(Number(raw));
  if (!Number.isFinite(num) || num < 1 || num > MAX_FLASH_DEAL_DAILY_CAP) {
    throw new BadRequestError(`Daily booking limit must be between 1 and ${MAX_FLASH_DEAL_DAILY_CAP}, or Unlimited.`);
  }
  return num;
}

function sanitizeDiscountPercentage(raw: unknown): number {
  const num = Math.round(Number(raw));
  if (!Number.isFinite(num) || num < MIN_FLASH_DEAL_DISCOUNT_PCT || num > MAX_FLASH_DEAL_DISCOUNT_PCT) {
    throw new BadRequestError(
      `Discount percentage must be between ${MIN_FLASH_DEAL_DISCOUNT_PCT}% and ${MAX_FLASH_DEAL_DISCOUNT_PCT}%.`
    );
  }
  return num;
}

function sanitizeSchedule(raw: unknown): string {
  const val = String(raw || "All Week").trim();
  if (!ALLOWED_SCHEDULES.has(val)) {
    throw new BadRequestError("Invalid Flash Deal schedule day selection.");
  }
  return val;
}

function sanitizeOptionalExpiresAt(raw: unknown, nowMs: number): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const parsedMs = Date.parse(String(raw));
  if (!Number.isFinite(parsedMs)) {
    throw new BadRequestError("Invalid offer expiry date.");
  }
  if (parsedMs <= nowMs + 5 * 60 * 1000) {
    throw new BadRequestError("Offer expiry date must be in the future.");
  }
  const maxFutureMs = nowMs + MAX_FLASH_DEAL_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
  if (parsedMs > maxFutureMs) {
    throw new BadRequestError(`Offer expiry date cannot exceed ${MAX_FLASH_DEAL_EXPIRY_DAYS} days from today.`);
  }
  return new Date(parsedMs).toISOString();
}

function buildTraderSnapshot(userData: Record<string, any>) {
  const category =
    userData.primaryCategory ||
    userData.primaryTrade ||
    userData.trade ||
    (Array.isArray(userData.trades) && userData.trades[0]) ||
    "General";
  const ratingRaw = Number(userData.rating);
  const rating = Number.isFinite(ratingRaw) && ratingRaw > 0 && ratingRaw <= 5 ? roundMoney(ratingRaw) : 5.0;
  const totalReviews = Math.max(0, Math.floor(Number(userData.totalReviews || 0)));

  return {
    traderName: String(userData.name || userData.displayName || "Verified Trader").slice(0, 120),
    traderBusinessName: String(
      userData.businessName || userData.companyName || userData.name || "Verified Specialist"
    ).slice(0, 140),
    traderAvatarUrl: typeof userData.avatarUrl === "string" ? userData.avatarUrl.slice(0, 500) : "",
    category: String(category).slice(0, 100),
    city: String(userData.city || userData.area || "").slice(0, 80),
    postcode: String(userData.postcode || userData.postcodeArea || "").trim().toUpperCase().slice(0, 16),
    rating,
    totalReviews,
  };
}

export function buildFlashDealClaimReceiptId(dealId: string, homeownerUid: string, utcDateKey: string): string {
  const safeDeal = String(dealId).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  const safeUser = String(homeownerUid).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  return `${safeDeal}__${safeUser}__${utcDateKey}`;
}

export interface CreateFlashDealCommandInput {
  db: any;
  authUid: string;
  isAdminUser?: boolean;
  payload: Record<string, any>;
  now?: Date;
}

export async function createFlashDealCommand({
  db,
  authUid,
  isAdminUser = false,
  payload,
  now = new Date(),
}: CreateFlashDealCommandInput) {
  if (!db) throw new BadRequestError("Database service unavailable.");
  if (!authUid) throw new ForbiddenError("Authentication required.");

  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const todayUtc = getUtcDateKey(nowMs);

  const service = String(payload?.service || "").trim();
  if (service.length < 3 || service.length > 120) {
    throw new BadRequestError("Service / trade title must be between 3 and 120 characters.");
  }
  const discountPercentage = sanitizeDiscountPercentage(payload?.discountPercentage);
  const dayOfWeek = sanitizeSchedule(payload?.dayOfWeek);
  const originalPrice = sanitizeOptionalPrice(payload?.originalPrice);
  const discountedPrice =
    originalPrice !== null ? roundMoney(originalPrice * (1 - discountPercentage / 100)) : null;
  const maxClaims = sanitizeMaxClaims(payload?.maxClaims);
  const expiresAt = sanitizeOptionalExpiresAt(payload?.expiresAt, nowMs);
  const description = String(
    payload?.description || "Special off-peak weekday discount for direct bookings."
  )
    .trim()
    .slice(0, 500);

  const userRef = db.collection("users").doc(authUid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    throw new NotFoundError("User account not found.");
  }
  const userData = userSnap.data() || {};

  if (!isAdminUser) {
    if (!isTradeProviderAccount(userData)) {
      throw new ForbiddenError("Only active tradesperson accounts can publish Flash Deals.");
    }
    if (userData.isDisabled === true || userData.accountSuspended === true) {
      throw new ForbiddenError("Disabled accounts cannot publish Flash Deals.");
    }
    if (userData.acceptingNewWork === false || userData.isAvailable === false) {
      throw new ForbiddenError("Turn on 'Accepting New Work' in Availability before publishing a Flash Deal.");
    }
  }

  // Enforce active deals cap per trader
  const existingSnap = await db.collection("flash_deals").where("traderId", "==", authUid).get();
  const existingDocs = existingSnap?.docs || [];
  const activeCount = existingDocs.filter((d: any) => {
    const data = typeof d.data === "function" ? d.data() : d.data;
    return data && !isDealPaused(data) && !isDealExpired(data, nowMs);
  }).length;

  if (activeCount >= MAX_ACTIVE_FLASH_DEALS_PER_TRADER && !isAdminUser) {
    throw new BadRequestError(
      `You can have at most ${MAX_ACTIVE_FLASH_DEALS_PER_TRADER} active Flash Deals at once. Pause or remove an existing deal first.`
    );
  }

  const dealId = `deal-${nowMs}-${crypto.randomBytes(3).toString("hex")}`;
  const snapshot = buildTraderSnapshot(userData);

  const dealObj = {
    id: dealId,
    traderId: authUid,
    ...snapshot,
    service,
    discountPercentage,
    originalPrice,
    discountedPrice,
    dayOfWeek,
    description,
    status: "active",
    isActive: true,
    maxClaims,
    claimedCount: 0,
    claimResetDate: todayUtc,
    expiresAt,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await db.collection("flash_deals").doc(dealId).set(dealObj);

  return {
    success: true,
    dealId,
    deal: dealObj,
  };
}

export interface UpdateFlashDealCommandInput {
  db: any;
  authUid: string;
  isAdminUser?: boolean;
  dealId: string;
  payload: Record<string, any>;
  now?: Date;
}

export async function updateFlashDealCommand({
  db,
  authUid,
  isAdminUser = false,
  dealId,
  payload,
  now = new Date(),
}: UpdateFlashDealCommandInput) {
  if (!db) throw new BadRequestError("Database service unavailable.");
  if (!authUid) throw new ForbiddenError("Authentication required.");
  if (!dealId || typeof dealId !== "string") throw new BadRequestError("Valid dealId is required.");

  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const todayUtc = getUtcDateKey(nowMs);
  const action = String(payload?.action || "edit").toLowerCase();

  const dealRef = db.collection("flash_deals").doc(dealId);
  const userRef = db.collection("users").doc(authUid);

  const updatedDeal = await db.runTransaction(async (tx: any) => {
    const [dealSnap, userSnap] = await Promise.all([tx.get(dealRef), tx.get(userRef)]);
    if (!dealSnap.exists) {
      throw new NotFoundError("Flash Deal not found.");
    }
    const deal = dealSnap.data() || {};
    if (deal.traderId !== authUid && !isAdminUser) {
      throw new ForbiddenError("You can only manage your own Flash Deals.");
    }

    if (!isAdminUser && (deal.revokedByAdmin === true || deal.status === "paused_account_deleted")) {
      throw new ForbiddenError("This Flash Deal was suspended by an administrator and cannot be modified.");
    }

    const effectiveClaims = getEffectiveDailyClaimCount(deal, nowMs);
    const updates: Record<string, any> = {
      updatedAt: nowIso,
    };

    if (action === "add_slots") {
      const delta = Math.floor(Number(payload?.delta || 0));
      if (!Number.isFinite(delta) || delta < 1 || delta > 100) {
        throw new BadRequestError("Slot addition must be between 1 and 100.");
      }
      if (deal.maxClaims === null || deal.maxClaims === undefined || deal.maxClaims === "unlimited") {
        throw new BadRequestError("Unlimited deals already accept unlimited daily bookings.");
      }
      const nextMax = Math.min(MAX_FLASH_DEAL_DAILY_CAP, Number(deal.maxClaims) + delta);
      updates.maxClaims = nextMax;
      updates.claimedCount = effectiveClaims;
      updates.claimResetDate = todayUtc;
      if (!isDealPaused(deal)) {
        updates.status = effectiveClaims >= nextMax ? "sold_out" : "active";
        updates.isActive = updates.status === "active";
      }
    } else if (action === "reset_claims") {
      updates.claimedCount = 0;
      updates.claimResetDate = todayUtc;
      if (!isDealPaused(deal)) {
        updates.status = "active";
        updates.isActive = true;
      }
    } else if (action === "toggle_pause") {
      const currentlyPaused = isDealPaused(deal);
      if (currentlyPaused) {
        if (isDealExpired(deal, nowMs)) {
          throw new BadRequestError("Cannot resume an expired Flash Deal. Extend the expiry date first.");
        }
        const max = typeof deal.maxClaims === "number" && deal.maxClaims > 0 ? deal.maxClaims : null;
        const soldOutNow = max !== null && effectiveClaims >= max;
        updates.status = soldOutNow ? "sold_out" : "active";
        updates.isActive = !soldOutNow;
        updates.claimedCount = effectiveClaims;
        updates.claimResetDate = todayUtc;
      } else {
        updates.status = "paused";
        updates.isActive = false;
      }
    } else if (action === "set_limit") {
      const nextMax = sanitizeMaxClaims(payload?.maxClaims);
      updates.maxClaims = nextMax;
      updates.claimedCount = effectiveClaims;
      updates.claimResetDate = todayUtc;
      if (!isDealPaused(deal)) {
        const soldOutNow = nextMax !== null && effectiveClaims >= nextMax;
        updates.status = soldOutNow ? "sold_out" : "active";
        updates.isActive = !soldOutNow;
      }
    } else {
      // Full deal edit
      if (payload?.service !== undefined) {
        const svc = String(payload.service || "").trim();
        if (svc.length < 3 || svc.length > 120) {
          throw new BadRequestError("Service / trade title must be between 3 and 120 characters.");
        }
        updates.service = svc;
      }
      const nextDiscount =
        payload?.discountPercentage !== undefined
          ? sanitizeDiscountPercentage(payload.discountPercentage)
          : Number(deal.discountPercentage || 20);
      if (payload?.discountPercentage !== undefined) {
        updates.discountPercentage = nextDiscount;
      }
      if (payload?.originalPrice !== undefined || payload?.discountPercentage !== undefined) {
        const nextOrig =
          payload?.originalPrice !== undefined
            ? sanitizeOptionalPrice(payload.originalPrice)
            : deal.originalPrice ?? null;
        updates.originalPrice = nextOrig;
        updates.discountedPrice =
          nextOrig !== null ? roundMoney(nextOrig * (1 - nextDiscount / 100)) : null;
      }
      if (payload?.dayOfWeek !== undefined) {
        updates.dayOfWeek = sanitizeSchedule(payload.dayOfWeek);
      }
      if (payload?.description !== undefined) {
        updates.description = String(payload.description || "").trim().slice(0, 500);
      }
      if (payload?.maxClaims !== undefined) {
        const nextMax = sanitizeMaxClaims(payload.maxClaims);
        updates.maxClaims = nextMax;
        updates.claimedCount = effectiveClaims;
        updates.claimResetDate = todayUtc;
        if (!isDealPaused(deal)) {
          const soldOutNow = nextMax !== null && effectiveClaims >= nextMax;
          updates.status = soldOutNow ? "sold_out" : "active";
          updates.isActive = !soldOutNow;
        }
      }
      if (payload?.expiresAt !== undefined) {
        updates.expiresAt = sanitizeOptionalExpiresAt(payload.expiresAt, nowMs);
        if (deal.status === "expired" && (updates.expiresAt === null || Date.parse(updates.expiresAt) > nowMs)) {
          const max =
            updates.maxClaims !== undefined
              ? updates.maxClaims
              : typeof deal.maxClaims === "number" && deal.maxClaims > 0
              ? deal.maxClaims
              : null;
          updates.status = max !== null && effectiveClaims >= max ? "sold_out" : "active";
          updates.isActive = updates.status === "active";
        }
      }
      // Refresh trader snapshot when editing
      if (userSnap.exists && deal.traderId === authUid) {
        Object.assign(updates, buildTraderSnapshot(userSnap.data() || {}));
      }
    }

    tx.update(dealRef, updates);
    return { ...deal, ...updates };
  });

  return {
    success: true,
    dealId,
    deal: updatedDeal,
  };
}

export async function deleteFlashDealCommand({
  db,
  authUid,
  isAdminUser = false,
  dealId,
}: {
  db: any;
  authUid: string;
  isAdminUser?: boolean;
  dealId: string;
}) {
  if (!db) throw new BadRequestError("Database service unavailable.");
  if (!authUid) throw new ForbiddenError("Authentication required.");
  if (!dealId || typeof dealId !== "string") throw new BadRequestError("Valid dealId is required.");

  const dealRef = db.collection("flash_deals").doc(dealId);
  await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(dealRef);
    if (!snap.exists) {
      throw new NotFoundError("Flash Deal not found.");
    }
    const deal = snap.data() || {};
    if (deal.traderId !== authUid && !isAdminUser) {
      throw new ForbiddenError("You can only delete your own Flash Deals.");
    }
    tx.delete(dealRef);
  });

  return {
    success: true,
    dealId,
    deleted: true,
  };
}

export interface PreparedFlashDealClaim {
  canonicalClaimedDeal: Record<string, any>;
  traderId: string;
  traderName: string;
  commitClaim: (jobId: string) => void;
}

/**
 * Reads and validates a Flash Deal claim inside an existing Firestore transaction
 * (MUST be called BEFORE any transaction writes).
 *
 * Enforces:
 * - Deal exists, is not paused/revoked/expired, and belongs to expectedTraderId (if supplied).
 * - Blocks self-claiming (trader claiming own deal).
 * - Automatic daily rollover when claimResetDate !== todayUtc.
 * - Strict daily maxClaims cap (atomic — eliminates concurrent overselling).
 * - Per-homeowner daily duplicate-claim guard (blocks rival slot-draining).
 * - Returns server-authoritative canonicalClaimedDeal (eliminates discount/price spoofing).
 */
export async function prepareFlashDealClaimInTx({
  tx,
  db,
  dealId,
  homeownerUid,
  expectedTraderId,
  now = new Date(),
}: {
  tx: any;
  db: any;
  dealId: string;
  homeownerUid: string;
  expectedTraderId?: string | null;
  now?: Date;
}): Promise<PreparedFlashDealClaim> {
  const cleanDealId = String(dealId || "").trim();
  if (!cleanDealId) {
    throw new BadRequestError("A valid Flash Deal ID is required to claim a deal.");
  }

  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const todayUtc = getUtcDateKey(nowMs);

  const dealRef = db.collection("flash_deals").doc(cleanDealId);
  const receiptId = buildFlashDealClaimReceiptId(cleanDealId, homeownerUid, todayUtc);
  const receiptRef = db.collection("flash_deal_claims").doc(receiptId);

  const [dealSnap, receiptSnap] = await Promise.all([tx.get(dealRef), tx.get(receiptRef)]);

  if (!dealSnap.exists) {
    throw new NotFoundError("This Flash Deal is no longer available.");
  }

  const deal = dealSnap.data() || {};
  const dealTraderId = String(deal.traderId || "").trim();
  if (!dealTraderId) {
    throw new ConflictError("This Flash Deal is invalid and cannot be claimed.");
  }
  if (expectedTraderId && expectedTraderId !== dealTraderId) {
    throw new ForbiddenError("This Flash Deal does not belong to the selected tradesperson.");
  }
  if (dealTraderId === homeownerUid) {
    throw new ForbiddenError("You cannot claim your own Flash Deal.");
  }
  if (isDealPaused(deal)) {
    throw new ConflictError("This Flash Deal is currently paused by the tradesperson.");
  }
  if (isDealExpired(deal, nowMs)) {
    throw new ConflictError("This Flash Deal has expired.");
  }

  if (receiptSnap.exists) {
    throw new ConflictError("You have already claimed this Flash Deal today.");
  }

  const currentCount = getEffectiveDailyClaimCount(deal, nowMs);
  const maxClaims =
    deal.maxClaims === null || deal.maxClaims === undefined || deal.maxClaims === "unlimited" || deal.maxClaims === 0
      ? null
      : Number(deal.maxClaims);

  if (maxClaims !== null && currentCount >= maxClaims) {
    throw new ConflictError("This Flash Deal has just sold out for today.");
  }

  const nextCount = currentCount + 1;
  const reachedCap = maxClaims !== null && nextCount >= maxClaims;
  const nextStatus = reachedCap ? "sold_out" : "active";

  const canonicalClaimedDeal: Record<string, any> = {
    id: cleanDealId,
    traderId: dealTraderId,
    traderName: deal.traderName || "Verified Trader",
    traderBusinessName: deal.traderBusinessName || deal.traderName || "Verified Specialist",
    service: deal.service || "Flash Deal Service",
    dealTitle: deal.service || "Flash Deal Service",
    category: deal.category || "General",
    discountPercentage: Number(deal.discountPercentage || 0),
    originalPrice: deal.originalPrice ?? null,
    discountedPrice: deal.discountedPrice ?? null,
    targetRate: deal.discountedPrice ?? null,
    dayOfWeek: deal.dayOfWeek || "All Week",
    description: deal.description || "",
    claimedAt: nowIso,
    claimDate: todayUtc,
    verifiedByServer: true,
  };

  return {
    canonicalClaimedDeal,
    traderId: dealTraderId,
    traderName: String(deal.traderBusinessName || deal.traderName || "Verified Trader"),
    commitClaim: (jobId: string) => {
      tx.update(dealRef, {
        claimedCount: nextCount,
        claimResetDate: todayUtc,
        status: nextStatus,
        isActive: !reachedCap,
        updatedAt: nowIso,
      });
      tx.set(receiptRef, {
        dealId: cleanDealId,
        traderId: dealTraderId,
        homeownerUid,
        jobId,
        claimDate: todayUtc,
        createdAt: nowIso,
      });
    },
  };
}
