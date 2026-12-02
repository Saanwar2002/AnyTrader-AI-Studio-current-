import { FlexiPayMode, resolveFlexiPayMode } from "./marketplaceContracts.ts";
import { sanitizeExternalUrl } from "./safeExternalUrl.ts";
import { isCanonicalTraderVideoVerified } from "./videoVerificationHelpers.ts";

export const FLEXIPAY_MIN_AMOUNT = 1000;
export const FLEXIPAY_MAX_AMOUNT = 25000;
export const FLEXIPAY_DEFAULT_AMOUNT = 2400;
export const FLEXIPAY_TERMS = [3, 6, 12, 24, 36] as const;
export type FlexiPayTermMonths = (typeof FLEXIPAY_TERMS)[number];

export interface FlexiPayPlanCalculation {
  repairAmount: number;
  depositAmount: number;
  financedAmount: number;
  termMonths: FlexiPayTermMonths;
  apr: number;
  monthlyPayment: number;
  totalRepayable: number;
  totalInterest: number;
}

export interface TraderMonetizationConfig {
  flexiPayMode: FlexiPayMode;
  videoProEnabled: boolean;
  videoProMonthlyPrice: number;
  isVideoVerified: boolean;
  isVideoProActive: boolean;
  materialsAffiliateMinPct: number;
  materialsAffiliateMaxPct: number;
  materialsTradeDiscountPct: number;
}

export interface SanitizedPartnerPerk {
  id: string;
  partnerId?: string;
  title: string;
  description: string;
  category: string;
  cta: string;
  link: string;
  isExternal: boolean;
  isCampaign: boolean;
  badge?: string;
}

const TERMINAL_SUBSCRIPTION_STATUSES = new Set([
  "canceled",
  "cancelled",
  "unpaid",
  "incomplete_expired",
]);

function roundGbp(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100) / 100;
}

export function clampFlexiPayAmount(raw: unknown): number {
  const num = typeof raw === "number" ? raw : Number(String(raw ?? "").replace(/[£,\s]/g, ""));
  if (!Number.isFinite(num) || num <= 0) {
    return FLEXIPAY_DEFAULT_AMOUNT;
  }
  return Math.min(FLEXIPAY_MAX_AMOUNT, Math.max(FLEXIPAY_MIN_AMOUNT, Math.round(num)));
}

export function normalizeFlexiPayTerm(termMonths: unknown): FlexiPayTermMonths {
  const numeric = Number(termMonths);
  if ((FLEXIPAY_TERMS as readonly number[]).includes(numeric)) {
    return numeric as FlexiPayTermMonths;
  }
  return 12;
}

export function getRepresentativeAprForTerm(termMonths: FlexiPayTermMonths): number {
  switch (termMonths) {
    case 3:
    case 6:
      return 0;
    case 12:
      return 4.9;
    case 24:
      return 7.9;
    case 36:
      return 9.9;
    default:
      return 4.9;
  }
}

export function calculateFlexiPayPlan(params: {
  repairAmount: unknown;
  termMonths: unknown;
  depositAmount?: unknown;
}): FlexiPayPlanCalculation {
  const repairAmount = clampFlexiPayAmount(params.repairAmount);
  const termMonths = normalizeFlexiPayTerm(params.termMonths);
  const rawDeposit = Number(params.depositAmount ?? 0);
  const depositAmount =
    Number.isFinite(rawDeposit) && rawDeposit > 0
      ? Math.min(repairAmount, roundGbp(rawDeposit))
      : 0;

  const financedAmount = roundGbp(Math.max(0, repairAmount - depositAmount));
  const apr = getRepresentativeAprForTerm(termMonths);

  let rawMonthly = 0;
  if (financedAmount > 0) {
    if (apr === 0) {
      rawMonthly = financedAmount / termMonths;
    } else {
      const monthlyRate = apr / 100 / 12;
      const factor = Math.pow(1 + monthlyRate, termMonths);
      rawMonthly = (financedAmount * monthlyRate * factor) / (factor - 1);
    }
  }

  const monthlyPayment = roundGbp(rawMonthly);
  const rawTotalRepayable =
    apr === 0 ? repairAmount : roundGbp(rawMonthly * termMonths + depositAmount);
  const totalRepayable = Math.max(repairAmount, rawTotalRepayable);
  const totalInterest = Math.max(0, roundGbp(totalRepayable - repairAmount));

  return {
    repairAmount,
    depositAmount,
    financedAmount,
    termMonths,
    apr,
    monthlyPayment,
    totalRepayable,
    totalInterest,
  };
}

