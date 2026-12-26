/**
 * SERVER-AUTHORITATIVE SITE VISIT TO INVOICE — SPRINT 3 ENGINE
 *
 * Provides:
 * - Stripe Connect 1-Tap Pay Links (0% AnyTrader commission on private off-platform invoices)
 * - Capability-Token Public Invoice View & 1-Tap Checkout (constant-time token verification)
 * - Idempotent Stripe Webhook Fulfillment -> immutable `invoice_payments` ledger + auto-paid flip
 * - Branded Email & UK GDPR Consent-Gated Meta WhatsApp Delivery + Chaser Reminders
 * - Property Passport Maintenance History Sync (for both AnyTrader Jobs & consented Private Visits)
 */

import crypto from "crypto";
import admin from "firebase-admin";
import { z } from "zod";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import {
  normalizeUkPhoneE164,
  resolveSiteVisitActorContext,
} from "./siteVisitOperations.ts";

function round2(n: number): number {
  return Math.round(Number(n || 0) * 100) / 100;
}

function extractDocData(snap: any): Record<string, any> {
  if (!snap) return {};
  return (typeof snap.data === "function" ? snap.data() : snap.data) || {};
}

function getServerTimestamp(): any {
  try {
    return admin.firestore.FieldValue.serverTimestamp();
  } catch {
    return new Date().toISOString();
  }
}

function createId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`;
}

function hashKey(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function isJobLinkedInvoice(inv: Record<string, any>, docId: string): boolean {
  return Boolean(
    (typeof inv.jobId === "string" && inv.jobId.trim().length > 0) ||
      String(docId || "").startsWith("INV_")
  );
}

function safeTimingEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractOutwardPostcode(raw: string): string {
  const m = String(raw || "")
    .toUpperCase()
    .match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*\d[A-Z]{2}\b/);
  return m ? m[1] : "";
}

function normalizePostcodeCompact(raw: string): string {
  return String(raw || "").toUpperCase().replace(/\s+/g, "");
}

function resolveTraderConnectAccountId(ownerData: Record<string, any>): string {
  const acct = String(
    ownerData.stripeAccountId || ownerData.stripeConnectAccountId || ""
  ).trim();
  if (!acct || !acct.startsWith("acct_")) return "";
  const isReady = Boolean(
    ownerData.stripeChargesEnabled === true ||
      ownerData.stripeOnboardingComplete === true ||
      String(ownerData.stripeAccountStatus || "").toLowerCase() === "verified" ||
      String(ownerData.stripeAccountStatus || "").toLowerCase() === "active"
  );
  return isReady ? acct : "";
}

function resolveSafeOrigin(originUrl?: string): string {
  const raw = String(originUrl || process.env.APP_URL || "https://anytrader.app").trim();
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" || u.protocol === "http:") {
      return `${u.protocol}//${u.host}`;
    }
  } catch {
    // fallback below
  }
  return "https://anytrader.app";
}

// ---------------------------------------------------------------------------
// 1. Stripe Connect 1-Tap Pay Link (Private Site Visit Invoices)
// ---------------------------------------------------------------------------

async function createCheckoutSessionForSiteVisitInvoice(options: {
  db: any;
  stripe: any;
  invoiceId: string;
  invoice: Record<string, any>;
  ownerData: Record<string, any>;
  originUrl?: string;
}): Promise<{
  url: string;
  sessionId: string;
  amountDue: number;
  sharePortalUrl: string;
  mode: "stripe_connect" | "dev_mock";
}> {
  const { db, stripe, invoiceId, invoice, ownerData, originUrl } = options;

  if (isJobLinkedInvoice(invoice, invoiceId) || invoice.source !== "site_visit") {
    throw new ForbiddenError(
      "1-Tap Stripe Connect Pay Links are only available for private Site Visit invoices. Platform jobs are settled through AnyTrader Escrow."
    );
  }
  const status = String(invoice.status || "").toLowerCase();
  if (status === "void") {
    throw new BadRequestError("Voided invoices cannot be paid.");
  }
  if (invoice.paid === true || status === "paid") {
    throw new ConflictError("This invoice is already fully paid.");
  }
  if (invoice.approvalStatus === "pending_approval" || invoice.approvalStatus === "rejected") {
    throw new ForbiddenError("Approve this invoice in the Approval Queue before generating a payment link.");
  }

  const totalAmount = round2(Number(invoice.totalAmount ?? invoice.amount ?? 0));
  const amountPaid = round2(Number(invoice.amountPaid || 0));
  const remainingAmount = round2(Math.max(0, totalAmount - amountPaid));
  const remainingPence = Math.round(remainingAmount * 100);

  if (remainingPence < 50) {
    throw new BadRequestError("Remaining balance must be at least £0.50 to create an online card payment link.");
  }

  const origin = resolveSafeOrigin(originUrl);
  const shareToken = String(invoice.shareToken || "").trim();
  const sharePortalUrl = `${origin}/pay/invoice/${encodeURIComponent(invoiceId)}?token=${encodeURIComponent(shareToken)}`;
  const successUrl = `${sharePortalUrl}&paid=1`;
  const cancelUrl = `${sharePortalUrl}&cancelled=1`;
  const businessId = String(invoice.businessId || invoice.traderId || "").trim();
  const connectAccountId = resolveTraderConnectAccountId(ownerData);

  if (stripe) {
    if (!connectAccountId) {
      throw new ForbiddenError(
        "Complete Stripe Connect payout setup in Billing before generating 1-Tap Card Pay Links. You can still collect Bank Transfer or Cash and record payment manually."
      );
    }

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: "gbp",
            unit_amount: remainingPence,
            product_data: {
              name: `${invoice.invoiceNumber || "Invoice"} — ${String(invoice.title || "Trade Service").slice(0, 100)}`,
              description: `Issued by ${invoice.tradespersonBusinessName || invoice.traderName || "AnyTrader Specialist"}`,
            },
          },
          quantity: 1,
        },
      ],
      payment_intent_data: {
        // 0% AnyTrader commission on private off-platform Site Visit invoices
        application_fee_amount: 0,
        transfer_data: {
          destination: connectAccountId,
        },
        metadata: {
          type: "site_visit_invoice_payment",
          invoiceId,
          businessId,
          invoiceNumber: String(invoice.invoiceNumber || ""),
        },
      },
      metadata: {
        type: "site_visit_invoice_payment",
        invoiceId,
        businessId,
        invoiceNumber: String(invoice.invoiceNumber || ""),
        amountPence: String(remainingPence),
      },
      customer_email: invoice.clientEmail ? String(invoice.clientEmail) : undefined,
      success_url: successUrl,
      cancel_url: cancelUrl,
    });

    const nowIso = new Date().toISOString();
    await db.collection("invoices").doc(invoiceId).set(
      {
        paymentLinkUrl: session.url || sharePortalUrl,
        latestCheckoutSessionId: session.id,
        paymentLinkCreatedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    return {
      url: session.url || sharePortalUrl,
      sessionId: session.id,
      amountDue: remainingAmount,
      sharePortalUrl,
      mode: "stripe_connect",
    };
  }

  // Non-Stripe test/development fallback (explicitly gated on non-production)
  if (process.env.NODE_ENV === "production") {
    throw new ForbiddenError("Stripe payment processing is temporarily unavailable.");
  }
  const mockSessionId = `cs_mock_sv_${crypto.randomBytes(6).toString("hex")}`;
  const mockPayUrl = `${sharePortalUrl}&mockSessionId=${encodeURIComponent(mockSessionId)}`;
  const nowIso = new Date().toISOString();
  await db.collection("invoices").doc(invoiceId).set(
    {
      paymentLinkUrl: mockPayUrl,
      latestCheckoutSessionId: mockSessionId,
      paymentLinkCreatedAt: nowIso,
      updatedAt: nowIso,
    },
    { merge: true }
  );

  return {
    url: mockPayUrl,
    sessionId: mockSessionId,
    amountDue: remainingAmount,
    sharePortalUrl,
    mode: "dev_mock",
  };
}

