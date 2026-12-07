/**
 * SERVER-AUTHORITATIVE ANYTRADER MULTI-ROLE BOOKKEEPING ENGINE
 *
 * Phase 1 Live: Trades & Field Services (built on multi-role schema ready for Phases 2–4).
 * Zero changes to core payment/escrow/job infrastructure:
 * - Auto-synced platform income (read-through from paid `invoices`)
 * - Auto-synced AnyTrader platform expenses (read-through from `financial_ledger` commissions,
 *   completed `payment_intents` subscriptions/add-ons/boosts, and `platform_billing_charges` renewals)
 * - Manual off-platform income with rich notes + smart duplicate guard
 * - Manual & AI receipt-scanned expenses (`gemini-4-hydrogen`, editable draft only)
 * - HMRC Cumulative UK Tax-Year Mileage (45p -> 25p car/van; 24p motorcycle)
 * - Live TradeOS UK Tax Reserve sync & Monthly / Quarterly (MTD) / Tax-Year PDF + CSV packs
 */

import crypto from "crypto";
import admin from "firebase-admin";
import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import {
  BOOKKEEPING_EXPENSE_CATEGORIES,
  buildBookkeepingAccountantCsv,
  calculateHmrcMileageDeduction,
  computeBookkeepingPeriodSummary,
  evaluateBookkeepingAccess,
  getBookkeepingCategoryLabel,
  getCurrentUkTaxYearKey,
  getUkTaxYearBounds,
  isValidBookkeepingCategoryCode,
  mapLegacyConsultancyCategoryToHmrc,
  normalizeIsoDateOnly,
  parseBookkeepingTimestampMs,
  resolveBookkeepingAdminConfig,
  resolvePeriodBounds,
  resolveUkTaxYearKey,
  roundGbp,
  type BookkeepingAccessEvaluation,
  type BookkeepingEntry,
  type BookkeepingPeriodPreset,
  type BookkeepingPeriodSummary,
  type BookkeepingSuggestedExpense,
} from "../lib/bookkeepingCore.ts";
import {
  canSiteVisitRolePerform,
  type SiteVisitTeamRole,
} from "../lib/siteVisitEntitlements.ts";
import { evaluateVatEligibility } from "../lib/vatValidation.ts";

function extractDocData(snap: any): Record<string, any> {
  if (!snap) return {};
  return (typeof snap.data === "function" ? snap.data() : snap.data) || {};
}

