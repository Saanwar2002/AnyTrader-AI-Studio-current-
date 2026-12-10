/**
 * Canonical AnyRoller Ride Fare & Commission Calculator
 *
 * Canonical Fare Contract ("v2_excl_tip"):
 * - finalFare: Authoritative base fare EXCLUDING tip (GBP).
 *   Includes booking fareEstimate (or legacy fare/estimatedFare/totalFare/price),
 *   server-computed wait time charge, abandonment fee, and unpaid cancellation fee carried onto the ride.
 * - tipAmount: Passenger tip in GBP (>= 0, <= 50). Driver receives 100% of tip.
 * - totalFarePaid: finalFare + tipAmount.
 * - platformFee: Commission calculated ONLY on finalFare (+ fixedTripFee if configured). Never charged on tip!
 * - driverEarnings: (finalFare - platformFee) + tipAmount.
 */

import { capPaidWaitSecondsAuthoritative } from "./driverComplianceGuards.ts";
import {
  DEFAULT_DRIVER_BOOKKEEPING_ANNUAL_PRICE_GBP,
  DEFAULT_GOLD_DRIVER_COMMISSION,
  DEFAULT_GOLD_DRIVER_MONTHLY_PRICE_GBP,
  DEFAULT_STANDARD_DRIVER_COMMISSION,
  isDriverGoldActive,
  resolveLiveDriverPricingConfig,
} from "../lib/driverPricingAndBookkeeping.ts";

import {
  CANONICAL_DEFAULT_VEHICLE_MULTIPLIERS,
  CANONICAL_VEHICLE_CATEGORY_IDS,
  DEFAULT_MAX_DAILY_DRIVER_HOURS,
  normalizeVehicleCategoryId,
  resolveVehicleMultipliers,
} from "../lib/anyrollerVehicleAndFare.ts";

export const MAX_PASSENGER_TIP_GBP = 50;

export const ALLOWED_VEHICLE_CATEGORIES = CANONICAL_VEHICLE_CATEGORY_IDS;

export const DEFAULT_VEHICLE_MULTIPLIERS: Record<string, number> = {
  ...CANONICAL_DEFAULT_VEHICLE_MULTIPLIERS,
};

export interface RidesSurgeRules {
  lowWaitMins: number;
  mediumWaitMins: number;
  highWaitMins: number;
  lowRatioThreshold: number;
  mediumRatioThreshold: number;
  highRatioThreshold: number;
  lowFee: number;
  mediumFee: number;
  highFee: number;
  lowMultiplier: number;
  mediumMultiplier: number;
  highMultiplier: number;
  lowColor: string;
  mediumColor: string;
  highColor: string;
  surgeOpacity: number;
}

export const DEFAULT_RIDES_SURGE_RULES: RidesSurgeRules = {
  lowWaitMins: 5,
  mediumWaitMins: 10,
  highWaitMins: 20,
  lowRatioThreshold: 1.0,
  mediumRatioThreshold: 2.0,
  highRatioThreshold: 3.0,
  lowFee: 1.0,
  mediumFee: 2.0,
  highFee: 3.5,
  lowMultiplier: 1.1,
  mediumMultiplier: 1.3,
  highMultiplier: 1.6,
  lowColor: "green",
  mediumColor: "amber",
  highColor: "red",
  surgeOpacity: 40,
};

