/**
 * Server-Authoritative AnyTrader Stage 1B Foundation Commands
 *
 * Replaces legacy direct client Firestore mutations that were blocked by hardened
 * security rules with strict, authenticated, server-validated atomic commands:
 * 1. executeInviteTraderToJobCommand — Homeowner invites a trader from PublicProfile
 * 2. executeCreateBomOrderCommand — Participant places a BOM material order & links job
 * 3. executeGenerateRecurringJobCommand — Participant triggers due recurring job + accepted quote
 */

import crypto from "crypto";
import admin from "firebase-admin";
import { z } from "zod";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "./httpErrors.ts";
import { CanonicalIdentity } from "./identity.ts";
import { getDynamicFirestoreConfigs, resolveAnyTraderCommission } from "./pricingCatalog.ts";
import { domainEvents } from "./domainEvents.ts";
import { prepareFlashDealClaimInTx, PreparedFlashDealClaim } from "./flashDealsEngine.ts";
import { sanitizeJobToPublicCard } from "./projectionSync.ts";
import {
  computeNextCycleAnchors,
  getRecurringFrequencyDays,
  parseRecurringDateSafe,
} from "../lib/recurringContractsHelpers.ts";
import {
  computeBomFinancialTotals,
  computeItemsSubtotal,
  computeMerchantPrepWindow,
  detectBulkyBomItems,
  isBasketTotalConsistentWithItems,
  normalizeBomFulfillmentType,
  roundGbp,
} from "../lib/bomMaterialsHelpers.ts";

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function isAdminIdentity(identity: CanonicalIdentity): boolean {
  return (
    identity.accountType === "admin" ||
    (identity as any).isAdmin === true ||
    (identity as any).role === "admin"
  );
}

// ============================================================================
// 1. Invite Trader to Existing Open Job (from PublicProfile)
// ============================================================================

const INVITE_TRADER_SCHEMA = z.object({
  jobId: z.string().regex(SAFE_ID_REGEX, "Invalid job ID"),
  traderId: z.string().regex(SAFE_ID_REGEX, "Invalid trader ID"),
  claimedDealId: z.string().regex(SAFE_ID_REGEX, "Invalid Flash Deal ID").optional().nullable(),
});

export interface InviteTraderToJobResult {
  success: boolean;
  jobId: string;
  traderId: string;
  targetTradespersonId: string;
  targetTradespersonName: string;
  invitedTraderIds: string[];
  claimedDeal?: Record<string, any> | null;
}

export async function executeInviteTraderToJobCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  traderId: string;
  claimedDealId?: string | null;
}): Promise<InviteTraderToJobResult> {
  const { db, identity } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = INVITE_TRADER_SCHEMA.safeParse({
    jobId: options.jobId,
    traderId: options.traderId,
    claimedDealId: options.claimedDealId || undefined,
  });
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const { jobId, traderId, claimedDealId } = parsed.data;

  if (traderId === identity.uid && !isAdminIdentity(identity)) {
    throw new BadRequestError("You cannot invite yourself to quote on your own job.");
  }

  const jobRef = db.collection("jobs").doc(jobId);
  const traderUserRef = db.collection("users").doc(traderId);
  const traderPublicRef = db.collection("public_profiles").doc(traderId);

  const result = await db.runTransaction(async (tx: any) => {
    const jobSnap = await tx.get(jobRef);
    if (!jobSnap.exists) {
      throw new NotFoundError(`Job '${jobId}' does not exist.`);
    }
    const jobData = jobSnap.data() || {};
    const jobOwnerUid = jobData.homeownerId || jobData.userId || jobData.ownerId;

    if (identity.uid !== jobOwnerUid && !isAdminIdentity(identity)) {
      throw new ForbiddenError("Only the job owner can invite a tradesperson to this job.");
    }

    const status = String(jobData.status || "open").toLowerCase();
    if (!["open", "posted", "quoted"].includes(status)) {
      throw new ConflictError(`Cannot invite a tradesperson when job status is '${status}'.`);
    }
    if (String(jobData.urgency || "").toLowerCase() === "emergency") {
      throw new BadRequestError("Emergency jobs cannot be directly requested to a single tradesperson.");
    }

    const traderSnap = await tx.get(traderUserRef);
    const traderPublicSnap = traderSnap.exists ? null : await tx.get(traderPublicRef);
    const traderData = traderSnap.exists
      ? traderSnap.data() || {}
      : traderPublicSnap?.exists
      ? traderPublicSnap.data() || {}
      : null;

    if (!traderData) {
      throw new NotFoundError(`Tradesperson '${traderId}' does not exist.`);
    }

    if (
      traderData.isDisabled === true ||
      ["suspended", "banned", "deleted"].includes(String(traderData.accountStatus || "").toLowerCase())
    ) {
      throw new ConflictError("This tradesperson's account is currently unavailable to receive invitations.");
    }
    if (traderData.acceptingNewWork === false) {
      throw new ConflictError("This tradesperson is currently not accepting new work requests.");
    }

    const existingDeclined: string[] = Array.isArray(jobData.declinedTraderIds)
      ? jobData.declinedTraderIds.filter((v: any) => typeof v === "string")
      : [];
    if (existingDeclined.includes(traderId)) {
      throw new ConflictError("This tradesperson previously declined this job request.");
    }

    const authoritativeTraderName = String(
      traderData.businessName || traderData.companyName || traderData.name || "Tradesperson"
    ).slice(0, 120);

    const existingInvited: string[] = Array.isArray(jobData.invitedTraderIds)
      ? jobData.invitedTraderIds.filter((v: any) => typeof v === "string")
      : [];
    const mergedInvitedSet = new Set<string>(existingInvited);
    if (typeof jobData.targetTradespersonId === "string" && jobData.targetTradespersonId.trim()) {
      mergedInvitedSet.add(jobData.targetTradespersonId.trim());
    }
    mergedInvitedSet.add(traderId);
    const nextInvited = Array.from(mergedInvitedSet).slice(0, 50);

    const nextTargetId = jobData.targetTradespersonId || traderId;
    const nextTargetName = jobData.targetTradespersonId
      ? String(jobData.targetTradespersonName || authoritativeTraderName)
      : authoritativeTraderName;

    let preparedFlashDeal: PreparedFlashDealClaim | null = null;
    if (claimedDealId && !jobData.claimedDeal) {
      preparedFlashDeal = await prepareFlashDealClaimInTx({
        tx,
        db,
        dealId: claimedDealId,
        homeownerUid: identity.uid,
        expectedTraderId: traderId,
      });
    }

    const nowIso = new Date().toISOString();
    const jobUpdatePayload: Record<string, any> = {
      invitedTraderIds: nextInvited,
      targetTradespersonId: nextTargetId,
      targetTradespersonName: nextTargetName,
      updatedAt: nowIso,
    };
    if (preparedFlashDeal) {
      jobUpdatePayload.claimedDeal = preparedFlashDeal.canonicalClaimedDeal;
    }

    tx.update(jobRef, jobUpdatePayload);
    if (preparedFlashDeal) {
      preparedFlashDeal.commitClaim(jobId);
    }

    return {
      success: true,
      claimedDeal: preparedFlashDeal?.canonicalClaimedDeal || jobData.claimedDeal || null,
      jobId,
      traderId,
      targetTradespersonId: nextTargetId,
      targetTradespersonName: nextTargetName,
      invitedTraderIds: nextInvited,
    };
  });

  return result;
}

