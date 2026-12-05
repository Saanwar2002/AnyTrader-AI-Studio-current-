/**
 * SERVER-AUTHORITATIVE SITE VISIT TO INVOICE FOUNDATION ENGINE (Sprint 1)
 *
 * Strictly scoped to AnyTrader Tradespeople & Trade Businesses ONLY.
 * - Enforces 1-per-account atomic 28-day no-card trial (10-invoice cap, read-only on expiry)
 * - Enforces Platinum Enterprise included Solo (£0/mo) activation
 * - Enforces dynamic Gold (25% off) & Platinum (40% off Pro/Team) pricing from server catalog
 * - Enforces server-validated company invoice defaults & opt-in overage toggles
 * - Provides reusable quota & read-only lock assertions for Sprint 2+ Site Visit operations
 */

import crypto from "crypto";
import admin from "firebase-admin";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import { getDynamicFirestoreConfigs } from "./pricingCatalog.ts";
import {
  evaluateSiteVisitAccess,
  isSiteVisitEligibleAccount,
  normalizeSiteVisitCompanySettings,
  resolveAllSiteVisitPlanOffers,
  resolveSiteVisitAdminConfig,
  SITE_VISIT_PLAN_SPECS,
  type SiteVisitAccessEvaluation,
  type ResolvedSiteVisitPlanOffer,
  type SiteVisitAdminConfig,
  type SiteVisitCompanySettings,
} from "../lib/siteVisitEntitlements.ts";
import { evaluateVatEligibility } from "../lib/vatValidation.ts";

export interface SiteVisitEntitlementsResponse {
  eligible: boolean;
  access: SiteVisitAccessEvaluation;
  offers: ResolvedSiteVisitPlanOffer[];
  adminConfig: SiteVisitAdminConfig;
}

function createAuditId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
}

function getServerTimestamp(): any {
  try {
    return admin.firestore.FieldValue.serverTimestamp();
  } catch {
    return new Date().toISOString();
  }
}

export async function getSiteVisitEntitlementsCommand(options: {
  db: any;
  uid: string;
  nowMs?: number;
}): Promise<SiteVisitEntitlementsResponse> {
  const { db, uid, nowMs = Date.now() } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!uid) throw new ForbiddenError("Authentication required.");

  const [userSnap, configs] = await Promise.all([
    db.collection("users").doc(uid).get(),
    getDynamicFirestoreConfigs(db),
  ]);

  if (!userSnap.exists) {
    throw new NotFoundError("User profile not found.");
  }

  const userData = userSnap.data() || {};
  const adminConfig = resolveSiteVisitAdminConfig(configs.globalConfig);
  const access = evaluateSiteVisitAccess(userData, configs.globalConfig, nowMs);
  const offers = access.eligible
    ? resolveAllSiteVisitPlanOffers(userData, configs.globalConfig)
    : [];

  return {
    eligible: access.eligible,
    access,
    offers,
    adminConfig,
  };
}

/**
 * Atomically starts a trader/business's single 28-day no-card trial (10-invoice cap).
 */
