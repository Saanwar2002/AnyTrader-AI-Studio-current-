/**
 * AnyRoller Anti-Mod & Driver Compliance Security Guards
 *
 * Server-authoritative defenses against client tampering and modded driver APKs:
 * 1. Driver compliance document expiry enforcement (`findExpiredDriverDocuments`)
 * 2. Authoritative vehicle category resolution from `users/{driverId}` (`resolveAuthoritativeDriverCategories`)
 * 3. GPS mock-location & Null-Island coordinate validation (`validateDriverGpsSignal`)
 * 4. Server-timestamp bounded wait-time capping (`capPaidWaitSecondsAuthoritative`)
 */

import { normalizeVehicleCategoryId } from "../lib/anyrollerVehicleAndFare.ts";

export const MAX_PAID_WAIT_SECONDS = 7200;
export const DEFAULT_FREE_WAIT_SECONDS = 180;
export const DEFAULT_WAIT_CLOCK_SKEW_GRACE_SECONDS = 60;

export interface ExpiredDriverDocument {
  type: string;
  expiryDate?: string;
  reason: "expired_date" | "expired_status";
}

export interface GpsSignalValidationResult {
  valid: boolean;
  reason?: "mock_location_detected" | "invalid_coordinates" | "null_island_coordinates";
}

export function parseServerTimestampMs(ts: any): number | null {
  if (ts === null || ts === undefined) return null;
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  if (typeof ts.toMillis === "function") {
    const ms = ts.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts._seconds === "number" && Number.isFinite(ts._seconds)) return ts._seconds * 1000;
  if (typeof ts.seconds === "number" && Number.isFinite(ts.seconds)) return ts.seconds * 1000;
  if (ts instanceof Date) {
    const ms = ts.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts === "string" && ts.trim().length > 0) {
    const trimmed = ts.trim();
    // Date-only strings (YYYY-MM-DD) remain valid through the end of that UTC calendar day
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const endOfDayMs = Date.parse(`${trimmed}T23:59:59.999Z`);
      return Number.isFinite(endOfDayMs) ? endOfDayMs : null;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Inspects server-stored driver compliance documents and returns any expired items.
 * Never returns false positives when optional document fields are absent.
 */
export function findExpiredDriverDocuments(
  userData: Record<string, any> | null | undefined,
  nowMs: number = Date.now()
): ExpiredDriverDocument[] {
  if (!userData || typeof userData !== "object") return [];
  const expired: ExpiredDriverDocument[] = [];
  const seen = new Set<string>();

  const recordExpired = (
    type: string,
    reason: "expired_date" | "expired_status",
    expiryDate?: string
  ) => {
    const key = `${type.toLowerCase()}::${reason}`;
    if (seen.has(key)) return;
    seen.add(key);
    expired.push({
      type,
      reason,
      ...(expiryDate ? { expiryDate } : {}),
    });
  };

  if (Array.isArray(userData.verificationDocs)) {
    for (const docItem of userData.verificationDocs) {
      if (!docItem || typeof docItem !== "object") continue;
      const docType = String(docItem.type || docItem.name || "Driver Document").trim() || "Driver Document";
      const status = String(docItem.status || "").trim().toLowerCase();
      const rawExpiry = docItem.expiryDate ?? docItem.expiresAt;
      const expiryMs = parseServerTimestampMs(rawExpiry);

      if (status === "expired") {
        recordExpired(
          docType,
          "expired_status",
          typeof rawExpiry === "string" ? rawExpiry : undefined
        );
      } else if (expiryMs !== null && expiryMs < nowMs) {
        recordExpired(
          docType,
          "expired_date",
          typeof rawExpiry === "string" ? rawExpiry : new Date(expiryMs).toISOString().slice(0, 10)
        );
      }
    }
  }

  const directExpiryFields: Array<{ label: string; value: any }> = [
    { label: "Hire & Reward Insurance", value: userData.insurance?.expiryDate ?? userData.insuranceExpiry },
    { label: "MOT Certificate", value: userData.motExpiry ?? userData.motExpiryDate },
    {
      label: "PHV / PCO License",
      value: userData.phvLicenseExpiry ?? userData.phvBadgeExpiry ?? userData.pcoLicenseExpiry,
    },
    {
      label: "DVLA Driving License",
      value: userData.dvlaLicenseExpiry ?? userData.drivingLicenseExpiry,
    },
  ];

  for (const field of directExpiryFields) {
    if (field.value === null || field.value === undefined || field.value === "") continue;
    const expiryMs = parseServerTimestampMs(field.value);
    if (expiryMs !== null && expiryMs < nowMs) {
      recordExpired(
        field.label,
        "expired_date",
        typeof field.value === "string" ? field.value : new Date(expiryMs).toISOString().slice(0, 10)
      );
    }
  }

  return expired;
}

function normalizeCategoryToken(value: any): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  return normalizeVehicleCategoryId(raw);
}

function extractCategoriesFromRecord(record: Record<string, any> | null | undefined): string[] {
  if (!record || typeof record !== "object") return [];
  const cats = new Set<string>();
  if (Array.isArray(record.vehicleCategories)) {
    for (const c of record.vehicleCategories) {
      const normalized = normalizeCategoryToken(c);
      if (normalized) cats.add(normalized);
    }
  }
  if (typeof record.vehicleCategory === "string" && record.vehicleCategory.trim()) {
    cats.add(normalizeCategoryToken(record.vehicleCategory));
  }
  if (typeof record.carCategory === "string" && record.carCategory.trim()) {
    cats.add(normalizeCategoryToken(record.carCategory));
  }
  return Array.from(cats);
}

/**
 * Resolves a driver's approved vehicle categories authoritatively from `users/{driverId}`.
 * When `userData` defines any vehicle category field, client-writable `live_tracking`
 * categories are completely ignored so modded driver APKs cannot self-upgrade into
 * Luxury / Executive / WAV / 8-Seater tiers.
 * Falls back to `trackingData` only when `userData` is absent or specifies no categories.
 */
export function resolveAuthoritativeDriverCategories(
  userData: Record<string, any> | null | undefined,
  trackingData?: Record<string, any> | null
): string[] {
  const userCategories = extractCategoriesFromRecord(userData);
  if (userCategories.length > 0) {
    return userCategories;
  }
  const trackingCategories = extractCategoriesFromRecord(trackingData);
  if (trackingCategories.length > 0) {
    return trackingCategories;
  }
  return ["standard"];
}

/**
 * Validates driver GPS telemetry from `live_tracking` to reject mock-location
 * providers, out-of-range coordinates, and Null-Island (0, 0) spoofing.
 */
export function validateDriverGpsSignal(
  trackingData: Record<string, any> | null | undefined
): GpsSignalValidationResult {
  if (!trackingData || typeof trackingData !== "object") {
    return { valid: false, reason: "invalid_coordinates" };
  }

  if (
    trackingData.mockLocation === true ||
    trackingData.isMockLocation === true ||
    trackingData.isFromMockProvider === true ||
    trackingData.isMock === true
  ) {
    return { valid: false, reason: "mock_location_detected" };
  }

  const lat = Number(trackingData.lat);
  const lng = Number(trackingData.lng);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180
  ) {
    return { valid: false, reason: "invalid_coordinates" };
  }

  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) {
    return { valid: false, reason: "null_island_coordinates" };
  }

  return { valid: true };
}

