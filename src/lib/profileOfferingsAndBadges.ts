import { PROFESSIONAL_BADGES } from "../constants";
import { isCanonicalTraderVideoVerified } from "./videoVerificationHelpers";

/**
 * Canonical Badge Awarding, Selection, Anti-Spoofing & Profile Offerings Helpers (Phase C14)
 *
 * Security Invariants:
 * 1. Traders may ONLY self-select non-privileged service promises / guarantees
 *    (`SELECTABLE_GUARANTEE_BADGE_IDS`).
 * 2. Verification & performance badges (`id_verified`, `fully_insured`, `community_hero`,
 *    `video_verified`, `top_rated`, `fast_responder`, `milestone_10`, `milestone_50`,
 *    `auditioned_pro`, `vetted_pro`, `verified_pro`, `guarantee_1k`, `guarantee_500`,
 *    `founding_member`, `local_favorite`) are STRICTLY server/data-derived and can NEVER
 *    be self-awarded via client writes or profile toggles.
 * 3. Search Feed cards display at most `MAX_SEARCH_FEED_BADGES` (4) badges, and every
 *    badge displayed is validated against the trader's real server-backed status or active
 *    selectable guarantees.
 */

export const SELECTABLE_GUARANTEE_BADGE_IDS = [
  "no_call_out",
  "emergency_24_7",
  "free_estimates",
  "guaranteed_work",
  "local_business",
  "senior_discount",
] as const;

export type SelectableGuaranteeBadgeId = (typeof SELECTABLE_GUARANTEE_BADGE_IDS)[number];

/**
 * Legacy IDs present inside `PROFESSIONAL_BADGES` that represent verified / earned status
 * and MUST NEVER be manually self-toggled by traders.
 */
export const SYSTEM_EARNED_PROFESSIONAL_BADGE_IDS = [
  "id_verified",
  "fully_insured",
  "community_hero",
] as const;

export const PINNABLE_EARNED_BADGE_IDS = [
  "id_verified",
  "fully_insured",
  "video_verified",
  "community_hero",
  "top_rated",
  "fast_responder",
  "milestone_10",
  "milestone_50",
  "auditioned_pro",
  "vetted_pro",
  "verified_pro",
  "guarantee_1k",
  "guarantee_500",
  "founding_member",
  "local_favorite",
] as const;

export type PinnableEarnedBadgeId = (typeof PINNABLE_EARNED_BADGE_IDS)[number];

export const ALLOWED_SEARCH_FEED_BADGE_IDS = [
  ...SELECTABLE_GUARANTEE_BADGE_IDS,
  ...PINNABLE_EARNED_BADGE_IDS,
] as const;

const SELECTABLE_SET = new Set<string>(SELECTABLE_GUARANTEE_BADGE_IDS);
const SYSTEM_EARNED_SET = new Set<string>([
  ...SYSTEM_EARNED_PROFESSIONAL_BADGE_IDS,
  ...PINNABLE_EARNED_BADGE_IDS,
]);
const ALLOWED_SEARCH_SET = new Set<string>(ALLOWED_SEARCH_FEED_BADGE_IDS);

export const MAX_SEARCH_FEED_BADGES = 4;
export const MAX_OFFERINGS_ITEMS = 15;
export const MAX_PORTFOLIO_IMAGES = 20;
export const MAX_PORTFOLIO_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_PORTFOLIO_IMAGE_TYPES = new Set<string>([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
]);

const ALLOWED_PORTFOLIO_EXTENSIONS = new Set<string>([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".heic",
  ".heif",
]);

export interface ProfessionalBadgeOption {
  id: string;
  name: string;
  icon: string;
  color: string;
  isSystemEarned: boolean;
  requirementHint?: string;
}

const EARNED_REQUIREMENT_HINTS: Record<string, string> = {
  id_verified: "Auto-awarded once Admin approves your Photo ID in the Verification Center.",
  fully_insured: "Auto-awarded once Admin approves your active Public Liability Insurance.",
  community_hero: "Auto-awarded automatically after completing 3+ boosted emergency jobs.",
  video_verified: "Auto-awarded once Admin approves your Video Credential introduction.",
};

export function isSelectableGuaranteeBadgeId(id: string): id is SelectableGuaranteeBadgeId {
  return typeof id === "string" && SELECTABLE_SET.has(id);
}

