/**
 * Server-Authoritative Lead Distribution Matcher & Wave Engine (AT-LEAD-01)
 *
 * Powered by the unified AnyTrader matching core (`src/lib/unifiedJobMatching.ts`):
 * - Strict trade category & regulated certification eligibility (never bypassed on emergencies)
 * - Geodesic Haversine + 121-area UK postcode centroid radius matching
 * - Ranked candidate selection (eliminates arbitrary Firestore doc-ID FIFO starvation)
 * - Priority Offers (`exclusiveUntil`) Wave 1 early-access enforcement
 * - Quiet Hours suppression for push/SMS + Emergency opt-in gating for SMS
 * - Dynamic Wave 2 radius expansion (+10 mi) for low-quote jobs
 */

import admin from "firebase-admin";
import {
  evaluateCategoryAlignment,
  evaluateCertificationEligibility,
  evaluateGeographicFit,
  hasExclusiveLeadAccess,
  isTraderInQuietHours,
  isWithinExclusiveWindow,
  parseTimestampToMs,
  scoreTraderForJob,
  extractJobPostcode,
  extractJobSubCategory,
  extractJobDate,
  type FairnessEngineConfig,
} from "../lib/unifiedJobMatching.ts";
import { isOpenJobStatus } from "../lib/marketplaceContracts.ts";
import { getCategoryMetadata } from "../lib/fuzzyMatch.ts";
import { resolveEmergencyRequiresPaidUpgrade } from "../lib/emergencyAllowance.ts";
import {
  resolveEmergencyBoostExtraRadiusMiles,
  resolveEmergencyBoostMaxRecipients,
} from "../lib/paidAddonPricing.ts";
import { evaluateInstantMatchCandidate } from "./instantMatchEligibility.ts";

export interface LeadCandidateRecord {
  id: string;
  data: Record<string, any>;
}

export interface LeadJobCriteria {
  jobId: string;
  ownerId?: string;
  callerUid?: string;
  category: string;
  subCategory?: string;
  subcategory?: string;
  title?: string;
  description?: string;
  postcode: string;
  postcodeArea?: string;
  city?: string;
  area?: string;
  lat?: number | null;
  lng?: number | null;
  isEmergency?: boolean;
  isPaidBoost?: boolean;
  urgency?: string;
  exclusiveUntil?: any;
  exclusiveGatingEnabled?: boolean;
  preferredDate?: string | null;
  jobDate?: string | null;
  requiredCertifications?: string[];
  extraRadiusMiles?: number;
  excludeTraderIds?: string[];
  nowMs?: number;
  fairnessConfig?: FairnessEngineConfig;
}

export interface LeadMatchEvaluation {
  eligible: boolean;
  reason?: string;
  distanceMiles?: number | null;
  score?: number;
  isExclusivePriority?: boolean;
  delayedVisibleAtMs?: number | null;
  inQuietHours?: boolean;
  allowImmediatePush?: boolean;
  allowEmergencySms?: boolean;
}

export interface RankedLeadRecipient<T extends LeadCandidateRecord = LeadCandidateRecord> {
  id: string;
  data: Record<string, any>;
  distanceMiles?: number | null;
  score: number;
  isExclusivePriority: boolean;
  delayedVisibleAtMs: number | null;
  inQuietHours: boolean;
  allowImmediatePush: boolean;
  allowEmergencySms: boolean;
  original?: T;
}

export function traderMatchesLeadCategory(
  trader: Record<string, any>,
  rawCategory: string,
  jobContext?: Partial<LeadJobCriteria>
): boolean {
  const jobCat = String(rawCategory || "").trim().toLowerCase();
  if (!jobCat) return false;
  if (jobCat === "all" || jobCat === "general") {
    const collected = [
      trader?.primaryTrade,
      trader?.trade,
      trader?.category,
      ...(Array.isArray(trader?.trades) ? trader.trades : []),
      ...(Array.isArray(trader?.categories) ? trader.categories : []),
      ...(Array.isArray(trader?.verifiedCategories) ? trader.verifiedCategories : []),
    ].filter((v) => typeof v === "string" && v.trim().length > 0);
    return collected.length > 0;
  }

  const categoryMeta = getCategoryMetadata(rawCategory);
  const alignment = evaluateCategoryAlignment(
    trader,
    {
      category: rawCategory,
      subCategory: jobContext?.subCategory || jobContext?.subcategory,
      title: jobContext?.title,
      description: jobContext?.description,
    },
    {
      mode: "strict",
      categorySynonyms: categoryMeta?.synonyms || [],
      categoryRelatedTerms: categoryMeta?.related_terms || [],
    }
  );
  return alignment.matched;
}

export function traderMatchesLeadGeography(
  trader: Record<string, any>,
  job: LeadJobCriteria
): { matched: boolean; distanceMiles: number | null; reason?: string } {
  const geo = evaluateGeographicFit(trader, job, {
    extraRadiusMiles: job.extraRadiusMiles || 0,
  });

  if (geo.withinRadius) {
    return {
      matched: true,
      distanceMiles: geo.distanceMiles,
    };
  }

  return {
    matched: false,
    distanceMiles: geo.distanceMiles,
    reason:
      geo.matchType === "out_of_radius" && geo.distanceMiles !== null
        ? `distance_${Math.round(geo.distanceMiles)}mi_exceeds_${geo.radiusMiles}mi`
        : "missing_or_mismatched_location",
  };
}

