/**
 * AnyTrader Supply Network — Phase 3: Real Partner Merchant Directory,
 * Honest Ranking, Hardened Magic-Link Fulfillment, Merchant Counter Portal,
 * Automated Stripe Connect Payouts & Merchant Accuracy Score Engine.
 *
 * Scope: AnyTrader ONLY (zero AnyRoller dependencies).
 * Security invariants:
 * - Magic-link tokens are NEVER persisted in plaintext: only HMAC-SHA256 digests are stored
 *   in `merchant_magic_links` (client rules completely denied) and verified via `crypto.timingSafeEqual`.
 * - Public partner ranking strictly strips private merchant contact emails, phones, webhook URLs,
 *   staff UIDs, and Stripe Connect account IDs.
 * - Handover PIN verification uses constant-time comparison and never leaks the collector PIN to
 *   the merchant view prior to handover.
 * - Stripe Connect payouts use deterministic idempotency keys and never crash when Connect is
 *   not yet onboarded (gracefully recording `pending_connect_onboarding`).
 */

import crypto from "crypto";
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
  computeMerchantPrepWindow,
  normalizeBomFulfillmentType,
  roundGbp,
} from "../lib/bomMaterialsHelpers.ts";
import {
  getBomSettlementConfig,
  publishJustInTimeCourierJob,
  startInspectionWindowPatch,
} from "./bomSettlementEngine.ts";

export const MERCHANT_DOMAIN_TYPES = [
  "builders_merchant",
  "plumbing_heating",
  "electrical_wholesaler",
  "timber_flooring",
  "decorating_paint",
  "automotive_parts",
  "glazing_bespoke",
  "hire_plant_skips",
  "event_catering",
  "landscaping_garden",
  "general_hardware",
] as const;

export type MerchantDomainType = (typeof MERCHANT_DOMAIN_TYPES)[number];

export type TradeMerchantStatus = "pending_verification" | "active" | "suspended";

