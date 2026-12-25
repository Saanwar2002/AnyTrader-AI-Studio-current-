/**
 * Canonical 3-Mode Monetization & Launch Cost-Shield Policy (AnyTrader)
 *
 * Replaces binary paywallEnabled on/off with three explicit operational modes:
 *  - `launch_growth`: 0% core commissions & £0 trader/landlord subscriptions to drive
 *    rapid early-stage onboarding, while keeping cost-recovery add-ons paid, capping
 *    per-user daily free AI calls, suppressing free non-emergency SMS alerts, and
 *    enforcing monthly fair-use job/quote allowances.
 *  - `full_beta`: All monetization paused (zero commissions, zero subscriptions, and
 *    cost-recovery add-ons paused unless explicitly kept paid), with optional fair-use caps.
 *  - `live`: Full standard monetization active.
 *
 * Backward compatible with legacy `platform_config/global` documents that only store
 * `{ paywallEnabled: boolean }`.
 */

export type MonetizationMode = "launch_growth" | "full_beta" | "live";

export interface LaunchGrowthConfig {
  waivePlatformCommissions: boolean;
  waiveSubscriptions: boolean;
  keepCostRecoveryAddonsPaid: boolean;
  suppressFreeSmsAlerts: boolean;
  fairUseMonthlyJobLimit: number;
  fairUseMonthlyQuoteLimit: number;
  fairUseDailyAiCallsPerUser: number;
  promoEndDate: string | null;
  promoBannerText: string;
}

export interface ResolvedMonetizationPolicy {
  mode: MonetizationMode;
  paywallEnabled: boolean;
  isPaused: boolean;
  waivePlatformCommissions: boolean;
  waiveSubscriptions: boolean;
  keepCostRecoveryAddonsPaid: boolean;
  suppressFreeSmsAlerts: boolean;
  fairUseMonthlyJobLimit: number;
  fairUseMonthlyQuoteLimit: number;
  fairUseDailyAiCallsPerUser: number;
  promoEndDate: string | null;
  promoBannerText: string;
  launchConfig: LaunchGrowthConfig;
}

export const DEFAULT_LAUNCH_GROWTH_CONFIG: LaunchGrowthConfig = {
  waivePlatformCommissions: true,
  waiveSubscriptions: true,
  keepCostRecoveryAddonsPaid: true,
  suppressFreeSmsAlerts: true,
  fairUseMonthlyJobLimit: 15,
  fairUseMonthlyQuoteLimit: 30,
  fairUseDailyAiCallsPerUser: 5,
  promoEndDate: null,
  promoBannerText:
    "Launch Offer: 0% platform commission & £0 subscriptions for early members (standard rates apply after launch).",
};

export const DEFAULT_FULL_BETA_CONFIG: LaunchGrowthConfig = {
  waivePlatformCommissions: true,
  waiveSubscriptions: true,
  keepCostRecoveryAddonsPaid: false,
  suppressFreeSmsAlerts: true,
  fairUseMonthlyJobLimit: 0, // 0 = unlimited (backward compatible with legacy paywallEnabled: false)
  fairUseMonthlyQuoteLimit: 0,
  fairUseDailyAiCallsPerUser: 10,
  promoEndDate: null,
  promoBannerText:
    "Free Beta Access: All platform fees and subscriptions are temporarily paused.",
};

/**
 * Checkout types that directly offset real variable operating costs (SMS/Twilio dispatch,
 * mediation handling, video storage, ad spend, or B2B enterprise metering).
 * Kept paid in `launch_growth` when `keepCostRecoveryAddonsPaid === true`.
 */
export const COST_RECOVERY_CHECKOUT_TYPES = new Set<string>([
  "boost",
  "emergency_boost",
  "instant_match",
  "mediation_stake",
  "banner_ad",
  "banner_promo",
  "ad_wallet_topup",
  "video_pro_subscription",
  "gotham_saas",
]);

/**
 * Client-money escrow flows (homeowner -> tradesperson) must ALWAYS remain active regardless
 * of monetization mode; platform commission is waived to 0% when `waivePlatformCommissions` is active.
 */