export function isActiveProvisionalTrader(trader: Record<string, any>, nowMs: number = Date.now()): boolean {
  const verificationStatus = String(trader.verificationStatus || "").trim().toLowerCase();
  if (trader.requiresAdminVerification === true || trader.duplicatePhoneFingerprintDetected === true) {
    return false;
  }

  const docs = Array.isArray(trader.verificationDocs) ? trader.verificationDocs : [];
  const hasUploadedAnyDoc = docs.some(
    (d: any) => d && typeof d.fileUrl === "string" && d.fileUrl.trim().length > 0 && d.status !== "rejected"
  );

  // Non-regulated trader who has already uploaded verification docs awaiting admin review
  if (hasUploadedAnyDoc && (verificationStatus === "provisional" || verificationStatus === "pending")) {
    return true;
  }

  if (verificationStatus !== "provisional") return false;
  const maxQuotesRaw = Number(trader.provisionalMaxQuotes ?? 5);
  const maxQuotes = Number.isFinite(maxQuotesRaw) && maxQuotesRaw >= 0 ? Math.floor(maxQuotesRaw) : 5;
  const quotesUsed = Number(trader.provisionalQuotesUsed ?? 0);
  if (Number.isFinite(quotesUsed) && quotesUsed >= maxQuotes) return false;
  const expiresRaw = trader.documentGraceDeadlineAt ?? trader.documentGracePeriodExpiresAt;
  if (expiresRaw) {
    const parsed = parseTimestampToMs(expiresRaw);
    if (parsed !== null && parsed < nowMs) return false;
  }
  return true;
}

export function evaluateLeadRecipient(
  candidateId: string,
  trader: Record<string, any>,
  job: LeadJobCriteria
): LeadMatchEvaluation {
  if (!trader || typeof trader !== "object") {
    return { eligible: false, reason: "missing_trader" };
  }

  if (Array.isArray(job.excludeTraderIds) && job.excludeTraderIds.includes(candidateId)) {
    return { eligible: false, reason: "already_notified" };
  }

  if (candidateId === job.callerUid || candidateId === job.ownerId || (trader.uid && trader.uid === job.ownerId)) {
    return { eligible: false, reason: "self_owner" };
  }

  // Exclude non-trade B2B property portfolio accounts from receiving trade leads
  const role = String(trader.role || "").trim().toLowerCase();
  if (role === "business" && String(trader.businessLayer || "").trim().toLowerCase() === "properties") {
    return { eligible: false, reason: "property_business_account" };
  }

  const status = String(trader.status || "").trim().toLowerCase();
  if (
    trader.isDisabled === true ||
    trader.disabled === true ||
    trader.isSuspended === true ||
    trader.isBanned === true ||
    trader.banned === true ||
    trader.deleted === true ||
    trader.acceptingNewWork === false ||
    trader.isAcceptingRequests === false ||
    ["suspended", "frozen", "banned", "deleted", "disabled"].includes(status)
  ) {
    return { eligible: false, reason: "inactive_or_suspended" };
  }

  const nowMs = job.nowMs ?? Date.now();
  const verificationStatus = String(trader.verificationStatus || "").trim().toLowerCase();
  const provisionalActive = isActiveProvisionalTrader(trader, nowMs);
  if (
    !provisionalActive &&
    (trader.isVerified === false ||
      [
        "provisional",
        "rejected",
        "revoked",
        "expired",
        "suspended",
        "unverified",
        "pending",
        "pending_review",
      ].includes(verificationStatus))
  ) {
    return {
      eligible: false,
      reason: verificationStatus === "provisional" ? "provisional_expired_or_capped" : "unverified",
    };
  }

  // Strict category enforcement (never bypassed by isEmergency)
  if (!traderMatchesLeadCategory(trader, job.category, job)) {
    return { eligible: false, reason: "category_mismatch" };
  }

  // Regulated certification hard gate (blocks provisional/unverified accounts on regulated trades)
  const certCheck = evaluateCertificationEligibility(trader, job);
  if (!certCheck.eligible) {
    return { eligible: false, reason: certCheck.reason || "certification_ineligible" };
  }

  // Strict geographic proximity enforcement (never bypassed by isEmergency; supports UK postcode centroids)
  const geo = traderMatchesLeadGeography(trader, job);
  if (!geo.matched) {
    return { eligible: false, reason: geo.reason || "geo_mismatch" };
  }

  // Priority Offers (`exclusiveUntil`) early-access window (honors admin paywall/addon toggle)
  const inExclusiveWindow =
    job.exclusiveGatingEnabled !== false && isWithinExclusiveWindow(job, nowMs);
  const isExclusivePriority = hasExclusiveLeadAccess(trader, nowMs);
  const exclusiveUntilMs = inExclusiveWindow ? parseTimestampToMs(job.exclusiveUntil) : null;
  const delayedVisibleAtMs = inExclusiveWindow && !isExclusivePriority ? exclusiveUntilMs : null;

  // Quiet Hours & Emergency toggle gating
  // Explicit Emergency OFF (`isAvailableForEmergency === false`) mutes BOTH Push and SMS (day & night),
  // while keeping emergency jobs visible silently in the trader's Job Feed.
  // Instant Match opt-in does NOT override an explicitly OFF Emergency toggle on Emergency broadcasts.
  const nowDate = new Date(nowMs);
  const inQuietHours = isTraderInQuietHours(trader, nowDate);
  const isEmergency = Boolean(job.isEmergency || String(job.urgency || "").toLowerCase() === "emergency");
  const traderEmergencyExplicitOff = trader.isAvailableForEmergency === false;
  const traderEmergencyOptIn = trader.isAvailableForEmergency === true;

  // Immediate push allowed unless muted by Emergency OFF, delayed by exclusive window, or muted by quiet hours
  const allowImmediatePush =
    delayedVisibleAtMs === null &&
    !(isEmergency && traderEmergencyExplicitOff) &&
    (!inQuietHours || (isEmergency && traderEmergencyOptIn));

  // Emergency SMS only sent if job is emergency, trader did NOT switch Emergency OFF, not delayed by exclusive window,
  // and either outside Quiet Hours or explicitly opted into Emergency alerts
  const allowEmergencySms =
    isEmergency &&
    delayedVisibleAtMs === null &&
    !traderEmergencyExplicitOff &&
    (!inQuietHours || traderEmergencyOptIn);

  // Unified rank score (proximity + category + reputation + compliance + behavioral velocity & fairness)
  const categoryMeta = getCategoryMetadata(job.category);
  const matchScore = scoreTraderForJob(trader, job, {
    extraRadiusMiles: job.extraRadiusMiles || 0,
    mode: "strict",
    categorySynonyms: categoryMeta?.synonyms || [],
    categoryRelatedTerms: categoryMeta?.related_terms || [],
    fairnessConfig: job.fairnessConfig,
  });

  return {
    eligible: true,
    distanceMiles: geo.distanceMiles,
    score: matchScore.compositeScore,
    isExclusivePriority,
    delayedVisibleAtMs,
    inQuietHours,
    allowImmediatePush,
    allowEmergencySms,
  };
}