export interface RidesFareConfig {
  baseFare: number;
  distanceRate: number;
  timeRate: number;
  waitRatePerMinute: number;
  minFare: number;
  priorityFee: number;
  petFee: number;
  commissionRate: number;
  goldCommissionRate: number;
  goldMonthlyPriceGbp: number;
  driverBookkeepingAnnualPriceGbp: number;
  fixedTripFee: number;
  goldFixedTripFee: number;
  freeWaitMinutes: number;
  driverWaitTimeLimitMins: number;
  abandonmentFeeGbp: number;
  maxDailyDriverHours: number;
  maxPendingPlatformFeesGbp: number;
  maxTipGbp: number;
  allowMidJourneyEdits: boolean;
  autoDispatchEnabled: boolean;
  staggeredPriorityMatching: boolean;
  stackedRidesEnabled: boolean;
  dispatchTimeoutSeconds: number;
  dispatchRadiusMiles: number;
  surgeEnabled: boolean;
  surgeModel: "fixed" | "multiplier";
  surgeRules: RidesSurgeRules;
  driverNewcomerBoost: boolean;
  driverNewcomerDurationDays: number;
  passengerSerialCancellerProtection: boolean;
  passengerCancelThreshold: number;
  driverFairDistribution: boolean;
  vipPriorityMatching: boolean;
  highRatingPriority: boolean;
  highRatingThreshold: number;
  vehicleMultipliers: Record<string, number>;
}

export const DEFAULT_RIDES_FARE_CONFIG: RidesFareConfig = {
  baseFare: 3.5,
  distanceRate: 1.3,
  timeRate: 0.15,
  waitRatePerMinute: 0.25,
  minFare: 5.0,
  priorityFee: 3.0,
  petFee: 3.0,
  commissionRate: DEFAULT_STANDARD_DRIVER_COMMISSION,
  goldCommissionRate: DEFAULT_GOLD_DRIVER_COMMISSION,
  goldMonthlyPriceGbp: DEFAULT_GOLD_DRIVER_MONTHLY_PRICE_GBP,
  driverBookkeepingAnnualPriceGbp: DEFAULT_DRIVER_BOOKKEEPING_ANNUAL_PRICE_GBP,
  fixedTripFee: 0,
  goldFixedTripFee: 0,
  freeWaitMinutes: 3,
  driverWaitTimeLimitMins: 5,
  abandonmentFeeGbp: 5.0,
  maxDailyDriverHours: DEFAULT_MAX_DAILY_DRIVER_HOURS,
  maxPendingPlatformFeesGbp: 50.0,
  maxTipGbp: MAX_PASSENGER_TIP_GBP,
  allowMidJourneyEdits: true,
  autoDispatchEnabled: true,
  staggeredPriorityMatching: true,
  stackedRidesEnabled: true,
  dispatchTimeoutSeconds: 15,
  dispatchRadiusMiles: 15,
  surgeEnabled: true,
  surgeModel: "fixed",
  surgeRules: { ...DEFAULT_RIDES_SURGE_RULES },
  driverNewcomerBoost: true,
  driverNewcomerDurationDays: 14,
  passengerSerialCancellerProtection: true,
  passengerCancelThreshold: 3,
  driverFairDistribution: true,
  vipPriorityMatching: true,
  highRatingPriority: true,
  highRatingThreshold: 4.8,
  vehicleMultipliers: { ...DEFAULT_VEHICLE_MULTIPLIERS },
};

