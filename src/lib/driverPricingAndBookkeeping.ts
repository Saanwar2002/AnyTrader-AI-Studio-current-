/**
 * Canonical Shared AnyRoller Driver Pricing, Tier Commission, Offer Payout
 * & Driver Bookkeeping Entitlement Helper (Isomorphic: Client + Server).
 *
 * Single source of truth for:
 * - Standard Driver (default £0/mo, 12% commission — admin-configurable)
 * - Gold Driver (default £49/mo, 10% commission, £0 fixed fee — admin-configurable)
 * - Driver Bookkeeping (£10/year for Standard drivers; included FREE for active Gold Drivers)
 * - Case-insensitive resolution across `platform_config/rides` and `platform_config/global_tiers`
 * - Exact pence-accurate offer net payout math matching backend settlement
 * - UK Tax Year (6 April – 5 April) bounds & HMRC 45p / 25p mileage deduction math
 */

export const DEFAULT_STANDARD_DRIVER_COMMISSION = 0.12;
export const DEFAULT_GOLD_DRIVER_COMMISSION = 0.10;
export const DEFAULT_GOLD_DRIVER_MONTHLY_PRICE_GBP = 49;
export const DEFAULT_DRIVER_BOOKKEEPING_ANNUAL_PRICE_GBP = 10;
export const DEFAULT_DRIVER_FIXED_TRIP_FEE_GBP = 0;
export const DEFAULT_DRIVER_WAIT_TIME_LIMIT_MINS = 5;
export const DEFAULT_MAX_PENDING_PLATFORM_FEES_GBP = 50;

export const HMRC_MILEAGE_FIRST_10K_RATE_GBP = 0.45;
export const HMRC_MILEAGE_OVER_10K_RATE_GBP = 0.25;
export const HMRC_MILEAGE_THRESHOLD_MILES = 10000;

export interface LiveDriverPricingConfig {
  standardCommissionRate: number;
  goldCommissionRate: number;
  goldMonthlyPriceGbp: number;
  driverBookkeepingAnnualPriceGbp: number;
  standardFixedTripFeeGbp: number;
  goldFixedTripFeeGbp: number;
  driverWaitTimeLimitMins: number;
  maxPendingPlatformFeesGbp: number;
}

export interface EffectiveDriverRate {
  tier: "gold" | "standard";
  isGold: boolean;
  commissionRate: number;
  fixedTripFeeGbp: number;
}

export interface DriverBookkeepingAccess {
  isEntitled: boolean;
  accessSource: "gold_driver_included" | "driver_bookkeeping_addon" | "none";
  isGoldIncluded: boolean;
  hasPaidBookkeepingAddon: boolean;
  addonCancelAtPeriodEnd: boolean;
  addonCurrentPeriodEnd: string | null;
  annualPriceGbp: number;
  goldMonthlyPriceGbp: number;
  goldCommissionPct: number;
  standardCommissionPct: number;
}

export interface HmrcMileageBreakdown {
  totalMiles: number;
  first10kMiles: number;
  over10kMiles: number;
  deductionGbp: number;
}

export interface UkTaxYearBounds {
  startYear: number;
  endYear: number;
  startDate: Date;
  endDate: Date;
  shortLabel: string;
  label: string;
}

const TERMINAL_SUB_STATUSES = new Set([
  "canceled",
  "cancelled",
  "unpaid",
  "incomplete_expired",
  "free",
]);

function toFiniteNonNegative(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function normalizeDecimalRate(value: unknown): number | null {
  const num = toFiniteNonNegative(value);
  if (num === null) return null;
  // Support both decimal (0.12) and legacy percentage (> 1, e.g. 12 => 0.12)
  const decimal = num > 1 ? num / 100 : num;
  if (!Number.isFinite(decimal) || decimal < 0 || decimal > 1) return null;
  return Math.round(decimal * 1000000) / 1000000;
}

function parseTimestampMs(raw: unknown): number {
  if (!raw) return 0;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, any>;
    if (typeof obj.toMillis === "function") return obj.toMillis();
    if (typeof obj.seconds === "number") return obj.seconds * 1000;
  }
  return 0;
}