// ============================================================================
// 1B. Server-Authoritative Decline Direct Job Invite (Tradesperson Action)
// ============================================================================

const DECLINE_INVITE_SCHEMA = z.object({
  jobId: z.string().regex(SAFE_ID_REGEX, "Invalid job ID"),
  reason: z
    .enum(["fully_booked", "outside_area", "outside_specialty", "budget_mismatch", "other"])
    .optional()
    .default("other"),
  note: z.string().trim().max(300).optional().default(""),
});

const DECLINE_REASON_LABELS: Record<string, string> = {
  fully_booked: "Fully booked / unavailable",
  outside_area: "Outside service area",
  outside_specialty: "Outside trade specialty",
  budget_mismatch: "Outside typical scope/budget",
  other: "Unavailable to quote",
};

export interface DeclineJobInviteResult {
  success: boolean;
  alreadyDeclined?: boolean;
  jobId: string;
  traderId: string;
  reason: string;
  declinedTraderIds: string[];
}

export async function executeDeclineJobInviteCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  reason?: string;
  note?: string;
}): Promise<DeclineJobInviteResult> {
  const { db, identity } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = DECLINE_INVITE_SCHEMA.safeParse({
    jobId: options.jobId,
    reason: options.reason || "other",
    note: options.note || "",
  });
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const { jobId, reason, note } = parsed.data;
  const traderId = identity.uid;
  const jobRef = db.collection("jobs").doc(jobId);
  const traderRef = db.collection("users").doc(traderId);

  let homeownerUidToNotify: string | null = null;
  let jobTitleForNotification = "your job";
  let traderDisplayName = "A tradesperson";

  const result = await db.runTransaction(async (tx: any) => {
    const jobSnap = await tx.get(jobRef);
    if (!jobSnap.exists) {
      throw new NotFoundError(`Job '${jobId}' does not exist.`);
    }
    const jobData = jobSnap.data() || {};

    const status = String(jobData.status || "open").toLowerCase();
    if (!["open", "posted", "quoted"].includes(status)) {
      throw new ConflictError(`Cannot decline an invite when job status is '${status}'.`);
    }

    const assignedTraderId =
      jobData.acceptedTradespersonId ||
      jobData.acceptedTraderId ||
      jobData.assignedTraderId ||
      jobData.tradespersonId ||
      null;
    if (assignedTraderId && assignedTraderId === traderId) {
      throw new ConflictError("You are already assigned to this job and cannot decline the invitation.");
    }

    const invitedIds = new Set<string>();
    for (const raw of [
      jobData.targetTradespersonId,
      jobData.targetTraderId,
      jobData.targetProId,
      jobData.directTraderId,
    ]) {
      if (typeof raw === "string" && raw.trim()) invitedIds.add(raw.trim());
    }
    if (Array.isArray(jobData.invitedTraderIds)) {
      for (const id of jobData.invitedTraderIds) {
        if (typeof id === "string" && id.trim()) invitedIds.add(id.trim());
      }
    }

    if (!invitedIds.has(traderId) && !isAdminIdentity(identity)) {
      throw new ForbiddenError("You were not invited to this job request.");
    }

    const existingDeclined: string[] = Array.isArray(jobData.declinedTraderIds)
      ? jobData.declinedTraderIds.filter((v: any) => typeof v === "string")
      : [];
    if (existingDeclined.includes(traderId)) {
      return {
        success: true,
        alreadyDeclined: true,
        jobId,
        traderId,
        reason,
        declinedTraderIds: existingDeclined,
      };
    }

    const traderSnap = await tx.get(traderRef);
    const traderData = traderSnap.exists ? traderSnap.data() || {} : {};
    traderDisplayName = String(
      traderData.businessName || traderData.companyName || traderData.name || "Tradesperson"
    ).slice(0, 120);

    homeownerUidToNotify =
      jobData.homeownerId || jobData.userId || jobData.ownerId || jobData.customerId || null;
    jobTitleForNotification = String(jobData.title || "your job").slice(0, 120);

    const nowIso = new Date().toISOString();
    const nextDeclinedIds = [...existingDeclined, traderId];
    const existingDeclinedMap =
      jobData.declinedInvites && typeof jobData.declinedInvites === "object"
        ? { ...jobData.declinedInvites }
        : {};
    existingDeclinedMap[traderId] = {
      traderId,
      traderName: traderDisplayName,
      reason,
      reasonLabel: DECLINE_REASON_LABELS[reason] || "Unavailable to quote",
      note: note || null,
      declinedAt: nowIso,
    };

    tx.update(jobRef, {
      declinedTraderIds: nextDeclinedIds,
      declinedInvites: existingDeclinedMap,
      updatedAt: nowIso,
    });

    return {
      success: true,
      alreadyDeclined: false,
      jobId,
      traderId,
      reason,
      declinedTraderIds: nextDeclinedIds,
    };
  });

  // Notify homeowner post-commit (non-blocking if notifications collection fails)
  if (!result.alreadyDeclined && homeownerUidToNotify && homeownerUidToNotify !== traderId) {
    try {
      const reasonText = DECLINE_REASON_LABELS[reason] || "Unavailable to quote";
      await db.collection("notifications").add({
        userId: homeownerUidToNotify,
        title: "Direct Quote Request Declined",
        message: `${traderDisplayName} cannot quote on "${jobTitleForNotification}" (${reasonText}). You can invite another trader or open the job to all local verified pros.`,
        type: "quote",
        link: `/job/${jobId}`,
        jobId,
        read: false,
        createdAt: new Date().toISOString(),
      });
    } catch (notifyErr) {
      console.warn("[DeclineInvite] Failed to write homeowner notification:", notifyErr);
    }
  }

  return result;
}