export function computeServerBookingFareEstimate(params: {
  distanceMiles: number;
  durationMinutes: number;
  carCategory: string;
  ridesConfig: RidesFareConfig;
  isPriority?: boolean;
  isPetFriendly?: boolean;
  surgeModel?: "fixed" | "multiplier" | string;
  surgeMultiplier?: number;
  surgeFixedAmount?: number;
}): { baseCalc: number; fareEstimate: number } {
  const { ridesConfig } = params;
  const dist = Number.isFinite(params.distanceMiles) && params.distanceMiles > 0 ? params.distanceMiles : 0;
  const dur = Number.isFinite(params.durationMinutes) && params.durationMinutes > 0 ? params.durationMinutes : 0;
  const rawBase = ridesConfig.baseFare + dist * ridesConfig.distanceRate + dur * ridesConfig.timeRate;
  const baseCalc = penceToGbp(roundToPence(Math.max(ridesConfig.minFare, rawBase)));

  const normalizedCat = normalizeVehicleCategoryId(params.carCategory);
  const resolvedMults = resolveVehicleMultipliers({
    vehicleMultipliers: ridesConfig.vehicleMultipliers,
  });
  const catMultiplier = resolvedMults[normalizedCat] || 1.0;

  let fare = Math.max(ridesConfig.minFare, baseCalc * catMultiplier, ridesConfig.minFare * catMultiplier);

  const surgeModel = params.surgeModel === "multiplier" ? "multiplier" : "fixed";
  if (surgeModel === "fixed") {
    const fixedFee = Number(params.surgeFixedAmount);
    if (Number.isFinite(fixedFee) && fixedFee > 0) {
      fare += Math.min(50, fixedFee);
    }
  } else {
    const mult = Number(params.surgeMultiplier);
    if (Number.isFinite(mult) && mult > 1) {
      fare *= Math.min(5, mult);
    }
  }

  if (params.isPriority) fare += ridesConfig.priorityFee;
  if (params.isPetFriendly) fare += ridesConfig.petFee;

  return {
    baseCalc,
    fareEstimate: penceToGbp(roundToPence(Math.max(ridesConfig.minFare, fare))),
  };
}

export function roundToPence(amountGbp: number): number {
  return Math.round(amountGbp * 100);
}

export function penceToGbp(pence: number): number {
  return Math.round(pence) / 100;
}

export function sanitizeTipAmount(
  rawTip: unknown,
  maxTipGbp: number = MAX_PASSENGER_TIP_GBP
): number {
  const num = Number(rawTip);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const effectiveCapGbp =
    Number.isFinite(maxTipGbp) && maxTipGbp >= 0
      ? Math.min(MAX_PASSENGER_TIP_GBP, maxTipGbp)
      : MAX_PASSENGER_TIP_GBP;
  const maxPence = Math.round(effectiveCapGbp * 100);
  return penceToGbp(Math.min(maxPence, Math.round(num * 100)));
}

export function haversineMilesBetween(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lng1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lng2)
  ) {
    return 0;
  }
  const R = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return R * c;
}

/**
 * Computes a road-adjusted Haversine floor across an ordered list of waypoints
 * so client-supplied distances cannot under-report route distance or erase
 * miles already driven before a mid-journey edit.
 */
export function computeRouteHaversineFloorMiles(
  points: Array<{ lat: number; lng: number }>,
  roadFactor = 1.2
): number {
  if (!Array.isArray(points) || points.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (
      a &&
      b &&
      Number.isFinite(a.lat) &&
      Number.isFinite(a.lng) &&
      Number.isFinite(b.lat) &&
      Number.isFinite(b.lng)
    ) {
      total += haversineMilesBetween(a.lat, a.lng, b.lat, b.lng);
    }
  }
  return Math.round(total * roadFactor * 10) / 10;
}

