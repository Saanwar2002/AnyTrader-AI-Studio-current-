/**
 * Server-Authoritative CreateJob Command for AnyTrader V2 (Task 2)
 *
 * Implements strict input schema validation, protected-field rejection inheriting
 * Task 1's SERVER_OWNED_PROTECTED_KEYS, authoritative capability & persisted-record
 * authorization, atomic transactional quota enforcement, persistent idempotency,
 * public card projection, and domain event dispatch.
 */

import { z } from "zod";
import crypto from "crypto";
import type admin from "firebase-admin";
import { BadRequestError, ForbiddenError, NotFoundError, ConflictError, UnauthorizedError, InternalServerError } from "./httpErrors.ts";
import { CanonicalIdentity, requireCapability, hasCapability } from "./identity.ts";
import { SERVER_OWNED_PROTECTED_KEYS } from "./authorization.ts";
import { validateJobTransition, JobStatus } from "./stateMachine.ts";
import { domainEvents } from "./domainEvents.ts";
import { sanitizeJobToPublicCard, isDirectJob } from "./projectionSync.ts";
import { normalizeJobUrgency, normalizeQuoteScope } from "../lib/marketplaceContracts.ts";
import { computeExclusiveUntilIso } from "../lib/unifiedJobMatching.ts";
import { prepareFlashDealClaimInTx, PreparedFlashDealClaim } from "./flashDealsEngine.ts";
import { resolveEffectiveMonetizationPolicy } from "../lib/monetizationMode.ts";
import {
  UNIFIED_JOB_COUNTER_DOC,
  allocateUnifiedJobIdFromHandle,
  readCounterInTx,
  resolveRoleContextualMemberId,
} from "./unifiedIdEngine.ts";
import { assertJobPostcodeAllowed } from "./launchPostcodeGuard.ts";
import {
  EMERGENCY_QUOTA_COLLECTION,
  getEmergencyQuotaDocId,
  getUtcMonthKey,
  resolveDirectEmergencyMonthlyLimit,
  resolveEmergencyRequiresPaidUpgrade,
  resolveFreeMonthlyEmergencyLimit,
} from "../lib/emergencyAllowance.ts";

/**
 * Server-owned & privileged fields that clients are strictly forbidden from supplying.
 * Inherits Task 1's SERVER_OWNED_PROTECTED_KEYS and augments with job-creation specific protected keys.
 * Supplying any of these keys results in an immediate BadRequestError rejection (OWASP API mass-assignment defense).
 */
export const JOB_CREATE_PROTECTED_KEYS = new Set([
  ...SERVER_OWNED_PROTECTED_KEYS,
  "id",
  "jobNo",
  "unifiedJobId",
  "jobSequence",
  "jobPlatform",
  "homeownerMemberId",
  "targetTraderMemberId",
  "acceptedTraderMemberId",
  "createdByUid",
  "postedDate",
  "exclusiveUntil",
  "quoteCount",
  "quotesCount",
  "clientDeleted",
  "viewsCount",
  "retryCount",
  "hasReview",
  "isBoosted",
  "isEmergencyBoost",
  "boostTier",
  "boostExpiresAt",
]);

/**
 * Strict Zod schema for CreateJob client payload.
 * Any unrecognized or smuggled attributes are rejected via .strict().
 */
const ACCEPTED_JOB_URGENCY_SCHEMA = z
  .enum([
    "emergency",
    "urgent",
    "standard",
    "flexible",
    "asap",
    "this_week",
    "this_month",
    "specific_date",
    "immediate",
    "routine",
  ])
  .transform((val) => normalizeJobUrgency(val));

const ACCEPTED_JOB_QUOTE_SCOPE_SCHEMA = z
  .enum([
    "labor_only",
    "labour_only",
    "materials_included",
    "custom",
    "full_project",
    "complete_package",
    "full_package",
  ])
  .transform((val) => normalizeQuoteScope(val));

export const JOB_CREATE_INPUT_SCHEMA = z.object({
  title: z.string().min(3, "Title must be at least 3 characters").max(200),
  description: z.string().min(5, "Description must be at least 5 characters").max(10000),
  category: z.string().min(1, "Category is required"),
  subCategory: z.string().optional().nullable(),
  subcategory: z.string().optional().nullable(),
  subcategories: z.array(z.string()).optional(),
  postcode: z.string().min(2, "Postcode is required").max(12),
  postcodeArea: z.string().optional(),
  urgency: ACCEPTED_JOB_URGENCY_SCHEMA.default("standard"),
  urgencyLabel: z.string().max(60).optional().nullable(),
  isEmergency: z.boolean().optional(),
  budget: z.union([z.number(), z.string(), z.record(z.string(), z.any())]).optional().nullable(),
  estimateMin: z.number().optional().nullable(),
  estimateMax: z.number().optional().nullable(),
  propertyId: z.string().optional().nullable(),
  linkedPropertyId: z.string().optional().nullable(),
  propertyPassportId: z.string().optional().nullable(),
  assetId: z.string().optional().nullable(),
  assetName: z.string().optional().nullable(),
  location: z.record(z.string(), z.any()).optional().nullable(),
  city: z.string().optional().nullable(),
  area: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  fullAddress: z.string().optional().nullable(),
  houseNumber: z.string().max(60).optional().nullable(),
  locationInstructions: z.string().max(1000).optional().nullable(),
  photos: z.array(z.string()).optional(),
  videos: z.array(z.string()).optional(),
  documents: z.array(z.union([z.string(), z.object({ name: z.string(), url: z.string() })])).optional(),
  photosCount: z.number().optional(),
  videosCount: z.number().optional(),
  documentsCount: z.number().optional(),
  voiceNoteUrl: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  directTraderId: z.string().optional().nullable(),
  targetTraderId: z.string().optional().nullable(),
  targetTradespersonId: z.string().optional().nullable(),
  targetTradespersonName: z.string().max(160).optional().nullable(),
  isDirectQuote: z.boolean().optional(),
  isDirectJob: z.boolean().optional(),
  visibility: z.enum(["public", "private", "direct"]).optional(),
  claimedDeal: z.record(z.string(), z.any()).optional().nullable(),
  paymentPreference: z.string().max(60).optional().nullable(),
  quoteScope: ACCEPTED_JOB_QUOTE_SCOPE_SCHEMA.optional().nullable(),
  estimatedCompletionTime: z.union([z.string(), z.number()]).optional().nullable(),
  estimatedCompletionTimeUnit: z.string().max(40).optional().nullable(),
  bomOrderId: z.string().optional().nullable(),
  parentJobId: z.string().optional().nullable(),
  isBOMDeliveryJob: z.boolean().optional(),
  recurringScheduleId: z.string().optional().nullable(),
  isRecurringInstance: z.boolean().optional(),
  preferredDate: z.string().optional().nullable(),
  jobDate: z.string().optional().nullable(),
  requiredCertifications: z.array(z.string()).optional(),
  tenancyReference: z.string().optional().nullable(),
  tenantIssueId: z.string().max(120).optional().nullable(),
  contactPhone: z.string().optional().nullable(),
  mobileNumber: z.string().optional().nullable(),
  contactEmail: z.string().optional().nullable(),
  metadata: z.record(z.string(), z.any()).optional(),
  isInstantMatch: z.boolean().optional(),
  holdForBoostPayment: z.boolean().optional(),
  requestedBoostTier: z.enum(["emergency_boost", "instant_match"]).optional().nullable(),
}).strict();

