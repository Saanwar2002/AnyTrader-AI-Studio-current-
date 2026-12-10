import {
  isPropertyOnlyBusinessAccount,
  isTradeProviderAccount,
  type AccountRoleLike,
} from "./accountRoles";

export type CanonicalTraderTierKey = "payg" | "pro" | "premium" | "platinum";

export const TERMINAL_SUBSCRIPTION_STATUSES = [
  "canceled",
  "cancelled",
  "unpaid",
  "incomplete_expired",
  "free",
] as const;

export const CANONICAL_TRADER_TIER_LABELS: Record<CanonicalTraderTierKey, string> = {
  payg: "Free Explorer",
  pro: "Silver Professional",
  premium: "Gold Elite",
  platinum: "Platinum Enterprise",
};

export const CANONICAL_TRADER_DEFAULT_COMMISSIONS: Record<CanonicalTraderTierKey, number> = {
  payg: 0.05,
  pro: 0.035,
  premium: 0.025,
  platinum: 0.015,
};

export const CANONICAL_TRADER_DEFAULT_COMMISSION_CAP_GBP = 250;
export const VIDEO_PRO_MATCH_SCORE_POINTS = 25;

export interface SubscriptionPlanCardModel {
  id: string;
  name: string;
  rawKey: CanonicalTraderTierKey;
  price: number;
  commission: number; // Percentage 0..100 for UI display
  description: string;
  features: string[];
  maxQuotes: number | null; // null = unlimited
  maxAcceptedQuotes: number | null; // null = unlimited
  limitPeriod: "monthly" | "lifetime";
  leadFee: number;
  includesRecommendation: boolean;
  isPopular?: boolean;
}

export interface TierQuotaConfig {
  canonicalTier: CanonicalTraderTierKey;
  displayName: string;
  maxQuotes: number | null;
  maxAcceptedQuotes: number | null;
  limitPeriod: "monthly" | "lifetime";
}

export function isTerminalSubscriptionStatus(status?: unknown): boolean {
  const normalized = String(status ?? "").trim().toLowerCase();
  return (TERMINAL_SUBSCRIPTION_STATUSES as readonly string[]).includes(normalized);
}

export function normalizeCanonicalTraderTier(rawTier?: string | null): CanonicalTraderTierKey {
  if (!rawTier) return "payg";
  const clean = String(rawTier).trim().toLowerCase();

  if (
    clean.includes("platinum") ||
    clean.includes("enterprise") ||
    clean.includes("powerhouse")
  ) {
    return "platinum";
  }
  if (
    clean.includes("gold") ||
    clean.includes("elite") ||
    clean.includes("premium") ||
    clean.includes("business professional")
  ) {
    return "premium";
  }
  if (
    clean.includes("silver") ||
    clean.includes("pro") ||
    clean.includes("professional")
  ) {
    return "pro";
  }
  return "payg";
}

export function resolveEffectiveTraderTier(profile?: Record<string, any> | null): {
  canonicalTier: CanonicalTraderTierKey;
  displayName: string;
  isTerminal: boolean;
  isPaidActive: boolean;
  isFoundingPro: boolean;
} {
  if (!profile) {
    return {
      canonicalTier: "payg",
      displayName: CANONICAL_TRADER_TIER_LABELS.payg,
      isTerminal: false,
      isPaidActive: false,
      isFoundingPro: false,
    };
  }

  const isTerminal = isTerminalSubscriptionStatus(profile.subscriptionStatus);
  const rawTier = String(profile.tierId || profile.tier || "").trim();
  const rawLower = rawTier.toLowerCase();
  const isFoundingMember = Boolean(profile.isFoundingMember);

  if (isFoundingMember && (!rawTier || rawLower === "free trial") && !isTerminal) {
    return {
      canonicalTier: "pro",
      displayName: "Founding PRO",
      isTerminal: false,
      isPaidActive: true,
      isFoundingPro: true,
    };
  }

  const canonicalTier: CanonicalTraderTierKey = isTerminal
    ? "payg"
    : normalizeCanonicalTraderTier(rawTier);

  const isFoundingPro = isFoundingMember && canonicalTier === "pro" && !isTerminal;
  const displayName = isFoundingPro
    ? "Founding PRO"
    : CANONICAL_TRADER_TIER_LABELS[canonicalTier];

  const statusLower = String(profile.subscriptionStatus || "").trim().toLowerCase();
  const isPaidActive =
    !isTerminal &&
    canonicalTier !== "payg" &&
    (statusLower === "active" || statusLower === "trialing" || isFoundingPro);

  return {
    canonicalTier,
    displayName,
    isTerminal,
    isPaidActive,
    isFoundingPro,
  };
}

