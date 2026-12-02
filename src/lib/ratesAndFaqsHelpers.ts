/**
 * Phase C15 — Canonical Standard Rates, Mini-Profile Pricing & Customer FAQs Helpers
 *
 * Single source of truth across:
 * - Profile.tsx / RatesFaqsCard.tsx (trader editing & validation)
 * - PublicProfile.tsx (public rates guide & FAQ accordion)
 * - FindTrades.tsx (search autocomplete, map popups, flipped INFO card, preview sheet & compare modal)
 * - publicProfileProjection.ts & accountLifecycle.ts (safe projection & sanitization)
 */

export const MAX_STANDARD_RATE_GBP = 5000;
export const MAX_DAY_RATE_GBP = 25000;
export const MAX_EXTRA_INFO_LENGTH = 160;
export const MAX_PROFILE_FAQS = 15;
export const MAX_FAQ_QUESTION_LENGTH = 160;
export const MAX_FAQ_ANSWER_LENGTH = 600;

export interface StandardRates {
  callOutFee: number | null;
  hourlyRate: number | null;
  dayRate: number | null;
  extraInfo: string;
}

export interface InstantMatchRatesSummary {
  enabled: boolean;
  callOutFee: number | null;
  hourlyRate: number | null;
  terms: string;
}

export interface ProfileFaqItem {
  id: string;
  question: string;
  answer: string;
}

export interface RatesValidationResult {
  valid: boolean;
  error?: string;
  normalized?: StandardRates;
  firestorePatch?: {
    miniProfileSettings: {
      callOutFee: number | null;
      hourlyRate: number | null;
      dayRate: number | null;
      extraInfo: string;
    };
    miniProfilePricing: {
      callOutFee: number | null;
      hourlyRate: number | null;
      dayRate: number | null;
      extraInfo: string;
    };
    callOutFee: number | null;
    hourlyRate: number | null;
    dayRate: number | null;
    extraInfo: string;
  };
}

export interface FaqValidationResult {
  valid: boolean;
  error?: string;
  cleaned: ProfileFaqItem[];
}

function roundGbp(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Parses a numeric rate input into a clean 2-dp GBP amount within [min, max],
 * returning null if empty/undefined/null, or NaN if invalid/out-of-range.
 */
export function parseRateInput(
  raw: unknown,
  options: { min?: number; max: number }
): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return Number.NaN;
    const min = options.min ?? 0;
    if (parsed < min || parsed > options.max) return Number.NaN;
    return roundGbp(parsed);
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return Number.NaN;
    const min = options.min ?? 0;
    if (raw < min || raw > options.max) return Number.NaN;
    return roundGbp(raw);
  }
  return Number.NaN;
}

/**
 * Lenient reader for stored profile fields: returns a valid finite non-negative GBP number or null.
 * Distinguishes explicit 0 (Free call-out) from missing/unset (null).
 */
export function readStoredRate(
  raw: unknown,
  options: { min?: number; max: number }
): number | null {
  const parsed = parseRateInput(raw, options);
  if (parsed === null || Number.isNaN(parsed)) return null;
  return parsed;
}

/**
 * Resolves a trader's canonical Standard Rates from miniProfilePricing / miniProfileSettings / top-level fields.
 * Never fabricates fake fallback prices like £45/hr or £0/hr when rates are unset.
 */
export function resolveStandardRates(profile: Record<string, any> | null | undefined): StandardRates {
  if (!profile) {
    return { callOutFee: null, hourlyRate: null, dayRate: null, extraInfo: "" };
  }

  const pricing = profile.miniProfilePricing && typeof profile.miniProfilePricing === "object"
    ? profile.miniProfilePricing
    : null;
  const settings = profile.miniProfileSettings && typeof profile.miniProfileSettings === "object"
    ? profile.miniProfileSettings
    : null;

  const rawCallOut = pricing?.callOutFee ?? settings?.callOutFee ?? profile.callOutFee;
  const rawHourly = pricing?.hourlyRate ?? settings?.hourlyRate ?? profile.hourlyRate;
  const rawDay = pricing?.dayRate ?? settings?.dayRate ?? profile.dayRate;
  const rawExtra = pricing?.extraInfo ?? settings?.extraInfo ?? profile.extraInfo ?? profile.pricingNotes ?? "";

  const callOutFee = readStoredRate(rawCallOut, { min: 0, max: MAX_STANDARD_RATE_GBP });
  // Hourly and day rates must be strictly > 0 to be considered configured (legacy 0 placeholders treated as unset)
  const hourlyRate = readStoredRate(rawHourly, { min: 0.01, max: MAX_STANDARD_RATE_GBP });
  const dayRate = readStoredRate(rawDay, { min: 0.01, max: MAX_DAY_RATE_GBP });
  const extraInfo = typeof rawExtra === "string" ? rawExtra.trim().slice(0, MAX_EXTRA_INFO_LENGTH) : "";

  return { callOutFee, hourlyRate, dayRate, extraInfo };
}

