import {
  isConsultancyAccount,
  isPropertyOnlyBusinessAccount,
  isTradeProviderAccount,
  type AccountRoleLike,
} from "./accountRoles";
import {
  resolveEffectiveTraderTier,
  isTerminalSubscriptionStatus,
  type CanonicalTraderTierKey,
} from "./billingSubscriptionHelpers";

export type SiteVisitPlanKey = "none" | "trial" | "solo" | "pro" | "team";
export type SiteVisitPaidPlanKey = "solo" | "pro" | "team";
export type SiteVisitStatus =
  | "inactive"
  | "trialing"
  | "active"
  | "past_due"
  | "cancelled"
  | "expired";

export type SiteVisitTeamRole =
  | "owner"
  | "office_admin"
  | "approver"
  | "engineer"
  | "accountant";

export type SiteVisitPermissionAction =
  | "manage_billing"
  | "manage_team"
  | "edit_company_settings"
  | "edit_price_book"
  | "read_price_book"
  | "create_site_visit"
  | "draft_invoice"
  | "approve_send_void_invoice"
  | "send_payment_links"
  | "export_accounting";

export type SiteVisitLockReason =
  | "not_eligible"
  | "not_activated"
  | "trial_expired"
  | "trial_cap_reached"
  | "period_cap_reached"
  | "subscription_inactive"
  | null;

export interface SiteVisitPlanSpec {
  planKey: SiteVisitPaidPlanKey;
  priceId: "price_site_visit_solo" | "price_site_visit_pro" | "price_site_visit_team";
  name: string;
  tagline: string;
  seatLimit: number;
  monthlyInvoiceLimit: number;
  standardMonthlyPriceGbp: number;
  overagePerInvoiceGbp: number;
  features: string[];
}

export interface SiteVisitAdminConfig {
  enabled: boolean;
  trialDays: number;
  trialInvoiceCap: number;
  trialSeatLimit: number;
  soloPriceGbp: number;
  proPriceGbp: number;
  teamPriceGbp: number;
  soloOverageGbp: number;
  proOverageGbp: number;
  teamOverageGbp: number;
  goldDiscountPct: number;
  platinumSoloIncluded: boolean;
  platinumDiscountPct: number;
}

export interface ResolvedSiteVisitPlanOffer {
  planKey: SiteVisitPaidPlanKey;
  priceId: SiteVisitPlanSpec["priceId"];
  name: string;
  tagline: string;
  seatLimit: number;
  monthlyInvoiceLimit: number;
  standardMonthlyPriceGbp: number;
  effectiveMonthlyPriceGbp: number;
  effectiveAmountPence: number;
  discountPct: number;
  includedViaPlatinum: boolean;
  discountBadge: string | null;
  overagePerInvoiceGbp: number;
  features: string[];
}

export interface SiteVisitCompanySettings {
  invoicePrefix: string;
  nextInvoiceNumber: number;
  paymentTermsDays: number;
  invoiceFooter: string;
  defaultVatScheme: "standard" | "flat_rate" | "exempt";
}

export interface SiteVisitAccessEvaluation {
  eligible: boolean;
  ineligibleReason: string | null;
  traderTier: CanonicalTraderTierKey;
  traderTierLabel: string;
  activePlan: SiteVisitPlanKey;
  effectiveStatus: SiteVisitStatus;
  isEntitled: boolean;
  isTrial: boolean;
  isIncludedViaPlatinum: boolean;
  trialConsumed: boolean;
  canStartTrial: boolean;
  canActivateIncludedSolo: boolean;
  isReadOnlyLocked: boolean;
  lockReason: SiteVisitLockReason;
  trialEndsAt: string | null;
  trialDaysRemaining: number;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  invoicesUsed: number;
  invoiceLimit: number;
  usagePercent: number;
  approachingCap80: boolean;
  reachedCap100: boolean;
  overageEnabled: boolean;
  seatLimit: number;
  canCreateVisitOrInvoice: boolean;
  canReadHistoricalRecords: boolean;
  companySettings: SiteVisitCompanySettings;
}

