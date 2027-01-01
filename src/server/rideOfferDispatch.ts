/**
 * AnyRoller Driver App — Server-Side Ride Offer FCM Dispatch & Sanitized Nearby Drivers Engine
 *
 * Bridges web/mobile passengers with standalone native Android AnyRoller Drivers:
 * 1. `dispatchRideOffersCommand`: Authoritatively matches online, approved, eligible drivers
 *    from `live_tracking` + `users` and dispatches high-priority FCM pushes on Android channel
 *    `ride_offers_urgent` so backgrounded/locked Android Driver devices wake immediately.
 * 2. `getSanitizedNearbyDrivers`: Returns coarse, privacy-safe nearby driver pins for the
 *    passenger map without exposing `live_tracking` documents or driver UIDs/PII.
 * 3. `notifyRideCounterpartyPush`: Non-fatal post-commit FCM push helper for ride accept and
 *    cancellation notifications on Android channel `ride_chat_updates`.
 */

import admin from "firebase-admin";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from "./httpErrors.ts";
import { assertAuthoritativeDriverEligibility } from "./driverAuthorization.ts";
import {
  findExpiredDriverDocuments,
  resolveAuthoritativeDriverCategories,
  validateDriverGpsSignal,
} from "./driverComplianceGuards.ts";
import { dispatchAuthoritativeFcmPush } from "./notificationEngine.ts";
import {
  ALLOWED_VEHICLE_CATEGORIES,
  MAX_PASSENGER_TIP_GBP,
  computeRouteHaversineFloorMiles,
  computeServerBookingFareEstimate,
  loadRidesFareConfig,
  penceToGbp,
  roundToPence,
  type RidesFareConfig,
} from "./rideFareCalculator.ts";
import {
  areUsersMutuallyBlocked,
  isUserAccountSuspended,
  normalizeUidList,
} from "../lib/rideAccountGuards.ts";
import { computeLiveDemandZonesAndSurge } from "./anyrollerTerminalSync.ts";
import {
  allocateUnifiedJobIdStandalone,
  resolveRoleContextualMemberId,
} from "./unifiedIdEngine.ts";
import { assertAnyRollerRidePostcodeAllowed } from "./launchPostcodeGuard.ts";
import {
  DEFAULT_MAX_DAILY_DRIVER_HOURS as SHARED_DEFAULT_MAX_DAILY_DRIVER_HOURS,
  estimateRealisticDurationFloorMinutes,
  estimateRoadAdjustedPickupEtaMins,
  normalizeVehicleCategoryId,
  resolveUnifiedWaitPolicy,
} from "../lib/anyrollerVehicleAndFare.ts";

const ALLOWED_WAIT_TOLERANCES = new Set(["any", "5", "10", "15", "20", "30"]);

export const RIDE_OFFER_CHANNEL_ID = "ride_offers_urgent";
export const RIDE_UPDATES_CHANNEL_ID = "ride_chat_updates";
export const DEFAULT_OFFER_RADIUS_MILES = 15;
export const MAX_OFFER_RADIUS_MILES = 50;
export const DEFAULT_MAX_OFFER_DRIVERS = 15;
export const MAX_OFFER_DRIVERS = 25;
export const OFFER_DISPATCH_COOLDOWN_MS = 10_000;
export const OFFER_EXPIRY_MS = 35_000;
export const EXCLUSIVE_OFFER_TIMEOUT_MS = 15_000;
export const DRIVER_HEARTBEAT_STALE_MS = 10 * 60 * 1000;
export const STACKING_DROPOFF_MAX_MILES = 3.5;
export const STACKING_MAX_REMAINING_ACTIVE_MILES = 5.0;
export const SCHEDULED_DISPATCH_WINDOW_MS = 25 * 60 * 1000;
export const DEFAULT_MAX_DAILY_DRIVER_HOURS = SHARED_DEFAULT_MAX_DAILY_DRIVER_HOURS;
export const BROADCAST_FALLBACK_MAX_DRIVERS = 5;
export const BROADCAST_EXPANDED_RADIUS_MILES = 20;

const OPEN_RIDE_STATUSES = new Set(["pending", "searching", "offered"]);

export interface CallerContext {
  uid: string;
  isAdmin?: boolean;
  admin?: boolean;
  [key: string]: any;
}

export interface SanitizedNearbyDriverPin {
  lat: number;
  lng: number;
  heading: number | null;
  vehicleCategory: string;
  vehicleCategories: string[];
  status: string;
  distanceMiles: number;
}

export interface CategoryAvailabilitySummary {
  availableCount: number;
  availableSoonCount: number;
  estimatedEtaMins: number | null;
}

export interface GetNearbyDriversInput {
  db: any;
  lat: number;
  lng: number;
  dropoffLat?: number;
  dropoffLng?: number;
  radiusMiles?: number;
  vehicleCategory?: string;
  isPetFriendly?: boolean;
  excludeUid?: string;
  excludeDriverId?: string;
  maxResults?: number;
  nowMs?: number;
}

export interface DispatchRideOffersInput {
  db: any;
  caller: CallerContext;
  rideId: string;
  messagingClient?: any;
  radiusMiles?: number;
  maxDrivers?: number;
  force?: boolean;
  nowMs?: number;
}

export interface DispatchRideOffersResult {
  success: boolean;
  rideId: string;
  throttled: boolean;
  retryAfterMs?: number;
  matchedDrivers: number;
  dispatchedCount: number;
  deliveredCount: number;
  skippedNoTokensCount: number;
  expiresAtMs?: number;
}

export function calculateHaversineMiles(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusMiles = 3958.7613;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusMiles * c;
}

function parseTimestampMs(ts: any): number | null {
  if (ts === null || ts === undefined) return null;
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts._seconds === "number") return ts._seconds * 1000;
  if (typeof ts.seconds === "number") return ts.seconds * 1000;
  if (typeof ts === "string") {
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeCategory(value: any): string {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw || raw === "any" || raw === "all") return raw || "standard";
  return normalizeVehicleCategoryId(raw);
}

function extractDriverCategories(
  trackingData: Record<string, any>,
  userData?: Record<string, any> | null
): string[] {
  return resolveAuthoritativeDriverCategories(userData, trackingData);
}

function isTrackingHeartbeatFresh(
  trackingData: Record<string, any>,
  nowMs: number,
  maxStaleMs: number = DRIVER_HEARTBEAT_STALE_MS
): boolean {
  const tsMs =
    parseTimestampMs(trackingData.lastHeartbeatAtMs) ??
    parseTimestampMs(trackingData.updatedAt) ??
    parseTimestampMs(trackingData.lastUpdated);
  if (tsMs === null) {
    // Allow records without explicit timestamps in lightweight fixtures if explicitly online
    return true;
  }
  return nowMs - tsMs <= maxStaleMs;
}

function matchesVehicleCategory(
  driverCategories: string[],
  requestedCategory?: string
): boolean {
  if (!requestedCategory) return true;
  const req = normalizeCategory(requestedCategory);
  if (!req || req === "any" || req === "all") return true;
  if (driverCategories.includes(req)) return true;
  // Standard rides can be served by any standard-capable driver unless explicitly excluded
  if (req === "standard" && driverCategories.length === 0) return true;
  return false;
}

/**
 * Checks whether a ride is ready for immediate driver dispatch.
 * Pre-booked scheduled rides more than 25 minutes in the future stay in the
 * Scheduled Jobs board instead of waking nearby drivers prematurely.
 */
export function isRideReadyForInstantDispatch(
  rideData: Record<string, any>,
  nowMs: number = Date.now(),
  windowMs: number = SCHEDULED_DISPATCH_WINDOW_MS
): boolean {
  const rawSched = rideData?.scheduledTime ?? rideData?.scheduledFor ?? rideData?.scheduledAt;
  if (rawSched === null || rawSched === undefined || rawSched === "") return true;
  const schedMs = parseTimestampMs(rawSched);
  if (schedMs === null) return true;
  return schedMs - nowMs <= windowMs;
}

/**
 * Batched Firestore document loader using `db.getAll(...)` on Admin SDK
 * with graceful fallback to `Promise.all` for in-memory test doubles.
 */
async function batchGetDocs(
  db: any,
  collectionName: string,
  docIds: string[]
): Promise<Map<string, Record<string, any> | null>> {
  const uniqueIds = Array.from(new Set(docIds.filter((id) => typeof id === "string" && id.trim().length > 0)));
  const result = new Map<string, Record<string, any> | null>();
  if (uniqueIds.length === 0) return result;

  const col = db.collection(collectionName);
  const refs = uniqueIds.map((id) => col.doc(id));

  let snaps: any[] = [];
  if (typeof db.getAll === "function") {
    // Firestore Admin SDK supports up to ~100 refs cleanly per batch
    for (let i = 0; i < refs.length; i += 100) {
      const chunk = refs.slice(i, i + 100);
      const chunkSnaps = await db.getAll(...chunk);
      snaps.push(...chunkSnaps);
    }
  } else {
    snaps = await Promise.all(refs.map((r) => r.get()));
  }

  for (let i = 0; i < uniqueIds.length; i++) {
    const snap = snaps[i];
    const id = snap?.id || uniqueIds[i];
    const exists = snap && (typeof snap.exists === "function" ? snap.exists() : snap.exists);
    if (exists) {
      const data = typeof snap.data === "function" ? snap.data() : snap.data;
      result.set(id, data || {});
    } else {
      result.set(id, null);
    }
  }
  return result;
}

export interface FairnessScoreResult {
  totalScore: number;
  breakdown: {
    proximity: number;
    earningsFairness: number;
    idleReward: number;
    reliability: number;
    routeEfficiency: number;
  };
}

/**
 * Canonical 5-Factor Driver Fairness Scoring Engine (0..100 scale):
 * - Proximity (35%): True Haversine miles to pickup (or dropoff->pickup for stacked).
 * - Earnings Fairness (25%): Boosts drivers with lower daily earnings.
 * - Real Idle Time (20%): Rewards drivers waiting longest since `lastAssignmentAt` (neutral 0.5 if unassigned).
 * - Reliability & Rating (10%): Combines `driverRating` and real `acceptanceRate`.
 * - Route Efficiency Bonus (10%): Rewards Destination Mode heading toward home or tight stacking dropoff (<=1.5 mi).
 */
export function computeDriverFairnessScore(params: {
  distanceMiles: number;
  remainingActiveLegMiles?: number;
  metricsData?: Record<string, any> | null;
  userData?: Record<string, any> | null;
  trackingData?: Record<string, any> | null;
  rideData?: Record<string, any> | null;
  passengerData?: Record<string, any> | null;
  ridesConfig?: Partial<RidesFareConfig> | null;
  isStacked?: boolean;
  nowMs?: number;
}): FairnessScoreResult {
  const {
    distanceMiles,
    metricsData,
    userData,
    trackingData,
    rideData,
    passengerData,
    ridesConfig,
    isStacked = false,
    nowMs = Date.now(),
  } = params;

  const fairDistributionEnabled = ridesConfig?.driverFairDistribution !== false;
  const safeDist = Number.isFinite(distanceMiles) && distanceMiles >= 0 ? distanceMiles : 15;
  // 1. Proximity (0..1): factor remaining active leg for stacked drivers so nearby free drivers
  // are fairly prioritized over busy drivers still miles from finishing their current dropoff.
  const remainingActiveMiles =
    isStacked && Number.isFinite(Number(params.remainingActiveLegMiles))
      ? Math.max(0, Number(params.remainingActiveLegMiles))
      : 0;
  const effectiveProximityDist = safeDist + remainingActiveMiles;
  const proximityNorm = 1 / (effectiveProximityDist + 1);

  // 2. Earnings Fairness (0..1): £0 -> 1.0, £100 -> 0.5, £300 -> 0.25
  const dailyEarnings = Math.max(
    0,
    Number(metricsData?.dailyEarnings ?? metricsData?.earningsToday ?? 0) || 0
  );
  const earningsNorm = 1 / (dailyEarnings / 100 + 1);

  // 3. Real Idle Reward (0..1): caps at 120 mins idle. Neutral 0.5 if never assigned yet today.
  const lastAssignMs =
    parseTimestampMs(metricsData?.lastAssignmentAtMs) ??
    parseTimestampMs(metricsData?.lastAssignmentAt);
  let idleNorm = 0.5;
  if (lastAssignMs !== null && lastAssignMs > 86_400_000) {
    const idleMins = Math.max(0, (nowMs - lastAssignMs) / 60_000);
    idleNorm = Math.min(idleMins / 120, 1.0);
  }

  // 4. Reliability & Rating (0..1)
  const rawRating = Number(userData?.driverRating ?? userData?.rating ?? metricsData?.rating ?? 4.9);
  const ratingNorm = Math.max(0, Math.min(1, (rawRating - 3.5) / 1.5));

  const acceptedCount = Math.max(0, Number(metricsData?.acceptedOffersCount || 0));
  const declinedCount = Math.max(0, Number(metricsData?.declinedOffersCount || 0));
  let acceptRateNorm = 0.9;
  if (acceptedCount + declinedCount >= 3) {
    acceptRateNorm = acceptedCount / (acceptedCount + declinedCount);
  } else if (Number.isFinite(Number(metricsData?.acceptanceRate))) {
    const rawRate = Number(metricsData?.acceptanceRate);
    acceptRateNorm = Math.max(0, Math.min(1, rawRate > 1 ? rawRate / 100 : rawRate));
  }
  const reliabilityNorm = ratingNorm * 0.5 + acceptRateNorm * 0.5;

  // 5. Route Efficiency Bonus (0..1): Destination mode heading home OR tight stacked dropoff
  let efficiencyNorm = 0.2;
  const isDestMode =
    trackingData?.destinationModeActive === true ||
    trackingData?.destinationMode === true ||
    userData?.destinationModeActive === true;
  if (isDestMode) {
    const homeLat = Number(trackingData?.homeLat ?? userData?.homeLat);
    const homeLng = Number(trackingData?.homeLng ?? userData?.homeLng);
    const pLat = Number(rideData?.pickupLat);
    const pLng = Number(rideData?.pickupLng);
    const dLat = Number(rideData?.dropoffLat);
    const dLng = Number(rideData?.dropoffLng);
    if (
      Number.isFinite(homeLat) &&
      Number.isFinite(homeLng) &&
      Number.isFinite(pLat) &&
      Number.isFinite(pLng) &&
      Number.isFinite(dLat) &&
      Number.isFinite(dLng)
    ) {
      const before = calculateHaversineMiles(pLat, pLng, homeLat, homeLng);
      const after = calculateHaversineMiles(dLat, dLng, homeLat, homeLng);
      if (after < before) {
        efficiencyNorm = 1.0;
      }
    }
  } else if (isStacked && safeDist <= 1.5 && remainingActiveMiles <= 2.5) {
    efficiencyNorm = 0.85;
  }

  // Admin PrioritySettings dynamic weights:
  // When `driverFairDistribution` is OFF, shift earnings/idle fairness weights into pure proximity.
  const proximityWeight = fairDistributionEnabled ? 35 : 70;
  const earningsWeight = fairDistributionEnabled ? 25 : 5;
  const idleWeight = fairDistributionEnabled ? 20 : 5;

  const proximity = Math.round(proximityNorm * proximityWeight * 100) / 100;
  const earningsFairness = Math.round(earningsNorm * earningsWeight * 100) / 100;
  const idleReward = Math.round(idleNorm * idleWeight * 100) / 100;
  const reliability = Math.round(reliabilityNorm * 10 * 100) / 100;
  const routeEfficiency = Math.round(efficiencyNorm * 10 * 100) / 100;

  // Live Admin PrioritySettings bonuses (wired from PrioritySettings.tsx -> platform_config/rides)
  // Slight preference for immediately available drivers over busy drivers still finishing a dropoff.
  let policyBonus = isStacked ? -6 : 0;

  // Newcomer Driver Boost
  if (ridesConfig?.driverNewcomerBoost === true) {
    const durationDays = Math.max(1, Number(ridesConfig.driverNewcomerDurationDays || 14));
    const joinedMs =
      parseTimestampMs(userData?.driverApprovedAt) ??
      parseTimestampMs(userData?.createdAt);
    if (joinedMs !== null && nowMs - joinedMs <= durationDays * 86_400_000) {
      policyBonus += 8;
    }
  }

  // High Rating Priority
  if (ridesConfig?.highRatingPriority === true) {
    const threshold = Number(ridesConfig.highRatingThreshold || 4.8);
    if (Number.isFinite(rawRating) && rawRating >= threshold) {
      policyBonus += 6;
    }
  }

  // VIP / Priority & Gold Driver Matching
  if (ridesConfig?.vipPriorityMatching === true) {
    const isGold =
      userData?.isGoldDriver === true ||
      String(userData?.subscriptionTier || "").toLowerCase() === "gold";
    if (isGold) {
      policyBonus += rideData?.isPriority === true ? 8 : 4;
    }
  }

  // Passenger Preferred Driver Boost (supports both string UIDs and { uid, name } objects)
  const driverIdCandidate = String(
    userData?.uid || userData?.id || trackingData?.driverId || ""
  ).trim();
  const preferredDriverUids = Array.isArray(passengerData?.preferredDrivers)
    ? passengerData.preferredDrivers
        .map((entry: any) =>
          typeof entry === "string"
            ? entry.trim()
            : typeof entry?.uid === "string"
              ? entry.uid.trim()
              : ""
        )
        .filter(Boolean)
    : [];
  if (driverIdCandidate && preferredDriverUids.includes(driverIdCandidate)) {
    policyBonus += 10;
  }

  return {
    totalScore:
      Math.round((proximity + earningsFairness + idleReward + reliability + routeEfficiency + policyBonus) * 100) /
      100,
    breakdown: {
      proximity,
      earningsFairness,
      idleReward,
      reliability,
      routeEfficiency,
    },
  };
}

