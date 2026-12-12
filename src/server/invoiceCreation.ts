/**
 * Server-Authoritative Manual Invoice Creation (AT-CJ-INVOICE-06)
 * Validates trader profile & HMRC VAT registration before permitting VAT-itemized invoices.
 */
import crypto from "crypto";
import { z } from "zod";
import { BadRequestError, ForbiddenError, NotFoundError } from "./httpErrors.ts";
import { evaluateVatEligibility } from "../lib/vatValidation.ts";
import { CanonicalIdentity } from "./identity.ts";
import { getDynamicFirestoreConfigs, resolveAnyTraderCommission } from "./pricingCatalog.ts";
import { hasActiveSiteVisitSubscription } from "../lib/siteVisitEntitlements.ts";
import { sanitizeOfficialBankDetails } from "./slice2MoneyFlowHelpers.ts";

const TRADER_ROLES = new Set([
  "tradesperson",
  "trader",
  "trade",
  "pro",
  "professional",
  "contractor",
  "business",
  "consultant",
  "service_provider",
  "admin",
]);

function assertActiveTradeProviderForInvoice(
  userData: Record<string, any>,
  identity: CanonicalIdentity
): void {
  if (identity.accountType === "admin") return;

  const isDisabled =
    userData.isDisabled === true ||
    userData.disabled === true ||
    userData.isSuspended === true ||
    userData.isBanned === true ||
    ["disabled", "suspended", "banned", "deleted"].includes(
      String(userData.status || "").trim().toLowerCase()
    );
  if (isDisabled) {
    throw new ForbiddenError("Suspended or disabled accounts cannot create or manage trade invoices.");
  }

  const storedRole = String(userData.role || "").trim().toLowerCase();
  const hasTraderCapability =
    Array.isArray(identity.capabilities) &&
    identity.capabilities.some((c) => TRADER_ROLES.has(String(c).trim().toLowerCase()));
  const hasTraderRole = TRADER_ROLES.has(storedRole);
  const isServiceProvider = identity.accountType === "service_provider";

  if (!hasTraderCapability && !hasTraderRole && !isServiceProvider) {
    throw new ForbiddenError("Only active tradesperson accounts can issue TradeOS invoices.");
  }
}

function isValidIsoCalendarDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function maskSharedTextPii(text: string): string {
  if (!text) return "";
  let cleaned = String(text).replace(
    /(\+?44\s?7\d{3}|\b07\d{3})\s?(\d{3})\s?(\d{3})/g,
    "$1 *** ***"
  );
  cleaned = cleaned.replace(
    /([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g,
    (_m, p1, p2) => (p1.length <= 2 ? `**@${p2}` : `${p1[0]}***${p1[p1.length - 1]}@${p2}`)
  );
  return cleaned;
}

function extractOutwardPostcode(rawAddress: string): string {
  const match = String(rawAddress || "")
    .toUpperCase()
    .match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*\d[A-Z]{2}\b/);
  return match ? match[1] : "";
}

function isJobLinkedInvoice(inv: Record<string, any>, docId: string): boolean {
  return Boolean(
    (typeof inv.jobId === "string" && inv.jobId.trim().length > 0) ||
      String(docId || "").startsWith("INV_")
  );
}

export const CREATE_MANUAL_INVOICE_SCHEMA = z.object({
  clientName: z.string().trim().min(1, "Client name is required").max(200),
  clientAddress: z.string().trim().max(400).optional().default(""),
  title: z.string().trim().min(1, "Job or service title is required").max(250),
  items: z.array(
    z.object({
      description: z.string().trim().min(1, "Line item description is required").max(300),
      amount: z.number().nonnegative("Item amount cannot be negative").max(1000000),
    })
  ).min(1, "At least one invoice line item is required").max(50),
  includeVat: z.boolean().optional().default(false),
  vatRate: z.number().min(0).max(25).optional(),
  dueDate: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(1000).optional().default(""),
}).strict();

export type CreateManualInvoiceInput = z.infer<typeof CREATE_MANUAL_INVOICE_SCHEMA>;

export const UPDATE_MANUAL_INVOICE_STATUS_SCHEMA = z.object({
  status: z.enum(["paid", "unpaid", "void"]),
  paymentMethod: z
    .enum(["bank_transfer", "cash", "card", "cheque", "other"])
    .optional(),
}).strict();

export async function createManualInvoiceCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  rawBody: unknown;
}): Promise<{ id: string; invoice: Record<string, any> }> {
  const { db, identity, rawBody } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = CREATE_MANUAL_INVOICE_SCHEMA.safeParse(rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }

  const input = parsed.data;
  const userSnap = await db.collection("users").doc(identity.uid).get();
  const userData = userSnap.exists
    ? (typeof userSnap.data === "function" ? userSnap.data() : userSnap.data) || {}
    : {};

  assertActiveTradeProviderForInvoice(userData, identity);

  const wantsVat = Boolean(input.includeVat) || Number(input.vatRate || 0) > 0;
  const vatEligibility = evaluateVatEligibility(userData);

  if (wantsVat && !vatEligibility.eligible) {
    throw new ForbiddenError(
      vatEligibility.reason || "Verified UK VAT registration is required to issue VAT-itemized invoices."
    );
  }

  const subtotal = Math.round(
    input.items.reduce((sum, item) => sum + Number(item.amount || 0), 0) * 100
  ) / 100;

  if (!Number.isFinite(subtotal) || subtotal <= 0) {
    throw new BadRequestError("Invoice subtotal must be greater than £0.00.");
  }

  const appliedVatRate = wantsVat && vatEligibility.eligible ? 20 : 0;
  const vatAmount = appliedVatRate > 0 ? Math.round(subtotal * (appliedVatRate / 100) * 100) / 100 : 0;
  const totalAmount = Math.round((subtotal + vatAmount) * 100) / 100;
  const nowIso = new Date().toISOString();

  let dueDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  if (input.dueDate) {
    const datePart = input.dueDate.slice(0, 10);
    if (!isValidIsoCalendarDate(datePart)) {
      throw new BadRequestError("Due date must be a valid YYYY-MM-DD calendar date.");
    }
    dueDate = datePart;
  }

  const isPro = isProInvoiceTrader(userData);
  const verifiedBankDetails = isPro ? sanitizeOfficialBankDetails(userData) : undefined;
  const invoiceRef = db.collection("invoices").doc();
  const suffix = String(invoiceRef.id || crypto.randomBytes(3).toString("hex"))
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(-6)
    .toUpperCase()
    .padStart(6, "0");
  const invoiceNumber = `INV-${new Date().getUTCFullYear()}-${suffix}`;
  const shareToken = crypto.randomBytes(24).toString("hex");
  const businessName =
    userData.businessName ||
    userData.companyName ||
    userData.displayName ||
    userData.name ||
    "TradeOS Specialist";

  const invoiceRecord: Record<string, any> = {
    id: invoiceRef.id,
    invoiceNumber,
    source: "manual",
    shareToken,
    traderId: identity.uid,
    tradespersonId: identity.uid,
    traderName: businessName,
    tradespersonName: userData.name || userData.displayName || businessName,
    tradespersonBusinessName: businessName,
    tradespersonVatNumber: vatEligibility.eligible ? vatEligibility.vatNumber : "",
    vatRegistered: vatEligibility.eligible,
    isBrandedPro: isPro,
    tier: isPro ? "pro" : "free",
    ...(verifiedBankDetails ? { tradespersonBankDetails: verifiedBankDetails } : {}),
    clientName: input.clientName,
    clientAddress: input.clientAddress,
    title: input.title,
    notes: input.notes || "",
    items: input.items.map((item) => ({
      description: item.description,
      amount: Math.round(Number(item.amount) * 100) / 100,
    })),
    subtotal,
    vatAmount,
    vatRate: appliedVatRate,
    amount: totalAmount,
    totalAmount,
    status: "unpaid",
    paid: false,
    isPaid: false,
    payoutTransferred: false,
    payoutStatus: "unpaid",
    dueDate,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await invoiceRef.set(invoiceRecord);
  return { id: invoiceRef.id, invoice: invoiceRecord };
}

/**
 * Server-Authoritative Manual Invoice Status Update (Phase A4)
 * Allows issuing tradesperson (or admin) to mark standalone manual invoices Paid, Unpaid, or Void.
 * Strictly blocks manual payment/void overrides on job-linked escrow invoices.
 */
export async function updateManualInvoiceStatusCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  invoiceId: string;
  rawBody: unknown;
}): Promise<{ id: string; invoice: Record<string, any> }> {
  const { db, identity, invoiceId, rawBody } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const cleanId = String(invoiceId || "").trim();
  if (!cleanId || cleanId.includes("/")) {
    throw new BadRequestError("A valid invoiceId is required.");
  }

  const parsed = UPDATE_MANUAL_INVOICE_STATUS_SCHEMA.safeParse(rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const { status: targetStatus, paymentMethod } = parsed.data;

  const invoiceRef = db.collection("invoices").doc(cleanId);
  const snap = await invoiceRef.get();
  if (!snap.exists) {
    throw new NotFoundError(`Invoice '${cleanId}' was not found.`);
  }
  const existing = (typeof snap.data === "function" ? snap.data() : snap.data) || {};

  const ownerUid = String(existing.traderId || existing.tradespersonId || existing.userId || "").trim();
  const isOwner = ownerUid && ownerUid === identity.uid;
  const isAdmin = identity.accountType === "admin";
  if (!isOwner && !isAdmin) {
    throw new ForbiddenError("Only the issuing tradesperson or an admin can update this invoice.");
  }

  if (isJobLinkedInvoice(existing, cleanId)) {
    throw new ForbiddenError(
      "Job-linked platform invoices are managed automatically by escrow payments and cannot be manually altered."
    );
  }

  const currentStatus = String(existing.status || "unpaid").toLowerCase();
  if (targetStatus === "void" && (currentStatus === "paid" || existing.paid === true || existing.isPaid === true)) {
    throw new BadRequestError("Mark the invoice as unpaid before voiding it.");
  }
  if (targetStatus === "paid" && currentStatus === "void") {
    throw new BadRequestError("Voided invoices cannot be marked paid. Issue a new invoice instead.");
  }

  const nowIso = new Date().toISOString();
  const patch: Record<string, any> = {
    status: targetStatus,
    updatedAt: nowIso,
  };

  if (targetStatus === "paid") {
    patch.paid = true;
    patch.isPaid = true;
    patch.paidAt = nowIso;
    patch.paymentMethod = paymentMethod || existing.paymentMethod || "bank_transfer";
    patch.payoutStatus = "manual_settled";
  } else if (targetStatus === "unpaid") {
    patch.paid = false;
    patch.isPaid = false;
    patch.paidAt = null;
    patch.payoutStatus = "unpaid";
  } else if (targetStatus === "void") {
    patch.paid = false;
    patch.isPaid = false;
    patch.voidedAt = nowIso;
    patch.payoutStatus = "void";
  }

  await invoiceRef.set(patch, { merge: true });
  return {
    id: cleanId,
    invoice: { id: cleanId, ...existing, ...patch },
  };
}

/**
 * Server-Authoritative Manual Invoice Deletion (Phase A4)
 * Only unpaid or voided standalone manual invoices may be deleted.
 * Paid invoices and job-linked platform invoices are immutable for financial audit integrity.
 */
export async function deleteManualInvoiceCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  invoiceId: string;
}): Promise<{ id: string; deleted: true }> {
  const { db, identity, invoiceId } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const cleanId = String(invoiceId || "").trim();
  if (!cleanId || cleanId.includes("/")) {
    throw new BadRequestError("A valid invoiceId is required.");
  }

  const invoiceRef = db.collection("invoices").doc(cleanId);
  const snap = await invoiceRef.get();
  if (!snap.exists) {
    throw new NotFoundError(`Invoice '${cleanId}' was not found.`);
  }
  const existing = (typeof snap.data === "function" ? snap.data() : snap.data) || {};

  const ownerUid = String(existing.traderId || existing.tradespersonId || existing.userId || "").trim();
  const isOwner = ownerUid && ownerUid === identity.uid;
  const isAdmin = identity.accountType === "admin";
  if (!isOwner && !isAdmin) {
    throw new ForbiddenError("Only the issuing tradesperson or an admin can delete this invoice.");
  }

  if (isJobLinkedInvoice(existing, cleanId)) {
    throw new ForbiddenError("Official job-linked invoices cannot be deleted.");
  }

  const isPaid =
    existing.paid === true ||
    existing.isPaid === true ||
    String(existing.status || "").toLowerCase() === "paid";
  if (isPaid) {
    throw new ForbiddenError("Paid invoices cannot be deleted for UK accounting audit compliance.");
  }

  await invoiceRef.delete();
  return { id: cleanId, deleted: true };
}

