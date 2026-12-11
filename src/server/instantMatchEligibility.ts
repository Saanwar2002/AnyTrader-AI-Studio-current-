/**
 * Server-Authoritative Instant Match Trader Eligibility & Deterministic Scoring (AT-MATCH-08)
 *
 * Interlinked with the unified AnyTrader matching core (`src/lib/unifiedJobMatching.ts`):
 * - Hard geographic radius cutoff (prevents out-of-area traders stealing local emergencies)
 * - Strict trade category & regulated certification eligibility
 * - Active, verified, non-frozen, available trader & public projection enforcement
 * - Deterministic proximity + video + rating + behavioral velocity scoring (zero Math.random)
 * - Transactional Accept (off-job arrival PIN) & Decline (updates parent `instant_matches` so worker advances immediately!)
 */

import crypto from "crypto";
import {
  computeBehavioralAndFairnessScore,
  evaluateCategoryAlignment,
  evaluateCertificationEligibility,
  evaluateGeographicFit,
  extractTraderRating,
  extractTraderTags,
  isTraderVideoVerified,
  normalizeTradeToken,
  parseTimestampToMs,
  safeTokenContains,
} from "../lib/unifiedJobMatching.ts";
import { getCategoryMetadata } from "../lib/fuzzyMatch.ts";
import { isTradeProviderAccount } from "../lib/accountRoles.ts";
import { BadRequestError, ForbiddenError, NotFoundError } from "./httpErrors.ts";

export interface InstantMatchJobContext {
  jobCategory?: string | null;
  category?: string | null;
  jobSubCategory?: string | null;
  subCategory?: string | null;
  jobText?: string;
  jobPostcode?: string;
  postcode?: string;
  jobLat?: number | null;
  jobLng?: number | null;
  lat?: number | null;
  lng?: number | null;
  requiredCertifications?: string[];
  triedTraderIds?: string[];
  homeownerId?: string | null;
}

export interface InstantMatchScoreResult {
  eligible: boolean;
  score: number;
  scheduleSignalApplied: boolean;
  distanceMiles?: number | null;
  rejectionReason?: string;
}

function isDateExpired(value: unknown, nowMs: number): boolean {
  if (!value) return false;
  const parsed = parseTimestampToMs(value);
  return parsed !== null && parsed < nowMs;
}

/**
 * Resolves live Admin Instant Match dispatch limits from `platform_config/global`
 * (`imMaxAttempts`, `imAttemptIntervalSeconds`) with safe production clamps.
 */
export function resolveInstantMatchDispatchLimits(config?: Record<string, any> | null): {
  maxAttempts: number;
  attemptIntervalSeconds: number;
} {
  const rawMax = Number(config?.imMaxAttempts);
  const rawInterval = Number(config?.imAttemptIntervalSeconds);
  const maxAttempts = Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(50, Math.floor(rawMax)) : 10;
  const attemptIntervalSeconds =
    Number.isFinite(rawInterval) && rawInterval >= 15 ? Math.min(300, Math.floor(rawInterval)) : 60;
  return { maxAttempts, attemptIntervalSeconds };
}