/**
 * Looks up a tier inside `providerModels.on_demand_transport.tiers` case-insensitively
 * so both `standard` / `STANDARD` and `gold` / `GOLD` resolve identically.
 */
export function extractTransportTier(
  globalTiersDoc: Record<string, any> | null | undefined,
  targetKey: "standard" | "gold"
): Record<string, any> | null {
  const tiers = globalTiersDoc?.providerModels?.on_demand_transport?.tiers;
  if (!tiers || typeof tiers !== "object") return null;

  if (tiers[targetKey] && typeof tiers[targetKey] === "object") {
    return tiers[targetKey];
  }
  const upper = targetKey.toUpperCase();
  if (tiers[upper] && typeof tiers[upper] === "object") {
    return tiers[upper];
  }
  const lowerTarget = targetKey.toLowerCase();
  for (const [k, v] of Object.entries(tiers)) {
    if (k.toLowerCase() === lowerTarget && v && typeof v === "object") {
      return v as Record<string, any>;
    }
  }
  return null;
}

/**
 * Resolves live AnyRoller driver pricing, commissions, and limits from
 * `platform_config/rides` and `platform_config/global_tiers`.
 *
 * When both documents contain overlapping commission values, prefers whichever
 * document was updated most recently (and falls back cleanly when either is absent).
 */
export function resolveLiveDriverPricingConfig(
  ridesDoc?: Record<string, any> | null,
  globalTiersDoc?: Record<string, any> | null
): LiveDriverPricingConfig {
  const stdTier = extractTransportTier(globalTiersDoc, "standard");
  const goldTier = extractTransportTier(globalTiersDoc, "gold");
  const transportModel = globalTiersDoc?.providerModels?.on_demand_transport;

  const ridesUpdatedMs = parseTimestampMs(ridesDoc?.updatedAt);
  const tiersUpdatedMs = parseTimestampMs(globalTiersDoc?.updatedAt);
  const preferTiersOverRides = tiersUpdatedMs > ridesUpdatedMs && ridesUpdatedMs > 0;

  const ridesStdComm =
    normalizeDecimalRate(ridesDoc?.commissionRate) ??
    (toFiniteNonNegative(ridesDoc?.commission) !== null
      ? normalizeDecimalRate(Number(ridesDoc?.commission) / 100)
      : null);
  const tiersStdComm = normalizeDecimalRate(stdTier?.commission);

  let standardCommissionRate = DEFAULT_STANDARD_DRIVER_COMMISSION;
  if (preferTiersOverRides && tiersStdComm !== null) {
    standardCommissionRate = tiersStdComm;
  } else if (ridesStdComm !== null) {
    standardCommissionRate = ridesStdComm;
  } else if (tiersStdComm !== null) {
    standardCommissionRate = tiersStdComm;
  }

  const ridesGoldComm = normalizeDecimalRate(ridesDoc?.goldCommissionRate);
  const tiersGoldComm = normalizeDecimalRate(goldTier?.commission);

  let goldCommissionRate = DEFAULT_GOLD_DRIVER_COMMISSION;
  if (preferTiersOverRides && tiersGoldComm !== null) {
    goldCommissionRate = tiersGoldComm;
  } else if (ridesGoldComm !== null) {
    goldCommissionRate = ridesGoldComm;
  } else if (tiersGoldComm !== null) {
    goldCommissionRate = tiersGoldComm;
  }

  const ridesGoldPrice = toFiniteNonNegative(ridesDoc?.goldMonthlyPriceGbp);
  const tiersGoldPrice = toFiniteNonNegative(goldTier?.price);
  let goldMonthlyPriceGbp = DEFAULT_GOLD_DRIVER_MONTHLY_PRICE_GBP;
  if (preferTiersOverRides && tiersGoldPrice !== null) {
    goldMonthlyPriceGbp = tiersGoldPrice;
  } else if (ridesGoldPrice !== null) {
    goldMonthlyPriceGbp = ridesGoldPrice;
  } else if (tiersGoldPrice !== null) {
    goldMonthlyPriceGbp = tiersGoldPrice;
  }

  const ridesBookkeepingPrice = toFiniteNonNegative(ridesDoc?.driverBookkeepingAnnualPriceGbp);
  const tiersBookkeepingPrice = toFiniteNonNegative(
    transportModel?.driverBookkeepingAnnualPriceGbp ??
      globalTiersDoc?.driverBookkeepingAnnualPriceGbp
  );
  let driverBookkeepingAnnualPriceGbp = DEFAULT_DRIVER_BOOKKEEPING_ANNUAL_PRICE_GBP;
  if (preferTiersOverRides && tiersBookkeepingPrice !== null) {
    driverBookkeepingAnnualPriceGbp = tiersBookkeepingPrice;
  } else if (ridesBookkeepingPrice !== null) {
    driverBookkeepingAnnualPriceGbp = ridesBookkeepingPrice;
  } else if (tiersBookkeepingPrice !== null) {
    driverBookkeepingAnnualPriceGbp = tiersBookkeepingPrice;
  }

  const ridesFixedFee = toFiniteNonNegative(ridesDoc?.fixedTripFee);
  const tiersFixedFee = toFiniteNonNegative(stdTier?.fixedTripFee);
  const standardFixedTripFeeGbp =
    (preferTiersOverRides && tiersFixedFee !== null
      ? tiersFixedFee
      : ridesFixedFee ?? tiersFixedFee) ?? DEFAULT_DRIVER_FIXED_TRIP_FEE_GBP;

  const goldFixedFee =
    toFiniteNonNegative(ridesDoc?.goldFixedTripFee) ??
    toFiniteNonNegative(goldTier?.fixedTripFee) ??
    0;

  const rawWaitLimit = toFiniteNonNegative(ridesDoc?.driverWaitTimeLimitMins);
  const driverWaitTimeLimitMins =
    rawWaitLimit !== null && rawWaitLimit > 0
      ? rawWaitLimit
      : DEFAULT_DRIVER_WAIT_TIME_LIMIT_MINS;

  const rawPendingCap = toFiniteNonNegative(ridesDoc?.maxPendingPlatformFeesGbp);
  const maxPendingPlatformFeesGbp =
    rawPendingCap !== null && rawPendingCap > 0
      ? rawPendingCap
      : DEFAULT_MAX_PENDING_PLATFORM_FEES_GBP;

  return {
    standardCommissionRate,
    goldCommissionRate,
    goldMonthlyPriceGbp,
    driverBookkeepingAnnualPriceGbp,
    standardFixedTripFeeGbp,
    goldFixedTripFeeGbp: goldFixedFee,
    driverWaitTimeLimitMins,
    maxPendingPlatformFeesGbp,
  };
}

