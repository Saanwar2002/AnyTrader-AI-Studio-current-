/**
 * Canonical AnyRoller Vehicle Categories, Surge Matching, Fare Parity & Wait-Time Helpers.
 *
 * Single source of truth shared across:
 * - Passenger Terminal (PassengerBooking.tsx)
 * - Driver Onboarding, Menu & Terminal (Onboarding.tsx, DriverMenu.tsx, DriverTerminal.tsx)
 * - Admin Control Plane (PricingFares.tsx, RidesCommandCenter.tsx, VehicleManagement.tsx, ZonesGeofences.tsx)
 * - Server Engines (rideFareCalculator.ts, anyrollerTerminalSync.ts, rideOfferDispatch.ts,
 *   driverAuthorization.ts, driverComplianceGuards.ts, rideLifecycleCommands.ts)
 */

export const CANONICAL_VEHICLE_CATEGORY_IDS = [
  "standard",
  "electric",
  "luxury",
  "6seater",
  "8seater",
  "wav",
] as const;

export type CanonicalVehicleCategoryId = (typeof CANONICAL_VEHICLE_CATEGORY_IDS)[number];

/**
 * Ride-scoped Firestore document ID prefix for passenger live pickup pins in `live_tracking`.
 * Isolates passenger GPS from driver presence docs (`live_tracking/{driverUid}`) so dual-role
 * driver+passenger accounts never collide or overwrite driver telemetry.
 */
export const PASSENGER_LIVE_TRACKING_PREFIX = "passenger_";

/**
 * Canonical UK driver fatigue safety default (12 hours/day) shared across
 * DriverTerminal, DriverAvailability, Admin DispatchEngine, rideFareCalculator,
 * rideOfferDispatch, and rideLifecycleCommands.
 */
export const DEFAULT_MAX_DAILY_DRIVER_HOURS = 12;

export function resolveMaxDailyDriverHours(raw: unknown): number {
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 1) {
    return Math.min(24, Math.round(n * 100) / 100);
  }
  return DEFAULT_MAX_DAILY_DRIVER_HOURS;
}

export function buildPassengerLiveTrackingDocId(rideId: string): string {
  const cleanRideId = String(rideId || "").trim();
  if (!cleanRideId) return "";
  return cleanRideId.startsWith(PASSENGER_LIVE_TRACKING_PREFIX)
    ? cleanRideId
    : `${PASSENGER_LIVE_TRACKING_PREFIX}${cleanRideId}`;
}

export interface CanonicalVehicleCategoryMeta {
  id: CanonicalVehicleCategoryId;
  name: string;
  shortName: string;
  defaultMultiplier: number;
  capacity: number;
  defaultWaitRange: string;
  description: string;
}

export const CANONICAL_VEHICLE_CATEGORIES: readonly CanonicalVehicleCategoryMeta[] = [
  {
    id: "standard",
    name: "Standard Car",
    shortName: "Standard",
    defaultMultiplier: 1.0,
    capacity: 4,
    defaultWaitRange: "3-5",
    description: "Everyday rides (4 seats)",
  },
  {
    id: "electric",
    name: "Electric",
    shortName: "Electric",
    defaultMultiplier: 1.15,
    capacity: 4,
    defaultWaitRange: "4-7",
    description: "Zero-emission electric vehicles",
  },
  {
    id: "luxury",
    name: "Luxur",
    shortName: "Luxur",
    defaultMultiplier: 2.2,
    capacity: 4,
    defaultWaitRange: "8-12",
    description: "Premium luxury vehicles",
  },
  {
    id: "6seater",
    name: "6-Seater XL",
    shortName: "6-Seater",
    defaultMultiplier: 1.4,
    capacity: 6,
    defaultWaitRange: "6-10",
    description: "Large capacity vehicles (up to 6 passengers)",
  },
  {
    id: "8seater",
    name: "8-Seater Max",
    shortName: "8-Seater",
    defaultMultiplier: 2.0,
    capacity: 8,
    defaultWaitRange: "8-15",
    description: "Extra large group vehicles (up to 8 passengers)",
  },
  {
    id: "wav",
    name: "Wheelchair WAV",
    shortName: "WAV",
    defaultMultiplier: 2.5,
    capacity: 4,
    defaultWaitRange: "10-20",
    description: "Wheelchair accessible vehicles",
  },
] as const;

