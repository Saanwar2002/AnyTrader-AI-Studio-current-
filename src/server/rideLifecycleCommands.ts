/**
 * AnyRoller Server-Authoritative Ride Lifecycle, Completion, Cancellation & Settlement Commands
 *
 * Covers Batch 8 (AT-RIDE-PAY-01, AT-RIDE-PAY-04, AT-RIDE-PAY-05, AT-RIDE-PAY-06, AT-RIDE-PAY-07):
 * - Eliminates cross-user & protected-field client Firestore writes during completion, cancellation, cash reporting, and abandonment.
 * - Enforces canonical `fareContractVersion: "v2_excl_tip"` (`finalFare` = base fare excl. tip, `tipAmount` separate, `totalFarePaid = finalFare + tipAmount`).
 * - Updates `driver_metrics/{driverId}` transactionally using net driver earnings (`(finalFare - platformFee) + tipAmount`) and resets daily counters safely on UTC day change.
 * - Provides transactional webhook fulfillment for Stripe Checkout `taxi_trip` and `fee_settlement`.
 */

import Stripe from "stripe";
import { createHash } from "node:crypto";
import admin from "firebase-admin";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from "./httpErrors.ts";
import { validateRideTransition, type RideStatus } from "./stateMachine.ts";
import {
  computeAuthoritativeRideFare,
  loadRidesFareConfig,
  penceToGbp,
  resolveEffectiveCommissionRate,
  roundToPence,
} from "./rideFareCalculator.ts";
import { capPaidWaitSecondsAuthoritative } from "./driverComplianceGuards.ts";
import { isUserAccountSuspended } from "../lib/rideAccountGuards.ts";
import {
  resolveMaxDailyDriverHours,
  resolveUnifiedWaitPolicy,
} from "../lib/anyrollerVehicleAndFare.ts";
import { sanitizeRedirectUrl } from "./paymentVerification.ts";
import { ownsStripeWebhookClaim } from "./stripeWebhookIdempotency.ts";
import {
  executeAutoCardRideChargeCommand,
  executeCreateTripPaymentCommand,
} from "./tripPaymentAuthorization.ts";

export interface CallerIdentity {
  uid: string;
  email?: string;
  isAdmin?: boolean;
  admin?: boolean;
}

export type CompleteRideAction =
  | "auto_card"
  | "qr_pending"
  | "qr_manual_close"
  | "cash_report"
  | "cash_finalize"
  | "abandonment"
  | "cash_confirm_passenger"
  | "force_complete_passenger";

export interface TransitionRideInput {
  db: any;
  caller: CallerIdentity;
  rideId: string;
  action:
    | "arrived"
    | "in_progress"
    | "stop_progress"
    | "early_completion_reason"
    | "update_eta"
    | "sync_wait"
    | "cancel_cash_confirm"
    | "dismiss_stacked_delay";
  paidWaitSeconds?: number;
  currentStopIndex?: number;
  earlyCompletionReason?: string;
  liveEtaSeconds?: number;
  stackedDriverDelay?: number;
}

export async function executeTransitionRideCommand(input: TransitionRideInput) {
  const { db, caller, rideId, action } = input;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Missing or invalid rideId");
  }

  const isAdmin = caller.isAdmin === true || caller.admin === true;
  const rideRef = db.collection("ride_requests").doc(rideId);
  const ridesConfig = await loadRidesFareConfig(db).catch(() => null);

  const parseTsMs = (ts: any): number => {
    if (!ts) return 0;
    if (typeof ts.toMillis === "function") return ts.toMillis();
    if (typeof ts._seconds === "number") return ts._seconds * 1000;
    if (typeof ts.seconds === "number") return ts.seconds * 1000;
    if (typeof ts === "number" && Number.isFinite(ts)) return ts;
    if (typeof ts === "string") {
      const p = Date.parse(ts);
      return Number.isFinite(p) ? p : 0;
    }
    return 0;
  };

  const result = await db.runTransaction(async (tx: any) => {
    const rideSnap = await tx.get(rideRef);
    const exists = typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists;
    if (!exists) throw new NotFoundError("Ride request not found");

    const ride = typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data;
    const assignedDriverId = ride.assignedDriverId || ride.driverId;
    const passengerId = ride.passengerId || ride.riderId || ride.userId;
    const isPassenger = Boolean(passengerId && passengerId === caller.uid);
    const isAssignedDriver = Boolean(assignedDriverId && assignedDriverId === caller.uid);

    if (action === "dismiss_stacked_delay") {
      if (!isAdmin && !isPassenger && !isAssignedDriver) {
        throw new ForbiddenError("Only the ride passenger or assigned driver can dismiss delay notice.");
      }
    } else if (!isAdmin && !isAssignedDriver) {
      throw new ForbiddenError("Only the assigned driver can update ride progress.");
    }

    const currentStatus = (ride.status || "accepted") as RideStatus;
    const nowMs = Date.now();
    const waitPolicy = resolveUnifiedWaitPolicy({
      freeWaitMinutes: ride.freeWaitMinutes ?? ridesConfig?.freeWaitMinutes,
      driverWaitTimeLimitMins: ride.driverWaitTimeLimitMins ?? ridesConfig?.driverWaitTimeLimitMins,
    });
    const patch: Record<string, any> = {
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    if (action === "arrived") {
      validateRideTransition(currentStatus, "arrived");
      patch.status = "arrived";
      patch.arrivedAt = ride.arrivedAt || admin.firestore.FieldValue.serverTimestamp();
      patch.isFinishingTrip = false;
      patch.stackedDriverDelay = admin.firestore.FieldValue.delete();
    } else if (action === "in_progress") {
      validateRideTransition(currentStatus, "in_progress");
      patch.status = "in_progress";
      patch.startedAt = ride.startedAt || admin.firestore.FieldValue.serverTimestamp();
      const arrivedMs = parseTsMs(ride.arrivedAt);
      const serverPickupWaitSeconds =
        arrivedMs > 0
          ? Math.max(0, Math.floor((nowMs - arrivedMs) / 1000) - waitPolicy.freeWaitSeconds)
          : 0;
      const clientRequestedWait =
        input.paidWaitSeconds !== undefined && Number.isFinite(Number(input.paidWaitSeconds))
          ? Math.max(0, Math.round(Number(input.paidWaitSeconds)))
          : Number(ride.paidWaitSeconds || 0);
      const candidateWait = Math.max(serverPickupWaitSeconds, clientRequestedWait);
      if (candidateWait > 0 || input.paidWaitSeconds !== undefined) {
        patch.paidWaitSeconds = capPaidWaitSecondsAuthoritative({
          requestedWaitSeconds: candidateWait,
          ride,
          freeWaitSeconds: waitPolicy.freeWaitSeconds,
          nowMs,
        });
      }
    } else if (action === "stop_progress") {
      if (input.currentStopIndex === undefined || !Number.isInteger(Number(input.currentStopIndex)) || Number(input.currentStopIndex) < 0) {
        throw new BadRequestError("Invalid currentStopIndex");
      }
      patch.currentStopIndex = Number(input.currentStopIndex);
    } else if (action === "early_completion_reason") {
      const cleanReason = String(input.earlyCompletionReason || "").trim().slice(0, 200);
      if (!cleanReason) throw new BadRequestError("earlyCompletionReason is required");
      patch.earlyCompletionReason = cleanReason;
    } else if (action === "update_eta") {
      if (!["accepted", "arrived", "in_progress"].includes(currentStatus)) {
        throw new ConflictError("ETA can only be updated on active rides.");
      }
      let hasField = false;
      if (input.liveEtaSeconds !== undefined && Number.isFinite(Number(input.liveEtaSeconds))) {
        const clampedSec = Math.max(0, Math.min(14400, Math.round(Number(input.liveEtaSeconds))));
        patch.liveEtaSeconds = clampedSec;
        patch.durationMinutes = Math.max(1, Math.ceil(clampedSec / 60));
        hasField = true;
      }
      if (input.stackedDriverDelay !== undefined && Number.isFinite(Number(input.stackedDriverDelay))) {
        patch.stackedDriverDelay = Math.max(0, Math.min(60, Math.round(Number(input.stackedDriverDelay))));
        hasField = true;
      }
      if (!hasField) {
        throw new BadRequestError("liveEtaSeconds or stackedDriverDelay is required for update_eta.");
      }
    } else if (action === "dismiss_stacked_delay") {
      patch.stackedDriverDelay = admin.firestore.FieldValue.delete();
    } else if (action === "sync_wait") {
      if (!["arrived", "in_progress"].includes(currentStatus)) {
        throw new ConflictError("Wait time can only be synced while arrived or in progress.");
      }
      if (input.paidWaitSeconds === undefined || !Number.isFinite(Number(input.paidWaitSeconds))) {
        throw new BadRequestError("Valid paidWaitSeconds is required for sync_wait.");
      }
      patch.paidWaitSeconds = capPaidWaitSecondsAuthoritative({
        requestedWaitSeconds: Number(input.paidWaitSeconds),
        ride,
        freeWaitSeconds: waitPolicy.freeWaitSeconds,
        nowMs,
      });
    } else if (action === "cancel_cash_confirm") {
      if (currentStatus !== "awaiting_cash_confirm") {
        throw new ConflictError("Ride is not awaiting cash confirmation.");
      }
      patch.status = "in_progress";
      patch.reportedCashCollected = admin.firestore.FieldValue.delete();
      patch.reportedCashDiscrepancy = admin.firestore.FieldValue.delete();
    } else {
      throw new BadRequestError(`Unsupported ride transition action '${action}'`);
    }

    tx.update(rideRef, patch);
    return {
      success: true,
      rideId,
      action,
      status: patch.status || currentStatus,
      ...(patch.paidWaitSeconds !== undefined ? { paidWaitSeconds: patch.paidWaitSeconds } : {}),
      ...(passengerId ? { passengerId } : {}),
    };
  });

  return result;
}

/**
 * Helper to release/promote driver & passenger live_tracking docs atomically when a ride ends.
 * - If the ended ride was active and the driver has a stacked queuedRideId, promotes the queued
 *   ride to activeRideId and stamps driverId onto live_tracking/{queuedPassengerId}.
 * - If the ended ride was the queued ride itself, clears only queuedRideId/queuedPassengerId.
 * - Always clears driverId/activeRideId from live_tracking/{endedPassengerId} so former driver
 *   immediately loses read access to the passenger's live GPS.
 */