// ============================================================================
// 1C. Server-Authoritative Open Direct Job to Public Marketplace (Homeowner)
// ============================================================================

export interface OpenDirectJobToPublicResult {
  success: boolean;
  jobId: string;
  visibility: "public";
}

export async function executeOpenDirectJobToPublicCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
}): Promise<OpenDirectJobToPublicResult> {
  const { db, identity, jobId } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  if (!jobId || !SAFE_ID_REGEX.test(jobId)) {
    throw new BadRequestError("Invalid job ID.");
  }

  const jobRef = db.collection("jobs").doc(jobId);
  const publicCardRef = db.collection("public_job_cards").doc(jobId);

  return db.runTransaction(async (tx: any) => {
    const jobSnap = await tx.get(jobRef);
    if (!jobSnap.exists) {
      throw new NotFoundError(`Job '${jobId}' does not exist.`);
    }
    const jobData = jobSnap.data() || {};
    const jobOwnerUid = jobData.homeownerId || jobData.userId || jobData.ownerId;
    if (identity.uid !== jobOwnerUid && !isAdminIdentity(identity)) {
      throw new ForbiddenError("Only the job owner can open this job to the public marketplace.");
    }

    const status = String(jobData.status || "open").toLowerCase();
    if (!["open", "posted", "quoted"].includes(status)) {
      throw new ConflictError(`Cannot open job to public when status is '${status}'.`);
    }

    const nowIso = new Date().toISOString();
    const updatedJobData: Record<string, any> = {
      ...jobData,
      targetTradespersonId: null,
      targetTradespersonName: null,
      targetTraderId: null,
      directTraderId: null,
      isDirectQuote: false,
      isDirectJob: false,
      visibility: "public",
      openedToPublicAt: nowIso,
      updatedAt: nowIso,
    };

    tx.update(jobRef, {
      targetTradespersonId: null,
      targetTradespersonName: null,
      targetTraderId: null,
      directTraderId: null,
      isDirectQuote: false,
      isDirectJob: false,
      visibility: "public",
      openedToPublicAt: nowIso,
      updatedAt: nowIso,
    });

    const publicCard = sanitizeJobToPublicCard(jobId, updatedJobData);
    tx.set(publicCardRef, publicCard, { merge: true });

    return {
      success: true,
      jobId,
      visibility: "public" as const,
    };
  });
}

// ============================================================================
// 2. Server-Authoritative BOM Material Order Placement
// ============================================================================

const BOM_ITEM_SCHEMA = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(250),
  sku: z.string().max(120).optional(),
  category: z.string().max(120).optional().default("Materials"),
  quantity: z.number().positive().max(10000),
  unit: z.string().min(1).max(60),
  unitCost: z.number().nonnegative().max(100000).optional(),
  estimatedUnitPrice: z.number().nonnegative().max(100000).optional(),
  retailCost: z.number().nonnegative().max(100000).optional(),
  totalCost: z.number().nonnegative().max(500000).optional(),
  suggestedSupplier: z.string().max(120).optional(),
  compatibilityNotes: z.string().max(500).optional(),
  stockStatus: z.string().max(60).optional(),
  isPassportComponent: z.boolean().optional(),
  merchantSku: z.string().max(120).optional(),
  inStock: z.boolean().optional(),
  notes: z.string().max(500).optional(),
});

const CREATE_BOM_ORDER_SCHEMA = z.object({
  jobId: z.string().regex(SAFE_ID_REGEX, "Invalid job ID").optional(),
  jobTitle: z.string().max(250).optional(),
  homeownerId: z.string().regex(SAFE_ID_REGEX).optional(),
  homeownerName: z.string().max(120).optional(),
  propertyId: z.string().regex(SAFE_ID_REGEX).optional(),
  items: z.array(BOM_ITEM_SCHEMA).min(1, "At least one material item is required").max(100),
  selectedMerchant: z.object({
    merchantId: z.string().regex(SAFE_ID_REGEX, "Invalid merchantId").optional(),
    isPartnerMerchant: z.boolean().optional(),
    brand: z.string().min(1).max(80),
    merchantName: z.string().min(1).max(140),
    branchAddress: z.string().max(250).optional().default(""),
    basketTotal: z.number().positive().max(500000),
    tradeSavingsAmount: z.number().nonnegative().max(250000).optional().default(0),
    affiliateBreakdown: z
      .object({
        affiliateCommissionAmount: z.number().nonnegative().max(100000).optional().default(0),
      })
      .optional(),
  }),
  fulfillmentType: z.enum([
    "click_and_collect",
    "homeowner_collect",
    "trader_collect",
    "courier_dispatch",
    "merchant_fleet",
  ]),
  prepUrgency: z.enum(["standard", "urgent"]).optional().default("standard"),
  urgentReason: z.string().max(240).optional(),
  phaseLabel: z.string().max(120).optional(),
  neededByDate: z.string().max(40).optional(),
  authorizedCollectorName: z.string().max(120).optional(),
  authorizedCollectorRole: z.enum(["homeowner", "tradesperson", "delegate"]).optional(),
  collectorDelegateName: z.string().max(120).optional(),
  courierDetails: z
    .object({
      pickupAddress: z.string().max(300).optional(),
      pickupBranch: z.string().max(300).optional(),
      deliveryAddress: z.string().max(300).optional(),
      deliveryWindow: z.string().max(60).optional(),
      scheduledTime: z.string().max(80).optional(),
      vanType: z.string().max(40).optional(),
      vanTypeLabel: z.string().max(80).optional(),
      estimatedDistanceMiles: z.number().nonnegative().max(500).optional(),
      courierFee: z.number().nonnegative().max(5000).optional(),
      platformCommission: z.number().nonnegative().max(2500).optional(),
      driverPayout: z.number().nonnegative().max(5000).optional(),
      status: z.string().max(40).optional(),
      notes: z.string().max(500).optional(),
    })
    .optional(),
  paymentSource: z.enum(["homeowner_materials_escrow", "trader_trade_credit", "stripe_card"]),
  idempotencyKey: z.string().regex(SAFE_ID_REGEX, "Invalid idempotencyKey").optional(),
});