function createEntryId(prefix = "bke"): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`;
}

function getServerTimestamp(): any {
  try {
    return admin.firestore.FieldValue.serverTimestamp();
  } catch {
    return new Date().toISOString();
  }
}

function toIsoStringSafe(raw: unknown): string {
  const ms = parseBookkeepingTimestampMs(raw);
  if (ms !== null) return new Date(ms).toISOString();
  return new Date().toISOString();
}

export interface BookkeepingActorContext {
  actorUid: string;
  ownerUid: string;
  teamRole: SiteVisitTeamRole;
  ownerData: Record<string, any>;
  globalConfig: Record<string, any>;
  access: BookkeepingAccessEvaluation;
  isVatRegistered: boolean;
  vatNumber: string | null;
  businessName: string;
}

/**
 * Resolves and authorizes the bookkeeping actor (business owner or active Site Visit team member).
 */
export async function resolveBookkeepingActorContext(options: {
  db: any;
  uid: string;
  requestedBusinessId?: string | null;
  mode: "status" | "read" | "write" | "export";
  nowMs?: number;
}): Promise<BookkeepingActorContext> {
  const { db, uid, mode } = options;
  const nowMs = options.nowMs ?? Date.now();
  const ownerUid = String(options.requestedBusinessId || uid).trim() || uid;

  let teamRole: SiteVisitTeamRole = "owner";
  if (ownerUid !== uid) {
    const memberSnap = await db
      .collection("site_visit_team_members")
      .doc(`${ownerUid}_${uid}`)
      .get();
    if (!memberSnap.exists) {
      throw new ForbiddenError("You are not a member of this business bookkeeping workspace.");
    }
    const memberData = extractDocData(memberSnap);
    if (String(memberData.status || "").toLowerCase() !== "active") {
      throw new ForbiddenError("Your team membership for this workspace is no longer active.");
    }
    teamRole = (String(memberData.role || "engineer").toLowerCase() as SiteVisitTeamRole);
  }

  const [ownerSnap, configSnap] = await Promise.all([
    db.collection("users").doc(ownerUid).get(),
    db.collection("platform_config").doc("global").get(),
  ]);

  if (!ownerSnap.exists) {
    throw new NotFoundError("Account profile not found.");
  }

  const ownerData = extractDocData(ownerSnap);
  const globalConfig = configSnap.exists ? extractDocData(configSnap) : {};
  const access = evaluateBookkeepingAccess(ownerData, globalConfig, nowMs);

  if (!access.eligible) {
    throw new ForbiddenError(
      access.ineligibleReason ||
        "AnyTrader Bookkeeping is exclusively available for AnyTrader business and trade profiles."
    );
  }

  if (mode !== "status") {
    if (!access.phaseLive) {
      throw new ForbiddenError(
        access.ineligibleReason ||
          "Bookkeeping for your business category is scheduled for an upcoming rollout phase."
      );
    }

    if (mode === "write") {
      if (teamRole === "accountant" || teamRole === "approver") {
        throw new ForbiddenError(
          "Your team role has read/export-only permissions for bookkeeping records."
        );
      }
      if (!access.canWrite) {
        if (access.lockReason === "trial_expired") {
          throw new ForbiddenError(
            `Your 1-month Bookkeeping trial has ended. Your past records remain available to view and export; subscribe for £${access.monthlyAddonPriceGbp.toFixed(2)}/mo or upgrade to ${access.topTierLabel} (included free) to continue logging.`
          );
        }
        if (access.lockReason === "trial_not_started") {
          throw new ForbiddenError(
            "Activate your included 1-month Bookkeeping trial or subscribe for £" + access.monthlyAddonPriceGbp.toFixed(2) + "/mo first to start logging entries."
          );
        }
        throw new ForbiddenError(
          `Subscribe to AnyTrader Bookkeeping (£${access.monthlyAddonPriceGbp.toFixed(2)}/mo) or upgrade to ${access.topTierLabel} (included free) to log bookkeeping entries.`
        );
      }
    }

    if (mode === "export") {
      if (teamRole !== "owner" && !canSiteVisitRolePerform(teamRole, "export_accounting")) {
        throw new ForbiddenError("Your team role is not permitted to export accountant packs.");
      }
      if (!access.canExport && !access.isEntitled) {
        throw new ForbiddenError(
          "Activate your included trial or upgrade your plan to export accountant packs."
        );
      }
    }
  }

  const vatCheck = evaluateVatEligibility(ownerData);
  const businessName = String(
    ownerData.businessName ||
      ownerData.companyName ||
      ownerData.name ||
      "AnyTrader Business"
  ).trim();

  return {
    actorUid: uid,
    ownerUid,
    teamRole,
    ownerData,
    globalConfig,
    access,
    isVatRegistered: vatCheck.eligible,
    vatNumber: vatCheck.vatNumber || null,
    businessName,
  };
}

/**
 * Atomically activates the 1-Month (30-Day) one-time Bookkeeping trial for Bottom/Middle paid tiers.
 */
export async function startBookkeepingTrialCommand(options: {
  db: any;
  uid: string;
  nowMs?: number;
}): Promise<{
  alreadyUnlimited?: boolean;
  access: BookkeepingAccessEvaluation;
}> {
  const { db, uid } = options;
  const nowMs = options.nowMs ?? Date.now();

  const userRef = db.collection("users").doc(uid);
  const configRef = db.collection("platform_config").doc("global");

  const result = await db.runTransaction(async (tx: any) => {
    const [userSnap, configSnap] = await Promise.all([
      tx.get(userRef),
      tx.get(configRef),
    ]);
    if (!userSnap.exists) {
      throw new NotFoundError("Account profile not found.");
    }
    const ownerData = extractDocData(userSnap);
    const globalConfig = configSnap.exists ? extractDocData(configSnap) : {};
    const adminCfg = resolveBookkeepingAdminConfig(globalConfig);
    const currentAccess = evaluateBookkeepingAccess(ownerData, globalConfig, nowMs);

    if (!currentAccess.eligible || !currentAccess.phaseLive) {
      throw new ForbiddenError(
        currentAccess.ineligibleReason ||
          "Bookkeeping is not currently available for this account type."
      );
    }

    if (currentAccess.isTopTierUnlimited) {
      return { alreadyUnlimited: true, access: currentAccess };
    }

    if (!currentAccess.isPaidMiddleOrBottomTier) {
      throw new ForbiddenError(
        `The 1-month Bookkeeping trial is included free with paid tiers. Upgrade to Silver, Gold, or ${currentAccess.topTierLabel} to unlock Bookkeeping.`
      );
    }

    if (currentAccess.trialConsumed) {
      throw new ConflictError(
        `Your 1-month Bookkeeping trial has already been used. Upgrade to ${currentAccess.topTierLabel} for unlimited access.`
      );
    }

    const startedIso = new Date(nowMs).toISOString();
    const endsIso = new Date(
      nowMs + adminCfg.trialDays * 24 * 60 * 60 * 1000
    ).toISOString();

    tx.update(userRef, {
      bookkeepingTrialStartedAt: startedIso,
      bookkeepingTrialEndsAt: endsIso,
      bookkeepingTrialConsumedAt: startedIso,
      updatedAt: getServerTimestamp(),
    });

    const nextAccess = evaluateBookkeepingAccess(
      {
        ...ownerData,
        bookkeepingTrialStartedAt: startedIso,
        bookkeepingTrialEndsAt: endsIso,
        bookkeepingTrialConsumedAt: startedIso,
      },
      globalConfig,
      nowMs
    );

    return { alreadyUnlimited: false, access: nextAccess };
  });

  return result;
}

// ---------------------------------------------------------------------------
// Read-Through Auto-Sync: Platform Income + AnyTrader Platform Expenses
// ---------------------------------------------------------------------------

const EXCLUDED_NON_PLATFORM_EXPENSE_INTENT_TYPES = new Set([
  "milestone_funding",
  "escrow_funding",
  "taxi_trip",
  "passenger_pending_charges",
  "fee_settlement",
  "site_visit_invoice_payment",
  "ride_payment",
  "direct_driver_qr",
]);

function classifyAnyTraderPlatformCharge(meta: Record<string, any>, rawType?: string): {
  source: "auto_platform_subscription" | "auto_platform_addon";
  categoryCode: string;
  label: string;
} {
  const type = String(rawType || meta.type || meta.subscriptionType || "")
    .trim()
    .toLowerCase();
  const priceId = String(meta.priceId || "").trim().toLowerCase();
  const tierName = String(meta.tierName || meta.tier || "").trim();

  if (
    type.includes("mediation") ||
    type.includes("dispute_stake") ||
    priceId.includes("dispute")
  ) {
    return {
      source: "auto_platform_addon",
      categoryCode: "legal_professional",
      label: "AnyTrader Dispute Mediation Stake",
    };
  }

  if (
    type === "boost" ||
    type === "instant_match" ||
    type === "exclusive_leads" ||
    meta.isExclusiveAddon === "true" ||
    type.includes("ad_") ||
    type.includes("campaign") ||
    priceId.includes("boost") ||
    priceId.includes("exclusive")
  ) {
    const niceName =
      type === "exclusive_leads" || meta.isExclusiveAddon === "true"
        ? "AnyTrader Exclusive Leads Add-On"
        : type === "instant_match"
        ? "AnyTrader Instant Match Boost"
        : type === "boost"
        ? "AnyTrader Job Boost"
        : tierName || "AnyTrader Marketing / Featured Placement";
    return {
      source: "auto_platform_addon",
      categoryCode: "platform_marketing",
      label: niceName,
    };
  }

  if (
    type.includes("site_visit") ||
    priceId.includes("site_visit")
  ) {
    return {
      source: "auto_platform_subscription",
      categoryCode: "software_subscriptions",
      label: tierName
        ? `AnyTrader ${tierName} Subscription`
        : "AnyTrader Site Visit Pro Subscription / Overage",
    };
  }

  if (type === "video_pro_subscription" || meta.isVideoPro === "true") {
    return {
      source: "auto_platform_subscription",
      categoryCode: "software_subscriptions",
      label: "AnyTrader Video Pro Verification Add-On",
    };
  }

  if (type === "appointments") {
    return {
      source: "auto_platform_subscription",
      categoryCode: "software_subscriptions",
      label: "AnyTrader Appointments & Booking Add-On",
    };
  }

  if (type.includes("bookkeeping") || priceId.includes("bookkeeping")) {
    return {
      source: "auto_platform_subscription",
      categoryCode: "software_subscriptions",
      label: "AnyTrader Bookkeeping Add-On",
    };
  }

  if (type === "gotham_saas" || priceId.includes("gotham")) {
    return {
      source: "auto_platform_subscription",
      categoryCode: "software_subscriptions",
      label: "AnyTrader Gotham B2B SaaS Subscription",
    };
  }

  if (type === "landlord" || priceId.includes("landlord")) {
    return {
      source: "auto_platform_subscription",
      categoryCode: "software_subscriptions",
      label: "AnyTrader Landlord Pro Subscription",
    };
  }

  return {
    source: "auto_platform_subscription",
    categoryCode: "software_subscriptions",
    label: tierName
      ? `AnyTrader ${tierName} Membership`
      : "AnyTrader Platform Subscription",
  };
}

/**
 * Loads all auto-synced platform income AND auto-synced AnyTrader platform expenses
 * (escrow commissions, subscriptions, recurring renewals, add-ons, boosts, ads)
 * strictly read-through from existing authoritative collections.
 */
export async function loadAutoSyncedPlatformEntries(options: {
  db: any;
  ownerUid: string;
  roleGroup: BookkeepingAccessEvaluation["roleGroup"];
  isVatRegistered: boolean;
  startDate: string;
  endDate: string;
  includeLegacyProjectExpenses?: boolean;
}): Promise<{ entries: BookkeepingEntry[]; legacyProjectExpenseCount: number }> {
  const {
    db,
    ownerUid,
    roleGroup,
    isVatRegistered,
    startDate,
    endDate,
    includeLegacyProjectExpenses = true,
  } = options;
  const results: BookkeepingEntry[] = [];
  let legacyProjectExpenseCount = 0;
  const inWindow = (dateIso: string) => dateIso >= startDate && dateIso <= endDate;

  const safeQuery = async (fn: () => Promise<any>): Promise<any[]> => {
    try {
      const snap = await fn();
      return (snap?.docs || []).map((d: any) => ({ id: d.id, ...extractDocData(d) }));
    } catch {
      return [];
    }
  };

  // Parallel read-through across authoritative AnyTrader collections (strictly read-only on legacy collections)
  const [
    invoicesByTrader,
    invoicesByBusiness,
    invoicesByConsultant,
    ledgerFinancial,
    ledgerLegacy,
    completedIntents,
    billingCharges,
    consultancyProjects,
    legacyProjectExpenses,
  ] = await Promise.all([
    safeQuery(() => db.collection("invoices").where("traderId", "==", ownerUid).get()),
    safeQuery(() => db.collection("invoices").where("businessId", "==", ownerUid).get()),
    roleGroup === "consultancy"
      ? safeQuery(() => db.collection("invoices").where("consultantId", "==", ownerUid).get())
      : Promise.resolve([]),
    safeQuery(() => db.collection("financial_ledger").where("payeeId", "==", ownerUid).get()),
    safeQuery(() => db.collection("ledger").where("payeeId", "==", ownerUid).get()),
    safeQuery(() => db.collection("payment_intents").where("userId", "==", ownerUid).get()),
    safeQuery(() => db.collection("platform_billing_charges").where("ownerUid", "==", ownerUid).get()),
    roleGroup === "consultancy"
      ? safeQuery(() => db.collection("projects").where("managerId", "==", ownerUid).get())
      : Promise.resolve([]),
    roleGroup === "consultancy"
      ? safeQuery(() => db.collection("expenses").where("consultantId", "==", ownerUid).get())
      : Promise.resolve([]),
  ]);

  const projectTitleById = new Map<string, string>();
  for (const p of consultancyProjects) {
    if (p?.id && p?.title) {
      projectTitleById.set(String(p.id), String(p.title).trim());
    }
  }

  // 1. AUTO-SYNCED PLATFORM INCOME (Trades & Consultancy)
  if (roleGroup === "trades" || roleGroup === "consultancy") {
    const invoiceMap = new Map<string, Record<string, any>>();
    for (const inv of [...invoicesByTrader, ...invoicesByBusiness, ...invoicesByConsultant]) {
      invoiceMap.set(inv.id, inv);
    }

    for (const inv of invoiceMap.values()) {
      const status = String(inv.status || "").trim().toLowerCase();
      const isPaid =
        status === "paid" || inv.paid === true || inv.isPaid === true;
      const isVoidOrRefunded =
        status === "void" ||
        status === "cancelled" ||
        status === "canceled" ||
        status === "refunded" ||
        Boolean(inv.voidedAt);
      if (!isPaid || isVoidOrRefunded) continue;

      const dateIso = normalizeIsoDateOnly(
        inv.paidAt || inv.updatedAt || inv.createdAt
      );
      if (!inWindow(dateIso)) continue;

      // Authoritative GROSS invoice total (so commission recorded separately never double-deducts!)
      const rawSubtotal = Number(inv.subtotal ?? inv.amountExVat ?? 0);
      const rawVat = Number(inv.vatAmount ?? 0);
      const rawTotal = Number(
        inv.total ?? inv.totalAmount ?? inv.amount ?? (rawSubtotal + rawVat)
      );
      const gross = Math.max(0, roundGbp(rawTotal));
      if (gross <= 0) continue;

      const vat = isVatRegistered
        ? Math.max(0, Math.min(gross, roundGbp(rawVat)))
        : 0;
      const net = roundGbp(gross - vat);
      const isSiteVisit = String(inv.source || "").toLowerCase() === "site_visit";
      const isJobEscrow =
        String(inv.id || "").startsWith("INV_") || Boolean(inv.jobId);
      const isConsultancyInvoice =
        !isSiteVisit &&
        !isJobEscrow &&
        (roleGroup === "consultancy" || Boolean(inv.consultantId) || Boolean(inv.projectId));

      const categoryCode = isSiteVisit
        ? "site_visit_income"
        : isJobEscrow
        ? "platform_job_income"
        : isConsultancyInvoice
        ? "consultancy_project_income"
        : "site_visit_income";

      const linkedProjectTitle = inv.projectId
        ? projectTitleById.get(String(inv.projectId)) || `Project ${String(inv.projectId).slice(0, 8)}`
        : null;
      const invRefLabel = inv.invoiceNumber || inv.id;
      results.push({
        id: `auto_inc_${inv.id}`,
        ownerUid,
        roleGroup,
        entryType: "income",
        source: isSiteVisit
          ? "auto_site_visit_invoice"
          : isConsultancyInvoice
          ? "auto_consultancy_invoice"
          : "auto_platform_invoice",
        isAutoSynced: true,
        isReadOnly: true,
        taxYear: resolveUkTaxYearKey(dateIso),
        entryDate: dateIso,
        counterpartyName: String(
          inv.clientName || inv.customerName || inv.homeownerName || "AnyTrader Client"
        ).trim(),
        description: String(
          inv.description ||
            inv.jobTitle ||
            inv.title ||
            (isSiteVisit
              ? `Site Visit Invoice ${invRefLabel}`
              : isConsultancyInvoice
              ? `Consultancy Invoice ${invRefLabel}`
              : `Platform Invoice ${invRefLabel}`)
        ).trim(),
        notes: `Auto-synced from paid ${
          isSiteVisit
            ? "Site Visit Pro"
            : isConsultancyInvoice
            ? "Consultancy"
            : "AnyTrader"
        } invoice (${invRefLabel}).`,
        categoryCode,
        categoryLabel: getBookkeepingCategoryLabel(categoryCode, "income"),
        grossAmountGbp: gross,
        vatAmountGbp: vat,
        netAmountGbp: net,
        paymentMethod: inv.paymentMethod || "stripe_platform",
        isAllowableForTax: true,
        accountingTreatment: "agency_operating",
        rechargeStatus: "na",
        linkType: inv.siteVisitId
          ? "site_visit"
          : inv.projectId
          ? "consultancy_project"
          : inv.jobId
          ? "platform_job"
          : "general",
        linkedJobId: inv.jobId || null,
        linkedSiteVisitId: inv.siteVisitId || null,
        linkedProjectId: inv.projectId || null,
        linkedPropertyId: inv.propertyId || null,
        linkedLabel: linkedProjectTitle || inv.jobTitle || invRefLabel,
        sourceRefId: inv.id,
        createdAt: toIsoStringSafe(inv.paidAt || inv.createdAt),
      });
    }
  }

  // 2. AUTO-SYNCED ANYTRADER ESCROW COMMISSIONS (Double-entry counterpart to Gross Income)
  const seenLedgerIds = new Set<string>();
  for (const led of [...ledgerFinancial, ...ledgerLegacy]) {
    const key = String(led.entryId || led.id || "");
    if (!key || seenLedgerIds.has(key)) continue;
    seenLedgerIds.add(key);

    const ledType = String(led.type || "").toUpperCase();
    const ledStatus = String(led.status || "").toLowerCase();
    if (
      (ledType !== "ESCROW_RELEASE" && ledType !== "PLATFORM_COMMISSION") ||
      ledStatus !== "completed"
    ) {
      continue;
    }

    const feePence = Number(led.platformFee || 0);
    if (!Number.isFinite(feePence) || feePence <= 0) continue;

    const dateIso = normalizeIsoDateOnly(led.createdAt || led.updatedAt);
    if (!inWindow(dateIso)) continue;

    const grossFeeGbp = roundGbp(feePence / 100);
    if (grossFeeGbp <= 0) continue;

    const ratePct =
      typeof led.appliedCommissionRate === "number" && led.appliedCommissionRate > 0
        ? ` (${roundGbp(led.appliedCommissionRate * 100)}%)`
        : "";
    results.push({
      id: `auto_comm_${key}`,
      ownerUid,
      roleGroup,
      entryType: "expense",
      source: "auto_platform_commission",
      isAutoSynced: true,
      isReadOnly: true,
      taxYear: resolveUkTaxYearKey(dateIso),
      entryDate: dateIso,
      counterpartyName: "AnyTrader Platform",
      description: `AnyTrader Escrow Commission${ratePct}${led.jobId ? ` — Job ${led.jobId}` : ""}`,
      notes: "Auto-synced AnyTrader platform commission deducted on escrow payout.",
      categoryCode: "platform_marketing",
      categoryLabel: getBookkeepingCategoryLabel("platform_marketing", "expense"),
      grossAmountGbp: grossFeeGbp,
      vatAmountGbp: 0,
      netAmountGbp: grossFeeGbp,
      paymentMethod: "stripe_platform",
      isAllowableForTax: true,
      accountingTreatment: "agency_operating",
      rechargeStatus: "na",
      linkType: led.jobId ? "platform_job" : "general",
      linkedJobId: led.jobId || null,
      linkedSiteVisitId: null,
      linkedPropertyId: null,
      linkedLabel: led.jobId ? `Job ${led.jobId}` : "AnyTrader Platform Fee",
      sourceRefId: key,
      createdAt: toIsoStringSafe(led.createdAt),
    });
  }

  // 3. AUTO-SYNCED ANYTRADER SUBSCRIPTIONS, RENEWALS, ADD-ONS, BOOSTS & STAKES
  const seenStripeRefs = new Set<string>();

  // 3a. Authoritative Billing Charges Log (recurring renewals + overages)
  for (const ch of billingCharges) {
    const status = String(ch.status || "").toLowerCase();
    if (status !== "paid" || ch.refunded === true) continue;

    const dateIso = normalizeIsoDateOnly(ch.paidAt || ch.createdAt);
    if (!inWindow(dateIso)) continue;

    const amountGbp =
      typeof ch.amountGbp === "number"
        ? roundGbp(ch.amountGbp)
        : roundGbp(Number(ch.amountPence || 0) / 100);
    if (amountGbp <= 0) continue;

    if (ch.stripeInvoiceId) seenStripeRefs.add(`inv:${ch.stripeInvoiceId}`);
    if (ch.stripeSessionId) seenStripeRefs.add(`sess:${ch.stripeSessionId}`);

    const classified = classifyAnyTraderPlatformCharge(
      ch.metadata || ch,
      ch.chargeType || ch.type
    );
    const vat = isVatRegistered
      ? Math.max(0, Math.min(amountGbp, roundGbp(Number(ch.vatAmountGbp || 0))))
      : 0;

    results.push({
      id: `auto_bill_${ch.id}`,
      ownerUid,
      roleGroup,
      entryType: "expense",
      source: classified.source,
      isAutoSynced: true,
      isReadOnly: true,
      taxYear: resolveUkTaxYearKey(dateIso),
      entryDate: dateIso,
      counterpartyName: "AnyTrader Platform",
      description: String(ch.description || classified.label).trim(),
      notes: "Auto-synced AnyTrader billing charge / renewal.",
      categoryCode: ch.categoryCode || classified.categoryCode,
      categoryLabel: getBookkeepingCategoryLabel(
        ch.categoryCode || classified.categoryCode,
        "expense"
      ),
      grossAmountGbp: amountGbp,
      vatAmountGbp: vat,
      netAmountGbp: roundGbp(amountGbp - vat),
      paymentMethod: "stripe_platform",
      isAllowableForTax: true,
      accountingTreatment: "agency_operating",
      rechargeStatus: "na",
      linkType: ch.jobId ? "platform_job" : "general",
      linkedJobId: ch.jobId || null,
      linkedSiteVisitId: null,
      linkedPropertyId: null,
      linkedLabel: "AnyTrader Billing",
      sourceRefId: ch.stripeInvoiceId || ch.stripeSessionId || ch.id,
      createdAt: toIsoStringSafe(ch.paidAt || ch.createdAt),
    });
  }

  // 3b. Authoritative Completed Checkout Payment Intents (initial subscriptions, add-ons, boosts)
  for (const intent of completedIntents) {
    const status = String(intent.status || "").toLowerCase();
    if (status !== "completed" && status !== "paid" && status !== "succeeded") {
      continue;
    }
    if (intent.refunded === true) continue;

    const meta = intent.metadata || {};
    const rawType = String(meta.type || intent.type || "").trim().toLowerCase();
    if (EXCLUDED_NON_PLATFORM_EXPENSE_INTENT_TYPES.has(rawType)) continue;

    const sessId = String(intent.stripeSessionId || intent.sessionId || "").trim();
    const invId = String(intent.stripeInvoiceId || "").trim();
    if ((sessId && seenStripeRefs.has(`sess:${sessId}`)) || (invId && seenStripeRefs.has(`inv:${invId}`))) {
      continue;
    }

    const dateIso = normalizeIsoDateOnly(
      intent.completedAt || intent.updatedAt || intent.createdAt
    );
    if (!inWindow(dateIso)) continue;

    // Authoritative amount in pence or GBP
    const rawAmountPence = Number(
      intent.amountPence ?? intent.amountTotal ?? intent.unitAmount ?? 0
    );
    const rawAmountGbp = Number(intent.amountGbp ?? intent.amount ?? 0);
    const gross =
      rawAmountPence > 0
        ? roundGbp(rawAmountPence / 100)
        : rawAmountGbp > 0
        ? roundGbp(rawAmountGbp)
        : 0;
    if (gross <= 0) continue;

    if (sessId) seenStripeRefs.add(`sess:${sessId}`);
    if (invId) seenStripeRefs.add(`inv:${invId}`);

    const classified = classifyAnyTraderPlatformCharge(meta, rawType);
    results.push({
      id: `auto_pi_${intent.id}`,
      ownerUid,
      roleGroup,
      entryType: "expense",
      source: classified.source,
      isAutoSynced: true,
      isReadOnly: true,
      taxYear: resolveUkTaxYearKey(dateIso),
      entryDate: dateIso,
      counterpartyName: "AnyTrader Platform",
      description: String(intent.description || classified.label).trim(),
      notes: `Auto-synced AnyTrader checkout payment (${rawType || "subscription"}).`,
      categoryCode: classified.categoryCode,
      categoryLabel: getBookkeepingCategoryLabel(classified.categoryCode, "expense"),
      grossAmountGbp: gross,
      vatAmountGbp: 0,
      netAmountGbp: gross,
      paymentMethod: "stripe_platform",
      isAllowableForTax: true,
      accountingTreatment: "agency_operating",
      rechargeStatus: "na",
      linkType: meta.jobId ? "platform_job" : "general",
      linkedJobId: meta.jobId || null,
      linkedSiteVisitId: null,
      linkedPropertyId: null,
      linkedLabel: meta.jobId ? `Job ${meta.jobId}` : "AnyTrader Platform",
      sourceRefId: sessId || intent.id,
      createdAt: toIsoStringSafe(intent.completedAt || intent.createdAt),
    });
  }

  // 4. OPTIONAL READ-ONLY BRIDGE FOR LEGACY CONSULTANCY PROJECT EXPENSES (`expenses` collection untouched)
  if (roleGroup === "consultancy" && legacyProjectExpenses.length > 0) {
    for (const exp of legacyProjectExpenses) {
      const status = String(exp.status || "").trim().toLowerCase();
      if (status === "cancelled" || status === "canceled" || status === "void" || status === "deleted") {
        continue;
      }
      const gross = Math.max(0, roundGbp(Number(exp.amount ?? 0)));
      if (gross <= 0) continue;

      const dateIso = normalizeIsoDateOnly(exp.date || exp.createdAt);
      if (!inWindow(dateIso)) continue;

      legacyProjectExpenseCount += 1;
      if (!includeLegacyProjectExpenses) continue;

      const rawCat = String(exp.category || "Project Expense").trim();
      const mappedCategoryCode = mapLegacyConsultancyCategoryToHmrc(rawCat);
      const linkedProjectTitle = exp.projectId
        ? projectTitleById.get(String(exp.projectId)) || `Project ${String(exp.projectId).slice(0, 8)}`
        : "Consultancy Project";

      results.push({
        id: `auto_legacy_exp_${exp.id}`,
        ownerUid,
        roleGroup,
        entryType: "expense",
        source: "auto_consultancy_project_expense",
        isAutoSynced: true,
        isReadOnly: true,
        taxYear: resolveUkTaxYearKey(dateIso),
        entryDate: dateIso,
        counterpartyName: String(exp.supplier || exp.vendor || linkedProjectTitle).trim(),
        description: String(exp.description || `${rawCat} (${linkedProjectTitle})`).trim(),
        notes: "Read-only bridge from Consultancy Projects expense log. Manage or edit inside Consultancy Projects.",
        categoryCode: mappedCategoryCode,
        categoryLabel: getBookkeepingCategoryLabel(mappedCategoryCode, "expense"),
        grossAmountGbp: gross,
        vatAmountGbp: 0,
        netAmountGbp: gross,
        paymentMethod: "other",
        isAllowableForTax: true,
        accountingTreatment: "agency_operating",
        rechargeStatus: "na",
        linkType: exp.projectId ? "consultancy_project" : "general",
        linkedJobId: null,
        linkedSiteVisitId: null,
        linkedProjectId: exp.projectId || null,
        linkedPropertyId: null,
        linkedLabel: linkedProjectTitle,
        sourceRefId: exp.id,
        createdAt: toIsoStringSafe(exp.date || exp.createdAt),
      });
    }
  }

  return { entries: results, legacyProjectExpenseCount };
}

/**
 * Strictly read-only loader for Phases 3–4 (Landlords & Property Businesses):
 * Surfaces completed/paid AnyTrader contractor jobs as 1-tap Suggested Maintenance Expenses
 * that have NOT already been logged into `bookkeeping_entries`.
 */
export async function loadSuggestedMaintenanceExpenses(options: {
  db: any;
  ownerUid: string;
  roleGroup: BookkeepingAccessEvaluation["roleGroup"];
  startDate: string;
  endDate: string;
  existingEntries: readonly BookkeepingEntry[];
  propertyIdFilter?: string | null;
}): Promise<BookkeepingSuggestedExpense[]> {
  const {
    db,
    ownerUid,
    roleGroup,
    startDate,
    endDate,
    existingEntries,
    propertyIdFilter,
  } = options;
  if (roleGroup !== "landlord" && roleGroup !== "agency_property") {
    return [];
  }

  const safeQuery = async (fn: () => Promise<any>): Promise<any[]> => {
    try {
      const snap = await fn();
      return (snap?.docs || []).map((d: any) => ({ id: d.id, ...extractDocData(d) }));
    } catch {
      return [];
    }
  };

  const [ownedJobs, ownedProperties] = await Promise.all([
    safeQuery(() => db.collection("jobs").where("homeownerId", "==", ownerUid).get()),
    safeQuery(() => db.collection("properties").where("ownerId", "==", ownerUid).get()),
  ]);

  const propertyLabelById = new Map<string, string>();
  for (const prop of ownedProperties) {
    const label = String(
      prop.nickname ||
        prop.name ||
        prop.address?.line1 ||
        (typeof prop.address === "string" ? prop.address : "") ||
        ""
    ).trim();
    if (prop.id && label) {
      propertyLabelById.set(String(prop.id), label);
    }
  }

  const loggedJobIds = new Set<string>();
  for (const e of existingEntries) {
    if (e.linkedJobId) loggedJobIds.add(String(e.linkedJobId));
    if (e.sourceRefId && String(e.sourceRefId).startsWith("suggested_job_")) {
      loggedJobIds.add(String(e.sourceRefId).replace(/^suggested_job_/, ""));
    }
  }

  const suggestions: BookkeepingSuggestedExpense[] = [];

  for (const job of ownedJobs) {
    const jobId = String(job.id || "").trim();
    if (!jobId || loggedJobIds.has(jobId)) continue;

    const status = String(job.status || "").trim().toLowerCase();
    const paymentStatus = String(job.paymentStatus || "").trim().toLowerCase();
    const isCompletedOrPaid =
      status === "completed" ||
      status === "paid" ||
      paymentStatus === "paid" ||
      paymentStatus === "released";
    const isCancelledOrRefunded =
      status === "cancelled" ||
      status === "canceled" ||
      paymentStatus === "refunded";
    if (!isCompletedOrPaid || isCancelledOrRefunded) continue;

    const entryDate = normalizeIsoDateOnly(
      job.completedAt || job.paidAt || job.updatedAt || job.createdAt
    );
    if (entryDate < startDate || entryDate > endDate) continue;

    const linkedPropertyId =
      String(job.propertyId || job.propertyPassportId || job.linkedPropertyId || "").trim() || null;

    if (propertyIdFilter && linkedPropertyId !== propertyIdFilter) {
      continue;
    }

    const rawAmount = Number(
      job.finalPrice ??
        job.finalAmount ??
        job.acceptedQuoteAmount ??
        job.acceptedPrice ??
        job.agreedAmount ??
        job.metadata?.agreedAmount ??
        job.price ??
        job.budget ??
        0
    );
    const grossAmountGbp = Math.max(0, roundGbp(rawAmount));
    if (grossAmountGbp <= 0) continue;

    const titleText = String(job.title || job.subCategory || job.category || "Property Maintenance Job").trim();
    const lowerTitle = `${titleText} ${String(job.subCategory || "")} ${String(job.category || "")}`.toLowerCase();
    const isCompliance = /(cp12|gas safety|eicr|epc|electrical safety|certificate|inspection|licen[cs]e)/.test(
      lowerTitle
    );
    const suggestedCategoryCode = isCompliance ? "property_compliance_certs" : "property_repairs";

    const linkedPropertyLabel =
      (linkedPropertyId ? propertyLabelById.get(linkedPropertyId) : null) ||
      String(job.metadata?.propertyName || job.propertyName || "").trim() ||
      (linkedPropertyId ? `Property ${linkedPropertyId.slice(0, 8)}` : "Portfolio General");

    suggestions.push({
      suggestionId: `suggested_job_${jobId}`,
      jobId,
      entryDate,
      contractorName: String(
        job.acceptedTraderName ||
          job.traderName ||
          job.assignedTraderName ||
          "AnyTrader Contractor"
      ).trim(),
      description: titleText,
      suggestedCategoryCode,
      suggestedCategoryLabel: getBookkeepingCategoryLabel(suggestedCategoryCode, "expense"),
      grossAmountGbp,
      linkedPropertyId,
      linkedPropertyLabel,
      jobStatus: status || "completed",
    });
  }

  return suggestions.sort((a, b) => b.entryDate.localeCompare(a.entryDate));
}

/**
 * Non-blocking helper called from Stripe `invoice.payment_succeeded` webhook
 * to record recurring subscription renewals & metered overages into `platform_billing_charges`
 * without ever interfering with core webhook execution.
 */
export async function recordPlatformBillingChargeForBookkeeping(options: {
  db: any;
  ownerUid: string;
  stripeInvoiceId: string;
  stripeSubscriptionId?: string | null;
  amountPence: number;
  vatPence?: number;
  chargeType: string;
  description: string;
  paidAtIso?: string;
}): Promise<void> {
  try {
    const { db, ownerUid, stripeInvoiceId, amountPence } = options;
    if (!db || !ownerUid || !stripeInvoiceId || !Number.isFinite(amountPence) || amountPence <= 0) {
      return;
    }
    const docId = `stripe_inv_${stripeInvoiceId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const classified = classifyAnyTraderPlatformCharge({}, options.chargeType);
    const amountGbp = roundGbp(amountPence / 100);
    const vatAmountGbp = roundGbp(Math.max(0, Number(options.vatPence || 0)) / 100);

    await db
      .collection("platform_billing_charges")
      .doc(docId)
      .set(
        {
          id: docId,
          ownerUid,
          stripeInvoiceId,
          stripeSubscriptionId: options.stripeSubscriptionId || null,
          chargeType: options.chargeType,
          categoryCode: classified.categoryCode,
          description: options.description || classified.label,
          amountPence: Math.round(amountPence),
          amountGbp,
          vatAmountGbp,
          currency: "gbp",
          status: "paid",
          refunded: false,
          paidAt: options.paidAtIso || new Date().toISOString(),
          createdAt: getServerTimestamp(),
        },
        { merge: true }
      );
  } catch (err) {
    console.warn("[Bookkeeping] Non-fatal billing renewal log failure:", err);
  }
}