export function isSystemEarnedBadgeId(id: string): boolean {
  return typeof id === "string" && SYSTEM_EARNED_SET.has(id);
}

export function getSelectableGuaranteeCatalog(): ProfessionalBadgeOption[] {
  return PROFESSIONAL_BADGES.filter((b) => SELECTABLE_SET.has(b.id)).map((b) => ({
    ...b,
    isSystemEarned: false,
  }));
}

export function getSystemEarnedCatalog(): ProfessionalBadgeOption[] {
  const fromProfessional = PROFESSIONAL_BADGES.filter((b) =>
    (SYSTEM_EARNED_PROFESSIONAL_BADGE_IDS as readonly string[]).includes(b.id)
  ).map((b) => ({
    ...b,
    isSystemEarned: true,
    requirementHint: EARNED_REQUIREMENT_HINTS[b.id],
  }));

  const hasVideo = fromProfessional.some((b) => b.id === "video_verified");
  if (!hasVideo) {
    fromProfessional.push({
      id: "video_verified",
      name: "Video Verified",
      icon: "ShieldCheck",
      color: "indigo",
      isSystemEarned: true,
      requirementHint: EARNED_REQUIREMENT_HINTS.video_verified,
    });
  }
  return fromProfessional;
}

export function isCanonicalTraderVerified(profile: any): boolean {
  if (!profile || typeof profile !== "object") return false;
  const status = String(profile.verificationStatus || "").toLowerCase();
  if (status === "rejected" || status === "revoked") return false;
  if (status === "verified" || status === "vetted" || status === "auditioned") {
    return true;
  }
  return Boolean(
    profile.isVerified === true ||
      profile.verifiedTrader === true ||
      profile.verified === true ||
      profile.idVerified === true
  );
}

export function isCanonicalTraderInsured(profile: any): boolean {
  if (!profile || typeof profile !== "object") return false;
  if (profile.publicLiabilityVerified === true || profile.insuranceVerified === true) {
    return true;
  }
  if (Array.isArray(profile.verificationDocs)) {
    const nowMs = Date.now();
    return profile.verificationDocs.some((doc: any) => {
      const typeLower = String(doc?.type || "").toLowerCase();
      const isLiability = typeLower.includes("public liability") || typeLower.includes("insurance");
      if (!isLiability) return false;
      const statusLower = String(doc?.status || "").toLowerCase();
      if (statusLower !== "approved" && statusLower !== "verified") return false;
      if (doc?.expiryDate) {
        const expMs = Date.parse(String(doc.expiryDate));
        if (Number.isFinite(expMs) && expMs < nowMs) return false;
      }
      return true;
    });
  }
  return false;
}

export function getCanonicalCompletedJobsCount(profile: any): number {
  if (!profile || typeof profile !== "object") return 0;
  const candidates = [
    profile.totalJobsDone,
    profile.completedJobsCount,
    profile.totalJobsCompleted,
    profile.completedJobs,
    profile.jobsCompleted,
    profile.jobsDone,
  ];
  for (const val of candidates) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) return Math.floor(num);
  }
  return 0;
}

export function getCanonicalReviewCount(profile: any): number {
  if (!profile || typeof profile !== "object") return 0;
  const candidates = [profile.totalReviews, profile.reviewsCount, profile.reviewCount];
  for (const val of candidates) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) return Math.floor(num);
  }
  return 0;
}

export function getCanonicalRating(profile: any): number | null {
  if (!profile || typeof profile !== "object") return null;
  const reviewCount = getCanonicalReviewCount(profile);
  const rawRating = Number(profile.rating);
  if (reviewCount <= 0 || !Number.isFinite(rawRating) || rawRating <= 0) {
    return null;
  }
  return Math.min(5, Math.max(0, rawRating));
}

export function getCanonicalResponseRate(profile: any): number | null {
  if (!profile || typeof profile !== "object") return null;
  for (const candidate of [profile.responseRate, profile.acceptanceRate]) {
    if (candidate === null || candidate === undefined || candidate === "") continue;
    const num = Number(candidate);
    if (Number.isFinite(num) && num > 0) {
      return Math.min(100, Math.round(num));
    }
  }
  return null;
}

export function getCanonicalTrustScore(profile: any): number | null {
  if (!profile || typeof profile !== "object") return null;
  if (profile.trustScore === null || profile.trustScore === undefined || profile.trustScore === "") {
    return null;
  }
  const num = Number(profile.trustScore);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(100, Math.round(num));
}