/**
 * Evaluates, scores, and ranks ALL eligible candidates before taking top `maxRecipients`.
 * Eliminates arbitrary Firestore doc-ID FIFO cutoff and gives Priority Offers subscribers first access.
 */
export function filterEligibleLeadRecipients<T extends LeadCandidateRecord>(
  candidates: T[],
  job: LeadJobCriteria,
  maxRecipients: number = 25
): Array<
  T & {
    distanceMiles?: number | null;
    score?: number;
    isExclusivePriority?: boolean;
    delayedVisibleAtMs?: number | null;
    inQuietHours?: boolean;
    allowImmediatePush?: boolean;
    allowEmergencySms?: boolean;
  }
> {
  const scored: Array<
    T & {
      distanceMiles?: number | null;
      score: number;
      isExclusivePriority: boolean;
      delayedVisibleAtMs: number | null;
      inQuietHours: boolean;
      allowImmediatePush: boolean;
      allowEmergencySms: boolean;
    }
  > = [];

  for (const candidate of candidates) {
    const check = evaluateLeadRecipient(candidate.id, candidate.data, job);
    if (!check.eligible) continue;
    scored.push({
      ...candidate,
      distanceMiles: check.distanceMiles ?? null,
      score: check.score ?? 50,
      isExclusivePriority: Boolean(check.isExclusivePriority),
      delayedVisibleAtMs: check.delayedVisibleAtMs ?? null,
      inQuietHours: Boolean(check.inQuietHours),
      allowImmediatePush: check.allowImmediatePush !== false,
      allowEmergencySms: Boolean(check.allowEmergencySms),
    });
  }

  // Deterministic ranking:
  // 1. Immediate Wave (non-delayed) before delayed Wave 2
  // 2. For FREE jobs: Priority Offers subscribers rank first.
  //    For PAID Emergency Boost jobs (`job.isPaidBoost === true`): pure merit/proximity/readiness ranking
  //    so Priority Offers subscribers never crowd out closer, higher-merit local emergency pros.
  // 3. Higher unified score first (includes proximity, rating, video, velocity & fairness rotation)
  // 4. Closer distance tiebreaker
  // 5. Deterministic UID tiebreaker
  const meritOnlyPaidBoost = Boolean(job.isPaidBoost);
  scored.sort((a, b) => {
    const aDelayed = a.delayedVisibleAtMs !== null ? 1 : 0;
    const bDelayed = b.delayedVisibleAtMs !== null ? 1 : 0;
    if (aDelayed !== bDelayed) return aDelayed - bDelayed;
    if (!meritOnlyPaidBoost && a.isExclusivePriority !== b.isExclusivePriority) {
      return a.isExclusivePriority ? -1 : 1;
    }
    if (b.score !== a.score) return b.score - a.score;
    const distA = a.distanceMiles ?? 9999;
    const distB = b.distanceMiles ?? 9999;
    if (distA !== distB) return distA - distB;
    return a.id.localeCompare(b.id);
  });

  return scored.slice(0, Math.max(1, maxRecipients));
}

/**
 * Fetches candidate traders & trade businesses using category-indexed queries first
 * (scales well past 500 tradespeople) with bounded legacy fallback for single-field profiles.
 */
export async function fetchIndexedLeadCandidates(
  db: any,
  category: string,
  maxScanPerQuery: number = 300
): Promise<LeadCandidateRecord[]> {
  const seen = new Set<string>();
  const results: LeadCandidateRecord[] = [];
  const trimmedCategory = String(category || "").trim();

  const collectSnap = (snap: any) => {
    for (const d of snap?.docs || []) {
      if (seen.has(d.id)) continue;
      const data = typeof d.data === "function" ? d.data() || {} : d.data || {};
      const role = String(data.role || "").trim().toLowerCase();
      if (role !== "tradesperson" && role !== "business") continue;
      if (role === "business" && String(data.businessLayer || "").trim().toLowerCase() === "properties") {
        continue;
      }
      seen.add(d.id);
      results.push({ id: d.id, data });
    }
  };

  const queries: Array<Promise<any>> = [];

  // 1. Category-indexed queries (scales beyond 500 total platform users)
  if (trimmedCategory && trimmedCategory.toLowerCase() !== "general" && trimmedCategory.toLowerCase() !== "all") {
    queries.push(
      db
        .collection("users")
        .where("trades", "array-contains", trimmedCategory)
        .limit(maxScanPerQuery)
        .get()
        .catch(() => ({ docs: [] }))
    );
    queries.push(
      db
        .collection("users")
        .where("primaryTrade", "==", trimmedCategory)
        .limit(maxScanPerQuery)
        .get()
        .catch(() => ({ docs: [] }))
    );
  }

  // 2. Bounded role fallback (covers legacy profiles using `category` / `services` / synonyms)
  queries.push(
    db
      .collection("users")
      .where("role", "==", "tradesperson")
      .limit(maxScanPerQuery)
      .get()
      .catch(() => ({ docs: [] }))
  );
  queries.push(
    db
      .collection("users")
      .where("role", "==", "business")
      .limit(maxScanPerQuery)
      .get()
      .catch(() => ({ docs: [] }))
  );

  const snaps = await Promise.all(queries);
  for (const snap of snaps) {
    collectSnap(snap);
  }

  return results;
}

export interface DistributeJobLeadsOptions {
  db: any;
  jobId: string;
  jobData?: Record<string, any> | null;
  callerUid?: string;
  maxRecipients?: number;
  wave?: 1 | 2;
  extraRadiusMiles?: number;
  forceRedistribute?: boolean;
  isPaidBoost?: boolean;
  onSmsEnqueued?: () => Promise<any>;
  dispatchFcmPush?: (payload: {
    recipientId: string;
    title: string;
    body: string;
    channelId: string;
    eventType: string;
    data: Record<string, string>;
  }) => Promise<any>;
}