// ---------------------------------------------------------------------------
// Manual Entry CRUD (Income w/ Notes, Expenses, HMRC Mileage)
// ---------------------------------------------------------------------------

const BOOKKEEPING_ENTRY_CORE_SHAPE = {
  entryType: z.enum(["income", "expense", "mileage"]),
  entryDate: z.string().trim().min(8).max(30),
  counterpartyName: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(300),
  notes: z.string().trim().max(1000),
  categoryCode: z.string().trim().min(1).max(60),
  grossAmountGbp: z.number().min(0).max(10_000_000),
  vatAmountGbp: z.number().min(0).max(2_000_000),
  paymentMethod: z.enum([
    "bank_transfer",
    "card",
    "cash",
    "trade_account",
    "stripe_platform",
    "other",
  ]),
  isAllowableForTax: z.boolean(),
  accountingTreatment: z.enum(["agency_operating", "client_disbursement"]),
  rechargeStatus: z.enum(["na", "pending", "settled"]),
  linkType: z.enum(["general", "platform_job", "site_visit", "consultancy_project", "property"]),
  linkedJobId: z.string().trim().max(120).nullable(),
  linkedSiteVisitId: z.string().trim().max(120).nullable(),
  linkedProjectId: z.string().trim().max(120).nullable(),
  linkedPropertyId: z.string().trim().max(120).nullable(),
  linkedLabel: z.string().trim().max(180).nullable(),
  sourceRefId: z.string().trim().max(140).nullable(),
  // Mileage inputs
  vehicleType: z.enum(["car_van", "motorcycle"]),
  originLabel: z.string().trim().max(140),
  destinationLabel: z.string().trim().max(140),
  isRoundTrip: z.boolean(),
  singleWayMiles: z.number().positive().max(2000),
  // Receipt / Remittance evidence
  receiptStoragePath: z.string().trim().max(500).nullable(),
  receiptMimeType: z.string().trim().max(100).nullable(),
  receiptOriginalName: z.string().trim().max(200).nullable(),
  aiExtractionUsed: z.boolean(),
  aiConfidence: z.enum(["high", "medium", "low"]).nullable(),
};