export interface TradeMerchantRecord {
  id: string;
  businessName: string;
  brand: string;
  branchName: string;
  address: string;
  postcode: string;
  lat: number | null;
  lng: number | null;
  merchantTypes: MerchantDomainType[];
  supportedBomProfiles: string[];
  prepWindowMinMinutes: number;
  prepWindowMaxMinutes: number;
  supportsUrgentPrep: boolean;
  urgentPrepMaxMinutes: number;
  commissionRate: number;
  notificationChannels: {
    email: boolean;
    sms: boolean;
    portal: boolean;
    webhook: boolean;
  };
  contactEmail: string;
  contactPhone: string;
  openHours: string;
  ownerUid: string | null;
  staffUids: string[];
  status: TradeMerchantStatus;
  stripeConnectAccountId: string | null;
  payoutsEnabled: boolean;
  totalOrders: number;
  completedOrders: number;
  disputedOrders: number;
  accuracyScore: number;
  verifiedSkuCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PublicRankedPartnerMerchant {
  merchantId: string;
  businessName: string;
  brand: string;
  branchName: string;
  address: string;
  postcode: string;
  openHours: string;
  merchantTypes: MerchantDomainType[];
  supportedBomProfiles: string[];
  distanceMiles: number;
  prepWindowMinMinutes: number;
  prepWindowMaxMinutes: number;
  prepWindowLabel: string;
  supportsUrgentPrep: boolean;
  urgentPrepMaxMinutes: number;
  accuracyScore: number;
  completedOrders: number;
  matchedSkuCount: number;
  totalItems: number;
  estimatedBasketTotalGbp: number;
  rankScore: number;
  isPartnerMerchant: true;
  assistMode: "partner_live";
}

export interface MerchantSubstituteProposal {
  id: string;
  originalItemId: string;
  originalItemName: string;
  proposedName: string;
  proposedSku: string;
  unitPriceDeltaGbp: number;
  reason: string;
  proposedByActor: string;
  proposedAt: string;
  status: "pending" | "approved" | "declined";
  respondedAt?: string | null;
  respondedByUid?: string | null;
  responseNote?: string | null;
}

export interface MerchantFulfillmentActor {
  via: "portal_auth" | "magic_link";
  uid: string;
  merchantId?: string | null;
  isAdmin?: boolean;
  tokenId?: string | null;
}

// ============================================================================
// Runtime Cryptographic Secret & Constant-Time Helpers
// ============================================================================

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString("hex");

function getMagicLinkSigningSecret(): string {
  return (
    process.env.MERCHANT_MAGIC_LINK_SECRET ||
    process.env.JWT_SECRET ||
    process.env.SESSION_SECRET ||
    EPHEMERAL_FALLBACK_SECRET
  );
}

export function hashMagicLinkSecret(tokenId: string, secretPart: string): string {
  return crypto
    .createHmac("sha256", getMagicLinkSigningSecret())
    .update(`${tokenId}:${secretPart}`)
    .digest("hex");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAdminIdentity(identity: CanonicalIdentity): boolean {
  return (
    identity.accountType === "admin" ||
    (identity as any).isAdmin === true ||
    (identity as any).role === "admin"
  );
}

// ============================================================================
// UK Postcode Centroids & True Haversine Distance
// ============================================================================

const UK_POSTCODE_AREA_COORDS: Record<string, { lat: number; lng: number }> = {
  SW: { lat: 51.465, lng: -0.17 },
  SE: { lat: 51.47, lng: -0.05 },
  E: { lat: 51.535, lng: -0.02 },
  N: { lat: 51.565, lng: -0.105 },
  W: { lat: 51.512, lng: -0.215 },
  NW: { lat: 51.555, lng: -0.205 },
  EC: { lat: 51.518, lng: -0.09 },
  WC: { lat: 51.52, lng: -0.12 },
  CR: { lat: 51.376, lng: -0.098 },
  BR: { lat: 51.406, lng: 0.015 },
  KT: { lat: 51.408, lng: -0.306 },
  TW: { lat: 51.448, lng: -0.33 },
  UB: { lat: 51.546, lng: -0.448 },
  HA: { lat: 51.58, lng: -0.335 },
  EN: { lat: 51.652, lng: -0.083 },
  IG: { lat: 51.559, lng: 0.074 },
  RM: { lat: 51.576, lng: 0.183 },
  DA: { lat: 51.446, lng: 0.217 },
  SM: { lat: 51.362, lng: -0.194 },
  M: { lat: 53.4808, lng: -2.2426 },
  B: { lat: 52.4862, lng: -1.8904 },
  LS: { lat: 53.8008, lng: -1.5491 },
  L: { lat: 53.4084, lng: -2.9916 },
  BS: { lat: 51.4545, lng: -2.5879 },
  G: { lat: 55.8642, lng: -4.2518 },
  EH: { lat: 55.9533, lng: -3.1883 },
  CF: { lat: 51.4816, lng: -3.1791 },
  NG: { lat: 52.9548, lng: -1.1581 },
  S: { lat: 53.3811, lng: -1.4701 },
  NE: { lat: 54.9783, lng: -1.6178 },
  SO: { lat: 50.9097, lng: -1.4044 },
  RG: { lat: 51.4543, lng: -0.9781 },
  OX: { lat: 51.752, lng: -1.2577 },
  CB: { lat: 52.2053, lng: 0.1218 },
  BN: { lat: 50.8225, lng: -0.1372 },
  PO: { lat: 50.8198, lng: -1.088 },
  GU: { lat: 51.2362, lng: -0.5704 },
  SL: { lat: 51.5105, lng: -0.595 },
  MK: { lat: 52.0406, lng: -0.7594 },
  LU: { lat: 51.8787, lng: -0.42 },
  CM: { lat: 51.7356, lng: 0.4685 },
  LE: { lat: 52.6369, lng: -1.1398 },
  CV: { lat: 52.4068, lng: -1.5197 },
};

export function resolvePostcodeCentroid(postcode?: string | null): { lat: number; lng: number } | null {
  if (!postcode || typeof postcode !== "string") return null;
  const clean = postcode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!clean) return null;
  const twoLetters = clean.slice(0, 2);
  if (/^[A-Z]{2}$/.test(twoLetters) && UK_POSTCODE_AREA_COORDS[twoLetters]) {
    return UK_POSTCODE_AREA_COORDS[twoLetters];
  }
  const oneLetter = clean.slice(0, 1);
  if (/^[A-Z]$/.test(oneLetter) && UK_POSTCODE_AREA_COORDS[oneLetter]) {
    return UK_POSTCODE_AREA_COORDS[oneLetter];
  }
  return null;
}

export function computeHaversineMiles(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 3958.8; // Earth radius in miles
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

// ============================================================================
// Validation Schemas
// ============================================================================

const UPSERT_MERCHANT_SCHEMA = z.object({
  id: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{3,80}$/)
    .optional(),
  businessName: z.string().trim().min(2).max(140),
  brand: z.string().trim().min(2).max(80).optional(),
  branchName: z.string().trim().min(2).max(120),
  address: z.string().trim().min(4).max(260),
  postcode: z.string().trim().min(2).max(16),
  lat: z.number().min(49).max(61).nullable().optional(),
  lng: z.number().min(-9).max(3).nullable().optional(),
  merchantTypes: z.array(z.enum(MERCHANT_DOMAIN_TYPES)).min(1).max(11),
  supportedBomProfiles: z.array(z.string().min(1).max(60)).max(12).optional().default([]),
  prepWindowMinMinutes: z.number().int().min(30).max(360).optional().default(120),
  prepWindowMaxMinutes: z.number().int().min(45).max(480).optional().default(180),
  supportsUrgentPrep: z.boolean().optional().default(true),
  urgentPrepMaxMinutes: z.number().int().min(15).max(120).optional().default(60),
  commissionRate: z.number().min(0.01).max(0.12).optional().default(0.04),
  notificationChannels: z
    .object({
      email: z.boolean().optional().default(true),
      sms: z.boolean().optional().default(true),
      portal: z.boolean().optional().default(true),
      webhook: z.boolean().optional().default(false),
    })
    .optional(),
  contactEmail: z.string().email().max(160),
  contactPhone: z.string().trim().min(6).max(32),
  openHours: z.string().trim().max(120).optional().default("Mon–Fri 07:00–17:30, Sat 08:00–13:00"),
  ownerUid: z.string().max(128).nullable().optional(),
  staffUids: z.array(z.string().max(128)).max(25).optional().default([]),
  status: z.enum(["pending_verification", "active", "suspended"]).optional(),
});

const SET_MERCHANT_STATUS_SCHEMA = z.object({
  status: z.enum(["pending_verification", "active", "suspended"]),
  commissionRate: z.number().min(0.01).max(0.12).optional(),
});

const MERCHANT_FULFILLMENT_ACTION_SCHEMA = z.object({
  action: z.enum([
    "accept_order",
    "propose_substitute",
    "mark_partial_ready",
    "mark_ready_for_pickup",
    "confirm_handover",
  ]),
  readyInMinutes: z.number().int().min(15).max(480).optional(),
  bayReference: z.string().trim().max(80).optional(),
  note: z.string().trim().max(400).optional(),
  handoverPin: z.string().trim().max(12).optional(),
  substitute: z
    .object({
      originalItemId: z.string().min(1).max(120),
      proposedName: z.string().trim().min(2).max(200),
      proposedSku: z.string().trim().max(80).optional().default("SUB-SKU"),
      unitPriceDeltaGbp: z.number().min(-5000).max(5000).optional().default(0),
      reason: z.string().trim().min(2).max(300),
    })
    .optional(),
  partialReady: z
    .object({
      readyItemIds: z.array(z.string().min(1).max(120)).max(100),
      backorderedItemIds: z.array(z.string().min(1).max(120)).max(100),
      backorderEtaNote: z.string().trim().max(260).optional(),
    })
    .optional(),
});

const SUBSTITUTE_RESPONSE_SCHEMA = z.object({
  proposalId: z.string().min(1).max(120),
  decision: z.enum(["approve", "decline"]),
  note: z.string().trim().max(300).optional(),
});

// ============================================================================
// 1. Partner Merchant Directory Onboarding & Admin Management
// ============================================================================

export async function upsertTradeMerchantCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  payload: unknown;
  mode: "admin" | "self_register";
}): Promise<TradeMerchantRecord> {
  const { db, identity, payload, mode } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const isAdmin = isAdminIdentity(identity);
  if (mode === "admin" && !isAdmin) {
    throw new ForbiddenError("Only platform administrators can directly manage partner merchants.");
  }

  const parsed = UPSERT_MERCHANT_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  if (input.prepWindowMaxMinutes < input.prepWindowMinMinutes) {
    throw new BadRequestError("Maximum prep window minutes must be >= minimum prep window minutes.");
  }

  const nowIso = new Date().toISOString();
  const merchantId =
    input.id || `merch_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const docRef = db.collection("trade_merchants").doc(merchantId);
  const existingSnap = await docRef.get();
  const existing = existingSnap.exists ? (existingSnap.data() as Partial<TradeMerchantRecord>) : null;

  const centroid = resolvePostcodeCentroid(input.postcode);
  const lat = input.lat ?? existing?.lat ?? centroid?.lat ?? 51.5074;
  const lng = input.lng ?? existing?.lng ?? centroid?.lng ?? -0.1278;

  const resolvedOwnerUid =
    mode === "self_register"
      ? identity.uid
      : input.ownerUid !== undefined
      ? input.ownerUid
      : existing?.ownerUid || null;

  const resolvedStatus: TradeMerchantStatus =
    mode === "self_register"
      ? existing?.status === "active"
        ? "active"
        : "pending_verification"
      : input.status || existing?.status || "active";

  const commissionRate =
    mode === "self_register"
      ? existing?.commissionRate ?? 0.04
      : input.commissionRate ?? existing?.commissionRate ?? 0.04;

  const record: TradeMerchantRecord = {
    id: merchantId,
    businessName: input.businessName,
    brand: input.brand || input.businessName,
    branchName: input.branchName,
    address: input.address,
    postcode: input.postcode.toUpperCase(),
    lat,
    lng,
    merchantTypes: input.merchantTypes,
    supportedBomProfiles:
      input.supportedBomProfiles.length > 0
        ? input.supportedBomProfiles
        : deriveSupportedProfilesFromTypes(input.merchantTypes),
    prepWindowMinMinutes: input.prepWindowMinMinutes,
    prepWindowMaxMinutes: input.prepWindowMaxMinutes,
    supportsUrgentPrep: input.supportsUrgentPrep,
    urgentPrepMaxMinutes: input.urgentPrepMaxMinutes,
    commissionRate,
    notificationChannels: {
      email: input.notificationChannels?.email ?? true,
      sms: input.notificationChannels?.sms ?? true,
      portal: input.notificationChannels?.portal ?? true,
      webhook: input.notificationChannels?.webhook ?? false,
    },
    contactEmail: input.contactEmail,
    contactPhone: input.contactPhone,
    openHours: input.openHours,
    ownerUid: resolvedOwnerUid,
    staffUids: Array.from(
      new Set([
        ...(existing?.staffUids || []),
        ...(input.staffUids || []),
        ...(resolvedOwnerUid ? [resolvedOwnerUid] : []),
      ])
    ).slice(0, 25),
    status: resolvedStatus,
    stripeConnectAccountId: existing?.stripeConnectAccountId || null,
    payoutsEnabled: existing?.payoutsEnabled === true,
    totalOrders: Number(existing?.totalOrders || 0),
    completedOrders: Number(existing?.completedOrders || 0),
    disputedOrders: Number(existing?.disputedOrders || 0),
    accuracyScore:
      typeof existing?.accuracyScore === "number" ? existing.accuracyScore : 100,
    verifiedSkuCount: Number(existing?.verifiedSkuCount || 0),
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  await docRef.set(record, { merge: true });

  await db.collection("audit_logs").add({
    action: mode === "admin" ? "admin_trade_merchant_upserted" : "merchant_self_registered",
    actorUid: identity.uid,
    merchantId,
    businessName: record.businessName,
    status: record.status,
    createdAt: nowIso,
  });

  return record;
}

function deriveSupportedProfilesFromTypes(types: MerchantDomainType[]): string[] {
  const profiles = new Set<string>(["standard_construction"]);
  if (types.includes("automotive_parts")) profiles.add("automotive_parts");
  if (types.includes("glazing_bespoke")) profiles.add("made_to_measure");
  if (types.includes("hire_plant_skips")) profiles.add("hire_plant_waste");
  if (types.includes("event_catering")) profiles.add("event_catering_perishables");
  if (types.includes("plumbing_heating") || types.includes("electrical_wholesaler")) {
    profiles.add("technical_supply");
  }
  return Array.from(profiles);
}

export async function listTradeMerchantsAdminCommand(params: {
  db: any;
  identity: CanonicalIdentity;
}): Promise<TradeMerchantRecord[]> {
  const { db, identity } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!isAdminIdentity(identity)) {
    throw new ForbiddenError("Only platform administrators can view the full merchant directory.");
  }
  const snap = await db.collection("trade_merchants").limit(200).get();
  const rows: TradeMerchantRecord[] = (snap.docs || []).map((d: any) => ({
    ...(d.data() || {}),
    id: d.id,
  }));
  rows.sort((a, b) => {
    const order = { pending_verification: 0, active: 1, suspended: 2 };
    const diff = (order[a.status] ?? 9) - (order[b.status] ?? 9);
    if (diff !== 0) return diff;
    return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
  });
  return rows;
}

export async function setTradeMerchantStatusCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  merchantId: string;
  payload: unknown;
}): Promise<TradeMerchantRecord> {
  const { db, identity, merchantId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!isAdminIdentity(identity)) {
    throw new ForbiddenError("Only platform administrators can change merchant verification status.");
  }
  const parsed = SET_MERCHANT_STATUS_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const ref = db.collection("trade_merchants").doc(merchantId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new NotFoundError(`Trade merchant '${merchantId}' not found.`);
  }
  const nowIso = new Date().toISOString();
  const patch: Record<string, any> = {
    status: parsed.data.status,
    updatedAt: nowIso,
  };
  if (typeof parsed.data.commissionRate === "number") {
    patch.commissionRate = parsed.data.commissionRate;
  }
  await ref.update(patch);

  const updated = { ...(snap.data() || {}), ...patch, id: merchantId } as TradeMerchantRecord;
  if (updated.ownerUid) {
    await db.collection("notifications").add({
      userId: updated.ownerUid,
      title:
        parsed.data.status === "active"
          ? "Partner Merchant Approved on AnyTrader"
          : parsed.data.status === "suspended"
          ? "Partner Merchant Listing Paused"
          : "Partner Merchant Pending Review",
      message:
        parsed.data.status === "active"
          ? `${updated.businessName} (${updated.branchName}) is now live in the AnyTrader Supply Network and ready to receive local BOM orders.`
          : `${updated.businessName} status updated to ${parsed.data.status.replace(/_/g, " ")}.`,
      type: "status",
      link: "/merchant-portal",
      read: false,
      createdAt: nowIso,
    });
  }
  return updated;
}

// ============================================================================
// 2. Honest Partner Merchant Ranking (Sanitized Public-Safe Output)
// ============================================================================

function inferDesiredMerchantTypes(category?: string, bomProfile?: string): MerchantDomainType[] {
  const lower = `${category || ""} ${bomProfile || ""}`.toLowerCase();
  const matched: MerchantDomainType[] = [];
  if (lower.includes("plumb") || lower.includes("boiler") || lower.includes("heat") || lower.includes("gas")) {
    matched.push("plumbing_heating");
  }
  if (lower.includes("electr") || lower.includes("ev ") || lower.includes("solar") || lower.includes("rewir")) {
    matched.push("electrical_wholesaler");
  }
  if (lower.includes("carpent") || lower.includes("joiner") || lower.includes("floor") || lower.includes("timber")) {
    matched.push("timber_flooring");
  }
  if (lower.includes("paint") || lower.includes("decor") || lower.includes("plaster")) {
    matched.push("decorating_paint");
  }
  if (lower.includes("auto") || lower.includes("mechanic") || lower.includes("tyre") || lower.includes("vehicle")) {
    matched.push("automotive_parts");
  }
  if (lower.includes("glaz") || lower.includes("window") || lower.includes("glass") || lower.includes("made_to_measure")) {
    matched.push("glazing_bespoke");
  }
  if (lower.includes("skip") || lower.includes("plant") || lower.includes("scaffold") || lower.includes("hire")) {
    matched.push("hire_plant_skips");
  }
  if (lower.includes("cater") || lower.includes("event") || lower.includes("florist")) {
    matched.push("event_catering");
  }
  if (lower.includes("garden") || lower.includes("landscap") || lower.includes("fenc")) {
    matched.push("landscaping_garden");
  }
  if (matched.length === 0) {
    matched.push("builders_merchant", "general_hardware");
  }
  return matched;
}

export async function rankPartnerMerchantsForBom(params: {
  db: any;
  postcode?: string | null;
  lat?: number | null;
  lng?: number | null;
  category?: string | null;
  bomProfile?: string | null;
  items?: Array<{ name?: string; quantity?: number; unitCost?: number; retailCost?: number }>;
}): Promise<PublicRankedPartnerMerchant[]> {
  const { db, postcode, category, bomProfile } = params;
  if (!db) return [];

  const items = Array.isArray(params.items) ? params.items : [];
  const baseSubtotal = roundGbp(
    items.reduce(
      (sum, item) =>
        sum + Math.max(0, Number(item.unitCost || item.retailCost || 0)) * Math.max(1, Number(item.quantity || 1)),
      0
    )
  );

  const originCoords =
    typeof params.lat === "number" && typeof params.lng === "number"
      ? { lat: params.lat, lng: params.lng }
      : resolvePostcodeCentroid(postcode) || { lat: 51.5074, lng: -0.1278 };

  const snap = await db
    .collection("trade_merchants")
    .where("status", "==", "active")
    .limit(100)
    .get();

  const desiredTypes = inferDesiredMerchantTypes(category || undefined, bomProfile || undefined);
  const results: PublicRankedPartnerMerchant[] = [];

  for (const docSnap of snap.docs || []) {
    const m = docSnap.data() as Partial<TradeMerchantRecord>;
    if (!m || m.status !== "active") continue;

    const mCoords =
      typeof m.lat === "number" && typeof m.lng === "number"
        ? { lat: m.lat, lng: m.lng }
        : resolvePostcodeCentroid(m.postcode) || originCoords;
    const distanceMiles = computeHaversineMiles(
      originCoords.lat,
      originCoords.lng,
      mCoords.lat,
      mCoords.lng
    );

    const mTypes: MerchantDomainType[] = Array.isArray(m.merchantTypes)
      ? (m.merchantTypes as MerchantDomainType[])
      : ["builders_merchant"];
    const mProfiles = Array.isArray(m.supportedBomProfiles) ? m.supportedBomProfiles : [];
    const domainOverlap = mTypes.filter((t) => desiredTypes.includes(t)).length;
    const profileMatch = bomProfile && mProfiles.includes(bomProfile) ? 1 : 0;

    // Domain fit score (0–40)
    const domainScore = domainOverlap > 0 ? 32 + Math.min(8, domainOverlap * 4) : profileMatch ? 24 : 8;
    // Distance score (0–30, closer is strongly preferred)
    const distanceScore = Math.max(0, Math.round(30 - Math.min(30, distanceMiles * 1.4)));
    // Accuracy score (0–20)
    const accuracyScore = Math.max(0, Math.min(100, Number(m.accuracyScore ?? 100)));
    const accuracyPoints = Math.round((accuracyScore / 100) * 20);
    // Prep speed & urgent capability (0–10)
    const prepMax = Number(m.prepWindowMaxMinutes || 180);
    const prepMin = Number(m.prepWindowMinMinutes || 120);
    const prepPoints = (prepMax <= 180 ? 6 : 3) + (m.supportsUrgentPrep ? 4 : 0);

    const rankScore = domainScore + distanceScore + accuracyPoints + prepPoints;
    const matchedSkuCount = items.length;
    const prepWindowLabel = `${Math.round(prepMin / 60)}–${Math.max(
      Math.round(prepMax / 60),
      1
    )} hrs standard prep${m.supportsUrgentPrep ? ` · Urgent ${m.urgentPrepMaxMinutes || 60}m` : ""}`;

    // Strictly sanitized public-safe payload (zero contactEmail, contactPhone, stripeConnectAccountId, staffUids)
    results.push({
      merchantId: docSnap.id,
      businessName: String(m.businessName || "Local Partner Merchant"),
      brand: String(m.brand || m.businessName || "Local Partner"),
      branchName: String(m.branchName || m.postcode || "Local Branch"),
      address: String(m.address || ""),
      postcode: String(m.postcode || ""),
      openHours: String(m.openHours || "Mon–Fri 07:00–17:30"),
      merchantTypes: mTypes as MerchantDomainType[],
      supportedBomProfiles: mProfiles,
      distanceMiles,
      prepWindowMinMinutes: prepMin,
      prepWindowMaxMinutes: prepMax,
      prepWindowLabel,
      supportsUrgentPrep: m.supportsUrgentPrep !== false,
      urgentPrepMaxMinutes: Number(m.urgentPrepMaxMinutes || 60),
      accuracyScore,
      completedOrders: Number(m.completedOrders || 0),
      matchedSkuCount,
      totalItems: items.length,
      estimatedBasketTotalGbp: baseSubtotal,
      rankScore,
      isPartnerMerchant: true,
      assistMode: "partner_live",
    });
  }

  results.sort((a, b) => {
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    return a.distanceMiles - b.distanceMiles;
  });

  return results;
}

// ============================================================================
// 3. Hardened Zero-Friction Magic-Link Minting & Verification
// ============================================================================

export async function mintMerchantMagicLink(params: {
  db: any;
  orderId: string;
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
  const { db, orderId, merchantId, merchantName, originUrl, ttlHours = 72 } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");

  const tokenId = `mml_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
  const secretPart = crypto.randomBytes(24).toString("base64url");
  const rawToken = `${tokenId}.${secretPart}`;
  const tokenHash = hashMagicLinkSecret(tokenId, secretPart);

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000).toISOString();

  // Store ONLY the HMAC-SHA256 digest in Firestore — never rawToken
  await db.collection("merchant_magic_links").doc(tokenId).set({
    id: tokenId,
    tokenHash,
    orderId,
    merchantId,
    merchantName,
    revoked: false,
    usedCount: 0,
    lastUsedAt: null,
    expiresAt,
    createdAt: nowIso,
  });

  const magicPath = `/merchant-fulfill/${encodeURIComponent(rawToken)}`;
  const cleanOrigin = (originUrl || process.env.APP_URL || "").replace(/\/$/, "");
  const magicUrl = cleanOrigin ? `${cleanOrigin}${magicPath}` : magicPath;

  return { tokenId, rawToken, magicPath, magicUrl, expiresAt };
}

