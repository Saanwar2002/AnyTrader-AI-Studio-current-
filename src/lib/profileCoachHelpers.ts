/**
 * Phase C17 — AI Profile Optimizer & Readiness Coach Pure Helpers
 *
 * Centralizes:
 * - Resilient coach state normalization across top-level & nested API payloads
 * - Truthful default bio generation (never fabricates insurance/emergency claims or leaks full postcodes)
 * - Canonical video verification & Stripe payout readiness indicators
 * - Sanitized local demand-gap matching against trader categories
 * - Bounded skill/service normalization when applying confirmed Coach skills
 */

import { TRADE_CATEGORIES, CONSULTANCY_CATEGORIES } from "@/src/constants";
import { CATEGORY_SYNONYMS, categoryMatchesSearch } from "./fuzzyMatch";
import {
  normalizeOfferingsList,
} from "./profileOfferingsAndBadges";
import {
  getEffectiveVideoVerificationStatus,
  isCanonicalTraderVideoVerified,
} from "./videoVerificationHelpers";
import { getOutwardPostcode } from "./utils";
import { extractTraderCategories, extractTraderServices, extractTraderTags } from "./unifiedJobMatching";

const ALL_PROVIDER_CATEGORIES = [...TRADE_CATEGORIES, ...CONSULTANCY_CATEGORIES];

export const ALLOWED_COACH_ACTIONS = [
  "acknowledge",
  "dismiss",
  "record_audit",
  "record_notification",
  "reset_dismissed",
] as const;

export type CoachActionType = (typeof ALLOWED_COACH_ACTIONS)[number];

export interface ProfileCoachState {
  acknowledgedSuggestionIds?: string[];
  dismissedSuggestionIds?: string[];
  lastAuditedAt?: string | null;
  lastHealthScore?: number | null;
  lastNotifiedAt?: string | null;
  coachEnabled?: boolean;
}

export interface SanitizedDemandGap {
  id: string;
  query: string;
  normalizedQuery: string;
  searchCount: number;
  postcodeArea?: string;
  suggestedCategory?: string;
  suggestedTrade?: string;
  gapType?: "unmatched_category" | "no_traders_found";
}

export const GENERIC_LOW_SIGNAL_TAGS = new Set<string>([
  "reliable",
  "fast",
  "quick",
  "expert",
  "friendly",
  "professional",
  "trusted",
  "best",
  "quality",
  "cheap",
  "good",
  "honest",
  "local",
  "experienced",
  "recommended",
  "affordable",
  "top",
  "great",
]);

export interface TagKeywordAuditResult {
  existingTags: string[];
  highSignalTagCount: number;
  genericTagsFound: string[];
  recommendedTags: string[];
  needsEnhancement: boolean;
}

export function isAllowedCoachAction(value: unknown): value is CoachActionType {
  return typeof value === "string" && (ALLOWED_COACH_ACTIONS as readonly string[]).includes(value);
}

/**
 * Normalizes /api/profile/coach/state and /api/profile/coach/acknowledge responses
 * regardless of whether fields are returned at top-level or nested under `state`.
 */
export function normalizeCoachStateResponse(payload: any): ProfileCoachState {
  const source = payload?.state && typeof payload.state === "object" ? payload.state : payload || {};
  const ack = Array.isArray(source.acknowledgedSuggestionIds)
    ? source.acknowledgedSuggestionIds.filter((v: unknown): v is string => typeof v === "string" && v.trim().length > 0)
    : [];
  const dismissed = Array.isArray(source.dismissedSuggestionIds)
    ? source.dismissedSuggestionIds.filter((v: unknown): v is string => typeof v === "string" && v.trim().length > 0)
    : [];
  const rawScore = Number(source.lastHealthScore);
  const lastHealthScore =
    Number.isFinite(rawScore) && rawScore >= 0 && rawScore <= 100 ? Math.round(rawScore) : null;
  const rawCoachEnabled =
    typeof source.coachEnabled === "boolean"
      ? source.coachEnabled
      : typeof payload?.coachEnabled === "boolean"
        ? payload.coachEnabled
        : true;

  return {
    acknowledgedSuggestionIds: Array.from(new Set<string>(ack)).slice(0, 200),
    dismissedSuggestionIds: Array.from(new Set<string>(dismissed)).slice(0, 200),
    lastAuditedAt: typeof source.lastAuditedAt === "string" ? source.lastAuditedAt : null,
    lastNotifiedAt: typeof source.lastNotifiedAt === "string" ? source.lastNotifiedAt : null,
    lastHealthScore,
    coachEnabled: rawCoachEnabled,
  };
}

