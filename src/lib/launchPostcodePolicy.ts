/**
 * Shared Isomorphic UK Postcode Launch Policy & Location Cross-Check Engine
 *
 * Pure module (zero Node/Firebase SDK imports) shared by:
 * - Client Onboarding, PostJobWizard, Profile, AnyTraderAdmin, AnyRollerAdmin
 * - Server accountBootstrap, accountUpgrade, createJobCommand, rideOfferDispatch,
 *   pricingConfigPublish, launchWaitlistAndPostcodeChange
 *
 * Fixes UK prefix collisions (e.g. "B" for Birmingham ONLY matches B1-B99,
 * NEVER BD Bradford, BL Bolton, BN Brighton, BS Bristol, etc.).
 */

export type LaunchPostcodeRuleScope = "area" | "district" | "sector" | "full";

export interface ParsedUkPostcode {
  raw: string;
  compact: string;
  normalized: string; // e.g. "HD6 4TF" or outward-only "HD6"
  area: string; // e.g. "HD" or "B"
  district: string; // e.g. "HD6", "B1", "SW1A"
  sector: string | null; // e.g. "HD6 4"
  inward: string | null; // e.g. "4TF"
  isFullPostcode: boolean;
}

export interface ParsedPostcodeRule {
  raw: string;
  normalized: string;
  compact: string;
  scope: LaunchPostcodeRuleScope;
  area: string;
  district: string | null;
  sector: string | null;
  valid: boolean;
  label: string;
}

export interface LaunchPostcodePolicy {
  enabled: boolean;
  restrictProfileCreation: boolean;
  restrictJobPosting: boolean;
  restrictHomeownerSignup: boolean;
  restrictTraderSignup: boolean;
  restrictBusinessSignup: boolean;
  restrictDriverSignup: boolean;
  requireLocationCrossCheck: boolean;
  locationMaxDistanceMiles: number;
  allowedPostcodes: string[];
  restrictedAreaMessage: string;
}

export interface AnyRollerLaunchPostcodePolicy {
  enabled: boolean;
  restrictDriverSignup: boolean;
  restrictRideBooking: boolean;
  requireLocationCrossCheck: boolean;
  locationMaxDistanceMiles: number;
  allowedPostcodes: string[];
  restrictedAreaMessage: string;
}

export const DEFAULT_LOCATION_MAX_DISTANCE_MILES = 15;
export const MIN_LOCATION_MAX_DISTANCE_MILES = 1;
export const MAX_LOCATION_MAX_DISTANCE_MILES = 100;

export const DEFAULT_RESTRICTED_AREA_MESSAGE =
  "Sorry, we haven't launched in your postcode area yet. Join our launch waitlist and we'll email you as soon as your area opens!";

export const DEFAULT_ANYROLLER_RESTRICTED_AREA_MESSAGE =
  "AnyRoller is launching area by area and isn't open in this postcode yet. Join the launch waitlist and we'll notify you as soon as coverage opens!";

// Canonical UK Postcode regexes (including GIR 0AA special case)
const UK_FULL_POSTCODE_REGEX = /^([A-Z]{1,2})(\d[A-Z\d]?)(\d)([A-Z]{2})$/;
const UK_SECTOR_REGEX = /^([A-Z]{1,2})(\d[A-Z\d]?)(\d)$/;
const UK_DISTRICT_REGEX = /^([A-Z]{1,2})(\d[A-Z\d]?)$/;
const UK_AREA_REGEX = /^([A-Z]{1,2})$/;

/**
 * Parses a UK postcode (full or outward/district/sector) into canonical area, district, and sector tokens.
 */