export async function createSiteVisitPayLinkCommand(options: {
  db: any;
  stripe: any;
  uid: string;
  businessId?: string | null;
  invoiceId: string;
  originUrl?: string;
}): Promise<{
  url: string;
  sessionId: string;
  amountDue: number;
  sharePortalUrl: string;
  mode: "stripe_connect" | "dev_mock";
}> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "send_payment_links",
  });

  const cleanId = String(options.invoiceId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid invoiceId required.");

  const invSnap = await options.db.collection("invoices").doc(cleanId).get();
  if (!invSnap.exists) throw new NotFoundError("Invoice not found.");
  const invoice = extractDocData(invSnap);

  if (invoice.businessId !== ctx.businessId && invoice.traderId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this invoice.");
  }

  return createCheckoutSessionForSiteVisitInvoice({
    db: options.db,
    stripe: options.stripe,
    invoiceId: cleanId,
    invoice,
    ownerData: ctx.ownerData,
    originUrl: options.originUrl,
  });
}

// ---------------------------------------------------------------------------
// 2. Public Capability-Token Invoice View & Client 1-Tap Checkout
// ---------------------------------------------------------------------------

export async function getPublicSiteVisitInvoiceCommand(options: {
  db: any;
  invoiceId: string;
  token: string;
}): Promise<Record<string, any>> {
  const { db, invoiceId, token } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");

  const cleanId = String(invoiceId || "").trim();
  const cleanToken = String(token || "").trim();
  if (!cleanId || cleanId.includes("/") || cleanToken.length < 16) {
    throw new ForbiddenError("Invalid or missing invoice share token.");
  }

  const snap = await db.collection("invoices").doc(cleanId).get();
  if (!snap.exists) {
    throw new NotFoundError("Invoice not found or link has expired.");
  }
  const data = extractDocData(snap);
  const storedToken = String(data.shareToken || "").trim();
  if (!safeTimingEqual(cleanToken, storedToken)) {
    throw new ForbiddenError("Invalid or expired invoice link.");
  }

  if (String(data.status || "").toLowerCase() === "void") {
    throw new NotFoundError("This invoice has been voided by the tradesperson.");
  }
  if (data.approvalStatus === "pending_approval" || data.approvalStatus === "rejected") {
    throw new ForbiddenError("This invoice is still under office review and not yet finalized.");
  }

  const businessId = String(data.businessId || data.traderId || "").trim();
  const ownerSnap = businessId ? await db.collection("users").doc(businessId).get() : null;
  const ownerData = ownerSnap?.exists ? extractDocData(ownerSnap) : {};

  const totalAmount = round2(Number(data.totalAmount ?? data.amount ?? 0));
  const amountPaid = round2(Number(data.amountPaid || (data.paid ? totalAmount : 0)));
  const remainingAmount = round2(Math.max(0, totalAmount - amountPaid));
  const isPaid = data.paid === true || String(data.status || "").toLowerCase() === "paid" || remainingAmount <= 0;
  const connectAccountId = resolveTraderConnectAccountId(ownerData);
  const canPayOnline = Boolean(
    data.source === "site_visit" &&
      !isJobLinkedInvoice(data, cleanId) &&
      !isPaid &&
      remainingAmount >= 0.5 &&
      (connectAccountId || process.env.NODE_ENV !== "production")
  );

  // Strip internal cost/margin fields before returning to external client
  const publicLines = Array.isArray(data.lines)
    ? data.lines.map((l: any) => ({
        description: String(l.description || "Trade Service"),
        category: String(l.category || "service"),
        unit: String(l.unit || "each"),
        quantity: Number(l.quantity || 1),
        unitPrice: round2(Number(l.unitPrice || 0)),
        vatRate: Number(l.vatRate || 0),
        lineSubtotal: round2(Number(l.lineSubtotal || 0)),
        lineVat: round2(Number(l.lineVat || 0)),
        lineTotal: round2(Number(l.lineTotal || 0)),
      }))
    : [];

  const sr = data.serviceRecord
    ? {
        engineerName: String(data.serviceRecord.engineerName || ""),
        completedAt: data.serviceRecord.completedAt || null,
        workSummary: String(data.serviceRecord.workSummary || ""),
        photoCount: Number(data.serviceRecord.photoCount || 0),
        photos: Array.isArray(data.serviceRecord.photos)
          ? data.serviceRecord.photos.map((p: any) => ({
              kind: p.kind || "after",
              caption: p.caption || "",
              downloadUrl: p.downloadUrl || "",
              capturedAt: p.capturedAt || null,
            }))
          : [],
        signature: data.serviceRecord.signature
          ? {
              signerName: String(data.serviceRecord.signature.signerName || ""),
              signedAt: data.serviceRecord.signature.signedAt || null,
              downloadUrl: data.serviceRecord.signature.downloadUrl || "",
            }
          : null,
      }
    : null;

  return {
    id: cleanId,
    invoiceNumber: data.invoiceNumber || cleanId,
    source: data.source || "site_visit",
    title: String(data.title || "Trade Service Invoice"),
    status: isPaid ? "paid" : String(data.status || "unpaid"),
    paid: isPaid,
    dueDate: data.dueDate || null,
    createdAt: data.createdAt || null,
    paidAt: data.paidAt || null,
    traderBusinessName: String(data.tradespersonBusinessName || data.traderName || "AnyTrader Specialist"),
    traderPhone: String(data.tradespersonPhone || ""),
    traderVatNumber: data.vatRegistered ? String(data.tradespersonVatNumber || "") : "",
    vatRegistered: Boolean(data.vatRegistered),
    tradespersonBankDetails: data.tradespersonBankDetails || null,
    clientName: String(data.clientName || "Client"),
    clientArea: extractOutwardPostcode(data.clientAddress || data.postcode || ""),
    lines: publicLines,
    items: Array.isArray(data.items) ? data.items : [],
    subtotal: round2(Number(data.subtotal || 0)),
    vatAmount: round2(Number(data.vatAmount || 0)),
    vatRate: Number(data.vatRate || 0),
    totalAmount,
    amountPaid,
    remainingAmount,
    notes: String(data.notes || ""),
    serviceRecord: sr,
    canPayOnline,
  };
}