/**
 * Strict server-verified Gold Driver entitlement check.
 * Requires server-written `isGoldDriver === true`, non-empty `driverSubscriptionId`,
 * and active/trialing `driverSubscriptionStatus`.
 */
export function isDriverGoldActive(
  driverData?: Record<string, any> | null
): boolean {
  if (!driverData || driverData.isGoldDriver !== true) return false;
  if (
    typeof driverData.driverSubscriptionId !== "string" ||
    driverData.driverSubscriptionId.trim().length === 0
  ) {
    return false;
  }
  const status = String(driverData.driverSubscriptionStatus || "")
    .trim()
    .toLowerCase();
  return status === "active" || status === "trialing";
}

/**
 * Resolves the active driver's effective tier, commission decimal rate, and fixed trip fee.
 */
export function resolveEffectiveDriverRate(
  driverData?: Record<string, any> | null,
  pricingConfig?: Partial<LiveDriverPricingConfig> | null
): EffectiveDriverRate {
  const stdComm =
    typeof pricingConfig?.standardCommissionRate === "number" &&
    Number.isFinite(pricingConfig.standardCommissionRate)
      ? pricingConfig.standardCommissionRate
      : DEFAULT_STANDARD_DRIVER_COMMISSION;
  const goldComm =
    typeof pricingConfig?.goldCommissionRate === "number" &&
    Number.isFinite(pricingConfig.goldCommissionRate)
      ? pricingConfig.goldCommissionRate
      : DEFAULT_GOLD_DRIVER_COMMISSION;
  const stdFixed =
    typeof pricingConfig?.standardFixedTripFeeGbp === "number" &&
    Number.isFinite(pricingConfig.standardFixedTripFeeGbp)
      ? pricingConfig.standardFixedTripFeeGbp
      : DEFAULT_DRIVER_FIXED_TRIP_FEE_GBP;
  const goldFixed =
    typeof pricingConfig?.goldFixedTripFeeGbp === "number" &&
    Number.isFinite(pricingConfig.goldFixedTripFeeGbp)
      ? pricingConfig.goldFixedTripFeeGbp
      : 0;

  if (isDriverGoldActive(driverData)) {
    return {
      tier: "gold",
      isGold: true,
      commissionRate: goldComm,
      fixedTripFeeGbp: goldFixed,
    };
  }
  return {
    tier: "standard",
    isGold: false,
    commissionRate: stdComm,
    fixedTripFeeGbp: stdFixed,
  };
}

