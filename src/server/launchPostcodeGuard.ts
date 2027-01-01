/**
 * Server-Authoritative Regional Launch Postcode Gate & GPS Location Cross-Check Guard
 *
 * Enforces:
 * 1. AnyTrader profile signup postcode restrictions (with independent per-role toggles so
 *    Admins can pre-onboard Traders before opening Homeowner signups/job posting).
 * 2. AnyRoller driver signup & ride booking coverage-area postcode restrictions.
 * 3. AnyTrader job creation & job postcode edit restrictions.
 * 4. Anti-spoofing GPS location cross-check against authoritative UK postcode coordinates
 *    (via postcodes.io with in-memory TTL cache).
 */

import { BadRequestError, ForbiddenError } from "./httpErrors.ts";
import {
  evaluateLocationAgainstPostcodeCoords,
  evaluatePostcodeAgainstAllowedRules,
  extractUkPostcodeFromAddress,
  isProfileRoleRestrictedByPolicy,
  parseUkPostcode,
  resolveAnyRollerLaunchPostcodePolicy,
  resolveLaunchPostcodePolicy,
} from "../lib/launchPostcodePolicy.ts";

export interface AuthoritativePostcodeLookupResult {
  postcode: string;
  city: string;
  county: string;
  latitude: number;
  longitude: number;
  outcode: string;
}

const postcodeLookupCache = new Map<
  string,
  { expiresAt: number; value: AuthoritativePostcodeLookupResult | null }
>();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CACHE_ENTRIES = 1000;

export interface PostcodeLookupDeps {
  fetchFn?: typeof fetch;
}

/**
 * Authoritative server-side UK postcode geocoder using postcodes.io (public UK OS OpenData).
 * Cached in-memory; returns null if network is unavailable or postcode does not exist.
 */
export async function lookupAuthoritativeUkPostcode(
  rawPostcode: string,
  deps?: PostcodeLookupDeps
): Promise<AuthoritativePostcodeLookupResult | null> {
  const parsed = parseUkPostcode(rawPostcode);
  if (!parsed) return null;

  const cacheKey = parsed.compact;
  const cached = postcodeLookupCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const fetchImpl = deps?.fetchFn || (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) return null;

  const endpoint = parsed.isFullPostcode
    ? `https://api.postcodes.io/postcodes/${encodeURIComponent(parsed.compact)}`
    : `https://api.postcodes.io/outcodes/${encodeURIComponent(parsed.district)}`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    const res = await fetchImpl(endpoint, { signal: controller.signal }).finally(() =>
      clearTimeout(timeoutId)
    );

    if (res.status === 404) {
      storeCacheEntry(cacheKey, null);
      return null;
    }
    if (!res.ok) return null;

    const payload: any = await res.json().catch(() => null);
    const result = payload?.result;
    if (!result || typeof result.latitude !== "number" || typeof result.longitude !== "number") {
      return null;
    }

    const city =
      result.admin_district ||
      result.parish ||
      result.post_town ||
      (Array.isArray(result.admin_district) ? result.admin_district[0] : "") ||
      "";
    const county =
      result.admin_county ||
      result.region ||
      (Array.isArray(result.admin_county) ? result.admin_county[0] : "") ||
      "";

    const formatted: AuthoritativePostcodeLookupResult = {
      postcode: String(result.postcode || parsed.normalized).toUpperCase(),
      city: String(city || ""),
      county: String(county || ""),
      latitude: result.latitude,
      longitude: result.longitude,
      outcode: String(result.outcode || parsed.district).toUpperCase(),
    };
    storeCacheEntry(cacheKey, formatted);
    return formatted;
  } catch {
    return null;
  }
}

/**
 * Reverse-geocodes UK WGS84 coordinates to the nearest UK postcode via postcodes.io.
 */
export async function reverseLookupAuthoritativeUkPostcode(
  lat: number,
  lng: number,
  deps?: PostcodeLookupDeps
): Promise<AuthoritativePostcodeLookupResult | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const fetchImpl = deps?.fetchFn || (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) return null;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    const res = await fetchImpl(
      `https://api.postcodes.io/postcodes?lon=${encodeURIComponent(String(lng))}&lat=${encodeURIComponent(String(lat))}&limit=1`,
      { signal: controller.signal }
    ).finally(() => clearTimeout(timeoutId));

    if (!res.ok) return null;
    const payload: any = await res.json().catch(() => null);
    const first = Array.isArray(payload?.result) ? payload.result[0] : null;
    if (!first || !first.postcode) return null;

    return {
      postcode: String(first.postcode).toUpperCase(),
      city: String(first.admin_district || first.parish || ""),
      county: String(first.admin_county || first.region || ""),
      latitude: Number(first.latitude),
      longitude: Number(first.longitude),
      outcode: String(first.outcode || "").toUpperCase(),
    };
  } catch {
    return null;
  }
}