export async function createPublicSiteVisitCheckoutCommand(options: {
  db: any;
  stripe: any;
  invoiceId: string;
  token: string;
  originUrl?: string;
}): Promise<{
  url: string;
  sessionId: string;
  amountDue: number;
  sharePortalUrl: string;
  mode: "stripe_connect" | "dev_mock";
}> {
  const { db, stripe, invoiceId, token, originUrl } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");

  const cleanId = String(invoiceId || "").trim();
  const cleanToken = String(token || "").trim();
  if (!cleanId || cleanId.includes("/") || cleanToken.length < 16) {
    throw new ForbiddenError("Invalid or missing invoice share token.");
  }

  const snap = await db.collection("invoices").doc(cleanId).get();
  if (!snap.exists) throw new NotFoundError("Invoice not found.");
  const invoice = extractDocData(snap);
  if (!safeTimingEqual(cleanToken, String(invoice.shareToken || "").trim())) {
    throw new ForbiddenError("Invalid or expired invoice share token.");
  }

  const businessId = String(invoice.businessId || invoice.traderId || "").trim();
  const ownerSnap = businessId ? await db.collection("users").doc(businessId).get() : null;
  if (!ownerSnap?.exists) throw new NotFoundError("Issuing business account not found.");

  return createCheckoutSessionForSiteVisitInvoice({
    db,
    stripe,
    invoiceId: cleanId,
    invoice,
    ownerData: extractDocData(ownerSnap),
    originUrl,
  });
}

// ---------------------------------------------------------------------------
// 3. Idempotent Stripe Webhook Fulfillment for Site Visit Invoice Payments
// ---------------------------------------------------------------------------

export async function fulfillSiteVisitInvoicePaymentCommand(options: {
  db: any;
  invoiceId: string;
  sessionId: string;
  amountPaidPence: number;
  paymentIntentId?: string;
  eventId?: string;
}): Promise<{ idempotentReplay: boolean; invoice: Record<string, any>; payment: Record<string, any> }> {
  const { db, invoiceId, sessionId, amountPaidPence, paymentIntentId = "", eventId = "" } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!invoiceId || !sessionId) throw new BadRequestError("invoiceId and sessionId are required.");

  const invoiceRef = db.collection("invoices").doc(invoiceId);
  const paymentDocId = `stripe_${sessionId}`;
  const paymentRef = db.collection("invoice_payments").doc(paymentDocId);
  const nowIso = new Date().toISOString();

  let idempotentReplay = false;
  let updatedInvoice: Record<string, any> = {};
  let paymentRecord: Record<string, any> = {};
  let businessIdToNotify = "";

  await db.runTransaction(async (tx: any) => {
    const [invSnap, existingPaySnap] = await Promise.all([
      tx.get(invoiceRef),
      tx.get(paymentRef),
    ]);
    if (!invSnap.exists) throw new NotFoundError(`Site Visit invoice '${invoiceId}' not found.`);
    const existingInv = extractDocData(invSnap);

    if (existingPaySnap.exists) {
      idempotentReplay = true;
      paymentRecord = extractDocData(existingPaySnap);
      updatedInvoice = { id: invoiceId, ...existingInv };
      return;
    }

    const paidGbp = round2(Math.max(0, Number(amountPaidPence || 0)) / 100);
    const totalAmount = round2(Number(existingInv.totalAmount ?? existingInv.amount ?? 0));
    const prevPaid = round2(Number(existingInv.amountPaid || 0));
    const newAmountPaid = round2(Math.min(totalAmount, prevPaid + paidGbp));
    const isSettled = newAmountPaid >= round2(totalAmount - 0.005);

    businessIdToNotify = String(existingInv.businessId || existingInv.traderId || "");

    paymentRecord = {
      id: paymentDocId,
      businessId: businessIdToNotify,
      invoiceId,
      invoiceNumber: existingInv.invoiceNumber || invoiceId,
      amount: paidGbp,
      currency: "GBP",
      method: "stripe_pay_link",
      stripeCheckoutSessionId: sessionId,
      stripePaymentIntentId: paymentIntentId,
      stripeEventId: eventId,
      receivedAt: nowIso,
      createdAt: nowIso,
    };

    const patch: Record<string, any> = {
      amountPaid: newAmountPaid,
      paymentMethod: "stripe_pay_link",
      updatedAt: nowIso,
      ...(isSettled
        ? {
            status: "paid",
            paid: true,
            isPaid: true,
            paidAt: nowIso,
            payoutStatus: "stripe_settled",
            deliveryStatus: "paid",
          }
        : {
            status: "part_paid",
            paid: false,
            isPaid: false,
          }),
    };

    tx.set(paymentRef, paymentRecord);
    tx.set(invoiceRef, patch, { merge: true });
    updatedInvoice = { id: invoiceId, ...existingInv, ...patch };
  });

  if (!idempotentReplay && businessIdToNotify) {
    try {
      await db.collection("notifications").doc(createId("notif")).set({
        userId: businessIdToNotify,
        type: "site_visit_invoice_paid",
        title: `Invoice ${updatedInvoice.invoiceNumber || invoiceId} Paid Online!`,
        message: `${updatedInvoice.clientName || "Your client"} paid £${Number(paymentRecord.amount || 0).toFixed(2)} via Stripe Connect Pay Link.`,
        read: false,
        link: "/site-visits",
        createdAt: getServerTimestamp(),
      });
    } catch {
      // Non-fatal notification failure
    }

    // Enqueue automatic branded payment receipt email to the customer (idempotent per Stripe session)
    const customerEmail = String(updatedInvoice.clientEmail || "").trim().toLowerCase();
    if (customerEmail && customerEmail.includes("@")) {
      try {
        const receiptDocId = `sv_receipt_${sessionId}`;
        const remaining = round2(
          Math.max(
            0,
            Number(updatedInvoice.totalAmount ?? updatedInvoice.amount ?? 0) -
              Number(updatedInvoice.amountPaid || 0)
          )
        );
        const businessName = String(
          updatedInvoice.tradespersonBusinessName || updatedInvoice.traderName || "AnyTrader Specialist"
        );
        await db.collection("email_queue").doc(receiptDocId).set(
          {
            id: receiptDocId,
            type: "site_visit_payment_receipt",
            businessId: businessIdToNotify,
            invoiceId,
            invoiceNumber: updatedInvoice.invoiceNumber || invoiceId,
            to: customerEmail,
            subject: `Payment Receipt: Invoice ${updatedInvoice.invoiceNumber || invoiceId} (£${Number(paymentRecord.amount || 0).toFixed(2)}) — ${businessName}`,
            clientName: updatedInvoice.clientName || "Customer",
            businessName,
            amountPaid: Number(paymentRecord.amount || 0),
            totalPaidToDate: Number(updatedInvoice.amountPaid || 0),
            remainingBalance: remaining,
            paymentMethod: "Stripe Card Payment",
            paidAt: nowIso,
            status: "queued",
            createdAt: nowIso,
          },
          { merge: true }
        );
      } catch {
        // Non-fatal receipt email failure
      }
    }
  }

  return { idempotentReplay, invoice: updatedInvoice, payment: paymentRecord };
}