export async function loadRidesFareConfig(db: any, tx?: any): Promise<RidesFareConfig> {
  const config: RidesFareConfig = {
    ...DEFAULT_RIDES_FARE_CONFIG,
    vehicleMultipliers: { ...DEFAULT_VEHICLE_MULTIPLIERS },
  };
  if (!db || typeof db.collection !== "function") return config;

  let ridesData: Record<string, any> | null = null;
  let globalTiersData: Record<string, any> | null = null;

  try {
    const ridesRef = db.collection("platform_config").doc("rides");
    const ridesSnap = tx && typeof tx.get === "function" ? await tx.get(ridesRef) : await ridesRef.get();
    const ridesExists = ridesSnap && (typeof ridesSnap.exists === "function" ? ridesSnap.exists() : ridesSnap.exists);
    if (ridesExists) {
      const data = typeof ridesSnap.data === "function" ? ridesSnap.data() : ridesSnap.data;
      if (data) {
        ridesData = data;
        if (data.baseFare !== undefined && Number.isFinite(Number(data.baseFare)) && Number(data.baseFare) >= 0) {
          config.baseFare = Number(data.baseFare);
        }
        if (data.distanceRate !== undefined && Number.isFinite(Number(data.distanceRate)) && Number(data.distanceRate) >= 0) {
          config.distanceRate = Number(data.distanceRate);
        }
        if (data.timeRate !== undefined && Number.isFinite(Number(data.timeRate)) && Number(data.timeRate) >= 0) {
          config.timeRate = Number(data.timeRate);
        }
        if (data.waitRatePerMinute !== undefined && Number.isFinite(Number(data.waitRatePerMinute)) && Number(data.waitRatePerMinute) >= 0) {
          config.waitRatePerMinute = Number(data.waitRatePerMinute);
        }
        if (data.minFare !== undefined && Number.isFinite(Number(data.minFare)) && Number(data.minFare) >= 0) {
          config.minFare = Number(data.minFare);
        }
        if (Number(data.priorityFee) >= 0 && data.priorityFee !== undefined) {
          config.priorityFee = Number(data.priorityFee);
        }
        if (Number(data.petFee) >= 0 && data.petFee !== undefined) {
          config.petFee = Number(data.petFee);
        }
        if (Number(data.freeWaitMinutes) >= 0 && data.freeWaitMinutes !== undefined) {
          config.freeWaitMinutes = Number(data.freeWaitMinutes);
        }
        if (Number(data.driverWaitTimeLimitMins) > 0) {
          config.driverWaitTimeLimitMins = Number(data.driverWaitTimeLimitMins);
        }
        const rawAbandonmentFee = data.abandonmentFee ?? data.abandonmentFeeGbp;
        if (rawAbandonmentFee !== undefined && Number(rawAbandonmentFee) >= 0) {
          config.abandonmentFeeGbp = Number(rawAbandonmentFee);
        }
        if (Number(data.maxDailyDriverHours) > 0) {
          config.maxDailyDriverHours = Number(data.maxDailyDriverHours);
        }
        if (Number(data.maxPendingPlatformFeesGbp) > 0) {
          config.maxPendingPlatformFeesGbp = Number(data.maxPendingPlatformFeesGbp);
        }
        if (Number(data.maxTipGbp) >= 0 && data.maxTipGbp !== undefined) {
          config.maxTipGbp = Math.min(MAX_PASSENGER_TIP_GBP, Number(data.maxTipGbp));
        }
        if (typeof data.allowMidJourneyEdits === "boolean") {
          config.allowMidJourneyEdits = data.allowMidJourneyEdits;
        }
        if (typeof data.autoDispatchEnabled === "boolean") {
          config.autoDispatchEnabled = data.autoDispatchEnabled;
        }
        if (typeof data.staggeredPriorityMatching === "boolean") {
          config.staggeredPriorityMatching = data.staggeredPriorityMatching;
        }
        if (typeof data.stackedRidesEnabled === "boolean") {
          config.stackedRidesEnabled = data.stackedRidesEnabled;
        }
        if (Number(data.dispatchTimeoutSeconds) >= 5) {
          config.dispatchTimeoutSeconds = Math.min(60, Number(data.dispatchTimeoutSeconds));
        }
        if (Number(data.dispatchRadiusMiles) >= 1) {
          config.dispatchRadiusMiles = Math.min(50, Number(data.dispatchRadiusMiles));
        }
        if (typeof data.surgeEnabled === "boolean") {
          config.surgeEnabled = data.surgeEnabled;
        }
        if (data.surgeModel === "fixed" || data.surgeModel === "multiplier") {
          config.surgeModel = data.surgeModel;
        }
        if (data.surgeRules && typeof data.surgeRules === "object") {
          const sr = data.surgeRules;
          config.surgeRules = {
            ...DEFAULT_RIDES_SURGE_RULES,
            ...sr,
            lowRatioThreshold:
              Number.isFinite(Number(sr.lowRatioThreshold)) && Number(sr.lowRatioThreshold) > 0
                ? Number(sr.lowRatioThreshold)
                : DEFAULT_RIDES_SURGE_RULES.lowRatioThreshold,
            mediumRatioThreshold:
              Number.isFinite(Number(sr.mediumRatioThreshold)) && Number(sr.mediumRatioThreshold) > 0
                ? Number(sr.mediumRatioThreshold)
                : DEFAULT_RIDES_SURGE_RULES.mediumRatioThreshold,
            highRatioThreshold:
              Number.isFinite(Number(sr.highRatioThreshold)) && Number(sr.highRatioThreshold) > 0
                ? Number(sr.highRatioThreshold)
                : DEFAULT_RIDES_SURGE_RULES.highRatioThreshold,
          };
        }
        if (typeof data.driverNewcomerBoost === "boolean") {
          config.driverNewcomerBoost = data.driverNewcomerBoost;
        }
        if (Number(data.driverNewcomerDurationDays) > 0) {
          config.driverNewcomerDurationDays = Math.min(90, Math.round(Number(data.driverNewcomerDurationDays)));
        }
        if (typeof data.passengerSerialCancellerProtection === "boolean") {
          config.passengerSerialCancellerProtection = data.passengerSerialCancellerProtection;
        }
        if (Number(data.passengerCancelThreshold) >= 1) {
          config.passengerCancelThreshold = Math.min(20, Math.round(Number(data.passengerCancelThreshold)));
        }
        if (typeof data.driverFairDistribution === "boolean") {
          config.driverFairDistribution = data.driverFairDistribution;
        }
        if (typeof data.vipPriorityMatching === "boolean") {
          config.vipPriorityMatching = data.vipPriorityMatching;
        }
        if (typeof data.highRatingPriority === "boolean") {
          config.highRatingPriority = data.highRatingPriority;
        }
        if (Number(data.highRatingThreshold) >= 3.0 && Number(data.highRatingThreshold) <= 5.0) {
          config.highRatingThreshold = Number(data.highRatingThreshold);
        }
        config.vehicleMultipliers = resolveVehicleMultipliers(data);
      }
    }
  } catch {
    // Fall back safely to defaults when platform_config/rides is absent in minimal mocks
  }

  try {
    const tiersRef = db.collection("platform_config").doc("global_tiers");
    const tiersSnap = tx && typeof tx.get === "function" ? await tx.get(tiersRef) : await tiersRef.get();
    const tiersExists = tiersSnap && (typeof tiersSnap.exists === "function" ? tiersSnap.exists() : tiersSnap.exists);
    if (tiersExists) {
      const tData = typeof tiersSnap.data === "function" ? tiersSnap.data() : tiersSnap.data;
      if (tData && typeof tData === "object") {
        globalTiersData = tData;
      }
    }
  } catch {
    // Optional in unit mocks
  }

  const livePricing = resolveLiveDriverPricingConfig(ridesData, globalTiersData);
  config.commissionRate = livePricing.standardCommissionRate;
  config.goldCommissionRate = livePricing.goldCommissionRate;
  config.goldMonthlyPriceGbp = livePricing.goldMonthlyPriceGbp;
  config.driverBookkeepingAnnualPriceGbp = livePricing.driverBookkeepingAnnualPriceGbp;
  config.fixedTripFee = livePricing.standardFixedTripFeeGbp;
  config.goldFixedTripFee = livePricing.goldFixedTripFeeGbp;
  config.driverWaitTimeLimitMins = livePricing.driverWaitTimeLimitMins;
  config.maxPendingPlatformFeesGbp = livePricing.maxPendingPlatformFeesGbp;

  return config;
}

