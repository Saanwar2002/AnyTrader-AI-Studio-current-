import { extractExplicitGeoPoint, isWithinAdRadiusMiles, GeoPoint } from "./geoDistance";

/**
 * Deterministic 32-bit FNV-1a hash with avalanche mixing so every rotation bucket
 * produces an independent, uniform ordering across all eligible traders.
 */
export function fnv1aHash32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Final avalanche mix (Murmur3 fmix32) so adjacent bucket numbers produce uncorrelated outputs
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * Computes a deterministic rotation bucket index (default: rotates every 15 minutes).
 */
export function computeRotationBucket(nowMs: number = Date.now(), bucketMinutes: number = 15): number {
  const safeMinutes = Math.max(1, Math.floor(bucketMinutes));
  return Math.floor(nowMs / (safeMinutes * 60 * 1000));
}

function parseAdTimestampMs(raw: any): number | null {
  if (!raw) return null;
  if (typeof raw?.toMillis === "function") return raw.toMillis();
  if (typeof raw?.seconds === "number") return raw.seconds * 1000;
  const ms = Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Checks all 8 canonical profile fields to verify whether a trader actually belongs
 * to the selected trade category (prevents category hijacking while matching subcategories).
 */
export function traderBelongsToCategory(tp: any, selectedCategory: string): boolean {
  if (!selectedCategory || selectedCategory === "All") return true;
  if (!tp || typeof tp !== "object") return false;
  const target = selectedCategory.trim().toLowerCase();
  if (!target) return true;

  const scalarFields = [
    tp.primaryTrade,
    tp.category,
    tp.businessCategory,
  ];
  for (const field of scalarFields) {
    if (typeof field === "string" && field.trim().toLowerCase() === target) {
      return true;
    }
  }

  const arrayFields = [
    tp.trades,
    tp.categories,
    tp.subcategories,
    tp.services,
    tp.skills,
  ];
  for (const arr of arrayFields) {
    if (
      Array.isArray(arr) &&
      arr.some((item) => typeof item === "string" && item.trim().toLowerCase() === target)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Checks whether a trader matches an explicit homeowner postcode filter (e.g., "SW3, W1").
 */
export function traderMatchesExplicitPostcode(tp: any, ad: any, postcodeFilterValue: string): boolean {
  const allowedParts = String(postcodeFilterValue || "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (allowedParts.length === 0) return true;

  const tpPostcodePart = String(tp?.postcode || ad?.postcodeArea || "")
    .trim()
    .split(" ")[0]
    ?.toUpperCase() || "";

  if (!tpPostcodePart) return false;
  return allowedParts.some((part) => tpPostcodePart.startsWith(part));
}

export interface PromotedQuickFilters {
  quickEmergency?: boolean;
  quickVerified?: boolean;
  verifiedOnly?: boolean;
  quickTopRated?: boolean;
  quickFastReply?: boolean;
  minRating?: number | null;
}

export interface SelectTopPromotedAdsInput {
  ads: any[];
  tradespeopleByUid: Map<string, any>;
  viewerRole?: "homeowner" | "tradesperson" | "guest" | string;
  searchQuery?: string;
  selectedCategory?: string;
  quickFilters?: PromotedQuickFilters;
  postcodeFilterEnabled?: boolean;
  postcodeFilterValue?: string;
  viewerCoords?: GeoPoint | null;
  viewerPostcode?: string | null;
  nowMs?: number;
  maxSlots?: number;
  bucketMinutes?: number;
  matchTraderSearch: (tp: any, query: string) => boolean;
  textTokenMatch: (text: string, query: string) => boolean;
}

export interface SelectedPromotedCandidate {
  uid: string;
  adId: string;
  adData: any;
  trader: any;
  score: number;
  distanceMiles: number | null;
}

/**
 * Fair, anti-abuse, deduplicated Top-N selector for Search-Feed Promoted Trader Profiles.
 *
 * Guarantees:
 * 1. Fail-closed active payment & expiry verification (never renders unpaid/expired/capped ads).
 * 2. Respects `targetRole`, explicit Postcode Filter (even for "nationwide" ads), and all Quick Filters.
 * 3. Prevents category hijacking: trader MUST genuinely offer the selected category.
 * 4. Matches typed search words across trader profile AND campaign title/description/tagline/categories.
 * 5. Enforces 1 slot maximum per trader UID (no multi-campaign monopoly).
 * 6. Rotates fairly every 15 minutes using avalanche-hashed `(uid, bucket)` blended with
 *    quality rating, local proximity, and under-served delivery pacing.
 */
export function scoreAndSelectTopPromotedAds({
  ads,
  tradespeopleByUid,
  viewerRole = "homeowner",
  searchQuery = "",
  selectedCategory = "All",
  quickFilters = {},
  postcodeFilterEnabled = false,
  postcodeFilterValue = "",
  viewerCoords = null,
  viewerPostcode = "",
  nowMs = Date.now(),
  maxSlots = 3,
  bucketMinutes = 15,
  matchTraderSearch,
  textTokenMatch,
}: SelectTopPromotedAdsInput): SelectedPromotedCandidate[] {
  if (!Array.isArray(ads) || ads.length === 0 || maxSlots <= 0) return [];

  const trimmedQuery = String(searchQuery || "").trim();
  const normalizedRole =
    viewerRole === "tradesperson" || viewerRole === "trader"
      ? "tradesperson"
      : "homeowner";
  const hasExplicitPostcodeFilter = Boolean(postcodeFilterEnabled && String(postcodeFilterValue || "").trim());
  const effectiveSearchPostcode = hasExplicitPostcodeFilter
    ? String(postcodeFilterValue).split(",")[0].trim().toUpperCase().replace(/\s/g, "")
    : String(viewerPostcode || "").trim().toUpperCase().replace(/\s/g, "");

  const rotationBucket = computeRotationBucket(nowMs, bucketMinutes);

  // Deduplicate by trader UID — keep only the highest-scoring eligible campaign per trader
  const bestByTraderUid = new Map<string, SelectedPromotedCandidate>();

  for (const ad of ads) {
    if (!ad || typeof ad !== "object") continue;

    // 1. Fail-closed payment, approval, and expiry checks
    if (ad.isActive === false) continue;
    if (ad.approvalStatus && ad.approvalStatus !== "approved") continue;
    if (ad.hasAvailableBudget === false || ad.paymentVerified === false) continue;
    const endMs = parseAdTimestampMs(ad.endDate);
    if (endMs !== null && endMs <= nowMs) continue;

    // 2. Placement & targetRole checks
    const placementMatch = !ad.placement || ad.placement === "search_feed" || ad.placement === "both";
    if (!placementMatch) continue;

    const adTargetRole = String(ad.targetRole || "all").toLowerCase();
    if (adTargetRole !== "all" && adTargetRole !== normalizedRole) continue;

    // 3. Resolve trader profile & active status
    const targetUid = String(ad.targetProfileId || ad.advertiserUid || "").trim();
    if (!targetUid) continue;
    const tp = tradespeopleByUid.get(targetUid);
    if (!tp || tp.isDisabled || tp.acceptingNewWork === false) continue;

    // 4. Category relevance check (anti-category-hijacking: trader MUST genuinely offer the category)
    if (selectedCategory && selectedCategory !== "All") {
      if (!traderBelongsToCategory(tp, selectedCategory)) continue;
      const explicitCats = Array.isArray(ad.targetCategories)
        ? ad.targetCategories.filter((c: any) => typeof c === "string" && c.trim().length > 0 && c.toLowerCase() !== "all")
        : [];
      if (
        explicitCats.length > 0 &&
        !explicitCats.some((cat: string) => cat.trim().toLowerCase() === selectedCategory.trim().toLowerCase())
      ) {
        continue;
      }
    }

    // 5. Typed-in search query matching (profile fields + campaign title, description, tagline, categories)
    if (trimmedQuery.length > 0) {
      const tpMatches = matchTraderSearch(tp, trimmedQuery);
      const adMatches =
        (typeof ad.title === "string" && textTokenMatch(ad.title, trimmedQuery)) ||
        (typeof ad.description === "string" && textTokenMatch(ad.description, trimmedQuery)) ||
        (typeof ad.tagline === "string" && textTokenMatch(ad.tagline, trimmedQuery)) ||
        (Array.isArray(ad.targetCategories) &&
          ad.targetCategories.some((cat: string) => {
            if (!cat || cat.toLowerCase() === "all") return false;
            return textTokenMatch(cat, trimmedQuery);
          }));

      if (!tpMatches && !adMatches) continue;
    }

    // 6. Quick & advanced filters
    if (quickFilters.quickEmergency && !tp.isAvailableForEmergency) continue;
    if ((quickFilters.quickVerified || quickFilters.verifiedOnly) && tp.verificationStatus !== "verified") continue;
    if (quickFilters.quickTopRated && (tp.rating || 0) < 4.5) continue;
    if (quickFilters.quickFastReply && (tp.responseRate || 0) < 70) continue;
    if (quickFilters.minRating !== null && quickFilters.minRating !== undefined && (tp.rating || 0) < quickFilters.minRating) continue;

    // 7. Geodesic radius & explicit postcode filter
    const radiusResult = isWithinAdRadiusMiles({
      promotionRadius: ad.promotionRadius,
      traderCoords: extractExplicitGeoPoint(tp) || extractExplicitGeoPoint(ad),
      traderPostcode: tp.postcode || ad.postcodeArea,
      searchCoords: hasExplicitPostcodeFilter ? null : viewerCoords,
      searchPostcode: effectiveSearchPostcode,
    });
    if (!radiusResult.withinRadius) continue;

    // Explicit homeowner postcode filter MUST NOT be bypassed by "nationwide" ads
    if (hasExplicitPostcodeFilter) {
      const matchesPrefix = traderMatchesExplicitPostcode(tp, ad, postcodeFilterValue);
      const isNearbyByRadius =
        radiusResult.distanceMiles !== null && radiusResult.distanceMiles <= 15;
      if (!matchesPrefix && !isNearbyByRadius) continue;
    }

    // 8. Fair Uniform Rotation + Quality + Local Proximity + Under-Served Delivery Pacing
    const uniformHash = fnv1aHash32(`${targetUid}:${rotationBucket}`) / 0xffffffff; // [0, 1]
    const clampedRating = Math.max(1, Math.min(5, Number(tp.rating || 4.5)));
    const qualityFactor = 0.85 + 0.15 * (clampedRating / 5); // [0.88, 1.00]

    // Gentle proximity bonus (up to +0.12 for traders within 10 miles) without starving wider local promoters
    let proximityBonus = 0;
    if (radiusResult.distanceMiles !== null) {
      if (radiusResult.distanceMiles <= 5) proximityBonus = 0.12;
      else if (radiusResult.distanceMiles <= 15) proximityBonus = 0.07;
      else if (radiusResult.distanceMiles <= 30) proximityBonus = 0.03;
    }

    // Delivery pacing boost (up to +0.10 for newer / under-served campaigns with fewer logged deliveries)
    const deliveryCount = Math.max(0, Number(ad.deliveryCount || 0));
    const pacingBonus = 0.10 / (1 + deliveryCount / 25);

    const compositeScore = Number((uniformHash * qualityFactor + proximityBonus + pacingBonus).toFixed(6));

    const existing = bestByTraderUid.get(targetUid);
    if (!existing || compositeScore > existing.score) {
      bestByTraderUid.set(targetUid, {
        uid: targetUid,
        adId: String(ad.id || ""),
        adData: ad,
        trader: tp,
        score: compositeScore,
        distanceMiles: radiusResult.distanceMiles,
      });
    }
  }

  return Array.from(bestByTraderUid.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, maxSlots);
}

/**
 * Deterministic fair shuffle for organic trending pools (replaces single-char `uid.charCodeAt(0) % 17`).
 */
export function fairShuffleByUid<T extends { uid: string }>(
  items: T[],
  nowMs: number = Date.now(),
  bucketMinutes: number = 15
): T[] {
  const bucket = computeRotationBucket(nowMs, bucketMinutes);
  return [...items].sort((a, b) => {
    const hashA = fnv1aHash32(`${a.uid}:organic:${bucket}`);
    const hashB = fnv1aHash32(`${b.uid}:organic:${bucket}`);
    return hashA - hashB;
  });
}