// ---------------------------------------------------------------------------
// 4. Branded Email & UK GDPR Consent-Gated WhatsApp Delivery + Reminders
//    (Audit AT-05: Canonical Consent Evaluator & Privacy-Preserving Audit)
// ---------------------------------------------------------------------------

export type SiteVisitWhatsAppPurpose = "invoice_delivery" | "invoice_reminder";

export interface WhatsAppConsentEvaluationResult {
  allowed: boolean;
  reason:
    | "active_consent"
    | "invalid_phone"
    | "withdrawn"
    | "purpose_not_consented"
    | "unresolved_legacy_conflict"
    | "no_consent";
  phoneHash: string | null;
  consentDocId: string | null;
}

/**
 * AT-05: Canonical UK GDPR WhatsApp consent evaluator keyed on (businessId, phoneE164, purpose).
 * - Explicit withdrawal ALWAYS overrides stale legacy customer.whatsappOptIn: true
 * - Stale legacy customer.whatsappOptIn: true without an authoritative whatsapp_consents doc
 *   fails closed as `unresolved_legacy_conflict` (never silently dispatches)
 * - Audit log entries strictly store phoneHash (never raw phone numbers or payment links/tokens)
 */
export async function evaluateSiteVisitWhatsAppConsent(options: {
  db: any;
  businessId: string;
  phoneRaw: string;
  customerId?: string | null;
  purpose: SiteVisitWhatsAppPurpose;
  invoiceId?: string | null;
  nowMs?: number;
}): Promise<WhatsAppConsentEvaluationResult> {
  const { db, businessId, phoneRaw, customerId, purpose, invoiceId, nowMs = Date.now() } = options;
  const phoneE164 = normalizeUkPhoneE164(phoneRaw || "");
  if (!phoneE164 || !businessId) {
    return {
      allowed: false,
      reason: "invalid_phone",
      phoneHash: null,
      consentDocId: null,
    };
  }

  const phoneHash = hashKey(phoneE164);
  const consentDocId = `${businessId}_${phoneHash}`;
  const nowIso = new Date(nowMs).toISOString();

  const [consentSnap, customerSnap] = await Promise.all([
    db.collection("whatsapp_consents").doc(consentDocId).get(),
    customerId
      ? db.collection("site_visit_customers").doc(String(customerId)).get()
      : Promise.resolve(null),
  ]);

  const hasConsentDoc = Boolean(consentSnap?.exists);
  const consentData = hasConsentDoc ? extractDocData(consentSnap) : null;
  const legacyFlag = Boolean(customerSnap?.exists && extractDocData(customerSnap).whatsappOptIn === true);

  let result: WhatsAppConsentEvaluationResult;

  if (hasConsentDoc && consentData) {
    const status = String(consentData.status || "").toLowerCase();
    if (status === "withdrawn" || status === "opted_out" || status === "revoked" || consentData.withdrawnAt) {
      result = { allowed: false, reason: "withdrawn", phoneHash, consentDocId };
    } else if (status === "opted_in" || status === "active") {
      const purposes: string[] = Array.isArray(consentData.purposes) ? consentData.purposes : [];
      if (purposes.length > 0 && !purposes.includes(purpose) && !purposes.includes("all")) {
        result = { allowed: false, reason: "purpose_not_consented", phoneHash, consentDocId };
      } else {
        result = { allowed: true, reason: "active_consent", phoneHash, consentDocId };
      }
    } else {
      result = { allowed: false, reason: "no_consent", phoneHash, consentDocId };
    }
  } else if (legacyFlag) {
    result = { allowed: false, reason: "unresolved_legacy_conflict", phoneHash, consentDocId };
  } else {
    result = { allowed: false, reason: "no_consent", phoneHash, consentDocId };
  }

  // Privacy-preserving consent audit record (strictly hashed phone, zero raw phone/email/tokens)
  try {
    await db.collection("whatsapp_consent_audit").add({
      businessId,
      invoiceId: invoiceId || null,
      customerId: customerId || null,
      phoneHash,
      consentDocId,
      purpose,
      allowed: result.allowed,
      reason: result.reason,
      legacyCustomerFlag: legacyFlag,
      evaluatedAt: nowIso,
    });
  } catch {
    // Non-fatal audit write
  }

  return result;
}

const SEND_INVOICE_SCHEMA = z
  .object({
    channel: z.enum(["email", "whatsapp", "both"]),
    recipientEmail: z.string().trim().email("Enter a valid recipient email").max(180).optional(),
    recipientPhone: z.string().trim().max(40).optional(),
    isReminder: z.boolean().optional().default(false),
    customMessage: z.string().trim().max(500).optional().default(""),
  })
  .strict();

export async function sendSiteVisitInvoiceCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  invoiceId: string;
  rawBody: unknown;
  originUrl?: string;
}): Promise<{
  success: true;
  invoiceId: string;
  payPortalUrl: string;
  dispatchedChannels: Array<"email" | "whatsapp">;
  deliveryStatus: string;
  reminderCount: number;
}> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "send_payment_links",
  });

  const cleanId = String(options.invoiceId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid invoiceId required.");

  const parsed = SEND_INVOICE_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const invRef = options.db.collection("invoices").doc(cleanId);
  const invSnap = await invRef.get();
  if (!invSnap.exists) throw new NotFoundError("Invoice not found.");
  const invoice = extractDocData(invSnap);

  if (invoice.businessId !== ctx.businessId && invoice.traderId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this invoice.");
  }
  if (isJobLinkedInvoice(invoice, cleanId) || invoice.source !== "site_visit") {
    throw new ForbiddenError("Only private Site Visit invoices can be dispatched via Site Visit Delivery.");
  }
  if (String(invoice.status || "").toLowerCase() === "void") {
    throw new BadRequestError("Voided invoices cannot be sent.");
  }
  if (invoice.approvalStatus === "pending_approval" || invoice.approvalStatus === "rejected") {
    throw new ForbiddenError("Approve this invoice in the Approval Queue before sending to the customer.");
  }

  const origin = resolveSafeOrigin(options.originUrl);
  const shareToken = String(invoice.shareToken || "").trim();
  const payPortalUrl = `${origin}/pay/invoice/${encodeURIComponent(cleanId)}?token=${encodeURIComponent(shareToken)}`;
  const nowIso = new Date().toISOString();
  const dispatchedChannels: Array<"email" | "whatsapp"> = [];

  const wantEmail = input.channel === "email" || input.channel === "both";
  const wantWhatsApp = input.channel === "whatsapp" || input.channel === "both";

  const targetEmail = String(input.recipientEmail || invoice.clientEmail || "").trim().toLowerCase();
  const targetPhoneE164 = normalizeUkPhoneE164(input.recipientPhone || invoice.clientPhone || "");

  if (wantEmail && !targetEmail) {
    throw new BadRequestError("A valid customer email address is required to send by email.");
  }
  if (wantWhatsApp) {
    if (!targetPhoneE164) {
      throw new BadRequestError("A valid UK or E.164 mobile number is required for WhatsApp delivery.");
    }
    // UK GDPR Consent Verification (AT-05: canonical evaluator with withdrawal precedence & legacy conflict blocking)
    const consentDecision = await evaluateSiteVisitWhatsAppConsent({
      db: options.db,
      businessId: ctx.businessId,
      phoneRaw: targetPhoneE164,
      customerId: invoice.customerId ? String(invoice.customerId) : null,
      purpose: input.isReminder ? "invoice_reminder" : "invoice_delivery",
      invoiceId: cleanId,
    });
    if (!consentDecision.allowed) {
      throw new ForbiddenError(
        `UK GDPR consent required — WhatsApp dispatch blocked (${consentDecision.reason}): Send by Email or record explicit active WhatsApp consent in the Customer Directory first.`
      );
    }
  }

  const totalDue = round2(
    Math.max(0, Number(invoice.totalAmount ?? invoice.amount ?? 0) - Number(invoice.amountPaid || 0))
  );
  const businessName = String(invoice.tradespersonBusinessName || invoice.traderName || "AnyTrader Specialist");

  if (wantEmail) {
    const emailDocId = createId("sv_mail");
    await options.db.collection("email_queue").doc(emailDocId).set({
      id: emailDocId,
      type: input.isReminder ? "site_visit_invoice_reminder" : "site_visit_invoice",
      businessId: ctx.businessId,
      invoiceId: cleanId,
      invoiceNumber: invoice.invoiceNumber || cleanId,
      to: targetEmail,
      subject: input.isReminder
        ? `Payment Reminder: Invoice ${invoice.invoiceNumber} (£${totalDue.toFixed(2)}) from ${businessName}`
        : `Invoice ${invoice.invoiceNumber} (£${totalDue.toFixed(2)}) from ${businessName}`,
      clientName: invoice.clientName || "Customer",
      amountDue: totalDue,
      dueDate: invoice.dueDate || "",
      payPortalUrl,
      customMessage: input.customMessage,
      status: "queued",
      createdByUid: ctx.uid,
      createdAt: nowIso,
    });
    dispatchedChannels.push("email");
  }

  if (wantWhatsApp) {
    const waDocId = createId("sv_wa");
    await options.db.collection("whatsapp_fallback_queue").doc(waDocId).set({
      id: waDocId,
      type: input.isReminder ? "site_visit_invoice_reminder" : "site_visit_invoice_sent",
      templateName: input.isReminder ? "anytrader_invoice_reminder" : "anytrader_invoice_issued",
      businessId: ctx.businessId,
      invoiceId: cleanId,
      invoiceNumber: invoice.invoiceNumber || cleanId,
      toPhoneE164: targetPhoneE164,
      clientName: invoice.clientName || "Customer",
      businessName,
      amountDue: totalDue,
      dueDate: invoice.dueDate || "",
      payPortalUrl,
      customMessage: input.customMessage,
      status: "queued",
      createdByUid: ctx.uid,
      createdAt: nowIso,
    });
    dispatchedChannels.push("whatsapp");
  }

  const prevHistory = Array.isArray(invoice.deliveryHistory) ? invoice.deliveryHistory : [];
  const nextReminderCount = Number(invoice.reminderCount || 0) + (input.isReminder ? 1 : 0);
  const nextDeliveryStatus = input.isReminder ? "reminded" : "sent";

  const deliveryEvent = {
    id: createId("deliv"),
    channels: dispatchedChannels,
    isReminder: input.isReminder,
    recipientEmail: wantEmail ? targetEmail : null,
    recipientPhoneE164: wantWhatsApp ? targetPhoneE164 : null,
    sentByUid: ctx.uid,
    sentByName: ctx.actorName,
    sentAt: nowIso,
  };

  await invRef.set(
    {
      deliveryStatus: nextDeliveryStatus,
      lastSentAt: nowIso,
      reminderCount: nextReminderCount,
      deliveryHistory: [...prevHistory.slice(-19), deliveryEvent],
      ...(wantEmail && !invoice.clientEmail ? { clientEmail: targetEmail } : {}),
      ...(wantWhatsApp && !invoice.clientPhone ? { clientPhone: targetPhoneE164 } : {}),
      updatedAt: nowIso,
    },
    { merge: true }
  );

  await options.db.collection("audit_logs").doc(createId("sv_send")).set({
    action: input.isReminder ? "site_visit_invoice_reminder_sent" : "site_visit_invoice_sent",
    businessId: ctx.businessId,
    actorUid: ctx.uid,
    invoiceId: cleanId,
    channels: dispatchedChannels,
    createdAt: getServerTimestamp(),
  });

  return {
    success: true,
    invoiceId: cleanId,
    payPortalUrl,
    dispatchedChannels,
    deliveryStatus: nextDeliveryStatus,
    reminderCount: nextReminderCount,
  };
}

// ---------------------------------------------------------------------------
// 5. Property Passport Maintenance History Sync
// ---------------------------------------------------------------------------

const SYNC_PASSPORT_SCHEMA = z
  .object({
    propertyId: z.string().trim().min(1).max(128).optional(),
    customerConsentConfirmed: z.boolean().optional().default(false),
  })
  .strict();

export async function syncSiteVisitToPropertyPassportCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  visitId: string;
  rawBody?: unknown;
}): Promise<{
  success: true;
  propertyId: string;
  maintenanceLogId: string;
  syncedAt: string;
}> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "create_site_visit",
  });

  const cleanVisitId = String(options.visitId || "").trim();
  if (!cleanVisitId || cleanVisitId.includes("/")) {
    throw new BadRequestError("Valid visitId required.");
  }

  const parsed = SYNC_PASSPORT_SCHEMA.safeParse(options.rawBody || {});
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const visitRef = options.db.collection("site_visits").doc(cleanVisitId);
  const visitSnap = await visitRef.get();
  if (!visitSnap.exists) throw new NotFoundError("Site visit not found.");
  const visit = extractDocData(visitSnap);

  if (visit.businessId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this site visit.");
  }
  if (visit.status !== "completed" && visit.status !== "invoiced") {
    throw new BadRequestError("Complete the site visit before syncing its service record to a Property Passport.");
  }

  let targetPropertyId = "";

  if (visit.anyTraderJobId) {
    const jobSnap = await options.db.collection("jobs").doc(String(visit.anyTraderJobId)).get();
    const jobData = jobSnap.exists ? extractDocData(jobSnap) : {};
    targetPropertyId = String(jobData.propertyId || "").trim();
    if (!targetPropertyId) {
      throw new BadRequestError("This AnyTrader job is not linked to a Property Passport.");
    }
  } else {
    targetPropertyId = String(input.propertyId || "").trim();
    if (!targetPropertyId || targetPropertyId.includes("/")) {
      throw new BadRequestError("Provide a valid Property Passport ID to sync a private site visit.");
    }
  }

  const propRef = options.db.collection("properties").doc(targetPropertyId);
  const propSnap = await propRef.get();
  if (!propSnap.exists) {
    throw new NotFoundError(`Property Passport '${targetPropertyId}' was not found.`);
  }
  const propData = extractDocData(propSnap);

  // Strict authorization for private visit sync: require postcode match + customer consent (or explicit authorization)
  if (!visit.anyTraderJobId) {
    const propPostcode = normalizePostcodeCompact(propData.postcode || "");
    const visitPostcode = normalizePostcodeCompact(visit.postcode || "");
    const authorizedTraders = Array.isArray(propData.authorizedTraders) ? propData.authorizedTraders : [];
    const isAuthorizedOnProperty =
      propData.ownerId === ctx.businessId || authorizedTraders.includes(ctx.businessId);
    const postcodeMatches = Boolean(propPostcode && visitPostcode && propPostcode === visitPostcode);

    if (!isAuthorizedOnProperty && !(postcodeMatches && input.customerConsentConfirmed)) {
      throw new ForbiddenError(
        "Syncing a private visit to a Property Passport requires matching postcode and confirmed homeowner consent."
      );
    }
  }

  const nowIso = new Date().toISOString();
  const maintenanceLogId = `sv_${cleanVisitId}`;
  const logRecord = {
    id: maintenanceLogId,
    propertyId: targetPropertyId,
    source: "site_visit_pro",
    siteVisitId: cleanVisitId,
    anyTraderJobId: visit.anyTraderJobId || null,
    linkedInvoiceId: visit.linkedInvoiceId || null,
    invoiceNumber: visit.invoiceNumber || null,
    businessId: ctx.businessId,
    businessName: String(ctx.ownerData.businessName || ctx.ownerData.name || "AnyTrader Trade Business"),
    engineerName: String(visit.engineerName || ctx.actorName),
    title: String(visit.title || "Site Visit Service"),
    workSummary: String(visit.workSummary || ""),
    photoCount: Array.isArray(visit.photos) ? visit.photos.length : 0,
    customerSignedBy: visit.signature?.signerName || null,
    completedAt: visit.completedAt || nowIso,
    syncedAt: nowIso,
  };

  await propRef.collection("maintenance_logs").doc(maintenanceLogId).set(logRecord, { merge: true });
  await propRef.set(
    {
      lastServiceDate: visit.completedAt || nowIso,
      lastServiceSummary: `${logRecord.title}: ${logRecord.workSummary}`.slice(0, 300),
      lastSiteVisitId: cleanVisitId,
      updatedAt: nowIso,
    },
    { merge: true }
  );

  await visitRef.set(
    {
      syncedPropertyId: targetPropertyId,
      propertyPassportSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    { merge: true }
  );

  return {
    success: true,
    propertyId: targetPropertyId,
    maintenanceLogId,
    syncedAt: nowIso,
  };
}