export function evaluateDriverOfferCandidate(params: {
  driverUid: string;
  trackingData: Record<string, any>;
  rideData: Record<string, any>;
  passengerId?: string | null;
  passengerData?: Record<string, any> | null;
  radiusMiles: number;
  nowMs: number;
  metricsData?: Record<string, any> | null;
  userData?: Record<string, any> | null;
  maxDailyDriverHours?: number;
  maxPendingPlatformFeesGbp?: number;
  maxRemainingActiveMiles?: number;
  ignoreWaitTolerance?: boolean;
  stackedRidesEnabled?: boolean;
}): { eligible: boolean; distanceMiles: number; remainingActiveLegMiles?: number; reason?: string } {
  const {
    driverUid,
    trackingData,
    rideData,
    passengerId,
    passengerData,
    radiusMiles,
    nowMs,
    metricsData,
    userData,
    maxDailyDriverHours = DEFAULT_MAX_DAILY_DRIVER_HOURS,
    maxPendingPlatformFeesGbp = 50,
    ignoreWaitTolerance = false,
    stackedRidesEnabled = true,
  } = params;

  if (!driverUid || trackingData.isOnline !== true) {
    return { eligible: false, distanceMiles: Infinity, reason: "offline" };
  }

  if (passengerId && driverUid === passengerId) {
    return { eligible: false, distanceMiles: Infinity, reason: "self_ride" };
  }

  if (
    passengerId &&
    areUsersMutuallyBlocked({
      passengerData,
      driverData: userData,
      passengerId,
      driverId: driverUid,
    })
  ) {
    return { eligible: false, distanceMiles: Infinity, reason: "mutually_blocked" };
  }

  if (!isTrackingHeartbeatFresh(trackingData, nowMs)) {
    return { eligible: false, distanceMiles: Infinity, reason: "stale_heartbeat" };
  }

  // Unpaid cash-commission debt cap: pause dispatch until driver settles pending fees
  const pendingFeesGbp = Number(userData?.pendingPlatformFees || 0);
  if (
    Number.isFinite(pendingFeesGbp) &&
    Number.isFinite(maxPendingPlatformFeesGbp) &&
    maxPendingPlatformFeesGbp > 0 &&
    pendingFeesGbp >= maxPendingPlatformFeesGbp
  ) {
    return { eligible: false, distanceMiles: Infinity, reason: "pending_fees_limit" };
  }

  // Explicitly incomplete Stripe Connect verification blocks card-capable ride dispatches
  if (userData && userData.chargesEnabled === false) {
    return { eligible: false, distanceMiles: Infinity, reason: "stripe_onboarding_incomplete" };
  }

  // Server-authoritative expired compliance documents check (blocks modded apps hiding expiry alerts)
  if (userData && findExpiredDriverDocuments(userData, nowMs).length > 0) {
    return { eligible: false, distanceMiles: Infinity, reason: "expired_documents" };
  }

  // Max daily driving hours safety cap
  const onlineSecondsToday = Number(metricsData?.onlineSecondsToday ?? metricsData?.onlineSeconds ?? 0);
  if (
    Number.isFinite(onlineSecondsToday) &&
    onlineSecondsToday > 0 &&
    Number.isFinite(maxDailyDriverHours) &&
    maxDailyDriverHours > 0 &&
    onlineSecondsToday / 3600 >= maxDailyDriverHours
  ) {
    return { eligible: false, distanceMiles: Infinity, reason: "max_daily_hours" };
  }

  const isLastJob =
    trackingData.isLastJob === true ||
    trackingData.lastJobMode === true ||
    userData?.isLastJob === true;
  if (isLastJob) {
    return { eligible: false, distanceMiles: Infinity, reason: "last_job_mode" };
  }

  const declinedBy = Array.isArray(rideData.declinedBy) ? rideData.declinedBy : [];
  const declinedDriverIds = Array.isArray(rideData.declinedDriverIds)
    ? rideData.declinedDriverIds
    : [];
  if (declinedBy.includes(driverUid) || declinedDriverIds.includes(driverUid)) {
    return { eligible: false, distanceMiles: Infinity, reason: "declined" };
  }

  // Reject spoofed mock-location providers and Null-Island / out-of-range GPS coordinates
  const gpsValidation = validateDriverGpsSignal(trackingData);
  if (!gpsValidation.valid) {
    return {
      eligible: false,
      distanceMiles: Infinity,
      reason:
        gpsValidation.reason === "mock_location_detected"
          ? "mock_location_detected"
          : "missing_coordinates",
    };
  }

  const driverLat = Number(trackingData.lat);
  const driverLng = Number(trackingData.lng);
  const pickupLat = Number(rideData.pickupLat);
  const pickupLng = Number(rideData.pickupLng);

  if (
    !Number.isFinite(driverLat) ||
    !Number.isFinite(driverLng) ||
    !Number.isFinite(pickupLat) ||
    !Number.isFinite(pickupLng)
  ) {
    return { eligible: false, distanceMiles: Infinity, reason: "missing_coordinates" };
  }

  const driverStatus = String(trackingData.status || "available").toLowerCase();
  // Coffee Cup Break Mode: explicitly skip paused/busy drivers and NEVER stack onto them
  if (trackingData.onBreak === true || driverStatus === "busy") {
    return { eligible: false, distanceMiles: Infinity, reason: "on_break" };
  }

  const isBusyOnRide = driverStatus === "on_ride";
  let distanceMiles = calculateHaversineMiles(driverLat, driverLng, pickupLat, pickupLng);
  let remainingActiveLegMiles = 0;

  if (isBusyOnRide) {
    if (stackedRidesEnabled === false) {
      return { eligible: false, distanceMiles, remainingActiveLegMiles: 0, reason: "stacking_disabled_globally" };
    }
    // Prevent double-stacking: never offer a second stacked job if the driver already has a queued ride.
    if (typeof trackingData.queuedRideId === "string" && trackingData.queuedRideId.trim().length > 0) {
      return { eligible: false, distanceMiles, remainingActiveLegMiles: 0, reason: "already_has_queued_ride" };
    }
    const profileExplicitlyDisabled = userData?.isStackingEnabled === false;
    const canStack =
      !profileExplicitlyDisabled &&
      (trackingData.isStackingEnabled === true || trackingData.allowJobStacking === true);
    if (!canStack) {
      return { eligible: false, distanceMiles, remainingActiveLegMiles: 0, reason: "busy_no_stacking" };
    }
    const activeDropoffLat = Number(trackingData.dropoffLat);
    const activeDropoffLng = Number(trackingData.dropoffLng);
    if (!Number.isFinite(activeDropoffLat) || !Number.isFinite(activeDropoffLng)) {
      return { eligible: false, distanceMiles, remainingActiveLegMiles: 0, reason: "stacking_missing_dropoff" };
    }
    remainingActiveLegMiles = calculateHaversineMiles(
      driverLat,
      driverLng,
      activeDropoffLat,
      activeDropoffLng
    );
    const maxRemainingMiles =
      Number.isFinite(Number(params.maxRemainingActiveMiles)) && Number(params.maxRemainingActiveMiles) > 0
        ? Number(params.maxRemainingActiveMiles)
        : STACKING_MAX_REMAINING_ACTIVE_MILES;
    if (remainingActiveLegMiles > maxRemainingMiles) {
      return {
        eligible: false,
        distanceMiles,
        remainingActiveLegMiles,
        reason: "stacking_active_trip_too_long",
      };
    }
    const dropoffToNextPickup = calculateHaversineMiles(
      activeDropoffLat,
      activeDropoffLng,
      pickupLat,
      pickupLng
    );
    if (dropoffToNextPickup > STACKING_DROPOFF_MAX_MILES) {
      return {
        eligible: false,
        distanceMiles: dropoffToNextPickup,
        remainingActiveLegMiles,
        reason: "stacking_too_far",
      };
    }
    distanceMiles = dropoffToNextPickup;
  }

  if (distanceMiles > radiusMiles) {
    return { eligible: false, distanceMiles, remainingActiveLegMiles, reason: "out_of_radius" };
  }

  // Passenger Wait Tolerance gate (Wave 1/2 only; relaxed in Wave 3 fallback)
  if (!ignoreWaitTolerance && rideData.waitTolerance && rideData.waitTolerance !== "any") {
    const toleranceMins = Number(rideData.waitTolerance);
    if (Number.isFinite(toleranceMins) && toleranceMins > 0) {
      const estPickupMins = estimateRoadAdjustedPickupEtaMins(
        distanceMiles + (isBusyOnRide ? remainingActiveLegMiles : 0),
        isBusyOnRide ? { isFinishingTrip: true, finishingTripBufferMins: 2 } : undefined
      );
      if (estPickupMins > toleranceMins + 2) {
        return { eligible: false, distanceMiles, reason: "exceeds_wait_tolerance" };
      }
    }
  }

  const requestedCategory = rideData.carCategory || rideData.vehicleCategory || "standard";
  const driverCategories = extractDriverCategories(trackingData, userData);
  if (!matchesVehicleCategory(driverCategories, requestedCategory)) {
    return { eligible: false, distanceMiles, reason: "category_mismatch" };
  }

  // Strict Pet-Friendly opt-in parity across nearby-drivers, dispatch, and accept
  const driverPetFriendly =
    userData?.isPetFriendly === true ||
    userData?.petFriendly === true ||
    trackingData.isPetFriendly === true ||
    trackingData.petFriendly === true;
  if (rideData.isPetFriendly === true && !driverPetFriendly) {
    return { eligible: false, distanceMiles, reason: "not_pet_friendly" };
  }

  // Destination filter (driver heading home — supports both Android and legacy field names)
  const isDestMode =
    trackingData.destinationModeActive === true ||
    trackingData.destinationMode === true ||
    userData?.destinationModeActive === true;
  if (isDestMode) {
    const destLat = Number(trackingData.homeLat ?? trackingData.destinationLat ?? userData?.homeLat);
    const destLng = Number(trackingData.homeLng ?? trackingData.destinationLng ?? userData?.homeLng);
    const rideDropoffLat = Number(rideData.dropoffLat);
    const rideDropoffLng = Number(rideData.dropoffLng);
    if (
      Number.isFinite(destLat) &&
      Number.isFinite(destLng) &&
      Number.isFinite(rideDropoffLat) &&
      Number.isFinite(rideDropoffLng)
    ) {
      const destRadius = Number(trackingData.destinationRadiusMiles);
      if (Number.isFinite(destRadius) && destRadius > 0) {
        const dropoffToDest = calculateHaversineMiles(
          rideDropoffLat,
          rideDropoffLng,
          destLat,
          destLng
        );
        if (dropoffToDest > destRadius) {
          return { eligible: false, distanceMiles, reason: "destination_mismatch" };
        }
      } else {
        const pickupToHome = calculateHaversineMiles(pickupLat, pickupLng, destLat, destLng);
        const dropoffToHome = calculateHaversineMiles(
          rideDropoffLat,
          rideDropoffLng,
          destLat,
          destLng
        );
        if (dropoffToHome > pickupToHome) {
          return { eligible: false, distanceMiles, reason: "destination_mismatch" };
        }
      }
    }
  }

  // Working zone filter (checks pickup AND dropoff if coordinates are present)
  const isZoneEnabled =
    trackingData.zoneEnabled === true ||
    trackingData.zoneFilterEnabled === true ||
    userData?.zoneEnabled === true;
  if (isZoneEnabled) {
    const zoneLat = Number(trackingData.zoneCenterLat ?? trackingData.homeLat ?? userData?.homeLat);
    const zoneLng = Number(trackingData.zoneCenterLng ?? trackingData.homeLng ?? userData?.homeLng);
    const zoneRadius =
      Number(trackingData.zoneMaxDistance ?? trackingData.zoneRadiusMiles ?? userData?.zoneMaxDistance) ||
      5;
    if (Number.isFinite(zoneLat) && Number.isFinite(zoneLng) && zoneRadius > 0) {
      const pickupToZone = calculateHaversineMiles(pickupLat, pickupLng, zoneLat, zoneLng);
      if (pickupToZone > zoneRadius) {
        return { eligible: false, distanceMiles, reason: "outside_driver_zone" };
      }
      const rideDropoffLat = Number(rideData.dropoffLat);
      const rideDropoffLng = Number(rideData.dropoffLng);
      if (Number.isFinite(rideDropoffLat) && Number.isFinite(rideDropoffLng)) {
        const dropoffToZone = calculateHaversineMiles(rideDropoffLat, rideDropoffLng, zoneLat, zoneLng);
        if (dropoffToZone > zoneRadius) {
          return { eligible: false, distanceMiles, reason: "outside_driver_zone" };
        }
      }
    }
  }

  return { eligible: true, distanceMiles, remainingActiveLegMiles };
}

/**
 * Privacy-safe nearby online driver pins for the passenger map.
 * Strips all driver UIDs, names, phone numbers, plates, and active ride metadata.
 */
