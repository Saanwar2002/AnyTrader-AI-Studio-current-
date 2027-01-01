/**
 * Shared Emergency Job Policy, Profile-Wide Direct 1-to-1 Cap & Allowance Helpers (AnyTrader)
 *
 * Single source of truth for:
 * - Paid-only broadcast emergency flag (`emergencyRequiresPaidUpgrade`, default `true`)
 * - Profile-wide monthly free direct 1-to-1 emergency cap (`directEmergencyMonthlyLimit`, default `1`, clamped `0..10`)
 *   — applies across ALL tradespeople, categories, and jobs combined per UTC calendar month
 * - Legacy broadcast free monthly emergency limit (`freeMonthlyEmergencyLimit`, used only if Admin explicitly disables paid-only mode)
 * - UTC calendar month key (`YYYY-MM`)
 * - Emergency quota document ID (`user_emergency_quotas/{uid}_{YYYY-MM}`)
 */

export const DEFAULT_EMERGENCY_REQUIRES_PAID_UPGRADE = true;
export const DEFAULT_DIRECT_EMERGENCY_MONTHLY_LIMIT = 1;
export const MAX_DIRECT_EMERGENCY_MONTHLY_LIMIT = 10;

export const DEFAULT_FREE_MONTHLY_EMERGENCY_LIMIT = 2;
export const MAX_FREE_MONTHLY_EMERGENCY_LIMIT = 50;
export const EMERGENCY_UPGRADE_PROMPT_MINUTES = 15;
export const EMERGENCY_UPGRADE_PROMPT_MS = EMERGENCY_UPGRADE_PROMPT_MINUTES * 60 * 1000;
export const EMERGENCY_QUOTA_COLLECTION = "user_emergency_quotas";

export interface EmergencyAllowanceState {
  /** Broadcast emergency policy: true means broadcast emergency posts always require a paid upgrade. */
  emergencyRequiresPaidUpgrade: boolean;
  /** Profile-wide direct 1-to-1 emergency free tries used this UTC month across all traders/categories/jobs. */
  directUsed: number;
  /** Profile-wide direct 1-to-1 emergency free limit per UTC month (default 1, Admin 0..10). */
  directLimit: number;
  /** Remaining free direct 1-to-1 emergency tries this UTC month. */
  directRemaining: number;
  /** True when the profile has exhausted its monthly overall direct 1-to-1 emergency allowance. */
  isDirectExhausted: boolean;
  /** Legacy broadcast quota fields (kept for backward compatibility / Admin fallback mode). */
  used: number;
  limit: number;
  remaining: number;
  isExhausted: boolean;
  monthKey: string;
}

export function getUtcMonthKey(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function resolveEmergencyRequiresPaidUpgrade(
  globalConfig?: Record<string, any> | null
): boolean {
  const raw =
    globalConfig?.emergencyRequiresPaidUpgrade ??
    globalConfig?.launchGrowthConfig?.emergencyRequiresPaidUpgrade;
  if (typeof raw === "boolean") {
    return raw;
  }
  return DEFAULT_EMERGENCY_REQUIRES_PAID_UPGRADE;
}

export function resolveDirectEmergencyMonthlyLimit(
  globalConfig?: Record<string, any> | null
): number {
  const raw =
    globalConfig?.directEmergencyMonthlyLimit ??
    globalConfig?.launchGrowthConfig?.directEmergencyMonthlyLimit;
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_DIRECT_EMERGENCY_MONTHLY_LIMIT;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_DIRECT_EMERGENCY_MONTHLY_LIMIT;
  }
  if (parsed < 0) return 0;
  return Math.min(MAX_DIRECT_EMERGENCY_MONTHLY_LIMIT, Math.floor(parsed));
}

export function resolveFreeMonthlyEmergencyLimit(
  globalConfig?: Record<string, any> | null
): number {
  const raw =
    globalConfig?.freeMonthlyEmergencyLimit ??
    globalConfig?.launchGrowthConfig?.freeMonthlyEmergencyLimit;
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_FREE_MONTHLY_EMERGENCY_LIMIT;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_FREE_MONTHLY_EMERGENCY_LIMIT;
  }
  if (parsed < 0) return 0;
  return Math.min(MAX_FREE_MONTHLY_EMERGENCY_LIMIT, Math.floor(parsed));
}

export function getEmergencyQuotaDocId(uid: string, monthKey: string = getUtcMonthKey()): string {
  return `${String(uid || "").trim()}_${String(monthKey || "").trim()}`;
}

export function computeEmergencyAllowanceState(
  rawUsed: number,
  rawLimit: number,
  monthKey: string = getUtcMonthKey(),
  options?: {
    emergencyRequiresPaidUpgrade?: boolean;
    directUsed?: number;
    directLimit?: number;
  }
): EmergencyAllowanceState {
  const emergencyRequiresPaidUpgrade =
    typeof options?.emergencyRequiresPaidUpgrade === "boolean"
      ? options.emergencyRequiresPaidUpgrade
      : DEFAULT_EMERGENCY_REQUIRES_PAID_UPGRADE;

  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 0
      ? Math.floor(rawLimit)
      : DEFAULT_FREE_MONTHLY_EMERGENCY_LIMIT;
  const used = Number.isFinite(rawUsed) && rawUsed > 0 ? Math.floor(rawUsed) : 0;
  const remaining = emergencyRequiresPaidUpgrade ? 0 : Math.max(0, limit - used);

  const directLimit =
    options?.directLimit !== undefined && Number.isFinite(options.directLimit) && options.directLimit >= 0
      ? Math.floor(options.directLimit)
      : DEFAULT_DIRECT_EMERGENCY_MONTHLY_LIMIT;
  const directUsed =
    options?.directUsed !== undefined && Number.isFinite(options.directUsed) && options.directUsed > 0
      ? Math.floor(options.directUsed)
      : 0;
  const directRemaining = Math.max(0, directLimit - directUsed);

  return {
    emergencyRequiresPaidUpgrade,
    directUsed,
    directLimit,
    directRemaining,
    isDirectExhausted: directRemaining <= 0,
    used,
    limit: emergencyRequiresPaidUpgrade ? 0 : limit,
    remaining,
    isExhausted: emergencyRequiresPaidUpgrade ? true : remaining <= 0,
    monthKey,
  };
}