export function hasConfiguredStandardRates(profile: Record<string, any> | null | undefined): boolean {
  const rates = resolveStandardRates(profile);
  return (
    rates.callOutFee !== null ||
    rates.hourlyRate !== null ||
    rates.dayRate !== null ||
    rates.extraInfo.length > 0
  );
}

/**
 * Resolves Instant Match emergency dispatch rates without fake £50/hr or £0 fallbacks.
 */
export function resolveInstantMatchRates(profile: Record<string, any> | null | undefined): InstantMatchRatesSummary {
  if (!profile) {
    return { enabled: false, callOutFee: null, hourlyRate: null, terms: "" };
  }
  const imPricing =
    (profile.instantMatchPricing && typeof profile.instantMatchPricing === "object"
      ? profile.instantMatchPricing
      : null) ||
    (profile.instantMatchSettings && typeof profile.instantMatchSettings === "object"
      ? profile.instantMatchSettings
      : null) ||
    {};

  const enabled = Boolean(
    profile.isAvailableForInstantMatch !== undefined
      ? profile.isAvailableForInstantMatch
      : imPricing.enabled === true
  );
  const callOutFee = readStoredRate(imPricing.callOutFee ?? profile.emergencyCallOutFee, {
    min: 0,
    max: MAX_STANDARD_RATE_GBP,
  });
  const hourlyRate = readStoredRate(imPricing.hourlyRate ?? profile.emergencyHourlyRate, {
    min: 0.01,
    max: MAX_STANDARD_RATE_GBP,
  });
  const rawTerms = imPricing.terms ?? profile.emergencyTerms ?? "";
  const terms = typeof rawTerms === "string" ? rawTerms.trim() : "";

  return { enabled, callOutFee, hourlyRate, terms };
}

export function formatGbpAmount(amount: number): string {
  return Number.isInteger(amount) ? `£${amount}` : `£${amount.toFixed(2)}`;
}

export function formatCallOutFeeDisplay(
  callOutFee: number | null,
  emptyLabel = "Not set"
): string {
  if (callOutFee === null) return emptyLabel;
  if (callOutFee === 0) return "Free";
  return formatGbpAmount(callOutFee);
}

export function formatHourlyRateDisplay(
  hourlyRate: number | null,
  emptyLabel = "Quote on request"
): string {
  if (hourlyRate === null || hourlyRate <= 0) return emptyLabel;
  return `${formatGbpAmount(hourlyRate)}/hr`;
}

export function formatDayRateDisplay(
  dayRate: number | null,
  emptyLabel = "Not set"
): string {
  if (dayRate === null || dayRate <= 0) return emptyLabel;
  return `${formatGbpAmount(dayRate)}/day`;
}

/**
 * Compact 1-line rate badge for search dropdowns and map pins.
 * Never fabricates "£0 call-out" for unconfigured traders.
 */
export function formatCompactRateLabel(profile: Record<string, any> | null | undefined): string {
  const rates = resolveStandardRates(profile);
  if (rates.callOutFee === 0) {
    return rates.hourlyRate !== null ? `No call-out • ${formatGbpAmount(rates.hourlyRate)}/hr` : "No call-out fee";
  }
  if (rates.callOutFee !== null) {
    return `${formatGbpAmount(rates.callOutFee)} call-out`;
  }
  if (rates.hourlyRate !== null) {
    return `${formatGbpAmount(rates.hourlyRate)}/hr`;
  }
  if (rates.dayRate !== null) {
    return `${formatGbpAmount(rates.dayRate)}/day`;
  }
  return "Free quotes";
}