export const DEFAULT_SITE_VISIT_ADMIN_CONFIG: SiteVisitAdminConfig = {
  enabled: true,
  trialDays: 28,
  trialInvoiceCap: 10,
  trialSeatLimit: 3,
  soloPriceGbp: 19.0,
  proPriceGbp: 39.0,
  teamPriceGbp: 79.0,
  soloOverageGbp: 0.75,
  proOverageGbp: 0.5,
  teamOverageGbp: 0.4,
  goldDiscountPct: 25,
  platinumSoloIncluded: true,
  platinumDiscountPct: 40,
};

export const SITE_VISIT_PLAN_SPECS: Record<SiteVisitPaidPlanKey, SiteVisitPlanSpec> = {
  solo: {
    planKey: "solo",
    priceId: "price_site_visit_solo",
    name: "Site Visit Solo",
    tagline: "For independent sole traders capturing private & platform site visits.",
    seatLimit: 1,
    monthlyInvoiceLimit: 20,
    standardMonthlyPriceGbp: 19.0,
    overagePerInvoiceGbp: 0.75,
    features: [
      "1 user seat",
      "20 Site Visit invoices / month",
      "Before/after photos & customer on-glass signature",
      "Price Book & Private Customer Directory",
      "Branded Service Record PDF + Stripe Connect Pay Links",
    ],
  },
  pro: {
    planKey: "pro",
    priceId: "price_site_visit_pro",
    name: "Site Visit Pro",
    tagline: "For growing trade teams needing engineer-to-office invoice approvals.",
    seatLimit: 3,
    monthlyInvoiceLimit: 100,
    standardMonthlyPriceGbp: 39.0,
    overagePerInvoiceGbp: 0.5,
    features: [
      "Up to 3 team seats (Owner, Office Admin, Engineer)",
      "100 Site Visit invoices / month",
      "Engineer → Office approval queue & margin view",
      "Email & Meta WhatsApp invoice delivery + reminders",
      "Offline field capture queue & Property Passport sync",
    ],
  },
  team: {
    planKey: "team",
    priceId: "price_site_visit_team",
    name: "Site Visit Team",
    tagline: "For established trade businesses running multi-van operations.",
    seatLimit: 10,
    monthlyInvoiceLimit: 300,
    standardMonthlyPriceGbp: 79.0,
    overagePerInvoiceGbp: 0.4,
    features: [
      "Up to 10 team seats with full sub-role permissions",
      "300 Site Visit invoices / month (lowest £0.40 overage)",
      "AnyTrader Bookkeeping & Accountant Packs included free (£9.99/mo value)",
      "Dedicated Approver & Accountant export roles",
      "Priority Email/WhatsApp reminders & multi-van audit trail",
      "Full TradeOS Cash Flow, UK Tax & Xero readiness",
    ],
  },
};

export const SITE_VISIT_TEAM_ROLES: readonly SiteVisitTeamRole[] = [
  "owner",
  "office_admin",
  "approver",
  "engineer",
  "accountant",
] as const;

const ROLE_PERMISSION_MATRIX: Record<SiteVisitTeamRole, ReadonlySet<SiteVisitPermissionAction>> = {
  owner: new Set<SiteVisitPermissionAction>([
    "manage_billing",
    "manage_team",
    "edit_company_settings",
    "edit_price_book",
    "read_price_book",
    "create_site_visit",
    "draft_invoice",
    "approve_send_void_invoice",
    "send_payment_links",
    "export_accounting",
  ]),
  office_admin: new Set<SiteVisitPermissionAction>([
    "manage_team",
    "edit_company_settings",
    "edit_price_book",
    "read_price_book",
    "create_site_visit",
    "draft_invoice",
    "approve_send_void_invoice",
    "send_payment_links",
    "export_accounting",
  ]),
  approver: new Set<SiteVisitPermissionAction>([
    "read_price_book",
    "create_site_visit",
    "draft_invoice",
    "approve_send_void_invoice",
  ]),
  engineer: new Set<SiteVisitPermissionAction>([
    "read_price_book",
    "create_site_visit",
    "draft_invoice",
  ]),
  accountant: new Set<SiteVisitPermissionAction>([
    "read_price_book",
    "export_accounting",
  ]),
};