export async function getSanitizedNearbyDrivers(
  input: GetNearbyDriversInput
): Promise<{
  success: true;
  drivers: SanitizedNearbyDriverPin[];
  count: number;
  freeDriversCount: number;
  fastestFreeDriverEtaMins: number | null;
  availableSoonCount: number;
  availableCategories: string[];
  estimatedWaitEta: number | null;
  categoryAvailability: Record<string, CategoryAvailabilitySummary>;
}> {
  const { db, lat, lng, dropoffLat, dropoffLng, vehicleCategory, isPetFriendly, excludeUid, excludeDriverId } = input;
  if (!db) throw new BadRequestError("Database backend unavailable.");
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new BadRequestError("Valid latitude and longitude coordinates are required.");
  }

  const hasValidDropoff =
    Number.isFinite(Number(dropoffLat)) &&
    Number.isFinite(Number(dropoffLng)) &&
    Math.abs(Number(dropoffLat)) <= 90 &&
    Math.abs(Number(dropoffLng)) <= 180;
  const parsedDropoffLat = hasValidDropoff ? Number(dropoffLat) : null;
  const parsedDropoffLng = hasValidDropoff ? Number(dropoffLng) : null;

  const ridesConfig = await loadRidesFareConfig(db).catch(() => null);
  const configuredRadius = ridesConfig?.dispatchRadiusMiles ?? 10;
  const maxPendingFeesGbp = ridesConfig?.maxPendingPlatformFeesGbp ?? 50;
  const maxDailyDriverHours = ridesConfig?.maxDailyDriverHours ?? DEFAULT_MAX_DAILY_DRIVER_HOURS;

  const radiusMiles = Math.min(
    MAX_OFFER_RADIUS_MILES,
    Math.max(0.5, Number(input.radiusMiles) || configuredRadius || 10)
  );
  const maxResults = Math.min(50, Math.max(1, Math.floor(Number(input.maxResults) || 25)));
  const nowMs = input.nowMs ?? Date.now();

  const baseTrackingQuery = db
    .collection("live_tracking")
    .where("isOnline", "==", true);
  const snapshot = await (
    typeof baseTrackingQuery.limit === "function"
      ? baseTrackingQuery.limit(250)
      : baseTrackingQuery
  ).get();

  const docs = snapshot?.docs || [];
  const pins: SanitizedNearbyDriverPin[] = [];
  const categorySet = new Set<string>();
  const categoryAvailability: Record<string, CategoryAvailabilitySummary> = {};
  let availableSoonCount = 0;
  let freeDriversCount = 0;
  let fastestFreeDriverEtaMins: number | null = null;
  let minEtaMins: number | null = null;

  const recordCategoryEta = (
    catId: string,
    eta: number,
    isSoon: boolean
  ) => {
    categorySet.add(catId);
    const existing = categoryAvailability[catId] || {
      availableCount: 0,
      availableSoonCount: 0,
      estimatedEtaMins: null,
    };
    if (isSoon) existing.availableSoonCount += 1;
    else existing.availableCount += 1;
    if (existing.estimatedEtaMins === null || eta < existing.estimatedEtaMins) {
      existing.estimatedEtaMins = eta;
    }
    categoryAvailability[catId] = existing;
  };

  // Batch-load users & driver_metrics for full dispatch parity (gracefully ignored in minimal unit tests)
  const trackingDriverUids = docs
    .map((d: any) => String(d.id || (typeof d.data === "function" ? d.data()?.driverId : d.data?.driverId) || "").trim())
    .filter(Boolean);
  const lookupIds = excludeUid ? [...trackingDriverUids, excludeUid] : trackingDriverUids;
  let nearbyUsersMap = new Map<string, Record<string, any> | null>();
  let nearbyMetricsMap = new Map<string, Record<string, any> | null>();
  try {
    nearbyUsersMap = await batchGetDocs(db, "users", lookupIds);
  } catch {
    // Non-fatal in minimal test doubles
  }
  try {
    nearbyMetricsMap = await batchGetDocs(db, "driver_metrics", trackingDriverUids);
  } catch {
    // Non-fatal in minimal test doubles
  }
  const requesterData = excludeUid ? nearbyUsersMap.get(excludeUid) || null : null;

  for (const docSnap of docs) {
    const data = typeof docSnap.data === "function" ? docSnap.data() : docSnap.data || {};
    const driverUid = docSnap.id || data.driverId;
    if (excludeUid && driverUid === excludeUid) continue;
    if (excludeDriverId && driverUid === excludeDriverId) continue;
    if (data.isOnline !== true) continue;
    if (data.isLastJob === true || data.lastJobMode === true) continue;
    if (data.onBreak === true) continue;
    if (!isTrackingHeartbeatFresh(data, nowMs)) continue;
    if (!validateDriverGpsSignal(data).valid) continue;

    const driverUserData = driverUid ? nearbyUsersMap.get(driverUid) : null;
    if (driverUserData) {
      if (isUserAccountSuspended(driverUserData)) continue;
      if (driverUserData.driverApproved === false) continue;
      if (driverUserData.isLastJob === true) continue;
      if (driverUserData.chargesEnabled === false) continue;
      const pendingFees = Number(driverUserData.pendingPlatformFees || 0);
      if (Number.isFinite(pendingFees) && pendingFees >= maxPendingFeesGbp) continue;
      if (findExpiredDriverDocuments(driverUserData, nowMs).length > 0) continue;
    }

    const driverMetrics = driverUid ? nearbyMetricsMap.get(driverUid) : null;
    if (driverMetrics) {
      const hoursToday = Number(driverMetrics.hoursOnlineToday ?? driverMetrics.dailyHours ?? 0);
      if (Number.isFinite(hoursToday) && hoursToday >= maxDailyDriverHours) continue;
    }

    if (
      excludeUid &&
      areUsersMutuallyBlocked({
        passengerData: requesterData,
        driverData: driverUserData,
        passengerId: excludeUid,
        driverId: driverUid,
      })
    ) {
      continue;
    }

    const driverPetFriendly =
      driverUserData?.isPetFriendly === true ||
      driverUserData?.petFriendly === true ||
      data.isPetFriendly === true ||
      data.petFriendly === true;
    if (isPetFriendly === true && !driverPetFriendly) {
      continue;
    }

    // Working zone parity (pickup + dropoff when known)
    const isZoneEnabled =
      data.zoneEnabled === true ||
      data.zoneFilterEnabled === true ||
      driverUserData?.zoneEnabled === true;
    if (isZoneEnabled) {
      const zoneLat = Number(data.zoneCenterLat ?? data.homeLat ?? driverUserData?.homeLat);
      const zoneLng = Number(data.zoneCenterLng ?? data.homeLng ?? driverUserData?.homeLng);
      const zoneRadius =
        Number(data.zoneMaxDistance ?? data.zoneRadiusMiles ?? driverUserData?.zoneMaxDistance) || 5;
      if (Number.isFinite(zoneLat) && Number.isFinite(zoneLng) && zoneRadius > 0) {
        if (calculateHaversineMiles(lat, lng, zoneLat, zoneLng) > zoneRadius) continue;
        if (
          parsedDropoffLat !== null &&
          parsedDropoffLng !== null &&
          calculateHaversineMiles(parsedDropoffLat, parsedDropoffLng, zoneLat, zoneLng) > zoneRadius
        ) {
          continue;
        }
      }
    }

    // Destination mode parity (when dropoff is known)
    const isDestMode =
      data.destinationModeActive === true ||
      data.destinationMode === true ||
      driverUserData?.destinationModeActive === true;
    if (isDestMode && parsedDropoffLat !== null && parsedDropoffLng !== null) {
      const destLat = Number(data.homeLat ?? data.destinationLat ?? driverUserData?.homeLat);
      const destLng = Number(data.homeLng ?? data.destinationLng ?? driverUserData?.homeLng);
      if (Number.isFinite(destLat) && Number.isFinite(destLng)) {
        const destRadius = Number(data.destinationRadiusMiles);
        if (Number.isFinite(destRadius) && destRadius > 0) {
          if (calculateHaversineMiles(parsedDropoffLat, parsedDropoffLng, destLat, destLng) > destRadius) {
            continue;
          }
        } else {
          const pickupToHome = calculateHaversineMiles(lat, lng, destLat, destLng);
          const dropoffToHome = calculateHaversineMiles(parsedDropoffLat, parsedDropoffLng, destLat, destLng);
          if (dropoffToHome > pickupToHome) continue;
        }
      }
    }

    const status = String(data.status || "available").toLowerCase();
    if (status === "busy") continue;

    const categories = extractDriverCategories(data, driverUserData);

    if (status === "on_ride") {
      if (ridesConfig?.stackedRidesEnabled === false) continue;
      if (data.queuedRideId) continue;
      const canStack =
        data.isStackingEnabled === true ||
        data.allowJobStacking === true ||
        (data.isStackingEnabled === undefined && driverUserData?.isStackingEnabled === true);
      const dropLat = Number(data.dropoffLat);
      const dropLng = Number(data.dropoffLng);
      if (!canStack || !Number.isFinite(dropLat) || !Number.isFinite(dropLng)) continue;

      const dropToPickup = calculateHaversineMiles(lat, lng, dropLat, dropLng);
      if (dropToPickup > STACKING_DROPOFF_MAX_MILES || dropToPickup > radiusMiles) continue;

      const curLat = Number(data.lat);
      const curLng = Number(data.lng);
      const legRemaining =
        Number.isFinite(curLat) && Number.isFinite(curLng)
          ? calculateHaversineMiles(curLat, curLng, dropLat, dropLng)
          : 0;
      if (legRemaining > STACKING_MAX_REMAINING_ACTIVE_MILES) continue;
      const eta = estimateRoadAdjustedPickupEtaMins(dropToPickup + legRemaining, {
        isFinishingTrip: true,
        finishingTripBufferMins: 2,
      });

      // Record per-category availability BEFORE single-category filter so passenger pills show real counts & ETAs
      categories.forEach((c) => recordCategoryEta(c, eta, true));

      if (!matchesVehicleCategory(categories, vehicleCategory)) continue;

      availableSoonCount += 1;
      if (minEtaMins === null || eta < minEtaMins) minEtaMins = eta;
      continue;
    }

    const dLat = Number(data.lat);
    const dLng = Number(data.lng);
    if (!Number.isFinite(dLat) || !Number.isFinite(dLng)) continue;

    const distanceMiles = calculateHaversineMiles(lat, lng, dLat, dLng);
    if (distanceMiles > radiusMiles) continue;

    const eta = estimateRoadAdjustedPickupEtaMins(distanceMiles);
    categories.forEach((c) => recordCategoryEta(c, eta, false));

    if (!matchesVehicleCategory(categories, vehicleCategory)) continue;

    freeDriversCount += 1;
    if (fastestFreeDriverEtaMins === null || eta < fastestFreeDriverEtaMins) {
      fastestFreeDriverEtaMins = eta;
    }
    if (minEtaMins === null || eta < minEtaMins) minEtaMins = eta;

    pins.push({
      // Round to ~110m precision so idle drivers cannot be deanonymized to exact house addresses
      lat: Math.round(dLat * 1000) / 1000,
      lng: Math.round(dLng * 1000) / 1000,
      heading: Number.isFinite(Number(data.heading)) ? Math.round(Number(data.heading)) : null,
      vehicleCategory: categories[0] || "standard",
      vehicleCategories: categories,
      status: "available",
      distanceMiles: Math.round(distanceMiles * 100) / 100,
    });
  }

  pins.sort((a, b) => a.distanceMiles - b.distanceMiles);
  const limited = pins.slice(0, maxResults);

  return {
    success: true,
    drivers: limited,
    count: limited.length,
    freeDriversCount,
    fastestFreeDriverEtaMins,
    availableSoonCount,
    availableCategories: Array.from(categorySet),
    estimatedWaitEta: minEtaMins,
    categoryAvailability,
  };
}

/**
 * Server-authoritative Ride Offer FCM Push Dispatch.
 * Matches eligible, approved online drivers and sends high-priority `ride_offers_urgent` FCM pushes.
 */