/**
 * Capability-Token Public Invoice Read (Phase A4)
 * Allows external clients to view a sanitized TradeOS manual invoice via its private share link
 * without opening broad public Firestore reads or leaking raw PII/internal financial metadata.
 */
export async function getSanitizedSharedInvoiceCommand(options: {
  db: any;
  invoiceId: string;
  token: string;
}): Promise<Record<string, any>> {
  const { db, invoiceId, token } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");

  const cleanId = String(invoiceId || "").trim();
  const cleanToken = String(token || "").trim();
  if (!cleanId || cleanId.includes("/") || !cleanToken || cleanToken.length < 16) {
    throw new ForbiddenError("Invalid or missing invoice share token.");
  }

  const snap = await db.collection("invoices").doc(cleanId).get();
  if (!snap.exists) {
    throw new NotFoundError("Shared invoice not found or link has expired.");
  }
  const data = (typeof snap.data === "function" ? snap.data() : snap.data) || {};
  const storedToken = typeof data.shareToken === "string" ? data.shareToken.trim() : "";
  if (!storedToken) {
    throw new ForbiddenError("This invoice is not enabled for external share links.");
  }

  const providedBuf = Buffer.from(cleanToken, "utf8");
  const expectedBuf = Buffer.from(storedToken, "utf8");
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    throw new ForbiddenError("Invalid or expired invoice share link.");
  }

  if (String(data.status || "").toLowerCase() === "void") {
    throw new NotFoundError("This invoice has been voided by the tradesperson.");
  }

  const safeItems = Array.isArray(data.items)
    ? data.items.map((item: any) => ({
        description: maskSharedTextPii(String(item?.description || "Trade Service")),
        amount: Math.round(Number(item?.amount || 0) * 100) / 100,
      }))
    : [];

  return {
    id: cleanId,
    invoiceNumber: data.invoiceNumber || `INV-${cleanId.slice(0, 6).toUpperCase()}`,
    title: maskSharedTextPii(String(data.title || data.jobTitle || "Trade Invoice")),
    status: String(data.status || "unpaid"),
    dueDate: data.dueDate || null,
    createdAt: data.createdAt || null,
    paidAt: data.paidAt || null,
    traderId: data.traderId || data.tradespersonId || "",
    traderName: maskSharedTextPii(String(data.tradespersonBusinessName || data.traderName || "TradeOS Specialist")),
    tradespersonVatNumber: data.vatRegistered ? String(data.tradespersonVatNumber || "") : "",
    vatRegistered: Boolean(data.vatRegistered),
    clientName: maskSharedTextPii(String(data.clientName || data.homeownerName || "Client")),
    clientArea: extractOutwardPostcode(data.clientAddress || data.postcode || ""),
    items: safeItems,
    subtotal: Math.round(Number(data.subtotal || 0) * 100) / 100,
    vatRate: Number(data.vatRate || 0),
    vatAmount: Math.round(Number(data.vatAmount || 0) * 100) / 100,
    amount: Math.round(Number(data.totalAmount ?? data.amount ?? 0) * 100) / 100,
    totalAmount: Math.round(Number(data.totalAmount ?? data.amount ?? 0) * 100) / 100,
    notes: maskSharedTextPii(String(data.notes || "")),
    isBrandedPro: Boolean(data.isBrandedPro),
    ...(data.isBrandedPro && data.tradespersonBankDetails
      ? { tradespersonBankDetails: data.tradespersonBankDetails }
      : {}),
  };
}