/**
 * Computes truthful video credential status for the Profile Coach summary bar & suggestions.
 * Pending or rejected videos are NEVER reported as "Verified (+35 pts)".
 */
export function getCoachVideoStatus(profile: Record<string, any> | null | undefined): {
  status: "verified" | "pending" | "rejected" | "none";
  label: string;
  isVerified: boolean;
} {
  if (isCanonicalTraderVideoVerified(profile)) {
    return { status: "verified", label: "Verified (+35 pts)", isVerified: true };
  }
  const effective = getEffectiveVideoVerificationStatus(profile);
  if (effective === "pending") {
    return { status: "pending", label: "Under Review", isVerified: false };
  }
  if (effective === "rejected") {
    return { status: "rejected", label: "Action Needed", isVerified: false };
  }
  return { status: "none", label: "Not Added", isVerified: false };
}

/**
 * Computes truthful Stripe Connect payout readiness for traders & service providers.
 * Matches Profile.tsx by requiring BOTH payoutsEnabled AND chargesEnabled before
 * reporting Stripe Payouts as Connected.
 */
export function getCoachPayoutStatus(profile: Record<string, any> | null | undefined): {
  state: "connected" | "incomplete" | "not_connected";
  label: string;
  isReady: boolean;
} {
  const hasStripeId = Boolean(profile?.stripeAccountId);
  const payoutsEnabled = Boolean(profile?.payoutsEnabled);
  const chargesExplicitlyDisabled = profile?.chargesEnabled === false;
  if (hasStripeId && payoutsEnabled && !chargesExplicitlyDisabled) {
    return { state: "connected", label: "Connected", isReady: true };
  }
  if (hasStripeId || Boolean(profile?.stripeOnboardingComplete)) {
    return { state: "incomplete", label: "Finish Setup", isReady: false };
  }
  return { state: "not_connected", label: "Not Connected", isReady: false };
}

/**
 * Builds a truthful, plain-English default provider bio under 300 characters.
 * - Uses only outward postcode or city (never leaks full street postcode).
 * - Only mentions Public Liability Insurance when actually verified.
 * - Only mentions emergency availability when explicitly opted in.
 * - Supports both tradespeople and consultancy service providers.
 */
export function buildTruthfulDefaultBio(profile: Record<string, any> | null | undefined): string {
  const tradesArr = extractTraderCategories(profile);
  const primaryTrades = tradesArr.slice(0, 2).join(" & ") || "Service Professional";
  const isConsultancy =
    String(profile?.businessLayer || "").trim().toLowerCase() === "consultancy";

  const outwardPostcode = profile?.postcode ? getOutwardPostcode(String(profile.postcode)) : "";
  const city = typeof profile?.city === "string" ? profile.city.trim() : "";
  const location = [city, outwardPostcode].filter(Boolean).join(" ") || "your local area";

  const isInsured = Boolean(profile?.publicLiabilityVerified || profile?.insuranceVerified);
  const acceptsEmergency = profile?.isAvailableForEmergency === true;

  const tailParts: string[] = [];
  if (isInsured) {
    tailParts.push("Verified Public Liability Insurance");
  }
  if (acceptsEmergency) {
    tailParts.push("available for planned projects and emergency call-outs");
  } else {
    tailParts.push(
      isConsultancy
        ? "available for consultations, reports, and project advice"
        : "available for planned projects and local quotes"
    );
  }

  const audience = isConsultancy ? "clients and businesses" : "homeowners";
  const valueProp = isConsultancy
    ? "Focused on clear specialist advice, transparent fees, and dependable delivery."
    : "Focused on quality workmanship, clear upfront pricing, and tidy, reliable service.";

  const bio = `Professional ${primaryTrades} serving ${audience} across ${location}. ${valueProp} ${
    tailParts[0].charAt(0).toUpperCase() + tailParts[0].slice(1)
  }${tailParts.length > 1 ? ` and ${tailParts[1]}` : ""}.`;

  return bio.slice(0, 300).trim();
}