export async function startSiteVisitTrialCommand(options: {
  db: any;
  uid: string;
  nowMs?: number;
}): Promise<{
  success: true;
  trialStartedAt: string;
  trialEndsAt: string;
  invoiceLimit: number;
  seatLimit: number;
  access: SiteVisitAccessEvaluation;
}> {
  const { db, uid, nowMs = Date.now() } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!uid) throw new ForbiddenError("Authentication required.");

  const configs = await getDynamicFirestoreConfigs(db);
  const adminCfg = resolveSiteVisitAdminConfig(configs.globalConfig);
  if (!adminCfg.enabled) {
    throw new ForbiddenError("Site Visit to Invoice is currently paused by platform administration.");
  }

  const userRef = db.collection("users").doc(uid);
  const auditRef = db.collection("audit_logs").doc(createAuditId("sv_trial"));

  const trialStartedIso = new Date(nowMs).toISOString();
  const trialEndsIso = new Date(nowMs + adminCfg.trialDays * 24 * 60 * 60 * 1000).toISOString();

  let updatedProfile: Record<string, any> = {};

  await db.runTransaction(async (tx: any) => {
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) {
      throw new NotFoundError("User profile not found.");
    }
    const current = userSnap.data() || {};

    if (!isSiteVisitEligibleAccount(current)) {
      throw new ForbiddenError(
        "Site Visit to Invoice is exclusively available to AnyTrader Tradespeople and Trade Business accounts."
      );
    }

    if (current.siteVisitTrialConsumedAt || current.siteVisitTrialStartedAt) {
      throw new ConflictError(
        "Your 28-day free trial has already been used on this account. Please select a Solo, Pro, or Team plan to continue."
      );
    }

    const existingAccess = evaluateSiteVisitAccess(current, configs.globalConfig, nowMs);
    if (existingAccess.isEntitled && !existingAccess.isTrial) {
      throw new ConflictError(
        "You already have an active Site Visit to Invoice plan on this account."
      );
    }
    if (existingAccess.canActivateIncludedSolo) {
      throw new ConflictError(
        "Site Visit Solo is already included at £0/mo with your Platinum Enterprise plan. Use included activation instead."
      );
    }

    const companySettings = normalizeSiteVisitCompanySettings(
      current.siteVisitCompanySettings,
      current
    );

    const patch: Record<string, any> = {
      hasSiteVisitAddon: true,
      siteVisitPlan: "trial",
      siteVisitStatus: "trialing",
      siteVisitTrialStartedAt: trialStartedIso,
      siteVisitTrialEndsAt: trialEndsIso,
      siteVisitTrialConsumedAt: trialStartedIso,
      siteVisitInvoiceLimit: adminCfg.trialInvoiceCap,
      siteVisitInvoicesCreatedThisPeriod: 0,
      siteVisitSeatLimit: adminCfg.trialSeatLimit,
      siteVisitOverageEnabled: false,
      siteVisitIncludedViaPlatinum: false,
      siteVisitCancelAtPeriodEnd: false,
      siteVisitCompanySettings: companySettings,
      updatedAt: getServerTimestamp(),
    };

    tx.update(userRef, patch);
    tx.set(auditRef, {
      action: "site_visit_trial_started",
      actorUid: uid,
      targetUid: uid,
      trialDays: adminCfg.trialDays,
      trialInvoiceCap: adminCfg.trialInvoiceCap,
      trialEndsAt: trialEndsIso,
      createdAt: getServerTimestamp(),
    });

    updatedProfile = { ...current, ...patch };
  });

  const access = evaluateSiteVisitAccess(updatedProfile, configs.globalConfig, nowMs);
  return {
    success: true,
    trialStartedAt: trialStartedIso,
    trialEndsAt: trialEndsIso,
    invoiceLimit: adminCfg.trialInvoiceCap,
    seatLimit: adminCfg.trialSeatLimit,
    access,
  };
}

/**
 * Atomically activates Site Visit Solo (£0/mo included) for active Platinum Enterprise traders.
 */