export const CANONICAL_DEFAULT_VEHICLE_MULTIPLIERS: Record<CanonicalVehicleCategoryId, number> = {
  standard: 1.0,
  electric: 1.15,
  luxury: 2.2,
  "6seater": 1.4,
  "8seater": 2.0,
  wav: 2.5,
};

const CANONICAL_CATEGORY_SET = new Set<string>(CANONICAL_VEHICLE_CATEGORY_IDS);

/**
 * Maps any raw or legacy vehicle category identifier into one of the 6 canonical IDs.
 * - Legacy `executive` / `vip` / `luxur` -> `luxury` ("Luxur")
 * - Legacy `mpv` / `xl` / `6-seater` -> `6seater`
 * - Legacy `minibus` / `8-seater` -> `8seater`
 * - Legacy `ev` -> `electric`
 * - Legacy `wheelchair` -> `wav`
 */
export function normalizeVehicleCategoryId(
  raw: unknown,
  fallback: CanonicalVehicleCategoryId = "standard"
): CanonicalVehicleCategoryId {
  const token = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");

  if (!token) return fallback;
  if (CANONICAL_CATEGORY_SET.has(token)) {
    return token as CanonicalVehicleCategoryId;
  }
  if (
    token === "executive" ||
    token === "executiveclass" ||
    token.startsWith("executive") ||
    token === "vip" ||
    token === "luxur" ||
    token === "luxuryvip"
  ) {
    return "luxury";
  }
  if (token === "ev" || token === "electricev" || token === "electriccar") {
    return "electric";
  }
  if (token === "mpv" || token === "xl" || token === "6seaterxl" || token === "sixseater") {
    return "6seater";
  }
  if (token === "minibus" || token === "8seatermax" || token === "8seaterminibus" || token === "eightseater" || token === "van") {
    return "8seater";
  }
  if (token === "wheelchair" || token === "wheelchairwav" || token === "wheelchairaccessible") {
    return "wav";
  }
  if (token === "standardcar") {
    return "standard";
  }
  return fallback;
}

export function normalizeVehicleCategoriesList(
  rawList: unknown,
  fallbackIfEmpty: CanonicalVehicleCategoryId[] = []
): CanonicalVehicleCategoryId[] {
  const out = new Set<CanonicalVehicleCategoryId>();
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (item === null || item === undefined || String(item).trim() === "") continue;
      out.add(normalizeVehicleCategoryId(item));
    }
  } else if (typeof rawList === "string" && rawList.trim()) {
    out.add(normalizeVehicleCategoryId(rawList));
  }
  if (out.size === 0 && fallbackIfEmpty.length > 0) {
    return [...fallbackIfEmpty];
  }
  return Array.from(out);
}

export function getVehicleCategoryMeta(rawId: unknown): CanonicalVehicleCategoryMeta {
  const canonical = normalizeVehicleCategoryId(rawId);
  return (
    CANONICAL_VEHICLE_CATEGORIES.find((c) => c.id === canonical) ||
    CANONICAL_VEHICLE_CATEGORIES[0]
  );
}

export function getVehicleCategoryDisplayName(rawId: unknown): string {
  return getVehicleCategoryMeta(rawId).name;
}

/**
 * Resolves live Admin-controlled multipliers for all 6 canonical categories from
 * `platform_config/rides`, reading `vehicleTypes` first (if present) and overlaying
 * `vehicleMultipliers` (authoritative map), while safely clamping values to [0.5, 10].
 */