export async function verifyMerchantMagicLinkToken(params: {
  db: any;
  rawToken: string;
}): Promise<{
  tokenId: string;
  orderId: string;
  merchantId: string;
  merchantName: string;
  expiresAt: string;
}> {
  const { db, rawToken } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  const trimmed = String(rawToken || "").trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    throw new ForbiddenError("Invalid merchant fulfillment link.");
  }

  const tokenId = trimmed.slice(0, dotIdx);
  const secretPart = trimmed.slice(dotIdx + 1);
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(tokenId) || secretPart.length < 16) {
    throw new ForbiddenError("Invalid merchant fulfillment link.");
  }

  const linkRef = db.collection("merchant_magic_links").doc(tokenId);
  const snap = await linkRef.get();
  if (!snap.exists) {
    throw new ForbiddenError("Merchant fulfillment link not found or expired.");
  }
  const linkData = snap.data() || {};
  if (linkData.revoked === true) {
    throw new ForbiddenError("This merchant fulfillment link has been revoked.");
  }

  const expiresMs = new Date(linkData.expiresAt || 0).getTime();
  if (!Number.isFinite(expiresMs) || Date.now() > expiresMs) {
    throw new ForbiddenError("This merchant fulfillment link has expired.");
  }

  const expectedHash = hashMagicLinkSecret(tokenId, secretPart);
  if (!timingSafeStringEqual(expectedHash, String(linkData.tokenHash || ""))) {
    throw new ForbiddenError("Invalid merchant fulfillment link signature.");
  }

  await linkRef.update({
    usedCount: Number(linkData.usedCount || 0) + 1,
    lastUsedAt: new Date().toISOString(),
  });

  return {
    tokenId,
    orderId: String(linkData.orderId),
    merchantId: String(linkData.merchantId),
    merchantName: String(linkData.merchantName || "Partner Merchant"),
    expiresAt: String(linkData.expiresAt),
  };
}