/**
 * Pricing summary for the expanded trader preview bottom bar.
 */
export function formatTypicalPricingSummary(profile: Record<string, any> | null | undefined): string {
  if (!profile) return "Free Quotes";
  const jobsDone = Number(profile.totalJobsDone || profile.completedJobsCount || 0);
  const revenue = Number(profile.completedJobsRevenue || 0);
  if (jobsDone >= 5 && revenue > 0) {
    const avg = revenue / jobsDone;
    const lower = Math.round((avg * 0.85) / 10) * 10;
    const upper = Math.round((avg * 1.15) / 10) * 10;
    if (lower > 0 && upper >= lower) {
      return `£${lower} - £${upper}`;
    }
  }

  const rates = resolveStandardRates(profile);
  if (rates.callOutFee !== null && rates.hourlyRate !== null) {
    return `${rates.callOutFee === 0 ? "Free" : formatGbpAmount(rates.callOutFee)} / ${formatGbpAmount(rates.hourlyRate)}/hr`;
  }
  if (rates.callOutFee !== null) {
    return rates.callOutFee === 0 ? "Free Call-Out" : `${formatGbpAmount(rates.callOutFee)} Call-Out`;
  }
  if (rates.hourlyRate !== null) {
    return `${formatGbpAmount(rates.hourlyRate)}/hr`;
  }
  if (rates.dayRate !== null) {
    return `${formatGbpAmount(rates.dayRate)}/day`;
  }
  return "Free Quotes";
}

/**
 * Validates and normalizes trader standard rates from the Mini-Profile Rates modal.
 */
export function validateAndNormalizeStandardRates(input: {
  callOutFee?: unknown;
  hourlyRate?: unknown;
  dayRate?: unknown;
  extraInfo?: unknown;
}): RatesValidationResult {
  const callOutFee = parseRateInput(input.callOutFee, { min: 0, max: MAX_STANDARD_RATE_GBP });
  if (Number.isNaN(callOutFee)) {
    return {
      valid: false,
      error: `Call-out fee must be between £0 and £${MAX_STANDARD_RATE_GBP.toLocaleString()} (leave blank if unset).`,
    };
  }

  const hourlyRate = parseRateInput(input.hourlyRate, { min: 1, max: MAX_STANDARD_RATE_GBP });
  if (Number.isNaN(hourlyRate)) {
    return {
      valid: false,
      error: `Hourly rate must be between £1 and £${MAX_STANDARD_RATE_GBP.toLocaleString()} (leave blank for quote on request).`,
    };
  }

  const dayRate = parseRateInput(input.dayRate, { min: 1, max: MAX_DAY_RATE_GBP });
  if (Number.isNaN(dayRate)) {
    return {
      valid: false,
      error: `Day rate must be between £1 and £${MAX_DAY_RATE_GBP.toLocaleString()} (leave blank if not offered).`,
    };
  }

  const rawExtra = typeof input.extraInfo === "string" ? input.extraInfo.trim() : "";
  if (rawExtra.length > MAX_EXTRA_INFO_LENGTH) {
    return {
      valid: false,
      error: `Extra pricing info must be ${MAX_EXTRA_INFO_LENGTH} characters or fewer.`,
    };
  }

  const normalized: StandardRates = {
    callOutFee,
    hourlyRate,
    dayRate,
    extraInfo: rawExtra,
  };

  const pricingObject = {
    callOutFee: normalized.callOutFee,
    hourlyRate: normalized.hourlyRate,
    dayRate: normalized.dayRate,
    extraInfo: normalized.extraInfo,
  };

  return {
    valid: true,
    normalized,
    firestorePatch: {
      miniProfileSettings: pricingObject,
      miniProfilePricing: pricingObject,
      callOutFee: normalized.callOutFee,
      hourlyRate: normalized.hourlyRate,
      dayRate: normalized.dayRate,
      extraInfo: normalized.extraInfo,
    },
  };
}

/**
 * Sanitizes a miniProfileSettings / miniProfilePricing map before syncing to public_profiles.
 */