/**
 * Computes exact pence-rounded net driver payout for an offer or base fare
 * using the same integer rounding rules as `computeAuthoritativeRideFare`.
 */
export function calculateDriverNetPayoutGbp(
  baseFareGbp: number,
  effectiveRate: Pick<EffectiveDriverRate, "commissionRate" | "fixedTripFeeGbp">,
  tipGbp: number = 0
): number {
  const safeBase = Number.isFinite(baseFareGbp) && baseFareGbp > 0 ? baseFareGbp : 0;
  const safeTip = Number.isFinite(tipGbp) && tipGbp > 0 ? tipGbp : 0;
  const baseFarePence = Math.round(safeBase * 100);
  const tipPence = Math.round(safeTip * 100);
  const variableCommissionPence = Math.round(baseFarePence * effectiveRate.commissionRate);
  const fixedFeePence = Math.round(Math.max(0, effectiveRate.fixedTripFeeGbp) * 100);
  const platformFeePence = Math.min(baseFarePence, Math.max(0, variableCommissionPence + fixedFeePence));
  const netPence = baseFarePence - platformFeePence + tipPence;
  return Math.round(netPence) / 100;
}

/**
 * Evaluates Driver Bookkeeping access across Earnings exports, Google Sheets export,
 * Auto-Tracked Mileage, Expense CSV, and UK Tax-Year PDF/CSV Accountant Packs.
 *
 * Policy:
 * - Active Gold Drivers: Included FREE while subscribed to Gold.
 * - Standard Drivers: Unlocked via the £10/year Driver Bookkeeping subscription add-on.
 */
export function evaluateDriverBookkeepingAccess(
  profile?: Record<string, any> | null,
  pricingConfig?: Partial<LiveDriverPricingConfig> | null
): DriverBookkeepingAccess {
  const annualPriceGbp =
    typeof pricingConfig?.driverBookkeepingAnnualPriceGbp === "number" &&
    Number.isFinite(pricingConfig.driverBookkeepingAnnualPriceGbp)
      ? pricingConfig.driverBookkeepingAnnualPriceGbp
      : DEFAULT_DRIVER_BOOKKEEPING_ANNUAL_PRICE_GBP;
  const goldMonthlyPriceGbp =
    typeof pricingConfig?.goldMonthlyPriceGbp === "number" &&
    Number.isFinite(pricingConfig.goldMonthlyPriceGbp)
      ? pricingConfig.goldMonthlyPriceGbp
      : DEFAULT_GOLD_DRIVER_MONTHLY_PRICE_GBP;
  const goldCommissionPct = Number(
    (
      (typeof pricingConfig?.goldCommissionRate === "number"
        ? pricingConfig.goldCommissionRate
        : DEFAULT_GOLD_DRIVER_COMMISSION) * 100
    ).toFixed(2)
  );
  const standardCommissionPct = Number(
    (
      (typeof pricingConfig?.standardCommissionRate === "number"
        ? pricingConfig.standardCommissionRate
        : DEFAULT_STANDARD_DRIVER_COMMISSION) * 100
    ).toFixed(2)
  );

  const addonStatus = String(profile?.driverBookkeepingSubscriptionStatus || "")
    .trim()
    .toLowerCase();
  const hasAddonSubId =
    typeof profile?.driverBookkeepingSubscriptionId === "string" &&
    profile.driverBookkeepingSubscriptionId.trim().length > 0;
  const hasPaidBookkeepingAddon =
    profile?.hasDriverBookkeepingAddon === true &&
    hasAddonSubId &&
    !TERMINAL_SUB_STATUSES.has(addonStatus) &&
    (addonStatus === "" || addonStatus === "active" || addonStatus === "trialing");

  const addonCancelAtPeriodEnd = Boolean(profile?.driverBookkeepingCancelAtPeriodEnd);
  const addonCurrentPeriodEnd =
    typeof profile?.driverBookkeepingCurrentPeriodEnd === "string" &&
    profile.driverBookkeepingCurrentPeriodEnd.trim().length > 0
      ? profile.driverBookkeepingCurrentPeriodEnd.trim()
      : null;

  const isGoldIncluded = isDriverGoldActive(profile);

  if (isGoldIncluded) {
    return {
      isEntitled: true,
      accessSource: "gold_driver_included",
      isGoldIncluded: true,
      hasPaidBookkeepingAddon,
      addonCancelAtPeriodEnd,
      addonCurrentPeriodEnd,
      annualPriceGbp,
      goldMonthlyPriceGbp,
      goldCommissionPct,
      standardCommissionPct,
    };
  }

  if (hasPaidBookkeepingAddon) {
    return {
      isEntitled: true,
      accessSource: "driver_bookkeeping_addon",
      isGoldIncluded: false,
      hasPaidBookkeepingAddon: true,
      addonCancelAtPeriodEnd,
      addonCurrentPeriodEnd,
      annualPriceGbp,
      goldMonthlyPriceGbp,
      goldCommissionPct,
      standardCommissionPct,
    };
  }

  return {
    isEntitled: false,
    accessSource: "none",
    isGoldIncluded: false,
    hasPaidBookkeepingAddon: false,
    addonCancelAtPeriodEnd: false,
    addonCurrentPeriodEnd,
    annualPriceGbp,
    goldMonthlyPriceGbp,
    goldCommissionPct,
    standardCommissionPct,
  };
}

