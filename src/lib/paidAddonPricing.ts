/**
 * Canonical client-side price & configuration resolver for AnyTrader job-level
 * paid add-ons (Emergency Boost & Instant Match).
 *
 * Mirrors `src/server/pricingCatalog.ts` (`price_emergency_boost` = 499p / £4.99,
 * `price_instant_match` = 999p / £9.99) and reads the exact same Admin
 * `platform_config/global` dynamic override paths so UI copy and Stripe Checkout
 * totals never drift.
 */

export const DEFAULT_EMERGENCY_BOOST_PRICE_GBP = 4.99;
export const DEFAULT_INSTANT_MATCH_PRICE_GBP = 9.99;
export const DEFAULT_EMERGENCY_BOOST_DURATION_HOURS = 4;
export const DEFAULT_EMERGENCY_BOOST_MAX_RECIPIENTS = 40;
export const DEFAULT_EMERGENCY_BOOST_EXTRA_RADIUS_MILES = 10;

export const CANONICAL_EMERGENCY_BOOST_PRICE_ID = "price_emergency_boost" as const;
export const CANONICAL_INSTANT_MATCH_PRICE_ID = "price_instant_match" as const;
export const CANONICAL_MILESTONE_FUNDING_PRICE_ID = "milestone_funding" as const;

export interface PlatformAddonPricingConfig {
  paidAddons?: {
    emergencyBoost?: {
      price?: number | string | null;
      enabled?: boolean;
      durationHours?: number | string | null;
      maxRecipients?: number | string | null;
      extraRadiusMiles?: number | string | null;
    } | null;
    instantMatch?: {
      price?: number | string | null;
      enabled?: boolean;
      slaMinutes?: number | string | null;
    } | null;
  } | null;
  emergencyBoostFee?: number | string | null;
  instantMatchFee?: number | string | null;
}

function parsePositiveGbpPrice(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round(parsed * 100) / 100;
}

function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

/**
 * Resolves the active Emergency Boost price in GBP.
 * Precedence matches `src/server/pricingCatalog.ts`:
 * 1. `config.paidAddons.emergencyBoost.price`
 * 2. `config.emergencyBoostFee`
 * 3. `DEFAULT_EMERGENCY_BOOST_PRICE_GBP` (£4.99)
 */
export function resolveEmergencyBoostPriceGbp(
  config?: PlatformAddonPricingConfig | null
): number {
  return (
    parsePositiveGbpPrice(config?.paidAddons?.emergencyBoost?.price) ??
    parsePositiveGbpPrice(config?.emergencyBoostFee) ??
    DEFAULT_EMERGENCY_BOOST_PRICE_GBP
  );
}

/**
 * Resolves the active Instant Match price in GBP.
 * Precedence matches `src/server/pricingCatalog.ts`:
 * 1. `config.paidAddons.instantMatch.price`
 * 2. `config.instantMatchFee`
 * 3. `DEFAULT_INSTANT_MATCH_PRICE_GBP` (£9.99)
 */
export function resolveInstantMatchPriceGbp(
  config?: PlatformAddonPricingConfig | null
): number {
  return (
    parsePositiveGbpPrice(config?.paidAddons?.instantMatch?.price) ??
    parsePositiveGbpPrice(config?.instantMatchFee) ??
    DEFAULT_INSTANT_MATCH_PRICE_GBP
  );
}

export function resolveEmergencyBoostDurationHours(
  config?: PlatformAddonPricingConfig | null
): number {
  return parseBoundedInt(
    config?.paidAddons?.emergencyBoost?.durationHours,
    DEFAULT_EMERGENCY_BOOST_DURATION_HOURS,
    1,
    24
  );
}

export function resolveEmergencyBoostMaxRecipients(
  config?: PlatformAddonPricingConfig | null
): number {
  return parseBoundedInt(
    config?.paidAddons?.emergencyBoost?.maxRecipients,
    DEFAULT_EMERGENCY_BOOST_MAX_RECIPIENTS,
    5,
    100
  );
}

export function resolveEmergencyBoostExtraRadiusMiles(
  config?: PlatformAddonPricingConfig | null
): number {
  return parseBoundedInt(
    config?.paidAddons?.emergencyBoost?.extraRadiusMiles,
    DEFAULT_EMERGENCY_BOOST_EXTRA_RADIUS_MILES,
    0,
    50
  );
}

export function isEmergencyBoostEnabled(
  config?: PlatformAddonPricingConfig | null
): boolean {
  return config?.paidAddons?.emergencyBoost?.enabled !== false;
}

export function isInstantMatchEnabled(
  config?: PlatformAddonPricingConfig | null
): boolean {
  return config?.paidAddons?.instantMatch?.enabled !== false;
}

/**
 * Formats a GBP amount consistently (e.g. £4.99, £9.99).
 */
export function formatGbpPrice(amountGbp: number): string {
  const safe = Number.isFinite(amountGbp) && amountGbp >= 0 ? amountGbp : 0;
  return `£${safe.toFixed(2)}`;
}