const BLOCKED_BOM_JOB_STATUSES = new Set([
  "cancelled",
  "disputed",
  "rejected",
  "expired",
]);

export async function executeCreateBomOrderCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  payload: unknown;
}): Promise<Record<string, any>> {
  const { db, identity, payload } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = CREATE_BOM_ORDER_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((e) => `${e.path.join(".") || "field"}: ${e.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const isAdmin = isAdminIdentity(identity);

  // Server-authoritative item & basket pricing verification (prevents price tampering)
  const itemsSubtotal = computeItemsSubtotal(input.items);
  const requestedBasketTotal = roundGbp(Number(input.selectedMerchant.basketTotal));
  if (!isBasketTotalConsistentWithItems(requestedBasketTotal, itemsSubtotal)) {
    throw new BadRequestError(
      `Basket total (£${requestedBasketTotal.toFixed(2)}) does not match itemized material costs (£${itemsSubtotal.toFixed(2)}).`
    );
  }

  const { subtotalCost, vatAmount, totalAmount } = computeBomFinancialTotals(requestedBasketTotal);
  const maxTradeDiscount = roundGbp(Math.max(itemsSubtotal, subtotalCost) * 0.5);
  const tradeDiscountAmount = roundGbp(
    Math.min(maxTradeDiscount, Math.max(0, Number(input.selectedMerchant.tradeSavingsAmount || 0)))
  );
  const maxAffiliateCommission = roundGbp(subtotalCost * 0.06);
  const affiliateCommissionEarned = roundGbp(
    Math.min(
      maxAffiliateCommission,
      Math.max(0, Number(input.selectedMerchant.affiliateBreakdown?.affiliateCommissionAmount || 0))
    )
  );

  const jobRef = input.jobId ? db.collection("jobs").doc(input.jobId) : null;
  const idempRef = input.idempotencyKey
    ? db.collection("idempotency_keys").doc(`bom_${identity.uid}_${input.idempotencyKey}`.replace(/[^a-zA-Z0-9_-]/g, "_"))
    : null;

  return db.runTransaction(async (tx: any) => {
    // 1. All reads MUST happen BEFORE any writes
    if (idempRef) {
      const idempSnap = await tx.get(idempRef);
      if (idempSnap.exists) {
        const existing = idempSnap.data() || {};
        if (existing.status === "completed" && existing.response) {
          return existing.response;
        }
      }
    }

    let authoritativeHomeownerId = input.homeownerId || null;
    let authoritativeTraderId = identity.uid;
    let authoritativeJobTitle = input.jobTitle || "TradeOS Materials Order";
    let authoritativePropertyId: string | null = input.propertyId || null;
    let jobData: Record<string, any> | null = null;

    if (jobRef) {
      const jobSnap = await tx.get(jobRef);
      if (!jobSnap.exists) {
        throw new NotFoundError(`Job '${input.jobId}' does not exist.`);
      }
      jobData = jobSnap.data() || {};
      const jobStatus = String(jobData.status || "").trim().toLowerCase();
      if (BLOCKED_BOM_JOB_STATUSES.has(jobStatus)) {
        throw new ConflictError(
          `Cannot place a materials order on a job with status '${jobStatus}'.`
        );
      }

      const jobHomeowner = jobData.homeownerId || jobData.userId || jobData.ownerId || null;
      const jobTrader =
        jobData.acceptedTradespersonId ||
        jobData.acceptedTraderId ||
        jobData.assignedTraderId ||
        jobData.assignedTradespersonId ||
        jobData.tradespersonId ||
        jobData.traderId ||
        null;

      if (!isAdmin && identity.uid !== jobHomeowner && identity.uid !== jobTrader) {
        throw new ForbiddenError(
          "Only the assigned tradesperson or job owner can place a materials order for this job."
        );
      }

      // Enforce collaborative 2-way technical spec-check before ordering edited BOMs
      const bomApproval = String(jobData.bomApprovalStatus || "").trim().toLowerCase();
      if (!isAdmin && (bomApproval === "trader_spec_check" || bomApproval === "changes_requested")) {
        throw new ConflictError(
          bomApproval === "trader_spec_check"
            ? "Homeowner edits are awaiting tradesperson technical spec approval before ordering."
            : "Incompatible material items were flagged by the tradesperson. Please resolve them before ordering."
        );
      }

      authoritativeHomeownerId = jobHomeowner || authoritativeHomeownerId;
      // Preserve true assigned tradesperson even when homeowner places a labour-only BOM order
      authoritativeTraderId = jobTrader || identity.uid;
      authoritativeJobTitle = jobData.title || authoritativeJobTitle;
      authoritativePropertyId =
        jobData.propertyId || jobData.linkedPropertyId || authoritativePropertyId;
    }

    const traderUserSnap = await tx.get(db.collection("users").doc(authoritativeTraderId));
    const traderUserData = traderUserSnap.exists ? traderUserSnap.data() || {} : {};
    const authoritativeTraderName = String(
      traderUserData.businessName || traderUserData.name || "Verified Tradesperson"
    ).slice(0, 120);

    // Optional server-authoritative Property Passport lookup (only if property is linked to job or owned by caller)
    const propRef = authoritativePropertyId
      ? db.collection("properties").doc(authoritativePropertyId)
      : null;
    const propSnap = propRef ? await tx.get(propRef) : null;
    let canSyncProperty = false;
    if (propSnap && propSnap.exists) {
      const propData = propSnap.data() || {};
      const propOwner = propData.ownerId || propData.homeownerId || propData.userId || null;
      const isLinkedToJob = Boolean(
        jobData &&
          (jobData.propertyId === authoritativePropertyId ||
            jobData.linkedPropertyId === authoritativePropertyId)
      );
      if (isAdmin || isLinkedToJob || propOwner === identity.uid || propOwner === authoritativeHomeownerId) {
        canSyncProperty = true;
      }
    }

    // Optional Phase 3 Partner Merchant lookup (server-authoritative SLA & owner linking)
    let linkedMerchantId: string | null = null;
    let linkedMerchantOwnerUid: string | null = null;
    let linkedMerchantCommissionRate: number | null = null;
    let linkedMerchantData: Record<string, any> | null = null;
    if (input.selectedMerchant.merchantId) {
      const mSnap = await tx.get(
        db.collection("trade_merchants").doc(input.selectedMerchant.merchantId)
      );
      if (mSnap.exists) {
        const mData = mSnap.data() || {};
        if (mData.status === "active") {
          linkedMerchantId = input.selectedMerchant.merchantId;
          linkedMerchantOwnerUid = mData.ownerUid || null;
          linkedMerchantCommissionRate =
            typeof mData.commissionRate === "number" ? mData.commissionRate : 0.04;
          linkedMerchantData = mData;
        }
      }
    }

    // 2. Build authoritative BOM order payload with cryptographic codes & realistic 2-3h merchant prep SLA
    const orderId = `bom_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const brandCode =
      input.selectedMerchant.brand.replace(/[^a-zA-Z0-9]/g, "").slice(0, 3).toUpperCase() || "TRD";
    const pickupReferenceCode = `AT-${brandCode}-${crypto.randomInt(100000, 1000000)}`;
    const handoverPin = String(crypto.randomInt(100000, 1000000));
    const vatInvoiceNumber = `VAT-BOM-${new Date().getFullYear()}-${crypto.randomInt(10000, 100000)}`;
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const todayDate = nowIso.split("T")[0];
    const normalizedFulfillment = normalizeBomFulfillmentType(input.fulfillmentType);

    // Phase 1/3 Merchant Prep SLA: NEVER falsely mark Click & Collect instantly ready!
    // Give the merchant their configured standard prep window (default 2-3h) or Urgent Priority Prep (30-60m).
    const status = "ordered";
    const basePrepWindow = computeMerchantPrepWindow(input.prepUrgency || "standard", nowDate);
    const customMin =
      linkedMerchantData && (input.prepUrgency || "standard") === "standard"
        ? Number(linkedMerchantData.prepWindowMinMinutes || basePrepWindow.prepWindowMinMinutes)
        : basePrepWindow.prepWindowMinMinutes;
    const customMax =
      linkedMerchantData
        ? (input.prepUrgency || "standard") === "urgent"
          ? Number(linkedMerchantData.urgentPrepMaxMinutes || basePrepWindow.prepWindowMaxMinutes)
          : Number(linkedMerchantData.prepWindowMaxMinutes || basePrepWindow.prepWindowMaxMinutes)
        : basePrepWindow.prepWindowMaxMinutes;
    const prepWindow = {
      ...basePrepWindow,
      prepWindowMinMinutes: customMin,
      prepWindowMaxMinutes: customMax,
      estimatedReadyByIso: new Date(nowDate.getTime() + customMax * 60 * 1000).toISOString(),
    };
    const bulkyLoadAdvisory = detectBulkyBomItems(input.items);

    const existingOrderIds: string[] = Array.isArray(jobData?.bomOrderIds)
      ? jobData.bomOrderIds
      : jobData?.bomOrderId
      ? [jobData.bomOrderId]
      : [];
    const orderSequence = existingOrderIds.length + 1;
    const phaseLabel =
      input.phaseLabel?.trim() ||
      (orderSequence === 1 ? "Phase 1 — Core Materials Order" : `Phase ${orderSequence} — Split Materials Order`);

    const resolvedCollectorRole =
      input.authorizedCollectorRole ||
      (normalizedFulfillment === "homeowner_collect"
        ? "homeowner"
        : normalizedFulfillment === "trader_collect"
        ? "tradesperson"
        : identity.uid === authoritativeHomeownerId
        ? "homeowner"
        : "tradesperson");
    const resolvedCollectorName =
      input.collectorDelegateName?.trim() ||
      input.authorizedCollectorName?.trim() ||
      (resolvedCollectorRole === "homeowner"
        ? (input.homeownerName || "Homeowner").slice(0, 120)
        : authoritativeTraderName);

    const sanitizedCourierDetails = input.courierDetails
      ? {
          ...input.courierDetails,
          dispatchHoldState:
            normalizedFulfillment === "courier_dispatch" ? "held_until_ready" : undefined,
          status: "unassigned",
        }
      : null;

    let syncedComponentsCount = 0;
    let propertyPassportSynced = false;

    if (canSyncProperty && propRef && propSnap && propSnap.exists) {
      const propData = propSnap.data() || {};
      const existingRegistry =
        propData.componentRegistry && typeof propData.componentRegistry === "object"
          ? propData.componentRegistry
          : {};
      const existingParts = Array.isArray(existingRegistry.installedParts)
        ? existingRegistry.installedParts
        : [];
      const existingLog = Array.isArray(propData.maintenanceLog)
        ? propData.maintenanceLog
        : [];

      let updatedPaintCodes = String(existingRegistry.paintCodes || "");
      const newInstalledComponents = input.items.map((item, idx) => {
        if (
          String(item.category || "").toLowerCase().includes("decor") &&
          item.name.toLowerCase().includes("paint")
        ) {
          updatedPaintCodes = updatedPaintCodes
            ? `${updatedPaintCodes}, ${item.name}`
            : item.name;
        }
        return {
          id: `comp_${Date.now()}_${idx}_${item.id}`,
          name: item.name,
          category: item.category || "Materials",
          sku: item.sku || null,
          installedDate: todayDate,
          supplier: item.suggestedSupplier || input.selectedMerchant.merchantName,
          unitCost: Number(item.unitCost ?? item.estimatedUnitPrice ?? 0),
          quantity: item.quantity,
          warrantyYears:
            item.category === "Plumbing & Heating" || item.category === "Electrical" ? 5 : 2,
          orderId,
        };
      });

      const newLogEntry = {
        date: todayDate,
        title: `TradeOS AI BOM Materials Ordered (${input.items.length} Parts)`,
        cost: subtotalCost,
        orderId,
        items: input.items.map((i) => `${i.quantity}x ${i.name} [${i.sku || "N/A"}]`),
      };

      tx.update(propRef, {
        componentRegistry: {
          ...existingRegistry,
          installedParts: [...existingParts, ...newInstalledComponents],
          paintCodes: updatedPaintCodes,
        },
        maintenanceLog: [newLogEntry, ...existingLog],
        lastMaterialsUpdate: nowIso,
        updatedAt: nowIso,
      });

      syncedComponentsCount = newInstalledComponents.length;
      propertyPassportSynced = true;
    }

    const orderRecord: Record<string, any> = {
      id: orderId,
      jobId: input.jobId || null,
      jobTitle: authoritativeJobTitle,
      tradespersonId: authoritativeTraderId,
      tradespersonName: authoritativeTraderName,
      homeownerId: authoritativeHomeownerId,
      homeownerName: (input.homeownerName || "Homeowner").slice(0, 120),
      orderedByUid: identity.uid,
      orderedByRole:
        identity.uid === authoritativeHomeownerId
          ? "homeowner"
          : identity.uid === authoritativeTraderId
          ? "tradesperson"
          : "admin",
      propertyId: authoritativePropertyId,
      orderSequence,
      phaseLabel,
      neededByDate: input.neededByDate || null,
      items: input.items,
      itemCount: input.items.length,
      selectedMerchant: input.selectedMerchant.merchantName,
      merchantBranch: input.selectedMerchant.branchAddress || "",
      merchantId: linkedMerchantId,
      merchantOwnerUid: linkedMerchantOwnerUid,
      merchantCommissionRate: linkedMerchantCommissionRate,
      isPartnerMerchant: Boolean(linkedMerchantId),
      subtotalCost,
      tradeDiscountAmount,
      vatAmount,
      totalAmount,
      affiliateCommissionEarned,
      fulfillmentType: normalizedFulfillment,
      authorizedCollectorRole: resolvedCollectorRole,
      authorizedCollectorName: resolvedCollectorName,
      collectorDelegateName: input.collectorDelegateName?.trim() || null,
      handoverPin,
      pickupReferenceCode,
      pickupBarcode: pickupReferenceCode,
      prepUrgency: prepWindow.prepUrgency,
      urgentReason: input.urgentReason?.trim() || null,
      urgentMerchantAlertQueued: prepWindow.prepUrgency === "urgent",
      prepWindowMinMinutes: prepWindow.prepWindowMinMinutes,
      prepWindowMaxMinutes: prepWindow.prepWindowMaxMinutes,
      estimatedReadyByIso: prepWindow.estimatedReadyByIso,
      prepWindowLabel: prepWindow.prepWindowLabel,
      doNotTravelUntilReady: true,
      doNotTravelNotice: prepWindow.doNotTravelNotice,
      bulkyLoadAdvisory,
      onSiteConfirmed: false,
      courierDetails: sanitizedCourierDetails,
      vatInvoiceNumber,
      paymentSource: input.paymentSource,
      bomOrderPaid: false,
      escrowStatus: "unfunded",
      settlementStatus: "awaiting_payment",
      heldAmountGbp: 0,
      releasedAmountGbp: 0,
      refundedAmountGbp: 0,
      openDisputeCount: 0,
      hasCatastrophicHold: false,
      status,
      statusHistory: [
        {
          from: "new",
          to: status,
          actorUid: identity.uid,
          at: nowIso,
          note:
            prepWindow.prepUrgency === "urgent"
              ? `URGENT PRIORITY order dispatched to ${input.selectedMerchant.merchantName} (30–60 min target)`
              : `Order dispatched to ${input.selectedMerchant.merchantName} (standard 2–3h prep window)`,
        },
      ],
      propertyPassportSynced,
      syncedComponentsCount,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const orderRef = db.collection("bom_orders").doc(orderId);
    tx.set(orderRef, {
      ...orderRecord,
      createdAtServer: admin.firestore.FieldValue.serverTimestamp(),
    });

    if (jobRef) {
      const nextOrderIds = Array.from(new Set([...existingOrderIds, orderId]));
      const prevSubtotal = Number(jobData?.bomOrderSubtotal || 0);
      const accumulatedSubtotal =
        orderSequence > 1 && prevSubtotal > 0
          ? roundGbp(prevSubtotal + subtotalCost)
          : subtotalCost;
      tx.update(jobRef, {
        materialsCost: accumulatedSubtotal,
        bomOrderSubtotal: accumulatedSubtotal,
        bomOrderTotal: accumulatedSubtotal,
        hasBOMOrder: true,
        bomOrderId: orderId,
        bomOrderIds: nextOrderIds,
        bomMerchant: input.selectedMerchant.merchantName,
        bomStatus: status,
        bomPickupRef: pickupReferenceCode,
        bomPrepUrgency: prepWindow.prepUrgency,
        bomEstimatedReadyByIso: prepWindow.estimatedReadyByIso,
        updatedAt: nowIso,
      });
    }

    // Notify counterparty on BOM order placement with clear prep lead-time / urgent notice
    const counterpartyUid =
      identity.uid === authoritativeTraderId
        ? authoritativeHomeownerId
        : identity.uid === authoritativeHomeownerId
        ? authoritativeTraderId
        : null;
    if (counterpartyUid && counterpartyUid !== identity.uid) {
      const notifRef = db.collection("notifications").doc();
      const urgentPrefix = prepWindow.prepUrgency === "urgent" ? "URGENT PRIORITY: " : "";
      tx.set(notifRef, {
        userId: counterpartyUid,
        title:
          prepWindow.prepUrgency === "urgent"
            ? "Urgent Materials Order Sent to Merchant"
            : "Materials Order Sent to Merchant (2–3h Prep)",
        message: `${urgentPrefix}${phaseLabel} (${input.items.length} parts, ref ${pickupReferenceCode}) sent to ${input.selectedMerchant.merchantName}. ${prepWindow.doNotTravelNotice}`,
        type: "status",
        link: input.jobId ? `/job/${input.jobId}` : "/trade-jobs",
        read: false,
        createdAt: nowIso,
      });
    }

    if (linkedMerchantOwnerUid && linkedMerchantOwnerUid !== identity.uid) {
      const mNotifRef = db.collection("notifications").doc();
      const urgentTag = prepWindow.prepUrgency === "urgent" ? "URGENT PRIORITY — " : "";
      tx.set(mNotifRef, {
        userId: linkedMerchantOwnerUid,
        title:
          prepWindow.prepUrgency === "urgent"
            ? "URGENT BOM Order Received (30–60m SLA)"
            : "New Local BOM Order Received (2–3h Prep)",
        message: `${urgentTag}${phaseLabel} (${input.items.length} parts, ref ${pickupReferenceCode}) assigned to ${input.selectedMerchant.merchantName}. Open Merchant Portal to confirm stock & start picking.`,
        type: "status",
        link: "/merchant-portal",
        read: false,
        createdAt: nowIso,
      });
    }

    if (idempRef) {
      tx.set(idempRef, {
        status: "completed",
        response: orderRecord,
        createdAt: nowIso,
      });
    }

    return orderRecord;
  }).then(async (createdOrder: Record<string, any>) => {
    // Post-commit Phase 3: mint hardened single-order Magic Link for active partner merchants
    if (createdOrder?.isPartnerMerchant && createdOrder?.merchantId) {
      try {
        const { mintMerchantMagicLink } = await import("./merchantPartnerEngine.ts");
        const minted = await mintMerchantMagicLink({
          db,
          orderId: createdOrder.id,
          merchantId: createdOrder.merchantId,
          merchantName: createdOrder.selectedMerchant,
        });
        await db.collection("bom_orders").doc(createdOrder.id).update({
          magicLinkIssued: true,
          magicLinkTokenId: minted.tokenId,
          magicLinkExpiresAt: minted.expiresAt,
        });
        createdOrder.magicLinkIssued = true;
        createdOrder.magicLinkTokenId = minted.tokenId;
      } catch (magicErr) {
        console.warn("[BOM Order] Non-fatal magic link minting warning:", magicErr);
      }
    }
    return createdOrder;
  });
}