export function sanitizeMiniProfilePricingForPublic(
  raw: unknown
): { callOutFee: number | null; hourlyRate: number | null; dayRate: number | null; extraInfo: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const callOutFee = readStoredRate(obj.callOutFee, { min: 0, max: MAX_STANDARD_RATE_GBP });
  const hourlyRate = readStoredRate(obj.hourlyRate, { min: 0.01, max: MAX_STANDARD_RATE_GBP });
  const dayRate = readStoredRate(obj.dayRate, { min: 0.01, max: MAX_DAY_RATE_GBP });
  const extraInfo =
    typeof obj.extraInfo === "string" ? obj.extraInfo.trim().slice(0, MAX_EXTRA_INFO_LENGTH) : "";

  return {
    callOutFee,
    hourlyRate,
    dayRate,
    extraInfo,
  };
}

/**
 * Sanitizes a trader's FAQ list: strips empty entries, enforces length caps, deduplicates
 * case-insensitively on question text, and enforces MAX_PROFILE_FAQS (15).
 */
export function sanitizeFaqsList(raw: unknown): ProfileFaqItem[] {
  if (!Array.isArray(raw)) return [];
  const seenQuestions = new Set<string>();
  const cleaned: ProfileFaqItem[] = [];

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const rawQ = typeof (entry as any).question === "string" ? (entry as any).question.trim() : "";
    const rawA = typeof (entry as any).answer === "string" ? (entry as any).answer.trim() : "";
    if (!rawQ || !rawA) continue;

    const question = rawQ.slice(0, MAX_FAQ_QUESTION_LENGTH);
    const answer = rawA.slice(0, MAX_FAQ_ANSWER_LENGTH);
    const key = question.toLowerCase();
    if (seenQuestions.has(key)) continue;
    seenQuestions.add(key);

    const rawId = typeof (entry as any).id === "string" ? (entry as any).id.trim() : "";
    const safeId = rawId && rawId.length <= 80 ? rawId : `faq_${i + 1}_${key.slice(0, 12).replace(/[^a-z0-9]/g, "")}`;

    cleaned.push({ id: safeId, question, answer });
    if (cleaned.length >= MAX_PROFILE_FAQS) break;
  }

  return cleaned;
}

/**
 * Validates draft FAQs before persisting so half-filled questions/answers are surfaced to the trader
 * instead of being silently dropped.
 */
export function validateFaqsBeforeSave(
  drafts: Array<{ id?: string; question?: string; answer?: string }>
): FaqValidationResult {
  if (!Array.isArray(drafts)) {
    return { valid: true, cleaned: [] };
  }

  if (drafts.length > MAX_PROFILE_FAQS) {
    return {
      valid: false,
      error: `You can publish up to ${MAX_PROFILE_FAQS} FAQs on your profile.`,
      cleaned: [],
    };
  }

  const seenQuestions = new Set<string>();
  const cleaned: ProfileFaqItem[] = [];

  for (let i = 0; i < drafts.length; i++) {
    const item = drafts[i];
    const q = String(item?.question || "").trim();
    const a = String(item?.answer || "").trim();

    if (!q && !a) {
      // Blank row added by mistake — safely ignore on save
      continue;
    }
    if (!q || !a) {
      return {
        valid: false,
        error: `FAQ #${i + 1} needs both a question and an answer before saving.`,
        cleaned: [],
      };
    }
    if (q.length > MAX_FAQ_QUESTION_LENGTH) {
      return {
        valid: false,
        error: `FAQ #${i + 1} question must be ${MAX_FAQ_QUESTION_LENGTH} characters or fewer.`,
        cleaned: [],
      };
    }
    if (a.length > MAX_FAQ_ANSWER_LENGTH) {
      return {
        valid: false,
        error: `FAQ #${i + 1} answer must be ${MAX_FAQ_ANSWER_LENGTH} characters or fewer.`,
        cleaned: [],
      };
    }

    const key = q.toLowerCase();
    if (seenQuestions.has(key)) {
      return {
        valid: false,
        error: `Duplicate FAQ question detected: "${q}". Please remove or reword the duplicate.`,
        cleaned: [],
      };
    }
    seenQuestions.add(key);

    const rawId = typeof item?.id === "string" ? item.id.trim() : "";
    cleaned.push({
      id: rawId && rawId.length <= 80 ? rawId : `faq_${Date.now()}_${i}`,
      question: q,
      answer: a,
    });
  }

  return { valid: true, cleaned };
}
