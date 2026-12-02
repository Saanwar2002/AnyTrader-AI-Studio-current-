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

import { TRADE_CATEGORIES } from "@/src/constants";
import { CATEGORY_SYNONYMS, categoryMatchesSearch } from "./fuzzyMatch";
import {
  normalizeOfferingsList,
} from "./profileOfferingsAndBadges";
import {
  getEffectiveVideoVerificationStatus,
  isCanonicalTraderVideoVerified,
} from "./videoVerificationHelpers";
import { getOutwardPostcode } from "./utils";

export const ALLOWED_COACH_ACTIONS = [
  "acknowledge",
  "dismiss",
  "record_audit",
  "reset_dismissed",
] as const;

export type CoachActionType = (typeof ALLOWED_COACH_ACTIONS)[number];

export interface ProfileCoachState {
  acknowledgedSuggestionIds?: string[];
  dismissedSuggestionIds?: string[];
  lastAuditedAt?: string | null;
  lastHealthScore?: number | null;
  lastNotifiedAt?: string | null;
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

  return {
    acknowledgedSuggestionIds: Array.from(new Set<string>(ack)).slice(0, 200),
    dismissedSuggestionIds: Array.from(new Set<string>(dismissed)).slice(0, 200),
    lastAuditedAt: typeof source.lastAuditedAt === "string" ? source.lastAuditedAt : null,
    lastNotifiedAt: typeof source.lastNotifiedAt === "string" ? source.lastNotifiedAt : null,
    lastHealthScore,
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
 * Computes truthful Stripe Connect payout readiness for traders.
 */
export function getCoachPayoutStatus(profile: Record<string, any> | null | undefined): {
  state: "connected" | "incomplete" | "not_connected";
  label: string;
  isReady: boolean;
} {
  const hasStripeId = Boolean(profile?.stripeAccountId);
  const payoutsEnabled = Boolean(profile?.payoutsEnabled);
  const chargesEnabled = Boolean(profile?.chargesEnabled);
  if (hasStripeId && (payoutsEnabled || chargesEnabled)) {
    return { state: "connected", label: "Connected", isReady: true };
  }
  if (hasStripeId || Boolean(profile?.stripeOnboardingComplete)) {
    return { state: "incomplete", label: "Finish Setup", isReady: false };
  }
  return { state: "not_connected", label: "Not Connected", isReady: false };
}

/**
 * Builds a truthful, plain-English default trader bio under 300 characters.
 * - Uses only outward postcode or city (never leaks full street postcode).
 * - Only mentions Public Liability Insurance when actually verified.
 * - Only mentions emergency availability when explicitly opted in.
 */
export function buildTruthfulDefaultBio(profile: Record<string, any> | null | undefined): string {
  const tradesArr = Array.isArray(profile?.trades)
    ? profile.trades.filter((t: unknown): t is string => typeof t === "string" && t.trim().length > 0)
    : profile?.trade
      ? [String(profile.trade).trim()]
      : [];
  const primaryTrades = tradesArr.slice(0, 2).join(" & ") || "Trade Professional";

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
    tailParts.push("available for planned projects and local quotes");
  }

  const bio = `Professional ${primaryTrades} serving homeowners across ${location}. Focused on quality workmanship, clear upfront pricing, and tidy, reliable service. ${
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
 * Matches aggregated search demand gaps to a trader's declared trades without recommending
 * services the trader already lists or completely out-of-domain trades.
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

      const catObj = TRADE_CATEGORIES.find((c) => c.name.toLowerCase() === lowerTrade) || {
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