const CREATE_BOOKKEEPING_ENTRY_SCHEMA = z
  .object({
    entryType: BOOKKEEPING_ENTRY_CORE_SHAPE.entryType,
    entryDate: BOOKKEEPING_ENTRY_CORE_SHAPE.entryDate,
    counterpartyName: BOOKKEEPING_ENTRY_CORE_SHAPE.counterpartyName.optional(),
    description: BOOKKEEPING_ENTRY_CORE_SHAPE.description.optional(),
    notes: BOOKKEEPING_ENTRY_CORE_SHAPE.notes.optional().default(""),
    categoryCode: BOOKKEEPING_ENTRY_CORE_SHAPE.categoryCode.optional(),
    grossAmountGbp: BOOKKEEPING_ENTRY_CORE_SHAPE.grossAmountGbp.optional(),
    vatAmountGbp: BOOKKEEPING_ENTRY_CORE_SHAPE.vatAmountGbp.optional().default(0),
    paymentMethod: BOOKKEEPING_ENTRY_CORE_SHAPE.paymentMethod
      .optional()
      .default("bank_transfer"),
    isAllowableForTax: BOOKKEEPING_ENTRY_CORE_SHAPE.isAllowableForTax.optional().default(true),
    accountingTreatment: BOOKKEEPING_ENTRY_CORE_SHAPE.accountingTreatment
      .optional()
      .default("agency_operating"),
    rechargeStatus: BOOKKEEPING_ENTRY_CORE_SHAPE.rechargeStatus.optional().default("na"),
    linkType: BOOKKEEPING_ENTRY_CORE_SHAPE.linkType.optional().default("general"),
    linkedJobId: BOOKKEEPING_ENTRY_CORE_SHAPE.linkedJobId.optional(),
    linkedSiteVisitId: BOOKKEEPING_ENTRY_CORE_SHAPE.linkedSiteVisitId.optional(),
    linkedProjectId: BOOKKEEPING_ENTRY_CORE_SHAPE.linkedProjectId.optional(),
    linkedPropertyId: BOOKKEEPING_ENTRY_CORE_SHAPE.linkedPropertyId.optional(),
    linkedLabel: BOOKKEEPING_ENTRY_CORE_SHAPE.linkedLabel.optional(),
    sourceRefId: BOOKKEEPING_ENTRY_CORE_SHAPE.sourceRefId.optional(),
    // Mileage inputs
    vehicleType: BOOKKEEPING_ENTRY_CORE_SHAPE.vehicleType.optional(),
    originLabel: BOOKKEEPING_ENTRY_CORE_SHAPE.originLabel.optional(),
    destinationLabel: BOOKKEEPING_ENTRY_CORE_SHAPE.destinationLabel.optional(),
    isRoundTrip: BOOKKEEPING_ENTRY_CORE_SHAPE.isRoundTrip.optional().default(false),
    singleWayMiles: BOOKKEEPING_ENTRY_CORE_SHAPE.singleWayMiles.optional(),
    // Receipt / Remittance evidence
    receiptStoragePath: BOOKKEEPING_ENTRY_CORE_SHAPE.receiptStoragePath.optional(),
    receiptMimeType: BOOKKEEPING_ENTRY_CORE_SHAPE.receiptMimeType.optional(),
    receiptOriginalName: BOOKKEEPING_ENTRY_CORE_SHAPE.receiptOriginalName.optional(),
    aiExtractionUsed: BOOKKEEPING_ENTRY_CORE_SHAPE.aiExtractionUsed.optional().default(false),
    aiConfidence: BOOKKEEPING_ENTRY_CORE_SHAPE.aiConfidence.optional(),
  })
  .strict();