/**
 * Caps client-supplied `paidWaitSeconds` against server-recorded ride timestamps
 * (`arrivedAt`, `startedAt`, `completedAt`) whenever `arrivedAt` is recorded on the ride.
 * Prevents modded driver apps from inflating wait-time fees beyond elapsed trip duration.
 */
export function capPaidWaitSecondsAuthoritative(params: {
  requestedWaitSeconds: number;
  ride: Record<string, any> | null | undefined;
  freeWaitSeconds?: number;
  nowMs?: number;
  clockSkewGraceSeconds?: number;
}): number {
  const raw = Number(params.requestedWaitSeconds);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const sanitized = Math.min(MAX_PAID_WAIT_SECONDS, Math.round(raw));

  const ride = params.ride;
  if (!ride || typeof ride !== "object") return sanitized;

  const arrivedMs = parseServerTimestampMs(ride.arrivedAt);
  if (arrivedMs === null) {
    // No server arrival timestamp available (e.g. lightweight fixture) — apply global upper cap only
    return sanitized;
  }

  const nowMs = params.nowMs ?? Date.now();
  const freeWaitSec = Math.max(0, Number(params.freeWaitSeconds ?? DEFAULT_FREE_WAIT_SECONDS));
  const graceSec = Math.max(0, Number(params.clockSkewGraceSeconds ?? DEFAULT_WAIT_CLOCK_SKEW_GRACE_SECONDS));
  const startedMs = parseServerTimestampMs(ride.startedAt);
  const completedMs = parseServerTimestampMs(ride.completedAt);

  let serverMaxSeconds: number;
  if (startedMs !== null && startedMs >= arrivedMs) {
    const pickupWaitMax = Math.max(0, Math.ceil((startedMs - arrivedMs) / 1000) - freeWaitSec);
    const endMs = completedMs !== null && completedMs >= startedMs ? completedMs : Math.max(nowMs, startedMs);
    const inProgressWaitMax = Math.max(0, Math.ceil((endMs - startedMs) / 1000));
    serverMaxSeconds = Math.min(MAX_PAID_WAIT_SECONDS, pickupWaitMax + inProgressWaitMax + graceSec);
  } else {
    const elapsedSinceArrival = Math.max(0, Math.ceil((nowMs - arrivedMs) / 1000));
    serverMaxSeconds = Math.min(
      MAX_PAID_WAIT_SECONDS,
      Math.max(0, elapsedSinceArrival - freeWaitSec) + graceSec
    );
  }

  return Math.min(sanitized, serverMaxSeconds);
}