function normalizeQuotaLimit(value: unknown, fallback: number | null): number | null {
  if (value === "unlimited" || value === Infinity) return null;
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  if (parsed >= 9999) return null;
  return Math.floor(parsed);
}

const DEFAULT_QUOTAS: Record<
  CanonicalTraderTierKey,
  { maxQuotes: number | null; maxAcceptedQuotes: number | null }
> = {
  payg: { maxQuotes: 10, maxAcceptedQuotes: 2 },
  pro: { maxQuotes: 50, maxAcceptedQuotes: 15 },
  premium: { maxQuotes: null, maxAcceptedQuotes: null },
  platinum: { maxQuotes: null, maxAcceptedQuotes: null },
};

const CANONICAL_FALLBACK_TIERS: SubscriptionPlanCardModel[] = [
  {
    id: "price_payg",
    name: "Free Explorer",
    rawKey: "payg",
    price: 0,
    commission: 5,
    description: "Start risk-free. 5% Platform Commission.",
    maxQuotes: 10,
    maxAcceptedQuotes: 2,
    limitPeriod: "monthly",
    leadFee: 0,
    includesRecommendation: false,
    features: [
      "Up to 10 Quotes / Month",
      "5% Platform Commission",
      "Standard Profile Visibility",
      "Digital Quotes & Invoicing",
    ],
  },
  {
    id: "price_pro",
    name: "Silver Professional",
    rawKey: "pro",
    price: 19.99,
    commission: 3.5,
    description: "Built for active independent tradespeople.",
    maxQuotes: 50,
    maxAcceptedQuotes: 15,
    limitPeriod: "monthly",
    leadFee: 0,
    includesRecommendation: true,
    isPopular: true,
    features: [
      "Up to 50 Quotes / Month",
      "Reduced 3.5% Commission",
      "Enhanced Verification Badge",
      "AI Material Sourcing Assistant",
      "Priority Search Ranking",
    ],
  },
  {
    id: "price_premium",
    name: "Gold Elite",
    rawKey: "premium",
    price: 49.99,
    commission: 2.5,
    description: "Top professional tier for high-volume trades.",
    maxQuotes: null,
    maxAcceptedQuotes: null,
    limitPeriod: "monthly",
    leadFee: 0,
    includesRecommendation: true,
    features: [
      "Unlimited Quotes & Accepted Jobs",
      "Ultra-low 2.5% Commission",
      "Branded Invoicing & Tax Reports",
      "Client SMS Notifications",
      "Dedicated Phone Support",
    ],
  },
  {
    id: "price_platinum",
    name: "Platinum Enterprise",
    rawKey: "platinum",
    price: 99.99,
    commission: 1.5,
    description: "Scale your business with the lowest commission.",
    maxQuotes: null,
    maxAcceptedQuotes: null,
    limitPeriod: "monthly",
    leadFee: 0,
    includesRecommendation: true,
    features: [
      "Unlimited Quotes & Team Seats",
      "Lowest 1.5% Commission",
      "Multi-seat Team Management",
      "Automated CP12/EICR Dispatch",
      "Custom API & Accounting Integration",
    ],
  },
];

function formatLiveCommissionPct(commissionPct: number): string {
  return Number.isInteger(commissionPct) ? `${commissionPct}%` : `${Number(commissionPct.toFixed(2))}%`;
}