const UPDATE_BOOKKEEPING_ENTRY_SCHEMA = z
  .object(BOOKKEEPING_ENTRY_CORE_SHAPE)
  .partial()
  .strict();

function validateTenantReceiptPath(ownerUid: string, rawPath?: string | null): string | null {
  if (!rawPath) return null;
  const clean = String(rawPath).trim();
  if (!clean) return null;
  if (clean.includes("..") || !clean.startsWith(`bookkeeping/${ownerUid}/`)) {
    throw new BadRequestError("Receipt attachment path must belong to your private bookkeeping storage folder.");
  }
  return clean;
}

async function computeCumulativeTaxYearCarVanMiles(
  db: any,
  ownerUid: string,
  taxYear: string,
  excludeEntryId?: string
): Promise<number> {
  const snap = await db
    .collection("bookkeeping_entries")
    .where("ownerUid", "==", ownerUid)
    .get();
  let total = 0;
  for (const docSnap of snap.docs || []) {
    if (excludeEntryId && docSnap.id === excludeEntryId) continue;
    const d = extractDocData(docSnap);
    if (d.deletedAt) continue;
    if (d.entryType !== "mileage") continue;
    if (d.taxYear !== taxYear) continue;
    if ((d.vehicleType || "car_van") !== "car_van") continue;
    total += Math.max(0, Number(d.miles || 0));
  }
  return roundGbp(total);
}

