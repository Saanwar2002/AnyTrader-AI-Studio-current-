/**
 * Pure AnyTrader tier normalization, commission rate resolution, and payout breakdown math.
 * Kept free of client Firebase SDK imports so backend server modules and tests can share
 * exact pricing logic without initializing the browser Firebase SDK in Node.js.
 */

import { resolveEffectiveMonetizationPolicy } from './monetizationMode';

export type NormalizedTraderTier = 'payg' | 'pro' | 'premium' | 'platinum';

export const DEFAULT_ANYTRADER_COMMISSIONS: Record<NormalizedTraderTier, number> = {
  payg: 0.05,
  pro: 0.035,
  premium: 0.025,
  platinum: 0.015,
};

export const DEFAULT_ANYTRADER_COMMISSION_CAP_GBP = 250.00;

export const STRIPE_CONFIG = {
  CARD_FEE_PERCENT: 0.024, // 2.4% standard card fee
  CARD_FEE_FLAT: 0.20,     // 20p flat fee
  BANK_TRANSFER_FEE_MAX: 10.00, // Capped at £10 for large jobs
  BANK_TRANSFER_FEE_PERCENT: 0.005, // 0.5% for bank pay
  COMMISSION_CAP: DEFAULT_ANYTRADER_COMMISSION_CAP_GBP,   // Default max platform commission per job
  PAYMENT_RAIL_THRESHOLD: 400.00, // Jobs >= 400 use Bank Transfer
};

export interface PayoutBreakdown {
  grossAmount: number;
  stripeFee: number;
  platformCommission: number;
  netPayout: number;
  paymentRail: 'card' | 'bank_transfer';
  appliedCommissionRate: number;
  commissionCapGbp: number;
}

/**
 * Normalizes user tier strings from across the platform (e.g. "Silver Professional", "Pro", "Gold Elite")
 * into canonical keys ('payg' | 'pro' | 'premium' | 'platinum') for consistent fee calculation and feature entitlements.
 */
export function normalizeTraderTier(rawTier?: string): NormalizedTraderTier {
  if (!rawTier) return 'payg';
  const clean = rawTier.trim().toLowerCase();

  if (clean.includes('platinum') || clean.includes('enterprise powerhouse')) {
    return 'platinum';
  }
  if (clean.includes('gold') || clean.includes('elite') || clean.includes('premium') || clean.includes('business professional')) {
    return 'premium';
  }
  if (clean.includes('silver') || clean.includes('pro') || clean.includes('professional')) {
    return 'pro';
  }
  return 'payg';
}

/**
 * Resolves live Admin-configured commission rate (decimal 0..1) and commission cap (£, 0 = no cap)
 * from Firestore platform_config/global_tiers and platform_config/global, falling back to canonical defaults.
 */
export function resolveClientCommissionConfig(
  tier: string = 'payg',
  globalTiers?: any,
  platformConfig?: any
): {
  normalizedTier: NormalizedTraderTier;
  commissionRate: number;
  standardCommissionRate: number;
  commissionCapGbp: number;
  isCommissionWaived: boolean;
} {
  const normalizedTier = normalizeTraderTier(tier);
  let standardCommissionRate = DEFAULT_ANYTRADER_COMMISSIONS[normalizedTier];

  const tierEntry = globalTiers?.providerModels?.one_off_trades?.tiers?.[normalizedTier];
  if (tierEntry && typeof tierEntry.commission === 'number' && Number.isFinite(tierEntry.commission) && tierEntry.commission >= 0) {
    standardCommissionRate = tierEntry.commission > 1 ? tierEntry.commission / 100 : tierEntry.commission;
  } else if (Array.isArray(platformConfig?.feeTiers)) {
    const matched = platformConfig.feeTiers.find(
      (ft: any) => normalizeTraderTier(ft?.name) === normalizedTier
    );
    if (matched && typeof matched.commission === 'number' && Number.isFinite(matched.commission) && matched.commission >= 0) {
      // platform_config/global.feeTiers always stores percentage (e.g. 5, 3.5, 1, 0.5)
      standardCommissionRate = Math.round((matched.commission / 100) * 1000000) / 1000000;
    }
  }

  const monetizationPolicy = resolveEffectiveMonetizationPolicy(platformConfig);
  const isCommissionWaived = monetizationPolicy.waivePlatformCommissions;
  const commissionRate = isCommissionWaived ? 0 : standardCommissionRate;

  const rawCap =
    globalTiers?.providerModels?.one_off_trades?.commissionCapGbp ??
    globalTiers?.commissionCapGbp ??
    platformConfig?.commissionCapGbp;
  const parsedCap = rawCap === undefined || rawCap === null || rawCap === '' ? NaN : Number(rawCap);
  const commissionCapGbp =
    Number.isFinite(parsedCap) && parsedCap >= 0
      ? parsedCap
      : DEFAULT_ANYTRADER_COMMISSION_CAP_GBP;

  return {
    normalizedTier,
    commissionRate,
    standardCommissionRate,
    commissionCapGbp,
    isCommissionWaived,
  };
}

/**
 * Calculates the financial breakdown for a quote based on the user's tier.
 * Canonical platform rates (overridable via Admin controls):
 * - PAYG (Free Explorer): 5.0% platform commission
 * - Pro (Silver Professional): 3.5% platform commission
 * - Premium (Gold Elite): 2.5% platform commission
 * - Platinum (Platinum Enterprise): 1.5% platform commission
 */
export function calculatePayoutBreakdown(
  amount: number,
  tier: string = 'payg',
  customCommissionRate?: number,
  customCommissionCapGbp?: number
): PayoutBreakdown {
  const normalizedTier = normalizeTraderTier(tier);
  const isLargeJob = amount >= STRIPE_CONFIG.PAYMENT_RAIL_THRESHOLD;
  const paymentRail = isLargeJob ? 'bank_transfer' : 'card';

  // 1. Calculate Stripe Fee
  let stripeFee = 0;
  if (isLargeJob) {
    stripeFee = Math.min(amount * STRIPE_CONFIG.BANK_TRANSFER_FEE_PERCENT, STRIPE_CONFIG.BANK_TRANSFER_FEE_MAX);
  } else {
    stripeFee = (amount * STRIPE_CONFIG.CARD_FEE_PERCENT) + STRIPE_CONFIG.CARD_FEE_FLAT;
  }

  // 2. Calculate Platform Commission based on Tier or Custom Config
  let commissionRate = DEFAULT_ANYTRADER_COMMISSIONS[normalizedTier];
  if (typeof customCommissionRate === 'number' && Number.isFinite(customCommissionRate) && customCommissionRate >= 0) {
    commissionRate = customCommissionRate;
  }

  const commissionCapGbp =
    typeof customCommissionCapGbp === 'number' && Number.isFinite(customCommissionCapGbp) && customCommissionCapGbp >= 0
      ? customCommissionCapGbp
      : STRIPE_CONFIG.COMMISSION_CAP;

  const rawCommission = amount * commissionRate;
  const platformCommission =
    commissionCapGbp > 0
      ? Math.min(rawCommission, commissionCapGbp, amount)
      : Math.min(rawCommission, amount);

  // 3. Final Net
  const netPayout = amount - stripeFee - platformCommission;

  return {
    grossAmount: amount,
    stripeFee,
    platformCommission,
    netPayout,
    paymentRail,
    appliedCommissionRate: commissionRate,
    commissionCapGbp,
  };
}