export async function activatePlatinumIncludedSoloCommand(options: {
  db: any;
  uid: string;
  nowMs?: number;
}): Promise<{
  success: true;
  plan: "solo";
  access: SiteVisitAccessEvaluation;
}> {
  const { db, uid, nowMs = Date.now() } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!uid) throw new ForbiddenError("Authentication required.");

  const configs = await getDynamicFirestoreConfigs(db);
  const adminCfg = resolveSiteVisitAdminConfig(configs.globalConfig);
  if (!adminCfg.enabled) {
    throw new ForbiddenError("Site Visit to Invoice is currently paused by platform administration.");
  }
  if (!adminCfg.platinumSoloIncluded) {
    throw new ForbiddenError("Platinum included Solo is not currently enabled.");
  }

  const userRef = db.collection("users").doc(uid);
  const auditRef = db.collection("audit_logs").doc(createAuditId("sv_plat_solo"));

  let updatedProfile: Record<string, any> = {};

  await db.runTransaction(async (tx: any) => {
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) {
      throw new NotFoundError("User profile not found.");
    }
    const current = userSnap.data() || {};

    if (!isSiteVisitEligibleAccount(current)) {
      throw new ForbiddenError(
        "Site Visit to Invoice is exclusively available to AnyTrader Tradespeople and Trade Business accounts."
      );
    }

    const currentAccess = evaluateSiteVisitAccess(current, configs.globalConfig, nowMs);
    if (currentAccess.traderTier !== "platinum" || !currentAccess.canActivateIncludedSolo) {
      if (currentAccess.activePlan === "solo" && currentAccess.isIncludedViaPlatinum) {
        updatedProfile = current;
        return;
      }
      if (currentAccess.activePlan === "pro" || currentAccess.activePlan === "team") {
        throw new ConflictError(
          `You already have an active Site Visit ${currentAccess.activePlan.toUpperCase()} subscription.`
        );
      }
      throw new ForbiddenError(
        "Included Site Visit Solo (£0/mo) requires an active Platinum Enterprise trader subscription."
      );
    }

    const companySettings = normalizeSiteVisitCompanySettings(
      current.siteVisitCompanySettings,
      current
    );

    const patch: Record<string, any> = {
      hasSiteVisitAddon: true,
      siteVisitPlan: "solo",
      siteVisitStatus: "active",
      siteVisitIncludedViaPlatinum: true,
      siteVisitAppliedDiscountPct: 100,
      siteVisitInvoiceLimit: SITE_VISIT_PLAN_SPECS.solo.monthlyInvoiceLimit,
      siteVisitSeatLimit: SITE_VISIT_PLAN_SPECS.solo.seatLimit,
      siteVisitInvoicesCreatedThisPeriod: Math.max(
        0,
        Math.floor(Number(current.siteVisitInvoicesCreatedThisPeriod || 0))
      ),
      siteVisitOverageEnabled: false,
      siteVisitCancelAtPeriodEnd: false,
      siteVisitSubscribedAt: current.siteVisitSubscribedAt || new Date(nowMs).toISOString(),
      siteVisitCompanySettings: companySettings,
      updatedAt: getServerTimestamp(),
    };

    tx.update(userRef, patch);
    tx.set(auditRef, {
      action: "site_visit_platinum_solo_activated",
      actorUid: uid,
      targetUid: uid,
      plan: "solo",
      createdAt: getServerTimestamp(),
    });

    updatedProfile = { ...current, ...patch };
  });

  const access = evaluateSiteVisitAccess(updatedProfile, configs.globalConfig, nowMs);
  return {
    success: true,
    plan: "solo",
    access,
  };
}

/**
 * Server-authoritative update for Site Visit company invoice defaults & opt-in overage toggle.
 */
