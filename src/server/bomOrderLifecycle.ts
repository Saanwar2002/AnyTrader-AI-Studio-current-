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
  type BomFulfillmentType,
  type BomOrderStatus,
} from "../lib/bomMaterialsHelpers.ts";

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

  const orderRef = db.collection("bom_orders").doc(cleanOrderId);

  return db.runTransaction(async (tx: any) => {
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

    const fulfillmentType: BomFulfillmentType =
      orderData.fulfillmentType === "courier_dispatch"
        ? "courier_dispatch"
        : "click_and_collect";
    const allowedNext = getAllowedNextBomStatuses(currentStatus, fulfillmentType);

    if (!allowedNext.includes(targetStatus)) {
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

    tx.update(orderRef, {
      status: targetStatus,
      statusHistory: updatedHistory,
      lastStatusUpdatedBy: identity.uid,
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
      tx.set(notifRef, {
        userId: counterpartyUid,
        title: "Materials Order Update",
        message: `Materials order ${orderData.pickupReferenceCode || cleanOrderId} (${orderData.selectedMerchant || "Merchant"}) is now ${formatBomStatusLabel(targetStatus)}.`,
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
    };
  });
}
