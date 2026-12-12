/**
 * AnyTrader Supply Network — Phase 4: 1-Tap Local Merchant Auto-RFQ,
 * Mid-Job Urgent Variation Fast-Track (with Optional Pre-Authorized Contingency Cap),
 * and Post-Job Leftover Materials Tracking (Return vs Store as Spare in Property Passport).
 *
 * Scope: AnyTrader ONLY (zero AnyRoller dependencies).
 * Security invariants:
 * - RFQ Magic Links NEVER store plaintext tokens in Firestore: only HMAC-SHA256 digests
 *   in `bom_rfq_magic_links` (client rules completely denied) verified with `crypto.timingSafeEqual`.
 * - Winning quote selection strictly enforces `priceValidUntil` expiry and creates an authoritative
 *   `bom_orders` record via `executeCreateBomOrderCommand`.
 * - Contingency cap checks run strictly server-side inside Firestore transactions so traders cannot
 *   bypass homeowner spending limits.
 */

import crypto from "crypto";
import { z } from "zod";
import type { CanonicalIdentity } from "./identity.ts";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import { roundGbp, computeBomFinancialTotals } from "../lib/bomMaterialsHelpers.ts";
import {
  hashMagicLinkSecret,
  rankPartnerMerchantsForBom,
  type TradeMerchantRecord,
} from "./merchantPartnerEngine.ts";
import { executeCreateBomOrderCommand } from "./stage1Commands.ts";

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function isAdminIdentity(identity: CanonicalIdentity): boolean {
  return (
    identity.accountType === "admin" ||
    (identity as any).isAdmin === true ||
    (identity as any).role === "admin"
  );
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractJobParticipants(jobData: Record<string, any>): {
  homeownerId: string | null;
  tradespersonId: string | null;
} {
  const homeownerId =
    jobData.homeownerId || jobData.userId || jobData.ownerId || jobData.customerId || null;
  const tradespersonId =
    jobData.acceptedTradespersonId ||
    jobData.acceptedTraderId ||
    jobData.assignedTraderId ||
    jobData.assignedTradespersonId ||
    jobData.tradespersonId ||
    jobData.traderId ||
    null;
  return { homeownerId, tradespersonId };
}

// ============================================================================
// Validation Schemas
// ============================================================================

const RFQ_ITEM_SCHEMA = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(240),
  sku: z.string().max(120).optional(),
  category: z.string().max(120).optional().default("Materials"),
  quantity: z.number().positive().max(10000),
  unit: z.string().min(1).max(60).default("unit"),
  unitCost: z.number().nonnegative().max(100000).optional().default(0),
  totalCost: z.number().nonnegative().max(500000).optional(),
});

const BROADCAST_RFQ_SCHEMA = z.object({
  items: z.array(RFQ_ITEM_SCHEMA).min(1).max(100),
  prepUrgency: z.enum(["standard", "urgent"]).optional().default("standard"),
  fulfillmentType: z
    .enum([
      "click_and_collect",
      "homeowner_collect",
      "trader_collect",
      "courier_dispatch",
      "merchant_fleet",
    ])
    .optional()
    .default("trader_collect"),
  postcode: z.string().max(16).optional(),
  category: z.string().max(120).optional(),
  bomProfile: z.string().max(80).optional(),
  responseWindowMinutes: z.number().int().min(5).max(120).optional().default(15),
  maxMerchants: z.number().int().min(1).max(5).optional().default(3),
  notes: z.string().trim().max(400).optional(),
});

const SUBMIT_RFQ_QUOTE_SCHEMA = z.object({
  merchantId: z.string().regex(SAFE_ID_REGEX).optional(),
  confirmedBasketTotalGbp: z.number().positive().max(500000),
  stockStatus: z.enum(["all_in_stock", "partial_stock", "substitutes_proposed"]).default("all_in_stock"),
  prepEtaMinutes: z.number().int().min(15).max(480).default(150),
  priceValidMinutes: z.number().int().min(15).max(1440).default(240),
  notes: z.string().trim().max(400).optional(),
  substituteNotes: z.string().trim().max(400).optional(),
});

const SELECT_RFQ_QUOTE_SCHEMA = z.object({
  fulfillmentType: z
    .enum([
      "click_and_collect",
      "homeowner_collect",
      "trader_collect",
      "courier_dispatch",
      "merchant_fleet",
    ])
    .optional(),
  prepUrgency: z.enum(["standard", "urgent"]).optional(),
  paymentSource: z
    .enum(["homeowner_materials_escrow", "trader_trade_credit", "stripe_card"])
    .optional()
    .default("homeowner_materials_escrow"),
  deliveryAddress: z.string().max(260).optional(),
});

const SET_CONTINGENCY_CAP_SCHEMA = z.object({
  enabled: z.boolean(),
  contingencyCapGbp: z.number().min(0).max(5000),
});

const URGENT_VARIATION_SCHEMA = z.object({
  reason: z.string().trim().min(3).max(300),
  items: z.array(RFQ_ITEM_SCHEMA).min(1).max(50),
  selectedMerchant: z.object({
    merchantId: z.string().regex(SAFE_ID_REGEX).optional(),
    isPartnerMerchant: z.boolean().optional(),
    brand: z.string().min(1).max(80),
    merchantName: z.string().min(1).max(140),
    branchAddress: z.string().max(250).optional().default(""),
    basketTotal: z.number().positive().max(100000),
  }),
  fulfillmentType: z
    .enum([
      "click_and_collect",
      "homeowner_collect",
      "trader_collect",
      "courier_dispatch",
      "merchant_fleet",
    ])
    .optional()
    .default("trader_collect"),
  prepUrgency: z.enum(["standard", "urgent"]).optional().default("urgent"),
  paymentSource: z
    .enum(["homeowner_materials_escrow", "trader_trade_credit", "stripe_card"])
    .optional()
    .default("homeowner_materials_escrow"),
});