function releaseOrPromoteTrackingInTx(params: {
  tx: any;
  db: any;
  rideId: string;
  assignedDriverId?: string | null;
  passengerId?: string | null;
  driverTrackingData?: Record<string, any> | null;
  driverUserData?: Record<string, any> | null;
  queuedRideData?: Record<string, any> | null;
  driverStatusRef?: any;
  forceOfflineDriver?: boolean;
}) {
  const {
    tx,
    db,
    rideId,
    assignedDriverId,
    passengerId,
    driverTrackingData,
    driverUserData,
    queuedRideData,
    driverStatusRef,
    forceOfflineDriver = false,
  } = params;

  const restoredStackingEnabled =
    driverUserData && driverUserData.isStackingEnabled !== undefined
      ? driverUserData.isStackingEnabled !== false
      : true;

  if (rideId && typeof rideId === "string" && rideId.trim()) {
    tx.set(
      db.collection("live_tracking").doc(`passenger_${rideId.trim()}`),
      {
        driverId: admin.firestore.FieldValue.delete(),
        activeRideId: admin.firestore.FieldValue.delete(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  if (passengerId && typeof passengerId === "string" && passengerId.trim()) {
    tx.set(
      db.collection("live_tracking").doc(passengerId.trim()),
      {
        driverId: admin.firestore.FieldValue.delete(),
        activeRideId: admin.firestore.FieldValue.delete(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  if (!assignedDriverId || typeof assignedDriverId !== "string" || !assignedDriverId.trim()) {
    return { promotedRideId: null as string | null, promotedPassengerId: null as string | null };
  }

  const driverUid = assignedDriverId.trim();
  const liveTrackingRef = db.collection("live_tracking").doc(driverUid);

  if (forceOfflineDriver) {
    tx.set(
      liveTrackingRef,
      {
        driverId: driverUid,
        isOnline: false,
        status: "offline",
        activeRideId: admin.firestore.FieldValue.delete(),
        passengerId: admin.firestore.FieldValue.delete(),
        riderId: admin.firestore.FieldValue.delete(),
        queuedRideId: admin.firestore.FieldValue.delete(),
        queuedPassengerId: admin.firestore.FieldValue.delete(),
        dropoffLat: null,
        dropoffLng: null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    if (driverStatusRef) {
      tx.set(
        driverStatusRef,
        {
          isOnline: false,
          isBusy: false,
          status: "offline",
          currentRideId: admin.firestore.FieldValue.delete(),
          pendingRideId: admin.firestore.FieldValue.delete(),
          queuedRideId: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    return { promotedRideId: null as string | null, promotedPassengerId: null as string | null };
  }

  const tracking = driverTrackingData || {};
  const isCancellingQueuedOnly =
    typeof tracking.queuedRideId === "string" &&
    tracking.queuedRideId === rideId &&
    typeof tracking.activeRideId === "string" &&
    tracking.activeRideId.length > 0 &&
    tracking.activeRideId !== rideId;

  if (isCancellingQueuedOnly) {
    tx.set(
      liveTrackingRef,
      {
        queuedRideId: admin.firestore.FieldValue.delete(),
        queuedPassengerId: admin.firestore.FieldValue.delete(),
        isStackingEnabled: restoredStackingEnabled,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    if (driverStatusRef) {
      tx.set(
        driverStatusRef,
        {
          queuedRideId: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    return { promotedRideId: null as string | null, promotedPassengerId: null as string | null };
  }

  const nextRideId =
    typeof tracking.queuedRideId === "string" &&
    tracking.queuedRideId.trim() &&
    tracking.queuedRideId !== rideId
      ? tracking.queuedRideId.trim()
      : null;
  const nextPassengerId =
    typeof tracking.queuedPassengerId === "string" && tracking.queuedPassengerId.trim()
      ? tracking.queuedPassengerId.trim()
      : null;

  if (nextRideId) {
    const nextDropoffLat =
      queuedRideData && Number.isFinite(Number(queuedRideData.dropoffLat))
        ? Number(queuedRideData.dropoffLat)
        : null;
    const nextDropoffLng =
      queuedRideData && Number.isFinite(Number(queuedRideData.dropoffLng))
        ? Number(queuedRideData.dropoffLng)
        : null;

    tx.set(
      liveTrackingRef,
      {
        driverId: driverUid,
        status: "on_ride",
        activeRideId: nextRideId,
        passengerId: nextPassengerId,
        riderId: nextPassengerId,
        isStackingEnabled: restoredStackingEnabled,
        dropoffLat: nextDropoffLat,
        dropoffLng: nextDropoffLng,
        queuedRideId: admin.firestore.FieldValue.delete(),
        queuedPassengerId: admin.firestore.FieldValue.delete(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    if (queuedRideData) {
      tx.update(db.collection("ride_requests").doc(nextRideId), {
        isFinishingTrip: false,
        promotedAt: admin.firestore.FieldValue.serverTimestamp(),
        stackedDriverDelay: admin.firestore.FieldValue.delete(),
        stackedActiveDropoffLat: admin.firestore.FieldValue.delete(),
        stackedActiveDropoffLng: admin.firestore.FieldValue.delete(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    if (nextPassengerId) {
      tx.set(
        db.collection("live_tracking").doc(`passenger_${nextRideId}`),
        {
          rideId: nextRideId,
          passengerId: nextPassengerId,
          driverId: driverUid,
          activeRideId: nextRideId,
          isPassenger: true,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      tx.set(
        db.collection("live_tracking").doc(nextPassengerId),
        {
          passengerId: nextPassengerId,
          driverId: driverUid,
          activeRideId: nextRideId,
          isPassenger: true,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    if (driverStatusRef) {
      tx.set(
        driverStatusRef,
        {
          isBusy: true,
          status: "busy",
          currentRideId: nextRideId,
          queuedRideId: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    return { promotedRideId: nextRideId, promotedPassengerId: nextPassengerId };
  } else {
    tx.set(
      liveTrackingRef,
      {
        driverId: driverUid,
        status: "available",
        isStackingEnabled: restoredStackingEnabled,
        activeRideId: admin.firestore.FieldValue.delete(),
        passengerId: admin.firestore.FieldValue.delete(),
        riderId: admin.firestore.FieldValue.delete(),
        queuedRideId: admin.firestore.FieldValue.delete(),
        queuedPassengerId: admin.firestore.FieldValue.delete(),
        dropoffLat: null,
        dropoffLng: null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    if (driverStatusRef) {
      tx.set(
        driverStatusRef,
        {
          isBusy: false,
          currentRideId: admin.firestore.FieldValue.delete(),
          queuedRideId: admin.firestore.FieldValue.delete(),
          status: "online",
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    return { promotedRideId: null as string | null, promotedPassengerId: null as string | null };
  }
}

export interface CompleteRideInput {
  db: any;
  caller: CallerIdentity;
  rideId: string;
  action: CompleteRideAction;
  paidWaitSeconds?: number;
  cashCollected?: number | string | null;
  forceComplete?: boolean;
  forceCompleteReason?: string | null;
  earlyCompletionReason?: string | null;
  paymentUrl?: string | null;
  checkoutSessionId?: string | null;
  abandonmentFee?: number;
  stripeClient?: Stripe | null;
  appUrl?: string;
}

export async function executeCompleteRideCommand(input: CompleteRideInput): Promise<any> {
  const { db, caller, rideId, action } = input;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Missing or invalid rideId");
  }

  // Real off-session Stripe Connect Destination Charge for auto_card when Stripe is wired
  if (action === "auto_card" && input.stripeClient) {
    // Offline auto-retry idempotency guard: if the ride was already completed & paid
    // (e.g. client dropped signal right after Stripe capture), return 200 OK instead of 409.
    const preSnap = await db.collection("ride_requests").doc(rideId).get();
    if (preSnap.exists) {
      const preRide = preSnap.data() || {};
      const preDriverId = preRide.assignedDriverId || preRide.driverId || null;
      const isDriver = Boolean(preDriverId && preDriverId === caller.uid);
      const isAdmin = caller.isAdmin === true;
      if (
        (isDriver || isAdmin) &&
        preRide.status === "completed" &&
        (preRide.paymentStatus === "paid" || preRide.paid === true || preRide.isPaid === true)
      ) {
        const preFinalFare = Number(preRide.finalFare ?? preRide.fareEstimate ?? 0);
        const preTip = Number(preRide.tipAmount ?? 0);
        return {
          success: true,
          idempotent: true,
          rideId,
          status: "completed",
          paymentMethod: preRide.paymentMethod || "stripe_auto",
          paymentStatus: "paid",
          payoutTransferred: preRide.payoutTransferred !== false,
          paymentIntentId: preRide.paymentIntentId || preRide.stripePaymentIntentId || null,
          finalFare: preFinalFare,
          tipAmount: preTip,
          totalFarePaid: Number(preRide.totalFarePaid ?? preFinalFare + preTip),
          driverEarnings: Number(preRide.driverEarnings ?? 0),
          platformFee: Number(preRide.platformFee ?? 0),
          cashFeesRecoveredGbp: Number(preRide.cashFeesRecoveredGbp ?? 0),
          passengerId: preRide.passengerId || preRide.userId || null,
          assignedDriverId: preDriverId,
        };
      }
    }

    const chargeResult = await executeAutoCardRideChargeCommand({
      db,
      caller,
      rideId,
      stripeClient: input.stripeClient,
      paidWaitSeconds: input.paidWaitSeconds,
    });

    if (chargeResult.charged && chargeResult.paymentIntentId) {
      const piId = chargeResult.paymentIntentId;
      await fulfillTaxiTripCheckout({
        db,
        event: { id: `direct_pi_${piId}` },
        session: {
          id: piId,
          currency: "gbp",
          amount_total: chargeResult.amountPence || chargeResult.fareBreakdown.totalCollectedPence,
          payment_intent: piId,
          metadata: chargeResult.metadata || {},
        },
        intent: {
          intentId: chargeResult.metadata?.intentId || piId,
          amount: chargeResult.fareBreakdown.totalCollectedPence,
          metadata: chargeResult.metadata || {},
        },
        paymentMethodOverride: "stripe_auto",
      });

      return {
        success: true,
        rideId,
        status: "completed",
        paymentMethod: "stripe_auto",
        paymentStatus: "paid",
        payoutTransferred: true,
        paymentIntentId: piId,
        finalFare: chargeResult.fareBreakdown.baseFareGbp,
        tipAmount: chargeResult.fareBreakdown.tipGbp,
        totalFarePaid: chargeResult.fareBreakdown.totalCollectedGbp,
        driverEarnings: chargeResult.fareBreakdown.driverEarningsGbp,
        platformFee: chargeResult.fareBreakdown.platformFeeGbp,
        cashFeesRecoveredGbp: penceToGbp(chargeResult.feeAllocation.recoveredCashFeesPence),
        passengerId: chargeResult.passengerId,
        assignedDriverId: chargeResult.driverId,
      };
    }

    // Zero-money-loss fallback: saved card missing/declined/requires 3DS -> generate live QR Checkout link
    const qrCheckout = await executeCreateTripPaymentCommand({
      db,
      caller,
      body: {
        rideId,
        paidWaitSeconds: input.paidWaitSeconds,
      },
      stripeClient: input.stripeClient,
      appUrl: input.appUrl,
    });

    const pendingRes = await executeCompleteRideCommand({
      ...input,
      action: "qr_pending",
      stripeClient: null,
      paymentUrl: qrCheckout.url,
      checkoutSessionId: qrCheckout.sessionId || null,
    });

    return {
      ...pendingRes,
      fallbackToQr: true,
      fallbackReason: chargeResult.reason || "card_charge_failed",
      fallbackMessage:
        chargeResult.message ||
        "Passenger card requires confirmation. Show the QR code or ask passenger to tap Pay in app.",
      paymentUrl: qrCheckout.url,
      sessionId: qrCheckout.sessionId,
      intentId: qrCheckout.intentId,
    };
  }

  // Live Stripe verification for qr_manual_close: never close an unpaid QR ride as completed
  if (action === "qr_manual_close" && input.stripeClient) {
    const verifyRes = await verifyAndSyncTripCheckoutPayment({
      db,
      caller,
      rideId,
      stripeClient: input.stripeClient,
    });
    if (!verifyRes.paid) {
      throw new ConflictError(
        "Stripe has not confirmed payment for this QR link yet. Ask the passenger to finish checkout or tap Skip / Cash Received if paid in cash."
      );
    }
    return {
      success: true,
      rideId,
      status: "completed",
      paymentMethod: "stripe_qr",
      paymentStatus: "paid",
      verifiedByStripe: true,
      finalFare: verifyRes.finalFare,
      tipAmount: verifyRes.tipAmount,
      totalFarePaid: verifyRes.totalFarePaid,
      driverEarnings: verifyRes.driverEarnings,
      platformFee: verifyRes.platformFee,
      ...(verifyRes.passengerId ? { passengerId: verifyRes.passengerId } : {}),
      ...(verifyRes.assignedDriverId ? { assignedDriverId: verifyRes.assignedDriverId } : {}),
    };
  }

  const isAdmin = caller.isAdmin === true || caller.admin === true;
  const rideRef = db.collection("ride_requests").doc(rideId);
  const ridesConfig = await loadRidesFareConfig(db);

  return db.runTransaction(async (tx: any) => {
    const rideSnap = await tx.get(rideRef);
    const exists = typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists;
    if (!exists) throw new NotFoundError("Ride request not found");

    const ride = typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data;
    const assignedDriverId = ride.assignedDriverId || ride.driverId;
    const passengerId = ride.passengerId || ride.riderId || ride.userId;

    if (ride.driverId && ride.assignedDriverId && ride.driverId !== ride.assignedDriverId) {
      throw new BadRequestError("Conflicting driver identities on ride record");
    }

    const isPassengerAction = action === "cash_confirm_passenger" || action === "force_complete_passenger";
    if (isPassengerAction) {
      if (!isAdmin && (!passengerId || passengerId !== caller.uid)) {
        throw new ForbiddenError("Only the ride passenger can confirm cash balance.");
      }
    } else {
      if (!isAdmin && (!assignedDriverId || assignedDriverId !== caller.uid)) {
        throw new ForbiddenError("Only the assigned driver can complete this ride.");
      }
    }

    if (ride.status === "cancelled") {
      throw new ConflictError("Cannot complete a cancelled ride.");
    }

    // All reads must occur before any writes in Firestore transactions
    const driverRef = assignedDriverId ? db.collection("users").doc(assignedDriverId) : null;
    const driverMetricsRef = assignedDriverId ? db.collection("driver_metrics").doc(assignedDriverId) : null;
    const driverStatusRef = assignedDriverId ? db.collection("driver_status").doc(assignedDriverId) : null;
    const driverTrackingRef = assignedDriverId ? db.collection("live_tracking").doc(assignedDriverId) : null;
    const passengerRef =
      passengerId && typeof passengerId === "string" && passengerId.trim()
        ? db.collection("users").doc(passengerId)
        : null;

    const [driverSnap, metricsSnap, passengerSnap, driverTrackingSnap] = await Promise.all([
      driverRef ? tx.get(driverRef) : Promise.resolve(null),
      driverMetricsRef ? tx.get(driverMetricsRef) : Promise.resolve(null),
      passengerRef ? tx.get(passengerRef) : Promise.resolve(null),
      driverTrackingRef ? tx.get(driverTrackingRef) : Promise.resolve(null),
    ]);

    const driverData =
      driverSnap && (typeof driverSnap.exists === "function" ? driverSnap.exists() : driverSnap.exists)
        ? (typeof driverSnap.data === "function" ? driverSnap.data() : driverSnap.data)
        : null;
    const metricsData =
      metricsSnap && (typeof metricsSnap.exists === "function" ? metricsSnap.exists() : metricsSnap.exists)
        ? (typeof metricsSnap.data === "function" ? metricsSnap.data() : metricsSnap.data)
        : null;
    const driverTrackingData =
      driverTrackingSnap && (typeof driverTrackingSnap.exists === "function" ? driverTrackingSnap.exists() : driverTrackingSnap.exists)
        ? (typeof driverTrackingSnap.data === "function" ? driverTrackingSnap.data() : driverTrackingSnap.data)
        : null;
    const passengerExists = Boolean(
      passengerSnap && (typeof passengerSnap.exists === "function" ? passengerSnap.exists() : passengerSnap.exists)
    );

    // Pre-read queued stacked ride BEFORE any writes so promotion restores its dropoffLat/Lng cleanly
    let queuedRideData: Record<string, any> | null = null;
    const queuedRideIdForRead =
      typeof driverTrackingData?.queuedRideId === "string" &&
      driverTrackingData.queuedRideId.trim() &&
      driverTrackingData.queuedRideId !== rideId
        ? driverTrackingData.queuedRideId.trim()
        : null;
    if (queuedRideIdForRead) {
      try {
        const qSnap = await tx.get(db.collection("ride_requests").doc(queuedRideIdForRead));
        const qExists = qSnap && (typeof qSnap.exists === "function" ? qSnap.exists() : qSnap.exists);
        if (qExists) {
          queuedRideData = (typeof qSnap.data === "function" ? qSnap.data() : qSnap.data) || null;
        }
      } catch {
        // Non-fatal in minimal test mocks
      }
    }

    const completeWaitPolicy = resolveUnifiedWaitPolicy({
      freeWaitMinutes: ride.freeWaitMinutes ?? ridesConfig.freeWaitMinutes,
      driverWaitTimeLimitMins: ride.driverWaitTimeLimitMins ?? ridesConfig.driverWaitTimeLimitMins,
    });
    const rawEffectivePaidWaitSeconds =
      input.paidWaitSeconds !== undefined && Number.isFinite(Number(input.paidWaitSeconds))
        ? Math.max(Number(ride.paidWaitSeconds || 0), Math.round(Number(input.paidWaitSeconds)))
        : Number(ride.paidWaitSeconds || 0);
    const effectivePaidWaitSeconds = capPaidWaitSecondsAuthoritative({
      requestedWaitSeconds: rawEffectivePaidWaitSeconds,
      ride,
      freeWaitSeconds: completeWaitPolicy.freeWaitSeconds,
    });

    const isAbandonment = action === "abandonment" || ride.status === "rider_abandoned";
    const fareBreakdown = computeAuthoritativeRideFare({
      rideData: ride,
      driverData,
      ridesConfig,
      paidWaitSecondsOverride: effectivePaidWaitSeconds,
      isAbandonment,
    });

    if (fareBreakdown.baseFarePence <= 0) {
      throw new BadRequestError("Authoritative trip fare could not be determined for completion.");
    }

    const currentStatus = (ride.status || "in_progress") as RideStatus;

    // QR payment pending state (returns breakdown + awaits webhook completion)
    if (action === "qr_pending") {
      validateRideTransition(currentStatus, "awaiting_payment");
      const qrPatch: Record<string, any> = {
        status: "awaiting_payment",
        paymentMethod: "stripe_qr",
        finalFare: fareBreakdown.baseFareGbp,
        tipAmount: fareBreakdown.tipGbp,
        totalFarePaid: fareBreakdown.totalCollectedGbp,
        fareContractVersion: "v2_excl_tip",
        paidWaitSeconds: fareBreakdown.paidWaitSeconds,
        platformFee: fareBreakdown.platformFeeGbp,
        calculatedPlatformFee: fareBreakdown.platformFeeGbp,
        driverEarnings: fareBreakdown.driverEarningsGbp,
        calculatedDriverEarnings: fareBreakdown.driverEarningsGbp,
        appliedCommissionRate: fareBreakdown.commissionRate,
        appliedDriverTier: fareBreakdown.driverTier,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (input.paymentUrl && typeof input.paymentUrl === "string") {
        qrPatch.paymentUrl = input.paymentUrl;
      }
      if (input.checkoutSessionId && typeof input.checkoutSessionId === "string") {
        qrPatch.latestCheckoutSessionId = input.checkoutSessionId;
      }
      if (input.earlyCompletionReason) {
        qrPatch.earlyCompletionReason = String(input.earlyCompletionReason).trim().slice(0, 200);
      }
      tx.update(rideRef, qrPatch);
      return {
        success: true,
        rideId,
        status: "awaiting_payment",
        finalFare: fareBreakdown.baseFareGbp,
        tipAmount: fareBreakdown.tipGbp,
        totalFarePaid: fareBreakdown.totalCollectedGbp,
        driverEarnings: fareBreakdown.driverEarningsGbp,
        platformFee: fareBreakdown.platformFeeGbp,
        ...(passengerId ? { passengerId } : {}),
      };
    }

    // Abandonment flow: transition ride to rider_abandoned, apply strike & pendingCharges on passenger, and wait for QR settlement or manual closure
    if (action === "abandonment") {
      if (ride.status === "completed") {
        return {
          success: true,
          rideId,
          status: "completed",
          finalFare: fareBreakdown.baseFareGbp,
          tipAmount: fareBreakdown.tipGbp,
          totalFarePaid: fareBreakdown.totalCollectedGbp,
          driverEarnings: fareBreakdown.driverEarningsGbp,
          platformFee: fareBreakdown.platformFeeGbp,
          idempotent: true,
        };
      }
      validateRideTransition(currentStatus, "rider_abandoned");
      const alreadyAppliedAbandonment = ride.abandonmentApplied === true;
      const abandonPatch: Record<string, any> = {
        status: "rider_abandoned",
        paymentMethod: "stripe_qr",
        finalFare: fareBreakdown.baseFareGbp,
        tipAmount: fareBreakdown.tipGbp,
        totalFarePaid: fareBreakdown.totalCollectedGbp,
        fareContractVersion: "v2_excl_tip",
        paidWaitSeconds: fareBreakdown.paidWaitSeconds,
        abandonmentFee: fareBreakdown.abandonmentFeeGbp || ridesConfig.abandonmentFeeGbp,
        platformFee: fareBreakdown.platformFeeGbp,
        calculatedPlatformFee: fareBreakdown.platformFeeGbp,
        driverEarnings: fareBreakdown.driverEarningsGbp,
        calculatedDriverEarnings: fareBreakdown.driverEarningsGbp,
        appliedCommissionRate: fareBreakdown.commissionRate,
        appliedDriverTier: fareBreakdown.driverTier,
        abandonmentApplied: true,
        completedAt: ride.completedAt || admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (input.paymentUrl && typeof input.paymentUrl === "string") {
        abandonPatch.paymentUrl = input.paymentUrl;
      }
      tx.update(rideRef, abandonPatch);

      if (!alreadyAppliedAbandonment && passengerRef && passengerExists) {
        tx.update(passengerRef, {
          pendingCharges: admin.firestore.FieldValue.increment(fareBreakdown.totalCollectedGbp),
          pendingChargesReason: "Ride abandonment fee and partial fare",
          abandonmentStrikes: admin.firestore.FieldValue.increment(1),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }

      const promoted = releaseOrPromoteTrackingInTx({
        tx,
        db,
        rideId,
        assignedDriverId,
        passengerId,
        driverTrackingData,
        driverUserData: driverData,
        queuedRideData,
        driverStatusRef,
      });

      return {
        success: true,
        rideId,
        status: "rider_abandoned",
        finalFare: fareBreakdown.baseFareGbp,
        tipAmount: fareBreakdown.tipGbp,
        totalFarePaid: fareBreakdown.totalCollectedGbp,
        driverEarnings: fareBreakdown.driverEarningsGbp,
        platformFee: fareBreakdown.platformFeeGbp,
        ...(passengerId ? { passengerId } : {}),
        ...(promoted.promotedRideId ? { promotedRideId: promoted.promotedRideId } : {}),
        ...(promoted.promotedPassengerId ? { promotedPassengerId: promoted.promotedPassengerId } : {}),
      };
    }

    // Cash underpayment report -> awaiting_cash_confirm
    if (action === "cash_report") {
      const parsedCash =
        ride.reportedCashCollected !== undefined && ride.reportedCashCollected !== null
          ? Number(ride.reportedCashCollected)
          : input.cashCollected !== undefined && input.cashCollected !== null && String(input.cashCollected).trim() !== ""
            ? Number(input.cashCollected)
            : fareBreakdown.totalCollectedGbp;

      if (!Number.isFinite(parsedCash) || parsedCash < 0) {
        throw new BadRequestError("Invalid cashCollected amount");
      }

      const cashCollectedRounded = penceToGbp(roundToPence(parsedCash));
      const discrepancy = penceToGbp(
        Math.max(0, fareBreakdown.totalCollectedPence - roundToPence(cashCollectedRounded))
      );

      if (discrepancy > 0 && !input.forceComplete) {
        validateRideTransition(currentStatus, "awaiting_cash_confirm");
        tx.update(rideRef, {
          status: "awaiting_cash_confirm",
          finalFare: fareBreakdown.baseFareGbp,
          tipAmount: fareBreakdown.tipGbp,
          totalFarePaid: fareBreakdown.totalCollectedGbp,
          fareContractVersion: "v2_excl_tip",
          paidWaitSeconds: fareBreakdown.paidWaitSeconds,
          reportedCashCollected: cashCollectedRounded,
          reportedCashDiscrepancy: discrepancy,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        return {
          success: true,
          rideId,
          status: "awaiting_cash_confirm",
          awaitingCashConfirm: true,
          reportedCashCollected: cashCollectedRounded,
          reportedCashDiscrepancy: discrepancy,
          finalFare: fareBreakdown.baseFareGbp,
          tipAmount: fareBreakdown.tipGbp,
          totalFarePaid: fareBreakdown.totalCollectedGbp,
          driverEarnings: fareBreakdown.driverEarningsGbp,
          platformFee: fareBreakdown.platformFeeGbp,
          ...(passengerId ? { passengerId } : {}),
        };
      }
    }

    // Finalizing completion (auto_card, qr_manual_close, cash_finalize/cash_report full cash, cash_confirm_passenger, force_complete_passenger)
    if (ride.status === "completed" && ride.metricsCredited === true && ride.pendingChargesApplied === true) {
      return {
        success: true,
        rideId,
        status: "completed",
        idempotent: true,
        finalFare: Number(ride.finalFare ?? fareBreakdown.baseFareGbp),
        tipAmount: Number(ride.tipAmount ?? fareBreakdown.tipGbp),
        totalFarePaid: Number(ride.totalFarePaid ?? fareBreakdown.totalCollectedGbp),
        driverEarnings: Number(ride.driverEarnings ?? fareBreakdown.driverEarningsGbp),
        platformFee: Number(ride.platformFee ?? fareBreakdown.platformFeeGbp),
      };
    }

    // Validate state machine before completing
    if (ride.status !== "completed") {
      validateRideTransition(currentStatus, "completed");
    }

    const isCashCompletion =
      action === "cash_finalize" ||
      action === "cash_report" ||
      action === "cash_confirm_passenger" ||
      action === "force_complete_passenger";

    const paymentMethod = isCashCompletion
      ? "cash"
      : action === "auto_card"
        ? "stripe_auto"
        : ride.paymentMethod || "stripe_qr";

    let cashCollectedRounded = fareBreakdown.totalCollectedGbp;
    let discrepancy = 0;

    if (isCashCompletion) {
      const candidateCash =
        ride.reportedCashCollected !== undefined && ride.reportedCashCollected !== null
          ? Number(ride.reportedCashCollected)
          : input.cashCollected !== undefined && input.cashCollected !== null && String(input.cashCollected).trim() !== ""
            ? Number(input.cashCollected)
            : fareBreakdown.totalCollectedGbp;

      if (!Number.isFinite(candidateCash) || candidateCash < 0) {
        throw new BadRequestError("Invalid cashCollected amount");
      }
      cashCollectedRounded = penceToGbp(roundToPence(candidateCash));
      discrepancy = penceToGbp(
        Math.max(0, fareBreakdown.totalCollectedPence - roundToPence(cashCollectedRounded))
      );
    }

    const isUnpaidZeroCash = isCashCompletion && discrepancy > 0 && cashCollectedRounded <= 0;
    const cashPlatformFeeOwedGbp = isUnpaidZeroCash ? 0 : fareBreakdown.platformFeeGbp;
    const cashDriverEarningsCreditedGbp = isUnpaidZeroCash ? 0 : fareBreakdown.driverEarningsGbp;

    const today = new Date().toISOString().split("T")[0];
    const mileage =
      (Number(ride.distanceToPickupMiles) || 0) + (Number(ride.distanceMiles) || 0);

    const completionPatch: Record<string, any> = {
      status: "completed",
      paymentMethod,
      finalFare: fareBreakdown.baseFareGbp,
      tipAmount: fareBreakdown.tipGbp,
      totalFarePaid: fareBreakdown.totalCollectedGbp,
      fareContractVersion: "v2_excl_tip",
      paidWaitSeconds: fareBreakdown.paidWaitSeconds,
      platformFee: isCashCompletion ? cashPlatformFeeOwedGbp : fareBreakdown.platformFeeGbp,
      calculatedPlatformFee: fareBreakdown.platformFeeGbp,
      driverEarnings: isCashCompletion ? cashDriverEarningsCreditedGbp : fareBreakdown.driverEarningsGbp,
      calculatedDriverEarnings: fareBreakdown.driverEarningsGbp,
      appliedCommissionRate: fareBreakdown.commissionRate,
      appliedDriverTier: fareBreakdown.driverTier,
      completedAt: ride.completedAt || admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    if (input.earlyCompletionReason) {
      completionPatch.earlyCompletionReason = String(input.earlyCompletionReason).trim().slice(0, 200);
    }
    if (isCashCompletion) {
      completionPatch.paymentStatus = isUnpaidZeroCash ? "unpaid_logged" : "cash_settled";
      completionPatch.platformFeeOwed = cashPlatformFeeOwedGbp;
      completionPatch.reportedCashCollected = cashCollectedRounded;
      completionPatch.reportedCashDiscrepancy = discrepancy;
      completionPatch.forceCompleteReason =
        input.forceCompleteReason ? String(input.forceCompleteReason).trim().slice(0, 200) : (ride.forceCompleteReason || null);
      completionPatch.payoutTransferred = !isUnpaidZeroCash;
      completionPatch.payoutStatus = isUnpaidZeroCash ? "unpaid_balance_logged" : "cash_collected_direct";
    } else if (action === "auto_card") {
      // Only mark settled if already Stripe-verified; otherwise keep paymentStatus pending until Stripe capture/webhook
      if (!ride.paymentStatus) {
        completionPatch.paymentStatus = "pending";
      }
      if (ride.payoutTransferred === undefined) {
        completionPatch.payoutTransferred = false;
      }
    } else if (action === "qr_manual_close") {
      if (!ride.paymentStatus) {
        completionPatch.paymentStatus = "pending";
      }
      if (ride.payoutTransferred === undefined) {
        completionPatch.payoutTransferred = false;
      }
    }

    const shouldApplyPassengerCharges = ride.pendingChargesApplied !== true;
    const shouldCreditMetrics = ride.metricsCredited !== true;

    if (shouldApplyPassengerCharges) {
      completionPatch.pendingChargesApplied = true;
    }
    if (shouldCreditMetrics) {
      completionPatch.metricsCredited = true;
    }

    tx.update(rideRef, completionPatch);

    // Apply or clear passenger pendingCharges atomically
    if (shouldApplyPassengerCharges && passengerRef && passengerExists) {
      if (isCashCompletion && discrepancy > 0) {
        tx.update(passengerRef, {
          pendingCharges: admin.firestore.FieldValue.increment(discrepancy),
          pendingChargesReason:
            input.forceCompleteReason || "Unpaid cash trip balance",
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } else {
        tx.update(passengerRef, {
          pendingCharges: 0,
          cancellationCount: 0,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    }

    // Credit driver profile & driver_metrics atomically (using NET driverEarnings, never gross!)
    const earningsToCreditGbp = isCashCompletion
      ? cashDriverEarningsCreditedGbp
      : fareBreakdown.driverEarningsGbp;

    const shouldLockDriverAfterRide = Boolean(
      driverData && (isUserAccountSuspended(driverData) || driverData.pendingLockAfterActiveRide === true)
    );

    if (shouldCreditMetrics && assignedDriverId) {
      if (driverRef) {
        const driverProfilePatch: Record<string, any> = {
          totalEarnings: admin.firestore.FieldValue.increment(earningsToCreditGbp),
          jobsCompleted: admin.firestore.FieldValue.increment(1),
          totalBusinessMileage: admin.firestore.FieldValue.increment(mileage),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        if (isCashCompletion && cashPlatformFeeOwedGbp > 0) {
          driverProfilePatch.pendingPlatformFees = admin.firestore.FieldValue.increment(
            cashPlatformFeeOwedGbp
          );
        }
        if (driverData?.pendingLockAfterActiveRide === true) {
          driverProfilePatch.pendingLockAfterActiveRide = false;
        }
        tx.update(driverRef, driverProfilePatch);
      }

      if (driverMetricsRef) {
        const isSameDay = metricsData?.date === today;
        const baseDailyEarnings = isSameDay ? Number(metricsData?.dailyEarnings || 0) : 0;
        const baseJobsToday = isSameDay ? Number(metricsData?.jobsDoneToday ?? metricsData?.ridesToday ?? 0) : 0;
        tx.set(
          driverMetricsRef,
          {
            driverId: assignedDriverId,
            date: today,
            dailyEarnings: penceToGbp(roundToPence(baseDailyEarnings + earningsToCreditGbp)),
            jobsDoneToday: baseJobsToday + 1,
            ridesToday: baseJobsToday + 1,
            ...(!isSameDay ? { onlineSecondsToday: 0, lastHeartbeatAtMs: null } : {}),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
    } else if (driverRef && driverData?.pendingLockAfterActiveRide === true) {
      tx.update(driverRef, {
        pendingLockAfterActiveRide: false,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    const promoted = releaseOrPromoteTrackingInTx({
      tx,
      db,
      rideId,
      assignedDriverId,
      passengerId,
      driverTrackingData,
      driverUserData: driverData,
      queuedRideData,
      driverStatusRef,
      forceOfflineDriver: shouldLockDriverAfterRide,
    });

    return {
      success: true,
      rideId,
      status: "completed",
      paymentMethod,
      paymentStatus: completionPatch.paymentStatus || ride.paymentStatus || "pending",
      finalFare: fareBreakdown.baseFareGbp,
      tipAmount: fareBreakdown.tipGbp,
      totalFarePaid: fareBreakdown.totalCollectedGbp,
      driverEarnings: earningsToCreditGbp,
      platformFee: isCashCompletion ? cashPlatformFeeOwedGbp : fareBreakdown.platformFeeGbp,
      platformFeeOwed: isCashCompletion ? cashPlatformFeeOwedGbp : undefined,
      reportedCashCollected: isCashCompletion ? cashCollectedRounded : undefined,
      reportedCashDiscrepancy: isCashCompletion ? discrepancy : undefined,
      ...(passengerId ? { passengerId } : {}),
      ...(assignedDriverId ? { assignedDriverId } : {}),
      ...(promoted.promotedRideId ? { promotedRideId: promoted.promotedRideId } : {}),
      ...(promoted.promotedPassengerId ? { promotedPassengerId: promoted.promotedPassengerId } : {}),
    };
  });
}

export interface CancelRideInput {
  db: any;
  caller: CallerIdentity;
  rideId: string;
  cancelledBy?: "passenger" | "driver" | "admin";
  reason?: string;
}

export async function executeCancelRideCommand(input: CancelRideInput) {
  const { db, caller, rideId } = input;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Missing or invalid rideId");
  }

  const isAdmin = caller.isAdmin === true || caller.admin === true;
  const rideRef = db.collection("ride_requests").doc(rideId);
  const ridesConfig = await loadRidesFareConfig(db);

  return db.runTransaction(async (tx: any) => {
    const rideSnap = await tx.get(rideRef);
    const exists = typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists;
    if (!exists) throw new NotFoundError("Ride request not found");

    const ride = typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data;
    const passengerId = ride.passengerId || ride.riderId || ride.userId;
    const assignedDriverId = ride.assignedDriverId || ride.driverId;

    const isPassenger = Boolean(passengerId && passengerId === caller.uid);
    const isDriver = Boolean(assignedDriverId && assignedDriverId === caller.uid);
    if (!isPassenger && !isDriver && !isAdmin) {
      throw new ForbiddenError("Forbidden: You are not authorized to cancel this ride.");
    }

    if (ride.status === "cancelled") {
      return {
        success: true,
        rideId,
        status: "cancelled",
        cancellationFee: Number(ride.cancellationFee || 0),
        alreadyCancelled: true,
      };
    }

    if (ride.status === "completed") {
      throw new ConflictError("Cannot cancel a completed ride.");
    }

    validateRideTransition((ride.status || "pending") as RideStatus, "cancelled");

    const effectiveCancelledBy = input.cancelledBy || (isDriver ? "driver" : isAdmin ? "admin" : "passenger");
    const cleanReason = typeof input.reason === "string" ? input.reason.trim().slice(0, 120) : "";

    const passengerRef = passengerId ? db.collection("users").doc(passengerId) : null;
    const driverUserRef = assignedDriverId ? db.collection("users").doc(assignedDriverId) : null;
    const driverMetricsRef = assignedDriverId ? db.collection("driver_metrics").doc(assignedDriverId) : null;
    const driverStatusRef = assignedDriverId ? db.collection("driver_status").doc(assignedDriverId) : null;
    const driverTrackingRef = assignedDriverId ? db.collection("live_tracking").doc(assignedDriverId) : null;

    const [passengerSnap, driverUserSnap, metricsSnap, driverTrackingSnap] = await Promise.all([
      passengerRef ? tx.get(passengerRef) : Promise.resolve(null),
      driverUserRef ? tx.get(driverUserRef) : Promise.resolve(null),
      driverMetricsRef ? tx.get(driverMetricsRef) : Promise.resolve(null),
      driverTrackingRef ? tx.get(driverTrackingRef) : Promise.resolve(null),
    ]);

    const passengerExists = Boolean(
      passengerSnap && (typeof passengerSnap.exists === "function" ? passengerSnap.exists() : passengerSnap.exists)
    );
    const driverUserData =
      driverUserSnap && (typeof driverUserSnap.exists === "function" ? driverUserSnap.exists() : driverUserSnap.exists)
        ? (typeof driverUserSnap.data === "function" ? driverUserSnap.data() : driverUserSnap.data)
        : null;
    const metricsData =
      metricsSnap && (typeof metricsSnap.exists === "function" ? metricsSnap.exists() : metricsSnap.exists)
        ? (typeof metricsSnap.data === "function" ? metricsSnap.data() : metricsSnap.data)
        : null;
    const driverTrackingData =
      driverTrackingSnap && (typeof driverTrackingSnap.exists === "function" ? driverTrackingSnap.exists() : driverTrackingSnap.exists)
        ? (typeof driverTrackingSnap.data === "function" ? driverTrackingSnap.data() : driverTrackingSnap.data)
        : null;

    let queuedRideData: Record<string, any> | null = null;
    const queuedRideIdForRead =
      typeof driverTrackingData?.queuedRideId === "string" &&
      driverTrackingData.queuedRideId.trim() &&
      driverTrackingData.queuedRideId !== rideId
        ? driverTrackingData.queuedRideId.trim()
        : null;
    if (queuedRideIdForRead) {
      try {
        const qSnap = await tx.get(db.collection("ride_requests").doc(queuedRideIdForRead));
        const qExists = qSnap && (typeof qSnap.exists === "function" ? qSnap.exists() : qSnap.exists);
        if (qExists) {
          queuedRideData = (typeof qSnap.data === "function" ? qSnap.data() : qSnap.data) || null;
        }
      } catch {
        // Non-fatal in minimal test mocks
      }
    }

    // Server-authoritative cancellation & pickup no-show fee calculation
    let cancellationFee = 0;
    let isPassengerNoShow = false;
    const nowMs = Date.now();
    const parseTs = (ts: any): number => {
      if (!ts) return 0;
      if (typeof ts.toMillis === "function") return ts.toMillis();
      if (typeof ts._seconds === "number") return ts._seconds * 1000;
      if (typeof ts.seconds === "number") return ts.seconds * 1000;
      if (typeof ts === "number") return ts;
      if (typeof ts === "string") {
        const p = Date.parse(ts);
        return Number.isFinite(p) ? p : 0;
      }
      return 0;
    };

    const waitPolicy = resolveUnifiedWaitPolicy({
      freeWaitMinutes: ride.freeWaitMinutes ?? ridesConfig.freeWaitMinutes,
      driverWaitTimeLimitMins: ride.driverWaitTimeLimitMins ?? ridesConfig.driverWaitTimeLimitMins,
    });
    const arrivedMs = parseTs(ride.arrivedAt);
    const acceptedMs = parseTs(ride.acceptedAt) || parseTs(ride.assignedAt);
    const promotedMs = parseTs(ride.promotedAt);
    let cancellationFeeWaivedReason: string | null = null;

    if (effectiveCancelledBy === "passenger" && assignedDriverId) {
      if (ride.status === "arrived" && arrivedMs > 0) {
        const elapsedArrivedSec = Math.floor((nowMs - arrivedMs) / 1000);
        if (elapsedArrivedSec >= waitPolicy.freeWaitSeconds) {
          cancellationFee = penceToGbp(roundToPence(ridesConfig.baseFare));
        }
      } else if (ride.isFinishingTrip === true || Number(ride.stackedDriverDelay || 0) > 0) {
        // Never charge a cancellation fee while the driver is still dropping off another passenger
        // or delayed on their prior stacked trip — even after the standard 2-minute grace period.
        cancellationFee = 0;
        cancellationFeeWaivedReason =
          Number(ride.stackedDriverDelay || 0) > 0
            ? "stacked_driver_delayed"
            : "stacked_finishing_trip";
      } else {
        // For promoted stacked rides, start the 2-minute free grace period from promotedAt
        // (when the driver actually started heading directly to this passenger).
        const graceAnchorMs = promotedMs > 0 ? promotedMs : acceptedMs;
        if (graceAnchorMs > 0 && nowMs - graceAnchorMs > 120000) {
          cancellationFee = penceToGbp(roundToPence(ridesConfig.baseFare));
        }
      }
    } else if (
      effectiveCancelledBy === "driver" &&
      assignedDriverId &&
      ride.status === "arrived" &&
      arrivedMs > 0
    ) {
      const elapsedArrivedSec = Math.floor((nowMs - arrivedMs) / 1000);
      if (elapsedArrivedSec >= waitPolicy.maxWaitSeconds) {
        isPassengerNoShow = true;
        const noShowBase =
          ridesConfig.abandonmentFeeGbp > 0 ? ridesConfig.abandonmentFeeGbp : ridesConfig.baseFare;
        cancellationFee = penceToGbp(roundToPence(noShowBase));
      }
    }

    const cancelPatch: Record<string, any> = {
      status: "cancelled",
      cancelledBy: effectiveCancelledBy,
      cancellationFee,
      ...(cancellationFeeWaivedReason ? { cancellationFeeWaivedReason } : {}),
      ...(cleanReason ? { cancellationReason: cleanReason } : {}),
      ...(isPassengerNoShow ? { isPassengerNoShow: true, cancellationReason: cleanReason || "passenger_no_show" } : {}),
      cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (cancellationFee > 0) {
      cancelPatch.cancellationFeeCredited = true;
    }

    tx.update(rideRef, cancelPatch);

    if (cancellationFee > 0 && passengerRef && passengerExists) {
      tx.update(passengerRef, {
        pendingCharges: admin.firestore.FieldValue.increment(cancellationFee),
        pendingChargesReason: isPassengerNoShow
          ? "Passenger pickup no-show fee"
          : "Late passenger cancellation fee",
        cancellationCount: admin.firestore.FieldValue.increment(1),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    if (cancellationFee > 0 && driverMetricsRef) {
      const today = new Date().toISOString().split("T")[0];
      const isSameDay = metricsData?.date === today;
      const baseDailyEarnings = isSameDay ? Number(metricsData?.dailyEarnings || 0) : 0;
      const baseJobsToday = isSameDay ? Number(metricsData?.jobsDoneToday || 0) : 0;
      tx.set(
        driverMetricsRef,
        {
          driverId: assignedDriverId,
          date: today,
          dailyEarnings: penceToGbp(roundToPence(baseDailyEarnings + cancellationFee)),
          jobsDoneToday: baseJobsToday,
          ...(!isSameDay ? { onlineSecondsToday: 0, lastHeartbeatAtMs: null } : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }

    const promoted = releaseOrPromoteTrackingInTx({
      tx,
      db,
      rideId,
      assignedDriverId,
      passengerId,
      driverTrackingData,
      driverUserData,
      queuedRideData,
      driverStatusRef,
    });

    return {
      success: true,
      rideId,
      status: "cancelled",
      cancelledBy: effectiveCancelledBy,
      cancellationFee,
      ...(isPassengerNoShow ? { isPassengerNoShow: true } : {}),
      ...(assignedDriverId ? { assignedDriverId } : {}),
      ...(passengerId ? { passengerId } : {}),
      ...(promoted.promotedRideId ? { promotedRideId: promoted.promotedRideId } : {}),
      ...(promoted.promotedPassengerId ? { promotedPassengerId: promoted.promotedPassengerId } : {}),
    };
  });
}

/**
 * Webhook fulfillment for Stripe Checkout Session (`meta.type === "taxi_trip"`).
 * Atomically marks the ride completed & paid, records RIDE_PAYMENT ledger,
 * clears passenger pendingCharges, and credits driver_metrics once.
 */
export async function fulfillTaxiTripCheckout(params: {
  db: any;
  event: { id: string };
  session: Stripe.Checkout.Session | any;
  intent: Record<string, any>;
  eventRef?: any;
  claimToken?: string | null;
  paymentMethodOverride?: string;
}) {
  const { db, event, session, intent, eventRef, claimToken, paymentMethodOverride } = params;
  const meta = intent?.metadata || session?.metadata || {};
  const rideId = String(meta.rideId || "").trim();
  if (!db || !rideId) {
    throw new BadRequestError("Taxi trip webhook fulfillment is missing rideId.");
  }

  const sessionCurrency = String(session.currency || "gbp").toLowerCase();
  if (sessionCurrency !== "gbp") {
    throw new BadRequestError(`Invalid taxi trip currency '${sessionCurrency}'`);
  }

  const collectionName = meta.rideCollectionName === "rides" ? "rides" : "ride_requests";
  const rideRef = db.collection(collectionName).doc(rideId);
  const fulfillmentRef = db.collection("stripe_fulfillments").doc(`taxi_trip_${session.id}`);
  const ledgerRef = db.collection("payment_ledger").doc(`ride_pay_${session.id}`);

  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : typeof session.payment_intent?.id === "string"
        ? session.payment_intent.id
        : null;

  const ridesConfig = await loadRidesFareConfig(db);

  await db.runTransaction(async (tx: any) => {
    const readPromises: Promise<any>[] = [tx.get(rideRef), tx.get(fulfillmentRef)];
    if (eventRef) readPromises.push(tx.get(eventRef));
    const [rideSnap, fulfillmentSnap, claimSnap] = await Promise.all(readPromises);

    if (eventRef && claimToken) {
      const claimData = claimSnap?.data?.() || {};
      if (!ownsStripeWebhookClaim(claimData, claimToken)) {
        throw new Error("Webhook claim lost before taxi trip fulfillment mutation.");
      }
    }

    const fulfillmentExists =
      fulfillmentSnap &&
      (typeof fulfillmentSnap.exists === "function" ? fulfillmentSnap.exists() : fulfillmentSnap.exists);
    if (fulfillmentExists) return;

    const rideExists = rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
    if (!rideExists) throw new NotFoundError(`Taxi trip ride ${rideId} does not exist.`);

    const ride = typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data;
    const assignedDriverId = meta.driverId || ride.assignedDriverId || ride.driverId;
    const passengerId = meta.passengerId || ride.passengerId || ride.riderId || ride.userId;

    const driverRef = assignedDriverId ? db.collection("users").doc(assignedDriverId) : null;
    const passengerRef = passengerId ? db.collection("users").doc(passengerId) : null;
    const metricsRef = assignedDriverId ? db.collection("driver_metrics").doc(assignedDriverId) : null;
    const driverStatusRef = assignedDriverId ? db.collection("driver_status").doc(assignedDriverId) : null;
    const driverTrackingRef = assignedDriverId ? db.collection("live_tracking").doc(assignedDriverId) : null;

    const [driverSnap, passengerSnap, metricsSnap, driverTrackingSnap] = await Promise.all([
      driverRef ? tx.get(driverRef) : Promise.resolve(null),
      passengerRef ? tx.get(passengerRef) : Promise.resolve(null),
      metricsRef ? tx.get(metricsRef) : Promise.resolve(null),
      driverTrackingRef ? tx.get(driverTrackingRef) : Promise.resolve(null),
    ]);

    const driverData =
      driverSnap && (typeof driverSnap.exists === "function" ? driverSnap.exists() : driverSnap.exists)
        ? (typeof driverSnap.data === "function" ? driverSnap.data() : driverSnap.data)
        : null;
    const passengerExists = Boolean(
      passengerSnap && (typeof passengerSnap.exists === "function" ? passengerSnap.exists() : passengerSnap.exists)
    );
    const metricsData =
      metricsSnap && (typeof metricsSnap.exists === "function" ? metricsSnap.exists() : metricsSnap.exists)
        ? (typeof metricsSnap.data === "function" ? metricsSnap.data() : metricsSnap.data)
        : null;
    const driverTrackingData =
      driverTrackingSnap && (typeof driverTrackingSnap.exists === "function" ? driverTrackingSnap.exists() : driverTrackingSnap.exists)
        ? (typeof driverTrackingSnap.data === "function" ? driverTrackingSnap.data() : driverTrackingSnap.data)
        : null;

    let webhookQueuedRideData: Record<string, any> | null = null;
    const webhookQueuedRideId =
      typeof driverTrackingData?.queuedRideId === "string" &&
      driverTrackingData.queuedRideId.trim() &&
      driverTrackingData.queuedRideId !== rideId
        ? driverTrackingData.queuedRideId.trim()
        : null;
    if (webhookQueuedRideId) {
      try {
        const qSnap = await tx.get(db.collection("ride_requests").doc(webhookQueuedRideId));
        const qExists = qSnap && (typeof qSnap.exists === "function" ? qSnap.exists() : qSnap.exists);
        if (qExists) {
          webhookQueuedRideData = (typeof qSnap.data === "function" ? qSnap.data() : qSnap.data) || null;
        }
      } catch {
        // Non-fatal in minimal test mocks
      }
    }

    const expectedTotalPence = Number(meta.totalAmountPence || intent.amount || 0);
    const paidAmountPence = Number(session.amount_total || 0);
    if (!Number.isFinite(paidAmountPence) || paidAmountPence <= 0 || paidAmountPence < expectedTotalPence) {
      throw new BadRequestError(
        `Taxi trip underpayment detected: received ${paidAmountPence}p, expected ${expectedTotalPence}p`
      );
    }

    const baseFarePence = Number(meta.finalFarePence) > 0
      ? Number(meta.finalFarePence)
      : roundToPence(Number(meta.baseFare || 0));
    const tipPence = Number(meta.tipPence) >= 0 && meta.tipPence !== undefined
      ? Number(meta.tipPence)
      : roundToPence(Number(meta.tipAmount || 0));

    const { commissionRate, fixedTripFee, tier } = resolveEffectiveCommissionRate(driverData, ridesConfig);
    const platformFeePence =
      Number(meta.platformFeePence) >= 0 && meta.platformFeePence !== undefined
        ? Number(meta.platformFeePence)
        : Math.min(baseFarePence, Math.round(baseFarePence * commissionRate) + roundToPence(fixedTripFee));
    const driverEarningsPence =
      Number(meta.driverEarningsPence) > 0
        ? Number(meta.driverEarningsPence)
        : (baseFarePence - platformFeePence) + tipPence;

    const baseFareGbp = penceToGbp(baseFarePence);
    const tipGbp = penceToGbp(tipPence);
    const totalPaidGbp = penceToGbp(paidAmountPence);
    const platformFeeGbp = penceToGbp(platformFeePence);
    const driverEarningsGbp = penceToGbp(driverEarningsPence);

    const isDestinationCharge =
      meta.isDestinationCharge === true ||
      meta.isDestinationCharge === "true" ||
      Boolean(meta.stripeAccountId);

    const shouldApplyPassengerClear = ride.pendingChargesApplied !== true;
    const shouldCreditMetrics = ride.metricsCredited !== true;
    const today = new Date().toISOString().split("T")[0];
    const mileage = (Number(ride.distanceToPickupMiles) || 0) + (Number(ride.distanceMiles) || 0);

    // Automatic cash-commission clawback reconciliation:
    // Decrements `users/{driverId}.pendingPlatformFees` atomically when Stripe's
    // `application_fee_amount` included owed cash commissions.
    const requestedRecoveredPence = Math.max(0, Math.round(Number(meta.recoveredCashFeesPence || 0)));
    const processingFeeFloorTopUpPence = Math.max(
      0,
      Math.round(Number(meta.processingFeeFloorTopUpPence || 0))
    );
    const currentPendingPence = driverData ? roundToPence(Number(driverData.pendingPlatformFees || 0)) : 0;
    const actualRecoveredPence =
      ride.cashFeesRecoveryApplied !== true && requestedRecoveredPence > 0 && driverData
        ? Math.min(currentPendingPence, requestedRecoveredPence)
        : 0;
    const nextPendingPlatformFeesGbp = penceToGbp(Math.max(0, currentPendingPence - actualRecoveredPence));
    const cashFeesRecoveredGbp = penceToGbp(actualRecoveredPence);

    const resolvedPaymentMethod =
      paymentMethodOverride ||
      (meta.paymentFlow === "auto_card" ? "stripe_auto" : ride.paymentMethod || "stripe_qr");

    tx.update(rideRef, {
      status: "completed",
      paymentMethod: resolvedPaymentMethod,
      paymentStatus: "paid",
      paid: true,
      isPaid: true,
      paidAt: ride.paidAt || admin.firestore.FieldValue.serverTimestamp(),
      completedAt: ride.completedAt || admin.firestore.FieldValue.serverTimestamp(),
      finalFare: baseFareGbp,
      tipAmount: tipGbp,
      totalFarePaid: totalPaidGbp,
      fareContractVersion: "v2_excl_tip",
      platformFee: platformFeeGbp,
      calculatedPlatformFee: platformFeeGbp,
      driverEarnings: driverEarningsGbp,
      calculatedDriverEarnings: driverEarningsGbp,
      ...(actualRecoveredPence > 0
        ? { cashFeesRecoveredGbp, cashFeesRecoveryApplied: true }
        : {}),
      ...(processingFeeFloorTopUpPence > 0
        ? { processingFeeFloorTopUpGbp: penceToGbp(processingFeeFloorTopUpPence) }
        : {}),
      appliedCommissionRate: commissionRate,
      appliedDriverTier: tier,
      stripeSessionId: session.id,
      stripePaymentIntentId: paymentIntentId,
      paymentIntentId: paymentIntentId,
      payoutTransferred: isDestinationCharge,
      payoutStatus: isDestinationCharge ? "direct_destination_charge" : "pending",
      ...(isDestinationCharge ? { payoutTransferredAt: admin.firestore.FieldValue.serverTimestamp() } : {}),
      pendingChargesApplied: true,
      metricsCredited: true,
      paymentUrl: admin.firestore.FieldValue.delete(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    if (shouldApplyPassengerClear && passengerRef && passengerExists) {
      tx.update(passengerRef, {
        pendingCharges: 0,
        cancellationCount: 0,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    const shouldLockDriverAfterWebhook = Boolean(
      driverData && (isUserAccountSuspended(driverData) || driverData.pendingLockAfterActiveRide === true)
    );

    if (assignedDriverId && driverRef) {
      const driverPatch: Record<string, any> = {};
      if (shouldCreditMetrics) {
        driverPatch.totalEarnings = admin.firestore.FieldValue.increment(driverEarningsGbp);
        driverPatch.jobsCompleted = admin.firestore.FieldValue.increment(1);
        driverPatch.totalBusinessMileage = admin.firestore.FieldValue.increment(mileage);
      }
      if (actualRecoveredPence > 0) {
        driverPatch.pendingPlatformFees = nextPendingPlatformFeesGbp;
        driverPatch.lastAutoFeeRecoveryAmount = cashFeesRecoveredGbp;
        driverPatch.lastAutoFeeRecoveryAt = admin.firestore.FieldValue.serverTimestamp();
      }
      if (driverData?.pendingLockAfterActiveRide === true) {
        driverPatch.pendingLockAfterActiveRide = false;
      }
      if (Object.keys(driverPatch).length > 0) {
        driverPatch.updatedAt = admin.firestore.FieldValue.serverTimestamp();
        tx.update(driverRef, driverPatch);
      }
    }

    if (shouldCreditMetrics && assignedDriverId && metricsRef) {
      const isSameDay = metricsData?.date === today;
      const baseDailyEarnings = isSameDay ? Number(metricsData?.dailyEarnings || 0) : 0;
      const baseJobsToday = isSameDay ? Number(metricsData?.jobsDoneToday ?? metricsData?.ridesToday ?? 0) : 0;
      tx.set(
        metricsRef,
        {
          driverId: assignedDriverId,
          date: today,
          dailyEarnings: penceToGbp(roundToPence(baseDailyEarnings + driverEarningsGbp)),
          jobsDoneToday: baseJobsToday + 1,
          ridesToday: baseJobsToday + 1,
          ...(!isSameDay ? { onlineSecondsToday: 0, lastHeartbeatAtMs: null } : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }

    const promoted = releaseOrPromoteTrackingInTx({
      tx,
      db,
      rideId,
      assignedDriverId,
      passengerId,
      driverTrackingData,
      driverUserData: driverData,
      queuedRideData: webhookQueuedRideData,
      driverStatusRef,
      forceOfflineDriver: shouldLockDriverAfterWebhook,
    });

    tx.create(ledgerRef, {
      type: "RIDE_PAYMENT",
      transactionId: paymentIntentId || `ride_${rideId}`,
      rideId,
      driverId: assignedDriverId || null,
      passengerId: passengerId || null,
      amount: paidAmountPence,
      baseFarePence,
      tipPence,
      platformFeePence,
      driverEarningsPence,
      recoveredCashFeesPence: actualRecoveredPence,
      processingFeeFloorTopUpPence,
      currency: "gbp",
      status: "completed",
      captured: true,
      stripeSessionId: session.id,
      stripeEventId: event.id,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    tx.create(fulfillmentRef, {
      eventId: event.id,
      sessionId: session.id,
      intentId: session.metadata?.intentId || intent.intentId || null,
      paymentIntentId,
      rideId,
      driverId: assignedDriverId || null,
      passengerId: passengerId || null,
      amountPence: paidAmountPence,
      recoveredCashFeesPence: actualRecoveredPence,
      currency: "gbp",
      type: "taxi_trip",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return promoted;
  });

  return { success: true, rideId, sessionId: session.id };
}

/**
 * Verifies a taxi trip's Stripe Checkout Session directly with Stripe and
 * reconciles fulfillment immediately if Stripe reports `payment_status === "paid"`.
 * Prevents unpaid QR rides from being manually closed while gracefully recovering
 * from delayed Stripe webhooks.
 */
export async function verifyAndSyncTripCheckoutPayment(params: {
  db: any;
  caller?: CallerIdentity | null;
  rideId: string;
  sessionId?: string | null;
  stripeClient?: Stripe | null;
  allowPublicReceiptLookup?: boolean;
}) {
  const { db, caller, rideId, stripeClient, allowPublicReceiptLookup = false } = params;
  if (!db) throw new BadRequestError("Database backend unavailable");
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Missing or invalid rideId");
  }

  let rideData: any = null;
  let rideCollectionName: "ride_requests" | "rides" = "ride_requests";
  const rideSnap = await db.collection("ride_requests").doc(rideId).get();
  if (rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists)) {
    rideData = typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data;
  } else {
    const legacySnap = await db.collection("rides").doc(rideId).get();
    if (legacySnap && (typeof legacySnap.exists === "function" ? legacySnap.exists() : legacySnap.exists)) {
      rideData = typeof legacySnap.data === "function" ? legacySnap.data() : legacySnap.data;
      rideCollectionName = "rides";
    }
  }
  if (!rideData) throw new NotFoundError("Ride record not found.");

  const assignedDriverId = rideData.assignedDriverId || rideData.driverId || null;
  const passengerId = rideData.passengerId || rideData.riderId || rideData.userId || null;

  if (!allowPublicReceiptLookup) {
    if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
    const isAdmin = caller.isAdmin === true || caller.admin === true;
    const isParticipant =
      (assignedDriverId && caller.uid === assignedDriverId) ||
      (passengerId && caller.uid === passengerId);
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError("You are not authorized to verify payment for this trip.");
    }
  }

  const candidateSessionId = String(
    params.sessionId || rideData.latestCheckoutSessionId || rideData.stripeSessionId || ""
  ).trim();
  const knownSessionIds = [rideData.stripeSessionId, rideData.latestCheckoutSessionId]
    .filter((id) => typeof id === "string" && id.trim().length > 0)
    .map((id) => String(id).trim());

  if (allowPublicReceiptLookup) {
    // Public guest receipt check requires a concrete Stripe session ID bound to this exact ride
    const providedSessionId = String(params.sessionId || "").trim();
    if (!providedSessionId || !providedSessionId.startsWith("cs_")) {
      throw new ForbiddenError("A valid checkout session ID is required to access this receipt.");
    }
    if (knownSessionIds.length > 0 && !knownSessionIds.includes(providedSessionId)) {
      throw new ForbiddenError("Checkout session does not match this ride.");
    }
  }

  // Already paid in Firestore
  if (rideData.paymentStatus === "paid" || rideData.paid === true || rideData.isPaid === true) {
    if (allowPublicReceiptLookup && knownSessionIds.length === 0) {
      // No stored session ID on ride: require direct Stripe verification before returning receipt
      if (!stripeClient || typeof stripeClient.checkout?.sessions?.retrieve !== "function") {
        throw new ForbiddenError("Unable to verify checkout session for this receipt.");
      }
      let paidSession: any;
      try {
        paidSession = await stripeClient.checkout.sessions.retrieve(candidateSessionId);
      } catch {
        throw new ForbiddenError("Checkout session could not be verified for this ride.");
      }
      const paidSessionRideId = String(paidSession?.metadata?.rideId || "").trim();
      const paidSessionType = String(paidSession?.metadata?.type || "").trim();
      if (!paidSessionRideId || paidSessionRideId !== rideId) {
        throw new ForbiddenError("Checkout session does not match this ride.");
      }
      if (paidSessionType && paidSessionType !== "taxi_trip") {
        throw new ForbiddenError("Checkout session type is not a taxi trip payment.");
      }
    }
    return {
      paid: true,
      alreadySettled: true,
      status: "paid",
      rideId,
      sessionId: rideData.stripeSessionId || rideData.latestCheckoutSessionId || params.sessionId || null,
      finalFare: Number(rideData.finalFare || rideData.fareEstimate || 0),
      tipAmount: Number(rideData.tipAmount || 0),
      totalFarePaid: Number(rideData.totalFarePaid || rideData.finalFare || 0),
      driverEarnings: Number(rideData.driverEarnings || 0),
      platformFee: Number(rideData.platformFee || 0),
      paymentMethod: rideData.paymentMethod || "stripe_qr",
      passengerId,
      assignedDriverId,
    };
  }

  if (!candidateSessionId || !stripeClient || typeof stripeClient.checkout?.sessions?.retrieve !== "function") {
    if (allowPublicReceiptLookup) {
      throw new ForbiddenError("Unable to verify checkout session for this ride.");
    }
    return {
      paid: false,
      status: "unpaid",
      rideId,
      sessionId: candidateSessionId || null,
      finalFare: Number(rideData.finalFare || rideData.fareEstimate || 0),
      tipAmount: Number(rideData.tipAmount || 0),
      totalFarePaid: Number(rideData.totalFarePaid || rideData.finalFare || 0),
    };
  }

  let session: any = null;
  try {
    session = await stripeClient.checkout.sessions.retrieve(candidateSessionId);
  } catch (err: any) {
    console.warn(`Stripe session retrieve failed for ride ${rideId}:`, err?.message);
    if (allowPublicReceiptLookup) {
      throw new ForbiddenError("Unable to verify checkout session for this ride.");
    }
    return {
      paid: false,
      status: "unpaid",
      rideId,
      sessionId: candidateSessionId,
      finalFare: Number(rideData.finalFare || rideData.fareEstimate || 0),
      tipAmount: Number(rideData.tipAmount || 0),
      totalFarePaid: Number(rideData.totalFarePaid || rideData.finalFare || 0),
    };
  }

  // Strictly verify the Checkout Session is explicitly bound to this exact rideId and is a taxi trip session!
  const sessionRideId = String(session?.metadata?.rideId || "").trim();
  if (!sessionRideId || sessionRideId !== rideId) {
    throw new ForbiddenError("Checkout session does not match this ride.");
  }
  const sessionType = String(session?.metadata?.type || "").trim();
  if (sessionType && sessionType !== "taxi_trip") {
    throw new ForbiddenError("Checkout session type is not a taxi trip payment.");
  }

  if (session?.payment_status !== "paid") {
    return {
      paid: false,
      status: String(session?.payment_status || "unpaid"),
      rideId,
      sessionId: candidateSessionId,
      finalFare: Number(rideData.finalFare || rideData.fareEstimate || 0),
      tipAmount: Number(rideData.tipAmount || 0),
      totalFarePaid: Number(rideData.totalFarePaid || rideData.finalFare || 0),
    };
  }

  // Session IS paid in Stripe! Load bound payment_intents record (if present) and fulfill idempotently.
  const intentId = String(session?.metadata?.intentId || rideData.latestPaymentIntentDocId || "").trim();
  let intentData: Record<string, any> = {
    intentId: intentId || candidateSessionId,
    amount: Number(session.amount_total || 0),
    metadata: {
      ...(session.metadata || {}),
      rideId,
      rideCollectionName,
    },
  };
  if (intentId) {
    let loadedIntentData: Record<string, any> | null = null;
    try {
      const intentSnap = await db.collection("payment_intents").doc(intentId).get();
      const exists = intentSnap && (typeof intentSnap.exists === "function" ? intentSnap.exists() : intentSnap.exists);
      if (exists) {
        loadedIntentData = typeof intentSnap.data === "function" ? intentSnap.data() : intentSnap.data;
      }
    } catch {
      // Fallback to verified Stripe session metadata
    }
    if (loadedIntentData) {
      const intentRideId = String(loadedIntentData.metadata?.rideId || "").trim();
      if (intentRideId && intentRideId !== rideId) {
        throw new ForbiddenError("Payment intent record does not match this ride.");
      }
      const intentSessionId = String(loadedIntentData.checkoutSessionId || "").trim();
      if (intentSessionId && intentSessionId !== candidateSessionId) {
        throw new ForbiddenError("Payment intent record does not match this checkout session.");
      }
      intentData = loadedIntentData;
    }
  }

  await fulfillTaxiTripCheckout({
    db,
    event: { id: `sync_session_${candidateSessionId}` },
    session,
    intent: intentData,
  });

  const refreshedSnap = await db.collection(rideCollectionName).doc(rideId).get();
  const refreshedRide =
    refreshedSnap && (typeof refreshedSnap.exists === "function" ? refreshedSnap.exists() : refreshedSnap.exists)
      ? (typeof refreshedSnap.data === "function" ? refreshedSnap.data() : refreshedSnap.data)
      : rideData;

  return {
    paid: true,
    settledNow: true,
    status: "paid",
    rideId,
    sessionId: candidateSessionId,
    finalFare: Number(refreshedRide.finalFare || 0),
    tipAmount: Number(refreshedRide.tipAmount || 0),
    totalFarePaid: Number(refreshedRide.totalFarePaid || 0),
    driverEarnings: Number(refreshedRide.driverEarnings || 0),
    platformFee: Number(refreshedRide.platformFee || 0),
    paymentMethod: refreshedRide.paymentMethod || "stripe_qr",
    passengerId,
    assignedDriverId,
  };
}

/**
 * Authoritative Cash Platform Fee Settlement Checkout Creation (AT-RIDE-PAY-07).
 * Derives amount strictly from `users/{driverId}.pendingPlatformFees` and creates a verified `payment_intents` record.
 */
export async function createDriverFeeSettlementCheckout(params: {
  db: any;
  driverId: string;
  stripeClient: Stripe;
  appUrl: string;
}) {
  const { db, driverId, stripeClient, appUrl } = params;
  if (!db) throw new BadRequestError("Database backend unavailable");
  if (!driverId) throw new UnauthorizedError("Authentication required.");

  const driverDoc = await db.collection("users").doc(driverId).get();
  const driverExists = typeof driverDoc.exists === "function" ? driverDoc.exists() : driverDoc.exists;
  if (!driverExists) {
    throw new NotFoundError("Driver profile not found.");
  }

  const driverData = typeof driverDoc.data === "function" ? driverDoc.data() : driverDoc.data;
  const pendingFeesGbp = Number(driverData?.pendingPlatformFees || 0);
  const amountPence = roundToPence(pendingFeesGbp);

  if (!Number.isFinite(pendingFeesGbp) || amountPence <= 0) {
    throw new BadRequestError("No fees to settle");
  }

  const hash = createHash("sha256")
    .update(`fee-settle:${driverId}:${amountPence}:${Math.floor(Date.now() / 60000)}`)
    .digest("hex")
    .slice(0, 24);
  const intentId = `fee_chk_${hash}`;

  const intentRef = db.collection("payment_intents").doc(intentId);
  await intentRef.set({
    intentId,
    userId: driverId,
    mode: "payment",
    currency: "gbp",
    amount: amountPence,
    status: "pending",
    metadata: {
      intentId,
      driverId,
      expectedAmountPence: String(amountPence),
      type: "fee_settlement",
    },
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  const finalSuccessUrl = sanitizeRedirectUrl(
    `/platform-fee-success?session_id={CHECKOUT_SESSION_ID}`,
    appUrl,
    `/platform-fee-success`
  );
  const finalCancelUrl = sanitizeRedirectUrl(`/billing`, appUrl, `/billing`);

  try {
    const session = await stripeClient.checkout.sessions.create(
      {
        mode: "payment",
        client_reference_id: driverId,
        line_items: [
          {
            price_data: {
              currency: "gbp",
              product_data: {
                name: "Platform Fees Settlement",
                description: "Settlement for accumulated cash trip commissions.",
              },
              unit_amount: amountPence,
            },
            quantity: 1,
          },
        ],
        metadata: {
          intentId,
          driverId,
          type: "fee_settlement",
        },
        payment_intent_data: {
          metadata: {
            intentId,
            driverId,
            type: "fee_settlement",
          },
        },
        success_url: finalSuccessUrl,
        cancel_url: finalCancelUrl,
      },
      {
        idempotencyKey: `fee_settlement_${driverId}_${amountPence}_${hash}`,
      }
    );

    const sessionPaymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : typeof (session.payment_intent as any)?.id === "string"
          ? (session.payment_intent as any).id
          : null;

    await intentRef.update({
      checkoutSessionId: session.id,
      currency: String(session.currency || "gbp").toLowerCase(),
      paymentIntentId: sessionPaymentIntentId,
      status: "session_created",
      sessionCreatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return {
      url: session.url,
      sessionId: session.id,
      intentId,
      amountPence,
    };
  } catch (err: any) {
    await intentRef
      .update({
        status: "failed",
        failureReason: err?.message || "stripe_fee_settlement_session_failed",
        failedAt: admin.firestore.FieldValue.serverTimestamp(),
      })
      .catch(() => undefined);
    throw err;
  }
}

/**
 * Signed Webhook Fulfillment for Driver Cash Platform Fee Settlement (`meta.type === "fee_settlement"`).
 */
export async function fulfillDriverFeeSettlementWebhook(params: {
  db: any;
  event: { id: string };
  session: Stripe.Checkout.Session | any;
  intent: Record<string, any>;
  eventRef?: any;
  claimToken?: string | null;
}) {
  const { db, event, session, intent, eventRef, claimToken } = params;
  const meta = intent?.metadata || {};
  const driverId = String(meta.driverId || intent.userId || "").trim();
  if (!db || !driverId) {
    throw new BadRequestError("Driver fee settlement webhook is missing driverId.");
  }

  const currency = String(session.currency || "gbp").toLowerCase();
  if (currency !== "gbp") {
    throw new BadRequestError(`Invalid fee settlement currency '${currency}'`);
  }

  const paidPence = Number(session.amount_total || 0);
  const expectedPence = Number(meta.expectedAmountPence || intent.amount || 0);
  if (!Number.isFinite(paidPence) || paidPence <= 0 || paidPence < expectedPence) {
    throw new BadRequestError(
      `Fee settlement underpayment detected: received ${paidPence}p, expected ${expectedPence}p`
    );
  }

  const driverRef = db.collection("users").doc(driverId);
  const fulfillmentRef = db.collection("stripe_fulfillments").doc(`fee_settlement_${session.id}`);
  const settlementRef = db.collection("driver_fee_settlements").doc(session.id);
  const ledgerRef = db.collection("payment_ledger").doc(`fee_settle_${session.id}`);
  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : typeof session.payment_intent?.id === "string"
        ? session.payment_intent.id
        : null;

  await db.runTransaction(async (tx: any) => {
    const readPromises: Promise<any>[] = [tx.get(driverRef), tx.get(fulfillmentRef)];
    if (eventRef) readPromises.push(tx.get(eventRef));
    const [driverSnap, fulfillmentSnap, claimSnap] = await Promise.all(readPromises);

    if (eventRef && claimToken) {
      const claimData = claimSnap?.data?.() || {};
      if (!ownsStripeWebhookClaim(claimData, claimToken)) {
        throw new Error("Webhook claim lost before fee settlement mutation.");
      }
    }

    const fulfillmentExists =
      fulfillmentSnap &&
      (typeof fulfillmentSnap.exists === "function" ? fulfillmentSnap.exists() : fulfillmentSnap.exists);
    if (fulfillmentExists) return;

    const driverExists =
      driverSnap && (typeof driverSnap.exists === "function" ? driverSnap.exists() : driverSnap.exists);
    if (!driverExists) throw new NotFoundError(`Driver ${driverId} does not exist for fee settlement.`);

    const driverData = typeof driverSnap.data === "function" ? driverSnap.data() : driverSnap.data;
    const currentPendingPence = roundToPence(Number(driverData?.pendingPlatformFees || 0));
    const remainingPendingGbp = penceToGbp(Math.max(0, currentPendingPence - paidPence));
    const settledGbp = penceToGbp(paidPence);

    tx.update(driverRef, {
      pendingPlatformFees: remainingPendingGbp,
      lastFeeSettlementAt: admin.firestore.FieldValue.serverTimestamp(),
      lastFeeSettlementAmount: settledGbp,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    tx.create(settlementRef, {
      sessionId: session.id,
      paymentIntentId,
      intentId: session.metadata?.intentId || intent.intentId || null,
      driverId,
      settledAmount: settledGbp,
      amountPence: paidPence,
      currency: "gbp",
      status: "settled",
      stripeEventId: event.id,
      settledAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    tx.create(ledgerRef, {
      type: "DRIVER_FEE_SETTLEMENT",
      transactionId: paymentIntentId || session.id,
      driverId,
      amount: paidPence,
      currency: "gbp",
      status: "completed",
      captured: true,
      stripeSessionId: session.id,
      stripeEventId: event.id,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    tx.create(fulfillmentRef, {
      eventId: event.id,
      sessionId: session.id,
      intentId: session.metadata?.intentId || intent.intentId || null,
      paymentIntentId,
      driverId,
      settledAmount: settledGbp,
      amountPence: paidPence,
      currency: "gbp",
      type: "fee_settlement",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  return {
    success: true,
    driverId,
    settledAmount: penceToGbp(paidPence),
    sessionId: session.id,
  };
}

/**
 * Server-Authoritative Driver Online Heartbeat & Telemetry (AT-RIDE-PAY-09).
 * Replaces direct client writes to `driver_metrics/{driverId}` with bounded,
 * UTC-day-aware, suspended-account-checked server transactions.
 */
export async function recordDriverOnlineHeartbeat(params: {
  db: any;
  caller: CallerIdentity;
  nowMs?: number;
}) {
  const { db, caller } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable");

  const nowMs =
    typeof params.nowMs === "number" && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const today = new Date(nowMs).toISOString().split("T")[0];
  const ridesConfig = await loadRidesFareConfig(db);
  const maxDailyDriverHours = resolveMaxDailyDriverHours(ridesConfig.maxDailyDriverHours);
  const maxDailySeconds = maxDailyDriverHours * 3600;

  const userRef = db.collection("users").doc(caller.uid);
  const metricsRef = db.collection("driver_metrics").doc(caller.uid);

  return db.runTransaction(async (tx: any) => {
    const [userSnap, metricsSnap] = await Promise.all([tx.get(userRef), tx.get(metricsRef)]);
    const userExists =
      userSnap && (typeof userSnap.exists === "function" ? userSnap.exists() : userSnap.exists);
    if (!userExists) {
      throw new NotFoundError("Driver profile not found.");
    }

    const userData = typeof userSnap.data === "function" ? userSnap.data() : userSnap.data;
    if (isUserAccountSuspended(userData)) {
      throw new ForbiddenError("Suspended accounts cannot record driver activity.");
    }

    const metricsExists =
      metricsSnap &&
      (typeof metricsSnap.exists === "function" ? metricsSnap.exists() : metricsSnap.exists);
    const metricsData = metricsExists
      ? (typeof metricsSnap.data === "function" ? metricsSnap.data() : metricsSnap.data)
      : {};

    const isSameDay = metricsData?.date === today;
    const prevOnlineSeconds = isSameDay
      ? Math.max(0, Number(metricsData?.onlineSecondsToday || 0))
      : 0;
    const prevHeartbeatMs =
      isSameDay && Number.isFinite(Number(metricsData?.lastHeartbeatAtMs))
        ? Number(metricsData.lastHeartbeatAtMs)
        : null;

    let incrementSeconds = 60;
    if (prevHeartbeatMs !== null) {
      const elapsedSeconds = Math.floor((nowMs - prevHeartbeatMs) / 1000);
      if (elapsedSeconds < 45) {
        incrementSeconds = 0;
      } else {
        incrementSeconds = Math.min(60, Math.max(0, elapsedSeconds));
      }
    }

    const nextOnlineSeconds = Math.min(maxDailySeconds, prevOnlineSeconds + incrementSeconds);
    const limitReached = nextOnlineSeconds >= maxDailySeconds;

    const patch: Record<string, any> = {
      driverId: caller.uid,
      date: today,
      onlineSecondsToday: nextOnlineSeconds,
      dailyEarnings: isSameDay ? Number(metricsData?.dailyEarnings || 0) : 0,
      jobsDoneToday: isSameDay ? Number(metricsData?.jobsDoneToday || 0) : 0,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (incrementSeconds > 0 || prevHeartbeatMs === null || !isSameDay) {
      patch.lastHeartbeatAtMs = nowMs;
    }

    tx.set(metricsRef, patch, { merge: true });

    return {
      success: true,
      date: today,
      onlineSecondsToday: nextOnlineSeconds,
      dailyEarnings: patch.dailyEarnings,
      jobsDoneToday: patch.jobsDoneToday,
      maxDailyDriverHours,
      limitReached,
      incrementSeconds,
    };
  });
}

/**
 * Authoritative Passenger Outstanding Balance Checkout Creation.
 * Derives amount strictly from `users/{passengerId}.pendingCharges` (late cancellation,
 * abandonment, or cash shortfall) and creates a verified `payment_intents` record so
 * passengers can immediately settle and unlock booking access.
 */
export async function createPassengerPendingChargesCheckout(params: {
  db: any;
  passengerId: string;
  stripeClient: Stripe;
  appUrl: string;
}) {
  const { db, passengerId, stripeClient, appUrl } = params;
  if (!db) throw new BadRequestError("Database backend unavailable");
  if (!passengerId) throw new UnauthorizedError("Authentication required.");

  const userDoc = await db.collection("users").doc(passengerId).get();
  const userExists = typeof userDoc.exists === "function" ? userDoc.exists() : userDoc.exists;
  if (!userExists) {
    throw new NotFoundError("Passenger profile not found.");
  }

  const userData = typeof userDoc.data === "function" ? userDoc.data() : userDoc.data;
  const pendingChargesGbp = Number(userData?.pendingCharges || 0);
  const amountPence = roundToPence(pendingChargesGbp);

  if (!Number.isFinite(pendingChargesGbp) || amountPence <= 0) {
    throw new BadRequestError("No outstanding balance to settle.");
  }

  const hash = createHash("sha256")
    .update(`pass-bal:${passengerId}:${amountPence}:${Math.floor(Date.now() / 60000)}`)
    .digest("hex")
    .slice(0, 24);
  const intentId = `pass_bal_${hash}`;

  const intentRef = db.collection("payment_intents").doc(intentId);
  await intentRef.set({
    intentId,
    userId: passengerId,
    mode: "payment",
    currency: "gbp",
    amount: amountPence,
    status: "pending",
    metadata: {
      intentId,
      passengerId,
      expectedAmountPence: String(amountPence),
      reason: String(userData?.pendingChargesReason || "Outstanding ride balance").slice(0, 120),
      type: "passenger_pending_charges",
    },
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  const finalSuccessUrl = sanitizeRedirectUrl(
    `/book-ride?balance_settled=1&session_id={CHECKOUT_SESSION_ID}`,
    appUrl,
    `/book-ride`
  );
  const finalCancelUrl = sanitizeRedirectUrl(`/book-ride`, appUrl, `/book-ride`);

  try {
    const session = await stripeClient.checkout.sessions.create(
      {
        mode: "payment",
        client_reference_id: passengerId,
        ...(userData?.stripeCustomerId ? { customer: String(userData.stripeCustomerId) } : {}),
        line_items: [
          {
            price_data: {
              currency: "gbp",
              product_data: {
                name: "AnyRoller Outstanding Balance Settlement",
                description: String(
                  userData?.pendingChargesReason || "Unpaid ride cancellation or fare discrepancy balance."
                ).slice(0, 180),
              },
              unit_amount: amountPence,
            },
            quantity: 1,
          },
        ],
        metadata: {
          intentId,
          passengerId,
          type: "passenger_pending_charges",
        },
        payment_intent_data: {
          metadata: {
            intentId,
            passengerId,
            type: "passenger_pending_charges",
          },
        },
        success_url: finalSuccessUrl,
        cancel_url: finalCancelUrl,
      },
      {
        idempotencyKey: `passenger_balance_${passengerId}_${amountPence}_${hash}`,
      }
    );

    const sessionPaymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : typeof (session.payment_intent as any)?.id === "string"
          ? (session.payment_intent as any).id
          : null;

    await intentRef.update({
      checkoutSessionId: session.id,
      currency: String(session.currency || "gbp").toLowerCase(),
      paymentIntentId: sessionPaymentIntentId,
      status: "session_created",
      sessionCreatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return {
      url: session.url,
      sessionId: session.id,
      intentId,
      amountPence,
    };
  } catch (err: any) {
    await intentRef
      .update({
        status: "failed",
        failureReason: err?.message || "stripe_passenger_balance_session_failed",
        failedAt: admin.firestore.FieldValue.serverTimestamp(),
      })
      .catch(() => undefined);
    throw err;
  }
}

/**
 * Signed Webhook Fulfillment for Passenger Pending Balance Settlement
 * (`meta.type === "passenger_pending_charges"`).
 */
export async function fulfillPassengerPendingChargesWebhook(params: {
  db: any;
  event: { id: string };
  session: Stripe.Checkout.Session | any;
  intent: Record<string, any>;
  eventRef?: any;
  claimToken?: string | null;
}) {
  const { db, event, session, intent, eventRef, claimToken } = params;
  const meta = intent?.metadata || session?.metadata || {};
  const passengerId = String(meta.passengerId || intent.userId || "").trim();
  if (!db || !passengerId) {
    throw new BadRequestError("Passenger balance webhook is missing passengerId.");
  }

  const currency = String(session.currency || "gbp").toLowerCase();
  if (currency !== "gbp") {
    throw new BadRequestError(`Invalid passenger balance settlement currency '${currency}'`);
  }

  const paidPence = Number(session.amount_total || 0);
  const expectedPence = Number(meta.expectedAmountPence || intent.amount || 0);
  if (!Number.isFinite(paidPence) || paidPence <= 0 || paidPence < expectedPence) {
    throw new BadRequestError(
      `Passenger balance underpayment detected: received ${paidPence}p, expected ${expectedPence}p`
    );
  }

  const passengerRef = db.collection("users").doc(passengerId);
  const fulfillmentRef = db.collection("stripe_fulfillments").doc(`passenger_balance_${session.id}`);
  const ledgerRef = db.collection("payment_ledger").doc(`pass_bal_${session.id}`);
  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : typeof session.payment_intent?.id === "string"
        ? session.payment_intent.id
        : null;

  await db.runTransaction(async (tx: any) => {
    const readPromises: Promise<any>[] = [tx.get(passengerRef), tx.get(fulfillmentRef)];
    if (eventRef) readPromises.push(tx.get(eventRef));
    const [passengerSnap, fulfillmentSnap, claimSnap] = await Promise.all(readPromises);

    if (eventRef && claimToken) {
      const claimData = claimSnap?.data?.() || {};
      if (!ownsStripeWebhookClaim(claimData, claimToken)) {
        throw new Error("Webhook claim lost before passenger balance settlement mutation.");
      }
    }

    const fulfillmentExists =
      fulfillmentSnap &&
      (typeof fulfillmentSnap.exists === "function" ? fulfillmentSnap.exists() : fulfillmentSnap.exists);
    if (fulfillmentExists) return;

    const passengerExists =
      passengerSnap &&
      (typeof passengerSnap.exists === "function" ? passengerSnap.exists() : passengerSnap.exists);
    if (!passengerExists) {
      throw new NotFoundError(`Passenger ${passengerId} does not exist for balance settlement.`);
    }

    const passengerData = typeof passengerSnap.data === "function" ? passengerSnap.data() : passengerSnap.data;
    const currentPendingPence = roundToPence(Number(passengerData?.pendingCharges || 0));
    const remainingPendingGbp = penceToGbp(Math.max(0, currentPendingPence - paidPence));
    const settledGbp = penceToGbp(paidPence);

    tx.update(passengerRef, {
      pendingCharges: remainingPendingGbp,
      ...(remainingPendingGbp <= 0 ? { cancellationCount: 0, pendingChargesReason: admin.firestore.FieldValue.delete() } : {}),
      lastBalanceSettlementAt: admin.firestore.FieldValue.serverTimestamp(),
      lastBalanceSettlementAmount: settledGbp,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    tx.create(ledgerRef, {
      type: "PASSENGER_BALANCE_SETTLEMENT",
      transactionId: paymentIntentId || session.id,
      passengerId,
      amount: paidPence,
      currency: "gbp",
      status: "completed",
      captured: true,
      stripeSessionId: session.id,
      stripeEventId: event.id,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    tx.create(fulfillmentRef, {
      eventId: event.id,
      sessionId: session.id,
      intentId: session.metadata?.intentId || intent.intentId || null,
      paymentIntentId,
      passengerId,
      settledAmount: settledGbp,
      amountPence: paidPence,
      currency: "gbp",
      type: "passenger_pending_charges",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  return {
    success: true,
    passengerId,
    settledAmount: penceToGbp(paidPence),
    sessionId: session.id,
  };
}

/**
 * Admin-authoritative Stripe Connect Destination Charge Ride Refund Command.
 * Always passes `reverse_transfer: true` on Destination Charge rides so refund
 * funds are pulled back from the driver's connected Stripe account instead of
 * draining the platform's Stripe balance.
 */
export async function refundTaxiRidePaymentCommand(params: {
  db: any;
  caller: CallerIdentity;
  rideId: string;
  stripeClient: Stripe;
  amountGbp?: number;
  reason?: "duplicate" | "fraudulent" | "requested_by_customer";
  refundApplicationFee?: boolean;
}) {
  const { db, caller, rideId, stripeClient } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (caller.isAdmin !== true && caller.admin !== true) {
    throw new ForbiddenError("Only platform administrators can issue ride refunds.");
  }
  if (!db) throw new BadRequestError("Database backend unavailable");
  if (!rideId || !rideId.trim()) throw new BadRequestError("Missing or invalid rideId");

  const rideRef = db.collection("ride_requests").doc(rideId.trim());
  const rideSnap = await rideRef.get();
  const exists = rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
  if (!exists) throw new NotFoundError("Ride request not found.");

  const ride = typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data;
  if (ride.paymentStatus === "refunded") {
    throw new ConflictError("This ride has already been refunded.");
  }

  const paymentIntentId = String(ride.stripePaymentIntentId || ride.paymentIntentId || "").trim();
  if (!paymentIntentId || !paymentIntentId.startsWith("pi_")) {
    throw new BadRequestError("No Stripe PaymentIntent found on this ride for refund.");
  }

  const totalPaidPence = roundToPence(Number(ride.totalFarePaid || ride.finalFare || 0));
  const alreadyRefundedPence = roundToPence(Number(ride.refundedAmountGbp || 0));
  const remainingRefundablePence = Math.max(0, totalPaidPence - alreadyRefundedPence);

  if (remainingRefundablePence <= 0) {
    throw new ConflictError("This ride has already been fully refunded.");
  }

  let requestedAmountPence = remainingRefundablePence;
  if (params.amountGbp !== undefined) {
    const parsedAmount = Number(params.amountGbp);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      throw new BadRequestError("Refund amount must be a valid positive number.");
    }
    const desiredPence = roundToPence(parsedAmount);
    if (desiredPence > remainingRefundablePence) {
      throw new BadRequestError(
        `Requested refund (£${penceToGbp(desiredPence).toFixed(2)}) exceeds remaining refundable balance (£${penceToGbp(remainingRefundablePence).toFixed(2)}).`
      );
    }
    requestedAmountPence = desiredPence;
  }

  if (requestedAmountPence <= 0) {
    throw new BadRequestError("Refund amount must be greater than zero.");
  }

  const isDestinationCharge =
    ride.payoutStatus === "direct_destination_charge" || ride.payoutTransferred === true;

  const refund = await stripeClient.refunds.create(
    {
      payment_intent: paymentIntentId,
      amount: requestedAmountPence,
      ...(isDestinationCharge ? { reverse_transfer: true } : {}),
      refund_application_fee: params.refundApplicationFee === true,
      reason: params.reason || "requested_by_customer",
      metadata: {
        rideId: rideId.trim(),
        adminUid: caller.uid,
        operationType: "TAXI_RIDE_REFUND",
      },
    },
    { idempotencyKey: `taxi_ride_refund_${rideId.trim()}_${alreadyRefundedPence}_${requestedAmountPence}` }
  );

  const cumulativeRefundedPence = alreadyRefundedPence + requestedAmountPence;
  const isFullRefund = cumulativeRefundedPence >= totalPaidPence;
  await rideRef.update({
    paymentStatus: isFullRefund ? "refunded" : "partially_refunded",
    refundedAmountGbp: penceToGbp(cumulativeRefundedPence),
    lastRefundAmountGbp: penceToGbp(requestedAmountPence),
    refundCount: Number(ride.refundCount || 0) + 1,
    stripeRefundId: refund.id,
    refundedAt: admin.firestore.FieldValue.serverTimestamp(),
    refundedBy: caller.uid,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  await db.collection("payment_ledger").doc(`ride_refund_${refund.id}`).set({
    type: "RIDE_REFUND",
    transactionId: refund.id,
    paymentIntentId,
    rideId: rideId.trim(),
    driverId: ride.assignedDriverId || ride.driverId || null,
    passengerId: ride.passengerId || ride.riderId || ride.userId || null,
    amount: requestedAmountPence,
    cumulativeRefundedPence,
    reverseTransfer: isDestinationCharge,
    refundApplicationFee: params.refundApplicationFee === true,
    currency: "gbp",
    status: refund.status || "succeeded",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  // Immutable admin audit log entry (non-fatal if unavailable in minimal unit mocks)
  try {
    const auditCol = db.collection("admin_audit_logs");
    const auditPayload = {
      action: "TAXI_RIDE_REFUND",
      adminUid: caller.uid,
      adminEmail: caller.email || null,
      rideId: rideId.trim(),
      refundId: refund.id,
      amountPence: requestedAmountPence,
      cumulativeRefundedPence,
      reverseTransfer: isDestinationCharge,
      refundApplicationFee: params.refundApplicationFee === true,
      reason: params.reason || "requested_by_customer",
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (auditCol && typeof auditCol.doc === "function") {
      await auditCol.doc(`taxi_refund_${refund.id}`).set(auditPayload);
    } else if (auditCol && typeof auditCol.add === "function") {
      await auditCol.add(auditPayload);
    }
  } catch {
    // Non-fatal audit fallback
  }

  return {
    success: true,
    rideId: rideId.trim(),
    refundId: refund.id,
    status: refund.status,
    refundedAmountGbp: penceToGbp(requestedAmountPence),
    cumulativeRefundedAmountGbp: penceToGbp(cumulativeRefundedPence),
    remainingRefundableGbp: penceToGbp(Math.max(0, totalPaidPence - cumulativeRefundedPence)),
    reverseTransfer: isDestinationCharge,
  };
}

const ALLOWED_DRIVER_DOC_TYPES = new Set([
  "dvla_license",
  "phv_license",
  "insurance",
  "mot",
  "logbook",
]);

const DRIVER_DOC_LABELS: Record<string, string> = {
  dvla_license: "DVLA Driving License",
  phv_license: "Private Hire License",
  insurance: "Hire & Reward Insurance",
  mot: "MOT Certificate",
  logbook: "V5C Logbook",
};

function isValidDriverStorageUrl(fileUrl: string, uid: string): boolean {
  if (!fileUrl || typeof fileUrl !== "string") return false;
  let parsed: URL;
  try {
    parsed = new URL(fileUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  const isFirebaseHost =
    host === "firebasestorage.googleapis.com" ||
    host === "storage.googleapis.com" ||
    host.endsWith(".firebasestorage.app");
  if (!isFirebaseHost) return false;

  const decodedPath = decodeURIComponent(parsed.pathname || "");
  return (
    decodedPath.includes(`/users/${uid}/`) ||
    decodedPath.includes(`/verifications/${uid}/`) ||
    decodedPath.includes(`users/${uid}/`) ||
    decodedPath.includes(`verifications/${uid}/`)
  );
}

/**
 * Server-authoritative Driver Compliance Document Submission.
 * Locks `verificationDocs` & `verificationStatus` out of client Firestore rules and ensures
 * uploading a pending renewal NEVER erases or overrides an existing expired compliance date
 * before an administrator reviews and approves the new document.
 */
export async function submitDriverComplianceDocumentCommand(params: {
  db: any;
  caller: CallerIdentity;
  docType: string;
  fileUrl: string;
  fileName?: string;
  expiryDate?: string;
}) {
  const { db, caller } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable");

  const docType = String(params.docType || "").trim().toLowerCase();
  if (!ALLOWED_DRIVER_DOC_TYPES.has(docType)) {
    throw new BadRequestError("Unsupported driver compliance document type.");
  }

  const fileUrl = String(params.fileUrl || "").trim();
  if (!isValidDriverStorageUrl(fileUrl, caller.uid)) {
    throw new BadRequestError(
      "Document URL must be a verified Firebase Storage upload scoped to your account."
    );
  }

  const fileName = String(params.fileName || "")
    .trim()
    .slice(0, 160);

  let cleanExpiryDate: string | null = null;
  if (params.expiryDate !== undefined && params.expiryDate !== null && String(params.expiryDate).trim() !== "") {
    const rawExpiry = String(params.expiryDate).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawExpiry) || Number.isNaN(Date.parse(`${rawExpiry}T00:00:00Z`))) {
      throw new BadRequestError("expiryDate must be in YYYY-MM-DD format.");
    }
    cleanExpiryDate = rawExpiry;
  }

  const userRef = db.collection("users").doc(caller.uid);
  const userSnap = await userRef.get();
  const exists = userSnap && (typeof userSnap.exists === "function" ? userSnap.exists() : userSnap.exists);
  if (!exists) throw new NotFoundError("Driver profile not found.");

  const userData = (typeof userSnap.data === "function" ? userSnap.data() : userSnap.data) || {};
  const role = String(userData.role || "").toLowerCase();
  const isDriverRole =
    role === "driver" ||
    role === "fleet_driver" ||
    role === "taxi_driver" ||
    userData.isDriver === true ||
    userData.accountType === "driver" ||
    caller.isAdmin === true ||
    caller.admin === true;

  if (!isDriverRole) {
    throw new ForbiddenError("Only driver accounts can submit driver compliance documents.");
  }

  const existingDocs: any[] = Array.isArray(userData.verificationDocs)
    ? [...userData.verificationDocs]
    : [];

  const nowIso = new Date().toISOString();
  const existingIdx = existingDocs.findIndex((d: any) => String(d?.type || "").toLowerCase() === docType);

  let nextDocs: any[];
  if (existingIdx >= 0) {
    const prev = existingDocs[existingIdx] || {};
    const prevStatus = String(prev.status || "").toLowerCase();
    // Anti-bypass: if the existing document is approved or expired, keep its active status & expiryDate
    // completely intact until admin approval, storing the new upload under `pendingRenewal`.
    if (prevStatus === "approved" || prevStatus === "expired" || prev.expiryDate) {
      nextDocs = existingDocs.map((item, idx) =>
        idx === existingIdx
          ? {
              ...item,
              pendingRenewal: {
                fileUrl,
                fileName: fileName || null,
                proposedExpiryDate: cleanExpiryDate,
                submittedAt: nowIso,
                status: "pending",
              },
              rejectionReason: null,
            }
          : item
      );
    } else {
      nextDocs = existingDocs.map((item, idx) =>
        idx === existingIdx
          ? {
              ...item,
              type: docType,
              name: DRIVER_DOC_LABELS[docType] || docType,
              status: "pending",
              fileUrl,
              fileName: fileName || null,
              proposedExpiryDate: cleanExpiryDate,
              submittedAt: nowIso,
              rejectionReason: null,
            }
          : item
      );
    }
  } else {
    nextDocs = [
      ...existingDocs,
      {
        type: docType,
        name: DRIVER_DOC_LABELS[docType] || docType,
        status: "pending",
        fileUrl,
        fileName: fileName || null,
        proposedExpiryDate: cleanExpiryDate,
        submittedAt: nowIso,
        rejectionReason: null,
      },
    ];
  }

  const nextVerificationStatus =
    userData.verificationStatus === "approved" ? "approved" : "pending";

  await userRef.update({
    verificationDocs: nextDocs,
    verificationStatus: nextVerificationStatus,
    hasPendingDocumentRenewal: true,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return {
    success: true,
    docType,
    status: "pending",
    verificationDocs: nextDocs,
  };
}

/**
 * Admin-authoritative review of a driver's compliance document or pending renewal.
 */
export async function reviewDriverComplianceDocumentCommand(params: {
  db: any;
  caller: CallerIdentity;
  driverId: string;
  docType: string;
  decision: "approved" | "rejected";
  rejectionReason?: string;
  expiryDate?: string;
}) {
  const { db, caller } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (caller.isAdmin !== true && caller.admin !== true) {
    throw new ForbiddenError("Only platform administrators can review driver documents.");
  }
  if (!db) throw new BadRequestError("Database backend unavailable");

  const driverId = String(params.driverId || "").trim();
  const docType = String(params.docType || "").trim().toLowerCase();
  if (!driverId) throw new BadRequestError("Missing driverId.");
  if (!ALLOWED_DRIVER_DOC_TYPES.has(docType)) {
    throw new BadRequestError("Unsupported driver compliance document type.");
  }
  if (params.decision !== "approved" && params.decision !== "rejected") {
    throw new BadRequestError("Decision must be 'approved' or 'rejected'.");
  }

  const userRef = db.collection("users").doc(driverId);
  const userSnap = await userRef.get();
  const exists = userSnap && (typeof userSnap.exists === "function" ? userSnap.exists() : userSnap.exists);
  if (!exists) throw new NotFoundError("Driver profile not found.");

  const userData = (typeof userSnap.data === "function" ? userSnap.data() : userSnap.data) || {};
  const existingDocs: any[] = Array.isArray(userData.verificationDocs)
    ? [...userData.verificationDocs]
    : [];

  const targetIdx = existingDocs.findIndex((d: any) => String(d?.type || "").toLowerCase() === docType);
  if (targetIdx < 0) {
    throw new NotFoundError("Submitted compliance document not found for this driver.");
  }

  const targetDoc = existingDocs[targetIdx];
  const pendingRenewal = targetDoc?.pendingRenewal;
  const approvedExpiry =
    params.expiryDate && /^\d{4}-\d{2}-\d{2}$/.test(params.expiryDate.trim())
      ? params.expiryDate.trim()
      : pendingRenewal?.proposedExpiryDate ||
        targetDoc?.proposedExpiryDate ||
        new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  const nowIso = new Date().toISOString();
  const updatedDocs = existingDocs.map((item, idx) => {
    if (idx !== targetIdx) return item;
    if (params.decision === "approved") {
      return {
        ...item,
        type: docType,
        name: DRIVER_DOC_LABELS[docType] || docType,
        status: "approved",
        fileUrl: pendingRenewal?.fileUrl || item.fileUrl,
        fileName: pendingRenewal?.fileName ?? item.fileName ?? null,
        expiryDate: approvedExpiry,
        reviewedAt: nowIso,
        reviewedBy: caller.uid,
        rejectionReason: null,
        pendingRenewal: null,
      };
    }
    // Rejected: if it was a pending renewal on an existing record, keep existing status & record rejection
    if (pendingRenewal) {
      return {
        ...item,
        pendingRenewal: null,
        rejectionReason: String(params.rejectionReason || "Renewal document rejected").trim().slice(0, 300),
        reviewedAt: nowIso,
        reviewedBy: caller.uid,
      };
    }
    return {
      ...item,
      status: "rejected",
      rejectionReason: String(params.rejectionReason || "Document rejected").trim().slice(0, 300),
      reviewedAt: nowIso,
      reviewedBy: caller.uid,
    };
  });

  const stillHasPending = updatedDocs.some(
    (d: any) => d?.status === "pending" || d?.pendingRenewal?.status === "pending"
  );

  const updatePayload: Record<string, any> = {
    verificationDocs: updatedDocs,
    hasPendingDocumentRenewal: stillHasPending,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  if (params.decision === "approved") {
    if (docType === "insurance") {
      updatePayload.insuranceExpiry = approvedExpiry;
      updatePayload["insurance.expiryDate"] = approvedExpiry;
    } else if (docType === "mot") {
      updatePayload.motExpiry = approvedExpiry;
    } else if (docType === "phv_license") {
      updatePayload.phvLicenseExpiry = approvedExpiry;
    } else if (docType === "dvla_license") {
      updatePayload.dvlaLicenseExpiry = approvedExpiry;
    }
  }

  await userRef.update(updatePayload);

  try {
    const auditCol = db.collection("admin_audit_logs");
    const auditPayload = {
      action: params.decision === "approved" ? "DRIVER_DOC_APPROVED" : "DRIVER_DOC_REJECTED",
      adminUid: caller.uid,
      adminEmail: caller.email || null,
      driverId,
      docType,
      expiryDate: params.decision === "approved" ? approvedExpiry : null,
      rejectionReason: params.decision === "rejected" ? String(params.rejectionReason || "") : null,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (auditCol && typeof auditCol.doc === "function") {
      await auditCol.doc(`driver_doc_${driverId}_${docType}_${Date.now()}`).set(auditPayload);
    } else if (auditCol && typeof auditCol.add === "function") {
      await auditCol.add(auditPayload);
    }
  } catch {
    // Non-fatal
  }

  return {
    success: true,
    driverId,
    docType,
    decision: params.decision,
    expiryDate: params.decision === "approved" ? approvedExpiry : null,
  };
}


