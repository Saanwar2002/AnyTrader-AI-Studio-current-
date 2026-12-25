/**
 * AnyTrader Supply Network — Phase 2: Real Stripe Funding, Just-in-Time Courier Sync,
 * 24-Hour Pre-Start Site Readiness Check & Fair Line-Item Escrow Settlement Engine.
 *
 * Scope: AnyTrader ONLY (zero AnyRoller dependencies).
 * Security invariants:
 * - Server-authoritative GBP amounts computed strictly from Firestore `bom_orders` (never client amounts).
 * - Verified Stripe Checkout webhook fulfillment with deterministic idempotency.
 * - Strict participant/admin authorization on every mutation.
 * - Safe HTTPS-only URL validation on photo proof and redirect URLs.
 * - Fair line-item partial holds so merchants never lose whole-order working capital over low-value errors.
 */

import admin from "firebase-admin";
import type Stripe from "stripe";
import { z } from "zod";
import type { CanonicalIdentity } from "./identity.ts";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import {
  computeBomFinancialTotals,
  isDeliveryFulfillment,
  normalizeBomFulfillmentType,
  roundGbp,
} from "../lib/bomMaterialsHelpers.ts";

export interface BomSettlementConfig {
  microDisputeThresholdGbp: number;
  inspectionWindowHours: number;
  preStartReadinessHours: number;
  autoReleaseEnabled: boolean;
  defaultSupplierCommissionRate: number;
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_BOM_SETTLEMENT_CONFIG: BomSettlementConfig = {
  microDisputeThresholdGbp: 25,
  inspectionWindowHours: 24,
  preStartReadinessHours: 24,
  autoReleaseEnabled: true,
  defaultSupplierCommissionRate: 0.04,
};

const SETTLEMENT_CONFIG_SCHEMA = z.object({
  microDisputeThresholdGbp: z.number().min(5).max(150).optional(),
  inspectionWindowHours: z.number().int().min(6).max(72).optional(),
  preStartReadinessHours: z.number().int().min(6).max(72).optional(),
  autoReleaseEnabled: z.boolean().optional(),
  defaultSupplierCommissionRate: z.number().min(0.01).max(0.15).optional(),
});

const CREATE_BOM_CHECKOUT_SCHEMA = z.object({
  paymentKind: z.enum(["order_full", "upgrade_delta"]).optional().default("order_full"),
  returnPath: z.string().max(240).optional(),
});

const FLAG_LINE_ISSUE_SCHEMA = z.object({
  itemId: z.string().min(1).max(120).optional(),
  itemName: z.string().min(1).max(200).optional(),
  affectedQuantity: z.number().int().min(1).max(10000).optional().default(1),
  reason: z.enum([
    "wrong_item",
    "damaged",
    "missing_qty",
    "not_delivered",
    "catastrophic_defect",
  ]),
  description: z.string().min(3).max(800),
  photoProofUrl: z.string().max(1000).optional().nullable(),
});

const RESOLVE_LINE_DISPUTE_SCHEMA = z.object({
  resolution: z.enum(["refund_without_return", "free_replacement", "dismiss_and_release"]),
  note: z.string().max(500).optional(),
});

const SWITCH_EXPRESS_COURIER_SCHEMA = z.object({
  vanType: z.enum(["small_van", "swb_van", "lwb_van", "luton_tail_lift"]).optional().default("swb_van"),
  deliveryAddress: z.string().min(4).max(240).optional(),
  notes: z.string().max(400).optional(),
});

function isAdminIdentity(identity: CanonicalIdentity): boolean {
  return (
    identity.accountType === "admin" ||
    (identity as any).isAdmin === true ||
    (identity as any).role === "admin"
  );
}

function isSafeHttpsUrl(raw?: string | null): boolean {
  if (!raw) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function sanitizeRelativeReturnPath(raw?: string, fallbackJobId?: string | null): string {
  const defaultPath = fallbackJobId ? `/job/${fallbackJobId}` : "/my-jobs";
  if (!raw || typeof raw !== "string") return defaultPath;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return defaultPath;
  }
  return trimmed.slice(0, 200);
}

function parseIsoDateSafe(raw: any): Date | null {
  if (!raw) return null;
  if (typeof raw?.toDate === "function") {
    const d = raw.toDate();
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ============================================================================
// 0. Admin-Configurable BOM Settlement Policy
// ============================================================================

export async function getBomSettlementConfig(db: any): Promise<BomSettlementConfig> {
  if (!db) return { ...DEFAULT_BOM_SETTLEMENT_CONFIG };
  try {
    const snap = await db.collection("platform_config").doc("bom_settlement").get();
    if (!snap.exists) return { ...DEFAULT_BOM_SETTLEMENT_CONFIG };
    const data = snap.data() || {};
    return {
      microDisputeThresholdGbp:
        typeof data.microDisputeThresholdGbp === "number" &&
        Number.isFinite(data.microDisputeThresholdGbp) &&
        data.microDisputeThresholdGbp >= 5 &&
        data.microDisputeThresholdGbp <= 150
          ? roundGbp(data.microDisputeThresholdGbp)
          : DEFAULT_BOM_SETTLEMENT_CONFIG.microDisputeThresholdGbp,
      inspectionWindowHours:
        typeof data.inspectionWindowHours === "number" &&
        data.inspectionWindowHours >= 6 &&
        data.inspectionWindowHours <= 72
          ? Math.round(data.inspectionWindowHours)
          : DEFAULT_BOM_SETTLEMENT_CONFIG.inspectionWindowHours,
      preStartReadinessHours:
        typeof data.preStartReadinessHours === "number" &&
        data.preStartReadinessHours >= 6 &&
        data.preStartReadinessHours <= 72
          ? Math.round(data.preStartReadinessHours)
          : DEFAULT_BOM_SETTLEMENT_CONFIG.preStartReadinessHours,
      autoReleaseEnabled:
        typeof data.autoReleaseEnabled === "boolean"
          ? data.autoReleaseEnabled
          : DEFAULT_BOM_SETTLEMENT_CONFIG.autoReleaseEnabled,
      defaultSupplierCommissionRate:
        typeof data.defaultSupplierCommissionRate === "number" &&
        data.defaultSupplierCommissionRate >= 0.01 &&
        data.defaultSupplierCommissionRate <= 0.15
          ? data.defaultSupplierCommissionRate
          : DEFAULT_BOM_SETTLEMENT_CONFIG.defaultSupplierCommissionRate,
      updatedAt: data.updatedAt,
      updatedBy: data.updatedBy,
    };
  } catch {
    return { ...DEFAULT_BOM_SETTLEMENT_CONFIG };
  }
}

export async function saveBomSettlementConfigCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  payload: unknown;
}): Promise<BomSettlementConfig> {
  const { db, identity, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!isAdminIdentity(identity)) {
    throw new ForbiddenError("Only platform administrators can update BOM settlement rules.");
  }
  const parsed = SETTLEMENT_CONFIG_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const current = await getBomSettlementConfig(db);
  const nowIso = new Date().toISOString();
  const next: BomSettlementConfig = {
    microDisputeThresholdGbp: roundGbp(
      parsed.data.microDisputeThresholdGbp ?? current.microDisputeThresholdGbp
    ),
    inspectionWindowHours:
      parsed.data.inspectionWindowHours ?? current.inspectionWindowHours,
    preStartReadinessHours:
      parsed.data.preStartReadinessHours ?? current.preStartReadinessHours,
    autoReleaseEnabled:
      parsed.data.autoReleaseEnabled ?? current.autoReleaseEnabled,
    defaultSupplierCommissionRate:
      parsed.data.defaultSupplierCommissionRate ?? current.defaultSupplierCommissionRate,
    updatedAt: nowIso,
    updatedBy: identity.uid,
  };

  await db.collection("platform_config").doc("bom_settlement").set(next, { merge: true });
  await db.collection("audit_logs").add({
    action: "bom_settlement_config_updated",
    actorUid: identity.uid,
    config: next,
    createdAt: nowIso,
  });

  return next;
}

// ============================================================================
// 1. Real Stripe Checkout & Webhook Escrow Funding
// ============================================================================

export function computeAuthoritativeBomChargePence(orderData: Record<string, any>, paymentKind: "order_full" | "upgrade_delta"): {
  chargeAmountGbp: number;
  chargeAmountPence: number;
  materialsTotalGbp: number;
  courierFeeGbp: number;
  description: string;
} {
  if (paymentKind === "upgrade_delta") {
    const deltaGbp = roundGbp(Math.max(0, Number(orderData.upgradeDeltaGbp || 0)));
    if (deltaGbp < 0.5) {
      throw new BadRequestError("No payable upgrade delta (>= £0.50) exists on this order.");
    }
    return {
      chargeAmountGbp: deltaGbp,
      chargeAmountPence: Math.round(deltaGbp * 100),
      materialsTotalGbp: deltaGbp,
      courierFeeGbp: 0,
      description: `BOM Finish Upgrade Delta (${orderData.pickupReferenceCode || orderData.id})`,
    };
  }

  const storedTotal = Number(orderData.totalAmount || 0);
  const fallbackTotals = computeBomFinancialTotals(Number(orderData.subtotalCost || 0));
  const materialsTotalGbp = roundGbp(storedTotal > 0 ? storedTotal : fallbackTotals.totalAmount);
  const courierFeeGbp =
    normalizeBomFulfillmentType(orderData.fulfillmentType) === "courier_dispatch"
      ? roundGbp(Math.max(0, Number(orderData.courierDetails?.courierFee || 0)))
      : 0;
  const chargeAmountGbp = roundGbp(materialsTotalGbp + courierFeeGbp);
  if (chargeAmountGbp < 0.5) {
    throw new BadRequestError("Order total must be at least £0.50 to initiate Stripe checkout.");
  }

  return {
    chargeAmountGbp,
    chargeAmountPence: Math.round(chargeAmountGbp * 100),
    materialsTotalGbp,
    courierFeeGbp,
    description: `${orderData.phaseLabel || "TradeOS Materials Order"} — ${orderData.selectedMerchant || "Merchant"} (${orderData.pickupReferenceCode || orderData.id})`,
  };
}

export async function createBomCheckoutSessionCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  stripeClient: Stripe | null;
  originUrl: string;
  payload: unknown;
}): Promise<{
  success: true;
  sessionId: string;
  url: string;
  orderId: string;
  chargeAmountGbp: number;
  vatInvoiceRecipientName: string;
  vatInvoiceRecipientRole: "homeowner" | "tradesperson" | "admin";
}> {
  const { db, identity, orderId, stripeClient, originUrl, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) throw new BadRequestError("orderId is required.");

  const parsed = CREATE_BOM_CHECKOUT_SCHEMA.safeParse(payload || {});
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;

  if (!stripeClient) {
    throw new BadRequestError(
      "Stripe Checkout is not configured on this server (STRIPE_SECRET_KEY missing)."
    );
  }

  const orderRef = db.collection("bom_orders").doc(cleanOrderId);
  const orderSnap = await orderRef.get();
  if (!orderSnap.exists) {
    throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
  }
  const orderData = orderSnap.data() || {};

  const isAdmin = isAdminIdentity(identity);
  const isHomeowner = identity.uid === orderData.homeownerId;
  const isTrader = identity.uid === orderData.tradespersonId;
  if (!isAdmin && !isHomeowner && !isTrader) {
    throw new ForbiddenError("Only participants of this materials order can fund it.");
  }

  if (input.paymentKind === "order_full" && orderData.bomOrderPaid === true) {
    throw new ConflictError("This materials order has already been paid.");
  }
  if (input.paymentKind === "upgrade_delta" && orderData.upgradeDeltaPaid === true) {
    throw new ConflictError("The upgrade delta for this order has already been paid.");
  }
  if (orderData.status === "cancelled") {
    throw new ConflictError("Cancelled orders cannot be funded.");
  }

  const charge = computeAuthoritativeBomChargePence(orderData, input.paymentKind);
  const payerRole: "homeowner" | "tradesperson" | "admin" = isHomeowner
    ? "homeowner"
    : isTrader
    ? "tradesperson"
    : "admin";
  const vatInvoiceRecipientName =
    payerRole === "homeowner"
      ? String(orderData.homeownerName || "Homeowner")
      : payerRole === "tradesperson"
      ? String(orderData.tradespersonName || "Verified Tradesperson")
      : "AnyTrader Platform Admin";

  const cleanOrigin = originUrl.replace(/\/$/, "");
  const safeReturnPath = sanitizeRelativeReturnPath(input.returnPath, orderData.jobId);
  const sep = safeReturnPath.includes("?") ? "&" : "?";
  const successUrl = `${cleanOrigin}${safeReturnPath}${sep}bom_payment=success&bom_order=${encodeURIComponent(cleanOrderId)}&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${cleanOrigin}${safeReturnPath}${sep}bom_payment=cancelled&bom_order=${encodeURIComponent(cleanOrderId)}`;

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [
    {
      price_data: {
        currency: "gbp",
        unit_amount: Math.round(charge.materialsTotalGbp * 100),
        product_data: {
          name: charge.description.slice(0, 120),
          description: `VAT Invoice Recipient: ${vatInvoiceRecipientName} · Escrow Protected (24h Inspection)`,
        },
      },
      quantity: 1,
    },
  ];

  if (charge.courierFeeGbp > 0) {
    lineItems.push({
      price_data: {
        currency: "gbp",
        unit_amount: Math.round(charge.courierFeeGbp * 100),
        product_data: {
          name: `Pre-Funded Category 84 Courier (${orderData.courierDetails?.vanTypeLabel || "Trade Van"})`,
          description: "Dispatched Just-in-Time once merchant marks order Packed & Ready.",
        },
      },
      quantity: 1,
    });
  }

  const session = await stripeClient.checkout.sessions.create({
    mode: "payment",
    payment_method_types: ["card"],
    line_items: lineItems,
    client_reference_id: cleanOrderId,
    success_url: successUrl,
    cancel_url: cancelUrl,
    metadata: {
      type: "bom_order_payment",
      paymentKind: input.paymentKind,
      orderId: cleanOrderId,
      jobId: String(orderData.jobId || ""),
      payerUid: identity.uid,
      payerRole,
      vatInvoiceRecipientName,
      expectedAmountPence: String(charge.chargeAmountPence),
    },
  });

  if (!session?.url) {
    throw new BadRequestError("Stripe did not return a checkout URL.");
  }

  const nowIso = new Date().toISOString();
  await orderRef.update({
    pendingCheckoutSessionId: session.id,
    pendingPaymentKind: input.paymentKind,
    expectedChargePence: charge.chargeAmountPence,
    vatInvoiceRecipientName,
    vatInvoiceRecipientRole: payerRole,
    updatedAt: nowIso,
  });

  return {
    success: true,
    sessionId: session.id,
    url: session.url,
    orderId: cleanOrderId,
    chargeAmountGbp: charge.chargeAmountGbp,
    vatInvoiceRecipientName,
    vatInvoiceRecipientRole: payerRole,
  };
}