export function canSiteVisitRolePerform(
  role: SiteVisitTeamRole | string | null | undefined,
  action: SiteVisitPermissionAction
): boolean {
  const normalized = String(role || "").trim().toLowerCase() as SiteVisitTeamRole;
  const allowed = ROLE_PERMISSION_MATRIX[normalized];
  if (!allowed) return false;
  return allowed.has(action);
}

/**
 * Strict eligibility gate: AnyTrader Tradespeople & Trade Businesses ONLY.
 * Explicitly blocks Homeowners, Landlords, Property-Only Business accounts,
 * AnyRoller Drivers / Passengers, Anonymous guests, and Disabled accounts.
 */
export function isSiteVisitEligibleAccount(
  profile?: (AccountRoleLike & Record<string, any>) | null
): boolean {
  if (!profile) return false;
  if (profile.isAnonymous === true || profile.isDisabled === true) return false;

  const role = String(profile.role || "").trim().toLowerCase();
  const activeRole = String(profile.activeRole || "").trim().toLowerCase();
  const portal = String(profile.portal || "").trim().toLowerCase();

  if (
    portal === "rides" ||
    role === "driver" ||
    role === "fleet_driver" ||
    role === "passenger" ||
    role === "homeowner" ||
    role === "landlord" ||
    activeRole === "driver" ||
    activeRole === "passenger"
  ) {
    return false;
  }

  if (isPropertyOnlyBusinessAccount(profile)) {
    return false;
  }

  return (
    isTradeProviderAccount(profile) ||
    isConsultancyAccount(profile) ||
    role === "consultant"
  );
}

function parseBoundedNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) return fallback;
  return num;
}

export function resolveSiteVisitAdminConfig(globalConfig?: Record<string, any> | null): SiteVisitAdminConfig {
  const cfg = globalConfig?.paidAddons?.siteVisit || {};
  return {
    enabled: cfg.enabled !== false,
    trialDays: Math.floor(parseBoundedNumber(cfg.trialDays, DEFAULT_SITE_VISIT_ADMIN_CONFIG.trialDays, 7, 60)),
    trialInvoiceCap: Math.floor(
      parseBoundedNumber(cfg.trialInvoiceCap, DEFAULT_SITE_VISIT_ADMIN_CONFIG.trialInvoiceCap, 1, 100)
    ),
    trialSeatLimit: Math.floor(
      parseBoundedNumber(cfg.trialSeatLimit, DEFAULT_SITE_VISIT_ADMIN_CONFIG.trialSeatLimit, 1, 10)
    ),
    soloPriceGbp: parseBoundedNumber(cfg.soloPriceGbp, DEFAULT_SITE_VISIT_ADMIN_CONFIG.soloPriceGbp, 1, 500),
    proPriceGbp: parseBoundedNumber(cfg.proPriceGbp, DEFAULT_SITE_VISIT_ADMIN_CONFIG.proPriceGbp, 1, 500),
    teamPriceGbp: parseBoundedNumber(cfg.teamPriceGbp, DEFAULT_SITE_VISIT_ADMIN_CONFIG.teamPriceGbp, 1, 1000),
    soloOverageGbp: parseBoundedNumber(cfg.soloOverageGbp, DEFAULT_SITE_VISIT_ADMIN_CONFIG.soloOverageGbp, 0.1, 10),
    proOverageGbp: parseBoundedNumber(cfg.proOverageGbp, DEFAULT_SITE_VISIT_ADMIN_CONFIG.proOverageGbp, 0.1, 10),
    teamOverageGbp: parseBoundedNumber(cfg.teamOverageGbp, DEFAULT_SITE_VISIT_ADMIN_CONFIG.teamOverageGbp, 0.1, 10),
    goldDiscountPct: parseBoundedNumber(cfg.goldDiscountPct, DEFAULT_SITE_VISIT_ADMIN_CONFIG.goldDiscountPct, 0, 90),
    platinumSoloIncluded:
      typeof cfg.platinumSoloIncluded === "boolean"
        ? cfg.platinumSoloIncluded
        : DEFAULT_SITE_VISIT_ADMIN_CONFIG.platinumSoloIncluded,
    platinumDiscountPct: parseBoundedNumber(
      cfg.platinumDiscountPct,
      DEFAULT_SITE_VISIT_ADMIN_CONFIG.platinumDiscountPct,
      0,
      90
    ),
  };
}