export type CreateJobInput = z.infer<typeof JOB_CREATE_INPUT_SCHEMA>;

/**
 * Validates raw client input for job creation:
 * 1. Rejects payload if any protected/server-owned keys are present.
 * 2. Parses against strict Zod schema, rejecting unknown attributes.
 */
export function validateCreateJobInput(payload: unknown): CreateJobInput {
  if (!payload || typeof payload !== "object") {
    throw new BadRequestError("Job creation payload must be a non-empty object.");
  }

  const raw = payload as Record<string, any>;
  const suppliedProtectedKeys = Object.keys(raw).filter((key) => JOB_CREATE_PROTECTED_KEYS.has(key));

  if (suppliedProtectedKeys.length > 0) {
    throw new BadRequestError(
      `Protected server-owned fields cannot be supplied in job creation request: ${suppliedProtectedKeys.join(", ")}`
    );
  }

  const result = JOB_CREATE_INPUT_SCHEMA.safeParse(raw);
  if (!result.success) {
    const errorDetails = result.error.issues.map((e) => `${e.path.join(".") || "field"}: ${e.message}`).join("; ");
    throw new BadRequestError(`Invalid job creation input schema: ${errorDetails}`);
  }

  return result.data;
}

export interface CreateJobQuotaConfig {
  enabled: boolean;
  limit: number;
  periodKey: string;
  periodStart: string;
  tierId: string;
  isUnlimited: boolean;
  monthlyLimit?: number;
}

/**
 * Resolves job posting quota based on user profile and platform tier settings.
 * Supports nested global_tiers.providerModels.[model].tiers.[tierId] structure with monthly/lifetime period semantics.
 */
export function resolveCreateJobQuota(
  profile?: Record<string, any> | null,
  platformConfig?: Record<string, any> | null,
  globalTiersConfig?: Record<string, any> | null
): CreateJobQuotaConfig {
  const now = new Date();
  const utcMonthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const utcMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

  const monetizationPolicy = resolveEffectiveMonetizationPolicy(platformConfig);
  if (monetizationPolicy.isPaused) {
    const fairUseLimit = monetizationPolicy.fairUseMonthlyJobLimit;
    if (fairUseLimit <= 0) {
      return {
        enabled: false,
        limit: Infinity,
        periodKey: utcMonthKey,
        periodStart: utcMonthStart,
        tierId: "free",
        isUnlimited: true,
        monthlyLimit: Infinity,
      };
    }
    return {
      enabled: true,
      limit: fairUseLimit,
      periodKey: utcMonthKey,
      periodStart: utcMonthStart,
      tierId: monetizationPolicy.mode,
      isUnlimited: false,
      monthlyLimit: fairUseLimit,
    };
  }

  const isBusiness = profile?.subscriptionType === "business" || profile?.accountType === "business";
  const hasActiveSubscription = Boolean(profile?.subscriptionId && profile?.subscriptionStatus === "active");
  const tierId =
    profile?.tierId ||
    profile?.tier ||
    (isBusiness ? (hasActiveSubscription ? "business_pro" : "business_starter") : "consumer_standard");

  let limit = isBusiness ? (hasActiveSubscription ? 50 : 10) : 5;
  let limitPeriod = "monthly";

  // Check structured global_tiers configuration
  if (globalTiersConfig) {
    let matchedTierConfig: any = null;

    if (globalTiersConfig.providerModels) {
      for (const model of Object.values(globalTiersConfig.providerModels) as any[]) {
        if (model?.tiers && model.tiers[tierId]) {
          matchedTierConfig = model.tiers[tierId];
          break;
        }
      }
    }

    if (!matchedTierConfig && globalTiersConfig.tiers) {
      if (Array.isArray(globalTiersConfig.tiers)) {
        matchedTierConfig = globalTiersConfig.tiers.find((t: any) => t.id === tierId || t.name === tierId);
      } else if (typeof globalTiersConfig.tiers === "object") {
        matchedTierConfig = globalTiersConfig.tiers[tierId];
      }
    }

    if (matchedTierConfig) {
      if (typeof matchedTierConfig.jobPostsLimit === "number") {
        limit = matchedTierConfig.jobPostsLimit;
      } else if (typeof matchedTierConfig.monthlyJobLimit === "number") {
        limit = matchedTierConfig.monthlyJobLimit;
      }

      if (typeof matchedTierConfig.limitPeriod === "string") {
        limitPeriod = matchedTierConfig.limitPeriod;
      }
    }
  }

  const isLifetime = limitPeriod === "lifetime";
  const periodKey = isLifetime ? "lifetime" : utcMonthKey;
  const periodStart = isLifetime ? new Date(0).toISOString() : utcMonthStart;
  const isUnlimited = limit === Infinity || limit < 0;

  return {
    enabled: true,
    limit,
    periodKey,
    periodStart,
    tierId,
    isUnlimited,
    monthlyLimit: isUnlimited ? Infinity : limit,
  };
}