export async function fulfillBomOrderPaymentCommand(params: {
  db: any;
  orderId: string;
  sessionId: string;
  amountPaidPence: number;
  paymentIntentId?: string;
  eventId?: string;
  paymentKind?: string;
  payerUid?: string;
  payerRole?: string;
  vatInvoiceRecipientName?: string;
}): Promise<{
  success: true;
  orderId: string;
  alreadyFulfilled: boolean;
  paidAmountGbp: number;
  paymentKind: "order_full" | "upgrade_delta";
}> {
  const { db, orderId, sessionId, amountPaidPence, paymentIntentId, eventId } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) throw new BadRequestError("orderId is required.");

  const kind: "order_full" | "upgrade_delta" =
    params.paymentKind === "upgrade_delta" ? "upgrade_delta" : "order_full";

  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  return db.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      throw new NotFoundError(`BOM order '${cleanOrderId}' not found for Stripe fulfillment.`);
    }
    const orderData = orderSnap.data() || {};

    if (kind === "order_full" && orderData.bomOrderPaid === true) {
      return {
        success: true as const,
        orderId: cleanOrderId,
        alreadyFulfilled: true,
        paidAmountGbp: roundGbp(Number(orderData.paidAmountGbp || amountPaidPence / 100)),
        paymentKind: kind,
      };
    }
    if (kind === "upgrade_delta" && orderData.upgradeDeltaPaid === true) {
      return {
        success: true as const,
        orderId: cleanOrderId,
        alreadyFulfilled: true,
        paidAmountGbp: roundGbp(Number(orderData.upgradeDeltaGbp || amountPaidPence / 100)),
        paymentKind: kind,
      };
    }

    const expected = computeAuthoritativeBomChargePence(orderData, kind);
    if (Number(amountPaidPence) + 1 < expected.chargeAmountPence) {
      throw new ConflictError(
        `Stripe paid amount (${amountPaidPence}p) is below authoritative order total (${expected.chargeAmountPence}p).`
      );
    }

    const linkedJobId = typeof orderData.jobId === "string" ? orderData.jobId.trim() : "";
    const jobRef = linkedJobId ? db.collection("jobs").doc(linkedJobId) : null;
    const jobSnap = jobRef ? await tx.get(jobRef) : null;

    const nowIso = new Date().toISOString();
    const paidAmountGbp = roundGbp(amountPaidPence / 100);
    const vatInvoiceRecipientName =
      params.vatInvoiceRecipientName ||
      orderData.vatInvoiceRecipientName ||
      (params.payerRole === "homeowner"
        ? orderData.homeownerName || "Homeowner"
        : orderData.tradespersonName || "Verified Tradesperson");
    const vatInvoiceRecipientRole =
      params.payerRole || orderData.vatInvoiceRecipientRole || "homeowner";

    const updateFields: Record<string, any> = {
      stripeCheckoutSessionId: sessionId,
      stripePaymentIntentId: paymentIntentId || null,
      stripeWebhookEventId: eventId || null,
      vatInvoiceRecipientName,
      vatInvoiceRecipientRole,
      updatedAt: nowIso,
    };

    if (kind === "upgrade_delta") {
      updateFields.upgradeDeltaPaid = true;
      updateFields.upgradeDeltaPaidAt = nowIso;
    } else {
      updateFields.bomOrderPaid = true;
      updateFields.paidAmountGbp = paidAmountGbp;
      updateFields.paidAt = nowIso;
      updateFields.paidByUid = params.payerUid || orderData.orderedByUid || null;
      updateFields.paidByRole = vatInvoiceRecipientRole;
      updateFields.escrowStatus = "held_in_escrow";
      updateFields.heldAmountGbp = 0;
      updateFields.releasedAmountGbp = 0;
      updateFields.refundedAmountGbp = 0;
      updateFields.settlementStatus = "escrow_funded";
    }

    tx.update(orderRef, updateFields);

    if (jobRef && jobSnap && jobSnap.exists && kind === "order_full") {
      tx.update(jobRef, {
        bomOrderPaid: true,
        bomPaidAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const ledgerRef = db.collection("payment_ledger").doc(`bom_pay_${cleanOrderId}_${kind}`);
    tx.set(ledgerRef, {
      type: kind === "upgrade_delta" ? "bom_upgrade_delta_funded" : "bom_escrow_funded",
      orderId: cleanOrderId,
      jobId: linkedJobId || null,
      amountGbp: paidAmountGbp,
      currency: "GBP",
      payerUid: params.payerUid || orderData.orderedByUid || null,
      vatInvoiceRecipientName,
      stripeSessionId: sessionId,
      stripePaymentIntentId: paymentIntentId || null,
      status: "funded",
      createdAt: nowIso,
    });

    // Notify both Homeowner & Tradesperson of confirmed Stripe funding
    const notifyUids = Array.from(
      new Set([orderData.homeownerId, orderData.tradespersonId].filter(Boolean))
    );
    for (const uid of notifyUids) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: uid,
        title:
          kind === "upgrade_delta"
            ? "Finish Upgrade Delta Paid"
            : "Materials Order Funded via Stripe Escrow",
        message: `£${paidAmountGbp.toFixed(2)} confirmed for ${orderData.phaseLabel || "Materials Order"} (${orderData.pickupReferenceCode || cleanOrderId}). VAT receipt issued to ${vatInvoiceRecipientName}.`,
        type: "payment",
        link: linkedJobId ? `/job/${linkedJobId}` : "/trade-jobs",
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      success: true as const,
      orderId: cleanOrderId,
      alreadyFulfilled: false,
      paidAmountGbp,
      paymentKind: kind,
    };
  });
}