function syncDynamicTierText(
  text: string,
  commissionPct: number,
  maxQuotes: number | null,
  limitPeriod: "monthly" | "lifetime"
): string {
  let updated = text.replace(
    /(\d+(?:\.\d+)?)\s*%(?=\s*(?:platform\s+)?commission)/gi,
    formatLiveCommissionPct(commissionPct)
  );
  if (maxQuotes === null) {
    updated = updated.replace(
      /Up to \d+\s+Quotes\s*\/\s*(?:Month|Lifetime)/gi,
      "Unlimited Quotes"
    );
  } else {
    const periodLabel = limitPeriod === "lifetime" ? "Lifetime" : "Month";
    updated = updated.replace(
      /Up to \d+\s+Quotes\s*\/\s*(?:Month|Lifetime)/gi,
      `Up to ${maxQuotes} Quotes / ${periodLabel}`
    );
  }
  return updated;
}

export function resolveTraderSubscriptionTiers(
  globalTiers?: Record<string, any> | null,
  platformConfig?: Record<string, any> | null,
  isFounding: boolean = false
): SubscriptionPlanCardModel[] {
  let standardTiers: SubscriptionPlanCardModel[] = [];

  const rawGlobal = globalTiers?.providerModels?.one_off_trades?.tiers;
  if (rawGlobal && typeof rawGlobal === "object" && Object.keys(rawGlobal).length > 0) {
    standardTiers = Object.entries(rawGlobal)
      .map(([tierKey, tier]: [string, any]) => {
        const canonicalKey = normalizeCanonicalTraderTier(tierKey);
        const displayName = CANONICAL_TRADER_TIER_LABELS[canonicalKey];
        const rawComm = Number(tier?.commission);
        const defaultCommPct = CANONICAL_TRADER_DEFAULT_COMMISSIONS[canonicalKey] * 100;
        const pctComm = Number.isFinite(rawComm)
          ? Number((rawComm > 1 ? rawComm : rawComm * 100).toFixed(2))
          : defaultCommPct;
        const defaults = DEFAULT_QUOTAS[canonicalKey];
        const fallbackModel = CANONICAL_FALLBACK_TIERS.find((t) => t.rawKey === canonicalKey);
        const resolvedMaxQuotes = normalizeQuotaLimit(tier?.maxQuotes, defaults.maxQuotes);
        const resolvedLimitPeriod: "monthly" | "lifetime" =
          tier?.limitPeriod === "lifetime" ? "lifetime" : "monthly";
        const rawDescription = String(tier?.description || fallbackModel?.description || "");
        const rawFeatures =
          Array.isArray(tier?.features) && tier.features.length > 0
            ? tier.features.map((f: unknown) => String(f))
            : fallbackModel?.features || [];
        return {
          id: `price_${canonicalKey}`,
          name: displayName,
          rawKey: canonicalKey,
          price: Number.isFinite(Number(tier?.price)) ? Number(tier.price) : (fallbackModel?.price ?? 0),
          commission: pctComm,
          description: syncDynamicTierText(rawDescription, pctComm, resolvedMaxQuotes, resolvedLimitPeriod),
          features: rawFeatures.map((f) =>
            syncDynamicTierText(f, pctComm, resolvedMaxQuotes, resolvedLimitPeriod)
          ),
          maxQuotes: resolvedMaxQuotes,
          maxAcceptedQuotes: normalizeQuotaLimit(tier?.maxAcceptedQuotes, defaults.maxAcceptedQuotes),
          limitPeriod: resolvedLimitPeriod,
          leadFee: Number.isFinite(Number(tier?.leadFee)) ? Number(tier.leadFee) : 0,
          includesRecommendation:
            typeof tier?.includesRecommendation === "boolean"
              ? tier.includesRecommendation
              : canonicalKey !== "payg",
          isPopular: canonicalKey === "pro",
        };
      })
      .sort((a, b) => a.price - b.price);
  } else if (Array.isArray(platformConfig?.feeTiers) && platformConfig.feeTiers.length > 0) {
    standardTiers = platformConfig.feeTiers
      .map((ft: any) => {
        const canonicalKey = normalizeCanonicalTraderTier(ft?.rawKey || ft?.name);
        const defaults = DEFAULT_QUOTAS[canonicalKey];
        const fallbackModel = CANONICAL_FALLBACK_TIERS.find((t) => t.rawKey === canonicalKey);
        const rawComm = Number(ft?.commission);
        const pctComm = Number.isFinite(rawComm)
          ? Number(rawComm.toFixed(2))
          : CANONICAL_TRADER_DEFAULT_COMMISSIONS[canonicalKey] * 100;
        const resolvedMaxQuotes = normalizeQuotaLimit(ft?.maxQuotes, defaults.maxQuotes);
        const resolvedLimitPeriod: "monthly" | "lifetime" =
          ft?.limitPeriod === "lifetime" ? "lifetime" : "monthly";
        const rawDescription = String(ft?.description || fallbackModel?.description || "");
        const rawFeatures =
          Array.isArray(ft?.features) && ft.features.length > 0
            ? ft.features.map((f: unknown) => String(f))
            : ft?.description
            ? [String(ft.description)]
            : fallbackModel?.features || [];
        return {
          id: `price_${canonicalKey}`,
          name: String(ft?.name || CANONICAL_TRADER_TIER_LABELS[canonicalKey]),
          rawKey: canonicalKey,
          price: Number.isFinite(Number(ft?.price)) ? Number(ft.price) : (fallbackModel?.price ?? 0),
          commission: pctComm,
          description: syncDynamicTierText(rawDescription, pctComm, resolvedMaxQuotes, resolvedLimitPeriod),
          features: rawFeatures.map((f: string) =>
            syncDynamicTierText(f, pctComm, resolvedMaxQuotes, resolvedLimitPeriod)
          ),
          maxQuotes: resolvedMaxQuotes,
          maxAcceptedQuotes: normalizeQuotaLimit(ft?.maxAcceptedQuotes, defaults.maxAcceptedQuotes),
          limitPeriod: resolvedLimitPeriod,
          leadFee: Number.isFinite(Number(ft?.leadFee)) ? Number(ft.leadFee) : 0,
          includesRecommendation:
            typeof ft?.includesRecommendation === "boolean"
              ? ft.includesRecommendation
              : canonicalKey !== "payg",
          isPopular: canonicalKey === "pro",
        };
      })
      .sort((a: SubscriptionPlanCardModel, b: SubscriptionPlanCardModel) => a.price - b.price);
  } else {
    standardTiers = CANONICAL_FALLBACK_TIERS.map((tier) => ({
      ...tier,
      features: [...tier.features],
    }));
  }

  if (!isFounding) return standardTiers;

  return standardTiers.map((tier) => {
    if (tier.rawKey === "pro") {
      const hasLifetimeFeature = tier.features.some((f) =>
        f.toLowerCase().includes("lifetime discount")
      );
      return {
        ...tier,
        name: "Founding PRO",
        price: 9.99,
        description: "Your exclusive founding reward. Lifetime price locked.",
        features: hasLifetimeFeature
          ? tier.features
          : [...tier.features, "Lifetime Discount Locked"],
      };
    }
    return tier;
  });
}

