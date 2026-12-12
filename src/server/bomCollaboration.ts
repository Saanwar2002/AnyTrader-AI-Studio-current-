/**
 * AnyTrader Supply Network — Phase 1: Collaborative BOM, Showroom Pass,
 * Self-Purchase Receipt Sync & On-Site Confirmation Server Commands
 *
 * Security & Authority Invariants:
 * - Every mutation verifies caller identity and job/order participation.
 * - Homeowners can freely edit Finish / Allowance items, add items, or mark
 *   items as self-supplied, but any Homeowner edit/addition automatically sets
 *   `bomApprovalStatus = "trader_spec_check"` so the tradesperson verifies
 *   technical compatibility (and optional labour variation) before purchase.
 * - Only the assigned tradesperson or Admin can lock technical specs or sign off
 *   `executeTraderBomSpecCheckCommand`.
 * - Receipt / photo URLs are strictly validated to allow only `https:` or safe
 *   app-relative paths (blocking `javascript:` / `data:` injection).
 */

import crypto from "node:crypto";
import { z } from "zod";
import admin from "firebase-admin";
import type { CanonicalIdentity } from "./identity.ts";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import {
  computeAllInclusiveUpgradeDelta,
  computeItemsSubtotal,
  roundGbp,
} from "../lib/bomMaterialsHelpers.ts";

function isAdminIdentity(identity: CanonicalIdentity): boolean {
  return (
    identity.accountType === "admin" ||
    (identity as any).isAdmin === true ||
    (identity as any).role === "admin"
  );
}

function isSafeMediaUrl(raw?: string | null): boolean {
  if (!raw || !raw.trim()) return true;
  const trimmed = raw.trim();
  if (trimmed.startsWith("/")) return !trimmed.startsWith("//");
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const COLLABORATIVE_BOM_ITEM_SCHEMA = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(200),
  category: z.string().max(100).optional().default("Materials"),
  sku: z.string().max(80).optional(),
  quantity: z.number().positive().max(10000),
  unit: z.string().max(40).optional().default("unit"),
  unitCost: z.number().nonnegative().max(250000).optional(),
  estimatedUnitPrice: z.number().nonnegative().max(250000).optional(),
  totalCost: z.number().nonnegative().max(500000).optional(),
  suggestedSupplier: z.string().max(140).optional(),
  compatibilityNotes: z.string().max(500).optional(),
  technicalConstraints: z.string().max(400).optional(),
  itemClass: z
    .enum(["technical_locked", "homeowner_finish_allowance"])
    .optional()
    .default("technical_locked"),
  selectionStatus: z
    .enum([
      "confirmed",
      "selection_required",
      "homeowner_edited",
      "spec_approved",
      "spec_flagged",
    ])
    .optional()
    .default("confirmed"),
  allowanceBudgetGbp: z.number().nonnegative().max(250000).optional(),
  selectedVariant: z
    .object({
      colourOrFinish: z.string().max(120).optional(),
      sizeOrDimension: z.string().max(120).optional(),
      brandOrRange: z.string().max(120).optional(),
      skuOrCode: z.string().max(80).optional(),
      productUrl: z.string().max(500).optional(),
      notes: z.string().max(400).optional(),
    })
    .optional(),
  neededByDate: z.string().max(40).optional(),
  supplyGroup: z
    .enum(["phase_1_rough_in", "phase_2_finishes", "variation_addon"])
    .optional()
    .default("phase_1_rough_in"),
  selfSuppliedByHomeowner: z.boolean().optional().default(false),
  vehicleRegOrModel: z.string().max(80).optional(),
  customDimensions: z.string().max(160).optional(),
  hireStartDate: z.string().max(40).optional(),
  hireEndDate: z.string().max(40).optional(),
  specFlagReason: z.string().max(300).optional(),
  isPassportComponent: z.boolean().optional(),
  notes: z.string().max(500).optional(),
});

const UPDATE_BOM_DRAFT_SCHEMA = z.object({
  items: z.array(COLLABORATIVE_BOM_ITEM_SCHEMA).min(1).max(120),
  revisionNote: z.string().max(400).optional(),
});

const TRADER_SPEC_CHECK_SCHEMA = z.object({
  decision: z.enum([
    "approve_no_change",
    "approve_with_labour_variation",
    "flag_incompatible",
  ]),
  labourVariationGbp: z.number().nonnegative().max(50000).optional(),
  note: z.string().max(500).optional(),
  flaggedItemIds: z.array(z.string().max(120)).max(50).optional(),
  flaggedReasonsByItemId: z.record(z.string().max(120), z.string().max(300)).optional(),
});