const RESPOND_VARIATION_SCHEMA = z.object({
  variationId: z.string().min(1).max(120),
  decision: z.enum(["approve", "decline"]),
  note: z.string().trim().max(300).optional(),
});

const RECORD_LEFTOVER_SCHEMA = z.object({
  itemId: z.string().min(1).max(120).optional(),
  itemName: z.string().trim().min(2).max(200),
  sku: z.string().trim().max(120).optional(),
  leftoverQuantity: z.number().positive().max(10000),
  unit: z.string().trim().min(1).max(60).default("unit"),
  unitCost: z.number().nonnegative().max(100000).optional().default(0),
  disposition: z.enum(["return_requested", "stored_as_spare"]),
  storageLocation: z.string().trim().max(160).optional(),
  notes: z.string().trim().max(400).optional(),
});

// ============================================================================
// 1. Hardened RFQ Magic Links (HMAC-SHA256 Digest Only)
// ============================================================================

export async function mintRfqMagicLink(params: {
  db: any;
  rfqId: string;
  merchantId: string;
  merchantName: string;
  originUrl?: string;
  ttlHours?: number;
}): Promise<{
  tokenId: string;
  rawToken: string;
  magicPath: string;
  magicUrl: string;
  expiresAt: string;
}> {
  const { db, rfqId, merchantId, merchantName, originUrl, ttlHours = 24 } = params;
  const tokenId = `rfqml_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
  const secretPart = crypto.randomBytes(24).toString("base64url");
  const rawToken = `${tokenId}.${secretPart}`;
  const tokenHash = hashMagicLinkSecret(tokenId, secretPart);

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000).toISOString();

  // Strictly store ONLY tokenHash in Firestore — never rawToken
  await db.collection("bom_rfq_magic_links").doc(tokenId).set({
    id: tokenId,
    tokenHash,
    rfqId,
    merchantId,
    merchantName,
    revoked: false,
    usedCount: 0,
    expiresAt,
    createdAt: nowIso,
  });

  const magicPath = `/merchant-rfq/${encodeURIComponent(rawToken)}`;
  const cleanOrigin = (originUrl || process.env.APP_URL || "").replace(/\/$/, "");
  const magicUrl = cleanOrigin ? `${cleanOrigin}${magicPath}` : magicPath;

  return { tokenId, rawToken, magicPath, magicUrl, expiresAt };
}

export async function verifyRfqMagicLinkToken(params: {
  db: any;
  rawToken: string;
}): Promise<{
  tokenId: string;
  rfqId: string;
  merchantId: string;
  merchantName: string;
  expiresAt: string;
}> {
  const { db, rawToken } = params;
  const trimmed = String(rawToken || "").trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    throw new ForbiddenError("Invalid merchant RFQ link.");
  }
  const tokenId = trimmed.slice(0, dotIdx);
  const secretPart = trimmed.slice(dotIdx + 1);
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(tokenId) || secretPart.length < 16) {
    throw new ForbiddenError("Invalid merchant RFQ link.");
  }

  const ref = db.collection("bom_rfq_magic_links").doc(tokenId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new ForbiddenError("Merchant RFQ link not found or expired.");
  }
  const data = snap.data() || {};
  if (data.revoked === true) {
    throw new ForbiddenError("Merchant RFQ link has been revoked.");
  }
  const expMs = new Date(data.expiresAt || 0).getTime();
  if (!Number.isFinite(expMs) || Date.now() > expMs) {
    throw new ForbiddenError("Merchant RFQ link has expired.");
  }
  const expectedHash = hashMagicLinkSecret(tokenId, secretPart);
  if (!timingSafeStringEqual(expectedHash, String(data.tokenHash || ""))) {
    throw new ForbiddenError("Invalid merchant RFQ link signature.");
  }

  await ref.update({
    usedCount: Number(data.usedCount || 0) + 1,
    lastUsedAt: new Date().toISOString(),
  });

  return {
    tokenId,
    rfqId: String(data.rfqId),
    merchantId: String(data.merchantId),
    merchantName: String(data.merchantName || "Partner Merchant"),
    expiresAt: String(data.expiresAt),
  };
}

// ============================================================================
// 2. 1-Tap Local Merchant Auto-RFQ Broadcast, Quoting, Selection & Price Refresh
// ============================================================================

export async function executeBroadcastBomRfqCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  payload: unknown;
  originUrl?: string;
}): Promise<{
  success: true;
  rfq: Record<string, any>;
  invitedCount: number;
  issuedMagicTokenIds: string[];
}> {
  const { db, identity, jobId, payload, originUrl } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  if (!SAFE_ID_REGEX.test(jobId)) throw new BadRequestError("Invalid jobId.");

  const parsed = BROADCAST_RFQ_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;

  const jobSnap = await db.collection("jobs").doc(jobId).get();
  if (!jobSnap.exists) throw new NotFoundError(`Job '${jobId}' not found.`);
  const jobData = jobSnap.data() || {};
  const { homeownerId, tradespersonId } = extractJobParticipants(jobData);
  const isAdmin = isAdminIdentity(identity);
  if (!isAdmin && identity.uid !== homeownerId && identity.uid !== tradespersonId) {
    throw new ForbiddenError("Only the job homeowner, assigned tradesperson, or admin can broadcast a BOM RFQ.");
  }

  // Enforce Phase 1 collaborative spec-check gate before broadcasting edited BOMs
  const bomApproval = String(jobData.bomApprovalStatus || "").toLowerCase();
  if (!isAdmin && (bomApproval === "trader_spec_check" || bomApproval === "changes_requested")) {
    throw new ConflictError("Resolve pending tradesperson BOM spec-check before requesting live merchant quotes.");
  }

  const postcode = input.postcode || jobData.postcode || jobData.estimatePostcodeArea || "SW1";
  const category = input.category || jobData.category || "General Building";
  const ranked = await rankPartnerMerchantsForBom({
    db,
    postcode,
    lat: typeof jobData.lat === "number" ? jobData.lat : null,
    lng: typeof jobData.lng === "number" ? jobData.lng : null,
    category,
    bomProfile: input.bomProfile || null,
    items: input.items,
  });

  const topMerchants = ranked.slice(0, input.maxMerchants);
  if (topMerchants.length === 0) {
    throw new ConflictError(
      "No active local partner merchants are onboarded in this area yet. Use Self-Purchase Assist or onboard a local supplier in Admin."
    );
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const quoteDeadlineAt = new Date(
    now.getTime() + input.responseWindowMinutes * 60 * 1000
  ).toISOString();
  const rfqId = `rfq_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

  const invitedMerchants: Array<Record<string, any>> = [];
  const invitedMerchantIds: string[] = [];
  const issuedMagicTokenIds: string[] = [];

  for (const m of topMerchants) {
    const minted = await mintRfqMagicLink({
      db,
      rfqId,
      merchantId: m.merchantId,
      merchantName: m.businessName,
      originUrl,
    });
    issuedMagicTokenIds.push(minted.tokenId);
    invitedMerchantIds.push(m.merchantId);

    const mSnap = await db.collection("trade_merchants").doc(m.merchantId).get();
    const mData = mSnap.exists ? (mSnap.data() as TradeMerchantRecord) : null;

    invitedMerchants.push({
      merchantId: m.merchantId,
      merchantName: m.businessName,
      branchName: m.branchName,
      address: m.address,
      postcode: m.postcode,
      distanceMiles: m.distanceMiles,
      accuracyScore: m.accuracyScore,
      prepWindowLabel: m.prepWindowLabel,
      status: "invited",
      magicTokenId: minted.tokenId,
    });

    if (mData?.ownerUid) {
      await db.collection("notifications").add({
        userId: mData.ownerUid,
        title:
          input.prepUrgency === "urgent"
            ? "URGENT 15-Min Local BOM RFQ — Submit Live Quote"
            : "New 15-Min Local BOM RFQ — Submit Live Quote",
        message: `${input.items.length} materials requested near ${postcode} (${jobData.title || "Trade Job"}). Submit your confirmed basket price & prep ETA in Merchant Portal.`,
        type: "quote",
        link: "/merchant-portal",
        read: false,
        createdAt: nowIso,
      });
    }
  }

  const estimatedSubtotalGbp = roundGbp(
    input.items.reduce(
      (sum, item) =>
        sum +
        Number(item.totalCost ?? Number(item.unitCost || 0) * Math.max(1, Number(item.quantity || 1))),
      0
    )
  );

  const rfqRecord: Record<string, any> = {
    id: rfqId,
    jobId,
    jobTitle: String(jobData.title || "TradeOS Job").slice(0, 180),
    category,
    postcode,
    homeownerId,
    tradespersonId,
    requestedByUid: identity.uid,
    items: input.items.map((item) => ({
      ...item,
      totalCost: roundGbp(
        Number(item.totalCost ?? Number(item.unitCost || 0) * Math.max(1, Number(item.quantity || 1)))
      ),
    })),
    itemCount: input.items.length,
    estimatedSubtotalGbp,
    prepUrgency: input.prepUrgency,
    fulfillmentType: input.fulfillmentType,
    notes: input.notes || null,
    invitedMerchantIds,
    invitedMerchants,
    status: "open",
    responseWindowMinutes: input.responseWindowMinutes,
    quoteDeadlineAt,
    selectedQuoteId: null,
    createdOrderId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await db.collection("bom_rfqs").doc(rfqId).set(rfqRecord);

  return {
    success: true,
    rfq: rfqRecord,
    invitedCount: invitedMerchants.length,
    issuedMagicTokenIds,
  };
}

export async function listJobBomRfqsCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
}): Promise<Array<Record<string, any>>> {
  const { db, identity, jobId } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const jobSnap = await db.collection("jobs").doc(jobId).get();
  if (!jobSnap.exists) throw new NotFoundError(`Job '${jobId}' not found.`);
  const jobData = jobSnap.data() || {};
  const { homeownerId, tradespersonId } = extractJobParticipants(jobData);
  const isAdmin = isAdminIdentity(identity);
  if (!isAdmin && identity.uid !== homeownerId && identity.uid !== tradespersonId) {
    throw new ForbiddenError("Only job participants or admins can view BOM RFQs.");
  }

  const rfqsSnap = await db
    .collection("bom_rfqs")
    .where("jobId", "==", jobId)
    .limit(20)
    .get();

  const nowMs = Date.now();
  const output: Array<Record<string, any>> = [];
  for (const docSnap of rfqsSnap.docs || []) {
    const rfq = { ...(docSnap.data() || {}), id: docSnap.id };
    const quotesSnap = await db
      .collection("bom_rfq_quotes")
      .where("rfqId", "==", docSnap.id)
      .limit(10)
      .get();
    const quotes = (quotesSnap.docs || [])
      .map((qDoc: any) => {
        const q = { ...(qDoc.data() || {}), id: qDoc.id };
        const validMs = new Date(q.priceValidUntil || 0).getTime();
        return {
          ...q,
          isExpired: !Number.isFinite(validMs) || nowMs > validMs,
        };
      })
      .sort((a: any, b: any) => Number(a.confirmedBasketTotalGbp || 0) - Number(b.confirmedBasketTotalGbp || 0));

    output.push({ ...rfq, quotes });
  }

  output.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return output;
}