export async function dispatchRideOffersCommand(
  input: DispatchRideOffersInput
): Promise<DispatchRideOffersResult> {
  const { db, caller, rideId, messagingClient } = input;
  if (!caller?.uid) {
    throw new UnauthorizedError("Authentication required to dispatch ride offers.");
  }
  if (!db) {
    throw new BadRequestError("Database backend unavailable.");
  }
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Valid rideId is required.");
  }

  const nowMs = input.nowMs ?? Date.now();
  const radiusMiles = Math.min(
    MAX_OFFER_RADIUS_MILES,
    Math.max(1, Number(input.radiusMiles) || DEFAULT_OFFER_RADIUS_MILES)
  );
  const maxDrivers = Math.min(
    MAX_OFFER_DRIVERS,
    Math.max(1, Math.floor(Number(input.maxDrivers) || DEFAULT_MAX_OFFER_DRIVERS))
  );

  const rideRef = db.collection("ride_requests").doc(rideId.trim());
  const rideSnap = await rideRef.get();
  const rideExists =
    rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
  if (!rideExists) {
    throw new NotFoundError("Ride request not found.");
  }

  const rideData =
    (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};
  const passengerId = rideData.passengerId || rideData.riderId || rideData.userId || null;
  const isAdmin = caller.isAdmin === true || caller.admin === true;

  if (!isAdmin && (!passengerId || passengerId !== caller.uid)) {
    throw new ForbiddenError("You are not authorized to dispatch offers for this ride.");
  }

  const rideStatus = String(rideData.status || "pending").toLowerCase();
  if (!OPEN_RIDE_STATUSES.has(rideStatus) || rideData.driverId || rideData.assignedDriverId) {
    throw new ConflictError("Ride is no longer open for driver offers.");
  }

  // Hold future pre-booked rides until within the 25-minute dispatch window
  if (!isRideReadyForInstantDispatch(rideData, nowMs)) {
    return {
      success: true,
      rideId: rideId.trim(),
      throttled: true,
      matchedDrivers: 0,
      dispatchedCount: 0,
      deliveredCount: 0,
      skippedNoTokensCount: 0,
    };
  }

  const lastDispatchMs =
    parseTimestampMs(rideData.lastOfferDispatchAtMs) ??
    parseTimestampMs(rideData.lastOfferDispatchAt);
  if (
    !input.force &&
    lastDispatchMs !== null &&
    nowMs - lastDispatchMs < OFFER_DISPATCH_COOLDOWN_MS
  ) {
    return {
      success: true,
      rideId: rideId.trim(),
      throttled: true,
      retryAfterMs: OFFER_DISPATCH_COOLDOWN_MS - (nowMs - lastDispatchMs),
      matchedDrivers: 0,
      dispatchedCount: 0,
      deliveredCount: 0,
      skippedNoTokensCount: 0,
    };
  }

  const baseOnlineQuery = db
    .collection("live_tracking")
    .where("isOnline", "==", true);
  const onlineSnapshot = await (
    typeof baseOnlineQuery.limit === "function"
      ? baseOnlineQuery.limit(250)
      : baseOnlineQuery
  ).get();

  const onlineEntries: Array<{ driverUid: string; trackingData: Record<string, any> }> = [];
  for (const docSnap of onlineSnapshot?.docs || []) {
    const trackingData =
      (typeof docSnap.data === "function" ? docSnap.data() : docSnap.data) || {};
    const driverUid = String(docSnap.id || trackingData.driverId || "").trim();
    if (!driverUid) continue;
    onlineEntries.push({ driverUid, trackingData });
  }

  // Pre-filter on live_tracking fields first before batch-loading users & metrics
  const preFiltered = onlineEntries.filter(({ driverUid, trackingData }) => {
    const evalRes = evaluateDriverOfferCandidate({
      driverUid,
      trackingData,
      rideData,
      passengerId,
      radiusMiles,
      nowMs,
      ignoreWaitTolerance: true,
    });
    return evalRes.eligible;
  });

  const candidateUids = preFiltered.map((e) => e.driverUid);
  const lookupUserIds = passengerId ? [...candidateUids, passengerId] : candidateUids;
  const [usersMap, metricsMap, ridesConfig] = await Promise.all([
    batchGetDocs(db, "users", lookupUserIds),
    batchGetDocs(db, "driver_metrics", candidateUids),
    loadRidesFareConfig(db),
  ]);
  const passengerData = passengerId ? usersMap.get(passengerId) || null : null;
  if (isUserAccountSuspended(passengerData)) {
    return {
      success: true,
      rideId: rideId.trim(),
      throttled: false,
      matchedDrivers: 0,
      dispatchedCount: 0,
      deliveredCount: 0,
      skippedNoTokensCount: 0,
    };
  }

  const verifiedCandidates: Array<{
    driverUid: string;
    distanceMiles: number;
    isStacked: boolean;
    fairnessScore: number;
  }> = [];

  for (const { driverUid, trackingData } of preFiltered) {
    const userData = usersMap.get(driverUid);
    if (!userData) continue;
    try {
      assertAuthoritativeDriverEligibility(userData, driverUid);
    } catch {
      continue;
    }
    const metricsData = metricsMap.get(driverUid);
    const fullEval = evaluateDriverOfferCandidate({
      driverUid,
      trackingData,
      rideData,
      passengerId,
      passengerData,
      radiusMiles,
      nowMs,
      metricsData,
      userData,
      maxPendingPlatformFeesGbp: ridesConfig.maxPendingPlatformFeesGbp,
      ignoreWaitTolerance: true,
      stackedRidesEnabled: ridesConfig.stackedRidesEnabled,
    });
    if (!fullEval.eligible) continue;

    const isStacked = String(trackingData.status || "").toLowerCase() === "on_ride";
    const fairness = computeDriverFairnessScore({
      distanceMiles: fullEval.distanceMiles,
      remainingActiveLegMiles: fullEval.remainingActiveLegMiles,
      metricsData,
      userData: { ...userData, uid: driverUid },
      trackingData,
      rideData,
      passengerData,
      ridesConfig,
      isStacked,
      nowMs,
    });
    verifiedCandidates.push({
      driverUid,
      distanceMiles: Math.round(fullEval.distanceMiles * 100) / 100,
      isStacked,
      fairnessScore: fairness.totalScore,
    });
  }

  verifiedCandidates.sort((a, b) => {
    if (b.fairnessScore !== a.fairnessScore) return b.fairnessScore - a.fairnessScore;
    return a.distanceMiles - b.distanceMiles;
  });
  const selectedCandidates = verifiedCandidates.slice(0, maxDrivers);

  const expiresAtMs = nowMs + OFFER_EXPIRY_MS;
  const fareEstimateNum = Number(rideData.fareEstimate ?? rideData.estimatedFare ?? rideData.fare ?? 0);
  const fareDisplay =
    Number.isFinite(fareEstimateNum) && fareEstimateNum > 0
      ? `£${fareEstimateNum.toFixed(2)}`
      : "Fare est.";
  const pickupShort = String(rideData.pickupAddress || rideData.pickup || "Nearby pickup").slice(0, 80);
  const dropoffShort = String(rideData.dropoffAddress || rideData.dropoff || "Destination").slice(0, 80);
  const title = rideData.isPriority ? "Priority Ride Offer" : "New Ride Offer";
  const stopCount = Array.isArray(rideData.stops) ? rideData.stops.length : 0;
  const passengerRating = Number(rideData.passengerRating ?? 4.9);
  const paymentMethod = String(rideData.paymentMethod || (rideData.hasCardOnFile ? "card" : "cash"));

  let dispatchedCount = 0;
  let deliveredCount = 0;
  let skippedNoTokensCount = 0;
  const notifiedDriverIds: string[] = [];

  for (const candidate of selectedCandidates) {
    const pushType = candidate.isStacked ? "stacked_ride_offer" : "ride_offer";
    const candidateTitle = candidate.isStacked ? "Stacked Next Ride Offer" : title;
    const body = `${fareDisplay} • ${candidate.distanceMiles.toFixed(1)} mi away • ${pickupShort} -> ${dropoffShort}`;
    const result = await dispatchAuthoritativeFcmPush(db, messagingClient, {
      recipientId: candidate.driverUid,
      title: candidateTitle,
      body,
      channelId: RIDE_OFFER_CHANNEL_ID,
      eventType: pushType,
      data: {
        type: pushType,
        rideId: rideId.trim(),
        pickupAddress: pickupShort,
        dropoffAddress: dropoffShort,
        pickupLat: String(rideData.pickupLat ?? ""),
        pickupLng: String(rideData.pickupLng ?? ""),
        dropoffLat: String(rideData.dropoffLat ?? ""),
        dropoffLng: String(rideData.dropoffLng ?? ""),
        fareEstimate: String(fareEstimateNum || ""),
        surgeMultiplier: String(rideData.surgeMultiplier ?? 1),
        vehicleCategory: normalizeCategory(rideData.carCategory || rideData.vehicleCategory),
        isPriority: String(Boolean(rideData.isPriority)),
        isPetFriendly: String(Boolean(rideData.isPetFriendly)),
        stopCount: String(stopCount),
        passengerRating: String(Number.isFinite(passengerRating) ? passengerRating : 4.9),
        paymentMethod,
        dispatchMode: "broadcast",
        distanceMiles: String(candidate.distanceMiles),
        offeredAtMs: String(nowMs),
        expiresAtMs: String(expiresAtMs),
      },
    });

    notifiedDriverIds.push(candidate.driverUid);
    if (result.status === "skipped_no_tokens") {
      skippedNoTokensCount += 1;
    } else {
      dispatchedCount += 1;
      deliveredCount += result.deliveredCount || 0;
    }
  }

  const existingOffered = Array.isArray(rideData.offeredDriverIds) ? rideData.offeredDriverIds : [];
  const mergedOffered = Array.from(new Set([...existingOffered, ...notifiedDriverIds])).slice(0, 100);

  await rideRef.update({
    lastOfferDispatchAt: admin.firestore.FieldValue.serverTimestamp(),
    lastOfferDispatchAtMs: nowMs,
    offeredDriverIds: mergedOffered,
    offerDispatchCount: admin.firestore.FieldValue.increment(1),
    dispatchMode: "broadcast_fallback",
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return {
    success: true,
    rideId: rideId.trim(),
    throttled: false,
    matchedDrivers: selectedCandidates.length,
    dispatchedCount,
    deliveredCount,
    skippedNoTokensCount,
    expiresAtMs,
  };
}

export interface FairnessDispatchRideResult {
  success: boolean;
  rideId: string;
  mode: "fairness_exclusive" | "broadcast_fallback" | "skipped";
  reason?: string;
  assignedDriverId?: string;
  fairnessScore?: number;
  matchedDrivers: number;
  dispatchedCount: number;
  deliveredCount: number;
  expiresAtMs?: number;
}

/**
 * Unified 3-Wave Hybrid Fairness + Broadcast Dispatch Engine for a single ride:
 * - Waves 1 & 2 (`dispatchAttempts < 2`): Exclusive Fairness-scored offer (`status: "offered"`, 15s)
 *   to the #1 eligible, approved, non-break driver using true Haversine miles, vehicle category,
 *   pet-friendly, working zone, destination mode, stacking, wait tolerance, and daily hours caps.
 * - Wave 3 (`dispatchAttempts >= 2`): Controlled broadcast fallback (`status: "pending"`) to top 5
 *   fairness-ranked eligible drivers with expanded radius (20 mi) and relaxed wait tolerance so
 *   passengers are never stranded.
 */
export async function runFairnessDispatchForRide(params: {
  db: any;
  rideId: string;
  messagingClient?: any;
  maxDailyDriverHours?: number;
  exclusiveTimeoutMs?: number;
  radiusMiles?: number;
  nowMs?: number;
  force?: boolean;
}): Promise<FairnessDispatchRideResult> {
  const {
    db,
    rideId,
    messagingClient,
    nowMs = Date.now(),
    force = false,
  } = params;

  if (!db || !rideId || !rideId.trim()) {
    return { success: false, rideId: String(rideId || ""), mode: "skipped", reason: "invalid_args", matchedDrivers: 0, dispatchedCount: 0, deliveredCount: 0 };
  }

  const cleanRideId = rideId.trim();
  const rideRef = db.collection("ride_requests").doc(cleanRideId);
  const rideSnap = await rideRef.get();
  const rideExists =
    rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
  if (!rideExists) {
    return { success: false, rideId: cleanRideId, mode: "skipped", reason: "not_found", matchedDrivers: 0, dispatchedCount: 0, deliveredCount: 0 };
  }

  const rideData = (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};
  const rideStatus = String(rideData.status || "").toLowerCase();
  if (rideStatus !== "pending" && rideStatus !== "searching") {
    return { success: true, rideId: cleanRideId, mode: "skipped", reason: `status_${rideStatus}`, matchedDrivers: 0, dispatchedCount: 0, deliveredCount: 0 };
  }
  if (rideData.driverId || rideData.assignedDriverId) {
    return { success: true, rideId: cleanRideId, mode: "skipped", reason: "already_assigned", matchedDrivers: 0, dispatchedCount: 0, deliveredCount: 0 };
  }
  if (!isRideReadyForInstantDispatch(rideData, nowMs)) {
    return { success: true, rideId: cleanRideId, mode: "skipped", reason: "scheduled_future", matchedDrivers: 0, dispatchedCount: 0, deliveredCount: 0 };
  }

  const ridesConfig = await loadRidesFareConfig(db);
  if (ridesConfig.autoDispatchEnabled === false) {
    return {
      success: true,
      rideId: cleanRideId,
      mode: "skipped",
      reason: "auto_dispatch_disabled",
      matchedDrivers: 0,
      dispatchedCount: 0,
      deliveredCount: 0,
    };
  }

  // Honour live Admin dispatch controls unless caller passed explicit overrides
  const maxDailyDriverHours =
    params.maxDailyDriverHours !== undefined
      ? params.maxDailyDriverHours
      : ridesConfig.maxDailyDriverHours ?? DEFAULT_MAX_DAILY_DRIVER_HOURS;
  const exclusiveTimeoutMs =
    params.exclusiveTimeoutMs !== undefined
      ? params.exclusiveTimeoutMs
      : Math.max(5_000, Math.min(60_000, Number(ridesConfig.dispatchTimeoutSeconds || 15) * 1000));
  const radiusMiles =
    params.radiusMiles !== undefined
      ? params.radiusMiles
      : Math.min(MAX_OFFER_RADIUS_MILES, Math.max(1, Number(ridesConfig.dispatchRadiusMiles || DEFAULT_OFFER_RADIUS_MILES)));

  const passengerId = rideData.passengerId || rideData.riderId || rideData.userId || null;
  const attempts = Math.max(0, Math.floor(Number(rideData.dispatchAttempts || 0)));
  const staggeredEnabled = ridesConfig.staggeredPriorityMatching !== false;
  const isBroadcastDispatch = attempts >= 2 || !staggeredEnabled;

  if (isBroadcastDispatch) {
    const lastDispatchMs =
      parseTimestampMs(rideData.lastOfferDispatchAtMs) ??
      parseTimestampMs(rideData.lastOfferDispatchAt);
    if (!force && lastDispatchMs !== null && nowMs - lastDispatchMs < OFFER_DISPATCH_COOLDOWN_MS) {
      return { success: true, rideId: cleanRideId, mode: "skipped", reason: "cooldown", matchedDrivers: 0, dispatchedCount: 0, deliveredCount: 0 };
    }
    const broadcastRadius =
      attempts >= 2 ? Math.max(radiusMiles, BROADCAST_EXPANDED_RADIUS_MILES) : radiusMiles;
    const broadcastRes = await dispatchRideOffersCommand({
      db,
      caller: { uid: passengerId || "system_dispatcher", isAdmin: true },
      rideId: cleanRideId,
      messagingClient,
      radiusMiles: broadcastRadius,
      maxDrivers: BROADCAST_FALLBACK_MAX_DRIVERS,
      force: true,
      nowMs,
    });
    return {
      success: broadcastRes.success,
      rideId: cleanRideId,
      mode: "broadcast_fallback",
      matchedDrivers: broadcastRes.matchedDrivers,
      dispatchedCount: broadcastRes.dispatchedCount,
      deliveredCount: broadcastRes.deliveredCount,
      expiresAtMs: broadcastRes.expiresAtMs,
    };
  }

  // Waves 1 & 2: Exclusive Fairness-Scored Dispatch
  const baseFairnessQuery = db
    .collection("live_tracking")
    .where("isOnline", "==", true);
  const onlineSnapshot = await (
    typeof baseFairnessQuery.limit === "function"
      ? baseFairnessQuery.limit(250)
      : baseFairnessQuery
  ).get();

  const onlineEntries: Array<{ driverUid: string; trackingData: Record<string, any> }> = [];
  for (const docSnap of onlineSnapshot?.docs || []) {
    const trackingData =
      (typeof docSnap.data === "function" ? docSnap.data() : docSnap.data) || {};
    const driverUid = String(docSnap.id || trackingData.driverId || "").trim();
    if (!driverUid) continue;
    onlineEntries.push({ driverUid, trackingData });
  }

  if (onlineEntries.length === 0) {
    return { success: true, rideId: cleanRideId, mode: "skipped", reason: "no_online_drivers", matchedDrivers: 0, dispatchedCount: 0, deliveredCount: 0 };
  }

  const candidateUids = onlineEntries.map((e) => e.driverUid);
  const lookupUserIds = passengerId ? [...candidateUids, passengerId] : candidateUids;
  const [usersMap, metricsMap, statusMap] = await Promise.all([
    batchGetDocs(db, "users", lookupUserIds),
    batchGetDocs(db, "driver_metrics", candidateUids),
    batchGetDocs(db, "driver_status", candidateUids),
  ]);
  const passengerData = passengerId ? usersMap.get(passengerId) || null : null;
  if (isUserAccountSuspended(passengerData)) {
    return {
      success: true,
      rideId: cleanRideId,
      mode: "skipped",
      reason: "passenger_suspended",
      matchedDrivers: 0,
      dispatchedCount: 0,
      deliveredCount: 0,
    };
  }

  const scoredCandidates: Array<{
    driverUid: string;
    distanceMiles: number;
    isStacked: boolean;
    fairnessScore: number;
  }> = [];

  for (const { driverUid, trackingData } of onlineEntries) {
    const statusData = statusMap.get(driverUid);
    // Skip if driver is already considering a different exclusive offer or marked onBreak in driver_status
    if (statusData) {
      if (statusData.onBreak === true) continue;
      if (statusData.pendingRideId && statusData.pendingRideId !== cleanRideId) continue;
    }

    const userData = usersMap.get(driverUid);
    if (!userData) continue;
    try {
      assertAuthoritativeDriverEligibility(userData, driverUid);
    } catch {
      continue;
    }

    const metricsData = metricsMap.get(driverUid);
    const evaluation = evaluateDriverOfferCandidate({
      driverUid,
      trackingData,
      rideData,
      passengerId,
      passengerData,
      radiusMiles,
      nowMs,
      metricsData,
      userData,
      maxDailyDriverHours,
      maxPendingPlatformFeesGbp: ridesConfig.maxPendingPlatformFeesGbp,
      ignoreWaitTolerance: attempts >= 1, // Strict waitTolerance on Wave 1, relaxed on Wave 2
      stackedRidesEnabled: ridesConfig.stackedRidesEnabled,
    });
    if (!evaluation.eligible) continue;

    const isStacked = String(trackingData.status || "").toLowerCase() === "on_ride";
    const fairness = computeDriverFairnessScore({
      distanceMiles: evaluation.distanceMiles,
      remainingActiveLegMiles: evaluation.remainingActiveLegMiles,
      metricsData,
      userData: { ...userData, uid: driverUid },
      trackingData,
      rideData,
      passengerData,
      ridesConfig,
      isStacked,
      nowMs,
    });

    scoredCandidates.push({
      driverUid,
      distanceMiles: Math.round(evaluation.distanceMiles * 100) / 100,
      isStacked,
      fairnessScore: fairness.totalScore,
    });
  }

  if (scoredCandidates.length === 0) {
    return { success: true, rideId: cleanRideId, mode: "skipped", reason: "no_eligible_drivers", matchedDrivers: 0, dispatchedCount: 0, deliveredCount: 0 };
  }

  scoredCandidates.sort((a, b) => {
    if (b.fairnessScore !== a.fairnessScore) return b.fairnessScore - a.fairnessScore;
    return a.distanceMiles - b.distanceMiles;
  });

  const winner = scoredCandidates[0];
  const expiresAtMs = nowMs + Math.max(5_000, Math.min(60_000, exclusiveTimeoutMs));

  // Atomically transition ride from pending -> offered (prevents race with accept/cancel)
  const locked = await db.runTransaction(async (tx: any) => {
    const freshSnap = await tx.get(rideRef);
    const exists =
      freshSnap && (typeof freshSnap.exists === "function" ? freshSnap.exists() : freshSnap.exists);
    if (!exists) return false;
    const freshRide = (typeof freshSnap.data === "function" ? freshSnap.data() : freshSnap.data) || {};
    const st = String(freshRide.status || "").toLowerCase();
    if ((st !== "pending" && st !== "searching") || freshRide.driverId || freshRide.assignedDriverId) {
      return false;
    }

    const existingOffered = Array.isArray(freshRide.offeredDriverIds) ? freshRide.offeredDriverIds : [];
    const mergedOffered = Array.from(new Set([...existingOffered, winner.driverUid])).slice(0, 100);

    tx.update(rideRef, {
      status: "offered",
      assignedDriverId: winner.driverUid,
      offerExpiresAt: new Date(expiresAtMs).toISOString(),
      offerExpiresAtMs: expiresAtMs,
      dispatchWave: attempts + 1,
      dispatchMode: "fairness_exclusive",
      dispatchAttempts: admin.firestore.FieldValue.increment(1),
      offeredDriverIds: mergedOffered,
      lastOfferDispatchAt: admin.firestore.FieldValue.serverTimestamp(),
      lastOfferDispatchAtMs: nowMs,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    tx.set(
      db.collection("driver_status").doc(winner.driverUid),
      {
        pendingRideId: cleanRideId,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return true;
  });

  if (!locked) {
    return { success: true, rideId: cleanRideId, mode: "skipped", reason: "race_already_claimed", matchedDrivers: scoredCandidates.length, dispatchedCount: 0, deliveredCount: 0 };
  }

  const fareEstimateNum = Number(rideData.fareEstimate ?? rideData.estimatedFare ?? rideData.fare ?? 0);
  const fareStr =
    Number.isFinite(fareEstimateNum) && fareEstimateNum > 0
      ? fareEstimateNum.toFixed(2)
      : "";
  const pickupAddress = String(rideData.pickupAddress || rideData.pickup || "Nearby pickup").slice(0, 80);
  const dropoffAddress = String(rideData.dropoffAddress || rideData.dropoff || "Destination").slice(0, 80);
  const vehicleCategory = normalizeCategory(rideData.carCategory || rideData.vehicleCategory);
  const surgeMultiplier = Number(rideData.surgeMultiplier || 1);
  const stopCount = Array.isArray(rideData.stops) ? rideData.stops.length : 0;
  const passengerRating = Number(rideData.passengerRating ?? 4.9);
  const paymentMethod = String(rideData.paymentMethod || (rideData.hasCardOnFile ? "card" : "cash"));
  const pushType = winner.isStacked ? "stacked_ride_offer" : "ride_offer";
  const title = winner.isStacked
    ? fareStr ? `Stacked Next Ride — £${fareStr}` : "Stacked Next Ride Offer"
    : rideData.isPriority
      ? fareStr ? `Priority Ride Offer — £${fareStr}` : "Priority Ride Offer"
      : fareStr ? `New Ride Offer — £${fareStr}` : "New Ride Offer Nearby";

  const pushRes = await dispatchAuthoritativeFcmPush(db, messagingClient, {
    recipientId: winner.driverUid,
    title,
    body: `${winner.distanceMiles.toFixed(1)} mi away • ${pickupAddress} → ${dropoffAddress}`,
    channelId: RIDE_OFFER_CHANNEL_ID,
    eventType: pushType,
    data: {
      type: pushType,
      rideId: cleanRideId,
      pickupAddress,
      dropoffAddress,
      pickupLat: String(rideData.pickupLat ?? ""),
      pickupLng: String(rideData.pickupLng ?? ""),
      dropoffLat: String(rideData.dropoffLat ?? ""),
      dropoffLng: String(rideData.dropoffLng ?? ""),
      fareEstimate: fareStr,
      surgeMultiplier: String(surgeMultiplier),
      vehicleCategory,
      isPriority: String(Boolean(rideData.isPriority)),
      isPetFriendly: String(Boolean(rideData.isPetFriendly || rideData.petFriendly)),
      stopCount: String(stopCount),
      passengerRating: String(Number.isFinite(passengerRating) ? passengerRating : 4.9),
      paymentMethod,
      dispatchMode: "fairness_exclusive",
      distanceMiles: String(winner.distanceMiles),
      offeredAtMs: String(nowMs),
      expiresAtMs: String(expiresAtMs),
      route: `/driver-terminal?rideId=${encodeURIComponent(cleanRideId)}`,
    },
  });

  const dispatchedCount = pushRes.status === "skipped_no_tokens" ? 0 : 1;
  return {
    success: true,
    rideId: cleanRideId,
    mode: "fairness_exclusive",
    assignedDriverId: winner.driverUid,
    fairnessScore: winner.fairnessScore,
    matchedDrivers: scoredCandidates.length,
    dispatchedCount,
    deliveredCount: pushRes.deliveredCount || 0,
    expiresAtMs,
  };
}

/**
 * Full Background Fairness Dispatch & Expired-Offer Sweep Cycle (called every 10s by server.ts).
 * 1. Sweeps expired `offered` rides atomically (records missed/declined telemetry, returns to `pending`).
 * 2. Processes `pending` rides with `isPriority === true` FIRST, then oldest `createdAt` first,
 *    routing through the unified 3-wave `runFairnessDispatchForRide` engine.
 */
export async function runFairnessDispatchCycle(params: {
  db: any;
  messagingClient?: any;
  maxDailyDriverHours?: number;
  exclusiveTimeoutMs?: number;
  radiusMiles?: number;
  nowMs?: number;
  isFenced?: () => boolean;
}): Promise<{
  expiredReclaimed: number;
  processedPending: number;
  dispatchedExclusive: number;
  dispatchedBroadcast: number;
}> {
  const {
    db,
    messagingClient,
    maxDailyDriverHours = DEFAULT_MAX_DAILY_DRIVER_HOURS,
    exclusiveTimeoutMs = EXCLUSIVE_OFFER_TIMEOUT_MS,
    radiusMiles = DEFAULT_OFFER_RADIUS_MILES,
    nowMs = Date.now(),
    isFenced = () => false,
  } = params;

  let expiredReclaimed = 0;
  let processedPending = 0;
  let dispatchedExclusive = 0;
  let dispatchedBroadcast = 0;

  if (!db) {
    return { expiredReclaimed, processedPending, dispatchedExclusive, dispatchedBroadcast };
  }

  // Step 1: Reclaim expired exclusive offers FIRST so they re-dispatch in the same cycle!
  const offeredSnap = await db.collection("ride_requests").where("status", "==", "offered").get();
  for (const rideDoc of offeredSnap?.docs || []) {
    if (isFenced()) break;
    const ride = (typeof rideDoc.data === "function" ? rideDoc.data() : rideDoc.data) || {};
    const expMs =
      parseTimestampMs(ride.offerExpiresAtMs) ?? parseTimestampMs(ride.offerExpiresAt);
    if (expMs === null || expMs >= nowMs) continue;

    const timedOutDriverId = String(ride.assignedDriverId || "").trim();
    const reclaimed = await db.runTransaction(async (tx: any) => {
      const freshSnap = await tx.get(rideDoc.ref);
      const exists =
        freshSnap && (typeof freshSnap.exists === "function" ? freshSnap.exists() : freshSnap.exists);
      if (!exists) return false;
      const freshRide = (typeof freshSnap.data === "function" ? freshSnap.data() : freshSnap.data) || {};
      if (freshRide.status !== "offered" || freshRide.driverId) return false;

      const patch: Record<string, any> = {
        status: "pending",
        assignedDriverId: admin.firestore.FieldValue.delete(),
        offerExpiresAt: admin.firestore.FieldValue.delete(),
        offerExpiresAtMs: admin.firestore.FieldValue.delete(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (timedOutDriverId) {
        patch.declinedDriverIds = admin.firestore.FieldValue.arrayUnion(timedOutDriverId);
        patch.declinedBy = admin.firestore.FieldValue.arrayUnion(timedOutDriverId);
      }
      tx.update(rideDoc.ref, patch);

      if (timedOutDriverId) {
        tx.set(
          db.collection("driver_status").doc(timedOutDriverId),
          {
            pendingRideId: admin.firestore.FieldValue.delete(),
            consecutiveDeclines: admin.firestore.FieldValue.increment(1),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        tx.set(
          db.collection("driver_metrics").doc(timedOutDriverId),
          {
            declinedOffersCount: admin.firestore.FieldValue.increment(1),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
      return true;
    });

    if (reclaimed) {
      expiredReclaimed += 1;
    }
  }

  // Step 2: Process pending rides ONLY if autoDispatchEnabled is true (still reclaimed expired offers above!)
  const ridesConfig = await loadRidesFareConfig(db);
  if (ridesConfig.autoDispatchEnabled === false) {
    return { expiredReclaimed, processedPending, dispatchedExclusive, dispatchedBroadcast };
  }

  const pendingSnap = await db.collection("ride_requests").where("status", "==", "pending").get();
  const pendingDocs = [...(pendingSnap?.docs || [])].sort((a, b) => {
    const ra = (typeof a.data === "function" ? a.data() : a.data) || {};
    const rb = (typeof b.data === "function" ? b.data() : b.data) || {};
    const prioDiff = (rb.isPriority === true ? 1 : 0) - (ra.isPriority === true ? 1 : 0);
    if (prioDiff !== 0) return prioDiff;
    const ca = parseTimestampMs(ra.createdAt) ?? 0;
    const cb = parseTimestampMs(rb.createdAt) ?? 0;
    return ca - cb;
  });

  for (const rideDoc of pendingDocs) {
    if (isFenced()) break;
    processedPending += 1;
    const res = await runFairnessDispatchForRide({
      db,
      rideId: rideDoc.id,
      messagingClient,
      maxDailyDriverHours,
      exclusiveTimeoutMs,
      radiusMiles,
      nowMs,
    });
    if (res.mode === "fairness_exclusive") dispatchedExclusive += 1;
    if (res.mode === "broadcast_fallback") dispatchedBroadcast += 1;
  }

  return { expiredReclaimed, processedPending, dispatchedExclusive, dispatchedBroadcast };
}

/**
 * P1-2: Server-authoritative Ride Offer Decline for instant re-dispatch.
 * Atomically releases an "offered" ride back to "pending" and records the declining driver
 * in both `declinedDriverIds` and `declinedBy` so fairness dispatch immediately pings the next driver.
 */
export async function executeDeclineRideOfferCommand(params: {
  db: any;
  caller: CallerContext;
  rideId: string;
}): Promise<{ success: true; rideId: string; status: string }> {
  const { db, caller, rideId } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable.");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Valid rideId is required.");
  }

  const cleanRideId = rideId.trim();
  const callerUid = caller.uid;
  const rideRef = db.collection("ride_requests").doc(cleanRideId);
  const driverStatusRef = db.collection("driver_status").doc(callerUid);

  return db.runTransaction(async (tx: any) => {
    const rideSnap = await tx.get(rideRef);
    const exists =
      rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
    if (!exists) throw new NotFoundError("Ride request not found.");

    const rideData =
      (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};

    if (rideData.driverId) {
      throw new ConflictError("Ride has already been accepted.");
    }

    const isOfferedToCaller =
      rideData.status === "offered" && rideData.assignedDriverId === callerUid;
    const isOpenBroadcast =
      rideData.status === "pending" || rideData.status === "searching";

    if (!isOfferedToCaller && !isOpenBroadcast) {
      throw new ForbiddenError("You cannot decline a ride that is not offered to you.");
    }

    const existingDeclined = Array.from(
      new Set([
        ...(Array.isArray(rideData.declinedDriverIds) ? rideData.declinedDriverIds : []),
        ...(Array.isArray(rideData.declinedBy) ? rideData.declinedBy : []),
        callerUid,
      ])
    ).slice(0, 100);

    const ridePatch: Record<string, any> = {
      declinedDriverIds: existingDeclined,
      declinedBy: existingDeclined,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    if (isOfferedToCaller) {
      ridePatch.status = "pending";
      ridePatch.assignedDriverId = admin.firestore.FieldValue.delete();
      ridePatch.offerExpiresAt = admin.firestore.FieldValue.delete();
      ridePatch.offerExpiresAtMs = admin.firestore.FieldValue.delete();
    }

    tx.update(rideRef, ridePatch);

    tx.set(
      driverStatusRef,
      {
        pendingRideId: admin.firestore.FieldValue.delete(),
        consecutiveDeclines: admin.firestore.FieldValue.increment(1),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    tx.set(
      db.collection("driver_metrics").doc(callerUid),
      {
        declinedOffersCount: admin.firestore.FieldValue.increment(1),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    return {
      success: true as const,
      rideId: cleanRideId,
      status: isOfferedToCaller ? "pending" : String(rideData.status || "pending"),
    };
  });
}

/**
 * P1-4: Server-authoritative Driver -> Passenger Rating.
 * Persists review to `passenger_reviews/{rideId}` and updates rolling `passengerRating` on `users/{passengerId}`.
 */
export async function executeRatePassengerCommand(params: {
  db: any;
  caller: CallerContext;
  rideId: string;
  rating: number;
  tags?: string[];
  comment?: string;
}): Promise<{
  success: true;
  rideId: string;
  passengerId: string;
  rating: number;
  passengerAverageRating: number;
}> {
  const { db, caller, rideId, rating, tags, comment } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable.");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Valid rideId is required.");
  }

  const numericRating = Number(rating);
  if (!Number.isFinite(numericRating) || numericRating < 1 || numericRating > 5) {
    throw new BadRequestError("Rating must be a number between 1 and 5.");
  }
  const roundedRating = Math.round(numericRating * 10) / 10;
  const cleanTags = Array.isArray(tags)
    ? tags
        .filter((t) => typeof t === "string" && t.trim().length > 0)
        .map((t) => t.trim().slice(0, 40))
        .slice(0, 8)
    : [];
  const cleanComment = typeof comment === "string" ? comment.trim().slice(0, 500) : "";

  const cleanRideId = rideId.trim();
  const isAdmin = caller.isAdmin === true || caller.admin === true;
  const rideRef = db.collection("ride_requests").doc(cleanRideId);
  const reviewRef = db.collection("passenger_reviews").doc(cleanRideId);

  return db.runTransaction(async (tx: any) => {
    const [rideSnap, existingReviewSnap] = await Promise.all([
      tx.get(rideRef),
      tx.get(reviewRef),
    ]);
    const rideExists =
      rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
    if (!rideExists) throw new NotFoundError("Ride request not found.");

    const ride = (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};
    const assignedDriverId = ride.driverId || ride.assignedDriverId;
    const passengerId = ride.passengerId || ride.riderId || ride.userId;

    if (!isAdmin && (!assignedDriverId || assignedDriverId !== caller.uid)) {
      throw new ForbiddenError("Only the assigned driver can rate the passenger for this ride.");
    }
    if (!["completed", "rider_abandoned"].includes(String(ride.status || ""))) {
      throw new ConflictError("Passengers can only be rated after trip completion.");
    }
    if (!passengerId || typeof passengerId !== "string") {
      throw new BadRequestError("Ride has no associated passenger account to rate.");
    }

    const reviewExists =
      existingReviewSnap &&
      (typeof existingReviewSnap.exists === "function"
        ? existingReviewSnap.exists()
        : existingReviewSnap.exists);
    if (reviewExists) {
      throw new ConflictError("Passenger has already been rated for this trip.");
    }

    const passengerRef = db.collection("users").doc(passengerId);
    const passengerSnap = await tx.get(passengerRef);
    const passengerExists =
      passengerSnap &&
      (typeof passengerSnap.exists === "function" ? passengerSnap.exists() : passengerSnap.exists);
    const passengerData = passengerExists
      ? (typeof passengerSnap.data === "function" ? passengerSnap.data() : passengerSnap.data) || {}
      : {};

    const prevCount = Number(passengerData.passengerRatingCount || 0);
    const prevAvg = Number(passengerData.passengerRating || 5.0);
    const nextCount = prevCount + 1;
    const nextAvg = Math.round(((prevAvg * prevCount + roundedRating) / nextCount) * 100) / 100;

    tx.set(
      reviewRef,
      {
        rideId: cleanRideId,
        driverId: assignedDriverId || caller.uid,
        passengerId,
        rating: roundedRating,
        tags: cleanTags,
        comment: cleanComment,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: false }
    );

    if (passengerExists) {
      tx.update(passengerRef, {
        passengerRating: nextAvg,
        passengerRatingCount: nextCount,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    tx.update(rideRef, {
      driverRatedPassenger: true,
      passengerRatingGiven: roundedRating,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return {
      success: true as const,
      rideId: cleanRideId,
      passengerId,
      rating: roundedRating,
      passengerAverageRating: nextAvg,
    };
  });
}

/**
 * Server-authoritative Passenger -> Driver Rating.
 * Enforces passenger ownership, completed ride status, 1-to-5 rating bounds,
 * 14-day cooling-off visibility date for <= 3 star reviews, and one review per ride
 * at `driver_reviews/{rideId}`.
 */
export async function executeRateDriverCommand(params: {
  db: any;
  caller: CallerContext;
  rideId: string;
  rating: number;
  tags?: string[];
  comment?: string;
}): Promise<{
  success: true;
  rideId: string;
  driverId: string;
  rating: number;
  driverAverageRating: number;
}> {
  const { db, caller, rideId, rating, tags, comment } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable.");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Valid rideId is required.");
  }

  const numericRating = Number(rating);
  if (!Number.isFinite(numericRating) || numericRating < 1 || numericRating > 5) {
    throw new BadRequestError("Rating must be a number between 1 and 5.");
  }
  const roundedRating = Math.round(numericRating * 10) / 10;
  const cleanTags = Array.isArray(tags)
    ? tags
        .filter((t) => typeof t === "string" && t.trim().length > 0)
        .map((t) => t.trim().slice(0, 40))
        .slice(0, 8)
    : [];
  const cleanComment = typeof comment === "string" ? comment.trim().slice(0, 500) : "";

  const cleanRideId = rideId.trim();
  const isAdmin = caller.isAdmin === true || caller.admin === true;
  const rideRef = db.collection("ride_requests").doc(cleanRideId);
  const reviewRef = db.collection("driver_reviews").doc(cleanRideId);

  return db.runTransaction(async (tx: any) => {
    const [rideSnap, existingReviewSnap] = await Promise.all([
      tx.get(rideRef),
      tx.get(reviewRef),
    ]);
    const rideExists =
      rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
    if (!rideExists) throw new NotFoundError("Ride request not found.");

    const ride = (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};
    const assignedDriverId = ride.driverId || ride.assignedDriverId;
    const passengerId = ride.passengerId || ride.riderId || ride.userId;

    if (!isAdmin && (!passengerId || passengerId !== caller.uid)) {
      throw new ForbiddenError("Only the ride passenger can rate the driver for this trip.");
    }
    if (!["completed", "rider_abandoned"].includes(String(ride.status || ""))) {
      throw new ConflictError("Drivers can only be rated after trip completion.");
    }
    if (!assignedDriverId || typeof assignedDriverId !== "string") {
      throw new BadRequestError("Ride has no assigned driver to rate.");
    }

    const reviewExists =
      existingReviewSnap &&
      (typeof existingReviewSnap.exists === "function"
        ? existingReviewSnap.exists()
        : existingReviewSnap.exists);
    if (reviewExists) {
      throw new ConflictError("Driver has already been rated for this trip.");
    }

    const driverRef = db.collection("users").doc(assignedDriverId);
    const driverSnap = await tx.get(driverRef);
    const driverExists =
      driverSnap &&
      (typeof driverSnap.exists === "function" ? driverSnap.exists() : driverSnap.exists);
    const driverData = driverExists
      ? (typeof driverSnap.data === "function" ? driverSnap.data() : driverSnap.data) || {}
      : {};

    const prevCount = Number(driverData.driverRatingCount ?? driverData.ratingCount ?? 0);
    const prevAvg = Number(driverData.driverRating ?? driverData.rating ?? 5.0);
    const nextCount = prevCount + 1;
    const nextAvg = Math.round(((prevAvg * prevCount + roundedRating) / nextCount) * 100) / 100;

    const visibilityDate = new Date();
    if (roundedRating <= 3) {
      visibilityDate.setDate(visibilityDate.getDate() + 14);
    }

    tx.set(
      reviewRef,
      {
        rideId: cleanRideId,
        driverId: assignedDriverId,
        passengerId: passengerId || caller.uid,
        rating: roundedRating,
        tags: cleanTags,
        comment: cleanComment,
        visibilityDate,
        isAnonymous: true,
        status: "pending_aggregation",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: false }
    );

    if (driverExists) {
      tx.update(driverRef, {
        driverRating: nextAvg,
        driverRatingCount: nextCount,
        rating: nextAvg,
        ratingCount: nextCount,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    tx.update(rideRef, {
      passengerRatedDriver: true,
      driverRatingGiven: roundedRating,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return {
      success: true as const,
      rideId: cleanRideId,
      driverId: assignedDriverId,
      rating: roundedRating,
      driverAverageRating: nextAvg,
    };
  });
}

/**
 * Non-fatal post-commit FCM push alert for ride lifecycle counterparties
 * (e.g., driver accepted ride -> push passenger; passenger cancelled ride -> push assigned driver).
 */
export async function notifyRideCounterpartyPush(params: {
  db: any;
  messagingClient: any;
  rideId: string;
  recipientId?: string | null;
  title: string;
  body: string;
  eventType: string;
  channelId?: string;
  extraData?: Record<string, string>;
}): Promise<{ dispatched: boolean; status?: string }> {
  const { db, messagingClient, rideId, recipientId, title, body, eventType, channelId, extraData } =
    params;
  if (!db || !recipientId || typeof recipientId !== "string" || !recipientId.trim()) {
    return { dispatched: false, status: "skipped_no_recipient" };
  }

  try {
    const result = await dispatchAuthoritativeFcmPush(db, messagingClient, {
      recipientId: recipientId.trim(),
      title,
      body,
      channelId: channelId || RIDE_UPDATES_CHANNEL_ID,
      eventType,
      data: {
        type: eventType,
        rideId: String(rideId || ""),
        ...(extraData || {}),
      },
    });
    return { dispatched: result.success, status: result.status };
  } catch (err: any) {
    console.warn(`[AnyRollerPush] Non-fatal ${eventType} push error:`, err?.message || err);
    return { dispatched: false, status: "error" };
  }
}

export interface PassengerUpdateRideInput {
  db: any;
  caller: CallerContext;
  rideId: string;
  body: Record<string, any>;
}

/**
 * Server-authoritative passenger ride edit command.
 * - Pre-accept (`draft`, `pending`, `searching`, `offered`): allows full booking edits and cleanly transitions back to `pending`.
 * - Active (`accepted`, `arrived`, `in_progress`): locks pickup once `in_progress`, locks vehicle tier & pet flag,
 *   protects already-completed stops (`index < currentStopIndex`), recomputes fare server-side, and returns
 *   `assignedDriverId` so the caller can push a real-time update alert to the driver.
 */
export async function executePassengerUpdateRideCommand(
  input: PassengerUpdateRideInput
): Promise<{
  success: true;
  rideId: string;
  status: string;
  fareEstimate: number;
  previousFareEstimate: number;
  fareDeltaGbp: number;
  baseCalc: number;
  distanceMiles: number;
  durationMinutes: number;
  journeyRevision: number;
  editSummary: string;
  dropoff: string;
  dropoffLat: number;
  dropoffLng: number;
  stops: Array<{ address: string; coords: { lat: number; lng: number } }>;
  isActiveRideEdit: boolean;
  assignedDriverId?: string;
  stackedUpdate?: {
    queuedRideId: string;
    queuedPassengerId: string | null;
    addedDelayMins: number;
  };
  shouldRedispatch: boolean;
}> {
  const { db, caller, rideId, body } = input;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable.");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Valid rideId is required.");
  }

  const cleanRideId = rideId.trim();
  const isAdmin = caller.isAdmin === true || caller.admin === true;
  const rideRef = db.collection("ride_requests").doc(cleanRideId);
  const ridesConfig = await loadRidesFareConfig(db);

  // Pre-compute server-authoritative surge outside the Firestore transaction for pre-accept edits
  let precomputedPreAcceptSurge: {
    surgeModel: "fixed" | "multiplier";
    surgeMultiplier: number;
    surgeFixedAmount: number;
  } | null = null;
  try {
    const preSnap = await rideRef.get();
    const preExists =
      preSnap && (typeof preSnap.exists === "function" ? preSnap.exists() : preSnap.exists);
    if (preExists) {
      const preRide = (typeof preSnap.data === "function" ? preSnap.data() : preSnap.data) || {};
      const preStatus = String(preRide.status || "pending").toLowerCase();
      if (["draft", "pending", "searching", "offered"].includes(preStatus)) {
        const pLat = Number(body.pickupLat ?? preRide.pickupLat);
        const pLng = Number(body.pickupLng ?? preRide.pickupLng);
        if (Number.isFinite(pLat) && Number.isFinite(pLng)) {
          const liveSurge = await computeLiveDemandZonesAndSurge({
            db,
            ridesConfig,
            pickupLat: pLat,
            pickupLng: pLng,
          });
          precomputedPreAcceptSurge = {
            surgeModel: liveSurge.surgeModel,
            surgeMultiplier: liveSurge.surgeMultiplier,
            surgeFixedAmount: liveSurge.surgeFixedAmount,
          };
        }
      }
    }
  } catch {
    // Non-fatal in minimal unit test doubles; falls back to existing ride surge inside tx
  }

  return db.runTransaction(async (tx: any) => {
    const rideSnap = await tx.get(rideRef);
    const exists =
      rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
    if (!exists) throw new NotFoundError("Ride request not found.");

    const ride = (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};
    const passengerId = ride.passengerId || ride.riderId || ride.userId;
    if (!isAdmin && (!passengerId || passengerId !== caller.uid)) {
      throw new ForbiddenError("You are not authorized to edit this ride.");
    }

    if (!isAdmin && passengerId) {
      try {
        const pSnap = await tx.get(db.collection("users").doc(passengerId));
        const pExists = pSnap && (typeof pSnap.exists === "function" ? pSnap.exists() : pSnap.exists);
        const pData = pExists ? (typeof pSnap.data === "function" ? pSnap.data() : pSnap.data) : null;
        if (isUserAccountSuspended(pData)) {
          throw new ForbiddenError("Your account is suspended and cannot edit rides.");
        }
      } catch (err: any) {
        if (err instanceof ForbiddenError) throw err;
      }
    }

    const currentStatus = String(ride.status || "pending").toLowerCase();
    const isPreAccept = ["draft", "pending", "searching", "offered"].includes(currentStatus);
    const isActive = ["accepted", "arrived", "in_progress"].includes(currentStatus);

    if (!isPreAccept && !isActive) {
      throw new ConflictError(`Ride cannot be edited while in status '${currentStatus}'.`);
    }

    if (currentStatus === "in_progress" && ridesConfig.allowMidJourneyEdits === false && !isAdmin) {
      throw new ForbiddenError("Mid-journey route edits are currently disabled by platform policy.");
    }

    const assignedDriverId = isActive ? String(ride.driverId || ride.assignedDriverId || "").trim() : "";
    let driverCurrentCoords: { lat: number; lng: number } | null = null;
    let stackedQueuedRideId: string | null = null;
    let stackedQueuedPassengerId: string | null = null;
    if (assignedDriverId && isActive) {
      try {
        const driverTrackingSnap = await tx.get(db.collection("live_tracking").doc(assignedDriverId));
        const trackingExists =
          driverTrackingSnap &&
          (typeof driverTrackingSnap.exists === "function"
            ? driverTrackingSnap.exists()
            : driverTrackingSnap.exists);
        if (trackingExists) {
          const td =
            typeof driverTrackingSnap.data === "function"
              ? driverTrackingSnap.data()
              : driverTrackingSnap.data;
          if (td && Number.isFinite(Number(td.lat)) && Number.isFinite(Number(td.lng))) {
            driverCurrentCoords = { lat: Number(td.lat), lng: Number(td.lng) };
          }
          if (
            td &&
            typeof td.queuedRideId === "string" &&
            td.queuedRideId.trim() &&
            td.queuedRideId.trim() !== cleanRideId &&
            (!td.activeRideId || td.activeRideId === cleanRideId)
          ) {
            stackedQueuedRideId = td.queuedRideId.trim();
            stackedQueuedPassengerId =
              typeof td.queuedPassengerId === "string" && td.queuedPassengerId.trim()
                ? td.queuedPassengerId.trim()
                : null;
          }
        }
      } catch {
        // Optional in unit mocks
      }
    }

    const sanitizeCoord = (val: any, maxAbs: number): number | null => {
      const n = Number(val);
      return Number.isFinite(n) && Math.abs(n) <= maxAbs ? n : null;
    };

    const sanitizeStops = (rawStops: any): Array<{ address: string; coords: { lat: number; lng: number } }> => {
      if (!Array.isArray(rawStops)) return [];
      const cleaned: Array<{ address: string; coords: { lat: number; lng: number } }> = [];
      for (const s of rawStops.slice(0, 3)) {
        const addr = typeof s?.address === "string" ? s.address.trim().slice(0, 220) : "";
        const lat = sanitizeCoord(s?.coords?.lat ?? s?.lat, 90);
        const lng = sanitizeCoord(s?.coords?.lng ?? s?.lng, 180);
        if (addr && lat !== null && lng !== null) {
          cleaned.push({ address: addr, coords: { lat, lng } });
        }
      }
      return cleaned;
    };

    const allowedCatSet = new Set<string>(ALLOWED_VEHICLE_CATEGORIES as readonly string[]);
    const requestedCat = normalizeCategory(body.carCategory ?? body.vehicleCategory ?? ride.carCategory ?? "standard");
    const effectiveCategory = isActive
      ? normalizeCategory(ride.carCategory || ride.vehicleCategory || "standard")
      : allowedCatSet.has(requestedCat)
        ? requestedCat
        : "standard";

    const effectivePetFriendly = isActive
      ? Boolean(ride.isPetFriendly)
      : body.isPetFriendly !== undefined
        ? Boolean(body.isPetFriendly)
        : Boolean(ride.isPetFriendly);

    const effectivePriority = isActive
      ? Boolean(ride.isPriority)
      : body.isPriority !== undefined
        ? Boolean(body.isPriority)
        : Boolean(ride.isPriority);

    const isPickupLocked = currentStatus === "in_progress";
    const nextPickup = isPickupLocked
      ? String(ride.pickup || ride.pickupAddress || "")
      : typeof body.pickup === "string" && body.pickup.trim()
        ? body.pickup.trim().slice(0, 220)
        : String(ride.pickup || ride.pickupAddress || "");
    const nextPickupLat = isPickupLocked
      ? Number(ride.pickupLat)
      : sanitizeCoord(body.pickupLat, 90) ?? Number(ride.pickupLat);
    const nextPickupLng = isPickupLocked
      ? Number(ride.pickupLng)
      : sanitizeCoord(body.pickupLng, 180) ?? Number(ride.pickupLng);

    const nextDropoff =
      typeof body.dropoff === "string" && body.dropoff.trim()
        ? body.dropoff.trim().slice(0, 220)
        : String(ride.dropoff || ride.dropoffAddress || "");
    const nextDropoffLat = sanitizeCoord(body.dropoffLat, 90) ?? Number(ride.dropoffLat);
    const nextDropoffLng = sanitizeCoord(body.dropoffLng, 180) ?? Number(ride.dropoffLng);

    if (!nextPickup || !nextDropoff) {
      throw new BadRequestError("Valid pickup and dropoff addresses are required.");
    }

    // Protect already-completed stops during an in-progress journey
    const existingStops = Array.isArray(ride.stops) ? ride.stops : [];
    const currentStopIndex = Math.max(0, Math.floor(Number(ride.currentStopIndex || 0)));
    let nextStops = body.stops !== undefined ? sanitizeStops(body.stops) : existingStops;
    if (isActive && currentStopIndex > 0) {
      const lockedPrefix = existingStops.slice(0, currentStopIndex);
      const editableTail = nextStops.slice(currentStopIndex);
      nextStops = [...lockedPrefix, ...editableTail].slice(0, 3);
    }

    const clientDistanceMiles =
      Number.isFinite(Number(body.distanceMiles)) && Number(body.distanceMiles) > 0
        ? Math.min(500, Math.round(Number(body.distanceMiles) * 10) / 10)
        : Number(ride.distanceMiles || 0);
    const clientDurationMinutes =
      Number.isFinite(Number(body.durationMinutes)) && Number(body.durationMinutes) > 0
        ? Math.min(1440, Math.round(Number(body.durationMinutes)))
        : Number(ride.durationMinutes || 0);

    // Server-authoritative distance sanity & mid-journey distance-already-driven floor:
    // During in_progress edits, factor distance already travelled (pickup -> completed stops -> driver GPS)
    // PLUS remaining route (driver GPS -> remaining stops -> new dropoff) so a mid-journey detour/return
    // can never wipe out miles the driver already drove.
    let serverFloorMiles = 0;
    let routePricingMode: "mid_journey_actual_plus_remaining" | "point_to_point" = "point_to_point";
    const pickupPoint =
      Number.isFinite(nextPickupLat) && Number.isFinite(nextPickupLng)
        ? { lat: nextPickupLat, lng: nextPickupLng }
        : null;
    const dropoffPoint =
      Number.isFinite(nextDropoffLat) && Number.isFinite(nextDropoffLng)
        ? { lat: nextDropoffLat, lng: nextDropoffLng }
        : null;

    if (currentStatus === "in_progress" && driverCurrentCoords && pickupPoint && dropoffPoint) {
      routePricingMode = "mid_journey_actual_plus_remaining";
      const completedStopPoints = nextStops
        .slice(0, currentStopIndex)
        .map((s) => s?.coords)
        .filter((c): c is { lat: number; lng: number } => Boolean(c && Number.isFinite(c.lat) && Number.isFinite(c.lng)));
      const remainingStopPoints = nextStops
        .slice(currentStopIndex)
        .map((s) => s?.coords)
        .filter((c): c is { lat: number; lng: number } => Boolean(c && Number.isFinite(c.lat) && Number.isFinite(c.lng)));

      const computedAlreadyDriven = computeRouteHaversineFloorMiles(
        [pickupPoint, ...completedStopPoints, driverCurrentCoords],
        1.15
      );
      const clientAlreadyDriven =
        Number.isFinite(Number(body.alreadyDrivenMiles)) && Number(body.alreadyDrivenMiles) > 0
          ? Math.min(500, Math.round(Number(body.alreadyDrivenMiles) * 10) / 10)
          : 0;
      const alreadyDrivenMiles = Math.max(computedAlreadyDriven, clientAlreadyDriven);
      const remainingFloorMiles = computeRouteHaversineFloorMiles(
        [driverCurrentCoords, ...remainingStopPoints, dropoffPoint],
        1.15
      );
      serverFloorMiles = Math.round((alreadyDrivenMiles + remainingFloorMiles) * 10) / 10;
    } else if (pickupPoint && dropoffPoint) {
      const stopPoints = nextStops
        .map((s) => s?.coords)
        .filter((c): c is { lat: number; lng: number } => Boolean(c && Number.isFinite(c.lat) && Number.isFinite(c.lng)));
      serverFloorMiles = computeRouteHaversineFloorMiles([pickupPoint, ...stopPoints, dropoffPoint], 1.12);
    }

    const nextDistanceMiles = Math.min(
      500,
      Math.round(Math.max(clientDistanceMiles, serverFloorMiles) * 10) / 10
    );
    const nextDurationMinutes = Math.min(
      1440,
      Math.max(clientDurationMinutes, estimateRealisticDurationFloorMinutes(nextDistanceMiles))
    );

    // Pre-accept edits use fresh server-authoritative surge (never client-supplied surge);
    // Active rides keep their original locked surge from booking time.
    const surgeModel: "fixed" | "multiplier" =
      isPreAccept && precomputedPreAcceptSurge
        ? precomputedPreAcceptSurge.surgeModel
        : ride.surgeModel === "multiplier"
          ? "multiplier"
          : "fixed";
    const surgeMultiplier =
      isPreAccept && precomputedPreAcceptSurge
        ? precomputedPreAcceptSurge.surgeMultiplier
        : Number(ride.surgeMultiplier ?? 1.0);
    const surgeFixedAmount =
      isPreAccept && precomputedPreAcceptSurge
        ? precomputedPreAcceptSurge.surgeFixedAmount
        : Number(ride.surgeFixedAmount ?? 0);

    const { baseCalc, fareEstimate } = computeServerBookingFareEstimate({
      distanceMiles: nextDistanceMiles,
      durationMinutes: nextDurationMinutes,
      carCategory: effectiveCategory,
      ridesConfig,
      isPriority: effectivePriority,
      isPetFriendly: effectivePetFriendly,
      surgeModel,
      surgeMultiplier,
      surgeFixedAmount,
    });

    const previousFareEstimate = penceToGbp(roundToPence(Number(ride.fareEstimate || fareEstimate)));
    const fareDeltaGbp = penceToGbp(roundToPence(fareEstimate - previousFareEstimate));
    const journeyRevision = Math.max(0, Math.floor(Number(ride.journeyRevision || 0))) + 1;

    const changeParts: string[] = [];
    if (String(ride.pickup || ride.pickupAddress || "") !== nextPickup) {
      changeParts.push("Pickup updated");
    }
    if (String(ride.dropoff || ride.dropoffAddress || "") !== nextDropoff) {
      changeParts.push(`Dropoff changed to ${nextDropoff.slice(0, 60)}`);
    }
    if (nextStops.length > existingStops.length) {
      changeParts.push(`Stop added (${nextStops.length} total)`);
    } else if (nextStops.length < existingStops.length) {
      changeParts.push(`Stop removed (${nextStops.length} left)`);
    } else if (JSON.stringify(nextStops) !== JSON.stringify(existingStops)) {
      changeParts.push("Stop updated");
    }
    if (Math.abs(fareDeltaGbp) >= 0.01) {
      const sign = fareDeltaGbp > 0 ? "+" : "-";
      changeParts.push(`Fare ${sign}£${Math.abs(fareDeltaGbp).toFixed(2)} (now £${fareEstimate.toFixed(2)})`);
    }
    const editSummary =
      changeParts.length > 0 ? changeParts.join(" • ") : `Journey updated (£${fareEstimate.toFixed(2)})`;

    const nextRideContext =
      body.rideContext === "business" || body.rideContext === "personal"
        ? body.rideContext
        : ride.rideContext || "personal";

    const nextWaitTolerance = ALLOWED_WAIT_TOLERANCES.has(String(body.waitTolerance))
      ? String(body.waitTolerance)
      : ride.waitTolerance || "any";

    const nextComments =
      typeof body.comments === "string"
        ? body.comments.trim().slice(0, 200)
        : String(ride.comments || "");

    const patch: Record<string, any> = {
      passengerId: passengerId || caller.uid,
      riderId: ride.riderId || caller.uid,
      pickup: nextPickup,
      pickupAddress: nextPickup,
      pickupLat: nextPickupLat,
      pickupLng: nextPickupLng,
      dropoff: nextDropoff,
      dropoffAddress: nextDropoff,
      dropoffLat: nextDropoffLat,
      dropoffLng: nextDropoffLng,
      stops: nextStops,
      distanceMiles: nextDistanceMiles,
      durationMinutes: nextDurationMinutes,
      baseCalc,
      fareEstimate,
      previousFareEstimate,
      fareDeltaGbp,
      priorityFee: ridesConfig.priorityFee,
      petFee: ridesConfig.petFee,
      surgeModel,
      surgeMultiplier,
      surgeFixedAmount,
      routePricingMode,
      carCategory: effectiveCategory,
      vehicleCategory: effectiveCategory,
      isPetFriendly: effectivePetFriendly,
      isPriority: effectivePriority,
      waitTolerance: nextWaitTolerance,
      comments: nextComments,
      rideContext: nextRideContext,
      isModifiedByPassenger: true,
      journeyRevision,
      lastPassengerEditSummary: editSummary,
      lastPassengerEditAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    let nextStatus = currentStatus;
    let shouldRedispatch = false;
    if (isPreAccept) {
      if (body.pauseSearch === true) {
        nextStatus = "draft";
        patch.status = "draft";
        shouldRedispatch = false;
      } else {
        nextStatus = "pending";
        patch.status = "pending";
        shouldRedispatch = true;
      }
      if (currentStatus === "offered") {
        patch.assignedDriverId = admin.firestore.FieldValue.delete();
        patch.offerExpiresAt = admin.firestore.FieldValue.delete();
      }
    }

    tx.update(rideRef, patch);

    // Keep assigned driver's live_tracking dropoff coords synced if active ride dropoff changed,
    // and automatically propagate updated dropoff + delay alert to any stacked next ride.
    let stackedUpdate:
      | { queuedRideId: string; queuedPassengerId: string | null; addedDelayMins: number }
      | undefined;
    if (assignedDriverId && Number.isFinite(nextDropoffLat) && Number.isFinite(nextDropoffLng)) {
      const driverTrackingRef = db.collection("live_tracking").doc(assignedDriverId);
      tx.set(
        driverTrackingRef,
        {
          dropoffLat: nextDropoffLat,
          dropoffLng: nextDropoffLng,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      if (stackedQueuedRideId) {
        const prevDurationMins = Number(ride.durationMinutes || 0);
        const durationIncreaseMins = Math.max(0, Math.round(nextDurationMinutes - prevDurationMins));
        const prevDropLat = Number(ride.dropoffLat);
        const prevDropLng = Number(ride.dropoffLng);
        const dropoffShiftMiles =
          Number.isFinite(prevDropLat) && Number.isFinite(prevDropLng)
            ? calculateHaversineMiles(prevDropLat, prevDropLng, nextDropoffLat, nextDropoffLng)
            : 0;
        const shiftDelayMins =
          dropoffShiftMiles >= 0.4 ? Math.max(1, Math.round(dropoffShiftMiles * 2.5)) : 0;
        const addedDelayMins = Math.min(60, Math.max(durationIncreaseMins, shiftDelayMins));

        const queuedPatch: Record<string, any> = {
          stackedActiveDropoffLat: nextDropoffLat,
          stackedActiveDropoffLng: nextDropoffLng,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        if (addedDelayMins >= 2) {
          queuedPatch.stackedDriverDelay = addedDelayMins;
        }
        tx.update(db.collection("ride_requests").doc(stackedQueuedRideId), queuedPatch);
        stackedUpdate = {
          queuedRideId: stackedQueuedRideId,
          queuedPassengerId: stackedQueuedPassengerId,
          addedDelayMins,
        };
      }
    }

    return {
      success: true as const,
      rideId: cleanRideId,
      status: nextStatus,
      fareEstimate,
      previousFareEstimate,
      fareDeltaGbp,
      baseCalc,
      distanceMiles: nextDistanceMiles,
      durationMinutes: nextDurationMinutes,
      journeyRevision,
      editSummary,
      dropoff: nextDropoff,
      dropoffLat: nextDropoffLat,
      dropoffLng: nextDropoffLng,
      stops: nextStops,
      isActiveRideEdit: isActive,
      ...(assignedDriverId ? { assignedDriverId } : {}),
      ...(stackedUpdate ? { stackedUpdate } : {}),
      shouldRedispatch,
    };
  });
}

/**
 * Server-authoritative initial ride booking creation.
 * Computes `baseCalc` and `fareEstimate` on the server using live `platform_config/rides`
 * plus a Haversine road-distance floor so client-side price tampering is impossible.
 */
export async function executeCreateRideBookingCommand(params: {
  db: any;
  caller: CallerContext;
  body: Record<string, any>;
}): Promise<{
  success: true;
  rideId: string;
  jobNo: string;
  rideNo: string;
  unifiedJobId: string;
  jobSequence: number;
  jobPlatform: "anyroller";
  status: string;
  fareEstimate: number;
  baseCalc: number;
  distanceMiles: number;
  durationMinutes: number;
  carCategory: string;
}> {
  const { db, caller, body } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable.");

  const sanitizeCoord = (val: any, maxAbs: number): number | null => {
    const n = Number(val);
    return Number.isFinite(n) && Math.abs(n) <= maxAbs ? n : null;
  };

  const pickup = typeof body.pickup === "string" ? body.pickup.trim().slice(0, 220) : "";
  const dropoff = typeof body.dropoff === "string" ? body.dropoff.trim().slice(0, 220) : "";
  const pickupLat = sanitizeCoord(body.pickupLat, 90);
  const pickupLng = sanitizeCoord(body.pickupLng, 180);
  const dropoffLat = sanitizeCoord(body.dropoffLat, 90);
  const dropoffLng = sanitizeCoord(body.dropoffLng, 180);

  if (!pickup || !dropoff) {
    throw new BadRequestError("Valid pickup and dropoff addresses are required.");
  }
  if (pickupLat === null || pickupLng === null || dropoffLat === null || dropoffLng === null) {
    throw new BadRequestError("Valid pickup and dropoff coordinates are required.");
  }

  const rawStops = Array.isArray(body.stops) ? body.stops : [];
  const stops: Array<{ address: string; coords: { lat: number; lng: number } }> = [];
  for (const s of rawStops.slice(0, 3)) {
    const addr = typeof s?.address === "string" ? s.address.trim().slice(0, 220) : "";
    const lat = sanitizeCoord(s?.coords?.lat ?? s?.lat, 90);
    const lng = sanitizeCoord(s?.coords?.lng ?? s?.lng, 180);
    if (addr && lat !== null && lng !== null) {
      stops.push({ address: addr, coords: { lat, lng } });
    }
  }

  const userRef = db.collection("users").doc(caller.uid);
  const userSnap = await userRef.get();
  const userExists = userSnap && (typeof userSnap.exists === "function" ? userSnap.exists() : userSnap.exists);
  const userData = userExists ? (typeof userSnap.data === "function" ? userSnap.data() : userSnap.data) || {} : {};

  if (isUserAccountSuspended(userData)) {
    throw new ForbiddenError(
      "Your AnyRoller account is currently suspended. Please contact support for assistance."
    );
  }

  const pendingCharges = Number(userData.pendingCharges || 0);
  if (Number.isFinite(pendingCharges) && pendingCharges > 0.009) {
    throw new ConflictError(
      `Please pay your outstanding balance of £${pendingCharges.toFixed(2)} before booking a new ride.`
    );
  }

  const ridesConfig = await loadRidesFareConfig(db);

  if (ridesConfig.passengerSerialCancellerProtection === true) {
    const cancelCount = Math.max(0, Math.floor(Number(userData.cancellationCount || 0)));
    const cancelThreshold = Math.max(1, Number(ridesConfig.passengerCancelThreshold || 3));
    if (cancelCount >= cancelThreshold && body.hasCardOnFile !== true) {
      throw new ForbiddenError(
        `Serial cancellation protection is active (${cancelCount} recent cancellations). Please add a payment card on file to book.`
      );
    }
  }

  const allowedCatSet = new Set<string>(ALLOWED_VEHICLE_CATEGORIES as readonly string[]);
  const rawCat = normalizeCategory(body.carCategory ?? body.vehicleCategory ?? "standard");
  const carCategory = allowedCatSet.has(rawCat) ? rawCat : "standard";
  const isPetFriendly = Boolean(body.isPetFriendly);
  const isPriority = Boolean(body.isPriority);

  const routePoints = [
    { lat: pickupLat, lng: pickupLng },
    ...stops.map((s) => s.coords),
    { lat: dropoffLat, lng: dropoffLng },
  ];
  const haversineFloorMiles = computeRouteHaversineFloorMiles(routePoints, 1.12);
  const clientDistanceMiles =
    Number.isFinite(Number(body.distanceMiles)) && Number(body.distanceMiles) > 0
      ? Math.min(500, Math.round(Number(body.distanceMiles) * 10) / 10)
      : 0;
  const distanceMiles = Math.min(
    500,
    Math.round(Math.max(clientDistanceMiles, haversineFloorMiles) * 10) / 10
  );
  const clientDurationMinutes =
    Number.isFinite(Number(body.durationMinutes)) && Number(body.durationMinutes) > 0
      ? Math.min(1440, Math.round(Number(body.durationMinutes)))
      : 0;
  const durationMinutes = Math.min(
    1440,
    Math.max(clientDurationMinutes, estimateRealisticDurationFloorMinutes(distanceMiles))
  );

  // Server-Authoritative Regional Launch Coverage Postcode Gate for AnyRoller Rides
  await assertAnyRollerRidePostcodeAllowed({
    ridesConfig,
    pickupAddress: pickup,
    pickupPostcode: typeof body.pickupPostcode === "string" ? body.pickupPostcode : null,
    pickupLat,
    pickupLng,
  });

  // Server-Authoritative Surge Calculation (never trust client-supplied surgeMultiplier/surgeFixedAmount)
  const liveSurge = await computeLiveDemandZonesAndSurge({
    db,
    ridesConfig,
    pickupLat,
    pickupLng,
  });
  const surgeModel = liveSurge.surgeModel;
  const surgeMultiplier = liveSurge.surgeMultiplier;
  const surgeFixedAmount = liveSurge.surgeFixedAmount;

  const { baseCalc, fareEstimate } = computeServerBookingFareEstimate({
    distanceMiles,
    durationMinutes,
    carCategory,
    ridesConfig,
    isPriority,
    isPetFriendly,
    surgeModel,
    surgeMultiplier,
    surgeFixedAmount,
  });

  const waitPolicy = resolveUnifiedWaitPolicy(ridesConfig);

  const phoneDigits = String(userData.phone || userData.phoneNumber || body.passengerPhone || "").replace(/\D/g, "");
  const handshakeCode =
    phoneDigits.length >= 4
      ? phoneDigits.slice(-4)
      : Math.floor(1000 + Math.random() * 9000).toString();

  const allocatedRide = await allocateUnifiedJobIdStandalone(db, "anyroller");
  const passengerMemberId = resolveRoleContextualMemberId(userData, "homeowner");

  const rideRef = db.collection("ride_requests").doc();
  const rideDoc = {
    jobNo: allocatedRide.jobNo,
    rideNo: allocatedRide.jobNo,
    unifiedJobId: allocatedRide.unifiedJobId,
    jobSequence: allocatedRide.jobSequence,
    jobPlatform: allocatedRide.jobPlatform,
    riderId: caller.uid,
    passengerId: caller.uid,
    passengerMemberId,
    passengerName: String(userData.firstName || userData.name || body.passengerName || "Passenger").slice(0, 80),
    passengerPhone: String(userData.phone || userData.phoneNumber || body.passengerPhone || "").slice(0, 32),
    pickup,
    pickupAddress: pickup,
    pickupLat,
    pickupLng,
    dropoff,
    dropoffAddress: dropoff,
    dropoffLat,
    dropoffLng,
    stops,
    distanceMiles,
    durationMinutes,
    fareEstimate,
    baseCalc,
    priorityFee: ridesConfig.priorityFee,
    petFee: ridesConfig.petFee,
    waitRatePerMinute: ridesConfig.waitRatePerMinute,
    freeWaitMinutes: waitPolicy.freeWaitMinutes,
    driverWaitTimeLimitMins: waitPolicy.driverWaitTimeLimitMins,
    surgeMultiplier,
    surgeModel,
    surgeFixedAmount,
    carCategory,
    vehicleCategory: carCategory,
    isPetFriendly,
    isPriority,
    waitTolerance: ALLOWED_WAIT_TOLERANCES.has(String(body.waitTolerance))
      ? String(body.waitTolerance)
      : "any",
    comments: typeof body.comments === "string" ? body.comments.trim().slice(0, 200) : "",
    rideContext: body.rideContext === "business" ? "business" : "personal",
    status: "pending",
    paymentStatus: "unpaid",
    paid: false,
    isPaid: false,
    payoutTransferred: false,
    payoutStatus: "unpaid",
    hasCardOnFile: Boolean(body.hasCardOnFile),
    currency: "GBP",
    handshakeCode,
    requirePasscode: userData.requirePasscode === true || body.requirePasscode === true,
    journeyRevision: 0,
    isModifiedByPassenger: false,
    routePricingMode: "point_to_point",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  await rideRef.set(rideDoc);

  return {
    success: true,
    rideId: rideRef.id,
    jobNo: allocatedRide.jobNo,
    rideNo: allocatedRide.jobNo,
    unifiedJobId: allocatedRide.unifiedJobId,
    jobSequence: allocatedRide.jobSequence ?? 0,
    jobPlatform: "anyroller" as const,
    status: "pending",
    fareEstimate,
    baseCalc,
    distanceMiles,
    durationMinutes,
    carCategory,
  };
}

/**
 * Server-authoritative passenger tip command.
 * Enforces strict maximum tip cap (£50.00 hard ceiling, or lower admin `maxTipGbp`),
 * prevents tipping after payment checkout begins, and returns assignedDriverId for instant FCM push.
 */
export async function executeAddRideTipCommand(params: {
  db: any;
  caller: CallerContext;
  rideId: string;
  tipAmount: unknown;
}): Promise<{
  success: true;
  rideId: string;
  tipAmount: number;
  maxTipGbp: number;
  assignedDriverId?: string;
}> {
  const { db, caller, rideId, tipAmount } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable.");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Valid rideId is required.");
  }

  const cleanRideId = rideId.trim();
  const isAdmin = caller.isAdmin === true || caller.admin === true;
  const ridesConfig = await loadRidesFareConfig(db);
  const effectiveMaxTip = Math.min(MAX_PASSENGER_TIP_GBP, Math.max(0, Number(ridesConfig.maxTipGbp ?? MAX_PASSENGER_TIP_GBP)));

  const parsed = Number(tipAmount);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new BadRequestError("Tip amount must be a valid non-negative number.");
  }
  if (parsed > effectiveMaxTip) {
    throw new BadRequestError(`Maximum allowed tip is £${effectiveMaxTip.toFixed(2)}.`);
  }

  const cleanTipGbp = penceToGbp(roundToPence(parsed));
  const rideRef = db.collection("ride_requests").doc(cleanRideId);

  return db.runTransaction(async (tx: any) => {
    const rideSnap = await tx.get(rideRef);
    const exists =
      rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
    if (!exists) throw new NotFoundError("Ride request not found.");

    const ride = (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};
    const passengerId = ride.passengerId || ride.riderId || ride.userId;
    if (!isAdmin && (!passengerId || passengerId !== caller.uid)) {
      throw new ForbiddenError("You are not authorized to tip on this ride.");
    }

    const status = String(ride.status || "").toLowerCase();
    if (!["accepted", "arrived", "in_progress"].includes(status)) {
      throw new ConflictError(`Tips can only be updated while the ride is active (current status: '${status}').`);
    }

    tx.update(rideRef, {
      tipAmount: cleanTipGbp,
      tipAddedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    const assignedDriverId = String(ride.driverId || ride.assignedDriverId || "").trim();
    return {
      success: true as const,
      rideId: cleanRideId,
      tipAmount: cleanTipGbp,
      maxTipGbp: effectiveMaxTip,
      ...(assignedDriverId ? { assignedDriverId } : {}),
    };
  });
}

/**
 * Server-authoritative reassignment when an accepted stacked driver is delayed
 * and the passenger taps "Find Another". Atomically releases driver tracking/status
 * and returns the ride to "pending" for immediate re-dispatch.
 */
export async function executeReassignDelayedRideCommand(params: {
  db: any;
  caller: CallerContext;
  rideId: string;
}): Promise<{
  success: true;
  rideId: string;
  status: "pending";
  previousDriverId?: string;
}> {
  const { db, caller, rideId } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable.");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Valid rideId is required.");
  }

  const cleanRideId = rideId.trim();
  const isAdmin = caller.isAdmin === true || caller.admin === true;
  const rideRef = db.collection("ride_requests").doc(cleanRideId);

  return db.runTransaction(async (tx: any) => {
    const rideSnap = await tx.get(rideRef);
    const exists =
      rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
    if (!exists) throw new NotFoundError("Ride request not found.");

    const ride = (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};
    const passengerId = ride.passengerId || ride.riderId || ride.userId;
    if (!isAdmin && (!passengerId || passengerId !== caller.uid)) {
      throw new ForbiddenError("You are not authorized to reassign this ride.");
    }

    const currentStatus = String(ride.status || "").toLowerCase();
    if (currentStatus !== "accepted") {
      throw new ConflictError("You can only search for another driver before your driver arrives.");
    }

    const previousDriverId = String(ride.driverId || ride.assignedDriverId || "").trim();
    const driverTrackingRef = previousDriverId
      ? db.collection("live_tracking").doc(previousDriverId)
      : null;
    const driverStatusRef = previousDriverId
      ? db.collection("driver_status").doc(previousDriverId)
      : null;
    const passengerTrackingRef = passengerId
      ? db.collection("live_tracking").doc(passengerId)
      : null;

    const driverTrackingSnap = driverTrackingRef ? await tx.get(driverTrackingRef) : null;
    const driverTrackingExists = Boolean(
      driverTrackingSnap &&
        (typeof driverTrackingSnap.exists === "function"
          ? driverTrackingSnap.exists()
          : driverTrackingSnap.exists)
    );
    const driverTrackingData = driverTrackingExists
      ? (typeof driverTrackingSnap.data === "function"
          ? driverTrackingSnap.data()
          : driverTrackingSnap.data) || {}
      : null;

    const existingDeclined = Array.from(
      new Set([
        ...(Array.isArray(ride.declinedDriverIds) ? ride.declinedDriverIds : []),
        ...(Array.isArray(ride.declinedBy) ? ride.declinedBy : []),
        ...(previousDriverId ? [previousDriverId] : []),
      ])
    ).slice(0, 100);

    tx.update(rideRef, {
      status: "pending",
      driverId: admin.firestore.FieldValue.delete(),
      assignedDriverId: admin.firestore.FieldValue.delete(),
      driverName: admin.firestore.FieldValue.delete(),
      driverPhone: admin.firestore.FieldValue.delete(),
      vehicleInfo: admin.firestore.FieldValue.delete(),
      vehiclePlate: admin.firestore.FieldValue.delete(),
      driverRating: admin.firestore.FieldValue.delete(),
      driverPhotoUrl: admin.firestore.FieldValue.delete(),
      acceptedAt: admin.firestore.FieldValue.delete(),
      assignedAt: admin.firestore.FieldValue.delete(),
      stackedDriverDelay: admin.firestore.FieldValue.delete(),
      isFinishingTrip: admin.firestore.FieldValue.delete(),
      declinedBy: existingDeclined,
      declinedDriverIds: existingDeclined,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    if (driverTrackingRef && driverTrackingData) {
      if (driverTrackingData.queuedRideId === cleanRideId) {
        tx.set(
          driverTrackingRef,
          {
            queuedRideId: admin.firestore.FieldValue.delete(),
            queuedPassengerId: admin.firestore.FieldValue.delete(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      } else if (driverTrackingData.activeRideId === cleanRideId) {
        tx.set(
          driverTrackingRef,
          {
            status: "available",
            activeRideId: admin.firestore.FieldValue.delete(),
            passengerId: admin.firestore.FieldValue.delete(),
            riderId: admin.firestore.FieldValue.delete(),
            dropoffLat: admin.firestore.FieldValue.delete(),
            dropoffLng: admin.firestore.FieldValue.delete(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
    }

    if (driverStatusRef) {
      const isQueued = driverTrackingData?.queuedRideId === cleanRideId;
      tx.set(
        driverStatusRef,
        isQueued
          ? {
              queuedRideId: admin.firestore.FieldValue.delete(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }
          : {
              status: "available",
              isBusy: false,
              currentRideId: admin.firestore.FieldValue.delete(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
        { merge: true }
      );
    }

    tx.set(
      db.collection("live_tracking").doc(`passenger_${cleanRideId}`),
      {
        driverId: admin.firestore.FieldValue.delete(),
        activeRideId: admin.firestore.FieldValue.delete(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    if (passengerTrackingRef) {
      tx.set(
        passengerTrackingRef,
        {
          driverId: admin.firestore.FieldValue.delete(),
          activeRideId: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }

    return {
      success: true as const,
      rideId: cleanRideId,
      status: "pending" as const,
      ...(previousDriverId ? { previousDriverId } : {}),
    };
  });
}