export function getMemberSinceYear(createdAt: any): number | null {
  if (!createdAt) return null;
  if (typeof createdAt === "object") {
    if (typeof createdAt.toDate === "function") {
      const d = createdAt.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d.getFullYear() : null;
    }
    const secs = createdAt.seconds ?? createdAt._seconds;
    if (typeof secs === "number" && Number.isFinite(secs)) {
      return new Date(secs * 1000).getFullYear();
    }
  }
  if (createdAt instanceof Date) {
    return Number.isNaN(createdAt.getTime()) ? null : createdAt.getFullYear();
  }
  if (typeof createdAt === "number" && Number.isFinite(createdAt)) {
    const ms = createdAt > 1e12 ? createdAt : createdAt * 1000;
    return new Date(ms).getFullYear();
  }
  if (typeof createdAt === "string") {
    const parsed = Date.parse(createdAt);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).getFullYear();
    }
  }
  return null;
}

/**
 * Strips any spoofed system-earned badge IDs (`id_verified`, `fully_insured`, `community_hero`)
 * or invalid/legacy strings so `professionalBadges` contains strictly selectable guarantees.
 */
export function sanitizeSelectableProfessionalBadges(raw: unknown): SelectableGuaranteeBadgeId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: SelectableGuaranteeBadgeId[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!SELECTABLE_SET.has(clean) || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean as SelectableGuaranteeBadgeId);
    if (result.length >= SELECTABLE_GUARANTEE_BADGE_IDS.length) break;
  }
  return result;
}

/**
 * Computes the canonical set of server-backed earned & verified badge IDs a trader legitimately holds.
 */
export function getSystemEarnedBadgeIds(profile: any): string[] {
  if (!profile || typeof profile !== "object") return [];
  const ids: string[] = [];

  if (profile.isFoundingMember === true) {
    ids.push("founding_member");
  }

  const rating = getCanonicalRating(profile);
  const reviewCount = getCanonicalReviewCount(profile);
  if (rating !== null && rating >= 4.8 && reviewCount >= 5) {
    ids.push("top_rated");
  }

  const responseRate = getCanonicalResponseRate(profile);
  if (responseRate !== null && responseRate >= 90) {
    ids.push("fast_responder");
  }

  const boostedEmergencyJobsDone = Number(profile.boostedEmergencyJobsDone || 0);
  if (Number.isFinite(boostedEmergencyJobsDone) && boostedEmergencyJobsDone >= 3) {
    ids.push("community_hero");
  }

  const jobsDone = getCanonicalCompletedJobsCount(profile);
  if (jobsDone >= 50) {
    ids.push("milestone_50");
  } else if (jobsDone >= 10) {
    ids.push("milestone_10");
  }

  const statusLower = String(profile.verificationStatus || "").toLowerCase();
  if (statusLower === "auditioned") {
    ids.push("auditioned_pro");
  } else if (statusLower === "vetted") {
    ids.push("vetted_pro");
  } else if (isCanonicalTraderVerified(profile)) {
    ids.push("verified_pro");
  }

  if (isCanonicalTraderVerified(profile)) {
    ids.push("id_verified");
  }

  if (isCanonicalTraderInsured(profile)) {
    ids.push("fully_insured");
  }

  if (isCanonicalTraderVideoVerified(profile)) {
    ids.push("video_verified");
  }

  const tierLower = String(profile.tier || profile.tierId || "").toLowerCase();
  if (tierLower.includes("elite") || tierLower.includes("gold")) {
    ids.push("guarantee_1k");
  } else if (tierLower.includes("pro") || tierLower.includes("silver") || profile.isFoundingMember === true) {
    ids.push("guarantee_500");
  }

  if (profile.isLocalFavorite === true) {
    ids.push("local_favorite");
  }

  return ids;
}

/**
 * Sanitizes a trader's `searchFeedBadges` selection:
 * - Strictly bounded to `MAX_SEARCH_FEED_BADGES` (4).
 * - Only keeps IDs from `ALLOWED_SEARCH_FEED_BADGE_IDS` that the trader ACTUALLY holds
 *   (either in their active `selectableBadges` OR in `getSystemEarnedBadgeIds(profile)`).
 * - Prevents any client from pinning spoofed `id_verified`, `fully_insured`, or `community_hero`.
 */