export function parseUkPostcode(rawInput?: string | null): ParsedUkPostcode | null {
  const raw = String(rawInput || "").trim().toUpperCase();
  if (!raw) return null;
  const compact = raw.replace(/[^A-Z0-9]/g, "");
  if (!compact || compact.length < 2 || compact.length > 8) return null;

  if (compact === "GIR0AA") {
    return {
      raw,
      compact,
      normalized: "GIR 0AA",
      area: "GIR",
      district: "GIR",
      sector: "GIR 0",
      inward: "0AA",
      isFullPostcode: true,
    };
  }

  const fullMatch = compact.match(UK_FULL_POSTCODE_REGEX);
  if (fullMatch) {
    const area = fullMatch[1];
    const district = `${fullMatch[1]}${fullMatch[2]}`;
    const sectorDigit = fullMatch[3];
    const inward = `${fullMatch[3]}${fullMatch[4]}`;
    return {
      raw,
      compact,
      normalized: `${district} ${inward}`,
      area,
      district,
      sector: `${district} ${sectorDigit}`,
      inward,
      isFullPostcode: true,
    };
  }

  const sectorMatch = compact.match(UK_SECTOR_REGEX);
  if (sectorMatch) {
    const area = sectorMatch[1];
    const district = `${sectorMatch[1]}${sectorMatch[2]}`;
    const sectorDigit = sectorMatch[3];
    return {
      raw,
      compact,
      normalized: `${district} ${sectorDigit}`,
      area,
      district,
      sector: `${district} ${sectorDigit}`,
      inward: null,
      isFullPostcode: false,
    };
  }

  const districtMatch = compact.match(UK_DISTRICT_REGEX);
  if (districtMatch) {
    const area = districtMatch[1];
    const district = `${districtMatch[1]}${districtMatch[2]}`;
    return {
      raw,
      compact,
      normalized: district,
      area,
      district,
      sector: null,
      inward: null,
      isFullPostcode: false,
    };
  }

  return null;
}

/**
 * Extracts a full UK postcode from a free-text address string (e.g. "10 Downing Street, London SW1A 2AA, UK").
 */