export const ALWAYS_ALLOWED_CHECKOUT_TYPES = new Set<string>([
  "milestone_funding",
  "bom_order_payment",
]);

export function normalizeMonetizationMode(
  rawMode?: unknown,
  legacyPaywallEnabled?: unknown
): MonetizationMode {
  const clean = String(rawMode || "").trim().toLowerCase();
  if (clean === "launch_growth" || clean === "launch" || clean === "growth") {
    return "launch_growth";
  }
  if (clean === "full_beta" || clean === "beta" || clean === "paused" || clean === "free") {
    return "full_beta";
  }
  if (clean === "live" || clean === "active" || clean === "monetized") {
    return "live";
  }
  if (legacyPaywallEnabled === false) {
    return "full_beta";
  }
  return "live";
}

export function sanitizePromoEndDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const parsed = Date.parse(`${trimmed}T23:59:59Z`);
  if (!Number.isFinite(parsed)) return null;
  return trimmed;
}

function clampNonNegativeInt(
  raw: unknown,
  fallback: number,
  maxAllowed: number
): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  if (num < 0) return 0;
  return Math.min(Math.floor(num), maxAllowed);
}

export function sanitizeLaunchGrowthConfig(
  rawConfig?: Record<string, any> | null,
  defaults: LaunchGrowthConfig = DEFAULT_LAUNCH_GROWTH_CONFIG
): LaunchGrowthConfig {
  const src = rawConfig && typeof rawConfig === "object" ? rawConfig : {};
  const bannerRaw =
    typeof src.promoBannerText === "string" ? src.promoBannerText.trim() : "";

  return {
    waivePlatformCommissions:
      typeof src.waivePlatformCommissions === "boolean"
        ? src.waivePlatformCommissions
        : defaults.waivePlatformCommissions,
    waiveSubscriptions:
      typeof src.waiveSubscriptions === "boolean"
        ? src.waiveSubscriptions
        : defaults.waiveSubscriptions,
    keepCostRecoveryAddonsPaid:
      typeof src.keepCostRecoveryAddonsPaid === "boolean"
        ? src.keepCostRecoveryAddonsPaid
        : defaults.keepCostRecoveryAddonsPaid,
    suppressFreeSmsAlerts:
      typeof src.suppressFreeSmsAlerts === "boolean"
        ? src.suppressFreeSmsAlerts
        : defaults.suppressFreeSmsAlerts,
    fairUseMonthlyJobLimit: clampNonNegativeInt(
      src.fairUseMonthlyJobLimit,
      defaults.fairUseMonthlyJobLimit,
      500
    ),
    fairUseMonthlyQuoteLimit: clampNonNegativeInt(
      src.fairUseMonthlyQuoteLimit,
      defaults.fairUseMonthlyQuoteLimit,
      500
    ),
    fairUseDailyAiCallsPerUser: clampNonNegativeInt(
      src.fairUseDailyAiCallsPerUser,
      defaults.fairUseDailyAiCallsPerUser,
      200
    ),
    promoEndDate: sanitizePromoEndDate(src.promoEndDate),
    promoBannerText: bannerRaw
      ? bannerRaw.slice(0, 220)
      : defaults.promoBannerText,
  };
}