export async function getRfqMagicLinkContextCommand(params: {
  db: any;
  rawToken: string;
}): Promise<{
  verified: true;
  rfqId: string;
  merchantId: string;
  merchantName: string;
  expiresAt: string;
  rfq: Record<string, any>;
  existingQuote: Record<string, any> | null;
}> {
  const { db, rawToken } = params;
  const link = await verifyRfqMagicLinkToken({ db, rawToken });
  const rfqSnap = await db.collection("bom_rfqs").doc(link.rfqId).get();
  if (!rfqSnap.exists) throw new NotFoundError("RFQ no longer exists.");
  const rfqData = rfqSnap.data() || {};

  const quoteId = `${link.rfqId}_${link.merchantId}`;
  const quoteSnap = await db.collection("bom_rfq_quotes").doc(quoteId).get();

  return {
    verified: true,
    rfqId: link.rfqId,
    merchantId: link.merchantId,
    merchantName: link.merchantName,
    expiresAt: link.expiresAt,
    rfq: {
      id: link.rfqId,
      jobTitle: rfqData.jobTitle || "TradeOS Materials RFQ",
      category: rfqData.category || "Materials",
      postcode: rfqData.postcode || "",
      items: Array.isArray(rfqData.items) ? rfqData.items : [],
      itemCount: Number(rfqData.itemCount || 0),
      estimatedSubtotalGbp: roundGbp(Number(rfqData.estimatedSubtotalGbp || 0)),
      prepUrgency: rfqData.prepUrgency || "standard",
      fulfillmentType: rfqData.fulfillmentType || "trader_collect",
      notes: rfqData.notes || null,
      status: rfqData.status || "open",
      quoteDeadlineAt: rfqData.quoteDeadlineAt || null,
      createdAt: rfqData.createdAt || null,
    },
    existingQuote: quoteSnap.exists ? { ...(quoteSnap.data() || {}), id: quoteSnap.id } : null,
  };
}