export function evaluateInstantMatchCandidate(
  traderId: string,
  userData: Record<string, any>,
  publicProfileData: Record<string, any> | null,
  config: Record<string, any>,
  jobContext: InstantMatchJobContext,
  options?: { requirePublicProjection?: boolean }
): InstantMatchScoreResult {
  const tried = jobContext.triedTraderIds || [];
  if (tried.includes(traderId)) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "already_tried" };
  }

  if (jobContext.homeownerId && jobContext.homeownerId === traderId) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "self_job_owner" };
  }

  if (!userData || typeof userData !== "object") {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "missing_user_record" };
  }

  const accountStatus = String(userData.status || "").trim().toLowerCase();
  if (
    userData.isDisabled === true ||
    userData.isSuspended === true ||
    userData.disabled === true ||
    userData.isBanned === true ||
    userData.banned === true ||
    userData.deleted === true ||
    ["suspended", "frozen", "banned", "deleted", "disabled"].includes(accountStatus)
  ) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "account_inactive_or_suspended" };
  }

  // Must be verified and not expired/revoked
  const verificationStatus = String(userData.verificationStatus || "").trim().toLowerCase();
  if (["rejected", "revoked", "expired", "suspended", "unverified"].includes(verificationStatus)) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "verification_ineligible" };
  }
  if (userData.isVerified === false || (config?.imRequireVerified && !userData.isVerified)) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "not_verified" };
  }

  const nowMs = Date.now();
  if (
    isDateExpired(userData.verificationExpiresAt, nowMs) ||
    isDateExpired(userData.insuranceExpiry, nowMs) ||
    isDateExpired(userData.credentialsExpiresAt, nowMs)
  ) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "expired_credentials" };
  }

  // Exclude non-trade property businesses
  if (
    String(userData.role || "").trim().toLowerCase() === "business" &&
    String(userData.businessLayer || "").trim().toLowerCase() === "properties"
  ) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "property_business_account" };
  }

  // Availability checks
  if (
    userData.acceptingNewWork === false ||
    userData.isAcceptingRequests === false ||
    userData.isAvailableForInstantMatch === false ||
    String(userData.availabilityStatus || "").toLowerCase() === "unavailable"
  ) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "trader_unavailable" };
  }

  if (publicProfileData) {
    if (
      publicProfileData.isSuspended === true ||
      publicProfileData.isDisabled === true ||
      publicProfileData.acceptingNewWork === false ||
      publicProfileData.isAcceptingRequests === false ||
      publicProfileData.isAvailableForInstantMatch === false
    ) {
      return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "public_projection_ineligible" };
    }
  } else if (options?.requirePublicProjection) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "public_projection_retracted" };
  }

  if (config?.imRequireOptIn === true && userData.isAvailableForInstantMatch !== true) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "instant_match_opt_in_required" };
  }

  if (config?.imRequireEmergencyToggle && !userData.isAvailableForEmergency) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "emergency_toggle_off" };
  }

  const resolvedJobCategory = jobContext.jobCategory ?? jobContext.category ?? null;
  const resolvedJobSubCategory = jobContext.jobSubCategory ?? jobContext.subCategory ?? null;
  const resolvedJobPostcode = jobContext.jobPostcode ?? jobContext.postcode ?? "";
  const resolvedJobLat = jobContext.jobLat ?? jobContext.lat ?? null;
  const resolvedJobLng = jobContext.jobLng ?? jobContext.lng ?? null;

  const syntheticJob = {
    category: resolvedJobCategory || "",
    subCategory: resolvedJobSubCategory || "",
    title: jobContext.jobText || "",
    description: "",
    postcode: resolvedJobPostcode,
    lat: resolvedJobLat,
    lng: resolvedJobLng,
    requiredCertifications: jobContext.requiredCertifications,
  };

  const mergedTrader = {
    ...(publicProfileData || {}),
    ...userData,
    postcode: userData.postcode || publicProfileData?.postcode || "",
  };

  // Strict category enforcement (default ON when job category is known, unless explicitly disabled)
  const categoryMeta = getCategoryMetadata(resolvedJobCategory || "");
  const categoryAlignment = evaluateCategoryAlignment(mergedTrader, syntheticJob, {
    mode: "strict",
    categorySynonyms: categoryMeta?.synonyms || [],
    categoryRelatedTerms: categoryMeta?.related_terms || [],
  });
  const targetCatNorm = String(resolvedJobCategory || "").trim().toLowerCase();
  const isSpecificCategory = Boolean(targetCatNorm && targetCatNorm !== "general" && targetCatNorm !== "all");
  if (isSpecificCategory && config?.imRequireCategoryMatch !== false && !categoryAlignment.matched) {
    return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "category_mismatch" };
  }

  // Regulated certification hard gate
  const certEligibility = evaluateCertificationEligibility(mergedTrader, syntheticJob);
  if (!certEligibility.eligible) {
    return {
      eligible: false,
      score: 0,
      scheduleSignalApplied: false,
      rejectionReason: certEligibility.reason || "certification_ineligible",
    };
  }

  if (config?.imRequireTagMatch && jobContext.jobText) {
    const tags = extractTraderTags(mergedTrader);
    const normJobText = normalizeTradeToken(jobContext.jobText);
    const hasMatch = tags.some((tag) => {
      const normTag = normalizeTradeToken(tag);
      return normTag.length >= 3 && safeTokenContains(normJobText, normTag);
    });
    if (!hasMatch && tags.length > 0) {
      return { eligible: false, score: 0, scheduleSignalApplied: false, rejectionReason: "tag_mismatch" };
    }
  }

  // HARD GEOGRAPHIC RADIUS CUTOFF (prevents out-of-area traders stealing local emergency Instant Matches)
  const geoFit = evaluateGeographicFit(mergedTrader, syntheticJob, {
    overrideRadiusMiles:
      typeof config?.imMaxRadiusMiles === "number" && config.imMaxRadiusMiles > 0
        ? config.imMaxRadiusMiles
        : null,
  });
  if (!geoFit.withinRadius) {
    return {
      eligible: false,
      score: 0,
      scheduleSignalApplied: false,
      distanceMiles: geoFit.distanceMiles,
      rejectionReason:
        geoFit.matchType === "out_of_radius" ? "out_of_radius" : "location_unlocatable",
    };
  }

  // Deterministic, authoritative scoring (zero Math.random)
  let score = 0;

  if (userData.isAvailableForEmergency) score += 50;
  if (userData.isVerified) score += 20;
  if (categoryAlignment.matched || !isSpecificCategory) score += 30;

  if (jobContext.jobText) {
    const scoringTags = extractTraderTags(mergedTrader);
    if (scoringTags.length > 0) {
      const normJobText = normalizeTradeToken(jobContext.jobText);
      const matchedTags = scoringTags.filter((tag) => {
        const normTag = normalizeTradeToken(tag);
        return normTag.length >= 3 && safeTokenContains(normJobText, normTag);
      }).length;
      score += Math.min(25, matchedTags * 5);
    }
  }

  if (isTraderVideoVerified(mergedTrader)) {
    score += 25;
  }

  // Geodesic proximity tier bonus (rewards truly closest local pros)
  if (geoFit.distanceMiles !== null) {
    if (geoFit.distanceMiles <= 3) score += 45;
    else if (geoFit.distanceMiles <= 8) score += 30;
    else if (geoFit.distanceMiles <= 15) score += 18;
    else score += 8;
  } else if (geoFit.matchType === "service_area") {
    score += 20;
  }

  const rating = extractTraderRating(mergedTrader);
  if (rating > 0) {
    score += Math.min(15, Math.round(rating * 3));
  }

  const completedJobs = Number(
    userData.totalJobsDone ?? userData.completedJobs ?? publicProfileData?.totalJobsDone ?? publicProfileData?.completedJobs ?? 0
  );
  if (Number.isFinite(completedJobs) && completedJobs > 0) {
    score += Math.min(10, Math.floor(completedJobs / 5));
  }

  const scheduleActive = Boolean(
    userData.isAvailableForInstantMatch === true ||
      userData.isAvailableForEmergency === true ||
      userData.calendarSyncEnabled === true ||
      userData.availabilityStatus === "immediate"
  );
  if (scheduleActive) {
    score += 10;
  }

  const normalizedTier = String(
    userData.tier || userData.tierId || userData.subscriptionTier || ""
  )
    .trim()
    .toLowerCase();
  const premiumTiers = new Set([
    "pro",
    "gold",
    "platinum",
    "enterprise",
    "business_pro",
    "silver professional",
    "gold elite",
    "platinum enterprise",
  ]);
  if (normalizedTier && premiumTiers.has(normalizedTier)) {
    score += 15;
  }

  // Real behavioral velocity & capacity balance (bounded -12..+18), honoring Admin Fairness Engine config
  const behavioral = computeBehavioralAndFairnessScore(mergedTrader, config);
  score += Math.max(-12, Math.min(18, behavioral.bonusPoints));

  return {
    eligible: true,
    score: Math.max(0, Math.round(score)),
    scheduleSignalApplied: scheduleActive,
    distanceMiles: geoFit.distanceMiles,
  };
}