/**
 * Single canonical server-side job lead distributor.
 * Called automatically on job creation (`POST /api/jobs`), explicitly via
 * `POST /api/jobs/:id/distribute-leads` (idempotent), by legacy `trader_notifications`
 * bridge, and by Wave 2 expansion for low-quote jobs.
 */
export async function distributeJobLeadsAuthoritative(
  options: DistributeJobLeadsOptions
): Promise<{
  notifiedCount: number;
  skippedAlreadyDistributed: boolean;
  recipientIds: string[];
  wave: 1 | 2;
}> {
  const {
    db,
    jobId,
    callerUid,
    maxRecipients = 25,
    wave = 1,
    extraRadiusMiles = 0,
    forceRedistribute = false,
    isPaidBoost: isPaidBoostOpt = false,
    onSmsEnqueued,
    dispatchFcmPush,
  } = options;

  if (!db || !jobId) {
    return { notifiedCount: 0, skippedAlreadyDistributed: false, recipientIds: [], wave };
  }

  const jobRef = db.collection("jobs").doc(jobId);
  let jobData = options.jobData || null;
  if (!jobData) {
    const jobSnap = await jobRef.get();
    if (!jobSnap.exists) {
      return { notifiedCount: 0, skippedAlreadyDistributed: false, recipientIds: [], wave };
    }
    jobData = jobSnap.data() || {};
  }

  // Idempotency guard for Wave 1 (prevents duplicate notifications when BOTH server auto-dispatch
  // and client `distributeJobNotifications` call within seconds of each other)
  if (wave === 1 && !forceRedistribute && jobData.leadsDistributedAt) {
    const distMs = parseTimestampToMs(jobData.leadsDistributedAt);
    if (distMs !== null && Date.now() - distMs < 15 * 60 * 1000) {
      return {
        notifiedCount: Number(jobData.leadsDistributedCount || 0),
        skippedAlreadyDistributed: true,
        recipientIds: Array.isArray(jobData.notifiedTraderIds) ? jobData.notifiedTraderIds : [],
        wave,
      };
    }
  }

  const ownerId = jobData.homeownerId || jobData.userId || jobData.ownerId || jobData.customerId || "";
  const effectiveCallerUid = callerUid || ownerId;
  const category = String(jobData.category || "General").trim();
  const postcode = extractJobPostcode(jobData) || String(jobData.postcode || "").trim();
  const urgency = String(jobData.urgency || "standard").toLowerCase();
  const isEmergency = urgency === "emergency" || jobData.isEmergency === true;
  const isPaidBoost = Boolean(isPaidBoostOpt || jobData.isBoosted === true || jobData.isEmergencyBoost === true);
  const previouslyNotified: string[] = Array.isArray(jobData.notifiedTraderIds)
    ? jobData.notifiedTraderIds.map(String)
    : [];

  const targetDirectTraderId =
    jobData.isDirectJob === true || jobData.visibility === "private" || jobData.visibility === "direct"
      ? String(jobData.targetTradespersonId || jobData.targetTraderId || jobData.directTraderId || "").trim()
      : "";

  let eligibleRecipients: Array<{
    id: string;
    data: Record<string, any>;
    distanceMiles?: number | null;
    score?: number;
    isExclusivePriority?: boolean;
    delayedVisibleAtMs?: number | null;
    inQuietHours?: boolean;
    allowImmediatePush?: boolean;
    allowEmergencySms?: boolean;
  }> = [];

  if (targetDirectTraderId) {
    if (wave === 2 || (!forceRedistribute && previouslyNotified.includes(targetDirectTraderId))) {
      return { notifiedCount: 0, skippedAlreadyDistributed: true, recipientIds: [], wave };
    }
    const targetSnap = await db.collection("users").doc(targetDirectTraderId).get();
    if (targetSnap.exists && targetDirectTraderId !== ownerId) {
      const targetData = targetSnap.data() || {};
      const targetStatus = String(targetData.status || targetData.accountStatus || "").trim().toLowerCase();
      const isTargetInactive =
        targetData.isSuspended === true ||
        targetData.isDisabled === true ||
        targetData.disabled === true ||
        targetData.isBanned === true ||
        targetData.banned === true ||
        ["suspended", "frozen", "banned", "deleted", "disabled"].includes(targetStatus);
      if (!isTargetInactive) {
        const inQuietHours = isTraderInQuietHours(targetData);
        const targetEmergencyOff = isEmergency && targetData.isAvailableForEmergency === false;
        const targetEmergencyOptIn = targetData.isAvailableForEmergency === true;
        eligibleRecipients = [
          {
            id: targetSnap.id,
            data: targetData,
            distanceMiles: null,
            score: 100,
            isExclusivePriority: true,
            delayedVisibleAtMs: null,
            inQuietHours,
            allowImmediatePush: !targetEmergencyOff && (!inQuietHours || (isEmergency && targetEmergencyOptIn)),
            allowEmergencySms: isEmergency && !targetEmergencyOff && (!inQuietHours || targetEmergencyOptIn),
          },
        ];
      }
    }
  } else {
    let exclusiveGatingEnabled = true;
    let fairnessConfig: FairnessEngineConfig | undefined;
    try {
      const cfgSnap = await db.collection("platform_config").doc("global").get();
      if (cfgSnap?.exists) {
        const cfg = cfgSnap.data() || {};
        if (cfg.paywallEnabled === false || cfg.paidAddons?.exclusiveLeads?.enabled === false) {
          exclusiveGatingEnabled = false;
        }
        fairnessConfig = {
          fairness_jobDistribution: cfg.fairness_jobDistribution !== false,
          fairness_newcomerBoostDays:
            typeof cfg.fairness_newcomerBoostDays === "number"
              ? cfg.fairness_newcomerBoostDays
              : undefined,
        };
      }
    } catch {
      // Fail open to default Priority Offers window behavior if config read is unavailable in unit tests
    }

    const rawCandidateDocs = await fetchIndexedLeadCandidates(db, category, 300);
    // Traders who explicitly switched Emergency OFF must not receive Push/SMS/bell alerts or consume paid Emergency Boost slots (job stays silently visible in JobFeed via public_job_cards)
    const candidateDocs = isEmergency
      ? rawCandidateDocs.filter((c) => c.data?.isAvailableForEmergency !== false)
      : rawCandidateDocs;
    const jobLat = Number(jobData.lat ?? jobData.latitude ?? jobData.coordinates?.lat ?? jobData.location?.lat);
    const jobLng = Number(jobData.lng ?? jobData.longitude ?? jobData.coordinates?.lng ?? jobData.location?.lng);

    eligibleRecipients = filterEligibleLeadRecipients(
      candidateDocs,
      {
        jobId,
        ownerId,
        callerUid: effectiveCallerUid,
        category,
        subCategory: extractJobSubCategory(jobData),
        title: jobData.title,
        description: jobData.description,
        postcode,
        postcodeArea: jobData.postcodeArea,
        city: jobData.city,
        area: jobData.area,
        lat: Number.isFinite(jobLat) ? jobLat : null,
        lng: Number.isFinite(jobLng) ? jobLng : null,
        isEmergency,
        isPaidBoost,
        urgency,
        exclusiveUntil: jobData.exclusiveUntil,
        exclusiveGatingEnabled,
        preferredDate: extractJobDate(jobData),
        requiredCertifications: Array.isArray(jobData.requiredCertifications)
          ? jobData.requiredCertifications
          : undefined,
        extraRadiusMiles,
        excludeTraderIds: forceRedistribute ? [] : previouslyNotified,
        fairnessConfig,
      },
      maxRecipients
    );
  }

  let notifiedCount = 0;
  let enqueuedSmsCount = 0;
  const recipientIds: string[] = [];
  const pushTargets: Array<{ id: string; isExclusive: boolean; distanceMiles?: number | null }> = [];
  const deferredPushTraderIds: string[] = [];
  const batch = db.batch();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const twentyFourHoursAgoMs = nowMs - 24 * 60 * 60 * 1000;

  for (const recipient of eligibleRecipients) {
    const trader = recipient.data;
    const notifRef = db.collection("notifications").doc();
    const visibleAtValue =
      recipient.delayedVisibleAtMs !== null && recipient.delayedVisibleAtMs !== undefined
        ? new Date(recipient.delayedVisibleAtMs).toISOString()
        : nowIso;
    const distanceLabel =
      typeof recipient.distanceMiles === "number" ? ` (~${recipient.distanceMiles.toFixed(1)} mi)` : "";

    batch.set(notifRef, {
      userId: recipient.id,
      senderId: effectiveCallerUid,
      type: targetDirectTraderId ? "direct_job_request" : wave === 2 ? "expanded_job_lead" : "new_job_lead",
      title: targetDirectTraderId
        ? `Direct Quote Request: ${category}`
        : isEmergency && isPaidBoost
        ? `PRIORITY BOOSTED Emergency ${category} Lead in ${postcode || "your area"}${distanceLabel}`
        : isEmergency
        ? `Emergency ${category} Lead in ${postcode || "your area"}${distanceLabel}`
        : wave === 2
        ? `Local ${category} Opportunity in ${postcode || "your area"}${distanceLabel}`
        : `New ${category} Lead in ${postcode || "your area"}${distanceLabel}`,
      message: targetDirectTraderId
        ? `A customer sent you a direct 1-to-1 quote request for "${jobData.title || category}".`
        : isEmergency && isPaidBoost
        ? `BOOSTED PRIORITY: Customer boosted this emergency ${category} job for immediate response.`
        : isEmergency
        ? `URGENT: Emergency ${category} job needs a fast response.`
        : `Matched to your ${category} profile${recipient.score ? ` (${recipient.score}% match)` : ""}.`,
      jobId,
      matchScore: recipient.score ?? null,
      distanceMiles: recipient.distanceMiles ?? null,
      isExclusivePriority: Boolean(recipient.isExclusivePriority),
      isPaidBoost,
      leadWave: wave,
      link: `/job/${jobId}`,
      actionPath: `/job/${jobId}`,
      read: false,
      isRead: false,
      createdAt: admin.firestore.FieldValue?.serverTimestamp
        ? admin.firestore.FieldValue.serverTimestamp()
        : nowIso,
      visibleAt: visibleAtValue,
    });

    if (recipient.allowEmergencySms && trader.phone) {
      const smsRef = db.collection("sms_queue").doc();
      batch.set(smsRef, {
        to: trader.phone,
        toUserId: recipient.id,
        jobId,
        body: isPaidBoost
          ? `PRIORITY BOOSTED EMERGENCY: New ${category} job near you in ${postcode || "your area"}${distanceLabel}. Open AnyTrader to quote now.`
          : `EMERGENCY ALERT: New ${category} job near you in ${postcode || "your area"}${distanceLabel}. Open AnyTrader to quote.`,
        status: "pending",
        isEmergency: true,
        isPaidBoost,
        priority: "emergency",
        eventType: isPaidBoost ? "emergency_boost_lead" : "emergency_lead",
        createdAt: admin.firestore.FieldValue?.serverTimestamp
          ? admin.firestore.FieldValue.serverTimestamp()
          : nowIso,
        requestedBy: effectiveCallerUid,
      });
      enqueuedSmsCount++;
    }

    if (recipient.allowImmediatePush) {
      pushTargets.push({
        id: recipient.id,
        isExclusive: Boolean(recipient.isExclusivePriority),
        distanceMiles: recipient.distanceMiles,
      });
    } else if (recipient.delayedVisibleAtMs !== null && recipient.delayedVisibleAtMs !== undefined) {
      deferredPushTraderIds.push(recipient.id);
    }

    // Update rolling 24h lead saturation counters on trader doc for live Fairness Engine dampening
    if (!targetDirectTraderId && typeof batch.set === "function") {
      const prevTimestamps = Array.isArray(trader.recentLeadsTimestamps)
        ? trader.recentLeadsTimestamps
            .map((t: any) => parseTimestampToMs(t))
            .filter((ms: number | null): ms is number => ms !== null && ms >= twentyFourHoursAgoMs)
        : [];
      const nextTimestamps = [...prevTimestamps, nowMs].slice(-50);
      batch.set(
        db.collection("users").doc(recipient.id),
        {
          recentLeadsTimestamps: nextTimestamps,
          recentLeadsReceived24h: nextTimestamps.length,
          lastLeadReceivedAt: nowIso,
        },
        { merge: true }
      );
    }

    recipientIds.push(recipient.id);
    notifiedCount++;
  }

  if (notifiedCount > 0) {
    await batch.commit();

    // Immediately flush SMS queue for emergency / paid boost leads so alerts deliver in seconds (cron stays as retry fallback)
    if (enqueuedSmsCount > 0 && onSmsEnqueued) {
      await Promise.resolve(onSmsEnqueued()).catch(() => {});
    }

    if (dispatchFcmPush && pushTargets.length > 0) {
      await Promise.allSettled(
        pushTargets.slice(0, maxRecipients).map((target) =>
          dispatchFcmPush({
            recipientId: target.id,
            title:
              isEmergency && isPaidBoost
                ? `PRIORITY BOOSTED Emergency ${category} Job Nearby`
                : isEmergency
                ? `Emergency ${category} Job Nearby`
                : target.isExclusive
                ? `Priority ${category} Job Match`
                : `New ${category} Job Match`,
            body: `A new ${category} job in ${postcode || "your area"}${
              typeof target.distanceMiles === "number" ? ` (~${target.distanceMiles.toFixed(1)} mi)` : ""
            } is ready for quotes.`,
            channelId: isEmergency ? "emergency_leads" : "job_leads",
            eventType: isEmergency && isPaidBoost ? "emergency_boost_lead" : isEmergency ? "emergency_lead" : "job_lead",
            data: {
              jobId,
              category: String(category),
              type: isEmergency && isPaidBoost ? "emergency_boost_lead" : isEmergency ? "emergency_lead" : "job_lead",
              isPaidBoost: isPaidBoost ? "true" : "false",
              wave: String(wave),
            },
          })
        )
      );
    }
  }

  const mergedNotifiedIds = Array.from(new Set([...previouslyNotified, ...recipientIds])).slice(0, 100);
  const existingDeferred = Array.isArray(jobData.deferredPushTraderIds)
    ? jobData.deferredPushTraderIds.filter((id: any) => typeof id === "string")
    : [];
  const mergedDeferredIds = Array.from(new Set([...existingDeferred, ...deferredPushTraderIds])).slice(0, 100);
  const updatePayload: Record<string, any> =
    wave === 2
      ? {
          leadWave2ExpandedAt: nowIso,
          leadWave2NotifiedCount: notifiedCount,
          notifiedTraderIds: mergedNotifiedIds,
        }
      : {
          leadsDistributedAt: nowIso,
          leadsDistributedCount: Number(jobData.leadsDistributedCount || 0) + notifiedCount,
          notifiedTraderIds: mergedNotifiedIds,
          ...(mergedDeferredIds.length > 0
            ? { deferredPushTraderIds: mergedDeferredIds, deferredPushDispatchedAt: null }
            : {}),
        };

  await jobRef.set(updatePayload, { merge: true }).catch(() => {});

  return {
    notifiedCount,
    skippedAlreadyDistributed: false,
    recipientIds,
    wave,
  };
}