export async function executeSubmitBomRfqQuoteCommand(params: {
  db: any;
  actor: {
    via: "portal_auth" | "magic_link";
    uid: string;
    merchantId?: string | null;
    isAdmin?: boolean;
  };
  rfqId: string;
  payload: unknown;
}): Promise<{
  success: true;
  quote: Record<string, any>;
}> {
  const { db, actor, rfqId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");

  const parsed = SUBMIT_RFQ_QUOTE_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;

  const rfqRef = db.collection("bom_rfqs").doc(rfqId);
  const rfqSnap = await rfqRef.get();
  if (!rfqSnap.exists) throw new NotFoundError(`BOM RFQ '${rfqId}' not found.`);
  const rfqData = rfqSnap.data() || {};
  if (rfqData.status === "awarded" || rfqData.status === "cancelled") {
    throw new ConflictError(`Cannot submit quote because RFQ status is '${rfqData.status}'.`);
  }

  let resolvedMerchantId = actor.merchantId || input.merchantId || null;
  if (!resolvedMerchantId && actor.via === "portal_auth") {
    const ownedSnap = await db
      .collection("trade_merchants")
      .where("ownerUid", "==", actor.uid)
      .limit(1)
      .get();
    resolvedMerchantId = ownedSnap.docs?.[0]?.id || null;
  }
  if (!resolvedMerchantId) {
    throw new BadRequestError("merchantId is required to submit a live RFQ quote.");
  }

  const merchantSnap = await db.collection("trade_merchants").doc(resolvedMerchantId).get();
  if (!merchantSnap.exists) throw new NotFoundError("Partner merchant not found.");
  const merchant = merchantSnap.data() as TradeMerchantRecord;

  if (actor.via === "portal_auth" && !actor.isAdmin) {
    const staff: string[] = Array.isArray(merchant.staffUids) ? merchant.staffUids : [];
    if (merchant.ownerUid !== actor.uid && !staff.includes(actor.uid)) {
      throw new ForbiddenError("Only staff of this partner merchant can submit quotes on its behalf.");
    }
  }

  const invitedIds: string[] = Array.isArray(rfqData.invitedMerchantIds)
    ? rfqData.invitedMerchantIds
    : [];
  if (!actor.isAdmin && !invitedIds.includes(resolvedMerchantId)) {
    throw new ForbiddenError("This merchant was not invited to quote on this RFQ.");
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const priceValidUntil = new Date(
    now.getTime() + input.priceValidMinutes * 60 * 1000
  ).toISOString();
  const confirmedNet = roundGbp(input.confirmedBasketTotalGbp);
  const totals = computeBomFinancialTotals(confirmedNet);
  const quoteId = `${rfqId}_${resolvedMerchantId}`;

  const invitedMeta = Array.isArray(rfqData.invitedMerchants)
    ? rfqData.invitedMerchants.find((m: any) => m.merchantId === resolvedMerchantId)
    : null;

  const quoteRecord: Record<string, any> = {
    id: quoteId,
    rfqId,
    jobId: rfqData.jobId,
    homeownerId: rfqData.homeownerId || null,
    tradespersonId: rfqData.tradespersonId || null,
    merchantId: resolvedMerchantId,
    merchantOwnerUid: merchant.ownerUid || null,
    merchantName: merchant.businessName,
    brand: merchant.brand || merchant.businessName,
    branchName: merchant.branchName,
    branchAddress: `${merchant.address}, ${merchant.postcode}`,
    distanceMiles: Number(invitedMeta?.distanceMiles ?? 0),
    accuracyScore: Number(merchant.accuracyScore ?? 100),
    confirmedBasketTotalGbp: confirmedNet,
    vatAmountGbp: totals.vatAmount,
    totalIncVatGbp: totals.totalAmount,
    stockStatus: input.stockStatus,
    prepEtaMinutes: input.prepEtaMinutes,
    priceValidUntil,
    notes: input.notes || null,
    substituteNotes: input.substituteNotes || null,
    status: "submitted",
    submittedByActor: actor.uid,
    submittedAt: nowIso,
    updatedAt: nowIso,
  };

  await db.collection("bom_rfq_quotes").doc(quoteId).set(quoteRecord);

  const updatedInvited = Array.isArray(rfqData.invitedMerchants)
    ? rfqData.invitedMerchants.map((m: any) =>
        m.merchantId === resolvedMerchantId
          ? {
              ...m,
              status: "quoted",
              quotedAt: nowIso,
              confirmedBasketTotalGbp: confirmedNet,
              prepEtaMinutes: input.prepEtaMinutes,
              priceValidUntil,
            }
          : m
      )
    : [];

  await rfqRef.update({
    invitedMerchants: updatedInvited,
    updatedAt: nowIso,
  });

  const notifyUids = Array.from(
    new Set([rfqData.homeownerId, rfqData.tradespersonId].filter(Boolean))
  ) as string[];
  for (const uid of notifyUids) {
    await db.collection("notifications").add({
      userId: uid,
      title: `Live Merchant Quote Received: £${confirmedNet.toFixed(2)}`,
      message: `${merchant.businessName} (${merchant.branchName}) confirmed £${confirmedNet.toFixed(2)} + VAT (${input.stockStatus.replace(/_/g, " ")}, ready in ~${input.prepEtaMinutes} mins).`,
      type: "quote",
      link: `/job/${rfqData.jobId}`,
      read: false,
      createdAt: nowIso,
    });
  }

  return { success: true, quote: quoteRecord };
}

export async function executeSelectBomRfqQuoteCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  rfqId: string;
  quoteId: string;
  payload: unknown;
}): Promise<{
  success: true;
  rfqId: string;
  quoteId: string;
  order: Record<string, any>;
}> {
  const { db, identity, rfqId, quoteId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = SELECT_RFQ_QUOTE_SCHEMA.safeParse(payload || {});
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;

  const rfqRef = db.collection("bom_rfqs").doc(rfqId);
  const rfqSnap = await rfqRef.get();
  if (!rfqSnap.exists) throw new NotFoundError(`BOM RFQ '${rfqId}' not found.`);
  const rfqData = rfqSnap.data() || {};

  const isAdmin = isAdminIdentity(identity);
  const isParticipant =
    identity.uid === rfqData.homeownerId || identity.uid === rfqData.tradespersonId;
  if (!isAdmin && !isParticipant) {
    throw new ForbiddenError("Only job participants or admins can award a local merchant RFQ.");
  }
  if (rfqData.status === "awarded") {
    throw new ConflictError("A winning quote has already been selected for this RFQ.");
  }

  const quoteRef = db.collection("bom_rfq_quotes").doc(quoteId);
  const quoteSnap = await quoteRef.get();
  if (!quoteSnap.exists) throw new NotFoundError(`RFQ quote '${quoteId}' not found.`);
  const quoteData = quoteSnap.data() || {};
  if (quoteData.rfqId !== rfqId) {
    throw new BadRequestError("Quote does not belong to this RFQ.");
  }

  const validUntilMs = new Date(quoteData.priceValidUntil || 0).getTime();
  if (!Number.isFinite(validUntilMs) || Date.now() > validUntilMs) {
    throw new ConflictError(
      "This live merchant quote has expired. Tap Refresh Price to request an updated quote."
    );
  }

  // Scale item unit costs proportionally so itemized sum equals merchant's confirmed basket price cleanly
  const rawItems: any[] = Array.isArray(rfqData.items) ? rfqData.items : [];
  const rawSum = rawItems.reduce(
    (s, i) => s + Number(i.unitCost || 0) * Math.max(1, Number(i.quantity || 1)),
    0
  );
  const confirmedTotal = roundGbp(Number(quoteData.confirmedBasketTotalGbp || 0));
  const scaleFactor = rawSum > 0 ? confirmedTotal / rawSum : 1;
  const scaledItems = rawItems.map((i, idx) => {
    const qty = Math.max(1, Number(i.quantity || 1));
    const unitCost =
      rawSum > 0
        ? roundGbp(Number(i.unitCost || 0) * scaleFactor)
        : idx === 0
        ? roundGbp(confirmedTotal / qty)
        : 0;
    return {
      ...i,
      unitCost,
      totalCost: roundGbp(unitCost * qty),
    };
  });

  // Create authoritative BOM order linked to winning partner merchant
  const order = await executeCreateBomOrderCommand({
    db,
    identity,
    payload: {
      jobId: rfqData.jobId,
      jobTitle: rfqData.jobTitle,
      homeownerId: rfqData.homeownerId || undefined,
      items: scaledItems,
      selectedMerchant: {
        merchantId: quoteData.merchantId,
        isPartnerMerchant: true,
        brand: quoteData.brand || quoteData.merchantName,
        merchantName: `${quoteData.merchantName} — ${quoteData.branchName}`,
        branchAddress: quoteData.branchAddress || "",
        basketTotal: confirmedTotal,
        tradeSavingsAmount: 0,
      },
      fulfillmentType: input.fulfillmentType || rfqData.fulfillmentType || "trader_collect",
      prepUrgency: input.prepUrgency || rfqData.prepUrgency || "standard",
      phaseLabel: `Awarded Local Auto-RFQ (${quoteData.merchantName})`,
      paymentSource: input.paymentSource,
      ...(input.deliveryAddress
        ? {
            courierDetails: {
              deliveryAddress: input.deliveryAddress,
              pickupBranch: quoteData.branchName,
              pickupAddress: quoteData.branchAddress,
              vanType: "swb_van",
              vanTypeLabel: "SWB Trade Van",
              courierFee: 32,
            },
          }
        : {}),
    },
  });

  const nowIso = new Date().toISOString();
  await quoteRef.update({
    status: "selected",
    selectedAt: nowIso,
    selectedByUid: identity.uid,
    createdOrderId: order.id,
    updatedAt: nowIso,
  });

  // Mark competing quotes as not_selected
  const allQuotesSnap = await db
    .collection("bom_rfq_quotes")
    .where("rfqId", "==", rfqId)
    .limit(10)
    .get();
  for (const qDoc of allQuotesSnap.docs || []) {
    if (qDoc.id !== quoteId) {
      await db.collection("bom_rfq_quotes").doc(qDoc.id).update({
        status: "not_selected",
        updatedAt: nowIso,
      });
    }
  }

  await rfqRef.update({
    status: "awarded",
    selectedQuoteId: quoteId,
    createdOrderId: order.id,
    awardedAt: nowIso,
    updatedAt: nowIso,
  });

  return { success: true, rfqId, quoteId, order };
}

export async function executeRefreshBomRfqPriceCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  rfqId: string;
  quoteId: string;
  originUrl?: string;
}): Promise<{
  success: true;
  rfqId: string;
  quoteId: string;
  newDeadlineAt: string;
  newMagicTokenId: string;
}> {
  const { db, identity, rfqId, quoteId, originUrl } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const rfqRef = db.collection("bom_rfqs").doc(rfqId);
  const rfqSnap = await rfqRef.get();
  if (!rfqSnap.exists) throw new NotFoundError(`BOM RFQ '${rfqId}' not found.`);
  const rfqData = rfqSnap.data() || {};

  const isAdmin = isAdminIdentity(identity);
  const isParticipant =
    identity.uid === rfqData.homeownerId || identity.uid === rfqData.tradespersonId;
  if (!isAdmin && !isParticipant) {
    throw new ForbiddenError("Only job participants or admins can refresh an RFQ quote price.");
  }

  const quoteRef = db.collection("bom_rfq_quotes").doc(quoteId);
  const quoteSnap = await quoteRef.get();
  if (!quoteSnap.exists) throw new NotFoundError(`RFQ quote '${quoteId}' not found.`);
  const quoteData = quoteSnap.data() || {};

  const now = new Date();
  const nowIso = now.toISOString();
  const newDeadlineAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();

  const minted = await mintRfqMagicLink({
    db,
    rfqId,
    merchantId: quoteData.merchantId,
    merchantName: quoteData.merchantName,
    originUrl,
  });

  await quoteRef.update({
    status: "refresh_requested",
    refreshRequestedAt: nowIso,
    updatedAt: nowIso,
  });

  await rfqRef.update({
    status: "open",
    quoteDeadlineAt: newDeadlineAt,
    updatedAt: nowIso,
  });

  if (quoteData.merchantOwnerUid) {
    await db.collection("notifications").add({
      userId: quoteData.merchantOwnerUid,
      title: "1-Tap Price Refresh Requested on BOM RFQ",
      message: `Buyer requested a fresh live price confirmation for ${rfqData.jobTitle} (15-min window).`,
      type: "quote",
      link: "/merchant-portal",
      read: false,
      createdAt: nowIso,
    });
  }

  return {
    success: true,
    rfqId,
    quoteId,
    newDeadlineAt,
    newMagicTokenId: minted.tokenId,
  };
}