function isProInvoiceTrader(traderProfile: Record<string, any>): boolean {
  const rawTier = String(traderProfile.tierId || traderProfile.tier || "").trim().toLowerCase();
  const terminalStatus = ["canceled", "cancelled", "unpaid", "incomplete_expired"].includes(
    String(traderProfile.subscriptionStatus || "").toLowerCase()
  );
  const tierIsPro =
    !(traderProfile.subscriptionType === "tier" && terminalStatus) &&
    (rawTier.includes("pro") || rawTier.includes("premium") || rawTier.includes("gold") || rawTier.includes("platinum") || rawTier.includes("silver") || rawTier.includes("elite"));
  return Boolean(
    tierIsPro ||
    traderProfile.hasVerifiedVideoProSubscription ||
    traderProfile.isProInvoiceSubscriber ||
    traderProfile.isPro ||
    hasActiveSiteVisitSubscription(traderProfile)
  );
}

/**
 * Server-Authoritative Official Job Invoice Creation / Retrieval (Slice 2 Money Flow Fix)
 * - Enforces participant-only access (homeowner, assigned tradesperson, or admin)
 * - Writes canonical traderId + tradespersonId + homeownerId so Firestore rules always permit reads
 * - Syncs authoritative paid status from job/milestones (upgrading unpaid -> paid automatically)
 * - Never fabricates hardcoded placeholder bank details
 */
export async function createOrGetJobInvoiceCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
}): Promise<{ id: string; invoice: Record<string, any>; created: boolean }> {
  const { db, identity, jobId } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  const cleanJobId = String(jobId || "").trim();
  if (!cleanJobId || cleanJobId.includes("/")) {
    throw new BadRequestError("A valid jobId is required.");
  }

  const jobRef = db.collection("jobs").doc(cleanJobId);
  const jobSnap = await jobRef.get();
  if (!jobSnap.exists) {
    throw new NotFoundError(`Job '${cleanJobId}' not found.`);
  }
  const jobData = (typeof jobSnap.data === "function" ? jobSnap.data() : jobSnap.data) || {};

  const homeownerId = String(jobData.homeownerId || jobData.userId || jobData.ownerId || "").trim();
  let acceptedQuote: Record<string, any> | null = null;
  if (jobData.acceptedQuoteId) {
    const qSnap = await jobRef.collection("quotes").doc(String(jobData.acceptedQuoteId)).get();
    if (qSnap.exists) {
      acceptedQuote = { id: qSnap.id, ...((typeof qSnap.data === "function" ? qSnap.data() : qSnap.data) || {}) };
    }
  }
  if (!acceptedQuote) {
    const quotesSnap = await jobRef.collection("quotes").where("status", "==", "accepted").get();
    if (quotesSnap?.docs?.length > 0) {
      const d = quotesSnap.docs[0];
      acceptedQuote = { id: d.id, ...((typeof d.data === "function" ? d.data() : d.data) || {}) };
    }
  }
  if (!acceptedQuote) {
    throw new BadRequestError("An accepted quote is required before generating an official job invoice.");
  }

  const traderId = String(
    acceptedQuote.tradespersonId ||
    acceptedQuote.traderId ||
    jobData.acceptedTradespersonId ||
    jobData.acceptedTraderId ||
    ""
  ).trim();

  const isParticipant =
    identity.accountType === "admin" ||
    (homeownerId && identity.uid === homeownerId) ||
    (traderId && identity.uid === traderId);

  if (!isParticipant) {
    throw new ForbiddenError("Only the job homeowner, assigned tradesperson, or an admin can access this job invoice.");
  }

  const milestones = Array.isArray(acceptedQuote.milestones) ? acceptedQuote.milestones : [];
  const allMilestonesReleased =
    milestones.length > 0 &&
    milestones.every(
      (m: any) =>
        ["released", "funds_released"].includes(String(m?.status || "").toLowerCase()) &&
        m?.releaseStatus !== "reconciliation_required" &&
        m?.releaseStatus !== "failed"
    );
  const jobIsPaid = Boolean(
    jobData.isPaid === true ||
    jobData.paymentStatus === "paid" ||
    jobData.paymentStatus === "handshake_complete" ||
    allMilestonesReleased
  );

  const invoiceDocId = `INV_${cleanJobId}`;
  const invoiceRef = db.collection("invoices").doc(invoiceDocId);
  const existingSnap = await invoiceRef.get();
  const nowIso = new Date().toISOString();

  if (existingSnap.exists) {
    const existing = (typeof existingSnap.data === "function" ? existingSnap.data() : existingSnap.data) || {};
    const patch: Record<string, any> = {};
    if (traderId && !existing.traderId) patch.traderId = traderId;
    if (traderId && !existing.tradespersonId) patch.tradespersonId = traderId;
    if (homeownerId && !existing.homeownerId) patch.homeownerId = homeownerId;
    if (jobIsPaid && (existing.status !== "paid" || existing.isPaid !== true || existing.paid !== true)) {
      patch.status = "paid";
      patch.paid = true;
      patch.isPaid = true;
      patch.paidAt = existing.paidAt || nowIso;
    }

    // Re-sync unpaid official job invoice if an approved mid-job quote variation changed the contract total
    const latestQuoteAmount = Math.round(Number(acceptedQuote.amount || 0) * 100) / 100;
    const existingIsUnpaid = existing.status !== "paid" && existing.isPaid !== true && existing.paid !== true;
    const approvedVariationsList = Array.isArray(acceptedQuote.variations)
      ? acceptedQuote.variations.filter((v: any) => v?.status === "approved")
      : [];
    if (
      existingIsUnpaid &&
      latestQuoteAmount > 0 &&
      Math.abs(Number(existing.laborAmount || 0) - latestQuoteAmount) > 0.01
    ) {
      const existingMaterials = Math.round(Number(existing.materialsAmount || 0) * 100) / 100;
      const syncedSubtotal = Math.round((latestQuoteAmount + existingMaterials) * 100) / 100;
      const existingVatRate = Number(existing.vatRate || 0);
      const syncedVat = existingVatRate > 0 ? Math.round(syncedSubtotal * (existingVatRate / 100) * 100) / 100 : 0;
      const syncedTotal = Math.round((syncedSubtotal + syncedVat) * 100) / 100;
      patch.laborAmount = latestQuoteAmount;
      if (Number.isFinite(Number(acceptedQuote.platformFee))) {
        patch.platformFee = Math.round(Number(acceptedQuote.platformFee) * 100) / 100;
      }
      patch.subtotal = syncedSubtotal;
      patch.vatAmount = syncedVat;
      patch.totalAmount = syncedTotal;
      patch.amount = syncedTotal;
      patch.approvedVariations = approvedVariationsList;
    }

    if (Object.keys(patch).length > 0) {
      patch.updatedAt = nowIso;
      await invoiceRef.set(patch, { merge: true });
      return { id: invoiceDocId, invoice: { id: invoiceDocId, ...existing, ...patch }, created: false };
    }
    return { id: invoiceDocId, invoice: { id: invoiceDocId, ...existing }, created: false };
  }

  const [traderSnap, homeownerSnap, { globalTiers, globalConfig }] = await Promise.all([
    traderId ? db.collection("users").doc(traderId).get() : Promise.resolve(null),
    homeownerId ? db.collection("users").doc(homeownerId).get() : Promise.resolve(null),
    getDynamicFirestoreConfigs(db),
  ]);
  const traderProfile = traderSnap?.exists
    ? ((typeof traderSnap.data === "function" ? traderSnap.data() : traderSnap.data) || {})
    : {};
  const homeownerProfile = homeownerSnap?.exists
    ? ((typeof homeownerSnap.data === "function" ? homeownerSnap.data() : homeownerSnap.data) || {})
    : {};

  const isPro = isProInvoiceTrader(traderProfile);
  const laborAmount = Math.round(Number(acceptedQuote.amount || 0) * 100) / 100;

  // Prevent double-charging: All-inclusive / materials-included quotes already include materials in acceptedQuote.amount.
  // Only add separate materialsAmount when explicitly billed separately (e.g., paid/confirmed BOM order on a labour-only job,
  // or explicit acceptedQuote.extraMaterialsAmount / acceptedQuote.materialsCost when quoteScope is labor_only).
  const rawScope = String(acceptedQuote.quoteScope || "full_project").trim().toLowerCase();
  const isAllInclusiveScope =
    ["full_project", "materials_included", "complete_package", "full_package", "all_inclusive"].includes(rawScope) ||
    acceptedQuote.materialsIncluded === true;
  const hasConfirmedSeparateMaterialsOrder = Boolean(
    jobData.bomOrderPaid === true ||
    jobData.hasBOMOrder === true ||
    Number(acceptedQuote.extraMaterialsAmount || 0) > 0 ||
    (!isAllInclusiveScope && Number(acceptedQuote.materialsCost || 0) > 0)
  );
  const rawSeparateMaterials = Number(acceptedQuote.extraMaterialsAmount || 0) > 0
    ? Number(acceptedQuote.extraMaterialsAmount)
    : hasConfirmedSeparateMaterialsOrder
    ? Number(jobData.bomOrderTotal || jobData.materialsCost || acceptedQuote.materialsCost || 0)
    : 0;
  const selfPurchasedByHomeownerGbp = Math.max(0, Number(jobData.bomSelfPurchasedTotal || 0));
  const netSeparateMaterials = Math.max(0, rawSeparateMaterials - selfPurchasedByHomeownerGbp);
  const materialsAmount = isAllInclusiveScope && Number(acceptedQuote.extraMaterialsAmount || 0) <= 0 && jobData.bomOrderPaid !== true
    ? 0
    : Math.max(0, Math.round(netSeparateMaterials * 100) / 100);

  const explicitQuoteFee = Number(acceptedQuote.platformFee);
  let platformFee = 0;
  if (
    acceptedQuote.platformFee !== undefined &&
    acceptedQuote.platformFee !== null &&
    Number.isFinite(explicitQuoteFee) &&
    explicitQuoteFee >= 0 &&
    explicitQuoteFee <= laborAmount
  ) {
    platformFee = Math.round(explicitQuoteFee * 100) / 100;
  } else if (laborAmount > 0) {
    const resolvedComm = await resolveAnyTraderCommission({
      amountPence: Math.round(laborAmount * 100),
      traderData: traderProfile,
      globalTiers,
      globalConfig,
      explicitCommissionRate:
        typeof acceptedQuote.appliedCommissionRate === "number" ? acceptedQuote.appliedCommissionRate : undefined,
      explicitCapGbp:
        typeof acceptedQuote.commissionCapGbp === "number" ? acceptedQuote.commissionCapGbp : undefined,
    });
    platformFee = Math.round(resolvedComm.platformFeePence) / 100;
  }

  const subtotal = Math.round((laborAmount + materialsAmount) * 100) / 100;
  const vatEvaluation = evaluateVatEligibility(traderProfile);
  const vatRate = vatEvaluation.eligible ? 20 : 0;
  const vatAmount = vatEvaluation.eligible ? Math.round(subtotal * 0.2 * 100) / 100 : 0;
  const totalAmount = Math.round((subtotal + vatAmount) * 100) / 100;

  const approvedVariations = Array.isArray(acceptedQuote.variations)
    ? acceptedQuote.variations.filter((v: any) => v?.status === "approved")
    : [];

  const invoiceNumber = `INV-${new Date().getFullYear()}-${cleanJobId.slice(-6).toUpperCase()}`;
  const dueDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  const verifiedBankDetails = isPro ? sanitizeOfficialBankDetails(traderProfile) : undefined;

  const invoiceRecord: Record<string, any> = {
    id: invoiceDocId,
    invoiceNumber,
    jobId: cleanJobId,
    jobTitle: jobData.title || "Trade Service",
    category: jobData.category || "General Trade",
    postcode: jobData.postcode || "UK",
    homeownerId,
    homeownerName: homeownerProfile.name || homeownerProfile.displayName || jobData.homeownerName || "Homeowner",
    homeownerEmail: homeownerProfile.email || jobData.homeownerEmail || "",
    homeownerAddress: jobData.address || jobData.postcode || "",
    traderId,
    tradespersonId: traderId,
    tradespersonName: traderProfile.name || traderProfile.displayName || traderProfile.businessName || "Tradesperson",
    tradespersonBusinessName:
      traderProfile.businessName || traderProfile.companyName || traderProfile.name || "Independent Tradesperson",
    tradespersonVatNumber: vatEvaluation.eligible ? vatEvaluation.vatNumber : "",
    vatRegistered: vatEvaluation.eligible,
    vatRate,
    tradespersonLogoUrl: traderProfile.photoURL || traderProfile.logoUrl || "",
    tradespersonPhone: traderProfile.phone || traderProfile.phoneNumber || "",
    ...(verifiedBankDetails ? { tradespersonBankDetails: verifiedBankDetails } : {}),
    tier: isPro ? "pro" : "free",
    status: jobIsPaid ? "paid" : "unpaid",
    paid: jobIsPaid,
    isPaid: jobIsPaid,
    ...(jobIsPaid ? { paidAt: jobData.paidAt || nowIso } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
    dueDate,
    laborAmount,
    materialsAmount,
    platformFee,
    subtotal,
    vatAmount,
    totalAmount,
    amount: totalAmount,
    quoteScope: rawScope,
    ...(approvedVariations.length > 0 ? { approvedVariations } : {}),
    isBrandedPro: isPro,
    notes: isPro
      ? (traderProfile.customInvoiceNotes || "Thank you for choosing a Verified AnyTrader Pro! Payment due within 14 days.")
      : "Automated standard invoice generated via AnyTrader Platform.",
  };

  await invoiceRef.set(invoiceRecord);
  return { id: invoiceDocId, invoice: invoiceRecord, created: true };
}
