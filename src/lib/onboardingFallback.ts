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
  businessLayer?: string;
  businessCategory?: string;
  category?: string;
  primaryTrade?: string;
  postcode?: string;
  city?: string;
  county?: string;
  trades?: string[];
  subcategories?: string[];
  vehicleCategories?: string[];
  isPetFriendly?: boolean;
  referralCode?: string;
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
    city: profile.city ?? "",
    county: profile.county ?? "",
    trades: Array.isArray(profile.trades) ? profile.trades : [],
    subcategories: Array.isArray(profile.subcategories) ? profile.subcategories : [],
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

  const baseMutableFields: Record<string, unknown> = {
    id: uid,
    uid,
    name: profile.name ?? "",
    displayName: profile.name ?? "",
    role: profile.role ?? "tradesperson",
    primaryTrade: profile.primaryTrade || "",
    trades: Array.isArray(profile.trades) ? profile.trades : [],
    category: profile.category || "",
    categories: Array.isArray(profile.trades) ? profile.trades : [],
    subcategories: Array.isArray(profile.subcategories) ? profile.subcategories : [],
    city: profile.city || "",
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