export function sanitizeSearchFeedBadges(
  raw: unknown,
  selectableBadges?: string[] | null,
  profile?: any
): string[] {
  if (!Array.isArray(raw)) return [];
  const activeSelectable = new Set<string>(
    sanitizeSelectableProfessionalBadges(
      selectableBadges ?? profile?.professionalBadges ?? profile?.badges ?? []
    )
  );
  const earnedSet = new Set<string>(profile ? getSystemEarnedBadgeIds(profile) : []);

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!ALLOWED_SEARCH_SET.has(clean) || seen.has(clean)) continue;
    if (!activeSelectable.has(clean) && !earnedSet.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
    if (result.length >= MAX_SEARCH_FEED_BADGES) break;
  }
  return result;
}

/**
 * Structural allowlist sanitization for `searchFeedBadges` when full trader document context
 * is not available (e.g. generic payload projection); render-time resolution still enforces
 * server-backed verification for every earned badge.
 */
export function sanitizeSearchFeedBadgeIdsShape(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!ALLOWED_SEARCH_SET.has(clean) || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
    if (result.length >= MAX_SEARCH_FEED_BADGES) break;
  }
  return result;
}

export interface ResolvedTraderBadges {
  selectableGuaranteeIds: SelectableGuaranteeBadgeId[];
  selectableGuarantees: ProfessionalBadgeOption[];
  earnedBadgeIds: string[];
  searchCardBadgeIds: string[];
}

/**
 * Single Source of Truth for every profile card surface:
 * - TraderIdentityCard
 * - BioOfferingsCard
 * - PublicProfile
 * - FindTrades (front card, flipped INFO card, expanded preview bottom sheet)
 * - JobDetails & QuoteComparisonModal
 */
export function resolveTraderCardBadges(profile: any): ResolvedTraderBadges {
  if (!profile || typeof profile !== "object") {
    return {
      selectableGuaranteeIds: [],
      selectableGuarantees: [],
      earnedBadgeIds: [],
      searchCardBadgeIds: [],
    };
  }

  // Merge both professionalBadges (canonical) and legacy badges (sanitized strictly to selectable guarantees)
  const rawGuarantees = [
    ...(Array.isArray(profile.professionalBadges) ? profile.professionalBadges : []),
    ...(Array.isArray(profile.badges) ? profile.badges : []),
  ];
  const selectableGuaranteeIds = sanitizeSelectableProfessionalBadges(rawGuarantees);
  const selectableGuarantees = selectableGuaranteeIds
    .map((id) => PROFESSIONAL_BADGES.find((b) => b.id === id))
    .filter((b): b is (typeof PROFESSIONAL_BADGES)[number] => Boolean(b))
    .map((b) => ({ ...b, isSystemEarned: false }));

  const earnedBadgeIds = getSystemEarnedBadgeIds(profile);

  // Explicit trader-pinned Search Card badges (filtered strictly to legitimately held IDs)
  const explicitSearchIds = sanitizeSearchFeedBadges(
    profile.searchFeedBadges,
    selectableGuaranteeIds,
    profile
  );

  let searchCardBadgeIds = explicitSearchIds;
  if (searchCardBadgeIds.length === 0) {
    // Sensible automatic curation when trader hasn't explicitly pinned Search Card badges:
    // prioritize top real earned signals first, then active selectable guarantees (max 4 total).
    const priorityEarned = [
      "top_rated",
      "video_verified",
      "fully_insured",
      "fast_responder",
      "community_hero",
      "founding_member",
      "milestone_50",
      "milestone_10",
    ].filter((id) => earnedBadgeIds.includes(id));

    const combined = Array.from(new Set([...priorityEarned, ...selectableGuaranteeIds]));
    searchCardBadgeIds = combined.slice(0, MAX_SEARCH_FEED_BADGES);
  }

  return {
    selectableGuaranteeIds,
    selectableGuarantees,
    earnedBadgeIds,
    searchCardBadgeIds,
  };
}

/**
 * Normalizes trades, specialist skills, tags, or services lists:
 * trims whitespace, strips leading `#`, case-insensitively deduplicates,
 * and caps length + count.
 */