export function resolveEffectiveMonetizationPolicy(
  platformConfig?: Record<string, any> | null
): ResolvedMonetizationPolicy {
  const cfg =
    platformConfig && typeof platformConfig === "object" ? platformConfig : {};
  const mode = normalizeMonetizationMode(cfg.monetizationMode, cfg.paywallEnabled);
  const modeDefaults =
    mode === "full_beta" ? DEFAULT_FULL_BETA_CONFIG : DEFAULT_LAUNCH_GROWTH_CONFIG;
  const launchConfig = sanitizeLaunchGrowthConfig(
    cfg.launchGrowthConfig,
    modeDefaults
  );

  if (mode === "live") {
    return {
      mode: "live",
      paywallEnabled: true,
      isPaused: false,
      waivePlatformCommissions: false,
      waiveSubscriptions: false,
      keepCostRecoveryAddonsPaid: true,
      suppressFreeSmsAlerts: false,
      fairUseMonthlyJobLimit: 0,
      fairUseMonthlyQuoteLimit: 0,
      fairUseDailyAiCallsPerUser: 0,
      promoEndDate: launchConfig.promoEndDate,
      promoBannerText: launchConfig.promoBannerText,
      launchConfig,
    };
  }

  return {
    mode,
    paywallEnabled: false,
    isPaused: true,
    waivePlatformCommissions: launchConfig.waivePlatformCommissions,
    waiveSubscriptions: launchConfig.waiveSubscriptions,
    keepCostRecoveryAddonsPaid:
      mode === "full_beta"
        ? Boolean(cfg.launchGrowthConfig?.keepCostRecoveryAddonsPaid === true)
        : launchConfig.keepCostRecoveryAddonsPaid,
    suppressFreeSmsAlerts: launchConfig.suppressFreeSmsAlerts,
    fairUseMonthlyJobLimit: launchConfig.fairUseMonthlyJobLimit,
    fairUseMonthlyQuoteLimit: launchConfig.fairUseMonthlyQuoteLimit,
    fairUseDailyAiCallsPerUser: launchConfig.fairUseDailyAiCallsPerUser,
    promoEndDate: launchConfig.promoEndDate,
    promoBannerText: launchConfig.promoBannerText,
    launchConfig,
  };
}

export interface CheckoutGateDecision {
  allowed: boolean;
  reason?: string;
  policyMode: MonetizationMode;
}

export function evaluateCheckoutMonetizationGate(
  checkoutType: string,
  platformConfig?: Record<string, any> | null
): CheckoutGateDecision {
  const policy = resolveEffectiveMonetizationPolicy(platformConfig);
  const cleanType = String(checkoutType || "").trim().toLowerCase();

  if (!policy.isPaused || ALWAYS_ALLOWED_CHECKOUT_TYPES.has(cleanType)) {
    return { allowed: true, policyMode: policy.mode };
  }

  if (COST_RECOVERY_CHECKOUT_TYPES.has(cleanType)) {
    if (policy.keepCostRecoveryAddonsPaid) {
      return { allowed: true, policyMode: policy.mode };
    }
    return {
      allowed: false,
      policyMode: policy.mode,
      reason:
        "This add-on checkout is currently paused while Full Free Beta mode is active.",
    };
  }

  // Standard subscriptions (trader tiers, landlord pro, priority offers, bookkeeping)
  if (policy.waiveSubscriptions) {
    return {
      allowed: false,
      policyMode: policy.mode,
      reason:
        policy.mode === "launch_growth"
          ? "Paid subscriptions are currently £0 during our Launch Offer — you already have Silver Professional perks unlocked free."
          : "Paid subscriptions are currently waived during Free Beta mode.",
    };
  }

  return { allowed: true, policyMode: policy.mode };
}

export interface PromoCountdownInfo {
  endDateIso: string;
  formattedEndDate: string;
  daysRemaining: number;
  isEndingSoon: boolean; // Within 14 days (advance notice window)
  isExpired: boolean;
}

export function getPromoCountdownInfo(
  promoEndDate?: string | null,
  nowMs: number = Date.now()
): PromoCountdownInfo | null {
  const sanitized = sanitizePromoEndDate(promoEndDate);
  if (!sanitized) return null;

  const endMs = Date.parse(`${sanitized}T23:59:59Z`);
  if (!Number.isFinite(endMs)) return null;

  const diffMs = endMs - nowMs;
  const isExpired = diffMs <= 0;
  const daysRemaining = isExpired ? 0 : Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  const isEndingSoon = !isExpired && daysRemaining <= 14;

  let formattedEndDate = sanitized;
  try {
    formattedEndDate = new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(endMs));
  } catch {
    formattedEndDate = sanitized;
  }

  return {
    endDateIso: sanitized,
    formattedEndDate,
    daysRemaining,
    isEndingSoon,
    isExpired,
  };
}