export function resolveSiteVisitPlanOffer(
  planKey: SiteVisitPaidPlanKey,
  profile?: Record<string, any> | null,
  globalConfig?: Record<string, any> | null
): ResolvedSiteVisitPlanOffer {
  const adminCfg = resolveSiteVisitAdminConfig(globalConfig);
  const spec = SITE_VISIT_PLAN_SPECS[planKey];

  const standardMonthlyPriceGbp =
    planKey === "solo"
      ? adminCfg.soloPriceGbp
      : planKey === "pro"
      ? adminCfg.proPriceGbp
      : adminCfg.teamPriceGbp;

  const overagePerInvoiceGbp =
    planKey === "solo"
      ? adminCfg.soloOverageGbp
      : planKey === "pro"
      ? adminCfg.proOverageGbp
      : adminCfg.teamOverageGbp;

  const tierInfo = resolveEffectiveTraderTier(profile);
  const isActiveGold = tierInfo.isPaidActive && tierInfo.canonicalTier === "premium";
  const isActivePlatinum = tierInfo.isPaidActive && tierInfo.canonicalTier === "platinum";

  let discountPct = 0;
  let includedViaPlatinum = false;
  let discountBadge: string | null = null;

  if (isActivePlatinum) {
    if (planKey === "solo" && adminCfg.platinumSoloIncluded) {
      discountPct = 100;
      includedViaPlatinum = true;
      discountBadge = "Included with Platinum";
    } else if (adminCfg.platinumDiscountPct > 0) {
      discountPct = adminCfg.platinumDiscountPct;
      discountBadge = `Platinum ${adminCfg.platinumDiscountPct}% Off`;
    }
  } else if (isActiveGold && adminCfg.goldDiscountPct > 0) {
    discountPct = adminCfg.goldDiscountPct;
    discountBadge = `Gold Elite ${adminCfg.goldDiscountPct}% Off`;
  }

  const effectiveAmountPence = includedViaPlatinum
    ? 0
    : Math.max(0, Math.round(standardMonthlyPriceGbp * 100 * (1 - discountPct / 100)));
  const effectiveMonthlyPriceGbp = Number((effectiveAmountPence / 100).toFixed(2));

  return {
    planKey,
    priceId: spec.priceId,
    name: spec.name,
    tagline: spec.tagline,
    seatLimit: spec.seatLimit,
    monthlyInvoiceLimit: spec.monthlyInvoiceLimit,
    standardMonthlyPriceGbp,
    effectiveMonthlyPriceGbp,
    effectiveAmountPence,
    discountPct,
    includedViaPlatinum,
    discountBadge,
    overagePerInvoiceGbp,
    features: spec.features,
  };
}

export function resolveAllSiteVisitPlanOffers(
  profile?: Record<string, any> | null,
  globalConfig?: Record<string, any> | null
): ResolvedSiteVisitPlanOffer[] {
  return (["solo", "pro", "team"] as SiteVisitPaidPlanKey[]).map((key) =>
    resolveSiteVisitPlanOffer(key, profile, globalConfig)
  );
}

export function parseSiteVisitTimestampMs(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "object") {
    const obj = value as any;
    if (typeof obj.toMillis === "function") {
      const ms = obj.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof obj.seconds === "number") {
      return obj.seconds * 1000;
    }
    if (typeof obj._seconds === "number") {
      return obj._seconds * 1000;
    }
  }
  return null;
}

export function normalizeSiteVisitCompanySettings(
  raw?: Record<string, any> | null,
  profile?: Record<string, any> | null
): SiteVisitCompanySettings {
  const prefixRaw = String(raw?.invoicePrefix || "INV-")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "");
  const invoicePrefix = prefixRaw.length >= 2 && prefixRaw.length <= 12 ? prefixRaw : "INV-";

  const nextNumRaw = Number(raw?.nextInvoiceNumber);
  const nextInvoiceNumber =
    Number.isFinite(nextNumRaw) && nextNumRaw >= 1 && nextNumRaw <= 9999999
      ? Math.floor(nextNumRaw)
      : 1;

  const termsRaw = Number(raw?.paymentTermsDays);
  const paymentTermsDays =
    Number.isFinite(termsRaw) && termsRaw >= 0 && termsRaw <= 90 ? Math.floor(termsRaw) : 14;

  const invoiceFooter = String(raw?.invoiceFooter || "").trim().slice(0, 400);

  const rawScheme = String(raw?.defaultVatScheme || "").trim().toLowerCase();
  const isVatVerified = Boolean(profile?.vatRegistered && String(profile?.vatNumber || "").trim().length >= 5);
  const defaultVatScheme: SiteVisitCompanySettings["defaultVatScheme"] =
    rawScheme === "flat_rate" || rawScheme === "exempt" || rawScheme === "standard"
      ? rawScheme
      : isVatVerified
      ? "standard"
      : "exempt";

  return {
    invoicePrefix,
    nextInvoiceNumber,
    paymentTermsDays,
    invoiceFooter,
    defaultVatScheme,
  };
}

