/**
 * Admin Escrow Release Governance Guard (AF-202)
 *
 * Enforces financial_operator capability tier, AnyTrader manage_payouts scope,
 * non-suspended admin status, and dual-control approval for admin escrow releases
 * at or above DUAL_CONTROL_THRESHOLD_GBP (£500).
 */

import * as admin from "firebase-admin";
import { BadRequestError, ForbiddenError } from "./httpErrors.ts";
import {
  DUAL_CONTROL_THRESHOLD_GBP,
  assertAdminCapability,
  assertAdminScope,
  consumeDualControlApproval,
  type AdminActor,
} from "./adminGovernance.ts";

export interface AdminEscrowReleaseGuardInput {
  db: any;
  adminActor: AdminActor;
  isSuspended?: boolean;
  jobId: string;
  quoteId: string;
  milestoneId?: string;
  targetAmountGbp: number;
  approvalRequestId?: string;
}

export interface AdminEscrowReleaseGuardResult {
  authorized: true;
  dualControlUsed: boolean;
  approvalRequestId?: string;
  requestedByUid?: string;
  reviewedByUid?: string;
}

export function resolveMilestoneTargetAmountGbp(
  quoteData: Record<string, any> | null | undefined,
  milestoneId?: string
): number {
  if (!quoteData || typeof quoteData !== "object") return 0;
  const milestones = Array.isArray(quoteData.milestones) ? quoteData.milestones : [];
  if (milestoneId && milestones.length > 0) {
    const match = milestones.find((m: any) => String(m?.id || "") === String(milestoneId));
    if (match) {
      const amt = Number(match.amount ?? match.amountGbp ?? 0);
      if (Number.isFinite(amt) && amt >= 0) return amt;
    }
  }
  if (milestones.length === 1) {
    const amt = Number(milestones[0]?.amount ?? milestones[0]?.amountGbp ?? 0);
    if (Number.isFinite(amt) && amt >= 0) return amt;
  }
  const quoteAmount = Number(quoteData.amount ?? quoteData.totalAmount ?? quoteData.price ?? 0);
  return Number.isFinite(quoteAmount) && quoteAmount >= 0 ? quoteAmount : 0;
}

export async function assertAdminEscrowReleaseAuthorized(
  input: AdminEscrowReleaseGuardInput
): Promise<AdminEscrowReleaseGuardResult> {
  const {
    db,
    adminActor,
    isSuspended = false,
    jobId,
    quoteId,
    milestoneId,
    targetAmountGbp,
    approvalRequestId,
  } = input;

  if (isSuspended) {
    throw new ForbiddenError("Suspended administrator accounts cannot release escrow funds.");
  }

  assertAdminCapability(
    adminActor,
    "financial_operator",
    "releasing escrow funds as an administrator"
  );

  assertAdminScope(adminActor, {
    portal: "anytrader",
    permissions: ["manage_payouts"],
    actionLabel: "releasing escrow funds",
  });

  if (!Number.isFinite(targetAmountGbp) || targetAmountGbp < 0) {
    throw new BadRequestError("Unable to verify milestone release amount for admin governance check.");
  }

  let dualControlUsed = false;
  let approvalMeta: {
    approvalRequestId: string;
    requestedByUid: string;
    reviewedByUid: string;
    reason: string;
  } | null = null;

  if (targetAmountGbp >= DUAL_CONTROL_THRESHOLD_GBP) {
    if (!approvalRequestId || typeof approvalRequestId !== "string" || !approvalRequestId.trim()) {
      throw new ForbiddenError(
        `Admin escrow releases of £${DUAL_CONTROL_THRESHOLD_GBP} or more require a second-operator dual-control approval ('high_value_escrow_override').`
      );
    }

    // Pre-verify approval target binding when the approval record specifies jobId/quoteId/milestoneId
    const approvalSnap = await db
      .collection("admin_approval_requests")
      .doc(approvalRequestId.trim())
      .get();
    if (approvalSnap?.exists) {
      const approvalData = approvalSnap.data() || {};
      const payload = approvalData.payload || {};
      if (payload.jobId && String(payload.jobId) !== String(jobId)) {
        throw new ForbiddenError("Dual-control approval is bound to a different jobId.");
      }
      if (payload.quoteId && String(payload.quoteId) !== String(quoteId)) {
        throw new ForbiddenError("Dual-control approval is bound to a different quoteId.");
      }
      if (payload.milestoneId && milestoneId && String(payload.milestoneId) !== String(milestoneId)) {
        throw new ForbiddenError("Dual-control approval is bound to a different milestoneId.");
      }
      if (
        typeof approvalData.amountGbp === "number" &&
        Number.isFinite(approvalData.amountGbp) &&
        approvalData.amountGbp > 0 &&
        targetAmountGbp > approvalData.amountGbp + 0.01
      ) {
        throw new ForbiddenError(
          `Release amount (£${targetAmountGbp.toFixed(2)}) exceeds approved dual-control limit (£${approvalData.amountGbp.toFixed(2)}).`
        );
      }
    }

    approvalMeta = await consumeDualControlApproval(
      db,
      approvalRequestId.trim(),
      "high_value_escrow_override",
      adminActor
    );
    dualControlUsed = true;
  }

  // Record append-only audit trail for admin escrow override
  try {
    const auditCol = db?.collection?.("admin_audit_logs");
    if (auditCol && typeof auditCol.add === "function") {
      await auditCol.add({
        action: "admin_escrow_release",
        targetId: `${jobId}:${quoteId}${milestoneId ? `:${milestoneId}` : ""}`,
        targetType: "escrow_milestone",
        jobId,
        quoteId,
        milestoneId: milestoneId || null,
        amountGbp: targetAmountGbp,
        dualControlUsed,
        approvalRequestId: approvalMeta?.approvalRequestId || null,
        requestedByUid: approvalMeta?.requestedByUid || null,
        reviewedByUid: approvalMeta?.reviewedByUid || null,
        adminUid: adminActor.uid,
        adminEmail: adminActor.email || null,
        adminTier: adminActor.tier,
        timestamp:
          typeof admin?.firestore?.FieldValue?.serverTimestamp === "function"
            ? admin.firestore.FieldValue.serverTimestamp()
            : new Date().toISOString(),
      });
    }
  } catch (auditErr: any) {
    console.warn("[assertAdminEscrowReleaseAuthorized] Audit log write warning:", auditErr?.message);
  }

  return {
    authorized: true,
    dualControlUsed,
    ...(approvalMeta
      ? {
          approvalRequestId: approvalMeta.approvalRequestId,
          requestedByUid: approvalMeta.requestedByUid,
          reviewedByUid: approvalMeta.reviewedByUid,
        }
      : {}),
  };
}