export function resolveVehicleMultipliers(
  configData: Record<string, any> | null | undefined
): Record<CanonicalVehicleCategoryId, number> {
  const resolved: Record<CanonicalVehicleCategoryId, number> = {
    ...CANONICAL_DEFAULT_VEHICLE_MULTIPLIERS,
  };
  if (!configData || typeof configData !== "object") {
    return resolved;
  }

  const sanitizeMult = (val: unknown): number | null => {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0.5 || n > 10) return null;
    return Math.round(n * 100) / 100;
  };

  if (Array.isArray(configData.vehicleTypes)) {
    for (const vt of configData.vehicleTypes) {
      if (!vt || typeof vt !== "object" || !vt.id) continue;
      const rawToken = String(vt.id).trim().toLowerCase();
      // Ignore legacy executive/vip entries if luxury already has an explicit value
      if (rawToken === "executive" || rawToken === "vip") continue;
      const canonical = normalizeVehicleCategoryId(vt.id);
      const clean = sanitizeMult(vt.multiplier);
      if (clean !== null) {
        resolved[canonical] = clean;
      }
    }
  }

  if (configData.vehicleMultipliers && typeof configData.vehicleMultipliers === "object") {
    for (const [key, val] of Object.entries(configData.vehicleMultipliers)) {
      const rawToken = String(key).trim().toLowerCase();
      if (rawToken === "executive" || rawToken === "vip") continue;
      const canonical = normalizeVehicleCategoryId(key);
      const clean = sanitizeMult(val);
      if (clean !== null) {
        resolved[canonical] = clean;
      }
    }
  }

  return resolved;
}

/**
 * Builds the canonical 6-item `vehicleTypes` array synced with `vehicleMultipliers`
 * for persistence in `platform_config/rides`.
 */
export function buildCanonicalVehicleTypesArray(
  multipliers: Record<string, number>
): Array<{ id: CanonicalVehicleCategoryId; name: string; multiplier: number }> {
  const resolved = resolveVehicleMultipliers({ vehicleMultipliers: multipliers });
  return CANONICAL_VEHICLE_CATEGORIES.map((cat) => ({
    id: cat.id,
    name: cat.name,
    multiplier: resolved[cat.id],
  }));
}

export function calculateHaversineMilesShared(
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
    return Number.POSITIVE_INFINITY;
  }
  const R = 3958.7613;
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

export interface DemandZoneLike {
  lat: number;
  lng: number;
  radius?: number;
  intensity?: "high" | "medium" | "low";
  label?: string;
  surgeMultiplier?: number;
  maxWaitTimeMins?: number;
  waitWarning?: boolean;
  extraFee?: number;
  isFixedModel?: boolean;
  uiColor?: string;
  uiOpacity?: number;
}

export interface MatchedDemandZoneResult<T extends DemandZoneLike = DemandZoneLike> {
  matchedZone: T | null;
  isBusy: boolean;
  maxWaitTimeMins: number;
  surgeMultiplier: number;
  surgeFixedAmount: number;
  isFixedModel: boolean;
}

/**
 * Computes the authoritative effective surge matching radius in miles for a demand zone.
 * Shared identically by Passenger client and Server booking/surge engines.
 */
export function getEffectiveDemandZoneRadiusMiles(zoneRadiusMeters?: number): number {
  const meters = Number(zoneRadiusMeters);
  const fromMeters = Number.isFinite(meters) && meters > 0 ? meters / 1609.34 : 0;
  return Math.max(1.25, fromMeters);
}

/**
 * Matches a pickup coordinate against live demand zones using identical radius & precedence
 * logic on both Passenger client and Server (fixing both radius mismatch and `dist === 0` bug).
 */