export async function updateSiteVisitCompanySettingsCommand(options: {
  db: any;
  uid: string;
  payload: Record<string, any>;
  nowMs?: number;
}): Promise<{
  success: true;
  companySettings: SiteVisitCompanySettings;
  overageEnabled: boolean;
}> {
  const { db, uid, payload, nowMs = Date.now() } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!uid) throw new ForbiddenError("Authentication required.");

  const configs = await getDynamicFirestoreConfigs(db);
  const userRef = db.collection("users").doc(uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    throw new NotFoundError("User profile not found.");
  }

  const current = userSnap.data() || {};
  if (!isSiteVisitEligibleAccount(current)) {
    throw new ForbiddenError(
      "Site Visit settings are exclusively available to AnyTrader Tradespeople and Trade Business accounts."
    );
  }

  const existingSettings = normalizeSiteVisitCompanySettings(
    current.siteVisitCompanySettings,
    current
  );

  // Validate invoice prefix strictly
  let invoicePrefix = existingSettings.invoicePrefix;
  if (payload.invoicePrefix !== undefined) {
    const cleanPrefix = String(payload.invoicePrefix || "").trim().toUpperCase();
    if (!/^[A-Z0-9-]{2,12}$/.test(cleanPrefix)) {
      throw new BadRequestError("Invoice prefix must be 2–12 characters using only letters, digits, or hyphens.");
    }
    invoicePrefix = cleanPrefix;
  }

  // Validate payment terms (0–90 days)
  let paymentTermsDays = existingSettings.paymentTermsDays;
  if (payload.paymentTermsDays !== undefined) {
    const parsed = Number(payload.paymentTermsDays);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 90) {
      throw new BadRequestError("Payment terms must be between 0 and 90 days.");
    }
    paymentTermsDays = Math.floor(parsed);
  }

  // Validate invoice footer (<= 400 chars)
  let invoiceFooter = existingSettings.invoiceFooter;
  if (payload.invoiceFooter !== undefined) {
    const cleanFooter = String(payload.invoiceFooter || "").trim();
    if (cleanFooter.length > 400) {
      throw new BadRequestError("Invoice footer cannot exceed 400 characters.");
    }
    invoiceFooter = cleanFooter;
  }

  // Validate VAT scheme against verified HMRC VAT eligibility
  let defaultVatScheme = existingSettings.defaultVatScheme;
  if (payload.defaultVatScheme !== undefined) {
    const rawScheme = String(payload.defaultVatScheme || "").trim().toLowerCase();
    if (rawScheme !== "standard" && rawScheme !== "flat_rate" && rawScheme !== "exempt") {
      throw new BadRequestError("Unsupported VAT scheme. Use standard, flat_rate, or exempt.");
    }
    const vatCheck = evaluateVatEligibility(current);
    if ((rawScheme === "standard" || rawScheme === "flat_rate") && !vatCheck.eligible) {
      throw new ForbiddenError(
        "Standard or Flat Rate UK VAT can only be enabled once your HMRC VAT registration number is verified on your AnyTrader profile."
      );
    }
    defaultVatScheme = rawScheme;
  }

  // Validate opt-in overage billing (only permitted on paid Stripe subscriptions with a linked subscription ID)
  let overageEnabled = Boolean(current.siteVisitOverageEnabled);
  if (payload.siteVisitOverageEnabled !== undefined) {
    const wantOverage = Boolean(payload.siteVisitOverageEnabled);
    if (wantOverage) {
      const access = evaluateSiteVisitAccess(current, configs.globalConfig, nowMs);
      if (access.isTrial || !current.siteVisitSubscriptionId || !access.isEntitled) {
        throw new ForbiddenError(
          "Metered overage billing can only be enabled on an active paid Stripe subscription (Solo, Pro, or Team)."
        );
      }
    }
    overageEnabled = wantOverage;
  }

  const nextSettings: SiteVisitCompanySettings = {
    invoicePrefix,
    nextInvoiceNumber: existingSettings.nextInvoiceNumber, // Never modifiable downward by client
    paymentTermsDays,
    invoiceFooter,
    defaultVatScheme,
  };

  await userRef.update({
    siteVisitCompanySettings: nextSettings,
    siteVisitOverageEnabled: overageEnabled,
    updatedAt: getServerTimestamp(),
  });

  return {
    success: true,
    companySettings: nextSettings,
    overageEnabled,
  };
}

/**
 * Reusable server-authoritative quota & expiry check for Sprint 2+ billable operations
 * (creating new site visits, drafting/approving/sending Site Visit invoices).
 * Never affects existing free Manual TradeOS Invoices or Official Escrow Job Invoices.
 */
export async function assertSiteVisitWritePermitted(options: {
  db: any;
  businessId: string;
  nowMs?: number;
}): Promise<SiteVisitAccessEvaluation> {
  const { db, businessId, nowMs = Date.now() } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");

  const [bizSnap, configs] = await Promise.all([
    db.collection("users").doc(businessId).get(),
    getDynamicFirestoreConfigs(db),
  ]);

  if (!bizSnap.exists) {
    throw new NotFoundError("Business account not found.");
  }

  const access = evaluateSiteVisitAccess(bizSnap.data() || {}, configs.globalConfig, nowMs);
  if (!access.eligible) {
    throw new ForbiddenError(
      access.ineligibleReason || "Site Visit to Invoice is only available to AnyTrader Traders & Businesses."
    );
  }
  if (!access.canCreateVisitOrInvoice) {
    const err = new Error(
      access.lockReason === "trial_expired"
        ? "Your 28-day Site Visit free trial has ended. All past records remain downloadable in read-only mode—upgrade to Solo, Pro, or Team to create new visits or invoices."
        : access.lockReason === "trial_cap_reached"
        ? `You have reached the ${access.invoiceLimit}-invoice trial cap. Upgrade to Solo, Pro, or Team to continue issuing Site Visit invoices.`
        : access.lockReason === "period_cap_reached"
        ? `You have reached your monthly limit of ${access.invoiceLimit} Site Visit invoices. Upgrade your plan or enable metered overage in Billing.`
        : "Activate your 28-day free trial or subscribe to Site Visit to Invoice to create new site visits and invoices."
    ) as Error & { statusCode?: number; code?: string };
    err.statusCode = 402;
    err.code = access.lockReason || "SITE_VISIT_LOCKED";
    throw err;
  }

  return access;
}