export function isActiveGoldDriver(driverData: Record<string, any> | null | undefined): boolean {
  return isDriverGoldActive(driverData);
}

export function resolveEffectiveCommissionRate(
  driverData: Record<string, any> | null | undefined,
  ridesConfig: RidesFareConfig
): { commissionRate: number; fixedTripFee: number; tier: "gold" | "standard" } {
  if (isActiveGoldDriver(driverData)) {
    return {
      commissionRate: Number.isFinite(ridesConfig.goldCommissionRate)
        ? ridesConfig.goldCommissionRate
        : DEFAULT_GOLD_DRIVER_COMMISSION,
      fixedTripFee: Number.isFinite(ridesConfig.goldFixedTripFee)
        ? ridesConfig.goldFixedTripFee
        : 0,
      tier: "gold",
    };
  }
  return {
    commissionRate: Number.isFinite(ridesConfig.commissionRate)
      ? ridesConfig.commissionRate
      : DEFAULT_STANDARD_DRIVER_COMMISSION,
    fixedTripFee: Number.isFinite(ridesConfig.fixedTripFee) ? ridesConfig.fixedTripFee : 0,
    tier: "standard",
  };
}

export interface ComputedRideFareBreakdown {
  baseFareGbp: number; // Authoritative finalFare excl. tip
  baseFarePence: number;
  tipGbp: number;
  tipPence: number;
  totalCollectedGbp: number;
  totalCollectedPence: number;
  waitFareGbp: number;
  paidWaitSeconds: number;
  abandonmentFeeGbp: number;
  unpaidCancellationFeesOwedGbp: number;
  commissionRate: number;
  fixedTripFeeGbp: number;
  driverTier: "gold" | "standard";
  platformFeeGbp: number;
  platformFeePence: number;
  driverEarningsGbp: number;
  driverEarningsPence: number;
}