export function resolveCommissionCapGbp(
  globalTiers?: Record<string, any> | null,
  platformConfig?: Record<string, any> | null
): number {
  const rawCapVal =
    globalTiers?.providerModels?.one_off_trades?.commissionCapGbp ??
    globalTiers?.commissionCapGbp ??
    platformConfig?.commissionCapGbp;
  const parsed =
    rawCapVal === undefined || rawCapVal === null || rawCapVal === ""
      ? CANONICAL_TRADER_DEFAULT_COMMISSION_CAP_GBP
      : Number(rawCapVal);
  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : CANONICAL_TRADER_DEFAULT_COMMISSION_CAP_GBP;
}

export function resolveTierQuotaConfig(
  profile?: Record<string, any> | null,
  globalTiers?: Record<string, any> | null,
  platformConfig?: Record<string, any> | null
): TierQuotaConfig {
  const effective = resolveEffectiveTraderTier(profile);
  const tiers = resolveTraderSubscriptionTiers(
    globalTiers,
    platformConfig,
    Boolean(profile?.isFoundingMember)
  );
  const matched = tiers.find((t) => t.rawKey === effective.canonicalTier);
  const defaults = DEFAULT_QUOTAS[effective.canonicalTier];

  return {
    canonicalTier: effective.canonicalTier,
    displayName: matched?.name || effective.displayName,
    maxQuotes: matched ? matched.maxQuotes : defaults.maxQuotes,
    maxAcceptedQuotes: matched ? matched.maxAcceptedQuotes : defaults.maxAcceptedQuotes,
    limitPeriod: matched?.limitPeriod || "monthly",
  };
}

