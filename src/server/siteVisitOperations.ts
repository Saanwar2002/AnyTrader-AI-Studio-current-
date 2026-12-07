/**
 * SERVER-AUTHORITATIVE SITE VISIT TO INVOICE OPERATIONS ENGINE (Sprint 2)
 *
 * Strictly scoped to AnyTrader Tradespeople & Trade Businesses ONLY.
 * Provides:
 * - Multi-seat tenant resolution & RBAC sub-role enforcement
 * - Customer Directory CRUD (private + linked AnyTrader homeowners, UK E.164, GDPR WhatsApp consent)
 * - Reusable Price Book CRUD with server-calculated profit margins
 * - Business Team Sub-Role Management with plan seat-cap enforcement & instant revocation
 * - Mobile Site Visit Capture lifecycle with strict Storage path validation
 * - Escrow-vs-Private Routing Guard (Zero Double-Billing on AnyTrader Escrow Jobs)
 * - Atomic sequential invoice numbering, HMRC VAT guard, and unified TradeOS `invoices` writes
 * - Office Approval Queue (approve/edit, reject, mandatory-reason void, immutable manual payments)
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
import { getDynamicFirestoreConfigs } from "./pricingCatalog.ts";
import {
  canSiteVisitRolePerform,
  evaluateSiteVisitAccess,
  isSiteVisitEligibleAccount,
  normalizeSiteVisitCompanySettings,
  type SiteVisitAccessEvaluation,
  type SiteVisitPermissionAction,
  type SiteVisitTeamRole,
} from "../lib/siteVisitEntitlements.ts";
import { evaluateVatEligibility } from "../lib/vatValidation.ts";
import { sanitizeOfficialBankDetails } from "./slice2MoneyFlowHelpers.ts";
import { createOrGetJobInvoiceCommand } from "./invoiceCreation.ts";
import { assertSiteVisitWritePermitted } from "./siteVisitFoundation.ts";
import type { CanonicalIdentity } from "./identity.ts";

// ---------------------------------------------------------------------------
// Helpers & Normalizers
// ---------------------------------------------------------------------------

function round2(n: number): number {
  return Math.round(Number(n || 0) * 100) / 100;
}

function round1(n: number): number {
  return Math.round(Number(n || 0) * 10) / 10;
}

function createDocId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`;
}

function getServerTimestamp(): any {
  try {
    return admin.firestore.FieldValue.serverTimestamp();
  } catch {
    return new Date().toISOString();
  }
}

function extractDocData(snap: any): Record<string, any> {
  if (!snap) return {};
  return (typeof snap.data === "function" ? snap.data() : snap.data) || {};
}

export function normalizeUkPhoneE164(raw?: string | null): string {
  const input = String(raw || "").trim();
  if (!input) return "";
  const stripped = input.replace(/[^\d+]/g, "");
  if (!stripped) return "";
  if (stripped.startsWith("+")) {
    const digits = stripped.slice(1).replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) return "";
    return `+${digits}`;
  }
  const digits = stripped.replace(/\D/g, "");
  if (digits.startsWith("00") && digits.length >= 12 && digits.length <= 17) {
    return `+${digits.slice(2)}`;
  }
  if (digits.startsWith("0") && digits.length >= 10 && digits.length <= 11) {
    return `+44${digits.slice(1)}`;
  }
  if (digits.startsWith("44") && digits.length >= 11 && digits.length <= 12) {
    return `+${digits}`;
  }
  return "";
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

function isJobLinkedInvoice(inv: Record<string, any>, docId: string): boolean {
  return Boolean(
    (typeof inv.jobId === "string" && inv.jobId.trim().length > 0) ||
      String(docId || "").startsWith("INV_")
  );
}

function validateVisitStoragePath(
  storagePath: string,
  businessId: string,
  visitId: string
): boolean {
  const expectedPrefix = `site_visits/${businessId}/${visitId}/`;
  if (!storagePath.startsWith(expectedPrefix)) return false;
  const remainder = storagePath.slice(expectedPrefix.length);
  if (!remainder || remainder.includes("..") || remainder.startsWith("/")) return false;
  return /^[A-Za-z0-9._/-]{1,180}$/.test(remainder);
}

function hashKey(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 24);
}

// ---------------------------------------------------------------------------
// Zod Validation Schemas
// ---------------------------------------------------------------------------

const CUSTOMER_CORE_SHAPE = {
  name: z.string().trim().min(1, "Customer name is required").max(160),
  companyName: z.string().trim().max(160),
  email: z.string().trim().email("Enter a valid email address").max(180).or(z.literal("")),
  phone: z.string().trim().max(40),
  billingAddress: z.string().trim().max(400),
  siteAddress: z.string().trim().max(400),
  postcode: z.string().trim().max(20),
  notes: z.string().trim().max(1000),
  customerType: z.enum(["private", "anytrader_homeowner"]),
  anyTraderHomeownerUid: z.string().trim().max(128),
  whatsappOptIn: z.boolean(),
  whatsappConsentSource: z.enum([
    "site_visit_form",
    "customer_directory",
    "written_agreement",
    "verbal_recorded",
  ]),
};

const CUSTOMER_CREATE_SCHEMA = z
  .object({
    name: CUSTOMER_CORE_SHAPE.name,
    companyName: CUSTOMER_CORE_SHAPE.companyName.optional().default(""),
    email: CUSTOMER_CORE_SHAPE.email.optional().default(""),
    phone: CUSTOMER_CORE_SHAPE.phone.optional().default(""),
    billingAddress: CUSTOMER_CORE_SHAPE.billingAddress.optional().default(""),
    siteAddress: CUSTOMER_CORE_SHAPE.siteAddress.optional().default(""),
    postcode: CUSTOMER_CORE_SHAPE.postcode.optional().default(""),
    notes: CUSTOMER_CORE_SHAPE.notes.optional().default(""),
    customerType: CUSTOMER_CORE_SHAPE.customerType.optional().default("private"),
    anyTraderHomeownerUid: CUSTOMER_CORE_SHAPE.anyTraderHomeownerUid.optional().default(""),
    whatsappOptIn: CUSTOMER_CORE_SHAPE.whatsappOptIn.optional().default(false),
    whatsappConsentSource: CUSTOMER_CORE_SHAPE.whatsappConsentSource
      .optional()
      .default("customer_directory"),
  })
  .strict();

const CUSTOMER_UPDATE_SCHEMA = z.object(CUSTOMER_CORE_SHAPE).partial().strict();

const PRICE_BOOK_CORE_SHAPE = {
  name: z.string().trim().min(1, "Item name is required").max(160),
  description: z.string().trim().max(400),
  sku: z.string().trim().max(40),
  category: z.enum(["labour", "parts", "service", "custom"]),
  unit: z.enum(["each", "hour", "day", "metre", "job"]),
  costPrice: z.number().min(0, "Cost price cannot be negative").max(500000),
  sellPrice: z.number().positive("Selling price must be greater than £0.00").max(500000),
  vatRate: z.union([z.literal(0), z.literal(5), z.literal(20)]),
};

const PRICE_BOOK_ITEM_SCHEMA = z
  .object({
    name: PRICE_BOOK_CORE_SHAPE.name,
    description: PRICE_BOOK_CORE_SHAPE.description.optional().default(""),
    sku: PRICE_BOOK_CORE_SHAPE.sku.optional().default(""),
    category: PRICE_BOOK_CORE_SHAPE.category.optional().default("service"),
    unit: PRICE_BOOK_CORE_SHAPE.unit.optional().default("each"),
    costPrice: PRICE_BOOK_CORE_SHAPE.costPrice.optional().default(0),
    sellPrice: PRICE_BOOK_CORE_SHAPE.sellPrice,
    vatRate: PRICE_BOOK_CORE_SHAPE.vatRate.optional().default(0),
  })
  .strict();

const PRICE_BOOK_UPDATE_SCHEMA = z.object(PRICE_BOOK_CORE_SHAPE).partial().strict();

const TEAM_MEMBER_UPSERT_SCHEMA = z
  .object({
    memberUid: z.string().trim().min(1).max(128).optional(),
    memberEmail: z.string().trim().email("Enter a valid AnyTrader user email").max(180).optional(),
    role: z.enum(["office_admin", "approver", "engineer", "accountant"]),
  })
  .strict()
  .refine((v) => Boolean(v.memberUid || v.memberEmail), {
    message: "Provide either memberUid or memberEmail to assign a team seat.",
  });

const SITE_VISIT_LINE_SCHEMA = z
  .object({
    id: z.string().trim().min(1).max(80).optional(),
    priceBookItemId: z.string().trim().max(120).optional().nullable(),
    description: z.string().trim().min(1, "Line description is required").max(260),
    category: z.enum(["labour", "parts", "service", "custom"]).optional().default("service"),
    unit: z.enum(["each", "hour", "day", "metre", "job"]).optional().default("each"),
    quantity: z.number().positive("Quantity must be greater than 0").max(10000),
    unitPrice: z.number().min(0, "Unit price cannot be negative").max(500000),
    costPrice: z.number().min(0).max(500000).optional().default(0),
    vatRate: z.union([z.literal(0), z.literal(5), z.literal(20)]).optional().default(0),
  })
  .strict();

const SITE_VISIT_PHOTO_SCHEMA = z
  .object({
    clientId: z.string().trim().min(1).max(80),
    storagePath: z.string().trim().min(1).max(300),
    downloadUrl: z.string().trim().max(1000).optional().default(""),
    kind: z.enum(["before", "during", "after", "part", "other"]).optional().default("after"),
    caption: z.string().trim().max(240).optional().default(""),
    sha256: z.string().trim().max(128).optional().default(""),
    capturedAt: z.string().trim().max(64).optional(),
  })
  .strict();

const SITE_VISIT_SIGNATURE_SCHEMA = z
  .object({
    signerName: z.string().trim().min(1, "Signer name is required").max(140),
    storagePath: z.string().trim().max(300).optional().default(""),
    downloadUrl: z.string().trim().max(1000).optional().default(""),
    dataUrl: z.string().max(260000).optional().default(""),
    sha256: z.string().trim().max(128).optional().default(""),
    signedAt: z.string().trim().max(64).optional(),
  })
  .strict()
  .nullable();

const CREATE_SITE_VISIT_SCHEMA = z
  .object({
    anyTraderJobId: z.string().trim().max(128).optional().nullable(),
    customerId: z.string().trim().max(128).optional().nullable(),
    customerName: z.string().trim().max(160).optional().default(""),
    customerEmail: z.string().trim().max(180).optional().default(""),
    customerPhone: z.string().trim().max(40).optional().default(""),
    siteAddress: z.string().trim().max(400).optional().default(""),
    postcode: z.string().trim().max(20).optional().default(""),
    title: z.string().trim().min(1, "Visit title is required").max(220),
    workSummary: z.string().trim().max(3000).optional().default(""),
    notes: z.string().trim().max(1200).optional().default(""),
    arrivedAt: z.string().trim().max(64).optional(),
    lines: z.array(SITE_VISIT_LINE_SCHEMA).max(50).optional().default([]),
  })
  .strict();

const UPDATE_SITE_VISIT_SCHEMA = z
  .object({
    title: z.string().trim().min(1).max(220).optional(),
    customerId: z.string().trim().max(128).optional().nullable(),
    customerName: z.string().trim().max(160).optional(),
    customerEmail: z.string().trim().max(180).optional(),
    customerPhone: z.string().trim().max(40).optional(),
    siteAddress: z.string().trim().max(400).optional(),
    postcode: z.string().trim().max(20).optional(),
    workSummary: z.string().trim().max(3000).optional(),
    notes: z.string().trim().max(1200).optional(),
    arrivedAt: z.string().trim().max(64).optional(),
    departedAt: z.string().trim().max(64).optional(),
    lines: z.array(SITE_VISIT_LINE_SCHEMA).max(50).optional(),
    photos: z.array(SITE_VISIT_PHOTO_SCHEMA).max(20).optional(),
    signature: SITE_VISIT_SIGNATURE_SCHEMA.optional(),
  })
  .strict();

const COMPLETE_SITE_VISIT_SCHEMA = z
  .object({
    workSummary: z.string().trim().max(3000).optional(),
    notes: z.string().trim().max(1200).optional(),
    departedAt: z.string().trim().max(64).optional(),
    dueDate: z.string().trim().max(40).optional(),
    lines: z.array(SITE_VISIT_LINE_SCHEMA).max(50).optional(),
    photos: z.array(SITE_VISIT_PHOTO_SCHEMA).max(20).optional(),
    signature: SITE_VISIT_SIGNATURE_SCHEMA.optional(),
  })
  .strict();

const APPROVE_INVOICE_SCHEMA = z
  .object({
    lines: z.array(SITE_VISIT_LINE_SCHEMA).min(1).max(50).optional(),
    notes: z.string().trim().max(1200).optional(),
    dueDate: z.string().trim().max(40).optional(),
  })
  .strict();

const REJECT_INVOICE_SCHEMA = z
  .object({
    rejectionNote: z.string().trim().min(3, "Provide a clear rejection note for the engineer").max(500),
  })
  .strict();

const VOID_INVOICE_SCHEMA = z
  .object({
    reason: z.string().trim().min(3, "A mandatory audit reason is required to void an invoice").max(400),
  })
  .strict();

const RECORD_PAYMENT_SCHEMA = z
  .object({
    amount: z.number().positive("Payment amount must be greater than £0.00").max(1000000),
    method: z.enum(["bank_transfer", "cash", "card", "cheque"]),
    reference: z.string().trim().max(120).optional().default(""),
    receivedAt: z.string().trim().max(64).optional(),
    note: z.string().trim().max(300).optional().default(""),
  })
  .strict();

// ---------------------------------------------------------------------------
// Actor Context & Permission Resolution
// ---------------------------------------------------------------------------

export interface SiteVisitActorContext {
  uid: string;
  actorName: string;
  businessId: string;
  role: SiteVisitTeamRole;
  ownerData: Record<string, any>;
  access: SiteVisitAccessEvaluation;
  globalConfig: Record<string, any> | null;
}

export async function resolveSiteVisitActorContext(options: {
  db: any;
  uid: string;
  requestedBusinessId?: string | null;
  requiredAction?: SiteVisitPermissionAction;
  nowMs?: number;
}): Promise<SiteVisitActorContext> {
  const { db, uid, requestedBusinessId, requiredAction, nowMs = Date.now() } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!uid) throw new ForbiddenError("Authentication required.");

  const targetBusinessId = String(requestedBusinessId || "").trim() || uid;
  const configs = await getDynamicFirestoreConfigs(db);

  if (targetBusinessId === uid) {
    const ownerSnap = await db.collection("users").doc(uid).get();
    if (!ownerSnap.exists) {
      throw new NotFoundError("User profile not found.");
    }
    const ownerData = extractDocData(ownerSnap);
    if (!isSiteVisitEligibleAccount(ownerData)) {
      throw new ForbiddenError(
        "Site Visit to Invoice is exclusively available to AnyTrader Tradespeople & Trade Businesses."
      );
    }
    const access = evaluateSiteVisitAccess(ownerData, configs.globalConfig, nowMs);
    const actorName = String(
      ownerData.displayName || ownerData.name || ownerData.businessName || "Business Owner"
    ).trim();

    const ctx: SiteVisitActorContext = {
      uid,
      actorName,
      businessId: uid,
      role: "owner",
      ownerData,
      access,
      globalConfig: configs.globalConfig,
    };
    if (requiredAction && !canSiteVisitRolePerform(ctx.role, requiredAction)) {
      throw new ForbiddenError(`Your Site Visit role (${ctx.role}) is not permitted to perform '${requiredAction}'.`);
    }
    return ctx;
  }

  // Team member acting under a trade business tenant
  const membershipDocId = `${targetBusinessId}_${uid}`;
  const [memberSnap, ownerSnap, actorSnap] = await Promise.all([
    db.collection("site_visit_team_members").doc(membershipDocId).get(),
    db.collection("users").doc(targetBusinessId).get(),
    db.collection("users").doc(uid).get(),
  ]);

  if (!memberSnap.exists) {
    throw new ForbiddenError("You are not an active team member of this Site Visit business workspace.");
  }
  const memberData = extractDocData(memberSnap);
  if (memberData.status !== "active" || memberData.businessId !== targetBusinessId || memberData.memberUid !== uid) {
    throw new ForbiddenError("Your team seat for this business workspace is inactive or revoked.");
  }
  if (!ownerSnap.exists) {
    throw new NotFoundError("Business workspace owner not found.");
  }
  const ownerData = extractDocData(ownerSnap);
  if (!isSiteVisitEligibleAccount(ownerData)) {
    throw new ForbiddenError("Target workspace is not an eligible AnyTrader trade business.");
  }

  const role = String(memberData.role || "").trim().toLowerCase() as SiteVisitTeamRole;
  const access = evaluateSiteVisitAccess(ownerData, configs.globalConfig, nowMs);
  const actorProfile = actorSnap.exists ? extractDocData(actorSnap) : {};
  const actorName = String(
    actorProfile.displayName || actorProfile.name || memberData.memberName || "Team Member"
  ).trim();

  const ctx: SiteVisitActorContext = {
    uid,
    actorName,
    businessId: targetBusinessId,
    role,
    ownerData,
    access,
    globalConfig: configs.globalConfig,
  };

  if (requiredAction && !canSiteVisitRolePerform(ctx.role, requiredAction)) {
    throw new ForbiddenError(`Your Site Visit role (${ctx.role}) is not permitted to perform '${requiredAction}'.`);
  }

  return ctx;
}

// ---------------------------------------------------------------------------
// Pricing & Totals Helper
// ---------------------------------------------------------------------------

export interface NormalizedSiteVisitLine {
  id: string;
  priceBookItemId: string | null;
  description: string;
  category: "labour" | "parts" | "service" | "custom";
  unit: "each" | "hour" | "day" | "metre" | "job";
  quantity: number;
  unitPrice: number;
  costPrice: number;
  vatRate: 0 | 5 | 20;
  lineSubtotal: number;
  lineVat: number;
  lineTotal: number;
  lineCost: number;
}

export function normalizeAndCalculateSiteVisitLines(rawLines: any[]): {
  lines: NormalizedSiteVisitLine[];
  subtotal: number;
  vatAmount: number;
  totalAmount: number;
  totalCost: number;
  grossMarginAmount: number;
  grossMarginPercent: number;
  effectiveVatRate: number;
  hasPositiveVat: boolean;
} {
  let subtotal = 0;
  let vatAmount = 0;
  let totalCost = 0;
  let hasPositiveVat = false;

  const lines: NormalizedSiteVisitLine[] = rawLines.map((raw, idx) => {
    const quantity = round2(Number(raw.quantity || 1));
    const unitPrice = round2(Number(raw.unitPrice || 0));
    const costPrice = round2(Number(raw.costPrice || 0));
    const vatRate = (Number(raw.vatRate) === 20 ? 20 : Number(raw.vatRate) === 5 ? 5 : 0) as 0 | 5 | 20;
    const lineSubtotal = round2(quantity * unitPrice);
    const lineVat = vatRate > 0 ? round2(lineSubtotal * (vatRate / 100)) : 0;
    const lineTotal = round2(lineSubtotal + lineVat);
    const lineCost = round2(quantity * costPrice);

    if (vatRate > 0) hasPositiveVat = true;
    subtotal = round2(subtotal + lineSubtotal);
    vatAmount = round2(vatAmount + lineVat);
    totalCost = round2(totalCost + lineCost);

    return {
      id: String(raw.id || `line_${idx + 1}_${crypto.randomBytes(3).toString("hex")}`),
      priceBookItemId: raw.priceBookItemId ? String(raw.priceBookItemId) : null,
      description: String(raw.description || "Trade Service").trim(),
      category: (["labour", "parts", "service", "custom"].includes(raw.category) ? raw.category : "service") as any,
      unit: (["each", "hour", "day", "metre", "job"].includes(raw.unit) ? raw.unit : "each") as any,
      quantity,
      unitPrice,
      costPrice,
      vatRate,
      lineSubtotal,
      lineVat,
      lineTotal,
      lineCost,
    };
  });

  const totalAmount = round2(subtotal + vatAmount);
  const grossMarginAmount = round2(subtotal - totalCost);
  const grossMarginPercent = subtotal > 0 ? round1((grossMarginAmount / subtotal) * 100) : 0;
  const effectiveVatRate = subtotal > 0 && vatAmount > 0 ? round1((vatAmount / subtotal) * 100) : 0;

  return {
    lines,
    subtotal,
    vatAmount,
    totalAmount,
    totalCost,
    grossMarginAmount,
    grossMarginPercent,
    effectiveVatRate,
    hasPositiveVat,
  };
}

// ---------------------------------------------------------------------------
// 1. Customer Directory Commands
// ---------------------------------------------------------------------------

export async function listSiteVisitCustomersCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
}): Promise<{ businessId: string; role: SiteVisitTeamRole; customers: Record<string, any>[] }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "read_price_book",
  });

  const snap = await options.db
    .collection("site_visit_customers")
    .where("businessId", "==", ctx.businessId)
    .get();

  const customers = (snap.docs || [])
    .map((d: any) => ({ id: d.id, ...extractDocData(d) }))
    .sort((a: any, b: any) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));

  return { businessId: ctx.businessId, role: ctx.role, customers };
}

export async function createSiteVisitCustomerCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  rawBody: unknown;
}): Promise<{ id: string; customer: Record<string, any> }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "create_site_visit",
  });

  const parsed = CUSTOMER_CREATE_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const phoneE164 = input.phone ? normalizeUkPhoneE164(input.phone) : "";
  if (input.phone && !phoneE164) {
    throw new BadRequestError("Phone number must be a valid UK or international E.164 phone number.");
  }

  const nowIso = new Date().toISOString();
  const id = createDocId("svc");
  const record: Record<string, any> = {
    id,
    businessId: ctx.businessId,
    name: input.name,
    companyName: input.companyName,
    email: input.email.toLowerCase(),
    phoneRaw: input.phone,
    phoneE164,
    billingAddress: input.billingAddress,
    siteAddress: input.siteAddress || input.billingAddress,
    postcode: input.postcode.toUpperCase(),
    notes: input.notes,
    customerType: input.customerType,
    anyTraderHomeownerUid: input.customerType === "anytrader_homeowner" ? input.anyTraderHomeownerUid : "",
    whatsappOptIn: Boolean(input.whatsappOptIn && phoneE164),
    whatsappConsentSource: input.whatsappOptIn && phoneE164 ? input.whatsappConsentSource : null,
    whatsappConsentCapturedAt: input.whatsappOptIn && phoneE164 ? nowIso : null,
    createdByUid: ctx.uid,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await options.db.collection("site_visit_customers").doc(id).set(record);

  if (record.whatsappOptIn && phoneE164) {
    const consentId = `${ctx.businessId}_${hashKey(phoneE164)}`;
    await options.db.collection("whatsapp_consents").doc(consentId).set({
      id: consentId,
      businessId: ctx.businessId,
      customerId: id,
      phoneE164,
      status: "opted_in",
      source: input.whatsappConsentSource,
      capturedByUid: ctx.uid,
      capturedAt: nowIso,
      updatedAt: nowIso,
    });
  }

  return { id, customer: record };
}

export async function updateSiteVisitCustomerCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  customerId: string;
  rawBody: unknown;
}): Promise<{ id: string; customer: Record<string, any> }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "create_site_visit",
  });

  const cleanId = String(options.customerId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid customerId required.");

  const parsed = CUSTOMER_UPDATE_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const ref = options.db.collection("site_visit_customers").doc(cleanId);
  const snap = await ref.get();
  if (!snap.exists) throw new NotFoundError("Customer record not found.");
  const existing = extractDocData(snap);
  if (existing.businessId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this customer record.");
  }

  const nowIso = new Date().toISOString();
  const patch: Record<string, any> = { updatedAt: nowIso };
  if (input.name !== undefined) patch.name = input.name;
  if (input.companyName !== undefined) patch.companyName = input.companyName;
  if (input.email !== undefined) patch.email = input.email.toLowerCase();
  if (input.billingAddress !== undefined) patch.billingAddress = input.billingAddress;
  if (input.siteAddress !== undefined) patch.siteAddress = input.siteAddress;
  if (input.postcode !== undefined) patch.postcode = input.postcode.toUpperCase();
  if (input.notes !== undefined) patch.notes = input.notes;

  let effectivePhoneE164 = String(existing.phoneE164 || "");
  if (input.phone !== undefined) {
    effectivePhoneE164 = input.phone ? normalizeUkPhoneE164(input.phone) : "";
    if (input.phone && !effectivePhoneE164) {
      throw new BadRequestError("Phone number must be a valid UK or international E.164 phone number.");
    }
    patch.phoneRaw = input.phone;
    patch.phoneE164 = effectivePhoneE164;
  }

  if (input.whatsappOptIn !== undefined) {
    const nextOptIn = Boolean(input.whatsappOptIn && effectivePhoneE164);
    patch.whatsappOptIn = nextOptIn;
    patch.whatsappConsentSource = nextOptIn ? (input.whatsappConsentSource || "customer_directory") : null;
    patch.whatsappConsentCapturedAt = nextOptIn ? nowIso : existing.whatsappConsentCapturedAt || null;
    if (!nextOptIn) {
      patch.whatsappRevokedAt = nowIso;
    }
    if (effectivePhoneE164) {
      const consentId = `${ctx.businessId}_${hashKey(effectivePhoneE164)}`;
      await options.db.collection("whatsapp_consents").doc(consentId).set(
        {
          id: consentId,
          businessId: ctx.businessId,
          customerId: cleanId,
          phoneE164: effectivePhoneE164,
          status: nextOptIn ? "opted_in" : "opted_out",
          source: input.whatsappConsentSource || "customer_directory",
          capturedByUid: ctx.uid,
          updatedAt: nowIso,
          ...(nextOptIn ? { capturedAt: nowIso } : { revokedAt: nowIso }),
        },
        { merge: true }
      );
    }
  }

  await ref.set(patch, { merge: true });
  return { id: cleanId, customer: { id: cleanId, ...existing, ...patch } };
}

// ---------------------------------------------------------------------------
// 2. Price Book Commands
// ---------------------------------------------------------------------------

export async function listPriceBookItemsCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  includeArchived?: boolean;
}): Promise<{ businessId: string; role: SiteVisitTeamRole; items: Record<string, any>[] }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "read_price_book",
  });

  const snap = await options.db
    .collection("price_book_items")
    .where("businessId", "==", ctx.businessId)
    .get();

  const items = (snap.docs || [])
    .map((d: any) => ({ id: d.id, ...extractDocData(d) }))
    .filter((item: any) => (options.includeArchived ? true : item.archived !== true))
    .sort((a: any, b: any) => String(a.name || "").localeCompare(String(b.name || "")));

  return { businessId: ctx.businessId, role: ctx.role, items };
}

export async function createPriceBookItemCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  rawBody: unknown;
}): Promise<{ id: string; item: Record<string, any> }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "edit_price_book",
  });

  const parsed = PRICE_BOOK_ITEM_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const costPrice = round2(input.costPrice);
  const sellPrice = round2(input.sellPrice);
  const marginAmount = round2(sellPrice - costPrice);
  const marginPercent = sellPrice > 0 ? round1((marginAmount / sellPrice) * 100) : 0;

  const nowIso = new Date().toISOString();
  const id = createDocId("pbi");
  const record: Record<string, any> = {
    id,
    businessId: ctx.businessId,
    name: input.name,
    description: input.description,
    sku: input.sku.toUpperCase(),
    category: input.category,
    unit: input.unit,
    costPrice,
    sellPrice,
    vatRate: input.vatRate,
    marginAmount,
    marginPercent,
    archived: false,
    createdByUid: ctx.uid,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await options.db.collection("price_book_items").doc(id).set(record);
  return { id, item: record };
}

export async function updatePriceBookItemCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  itemId: string;
  rawBody: unknown;
}): Promise<{ id: string; item: Record<string, any> }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "edit_price_book",
  });

  const cleanId = String(options.itemId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid itemId required.");

  const parsed = PRICE_BOOK_UPDATE_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const ref = options.db.collection("price_book_items").doc(cleanId);
  const snap = await ref.get();
  if (!snap.exists) throw new NotFoundError("Price Book item not found.");
  const existing = extractDocData(snap);
  if (existing.businessId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this Price Book item.");
  }

  const nextCost = input.costPrice !== undefined ? round2(input.costPrice) : round2(existing.costPrice || 0);
  const nextSell = input.sellPrice !== undefined ? round2(input.sellPrice) : round2(existing.sellPrice || 0);
  const marginAmount = round2(nextSell - nextCost);
  const marginPercent = nextSell > 0 ? round1((marginAmount / nextSell) * 100) : 0;

  const patch: Record<string, any> = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.sku !== undefined ? { sku: input.sku.toUpperCase() } : {}),
    ...(input.category !== undefined ? { category: input.category } : {}),
    ...(input.unit !== undefined ? { unit: input.unit } : {}),
    ...(input.vatRate !== undefined ? { vatRate: input.vatRate } : {}),
    costPrice: nextCost,
    sellPrice: nextSell,
    marginAmount,
    marginPercent,
    updatedAt: new Date().toISOString(),
  };

  await ref.set(patch, { merge: true });
  return { id: cleanId, item: { id: cleanId, ...existing, ...patch } };
}

export async function archivePriceBookItemCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  itemId: string;
}): Promise<{ id: string; archived: true }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "edit_price_book",
  });

  const cleanId = String(options.itemId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid itemId required.");

  const ref = options.db.collection("price_book_items").doc(cleanId);
  const snap = await ref.get();
  if (!snap.exists) throw new NotFoundError("Price Book item not found.");
  const existing = extractDocData(snap);
  if (existing.businessId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this Price Book item.");
  }

  const nowIso = new Date().toISOString();
  await ref.set({ archived: true, archivedAt: nowIso, updatedAt: nowIso }, { merge: true });
  return { id: cleanId, archived: true };
}

// ---------------------------------------------------------------------------
// 3. Team Sub-Role Management Commands
// ---------------------------------------------------------------------------

export async function listSiteVisitTeamMembersCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
}): Promise<{
  businessId: string;
  seatLimit: number;
  seatsUsed: number;
  members: Record<string, any>[];
}> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "read_price_book",
  });

  const snap = await options.db
    .collection("site_visit_team_members")
    .where("businessId", "==", ctx.businessId)
    .get();

  const activeMembers = (snap.docs || [])
    .map((d: any) => ({ id: d.id, ...extractDocData(d) }))
    .filter((m: any) => m.status === "active");

  const ownerRow = {
    id: `${ctx.businessId}_${ctx.businessId}`,
    businessId: ctx.businessId,
    memberUid: ctx.businessId,
    memberName: String(
      ctx.ownerData.displayName || ctx.ownerData.name || ctx.ownerData.businessName || "Business Owner"
    ),
    memberEmail: String(ctx.ownerData.email || ""),
    role: "owner" as SiteVisitTeamRole,
    status: "active",
    isOwner: true,
  };

  const seatLimit = Math.max(1, ctx.access.seatLimit || 1);
  return {
    businessId: ctx.businessId,
    seatLimit,
    seatsUsed: 1 + activeMembers.length,
    members: [ownerRow, ...activeMembers],
  };
}

export async function upsertSiteVisitTeamMemberCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  rawBody: unknown;
}): Promise<{ id: string; member: Record<string, any>; seatsUsed: number; seatLimit: number }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "manage_team",
  });

  const parsed = TEAM_MEMBER_UPSERT_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  // Resolve target AnyTrader user
  let targetUid = String(input.memberUid || "").trim();
  let targetProfile: Record<string, any> | null = null;

  if (targetUid) {
    const userSnap = await options.db.collection("users").doc(targetUid).get();
    if (!userSnap.exists) throw new NotFoundError("Target AnyTrader user account was not found.");
    targetProfile = extractDocData(userSnap);
  } else if (input.memberEmail) {
    const normalizedEmail = input.memberEmail.toLowerCase();
    const userQuery = await options.db
      .collection("users")
      .where("email", "==", normalizedEmail)
      .get();
    const match = (userQuery.docs || [])[0];
    if (!match) {
      throw new NotFoundError(
        `No AnyTrader account found for '${normalizedEmail}'. Ask your team member to sign up on AnyTrader first.`
      );
    }
    targetUid = match.id;
    targetProfile = extractDocData(match);
  }

  if (!targetUid || !targetProfile) {
    throw new BadRequestError("Unable to resolve team member account.");
  }
  if (targetUid === ctx.businessId) {
    throw new BadRequestError("The business owner already holds the Owner seat and cannot be reassigned.");
  }

  const membershipId = `${ctx.businessId}_${targetUid}`;
  const memberRef = options.db.collection("site_visit_team_members").doc(membershipId);
  const existingSnap = await memberRef.get();
  const isAlreadyActive = existingSnap.exists && extractDocData(existingSnap).status === "active";

  const existingMembersSnap = await options.db
    .collection("site_visit_team_members")
    .where("businessId", "==", ctx.businessId)
    .get();
  const activeCount = (existingMembersSnap.docs || []).filter(
    (d: any) => extractDocData(d).status === "active"
  ).length;

  const seatLimit = Math.max(1, ctx.access.seatLimit || 1);
  const projectedSeatsUsed = 1 + activeCount + (isAlreadyActive ? 0 : 1);

  if (projectedSeatsUsed > seatLimit) {
    throw new ForbiddenError(
      `Seat limit reached (${seatLimit} seat${seatLimit === 1 ? "" : "s"} on your ${ctx.access.activePlan.toUpperCase()} plan). Upgrade to Pro (3 seats) or Team (10 seats) to add more team members.`
    );
  }

  const nowIso = new Date().toISOString();
  const record: Record<string, any> = {
    id: membershipId,
    businessId: ctx.businessId,
    memberUid: targetUid,
    memberName: String(targetProfile.displayName || targetProfile.name || targetProfile.email || "Team Member"),
    memberEmail: String(targetProfile.email || input.memberEmail || "").toLowerCase(),
    role: input.role,
    status: "active",
    invitedByUid: ctx.uid,
    updatedAt: nowIso,
    createdAt: existingSnap.exists ? extractDocData(existingSnap).createdAt || nowIso : nowIso,
  };

  await memberRef.set(record, { merge: true });
  await options.db.collection("audit_logs").doc(createDocId("sv_team")).set({
    action: "site_visit_team_member_upserted",
    businessId: ctx.businessId,
    actorUid: ctx.uid,
    targetUid,
    role: input.role,
    createdAt: getServerTimestamp(),
  });

  return {
    id: membershipId,
    member: record,
    seatsUsed: projectedSeatsUsed,
    seatLimit,
  };
}

export async function removeSiteVisitTeamMemberCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  memberUid: string;
}): Promise<{ id: string; revoked: true }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "manage_team",
  });

  const cleanMemberUid = String(options.memberUid || "").trim();
  if (!cleanMemberUid || cleanMemberUid.includes("/")) {
    throw new BadRequestError("Valid memberUid required.");
  }
  if (cleanMemberUid === ctx.businessId) {
    throw new BadRequestError("Cannot revoke the business owner seat.");
  }

  const membershipId = `${ctx.businessId}_${cleanMemberUid}`;
  const ref = options.db.collection("site_visit_team_members").doc(membershipId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new NotFoundError("Team membership not found.");
  }

  const nowIso = new Date().toISOString();
  await ref.set(
    {
      status: "revoked",
      revokedAt: nowIso,
      revokedByUid: ctx.uid,
      updatedAt: nowIso,
    },
    { merge: true }
  );

  await options.db.collection("audit_logs").doc(createDocId("sv_team_rev")).set({
    action: "site_visit_team_member_revoked",
    businessId: ctx.businessId,
    actorUid: ctx.uid,
    targetUid: cleanMemberUid,
    createdAt: getServerTimestamp(),
  });

  return { id: membershipId, revoked: true };
}

// ---------------------------------------------------------------------------
// 4. Site Visit Capture Lifecycle + Escrow vs Private Routing Guard
// ---------------------------------------------------------------------------

async function verifyJobAssignedToBusiness(
  db: any,
  jobId: string,
  businessId: string
): Promise<{ jobData: Record<string, any>; acceptedQuote: Record<string, any> | null }> {
  const jobRef = db.collection("jobs").doc(jobId);
  const jobSnap = await jobRef.get();
  if (!jobSnap.exists) {
    throw new NotFoundError(`AnyTrader job '${jobId}' was not found.`);
  }
  const jobData = extractDocData(jobSnap);

  let acceptedQuote: Record<string, any> | null = null;
  if (jobData.acceptedQuoteId) {
    const qSnap = await jobRef.collection("quotes").doc(String(jobData.acceptedQuoteId)).get();
    if (qSnap.exists) {
      acceptedQuote = { id: qSnap.id, ...extractDocData(qSnap) };
    }
  }
  if (!acceptedQuote) {
    const quotesSnap = await jobRef.collection("quotes").where("status", "==", "accepted").get();
    if (quotesSnap?.docs?.length > 0) {
      const d = quotesSnap.docs[0];
      acceptedQuote = { id: d.id, ...extractDocData(d) };
    }
  }

  const assignedTraderId = String(
    acceptedQuote?.tradespersonId ||
      acceptedQuote?.traderId ||
      jobData.acceptedTradespersonId ||
      jobData.acceptedTraderId ||
      ""
  ).trim();

  if (!assignedTraderId || assignedTraderId !== businessId) {
    throw new ForbiddenError(
      "You can only link a Site Visit to an AnyTrader job that has been accepted and assigned to your trade business."
    );
  }

  return { jobData, acceptedQuote };
}

export async function listSiteVisitsCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
}): Promise<{ businessId: string; role: SiteVisitTeamRole; visits: Record<string, any>[] }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "read_price_book",
  });

  const snap = await options.db
    .collection("site_visits")
    .where("businessId", "==", ctx.businessId)
    .get();

  const visits = (snap.docs || [])
    .map((d: any) => ({ id: d.id, ...extractDocData(d) }))
    .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

  return { businessId: ctx.businessId, role: ctx.role, visits };
}

export async function createSiteVisitCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  rawBody: unknown;
  nowMs?: number;
}): Promise<{ id: string; visit: Record<string, any> }> {
  const { db, uid, businessId, rawBody, nowMs = Date.now() } = options;
  const ctx = await resolveSiteVisitActorContext({
    db,
    uid,
    requestedBusinessId: businessId,
    requiredAction: "create_site_visit",
    nowMs,
  });

  const parsed = CREATE_SITE_VISIT_SCHEMA.safeParse(rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const cleanJobId = String(input.anyTraderJobId || "").trim();
  const isEscrowJob = Boolean(cleanJobId);

  // For Private Visits, enforce quota/trial write lock upfront; for Escrow Service Records,
  // still require an entitled (non-expired) Site Visit subscription or active trial.
  if (!isEscrowJob) {
    await assertSiteVisitWritePermitted({ db, businessId: ctx.businessId, nowMs });
  } else if (!ctx.access.isEntitled) {
    const err = new Error(
      "Activate your 28-day free trial or Site Visit subscription to attach verified Site Visit service records."
    ) as Error & { statusCode?: number; code?: string };
    err.statusCode = 402;
    err.code = ctx.access.lockReason || "SITE_VISIT_LOCKED";
    throw err;
  }

  let customerId: string | null = input.customerId ? String(input.customerId).trim() : null;
  let customerName = input.customerName;
  let customerEmail = input.customerEmail.toLowerCase();
  let customerPhone = input.customerPhone ? normalizeUkPhoneE164(input.customerPhone) || input.customerPhone : "";
  let siteAddress = input.siteAddress;
  let postcode = input.postcode.toUpperCase();
  let homeownerId = "";

  if (isEscrowJob) {
    const { jobData } = await verifyJobAssignedToBusiness(db, cleanJobId, ctx.businessId);
    homeownerId = String(jobData.homeownerId || jobData.userId || jobData.ownerId || "").trim();
    customerName = customerName || String(jobData.homeownerName || "AnyTrader Homeowner");
    customerEmail = customerEmail || String(jobData.homeownerEmail || "").toLowerCase();
    siteAddress = siteAddress || String(jobData.address || jobData.location || jobData.postcode || "");
    postcode = postcode || String(jobData.postcode || "").toUpperCase();
  } else if (customerId) {
    const custSnap = await db.collection("site_visit_customers").doc(customerId).get();
    if (!custSnap.exists) throw new NotFoundError("Selected customer record was not found.");
    const cust = extractDocData(custSnap);
    if (cust.businessId !== ctx.businessId) {
      throw new ForbiddenError("You do not have access to the selected customer.");
    }
    customerName = customerName || String(cust.name || "");
    customerEmail = customerEmail || String(cust.email || "");
    customerPhone = customerPhone || String(cust.phoneE164 || cust.phoneRaw || "");
    siteAddress = siteAddress || String(cust.siteAddress || cust.billingAddress || "");
    postcode = postcode || String(cust.postcode || "");
  }

  if (!customerName.trim()) {
    throw new BadRequestError("Customer name is required (either select a Customer or enter a client name).");
  }

  const calc = normalizeAndCalculateSiteVisitLines(input.lines || []);
  const nowIso = new Date(nowMs).toISOString();
  const id = createDocId("sv");

  const visit: Record<string, any> = {
    id,
    businessId: ctx.businessId,
    billingMode: isEscrowJob ? "escrow_service_record" : "private_invoice",
    isEscrowJob,
    anyTraderJobId: isEscrowJob ? cleanJobId : null,
    homeownerId: isEscrowJob ? homeownerId : null,
    customerId: customerId || null,
    customerName: customerName.trim(),
    customerEmail,
    customerPhone,
    siteAddress,
    postcode,
    title: input.title,
    workSummary: input.workSummary,
    notes: input.notes,
    status: "in_progress",
    engineerUid: ctx.uid,
    engineerName: ctx.actorName,
    engineerRole: ctx.role,
    arrivedAt: input.arrivedAt || nowIso,
    departedAt: null,
    completedAt: null,
    photos: [],
    lines: calc.lines,
    subtotal: calc.subtotal,
    vatAmount: calc.vatAmount,
    totalAmount: calc.totalAmount,
    signature: null,
    linkedInvoiceId: null,
    invoiceNumber: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await db.collection("site_visits").doc(id).set(visit);
  return { id, visit };
}

export async function updateSiteVisitCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  visitId: string;
  rawBody: unknown;
}): Promise<{ id: string; visit: Record<string, any> }> {
  const { db, uid, businessId, visitId, rawBody } = options;
  const ctx = await resolveSiteVisitActorContext({
    db,
    uid,
    requestedBusinessId: businessId,
    requiredAction: "create_site_visit",
  });

  const cleanId = String(visitId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid visitId required.");

  const parsed = UPDATE_SITE_VISIT_SCHEMA.safeParse(rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const ref = db.collection("site_visits").doc(cleanId);
  const snap = await ref.get();
  if (!snap.exists) throw new NotFoundError("Site visit not found.");
  const existing = extractDocData(snap);
  if (existing.businessId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this site visit.");
  }
  if (existing.status === "invoiced" || existing.status === "completed") {
    throw new ConflictError("Completed or invoiced site visits are locked for audit integrity.");
  }

  const patch: Record<string, any> = { updatedAt: new Date().toISOString() };
  if (input.title !== undefined) patch.title = input.title;
  if (input.customerName !== undefined) patch.customerName = input.customerName;
  if (input.customerEmail !== undefined) patch.customerEmail = input.customerEmail.toLowerCase();
  if (input.customerPhone !== undefined) {
    patch.customerPhone = input.customerPhone
      ? normalizeUkPhoneE164(input.customerPhone) || input.customerPhone
      : "";
  }
  if (input.siteAddress !== undefined) patch.siteAddress = input.siteAddress;
  if (input.postcode !== undefined) patch.postcode = input.postcode.toUpperCase();
  if (input.workSummary !== undefined) patch.workSummary = input.workSummary;
  if (input.notes !== undefined) patch.notes = input.notes;
  if (input.arrivedAt !== undefined) patch.arrivedAt = input.arrivedAt;
  if (input.departedAt !== undefined) patch.departedAt = input.departedAt;

  if (input.photos !== undefined) {
    const seen = new Set<string>();
    const validatedPhotos = [];
    for (const p of input.photos) {
      if (!validateVisitStoragePath(p.storagePath, ctx.businessId, cleanId)) {
        throw new ForbiddenError("Invalid photo storage path outside this business visit tenant.");
      }
      if (seen.has(p.clientId)) continue;
      seen.add(p.clientId);
      validatedPhotos.push({
        ...p,
        capturedAt: p.capturedAt || new Date().toISOString(),
      });
    }
    patch.photos = validatedPhotos;
  }

  if (input.signature !== undefined) {
    if (input.signature === null) {
      patch.signature = null;
    } else {
      if (
        input.signature.storagePath &&
        !validateVisitStoragePath(input.signature.storagePath, ctx.businessId, cleanId)
      ) {
        throw new ForbiddenError("Invalid signature storage path outside this business visit tenant.");
      }
      if (
        input.signature.dataUrl &&
        !input.signature.dataUrl.startsWith("data:image/png;base64,")
      ) {
        throw new BadRequestError("Signature inline data must be a PNG data URL.");
      }
      patch.signature = {
        ...input.signature,
        signedAt: input.signature.signedAt || new Date().toISOString(),
      };
    }
  }

  if (input.lines !== undefined) {
    const calc = normalizeAndCalculateSiteVisitLines(input.lines);
    patch.lines = calc.lines;
    patch.subtotal = calc.subtotal;
    patch.vatAmount = calc.vatAmount;
    patch.totalAmount = calc.totalAmount;
  }

  await ref.set(patch, { merge: true });
  return { id: cleanId, visit: { id: cleanId, ...existing, ...patch } };
}

/**
 * Completes a Site Visit with strict Escrow-vs-Private Routing Guard:
 * - AnyTrader Escrow Job: attaches verified `serviceRecord` onto official `INV_{jobId}` + job doc;
 *   NEVER creates a competing duplicate invoice and NEVER consumes monthly Site Visit quota.
 * - Private Client Visit: atomically allocates sequential invoice number (`INV-0001`),
 *   increments usage counter, enforces HMRC VAT & trial/period caps, and creates a unified
 *   `source: "site_visit"` invoice in `invoices` (auto-approved for Owner/Office/Approver,
 *   or `pending_approval` draft for Field Engineers).
 */