export function normalizeOfferingsList(
  raw: unknown,
  maxItems: number = MAX_OFFERINGS_ITEMS,
  maxItemLength: number = 80
): string[] {
  const sourceArray: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : [];

  const seenLower = new Set<string>();
  const cleaned: string[] = [];

  for (const entry of sourceArray) {
    const rawStr =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object"
          ? String(
              (entry as any).name ||
                (entry as any).title ||
                (entry as any).label ||
                (entry as any).service ||
                ""
            )
          : "";

    const normalized = rawStr.replace(/^#+/, "").trim().slice(0, maxItemLength).trim();
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seenLower.has(key)) continue;
    seenLower.add(key);
    cleaned.push(normalized);
    if (cleaned.length >= maxItems) break;
  }

  return cleaned;
}

export function validatePortfolioImageFile(file: {
  name?: string;
  type?: string;
  size?: number;
}): { valid: boolean; error?: string } {
  if (!file) {
    return { valid: false, error: "No image file selected." };
  }

  const mime = String(file.type || "").toLowerCase().trim();
  const name = String(file.name || "").toLowerCase().trim();
  const extMatch = name.match(/\.[a-z0-9]+$/);
  const ext = extMatch ? extMatch[0] : "";

  if (mime === "image/svg+xml" || ext === ".svg") {
    return {
      valid: false,
      error: "SVG files are not permitted for portfolio uploads. Please upload a JPG, PNG, or WebP photo.",
    };
  }

  const hasValidMime = mime ? ALLOWED_PORTFOLIO_IMAGE_TYPES.has(mime) : false;
  const hasValidExt = ext ? ALLOWED_PORTFOLIO_EXTENSIONS.has(ext) : false;

  if (!hasValidMime && !hasValidExt) {
    return {
      valid: false,
      error: "Unsupported image format. Please upload JPG, PNG, WebP, GIF, or HEIC photos.",
    };
  }

  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) {
    return { valid: false, error: "The selected image file appears to be empty." };
  }

  if (size > MAX_PORTFOLIO_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error: "Each portfolio image must be 10 MB or smaller.",
    };
  }

  return { valid: true };
}

export function dedupePortfolioUrls(urls: unknown, maxItems: number = MAX_PORTFOLIO_IMAGES): string[] {
  if (!Array.isArray(urls)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of urls) {
    const url = typeof item === "string" ? item.trim() : "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    result.push(url);
    if (result.length >= maxItems) break;
  }
  return result;
}

export interface PortfolioMediaItem {
  id: string;
  url: string;
  title?: string;
  description?: string;
  isCover?: boolean;
}

function isSafePortfolioDisplayUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://") || trimmed.startsWith("data:image/")) {
    return trimmed;
  }
  return null;
}

/**
 * Single canonical source of truth for trader portfolio media across Main Profile (Option A),
 * Midi Preview Card (Option A), and Search Feed Mini Card Camera Trigger / Lightbox (Option C).
 * Preserves cover order from `profile.portfolio` first, merges any legacy/consultancy `portfolioItems`,
 * deduplicates by URL, and enforces MAX_PORTFOLIO_IMAGES (20).
 */