/**
 * Sanitizes aggregated unmatched search demand records returned from /api/profile/coach/demand-gaps.
 * Ensures zero PII (no userId) and bounded strings.
 */
export function sanitizeDemandGapItems(rawItems: unknown): SanitizedDemandGap[] {
  if (!Array.isArray(rawItems)) return [];
  const results: SanitizedDemandGap[] = [];
  const seen = new Set<string>();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, any>;
    if (String(item.status || "").toLowerCase() === "ignored") continue;

    const query = String(item.query || "").trim().slice(0, 80);
    const normalizedQuery = String(item.normalizedQuery || item.id || query)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "_")
      .slice(0, 60);
    if (query.length < 3 || !normalizedQuery || seen.has(normalizedQuery)) continue;

    seen.add(normalizedQuery);
    const count = Number(item.searchCount);
    results.push({
      id: String(item.id || normalizedQuery).slice(0, 60),
      query,
      normalizedQuery,
      searchCount: Number.isFinite(count) && count >= 1 ? Math.round(count) : 1,
      postcodeArea:
        typeof item.postcodeArea === "string" && item.postcodeArea.trim()
          ? item.postcodeArea.trim().toUpperCase().slice(0, 8)
          : undefined,
      suggestedCategory:
        typeof item.suggestedCategory === "string" && item.suggestedCategory.trim()
          ? item.suggestedCategory.trim().slice(0, 80)
          : undefined,
      suggestedTrade:
        typeof item.suggestedTrade === "string" && item.suggestedTrade.trim()
          ? item.suggestedTrade.trim().slice(0, 80)
          : undefined,
      gapType:
        item.gapType === "no_traders_found" ? "no_traders_found" : "unmatched_category",
    });
  }

  return results.sort((a, b) => b.searchCount - a.searchCount);
}

/**
 * Matches aggregated search demand gaps to a provider's declared trades/categories without
 * recommending services the provider already lists or completely out-of-domain trades.
 */
export function filterRelevantDemandGaps(
  demandGaps: SanitizedDemandGap[],
  userTrades: string[],
  userServices: string[],
  maxResults = 3
): SanitizedDemandGap[] {
  if (!Array.isArray(demandGaps) || demandGaps.length === 0 || userTrades.length === 0) {
    return [];
  }

  const normalizedServices = userServices.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean);
  const normalizedTrades = userTrades.map((t) => String(t || "").trim()).filter(Boolean);

  const matched = demandGaps.filter((item) => {
    const q = item.query.toLowerCase().trim();
    if (!q) return false;

    const alreadyHas = normalizedServices.some((s) => s === q || s.includes(q));
    if (alreadyHas) return false;

    return normalizedTrades.some((tradeName) => {
      const lowerTrade = tradeName.toLowerCase();
      if (item.suggestedCategory && item.suggestedCategory.toLowerCase() === lowerTrade) {
        return true;
      }

      const catObj = ALL_PROVIDER_CATEGORIES.find((c) => c.name.toLowerCase() === lowerTrade) || {
        name: tradeName,
        subcategories: [],
      };
      if (categoryMatchesSearch(catObj as any, q)) return true;

      const synonymMeta = CATEGORY_SYNONYMS[q];
      if (synonymMeta && synonymMeta.categoryName.toLowerCase() === lowerTrade) return true;

      const qTokens = q.split(/\s+/).filter((t) => t.length >= 4);
      const tTokens = lowerTrade.split(/[\s,&/]+/).filter((t) => t.length >= 4);
      return qTokens.some((qt) => tTokens.some((tt) => tt.startsWith(qt) || qt.startsWith(tt)));
    });
  });

  return matched.slice(0, maxResults);
}