// ============================================================================
// 3. Mid-Job Urgent Variation Fast-Track & Pre-Authorized Contingency Cap
// ============================================================================

export async function executeSetJobContingencyCapCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  payload: unknown;
}): Promise<{
  success: true;
  jobId: string;
  bomContingencyEnabled: boolean;
  bomContingencyCapGbp: number;
  bomContingencySpentGbp: number;
}> {
  const { db, identity, jobId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = SET_CONTINGENCY_CAP_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const jobRef = db.collection("jobs").doc(jobId);

  return db.runTransaction(async (tx: any) => {
    const snap = await tx.get(jobRef);
    if (!snap.exists) throw new NotFoundError(`Job '${jobId}' not found.`);
    const jobData = snap.data() || {};
    const { homeownerId } = extractJobParticipants(jobData);
    if (!isAdminIdentity(identity) && identity.uid !== homeownerId) {
      throw new ForbiddenError("Only the homeowner or admin can configure the mid-job materials contingency cap.");
    }

    const capGbp = input.enabled ? roundGbp(input.contingencyCapGbp) : 0;
    const spentGbp = roundGbp(Number(jobData.bomContingencySpentGbp || 0));
    const nowIso = new Date().toISOString();

    tx.update(jobRef, {
      bomContingencyEnabled: input.enabled,
      bomContingencyCapGbp: capGbp,
      bomContingencySpentGbp: spentGbp,
      bomContingencyUpdatedAt: nowIso,
      updatedAt: nowIso,
    });

    return {
      success: true as const,
      jobId,
      bomContingencyEnabled: input.enabled,
      bomContingencyCapGbp: capGbp,
      bomContingencySpentGbp: spentGbp,
    };
  });
}

export async function executeCreateUrgentVariationBomCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  payload: unknown;
}): Promise<{
  success: true;
  mode: "auto_approved_order_created" | "pending_homeowner_approval";
  variationId: string;
  variationTotalIncVatGbp: number;
  remainingContingencyGbp: number;
  order?: Record<string, any>;
}> {
  const { db, identity, jobId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = URGENT_VARIATION_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const totals = computeBomFinancialTotals(roundGbp(input.selectedMerchant.basketTotal));
  const variationId = `var_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const jobRef = db.collection("jobs").doc(jobId);

  const checkResult = await db.runTransaction(async (tx: any) => {
    const jobSnap = await tx.get(jobRef);
    if (!jobSnap.exists) throw new NotFoundError(`Job '${jobId}' not found.`);
    const jobData = jobSnap.data() || {};
    const { homeownerId, tradespersonId } = extractJobParticipants(jobData);
    const isAdmin = isAdminIdentity(identity);
    const isHomeowner = identity.uid === homeownerId;
    const isTrader = identity.uid === tradespersonId;
    if (!isAdmin && !isHomeowner && !isTrader) {
      throw new ForbiddenError("Only the job homeowner, assigned tradesperson, or admin can raise a mid-job variation BOM.");
    }

    const capEnabled = jobData.bomContingencyEnabled === true;
    const capGbp = roundGbp(Number(jobData.bomContingencyCapGbp || 0));
    const spentGbp = roundGbp(Number(jobData.bomContingencySpentGbp || 0));
    const remainingBefore = roundGbp(Math.max(0, capGbp - spentGbp));
    const canAutoApprove =
      isAdmin || isHomeowner || (capEnabled && totals.totalAmount <= remainingBefore);

    const nowIso = new Date().toISOString();

    if (canAutoApprove) {
      const nextSpent = capEnabled && isTrader ? roundGbp(spentGbp + totals.totalAmount) : spentGbp;
      tx.update(jobRef, {
        bomContingencySpentGbp: nextSpent,
        updatedAt: nowIso,
      });
      return {
        autoApprove: true,
        homeownerId,
        jobTitle: jobData.title || "TradeOS Job",
        remainingContingencyGbp: roundGbp(Math.max(0, capGbp - nextSpent)),
      };
    }

    // Over contingency cap -> queue for 1-tap Homeowner approval
    const pendingVariation = {
      id: variationId,
      reason: input.reason,
      items: input.items,
      selectedMerchant: input.selectedMerchant,
      fulfillmentType: input.fulfillmentType,
      prepUrgency: input.prepUrgency,
      paymentSource: input.paymentSource,
      subtotalGbp: totals.subtotalCost,
      vatAmountGbp: totals.vatAmount,
      totalIncVatGbp: totals.totalAmount,
      requestedByUid: identity.uid,
      status: "awaiting_homeowner_approval",
      createdAt: nowIso,
    };

    tx.update(jobRef, {
      pendingVariationBom: pendingVariation,
      updatedAt: nowIso,
    });

    if (homeownerId) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: homeownerId,
        title: `Action Needed: Mid-Job Urgent Variation (£${totals.totalAmount.toFixed(2)})`,
        message: `Your tradesperson requested urgent extra materials (${input.reason}) exceeding the pre-authorized contingency cap (£${remainingBefore.toFixed(2)} remaining). Approve in 1 tap.`,
        type: "status",
        link: `/job/${jobId}`,
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      autoApprove: false,
      homeownerId,
      jobTitle: jobData.title || "TradeOS Job",
      remainingContingencyGbp: remainingBefore,
    };
  });

  if (!checkResult.autoApprove) {
    return {
      success: true,
      mode: "pending_homeowner_approval",
      variationId,
      variationTotalIncVatGbp: totals.totalAmount,
      remainingContingencyGbp: checkResult.remainingContingencyGbp,
    };
  }

  const order = await executeCreateBomOrderCommand({
    db,
    identity,
    payload: {
      jobId,
      jobTitle: checkResult.jobTitle,
      homeownerId: checkResult.homeownerId || undefined,
      items: input.items,
      selectedMerchant: {
        ...input.selectedMerchant,
        tradeSavingsAmount: 0,
      },
      fulfillmentType: input.fulfillmentType,
      prepUrgency: input.prepUrgency,
      urgentReason: `Mid-Job Variation: ${input.reason}`,
      phaseLabel: `Urgent Variation — ${input.reason.slice(0, 60)}`,
      paymentSource: input.paymentSource,
    },
  });

  await db.collection("bom_orders").doc(order.id).update({
    isUrgentVariation: true,
    variationId,
    variationReason: input.reason,
    variationApprovalStatus: "pre_authorized_under_cap",
  });

  return {
    success: true,
    mode: "auto_approved_order_created",
    variationId,
    variationTotalIncVatGbp: totals.totalAmount,
    remainingContingencyGbp: checkResult.remainingContingencyGbp,
    order: {
      ...order,
      isUrgentVariation: true,
      variationId,
      variationApprovalStatus: "pre_authorized_under_cap",
    },
  };
}

export async function executeRespondUrgentVariationBomCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  payload: unknown;
}): Promise<{
  success: true;
  decision: "approve" | "decline";
  order?: Record<string, any>;
}> {
  const { db, identity, jobId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = RESPOND_VARIATION_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const jobRef = db.collection("jobs").doc(jobId);
  const jobSnap = await jobRef.get();
  if (!jobSnap.exists) throw new NotFoundError(`Job '${jobId}' not found.`);
  const jobData = jobSnap.data() || {};
  const { homeownerId, tradespersonId } = extractJobParticipants(jobData);

  if (!isAdminIdentity(identity) && identity.uid !== homeownerId) {
    throw new ForbiddenError("Only the homeowner or admin can approve or decline over-cap variation BOMs.");
  }

  const pending = jobData.pendingVariationBom;
  if (!pending || pending.id !== input.variationId) {
    throw new NotFoundError("Matching pending urgent variation BOM not found on this job.");
  }
  if (pending.status !== "awaiting_homeowner_approval") {
    throw new ConflictError(`Variation has already been '${pending.status}'.`);
  }

  const nowIso = new Date().toISOString();
  if (input.decision === "decline") {
    await jobRef.update({
      pendingVariationBom: {
        ...pending,
        status: "declined",
        respondedAt: nowIso,
        responseNote: input.note || null,
      },
      updatedAt: nowIso,
    });
    if (tradespersonId) {
      await db.collection("notifications").add({
        userId: tradespersonId,
        title: "Mid-Job Variation Declined by Homeowner",
        message: `Homeowner declined urgent variation "${pending.reason}"${input.note ? `: ${input.note}` : "."}`,
        type: "status",
        link: `/job/${jobId}`,
        read: false,
        createdAt: nowIso,
      });
    }
    return { success: true, decision: "decline" };
  }

  const order = await executeCreateBomOrderCommand({
    db,
    identity,
    payload: {
      jobId,
      jobTitle: jobData.title || "TradeOS Job",
      homeownerId: homeownerId || undefined,
      items: pending.items,
      selectedMerchant: {
        ...pending.selectedMerchant,
        tradeSavingsAmount: 0,
      },
      fulfillmentType: pending.fulfillmentType || "trader_collect",
      prepUrgency: pending.prepUrgency || "urgent",
      urgentReason: `Approved Variation: ${pending.reason}`,
      phaseLabel: `Urgent Variation — ${String(pending.reason || "").slice(0, 60)}`,
      paymentSource: pending.paymentSource || "homeowner_materials_escrow",
    },
  });

  await db.collection("bom_orders").doc(order.id).update({
    isUrgentVariation: true,
    variationId: pending.id,
    variationReason: pending.reason,
    variationApprovalStatus: "homeowner_approved",
  });

  await jobRef.update({
    pendingVariationBom: {
      ...pending,
      status: "approved",
      approvedOrderId: order.id,
      respondedAt: nowIso,
    },
    updatedAt: nowIso,
  });

  return {
    success: true,
    decision: "approve",
    order: {
      ...order,
      isUrgentVariation: true,
      variationId: pending.id,
      variationReason: pending.reason,
      variationApprovalStatus: "homeowner_approved",
    },
  };
}

// ============================================================================
// 4. Post-Job Leftover Materials Tracking (Return Credit vs Spare in Passport)
// ============================================================================

export async function executeRecordBomLeftoverCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  payload: unknown;
}): Promise<{
  success: true;
  leftover: Record<string, any>;
  passportUpdated: boolean;
}> {
  const { db, identity, orderId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = RECORD_LEFTOVER_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const orderRef = db.collection("bom_orders").doc(orderId);

  return db.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new NotFoundError(`BOM order '${orderId}' not found.`);
    const orderData = orderSnap.data() || {};

    const isAdmin = isAdminIdentity(identity);
    const isParticipant =
      identity.uid === orderData.homeownerId || identity.uid === orderData.tradespersonId;
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("Only order participants or admins can log leftover materials.");
    }

    const orderStatus = String(orderData.status || "").toLowerCase();
    if (!["collected", "delivered", "self_purchased"].includes(orderStatus)) {
      throw new ConflictError("Leftover materials can be tracked after the order is collected or delivered.");
    }

    const propId = orderData.propertyId || null;
    const propRef = propId ? db.collection("properties").doc(propId) : null;
    const propSnap = propRef ? await tx.get(propRef) : null;

    const nowIso = new Date().toISOString();
    const todayDate = nowIso.split("T")[0];
    const estimatedValueGbp = roundGbp(input.leftoverQuantity * Number(input.unitCost || 0));

    const leftoverEntry = {
      id: `left_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      itemId: input.itemId || null,
      itemName: input.itemName,
      sku: input.sku || null,
      leftoverQuantity: input.leftoverQuantity,
      unit: input.unit,
      unitCost: roundGbp(Number(input.unitCost || 0)),
      estimatedValueGbp,
      disposition: input.disposition,
      returnStatus: input.disposition === "return_requested" ? "pending_merchant_return" : null,
      storageLocation:
        input.disposition === "stored_as_spare"
          ? input.storageLocation || "Homeowner Storage"
          : null,
      notes: input.notes || null,
      recordedByUid: identity.uid,
      recordedAt: nowIso,
    };

    const existingLeftovers: any[] = Array.isArray(orderData.leftovers) ? orderData.leftovers : [];
    tx.update(orderRef, {
      leftovers: [...existingLeftovers, leftoverEntry],
      updatedAt: nowIso,
    });

    let passportUpdated = false;
    if (
      input.disposition === "stored_as_spare" &&
      propRef &&
      propSnap &&
      propSnap.exists
    ) {
      const propData = propSnap.data() || {};
      const existingRegistry =
        propData.componentRegistry && typeof propData.componentRegistry === "object"
          ? propData.componentRegistry
          : {};
      const existingSpares: any[] = Array.isArray(existingRegistry.spareMaterials)
        ? existingRegistry.spareMaterials
        : [];
      const existingLog: any[] = Array.isArray(propData.maintenanceLog)
        ? propData.maintenanceLog
        : [];

      const spareRecord = {
        id: leftoverEntry.id,
        name: leftoverEntry.itemName,
        sku: leftoverEntry.sku,
        quantity: leftoverEntry.leftoverQuantity,
        unit: leftoverEntry.unit,
        storageLocation: leftoverEntry.storageLocation,
        notes: leftoverEntry.notes,
        sourceOrderId: orderId,
        storedDate: todayDate,
      };

      tx.update(propRef, {
        componentRegistry: {
          ...existingRegistry,
          spareMaterials: [...existingSpares, spareRecord],
        },
        maintenanceLog: [
          {
            date: todayDate,
            title: `Spare Material Stored: ${leftoverEntry.leftoverQuantity}x ${leftoverEntry.itemName} (${leftoverEntry.storageLocation})`,
            cost: 0,
            orderId,
          },
          ...existingLog,
        ],
        updatedAt: nowIso,
      });
      passportUpdated = true;
    }

    if (input.disposition === "return_requested" && orderData.merchantOwnerUid) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: orderData.merchantOwnerUid,
        title: "Leftover Material Return Requested",
        message: `Order ${orderData.pickupReferenceCode}: ${leftoverEntry.leftoverQuantity} ${leftoverEntry.unit} of ${leftoverEntry.itemName} flagged for return credit (est. £${estimatedValueGbp.toFixed(2)}).`,
        type: "status",
        link: "/merchant-portal",
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      success: true as const,
      leftover: leftoverEntry,
      passportUpdated,
    };
  });
}