export function extractUkPostcodeFromAddress(address?: string | null): ParsedUkPostcode | null {
  const text = String(address || "").trim().toUpperCase();
  if (!text) return null;
  const matches = text.match(/\b([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|GIR\s*0AA)\b/g);
  if (matches && matches.length > 0) {
    return parseUkPostcode(matches[matches.length - 1]);
  }
  return parseUkPostcode(text);
}

/**
 * Parses and validates an Admin allowed-postcode rule token:
 * - Area:     "B", "HD", "SW"        (matches all postcodes in that exact 1- or 2-letter area)
 * - District: "B1", "HD6", "SW1A"    (matches all postcodes in that exact outward district)
 * - Sector:   "HD6 4", "SW1A 1"      (matches all postcodes in that exact sector)
 * - Full:     "HD6 4TF", "SW1A 1AA"  (matches that exact full postcode)
 */
export function parseLaunchPostcodeRule(rawRule?: string | null): ParsedPostcodeRule {
  const raw = String(rawRule || "").trim().toUpperCase();
  const compact = raw.replace(/[^A-Z0-9]/g, "");

  if (!compact) {
    return {
      raw,
      normalized: "",
      compact: "",
      scope: "area",
      area: "",
      district: null,
      sector: null,
      valid: false,
      label: "Invalid",
    };
  }

  if (UK_AREA_REGEX.test(compact)) {
    return {
      raw,
      normalized: compact,
      compact,
      scope: "area",
      area: compact,
      district: null,
      sector: null,
      valid: true,
      label: `Area: ${compact} (all ${compact} postcodes)`,
    };
  }

  const parsed = parseUkPostcode(compact);
  if (!parsed) {
    return {
      raw,
      normalized: compact,
      compact,
      scope: "area",
      area: "",
      district: null,
      sector: null,
      valid: false,
      label: "Invalid UK postcode rule",
    };
  }

  if (parsed.isFullPostcode) {
    return {
      raw,
      normalized: parsed.normalized,
      compact: parsed.compact,
      scope: "full",
      area: parsed.area,
      district: parsed.district,
      sector: parsed.sector,
      valid: true,
      label: `Exact: ${parsed.normalized}`,
    };
  }

  if (parsed.sector) {
    return {
      raw,
      normalized: parsed.sector,
      compact: parsed.compact,
      scope: "sector",
      area: parsed.area,
      district: parsed.district,
      sector: parsed.sector,
      valid: true,
      label: `Sector: ${parsed.sector}`,
    };
  }

  return {
    raw,
    normalized: parsed.district,
    compact: parsed.compact,
    scope: "district",
    area: parsed.area,
    district: parsed.district,
    sector: null,
    valid: true,
    label: `District: ${parsed.district}`,
  };
}

/**
 * Sanitizes, normalizes, and deduplicates an array of allowed postcode rules.
 */
export function sanitizeAllowedPostcodesList(rawList: unknown): {
  validRules: string[];
  invalidRules: string[];
} {
  const arr = Array.isArray(rawList)
    ? rawList
    : typeof rawList === "string"
      ? rawList.split(/[\n,;]+/)
      : [];

  const seen = new Set<string>();
  const validRules: string[] = [];
  const invalidRules: string[] = [];

  for (const item of arr) {
    const str = String(item || "").trim();
    if (!str) continue;
    const parsed = parseLaunchPostcodeRule(str);
    if (!parsed.valid) {
      invalidRules.push(str);
      continue;
    }
    if (!seen.has(parsed.normalized)) {
      seen.add(parsed.normalized);
      validRules.push(parsed.normalized);
    }
  }

  return { validRules, invalidRules };
}

/**
 * Evaluates whether a UK postcode matches at least one rule in `allowedPostcodes`.
 * Uses exact parsed Area / District / Sector / Full comparison so "B" NEVER matches "BD1 1AA"
 * and "B1" NEVER matches "B10 0AA".
 */
export function evaluatePostcodeAgainstAllowedRules(
  rawPostcode: string | null | undefined,
  allowedPostcodes: string[],
  options: { requireFullPostcode?: boolean } = {}
): {
  allowed: boolean;
  parsed: ParsedUkPostcode | null;
  matchedRule: string | null;
  reason?: string;
} {
  const parsed = parseUkPostcode(rawPostcode);
  if (!parsed) {
    return {
      allowed: false,
      parsed: null,
      matchedRule: null,
      reason: "Please enter a valid UK postcode (e.g. HD6 4TF or SW1A 1AA).",
    };
  }

  if (options.requireFullPostcode && !parsed.isFullPostcode) {
    return {
      allowed: false,
      parsed,
      matchedRule: null,
      reason: "Please enter your full UK postcode (e.g. HD6 4TF).",
    };
  }

  for (const rawRule of allowedPostcodes || []) {
    const rule = parseLaunchPostcodeRule(rawRule);
    if (!rule.valid) continue;

    if (rule.scope === "area" && parsed.area === rule.area) {
      return { allowed: true, parsed, matchedRule: rule.normalized };
    }
    if (rule.scope === "district" && parsed.district === rule.district) {
      return { allowed: true, parsed, matchedRule: rule.normalized };
    }
    if (rule.scope === "sector" && parsed.sector && parsed.sector === rule.sector) {
      return { allowed: true, parsed, matchedRule: rule.normalized };
    }
    if (rule.scope === "full" && parsed.compact === rule.compact) {
      return { allowed: true, parsed, matchedRule: rule.normalized };
    }
  }

  return {
    allowed: false,
    parsed,
    matchedRule: null,
    reason: "Postcode is outside currently launched areas.",
  };
}

/**
 * Resolves canonical AnyTrader regional launch policy from `platform_config/global`.
 */
export function resolveLaunchPostcodePolicy(globalConfig?: Record<string, any> | null): LaunchPostcodePolicy {
  const cfg = globalConfig && typeof globalConfig === "object" ? globalConfig : {};
  const enabled = cfg.onboardingRestrictionsEnabled === true;
  const restrictProfileCreation =
    typeof cfg.restrictProfileCreation === "boolean" ? cfg.restrictProfileCreation : true;
  const restrictJobPosting =
    typeof cfg.restrictJobPosting === "boolean" ? cfg.restrictJobPosting : true;

  const restrictHomeownerSignup =
    typeof cfg.restrictHomeownerSignup === "boolean" ? cfg.restrictHomeownerSignup : true;
  const restrictTraderSignup =
    typeof cfg.restrictTraderSignup === "boolean" ? cfg.restrictTraderSignup : true;
  const restrictBusinessSignup =
    typeof cfg.restrictBusinessSignup === "boolean" ? cfg.restrictBusinessSignup : true;
  const restrictDriverSignup =
    typeof cfg.restrictDriverSignup === "boolean" ? cfg.restrictDriverSignup : true;

  const requireLocationCrossCheck =
    typeof cfg.requireLocationCrossCheck === "boolean" ? cfg.requireLocationCrossCheck : false;

  const rawMaxDist = Number(cfg.locationMaxDistanceMiles);
  const locationMaxDistanceMiles =
    Number.isFinite(rawMaxDist) &&
    rawMaxDist >= MIN_LOCATION_MAX_DISTANCE_MILES &&
    rawMaxDist <= MAX_LOCATION_MAX_DISTANCE_MILES
      ? Math.round(rawMaxDist * 10) / 10
      : DEFAULT_LOCATION_MAX_DISTANCE_MILES;

  const { validRules } = sanitizeAllowedPostcodesList(cfg.allowedPostcodes);
  const restrictedAreaMessage =
    typeof cfg.restrictedAreaMessage === "string" && cfg.restrictedAreaMessage.trim().length > 0
      ? cfg.restrictedAreaMessage.trim().slice(0, 300)
      : DEFAULT_RESTRICTED_AREA_MESSAGE;

  return {
    enabled,
    restrictProfileCreation,
    restrictJobPosting,
    restrictHomeownerSignup,
    restrictTraderSignup,
    restrictBusinessSignup,
    restrictDriverSignup,
    requireLocationCrossCheck,
    locationMaxDistanceMiles,
    allowedPostcodes: validRules,
    restrictedAreaMessage,
  };
}

/**
 * Resolves canonical AnyRoller regional launch policy from `platform_config/rides`.
 */
export function resolveAnyRollerLaunchPostcodePolicy(
  ridesConfig?: Record<string, any> | null
): AnyRollerLaunchPostcodePolicy {
  const cfg = ridesConfig && typeof ridesConfig === "object" ? ridesConfig : {};
  const enabled =
    cfg.anyrollerPostcodeRestrictionsEnabled === true ||
    cfg.anyrollerLaunchRestrictionsEnabled === true;
  const restrictDriverSignup =
    typeof cfg.anyrollerRestrictDriverSignup === "boolean" ? cfg.anyrollerRestrictDriverSignup : true;
  const restrictRideBooking =
    typeof cfg.anyrollerRestrictRideBooking === "boolean" ? cfg.anyrollerRestrictRideBooking : true;
  const requireLocationCrossCheck =
    typeof cfg.anyrollerRequireLocationCrossCheck === "boolean"
      ? cfg.anyrollerRequireLocationCrossCheck
      : false;
  const rawMaxDist = Number(cfg.anyrollerLocationMaxDistanceMiles);
  const locationMaxDistanceMiles =
    Number.isFinite(rawMaxDist) &&
    rawMaxDist >= MIN_LOCATION_MAX_DISTANCE_MILES &&
    rawMaxDist <= MAX_LOCATION_MAX_DISTANCE_MILES
      ? Math.round(rawMaxDist * 10) / 10
      : DEFAULT_LOCATION_MAX_DISTANCE_MILES;
  const { validRules } = sanitizeAllowedPostcodesList(cfg.anyrollerAllowedPostcodes);
  const restrictedAreaMessage =
    typeof cfg.anyrollerRestrictedAreaMessage === "string" &&
    cfg.anyrollerRestrictedAreaMessage.trim().length > 0
      ? cfg.anyrollerRestrictedAreaMessage.trim().slice(0, 300)
      : DEFAULT_ANYROLLER_RESTRICTED_AREA_MESSAGE;

  return {
    enabled,
    restrictDriverSignup,
    restrictRideBooking,
    requireLocationCrossCheck,
    locationMaxDistanceMiles,
    allowedPostcodes: validRules,
    restrictedAreaMessage,
  };
}

/**
 * Returns whether profile signup for a given role is currently gated by AnyTrader's postcode policy.
 */
export function isProfileRoleRestrictedByPolicy(
  policy: LaunchPostcodePolicy,
  role?: string | null
): boolean {
  if (!policy.enabled || !policy.restrictProfileCreation) return false;
  const r = String(role || "").trim().toLowerCase();
  if (r === "admin" || r === "super_admin" || r === "ecosystem_manager") return false;
  if (r === "homeowner" || r === "customer") return policy.restrictHomeownerSignup;
  if (r === "tradesperson" || r === "contractor") return policy.restrictTraderSignup;
  if (r === "business") return policy.restrictBusinessSignup;
  if (r === "fleet_driver" || r === "driver" || r === "taxi_driver") return policy.restrictDriverSignup;
  return true;
}

/**
 * Great-circle Haversine distance in statute miles between two WGS84 coordinates.
 */
export function haversineDistanceMiles(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 3958.7613; // Earth mean radius in miles
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

/**
 * Cross-checks a user's captured device GPS coordinates against the authoritative coordinates
 * of the postcode they entered during signup.
 */
export function evaluateLocationAgainstPostcodeCoords(input: {
  deviceLat: number | null | undefined;
  deviceLng: number | null | undefined;
  postcodeLat: number | null | undefined;
  postcodeLng: number | null | undefined;
  maxDistanceMiles?: number;
}): {
  verified: boolean;
  distanceMiles: number | null;
  maxDistanceMiles: number;
  code: "VERIFIED" | "LOCATION_REQUIRED" | "POSTCODE_COORDS_UNAVAILABLE" | "LOCATION_MISMATCH";
  message: string;
} {
  const maxDist =
    typeof input.maxDistanceMiles === "number" && Number.isFinite(input.maxDistanceMiles) && input.maxDistanceMiles > 0
      ? input.maxDistanceMiles
      : DEFAULT_LOCATION_MAX_DISTANCE_MILES;

  const hasDevice =
    typeof input.deviceLat === "number" &&
    Number.isFinite(input.deviceLat) &&
    typeof input.deviceLng === "number" &&
    Number.isFinite(input.deviceLng);

  if (!hasDevice) {
    return {
      verified: false,
      distanceMiles: null,
      maxDistanceMiles: maxDist,
      code: "LOCATION_REQUIRED",
      message: "Please verify your current GPS location so we can confirm it matches your entered postcode.",
    };
  }

  const hasPostcode =
    typeof input.postcodeLat === "number" &&
    Number.isFinite(input.postcodeLat) &&
    typeof input.postcodeLng === "number" &&
    Number.isFinite(input.postcodeLng);

  if (!hasPostcode) {
    return {
      verified: false,
      distanceMiles: null,
      maxDistanceMiles: maxDist,
      code: "POSTCODE_COORDS_UNAVAILABLE",
      message: "Could not resolve geographic coordinates for the entered UK postcode.",
    };
  }

  const distanceMiles = haversineDistanceMiles(
    input.deviceLat!,
    input.deviceLng!,
    input.postcodeLat!,
    input.postcodeLng!
  );

  if (distanceMiles > maxDist) {
    return {
      verified: false,
      distanceMiles,
      maxDistanceMiles: maxDist,
      code: "LOCATION_MISMATCH",
      message: `Your current device location is ${distanceMiles.toFixed(1)} miles from the entered postcode (maximum allowed: ${maxDist} miles). Please enter your real local postcode.`,
    };
  }

  return {
    verified: true,
    distanceMiles,
    maxDistanceMiles: maxDist,
    code: "VERIFIED",
    message: `Location verified (${distanceMiles.toFixed(1)} miles from postcode).`,
  };
}
