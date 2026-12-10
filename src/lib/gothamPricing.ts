/**
 * Canonical B2B Social Housing ("Gotham" Layer) SaaS Pricing Engine.
 *
 * Shared by both client UI (`src/services/subscriptionService.ts`,
 * `src/components/anytrader/GothamHousingPortal.tsx`) and server Stripe Checkout
 * (`src/server/pricingCatalog.ts`) so displayed totals and Stripe Checkout
 * pence amounts agree to the exact penny, with optional Admin overrides from
 * `platform_config/global`.
 */

export interface GothamPricingRatesConfig {
  starterRatePerDoor: number;
  growthRatePerDoor: number;
  enterpriseRatePerDoor: number;
  starterMaxDoors: number;
  growthMaxDoors: number;
  annualDiscountRate: number;
}

export const DEFAULT_GOTHAM_PRICING_CONFIG: GothamPricingRatesConfig = {
  starterRatePerDoor: 4.5, // £4.50 / door / mo (1–100 doors)
  growthRatePerDoor: 3.5, // £3.50 / door / mo (101–1,000 doors)
  enterpriseRatePerDoor: 2.5, // £2.50 / door / mo (1,001+ doors)
  starterMaxDoors: 100,
  growthMaxDoors: 1000,
  annualDiscountRate: 0.15, // 15% annual discount
};

export interface CanonicalGothamPlan {
  doorsCount: number;
  tierId: "starter" | "growth" | "enterprise";
  tierName: string;
  authorityTierName: string;
  billingCycle: "monthly" | "annual";
  ratePerDoor: number;
  effectiveRatePerDoor: number;
  monthlyTotalPence: number;
  annualTotalPence: number;
  chargeAmountPence: number;
  monthlyFee: number;
  annualTotal: number;
  annualDiscountSavings: number;
}

function parsePositiveNumber(raw: unknown, fallback: number, min: number, max: number): number {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

/**
 * Resolves live Gotham per-door pricing rates from `platform_config/global`
 * with safe bounds and canonical fallbacks.
 */
export function resolveGothamPricingConfig(
  globalConfig?: Record<string, any> | null
): GothamPricingRatesConfig {
  const cfg = globalConfig?.paidAddons?.gothamSaaS || globalConfig?.gothamRates || {};
  return {
    starterRatePerDoor: parsePositiveNumber(
      cfg.starterRatePerDoor,
      DEFAULT_GOTHAM_PRICING_CONFIG.starterRatePerDoor,
      0.25,
      100
    ),
    growthRatePerDoor: parsePositiveNumber(
      cfg.growthRatePerDoor,
      DEFAULT_GOTHAM_PRICING_CONFIG.growthRatePerDoor,
      0.25,
      100
    ),
    enterpriseRatePerDoor: parsePositiveNumber(
      cfg.enterpriseRatePerDoor,
      DEFAULT_GOTHAM_PRICING_CONFIG.enterpriseRatePerDoor,
      0.25,
      100
    ),
    starterMaxDoors: Math.floor(
      parsePositiveNumber(cfg.starterMaxDoors, DEFAULT_GOTHAM_PRICING_CONFIG.starterMaxDoors, 1, 10000)
    ),
    growthMaxDoors: Math.floor(
      parsePositiveNumber(cfg.growthMaxDoors, DEFAULT_GOTHAM_PRICING_CONFIG.growthMaxDoors, 10, 50000)
    ),
    annualDiscountRate: parsePositiveNumber(
      cfg.annualDiscountRate,
      DEFAULT_GOTHAM_PRICING_CONFIG.annualDiscountRate,
      0,
      0.5
    ),
  };
}

/**
 * Computes exact, penny-aligned Gotham B2B SaaS pricing for a given door count
 * and billing cycle.
 */
export function calculateCanonicalGothamPlan(
  doors: number,
  billingCycle: "monthly" | "annual" = "monthly",
  globalConfig?: Record<string, any> | null
): CanonicalGothamPlan {
  const rates = resolveGothamPricingConfig(globalConfig);
  const rawDoors = Number(doors);
  const safeDoors = Math.max(
    1,
    Math.min(100000, Math.floor(Number.isFinite(rawDoors) && rawDoors > 0 ? rawDoors : 100))
  );
  const safeCycle: "monthly" | "annual" = billingCycle === "annual" ? "annual" : "monthly";

  let tierId: "starter" | "growth" | "enterprise" = "starter";
  let tierName = "Starter Portfolio";
  let authorityTierName = "Starter Housing Authority";
  let ratePerDoor = rates.starterRatePerDoor;

  if (safeDoors > rates.growthMaxDoors) {
    tierId = "enterprise";
    tierName = "Gotham Enterprise & Council";
    authorityTierName = "Enterprise Housing Authority";
    ratePerDoor = rates.enterpriseRatePerDoor;
  } else if (safeDoors > rates.starterMaxDoors) {
    tierId = "growth";
    tierName = "Growth Association";
    authorityTierName = "Growth Housing Authority";
    ratePerDoor = rates.growthRatePerDoor;
  }

  const discountMultiplier = safeCycle === "annual" ? 1 - rates.annualDiscountRate : 1;
  const effectiveRatePerDoor = Math.round(ratePerDoor * discountMultiplier * 10000) / 10000;

  const fullMonthlyPence = Math.round(safeDoors * ratePerDoor * 100);
  const discountedAnnualPence = Math.round(fullMonthlyPence * 12 * (1 - rates.annualDiscountRate));
  const fullAnnualPence = fullMonthlyPence * 12;

  const chargeAmountPence =
    safeCycle === "annual" ? discountedAnnualPence : fullMonthlyPence;

  const monthlyFee =
    safeCycle === "annual"
      ? Math.round((discountedAnnualPence / 12)) / 100
      : fullMonthlyPence / 100;
  const annualTotal =
    safeCycle === "annual"
      ? discountedAnnualPence / 100
      : fullAnnualPence / 100;
  const annualDiscountSavings = (fullAnnualPence - discountedAnnualPence) / 100;

  return {
    doorsCount: safeDoors,
    tierId,
    tierName,
    authorityTierName,
    billingCycle: safeCycle,
    ratePerDoor,
    effectiveRatePerDoor,
    monthlyTotalPence: fullMonthlyPence,
    annualTotalPence: discountedAnnualPence,
    chargeAmountPence,
    monthlyFee,
    annualTotal,
    annualDiscountSavings,
  };
}