function toDisplayKeyword(str: string): string {
  return str
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

/**
 * Audits a service provider's search tags & keywords (`tags`, `specialistTags`, `specialisms`)
 * to identify low-signal generic fluff tags and recommend domain-specific job-matching keywords
 * derived from their declared categories, subcategories, synonyms, and local demand gaps.
 */
export function auditProfileTagsAndKeywords(
  profile: Record<string, any> | null | undefined,
  demandGaps: SanitizedDemandGap[] = [],
  maxRecommendations = 6
): TagKeywordAuditResult {
  const existingTags = extractTraderTags(profile);
  const existingServices = extractTraderServices(profile);
  const userCategories = extractTraderCategories(profile);

  const genericTagsFound: string[] = [];
  const highSignalTags: string[] = [];

  for (const tag of existingTags) {
    const lower = tag.trim().toLowerCase();
    if (!lower) continue;
    const words = lower.split(/\s+/).filter(Boolean);
    const isGenericFluff =
      GENERIC_LOW_SIGNAL_TAGS.has(lower) ||
      (words.length > 0 && words.every((w) => GENERIC_LOW_SIGNAL_TAGS.has(w)));
    if (isGenericFluff) {
      genericTagsFound.push(tag);
    } else if (lower.length >= 3) {
      highSignalTags.push(tag);
    }
  }

  const existingTagSet = new Set(existingTags.map((t) => t.trim().toLowerCase()));
  const recommendedTags: string[] = [];
  const seenRecommended = new Set<string>();

  const pushCandidate = (candidate: string) => {
    const clean = candidate.trim().replace(/\s+/g, " ");
    if (clean.length < 3 || clean.length > 48) return;
    const lower = clean.toLowerCase();
    if (
      existingTagSet.has(lower) ||
      seenRecommended.has(lower) ||
      GENERIC_LOW_SIGNAL_TAGS.has(lower)
    ) {
      return;
    }
    seenRecommended.add(lower);
    recommendedTags.push(clean);
  };

  // 1. Prioritize local unmet search demand queries relevant to the provider's categories
  const relevantGaps = filterRelevantDemandGaps(demandGaps, userCategories, existingTags, 3);
  for (const gap of relevantGaps) {
    pushCandidate(toDisplayKeyword(gap.query));
  }

  // 2. Promote the provider's own selected subcategories/services that are not yet mirrored as tags
  for (const svc of existingServices) {
    if (recommendedTags.length >= maxRecommendations) break;
    pushCandidate(svc);
  }

  // 3. Derive domain-specific keywords from official category subcategories & synonym map
  const lowerCategorySet = new Set(userCategories.map((c) => c.toLowerCase()));
  for (const catName of userCategories) {
    if (recommendedTags.length >= maxRecommendations) break;
    const catObj = ALL_PROVIDER_CATEGORIES.find(
      (c) => c.name.toLowerCase() === catName.toLowerCase()
    );
    if (catObj && Array.isArray(catObj.subcategories)) {
      for (const sub of catObj.subcategories) {
        if (recommendedTags.length >= maxRecommendations) break;
        pushCandidate(sub);
      }
    }
  }

  if (recommendedTags.length < maxRecommendations) {
    for (const [synonym, meta] of Object.entries(CATEGORY_SYNONYMS)) {
      if (recommendedTags.length >= maxRecommendations) break;
      if (lowerCategorySet.has(meta.categoryName.toLowerCase()) && synonym.length >= 4) {
        pushCandidate(toDisplayKeyword(synonym));
      }
    }
  }

  const finalRecommended = recommendedTags.slice(0, maxRecommendations);
  const needsEnhancement =
    (highSignalTags.length < 3 || genericTagsFound.length > 0) &&
    (finalRecommended.length > 0 || genericTagsFound.length > 0);

  return {
    existingTags,
    highSignalTagCount: highSignalTags.length,
    genericTagsFound,
    recommendedTags: finalRecommended,
    needsEnhancement,
  };
}

/**
 * Merges and normalizes confirmed Coach skill additions under canonical MAX_OFFERINGS_ITEMS bounds.
 */
export function normalizeCoachSkillsToSave(
  existingServices: unknown,
  confirmedSkills: string[]
): string[] {
  const existing = Array.isArray(existingServices) ? existingServices : [];
  return normalizeOfferingsList([...existing, ...(Array.isArray(confirmedSkills) ? confirmedSkills : [])]);
}

/**
 * Merges and normalizes confirmed Coach search tags/keywords under canonical MAX_OFFERINGS_ITEMS bounds,
 * automatically stripping generic low-signal fluff tags if requested.
 */
export function normalizeCoachTagsToSave(
  existingTags: unknown,
  confirmedTags: string[]
): string[] {
  const existing = Array.isArray(existingTags) ? existingTags : [];
  return normalizeOfferingsList([...existing, ...(Array.isArray(confirmedTags) ? confirmedTags : [])]);
}