export async function respondToInstantMatchAttempt(options: {
  db: any;
  uid: string;
  attemptId: string;
  action: "accept" | "decline";
}): Promise<{ status: "accepted" | "declined"; jobId?: string; instantMatchId: string; attemptNumber?: number }> {
  const { db, uid, attemptId, action } = options;
  if (!db) throw new Error("Database not initialized");
  if (!uid || !attemptId) throw new Error("Missing trader identity or attemptId");

  const attemptRef = db.collection("instant_match_attempts").doc(attemptId);
  const userRef = db.collection("users").doc(uid);

  const txResult = await db.runTransaction(async (tx: any) => {
    const [attemptSnap, userSnap] = await Promise.all([tx.get(attemptRef), tx.get(userRef)]);
    if (!attemptSnap.exists) {
      const err: any = new Error("Instant match attempt not found.");
      err.statusCode = 404;
      throw err;
    }
    const attempt = attemptSnap.data() || {};
    if (attempt.traderId !== uid) {
      const err: any = new Error("Forbidden: this instant match offer was assigned to another trader.");
      err.statusCode = 403;
      throw err;
    }
    if (attempt.status !== "pending" && attempt.status !== "notified") {
      const err: any = new Error(`Instant match attempt is already '${attempt.status}'.`);
      err.statusCode = 409;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const matchId = String(attempt.instantMatchId || "");
    const matchRef = matchId ? db.collection("instant_matches").doc(matchId) : null;

    if (action === "decline") {
      const matchSnap = matchRef ? await tx.get(matchRef) : null;
      tx.update(attemptRef, { status: "declined", respondedAt: nowIso });
      // Wake up instant_matches listener immediately so Candidate #2 is offered without stalling!
      if (matchSnap && matchSnap.exists) {
        const matchData = matchSnap.data() || {};
        if (matchData.status === "searching") {
          tx.update(matchRef, {
            lastDeclinedAttemptNumber: Number(attempt.attemptNumber || matchData.currentAttempt || 1),
            lastDeclinedTraderId: uid,
            lastDeclinedAt: nowIso,
            updatedAt: nowIso,
          });
        }
      }
      return {
        status: "declined" as const,
        instantMatchId: matchId,
        attemptNumber: Number(attempt.attemptNumber || 1),
      };
    }

    if (attempt.expiresAt && Date.parse(String(attempt.expiresAt)) < Date.now()) {
      const err: any = new Error("Instant match attempt has expired.");
      err.statusCode = 409;
      throw err;
    }

    const userData = userSnap.exists ? userSnap.data() || {} : {};
    const status = String(userData.status || "").toLowerCase();
    if (
      userData.isDisabled === true ||
      userData.isSuspended === true ||
      userData.isBanned === true ||
      userData.deleted === true ||
      ["suspended", "frozen", "banned", "deleted", "disabled"].includes(status) ||
      userData.isVerified === false
    ) {
      const err: any = new Error("Your tradesperson account must be active and verified to accept Instant Match offers.");
      err.statusCode = 403;
      throw err;
    }

    if (!matchRef) {
      const err: any = new Error("Instant match session no longer exists.");
      err.statusCode = 404;
      throw err;
    }
    const matchSnap = await tx.get(matchRef);
    if (!matchSnap.exists) {
      const err: any = new Error("Instant match session no longer exists.");
      err.statusCode = 404;
      throw err;
    }
    const matchData = matchSnap.data() || {};
    if (matchData.status !== "searching") {
      const err: any = new Error(`Instant match session is already '${matchData.status}'.`);
      err.statusCode = 409;
      throw err;
    }

    const jobId = String(matchData.jobId || "");
    const jobRef = jobId ? db.collection("jobs").doc(jobId) : null;
    const jobSnap = jobRef ? await tx.get(jobRef) : null;
    const jobData = jobSnap && jobSnap.exists ? jobSnap.data() || {} : null;

    if (jobData) {
      const ownerId = jobData.homeownerId || jobData.userId || jobData.ownerId || null;
      if (ownerId && ownerId === uid) {
        const err: any = new Error("You cannot accept your own Instant Match job.");
        err.statusCode = 403;
        throw err;
      }
      if (["accepted", "in_progress", "completed", "cancelled", "disputed"].includes(String(jobData.status || ""))) {
        const err: any = new Error(`Job is already '${jobData.status}' and can no longer be accepted.`);
        err.statusCode = 409;
        throw err;
      }
    }

    const traderName = userData.businessName || userData.fullName || userData.name || "Verified Tradesperson";
    const rawPricing = userData.instantMatchPricing || userData.instantMatchSettings || null;
    const agreedPricing =
      rawPricing && (Number.isFinite(Number(rawPricing.callOutFee)) || Number.isFinite(Number(rawPricing.hourlyRate)))
        ? {
            callOutFee: Number.isFinite(Number(rawPricing.callOutFee)) ? Math.max(0, Math.round(Number(rawPricing.callOutFee) * 100) / 100) : 0,
            hourlyRate: Number.isFinite(Number(rawPricing.hourlyRate)) ? Math.max(0, Math.round(Number(rawPricing.hourlyRate) * 100) / 100) : 0,
            terms: typeof rawPricing.terms === "string" ? rawPricing.terms.trim().slice(0, 500) : "",
          }
        : null;

    tx.update(attemptRef, {
      status: "accepted",
      respondedAt: nowIso,
    });

    tx.update(matchRef, {
      status: "matched",
      matchedTraderId: uid,
      matchedTraderName: traderName,
      ...(agreedPricing ? { matchedTraderPricing: agreedPricing } : {}),
      matchedAt: nowIso,
      updatedAt: nowIso,
    });

    let homeownerId: string | null = null;
    if (jobRef && jobData) {
      homeownerId = jobData.homeownerId || jobData.userId || jobData.ownerId || null;
      const pinRef = db.collection("job_arrival_pins").doc(jobId);
      const arrivalPin = String(crypto.randomInt(1000, 10000));

      tx.update(jobRef, {
        status: "accepted",
        acceptedTradespersonId: uid,
        acceptedTraderId: uid,
        acceptedTradespersonName: traderName,
        matchedViaInstantMatch: true,
        isInstantMatchAccepted: true,
        instantMatchStatus: "matched",
        instantMatchId: matchRef.id,
        ...(agreedPricing ? { instantMatchPricing: agreedPricing } : {}),
        hasVerificationPin: true,
        updatedAt: nowIso,
      });

      tx.set(pinRef, {
        jobId,
        homeownerId: homeownerId || "",
        acceptedTradespersonId: uid,
        verificationPin: arrivalPin,
        createdAt: nowIso,
        verifiedAt: null,
        verifiedByUid: null,
      });

      const publicCardRef = db.collection("public_job_cards").doc(jobId);
      tx.delete(publicCardRef);
    }

    return {
      status: "accepted" as const,
      jobId: jobId || undefined,
      instantMatchId: matchRef.id,
      homeownerId,
      traderName,
      jobTitle: jobData?.title || "Emergency Job",
      agreedPricing,
    };
  });

  if (txResult.status === "accepted" && txResult.homeownerId && txResult.jobId) {
    try {
      const notifRef = db.collection("notifications").doc();
      const rateSnippet = txResult.agreedPricing
        ? ` (Call-out: £${txResult.agreedPricing.callOutFee}, Hourly: £${txResult.agreedPricing.hourlyRate}/hr)`
        : "";
      await notifRef.set({
        userId: txResult.homeownerId,
        type: "instant_match_accepted",
        title: "Instant Match Confirmed!",
        message: `${txResult.traderName} has accepted your Instant Match request for "${txResult.jobTitle}"${rateSnippet}.`,
        jobId: txResult.jobId,
        link: `/job/${txResult.jobId}`,
        actionPath: `/job/${txResult.jobId}`,
        read: false,
        isRead: false,
        createdAt: new Date().toISOString(),
      });
    } catch {
      // Non-blocking notification failure
    }
  }

  return {
    status: txResult.status,
    jobId: txResult.jobId,
    instantMatchId: txResult.instantMatchId,
    attemptNumber: (txResult as any).attemptNumber,
  };
}

export const MAX_INSTANT_MATCH_FEE_GBP = 500;

export async function updateInstantMatchSettingsCommand({
  db,
  authUid,
  payload,
}: {
  db: any;
  authUid: string;
  payload: Record<string, any>;
}) {
  if (!db) throw new BadRequestError("Database service unavailable.");
  if (!authUid) throw new ForbiddenError("Authentication required.");

  const userRef = db.collection("users").doc(authUid);
  const publicProfileRef = db.collection("public_profiles").doc(authUid);

  const result = await db.runTransaction(async (tx: any) => {
    const [userSnap, publicSnap] = await Promise.all([tx.get(userRef), tx.get(publicProfileRef)]);
    if (!userSnap.exists) {
      throw new NotFoundError("User account not found.");
    }
    const userData = userSnap.data() || {};
    if (!isTradeProviderAccount(userData)) {
      throw new ForbiddenError("Only active tradesperson accounts can configure Instant Match.");
    }
    const accountStatus = String(userData.status || "").trim().toLowerCase();
    if (
      userData.isDisabled === true ||
      userData.isSuspended === true ||
      userData.isBanned === true ||
      ["suspended", "frozen", "banned", "deleted", "disabled"].includes(accountStatus)
    ) {
      throw new ForbiddenError("Your account must be active to configure Instant Match.");
    }

    const enabled =
      typeof payload?.enabled === "boolean"
        ? payload.enabled
        : typeof payload?.isAvailableForInstantMatch === "boolean"
        ? payload.isAvailableForInstantMatch
        : Boolean(userData.isAvailableForInstantMatch);

    const existingPricing = userData.instantMatchPricing || userData.instantMatchSettings || {};
    const hasPricingInput =
      payload?.callOutFee !== undefined ||
      payload?.hourlyRate !== undefined ||
      payload?.terms !== undefined;

    let callOutFee = existingPricing.callOutFee !== undefined ? Number(existingPricing.callOutFee) : NaN;
    let hourlyRate = existingPricing.hourlyRate !== undefined ? Number(existingPricing.hourlyRate) : NaN;
    let terms = typeof existingPricing.terms === "string" ? existingPricing.terms : "";

    if (payload?.callOutFee !== undefined && payload?.callOutFee !== "") {
      callOutFee = Number(payload.callOutFee);
    }
    if (payload?.hourlyRate !== undefined && payload?.hourlyRate !== "") {
      hourlyRate = Number(payload.hourlyRate);
    }
    if (payload?.terms !== undefined) {
      terms = String(payload.terms || "").trim().slice(0, 500);
    }

    if (enabled || hasPricingInput) {
      if (!Number.isFinite(callOutFee) || callOutFee < 0 || callOutFee > MAX_INSTANT_MATCH_FEE_GBP) {
        throw new BadRequestError(`Call-out fee must be between £0 and £${MAX_INSTANT_MATCH_FEE_GBP}.`);
      }
      if (!Number.isFinite(hourlyRate) || hourlyRate <= 0 || hourlyRate > MAX_INSTANT_MATCH_FEE_GBP) {
        throw new BadRequestError(`Hourly rate must be greater than £0 and up to £${MAX_INSTANT_MATCH_FEE_GBP}.`);
      }
    }

    const normalizedPricing =
      Number.isFinite(callOutFee) && Number.isFinite(hourlyRate) && hourlyRate > 0
        ? {
            callOutFee: Math.round(callOutFee * 100) / 100,
            hourlyRate: Math.round(hourlyRate * 100) / 100,
            terms,
          }
        : null;

    if (enabled && !normalizedPricing) {
      throw new BadRequestError("Please set your emergency call-out fee and hourly rate before enabling Instant Match.");
    }

    const nowIso = new Date().toISOString();
    const userUpdates: Record<string, any> = {
      isAvailableForInstantMatch: enabled,
      updatedAt: nowIso,
    };
    if (normalizedPricing) {
      userUpdates.instantMatchPricing = normalizedPricing;
      userUpdates.instantMatchSettings = normalizedPricing;
      userUpdates.emergencyCallOutFee = normalizedPricing.callOutFee;
      userUpdates.emergencyHourlyRate = normalizedPricing.hourlyRate;
      userUpdates.emergencyTerms = normalizedPricing.terms;
    }

    tx.update(userRef, userUpdates);
    if (publicSnap.exists) {
      tx.set(
        publicProfileRef,
        {
          isAvailableForInstantMatch: enabled,
          ...(normalizedPricing ? { instantMatchPricing: normalizedPricing } : {}),
          updatedAt: nowIso,
        },
        { merge: true }
      );
    }

    return {
      isAvailableForInstantMatch: enabled,
      instantMatchPricing: normalizedPricing,
    };
  });

  return {
    success: true,
    ...result,
  };
}