/**
 * Dispatches deferred FCM push notifications to standard (non-Priority Offers) matched traders
 * once a job's Priority Offers `exclusiveUntil` window expires and the job still has open quote slots (< 5).
 */
export async function dispatchDeferredExclusiveWindowPushes(options: {
  db: any;
  nowMs?: number;
  maxJobsPerRun?: number;
  dispatchFcmPush?: DistributeJobLeadsOptions["dispatchFcmPush"];
}): Promise<{ jobsScanned: number; jobsUnlocked: number; pushesDispatched: number }> {
  const { db, nowMs = Date.now(), maxJobsPerRun = 25, dispatchFcmPush } = options;
  if (!db || !dispatchFcmPush) return { jobsScanned: 0, jobsUnlocked: 0, pushesDispatched: 0 };

  let openSnap: any;
  try {
    openSnap = await db
      .collection("jobs")
      .where("status", "in", ["open", "posted", "quoted", "quoting"])
      .limit(100)
      .get();
  } catch {
    return { jobsScanned: 0, jobsUnlocked: 0, pushesDispatched: 0 };
  }

  let jobsScanned = 0;
  let jobsUnlocked = 0;
  let pushesDispatched = 0;
  const nowIso = new Date(nowMs).toISOString();

  for (const docSnap of openSnap.docs || []) {
    if (jobsUnlocked >= maxJobsPerRun) break;
    jobsScanned++;
    const job = docSnap.data() || {};
    const deferredIds: string[] = Array.isArray(job.deferredPushTraderIds)
      ? job.deferredPushTraderIds.filter((id: any) => typeof id === "string" && id.trim() !== "")
      : [];
    if (deferredIds.length === 0 || job.deferredPushDispatchedAt) continue;
    if (!isOpenJobStatus(job.status)) continue;
    if (job.clientDeleted === true) continue;

    // Wait until exclusive window has actually ended
    if (isWithinExclusiveWindow(job, nowMs)) continue;

    // If all 5 quote slots were already taken during the exclusive window, mark handled without spamming
    if (Number(job.quoteCount || 0) >= 5) {
      await db
        .collection("jobs")
        .doc(docSnap.id)
        .set({ deferredPushDispatchedAt: nowIso, deferredPushSkippedFull: true }, { merge: true })
        .catch(() => {});
      continue;
    }

    const category = job.category || "Trade";
    const postcode = job.postcode || job.postcodeArea || "your area";
    await Promise.allSettled(
      deferredIds.slice(0, 25).map((traderId) =>
        dispatchFcmPush({
          recipientId: traderId,
          title: `New ${category} Job Open for Quotes`,
          body: `A matched ${category} job in ${postcode} is now open to quote on AnyTrader.`,
          channelId: "job_leads",
          eventType: "job_lead",
          data: {
            jobId: docSnap.id,
            category: String(category),
            type: "job_lead",
            exclusiveWindowUnlocked: "true",
          },
        })
      )
    );

    await db
      .collection("jobs")
      .doc(docSnap.id)
      .set({ deferredPushDispatchedAt: nowIso }, { merge: true })
      .catch(() => {});

    jobsUnlocked++;
    pushesDispatched += Math.min(deferredIds.length, 25);
  }

  return { jobsScanned, jobsUnlocked, pushesDispatched };
}