export function matchPickupToDemandZone<T extends DemandZoneLike>(
  pickupLat: number | null | undefined,
  pickupLng: number | null | undefined,
  zones: readonly T[],
  defaultSurgeModel: "fixed" | "multiplier" = "fixed"
): MatchedDemandZoneResult<T> {
  if (
    typeof pickupLat !== "number" ||
    typeof pickupLng !== "number" ||
    !Number.isFinite(pickupLat) ||
    !Number.isFinite(pickupLng) ||
    !Array.isArray(zones) ||
    zones.length === 0
  ) {
    return {
      matchedZone: null,
      isBusy: false,
      maxWaitTimeMins: 0,
      surgeMultiplier: 1.0,
      surgeFixedAmount: 0,
      isFixedModel: defaultSurgeModel === "fixed",
    };
  }

  let bestZone: T | null = null;
  let bestScore = -1;
  let isBusy = false;
  let maxWaitTimeMins = 0;

  for (const z of zones) {
    const zLat = Number(z?.lat);
    const zLng = Number(z?.lng);
    if (!Number.isFinite(zLat) || !Number.isFinite(zLng)) continue;
    const distMiles = calculateHaversineMilesShared(pickupLat, pickupLng, zLat, zLng);
    const effectiveRadiusMiles = getEffectiveDemandZoneRadiusMiles(z.radius);
    if (distMiles <= effectiveRadiusMiles) {
      if (z.waitWarning) isBusy = true;
      const zWait = Number(z.maxWaitTimeMins || 0);
      if (Number.isFinite(zWait) && zWait > maxWaitTimeMins) {
        maxWaitTimeMins = zWait;
      }
      const isFixed = z.isFixedModel !== undefined ? Boolean(z.isFixedModel) : defaultSurgeModel === "fixed";
      const score = isFixed
        ? Number(z.extraFee || 0) * 100 + Number(z.surgeMultiplier || 1)
        : Number(z.surgeMultiplier || 1) * 100 + Number(z.extraFee || 0);
      if (score > bestScore) {
        bestScore = score;
        bestZone = z;
      }
    }
  }

  if (!bestZone) {
    return {
      matchedZone: null,
      isBusy: false,
      maxWaitTimeMins: 0,
      surgeMultiplier: 1.0,
      surgeFixedAmount: 0,
      isFixedModel: defaultSurgeModel === "fixed",
    };
  }

  const isFixedModel =
    bestZone.isFixedModel !== undefined
      ? Boolean(bestZone.isFixedModel)
      : defaultSurgeModel === "fixed";
  const surgeMultiplier = Math.max(1.0, Math.min(5.0, Number(bestZone.surgeMultiplier) || 1.0));
  const surgeFixedAmount = isFixedModel
    ? Math.max(0, Math.min(50, Number(bestZone.extraFee) || 0))
    : 0;

  return {
    matchedZone: bestZone,
    isBusy,
    maxWaitTimeMins: Math.floor(maxWaitTimeMins),
    surgeMultiplier,
    surgeFixedAmount,
    isFixedModel,
  };
}

export interface UnifiedWaitPolicy {
  freeWaitMinutes: number;
  freeWaitSeconds: number;
  driverWaitTimeLimitMins: number;
  maxWaitSeconds: number;
}

/**
 * Single canonical wait-time policy resolver used across Passenger Terminal,
 * Driver Terminal, Cancel Fee logic, Transition capping, and Final Settlement.
 * Explicitly honours `freeWaitMinutes === 0` when configured by Admin.
 */
export function resolveUnifiedWaitPolicy(config?: {
  freeWaitMinutes?: number | null;
  driverWaitTimeLimitMins?: number | null;
}): UnifiedWaitPolicy {
  const rawFree = config?.freeWaitMinutes;
  const freeWaitMinutes =
    rawFree !== undefined && rawFree !== null && Number.isFinite(Number(rawFree)) && Number(rawFree) >= 0
      ? Math.min(30, Number(rawFree))
      : 3;

  const rawLimit = config?.driverWaitTimeLimitMins;
  const driverWaitTimeLimitMins =
    rawLimit !== undefined && rawLimit !== null && Number.isFinite(Number(rawLimit)) && Number(rawLimit) >= 1
      ? Math.min(60, Number(rawLimit))
      : 5;

  const freeWaitSeconds = Math.round(freeWaitMinutes * 60);
  const maxWaitSeconds = Math.max(freeWaitSeconds, Math.round(driverWaitTimeLimitMins * 60));

  return {
    freeWaitMinutes,
    freeWaitSeconds,
    driverWaitTimeLimitMins,
    maxWaitSeconds,
  };
}

/**
 * Realistic UK motorway speed floor (~65 mph) so fast highway journeys do not suffer
 * silent fare jumps while still rejecting spoofed 0-minute durations.
 */
export function estimateRealisticDurationFloorMinutes(distanceMiles: number): number {
  if (!Number.isFinite(distanceMiles) || distanceMiles <= 0) return 1;
  return Math.max(1, Math.round(distanceMiles * 0.95));
}

/**
 * Road-adjusted pickup ETA estimate in minutes shared by Nearby Drivers and Dispatch.
 * Uses 1.28x UK road-winding factor at 18 mph urban average (+ optional buffer for on_ride drivers).
 */