/**
 * Computes authoritative ride base fare (excluding tip) and split calculations.
 * Rejects unfinalized/zero fares cleanly.
 */
export function computeAuthoritativeRideFare(params: {
  rideData: Record<string, any>;
  driverData?: Record<string, any> | null;
  ridesConfig?: RidesFareConfig;
  paidWaitSecondsOverride?: number;
  tipAmountOverride?: unknown;
  isAbandonment?: boolean;
  nowMs?: number;
}): ComputedRideFareBreakdown {
  const ridesConfig = params.ridesConfig || DEFAULT_RIDES_FARE_CONFIG;
  const ride = params.rideData || {};

  const paidWaitSecondsRaw =
    params.paidWaitSecondsOverride !== undefined
      ? Number(params.paidWaitSecondsOverride)
      : Number(ride.paidWaitSeconds || 0);
  const paidWaitSeconds = capPaidWaitSecondsAuthoritative({
    requestedWaitSeconds: paidWaitSecondsRaw,
    ride,
    freeWaitSeconds: (Number(ridesConfig.freeWaitMinutes) || 3) * 60,
    nowMs: params.nowMs,
  });

  const waitFarePence = roundToPence((paidWaitSeconds / 60) * ridesConfig.waitRatePerMinute);
  const waitFareGbp = penceToGbp(waitFarePence);

  const rawExistingFinal = Number(ride.finalFare);
  const hasFinalFare = Number.isFinite(rawExistingFinal) && rawExistingFinal > 0;

  let baseFarePence = 0;
  let abandonmentFeeGbp = 0;
  let unpaidCancellationFeesOwedGbp = Number(ride.unpaidCancellationFeesOwed || 0);
  if (!Number.isFinite(unpaidCancellationFeesOwedGbp) || unpaidCancellationFeesOwedGbp < 0) {
    unpaidCancellationFeesOwedGbp = 0;
  }

  if (hasFinalFare && !params.isAbandonment) {
    // Handle both v2_excl_tip (canonical) and legacy tests setting raw finalFare excl. tip
    if (ride.fareContractVersion === "v2_excl_tip") {
      baseFarePence = roundToPence(rawExistingFinal);
    } else if (
      typeof ride.totalFarePaid === "number" &&
      Number.isFinite(ride.totalFarePaid) &&
      typeof ride.tipAmount === "number" &&
      Math.abs(ride.totalFarePaid - rawExistingFinal) < 0.02 &&
      rawExistingFinal > ride.tipAmount
    ) {
      // Legacy record accidentally folded tipAmount into finalFare — strip tip cleanly
      baseFarePence = roundToPence(rawExistingFinal - ride.tipAmount);
    } else {
      baseFarePence = roundToPence(rawExistingFinal);
    }
    abandonmentFeeGbp = Number(ride.abandonmentFee || 0) || 0;
  } else {
    // Live booking contract: resolve from booking estimate or server-computable distance/duration
    const rawEstimate =
      ride.fareEstimate ??
      ride.fare ??
      ride.estimatedFare ??
      ride.totalFare ??
      ride.price;

    let estimateGbp = rawEstimate !== undefined && rawEstimate !== null ? Number(rawEstimate) : NaN;
    if (!Number.isFinite(estimateGbp) || estimateGbp <= 0) {
      // If caller provided valid rawEstimate === 0 explicitly (e.g. ride_no_fare), keep 0 so caller validation fails closed
      if (rawEstimate === 0 || rawEstimate === "0") {
        estimateGbp = 0;
      } else if (typeof ride.distanceMiles === "number" && ride.distanceMiles > 0) {
        const dur = Number(ride.durationMinutes || 0);
        estimateGbp = Math.max(
          ridesConfig.minFare,
          ridesConfig.baseFare + ride.distanceMiles * ridesConfig.distanceRate + dur * ridesConfig.timeRate
        );
      } else {
        estimateGbp = 0;
      }
    }

    if (params.isAbandonment || ride.status === "rider_abandoned") {
      const partialBaseGbp = estimateGbp > 0 ? estimateGbp * 0.5 : 12.0;
      abandonmentFeeGbp =
        Number(ride.abandonmentFee) > 0 ? Number(ride.abandonmentFee) : ridesConfig.abandonmentFeeGbp;
      baseFarePence =
        roundToPence(partialBaseGbp) +
        waitFarePence +
        roundToPence(abandonmentFeeGbp) +
        roundToPence(unpaidCancellationFeesOwedGbp);
    } else {
      const existingWaitAlreadyRecorded =
        ride.fareContractVersion === "v2_excl_tip" && Number(ride.finalFare) > 0;
      baseFarePence =
        roundToPence(estimateGbp) +
        (existingWaitAlreadyRecorded ? 0 : waitFarePence) +
        roundToPence(unpaidCancellationFeesOwedGbp);
    }
  }

  const resolvedTipRaw =
    params.tipAmountOverride !== undefined ? params.tipAmountOverride : (ride.tipAmount ?? 0);
  const tipGbp = sanitizeTipAmount(resolvedTipRaw, ridesConfig.maxTipGbp);
  const tipPence = roundToPence(tipGbp);

  const totalCollectedPence = baseFarePence + tipPence;
  const totalCollectedGbp = penceToGbp(totalCollectedPence);
  const baseFareGbp = penceToGbp(baseFarePence);

  const { commissionRate, fixedTripFee, tier } = resolveEffectiveCommissionRate(params.driverData, ridesConfig);
  const fixedTripFeePence = roundToPence(fixedTripFee);
  const variableCommissionPence = Math.round(baseFarePence * commissionRate);
  const rawPlatformFeePence = variableCommissionPence + fixedTripFeePence;
  const platformFeePence = Math.min(baseFarePence, Math.max(0, rawPlatformFeePence));
  const driverBaseSharePence = baseFarePence - platformFeePence;
  const driverEarningsPence = driverBaseSharePence + tipPence;

  return {
    baseFareGbp,
    baseFarePence,
    tipGbp,
    tipPence,
    totalCollectedGbp,
    totalCollectedPence,
    waitFareGbp,
    paidWaitSeconds,
    abandonmentFeeGbp,
    unpaidCancellationFeesOwedGbp,
    commissionRate,
    fixedTripFeeGbp: fixedTripFee,
    driverTier: tier,
    platformFeeGbp: penceToGbp(platformFeePence),
    platformFeePence,
    driverEarningsGbp: penceToGbp(driverEarningsPence),
    driverEarningsPence,
  };
}