// ---------------------------------------------------------------------------
// 6. Automated Overdue Invoice Reminders Cron Worker & Outbox Consumer
//    (Audit AT-05 + AT-06: Transactional Reminder Cooldown & Deterministic Outbox)
// ---------------------------------------------------------------------------

export async function runSiteVisitOverdueRemindersCron(options: {
  db: any;
  originUrl?: string;
  nowMs?: number;
  cooldownDays?: number;
  maxAutoReminders?: number;
}): Promise<{
  executedCount: number;
  skippedCount: number;
  failedCount: number;
  remindedInvoiceIds: string[];
}> {
  const {
    db,
    originUrl,
    nowMs = Date.now(),
    cooldownDays = 7,
    maxAutoReminders = 3,
  } = options;
  if (!db) {
    return { executedCount: 0, skippedCount: 0, failedCount: 0, remindedInvoiceIds: [] };
  }

  const snap = await db
    .collection("invoices")
    .where("source", "==", "site_visit")
    .get();

  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const nowIso = new Date(nowMs).toISOString();
  const cooldownMs = cooldownDays * 24 * 60 * 60 * 1000;
  const origin = resolveSafeOrigin(originUrl);

  let executedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const remindedInvoiceIds: string[] = [];

  for (const docSnap of snap.docs || []) {
    try {
      const invoiceId = docSnap.id;
      const preInv = extractDocData(docSnap);

      if (
        isJobLinkedInvoice(preInv, invoiceId) ||
        preInv.paid === true ||
        ["paid", "void", "draft"].includes(String(preInv.status || "").toLowerCase()) ||
        preInv.approvalStatus === "pending_approval" ||
        preInv.approvalStatus === "rejected"
      ) {
        skippedCount += 1;
        continue;
      }

      const preDueDate = String(preInv.dueDate || "").slice(0, 10);
      if (!preDueDate || preDueDate >= todayIso) {
        skippedCount += 1;
        continue;
      }

      const businessId = String(preInv.businessId || preInv.traderId || "").trim();
      const targetEmail = String(preInv.clientEmail || "").trim().toLowerCase();
      const targetPhoneE164 = normalizeUkPhoneE164(preInv.clientPhone || "");

      let whatsappConsentAllowed = false;
      if (targetPhoneE164 && businessId) {
        const consentEval = await evaluateSiteVisitWhatsAppConsent({
          db,
          businessId,
          phoneRaw: targetPhoneE164,
          customerId: preInv.customerId ? String(preInv.customerId) : null,
          purpose: "invoice_reminder",
          invoiceId,
          nowMs,
        });
        whatsappConsentAllowed = consentEval.allowed;
      }

      const invRef = db.collection("invoices").doc(invoiceId);
      const txOutcome = await db.runTransaction(async (tx: any): Promise<"reminded" | "skipped"> => {
        const freshSnap = await tx.get(invRef);
        if (!freshSnap?.exists) return "skipped";
        const inv = extractDocData(freshSnap);

        if (
          isJobLinkedInvoice(inv, invoiceId) ||
          inv.paid === true ||
          ["paid", "void", "draft"].includes(String(inv.status || "").toLowerCase()) ||
          inv.approvalStatus === "pending_approval" ||
          inv.approvalStatus === "rejected"
        ) {
          return "skipped";
        }

        const dueDate = String(inv.dueDate || "").slice(0, 10);
        if (!dueDate || dueDate >= todayIso) {
          return "skipped";
        }

        const reminderCount = Number(inv.reminderCount || 0);
        if (reminderCount >= maxAutoReminders) {
          return "skipped";
        }

        const lastSentMs = inv.lastSentAt ? Date.parse(String(inv.lastSentAt)) : 0;
        if (Number.isFinite(lastSentMs) && lastSentMs > 0 && nowMs - lastSentMs < cooldownMs) {
          return "skipped";
        }

        const totalDue = round2(
          Math.max(0, Number(inv.totalAmount ?? inv.amount ?? 0) - Number(inv.amountPaid || 0))
        );
        if (totalDue <= 0) {
          return "skipped";
        }

        const nextSeq = reminderCount + 1;
        const shareToken = String(inv.shareToken || "").trim();
        const payPortalUrl = `${origin}/pay/invoice/${encodeURIComponent(invoiceId)}?token=${encodeURIComponent(shareToken)}`;
        const businessName = String(
          inv.tradespersonBusinessName || inv.traderName || "AnyTrader Specialist"
        );
        const dispatchedChannels: Array<"email" | "whatsapp"> = [];

        // AT-06: Deterministic outbox document IDs + providerDedupKey written atomically with invoice state
        if (targetEmail && targetEmail.includes("@")) {
          const mailId = `sv_rem_${invoiceId}_seq${nextSeq}_email`;
          tx.set(
            db.collection("email_queue").doc(mailId),
            {
              id: mailId,
              providerDedupKey: mailId,
              reminderSequence: nextSeq,
              type: "site_visit_invoice_reminder",
              automated: true,
              businessId,
              invoiceId,
              invoiceNumber: inv.invoiceNumber || invoiceId,
              to: targetEmail,
              subject: `Overdue Payment Reminder: Invoice ${inv.invoiceNumber || invoiceId} (£${totalDue.toFixed(2)}) from ${businessName}`,
              clientName: inv.clientName || "Customer",
              amountDue: totalDue,
              dueDate,
              payPortalUrl,
              status: "queued",
              createdAt: nowIso,
            },
            { merge: true }
          );
          dispatchedChannels.push("email");
        }

        if (targetPhoneE164 && businessId && whatsappConsentAllowed) {
          const waId = `sv_rem_${invoiceId}_seq${nextSeq}_whatsapp`;
          tx.set(
            db.collection("whatsapp_fallback_queue").doc(waId),
            {
              id: waId,
              providerDedupKey: waId,
              reminderSequence: nextSeq,
              type: "site_visit_invoice_reminder",
              automated: true,
              templateName: "anytrader_invoice_reminder",
              businessId,
              invoiceId,
              invoiceNumber: inv.invoiceNumber || invoiceId,
              toPhoneE164: targetPhoneE164,
              clientName: inv.clientName || "Customer",
              businessName,
              amountDue: totalDue,
              dueDate,
              payPortalUrl,
              status: "queued",
              createdAt: nowIso,
            },
            { merge: true }
          );
          dispatchedChannels.push("whatsapp");
        }

        if (dispatchedChannels.length === 0) {
          return "skipped";
        }

        const prevHistory = Array.isArray(inv.deliveryHistory) ? inv.deliveryHistory : [];
        tx.set(
          invRef,
          {
            deliveryStatus: "reminded",
            lastSentAt: nowIso,
            reminderCount: nextSeq,
            deliveryHistory: [
              ...prevHistory.slice(-19),
              {
                id: `deliv_rem_${invoiceId}_seq${nextSeq}`,
                channels: dispatchedChannels,
                isReminder: true,
                automated: true,
                sentAt: nowIso,
              },
            ],
            updatedAt: nowIso,
          },
          { merge: true }
        );

        return "reminded";
      });

      if (txOutcome === "reminded") {
        executedCount += 1;
        remindedInvoiceIds.push(invoiceId);
      } else {
        skippedCount += 1;
      }
    } catch {
      failedCount += 1;
    }
  }

  return { executedCount, skippedCount, failedCount, remindedInvoiceIds };
}