/**
 * Sanitize a BOM order for merchant counter / magic-link display:
 * - Strips collector's secret 6-digit `handoverPin` (merchant must ask collector at counter).
 * - Strips any homeowner private phone/email fields.
 */
export function sanitizeBomOrderForMerchantView(
  orderId: string,
  data: Record<string, any>
): Record<string, any> {
  return {
    id: orderId,
    jobId: data.jobId || null,
    jobTitle: data.jobTitle || "TradeOS Materials Order",
    phaseLabel: data.phaseLabel || "Materials Order",
    merchantId: data.merchantId || null,
    selectedMerchant: data.selectedMerchant || "Partner Merchant",
    merchantBranch: data.merchantBranch || "",
    pickupReferenceCode: data.pickupReferenceCode || orderId,
    status: data.status || "ordered",
    prepUrgency: data.prepUrgency || "standard",
    urgentReason: data.urgentReason || null,
    prepWindowMinMinutes: data.prepWindowMinMinutes || 120,
    prepWindowMaxMinutes: data.prepWindowMaxMinutes || 180,
    estimatedReadyByIso: data.estimatedReadyByIso || null,
    prepWindowLabel: data.prepWindowLabel || "2–3 hours standard prep",
    fulfillmentType: normalizeBomFulfillmentType(data.fulfillmentType),
    authorizedCollectorName: data.authorizedCollectorName || data.tradespersonName || "Authorized Collector",
    authorizedCollectorRole: data.authorizedCollectorRole || "tradesperson",
    tradespersonName: data.tradespersonName || "Verified Tradesperson",
    items: Array.isArray(data.items) ? data.items : [],
    itemCount: Array.isArray(data.items) ? data.items.length : Number(data.itemCount || 0),
    subtotalCost: roundGbp(Number(data.subtotalCost || 0)),
    vatAmount: roundGbp(Number(data.vatAmount || 0)),
    totalAmount: roundGbp(Number(data.totalAmount || 0)),
    bomOrderPaid: data.bomOrderPaid === true,
    escrowStatus: data.escrowStatus || "unfunded",
    bayReference: data.bayReference || data.courierDetails?.bayReference || null,
    merchantNotes: data.merchantNotes || null,
    pendingSubstitute: data.pendingSubstitute || null,
    partialReadySummary: data.partialReadySummary || null,
    courierDetails: data.courierDetails
      ? {
          status: data.courierDetails.status,
          dispatchHoldState: data.courierDetails.dispatchHoldState,
          vanTypeLabel: data.courierDetails.vanTypeLabel,
          linkedCourierJobId: data.courierDetails.linkedCourierJobId || null,
          driverName: data.courierDetails.driverName || null,
        }
      : null,
    bulkyLoadAdvisory: data.bulkyLoadAdvisory || null,
    createdAt: data.createdAt || null,
    updatedAt: data.updatedAt || null,
  };
}

export async function getMagicLinkOrderContextCommand(params: {
  db: any;
  rawToken: string;
}): Promise<{
  verified: true;
  merchantName: string;
  merchantId: string;
  expiresAt: string;
  order: Record<string, any>;
}> {
  const { db, rawToken } = params;
  const link = await verifyMerchantMagicLinkToken({ db, rawToken });
  const orderSnap = await db.collection("bom_orders").doc(link.orderId).get();
  if (!orderSnap.exists) {
    throw new NotFoundError("Linked BOM order no longer exists.");
  }
  const orderData = orderSnap.data() || {};
  return {
    verified: true,
    merchantName: link.merchantName,
    merchantId: link.merchantId,
    expiresAt: link.expiresAt,
    order: sanitizeBomOrderForMerchantView(link.orderId, orderData),
  };
}

// ============================================================================
// 4. 1-Tap Merchant Fulfillment Actions (Portal Staff OR Magic Link)
// ============================================================================