export interface StripeConnectFeeAllocation {
  basePlatformFeePence: number;
  estimatedStripeProcessingFeePence: number;
  processingFeeFloorTopUpPence: number;
  recoveredCashFeesPence: number;
  stripeApplicationFeePence: number;
  driverNetPayoutPence: number;
}

/**
 * Computes Stripe Connect Destination Charge `application_fee_amount` with two
 * zero-money-loss safeguards while preserving canonical trip commission & tip accounting:
 *
 * 1. Processing-Fee Floor Protection:
 *    Because Stripe deducts card processing fees from the platform's application fee
 *    on Destination Charges, small fares with large 0%-commission tips (or international cards)
 *    could otherwise create a negative platform margin. When base commission alone is below
 *    the estimated Stripe processing cost (2.9% + 25p), adds only the exact shortfall needed
 *    so the platform never takes a net loss on a transaction.
 *
 * 2. Automatic Cash-Commission Recovery:
 *    Automatically recovers owed `users/{driverId}.pendingPlatformFees` from card payouts,
 *    capped at 50% of the driver's remaining base fare share (never touching passenger tips
 *    and always ensuring positive payout on the trip).
 */
export function computeStripeConnectFeeAllocation(params: {
  baseFarePence: number;
  tipPence: number;
  platformFeePence: number;
  pendingPlatformFeesGbp?: number;
  maxRecoveryShareOfDriverBase?: number;
}): StripeConnectFeeAllocation {
  const baseFarePence = Math.max(0, Math.round(Number(params.baseFarePence) || 0));
  const tipPence = Math.max(0, Math.round(Number(params.tipPence) || 0));
  const totalCollectedPence = baseFarePence + tipPence;
  const basePlatformFeePence = Math.min(
    totalCollectedPence,
    Math.max(0, Math.round(Number(params.platformFeePence) || 0))
  );

  // Conservative upper-bound estimate of Stripe processing cost (2.9% + 25p) so UK & international cards never cause loss
  const estimatedStripeProcessingFeePence =
    totalCollectedPence > 0 ? Math.ceil(totalCollectedPence * 0.029) + 25 : 0;

  const rawFloorShortfall = Math.max(0, estimatedStripeProcessingFeePence - basePlatformFeePence);
  const maxFloorTopUp = Math.max(0, totalCollectedPence - basePlatformFeePence);
  const processingFeeFloorTopUpPence = Math.min(maxFloorTopUp, rawFloorShortfall);

  const driverBaseShareAfterFloorPence = Math.max(
    0,
    baseFarePence - basePlatformFeePence - processingFeeFloorTopUpPence
  );

  const recoveryCapRatio =
    typeof params.maxRecoveryShareOfDriverBase === "number" &&
    Number.isFinite(params.maxRecoveryShareOfDriverBase)
      ? Math.max(0, Math.min(0.8, params.maxRecoveryShareOfDriverBase))
      : 0.5;

  const pendingFeesPence = Math.max(0, roundToPence(Number(params.pendingPlatformFeesGbp || 0)));
  const maxRecoverableThisTripPence = Math.floor(driverBaseShareAfterFloorPence * recoveryCapRatio);
  const recoveredCashFeesPence = Math.min(pendingFeesPence, maxRecoverableThisTripPence);

  const stripeApplicationFeePence = Math.min(
    totalCollectedPence,
    basePlatformFeePence + processingFeeFloorTopUpPence + recoveredCashFeesPence
  );
  const driverNetPayoutPence = Math.max(0, totalCollectedPence - stripeApplicationFeePence);

  return {
    basePlatformFeePence,
    estimatedStripeProcessingFeePence,
    processingFeeFloorTopUpPence,
    recoveredCashFeesPence,
    stripeApplicationFeePence,
    driverNetPayoutPence,
  };
}

