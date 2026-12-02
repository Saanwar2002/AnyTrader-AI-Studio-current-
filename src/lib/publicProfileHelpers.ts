/**
 * Phase C16 — Public Trader Profile (/profile/:id), SEO & Share Link Helpers
 *
 * Centralizes:
 * - XSS-safe JSON-LD serialization (escapes <, >, &, U+2028, U+2029)
 * - Truthful SEO title / description / canonical URL / OG image / LocalBusiness JSON-LD
 * - Safe external image URL sanitization for avatars, OG images, and portfolio photos
 * - Canonical profile URL generation & resilient Web Share -> Clipboard -> Legacy Copy fallback
 * - ShareType allowlist validation for Strategy 1 privacy share links
 */

import {
  getCanonicalRating,
  getCanonicalReviewCount,
  isCanonicalTraderVerified,
} from "./profileOfferingsAndBadges";
import { sanitizeExternalUrl } from "./safeExternalUrl";

export const VALID_SHARE_TYPES = ["job", "quote", "invoice", "passport", "profile"] as const;
export type ValidShareType = (typeof VALID_SHARE_TYPES)[number];

export function isValidShareType(value: unknown): value is ValidShareType {
  return typeof value === "string" && (VALID_SHARE_TYPES as readonly string[]).includes(value);
}

/**
 * Serializes structured JSON-LD safely for embedding inside <script type="application/ld+json">.
 * Escapes HTML/script breakout sequences (</script>, <!--, -->) and JS line separators.
 */
export function safeJsonLdStringify(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Resolves a safe HTTPS/HTTP image URL for public rendering or OG metadata, rejecting javascript:/data:/invalid URLs.
 */
export function getSafePublicImageUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  const safe = sanitizeExternalUrl(trimmed);
  return safe || undefined;
}

/**
 * Builds the clean canonical public profile URL without transient hash fragments or share query params.
 */
export function buildCanonicalProfileUrl(uid: string, origin?: string): string {
  const baseOrigin =
    (origin && origin.trim().replace(/\/+$/, "")) ||
    (typeof window !== "undefined" && window.location?.origin
      ? window.location.origin.replace(/\/+$/, "")
      : "https://www.anytrader.co.uk");
  const cleanId = encodeURIComponent(String(uid || "").trim());
  return cleanId ? `${baseOrigin}/profile/${cleanId}` : `${baseOrigin}/find-trades`;
}

export interface PublicProfileHeaderInfo {
  mainHeading: string;
  businessSubtitle: string | null;
  isBusinessOnly: boolean;
  isVerified: boolean;
  verifiedBusinessLabel: string;
}

/**
 * Computes truthful public display headings without falsely calling unverified accounts "Verified".
 */
export function resolvePublicProfileDisplayHeader(
  profile: Record<string, any> | null | undefined
): PublicProfileHeaderInfo {
  const isVerified = isCanonicalTraderVerified(profile);
  const isBusinessOnly = Boolean(
    profile?.displayNamePreference === "business_only" || profile?.showBusinessNameOnly
  );
  const businessName = String(profile?.businessName || profile?.companyName || "").trim();
  const personalName = String(profile?.name || profile?.displayName || "").trim();
  const hasBusiness = businessName.length > 0;

  const fallbackName = isVerified ? "Verified Tradesperson" : "AnyTrader Professional";
  const mainHeading =
    isBusinessOnly && hasBusiness
      ? businessName
      : personalName || businessName || fallbackName;

  const businessSubtitle =
    !isBusinessOnly && hasBusiness && personalName && businessName.toLowerCase() !== personalName.toLowerCase()
      ? businessName
      : null;

  return {
    mainHeading,
    businessSubtitle,
    isBusinessOnly,
    isVerified,
    verifiedBusinessLabel: isVerified ? "Verified Trading Business" : "Trading Business",
  };
}

export interface PublicProfileSeoBundle {
  title: string;
  description: string;
  canonical: string;
  ogImage?: string;
  structuredData: Record<string, any>;
}

/**
 * Generates truthful SEO metadata & Schema.org LocalBusiness JSON-LD for /profile/:id.
 * Never claims "Verified Trader" or fabricated AggregateRating for unverified/unreviewed profiles.
 */
export function buildPublicProfileSeoData(
  uid: string,
  profile: Record<string, any>,
  origin?: string
): PublicProfileSeoBundle {
  const header = resolvePublicProfileDisplayHeader(profile);
  const primaryTrade =
    (Array.isArray(profile?.trades) && profile.trades[0]) ||
    profile?.primaryTrade ||
    profile?.trade ||
    profile?.category ||
    "Local Tradesperson";
  const canonical = buildCanonicalProfileUrl(uid, origin);
  const safeAvatar = getSafePublicImageUrl(profile?.photoURL || profile?.avatarUrl || profile?.profileImage);
  const rating = getCanonicalRating(profile);
  const reviewCount = getCanonicalReviewCount(profile);

  const titleSuffix = header.isVerified
    ? `Verified ${primaryTrade}`
    : `${primaryTrade}`;
  const title = `${header.mainHeading} | ${titleSuffix}`;

  const rawBio = typeof profile?.bio === "string" ? profile.bio.trim() : "";
  const description = rawBio
    ? rawBio.slice(0, 160)
    : `View ${header.mainHeading}'s ${primaryTrade} profile on AnyTrader. Check rates, credentials, portfolio, and request a quote.`;

  const areaServed = [profile?.city, profile?.postcodeArea || profile?.postcode]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim())
    .join(", ");

  const structuredData: Record<string, any> = {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    name: header.mainHeading,
    url: canonical,
    description,
    ...(safeAvatar ? { image: safeAvatar } : {}),
    ...(areaServed ? { areaServed } : {}),
    ...(rating !== null && reviewCount > 0
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: Number(rating.toFixed(1)),
            reviewCount,
          },
        }
      : {}),
  };

  return {
    title,
    description,
    canonical,
    ogImage: safeAvatar,
    structuredData,
  };
}

/**
 * Copies text to clipboard safely across modern browsers and restricted iframe environments.
 */
export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy textarea copy
  }

  try {
    if (typeof document !== "undefined" && document.body) {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "true");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.pointerEvents = "none";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      return Boolean(copied);
    }
  } catch {
    return false;
  }

  return false;
}

export type ShareProfileOutcome =
  | { status: "shared" }
  | { status: "copied"; url: string }
  | { status: "cancelled" }
  | { status: "failed"; url: string };

/**
 * Shares a trader's canonical public profile link using Web Share API when allowed,
 * automatically falling back to clipboard copy if Web Share is unavailable or blocked (e.g., inside iframes).
 */
export async function shareProfileWithFallback(params: {
  uid: string;
  displayName?: string;
  origin?: string;
}): Promise<ShareProfileOutcome> {
  const url = buildCanonicalProfileUrl(params.uid, params.origin);
  const name = String(params.displayName || "this trader").trim();

  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({
        title: `${name} on AnyTrader`,
        text: `Check out ${name}'s profile on AnyTrader!`,
        url,
      });
      return { status: "shared" };
    } catch (err: any) {
      if (err?.name === "AbortError") {
        return { status: "cancelled" };
      }
      // Fall back to clipboard copy when navigator.share is blocked by iframe permissions / desktop policies
    }
  }

  const copied = await copyTextWithFallback(url);
  if (copied) {
    return { status: "copied", url };
  }
  return { status: "failed", url };
}