export function extractCanonicalPortfolioMedia(
  profileLike: any,
  portfolioItems?: any[],
  fallbackTitlePrefix?: string,
  maxItems: number = MAX_PORTFOLIO_IMAGES
): PortfolioMediaItem[] {
  const results: PortfolioMediaItem[] = [];
  const seen = new Set<string>();
  const titlePrefix = typeof fallbackTitlePrefix === "string" && fallbackTitlePrefix.trim()
    ? fallbackTitlePrefix.trim()
    : typeof profileLike?.businessName === "string" && profileLike.businessName.trim()
      ? profileLike.businessName.trim()
      : typeof profileLike?.name === "string" && profileLike.name.trim()
        ? profileLike.name.trim()
        : "Work Showcase";

  const pushItem = (rawUrl: unknown, id: string, title?: string, description?: string) => {
    if (results.length >= maxItems) return;
    const safeUrl = isSafePortfolioDisplayUrl(rawUrl);
    if (!safeUrl || seen.has(safeUrl)) return;
    seen.add(safeUrl);
    results.push({
      id,
      url: safeUrl,
      title: title?.trim() || `${titlePrefix} — Photo ${results.length + 1}`,
      description: description?.trim() || undefined,
      isCover: results.length === 0,
    });
  };

  // 1. Primary trader portfolio array (synced between users/{uid} and public_profiles/{uid})
  const rawPrimary =
    Array.isArray(profileLike?.portfolio) && profileLike.portfolio.length > 0
      ? profileLike.portfolio
      : Array.isArray(profileLike?.portfolioPhotos) && profileLike.portfolioPhotos.length > 0
        ? profileLike.portfolioPhotos
        : Array.isArray(profileLike?.workPhotos) && profileLike.workPhotos.length > 0
          ? profileLike.workPhotos
          : Array.isArray(profileLike?.portfolioImages) && profileLike.portfolioImages.length > 0
            ? profileLike.portfolioImages
            : [];

  rawPrimary.forEach((entry: any, idx: number) => {
    if (typeof entry === "string") {
      pushItem(entry, `portfolio-${idx}`);
    } else if (entry && typeof entry === "object") {
      pushItem(
        entry.url || entry.imageUrl || entry.photoUrl || entry.imageUrls?.[0],
        entry.id || `portfolio-obj-${idx}`,
        typeof entry.title === "string" ? entry.title : undefined,
        typeof entry.description === "string" ? entry.description : undefined
      );
    }
  });

  // 2. Optional structured portfolioItems collection docs
  if (Array.isArray(portfolioItems)) {
    portfolioItems.forEach((item: any, idx: number) => {
      if (!item) return;
      if (typeof item === "string") {
        pushItem(item, `item-str-${idx}`);
        return;
      }
      const urls: unknown[] = Array.isArray(item.imageUrls) && item.imageUrls.length > 0
        ? item.imageUrls
        : [item.imageUrl || item.url || item.photoUrl];
      urls.forEach((u, uIdx) => {
        pushItem(
          u,
          `${item.id || `item-${idx}`}-${uIdx}`,
          typeof item.title === "string" ? item.title : undefined,
          typeof item.description === "string" ? item.description : undefined
        );
      });
    });
  }

  return results;
}

/**
 * Replaces a portfolio image URL in-place at `index`, keeping slot ordering & Cover position intact.
 */
export function replacePortfolioUrlAtIndex(
  urls: unknown,
  index: number,
  newUrl: string,
  maxItems: number = MAX_PORTFOLIO_IMAGES
): string[] {
  const cleanList = dedupePortfolioUrls(urls, maxItems);
  const trimmedNew = String(newUrl || "").trim();
  if (!trimmedNew) return cleanList;
  if (index < 0 || index >= cleanList.length) {
    return dedupePortfolioUrls([...cleanList, trimmedNew], maxItems);
  }
  const next = [...cleanList];
  next[index] = trimmedNew;
  return dedupePortfolioUrls(next, maxItems);
}

/**
 * Moves a portfolio image URL from `fromIndex` to `toIndex` (e.g. mobile arrows or Set as Cover -> 0).
 */
export function movePortfolioUrl(
  urls: unknown,
  fromIndex: number,
  toIndex: number,
  maxItems: number = MAX_PORTFOLIO_IMAGES
): string[] {
  const cleanList = dedupePortfolioUrls(urls, maxItems);
  if (
    fromIndex < 0 ||
    fromIndex >= cleanList.length ||
    toIndex < 0 ||
    toIndex >= cleanList.length ||
    fromIndex === toIndex
  ) {
    return cleanList;
  }
  const next = [...cleanList];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Best-effort client-side image compression before uploading to Firebase Storage
 * so mobile carousels stay snappy even with 20 high-res phone photos.
 */
export async function compressPortfolioImageFile(
  file: File,
  maxDimension: number = 1440,
  quality: number = 0.82
): Promise<File> {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    !file ||
    !file.type.startsWith("image/") ||
    file.type === "image/gif" ||
    file.type === "image/heic" ||
    file.type === "image/heif" ||
    file.size < 220 * 1024
  ) {
    return file;
  }

  return new Promise<File>((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width >= height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(file);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const outputMime = file.type === "image/webp" ? "image/webp" : "image/jpeg";
        const outputExt = outputMime === "image/webp" ? ".webp" : ".jpg";
        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            if (!blob || blob.size >= file.size) {
              resolve(file);
              return;
            }
            const baseName = file.name.replace(/\.[^/.]+$/, "") || "portfolio_photo";
            resolve(new File([blob], `${baseName}${outputExt}`, { type: outputMime, lastModified: Date.now() }));
          },
          outputMime,
          quality
        );
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