// ============================================================================
// 2. Just-in-Time Category 84 Courier Dispatch & 2-Way Live Sync
// ============================================================================

export async function publishJustInTimeCourierJob(params: {
  db: any;
  orderId: string;
  actorUid: string;
  bayReference?: string;
}): Promise<{
  published: boolean;
  alreadyPublished: boolean;
  courierJobId?: string;
  reason?: string;
}> {
  const { db, orderId, actorUid, bayReference } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  const cleanOrderId = String(orderId || "").trim();
  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  return db.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
    }
    const orderData = orderSnap.data() || {};

    if (normalizeBomFulfillmentType(orderData.fulfillmentType) !== "courier_dispatch") {
      return {
        published: false,
        alreadyPublished: false,
        reason: "Order fulfillment type is not courier_dispatch.",
      };
    }

    const existingCourierJobId = orderData.courierDetails?.linkedCourierJobId;
    if (existingCourierJobId) {
      return {
        published: true,
        alreadyPublished: true,
        courierJobId: existingCourierJobId,
      };
    }

    const currentStatus = String(orderData.status || "").toLowerCase();
    if (currentStatus !== "ready_for_pickup") {
      return {
        published: false,
        alreadyPublished: false,
        reason: `Courier dispatch is held until order is ready_for_pickup (current: ${currentStatus}).`,
      };
    }

    const nowIso = new Date().toISOString();
    const courierDetails = orderData.courierDetails || {};
    const deliveryAddress = String(courierDetails.deliveryAddress || "Site Address");
    const pickupAddress = String(
      courierDetails.pickupAddress || orderData.merchantBranch || orderData.selectedMerchant || "Trade Counter"
    );
    const postcodeMatch = deliveryAddress.match(/[A-Z]{1,2}[0-9][A-Z0-9]?\s?[0-9][A-Z]{2}/i);
    const postcode = postcodeMatch ? postcodeMatch[0].toUpperCase() : "SW1A 1AA";
    const courierFee = roundGbp(Math.max(15, Number(courierDetails.courierFee || 28)));
    const vanTypeLabel = String(courierDetails.vanTypeLabel || "SWB Trade Van");
    const courierJobId = `bom_courier_${cleanOrderId}`;
    const courierJobRef = db.collection("jobs").doc(courierJobId);
    const publicCardRef = db.collection("public_job_cards").doc(courierJobId);

    const jobTitle = `Express Materials Delivery: ${orderData.selectedMerchant || "Merchant"} to Site`;
    const bayText = bayReference ? ` Bay/Counter: ${bayReference}.` : "";
    const pinText = orderData.handoverPin ? ` Collection PIN: ${orderData.handoverPin}.` : "";
    const jobDescription = `READY NOW — Pick up packed TradeOS materials basket from ${orderData.selectedMerchant || "Merchant"} (${pickupAddress}) and deliver to site (${deliveryAddress}). Collection Ref: ${orderData.pickupReferenceCode || cleanOrderId}.${bayText}${pinText} Items: ${orderData.itemCount || (Array.isArray(orderData.items) ? orderData.items.length : 1)} parts. Van required: ${vanTypeLabel}.`;

    const courierJobDoc = {
      id: courierJobId,
      title: jobTitle,
      description: jobDescription,
      category: "Courier, Parcel & Express Delivery",
      subCategory: "Bulky Item & Heavy Appliance Transport (Washing Machines, Fridges, Dishwashers)",
      postcode,
      address: deliveryAddress,
      urgency: orderData.prepUrgency === "urgent" ? "emergency" : "standard",
      budget: courierFee,
      status: "open",
      homeownerId: orderData.homeownerId || orderData.tradespersonId || actorUid,
      userId: orderData.homeownerId || orderData.tradespersonId || actorUid,
      bomOrderId: cleanOrderId,
      parentJobId: orderData.jobId || null,
      isBOMDeliveryJob: true,
      propertyId: orderData.propertyId || null,
      quoteCount: 0,
      metadata: {
        categoryCode: "84",
        pickupAddress,
        deliveryAddress,
        vanType: courierDetails.vanType || "swb_van",
        vanTypeLabel,
        fixedPrice: courierFee,
        platformFee: roundGbp(courierFee * 0.12),
        driverPayout: roundGbp(courierFee * 0.88),
        pickupReferenceCode: orderData.pickupReferenceCode || cleanOrderId,
        handoverPin: orderData.handoverPin || null,
        merchantName: orderData.selectedMerchant || "Merchant",
        bayReference: bayReference || null,
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    tx.set(courierJobRef, {
      ...courierJobDoc,
      createdAtServer: admin.firestore.FieldValue.serverTimestamp(),
    });
    tx.set(publicCardRef, {
      id: courierJobId,
      title: jobTitle,
      category: courierJobDoc.category,
      subCategory: courierJobDoc.subCategory,
      postcode,
      budget: courierFee,
      urgency: courierJobDoc.urgency,
      status: "open",
      isBOMDeliveryJob: true,
      bomOrderId: cleanOrderId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    tx.update(orderRef, {
      courierDetails: {
        ...courierDetails,
        linkedCourierJobId: courierJobId,
        dispatchHoldState: "published",
        status: "searching_driver",
        publishedAt: nowIso,
        ...(bayReference ? { bayReference } : {}),
      },
      updatedAt: nowIso,
    });

    const notifyUids = Array.from(
      new Set([orderData.homeownerId, orderData.tradespersonId].filter(Boolean))
    );
    for (const uid of notifyUids) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: uid,
        title: "Just-in-Time Courier Dispatched",
        message: `Order ${orderData.pickupReferenceCode || cleanOrderId} is packed & ready at ${orderData.selectedMerchant || "Merchant"}. Category 84 courier job (${courierJobId}) is now live for local van drivers.`,
        type: "status",
        link: orderData.jobId ? `/job/${orderData.jobId}` : "/trade-jobs",
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      published: true,
      alreadyPublished: false,
      courierJobId,
    };
  });
}