/**
 * Evaluates full Site Visit entitlement, trial expiry, invoice cap, Platinum Solo inclusion,
 * and read-only lock status.
 */
export function evaluateSiteVisitAccess(
  profile?: Record<string, any> | null,
  globalConfig?: Record<string, any> | null,
  nowMs: number = Date.now()
): SiteVisitAccessEvaluation {
  const adminCfg = resolveSiteVisitAdminConfig(globalConfig);
  const tierInfo = resolveEffectiveTraderTier(profile);
  const companySettings = normalizeSiteVisitCompanySettings(profile?.siteVisitCompanySettings, profile);

  if (!isSiteVisitEligibleAccount(profile)) {
    return {
      eligible: false,
      ineligibleReason: "Site Visit to Invoice is exclusively available for AnyTrader Tradespeople & Trade Businesses.",
      traderTier: tierInfo.canonicalTier,
      traderTierLabel: tierInfo.displayName,
      activePlan: "none",
      effectiveStatus: "inactive",
      isEntitled: false,
      isTrial: false,
      isIncludedViaPlatinum: false,
      trialConsumed: false,
      canStartTrial: false,
      canActivateIncludedSolo: false,
      isReadOnlyLocked: true,
      lockReason: "not_eligible",
      trialEndsAt: null,
      trialDaysRemaining: 0,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      invoicesUsed: 0,
      invoiceLimit: 0,
      usagePercent: 0,
      approachingCap80: false,
      reachedCap100: false,
      overageEnabled: false,
      seatLimit: 0,
      canCreateVisitOrInvoice: false,
      canReadHistoricalRecords: false,
      companySettings,
    };
  }

  const storedPlan = String(profile?.siteVisitPlan || "none").trim().toLowerCase() as SiteVisitPlanKey;
  const storedStatus = String(profile?.siteVisitStatus || "inactive").trim().toLowerCase() as SiteVisitStatus;
  const trialConsumed = Boolean(profile?.siteVisitTrialConsumedAt || profile?.siteVisitTrialStartedAt);
  const trialEndsMs = parseSiteVisitTimestampMs(profile?.siteVisitTrialEndsAt);
  const trialEndsAt = trialEndsMs ? new Date(trialEndsMs).toISOString() : null;
  const currentPeriodEndMs = parseSiteVisitTimestampMs(profile?.siteVisitCurrentPeriodEnd);
  const currentPeriodEnd = currentPeriodEndMs ? new Date(currentPeriodEndMs).toISOString() : null;
  const cancelAtPeriodEnd = Boolean(profile?.siteVisitCancelAtPeriodEnd);
  const overageEnabled = Boolean(profile?.siteVisitOverageEnabled);

  const invoicesUsed = Math.max(0, Math.floor(Number(profile?.siteVisitInvoicesCreatedThisPeriod || 0)));

  const isActivePlatinum = tierInfo.isPaidActive && tierInfo.canonicalTier === "platinum";
  const hasPaidSubscription =
    (storedPlan === "solo" || storedPlan === "pro" || storedPlan === "team") &&
    (storedStatus === "active" || storedStatus === "trialing") &&
    !isTerminalSubscriptionStatus(storedStatus);

  // Case 1: Active Paid Subscription (Solo / Pro / Team) or Activated Included Solo
  if (hasPaidSubscription) {
    const spec = SITE_VISIT_PLAN_SPECS[storedPlan as SiteVisitPaidPlanKey];
    const isIncludedViaPlatinum =
      storedPlan === "solo" &&
      Boolean(profile?.siteVisitIncludedViaPlatinum) &&
      isActivePlatinum &&
      adminCfg.platinumSoloIncluded;

    // If user previously had Platinum-included Solo, verify Platinum is still active
    if (profile?.siteVisitIncludedViaPlatinum && !profile?.siteVisitSubscriptionId && !isActivePlatinum) {
      return {
        eligible: true,
        ineligibleReason: null,
        traderTier: tierInfo.canonicalTier,
        traderTierLabel: tierInfo.displayName,
        activePlan: "none",
        effectiveStatus: "expired",
        isEntitled: false,
        isTrial: false,
        isIncludedViaPlatinum: false,
        trialConsumed,
        canStartTrial: !trialConsumed && adminCfg.enabled,
        canActivateIncludedSolo: false,
        isReadOnlyLocked: true,
        lockReason: "subscription_inactive",
        trialEndsAt,
        trialDaysRemaining: 0,
        currentPeriodEnd,
        cancelAtPeriodEnd: false,
        invoicesUsed,
        invoiceLimit: spec.monthlyInvoiceLimit,
        usagePercent: 100,
        approachingCap80: true,
        reachedCap100: true,
        overageEnabled: false,
        seatLimit: 1,
        canCreateVisitOrInvoice: false,
        canReadHistoricalRecords: true,
        companySettings,
      };
    }

    const invoiceLimit = Math.max(
      1,
      Math.floor(Number(profile?.siteVisitInvoiceLimit || spec.monthlyInvoiceLimit))
    );
    const usagePercent = Math.min(100, Math.round((invoicesUsed / invoiceLimit) * 100));
    const reachedCap100 = invoicesUsed >= invoiceLimit;
    const approachingCap80 = usagePercent >= 80;
    const canOverdraft = overageEnabled && Boolean(profile?.siteVisitSubscriptionId);
    const isReadOnlyLocked = reachedCap100 && !canOverdraft;

    return {
      eligible: true,
      ineligibleReason: null,
      traderTier: tierInfo.canonicalTier,
      traderTierLabel: tierInfo.displayName,
      activePlan: storedPlan,
      effectiveStatus: storedStatus,
      isEntitled: true,
      isTrial: false,
      isIncludedViaPlatinum,
      trialConsumed,
      canStartTrial: false,
      canActivateIncludedSolo: false,
      isReadOnlyLocked,
      lockReason: isReadOnlyLocked ? "period_cap_reached" : null,
      trialEndsAt,
      trialDaysRemaining: 0,
      currentPeriodEnd,
      cancelAtPeriodEnd,
      invoicesUsed,
      invoiceLimit,
      usagePercent,
      approachingCap80,
      reachedCap100,
      overageEnabled,
      seatLimit: spec.seatLimit,
      canCreateVisitOrInvoice: !isReadOnlyLocked,
      canReadHistoricalRecords: true,
      companySettings,
    };
  }

  // Case 2: Active 28-Day Trial
  if (storedPlan === "trial" && storedStatus === "trialing") {
    const invoiceLimit = Math.max(
      1,
      Math.floor(Number(profile?.siteVisitInvoiceLimit || adminCfg.trialInvoiceCap))
    );
    const isDateExpired = trialEndsMs !== null && nowMs >= trialEndsMs;
    const isCapReached = invoicesUsed >= invoiceLimit;
    const trialDaysRemaining =
      trialEndsMs !== null && nowMs < trialEndsMs
        ? Math.max(1, Math.ceil((trialEndsMs - nowMs) / (24 * 60 * 60 * 1000)))
        : 0;
    const usagePercent = Math.min(100, Math.round((invoicesUsed / invoiceLimit) * 100));
    const isReadOnlyLocked = isDateExpired || isCapReached;
    const lockReason: SiteVisitLockReason = isDateExpired
      ? "trial_expired"
      : isCapReached
      ? "trial_cap_reached"
      : null;

    return {
      eligible: true,
      ineligibleReason: null,
      traderTier: tierInfo.canonicalTier,
      traderTierLabel: tierInfo.displayName,
      activePlan: "trial",
      effectiveStatus: isDateExpired ? "expired" : "trialing",
      isEntitled: !isDateExpired,
      isTrial: true,
      isIncludedViaPlatinum: false,
      trialConsumed: true,
      canStartTrial: false,
      canActivateIncludedSolo: isActivePlatinum && adminCfg.platinumSoloIncluded,
      isReadOnlyLocked,
      lockReason,
      trialEndsAt,
      trialDaysRemaining,
      currentPeriodEnd: trialEndsAt,
      cancelAtPeriodEnd: false,
      invoicesUsed,
      invoiceLimit,
      usagePercent,
      approachingCap80: usagePercent >= 80,
      reachedCap100: isCapReached,
      overageEnabled: false,
      seatLimit: adminCfg.trialSeatLimit,
      canCreateVisitOrInvoice: !isReadOnlyLocked,
      canReadHistoricalRecords: true,
      companySettings,
    };
  }

  // Case 3: Inactive / Expired / Cancelled (may still be eligible to start 28-day trial OR activate Platinum included Solo)
  const hasHistoricalAccess = trialConsumed || Boolean(profile?.siteVisitSubscribedAt);
  const canActivateIncludedSolo = isActivePlatinum && adminCfg.platinumSoloIncluded && adminCfg.enabled;
  const canStartTrial = !trialConsumed && !canActivateIncludedSolo && adminCfg.enabled;

  return {
    eligible: true,
    ineligibleReason: null,
    traderTier: tierInfo.canonicalTier,
    traderTierLabel: tierInfo.displayName,
    activePlan: "none",
    effectiveStatus: storedStatus === "cancelled" || storedStatus === "expired" || storedStatus === "past_due"
      ? storedStatus
      : "inactive",
    isEntitled: false,
    isTrial: false,
    isIncludedViaPlatinum: false,
    trialConsumed,
    canStartTrial,
    canActivateIncludedSolo,
    isReadOnlyLocked: true,
    lockReason: hasHistoricalAccess ? "subscription_inactive" : "not_activated",
    trialEndsAt,
    trialDaysRemaining: 0,
    currentPeriodEnd,
    cancelAtPeriodEnd: false,
    invoicesUsed,
    invoiceLimit: 0,
    usagePercent: 0,
    approachingCap80: false,
    reachedCap100: false,
    overageEnabled: false,
    seatLimit: 0,
    canCreateVisitOrInvoice: false,
    canReadHistoricalRecords: hasHistoricalAccess,
    companySettings,
  };
}

