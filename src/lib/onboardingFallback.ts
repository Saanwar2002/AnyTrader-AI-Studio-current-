/**
 * Pure Firestore-rules-compliant payload builders for client-side Onboarding
 * fallback writes when `/api/account/bootstrap-profile` is temporarily unreachable.
 *
 * Ensures `allow create` vs `allow update` field allowlists in `firestore.rules`
 * are strictly respected so retries and incomplete business-team stub profiles
 * never trigger `PERMISSION_DENIED`.
 */

export interface OnboardingFallbackProfileInput {
  name?: string;
  phone?: string;
  role?: string;
  businessLayer?: string | null;
  businessCategory?: string | null;
  category?: string;
  primaryTrade?: string;
  postcode?: string;
  postcodeArea?: string;
  city?: string;
  county?: string;
  lat?: number | null;
  lng?: number | null;
  trades?: string[];
  subcategories?: string[];
  services?: string[];
  vehicleCategories?: string[] | null;
  isPetFriendly?: boolean;
  referralCode?: string;
}

function deriveOutwardPostcode(raw?: string): string {
  const clean = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!clean) return "";
  return clean.length > 4 ? clean.slice(0, clean.length - 3) : clean;
}

export function buildClientFallbackUserPayload(params: {
  uid: string;
  email: string;
  isAnonymous: boolean;
  safeClientRole: "homeowner" | "tradesperson" | "business" | "fleet_driver";
  profile: OnboardingFallbackProfileInput;
  existingUserDoc: boolean;
  nowValue: unknown;
}): Record<string, unknown> {
  const { uid, email, isAnonymous, safeClientRole, profile, existingUserDoc, nowValue } = params;
  const tradesList = Array.isArray(profile.trades) ? profile.trades : [];
  const subcategoriesList = Array.isArray(profile.subcategories) ? profile.subcategories : [];
  const servicesList = Array.isArray(profile.services) ? profile.services : subcategoriesList;
  const outwardPostcode = profile.postcodeArea || deriveOutwardPostcode(profile.postcode);
  const validCoords =
    typeof profile.lat === "number" &&
    Number.isFinite(profile.lat) &&
    typeof profile.lng === "number" &&
    Number.isFinite(profile.lng)
      ? { lat: profile.lat, lng: profile.lng }
      : {};

  const baseMutableFields: Record<string, unknown> = {
    id: uid,
    uid,
    email,
    name: profile.name ?? "",
    displayName: profile.name ?? "",
    phone: profile.phone ?? "",
    businessCategory: profile.businessCategory ?? "",
    category: profile.category ?? "",
    primaryTrade: profile.primaryTrade ?? "",
    postcode: profile.postcode ?? "",
    ...(outwardPostcode ? { postcodeArea: outwardPostcode } : {}),
    city: profile.city ?? "",
    county: profile.county ?? "",
    ...validCoords,
    trades: tradesList,
    categories: tradesList,
    subcategories: subcategoriesList,
    services: servicesList,
    updatedAt: nowValue,
  };

  if (existingUserDoc) {
    // Strictly obeys `match /users/{userId} allow update` allowlist in firestore.rules:
    // omits create-only keys (`role`, `isAnonymous`, `businessLayer`, `vehicleCategories`,
    // `isPetFriendly`, `referralCode`) so updates on existing stub docs never fail PERMISSION_DENIED.
    return baseMutableFields;
  }

  return {
    ...baseMutableFields,
    isAnonymous: Boolean(isAnonymous),
    role: safeClientRole,
    businessLayer: profile.businessLayer ?? "",
    vehicleCategories: Array.isArray(profile.vehicleCategories) ? profile.vehicleCategories : [],
    isPetFriendly: Boolean(profile.isPetFriendly),
    referralCode: profile.referralCode ?? "",
    createdAt: nowValue,
  };
}

export function buildClientFallbackPublicProfilePayload(params: {
  uid: string;
  profile: OnboardingFallbackProfileInput;
  existingPublicProfileDoc: boolean;
  nowValue: unknown;
}): Record<string, unknown> {
  const { uid, profile, existingPublicProfileDoc, nowValue } = params;
  const tradesList = Array.isArray(profile.trades) ? profile.trades : [];
  const subcategoriesList = Array.isArray(profile.subcategories) ? profile.subcategories : [];
  const servicesList = Array.isArray(profile.services) ? profile.services : subcategoriesList;
  const outwardPostcode = profile.postcodeArea || deriveOutwardPostcode(profile.postcode);
  const validCoords =
    typeof profile.lat === "number" &&
    Number.isFinite(profile.lat) &&
    typeof profile.lng === "number" &&
    Number.isFinite(profile.lng)
      ? { lat: profile.lat, lng: profile.lng }
      : {};

  const baseMutableFields: Record<string, unknown> = {
    id: uid,
    uid,
    name: profile.name ?? "",
    displayName: profile.name ?? "",
    role: profile.role ?? "tradesperson",
    primaryTrade: profile.primaryTrade || "",
    trades: tradesList,
    category: profile.category || "",
    categories: tradesList,
    subcategories: subcategoriesList,
    services: servicesList,
    city: profile.city || "",
    county: profile.county || "",
    ...(outwardPostcode ? { postcodeArea: outwardPostcode, postcode: outwardPostcode } : {}),
    ...validCoords,
    serviceRadius: 20,
    acceptingNewWork: true,
    updatedAt: nowValue,
  };

  if (existingPublicProfileDoc) {
    // Strictly obeys `match /public_profiles/{userId} allow update` in firestore.rules:
    // omits protected trust/verification/rating keys so updates never trigger PERMISSION_DENIED.
    return baseMutableFields;
  }

  return {
    ...baseMutableFields,
    rating: 0,
    trustScore: 0,
    totalReviews: 0,
    verifiedTrader: false,
    isVerified: false,
    videoVerified: false,
    verificationStatus: "unverified",
    createdAt: nowValue,
  };
}