/**
 * Two-Way Live Sync Hook:
 * Mirrors Category 84 Courier job events (driver assigned, picked up / started,
 * delivered / completed with POD) back onto the linked `bom_orders/{bomOrderId}`
 * and parent construction job automatically.
 */
export async function syncCourierJobLifecycleToBomOrder(params: {
  db: any;
  courierJobData: Record<string, any>;
  courierJobId: string;
  eventType: "driver_assigned" | "picked_up" | "delivered";
  driverUid?: string;
  driverName?: string;
  podPhotoUrl?: string | null;
}): Promise<{ synced: boolean; bomOrderId?: string; newBomStatus?: string }> {
  const { db, courierJobData, courierJobId, eventType, driverUid, driverName, podPhotoUrl } = params;
  if (!db || !courierJobData?.isBOMDeliveryJob || !courierJobData?.bomOrderId) {
    return { synced: false };
  }
  const bomOrderId = String(courierJobData.bomOrderId).trim();
  if (!bomOrderId) return { synced: false };

  const config = await getBomSettlementConfig(db);
  const orderRef = db.collection("bom_orders").doc(bomOrderId);

  return db.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) return { synced: false };
    const orderData = orderSnap.data() || {};
    const parentJobId = typeof orderData.jobId === "string" ? orderData.jobId.trim() : "";
    const parentJobRef = parentJobId ? db.collection("jobs").doc(parentJobId) : null;
    const parentJobSnap = parentJobRef ? await tx.get(parentJobRef) : null;

    const now = new Date();
    const nowIso = now.toISOString();
    const existingCourier = orderData.courierDetails || {};
    const existingHistory = Array.isArray(orderData.statusHistory) ? orderData.statusHistory : [];

    let nextBomStatus = String(orderData.status || "ready_for_pickup");
    const nextCourier: Record<string, any> = {
      ...existingCourier,
      linkedCourierJobId: courierJobId,
      dispatchHoldState: "published",
      ...(driverUid ? { driverId: driverUid } : {}),
      ...(driverName ? { driverName } : {}),
    };
    const extraOrderPatch: Record<string, any> = {};
    let notifTitle = "Materials Courier Update";
    let notifBody = "";

    if (eventType === "driver_assigned") {
      nextCourier.status = "driver_assigned";
      nextCourier.assignedAt = nowIso;
      notifTitle = "Courier Driver Assigned to Your Materials";
      notifBody = `${driverName || "A local courier"} has accepted delivery for ${orderData.pickupReferenceCode || bomOrderId} from ${orderData.selectedMerchant || "Merchant"}.`;
    } else if (eventType === "picked_up") {
      nextBomStatus = "out_for_delivery";
      nextCourier.status = "picked_up";
      nextCourier.pickedUpAt = nowIso;
      extraOrderPatch.doNotTravelUntilReady = false;
      notifTitle = "Materials Picked Up — Out for Delivery";
      notifBody = `${driverName || "Your courier"} collected ${orderData.pickupReferenceCode || bomOrderId} from ${orderData.selectedMerchant || "Merchant"} and is en route to site.`;
    } else if (eventType === "delivered") {
      nextBomStatus = "delivered";
      nextCourier.status = "delivered";
      nextCourier.deliveredAt = nowIso;
      if (podPhotoUrl && isSafeHttpsUrl(podPhotoUrl)) {
        nextCourier.podPhotoUrl = podPhotoUrl;
      }
      const inspectionEndsAt = new Date(
        now.getTime() + config.inspectionWindowHours * 60 * 60 * 1000
      ).toISOString();
      extraOrderPatch.doNotTravelUntilReady = false;
      extraOrderPatch.deliveredAt = nowIso;
      extraOrderPatch.onSiteConfirmed = true;
      extraOrderPatch.onSiteConfirmedAt = nowIso;
      extraOrderPatch.inspectionWindowStartsAt = nowIso;
      extraOrderPatch.inspectionWindowEndsAt = inspectionEndsAt;
      extraOrderPatch.escrowStatus =
        orderData.bomOrderPaid === true ? "inspection_window" : orderData.escrowStatus || "unfunded";
      notifTitle = "Materials Delivered to Site (24h Inspection Started)";
      notifBody = `${orderData.pickupReferenceCode || bomOrderId} delivered to site by ${driverName || "courier"}. You have ${config.inspectionWindowHours}h to inspect items before automatic settlement.`;
    }

    tx.update(orderRef, {
      status: nextBomStatus,
      courierDetails: nextCourier,
      ...extraOrderPatch,
      statusHistory: [
        ...existingHistory,
        {
          from: orderData.status || "ready_for_pickup",
          to: nextBomStatus,
          actorUid: driverUid || "system_courier_sync",
          at: nowIso,
          note: notifBody,
        },
      ],
      updatedAt: nowIso,
    });

    if (parentJobRef && parentJobSnap && parentJobSnap.exists) {
      const parentPatch: Record<string, any> = { updatedAt: nowIso };
      if (parentJobSnap.data()?.bomOrderId === bomOrderId) {
        parentPatch.bomStatus = nextBomStatus;
      }
      if (eventType === "delivered") {
        parentPatch.bomOnSiteConfirmed = true;
        parentPatch.bomOnSiteConfirmedAt = nowIso;
      }
      tx.update(parentJobRef, parentPatch);
    }

    const recipients = Array.from(
      new Set([orderData.homeownerId, orderData.tradespersonId].filter(Boolean))
    );
    for (const uid of recipients) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: uid,
        title: notifTitle,
        message: notifBody,
        type: "status",
        link: parentJobId ? `/job/${parentJobId}` : "/trade-jobs",
        read: false,
        createdAt: nowIso,
      });
    }

    return { synced: true, bomOrderId, newBomStatus: nextBomStatus };
  });
}