export function formatGbpExact(amount: number): string {
  const safe = Number.isFinite(amount) && amount >= 0 ? amount : 0;
  return `£${safe.toLocaleString("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function resolveTraderMonetizationConfig(
  platformConfig?: Record<string, any> | null,
  profile?: Record<string, any> | null
): TraderMonetizationConfig {
  const flexiPayMode = resolveFlexiPayMode(platformConfig);

  const videoAddon = platformConfig?.paidAddons?.verifiedVideoPro;
  const videoProEnabled = videoAddon?.enabled !== false;
  const rawVideoPrice = Number(videoAddon?.monthlyPrice);
  const videoProMonthlyPrice =
    Number.isFinite(rawVideoPrice) && rawVideoPrice > 0 && rawVideoPrice <= 500
      ? roundGbp(rawVideoPrice)
      : 15;

  const isVideoVerified = isCanonicalTraderVideoVerified(profile);
  const rawVideoSubStatus = String(profile?.videoProSubscriptionStatus || "")
    .trim()
    .toLowerCase();
  const isVideoProActive =
    Boolean(profile?.isVideoPro || profile?.videoProActive || profile?.hasVideoPro) &&
    !TERMINAL_SUBSCRIPTION_STATUSES.has(rawVideoSubStatus);

  const materialsConfig = platformConfig?.paidAddons?.materialsAffiliate;
  const rawMin = Number(materialsConfig?.minPercent);
  const rawMax = Number(materialsConfig?.maxPercent);
  const rawDiscount = Number(materialsConfig?.tradeDiscountPercent);

  const materialsAffiliateMinPct =
    Number.isFinite(rawMin) && rawMin >= 0 && rawMin <= 25 ? roundGbp(rawMin) : 3;
  const materialsAffiliateMaxPct =
    Number.isFinite(rawMax) && rawMax >= materialsAffiliateMinPct && rawMax <= 25
      ? roundGbp(rawMax)
      : Math.max(5, materialsAffiliateMinPct);
  const materialsTradeDiscountPct =
    Number.isFinite(rawDiscount) && rawDiscount >= 0 && rawDiscount <= 30
      ? roundGbp(rawDiscount)
      : 5;

  return {
    flexiPayMode,
    videoProEnabled,
    videoProMonthlyPrice,
    isVideoVerified,
    isVideoProActive,
    materialsAffiliateMinPct,
    materialsAffiliateMaxPct,
    materialsTradeDiscountPct,
  };
}

export function sanitizeCampaignPerk(campaign: any): SanitizedPartnerPerk | null {
  if (!campaign || typeof campaign !== "object") return null;

  const status = String(campaign.status || "").trim().toLowerCase();
  if (status !== "active") return null;

  const id = typeof campaign.id === "string" ? campaign.id.trim() : "";
  const title = typeof campaign.title === "string" ? campaign.title.trim() : "";
  if (!id || !title) return null;

  const rawUrl = String(campaign.url || campaign.targetUrl || campaign.trackingUrl || "").trim();
  if (!rawUrl || rawUrl === "#") return null;

  let safeLink: string | null = null;
  let isExternal = false;

  if (rawUrl.startsWith("/") && !rawUrl.startsWith("//") && !/[\u0000-\u001F\u007F]/.test(rawUrl)) {
    safeLink = rawUrl;
    isExternal = false;
  } else {
    const sanitized = sanitizeExternalUrl(rawUrl);
    if (!sanitized) return null;
    safeLink = sanitized;
    isExternal = true;
  }

  const description = String(campaign.content || campaign.description || "").trim();
  const partnerId =
    typeof campaign.partnerId === "string" && campaign.partnerId.trim().length > 0
      ? campaign.partnerId.trim()
      : undefined;

  return {
    id,
    partnerId,
    title: title.slice(0, 120),
    description: description.slice(0, 240),
    category: "Partner Offer",
    cta: "Learn More",
    link: safeLink,
    isExternal,
    isCampaign: true,
    badge:
      typeof campaign.badge === "string" && campaign.badge.trim()
        ? campaign.badge.trim().slice(0, 40)
        : undefined,
  };
}

export function buildPartnerLeadDedupeKey(
  campaignId: string,
  userId: string,
  nowMs: number = Date.now()
): string {
  const safeCampaign = String(campaignId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 80);
  const safeUser = String(userId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 80);
  const dt = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
  const utcDay = dt.toISOString().slice(0, 10);
  return `${safeCampaign}__${safeUser}__${utcDay}`;
}