export async function createBookkeepingEntryCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  rawBody: unknown;
}): Promise<{ entry: BookkeepingEntry }> {
  const ctx = await resolveBookkeepingActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    mode: "write",
  });

  const parsed = CREATE_BOOKKEEPING_ENTRY_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const entryDate = normalizeIsoDateOnly(input.entryDate);
  const taxYear = resolveUkTaxYearKey(entryDate);
  const receiptStoragePath = validateTenantReceiptPath(
    ctx.ownerUid,
    input.receiptStoragePath
  );

  const id = createEntryId(
    input.entryType === "income"
      ? "bki"
      : input.entryType === "mileage"
      ? "bkm"
      : "bke"
  );
  const nowIso = new Date().toISOString();

  let entry: BookkeepingEntry;

  if (input.entryType === "mileage") {
    if (!input.singleWayMiles || input.singleWayMiles <= 0) {
      throw new BadRequestError("Enter a valid business trip distance in miles.");
    }
    const vehicleType = input.vehicleType || "car_van";
    const originLabel = String(input.originLabel || "").trim();
    const destinationLabel = String(input.destinationLabel || "").trim();
    if (!originLabel || !destinationLabel) {
      throw new BadRequestError("Enter both starting point and destination for HMRC mileage logs.");
    }
    const cumulativeBefore =
      vehicleType === "car_van"
        ? await computeCumulativeTaxYearCarVanMiles(options.db, ctx.ownerUid, taxYear)
        : 0;
    const calc = calculateHmrcMileageDeduction({
      vehicleType,
      singleWayMiles: input.singleWayMiles,
      isRoundTrip: input.isRoundTrip,
      cumulativeTaxYearMilesBefore: cumulativeBefore,
    });

    entry = {
      id,
      ownerUid: ctx.ownerUid,
      createdByUid: ctx.actorUid,
      roleGroup: ctx.access.roleGroup,
      entryType: "mileage",
      source: "manual",
      isAutoSynced: false,
      isReadOnly: false,
      taxYear,
      entryDate,
      counterpartyName: `${originLabel} → ${destinationLabel}`,
      description:
        input.description ||
        `Business trip: ${originLabel} to ${destinationLabel}${input.isRoundTrip ? " (Round Trip)" : ""}`,
      notes: input.notes || "",
      categoryCode: "hmrc_mileage",
      categoryLabel: getBookkeepingCategoryLabel("hmrc_mileage", "expense"),
      grossAmountGbp: calc.deductionGbp,
      vatAmountGbp: 0,
      netAmountGbp: calc.deductionGbp,
      paymentMethod: "other",
      isAllowableForTax: true,
      accountingTreatment: "agency_operating",
      rechargeStatus: "na",
      linkType: input.linkType,
      linkedJobId: input.linkedJobId || null,
      linkedSiteVisitId: input.linkedSiteVisitId || null,
      linkedProjectId: input.linkedProjectId || null,
      linkedPropertyId: input.linkedPropertyId || null,
      linkedLabel: input.linkedLabel || null,
      vehicleType,
      originLabel,
      destinationLabel,
      isRoundTrip: Boolean(input.isRoundTrip),
      singleWayMiles: roundGbp(input.singleWayMiles),
      miles: calc.effectiveMiles,
      cumulativeTaxYearMilesBefore: calc.cumulativeMilesBefore,
      appliedRateSummary: calc.appliedRateSummary,
      receiptStoragePath: null,
      receiptMimeType: null,
      receiptOriginalName: null,
      receiptUploadedAt: null,
      aiExtractionUsed: false,
      aiConfidence: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } else {
    const gross = roundGbp(Number(input.grossAmountGbp ?? 0));
    if (gross <= 0) {
      throw new BadRequestError("Amount must be greater than £0.00.");
    }
    const defaultCategoryCode =
      input.entryType === "income"
        ? ctx.access.roleGroup === "agency_property"
          ? "agency_commission_fee"
          : ctx.access.roleGroup === "landlord"
          ? "rental_income"
          : ctx.access.roleGroup === "consultancy"
          ? "consultancy_session_fee"
          : "private_job_cash_bank"
        : ctx.access.roleGroup === "agency_property" || ctx.access.roleGroup === "landlord"
        ? "property_repairs"
        : ctx.access.roleGroup === "consultancy"
        ? "client_software_licenses"
        : "materials_stock";
    const categoryCode = String(input.categoryCode || defaultCategoryCode)
      .trim()
      .toLowerCase();
    if (!isValidBookkeepingCategoryCode(categoryCode, input.entryType)) {
      throw new BadRequestError(`Unsupported bookkeeping category "${categoryCode}".`);
    }

    const counterpartyName = String(input.counterpartyName || "").trim();
    if (!counterpartyName) {
      throw new BadRequestError(
        input.entryType === "income"
          ? "Enter who paid you (client, customer, or income source)."
          : "Enter the supplier or merchant name."
      );
    }

    const vatAmountGbp = ctx.isVatRegistered
      ? Math.max(0, Math.min(gross, roundGbp(Number(input.vatAmountGbp || 0))))
      : 0;
    const netAmountGbp = roundGbp(gross - vatAmountGbp);

    const accountingTreatment =
      input.entryType === "expense" ? input.accountingTreatment : "agency_operating";
    const rechargeStatus =
      accountingTreatment === "client_disbursement"
        ? input.rechargeStatus === "settled"
          ? "settled"
          : "pending"
        : "na";

    entry = {
      id,
      ownerUid: ctx.ownerUid,
      createdByUid: ctx.actorUid,
      roleGroup: ctx.access.roleGroup,
      entryType: input.entryType,
      source: "manual",
      isAutoSynced: false,
      isReadOnly: false,
      taxYear,
      entryDate,
      counterpartyName,
      description:
        String(input.description || "").trim() ||
        getBookkeepingCategoryLabel(categoryCode, input.entryType),
      notes: String(input.notes || "").trim(),
      categoryCode,
      categoryLabel: getBookkeepingCategoryLabel(categoryCode, input.entryType),
      grossAmountGbp: gross,
      vatAmountGbp,
      netAmountGbp,
      paymentMethod: input.paymentMethod,
      isAllowableForTax: input.entryType === "income" ? true : Boolean(input.isAllowableForTax),
      accountingTreatment,
      rechargeStatus,
      linkType: input.linkType,
      linkedJobId: input.linkedJobId || null,
      linkedSiteVisitId: input.linkedSiteVisitId || null,
      linkedProjectId: input.linkedProjectId || null,
      linkedPropertyId: input.linkedPropertyId || null,
      linkedLabel: input.linkedLabel || null,
      sourceRefId: input.sourceRefId || null,
      receiptStoragePath,
      receiptMimeType: receiptStoragePath ? input.receiptMimeType || null : null,
      receiptOriginalName: receiptStoragePath ? input.receiptOriginalName || null : null,
      receiptUploadedAt: receiptStoragePath ? nowIso : null,
      aiExtractionUsed: Boolean(input.aiExtractionUsed),
      aiConfidence: input.aiConfidence || null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  await options.db.collection("bookkeeping_entries").doc(id).set(entry);

  // Mark account as having historical records so HMRC 6-year read-only archive persists after trial expiry
  try {
    await options.db.collection("users").doc(ctx.ownerUid).set(
      {
        bookkeepingHasRecords: true,
        bookkeepingLastEntryAt: nowIso,
      },
      { merge: true }
    );
  } catch {
    /* non-fatal metadata marker */
  }

  return { entry };
}

export async function updateBookkeepingEntryCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  entryId: string;
  rawBody: unknown;
}): Promise<{ entry: BookkeepingEntry }> {
  const ctx = await resolveBookkeepingActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    mode: "write",
  });

  const cleanId = String(options.entryId || "").trim();
  if (!cleanId) throw new BadRequestError("Entry ID is required.");

  const ref = options.db.collection("bookkeeping_entries").doc(cleanId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new NotFoundError("Bookkeeping entry not found.");
  }
  const existing = extractDocData(snap) as BookkeepingEntry;
  if (existing.ownerUid !== ctx.ownerUid || (existing as any).deletedAt) {
    throw new ForbiddenError("You do not have permission to edit this bookkeeping entry.");
  }
  if (existing.isAutoSynced || existing.isReadOnly) {
    throw new ForbiddenError(
      "Auto-synced AnyTrader platform entries are locked to protect audit accuracy."
    );
  }

  const parsed = UPDATE_BOOKKEEPING_ENTRY_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const patch = parsed.data;
  const nowIso = new Date().toISOString();

  const entryDate = patch.entryDate
    ? normalizeIsoDateOnly(patch.entryDate)
    : existing.entryDate;
  const taxYear = resolveUkTaxYearKey(entryDate);

  const updates: Partial<BookkeepingEntry> = {
    entryDate,
    taxYear,
    updatedAt: nowIso,
  };

  if (patch.counterpartyName !== undefined) {
    updates.counterpartyName = patch.counterpartyName;
  }
  if (patch.description !== undefined) {
    updates.description = patch.description;
  }
  if (patch.notes !== undefined) {
    updates.notes = patch.notes;
  }
  if (patch.paymentMethod !== undefined) {
    updates.paymentMethod = patch.paymentMethod;
  }
  if (patch.linkType !== undefined) updates.linkType = patch.linkType;
  if (patch.linkedJobId !== undefined) updates.linkedJobId = patch.linkedJobId;
  if (patch.linkedSiteVisitId !== undefined) updates.linkedSiteVisitId = patch.linkedSiteVisitId;
  if (patch.linkedProjectId !== undefined) updates.linkedProjectId = patch.linkedProjectId;
  if (patch.linkedPropertyId !== undefined) updates.linkedPropertyId = patch.linkedPropertyId;
  if (patch.linkedLabel !== undefined) updates.linkedLabel = patch.linkedLabel;

  if (patch.receiptStoragePath !== undefined) {
    const validatedPath = validateTenantReceiptPath(ctx.ownerUid, patch.receiptStoragePath);
    updates.receiptStoragePath = validatedPath;
    updates.receiptMimeType = validatedPath ? patch.receiptMimeType ?? existing.receiptMimeType ?? null : null;
    updates.receiptOriginalName = validatedPath ? patch.receiptOriginalName ?? existing.receiptOriginalName ?? null : null;
    updates.receiptUploadedAt = validatedPath ? nowIso : null;
  }

  if (existing.entryType === "mileage") {
    const vehicleType = patch.vehicleType ?? existing.vehicleType ?? "car_van";
    const singleWayMiles = patch.singleWayMiles ?? existing.singleWayMiles ?? existing.miles ?? 0;
    const isRoundTrip = patch.isRoundTrip ?? existing.isRoundTrip ?? false;
    const originLabel = patch.originLabel ?? existing.originLabel ?? "";
    const destinationLabel = patch.destinationLabel ?? existing.destinationLabel ?? "";

    const cumulativeBefore =
      vehicleType === "car_van"
        ? await computeCumulativeTaxYearCarVanMiles(options.db, ctx.ownerUid, taxYear, cleanId)
        : 0;
    const calc = calculateHmrcMileageDeduction({
      vehicleType,
      singleWayMiles,
      isRoundTrip,
      cumulativeTaxYearMilesBefore: cumulativeBefore,
    });

    updates.vehicleType = vehicleType;
    updates.originLabel = originLabel;
    updates.destinationLabel = destinationLabel;
    updates.isRoundTrip = isRoundTrip;
    updates.singleWayMiles = roundGbp(singleWayMiles);
    updates.miles = calc.effectiveMiles;
    updates.cumulativeTaxYearMilesBefore = calc.cumulativeMilesBefore;
    updates.appliedRateSummary = calc.appliedRateSummary;
    updates.grossAmountGbp = calc.deductionGbp;
    updates.vatAmountGbp = 0;
    updates.netAmountGbp = calc.deductionGbp;
    updates.counterpartyName = `${originLabel} → ${destinationLabel}`;
  } else {
    if (patch.categoryCode !== undefined) {
      const cat = patch.categoryCode.toLowerCase();
      if (!isValidBookkeepingCategoryCode(cat, existing.entryType)) {
        throw new BadRequestError(`Unsupported bookkeeping category "${cat}".`);
      }
      updates.categoryCode = cat;
      updates.categoryLabel = getBookkeepingCategoryLabel(cat, existing.entryType);
    }

    const nextGross =
      patch.grossAmountGbp !== undefined
        ? roundGbp(patch.grossAmountGbp)
        : existing.grossAmountGbp;
    if (nextGross <= 0) {
      throw new BadRequestError("Amount must be greater than £0.00.");
    }
    const rawVat =
      patch.vatAmountGbp !== undefined ? patch.vatAmountGbp : existing.vatAmountGbp;
    const nextVat = ctx.isVatRegistered
      ? Math.max(0, Math.min(nextGross, roundGbp(rawVat)))
      : 0;

    updates.grossAmountGbp = nextGross;
    updates.vatAmountGbp = nextVat;
    updates.netAmountGbp = roundGbp(nextGross - nextVat);

    if (patch.isAllowableForTax !== undefined && existing.entryType === "expense") {
      updates.isAllowableForTax = patch.isAllowableForTax;
    }
    if (patch.accountingTreatment !== undefined && existing.entryType === "expense") {
      updates.accountingTreatment = patch.accountingTreatment;
      updates.rechargeStatus =
        patch.accountingTreatment === "client_disbursement"
          ? patch.rechargeStatus === "settled"
            ? "settled"
            : existing.rechargeStatus === "settled"
            ? "settled"
            : "pending"
          : "na";
    } else if (patch.rechargeStatus !== undefined && existing.accountingTreatment === "client_disbursement") {
      updates.rechargeStatus = patch.rechargeStatus;
    }
  }

  const merged: BookkeepingEntry = { ...existing, ...updates };
  await ref.set(merged, { merge: true });
  return { entry: merged };
}

export async function deleteBookkeepingEntryCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  entryId: string;
}): Promise<{ deleted: true; entryId: string }> {
  const ctx = await resolveBookkeepingActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    mode: "write",
  });

  const cleanId = String(options.entryId || "").trim();
  if (cleanId.startsWith("auto_")) {
    throw new ForbiddenError("Auto-synced AnyTrader platform entries are read-only and cannot be deleted.");
  }
  const ref = options.db.collection("bookkeeping_entries").doc(cleanId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new NotFoundError("Bookkeeping entry not found.");
  }
  const existing = extractDocData(snap);
  if (existing.ownerUid !== ctx.ownerUid) {
    throw new ForbiddenError("You do not have permission to delete this bookkeeping entry.");
  }
  if (existing.isAutoSynced || existing.isReadOnly) {
    throw new ForbiddenError("Auto-synced AnyTrader platform entries cannot be deleted.");
  }

  await ref.set(
    {
      deletedAt: new Date().toISOString(),
      deletedByUid: ctx.actorUid,
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );

  return { deleted: true, entryId: cleanId };
}

// ---------------------------------------------------------------------------
// Ledger Query, Live Tax-Year Summary & Accountant Pack Export
// ---------------------------------------------------------------------------

export async function getBookkeepingLedgerCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  preset?: BookkeepingPeriodPreset;
  yearMonth?: string;
  taxYear?: string;
  quarter?: number;
  startDate?: string;
  endDate?: string;
  includeLegacyProjectExpenses?: boolean;
  propertyId?: string | null;
  nowMs?: number;
}): Promise<{
  access: BookkeepingAccessEvaluation;
  businessName: string;
  isVatRegistered: boolean;
  vatNumber: string | null;
  period: {
    preset: BookkeepingPeriodPreset;
    startDate: string;
    endDate: string;
    label: string;
    taxYearKey: string;
  };
  cumulativeTaxYearCarVanMiles: number;
  includeLegacyProjectExpenses: boolean;
  legacyProjectExpenseCount: number;
  selectedPropertyId: string | null;
  suggestedMaintenanceExpenses: BookkeepingSuggestedExpense[];
  entries: BookkeepingEntry[];
  summary: BookkeepingPeriodSummary;
}> {
  const includeLegacyProjectExpenses = options.includeLegacyProjectExpenses !== false;
  const selectedPropertyId = String(options.propertyId || "").trim() || null;
  const ctx = await resolveBookkeepingActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    mode: "status",
    nowMs: options.nowMs,
  });

  const period = resolvePeriodBounds({
    preset: options.preset || "tax_year",
    yearMonth: options.yearMonth,
    taxYear: options.taxYear,
    quarter: options.quarter,
    startDate: options.startDate,
    endDate: options.endDate,
    nowMs: options.nowMs,
  });

  // If user isn't entitled and has no historical records, return clean empty locked state
  if (!ctx.access.isEntitled && !ctx.access.canReadHistorical) {
    return {
      access: ctx.access,
      businessName: ctx.businessName,
      isVatRegistered: ctx.isVatRegistered,
      vatNumber: ctx.vatNumber,
      period,
      cumulativeTaxYearCarVanMiles: 0,
      includeLegacyProjectExpenses,
      legacyProjectExpenseCount: 0,
      selectedPropertyId,
      suggestedMaintenanceExpenses: [],
      entries: [],
      summary: computeBookkeepingPeriodSummary([], {
        isVatRegistered: ctx.isVatRegistered,
      }),
    };
  }

  const [manualSnap, autoSyncResult] = await Promise.all([
    options.db
      .collection("bookkeeping_entries")
      .where("ownerUid", "==", ctx.ownerUid)
      .get(),
    loadAutoSyncedPlatformEntries({
      db: options.db,
      ownerUid: ctx.ownerUid,
      roleGroup: ctx.access.roleGroup,
      isVatRegistered: ctx.isVatRegistered,
      startDate: period.startDate,
      endDate: period.endDate,
      includeLegacyProjectExpenses,
    }),
  ]);

  const currentTaxYearKey = getCurrentUkTaxYearKey(options.nowMs);
  let cumulativeTaxYearCarVanMiles = 0;
  const allNonDeletedManualEntries: BookkeepingEntry[] = [];
  const manualEntries: BookkeepingEntry[] = [];

  for (const docSnap of manualSnap.docs || []) {
    const d = extractDocData(docSnap) as BookkeepingEntry & { deletedAt?: string };
    if (d.deletedAt) continue;

    const normalizedEntry: BookkeepingEntry = {
      ...d,
      id: d.id || docSnap.id,
      entryDate: normalizeIsoDateOnly(d.entryDate),
      categoryLabel:
        d.categoryLabel || getBookkeepingCategoryLabel(d.categoryCode, d.entryType),
    };
    allNonDeletedManualEntries.push(normalizedEntry);

    if (
      d.entryType === "mileage" &&
      d.taxYear === currentTaxYearKey &&
      (d.vehicleType || "car_van") === "car_van"
    ) {
      cumulativeTaxYearCarVanMiles = roundGbp(
        cumulativeTaxYearCarVanMiles + Math.max(0, Number(d.miles || 0))
      );
    }

    if (
      normalizedEntry.entryDate >= period.startDate &&
      normalizedEntry.entryDate <= period.endDate
    ) {
      manualEntries.push(normalizedEntry);
    }
  }

  let combined = [...autoSyncResult.entries, ...manualEntries].sort((a, b) => {
    const dateDiff = b.entryDate.localeCompare(a.entryDate);
    if (dateDiff !== 0) return dateDiff;
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  });

  if (selectedPropertyId) {
    combined = combined.filter(
      (entry) => String(entry.linkedPropertyId || "").trim() === selectedPropertyId
    );
  }

  const suggestedMaintenanceExpenses = await loadSuggestedMaintenanceExpenses({
    db: options.db,
    ownerUid: ctx.ownerUid,
    roleGroup: ctx.access.roleGroup,
    startDate: period.startDate,
    endDate: period.endDate,
    existingEntries: allNonDeletedManualEntries,
    propertyIdFilter: selectedPropertyId,
  });

  const summary = computeBookkeepingPeriodSummary(combined, {
    isVatRegistered: ctx.isVatRegistered,
  });

  return {
    access: ctx.access,
    businessName: ctx.businessName,
    isVatRegistered: ctx.isVatRegistered,
    vatNumber: ctx.vatNumber,
    period,
    cumulativeTaxYearCarVanMiles,
    includeLegacyProjectExpenses,
    legacyProjectExpenseCount: autoSyncResult.legacyProjectExpenseCount,
    selectedPropertyId,
    suggestedMaintenanceExpenses,
    entries: combined,
    summary,
  };
}

