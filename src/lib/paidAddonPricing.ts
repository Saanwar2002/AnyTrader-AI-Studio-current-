/**
 * Canonical client-side price resolver for AnyTrader job-level paid add-ons
 * (Emergency Boost & Instant Match).
 *
 * Mirrors `src/server/pricingCatalog.ts` (`price_emergency_boost` = 500p / £5.00,
 * `price_instant_match` = 299p / £2.99) and reads the exact same Admin
 * `platform_config/global` dynamic override paths so UI copy and Stripe Checkout
 * totals never drift.
 */

export const DEFAULT_EMERGENCY_BOOST_PRICE_GBP = 5;
export const DEFAULT_INSTANT_MATCH_PRICE_GBP = 2.99;

export const CANONICAL_EMERGENCY_BOOST_PRICE_ID = "price_emergency_boost" as const;
export const CANONICAL_INSTANT_MATCH_PRICE_ID = "price_instant_match" as const;
export const CANONICAL_MILESTONE_FUNDING_PRICE_ID = "milestone_funding" as const;

export interface PlatformAddonPricingConfig {
  paidAddons?: {
    emergencyBoost?: {
      price?: number | string | null;
      enabled?: boolean;
    } | null;
    instantMatch?: {
      price?: number | string | null;
      enabled?: boolean;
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

/**
 * Resolves the active Emergency Boost price in GBP.
 * Precedence matches `src/server/pricingCatalog.ts`:
 * 1. `config.paidAddons.emergencyBoost.price`
 * 2. `config.emergencyBoostFee`
 * 3. `DEFAULT_EMERGENCY_BOOST_PRICE_GBP` (£5.00)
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
 * 3. `DEFAULT_INSTANT_MATCH_PRICE_GBP` (£2.99)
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

/**
 * Formats a GBP amount consistently (e.g. £5.00, £2.99).
 */
export function formatGbpPrice(amountGbp: number): string {
  const safe = Number.isFinite(amountGbp) && amountGbp >= 0 ? amountGbp : 0;
  return `£${safe.toFixed(2)}`;
}
