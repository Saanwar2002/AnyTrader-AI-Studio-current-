/**
 * Phase B11 — Server-Authoritative BOM Order Status Lifecycle Engine
 *
 * Provides `updateBomOrderStatusCommand` (PATCH /api/bom/orders/:orderId/status)
 * so real participants (assigned tradesperson, job homeowner, or admin) can
 * legitimately advance and persist BOM order fulfillment stages in Firestore
 * while synchronizing parent `jobs/{jobId}.bomStatus` atomically.
 */

import type { CanonicalIdentity } from "./identity.ts";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import {
  formatBomStatusLabel,
  getAllowedNextBomStatuses,
  isTerminalBomStatus,
  normalizeBomFulfillmentType,
  type BomFulfillmentType,
  type BomOrderStatus,
} from "../lib/bomMaterialsHelpers.ts";
import {
  getBomSettlementConfig,
  publishJustInTimeCourierJob,
  startInspectionWindowPatch,
} from "./bomSettlementEngine.ts";

function isAdminIdentity(identity: CanonicalIdentity): boolean {
  return (
    identity.accountType === "admin" ||
    (identity as any).isAdmin === true ||
    (identity as any).role === "admin"
  );
}

export interface UpdateBomOrderStatusInput {
  status?: string;
  note?: string;
}

export interface UpdateBomOrderStatusResult {
  success: true;
  orderId: string;
  previousStatus: string;
  status: BomOrderStatus;
  updatedAt: string;
  courierDispatchPublished?: boolean;
  linkedCourierJobId?: string;
  inspectionWindowEndsAt?: string;
}