export interface ExecuteCreateJobCommandParams {
  db: admin.firestore.Firestore;
  identity: CanonicalIdentity;
  rawPayload: Record<string, any>;
  idempotencyKey: string;
  quota?: CreateJobQuotaConfig;
}

export interface ExecuteCreateJobCommandResult {
  jobId: string;
  job: Record<string, any>;
  wasReplayed: boolean;
}

/**
 * Server-authoritative CreateJob Command executor.
 *
 * Runs inside a Firestore transaction:
 * - Checks and commits persistent idempotency record.
 * - Enforces standard-job homeowner capability requirement or derived-job record authorization.
 * - Enforces atomic quota limit against concurrent creation races.
 * - Binds ownership to trusted homeowner / derived parent owner identity.
 * - Writes server-owned ID, job number, initial status, and server timestamps.
 * - Creates sanitized public card projection.
 * - Emits JOB_CREATED domain event post-transaction.
 */
export async function executeCreateJobCommand(
  params: ExecuteCreateJobCommandParams
): Promise<ExecuteCreateJobCommandResult> {
  const { db, identity, rawPayload, idempotencyKey, quota } = params;

  if (!db) {
    throw new BadRequestError("Database service is not initialized.");
  }

  // 1. Mandatory Persistent Idempotency Key Validation
  const normalizedIdempotencyKey = idempotencyKey ? idempotencyKey.trim() : "";
  if (normalizedIdempotencyKey.length < 8 || normalizedIdempotencyKey.length > 200) {
    throw new BadRequestError("A valid idempotency key is required for job creation.");
  }

  // 2. Strict schema validation & protected key rejection
  const validatedInput = validateCreateJobInput(rawPayload);

  // 3. Derived-job / system-job path evaluation & emergency / paid add-on draft-hold detection
  const isDerivedSystemJob = Boolean(validatedInput.isBOMDeliveryJob || validatedInput.isRecurringInstance);
  const isEmergency = validatedInput.urgency === "emergency" || validatedInput.isEmergency === true;
  const isPaidBoostHold = Boolean(
    !isDerivedSystemJob &&
      (validatedInput.holdForBoostPayment === true ||
        Boolean(validatedInput.requestedBoostTier) ||
        validatedInput.metadata?.boostRequested === true)
  );
  const resolvedPendingBoostTier: "emergency_boost" | "instant_match" | null = isPaidBoostHold
    ? validatedInput.requestedBoostTier === "instant_match" ||
      validatedInput.metadata?.requestedBoostTier === "instant_match"
      ? "instant_match"
      : "emergency_boost"
    : null;

  // 4. Standard Job Authorization: Ordinary jobs require 'homeowner' capability
  if (!isDerivedSystemJob) {
    requireCapability(identity, "homeowner");
  }

  // 5. Initial state validation (paid/over-limit emergency posts stay in 'draft' until verified Stripe payment)
  const initialStatus: JobStatus = isPaidBoostHold ? "draft" : "open";
  validateJobTransition("draft", initialStatus);

  // 6. Pre-generate server-authoritative Job document ID (sequential AT-100001+ jobNo allocated atomically inside transaction)
  const jobRef = db.collection("jobs").doc();
  const jobId = jobRef.id;

  // 7. Compute persistent idempotency hash
  const hash = crypto.createHash("sha256").update(`${identity.uid}:${normalizedIdempotencyKey}`).digest("hex");
  const idempotencyRef = db.collection("job_creation_idempotency").doc(hash);

  // 7b. Resolve platform_config/global for Priority Offers early-access window & Regional Launch Postcode Gate
  let globalPlatformConfig: Record<string, any> | null = null;
  try {
    const cfgSnap = await db.collection("platform_config").doc("global").get();
    if (cfgSnap?.exists) {
      globalPlatformConfig = cfgSnap.data() || null;
    }
  } catch {
    globalPlatformConfig = null;
  }

  // 7c. Server-Authoritative Regional Launch Postcode Gate for Job Posting
  assertJobPostcodeAllowed({
    globalConfig: globalPlatformConfig,
    postcode: validatedInput.postcode,
    isAdmin: identity.accountType === "admin",
  });

  // 8. Atomic transaction for Authorization + Idempotency + Quota + Job Write + Public Projection
  let transactionResult: {
    replayed: boolean;
    jobId: string;
    job: Record<string, any>;
  };

  transactionResult = await db.runTransaction(async (transaction) => {
    // A. Check Idempotency Record
    const existingIdempotency = await transaction.get(idempotencyRef);
    if (existingIdempotency.exists) {
      const recorded = existingIdempotency.data();
      if (recorded?.jobId) {
        const recordedJobSnap = await transaction.get(db.collection("jobs").doc(recorded.jobId));
        if (recordedJobSnap.exists) {
          return {
            replayed: true,
            jobId: recorded.jobId,
            job: recordedJobSnap.data() || { id: recorded.jobId, status: initialStatus },
          };
        }
      }
    }

    // B. Derived Job Persisted-Record Authorization
    let targetHomeownerId = identity.uid;

    if (validatedInput.isBOMDeliveryJob) {
      if (!validatedInput.parentJobId) {
        throw new BadRequestError("parentJobId is required for BOM delivery job creation.");
      }
      const parentRef = db.collection("jobs").doc(validatedInput.parentJobId);
      const parentSnap = await transaction.get(parentRef);
      if (!parentSnap.exists) {
        throw new NotFoundError(`Parent job ${validatedInput.parentJobId} not found.`);
      }
      const parentData = parentSnap.data() || {};
      const parentHomeownerId = parentData.homeownerId || parentData.userId;
      const parentTraderId =
        parentData.acceptedTraderId ||
        parentData.acceptedTradespersonId ||
        parentData.tradespersonId ||
        parentData.assignedTraderId;

      const isAuthorized =
        identity.accountType === "admin" ||
        identity.uid === parentHomeownerId ||
        identity.uid === parentTraderId;

      if (!isAuthorized) {
        throw new ForbiddenError("Not authorized to create BOM delivery job for this parent job.");
      }
      targetHomeownerId = parentHomeownerId || identity.uid;
    } else if (validatedInput.isRecurringInstance) {
      if (!validatedInput.recurringScheduleId) {
        throw new BadRequestError("recurringScheduleId is required for recurring job creation.");
      }
      const scheduleRef = db.collection("recurring_schedules").doc(validatedInput.recurringScheduleId);
      const scheduleSnap = await transaction.get(scheduleRef);
      if (!scheduleSnap.exists) {
        throw new NotFoundError(`Recurring schedule ${validatedInput.recurringScheduleId} not found.`);
      }
      const scheduleData = scheduleSnap.data() || {};
      const scheduleHomeownerId = scheduleData.homeownerId || scheduleData.userId;
      const scheduleTraderId = scheduleData.tradespersonId || scheduleData.traderId;

      const isAuthorized =
        identity.accountType === "admin" ||
        identity.uid === scheduleHomeownerId ||
        identity.uid === scheduleTraderId;

      if (!isAuthorized) {
        throw new ForbiddenError("Not authorized to create job instance for this recurring schedule.");
      }
      targetHomeownerId = scheduleHomeownerId || identity.uid;
    }

    // B2. Server-Authoritative Flash Deal Verification & Atomic Slot Claim (reads BEFORE writes!)
    let preparedFlashDeal: PreparedFlashDealClaim | null = null;
    if (validatedInput.claimedDeal && typeof validatedInput.claimedDeal === "object") {
      const requestedDealId = String((validatedInput.claimedDeal as any).id || "").trim();
      if (!requestedDealId) {
        throw new BadRequestError("A valid Flash Deal ID is required when claiming a deal.");
      }
      const requestedTraderId =
        validatedInput.targetTradespersonId ||
        validatedInput.targetTraderId ||
        validatedInput.directTraderId ||
        (validatedInput.claimedDeal as any).traderId ||
        null;
      preparedFlashDeal = await prepareFlashDealClaimInTx({
        tx: transaction,
        db,
        dealId: requestedDealId,
        homeownerUid: targetHomeownerId,
        expectedTraderId: requestedTraderId ? String(requestedTraderId) : null,
      });
    }

    // B3. Resolve Unified Sequential Job Counter + Interlinked Profile Member IDs (reads strictly BEFORE any writes)
    const resolvedTargetTraderId =
      preparedFlashDeal?.traderId ||
      validatedInput.targetTradespersonId ||
      validatedInput.targetTraderId ||
      validatedInput.directTraderId ||
      null;
    if (resolvedTargetTraderId && resolvedTargetTraderId === targetHomeownerId && identity.accountType !== "admin") {
      throw new BadRequestError("You cannot send a direct quote request to yourself.");
    }

    const unifiedJobHandle = await readCounterInTx(transaction, db, UNIFIED_JOB_COUNTER_DOC, 100001);

    let homeownerMemberId: string | null = null;
    try {
      const homeownerSnap: any = await transaction.get(db.collection("users").doc(targetHomeownerId));
      const hExists = homeownerSnap && (typeof homeownerSnap.exists === "function" ? homeownerSnap.exists() : homeownerSnap.exists);
      if (hExists) {
        const hData = (typeof homeownerSnap.data === "function" ? homeownerSnap.data() : homeownerSnap.data) || {};
        homeownerMemberId = resolveRoleContextualMemberId(
          hData,
          hData.role === "business" ? "business" : "homeowner"
        );
      }
    } catch {
      homeownerMemberId = null;
    }

    let targetTraderMemberId: string | null = null;
    if (resolvedTargetTraderId) {
      try {
        const targetSnap: any = await transaction.get(db.collection("users").doc(resolvedTargetTraderId));
        const tExists = targetSnap && (typeof targetSnap.exists === "function" ? targetSnap.exists() : targetSnap.exists);
        if (tExists) {
          const tData = (typeof targetSnap.data === "function" ? targetSnap.data() : targetSnap.data) || {};
          targetTraderMemberId = resolveRoleContextualMemberId(
            tData,
            tData.role === "business" ? "business" : "tradesperson"
          );
        }
      } catch {
        targetTraderMemberId = null;
      }
    }

    // C. Atomic Quota Enforcement (Standard jobs use user_job_quotas; free emergencies use user_emergency_quotas)
    const shouldEnforceQuota = !isEmergency && !isDerivedSystemJob && quota && quota.enabled && !quota.isUnlimited;
    let quotaRef: any = null;
    let currentQuotaCount = 0;
    if (shouldEnforceQuota && quota) {
      quotaRef = db.collection("user_job_quotas").doc(`${identity.uid}_${quota.periodKey}`);
      const quotaSnap: any = await transaction.get(quotaRef);
      if (quotaSnap?.exists) {
        currentQuotaCount = Number(quotaSnap.data()?.count || 0);
      }
      if (currentQuotaCount >= quota.limit) {
        throw new ForbiddenError(
          `Job posting quota exceeded. Current: ${currentQuotaCount}, Limit: ${quota.limit} (${quota.periodKey})`
        );
      }
    }

    // C2. Paid-Only Broadcast Emergency Policy + Strict Profile-Wide 1/Month Overall Cap on Free Direct 1-to-1 Emergencies
    // - Broadcast emergency posts require selecting Emergency Boost or Instant Match (held in 'draft' until Stripe confirms)
    //   whenever `emergencyRequiresPaidUpgrade` is enabled (default true).
    // - Direct 1-to-1 emergency requests to a chosen tradesperson allow at most `directEmergencyMonthlyLimit` (default 1)
    //   free try per UTC calendar month OVERALL per profile across ALL tradespeople, categories, and jobs combined.
    // - Paid add-on drafts NEVER consume a free direct or legacy broadcast emergency slot.
    const isDirectRequest = Boolean(
      resolvedTargetTraderId ||
        validatedInput.isDirectQuote ||
        validatedInput.isDirectJob ||
        validatedInput.visibility === "private" ||
        validatedInput.visibility === "direct"
    );
    const emergencyRequiresPaidUpgrade = resolveEmergencyRequiresPaidUpgrade(globalPlatformConfig);
    const directEmergencyMonthlyLimit = resolveDirectEmergencyMonthlyLimit(globalPlatformConfig);
    const freeEmergencyLimit = resolveFreeMonthlyEmergencyLimit(globalPlatformConfig);
    const emergencyMonthKey = getUtcMonthKey();

    if (
      isEmergency &&
      !isDerivedSystemJob &&
      !isDirectRequest &&
      emergencyRequiresPaidUpgrade &&
      !isPaidBoostHold &&
      identity.accountType !== "admin"
    ) {
      throw new ForbiddenError(
        "Emergency broadcast posting is a premium service. Please select Emergency Boost or Instant Match to publish immediately, or post a free Standard ASAP job.",
        {
          code: "EMERGENCY_PAYMENT_REQUIRED",
          emergencyRequiresPaidUpgrade: true,
          monthKey: emergencyMonthKey,
        }
      );
    }

    const shouldEnforceDirectEmergencyQuota =
      isEmergency &&
      isDirectRequest &&
      !isDerivedSystemJob &&
      !isPaidBoostHold &&
      identity.accountType !== "admin";

    const shouldEnforceLegacyFreeEmergencyQuota =
      isEmergency &&
      !isDirectRequest &&
      !emergencyRequiresPaidUpgrade &&
      !isDerivedSystemJob &&
      !isPaidBoostHold &&
      identity.accountType !== "admin";

    let emergencyQuotaRef: any = null;
    let currentEmergencyUsed = 0;
    let currentDirectEmergencyUsed = 0;

    if (shouldEnforceDirectEmergencyQuota || shouldEnforceLegacyFreeEmergencyQuota) {
      emergencyQuotaRef = db
        .collection(EMERGENCY_QUOTA_COLLECTION)
        .doc(getEmergencyQuotaDocId(identity.uid, emergencyMonthKey));
      const emergencyQuotaSnap: any = await transaction.get(emergencyQuotaRef);
      const eqExists =
        emergencyQuotaSnap &&
        (typeof emergencyQuotaSnap.exists === "function"
          ? emergencyQuotaSnap.exists()
          : Boolean(emergencyQuotaSnap.exists));
      if (eqExists) {
        const eqData =
          (typeof emergencyQuotaSnap.data === "function"
            ? emergencyQuotaSnap.data()
            : emergencyQuotaSnap.data) || {};
        currentEmergencyUsed = Math.max(0, Number(eqData.count || 0));
        currentDirectEmergencyUsed = Math.max(0, Number(eqData.directCount || 0));
      }

      if (shouldEnforceDirectEmergencyQuota && currentDirectEmergencyUsed >= directEmergencyMonthlyLimit) {
        throw new ForbiddenError(
          directEmergencyMonthlyLimit === 0
            ? "Free direct 1-to-1 emergency requests are currently disabled. Send a free Standard ASAP direct request or use the paid Emergency Service."
            : `You have already used your ${directEmergencyMonthlyLimit} free direct emergency request for this month across your account (all tradespeople, categories, and jobs combined). Send a free Standard ASAP direct request instead, or use the paid Emergency Service.`,
          {
            code: "DIRECT_EMERGENCY_QUOTA_EXCEEDED",
            directUsed: currentDirectEmergencyUsed,
            directLimit: directEmergencyMonthlyLimit,
            directRemaining: 0,
            monthKey: emergencyMonthKey,
          }
        );
      }

      if (shouldEnforceLegacyFreeEmergencyQuota && currentEmergencyUsed >= freeEmergencyLimit) {
        throw new ForbiddenError(
          `You have used all ${freeEmergencyLimit} free emergency posts for this month. Select Emergency Boost or Instant Match to post immediately, or switch to a free Standard ASAP job.`,
          {
            code: "EMERGENCY_QUOTA_EXCEEDED",
            used: currentEmergencyUsed,
            limit: freeEmergencyLimit,
            remaining: 0,
            monthKey: emergencyMonthKey,
          }
        );
      }
    }

    // --- WRITE PHASE (all transaction reads completed above) ---
    const nowIso = new Date().toISOString();
    const allocatedJob = allocateUnifiedJobIdFromHandle({
      tx: transaction,
      counterHandle: unifiedJobHandle,
      platform: "anytrader",
      nowIso,
    });

    if (shouldEnforceQuota && quota && quotaRef) {
      transaction.set(
        quotaRef,
        {
          uid: identity.uid,
          periodKey: quota.periodKey,
          periodStart: quota.periodStart,
          count: currentQuotaCount + 1,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    }

    if (shouldEnforceDirectEmergencyQuota && emergencyQuotaRef) {
      transaction.set(
        emergencyQuotaRef,
        {
          uid: identity.uid,
          monthKey: emergencyMonthKey,
          directCount: currentDirectEmergencyUsed + 1,
          directLimitSnapshot: directEmergencyMonthlyLimit,
          lastDirectJobId: jobId,
          lastDirectTraderId: resolvedTargetTraderId || null,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    } else if (shouldEnforceLegacyFreeEmergencyQuota && emergencyQuotaRef) {
      transaction.set(
        emergencyQuotaRef,
        {
          uid: identity.uid,
          monthKey: emergencyMonthKey,
          count: currentEmergencyUsed + 1,
          limitSnapshot: freeEmergencyLimit,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    }

    // D. Persist Idempotency Record Transactionally
    transaction.set(idempotencyRef, {
      idempotencyKey: normalizedIdempotencyKey,
      uid: identity.uid,
      jobId,
      jobNo: allocatedJob.jobNo,
      unifiedJobId: allocatedJob.unifiedJobId,
      createdAt: nowIso,
    });

    // E. Assemble Server-Owned Job Record
    const isDirect = Boolean(
      resolvedTargetTraderId ||
      validatedInput.isDirectQuote ||
      validatedInput.isDirectJob ||
      validatedInput.visibility === "private" ||
      validatedInput.visibility === "direct"
    );
    const computedExclusiveUntil =
      !isDirect && !isEmergency && !isDerivedSystemJob
        ? computeExclusiveUntilIso(globalPlatformConfig)
        : null;
    const {
      holdForBoostPayment: _omitHold,
      requestedBoostTier: _omitReqTier,
      isInstantMatch: _omitClientInstantMatch,
      ...sanitizedClientFields
    } = validatedInput;
    const jobDocData: Record<string, any> = {
      ...sanitizedClientFields,
      id: jobId,
      jobNo: allocatedJob.jobNo,
      unifiedJobId: allocatedJob.unifiedJobId,
      jobSequence: allocatedJob.jobSequence,
      jobPlatform: allocatedJob.jobPlatform,
      homeownerId: targetHomeownerId,
      homeownerMemberId,
      createdByUid: identity.uid,
      status: initialStatus,
      isEmergency,
      // Server-only boost & Instant Match flags (never activated before verified Stripe payment)
      isBoosted: false,
      isEmergencyBoost: false,
      isInstantMatch: false,
      awaitingBoostPayment: isPaidBoostHold,
      pendingBoostTier: resolvedPendingBoostTier,
      emergencyFreeSlotConsumed: Boolean(shouldEnforceLegacyFreeEmergencyQuota),
      emergencyFreeSlotMonthKey: shouldEnforceLegacyFreeEmergencyQuota ? emergencyMonthKey : null,
      directEmergencySlotConsumed: Boolean(shouldEnforceDirectEmergencyQuota),
      directEmergencySlotMonthKey: shouldEnforceDirectEmergencyQuota ? emergencyMonthKey : null,
      freeEmergencySlotCredited: false,
      fifteenMinUpgradeNotifiedAt: null,
      exclusiveUntil: computedExclusiveUntil,
      urgencyLabel: validatedInput.urgencyLabel || (typeof rawPayload?.urgency === "string" ? rawPayload.urgency : validatedInput.urgency),
      preferredDate: validatedInput.preferredDate || validatedInput.jobDate || null,
      jobDate: validatedInput.jobDate || validatedInput.preferredDate || null,
      ...(preparedFlashDeal
        ? {
            claimedDeal: preparedFlashDeal.canonicalClaimedDeal,
            targetTradespersonName:
              validatedInput.targetTradespersonName || preparedFlashDeal.traderName,
          }
        : {
            claimedDeal: null,
          }),
      ...(resolvedTargetTraderId
        ? {
            targetTradespersonId: resolvedTargetTraderId,
            targetTraderId: resolvedTargetTraderId,
            directTraderId: resolvedTargetTraderId,
            targetTraderMemberId,
            invitedTraderIds: [resolvedTargetTraderId],
            isDirectQuote: true,
            isDirectJob: true,
            visibility: validatedInput.visibility || "direct",
          }
        : isDirect
        ? { isDirectJob: true, visibility: validatedInput.visibility || "private" }
        : {}),
      photosCount: Array.isArray(validatedInput.photos) ? validatedInput.photos.length : (validatedInput.photosCount || 0),
      videosCount: Array.isArray(validatedInput.videos) ? validatedInput.videos.length : (validatedInput.videosCount || 0),
      documentsCount: Array.isArray(validatedInput.documents) ? validatedInput.documents.length : (validatedInput.documentsCount || 0),
      quoteCount: 0,
      hasReview: false,
      hasHomeownerReview: false,
      hasTradespersonReview: false,
      createdAt: nowIso,
      updatedAt: nowIso,
      postedDate: nowIso,
    };

    transaction.set(jobRef, jobDocData);

    // Commit atomic Flash Deal slot deduction + daily homeowner claim receipt
    if (preparedFlashDeal) {
      preparedFlashDeal.commitClaim(jobId);
    }

    // F. Create Public Card Projection Atomically for Published Standard/Broadcast Jobs (never for unpaid drafts!)
    if (!isDirectJob(jobDocData) && initialStatus === "open") {
      const publicCardRef = db.collection("public_job_cards").doc(jobId);
      const publicCardData = sanitizeJobToPublicCard(jobId, jobDocData);
      transaction.set(publicCardRef, publicCardData);
    }

    return {
      replayed: false,
      jobId,
      job: jobDocData,
    };
  });

  // 9. Dispatch JOB_CREATED domain event post-commit (if freshly created)
  if (!transactionResult.replayed) {
    try {
      await domainEvents.dispatch(
        "JOB_CREATED",
        transactionResult.jobId,
        identity.uid,
        {
          jobId: transactionResult.jobId,
          homeownerId: transactionResult.job.homeownerId,
          title: transactionResult.job.title,
          category: transactionResult.job.category,
          urgency: transactionResult.job.urgency,
          isEmergency,
          isDerivedSystemJob,
        },
        undefined,
        db
      );
    } catch (eventErr) {
      console.error("[DomainEvents] Failed to dispatch JOB_CREATED event:", eventErr);
    }
  }

  return {
    jobId: transactionResult.jobId,
    job: transactionResult.job,
    wasReplayed: transactionResult.replayed,
  };
}

const JOB_UPDATE_ALLOWED_FIELDS = [
  "title",
  "description",
  "category",
  "subCategory",
  "subcategory",
  "postcode",
  "city",
  "area",
  "address",
  "fullAddress",
  "houseNumber",
  "locationInstructions",
  "urgency",
  "urgencyLabel",
  "budget",
  "estimateMin",
  "estimateMax",
  "preferredDate",
  "jobDate",
  "paymentPreference",
  "quoteScope",
  "estimatedCompletionTime",
  "estimatedCompletionTimeUnit",
  "propertyId",
  "linkedPropertyId",
  "propertyPassportId",
  "assetId",
  "assetName",
  "photos",
  "videos",
  "documents",
  "billOfMaterials",
  "aiEstimatedMaterialsCost",
  "hasPendingBOM",
] as const;

export async function executeUpdateJobCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  rawPayload: Record<string, any>;
  quota?: CreateJobQuotaConfig;
}): Promise<{ jobId: string; job: Record<string, any>; publicCardSynced: boolean }> {
  const { db, identity, jobId, rawPayload, quota } = options;

  if (!db) {
    throw new InternalServerError("Database service unavailable.");
  }
  if (!jobId || typeof jobId !== "string") {
    throw new BadRequestError("Valid jobId is required.");
  }
  if (!identity || !identity.uid) {
    throw new UnauthorizedError("Authentication required.");
  }

  // Strip server-owned keys so edits cannot alter financial/lifecycle state
  const safeUpdate: Record<string, any> = {};
  for (const field of JOB_UPDATE_ALLOWED_FIELDS) {
    if (rawPayload && rawPayload[field] !== undefined) {
      safeUpdate[field] = rawPayload[field];
    }
  }
  if (typeof safeUpdate.urgency === "string") {
    safeUpdate.urgencyLabel = safeUpdate.urgencyLabel || safeUpdate.urgency;
    safeUpdate.urgency = normalizeJobUrgency(safeUpdate.urgency);
  }
  if (typeof safeUpdate.quoteScope === "string") {
    safeUpdate.quoteScope = normalizeQuoteScope(safeUpdate.quoteScope);
  }
  if (typeof safeUpdate.postcode === "string") {
    safeUpdate.postcode = safeUpdate.postcode.trim().toUpperCase();
    let globalPlatformConfig: Record<string, any> | null = null;
    try {
      const cfgSnap = await db.collection("platform_config").doc("global").get();
      if (cfgSnap?.exists) {
        globalPlatformConfig = cfgSnap.data() || null;
      }
    } catch {
      globalPlatformConfig = null;
    }
    assertJobPostcodeAllowed({
      globalConfig: globalPlatformConfig,
      postcode: safeUpdate.postcode,
      isAdmin: identity.accountType === "admin",
    });
  }
  if (typeof safeUpdate.title === "string" && safeUpdate.title.trim().length < 3) {
    throw new BadRequestError("Job title must be at least 3 characters.");
  }
  if (typeof safeUpdate.description === "string" && safeUpdate.description.trim().length < 10) {
    throw new BadRequestError("Job description must be at least 10 characters.");
  }
  if (safeUpdate.billOfMaterials !== undefined) {
    if (!Array.isArray(safeUpdate.billOfMaterials)) {
      throw new BadRequestError("billOfMaterials must be an array.");
    }
    safeUpdate.billOfMaterials = safeUpdate.billOfMaterials.slice(0, 60);
  }
  if (safeUpdate.aiEstimatedMaterialsCost !== undefined) {
    const est = Number(safeUpdate.aiEstimatedMaterialsCost);
    if (!Number.isFinite(est) || est < 0 || est > 1_000_000) {
      throw new BadRequestError("aiEstimatedMaterialsCost must be a non-negative finite number.");
    }
    safeUpdate.aiEstimatedMaterialsCost = Math.round(est * 100) / 100;
  }
  if (safeUpdate.hasPendingBOM !== undefined) {
    safeUpdate.hasPendingBOM = Boolean(safeUpdate.hasPendingBOM);
  }

  const nowIso = new Date().toISOString();

  // Slice 3 + Emergency Allowance Hardening: Safe server-authoritative emergency actions
  const isSwitchDraftToAsap = rawPayload?.switchDraftToStandardAsap === true;
  if (isSwitchDraftToAsap) {
    safeUpdate.status = "open";
    safeUpdate.urgency = "asap";
    safeUpdate.urgencyLabel = "ASAP";
    safeUpdate.isEmergency = false;
    safeUpdate.awaitingBoostPayment = false;
    safeUpdate.pendingBoostTier = null;
    safeUpdate.emergencyBoostExpiresAt = null;
    safeUpdate.postedDate = nowIso;
    safeUpdate.convertedToStandardAt = nowIso;
  } else if (rawPayload?.convertToStandard === true) {
    safeUpdate.urgency = "standard";
    safeUpdate.urgencyLabel = "Standard";
    safeUpdate.isEmergency = false;
    safeUpdate.emergencyBoostExpiresAt = null;
    safeUpdate.convertedToStandardAt = nowIso;
    safeUpdate.expiryAcknowledged = true;
  } else if (rawPayload?.repostAsEmergency === true) {
    let repostGlobalConfig: Record<string, any> | null = null;
    try {
      const cfgSnap = await db.collection("platform_config").doc("global").get();
      if (cfgSnap?.exists) {
        repostGlobalConfig =
          (typeof cfgSnap.data === "function" ? cfgSnap.data() : cfgSnap.data) || null;
      }
    } catch {
      repostGlobalConfig = null;
    }
    const isAdminCaller = identity.accountType === "admin" || (identity as any).isAdmin === true;
    if (!isAdminCaller && resolveEmergencyRequiresPaidUpgrade(repostGlobalConfig)) {
      throw new ForbiddenError(
        "Free emergency reposting is disabled. Please purchase Emergency Boost or Instant Match to re-broadcast this job as an emergency.",
        { code: "EMERGENCY_PAYMENT_REQUIRED" }
      );
    }
    safeUpdate.urgency = "emergency";
    safeUpdate.urgencyLabel = "Emergency";
    safeUpdate.isEmergency = true;
    safeUpdate.emergencyBoostExpiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    safeUpdate.emergencyRepostedAt = nowIso;
    safeUpdate.postedDate = nowIso;
    safeUpdate.fifteenMinUpgradeNotifiedAt = null;
  }

  safeUpdate.updatedAt = nowIso;

  const jobRef = db.collection("jobs").doc(jobId);
  const publicCardRef = db.collection("public_job_cards").doc(jobId);

  const result = await db.runTransaction(async (transaction: any) => {
    const [jobSnap, publicCardSnap] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(publicCardRef),
    ]);
    if (!jobSnap.exists) {
      throw new NotFoundError(`Job '${jobId}' was not found.`);
    }

    const currentJob = jobSnap.data() || {};
    const ownerId = currentJob.homeownerId || currentJob.userId || currentJob.ownerId;
    const isAdmin = identity.accountType === "admin" || (identity as any).isAdmin === true;
    if (identity.uid !== ownerId && !isAdmin) {
      throw new ForbiddenError("Only the job owner or an administrator can edit this job.");
    }

    if (["completed", "cancelled", "disputed"].includes(String(currentJob.status || ""))) {
      throw new ConflictError(`Cannot edit a job in '${currentJob.status}' status.`);
    }

    if (isSwitchDraftToAsap) {
      if (String(currentJob.status || "") !== "draft" || currentJob.awaitingBoostPayment !== true) {
        throw new ConflictError("Only an unpublished emergency draft awaiting payment can be switched to Standard ASAP.");
      }
    }

    if (
      (rawPayload?.convertToStandard === true || rawPayload?.repostAsEmergency === true) &&
      !["open", "quoted", "posted", "quoting", "in_bidding"].includes(String(currentJob.status || "open"))
    ) {
      throw new ConflictError(`Cannot change emergency state while job is in '${currentJob.status}' status.`);
    }

    // Close Convert-to-Standard / Draft-to-Standard-ASAP quota bypass:
    // Converting an emergency job to a standard/ASAP job must respect standard monthly quota when enabled.
    const wasEmergency =
      currentJob.isEmergency === true || String(currentJob.urgency || "").toLowerCase() === "emergency";
    const needsStandardQuotaCharge =
      !isAdmin &&
      (isSwitchDraftToAsap || (rawPayload?.convertToStandard === true && wasEmergency)) &&
      quota &&
      quota.enabled &&
      !quota.isUnlimited;

    let stdQuotaRef: any = null;
    let currentStdCount = 0;
    if (needsStandardQuotaCharge && quota) {
      stdQuotaRef = db.collection("user_job_quotas").doc(`${identity.uid}_${quota.periodKey}`);
      const stdQuotaSnap: any = await transaction.get(stdQuotaRef);
      const qExists =
        stdQuotaSnap &&
        (typeof stdQuotaSnap.exists === "function" ? stdQuotaSnap.exists() : Boolean(stdQuotaSnap.exists));
      if (qExists) {
        const qData =
          (typeof stdQuotaSnap.data === "function" ? stdQuotaSnap.data() : stdQuotaSnap.data) || {};
        currentStdCount = Math.max(0, Number(qData.count || 0));
      }
      if (currentStdCount >= quota.limit) {
        throw new ForbiddenError(
          `Job posting quota exceeded. Current: ${currentStdCount}, Limit: ${quota.limit} (${quota.periodKey})`
        );
      }
    }

    const finalSafeUpdate: Record<string, any> = {
      ...safeUpdate,
      ...(rawPayload?.repostAsEmergency === true
        ? { retryCount: Math.max(0, Number(currentJob.retryCount || 0)) + 1 }
        : {}),
    };

    const mergedJob = {
      ...currentJob,
      ...finalSafeUpdate,
      id: jobId,
    };

    if (needsStandardQuotaCharge && quota && stdQuotaRef) {
      transaction.set(
        stdQuotaRef,
        {
          uid: identity.uid,
          periodKey: quota.periodKey,
          periodStart: quota.periodStart,
          count: currentStdCount + 1,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    }

    transaction.update(jobRef, finalSafeUpdate);

    const isActivePublic =
      ["posted", "quoting", "in_bidding", "open", "quoted"].includes(String(mergedJob.status || "")) &&
      !mergedJob.clientDeleted &&
      !isDirectJob(mergedJob);

    if (isActivePublic) {
      const publicCard = sanitizeJobToPublicCard(jobId, mergedJob);
      transaction.set(publicCardRef, publicCard, { merge: true });
    } else if (publicCardSnap?.exists) {
      transaction.delete(publicCardRef);
    }

    return {
      jobId,
      job: mergedJob,
      publicCardSynced: true,
    };
  });

  return result;
}

/**
 * Server-Authoritative Job Delete / Archive Command (Slice 3)
 * Atomically deletes or soft-archives a job while ALWAYS removing any
 * public_job_cards projection so deleted/archived jobs never remain as ghosts
 * on the public Job Feed.
 */
export async function executeDeleteJobCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  mode?: "delete" | "archive";
}): Promise<{ jobId: string; mode: "delete" | "archive"; deleted: boolean; publicCardRemoved: boolean }> {
  const { db, identity, jobId } = options;
  const mode: "delete" | "archive" = options.mode === "archive" ? "archive" : "delete";

  if (!db) {
    throw new InternalServerError("Database service unavailable.");
  }
  if (!jobId || typeof jobId !== "string") {
    throw new BadRequestError("Valid jobId is required.");
  }
  if (!identity || !identity.uid) {
    throw new UnauthorizedError("Authentication required.");
  }

  const jobRef = db.collection("jobs").doc(jobId);
  const publicCardRef = db.collection("public_job_cards").doc(jobId);
  const arrivalPinRef = db.collection("job_arrival_pins").doc(jobId);
  const nowIso = new Date().toISOString();

  return db.runTransaction(async (transaction: any) => {
    const [jobSnap, publicCardSnap, arrivalPinSnap] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(publicCardRef),
      transaction.get(arrivalPinRef),
    ]);

    if (!jobSnap.exists) {
      throw new NotFoundError(`Job '${jobId}' was not found.`);
    }

    const currentJob = jobSnap.data() || {};
    const ownerId = currentJob.homeownerId || currentJob.userId || currentJob.ownerId || currentJob.customerId;
    const isAdmin =
      identity.accountType === "admin" ||
      (identity as any).isAdmin === true ||
      (identity as any).role === "admin";

    if (identity.uid !== ownerId && !isAdmin) {
      throw new ForbiddenError("Only the job owner or an administrator can delete or archive this job.");
    }

    const status = String(currentJob.status || "open").toLowerCase();
    const paymentStatus = String(currentJob.paymentStatus || "").toLowerCase();
    const isActiveWork = ["accepted", "in_progress", "disputed"].includes(status);
    const hasSettledOrFundedFunds = [
      "funded",
      "escrow_funded",
      "partially_released",
      "paid",
      "released",
      "funds_released",
    ].includes(paymentStatus);

    if (isActiveWork && !isAdmin) {
      throw new ConflictError(
        `Cannot ${mode} an active job in '${status}' status. Cancel or complete the job first.`
      );
    }

    if (mode === "delete" && hasSettledOrFundedFunds && !isAdmin) {
      throw new ConflictError(
        "Jobs with funded or paid escrow cannot be permanently deleted. Archive the job instead."
      );
    }

    let publicCardRemoved = false;
    if (publicCardSnap?.exists) {
      transaction.delete(publicCardRef);
      publicCardRemoved = true;
    }

    if (mode === "delete") {
      transaction.delete(jobRef);
      if (arrivalPinSnap?.exists) {
        transaction.delete(arrivalPinRef);
      }
    } else {
      const isOpenLike = ["open", "quoted", "posted", "quoting", "in_bidding"].includes(status);
      transaction.update(jobRef, {
        clientDeleted: true,
        archivedAt: nowIso,
        updatedAt: nowIso,
        ...(isOpenLike ? { status: "cancelled", cancelledAt: nowIso, cancellationReason: "Archived by homeowner" } : {}),
      });
    }

    return {
      jobId,
      mode,
      deleted: true,
      publicCardRemoved,
    };
  });
}