function storeCacheEntry(key: string, value: AuthoritativePostcodeLookupResult | null) {
  if (postcodeLookupCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = postcodeLookupCache.keys().next().value;
    if (firstKey) postcodeLookupCache.delete(firstKey);
  }
  postcodeLookupCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

export function clearPostcodeLookupCacheForTests() {
  postcodeLookupCache.clear();
}

export async function loadLaunchConfigDocs(db: any): Promise<{
  globalConfig: Record<string, any> | null;
  ridesConfig: Record<string, any> | null;
}> {
  if (!db || typeof db.collection !== "function") return { globalConfig: null, ridesConfig: null };
  const safeRead = async (docId: string) => {
    try {
      const col = db.collection("platform_config");
      const ref = col && typeof col.doc === "function" ? col.doc(docId) : null;
      if (!ref || typeof ref.get !== "function") return null;
      return await ref.get();
    } catch {
      return null;
    }
  };
  const [globalSnap, ridesSnap] = await Promise.all([safeRead("global"), safeRead("rides")]);

  const readDoc = (snap: any) => {
    if (!snap) return null;
    const exists = typeof snap.exists === "function" ? snap.exists() : Boolean(snap.exists);
    if (!exists) return null;
    return (typeof snap.data === "function" ? snap.data() : snap.data) || null;
  };

  return {
    globalConfig: readDoc(globalSnap),
    ridesConfig: readDoc(ridesSnap),
  };
}

export interface ProfilePostcodeVerificationResult {
  enforced: boolean;
  normalizedPostcode: string | null;
  matchedRule: string | null;
  locationVerification: {
    verified: boolean;
    method: "gps_postcode_crosscheck" | "not_required";
    distanceMiles: number | null;
    maxDistanceMiles: number;
    postcodeLat: number | null;
    postcodeLng: number | null;
    verifiedAt: string;
  } | null;
}

/**
 * Enforces regional postcode launch restrictions AND GPS-vs-postcode anti-spoofing
 * cross-checking during profile creation or Trader upgrade.
 */
export async function assertProfilePostcodeAllowedAndVerified(input: {
  db: any;
  role: string;
  postcode?: string | null;
  postcodeLat?: number | null;
  postcodeLng?: number | null;
  deviceLocation?: {
    lat: number;
    lng: number;
    accuracyMeters?: number | null;
  } | null;
  globalConfigOverride?: Record<string, any> | null;
  ridesConfigOverride?: Record<string, any> | null;
  skipLocationCrossCheck?: boolean;
  fetchFn?: typeof fetch;
}): Promise<ProfilePostcodeVerificationResult> {
  const { globalConfig, ridesConfig } =
    input.globalConfigOverride !== undefined || input.ridesConfigOverride !== undefined
      ? {
          globalConfig: input.globalConfigOverride ?? null,
          ridesConfig: input.ridesConfigOverride ?? null,
        }
      : await loadLaunchConfigDocs(input.db);

  const policy = resolveLaunchPostcodePolicy(globalConfig);
  const ridesPolicy = resolveAnyRollerLaunchPostcodePolicy(ridesConfig);
  const normalizedRole = String(input.role || "").trim().toLowerCase();
  const isDriverRole =
    normalizedRole === "fleet_driver" || normalizedRole === "driver" || normalizedRole === "taxi_driver";

  const gatedByAnyTrader = isProfileRoleRestrictedByPolicy(policy, normalizedRole);
  const gatedByAnyRoller = isDriverRole && ridesPolicy.enabled && ridesPolicy.restrictDriverSignup;
  const requireLocationCheck =
    !input.skipLocationCrossCheck &&
    (policy.requireLocationCrossCheck || (isDriverRole && ridesPolicy.requireLocationCrossCheck)) &&
    normalizedRole !== "admin" &&
    normalizedRole !== "super_admin" &&
    normalizedRole !== "ecosystem_manager";
  const effectiveMaxDistanceMiles =
    isDriverRole && ridesPolicy.requireLocationCrossCheck
      ? ridesPolicy.locationMaxDistanceMiles
      : policy.locationMaxDistanceMiles;

  if (!gatedByAnyTrader && !gatedByAnyRoller && !requireLocationCheck) {
    return {
      enforced: false,
      normalizedPostcode: parseUkPostcode(input.postcode)?.normalized || null,
      matchedRule: null,
      locationVerification: null,
    };
  }

  const rawPostcode = String(input.postcode || "").trim();
  const parsedPostcode = parseUkPostcode(rawPostcode);
  if (!parsedPostcode) {
    throw new BadRequestError(
      "A valid UK postcode is required (e.g. HD6 4TF or SW1A 1AA).",
      { code: "INVALID_POSTCODE" }
    );
  }

  let matchedRule: string | null = null;

  // 1. AnyTrader launch postcode restriction check
  if (gatedByAnyTrader) {
    const evalRes = evaluatePostcodeAgainstAllowedRules(parsedPostcode.normalized, policy.allowedPostcodes);
    if (!evalRes.allowed) {
      throw new ForbiddenError(policy.restrictedAreaMessage, {
        code: "POSTCODE_NOT_LAUNCHED",
        portal: "anytrader",
        postcode: parsedPostcode.normalized,
        postcodeArea: parsedPostcode.area,
        outwardPostcode: parsedPostcode.district,
        waitlistEligible: true,
      });
    }
    matchedRule = evalRes.matchedRule;
  }

  // 2. AnyRoller independent driver coverage postcode check
  if (gatedByAnyRoller) {
    const evalRes = evaluatePostcodeAgainstAllowedRules(
      parsedPostcode.normalized,
      ridesPolicy.allowedPostcodes
    );
    if (!evalRes.allowed) {
      throw new ForbiddenError(ridesPolicy.restrictedAreaMessage, {
        code: "POSTCODE_NOT_LAUNCHED",
        portal: "anyroller",
        postcode: parsedPostcode.normalized,
        postcodeArea: parsedPostcode.area,
        outwardPostcode: parsedPostcode.district,
        waitlistEligible: true,
      });
    }
    matchedRule = matchedRule || evalRes.matchedRule;
  }

  // 3. Anti-spoofing GPS location cross-check against authoritative postcode coordinates
  let locationVerification: ProfilePostcodeVerificationResult["locationVerification"] = null;

  if (requireLocationCheck || input.deviceLocation) {
    let targetLat =
      typeof input.postcodeLat === "number" && Number.isFinite(input.postcodeLat)
        ? input.postcodeLat
        : null;
    let targetLng =
      typeof input.postcodeLng === "number" && Number.isFinite(input.postcodeLng)
        ? input.postcodeLng
        : null;

    // Prefer authoritative server-side lookup from postcodes.io so client cannot spoof postcode lat/lng!
    const authoritative = await lookupAuthoritativeUkPostcode(parsedPostcode.normalized, {
      fetchFn: input.fetchFn,
    });
    if (authoritative) {
      targetLat = authoritative.latitude;
      targetLng = authoritative.longitude;
    }

    const locCheck = evaluateLocationAgainstPostcodeCoords({
      deviceLat: input.deviceLocation?.lat,
      deviceLng: input.deviceLocation?.lng,
      postcodeLat: targetLat,
      postcodeLng: targetLng,
      maxDistanceMiles: effectiveMaxDistanceMiles,
    });

    if (requireLocationCheck && !locCheck.verified) {
      throw new ForbiddenError(locCheck.message, {
        code:
          locCheck.code === "LOCATION_REQUIRED"
            ? "LOCATION_VERIFICATION_REQUIRED"
            : "LOCATION_POSTCODE_MISMATCH",
        distanceMiles: locCheck.distanceMiles,
        maxDistanceMiles: locCheck.maxDistanceMiles,
        postcode: parsedPostcode.normalized,
      });
    }

    if (locCheck.verified) {
      locationVerification = {
        verified: true,
        method: "gps_postcode_crosscheck",
        distanceMiles: locCheck.distanceMiles,
        maxDistanceMiles: locCheck.maxDistanceMiles,
        postcodeLat: targetLat,
        postcodeLng: targetLng,
        verifiedAt: new Date().toISOString(),
      };
    }
  }

  return {
    enforced: gatedByAnyTrader || gatedByAnyRoller,
    normalizedPostcode: parsedPostcode.normalized,
    matchedRule,
    locationVerification,
  };
}

/**
 * Enforces AnyTrader job posting / job postcode edit regional launch restrictions.
 * Platform Admins are exempt so support can manage exceptions.
 */
export function assertJobPostcodeAllowed(input: {
  globalConfig?: Record<string, any> | null;
  postcode?: string | null;
  isAdmin?: boolean;
}): { enforced: boolean; matchedRule: string | null; normalizedPostcode: string | null } {
  if (input.isAdmin) {
    return {
      enforced: false,
      matchedRule: null,
      normalizedPostcode: parseUkPostcode(input.postcode)?.normalized || null,
    };
  }

  const policy = resolveLaunchPostcodePolicy(input.globalConfig);
  if (!policy.enabled || !policy.restrictJobPosting) {
    return {
      enforced: false,
      matchedRule: null,
      normalizedPostcode: parseUkPostcode(input.postcode)?.normalized || null,
    };
  }

  const evalRes = evaluatePostcodeAgainstAllowedRules(input.postcode, policy.allowedPostcodes);
  if (!evalRes.parsed) {
    throw new BadRequestError(
      evalRes.reason || "Please enter a valid UK postcode for this job.",
      { code: "INVALID_POSTCODE" }
    );
  }
  if (!evalRes.allowed) {
    throw new ForbiddenError(policy.restrictedAreaMessage, {
      code: "POSTCODE_NOT_LAUNCHED",
      portal: "anytrader",
      postcode: evalRes.parsed.normalized,
      postcodeArea: evalRes.parsed.area,
      outwardPostcode: evalRes.parsed.district,
      waitlistEligible: true,
    });
  }

  return {
    enforced: true,
    matchedRule: evalRes.matchedRule,
    normalizedPostcode: evalRes.parsed.normalized,
  };
}

/**
 * Enforces AnyRoller ride booking regional coverage postcode restrictions using either
 * the pickup address postcode or reverse-geocoding pickupLat/pickupLng.
 */
export async function assertAnyRollerRidePostcodeAllowed(input: {
  ridesConfig?: Record<string, any> | null;
  pickupAddress?: string | null;
  pickupPostcode?: string | null;
  pickupLat?: number | null;
  pickupLng?: number | null;
  isAdmin?: boolean;
  fetchFn?: typeof fetch;
}): Promise<{ enforced: boolean; matchedRule: string | null; resolvedPostcode: string | null }> {
  if (input.isAdmin) {
    return { enforced: false, matchedRule: null, resolvedPostcode: null };
  }

  const policy = resolveAnyRollerLaunchPostcodePolicy(input.ridesConfig);
  if (!policy.enabled || !policy.restrictRideBooking) {
    return { enforced: false, matchedRule: null, resolvedPostcode: null };
  }

  let parsed =
    parseUkPostcode(input.pickupPostcode) || extractUkPostcodeFromAddress(input.pickupAddress);

  if (
    !parsed &&
    typeof input.pickupLat === "number" &&
    Number.isFinite(input.pickupLat) &&
    typeof input.pickupLng === "number" &&
    Number.isFinite(input.pickupLng)
  ) {
    const rev = await reverseLookupAuthoritativeUkPostcode(input.pickupLat, input.pickupLng, {
      fetchFn: input.fetchFn,
    });
    if (rev?.postcode) {
      parsed = parseUkPostcode(rev.postcode);
    }
  }

  if (!parsed) {
    throw new ForbiddenError(
      "Could not confirm your pickup postcode within our active AnyRoller launch areas. Please include a UK postcode in your pickup address.",
      {
        code: "POSTCODE_NOT_LAUNCHED",
        portal: "anyroller",
        waitlistEligible: true,
      }
    );
  }

  const evalRes = evaluatePostcodeAgainstAllowedRules(parsed.normalized, policy.allowedPostcodes);
  if (!evalRes.allowed) {
    throw new ForbiddenError(policy.restrictedAreaMessage, {
      code: "POSTCODE_NOT_LAUNCHED",
      portal: "anyroller",
      postcode: parsed.normalized,
      postcodeArea: parsed.area,
      outwardPostcode: parsed.district,
      waitlistEligible: true,
    });
  }

  return {
    enforced: true,
    matchedRule: evalRes.matchedRule,
    resolvedPostcode: parsed.normalized,
  };
}