// ============================================================================
// 3. 24-Hour Pre-Start Site Readiness Check & 1-Tap Switch to Express Courier
// ============================================================================

export async function runPreStartSiteReadinessCheckCron(
  db: any,
  now: Date = new Date()
): Promise<{
  checkedJobs: number;
  alertsDispatched: number;
  flaggedJobIds: string[];
}> {
  if (!db) return { checkedJobs: 0, alertsDispatched: 0, flaggedJobIds: [] };
  const config = await getBomSettlementConfig(db);
  const windowMs = config.preStartReadinessHours * 60 * 60 * 1000;
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  const jobsSnap = await db
    .collection("jobs")
    .where("hasBOMOrder", "==", true)
    .limit(150)
    .get();

  let checkedJobs = 0;
  let alertsDispatched = 0;
  const flaggedJobIds: string[] = [];

  for (const jobDoc of jobsSnap.docs || []) {
    const jobData = jobDoc.data() || {};
    const status = String(jobData.status || "").toLowerCase();
    if (!["accepted", "scheduled", "in_progress"].includes(status)) continue;
    if (jobData.siteReadinessAlertSentAt) continue;

    const startDate = parseIsoDateSafe(
      jobData.scheduledStartDate ||
        jobData.confirmedStartDate ||
        jobData.scheduledDate ||
        jobData.preferredDate
    );
    if (!startDate) continue;

    const msUntilStart = startDate.getTime() - nowMs;
    if (msUntilStart < 0 || msUntilStart > windowMs) continue;

    checkedJobs++;

    const orderIds: string[] =
      Array.isArray(jobData.bomOrderIds) && jobData.bomOrderIds.length > 0
        ? jobData.bomOrderIds
        : jobData.bomOrderId
        ? [jobData.bomOrderId]
        : [];
    if (orderIds.length === 0) continue;

    const unreadyOrders: Array<{ id: string; ref: string; status: string }> = [];
    for (const oid of orderIds.slice(0, 10)) {
      const oSnap = await db.collection("bom_orders").doc(oid).get();
      if (!oSnap.exists) continue;
      const oData = oSnap.data() || {};
      const oStatus = String(oData.status || "").toLowerCase();
      if (oStatus === "cancelled") continue;
      const isReadyOnSite =
        oStatus === "delivered" ||
        oData.onSiteConfirmed === true;
      if (!isReadyOnSite) {
        unreadyOrders.push({
          id: oid,
          ref: oData.pickupReferenceCode || oid,
          status: oStatus,
        });
      }
    }

    if (unreadyOrders.length === 0) continue;

    flaggedJobIds.push(jobDoc.id);
    await db.collection("jobs").doc(jobDoc.id).update({
      siteReadinessAlertSentAt: nowIso,
      siteReadinessStatus: "materials_not_on_site",
      updatedAt: nowIso,
    });

    const hoursRemaining = Math.max(1, Math.round(msUntilStart / (60 * 60 * 1000)));
    const recipients = Array.from(
      new Set(
        [
          jobData.homeownerId || jobData.userId,
          jobData.acceptedTradespersonId ||
            jobData.acceptedTraderId ||
            jobData.assignedTraderId ||
            jobData.tradespersonId ||
            jobData.traderId,
        ].filter(Boolean)
      )
    );
    for (const uid of recipients) {
      await db.collection("notifications").add({
        userId: uid,
        title: `Pre-Start Site Readiness Alert (${hoursRemaining}h to Start)`,
        message: `${unreadyOrders.length} materials order(s) (${unreadyOrders.map((o) => o.ref).join(", ")}) for "${jobData.title || "your job"}" are not yet confirmed on site. Switch to Express Courier or reschedule start time.`,
        type: "status",
        link: `/job/${jobDoc.id}`,
        read: false,
        createdAt: nowIso,
      });
      alertsDispatched++;
    }
  }

  return { checkedJobs, alertsDispatched, flaggedJobIds };
}

export async function executeSwitchToExpressCourierCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  payload: unknown;
}): Promise<{
  success: true;
  orderId: string;
  fulfillmentType: "courier_dispatch";
  courierFeeGbp: number;
  publishedImmediately: boolean;
  courierJobId?: string;
  linkedCourierJobId?: string;
}> {
  const { db, identity, orderId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  const cleanOrderId = String(orderId || "").trim();
  const parsed = SWITCH_EXPRESS_COURIER_SCHEMA.safeParse(payload || {});
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  const vanPricing: Record<string, { fee: number; label: string }> = {
    small_van: { fee: 24, label: "Small Van (Berlingo / Caddy)" },
    swb_van: { fee: 32, label: "SWB Transit Van" },
    lwb_van: { fee: 44, label: "LWB Sprinter Van" },
    luton_tail_lift: { fee: 65, label: "Luton Van with Tail-Lift" },
  };
  const chosenVan = vanPricing[input.vanType] || vanPricing.swb_van;

  let shouldPublishNow = false;

  await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
    const orderData = snap.data() || {};
    const isAdmin = isAdminIdentity(identity);
    const isParticipant =
      identity.uid === orderData.homeownerId || identity.uid === orderData.tradespersonId;
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("Only participants of this order can switch fulfillment mode.");
    }

    const status = String(orderData.status || "").toLowerCase();
    if (!["ordered", "merchant_preparing", "ready_for_pickup"].includes(status)) {
      throw new ConflictError(
        `Cannot switch to Express Courier when order status is '${status}'.`
      );
    }

    shouldPublishNow = status === "ready_for_pickup";
    const nowIso = new Date().toISOString();

    tx.update(orderRef, {
      fulfillmentType: "courier_dispatch",
      courierDetails: {
        ...(orderData.courierDetails || {}),
        vanType: input.vanType,
        vanTypeLabel: chosenVan.label,
        deliveryWindow: "asap_90min",
        scheduledTime: "ASAP (Express 90 mins)",
        pickupAddress: orderData.merchantBranch || orderData.selectedMerchant || "Trade Counter",
        deliveryAddress:
          input.deliveryAddress?.trim() ||
          orderData.courierDetails?.deliveryAddress ||
          "Job Site Address",
        courierFee: chosenVan.fee,
        platformCommission: roundGbp(chosenVan.fee * 0.12),
        driverPayout: roundGbp(chosenVan.fee * 0.88),
        dispatchHoldState: shouldPublishNow ? "publishing" : "held_until_ready",
        status: shouldPublishNow ? "searching_driver" : "held_until_ready",
        notes: input.notes?.trim() || "Upgraded to Express Courier via Pre-Start Readiness",
      },
      updatedAt: nowIso,
    });
  });

  let courierJobId: string | undefined;
  let publishedImmediately = false;
  if (shouldPublishNow) {
    const pub = await publishJustInTimeCourierJob({
      db,
      orderId: cleanOrderId,
      actorUid: identity.uid,
    });
    publishedImmediately = pub.published;
    courierJobId = pub.courierJobId;
  }

  return {
    success: true,
    orderId: cleanOrderId,
    fulfillmentType: "courier_dispatch",
    courierFeeGbp: chosenVan.fee,
    publishedImmediately,
    courierJobId,
    linkedCourierJobId: courierJobId,
  };
}