/**
 * Phase 4 — Dynamic Wave 2 Radius Expansion:
 * Scans recently posted open public jobs with < 2 quotes (after 15m for emergency or 2h for standard)
 * that haven't received Wave 2 yet, expands radius by +10 miles, and notifies the next top local pros.
 */
export async function expandLowQuoteJobsWave2(options: {
  db: any;
  nowMs?: number;
  extraRadiusMiles?: number;
  maxJobsPerRun?: number;
  dispatchFcmPush?: DistributeJobLeadsOptions["dispatchFcmPush"];
}): Promise<{ jobsScanned: number; jobsExpanded: number; totalTradersNotified: number }> {
  const { db, nowMs = Date.now(), extraRadiusMiles = 10, maxJobsPerRun = 20, dispatchFcmPush } = options;
  if (!db) return { jobsScanned: 0, jobsExpanded: 0, totalTradersNotified: 0 };

  let openSnap: any;
  try {
    openSnap = await db
      .collection("jobs")
      .where("status", "in", ["open", "posted", "quoting"])
      .limit(100)
      .get();
  } catch {
    return { jobsScanned: 0, jobsExpanded: 0, totalTradersNotified: 0 };
  }

  let jobsScanned = 0;
  let jobsExpanded = 0;
  let totalTradersNotified = 0;

  for (const docSnap of openSnap.docs || []) {
    if (jobsExpanded >= maxJobsPerRun) break;
    jobsScanned++;
    const job = docSnap.data() || {};

    if (!isOpenJobStatus(job.status)) continue;
    if (job.clientDeleted === true || job.isDirectJob === true || job.visibility === "private" || job.visibility === "direct") {
      continue;
    }
    if (job.leadWave2ExpandedAt) continue;
    if (Number(job.quoteCount || 0) >= 2) continue;

    // Wait until exclusive window ends before expanding to Wave 2
    if (isWithinExclusiveWindow(job, nowMs)) continue;

    const createdMs = parseTimestampToMs(job.createdAt || job.postedDate);
    if (createdMs === null) continue;

    const isEmergency = job.isEmergency === true || String(job.urgency || "").toLowerCase() === "emergency";
    const minAgeMs = isEmergency ? 15 * 60 * 1000 : 2 * 60 * 60 * 1000;
    const maxAgeMs = 48 * 60 * 60 * 1000;
    const ageMs = nowMs - createdMs;
    if (ageMs < minAgeMs || ageMs > maxAgeMs) continue;

    const res = await distributeJobLeadsAuthoritative({
      db,
      jobId: docSnap.id,
      jobData: job,
      wave: 2,
      extraRadiusMiles,
      maxRecipients: 15,
      dispatchFcmPush,
    });

    jobsExpanded++;
    totalTradersNotified += res.notifiedCount;
  }

  return { jobsScanned, jobsExpanded, totalTradersNotified };
}