/**
 * UK Tax Year runs strictly from 6 April (startYear) through 5 April (startYear + 1).
 */
export function getUkTaxYearStartYearForDate(date: Date = new Date()): number {
  const year = date.getFullYear();
  const month = date.getMonth(); // 0 = Jan, 3 = Apr
  const day = date.getDate();
  if (month < 3 || (month === 3 && day < 6)) {
    return year - 1;
  }
  return year;
}

export function getUkTaxYearBounds(startYear: number): UkTaxYearBounds {
  const endYear = startYear + 1;
  const startDate = new Date(startYear, 3, 6, 0, 0, 0, 0); // 6 April
  const endDate = new Date(endYear, 3, 5, 23, 59, 59, 999); // 5 April
  const shortEnd = String(endYear).slice(-2);
  return {
    startYear,
    endYear,
    startDate,
    endDate,
    shortLabel: `${startYear}/${shortEnd}`,
    label: `Tax Year ${startYear}/${shortEnd} (6 Apr ${startYear} – 5 Apr ${endYear})`,
  };
}

/**
 * UK HMRC Simplified Expenses mileage deduction:
 * 45p per mile for the first 10,000 business miles in a tax year,
 * 25p per mile for every business mile over 10,000.
 */
export function calculateHmrcMileageDeduction(miles: number): HmrcMileageBreakdown {
  const safeMiles = Number.isFinite(miles) && miles > 0 ? miles : 0;
  const first10kMiles = Math.min(HMRC_MILEAGE_THRESHOLD_MILES, safeMiles);
  const over10kMiles = Math.max(0, safeMiles - HMRC_MILEAGE_THRESHOLD_MILES);
  const deductionPence = Math.round(
    (first10kMiles * HMRC_MILEAGE_FIRST_10K_RATE_GBP +
      over10kMiles * HMRC_MILEAGE_OVER_10K_RATE_GBP) *
      100
  );
  return {
    totalMiles: Math.round(safeMiles * 10) / 10,
    first10kMiles: Math.round(first10kMiles * 10) / 10,
    over10kMiles: Math.round(over10kMiles * 10) / 10,
    deductionGbp: deductionPence / 100,
  };
}

/**
 * Escapes and neutralizes CSV cells against spreadsheet formula injection (=, +, -, @, tab, CR).
 */
export function escapeCsvCell(rawValue: unknown): string {
  const str = String(rawValue ?? "");
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}