export async function updateBomOrderStatusCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  input: UpdateBomOrderStatusInput;
}): Promise<UpdateBomOrderStatusResult> {
  const { db, identity, orderId, input } = params;
  const isAdmin = isAdminIdentity(identity);

  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) {
    throw new BadRequestError("orderId is required.");
  }

  const targetStatus = String(input?.status || "").trim().toLowerCase() as BomOrderStatus;
  if (!targetStatus) {
    throw new BadRequestError("Target status is required.");
  }

  const settlementConfig = await getBomSettlementConfig(db);
  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  const txResult = await db.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
    }
    const orderData = orderSnap.data() || {};

    const tradespersonId = orderData.tradespersonId || null;
    const homeownerId = orderData.homeownerId || null;
    const isParticipant =
      identity.uid === tradespersonId || identity.uid === homeownerId;

    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError(
        "Only participants of this materials order can update its fulfillment status."
      );
    }

    const currentStatus = String(orderData.status || "ordered").trim().toLowerCase();
    if (isTerminalBomStatus(currentStatus)) {
      throw new ConflictError(
        `This materials order is already ${currentStatus} and cannot be modified.`
      );
    }

    const fulfillmentType: BomFulfillmentType = normalizeBomFulfillmentType(
      orderData.fulfillmentType
    );
    const allowedNext = getAllowedNextBomStatuses(currentStatus, fulfillmentType);
    const allowMerchantPreparing =
      currentStatus === "ordered" && targetStatus === "merchant_preparing";

    if (!allowMerchantPreparing && !allowedNext.includes(targetStatus)) {
      throw new ConflictError(
        `Cannot transition ${fulfillmentType} order from '${currentStatus}' to '${targetStatus}'. Allowed: ${allowedNext.join(", ") || "none"}.`
      );
    }

    // Read linked job BEFORE writes (Firestore transaction invariant)
    const linkedJobId = typeof orderData.jobId === "string" ? orderData.jobId.trim() : "";
    const jobRef = linkedJobId ? db.collection("jobs").doc(linkedJobId) : null;
    const jobSnap = jobRef ? await tx.get(jobRef) : null;

    const nowIso = new Date().toISOString();
    const existingHistory = Array.isArray(orderData.statusHistory)
      ? orderData.statusHistory
      : [];
    const cleanNote =
      typeof input?.note === "string" && input.note.trim()
        ? input.note.trim().slice(0, 240)
        : undefined;

    const updatedHistory = [
      ...existingHistory,
      {
        from: currentStatus,
        to: targetStatus,
        actorUid: identity.uid,
        at: nowIso,
        ...(cleanNote ? { note: cleanNote } : {}),
      },
    ];

    const isReadyOrBeyond = [
      "ready_for_pickup",
      "out_for_delivery",
      "collected",
      "delivered",
      "self_purchased",
    ].includes(targetStatus);

    const inspectionPatch =
      targetStatus === "collected" || targetStatus === "delivered"
        ? startInspectionWindowPatch(
            new Date(nowIso),
            settlementConfig.inspectionWindowHours,
            orderData.bomOrderPaid === true
          )
        : {};

    tx.update(orderRef, {
      status: targetStatus,
      statusHistory: updatedHistory,
      lastStatusUpdatedBy: identity.uid,
      ...(isReadyOrBeyond ? { doNotTravelUntilReady: false } : {}),
      ...(targetStatus === "ready_for_pickup" ? { readyForPickupAt: nowIso } : {}),
      ...inspectionPatch,
      updatedAt: nowIso,
    });

    if (jobRef && jobSnap && jobSnap.exists && jobSnap.data()?.bomOrderId === cleanOrderId) {
      tx.update(jobRef, {
        bomStatus: targetStatus,
        updatedAt: nowIso,
      });
    }

    // Notify counterparty on meaningful status transitions
    const counterpartyUid =
      identity.uid === tradespersonId
        ? homeownerId
        : identity.uid === homeownerId
        ? tradespersonId
        : null;

    if (counterpartyUid && counterpartyUid !== identity.uid) {
      const notifRef = db.collection("notifications").doc();
      const readyHint =
        targetStatus === "ready_for_pickup"
          ? ` Packed & ready — safe to travel now${orderData.handoverPin ? ` (Collection PIN: ${orderData.handoverPin})` : ""}.`
          : "";
      tx.set(notifRef, {
        userId: counterpartyUid,
        title:
          targetStatus === "ready_for_pickup"
            ? "Materials Packed & Ready for Collection"
            : "Materials Order Update",
        message: `Materials order ${orderData.pickupReferenceCode || cleanOrderId} (${orderData.selectedMerchant || "Merchant"}) is now ${formatBomStatusLabel(targetStatus)}.${readyHint}`,
        type: "status",
        link: linkedJobId ? `/job/${linkedJobId}` : "/trade-jobs",
        read: false,
        createdAt: nowIso,
      });
    }

    const auditRef = db.collection("audit_logs").doc();
    tx.set(auditRef, {
      action: "bom_order_status_updated",
      actorUid: identity.uid,
      orderId: cleanOrderId,
      jobId: linkedJobId || null,
      previousStatus: currentStatus,
      newStatus: targetStatus,
      createdAt: nowIso,
    });

    return {
      success: true as const,
      orderId: cleanOrderId,
      previousStatus: currentStatus,
      status: targetStatus,
      updatedAt: nowIso,
      fulfillmentType,
      cleanNote,
      ...(inspectionPatch.inspectionWindowEndsAt
        ? { inspectionWindowEndsAt: String(inspectionPatch.inspectionWindowEndsAt) }
        : {}),
    };
  });

  // Phase 2: Just-in-Time Category 84 Courier Dispatch triggers ONLY when merchant confirms Packed & Ready
  let courierDispatchPublished: boolean | undefined;
  let linkedCourierJobId: string | undefined;
  if (
    txResult.status === "ready_for_pickup" &&
    txResult.fulfillmentType === "courier_dispatch"
  ) {
    try {
      const pub = await publishJustInTimeCourierJob({
        db,
        orderId: cleanOrderId,
        actorUid: identity.uid,
        bayReference: txResult.cleanNote,
      });
      courierDispatchPublished = pub.published;
      linkedCourierJobId = pub.courierJobId;
    } catch (courierErr) {
      console.warn(
        `[BOM Lifecycle] Just-in-Time courier publish warning for ${cleanOrderId}:`,
        courierErr
      );
    }
  }

  return {
    success: true as const,
    orderId: txResult.orderId,
    previousStatus: txResult.previousStatus,
    status: txResult.status,
    updatedAt: txResult.updatedAt,
    ...(typeof courierDispatchPublished === "boolean" ? { courierDispatchPublished } : {}),
    ...(linkedCourierJobId ? { linkedCourierJobId } : {}),
    ...(txResult.inspectionWindowEndsAt
      ? { inspectionWindowEndsAt: txResult.inspectionWindowEndsAt }
      : {}),
  };
}

export interface SyncBomOrderToPropertyPassportInput {
  propertyId?: string;
}

export interface SyncBomOrderToPropertyPassportResult {
  success: true;
  orderId: string;
  propertyId: string;
  syncedCount: number;
  alreadySynced: boolean;
  updatedAt: string;
}

/**
 * P5-01: Server-Authoritative BOM-to-Property-Passport Digital Twin Sync
 * Replaces direct client Firestore `updateDoc(doc(db, "properties", propertyId), ...)`
 * which fails with PERMISSION_DENIED for tradespeople under `firestore.rules`.
 *
 * Security invariants:
 * - Caller must be an authenticated participant of the BOM order/job, property owner, or admin.
 * - Cross-entity binding check prevents attaching an order to an unrelated property.
 * - Standalone unlinked orders may only be synced by the target property's owner or admin.
 * - Idempotent per `orderId` so repeated calls never duplicate `installedParts` or `maintenanceLog`.
 */
export async function syncBomOrderToPropertyPassportCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  orderId: string;
  input?: SyncBomOrderToPropertyPassportInput;
}): Promise<SyncBomOrderToPropertyPassportResult> {
  const { db, identity, orderId, input } = params;
  if (!db) {
    throw new BadRequestError("Database service is not initialized.");
  }
  if (!identity?.uid) {
    throw new ForbiddenError("Authentication required.");
  }

  const isAdmin = isAdminIdentity(identity);
  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) {
    throw new BadRequestError("orderId is required.");
  }

  const requestedPropertyId =
    typeof input?.propertyId === "string" ? input.propertyId.trim() : "";

  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  return db.runTransaction(async (tx: any) => {
    // 1. Read BOM order first (all reads before writes)
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) {
      throw new NotFoundError(`BOM order '${cleanOrderId}' not found.`);
    }
    const orderData = orderSnap.data() || {};

    const linkedJobId = typeof orderData.jobId === "string" ? orderData.jobId.trim() : "";
    const jobRef = linkedJobId ? db.collection("jobs").doc(linkedJobId) : null;
    const jobSnap = jobRef ? await tx.get(jobRef) : null;
    const jobData = jobSnap && jobSnap.exists ? (jobSnap.data() || {}) : null;

    const orderPropertyId =
      typeof orderData.propertyId === "string" ? orderData.propertyId.trim() : "";
    const jobPropertyId = String(
      jobData?.propertyId ||
        jobData?.linkedPropertyId ||
        jobData?.propertyPassportId ||
        jobData?.assetId ||
        ""
    ).trim();

    // Determine authoritative property binding & block cross-property spoofing
    const authoritativeBoundPropertyId = jobPropertyId || orderPropertyId;
    if (
      authoritativeBoundPropertyId &&
      requestedPropertyId &&
      requestedPropertyId !== authoritativeBoundPropertyId
    ) {
      throw new ForbiddenError(
        "Requested property does not match the Property Passport linked to this BOM order."
      );
    }

    const targetPropertyId = authoritativeBoundPropertyId || requestedPropertyId;
    if (!targetPropertyId) {
      throw new BadRequestError("propertyId is required to sync BOM materials to a Property Passport.");
    }

    const propRef = db.collection("properties").doc(targetPropertyId);
    const propSnap = await tx.get(propRef);
    if (!propSnap.exists) {
      throw new NotFoundError(`Property '${targetPropertyId}' not found.`);
    }
    const propData = propSnap.data() || {};

    // Participant & ownership authorization
    const tradespersonId = orderData.tradespersonId || null;
    const homeownerId = orderData.homeownerId || null;
    const orderedByUid = orderData.orderedByUid || null;
    const jobHomeownerId = jobData?.homeownerId || jobData?.userId || jobData?.ownerId || null;
    const jobTraderId =
      jobData?.acceptedTradespersonId ||
      jobData?.acceptedTraderId ||
      jobData?.assignedTraderId ||
      jobData?.assignedTradespersonId ||
      jobData?.tradespersonId ||
      jobData?.traderId ||
      null;
    const propOwnerIds = new Set(
      [propData.ownerId, propData.homeownerId, propData.userId, propData.landlordId].filter(
        (v): v is string => typeof v === "string" && v.trim().length > 0
      )
    );

    const isPropertyOwner = propOwnerIds.has(identity.uid);
    const isOrderParticipant =
      identity.uid === tradespersonId ||
      identity.uid === homeownerId ||
      identity.uid === orderedByUid ||
      identity.uid === jobHomeownerId ||
      identity.uid === jobTraderId;

    if (!isAdmin && !isOrderParticipant && !isPropertyOwner) {
      throw new ForbiddenError(
        "Only participants of this materials order or the property owner can sync installed parts to the Property Passport."
      );
    }

    // If the order/job was NOT already bound to this property, only the property owner or admin may bind it
    if (!isAdmin && !authoritativeBoundPropertyId && !isPropertyOwner) {
      throw new ForbiddenError(
        "Only the property owner can link an unattached BOM order to this Property Passport."
      );
    }

    // Prevent cancelled orders from polluting the Digital Twin
    if (String(orderData.status || "").trim().toLowerCase() === "cancelled") {
      throw new ConflictError("Cancelled materials orders cannot be synced to a Property Passport.");
    }

    const nowIso = new Date().toISOString();
    const todayDate = nowIso.split("T")[0];
    const existingRegistry =
      propData.componentRegistry && typeof propData.componentRegistry === "object"
        ? propData.componentRegistry
        : {};
    const existingParts = Array.isArray(existingRegistry.installedParts)
      ? existingRegistry.installedParts
      : [];
    const existingLog = Array.isArray(propData.maintenanceLog)
      ? propData.maintenanceLog
      : [];

    // Idempotency guard: never duplicate components or maintenance logs for the same orderId
    const alreadyInParts = existingParts.some((p: any) => p?.orderId === cleanOrderId);
    const alreadyInLog = existingLog.some((l: any) => l?.orderId === cleanOrderId);
    if (
      (orderData.propertyPassportSynced === true &&
        orderData.propertyId === targetPropertyId) ||
      alreadyInParts ||
      alreadyInLog
    ) {
      const existingSyncedCount = existingParts.filter(
        (p: any) => p?.orderId === cleanOrderId
      ).length;
      return {
        success: true as const,
        orderId: cleanOrderId,
        propertyId: targetPropertyId,
        syncedCount: existingSyncedCount || Number(orderData.syncedComponentsCount || 0),
        alreadySynced: true,
        updatedAt: String(orderData.syncedToPassportAt || orderData.updatedAt || nowIso),
      };
    }

    const authoritativeItems = Array.isArray(orderData.items) ? orderData.items : [];
    if (authoritativeItems.length === 0) {
      throw new BadRequestError("BOM order has no line items to sync.");
    }

    let updatedPaintCodes = String(existingRegistry.paintCodes || "");
    const newInstalledComponents = authoritativeItems.map((item: any, idx: number) => {
      const itemName = String(item?.name || "Trade Material").slice(0, 160);
      const itemCategory = String(item?.category || "Materials").slice(0, 80);
      if (
        itemCategory.toLowerCase().includes("decor") &&
        itemName.toLowerCase().includes("paint")
      ) {
        updatedPaintCodes = updatedPaintCodes ? `${updatedPaintCodes}, ${itemName}` : itemName;
      }
      const quantity = Math.max(1, Number(item?.quantity || 1));
      const unitCost = Number(item?.unitCost ?? item?.estimatedUnitPrice ?? 0);
      return {
        id: `comp_${Date.now()}_${idx}_${String(item?.id || idx)}`,
        name: itemName,
        category: itemCategory,
        sku: item?.sku ? String(item.sku).slice(0, 64) : null,
        installedDate: todayDate,
        supplier: String(item?.suggestedSupplier || orderData.selectedMerchant || "Trade Merchant").slice(0, 120),
        unitCost: Number.isFinite(unitCost) ? unitCost : 0,
        quantity,
        warrantyYears:
          itemCategory === "Plumbing & Heating" || itemCategory === "Electrical" ? 5 : 2,
        orderId: cleanOrderId,
      };
    });

    const orderCost = Number(
      orderData.subtotalCost ??
        authoritativeItems.reduce(
          (sum: number, i: any) =>
            sum + Number(i?.totalCost ?? Number(i?.quantity || 1) * Number(i?.unitCost || 0)),
          0
        )
    );

    const newLogEntry = {
      date: todayDate,
      title: `TradeOS AI BOM Materials Installed (${authoritativeItems.length} Parts)`,
      cost: Number.isFinite(orderCost) ? Math.round(orderCost * 100) / 100 : 0,
      orderId: cleanOrderId,
      items: authoritativeItems.map(
        (i: any) => `${Number(i?.quantity || 1)}x ${String(i?.name || "Material")} [${i?.sku || "N/A"}]`
      ),
    };

    tx.update(propRef, {
      componentRegistry: {
        ...existingRegistry,
        installedParts: [...existingParts, ...newInstalledComponents],
        paintCodes: updatedPaintCodes,
      },
      maintenanceLog: [newLogEntry, ...existingLog],
      lastMaterialsUpdate: nowIso,
      updatedAt: nowIso,
    });

    tx.update(orderRef, {
      propertyId: targetPropertyId,
      propertyPassportSynced: true,
      syncedComponentsCount: newInstalledComponents.length,
      syncedToPassportAt: nowIso,
      updatedAt: nowIso,
    });

    const auditRef = db.collection("audit_logs").doc();
    tx.set(auditRef, {
      action: "bom_order_synced_to_property_passport",
      actorUid: identity.uid,
      orderId: cleanOrderId,
      jobId: linkedJobId || null,
      propertyId: targetPropertyId,
      syncedCount: newInstalledComponents.length,
      createdAt: nowIso,
    });

    return {
      success: true as const,
      orderId: cleanOrderId,
      propertyId: targetPropertyId,
      syncedCount: newInstalledComponents.length,
      alreadySynced: false,
      updatedAt: nowIso,
    };
  });
}