/**
 * 15-Minute No-Match Emergency Upgrade Offer Worker:
 * Scans open, unboosted emergency jobs that are >= 15 minutes old (and <= 24 hours old)
 * with no accepted trader and haven't yet received the 15-minute boost nudge.
 * Sends one in-app notification + optional FCM push offering Emergency Boost (£5) or Instant Match (£2.99)
 * and notes that upgrading restores their free monthly emergency slot.
 */
export async function notifyFifteenMinEmergencyUpgradeOffers(options: {
  db: any;
  nowMs?: number;
  minAgeMinutes?: number;
  maxJobsPerRun?: number;
  dispatchFcmPush?: DistributeJobLeadsOptions["dispatchFcmPush"];
}): Promise<{ jobsScanned: number; jobsNotified: number }> {
  const {
    db,
    nowMs = Date.now(),
    minAgeMinutes = 15,
    maxJobsPerRun = 25,
    dispatchFcmPush,
  } = options;
  if (!db) return { jobsScanned: 0, jobsNotified: 0 };

  // In paid-only emergency broadcast mode (default), broadcast emergencies are already paid at posting time,
  // so suppress the legacy 15-minute free-emergency upgrade nudge worker cleanly.
  try {
    const cfgSnap = await db.collection("platform_config").doc("global").get();
    const cfgData =
      cfgSnap && (typeof cfgSnap.exists === "function" ? cfgSnap.exists() : Boolean(cfgSnap.exists))
        ? (typeof cfgSnap.data === "function" ? cfgSnap.data() : cfgSnap.data) || null
        : null;
    if (resolveEmergencyRequiresPaidUpgrade(cfgData)) {
      return { jobsScanned: 0, jobsNotified: 0 };
    }
  } catch {
    // Default paid-only policy if config read fails
    return { jobsScanned: 0, jobsNotified: 0 };
  }

  let openSnap: any;
  try {
    openSnap = await db
      .collection("jobs")
      .where("status", "in", ["open", "posted", "quoted", "quoting"])
      .limit(100)
      .get();
  } catch {
    return { jobsScanned: 0, jobsNotified: 0 };
  }

  let jobsScanned = 0;
  let jobsNotified = 0;
  const nowIso = new Date(nowMs).toISOString();
  const minAgeMs = Math.max(1, minAgeMinutes) * 60 * 1000;
  const maxAgeMs = 24 * 60 * 60 * 1000;

  for (const docSnap of openSnap.docs || []) {
    if (jobsNotified >= maxJobsPerRun) break;
    jobsScanned++;
    const job = docSnap.data() || {};

    if (!isOpenJobStatus(job.status)) continue;
    if (job.clientDeleted === true) continue;
    const isEmergency = job.isEmergency === true || String(job.urgency || "").toLowerCase() === "emergency";
    if (!isEmergency) continue;
    if (job.isBoosted === true || job.isEmergencyBoost === true || job.instantMatchId) continue;
    if (job.acceptedTradespersonId || job.acceptedTraderId || job.assignedTraderId) continue;
    if (job.fifteenMinUpgradeNotifiedAt) continue;

    const createdMs = parseTimestampToMs(job.createdAt || job.postedDate);
    if (createdMs === null) continue;
    const ageMs = nowMs - createdMs;
    if (ageMs < minAgeMs || ageMs > maxAgeMs) continue;

    const ownerId = String(job.homeownerId || job.userId || job.ownerId || job.customerId || "").trim();
    if (!ownerId) continue;

    const category = String(job.category || "Emergency").trim();
    const title = "No match yet? Boost your emergency job";
    const message = `Your emergency ${category} job has been live for ${minAgeMinutes}+ mins without an accepted pro. Upgrade with Emergency Boost or Instant Match to speed up responses.`;

    const notifRef = db.collection("notifications").doc();
    await notifRef.set({
      userId: ownerId,
      senderId: "system",
      type: "emergency_upgrade_offer",
      title,
      message,
      jobId: docSnap.id,
      link: `/job/${docSnap.id}?upgrade=15m`,
      actionPath: `/job/${docSnap.id}?upgrade=15m`,
      read: false,
      isRead: false,
      createdAt: admin.firestore.FieldValue?.serverTimestamp
        ? admin.firestore.FieldValue.serverTimestamp()
        : nowIso,
    });

    await db
      .collection("jobs")
      .doc(docSnap.id)
      .set({ fifteenMinUpgradeNotifiedAt: nowIso }, { merge: true })
      .catch(() => {});

    if (dispatchFcmPush) {
      await dispatchFcmPush({
        recipientId: ownerId,
        title,
        body: message,
        channelId: "emergency_leads",
        eventType: "emergency_upgrade_offer",
        data: {
          jobId: docSnap.id,
          type: "emergency_upgrade_offer",
          link: `/job/${docSnap.id}?upgrade=15m`,
        },
      }).catch(() => {});
    }

    jobsNotified++;
  }

  return { jobsScanned, jobsNotified };
}