export function parseFirestoreTimestampToMs(value: unknown): number {
  if (value === null || value === undefined) return 0;

  if (typeof value === "number" && Number.isFinite(value)) {
    // Support both milliseconds and Unix seconds
    return value > 1e11 ? value : value > 0 ? value * 1000 : 0;
  }

  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : 0;
  }

  if (typeof value === "object") {
    const obj = value as Record<string, any>;
    if (typeof obj.toMillis === "function") {
      try {
        const ms = Number(obj.toMillis());
        return Number.isFinite(ms) ? ms : 0;
      } catch {
        return 0;
      }
    }
    const seconds =
      typeof obj.seconds === "number"
        ? obj.seconds
        : typeof obj._seconds === "number"
        ? obj._seconds
        : NaN;
    if (Number.isFinite(seconds)) {
      const nanos = Number(obj.nanoseconds ?? obj._nanoseconds ?? 0);
      return seconds * 1000 + (Number.isFinite(nanos) ? Math.floor(nanos / 1e6) : 0);
    }
  }

  return 0;
}

export function countPeriodQuotesSafely(
  quotes: ReadonlyArray<{ createdAt?: unknown; submittedAt?: unknown; status?: unknown }>,
  options?: { isLifetime?: boolean; now?: Date }
): { quotes: number; acceptedQuotes: number } {
  const now = options?.now ?? new Date();
  const isLifetime = Boolean(options?.isLifetime);
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  let quotesCount = 0;
  let acceptedCount = 0;

  for (const q of quotes) {
    const createdAtMs =
      parseFirestoreTimestampToMs(q?.createdAt) ||
      parseFirestoreTimestampToMs(q?.submittedAt);
    if (isLifetime || createdAtMs >= startOfMonth) {
      quotesCount += 1;
      if (String(q?.status || "").trim().toLowerCase() === "accepted") {
        acceptedCount += 1;
      }
    }
  }

  return { quotes: quotesCount, acceptedQuotes: acceptedCount };
}

export function isUnlimitedQuota(limit?: number | "unlimited" | null): boolean {
  if (limit === null || limit === undefined || limit === "unlimited") return true;
  return !Number.isFinite(limit) || limit >= 9999;
}

export function formatQuotaDisplay(
  used: number,
  limit?: number | "unlimited" | null
): {
  text: string;
  percent: number;
  isAtLimit: boolean;
  isUnlimited: boolean;
} {
  const safeUsed = Math.max(0, Math.floor(Number.isFinite(used) ? used : 0));
  if (isUnlimitedQuota(limit)) {
    return {
      text: `${safeUsed} / Unlimited`,
      percent: safeUsed > 0 ? 100 : 0,
      isAtLimit: false,
      isUnlimited: true,
    };
  }
  const safeLimit = Math.max(1, Math.floor(Number(limit)));
  return {
    text: `${safeUsed} / ${safeLimit}`,
    percent: Math.min(Math.round((safeUsed / safeLimit) * 100), 100),
    isAtLimit: safeUsed >= safeLimit,
    isUnlimited: false,
  };
}