/**
 * Helper for Pro Branded Invoicing alignment (`isProInvoiceTrader`):
 * Returns true if the trader has an active (non-expired) Site Visit Pro trial,
 * paid subscription, or Platinum-included Solo entitlement.
 */
export function hasActiveSiteVisitSubscription(
  profile?: Record<string, any> | null,
  nowMs: number = Date.now()
): boolean {
  if (!profile) return false;
  if (!isSiteVisitEligibleAccount(profile)) return false;

  const plan = String(profile.siteVisitPlan || "none").trim().toLowerCase();
  const status = String(profile.siteVisitStatus || "inactive").trim().toLowerCase();

  if ((plan === "solo" || plan === "pro" || plan === "team") && (status === "active" || status === "trialing")) {
    if (profile.siteVisitIncludedViaPlatinum && !profile.siteVisitSubscriptionId) {
      const tierInfo = resolveEffectiveTraderTier(profile);
      return tierInfo.isPaidActive && tierInfo.canonicalTier === "platinum";
    }
    return true;
  }

  if (plan === "trial" && status === "trialing") {
    const endsMs = parseSiteVisitTimestampMs(profile.siteVisitTrialEndsAt);
    if (endsMs !== null && nowMs >= endsMs) return false;
    return true;
  }

  return false;
}

export function resolveSiteVisitPlanKeyFromPriceId(rawPriceId?: string | null): SiteVisitPaidPlanKey | null {
  const clean = String(rawPriceId || "").trim().toLowerCase();
  if (clean === "price_site_visit_solo" || clean === "site_visit_solo" || clean === "solo") return "solo";
  if (clean === "price_site_visit_pro" || clean === "site_visit_pro" || clean === "pro") return "pro";
  if (clean === "price_site_visit_team" || clean === "site_visit_team" || clean === "team") return "team";
  return null;
}