export interface EmergencyLocalSupplySummary {
  eligibleBoostProsCount: number;
  eligibleInstantMatchProsCount: number;
  canBookEmergencyBoost: boolean;
  canBookInstantMatch: boolean;
  boostExtraRadiusMiles: number;
}

/**
 * Privacy-safe pre-checkout local supply check for Premium Emergency Posting.
 * Evaluates live local eligibility using the EXACT same matching, radius, certification,
 * and Emergency toggle rules used by Emergency Boost and Instant Match dispatch — returning
 * ONLY aggregate counts & availability booleans (zero trader IDs, names, coordinates, or PII).
 */
export async function countEligibleEmergencyLocalPros(options: {
  db: any;
  callerUid: string;
  category: string;
  subCategory?: string;
  title?: string;
  description?: string;
  postcode: string;
  lat?: number | null;
  lng?: number | null;
  nowMs?: number;
}): Promise<EmergencyLocalSupplySummary> {
  const {
    db,
    callerUid,
    category,
    subCategory,
    title,
    description,
    postcode,
    lat = null,
    lng = null,
    nowMs = Date.now(),
  } = options;

  if (!db || !String(category || "").trim() || !String(postcode || "").trim()) {
    return {
      eligibleBoostProsCount: 0,
      eligibleInstantMatchProsCount: 0,
      canBookEmergencyBoost: false,
      canBookInstantMatch: false,
      boostExtraRadiusMiles: 10,
    };
  }

  let globalCfg: Record<string, any> | null = null;
  try {
    const cfgSnap = await db.collection("platform_config").doc("global").get();
    if (cfgSnap && (typeof cfgSnap.exists === "function" ? cfgSnap.exists() : Boolean(cfgSnap.exists))) {
      globalCfg = (typeof cfgSnap.data === "function" ? cfgSnap.data() : cfgSnap.data) || null;
    }
  } catch {
    globalCfg = null;
  }

  const boostExtraRadiusMiles = resolveEmergencyBoostExtraRadiusMiles(globalCfg);
  const maxBoostRecipients = resolveEmergencyBoostMaxRecipients(globalCfg);
  const candidateDocs = await fetchIndexedLeadCandidates(db, category, 300);

  // 1. Emergency Boost local alertable supply (excludes traders who explicitly switched Emergency OFF)
  const boostMatches = filterEligibleLeadRecipients(
    candidateDocs,
    {
      jobId: "supply_precheck",
      ownerId: callerUid,
      callerUid,
      category,
      subCategory,
      title,
      description,
      postcode,
      lat,
      lng,
      isEmergency: true,
      isPaidBoost: true,
      urgency: "emergency",
      exclusiveGatingEnabled: false,
      extraRadiusMiles: boostExtraRadiusMiles,
      nowMs,
    },
    maxBoostRecipients
  ).filter((r) => r.allowImmediatePush || r.allowEmergencySms);

  // 2. Instant Match opted-in local specialist supply
  const imConfig = {
    imRequireOptIn: globalCfg?.imRequireOptIn !== false,
    imRequireEmergencyToggle: globalCfg?.imRequireEmergencyToggle === true,
    imRequireVerified: globalCfg?.imRequireVerified !== false,
    imRequireCategoryMatch: globalCfg?.imRequireCategoryMatch !== false,
    imRequireTagMatch: globalCfg?.imRequireTagMatch === true,
  };
  const jobText = `${title || ""} ${description || ""}`.toLowerCase();
  let eligibleInstantMatchProsCount = 0;

  for (const candidate of candidateDocs) {
    if (candidate.data?.isAvailableForEmergency === false) {
      continue;
    }
    const res = evaluateInstantMatchCandidate(
      candidate.id,
      candidate.data,
      null,
      imConfig,
      {
        jobCategory: category,
        jobSubCategory: subCategory || null,
        jobText,
        jobPostcode: postcode,
        jobLat: lat,
        jobLng: lng,
        homeownerId: callerUid,
        triedTraderIds: [],
      },
      { requirePublicProjection: false }
    );
    if (res.eligible) {
      eligibleInstantMatchProsCount++;
    }
  }

  const eligibleBoostProsCount = boostMatches.length;

  return {
    eligibleBoostProsCount,
    eligibleInstantMatchProsCount,
    canBookEmergencyBoost: eligibleBoostProsCount > 0,
    canBookInstantMatch: eligibleInstantMatchProsCount > 0,
    boostExtraRadiusMiles,
  };
}