export async function executeMerchantFulfillmentActionCommand(params: {
  db: any;
  actor: MerchantFulfillmentActor;
  orderId: string;
  payload: unknown;
}): Promise<{
  success: true;
  orderId: string;
  action: string;
  status: string;
  estimatedReadyByIso?: string | null;
  bayReference?: string | null;
  courierJobPublished?: boolean;
  courierJobId?: string;
  pendingSubstitute?: MerchantSubstituteProposal | null;
  inspectionWindowEndsAt?: string | null;
}> {
  const { db, actor, orderId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) throw new BadRequestError("orderId is required.");

  const parsed = MERCHANT_FULFILLMENT_ACTION_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const settlementConfig = await getBomSettlementConfig(db);
  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  let shouldTriggerCourier = false;
  let capturedBayRef: string | undefined;

  const txResult = await db.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
    }
    const orderData = orderSnap.data() || {};

    // Authorization check: magic_link bound strictly to this orderId/merchantId, OR merchant staff/owner/admin
    if (actor.via === "magic_link") {
      if (orderData.merchantId && actor.merchantId && orderData.merchantId !== actor.merchantId) {
        throw new ForbiddenError("Magic link does not match this order's assigned merchant.");
      }
    } else if (!actor.isAdmin) {
      let authorizedMerchantStaff = false;
      if (orderData.merchantOwnerUid && orderData.merchantOwnerUid === actor.uid) {
        authorizedMerchantStaff = true;
      } else if (orderData.merchantId) {
        const mSnap = await tx.get(db.collection("trade_merchants").doc(orderData.merchantId));
        if (mSnap.exists) {
          const mData = mSnap.data() || {};
          const staffList: string[] = Array.isArray(mData.staffUids) ? mData.staffUids : [];
          if (mData.ownerUid === actor.uid || staffList.includes(actor.uid)) {
            authorizedMerchantStaff = true;
          }
        }
      }
      if (!authorizedMerchantStaff) {
        throw new ForbiddenError("Only the assigned partner merchant staff or an administrator can fulfill this order.");
      }
    }

    const currentStatus = String(orderData.status || "ordered").toLowerCase();
    if (["cancelled", "collected", "delivered"].includes(currentStatus)) {
      throw new ConflictError(`Order is already '${currentStatus}' and cannot accept merchant action '${input.action}'.`);
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const history: any[] = Array.isArray(orderData.statusHistory) ? [...orderData.statusHistory] : [];
    const notifyUids = Array.from(
      new Set([orderData.homeownerId, orderData.tradespersonId].filter(Boolean))
    ) as string[];
    const linkPath = orderData.jobId ? `/job/${orderData.jobId}` : "/trade-jobs";

    let nextStatus = currentStatus;
    let nextEtaIso: string | null = orderData.estimatedReadyByIso || null;
    let pendingSubstitute: MerchantSubstituteProposal | null = orderData.pendingSubstitute || null;
    let inspectionWindowEndsAt: string | null = orderData.inspectionWindowEndsAt || null;
    const updatePatch: Record<string, any> = { updatedAt: nowIso };
    let notifTitle = "";
    let notifBody = "";

    if (input.action === "accept_order") {
      if (!["ordered", "merchant_preparing", "ready_to_pay"].includes(currentStatus)) {
        throw new ConflictError(`Cannot accept stock when order status is '${currentStatus}'.`);
      }
      nextStatus = "merchant_preparing";
      const targetMins =
        input.readyInMinutes ||
        (orderData.prepUrgency === "urgent"
          ? Number(orderData.prepWindowMaxMinutes || 60)
          : Number(orderData.prepWindowMaxMinutes || 180));
      nextEtaIso = new Date(now.getTime() + targetMins * 60 * 1000).toISOString();
      updatePatch.status = nextStatus;
      updatePatch.merchantAcceptedAt = nowIso;
      updatePatch.estimatedReadyByIso = nextEtaIso;
      updatePatch.merchantNotes = input.note || orderData.merchantNotes || null;
      history.push({
        from: currentStatus,
        to: nextStatus,
        actorUid: actor.uid,
        at: nowIso,
        note: `Merchant confirmed stock & started picking (ready in ~${targetMins} mins)${input.note ? ` · ${input.note}` : ""}`,
      });
      notifTitle = "Merchant Confirmed Stock & Picking Now";
      notifBody = `${orderData.selectedMerchant} confirmed stock for ${orderData.pickupReferenceCode}. Target ready window: ~${targetMins} mins. Please wait for the 'Ready for Collection' alert before travelling.`;
    } else if (input.action === "propose_substitute") {
      if (!input.substitute) {
        throw new BadRequestError("substitute details are required for propose_substitute.");
      }
      const orderItems: any[] = Array.isArray(orderData.items) ? orderData.items : [];
      const orig = orderItems.find(
        (i) => String(i.id) === String(input.substitute!.originalItemId)
      );
      if (!orig) {
        throw new BadRequestError("Selected original item ID was not found on this BOM order.");
      }
      pendingSubstitute = {
        id: `sub_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
        originalItemId: String(orig.id),
        originalItemName: String(orig.name),
        proposedName: input.substitute.proposedName,
        proposedSku: input.substitute.proposedSku || "SUB-SKU",
        unitPriceDeltaGbp: roundGbp(input.substitute.unitPriceDeltaGbp || 0),
        reason: input.substitute.reason,
        proposedByActor: actor.uid,
        proposedAt: nowIso,
        status: "pending",
      };
      updatePatch.pendingSubstitute = pendingSubstitute;
      if (currentStatus === "ordered") {
        nextStatus = "merchant_preparing";
        updatePatch.status = nextStatus;
      }
      history.push({
        from: currentStatus,
        to: nextStatus,
        actorUid: actor.uid,
        at: nowIso,
        note: `Merchant proposed substitute for "${orig.name}" → "${pendingSubstitute.proposedName}" (${pendingSubstitute.reason})`,
      });
      notifTitle = "Action Needed: Merchant Proposed SKU Substitute";
      notifBody = `${orderData.selectedMerchant} proposed replacing "${orig.name}" with "${pendingSubstitute.proposedName}" (${pendingSubstitute.unitPriceDeltaGbp >= 0 ? "+" : ""}£${pendingSubstitute.unitPriceDeltaGbp.toFixed(2)}/unit). Open the job to approve or decline in 1 tap.`;
    } else if (input.action === "mark_partial_ready") {
      if (!input.partialReady) {
        throw new BadRequestError("partialReady item lists are required for mark_partial_ready.");
      }
      const partialSummary = {
        readyItemIds: input.partialReady.readyItemIds,
        backorderedItemIds: input.partialReady.backorderedItemIds,
        backorderEtaNote: input.partialReady.backorderEtaNote || input.note || "Remaining items on next branch replenishment.",
        updatedAt: nowIso,
      };
      updatePatch.partialReadySummary = partialSummary;
      if (currentStatus === "ordered") {
        nextStatus = "merchant_preparing";
        updatePatch.status = nextStatus;
      }
      history.push({
        from: currentStatus,
        to: nextStatus,
        actorUid: actor.uid,
        at: nowIso,
        note: `Merchant marked partial pack ready (${partialSummary.readyItemIds.length} ready, ${partialSummary.backorderedItemIds.length} backordered)`,
      });
      notifTitle = "Partial Pack Ready at Merchant";
      notifBody = `${orderData.selectedMerchant}: ${partialSummary.readyItemIds.length} line(s) packed; ${partialSummary.backorderedItemIds.length} backordered (${partialSummary.backorderEtaNote}).`;
    } else if (input.action === "mark_ready_for_pickup") {
      if (!["ordered", "merchant_preparing", "ready_to_pay"].includes(currentStatus)) {
        throw new ConflictError(`Cannot mark ready from status '${currentStatus}'.`);
      }
      nextStatus = "ready_for_pickup";
      capturedBayRef = input.bayReference?.trim() || "Trade Counter Bay 1";
      updatePatch.status = nextStatus;
      updatePatch.doNotTravelUntilReady = false;
      updatePatch.readyForPickupAt = nowIso;
      updatePatch.bayReference = capturedBayRef;
      if (input.note) updatePatch.merchantNotes = input.note;
      if (orderData.courierDetails) {
        updatePatch.courierDetails = {
          ...orderData.courierDetails,
          bayReference: capturedBayRef,
        };
      }
      if (normalizeBomFulfillmentType(orderData.fulfillmentType) === "courier_dispatch") {
        shouldTriggerCourier = true;
      }
      history.push({
        from: currentStatus,
        to: nextStatus,
        actorUid: actor.uid,
        at: nowIso,
        note: `Packed & Ready for collection at ${capturedBayRef}${shouldTriggerCourier ? " · Triggering Just-in-Time Cat 84 Courier" : ""}`,
      });
      notifTitle = "Materials Packed & Ready for Collection";
      notifBody = `${orderData.selectedMerchant} packed order ${orderData.pickupReferenceCode} at ${capturedBayRef}. ${
        shouldTriggerCourier
          ? "Category 84 courier dispatch has been triggered automatically."
          : `Authorized collector (${orderData.authorizedCollectorName || "Collector"}) can now travel with PIN ${orderData.handoverPin}.`
      }`;
    } else if (input.action === "confirm_handover") {
      if (currentStatus !== "ready_for_pickup") {
        throw new ConflictError("Order must be marked Packed & Ready before confirming counter handover.");
      }
      const expectedPin = String(orderData.handoverPin || "").trim();
      const suppliedPin = String(input.handoverPin || "").trim();
      if (!actor.isAdmin) {
        if (!expectedPin || !timingSafeStringEqual(suppliedPin, expectedPin)) {
          throw new ForbiddenError("Invalid 6-digit Collection Handover PIN. Please verify the PIN shown on the collector's phone.");
        }
      }
      nextStatus = "collected";
      const inspectionPatch = startInspectionWindowPatch(
        now,
        settlementConfig.inspectionWindowHours,
        orderData.bomOrderPaid === true
      );
      inspectionWindowEndsAt = inspectionPatch.inspectionWindowEndsAt;
      Object.assign(updatePatch, inspectionPatch, {
        status: nextStatus,
        doNotTravelUntilReady: false,
        handedOverAt: nowIso,
        handedOverByActor: actor.uid,
        handoverVerifiedWithPin: !actor.isAdmin || Boolean(suppliedPin),
      });
      history.push({
        from: currentStatus,
        to: nextStatus,
        actorUid: actor.uid,
        at: nowIso,
        note: `Handover confirmed via 6-digit PIN · ${settlementConfig.inspectionWindowHours}h inspection window started`,
      });
      notifTitle = "Materials Handed Over — 24h Inspection Window Active";
      notifBody = `Order ${orderData.pickupReferenceCode} collected from ${orderData.selectedMerchant}. Inspect items on site or approve release in-app within ${settlementConfig.inspectionWindowHours}h.`;
    }

    updatePatch.statusHistory = history;
    tx.update(orderRef, updatePatch);

    if (notifTitle) {
      for (const uid of notifyUids) {
        const notifRef = db.collection("notifications").doc();
        tx.set(notifRef, {
          userId: uid,
          title: notifTitle,
          message: notifBody,
          type: "status",
          link: linkPath,
          read: false,
          createdAt: nowIso,
        });
      }
    }

    return {
      success: true as const,
      orderId: cleanOrderId,
      action: input.action,
      status: nextStatus,
      estimatedReadyByIso: nextEtaIso,
      bayReference: capturedBayRef || orderData.bayReference || null,
      pendingSubstitute,
      inspectionWindowEndsAt,
    };
  });

  // Post-commit Just-in-Time Category 84 Courier Publication when packed & ready
  let courierJobPublished = false;
  let courierJobId: string | undefined;
  if (shouldTriggerCourier) {
    try {
      const pub = await publishJustInTimeCourierJob({
        db,
        orderId: cleanOrderId,
        actorUid: actor.uid,
        bayReference: capturedBayRef,
      });
      courierJobPublished = pub.published;
      courierJobId = pub.courierJobId;
    } catch (err) {
      console.warn("[MerchantPartnerEngine] Non-fatal JIT courier publish warning:", err);
    }
  }

  return {
    ...txResult,
    courierJobPublished,
    courierJobId,
  };
}

// ============================================================================
// 5. 1-Tap Trader / Homeowner Response to Merchant Substitute Proposal
// ============================================================================

export async function executeRespondToSubstituteProposalCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  payload: unknown;
}): Promise<{
  success: true;
  orderId: string;
  decision: "approve" | "decline";
  pendingSubstitute: MerchantSubstituteProposal;
}> {
  const { db, identity, orderId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const parsed = SUBSTITUTE_RESPONSE_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "field"}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const orderRef = db.collection("bom_orders").doc(orderId);

  return db.runTransaction(async (tx: any) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) throw new NotFoundError(`BOM order '${orderId}' not found.`);
    const data = snap.data() || {};

    const isAdmin = isAdminIdentity(identity);
    const isParticipant =
      identity.uid === data.homeownerId || identity.uid === data.tradespersonId;
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("Only the homeowner, assigned tradesperson, or admin can approve SKU substitutions.");
    }

    const proposal = data.pendingSubstitute as MerchantSubstituteProposal | null;
    if (!proposal || proposal.id !== input.proposalId) {
      throw new NotFoundError("Matching pending substitute proposal not found on this order.");
    }
    if (proposal.status !== "pending") {
      throw new ConflictError(`Substitute proposal has already been '${proposal.status}'.`);
    }

    const nowIso = new Date().toISOString();
    const updatedProposal: MerchantSubstituteProposal = {
      ...proposal,
      status: input.decision === "approve" ? "approved" : "declined",
      respondedAt: nowIso,
      respondedByUid: identity.uid,
      responseNote: input.note || null,
    };

    const items: any[] = Array.isArray(data.items) ? [...data.items] : [];
    const updatedItems =
      input.decision === "approve"
        ? items.map((item) => {
            if (String(item.id) !== String(proposal.originalItemId)) return item;
            const nextUnit = roundGbp(
              Math.max(0, Number(item.unitCost ?? item.estimatedUnitPrice ?? 0) + Number(proposal.unitPriceDeltaGbp || 0))
            );
            const qty = Math.max(1, Number(item.quantity || 1));
            return {
              ...item,
              name: proposal.proposedName,
              sku: proposal.proposedSku || item.sku,
              unitCost: nextUnit,
              totalCost: roundGbp(nextUnit * qty),
              substitutedFrom: item.name,
            };
          })
        : items;

    const history: any[] = Array.isArray(data.statusHistory) ? [...data.statusHistory] : [];
    history.push({
      from: data.status || "merchant_preparing",
      to: data.status || "merchant_preparing",
      actorUid: identity.uid,
      at: nowIso,
      note:
        input.decision === "approve"
          ? `Approved merchant substitute: "${proposal.proposedName}"`
          : `Declined merchant substitute for "${proposal.originalItemName}"${input.note ? ` · ${input.note}` : ""}`,
    });

    tx.update(orderRef, {
      items: updatedItems,
      pendingSubstitute: updatedProposal,
      statusHistory: history,
      updatedAt: nowIso,
    });

    if (data.merchantOwnerUid) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: data.merchantOwnerUid,
        title:
          input.decision === "approve"
            ? "Substitute Approved — Continue Packing"
            : "Substitute Declined by Buyer",
        message: `Order ${data.pickupReferenceCode}: "${proposal.proposedName}" was ${
          input.decision === "approve" ? "approved" : "declined"
        }.`,
        type: "status",
        link: "/merchant-portal",
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      success: true as const,
      orderId,
      decision: input.decision,
      pendingSubstitute: updatedProposal,
    };
  });
}

// ============================================================================
// 6. Automated Stripe Connect Merchant Payouts & Accuracy Score Tracking
// ============================================================================

export function calculateMerchantAccuracyScore(totalOrders: number, disputedOrders: number): number {
  const safeTotal = Math.max(0, Math.round(totalOrders));
  if (safeTotal === 0) return 100;
  const safeDisputed = Math.min(safeTotal, Math.max(0, Math.round(disputedOrders)));
  return Math.round(((safeTotal - safeDisputed) / safeTotal) * 100);
}

export async function executeMerchantPayoutRelease(params: {
  db: any;
  stripeClient?: Stripe | null;
  orderId: string;
  orderData: Record<string, any>;
  releasedAmountGbp: number;
  releaseKey: string;
}): Promise<{
  executed: boolean;
  payoutId?: string;
  payoutStatus: "transferred" | "pending_connect_onboarding" | "skipped_non_partner" | "already_recorded";
  grossReleasedGbp: number;
  platformCommissionGbp: number;
  netPayoutGbp: number;
  stripeTransferId?: string | null;
}> {
  const { db, stripeClient, orderId, orderData, releasedAmountGbp, releaseKey } = params;
  const gross = roundGbp(Math.max(0, Number(releasedAmountGbp || 0)));
  if (!db || gross <= 0 || !orderData?.merchantId) {
    return {
      executed: false,
      payoutStatus: "skipped_non_partner",
      grossReleasedGbp: gross,
      platformCommissionGbp: 0,
      netPayoutGbp: gross,
    };
  }

  const cleanKey = String(releaseKey || "release").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60);
  const payoutId = `mpay_${orderId}_${cleanKey}`;
  const payoutRef = db.collection("merchant_payouts").doc(payoutId);
  const existingPayout = await payoutRef.get();
  if (existingPayout.exists) {
    const prev = existingPayout.data() || {};
    return {
      executed: true,
      payoutId,
      payoutStatus: "already_recorded",
      grossReleasedGbp: roundGbp(Number(prev.grossReleasedGbp || gross)),
      platformCommissionGbp: roundGbp(Number(prev.platformCommissionGbp || 0)),
      netPayoutGbp: roundGbp(Number(prev.netPayoutGbp || 0)),
      stripeTransferId: prev.stripeTransferId || null,
    };
  }

  const merchantRef = db.collection("trade_merchants").doc(orderData.merchantId);
  const merchantSnap = await merchantRef.get();
  if (!merchantSnap.exists) {
    return {
      executed: false,
      payoutStatus: "skipped_non_partner",
      grossReleasedGbp: gross,
      platformCommissionGbp: 0,
      netPayoutGbp: gross,
    };
  }
  const merchant = merchantSnap.data() as TradeMerchantRecord;
  const settlementConfig = await getBomSettlementConfig(db);
  const commissionRate =
    typeof merchant.commissionRate === "number" &&
    merchant.commissionRate >= 0.01 &&
    merchant.commissionRate <= 0.12
      ? merchant.commissionRate
      : settlementConfig.defaultSupplierCommissionRate;

  const platformCommissionGbp = roundGbp(gross * commissionRate);
  const netPayoutGbp = roundGbp(Math.max(0, gross - platformCommissionGbp));
  const idempotencyKey = `bom_merchant_payout_${orderId}_${cleanKey}`;

  let stripeTransferId: string | null = null;
  let payoutStatus: "transferred" | "pending_connect_onboarding" = "pending_connect_onboarding";

  if (
    stripeClient &&
    merchant.stripeConnectAccountId &&
    merchant.payoutsEnabled === true &&
    netPayoutGbp >= 0.5
  ) {
    const transfer = await stripeClient.transfers.create(
      {
        amount: Math.round(netPayoutGbp * 100),
        currency: "gbp",
        destination: merchant.stripeConnectAccountId,
        transfer_group: `bom_${orderId}`,
        metadata: {
          type: "bom_merchant_payout",
          orderId,
          jobId: String(orderData.jobId || ""),
          merchantId: orderData.merchantId,
          commissionRate: String(commissionRate),
        },
      },
      { idempotencyKey }
    );
    stripeTransferId = transfer.id;
    payoutStatus = "transferred";
  }

  const nowIso = new Date().toISOString();
  await payoutRef.set({
    id: payoutId,
    orderId,
    jobId: orderData.jobId || null,
    merchantId: orderData.merchantId,
    merchantOwnerUid: merchant.ownerUid || null,
    merchantName: merchant.businessName,
    grossReleasedGbp: gross,
    commissionRate,
    platformCommissionGbp,
    netPayoutGbp,
    stripeTransferId,
    payoutStatus,
    idempotencyKey,
    createdAt: nowIso,
  });

  await db.collection("payment_ledger").doc(`ledger_${payoutId}`).set({
    type: "bom_merchant_connect_payout",
    payoutId,
    orderId,
    jobId: orderData.jobId || null,
    merchantId: orderData.merchantId,
    grossReleasedGbp: gross,
    platformCommissionGbp,
    netPayoutGbp,
    stripeTransferId,
    payoutStatus,
    createdAt: nowIso,
  });

  // Update merchant completed order count & accuracy score (idempotent per order)
  const orderRef = db.collection("bom_orders").doc(orderId);
  const countedAlready = orderData.merchantAccuracyCounted === true;
  if (!countedAlready) {
    const nextTotal = Number(merchant.totalOrders || 0) + 1;
    const nextCompleted = Number(merchant.completedOrders || 0) + 1;
    const disputed = Number(merchant.disputedOrders || 0);
    const nextAccuracy = calculateMerchantAccuracyScore(nextTotal, disputed);
    await merchantRef.update({
      totalOrders: nextTotal,
      completedOrders: nextCompleted,
      accuracyScore: nextAccuracy,
      updatedAt: nowIso,
    });
    await orderRef.update({
      merchantAccuracyCounted: true,
      merchantPayoutStatus: payoutStatus,
      merchantStripeTransferId: stripeTransferId,
      updatedAt: nowIso,
    });
  } else {
    await orderRef.update({
      merchantPayoutStatus: payoutStatus,
      merchantStripeTransferId: stripeTransferId,
      updatedAt: nowIso,
    });
  }

  return {
    executed: true,
    payoutId,
    payoutStatus,
    grossReleasedGbp: gross,
    platformCommissionGbp,
    netPayoutGbp,
    stripeTransferId,
  };
}

export async function recordMerchantDisputeImpact(params: {
  db: any;
  orderId: string;
  orderData: Record<string, any>;
}): Promise<void> {
  const { db, orderId, orderData } = params;
  if (!db || !orderData?.merchantId || orderData.merchantDisputeCounted === true) return;

  const merchantRef = db.collection("trade_merchants").doc(orderData.merchantId);
  const snap = await merchantRef.get();
  if (!snap.exists) return;
  const m = snap.data() as TradeMerchantRecord;

  const nextDisputed = Number(m.disputedOrders || 0) + 1;
  const countedOrder = orderData.merchantAccuracyCounted === true;
  const nextTotal = countedOrder
    ? Math.max(nextDisputed, Number(m.totalOrders || 0))
    : Number(m.totalOrders || 0) + 1;
  const nextAccuracy = calculateMerchantAccuracyScore(nextTotal, nextDisputed);
  const nowIso = new Date().toISOString();

  await merchantRef.update({
    totalOrders: nextTotal,
    disputedOrders: nextDisputed,
    accuracyScore: nextAccuracy,
    updatedAt: nowIso,
  });
  await db.collection("bom_orders").doc(orderId).update({
    merchantAccuracyCounted: true,
    merchantDisputeCounted: true,
    updatedAt: nowIso,
  });
}

// ============================================================================
// 7. Stripe Connect Express Onboarding for Partner Merchants
// ============================================================================

export async function createMerchantStripeConnectLinkCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  stripeClient: Stripe | null;
  merchantId?: string;
  originUrl: string;
}): Promise<{
  success: true;
  merchantId: string;
  stripeConnectAccountId: string;
  onboardingUrl: string;
}> {
  const { db, identity, stripeClient, originUrl } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");
  if (!stripeClient) {
    throw new BadRequestError("Stripe Connect is not configured on this server (STRIPE_SECRET_KEY missing).");
  }

  let merchantSnap: any = null;
  if (params.merchantId) {
    merchantSnap = await db.collection("trade_merchants").doc(params.merchantId).get();
  } else {
    const q = await db
      .collection("trade_merchants")
      .where("ownerUid", "==", identity.uid)
      .limit(1)
      .get();
    merchantSnap = q.docs?.[0] || null;
  }

  if (!merchantSnap || !merchantSnap.exists) {
    throw new NotFoundError("No partner merchant profile found for Stripe Connect onboarding.");
  }

  const merchant = merchantSnap.data() as TradeMerchantRecord;
  const isAdmin = isAdminIdentity(identity);
  if (!isAdmin && merchant.ownerUid !== identity.uid) {
    throw new ForbiddenError("Only the merchant account owner or an administrator can configure Stripe Connect payouts.");
  }

  let accountId = merchant.stripeConnectAccountId;
  if (!accountId) {
    const account = await stripeClient.accounts.create({
      type: "express",
      country: "GB",
      email: merchant.contactEmail || undefined,
      business_type: "company",
      capabilities: {
        transfers: { requested: true },
      },
      metadata: {
        merchantId: merchantSnap.id,
        businessName: merchant.businessName,
        platform: "AnyTraderSupplyNetwork",
      },
    });
    accountId = account.id;
    await db.collection("trade_merchants").doc(merchantSnap.id).update({
      stripeConnectAccountId: accountId,
      updatedAt: new Date().toISOString(),
    });
  }

  const cleanOrigin = originUrl.replace(/\/$/, "");
  const link = await stripeClient.accountLinks.create({
    account: accountId,
    refresh_url: `${cleanOrigin}/merchant-portal?connect=refresh`,
    return_url: `${cleanOrigin}/merchant-portal?connect=complete`,
    type: "account_onboarding",
  });

  return {
    success: true,
    merchantId: merchantSnap.id,
    stripeConnectAccountId: accountId,
    onboardingUrl: link.url,
  };
}

// ============================================================================
// 8. Merchant Counter Portal Dashboard Queue (URGENT PRIORITY Pinned Top)
// ============================================================================

export async function listMerchantPortalOrdersCommand(params: {
  db: any;
  identity: CanonicalIdentity;
}): Promise<{
  merchant: TradeMerchantRecord | null;
  allMerchants?: TradeMerchantRecord[];
  stats: {
    urgentActiveCount: number;
    standardActiveCount: number;
    readyForPickupCount: number;
    completedCount: number;
    accuracyScore: number;
    totalPaidOutGbp: number;
    pendingPayoutGbp: number;
  };
  urgentOrders: Record<string, any>[];
  standardOrders: Record<string, any>[];
  completedOrders: Record<string, any>[];
  recentPayouts: Record<string, any>[];
  openRfqs: Record<string, any>[];
}> {
  const { db, identity } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const isAdmin = isAdminIdentity(identity);
  let merchants: TradeMerchantRecord[] = [];

  if (isAdmin) {
    const snap = await db.collection("trade_merchants").limit(100).get();
    merchants = (snap.docs || []).map((d: any) => ({ ...(d.data() || {}), id: d.id }));
  } else {
    const ownedSnap = await db
      .collection("trade_merchants")
      .where("ownerUid", "==", identity.uid)
      .limit(10)
      .get();
    const staffSnap = await db
      .collection("trade_merchants")
      .where("staffUids", "array-contains", identity.uid)
      .limit(10)
      .get();
    const map = new Map<string, TradeMerchantRecord>();
    for (const d of [...(ownedSnap.docs || []), ...(staffSnap.docs || [])]) {
      map.set(d.id, { ...(d.data() || {}), id: d.id } as TradeMerchantRecord);
    }
    merchants = Array.from(map.values());
  }

  const primaryMerchant = merchants[0] || null;
  if (!primaryMerchant && !isAdmin) {
    return {
      merchant: null,
      stats: {
        urgentActiveCount: 0,
        standardActiveCount: 0,
        readyForPickupCount: 0,
        completedCount: 0,
        accuracyScore: 100,
        totalPaidOutGbp: 0,
        pendingPayoutGbp: 0,
      },
      urgentOrders: [],
      standardOrders: [],
      completedOrders: [],
      recentPayouts: [],
      openRfqs: [],
    };
  }

  const merchantIds = new Set(merchants.map((m) => m.id));
  const orders: Record<string, any>[] = [];

  if (isAdmin) {
    const ordersSnap = await db
      .collection("bom_orders")
      .where("isPartnerMerchant", "==", true)
      .limit(150)
      .get();
    for (const d of ordersSnap.docs || []) {
      orders.push(sanitizeBomOrderForMerchantView(d.id, d.data() || {}));
    }
  } else {
    for (const mId of Array.from(merchantIds).slice(0, 5)) {
      const oSnap = await db
        .collection("bom_orders")
        .where("merchantId", "==", mId)
        .limit(100)
        .get();
      for (const d of oSnap.docs || []) {
        orders.push(sanitizeBomOrderForMerchantView(d.id, d.data() || {}));
      }
    }
  }

  const activeStatuses = new Set(["ordered", "merchant_preparing", "ready_for_pickup", "ready_to_pay"]);
  const urgentOrders: Record<string, any>[] = [];
  const standardOrders: Record<string, any>[] = [];
  const completedOrders: Record<string, any>[] = [];

  for (const o of orders) {
    const st = String(o.status || "ordered").toLowerCase();
    if (!activeStatuses.has(st)) {
      completedOrders.push(o);
      continue;
    }
    if (o.prepUrgency === "urgent") {
      urgentOrders.push(o);
    } else {
      standardOrders.push(o);
    }
  }

  const sortBySoonestEta = (a: Record<string, any>, b: Record<string, any>) => {
    const aMs = new Date(a.estimatedReadyByIso || a.createdAt || 0).getTime();
    const bMs = new Date(b.estimatedReadyByIso || b.createdAt || 0).getTime();
    return aMs - bMs;
  };
  urgentOrders.sort(sortBySoonestEta);
  standardOrders.sort(sortBySoonestEta);
  completedOrders.sort((a, b) =>
    String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
  );

  // Payouts summary
  const recentPayouts: Record<string, any>[] = [];
  if (isAdmin) {
    const pSnap = await db.collection("merchant_payouts").limit(50).get();
    for (const d of pSnap.docs || []) recentPayouts.push({ ...(d.data() || {}), id: d.id });
  } else if (primaryMerchant) {
    const pSnap = await db
      .collection("merchant_payouts")
      .where("merchantId", "==", primaryMerchant.id)
      .limit(50)
      .get();
    for (const d of pSnap.docs || []) recentPayouts.push({ ...(d.data() || {}), id: d.id });
  }
  recentPayouts.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

  const totalPaidOutGbp = roundGbp(
    recentPayouts
      .filter((p) => p.payoutStatus === "transferred")
      .reduce((s, p) => s + Number(p.netPayoutGbp || 0), 0)
  );
  const pendingPayoutGbp = roundGbp(
    recentPayouts
      .filter((p) => p.payoutStatus !== "transferred")
      .reduce((s, p) => s + Number(p.netPayoutGbp || 0), 0)
  );

  // Phase 4: Incoming Live Local RFQs awaiting quote from this merchant
  const openRfqs: Record<string, any>[] = [];
  if (isAdmin) {
    const rSnap = await db.collection("bom_rfqs").where("status", "==", "open").limit(30).get();
    for (const d of rSnap.docs || []) {
      openRfqs.push({ ...(d.data() || {}), id: d.id });
    }
  } else {
    const rfqMap = new Map<string, Record<string, any>>();
    for (const mId of Array.from(merchantIds).slice(0, 5)) {
      const rSnap = await db
        .collection("bom_rfqs")
        .where("invitedMerchantIds", "array-contains", mId)
        .limit(30)
        .get();
      for (const d of rSnap.docs || []) {
        const rd = d.data() || {};
        if (rd.status === "open") {
          rfqMap.set(d.id, { ...rd, id: d.id, targetMerchantId: mId });
        }
      }
    }
    openRfqs.push(...Array.from(rfqMap.values()));
  }
  openRfqs.sort((a, b) => {
    const uDiff = (b.prepUrgency === "urgent" ? 1 : 0) - (a.prepUrgency === "urgent" ? 1 : 0);
    if (uDiff !== 0) return uDiff;
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  });

  return {
    merchant: primaryMerchant,
    ...(isAdmin ? { allMerchants: merchants } : {}),
    stats: {
      urgentActiveCount: urgentOrders.length,
      standardActiveCount: standardOrders.length,
      readyForPickupCount: [...urgentOrders, ...standardOrders].filter(
        (o) => o.status === "ready_for_pickup"
      ).length,
      completedCount: completedOrders.length,
      accuracyScore: primaryMerchant ? Number(primaryMerchant.accuracyScore ?? 100) : 100,
      totalPaidOutGbp,
      pendingPayoutGbp,
    },
    urgentOrders,
    standardOrders,
    completedOrders,
    recentPayouts: recentPayouts.slice(0, 20),
    openRfqs: openRfqs.slice(0, 20),
  };
}

export async function listAdminMerchantPayoutsCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  limitCount?: number;
}): Promise<Array<Record<string, any>>> {
  const { db, identity } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!isAdminIdentity(identity)) {
    throw new ForbiddenError("Only platform administrators can list merchant payouts.");
  }
  const maxItems = Math.max(1, Math.min(100, Number(params.limitCount) || 50));
  const snap = await db.collection("merchant_payouts").limit(maxItems).get();
  const rows = (snap?.docs || []).map((d: any) => ({
    ...((typeof d.data === "function" ? d.data() : d.data) || {}),
    id: d.id,
  }));
  rows.sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return rows;
}

export async function listAdminBomRfqsCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  limitCount?: number;
}): Promise<Array<Record<string, any>>> {
  const { db, identity } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!isAdminIdentity(identity)) {
    throw new ForbiddenError("Only platform administrators can list Supply Network RFQs.");
  }
  const maxItems = Math.max(1, Math.min(100, Number(params.limitCount) || 50));
  const snap = await db.collection("bom_rfqs").limit(maxItems).get();
  const rows = (snap?.docs || []).map((d: any) => ({
    ...((typeof d.data === "function" ? d.data() : d.data) || {}),
    id: d.id,
  }));
  rows.sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return rows;
}