/**
 * Lightweight endpoint for the TradeOS Financial Dashboard Tax Reserve widget:
 * Returns current UK Tax Year actual logged totals (income + allowable expenses + mileage + AnyTrader fees).
 */
export async function getLiveTaxYearSummaryCommand(options: {
  db: any;
  uid: string;
  nowMs?: number;
}): Promise<{
  eligible: boolean;
  hasActualExpenses: boolean;
  taxYearKey: string;
  taxYearLabel: string;
  access: BookkeepingAccessEvaluation | null;
  totalIncomeGbp: number;
  totalAllowableExpensesGbp: number;
  autoPlatformExpensesGbp: number;
  mileageDeductionGbp: number;
  mileageMiles: number;
  manualIncomeGbp: number;
  entryCount: number;
}> {
  const taxYearKey = getCurrentUkTaxYearKey(options.nowMs);
  const bounds = getUkTaxYearBounds(taxYearKey);

  try {
    const data = await getBookkeepingLedgerCommand({
      db: options.db,
      uid: options.uid,
      preset: "tax_year",
      taxYear: taxYearKey,
      nowMs: options.nowMs,
    });
    const expTotal = data.isVatRegistered
      ? data.summary.totalAllowableExpensesNetGbp
      : data.summary.totalAllowableExpensesGrossGbp;
    const incTotal = data.isVatRegistered
      ? data.summary.totalIncomeNetGbp
      : data.summary.totalIncomeGrossGbp;

    return {
      eligible: data.access.eligible && data.access.phaseLive,
      hasActualExpenses: expTotal > 0,
      taxYearKey,
      taxYearLabel: bounds.label,
      access: data.access,
      totalIncomeGbp: incTotal,
      totalAllowableExpensesGbp: expTotal,
      autoPlatformExpensesGbp: data.summary.autoPlatformExpensesGrossGbp,
      mileageDeductionGbp: data.summary.mileageTotalDeductionGbp,
      mileageMiles: data.summary.mileageTotalMiles,
      manualIncomeGbp: data.summary.manualIncomeGrossGbp,
      entryCount: data.entries.length,
    };
  } catch {
    return {
      eligible: false,
      hasActualExpenses: false,
      taxYearKey,
      taxYearLabel: bounds.label,
      access: null,
      totalIncomeGbp: 0,
      totalAllowableExpensesGbp: 0,
      autoPlatformExpensesGbp: 0,
      mileageDeductionGbp: 0,
      mileageMiles: 0,
      manualIncomeGbp: 0,
      entryCount: 0,
    };
  }
}

export async function exportBookkeepingAccountantCsvCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  preset?: BookkeepingPeriodPreset;
  yearMonth?: string;
  taxYear?: string;
  quarter?: number;
  startDate?: string;
  endDate?: string;
  includeLegacyProjectExpenses?: boolean;
  propertyId?: string | null;
  nowMs?: number;
}): Promise<{
  filename: string;
  csv: string;
  periodLabel: string;
}> {
  await resolveBookkeepingActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    mode: "export",
    nowMs: options.nowMs,
  });

  const data = await getBookkeepingLedgerCommand(options);
  const periodLabel = data.selectedPropertyId
    ? `${data.period.label} — Property Filter (${data.summary.propertyBreakdown[0]?.propertyLabel || data.selectedPropertyId})`
    : data.period.label;
  const csv = buildBookkeepingAccountantCsv({
    entries: data.entries,
    summary: data.summary,
    periodLabel,
    businessName: data.businessName,
    isVatRegistered: data.isVatRegistered,
  });

  const safeSlug = `${data.period.startDate}_to_${data.period.endDate}${
    data.selectedPropertyId ? `_${data.selectedPropertyId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20)}` : ""
  }`;
  return {
    filename: `AnyTrader_Accountant_Pack_${safeSlug}.csv`,
    csv,
    periodLabel,
  };
}

// ---------------------------------------------------------------------------
// Server-Side Gemini Receipt AI Auto-Fill (gemini-4-hydrogen)
// ---------------------------------------------------------------------------

const AI_SCAN_RECEIPT_SCHEMA = z
  .object({
    fileBase64: z.string().min(40).max(14_000_000),
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp", "application/pdf"]),
  })
  .strict();

function getBookkeepingGeminiClient(): GoogleGenAI {
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    const err = new Error(
      "AI receipt scanning is currently unavailable because GEMINI_API_KEY is not configured on the server. You can still attach your receipt and enter details manually."
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export interface ReceiptAiExtractionDraft {
  supplierName: string;
  entryDate: string;
  grossAmountGbp: number;
  vatAmountGbp: number;
  description: string;
  suggestedCategoryCode: string;
  receiptReference: string;
  confidence: "high" | "medium" | "low";
  requiresHumanReview: true;
  modelUsed: string;
}

export async function scanBookkeepingReceiptWithAiCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  rawBody: unknown;
  aiClient?: any;
}): Promise<ReceiptAiExtractionDraft> {
  const ctx = await resolveBookkeepingActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    mode: "write",
  });

  const parsed = AI_SCAN_RECEIPT_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError("Upload a valid receipt image (JPEG/PNG/WebP) or PDF under 10MB.");
  }

  const ai = options.aiClient || getBookkeepingGeminiClient();
  const cleanBase64 = parsed.data.fileBase64.replace(/^data:[^;]+;base64,/, "");
  const allowedCategoryCodes = BOOKKEEPING_EXPENSE_CATEGORIES.filter(
    (c) => c.code !== "hmrc_mileage" && c.roleGroups.includes(ctx.access.roleGroup)
  ).map((c) => `${c.code} (${c.label})`);

  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: parsed.data.mimeType,
            data: cleanBase64,
          },
        },
        {
          text: [
            `Extract UK business expense receipt fields accurately for a UK ${ctx.access.roleGroupLabel.toLowerCase()} bookkeeping ledger.`,
            "NEVER invent numbers that are not visible on the receipt. If a field is unclear, return 0 or empty string and set confidence to 'low'.",
            `Choose suggestedCategoryCode strictly from: ${allowedCategoryCodes.join(", ")}.`,
            "Return dates in YYYY-MM-DD format and GBP amounts as numbers.",
          ].join(" "),
        },
      ],
    },
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          supplierName: { type: Type.STRING },
          entryDate: { type: Type.STRING },
          grossAmountGbp: { type: Type.NUMBER },
          vatAmountGbp: { type: Type.NUMBER },
          description: { type: Type.STRING },
          suggestedCategoryCode: { type: Type.STRING },
          receiptReference: { type: Type.STRING },
          confidence: { type: Type.STRING },
        },
        required: [
          "supplierName",
          "entryDate",
          "grossAmountGbp",
          "vatAmountGbp",
          "description",
          "suggestedCategoryCode",
          "confidence",
        ],
      },
    },
  });

  let rawJson: Record<string, any> = {};
  try {
    rawJson = JSON.parse(String(response?.text || "{}"));
  } catch {
    throw new BadRequestError(
      "Could not parse receipt text cleanly. Please enter the details manually."
    );
  }

  const grossAmountGbp = Math.max(0, roundGbp(Number(rawJson.grossAmountGbp || 0)));
  // Enforce HMRC VAT eligibility: non-VAT traders always get 0 VAT
  const vatAmountGbp = ctx.isVatRegistered
    ? Math.max(0, Math.min(grossAmountGbp, roundGbp(Number(rawJson.vatAmountGbp || 0))))
    : 0;

  const rawCat = String(rawJson.suggestedCategoryCode || "other_allowable")
    .trim()
    .toLowerCase();
  const suggestedCategoryCode = isValidBookkeepingCategoryCode(rawCat, "expense")
    ? rawCat
    : "other_allowable";

  const rawConf = String(rawJson.confidence || "medium").toLowerCase();
  const confidence: "high" | "medium" | "low" =
    rawConf === "high" || rawConf === "low" ? rawConf : "medium";

  return {
    supplierName: String(rawJson.supplierName || "").trim().slice(0, 160),
    entryDate: normalizeIsoDateOnly(rawJson.entryDate),
    grossAmountGbp,
    vatAmountGbp,
    description: String(rawJson.description || "").trim().slice(0, 300),
    suggestedCategoryCode,
    receiptReference: String(rawJson.receiptReference || "").trim().slice(0, 80),
    confidence,
    requiresHumanReview: true,
    modelUsed: "gemini-4-hydrogen",
  };
}