/**
 * AT-06: Authoritative Site Visit outbox consumer.
 * - Re-checks live invoice state before sending (suppresses paid/void invoices without calling provider)
 * - Re-evaluates UK GDPR WhatsApp consent immediately prior to dispatch (suppresses post-queue withdrawals)
 * - Handles uncertain transport failures cleanly and reconciles via `reconcileProviderStatus` without duplicate sends
 */
export async function dispatchSiteVisitOutboxItemCommand(options: {
  db: any;
  channel: "email" | "whatsapp";
  outboxId: string;
  sendAdapter: (item: Record<string, any>) => Promise<{
    status: "sent" | "failed" | "uncertain";
    providerMessageId?: string;
    error?: string;
  }>;
  reconcileProviderStatus?: (providerDedupKey: string) => Promise<"sent" | "not_sent" | "unknown">;
  nowMs?: number;
}): Promise<{
  outboxId: string;
  channel: "email" | "whatsapp";
  status:
    | "sent"
    | "failed"
    | "uncertain"
    | "suppressed_paid_or_void"
    | "suppressed_consent_withdrawn"
    | "already_terminal";
  providerMessageId?: string;
}> {
  const { db, channel, outboxId, sendAdapter, reconcileProviderStatus, nowMs = Date.now() } = options;
  const nowIso = new Date(nowMs).toISOString();
  const collectionName = channel === "email" ? "email_queue" : "whatsapp_fallback_queue";
  const outboxRef = db.collection(collectionName).doc(outboxId);

  const outboxSnap = await outboxRef.get();
  if (!outboxSnap?.exists) {
    throw new NotFoundError(`Outbox item '${outboxId}' not found in '${collectionName}'.`);
  }
  const item = extractDocData(outboxSnap);
  const currentStatus = String(item.status || "").toLowerCase();

  if (["sent", "suppressed_paid_or_void", "suppressed_consent_withdrawn"].includes(currentStatus)) {
    return { outboxId, channel, status: "already_terminal", providerMessageId: item.providerMessageId };
  }

  const dedupKey = String(item.providerDedupKey || outboxId);

  // If previously uncertain, reconcile provider status FIRST without sending a duplicate!
  if (currentStatus === "uncertain") {
    if (reconcileProviderStatus) {
      const reconciled = await reconcileProviderStatus(dedupKey);
      if (reconciled === "sent") {
        await outboxRef.set(
          { status: "sent", reconciledAt: nowIso, updatedAt: nowIso },
          { merge: true }
        );
        return { outboxId, channel, status: "sent" };
      }
      if (reconciled === "unknown") {
        return { outboxId, channel, status: "uncertain" };
      }
    } else {
      return { outboxId, channel, status: "uncertain" };
    }
  }

  // Re-check live invoice state before sending
  const invoiceId = String(item.invoiceId || "").trim();
  let invoiceData: Record<string, any> | null = null;
  if (invoiceId) {
    const invSnap = await db.collection("invoices").doc(invoiceId).get();
    if (invSnap?.exists) {
      invoiceData = extractDocData(invSnap);
      const invStatus = String(invoiceData.status || "").toLowerCase();
      const remaining = round2(
        Math.max(0, Number(invoiceData.totalAmount ?? invoiceData.amount ?? 0) - Number(invoiceData.amountPaid || 0))
      );
      if (
        invoiceData.paid === true ||
        ["paid", "void"].includes(invStatus) ||
        (Number(invoiceData.totalAmount ?? invoiceData.amount ?? 0) > 0 && remaining <= 0)
      ) {
        await outboxRef.set(
          { status: "suppressed_paid_or_void", suppressedAt: nowIso, updatedAt: nowIso },
          { merge: true }
        );
        return { outboxId, channel, status: "suppressed_paid_or_void" };
      }
    }
  }

  // Re-evaluate UK GDPR WhatsApp consent immediately before WhatsApp delivery
  if (channel === "whatsapp") {
    const businessId = String(item.businessId || invoiceData?.businessId || "").trim();
    const phoneRaw = String(item.toPhoneE164 || invoiceData?.clientPhone || "").trim();
    const consentCheck = await evaluateSiteVisitWhatsAppConsent({
      db,
      businessId,
      phoneRaw,
      customerId: invoiceData?.customerId ? String(invoiceData.customerId) : null,
      purpose: String(item.type || "").includes("reminder") ? "invoice_reminder" : "invoice_delivery",
      invoiceId: invoiceId || null,
      nowMs,
    });
    if (!consentCheck.allowed) {
      await outboxRef.set(
        {
          status: "suppressed_consent_withdrawn",
          suppressedReason: consentCheck.reason,
          suppressedAt: nowIso,
          updatedAt: nowIso,
        },
        { merge: true }
      );
      return { outboxId, channel, status: "suppressed_consent_withdrawn" };
    }
  }

  // Dispatch via isolated per-channel adapter
  try {
    const sendRes = await sendAdapter({ ...item, id: outboxId, providerDedupKey: dedupKey });
    if (sendRes.status === "sent") {
      await outboxRef.set(
        {
          status: "sent",
          providerMessageId: sendRes.providerMessageId || null,
          sentAt: nowIso,
          updatedAt: nowIso,
        },
        { merge: true }
      );
      return { outboxId, channel, status: "sent", providerMessageId: sendRes.providerMessageId };
    }
    if (sendRes.status === "uncertain") {
      await outboxRef.set(
        {
          status: "uncertain",
          lastError: sendRes.error || "Uncertain delivery state",
          updatedAt: nowIso,
        },
        { merge: true }
      );
      return { outboxId, channel, status: "uncertain" };
    }
    await outboxRef.set(
      {
        status: "failed",
        lastError: sendRes.error || "Delivery failed",
        failedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );
    return { outboxId, channel, status: "failed" };
  } catch (err: any) {
    await outboxRef.set(
      {
        status: "uncertain",
        lastError: err?.message || String(err),
        updatedAt: nowIso,
      },
      { merge: true }
    );
    return { outboxId, channel, status: "uncertain" };
  }
}

// ---------------------------------------------------------------------------
// 7. Stripe Metered Overage Usage Reporting (Paid Opt-In Subscribers Only)
// ---------------------------------------------------------------------------

export async function recordSiteVisitOverageUsage(options: {
  db: any;
  stripe: any;
  businessId: string;
  invoiceId: string;
  invoiceNumber: string;
  plan: string;
  overageRateGbp: number;
}): Promise<{ billed: boolean; reason?: string; stripeInvoiceItemId?: string }> {
  const { db, stripe, businessId, invoiceId, invoiceNumber, plan, overageRateGbp } = options;
  if (!db || !businessId || !invoiceId) {
    return { billed: false, reason: "missing_context" };
  }

  const ownerSnap = await db.collection("users").doc(businessId).get();
  if (!ownerSnap.exists) return { billed: false, reason: "owner_not_found" };
  const owner = extractDocData(ownerSnap);

  if (owner.siteVisitOverageEnabled !== true) {
    return { billed: false, reason: "overage_not_enabled" };
  }
  const customerId = String(owner.stripeCustomerId || "").trim();
  const subscriptionId = String(owner.siteVisitSubscriptionId || "").trim();
  const unitAmountPence = Math.round(Math.max(0, Number(overageRateGbp || 0)) * 100);
  if (!stripe || !customerId || !subscriptionId || unitAmountPence <= 0) {
    return { billed: false, reason: "stripe_billing_not_attached" };
  }

  const idempotencyKey = `sv_overage_${invoiceId}`;
  const item = await stripe.invoiceItems.create(
    {
      customer: customerId,
      subscription: subscriptionId,
      currency: "gbp",
      amount: unitAmountPence,
      description: `Site Visit Pro (${plan.toUpperCase()}) Overage Invoice — ${invoiceNumber}`,
      metadata: {
        type: "site_visit_overage",
        businessId,
        invoiceId,
        invoiceNumber,
      },
    },
    { idempotencyKey }
  );

  await db.collection("audit_logs").doc(createId("sv_overage")).set({
    action: "site_visit_overage_billed",
    businessId,
    invoiceId,
    invoiceNumber,
    amountGbp: round2(unitAmountPence / 100),
    stripeInvoiceItemId: item.id,
    createdAt: getServerTimestamp(),
  });

  return { billed: true, stripeInvoiceItemId: item.id };
}

// ---------------------------------------------------------------------------
// 8. Gold / Platinum Mid-Subscription Discount Auto-Sync
// ---------------------------------------------------------------------------

export async function reconcileSiteVisitTierDiscount(options: {
  db: any;
  stripe: any;
  uid: string;
  newCoreTier: string;
  goldDiscountPct?: number;
  platinumDiscountPct?: number;
}): Promise<{ updated: boolean; appliedDiscountPct: number; action: string }> {
  const {
    db,
    stripe,
    uid,
    newCoreTier,
    goldDiscountPct = 25,
    platinumDiscountPct = 40,
  } = options;

  if (!db || !uid) return { updated: false, appliedDiscountPct: 0, action: "noop" };
  const userRef = db.collection("users").doc(uid);
  const snap = await userRef.get();
  if (!snap.exists) return { updated: false, appliedDiscountPct: 0, action: "user_not_found" };
  const userData = extractDocData(snap);

  const tierNorm = String(newCoreTier || "payg").toLowerCase();
  const isPlatinum = tierNorm.includes("platinum");
  const isGold = !isPlatinum && tierNorm.includes("gold");

  // Case 1: User had Solo Included via Platinum, and Platinum ended -> lock included entitlement gracefully
  if (userData.siteVisitIncludedViaPlatinum === true && !isPlatinum) {
    await userRef.set(
      {
        siteVisitIncludedViaPlatinum: false,
        siteVisitStatus: "expired",
        hasSiteVisitAddon: false,
        siteVisitAppliedDiscountPct: isGold ? goldDiscountPct : 0,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
    return {
      updated: true,
      appliedDiscountPct: isGold ? goldDiscountPct : 0,
      action: "platinum_included_revoked",
    };
  }

  // Case 2: User has an active paid Site Visit Stripe subscription -> reconcile discount %
  const subId = String(userData.siteVisitSubscriptionId || "").trim();
  const activePaidStatus = String(userData.siteVisitStatus || "").toLowerCase();
  if (!subId || !["active", "trialing"].includes(activePaidStatus)) {
    return { updated: false, appliedDiscountPct: 0, action: "no_active_paid_sub" };
  }

  const targetDiscountPct = isPlatinum ? platinumDiscountPct : isGold ? goldDiscountPct : 0;
  const currentDiscountPct = Number(userData.siteVisitAppliedDiscountPct || 0);
  if (targetDiscountPct === currentDiscountPct) {
    return { updated: false, appliedDiscountPct: targetDiscountPct, action: "already_synced" };
  }

  if (stripe && stripe.subscriptions && typeof stripe.subscriptions.update === "function") {
    if (targetDiscountPct > 0 && stripe.coupons && typeof stripe.coupons.create === "function") {
      const coupon = await stripe.coupons.create({
        percent_off: targetDiscountPct,
        duration: "forever",
        name: isPlatinum
          ? `Platinum Enterprise Site Visit (${targetDiscountPct}% Off)`
          : `Gold Elite Site Visit (${targetDiscountPct}% Off)`,
      });
      await stripe.subscriptions.update(subId, {
        discounts: [{ coupon: coupon.id }],
        proration_behavior: "none",
      });
    } else {
      await stripe.subscriptions.update(subId, {
        discounts: [],
        proration_behavior: "none",
      });
    }
  }

  await userRef.set(
    {
      siteVisitAppliedDiscountPct: targetDiscountPct,
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );

  return {
    updated: true,
    appliedDiscountPct: targetDiscountPct,
    action: targetDiscountPct > 0 ? "discount_applied" : "discount_removed",
  };
}