export function estimateRoadAdjustedPickupEtaMins(
  straightLineMiles: number,
  options?: { isFinishingTrip?: boolean; finishingTripBufferMins?: number }
): number {
  const dist = Number.isFinite(straightLineMiles) && straightLineMiles > 0 ? straightLineMiles : 0;
  const roadMiles = dist * 1.28;
  const driveMins = Math.max(1, Math.ceil((roadMiles / 18) * 60));
  const buffer = options?.isFinishingTrip ? Math.max(1, Number(options.finishingTripBufferMins ?? 5)) : 0;
  return driveMins + buffer;
}

export interface UnifiedFarePreview {
  baseCalc: number;
  catMultiplier: number;
  vehicleSubtotal: number;
  vehicleDelta: number;
  surgeExtra: number;
  subtotalWithSurge: number;
  priorityAdd: number;
  petAdd: number;
  totalEstimate: number;
}

function roundPence(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * Penny-exact fare estimator mirroring `computeServerBookingFareEstimate` on the client.
 * Handles `< 1.0x` promotional multipliers cleanly and matches server rounding.
 */
export function computeUnifiedFarePreview(params: {
  distanceMiles: number;
  durationMinutes: number;
  carCategory: string;
  baseFare: number;
  distanceRate: number;
  timeRate: number;
  minFare: number;
  priorityFee: number;
  petFee: number;
  vehicleMultipliers?: Record<string, number>;
  isPriority?: boolean;
  isPetFriendly?: boolean;
  surgeModel?: "fixed" | "multiplier" | string;
  surgeMultiplier?: number;
  surgeFixedAmount?: number;
  precomputedBaseCalc?: number | null;
}): UnifiedFarePreview {
  const roundedDist =
    Number.isFinite(params.distanceMiles) && params.distanceMiles > 0
      ? Math.round(params.distanceMiles * 10) / 10
      : 0;
  const roundedDur =
    Number.isFinite(params.durationMinutes) && params.durationMinutes > 0
      ? Math.round(params.durationMinutes)
      : 0;

  const baseCalc =
    params.precomputedBaseCalc !== undefined &&
    params.precomputedBaseCalc !== null &&
    Number.isFinite(params.precomputedBaseCalc) &&
    params.precomputedBaseCalc > 0
      ? roundPence(Math.max(params.minFare, params.precomputedBaseCalc))
      : roundPence(
          Math.max(
            params.minFare,
            params.baseFare + roundedDist * params.distanceRate + roundedDur * params.timeRate
          )
        );

  const canonicalCat = normalizeVehicleCategoryId(params.carCategory);
  const multipliers = resolveVehicleMultipliers({
    vehicleMultipliers: params.vehicleMultipliers,
  });
  const catMultiplier = multipliers[canonicalCat] || 1.0;

  // Enforce scaled minimum floor AND global minFare floor consistently with server
  const vehicleSubtotal = roundPence(
    Math.max(params.minFare, baseCalc * catMultiplier, params.minFare * catMultiplier)
  );
  const vehicleDelta = roundPence(vehicleSubtotal - baseCalc);

  const isMultiplierSurge = params.surgeModel === "multiplier";
  let subtotalWithSurge = vehicleSubtotal;
  if (isMultiplierSurge) {
    const mult = Number(params.surgeMultiplier);
    if (Number.isFinite(mult) && mult > 1) {
      subtotalWithSurge = roundPence(vehicleSubtotal * Math.min(5, mult));
    }
  } else {
    const fee = Number(params.surgeFixedAmount);
    if (Number.isFinite(fee) && fee > 0) {
      subtotalWithSurge = roundPence(vehicleSubtotal + Math.min(50, fee));
    }
  }
  const surgeExtra = roundPence(Math.max(0, subtotalWithSurge - vehicleSubtotal));

  const priorityAdd = params.isPriority ? roundPence(Math.max(0, params.priorityFee)) : 0;
  const petAdd = params.isPetFriendly ? roundPence(Math.max(0, params.petFee)) : 0;
  const totalEstimate = roundPence(
    Math.max(params.minFare, subtotalWithSurge + priorityAdd + petAdd)
  );

  return {
    baseCalc,
    catMultiplier,
    vehicleSubtotal,
    vehicleDelta,
    surgeExtra,
    subtotalWithSurge,
    priorityAdd,
    petAdd,
    totalEstimate,
  };
}