// ============================================================================
// 3. Server-Authoritative Recurring Job + Accepted Quote Generator
// ============================================================================

export interface GenerateRecurringJobResult {
  success: boolean;
  generated: boolean;
  wasReplayed: boolean;
  reason?: string;
  jobId?: string;
  quoteId?: string;
  nextJobDate?: string;
}

function toJsDate(raw: any): Date | null {
  if (!raw) return null;
  if (typeof raw?.toDate === "function") {
    const d = raw.toDate();
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function executeGenerateRecurringJobCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  scheduleId: string;
}): Promise<GenerateRecurringJobResult> {
  const { db, identity, scheduleId } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  if (!SAFE_ID_REGEX.test(scheduleId)) {
    throw new BadRequestError("Invalid recurring schedule ID.");
  }

  const isAdmin = isAdminIdentity(identity);
  const scheduleRef = db.collection("recurring_schedules").doc(scheduleId);
  const { globalTiers, globalConfig } = await getDynamicFirestoreConfigs(db);

  const txResult = await db.runTransaction(async (tx: any) => {
    const scheduleSnap = await tx.get(scheduleRef);
    if (!scheduleSnap.exists) {
      throw new NotFoundError(`Recurring schedule '${scheduleId}' does not exist.`);
    }
    const schedule = scheduleSnap.data() || {};

    const homeownerId = schedule.homeownerId || schedule.userId || null;
    const tradespersonId = schedule.tradespersonId || schedule.traderId || null;
    const participants: string[] = Array.isArray(schedule.participants) ? schedule.participants : [];

    const isParticipant =
      identity.uid === homeownerId ||
      identity.uid === tradespersonId ||
      participants.includes(identity.uid);

    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("Only participants of this recurring schedule can generate recurring job instances.");
    }

    if (String(schedule.status || "").toLowerCase() !== "active") {
      return {
        success: true,
        generated: false,
        wasReplayed: false,
        reason: "schedule_not_active",
      };
    }

    if (!homeownerId || !tradespersonId) {
      throw new BadRequestError("Recurring schedule is missing homeownerId or tradespersonId.");
    }

    const now = new Date();
    const lastGenerated =
      parseRecurringDateSafe(schedule.lastJobGeneratedAt) ||
      parseRecurringDateSafe(schedule.createdAt) ||
      now;
    const frequencyDays = getRecurringFrequencyDays(schedule.frequency);
    const nextJobDate = new Date(lastGenerated.getTime() + frequencyDays * 24 * 60 * 60 * 1000);
    const threeDaysFromNow = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);

    if (nextJobDate > threeDaysFromNow) {
      return {
        success: true,
        generated: false,
        wasReplayed: false,
        reason: "not_due_yet",
        nextJobDate: nextJobDate.toISOString(),
      };
    }

    const dateStamp = nextJobDate.toISOString().slice(0, 10);
    const idempDocId = `recurring_${scheduleId}_${dateStamp}`.replace(/[^a-zA-Z0-9_-]/g, "_");
    const idempRef = db.collection("idempotency_keys").doc(idempDocId);
    const idempSnap = await tx.get(idempRef);
    if (idempSnap.exists) {
      const existing = idempSnap.data() || {};
      if (existing.status === "completed" && existing.response) {
        return {
          ...existing.response,
          wasReplayed: true,
        };
      }
    }

    // All transaction reads must complete BEFORE writes
    const traderRef = db.collection("users").doc(tradespersonId);
    const publicProfileRef = db.collection("public_profiles").doc(tradespersonId);
    const traderSnap = await tx.get(traderRef);
    const publicProfileSnap = await tx.get(publicProfileRef);
    const traderData = traderSnap.exists ? traderSnap.data() || {} : {};
    const traderAccountStatus = String(traderData.accountStatus || "").trim().toLowerCase();
    if (
      traderData.isDisabled === true ||
      traderAccountStatus === "suspended" ||
      traderAccountStatus === "disabled" ||
      traderAccountStatus === "banned"
    ) {
      return {
        success: true,
        generated: false,
        wasReplayed: false,
        reason: "trader_unavailable",
      };
    }

    const quoteAmount = Math.max(1, Number(schedule.amount || 0));
    const feeResolved = await resolveAnyTraderCommission({
      amountPence: Math.round(quoteAmount * 100),
      traderData,
      globalTiers,
      globalConfig,
    });
    const platformFee = Math.round(feeResolved.platformFeePence) / 100;
    const netPayout = Math.round(feeResolved.netPayoutPence) / 100;

    const jobRef = db.collection("jobs").doc();
    const quoteRef = jobRef.collection("quotes").doc();
    const nowIso = now.toISOString();
    const pin = crypto.randomInt(1000, 10000).toString();
    const generatedJobTitle = `[Recurring] ${schedule.title || "Scheduled Service"}`;
    const generatedJobCategory = schedule.category || "General Maintenance";
    const { anchorDate, followingVisitDate } = computeNextCycleAnchors(
      nextJobDate,
      schedule.frequency,
      now
    );

    tx.set(jobRef, {
      id: jobRef.id,
      title: generatedJobTitle,
      description: `Automatically generated recurring service (${schedule.frequency || "monthly"}).`,
      category: generatedJobCategory,
      postcode: schedule.postcode || "SW1A 1AA",
      urgency: "standard",
      status: "accepted",
      homeownerId,
      userId: homeownerId,
      ownerId: homeownerId,
      acceptedTradespersonId: tradespersonId,
      acceptedTraderId: tradespersonId,
      assignedTraderId: tradespersonId,
      assignedTradespersonId: tradespersonId,
      tradespersonId,
      acceptedQuoteId: quoteRef.id,
      amount: quoteAmount,
      platformFee,
      netPayout,
      quoteCount: 1,
      quotesCount: 1,
      hasQuotes: true,
      recurringScheduleId: scheduleId,
      isRecurringInstance: true,
      preferredDate: nextJobDate.toISOString(),
      scheduledDate: dateStamp,
      hasVerificationPin: true,
      isConfirmedByTradesperson: true,
      paymentPreference: schedule.paymentPreference || "negotiable",
      quoteScope: schedule.quoteScope || "labor_only",
      postedDate: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    tx.set(db.collection("job_arrival_pins").doc(jobRef.id), {
      jobId: jobRef.id,
      homeownerId,
      pin,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    tx.set(quoteRef, {
      id: quoteRef.id,
      jobId: jobRef.id,
      jobTitle: generatedJobTitle,
      jobCategory: generatedJobCategory,
      tradespersonId,
      traderId: tradespersonId,
      homeownerId,
      amount: quoteAmount,
      totalAmount: quoteAmount,
      platformFee,
      commission: platformFee,
      netPayout,
      appliedCommissionRate: feeResolved.commissionRate,
      commissionCapGbp: feeResolved.commissionCapGbp,
      status: "accepted",
      message: "Automatically generated recurring quote.",
      isRecurringAutoQuote: true,
      recurringScheduleId: scheduleId,
      createdAt: nowIso,
      acceptedAt: nowIso,
      updatedAt: nowIso,
    });

    // Zero-drift cadence anchor: early generation preserves exact schedule day; overdue resets from now.
    tx.update(scheduleRef, {
      lastJobGeneratedAt: anchorDate.toISOString(),
      nextScheduledDate: followingVisitDate.toISOString(),
      lastGeneratedJobId: jobRef.id,
      generatedCount: Number(schedule.generatedCount || 0) + 1,
      updatedAt: nowIso,
    });

    // Sync trader calendar dateOverrides to reflect the booked recurring visit
    if (traderSnap.exists) {
      const existingOverrides =
        traderData.dateOverrides && typeof traderData.dateOverrides === "object"
          ? { ...traderData.dateOverrides }
          : {};
      if (existingOverrides[dateStamp] !== "booked") {
        existingOverrides[dateStamp] = "booked";
        tx.update(traderRef, {
          dateOverrides: existingOverrides,
          updatedAt: nowIso,
        });
      }
      if (publicProfileSnap.exists) {
        const pubData = publicProfileSnap.data() || {};
        const pubOverrides =
          pubData.dateOverrides && typeof pubData.dateOverrides === "object"
            ? { ...pubData.dateOverrides }
            : {};
        if (pubOverrides[dateStamp] !== "booked") {
          pubOverrides[dateStamp] = "booked";
          tx.update(publicProfileRef, {
            dateOverrides: pubOverrides,
            updatedAt: nowIso,
          });
        }
      }
    }

    // Server-authoritative notifications to both parties
    const homeownerNotifRef = db.collection("notifications").doc();
    tx.set(homeownerNotifRef, {
      userId: homeownerId,
      title: "Upcoming Recurring Job",
      message: `A new instance of "${schedule.title || "Scheduled Service"}" has been scheduled for ${nextJobDate.toLocaleDateString("en-GB")}.`,
      type: "status",
      link: `/job/${jobRef.id}`,
      read: false,
      createdAt: nowIso,
    });

    const traderNotifRef = db.collection("notifications").doc();
    tx.set(traderNotifRef, {
      userId: tradespersonId,
      title: "New Recurring Job Instance",
      message: `You have a recurring job for "${schedule.title || "Scheduled Service"}" scheduled for ${nextJobDate.toLocaleDateString("en-GB")}.`,
      type: "status",
      link: `/job/${jobRef.id}`,
      read: false,
      createdAt: nowIso,
    });

    const response: GenerateRecurringJobResult = {
      success: true,
      generated: true,
      wasReplayed: false,
      jobId: jobRef.id,
      quoteId: quoteRef.id,
      nextJobDate: nextJobDate.toISOString(),
    };

    tx.set(idempRef, {
      idempotencyKey: idempDocId,
      commandType: "GenerateRecurringJob",
      scheduleId,
      jobId: jobRef.id,
      quoteId: quoteRef.id,
      status: "completed",
      response,
      actorUid: identity.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return response;
  });

  if (txResult.generated && !txResult.wasReplayed && txResult.jobId) {
    try {
      await domainEvents.dispatch(
        "JOB_CREATED",
        txResult.jobId,
        identity.uid,
        {
          recurringScheduleId: scheduleId,
          quoteId: txResult.quoteId,
        },
        undefined,
        db
      );
    } catch {
      // Non-fatal post-commit audit event
    }
  }

  return txResult;
}