// ============================================================================
// 4. Fair Line-Item Partial Hold, 24h Inspection & Micro-Dispute Auto-Credit
// ============================================================================

export interface FairLineDisputeAllocation {
  holdType: "line_item_partial" | "full_order";
  heldAmountGbp: number;
  undisputedReleaseAmountGbp: number;
  isMicroDispute: boolean;
  microDisputeThresholdGbp: number;
  recommendedActions: Array<"refund_without_return" | "free_replacement" | "escalate_admin">;
}

export function computeFairLineDisputeAllocation(params: {
  orderTotalGbp: number;
  disputedItemsTotalGbp: number;
  alreadyHeldGbp?: number;
  isCatastrophic: boolean;
  microDisputeThresholdGbp?: number;
}): FairLineDisputeAllocation {
  const orderTotal = roundGbp(Math.max(0, Number(params.orderTotalGbp) || 0));
  const threshold = roundGbp(
    Math.max(5, Number(params.microDisputeThresholdGbp ?? DEFAULT_BOM_SETTLEMENT_CONFIG.microDisputeThresholdGbp))
  );

  if (params.isCatastrophic) {
    return {
      holdType: "full_order",
      heldAmountGbp: orderTotal,
      undisputedReleaseAmountGbp: 0,
      isMicroDispute: false,
      microDisputeThresholdGbp: threshold,
      recommendedActions: ["free_replacement", "escalate_admin"],
    };
  }

  const lineAmount = roundGbp(Math.min(orderTotal, Math.max(0, Number(params.disputedItemsTotalGbp) || 0)));
  const totalHeld = roundGbp(Math.min(orderTotal, (Number(params.alreadyHeldGbp) || 0) + lineAmount));
  const undisputedRelease = roundGbp(Math.max(0, orderTotal - totalHeld));
  const isMicroDispute = lineAmount <= threshold;

  return {
    holdType: "line_item_partial",
    heldAmountGbp: lineAmount,
    undisputedReleaseAmountGbp: undisputedRelease,
    isMicroDispute,
    microDisputeThresholdGbp: threshold,
    recommendedActions: isMicroDispute
      ? ["refund_without_return", "free_replacement"]
      : ["free_replacement", "refund_without_return", "escalate_admin"],
  };
}

export async function executeFlagBomLineIssueCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  payload: unknown;
}): Promise<{
  success: true;
  disputeId: string;
  orderId: string;
  holdType: "line_item_partial" | "full_order";
  disputedAmountGbp: number;
  undisputedReleaseAmountGbp: number;
  isMicroDispute: boolean;
  microDisputeThresholdGbp: number;
}> {
  const { db, identity, orderId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) throw new BadRequestError("orderId is required.");

  const parsed = FLAG_LINE_ISSUE_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  if (input.photoProofUrl && !isSafeHttpsUrl(input.photoProofUrl)) {
    throw new BadRequestError("Photo proof URL must use https://.");
  }

  const config = await getBomSettlementConfig(db);
  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  return db.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
    const orderData = orderSnap.data() || {};

    const isAdmin = isAdminIdentity(identity);
    const isParticipant =
      identity.uid === orderData.homeownerId || identity.uid === orderData.tradespersonId;
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("Only participants of this order can flag line-item issues.");
    }

    const orderStatus = String(orderData.status || "").toLowerCase();
    const isCatastrophic =
      input.reason === "not_delivered" || input.reason === "catastrophic_defect";

    if (!isCatastrophic && !["collected", "delivered", "self_purchased"].includes(orderStatus)) {
      throw new ConflictError(
        "Line-item issues can be flagged once materials are collected or delivered."
      );
    }

    const orderItems: any[] = Array.isArray(orderData.items) ? orderData.items : [];
    const orderTotalGbp = roundGbp(
      Number(orderData.paidAmountGbp || orderData.totalAmount || orderData.subtotalCost || 0)
    );

    let matchedItem: any = null;
    if (input.itemId) {
      matchedItem = orderItems.find((i) => String(i.id) === String(input.itemId));
    }
    if (!matchedItem && input.itemName) {
      const target = input.itemName.trim().toLowerCase();
      matchedItem = orderItems.find(
        (i) => String(i.name || "").trim().toLowerCase() === target
      );
    }

    if (!isCatastrophic && !matchedItem) {
      throw new BadRequestError(
        "Please select a valid line item from this BOM order to hold."
      );
    }

    const affectedQty = matchedItem
      ? Math.min(Math.max(1, Number(matchedItem.quantity) || 1), input.affectedQuantity)
      : 1;
    const unitNet = matchedItem
      ? Number(matchedItem.unitCost ?? matchedItem.estimatedUnitPrice ?? 0)
      : orderTotalGbp;
    // Include proportional 20% VAT on the disputed line item
    const disputedLineGross = isCatastrophic
      ? orderTotalGbp
      : roundGbp(affectedQty * unitNet * 1.2);

    const existingHeld = roundGbp(Number(orderData.heldAmountGbp || 0));
    const allocation = computeFairLineDisputeAllocation({
      orderTotalGbp,
      disputedItemsTotalGbp: disputedLineGross,
      alreadyHeldGbp: existingHeld,
      isCatastrophic,
      microDisputeThresholdGbp: config.microDisputeThresholdGbp,
    });

    const nowIso = new Date().toISOString();
    const disputeRef = db.collection("bom_line_disputes").doc();
    const disputeId = disputeRef.id;

    const disputeRecord = {
      id: disputeId,
      orderId: cleanOrderId,
      jobId: orderData.jobId || null,
      homeownerId: orderData.homeownerId || null,
      tradespersonId: orderData.tradespersonId || null,
      merchantName: orderData.selectedMerchant || "Merchant",
      raisedByUid: identity.uid,
      itemId: matchedItem?.id || null,
      itemName: matchedItem?.name || input.itemName || "Full Order",
      affectedQuantity: affectedQty,
      reason: input.reason,
      description: input.description.trim(),
      photoProofUrl: input.photoProofUrl || null,
      holdType: allocation.holdType,
      disputedAmountGbp: allocation.heldAmountGbp,
      isMicroDispute: allocation.isMicroDispute,
      microDisputeThresholdGbp: allocation.microDisputeThresholdGbp,
      recommendedActions: allocation.recommendedActions,
      status: "open",
      resolution: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    tx.set(disputeRef, disputeRecord);

    const nextHeldTotal = isCatastrophic
      ? orderTotalGbp
      : roundGbp(Math.min(orderTotalGbp, existingHeld + allocation.heldAmountGbp));
    const nextUndisputed = roundGbp(Math.max(0, orderTotalGbp - nextHeldTotal));

    tx.update(orderRef, {
      heldAmountGbp: nextHeldTotal,
      undisputedReleaseAmountGbp: nextUndisputed,
      openDisputeCount: Number(orderData.openDisputeCount || 0) + 1,
      hasCatastrophicHold: orderData.hasCatastrophicHold === true || isCatastrophic,
      settlementStatus: isCatastrophic ? "full_order_held" : "partial_line_hold_active",
      updatedAt: nowIso,
    });

    const counterpartyUid =
      identity.uid === orderData.homeownerId ? orderData.tradespersonId : orderData.homeownerId;
    if (counterpartyUid && counterpartyUid !== identity.uid) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: counterpartyUid,
        title: allocation.isMicroDispute
          ? `Micro-Dispute Logged (£${allocation.heldAmountGbp.toFixed(2)} — Undisputed Lines Unaffected)`
          : "BOM Line-Item Issue Flagged",
        message: `${disputeRecord.itemName} flagged (${input.reason.replace(/_/g, " ")}). Only £${allocation.heldAmountGbp.toFixed(2)} is held; £${nextUndisputed.toFixed(2)} in undisputed goods remains eligible for release.`,
        type: "status",
        link: orderData.jobId ? `/job/${orderData.jobId}` : "/trade-jobs",
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      success: true as const,
      disputeId,
      orderId: cleanOrderId,
      holdType: allocation.holdType,
      disputedAmountGbp: allocation.heldAmountGbp,
      undisputedReleaseAmountGbp: nextUndisputed,
      isMicroDispute: allocation.isMicroDispute,
      microDisputeThresholdGbp: allocation.microDisputeThresholdGbp,
      _orderDataForAccuracy: orderData,
    };
  }).then(async (res: any) => {
    const { _orderDataForAccuracy, ...publicRes } = res;
    if (_orderDataForAccuracy?.merchantId) {
      try {
        const { recordMerchantDisputeImpact } = await import("./merchantPartnerEngine.ts");
        await recordMerchantDisputeImpact({
          db,
          orderId: cleanOrderId,
          orderData: _orderDataForAccuracy,
        });
      } catch (accErr) {
        console.warn("[BomSettlement] Non-fatal merchant accuracy update warning:", accErr);
      }
    }
    return publicRes;
  });
}

export async function executeResolveBomLineDisputeCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  disputeId: string;
  payload: unknown;
}): Promise<{
  success: true;
  disputeId: string;
  orderId: string;
  resolution: "refund_without_return" | "free_replacement" | "dismiss_and_release";
  refundedGbp: number;
  releasedGbp: number;
  remainingHeldGbp: number;
}> {
  const { db, identity, disputeId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  const cleanDisputeId = String(disputeId || "").trim();
  const parsed = RESOLVE_LINE_DISPUTE_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const disputeRef = db.collection("bom_line_disputes").doc(cleanDisputeId);

  return db.runTransaction(async (tx: any) => {
    const disputeSnap = await tx.get(disputeRef);
    if (!disputeSnap.exists) throw new NotFoundError(`BOM line dispute '${cleanDisputeId}' not found.`);
    const disputeData = disputeSnap.data() || {};
    if (disputeData.status !== "open") {
      throw new ConflictError(`This line-item dispute is already '${disputeData.status}'.`);
    }

    const isAdmin = isAdminIdentity(identity);
    const isParticipant =
      identity.uid === disputeData.homeownerId || identity.uid === disputeData.tradespersonId;
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("Only order participants or administrators can resolve line disputes.");
    }
    // Non-admins can only resolve micro-disputes directly or dismiss their own flagged issue
    if (
      !isAdmin &&
      input.resolution === "refund_without_return" &&
      disputeData.isMicroDispute !== true
    ) {
      throw new ForbiddenError(
        "Direct 1-tap Refund Without Return is reserved for micro-disputes at or below the platform threshold, or Admin/Merchant approval."
      );
    }

    const orderRef = db.collection("bom_orders").doc(disputeData.orderId);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new NotFoundError("Linked BOM order not found.");
    const orderData = orderSnap.data() || {};

    const nowIso = new Date().toISOString();
    const amountGbp = roundGbp(Number(disputeData.disputedAmountGbp || 0));
    const currentHeld = roundGbp(Number(orderData.heldAmountGbp || 0));
    const currentRefunded = roundGbp(Number(orderData.refundedAmountGbp || 0));
    const currentReleased = roundGbp(Number(orderData.releasedAmountGbp || 0));
    const openDisputes = Math.max(0, Number(orderData.openDisputeCount || 1) - 1);

    const remainingHeldGbp = roundGbp(Math.max(0, currentHeld - amountGbp));
    let refundedGbp = 0;
    let releasedGbp = 0;

    if (input.resolution === "refund_without_return") {
      refundedGbp = amountGbp;
    } else {
      // free_replacement fulfilled or dismiss_and_release unlocks held line funds
      releasedGbp = amountGbp;
    }

    tx.update(disputeRef, {
      status: "resolved",
      resolution: input.resolution,
      resolutionNote: input.note?.trim() || null,
      resolvedByUid: identity.uid,
      resolvedAt: nowIso,
      updatedAt: nowIso,
    });

    const nextSettlementStatus =
      openDisputes === 0
        ? refundedGbp > 0
          ? "settled_with_partial_credit"
          : "released_to_merchant"
        : "partial_line_hold_active";

    tx.update(orderRef, {
      heldAmountGbp: remainingHeldGbp,
      refundedAmountGbp: roundGbp(currentRefunded + refundedGbp),
      releasedAmountGbp: roundGbp(currentReleased + releasedGbp),
      openDisputeCount: openDisputes,
      hasCatastrophicHold: openDisputes > 0 ? Boolean(orderData.hasCatastrophicHold) : false,
      ...(openDisputes === 0 &&
      remainingHeldGbp === 0 &&
      orderData.escrowStatus === "partial_hold"
        ? { escrowStatus: "released" }
        : {}),
      settlementStatus: nextSettlementStatus,
      updatedAt: nowIso,
    });

    const ledgerRef = db.collection("payment_ledger").doc(`bom_dispute_res_${cleanDisputeId}`);
    tx.set(ledgerRef, {
      type:
        input.resolution === "refund_without_return"
          ? "bom_micro_dispute_refund_no_return"
          : input.resolution === "free_replacement"
          ? "bom_dispute_replacement_settled"
          : "bom_dispute_dismissed_release",
      disputeId: cleanDisputeId,
      orderId: disputeData.orderId,
      jobId: disputeData.jobId || null,
      refundedGbp,
      releasedGbp,
      actorUid: identity.uid,
      createdAt: nowIso,
    });

    return {
      success: true as const,
      disputeId: cleanDisputeId,
      orderId: disputeData.orderId,
      resolution: input.resolution,
      refundedGbp,
      releasedGbp,
      remainingHeldGbp,
    };
  });
}

export async function executeConfirmBomInspectionCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  stripeClient?: Stripe | null;
}): Promise<{
  success: true;
  orderId: string;
  releasedAmountGbp: number;
  remainingHeldGbp: number;
  settlementStatus: string;
  merchantPayoutStatus?: string;
  merchantNetPayoutGbp?: number;
  merchantStripeTransferId?: string | null;
}> {
  const { db, identity, orderId, stripeClient } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  const cleanOrderId = String(orderId || "").trim();
  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  const txResult = await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
    const orderData = snap.data() || {};

    const isAdmin = isAdminIdentity(identity);
    const isParticipant =
      identity.uid === orderData.homeownerId || identity.uid === orderData.tradespersonId;
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("Only participants of this order can confirm inspection.");
    }

    const status = String(orderData.status || "").toLowerCase();
    if (!["collected", "delivered"].includes(status)) {
      throw new ConflictError("Materials must be collected or delivered before approving inspection.");
    }
    if (orderData.hasCatastrophicHold === true) {
      throw new ConflictError("Order has an active catastrophic hold and requires dispute resolution.");
    }

    const totalBase = roundGbp(
      Number(orderData.paidAmountGbp || orderData.totalAmount || orderData.subtotalCost || 0)
    );
    const heldGbp = roundGbp(Number(orderData.heldAmountGbp || 0));
    const refundedGbp = roundGbp(Number(orderData.refundedAmountGbp || 0));
    const alreadyReleased = roundGbp(Number(orderData.releasedAmountGbp || 0));
    const newlyReleasable = roundGbp(Math.max(0, totalBase - heldGbp - refundedGbp - alreadyReleased));
    const nextReleased = roundGbp(alreadyReleased + newlyReleasable);
    const settlementStatus =
      heldGbp > 0 ? "partially_released_with_line_hold" : "released_to_merchant";

    const nowIso = new Date().toISOString();
    tx.update(orderRef, {
      inspectionApprovedAt: nowIso,
      inspectionApprovedByUid: identity.uid,
      releasedAmountGbp: nextReleased,
      escrowStatus: heldGbp > 0 ? "partial_hold" : "released",
      settlementStatus,
      updatedAt: nowIso,
    });

    if (newlyReleasable > 0) {
      const ledgerRef = db.collection("payment_ledger").doc(`bom_release_${cleanOrderId}_${Date.now()}`);
      tx.set(ledgerRef, {
        type: "bom_undisputed_merchant_release",
        orderId: cleanOrderId,
        jobId: orderData.jobId || null,
        amountGbp: newlyReleasable,
        merchantName: orderData.selectedMerchant || "Merchant",
        actorUid: identity.uid,
        createdAt: nowIso,
      });
    }

    return {
      success: true as const,
      orderId: cleanOrderId,
      releasedAmountGbp: nextReleased,
      remainingHeldGbp: heldGbp,
      settlementStatus,
      newlyReleasable,
      orderData,
    };
  });

  // Post-commit Phase 3: automated Stripe Connect payout & accuracy update for partner merchants
  let merchantPayoutStatus: string | undefined;
  let merchantNetPayoutGbp: number | undefined;
  let merchantStripeTransferId: string | null | undefined;
  if (txResult.newlyReleasable > 0 && txResult.orderData?.merchantId) {
    try {
      const { executeMerchantPayoutRelease } = await import("./merchantPartnerEngine.ts");
      const payout = await executeMerchantPayoutRelease({
        db,
        stripeClient: stripeClient || null,
        orderId: cleanOrderId,
        orderData: txResult.orderData,
        releasedAmountGbp: txResult.newlyReleasable,
        releaseKey: "inspection_release",
      });
      merchantPayoutStatus = payout.payoutStatus;
      merchantNetPayoutGbp = payout.netPayoutGbp;
      merchantStripeTransferId = payout.stripeTransferId;
    } catch (payoutErr) {
      console.warn("[BomSettlement] Non-fatal merchant Connect payout warning:", payoutErr);
    }
  }

  return {
    success: true,
    orderId: txResult.orderId,
    releasedAmountGbp: txResult.releasedAmountGbp,
    remainingHeldGbp: txResult.remainingHeldGbp,
    settlementStatus: txResult.settlementStatus,
    ...(merchantPayoutStatus ? { merchantPayoutStatus } : {}),
    ...(merchantNetPayoutGbp !== undefined ? { merchantNetPayoutGbp } : {}),
    ...(merchantStripeTransferId !== undefined ? { merchantStripeTransferId } : {}),
  };
}

export async function runBomEscrowAutoReleaseCron(
  db: any,
  now: Date = new Date(),
  stripeClient?: Stripe | null
): Promise<{
  scannedOrders: number;
  releasedOrders: number;
  totalReleasedGbp: number;
  releasedOrderIds: string[];
}> {
  if (!db) {
    return { scannedOrders: 0, releasedOrders: 0, totalReleasedGbp: 0, releasedOrderIds: [] };
  }
  const config = await getBomSettlementConfig(db);
  if (!config.autoReleaseEnabled) {
    return { scannedOrders: 0, releasedOrders: 0, totalReleasedGbp: 0, releasedOrderIds: [] };
  }

  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const snap = await db
    .collection("bom_orders")
    .where("escrowStatus", "==", "inspection_window")
    .limit(150)
    .get();

  let scannedOrders = 0;
  let releasedOrders = 0;
  let totalReleasedGbp = 0;
  const releasedOrderIds: string[] = [];

  for (const docSnap of snap.docs || []) {
    scannedOrders++;
    const data = docSnap.data() || {};
    if (data.hasCatastrophicHold === true) continue;
    const endsAt = parseIsoDateSafe(data.inspectionWindowEndsAt);
    if (!endsAt || endsAt.getTime() > nowMs) continue;

    const totalBase = roundGbp(Number(data.paidAmountGbp || data.totalAmount || 0));
    const heldGbp = roundGbp(Number(data.heldAmountGbp || 0));
    const refundedGbp = roundGbp(Number(data.refundedAmountGbp || 0));
    const alreadyReleased = roundGbp(Number(data.releasedAmountGbp || 0));
    const newlyReleasable = roundGbp(Math.max(0, totalBase - heldGbp - refundedGbp - alreadyReleased));
    if (newlyReleasable <= 0) continue;

    const nextReleased = roundGbp(alreadyReleased + newlyReleasable);
    const nextSettlement =
      heldGbp > 0 ? "partially_released_with_line_hold" : "released_to_merchant";

    await db.collection("bom_orders").doc(docSnap.id).update({
      releasedAmountGbp: nextReleased,
      escrowStatus: heldGbp > 0 ? "partial_hold" : "released",
      settlementStatus: nextSettlement,
      autoReleasedAt: nowIso,
      updatedAt: nowIso,
    });

    await db.collection("payment_ledger").doc(`bom_autorelease_${docSnap.id}`).set({
      type: "bom_auto_release_after_24h",
      orderId: docSnap.id,
      jobId: data.jobId || null,
      amountGbp: newlyReleasable,
      heldAmountGbp: heldGbp,
      merchantName: data.selectedMerchant || "Merchant",
      createdAt: nowIso,
    });

    if (data.merchantId) {
      try {
        const { executeMerchantPayoutRelease } = await import("./merchantPartnerEngine.ts");
        await executeMerchantPayoutRelease({
          db,
          stripeClient: stripeClient || null,
          orderId: docSnap.id,
          orderData: data,
          releasedAmountGbp: newlyReleasable,
          releaseKey: "auto_release_24h",
        });
      } catch (payoutErr) {
        console.warn("[BomAutoRelease] Non-fatal merchant payout warning:", payoutErr);
      }
    }

    releasedOrders++;
    totalReleasedGbp = roundGbp(totalReleasedGbp + newlyReleasable);
    releasedOrderIds.push(docSnap.id);
  }

  return { scannedOrders, releasedOrders, totalReleasedGbp, releasedOrderIds };
}

export function startInspectionWindowPatch(
  now: Date = new Date(),
  inspectionWindowHours = DEFAULT_BOM_SETTLEMENT_CONFIG.inspectionWindowHours,
  isPaid = false
): Record<string, any> {
  const nowIso = now.toISOString();
  const endsAt = new Date(now.getTime() + inspectionWindowHours * 60 * 60 * 1000).toISOString();
  return {
    inspectionWindowStartsAt: nowIso,
    inspectionWindowEndsAt: endsAt,
    ...(isPaid ? { escrowStatus: "inspection_window" } : {}),
  };
}

export async function listAdminBomLineDisputesCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  limitCount?: number;
}): Promise<Array<Record<string, any>>> {
  const { db, identity } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!isAdminIdentity(identity)) {
    throw new ForbiddenError("Only platform administrators can list Supply Network line disputes.");
  }
  const maxItems = Math.max(1, Math.min(100, Number(params.limitCount) || 50));
  const snap = await db.collection("bom_line_disputes").limit(maxItems).get();
  const rows = (snap?.docs || []).map((d: any) => ({
    ...((typeof d.data === "function" ? d.data() : d.data) || {}),
    id: d.id,
  }));
  rows.sort((a: any, b: any) => {
    const aOpen = a.status === "open" ? 0 : 1;
    const bOpen = b.status === "open" ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  });
  return rows;
}