const CREATE_SHOWROOM_PASS_SCHEMA = z.object({
  items: z.array(COLLABORATIVE_BOM_ITEM_SCHEMA).min(1).max(100),
  preferredShowroomName: z.string().max(160).optional(),
  showroomAddress: z.string().max(260).optional(),
  phaseLabel: z.string().max(120).optional(),
  neededByDate: z.string().max(40).optional(),
  technicalRules: z.array(z.string().max(240)).max(20).optional(),
  notes: z.string().max(500).optional(),
});

const RECORD_SELF_PURCHASE_SCHEMA = z.object({
  merchantName: z.string().min(1).max(160),
  actualAmountPaidGbp: z.number().nonnegative().max(500000),
  receiptReference: z.string().max(120).optional(),
  receiptUrl: z.string().max(600).optional(),
  chosenVariantsSummary: z.string().max(600).optional(),
  items: z.array(COLLABORATIVE_BOM_ITEM_SCHEMA).max(100).optional(),
  confirmOnSiteImmediately: z.boolean().optional().default(false),
});

const CONFIRM_ON_SITE_SCHEMA = z.object({
  note: z.string().max(300).optional(),
  photoUrl: z.string().max(600).optional(),
});

function resolveJobParticipants(jobData: Record<string, any>) {
  const homeownerId = jobData.homeownerId || jobData.userId || jobData.ownerId || null;
  const traderId =
    jobData.acceptedTradespersonId ||
    jobData.acceptedTraderId ||
    jobData.assignedTraderId ||
    jobData.assignedTradespersonId ||
    jobData.tradespersonId ||
    jobData.traderId ||
    null;
  return { homeownerId, traderId };
}

/**
 * 1. Collaborative BOM Draft Update (Homeowner or Trader)
 * - Homeowner edits/additions automatically require Trader Spec Check before checkout.
 * - Technical items cannot be silently altered by a Homeowner; edits mark them `homeowner_edited`.
 */