export function resolveAddonSubscriptionState(profile?: Record<string, any> | null) {
  const isExclusiveActive = Boolean(
    profile?.hasExclusiveAddon &&
      profile?.isExclusiveActive !== false &&
      !isTerminalSubscriptionStatus(profile?.exclusiveSubscriptionStatus)
  );
  const isVideoProActive = Boolean(
    profile?.hasVerifiedVideoProSubscription &&
      !isTerminalSubscriptionStatus(profile?.videoProSubscriptionStatus)
  );
  const isAppointmentsActive = Boolean(
    (profile?.hasAppointmentsAddon || profile?.appointmentSettings?.enabled) &&
      !isTerminalSubscriptionStatus(profile?.appointmentsSubscriptionStatus)
  );
  const isLandlordProActive = Boolean(
    (profile?.isLandlord || profile?.homeownerTierId === "landlord" || profile?.tier === "landlord") &&
      !isTerminalSubscriptionStatus(profile?.homeownerSubscriptionStatus)
  );
  const isGoldDriverActive = Boolean(
    (profile?.isGoldDriver || profile?.driverTier === "gold") &&
      !isTerminalSubscriptionStatus(profile?.driverSubscriptionStatus)
  );

  return {
    isExclusiveActive,
    isExclusiveCanceling: isExclusiveActive && Boolean(profile?.exclusiveCancelAtPeriodEnd),
    isVideoProActive,
    isVideoProCanceling: isVideoProActive && Boolean(profile?.videoProCancelAtPeriodEnd),
    isAppointmentsActive,
    isAppointmentsCanceling: isAppointmentsActive && Boolean(profile?.appointmentsCancelAtPeriodEnd),
    isLandlordProActive,
    isLandlordCanceling:
      isLandlordProActive &&
      Boolean(
        profile?.homeownerCancelAtPeriodEnd ??
          (profile?.subscriptionType === "landlord" && profile?.cancelAtPeriodEnd)
      ),
    isGoldDriverActive,
    isGoldDriverCanceling: isGoldDriverActive && Boolean(profile?.driverCancelAtPeriodEnd),
  };
}

const TRUSTED_STRIPE_HOSTS = new Set([
  "checkout.stripe.com",
  "billing.stripe.com",
  "connect.stripe.com",
  "dashboard.stripe.com",
]);

export function isTrustedStripeOrAppRedirectUrl(
  rawUrl: unknown,
  currentOrigin?: string
): boolean {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" && TRUSTED_STRIPE_HOSTS.has(parsed.hostname.toLowerCase())) {
      return true;
    }
    if (currentOrigin) {
      const originUrl = new URL(currentOrigin);
      if (
        parsed.origin === originUrl.origin &&
        (parsed.protocol === "https:" ||
          (parsed.protocol === "http:" &&
            (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")))
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function formatBillingPeriodDate(isoString?: string | null): string {
  if (!isoString) return "End of current period";
  try {
    const parsedMs = parseFirestoreTimestampToMs(isoString);
    if (!parsedMs) return "End of current period";
    return new Date(parsedMs).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return "End of current period";
  }
}

export function resolveFreeTierAccountEligibility(
  userData: AccountRoleLike | null | undefined,
  requestedTierName: string
): { allowed: boolean; bucket: "homeowner" | "trader" | null; reason?: string } {
  const normalizedTier = String(requestedTierName || "").trim().toLowerCase();
  const role = String(userData?.role || "").trim().toLowerCase();
  const isHomeownerOrPropertyOnly =
    role === "homeowner" ||
    role === "customer" ||
    isPropertyOnlyBusinessAccount(userData);

  if (isHomeownerOrPropertyOnly) {
    if (!["standard", "standard homeowner"].includes(normalizedTier)) {
      return {
        allowed: false,
        bucket: "homeowner",
        reason:
          "Homeowners and property portfolio accounts may select only the Standard free tier without a paid subscription.",
      };
    }
    return { allowed: true, bucket: "homeowner" };
  }

  const isEligibleTradeAccount =
    isTradeProviderAccount(userData) ||
    role === "tradesperson" ||
    role === "contractor" ||
    role === "business";

  if (
    !isEligibleTradeAccount ||
    !["payg", "free explorer", "free explorer plan"].includes(normalizedTier)
  ) {
    return {
      allowed: false,
      bucket: null,
      reason: "This account cannot select the requested free tier.",
    };
  }

  return { allowed: true, bucket: "trader" };
}