export async function completeSiteVisitCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  visitId: string;
  rawBody?: unknown;
  nowMs?: number;
}): Promise<{
  mode: "escrow_service_record" | "private_invoice";
  visit: Record<string, any>;
  invoiceId: string;
  invoice: Record<string, any>;
  quotaConsumed: boolean;
}> {
  const { db, uid, businessId, visitId, rawBody = {}, nowMs = Date.now() } = options;
  const ctx = await resolveSiteVisitActorContext({
    db,
    uid,
    requestedBusinessId: businessId,
    requiredAction: "create_site_visit",
    nowMs,
  });

  const cleanId = String(visitId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid visitId required.");

  const parsed = COMPLETE_SITE_VISIT_SCHEMA.safeParse(rawBody || {});
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const visitRef = db.collection("site_visits").doc(cleanId);
  const visitSnap = await visitRef.get();
  if (!visitSnap.exists) throw new NotFoundError("Site visit not found.");
  const existing = extractDocData(visitSnap);
  if (existing.businessId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this site visit.");
  }

  // Idempotent return if already completed/invoiced
  if ((existing.status === "invoiced" || existing.status === "completed") && existing.linkedInvoiceId) {
    const invSnap = await db.collection("invoices").doc(String(existing.linkedInvoiceId)).get();
    return {
      mode: existing.billingMode === "escrow_service_record" ? "escrow_service_record" : "private_invoice",
      visit: { id: cleanId, ...existing },
      invoiceId: String(existing.linkedInvoiceId),
      invoice: invSnap.exists ? { id: invSnap.id, ...extractDocData(invSnap) } : {},
      quotaConsumed: false,
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  const workSummary = String(
    input.workSummary !== undefined ? input.workSummary : existing.workSummary || ""
  ).trim();
  if (!workSummary) {
    throw new BadRequestError("Work summary is required before completing a site visit.");
  }

  const notes = input.notes !== undefined ? input.notes : String(existing.notes || "");
  const departedAt = input.departedAt || existing.departedAt || nowIso;

  // Validate photos if supplied on completion
  let photos = Array.isArray(existing.photos) ? existing.photos : [];
  if (input.photos !== undefined) {
    const seen = new Set<string>();
    const validated = [];
    for (const p of input.photos) {
      if (!validateVisitStoragePath(p.storagePath, ctx.businessId, cleanId)) {
        throw new ForbiddenError("Invalid photo storage path outside this business visit tenant.");
      }
      if (seen.has(p.clientId)) continue;
      seen.add(p.clientId);
      validated.push({ ...p, capturedAt: p.capturedAt || nowIso });
    }
    photos = validated;
  }

  // Validate signature if supplied on completion
  let signature = existing.signature || null;
  if (input.signature !== undefined) {
    if (input.signature === null) {
      signature = null;
    } else {
      if (
        input.signature.storagePath &&
        !validateVisitStoragePath(input.signature.storagePath, ctx.businessId, cleanId)
      ) {
        throw new ForbiddenError("Invalid signature storage path outside this business visit tenant.");
      }
      if (
        input.signature.dataUrl &&
        !input.signature.dataUrl.startsWith("data:image/png;base64,")
      ) {
        throw new BadRequestError("Signature inline data must be a PNG data URL.");
      }
      signature = { ...input.signature, signedAt: input.signature.signedAt || nowIso };
    }
  }

  const serviceRecord = {
    visitId: cleanId,
    engineerUid: existing.engineerUid || ctx.uid,
    engineerName: existing.engineerName || ctx.actorName,
    arrivedAt: existing.arrivedAt || nowIso,
    departedAt,
    completedAt: nowIso,
    workSummary,
    photoCount: photos.length,
    photos: photos.map((p: any) => ({
      clientId: p.clientId,
      storagePath: p.storagePath,
      downloadUrl: p.downloadUrl || "",
      kind: p.kind || "after",
      caption: p.caption || "",
      capturedAt: p.capturedAt || nowIso,
    })),
    signature: signature
      ? {
          signerName: signature.signerName,
          storagePath: signature.storagePath || "",
          downloadUrl: signature.downloadUrl || "",
          signedAt: signature.signedAt || nowIso,
        }
      : null,
    recordedAt: nowIso,
  };

  // -------------------------------------------------------------------------
  // BRANCH A: ANYTRADER ESCROW JOB -> SERVICE RECORD ATTACHMENT ONLY
  // -------------------------------------------------------------------------
  const cleanJobId = String(existing.anyTraderJobId || "").trim();
  if (cleanJobId || existing.billingMode === "escrow_service_record") {
    if (!ctx.access.isEntitled) {
      const err = new Error(
        "Your Site Visit subscription or trial is not active."
      ) as Error & { statusCode?: number; code?: string };
      err.statusCode = 402;
      err.code = ctx.access.lockReason || "SITE_VISIT_LOCKED";
      throw err;
    }

    await verifyJobAssignedToBusiness(db, cleanJobId, ctx.businessId);

    const ownerIdentity: CanonicalIdentity = {
      uid: ctx.businessId,
      email: String(ctx.ownerData.email || ""),
      accountType: "service_provider",
      capabilities: ["tradesperson"],
      verification: {
        status: ctx.ownerData.isVerified ? "verified" : "unverified",
      },
      subscription: {
        tierId: String(ctx.ownerData.tierId || ctx.ownerData.tier || "payg"),
        status: String(ctx.ownerData.subscriptionStatus || "active"),
      },
    };

    // Ensure official INV_{jobId} exists without touching escrow amounts/fees
    const official = await createOrGetJobInvoiceCommand({
      db,
      identity: ownerIdentity,
      jobId: cleanJobId,
    });

    const invoiceRef = db.collection("invoices").doc(official.id);
    await invoiceRef.set(
      {
        businessId: ctx.businessId,
        siteVisitId: cleanId,
        serviceRecord,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    await db.collection("jobs").doc(cleanJobId).set(
      {
        latestSiteVisitId: cleanId,
        serviceRecordAttachedAt: nowIso,
        serviceRecordSummary: workSummary.slice(0, 500),
        updatedAt: nowIso,
      },
      { merge: true }
    );

    const completedVisitPatch = {
      status: "completed",
      billingMode: "escrow_service_record",
      workSummary,
      notes,
      departedAt,
      completedAt: nowIso,
      photos,
      signature,
      linkedInvoiceId: official.id,
      invoiceNumber: official.invoice.invoiceNumber || official.id,
      updatedAt: nowIso,
    };
    await visitRef.set(completedVisitPatch, { merge: true });

    await db.collection("audit_logs").doc(createDocId("sv_escrow")).set({
      action: "site_visit_escrow_service_record_attached",
      businessId: ctx.businessId,
      actorUid: ctx.uid,
      visitId: cleanId,
      jobId: cleanJobId,
      invoiceId: official.id,
      createdAt: getServerTimestamp(),
    });

    return {
      mode: "escrow_service_record",
      visit: { id: cleanId, ...existing, ...completedVisitPatch },
      invoiceId: official.id,
      invoice: { ...official.invoice, businessId: ctx.businessId, siteVisitId: cleanId, serviceRecord },
      quotaConsumed: false,
    };
  }

  // -------------------------------------------------------------------------
  // BRANCH B: PRIVATE / OFF-PLATFORM CLIENT -> UNIFIED SITE VISIT INVOICE
  // -------------------------------------------------------------------------
  await assertSiteVisitWritePermitted({ db, businessId: ctx.businessId, nowMs });

  const rawLines = input.lines !== undefined ? input.lines : Array.isArray(existing.lines) ? existing.lines : [];
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new BadRequestError("Add at least one billable line item before issuing a Site Visit invoice.");
  }

  const calc = normalizeAndCalculateSiteVisitLines(rawLines);
  if (!Number.isFinite(calc.subtotal) || calc.subtotal <= 0) {
    throw new BadRequestError("Invoice subtotal must be greater than £0.00.");
  }

  const vatEligibility = evaluateVatEligibility(ctx.ownerData);
  if (calc.hasPositiveVat && !vatEligibility.eligible) {
    throw new ForbiddenError(
      vatEligibility.reason ||
        "Verified HMRC UK VAT registration is required on your AnyTrader profile to charge VAT on Site Visit invoices."
    );
  }

  const companySettings = normalizeSiteVisitCompanySettings(
    ctx.ownerData.siteVisitCompanySettings,
    ctx.ownerData
  );

  let dueDate = new Date(nowMs + companySettings.paymentTermsDays * 24 * 60 * 60 * 1000)
    .toISOString()
    .split("T")[0];
  if (input.dueDate) {
    const datePart = input.dueDate.slice(0, 10);
    if (!isValidIsoCalendarDate(datePart)) {
      throw new BadRequestError("Due date must be a valid YYYY-MM-DD calendar date.");
    }
    dueDate = datePart;
  }

  const canAutoApprove = canSiteVisitRolePerform(ctx.role, "approve_send_void_invoice");
  const approvalStatus = canAutoApprove ? "approved" : "pending_approval";
  const invoiceStatus = canAutoApprove ? "unpaid" : "draft";

  const businessName =
    ctx.ownerData.businessName ||
    ctx.ownerData.companyName ||
    ctx.ownerData.displayName ||
    ctx.ownerData.name ||
    "TradeOS Specialist";
  const verifiedBankDetails = sanitizeOfficialBankDetails(ctx.ownerData);

  const invoiceRef = db.collection("invoices").doc();
  const invoiceId = invoiceRef.id;
  const shareToken = crypto.randomBytes(24).toString("hex");
  const ownerRef = db.collection("users").doc(ctx.businessId);
  const auditRef = db.collection("audit_logs").doc(createDocId("sv_inv"));

  let createdInvoice: Record<string, any> = {};
  let finalVisit: Record<string, any> = {};

  await db.runTransaction(async (tx: any) => {
    const [freshOwnerSnap, freshVisitSnap] = await Promise.all([
      tx.get(ownerRef),
      tx.get(visitRef),
    ]);

    if (!freshOwnerSnap.exists) throw new NotFoundError("Business account not found.");
    if (!freshVisitSnap.exists) throw new NotFoundError("Site visit not found.");

    const freshOwner = extractDocData(freshOwnerSnap);
    const freshVisit = extractDocData(freshVisitSnap);

    if (freshVisit.status === "invoiced" && freshVisit.linkedInvoiceId) {
      throw new ConflictError("This site visit has already been invoiced.");
    }

    const freshAccess = evaluateSiteVisitAccess(freshOwner, ctx.globalConfig, nowMs);
    if (!freshAccess.canCreateVisitOrInvoice) {
      const err = new Error(
        freshAccess.lockReason === "trial_cap_reached"
          ? `Trial invoice cap (${freshAccess.invoiceLimit}) reached. Upgrade to continue issuing Site Visit invoices.`
          : freshAccess.lockReason === "trial_expired"
          ? "Your 28-day Site Visit trial has expired."
          : "Monthly Site Visit invoice cap reached. Upgrade your plan or enable metered overage."
      ) as Error & { statusCode?: number; code?: string };
      err.statusCode = 402;
      err.code = freshAccess.lockReason || "SITE_VISIT_LOCKED";
      throw err;
    }

    const settings = normalizeSiteVisitCompanySettings(
      freshOwner.siteVisitCompanySettings,
      freshOwner
    );
    const seqNumber = settings.nextInvoiceNumber;
    const invoiceNumber = `${settings.invoicePrefix}${String(seqNumber).padStart(4, "0")}`;

    const usedBefore = Math.max(0, Math.floor(Number(freshOwner.siteVisitInvoicesCreatedThisPeriod || 0)));
    const usedAfter = usedBefore + 1;
    const isOverage = usedAfter > freshAccess.invoiceLimit;
    const overageBefore = Math.max(0, Math.floor(Number(freshOwner.siteVisitOverageInvoicesThisPeriod || 0)));

    createdInvoice = {
      id: invoiceId,
      invoiceNumber,
      source: "site_visit",
      shareToken,
      // Backward-compatible TradeOS fields (FinancialDashboardWidget, Tax, CSV, PDF)
      traderId: ctx.businessId,
      tradespersonId: ctx.businessId,
      businessId: ctx.businessId,
      traderName: businessName,
      tradespersonName: freshOwner.name || freshOwner.displayName || businessName,
      tradespersonBusinessName: businessName,
      tradespersonVatNumber: vatEligibility.eligible ? vatEligibility.vatNumber : "",
      tradespersonLogoUrl: freshOwner.photoURL || freshOwner.logoUrl || "",
      tradespersonPhone: freshOwner.phone || freshOwner.phoneNumber || "",
      vatRegistered: vatEligibility.eligible,
      isBrandedPro: true,
      tier: "pro",
      ...(verifiedBankDetails ? { tradespersonBankDetails: verifiedBankDetails } : {}),
      clientName: freshVisit.customerName || "Client",
      clientEmail: freshVisit.customerEmail || "",
      clientPhone: freshVisit.customerPhone || "",
      clientAddress: [freshVisit.siteAddress, freshVisit.postcode].filter(Boolean).join(", "),
      title: freshVisit.title || "Site Visit Service",
      notes: notes || settings.invoiceFooter || "",
      items: calc.lines.map((l) => ({
        description: `${l.description} (${l.quantity} ${l.unit} × £${l.unitPrice.toFixed(2)})`,
        amount: l.lineSubtotal,
      })),
      subtotal: calc.subtotal,
      vatAmount: calc.vatAmount,
      vatRate: calc.effectiveVatRate,
      amount: calc.totalAmount,
      totalAmount: calc.totalAmount,
      status: invoiceStatus,
      paid: false,
      isPaid: false,
      payoutTransferred: false,
      payoutStatus: invoiceStatus === "draft" ? "pending_approval" : "unpaid",
      dueDate,
      createdAt: nowIso,
      updatedAt: nowIso,
      // Site Visit Pro extended fields
      siteVisitId: cleanId,
      customerId: freshVisit.customerId || null,
      createdByUid: ctx.uid,
      createdByName: ctx.actorName,
      createdByRole: ctx.role,
      approvalStatus,
      approvedBy: canAutoApprove ? ctx.uid : null,
      approvedAt: canAutoApprove ? nowIso : null,
      rejectionNote: null,
      deliveryStatus: "not_sent",
      amountPaid: 0,
      lines: calc.lines,
      totalCost: calc.totalCost,
      grossMarginAmount: calc.grossMarginAmount,
      grossMarginPercent: calc.grossMarginPercent,
      serviceRecord,
      isOverageInvoice: isOverage,
    };

    const visitPatch = {
      status: "invoiced",
      billingMode: "private_invoice",
      workSummary,
      notes,
      departedAt,
      completedAt: nowIso,
      photos,
      signature,
      lines: calc.lines,
      subtotal: calc.subtotal,
      vatAmount: calc.vatAmount,
      totalAmount: calc.totalAmount,
      linkedInvoiceId: invoiceId,
      invoiceNumber,
      updatedAt: nowIso,
    };

    tx.update(ownerRef, {
      siteVisitInvoicesCreatedThisPeriod: usedAfter,
      ...(isOverage ? { siteVisitOverageInvoicesThisPeriod: overageBefore + 1 } : {}),
      siteVisitCompanySettings: {
        ...settings,
        nextInvoiceNumber: seqNumber + 1,
      },
      updatedAt: getServerTimestamp(),
    });

    tx.set(invoiceRef, createdInvoice);
    tx.set(visitRef, visitPatch, { merge: true });
    tx.set(auditRef, {
      action: "site_visit_invoice_created",
      businessId: ctx.businessId,
      actorUid: ctx.uid,
      actorRole: ctx.role,
      visitId: cleanId,
      invoiceId,
      invoiceNumber,
      approvalStatus,
      totalAmount: calc.totalAmount,
      isOverage,
      createdAt: getServerTimestamp(),
    });

    finalVisit = { id: cleanId, ...freshVisit, ...visitPatch };
  });

  // Notify business owner when a field engineer submits an invoice for office approval
  if (approvalStatus === "pending_approval" && ctx.uid !== ctx.businessId) {
    try {
      await db.collection("notifications").doc(createDocId("notif")).set({
        userId: ctx.businessId,
        type: "site_visit_approval_needed",
        title: `Invoice ${createdInvoice.invoiceNumber} awaiting approval`,
        message: `${ctx.actorName} completed site visit "${finalVisit.title}" (£${createdInvoice.totalAmount.toFixed(2)}) and submitted it to your Approval Queue.`,
        read: false,
        link: "/site-visits",
        createdAt: getServerTimestamp(),
      });
    } catch {
      // Non-fatal notification failure
    }
  }

  return {
    mode: "private_invoice",
    visit: finalVisit,
    invoiceId,
    invoice: createdInvoice,
    quotaConsumed: true,
  };
}

// ---------------------------------------------------------------------------
// 5. Office Approval Queue, Voiding & Manual Payments
// ---------------------------------------------------------------------------

export async function listSiteVisitInvoicesCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
}): Promise<{
  businessId: string;
  role: SiteVisitTeamRole;
  summary: {
    pendingApprovalCount: number;
    unpaidCount: number;
    paidCount: number;
    voidCount: number;
    outstandingTotal: number;
    paidTotal: number;
  };
  invoices: Record<string, any>[];
}> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "read_price_book",
  });

  const snap = await options.db
    .collection("invoices")
    .where("traderId", "==", ctx.businessId)
    .get();

  const invoices = (snap.docs || [])
    .map((d: any) => ({ id: d.id, ...extractDocData(d) }))
    .filter((inv: any) => inv.source === "site_visit" || Boolean(inv.siteVisitId))
    .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

  const summary = {
    pendingApprovalCount: 0,
    unpaidCount: 0,
    paidCount: 0,
    voidCount: 0,
    outstandingTotal: 0,
    paidTotal: 0,
  };

  for (const inv of invoices) {
    const status = String(inv.status || "").toLowerCase();
    const total = round2(Number(inv.totalAmount ?? inv.amount ?? 0));
    const paidAmt = round2(Number(inv.amountPaid || (inv.paid ? total : 0)));
    if (inv.approvalStatus === "pending_approval" && status !== "void") {
      summary.pendingApprovalCount += 1;
    } else if (status === "void") {
      summary.voidCount += 1;
    } else if (status === "paid" || inv.paid === true) {
      summary.paidCount += 1;
      summary.paidTotal = round2(summary.paidTotal + total);
    } else {
      summary.unpaidCount += 1;
      summary.outstandingTotal = round2(summary.outstandingTotal + Math.max(0, total - paidAmt));
    }
  }

  return { businessId: ctx.businessId, role: ctx.role, summary, invoices };
}

export async function approveSiteVisitInvoiceCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  invoiceId: string;
  rawBody?: unknown;
}): Promise<{ id: string; invoice: Record<string, any> }> {
  const { db, uid, businessId, invoiceId, rawBody = {} } = options;
  const ctx = await resolveSiteVisitActorContext({
    db,
    uid,
    requestedBusinessId: businessId,
    requiredAction: "approve_send_void_invoice",
  });

  const cleanId = String(invoiceId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid invoiceId required.");

  const parsed = APPROVE_INVOICE_SCHEMA.safeParse(rawBody || {});
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const ref = db.collection("invoices").doc(cleanId);
  const snap = await ref.get();
  if (!snap.exists) throw new NotFoundError("Invoice not found.");
  const existing = extractDocData(snap);

  if (existing.businessId !== ctx.businessId && existing.traderId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this invoice.");
  }
  if (isJobLinkedInvoice(existing, cleanId) || existing.source !== "site_visit") {
    throw new ForbiddenError("Only Site Visit private invoices can be modified in the Approval Queue.");
  }
  if (String(existing.status || "").toLowerCase() === "void") {
    throw new BadRequestError("Voided invoices cannot be approved.");
  }
  if (existing.paid === true || String(existing.status || "").toLowerCase() === "paid") {
    throw new BadRequestError("Paid invoices cannot be re-approved or edited.");
  }

  const nowIso = new Date().toISOString();
  const patch: Record<string, any> = {
    approvalStatus: "approved",
    approvedBy: ctx.uid,
    approvedAt: nowIso,
    rejectionNote: null,
    status: "unpaid",
    payoutStatus: "unpaid",
    updatedAt: nowIso,
  };

  if (input.notes !== undefined) patch.notes = input.notes;
  if (input.dueDate !== undefined) {
    const datePart = input.dueDate.slice(0, 10);
    if (!isValidIsoCalendarDate(datePart)) {
      throw new BadRequestError("Due date must be a valid YYYY-MM-DD calendar date.");
    }
    patch.dueDate = datePart;
  }

  if (input.lines) {
    const calc = normalizeAndCalculateSiteVisitLines(input.lines);
    if (calc.subtotal <= 0) {
      throw new BadRequestError("Invoice subtotal must be greater than £0.00.");
    }
    const vatEligibility = evaluateVatEligibility(ctx.ownerData);
    if (calc.hasPositiveVat && !vatEligibility.eligible) {
      throw new ForbiddenError(
        "Verified HMRC UK VAT registration is required to apply VAT to this invoice."
      );
    }
    patch.lines = calc.lines;
    patch.items = calc.lines.map((l) => ({
      description: `${l.description} (${l.quantity} ${l.unit} × £${l.unitPrice.toFixed(2)})`,
      amount: l.lineSubtotal,
    }));
    patch.subtotal = calc.subtotal;
    patch.vatAmount = calc.vatAmount;
    patch.vatRate = calc.effectiveVatRate;
    patch.amount = calc.totalAmount;
    patch.totalAmount = calc.totalAmount;
    patch.totalCost = calc.totalCost;
    patch.grossMarginAmount = calc.grossMarginAmount;
    patch.grossMarginPercent = calc.grossMarginPercent;
  }

  await ref.set(patch, { merge: true });
  await db.collection("audit_logs").doc(createDocId("sv_appr")).set({
    action: "site_visit_invoice_approved",
    businessId: ctx.businessId,
    actorUid: ctx.uid,
    invoiceId: cleanId,
    createdAt: getServerTimestamp(),
  });

  return { id: cleanId, invoice: { id: cleanId, ...existing, ...patch } };
}

export async function rejectSiteVisitInvoiceCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  invoiceId: string;
  rawBody: unknown;
}): Promise<{ id: string; invoice: Record<string, any> }> {
  const { db, uid, businessId, invoiceId, rawBody } = options;
  const ctx = await resolveSiteVisitActorContext({
    db,
    uid,
    requestedBusinessId: businessId,
    requiredAction: "approve_send_void_invoice",
  });

  const cleanId = String(invoiceId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid invoiceId required.");

  const parsed = REJECT_INVOICE_SCHEMA.safeParse(rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }

  const ref = db.collection("invoices").doc(cleanId);
  const snap = await ref.get();
  if (!snap.exists) throw new NotFoundError("Invoice not found.");
  const existing = extractDocData(snap);

  if (existing.businessId !== ctx.businessId && existing.traderId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this invoice.");
  }
  if (isJobLinkedInvoice(existing, cleanId) || existing.source !== "site_visit") {
    throw new ForbiddenError("Only Site Visit private invoices can be rejected in the Approval Queue.");
  }
  if (existing.paid === true || String(existing.status || "").toLowerCase() === "paid") {
    throw new BadRequestError("Paid invoices cannot be rejected.");
  }
  if (String(existing.status || "").toLowerCase() === "void") {
    throw new BadRequestError("Voided invoices cannot be rejected.");
  }

  const nowIso = new Date().toISOString();
  const patch = {
    approvalStatus: "rejected",
    status: "draft",
    payoutStatus: "rejected",
    rejectionNote: parsed.data.rejectionNote,
    rejectedBy: ctx.uid,
    rejectedAt: nowIso,
    updatedAt: nowIso,
  };

  await ref.set(patch, { merge: true });
  return { id: cleanId, invoice: { id: cleanId, ...existing, ...patch } };
}

export async function voidSiteVisitInvoiceCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  invoiceId: string;
  rawBody: unknown;
}): Promise<{ id: string; invoice: Record<string, any> }> {
  const { db, uid, businessId, invoiceId, rawBody } = options;
  const ctx = await resolveSiteVisitActorContext({
    db,
    uid,
    requestedBusinessId: businessId,
    requiredAction: "approve_send_void_invoice",
  });

  const cleanId = String(invoiceId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid invoiceId required.");

  const parsed = VOID_INVOICE_SCHEMA.safeParse(rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }

  const ref = db.collection("invoices").doc(cleanId);
  const snap = await ref.get();
  if (!snap.exists) throw new NotFoundError("Invoice not found.");
  const existing = extractDocData(snap);

  if (existing.businessId !== ctx.businessId && existing.traderId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this invoice.");
  }
  if (isJobLinkedInvoice(existing, cleanId)) {
    throw new ForbiddenError("Official AnyTrader escrow job invoices cannot be voided manually.");
  }
  if (
    existing.paid === true ||
    existing.isPaid === true ||
    String(existing.status || "").toLowerCase() === "paid" ||
    Number(existing.amountPaid || 0) > 0
  ) {
    throw new ForbiddenError(
      "Paid or partially paid invoices cannot be voided for UK accounting audit compliance."
    );
  }

  const nowIso = new Date().toISOString();
  const patch = {
    status: "void",
    paid: false,
    isPaid: false,
    payoutStatus: "void",
    voidReason: parsed.data.reason,
    voidedBy: ctx.uid,
    voidedAt: nowIso,
    updatedAt: nowIso,
  };

  await ref.set(patch, { merge: true });
  await db.collection("audit_logs").doc(createDocId("sv_void")).set({
    action: "site_visit_invoice_voided",
    businessId: ctx.businessId,
    actorUid: ctx.uid,
    invoiceId: cleanId,
    reason: parsed.data.reason,
    createdAt: getServerTimestamp(),
  });

  return { id: cleanId, invoice: { id: cleanId, ...existing, ...patch } };
}

export async function recordSiteVisitManualPaymentCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  invoiceId: string;
  rawBody: unknown;
}): Promise<{ payment: Record<string, any>; invoice: Record<string, any> }> {
  const { db, uid, businessId, invoiceId, rawBody } = options;
  const ctx = await resolveSiteVisitActorContext({
    db,
    uid,
    requestedBusinessId: businessId,
    requiredAction: "approve_send_void_invoice",
  });

  const cleanId = String(invoiceId || "").trim();
  if (!cleanId || cleanId.includes("/")) throw new BadRequestError("Valid invoiceId required.");

  const parsed = RECORD_PAYMENT_SCHEMA.safeParse(rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  const invoiceRef = db.collection("invoices").doc(cleanId);
  const paymentId = createDocId("invpay");
  const paymentRef = db.collection("invoice_payments").doc(paymentId);
  const nowIso = new Date().toISOString();

  let createdPayment: Record<string, any> = {};
  let updatedInvoice: Record<string, any> = {};

  await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(invoiceRef);
    if (!snap.exists) throw new NotFoundError("Invoice not found.");
    const existing = extractDocData(snap);

    if (existing.businessId !== ctx.businessId && existing.traderId !== ctx.businessId) {
      throw new ForbiddenError("You do not have access to this invoice.");
    }
    if (isJobLinkedInvoice(existing, cleanId)) {
      throw new ForbiddenError(
        "Escrow job invoices are settled automatically via AnyTrader Stripe Escrow and cannot record manual payments."
      );
    }
    if (String(existing.status || "").toLowerCase() === "void") {
      throw new BadRequestError("Cannot record a payment against a voided invoice.");
    }
    if (existing.approvalStatus === "pending_approval" || existing.approvalStatus === "rejected") {
      throw new BadRequestError("Approve the invoice before recording customer payments.");
    }

    const totalAmount = round2(Number(existing.totalAmount ?? existing.amount ?? 0));
    const alreadyPaid = round2(Number(existing.amountPaid || 0));
    const remaining = round2(Math.max(0, totalAmount - alreadyPaid));
    const paymentAmt = round2(input.amount);

    if (remaining <= 0 || existing.paid === true) {
      throw new ConflictError("This invoice is already fully paid.");
    }
    if (paymentAmt > round2(remaining + 0.01)) {
      throw new BadRequestError(
        `Payment (£${paymentAmt.toFixed(2)}) exceeds the remaining invoice balance (£${remaining.toFixed(2)}).`
      );
    }

    const newAmountPaid = round2(Math.min(totalAmount, alreadyPaid + paymentAmt));
    const isNowSettled = newAmountPaid >= round2(totalAmount - 0.005);

    createdPayment = {
      id: paymentId,
      businessId: ctx.businessId,
      invoiceId: cleanId,
      invoiceNumber: existing.invoiceNumber || cleanId,
      amount: paymentAmt,
      currency: "GBP",
      method: input.method,
      reference: input.reference,
      note: input.note,
      receivedAt: input.receivedAt || nowIso,
      recordedByUid: ctx.uid,
      recordedByName: ctx.actorName,
      createdAt: nowIso,
    };

    const patch: Record<string, any> = {
      amountPaid: newAmountPaid,
      paymentMethod: input.method,
      updatedAt: nowIso,
      ...(isNowSettled
        ? {
            status: "paid",
            paid: true,
            isPaid: true,
            paidAt: input.receivedAt || nowIso,
            payoutStatus: "manual_settled",
          }
        : {
            status: "part_paid",
            paid: false,
            isPaid: false,
          }),
    };

    tx.set(paymentRef, createdPayment);
    tx.set(invoiceRef, patch, { merge: true });
    updatedInvoice = { id: cleanId, ...existing, ...patch };
  });

  return { payment: createdPayment, invoice: updatedInvoice };
}