export async function executeUpdateBomDraftCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  payload: unknown;
}) {
  const { db, identity, jobId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const cleanJobId = String(jobId || "").trim();
  if (!cleanJobId) throw new BadRequestError("jobId is required.");

  const parsed = UPDATE_BOM_DRAFT_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((e) => `${e.path.join(".") || "field"}: ${e.message}`).join("; ")
    );
  }
  const input = parsed.data;

  // Validate any product URLs on selected variants
  for (const item of input.items) {
    if (item.selectedVariant?.productUrl && !isSafeMediaUrl(item.selectedVariant.productUrl)) {
      throw new BadRequestError(
        `Invalid product URL on item '${item.name}'. Only https:// URLs are allowed.`
      );
    }
  }

  const isAdmin = isAdminIdentity(identity);
  const jobRef = db.collection("jobs").doc(cleanJobId);

  return db.runTransaction(async (tx: any) => {
    const jobSnap = await tx.get(jobRef);
    if (!jobSnap.exists) {
      throw new NotFoundError(`Job '${cleanJobId}' not found.`);
    }
    const jobData = jobSnap.data() || {};
    const { homeownerId, traderId } = resolveJobParticipants(jobData);

    const isHomeowner = Boolean(homeownerId && identity.uid === homeownerId);
    const isTrader = Boolean(traderId && identity.uid === traderId);
    if (!isAdmin && !isHomeowner && !isTrader) {
      throw new ForbiddenError("Only the job homeowner or assigned tradesperson can edit the BOM.");
    }

    const existingItems: any[] = Array.isArray(jobData.billOfMaterials)
      ? jobData.billOfMaterials
      : [];
    const existingById = new Map(existingItems.map((i: any) => [String(i?.id || ""), i]));

    const nowIso = new Date().toISOString();
    let homeownerChangedOrAdded = false;

    const normalizedItems = input.items.map((item) => {
      const unitCost = roundGbp(Number(item.unitCost ?? item.estimatedUnitPrice ?? 0));
      const totalCost = roundGbp(unitCost * item.quantity);
      const prev = existingById.get(item.id);

      let itemClass = item.itemClass;
      let selectionStatus = item.selectionStatus;

      if (isHomeowner && !isTrader && !isAdmin) {
        if (!prev) {
          // Homeowner added a brand-new item -> always requires trader spec check
          homeownerChangedOrAdded = true;
          selectionStatus = "homeowner_edited";
        } else {
          // Preserve trader's technical lock classification
          if (prev.itemClass === "technical_locked") {
            itemClass = "technical_locked";
          }
          const changedCore =
            prev.name !== item.name ||
            Number(prev.quantity) !== Number(item.quantity) ||
            String(prev.sku || "") !== String(item.sku || "") ||
            Boolean(prev.selfSuppliedByHomeowner) !== Boolean(item.selfSuppliedByHomeowner) ||
            JSON.stringify(prev.selectedVariant || {}) !== JSON.stringify(item.selectedVariant || {});
          if (changedCore) {
            homeownerChangedOrAdded = true;
            selectionStatus = "homeowner_edited";
          }
        }
      }

      return {
        ...item,
        itemClass,
        selectionStatus,
        unitCost,
        estimatedUnitPrice: unitCost,
        totalCost,
        updatedAt: nowIso,
      };
    });

    // Also detect item removals by homeowner
    if (isHomeowner && !isTrader && !isAdmin && existingItems.length > 0) {
      const incomingIds = new Set(normalizedItems.map((i) => i.id));
      if (existingItems.some((e: any) => !incomingIds.has(String(e?.id || "")))) {
        homeownerChangedOrAdded = true;
      }
    }

    const subtotal = computeItemsSubtotal(normalizedItems);
    const hasPendingFinishSelections = normalizedItems.some(
      (i) =>
        i.itemClass === "homeowner_finish_allowance" &&
        i.selectionStatus === "selection_required"
    );

    let nextApprovalStatus: string;
    if (isHomeowner && !isTrader && !isAdmin) {
      nextApprovalStatus = homeownerChangedOrAdded ? "trader_spec_check" : (jobData.bomApprovalStatus || "homeowner_review");
    } else {
      nextApprovalStatus = hasPendingFinishSelections ? "homeowner_review" : "approved";
    }

    const nextVersion = Number(jobData.bomRevisionVersion || 0) + 1;
    const prevHistory = Array.isArray(jobData.bomRevisionHistory)
      ? jobData.bomRevisionHistory.slice(-24)
      : [];

    const revisionEntry = {
      version: nextVersion,
      actorUid: identity.uid,
      actorRole: isAdmin ? "admin" : isTrader ? "tradesperson" : "homeowner",
      approvalStatus: nextApprovalStatus,
      itemCount: normalizedItems.length,
      subtotalGbp: subtotal,
      note: input.revisionNote?.trim() || (isHomeowner ? "Homeowner updated BOM selections" : "Tradesperson updated BOM draft"),
      at: nowIso,
    };

    tx.update(jobRef, {
      billOfMaterials: normalizedItems,
      bomSubtotalEstimate: subtotal,
      bomApprovalStatus: nextApprovalStatus,
      bomRevisionVersion: nextVersion,
      bomRevisionHistory: [...prevHistory, revisionEntry],
      bomLastEditedByUid: identity.uid,
      updatedAt: nowIso,
    });

    const counterpartyUid = isHomeowner ? traderId : homeownerId;
    if (counterpartyUid && counterpartyUid !== identity.uid) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: counterpartyUid,
        title:
          nextApprovalStatus === "trader_spec_check"
            ? "BOM Spec Check Required"
            : "Materials List Updated",
        message:
          nextApprovalStatus === "trader_spec_check"
            ? `Homeowner edited or added items to the material list for "${jobData.title || "your job"}". Please approve technical compatibility.`
            : `Updated material list (${normalizedItems.length} items, £${subtotal.toFixed(2)}) is ready for your review.`,
        type: "status",
        link: `/job/${cleanJobId}`,
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      success: true as const,
      jobId: cleanJobId,
      items: normalizedItems,
      subtotalGbp: subtotal,
      bomApprovalStatus: nextApprovalStatus,
      bomRevisionVersion: nextVersion,
      updatedAt: nowIso,
    };
  });
}

/**
 * 2. Tradesperson 1-Tap Technical Compatibility Sign-Off
 */
export async function executeTraderBomSpecCheckCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  payload: unknown;
}) {
  const { db, identity, jobId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const cleanJobId = String(jobId || "").trim();
  if (!cleanJobId) throw new BadRequestError("jobId is required.");

  const parsed = TRADER_SPEC_CHECK_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((e) => `${e.path.join(".") || "field"}: ${e.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const isAdmin = isAdminIdentity(identity);
  const jobRef = db.collection("jobs").doc(cleanJobId);

  return db.runTransaction(async (tx: any) => {
    const jobSnap = await tx.get(jobRef);
    if (!jobSnap.exists) throw new NotFoundError(`Job '${cleanJobId}' not found.`);
    const jobData = jobSnap.data() || {};
    const { homeownerId, traderId } = resolveJobParticipants(jobData);

    if (!isAdmin && (!traderId || identity.uid !== traderId)) {
      throw new ForbiddenError(
        "Only the assigned tradesperson or an admin can complete the BOM technical spec check."
      );
    }

    const nowIso = new Date().toISOString();
    const existingItems: any[] = Array.isArray(jobData.billOfMaterials)
      ? jobData.billOfMaterials
      : [];
    const flaggedSet = new Set(input.flaggedItemIds || []);

    const updatedItems = existingItems.map((item: any) => {
      if (input.decision === "flag_incompatible") {
        if (flaggedSet.size === 0 || flaggedSet.has(String(item.id))) {
          const reason =
            input.flaggedReasonsByItemId?.[String(item.id)] ||
            input.note ||
            "Incompatible specification — please adjust with tradesperson.";
          return {
            ...item,
            selectionStatus: "spec_flagged",
            specFlagReason: reason,
            updatedAt: nowIso,
          };
        }
        return item;
      }

      return {
        ...item,
        selectionStatus:
          item.selectionStatus === "homeowner_edited" || item.selectionStatus === "spec_flagged"
            ? "spec_approved"
            : item.selectionStatus || "spec_approved",
        specFlagReason: null,
        updatedAt: nowIso,
      };
    });

    const nextApprovalStatus =
      input.decision === "flag_incompatible" ? "changes_requested" : "approved";
    const labourVariationGbp =
      input.decision === "approve_with_labour_variation"
        ? roundGbp(Number(input.labourVariationGbp || 0))
        : 0;

    const specCheckRecord = {
      decision: input.decision,
      labourVariationGbp,
      note: input.note?.trim() || null,
      checkedByUid: identity.uid,
      checkedAt: nowIso,
    };

    tx.update(jobRef, {
      billOfMaterials: updatedItems,
      bomApprovalStatus: nextApprovalStatus,
      bomSpecCheck: specCheckRecord,
      bomProposedLabourVariationGbp: labourVariationGbp,
      updatedAt: nowIso,
    });

    if (homeownerId && homeownerId !== identity.uid) {
      const notifRef = db.collection("notifications").doc();
      const title =
        input.decision === "flag_incompatible"
          ? "Material Compatibility Issue Flagged"
          : input.decision === "approve_with_labour_variation"
          ? `BOM Approved (+£${labourVariationGbp.toFixed(2)} Labour Variation)`
          : "Materials List Spec-Approved";
      const message =
        input.decision === "flag_incompatible"
          ? `Your tradesperson flagged an incompatible item on "${jobData.title || "your job"}": ${input.note || "Please review notes before ordering."}`
          : input.decision === "approve_with_labour_variation"
          ? `Your material selections are approved with a proposed +£${labourVariationGbp.toFixed(2)} labour adjustment${input.note ? ` (${input.note})` : ""}.`
          : `Your tradesperson approved all material specs for "${jobData.title || "your job"}". Ready to order or visit the merchant.`;

      tx.set(notifRef, {
        userId: homeownerId,
        title,
        message,
        type: "status",
        link: `/job/${cleanJobId}`,
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      success: true as const,
      jobId: cleanJobId,
      bomApprovalStatus: nextApprovalStatus,
      specCheck: specCheckRecord,
      items: updatedItems,
      updatedAt: nowIso,
    };
  });
}

/**
 * 3. Create Digital Showroom / Branch Visit Pass (Hold Order Without Paying Yet)
 */
export async function executeCreateShowroomPassCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  payload: unknown;
}) {
  const { db, identity, jobId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const cleanJobId = String(jobId || "").trim();
  if (!cleanJobId) throw new BadRequestError("jobId is required.");

  const parsed = CREATE_SHOWROOM_PASS_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((e) => `${e.path.join(".") || "field"}: ${e.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const isAdmin = isAdminIdentity(identity);
  const jobRef = db.collection("jobs").doc(cleanJobId);

  return db.runTransaction(async (tx: any) => {
    const jobSnap = await tx.get(jobRef);
    if (!jobSnap.exists) throw new NotFoundError(`Job '${cleanJobId}' not found.`);
    const jobData = jobSnap.data() || {};
    const { homeownerId, traderId } = resolveJobParticipants(jobData);

    if (!isAdmin && identity.uid !== homeownerId && identity.uid !== traderId) {
      throw new ForbiddenError(
        "Only the job homeowner or assigned tradesperson can create a Showroom Visit Pass."
      );
    }

    const nowIso = new Date().toISOString();
    const orderId = `bom_pass_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const visitPassCode = `AT-PASS-${crypto.randomInt(100000, 1000000)}`;
    const existingOrderIds: string[] = Array.isArray(jobData.bomOrderIds)
      ? jobData.bomOrderIds
      : jobData.bomOrderId
      ? [jobData.bomOrderId]
      : [];
    const orderSequence = existingOrderIds.length + 1;

    const normalizedItems = input.items.map((item) => {
      const unitCost = roundGbp(Number(item.unitCost ?? item.estimatedUnitPrice ?? item.allowanceBudgetGbp ?? 0));
      return {
        ...item,
        unitCost,
        totalCost: roundGbp(unitCost * item.quantity),
      };
    });
    const allowanceTotalGbp = computeItemsSubtotal(normalizedItems);
    const derivedRules =
      input.technicalRules && input.technicalRules.length > 0
        ? input.technicalRules
        : normalizedItems
            .map((i) => i.technicalConstraints || i.compatibilityNotes)
            .filter((r): r is string => Boolean(r && r.trim()));

    const passRecord: Record<string, any> = {
      id: orderId,
      jobId: cleanJobId,
      jobTitle: jobData.title || "Materials Showroom Selection",
      tradespersonId: traderId || identity.uid,
      homeownerId: homeownerId || identity.uid,
      orderedByUid: identity.uid,
      orderedByRole:
        identity.uid === homeownerId ? "homeowner" : identity.uid === traderId ? "tradesperson" : "admin",
      propertyId: jobData.propertyId || jobData.linkedPropertyId || null,
      orderSequence,
      phaseLabel: input.phaseLabel?.trim() || `Phase ${orderSequence} — Showroom / Finish Selection`,
      neededByDate: input.neededByDate || null,
      items: normalizedItems,
      itemCount: normalizedItems.length,
      selectedMerchant: input.preferredShowroomName?.trim() || "Homeowner Showroom / Trade Counter",
      merchantBranch: input.showroomAddress?.trim() || "In-Store Selection",
      subtotalCost: allowanceTotalGbp,
      allowanceTotalGbp,
      tradeDiscountAmount: 0,
      vatAmount: roundGbp(allowanceTotalGbp * 0.2),
      totalAmount: roundGbp(allowanceTotalGbp * 1.2),
      affiliateCommissionEarned: 0,
      fulfillmentType: "homeowner_collect",
      pickupReferenceCode: visitPassCode,
      pickupBarcode: visitPassCode,
      visitPassCode,
      showroomTechnicalRules: derivedRules,
      showroomNotes: input.notes?.trim() || null,
      paymentSource: "homeowner_materials_escrow",
      status: "showroom_visit_pending",
      doNotTravelUntilReady: false,
      onSiteConfirmed: false,
      statusHistory: [
        {
          from: "new",
          to: "showroom_visit_pending",
          actorUid: identity.uid,
          at: nowIso,
          note: "Digital Showroom Visit Pass created (payment held until in-store selection)",
        },
      ],
      propertyPassportSynced: false,
      syncedComponentsCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const orderRef = db.collection("bom_orders").doc(orderId);
    tx.set(orderRef, {
      ...passRecord,
      createdAtServer: admin.firestore.FieldValue.serverTimestamp(),
    });

    const nextOrderIds = Array.from(new Set([...existingOrderIds, orderId]));
    tx.update(jobRef, {
      hasBOMOrder: true,
      bomOrderId: jobData.bomOrderId || orderId,
      bomOrderIds: nextOrderIds,
      bomStatus: jobData.bomOrderId ? jobData.bomStatus : "showroom_visit_pending",
      updatedAt: nowIso,
    });

    const counterpartyUid = identity.uid === homeownerId ? traderId : homeownerId;
    if (counterpartyUid && counterpartyUid !== identity.uid) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: counterpartyUid,
        title: "Showroom Visit Pass Created",
        message: `A Showroom Visit Pass (${visitPassCode}) was created for ${normalizedItems.length} item(s) on "${jobData.title || "this job"}". Payment is held until selection is finalised.`,
        type: "status",
        link: `/job/${cleanJobId}`,
        read: false,
        createdAt: nowIso,
      });
    }

    return passRecord;
  });
}

/**
 * 4. Record Homeowner In-Store Self-Purchase + Receipt Sync + Zero Double-Billing
 */
export async function executeRecordSelfPurchaseCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  payload: unknown;
}) {
  const { db, identity, orderId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) throw new BadRequestError("orderId is required.");

  const parsed = RECORD_SELF_PURCHASE_SCHEMA.safeParse(payload);
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((e) => `${e.path.join(".") || "field"}: ${e.message}`).join("; ")
    );
  }
  const input = parsed.data;
  if (input.receiptUrl && !isSafeMediaUrl(input.receiptUrl)) {
    throw new BadRequestError("Invalid receipt URL. Only https:// URLs are allowed.");
  }

  const isAdmin = isAdminIdentity(identity);
  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  return db.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
    const orderData = orderSnap.data() || {};

    const isParticipant =
      identity.uid === orderData.homeownerId || identity.uid === orderData.tradespersonId;
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("Only participants of this materials order can log an in-store purchase.");
    }

    const currentStatus = String(orderData.status || "").trim().toLowerCase();
    if (currentStatus === "cancelled") {
      throw new ConflictError("Cannot record self-purchase on a cancelled materials order.");
    }

    const linkedJobId = typeof orderData.jobId === "string" ? orderData.jobId.trim() : "";
    const jobRef = linkedJobId ? db.collection("jobs").doc(linkedJobId) : null;
    const jobSnap = jobRef ? await tx.get(jobRef) : null;
    const jobData = jobSnap && jobSnap.exists ? (jobSnap.data() || {}) : null;

    const propertyId = String(
      orderData.propertyId || jobData?.propertyId || jobData?.linkedPropertyId || ""
    ).trim();
    const propRef = propertyId ? db.collection("properties").doc(propertyId) : null;
    const propSnap = propRef ? await tx.get(propRef) : null;

    const nowIso = new Date().toISOString();
    const todayDate = nowIso.split("T")[0];
    const allowanceTotalGbp = Number(orderData.allowanceTotalGbp ?? orderData.subtotalCost ?? 0);
    const quoteScope = jobData?.acceptedQuote?.quoteScope || jobData?.quoteScope || "labor_only";

    const delta = computeAllInclusiveUpgradeDelta({
      allowanceTotalGbp,
      actualPaidGbp: input.actualAmountPaidGbp,
      quoteScope,
    });

    const finalItems =
      Array.isArray(input.items) && input.items.length > 0
        ? input.items
        : Array.isArray(orderData.items)
        ? orderData.items
        : [];

    let syncedComponentsCount = Number(orderData.syncedComponentsCount || 0);
    let propertyPassportSynced = Boolean(orderData.propertyPassportSynced);

    // Auto-sync finish SKUs, paint shades & receipt ref to Property Passport
    if (propRef && propSnap && propSnap.exists && finalItems.length > 0 && !propertyPassportSynced) {
      const propData = propSnap.data() || {};
      const existingRegistry =
        propData.componentRegistry && typeof propData.componentRegistry === "object"
          ? propData.componentRegistry
          : {};
      const existingParts = Array.isArray(existingRegistry.installedParts)
        ? existingRegistry.installedParts
        : [];
      const existingLog = Array.isArray(propData.maintenanceLog) ? propData.maintenanceLog : [];

      let updatedPaintCodes = String(existingRegistry.paintCodes || "");
      const newParts = finalItems.map((item: any, idx: number) => {
        const variantDetail = item?.selectedVariant?.colourOrFinish
          ? ` (${item.selectedVariant.colourOrFinish})`
          : "";
        const itemName = `${String(item?.name || "Material")}${variantDetail}`.slice(0, 180);
        if (itemName.toLowerCase().includes("paint")) {
          updatedPaintCodes = updatedPaintCodes ? `${updatedPaintCodes}, ${itemName}` : itemName;
        }
        return {
          id: `comp_self_${Date.now()}_${idx}`,
          name: itemName,
          category: String(item?.category || "Finishes & Materials").slice(0, 80),
          sku: item?.selectedVariant?.skuOrCode || item?.sku || null,
          installedDate: todayDate,
          supplier: input.merchantName,
          unitCost: Number(item?.unitCost || 0),
          quantity: Math.max(1, Number(item?.quantity || 1)),
          warrantyYears: 2,
          receiptReference: input.receiptReference || null,
          receiptUrl: input.receiptUrl || null,
          orderId: cleanOrderId,
        };
      });

      const newLogEntry = {
        date: todayDate,
        title: `Homeowner Self-Purchased Materials at ${input.merchantName} (${newParts.length} Parts)`,
        cost: roundGbp(input.actualAmountPaidGbp),
        orderId: cleanOrderId,
        receiptReference: input.receiptReference || null,
        items: newParts.map((p: any) => `${p.quantity}x ${p.name}`),
      };

      tx.update(propRef, {
        componentRegistry: {
          ...existingRegistry,
          installedParts: [...existingParts, ...newParts],
          paintCodes: updatedPaintCodes,
        },
        maintenanceLog: [newLogEntry, ...existingLog],
        lastMaterialsUpdate: nowIso,
        updatedAt: nowIso,
      });
      syncedComponentsCount = newParts.length;
      propertyPassportSynced = true;
    }

    const existingHistory = Array.isArray(orderData.statusHistory) ? orderData.statusHistory : [];
    const updatedHistory = [
      ...existingHistory,
      {
        from: currentStatus,
        to: "self_purchased",
        actorUid: identity.uid,
        at: nowIso,
        note: `Purchased directly at ${input.merchantName} (£${roundGbp(input.actualAmountPaidGbp).toFixed(2)})`,
      },
    ];

    tx.update(orderRef, {
      status: "self_purchased",
      selectedMerchant: input.merchantName,
      items: finalItems,
      paidDirectlyInStore: true,
      selfPurchasedByUid: identity.uid,
      actualAmountPaidGbp: roundGbp(input.actualAmountPaidGbp),
      receiptReference: input.receiptReference?.trim() || null,
      receiptUrl: input.receiptUrl?.trim() || null,
      chosenVariantsSummary: input.chosenVariantsSummary?.trim() || null,
      upgradeDeltaGbp: delta.upgradeDeltaGbp,
      allowanceCreditGbp: delta.allowanceCreditGbp,
      excludeFromTraderInvoice: true,
      onSiteConfirmed: input.confirmOnSiteImmediately === true,
      onSiteConfirmedAt: input.confirmOnSiteImmediately ? nowIso : null,
      onSiteConfirmedByUid: input.confirmOnSiteImmediately ? identity.uid : null,
      propertyPassportSynced,
      syncedComponentsCount,
      statusHistory: updatedHistory,
      updatedAt: nowIso,
    });

    if (jobRef && jobData) {
      const prevSelfIds: string[] = Array.isArray(jobData.bomSelfPurchasedOrderIds)
        ? jobData.bomSelfPurchasedOrderIds
        : [];
      const alreadyCounted = prevSelfIds.includes(cleanOrderId);
      const nextSelfTotal = alreadyCounted
        ? Number(jobData.bomSelfPurchasedTotal || 0)
        : roundGbp(Number(jobData.bomSelfPurchasedTotal || 0) + input.actualAmountPaidGbp);
      const nextUpgradeTotal = alreadyCounted
        ? Number(jobData.bomUpgradeDeltaTotal || 0)
        : roundGbp(Number(jobData.bomUpgradeDeltaTotal || 0) + delta.upgradeDeltaGbp);

      tx.update(jobRef, {
        bomSelfPurchasedOrderIds: Array.from(new Set([...prevSelfIds, cleanOrderId])),
        bomSelfPurchasedTotal: nextSelfTotal,
        bomUpgradeDeltaTotal: nextUpgradeTotal,
        bomSelfPurchasedByHomeowner: true,
        ...(jobData.bomOrderId === cleanOrderId ? { bomStatus: "self_purchased" } : {}),
        ...(input.confirmOnSiteImmediately ? { bomOnSiteConfirmed: true } : {}),
        updatedAt: nowIso,
      });
    }

    const counterpartyUid =
      identity.uid === orderData.homeownerId ? orderData.tradespersonId : orderData.homeownerId;
    if (counterpartyUid && counterpartyUid !== identity.uid) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: counterpartyUid,
        title: "Homeowner Self-Purchased Materials Logged",
        message: `Materials purchased directly at ${input.merchantName} (£${roundGbp(input.actualAmountPaidGbp).toFixed(2)}). Excluded from trader invoice to prevent double-billing.${input.confirmOnSiteImmediately ? " Confirmed on site." : ""}`,
        type: "status",
        link: linkedJobId ? `/job/${linkedJobId}` : "/trade-jobs",
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      success: true as const,
      orderId: cleanOrderId,
      status: "self_purchased" as const,
      merchantName: input.merchantName,
      actualAmountPaidGbp: roundGbp(input.actualAmountPaidGbp),
      upgradeDeltaGbp: delta.upgradeDeltaGbp,
      allowanceCreditGbp: delta.allowanceCreditGbp,
      excludeFromTraderInvoice: true,
      propertyPassportSynced,
      syncedComponentsCount,
      onSiteConfirmed: input.confirmOnSiteImmediately === true,
      updatedAt: nowIso,
    };
  });
}

/**
 * 5. Two-Step Handover: Confirm Materials Are Safely On Site
 * Alerts the assigned tradesperson that self-collected or delivered goods are at the property.
 */
export async function executeConfirmMaterialsOnSiteCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  payload: unknown;
}) {
  const { db, identity, orderId, payload } = params;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity?.uid) throw new ForbiddenError("Authentication required.");

  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) throw new BadRequestError("orderId is required.");

  const parsed = CONFIRM_ON_SITE_SCHEMA.safeParse(payload || {});
  if (!parsed.success) {
    throw new BadRequestError(
      parsed.error.issues.map((e) => `${e.path.join(".") || "field"}: ${e.message}`).join("; ")
    );
  }
  const input = parsed.data;
  if (input.photoUrl && !isSafeMediaUrl(input.photoUrl)) {
    throw new BadRequestError("Invalid photo URL. Only https:// URLs are allowed.");
  }

  const isAdmin = isAdminIdentity(identity);
  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  return db.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
    const orderData = orderSnap.data() || {};

    const isParticipant =
      identity.uid === orderData.homeownerId || identity.uid === orderData.tradespersonId;
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("Only order participants can confirm materials are on site.");
    }

    const st = String(orderData.status || "").trim().toLowerCase();
    if (!["collected", "delivered", "self_purchased"].includes(st)) {
      throw new ConflictError(
        `Materials must be collected, delivered, or self-purchased before confirming on-site arrival (current status: '${st}').`
      );
    }

    const linkedJobId = typeof orderData.jobId === "string" ? orderData.jobId.trim() : "";
    const jobRef = linkedJobId ? db.collection("jobs").doc(linkedJobId) : null;
    const jobSnap = jobRef ? await tx.get(jobRef) : null;

    const nowIso = new Date().toISOString();
    tx.update(orderRef, {
      onSiteConfirmed: true,
      onSiteConfirmedAt: nowIso,
      onSiteConfirmedByUid: identity.uid,
      ...(input.note ? { onSiteNote: input.note.trim() } : {}),
      ...(input.photoUrl ? { onSitePhotoUrl: input.photoUrl.trim() } : {}),
      updatedAt: nowIso,
    });

    if (jobRef && jobSnap && jobSnap.exists) {
      tx.update(jobRef, {
        bomOnSiteConfirmed: true,
        bomOnSiteConfirmedAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const counterpartyUid =
      identity.uid === orderData.homeownerId ? orderData.tradespersonId : orderData.homeownerId;
    if (counterpartyUid && counterpartyUid !== identity.uid) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: counterpartyUid,
        title: "Materials Confirmed On Site",
        message: `${orderData.phaseLabel || "Materials order"} (${orderData.pickupReferenceCode || cleanOrderId}) has been confirmed safely on site${input.note ? `: ${input.note.trim()}` : ""}. Good to start work!`,
        type: "status",
        link: linkedJobId ? `/job/${linkedJobId}` : "/trade-jobs",
        read: false,
        createdAt: nowIso,
      });
    }

    return {
      success: true as const,
      orderId: cleanOrderId,
      onSiteConfirmed: true,
      onSiteConfirmedAt: nowIso,
    };
  });
}
