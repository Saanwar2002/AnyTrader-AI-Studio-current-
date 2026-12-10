/**
 * AnyRoller 3-Way Terminal Synchronization Engine
 *
 * Server-authoritative commands keeping Passenger Terminal, Driver Terminal,
 * and Admin Control Center strictly synchronized in real time:
 * 1. `executeAdminSetUserSuspensionCommand`: Immediate account lock with pre-pickup
 *    reassignment/cancellation and safe in-progress trip completion grace lock.
 * 2. `executeUpdateRideBlocklistCommand`: Bidirectional Passenger <-> Driver block/unblock
 *    with Admin unblock override and strict 200-entry cap.
 * 3. `executeAdminManualDispatchCommand`: Atomic admin manual ride dispatch with
 *    eligibility, suspension, and mutual-block enforcement + urgent FCM wake push.
 * 4. `computeLiveDemandZonesAndSurge`: Single authoritative live surge & demand-zone
 *    engine shared by `/api/rides/demand-zones`, `/api/rides/create`, and `/api/rides/:rideId/passenger-update`.
 * 5. `executeCreateSosAlertCommand` & `executeUpdateSosAlertCommand`: Live SOS incident
 *    creation (passenger & driver) and Admin acknowledgement/resolution workflow.
 * 6. `executeListAnyRollerUsersCommand`: Role-filtered Admin Riders & Drivers roster API
 *    with live mutual-block metadata (eliminates 100-user mixed-product truncation).
 */

import admin from "firebase-admin";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from "./httpErrors.ts";
import { assertAuthoritativeDriverEligibility } from "./driverAuthorization.ts";
import { dispatchAuthoritativeFcmPush } from "./notificationEngine.ts";
import {
  haversineMilesBetween,
  loadRidesFareConfig,
  type RidesFareConfig,
} from "./rideFareCalculator.ts";
import {
  MAX_MUTUAL_BLOCKLIST_ENTRIES,
  areUsersMutuallyBlocked,
  isUserAccountSuspended,
  normalizeUidList,
} from "../lib/rideAccountGuards.ts";
import { matchPickupToDemandZone } from "../lib/anyrollerVehicleAndFare.ts";
import { suspendOrDeleteAccount } from "./accountLifecycle.ts";

const RIDE_OFFER_CHANNEL_ID = "ride_offers_urgent";
const RIDE_UPDATES_CHANNEL_ID = "ride_chat_updates";

const PRE_PICKUP_STATUSES = new Set(["pending", "searching", "offered", "accepted", "arrived"]);
const ACTIVE_RIDE_STATUSES = ["pending", "searching", "offered", "accepted", "arrived", "in_progress"];

export interface SyncCallerContext {
  uid: string;
  email?: string;
  isAdmin?: boolean;
  admin?: boolean;
  [key: string]: any;
}

function isCallerAdmin(caller: SyncCallerContext | null | undefined): boolean {
  return Boolean(caller && (caller.isAdmin === true || caller.admin === true));
}

function parseTimestampMs(value: any): number | null {
  if (!value) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value?.toMillis === "function") {
    const ms = value.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value?._seconds === "number") return value._seconds * 1000;
  if (typeof value?.seconds === "number") return value.seconds * 1000;
  if (value instanceof Date) return value.getTime();
  return null;
}

/**
 * 1. Server-Authoritative Admin User Suspension / Reactivation Command.
 *
 * Policy (Owner-approved):
 * - Lock immediately across live sessions (`isDisabled`, `isSuspended`, `accountStatus`).
 * - Pre-pickup rides (`pending`, `searching`, `offered`, `accepted`, `arrived`):
 *   - Driver suspended: atomically reset ride back to `pending`, clear assignment, add driver to
 *     `declinedDriverIds`, clear `live_tracking/{passengerId}.driverId`, and notify passenger.
 *   - Passenger suspended: atomically cancel ride (`cancelledBy: "admin"`), free driver tracking/status,
 *     and notify driver.
 * - Already `in_progress` ride: allow trip to complete safely to drop-off & settlement, stamping
 *   `pendingLockAfterActiveRide: true` so full offline lock engages immediately upon ride completion.
 * - Drivers with NO `in_progress` ride are immediately forced offline in `live_tracking` & `driver_status`.
 */
export async function executeAdminSetUserSuspensionCommand(params: {
  db: any;
  caller: SyncCallerContext;
  targetUid: string;
  suspend: boolean;
  reason?: string;
  messagingClient?: any;
}): Promise<{
  success: true;
  targetUid: string;
  suspended: boolean;
  pendingLockAfterActiveRide: boolean;
  reassignedRideIds: string[];
  cancelledRideIds: string[];
  inProgressRideIds: string[];
}> {
  const { db, caller, targetUid, suspend, reason, messagingClient } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!isCallerAdmin(caller)) {
    throw new ForbiddenError("Admin privileges are required to change account suspension status.");
  }
  if (!db) throw new BadRequestError("Database backend unavailable.");
  const cleanTargetUid = String(targetUid || "").trim();
  if (!cleanTargetUid) throw new BadRequestError("Valid targetUid is required.");
  if (cleanTargetUid === caller.uid && suspend) {
    throw new BadRequestError("Admins cannot suspend their own account.");
  }

  const cleanReason =
    typeof reason === "string" && reason.trim()
      ? reason.trim().slice(0, 240)
      : suspend
        ? "Suspended by AnyRoller Admin"
        : "Reactivated by AnyRoller Admin";

  const userRef = db.collection("users").doc(cleanTargetUid);
  const userSnap = await userRef.get();
  const userExists = userSnap && (typeof userSnap.exists === "function" ? userSnap.exists() : userSnap.exists);
  if (!userExists) {
    throw new NotFoundError("Target user account not found.");
  }
  const userData = (typeof userSnap.data === "function" ? userSnap.data() : userSnap.data) || {};

  const reassignedRideIds: string[] = [];
  const cancelledRideIds: string[] = [];
  const inProgressRideIds: string[] = [];
  const postCommitPushes: Array<{
    recipientId: string;
    rideId: string;
    title: string;
    body: string;
    eventType: string;
  }> = [];

  if (!suspend) {
    await userRef.set(
      {
        isDisabled: false,
        disabled: false,
        isSuspended: false,
        suspended: false,
        accountStatus: "active",
        pendingLockAfterActiveRide: false,
        reactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
        reactivatedBy: caller.uid,
        suspensionReason: admin.firestore.FieldValue.delete(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    try {
      await db.collection("admin_audit_logs").doc().set({
        action: "USER_REACTIVATED",
        actorUid: caller.uid,
        targetUid: cleanTargetUid,
        reason: cleanReason,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch {
      // Non-fatal audit write
    }

    return {
      success: true,
      targetUid: cleanTargetUid,
      suspended: false,
      pendingLockAfterActiveRide: false,
      reassignedRideIds,
      cancelledRideIds,
      inProgressRideIds,
    };
  }

  // Locate any active rides involving targetUid (as driver OR passenger)
  const rideDocMap = new Map<string, { ref: any; data: Record<string, any>; role: "driver" | "passenger" }>();
  const querySpecs: Array<{ field: string; role: "driver" | "passenger" }> = [
    { field: "driverId", role: "driver" },
    { field: "assignedDriverId", role: "driver" },
    { field: "passengerId", role: "passenger" },
    { field: "riderId", role: "passenger" },
  ];

  for (const spec of querySpecs) {
    try {
      const q = db
        .collection("ride_requests")
        .where(spec.field, "==", cleanTargetUid)
        .where("status", "in", ACTIVE_RIDE_STATUSES);
      const snap = await (typeof q.limit === "function" ? q.limit(20) : q).get();
      for (const d of snap?.docs || []) {
        const data = (typeof d.data === "function" ? d.data() : d.data) || {};
        if (!rideDocMap.has(d.id)) {
          rideDocMap.set(d.id, { ref: d.ref, data, role: spec.role });
        }
      }
    } catch {
      // In minimal unit mocks or when composite index is absent, fall back cleanly to single equality filter
      try {
        const snap = await db.collection("ride_requests").where(spec.field, "==", cleanTargetUid).get();
        for (const d of snap?.docs || []) {
          const data = (typeof d.data === "function" ? d.data() : d.data) || {};
          if (ACTIVE_RIDE_STATUSES.includes(String(data.status || "").toLowerCase()) && !rideDocMap.has(d.id)) {
            rideDocMap.set(d.id, { ref: d.ref, data, role: spec.role });
          }
        }
      } catch {
        // Ignore unavailable query in minimal test doubles
      }
    }
  }

  // Handle every active ride according to owner-approved policy
  for (const [rideId, entry] of rideDocMap.entries()) {
    const status = String(entry.data.status || "").toLowerCase();
    if (status === "in_progress") {
      inProgressRideIds.push(rideId);
      continue;
    }
    if (!PRE_PICKUP_STATUSES.has(status)) continue;

    if (entry.role === "driver") {
      const passengerId = String(entry.data.passengerId || entry.data.riderId || entry.data.userId || "").trim();
      await db.runTransaction(async (tx: any) => {
        const freshSnap = await tx.get(entry.ref);
        const exists = freshSnap && (typeof freshSnap.exists === "function" ? freshSnap.exists() : freshSnap.exists);
        if (!exists) return;
        const fresh = (typeof freshSnap.data === "function" ? freshSnap.data() : freshSnap.data) || {};
        const freshStatus = String(fresh.status || "").toLowerCase();
        if (!PRE_PICKUP_STATUSES.has(freshStatus)) return;
        if (fresh.driverId !== cleanTargetUid && fresh.assignedDriverId !== cleanTargetUid) return;

        const existingDeclined = Array.from(
          new Set([
            ...(Array.isArray(fresh.declinedDriverIds) ? fresh.declinedDriverIds : []),
            ...(Array.isArray(fresh.declinedBy) ? fresh.declinedBy : []),
            cleanTargetUid,
          ])
        ).slice(0, 100);

        tx.update(entry.ref, {
          status: "pending",
          driverId: admin.firestore.FieldValue.delete(),
          assignedDriverId: admin.firestore.FieldValue.delete(),
          driverName: admin.firestore.FieldValue.delete(),
          driverPhone: admin.firestore.FieldValue.delete(),
          vehicleInfo: admin.firestore.FieldValue.delete(),
          vehiclePlate: admin.firestore.FieldValue.delete(),
          offerExpiresAt: admin.firestore.FieldValue.delete(),
          offerExpiresAtMs: admin.firestore.FieldValue.delete(),
          declinedDriverIds: existingDeclined,
          declinedBy: existingDeclined,
          reassignedReason: "Assigned driver suspended by dispatch",
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        if (passengerId) {
          tx.set(
            db.collection("live_tracking").doc(`passenger_${rideId}`),
            {
              driverId: admin.firestore.FieldValue.delete(),
              activeRideId: admin.firestore.FieldValue.delete(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
          tx.set(
            db.collection("live_tracking").doc(passengerId),
            {
              driverId: admin.firestore.FieldValue.delete(),
              activeRideId: admin.firestore.FieldValue.delete(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
      });

      reassignedRideIds.push(rideId);
      if (passengerId) {
        postCommitPushes.push({
          recipientId: passengerId,
          rideId,
          title: "Finding a New Driver",
          body: "Your previously assigned driver is no longer available. We are matching a new driver now.",
          eventType: "ride_reassigned_admin",
        });
      }
    } else {
      // Target is passenger on a pre-pickup ride -> cancel ride cleanly & free driver
      const assignedDriverId = String(entry.data.driverId || entry.data.assignedDriverId || "").trim();
      await db.runTransaction(async (tx: any) => {
        const freshSnap = await tx.get(entry.ref);
        const exists = freshSnap && (typeof freshSnap.exists === "function" ? freshSnap.exists() : freshSnap.exists);
        if (!exists) return;
        const fresh = (typeof freshSnap.data === "function" ? freshSnap.data() : freshSnap.data) || {};
        const freshStatus = String(fresh.status || "").toLowerCase();
        if (!PRE_PICKUP_STATUSES.has(freshStatus)) return;

        tx.update(entry.ref, {
          status: "cancelled",
          cancelledBy: "admin",
          cancellationReason: "Passenger account suspended by dispatch",
          cancellationFee: 0,
          cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        tx.set(
          db.collection("live_tracking").doc(`passenger_${rideId}`),
          {
            driverId: admin.firestore.FieldValue.delete(),
            activeRideId: admin.firestore.FieldValue.delete(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        tx.set(
          db.collection("live_tracking").doc(cleanTargetUid),
          {
            driverId: admin.firestore.FieldValue.delete(),
            activeRideId: admin.firestore.FieldValue.delete(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );

        if (assignedDriverId) {
          tx.set(
            db.collection("live_tracking").doc(assignedDriverId),
            {
              status: "available",
              activeRideId: admin.firestore.FieldValue.delete(),
              passengerId: admin.firestore.FieldValue.delete(),
              riderId: admin.firestore.FieldValue.delete(),
              dropoffLat: null,
              dropoffLng: null,
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
          tx.set(
            db.collection("driver_status").doc(assignedDriverId),
            {
              isBusy: false,
              status: "online",
              currentRideId: admin.firestore.FieldValue.delete(),
              pendingRideId: admin.firestore.FieldValue.delete(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
      });

      cancelledRideIds.push(rideId);
      if (assignedDriverId) {
        postCommitPushes.push({
          recipientId: assignedDriverId,
          rideId,
          title: "Ride Cancelled by Dispatch",
          body: "This ride request was cancelled by dispatch. You are available for new rides.",
          eventType: "ride_cancelled_admin",
        });
      }
    }
  }

  const hasInProgressRide = inProgressRideIds.length > 0;
  const isDriverAccount =
    userData.isDriver === true ||
    userData.role === "driver" ||
    userData.role === "fleet_driver" ||
    userData.role === "taxi_driver" ||
    userData.accountType === "driver";

  // Stamp suspension flags onto users/{targetUid}
  await userRef.set(
    {
      isDisabled: true,
      disabled: true,
      isSuspended: true,
      suspended: true,
      accountStatus: "suspended",
      pendingLockAfterActiveRide: hasInProgressRide,
      suspendedAt: admin.firestore.FieldValue.serverTimestamp(),
      suspendedBy: caller.uid,
      suspensionReason: cleanReason,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  // Force suspended driver offline immediately unless finishing an active in_progress trip safely
  if (isDriverAccount && !hasInProgressRide) {
    await Promise.all([
      db.collection("live_tracking").doc(cleanTargetUid).set(
        {
          driverId: cleanTargetUid,
          isOnline: false,
          status: "offline",
          activeRideId: admin.firestore.FieldValue.delete(),
          passengerId: admin.firestore.FieldValue.delete(),
          riderId: admin.firestore.FieldValue.delete(),
          queuedRideId: admin.firestore.FieldValue.delete(),
          queuedPassengerId: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      ),
      db.collection("driver_status").doc(cleanTargetUid).set(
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
      ),
    ]);
  }

  // Send non-fatal counterparty notifications
  for (const push of postCommitPushes) {
    try {
      await dispatchAuthoritativeFcmPush(db, messagingClient, {
        recipientId: push.recipientId,
        title: push.title,
        body: push.body,
        channelId: RIDE_UPDATES_CHANNEL_ID,
        eventType: push.eventType,
        data: {
          type: push.eventType,
          rideId: push.rideId,
        },
      });
    } catch {
      // Non-fatal push
    }
  }

  try {
    await db.collection("admin_audit_logs").doc().set({
      action: "USER_SUSPENDED",
      actorUid: caller.uid,
      targetUid: cleanTargetUid,
      reason: cleanReason,
      pendingLockAfterActiveRide: hasInProgressRide,
      reassignedRideIds,
      cancelledRideIds,
      inProgressRideIds,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch {
    // Non-fatal audit log
  }

  return {
    success: true,
    targetUid: cleanTargetUid,
    suspended: true,
    pendingLockAfterActiveRide: hasInProgressRide,
    reassignedRideIds,
    cancelledRideIds,
    inProgressRideIds,
  };
}

/**
 * 2. Server-Authoritative Bidirectional Ride Blocklist Command.
 *
 * - Passengers can block/unblock drivers (`users/{ownerUid}.blockedDrivers`).
 * - Drivers can block/unblock passengers (`users/{ownerUid}.blockedPassengers`).
 * - Admins can unblock (or block) on behalf of any `ownerUid`.
 */
export async function executeUpdateRideBlocklistCommand(params: {
  db: any;
  caller: SyncCallerContext;
  targetUid: string;
  direction: "passenger_blocks_driver" | "driver_blocks_passenger";
  action: "block" | "unblock";
  ownerUid?: string;
}): Promise<{
  success: true;
  ownerUid: string;
  targetUid: string;
  field: "blockedDrivers" | "blockedPassengers";
  action: "block" | "unblock";
  blocklist: string[];
}> {
  const { db, caller, targetUid, direction, action } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable.");

  const isAdmin = isCallerAdmin(caller);
  const cleanTargetUid = String(targetUid || "").trim();
  if (!cleanTargetUid) throw new BadRequestError("Valid targetUid is required.");

  if (direction !== "passenger_blocks_driver" && direction !== "driver_blocks_passenger") {
    throw new BadRequestError("Invalid block direction.");
  }
  if (action !== "block" && action !== "unblock") {
    throw new BadRequestError("Invalid block action (must be 'block' or 'unblock').");
  }

  const requestedOwnerUid = String(params.ownerUid || caller.uid).trim();
  if (requestedOwnerUid !== caller.uid && !isAdmin) {
    throw new ForbiddenError("You can only manage your own ride blocklist.");
  }
  if (requestedOwnerUid === cleanTargetUid) {
    throw new BadRequestError("You cannot block your own account.");
  }

  const field: "blockedDrivers" | "blockedPassengers" =
    direction === "passenger_blocks_driver" ? "blockedDrivers" : "blockedPassengers";

  const ownerRef = db.collection("users").doc(requestedOwnerUid);

  const updatedList = await db.runTransaction(async (tx: any) => {
    const ownerSnap = await tx.get(ownerRef);
    const exists = ownerSnap && (typeof ownerSnap.exists === "function" ? ownerSnap.exists() : ownerSnap.exists);
    if (!exists) {
      throw new NotFoundError("Account record not found.");
    }
    const ownerData = (typeof ownerSnap.data === "function" ? ownerSnap.data() : ownerSnap.data) || {};
    const current = normalizeUidList(ownerData[field], MAX_MUTUAL_BLOCKLIST_ENTRIES);

    let next: string[];
    if (action === "block") {
      if (!current.includes(cleanTargetUid) && current.length >= MAX_MUTUAL_BLOCKLIST_ENTRIES) {
        throw new BadRequestError(
          `Blocklist limit reached (${MAX_MUTUAL_BLOCKLIST_ENTRIES} users). Unblock someone before adding another.`
        );
      }
      next = Array.from(new Set([...current, cleanTargetUid])).slice(0, MAX_MUTUAL_BLOCKLIST_ENTRIES);
    } else {
      next = current.filter((uid) => uid !== cleanTargetUid);
    }

    const patch: Record<string, any> = {
      [field]: next,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    // If a passenger blocks a driver, also remove that driver from preferredDrivers (supports strings and { uid } objects)
    if (action === "block" && field === "blockedDrivers" && Array.isArray(ownerData.preferredDrivers)) {
      const nextPreferred = ownerData.preferredDrivers.filter((entry: any) => {
        if (typeof entry === "string") return entry !== cleanTargetUid;
        if (entry && typeof entry === "object" && typeof entry.uid === "string") {
          return entry.uid !== cleanTargetUid;
        }
        return true;
      });
      if (nextPreferred.length !== ownerData.preferredDrivers.length) {
        patch.preferredDrivers = nextPreferred;
      }
    }

    tx.update(ownerRef, patch);
    return next;
  });

  return {
    success: true,
    ownerUid: requestedOwnerUid,
    targetUid: cleanTargetUid,
    field,
    action,
    blocklist: updatedList,
  };
}

/**
 * 3. Server-Authoritative Admin Manual Ride Dispatch Command.
 *
 * Replaces broken client-side `DispatchEngine.tsx` writes (`offerTimeoutSeconds` undefined crash)
 * and broken `RidesCommandCenter.tsx` calls to `/api/rides/accept` with Admin UID.
 */
export async function executeAdminManualDispatchCommand(params: {
  db: any;
  caller: SyncCallerContext;
  rideId: string;
  driverId: string;
  messagingClient?: any;
  nowMs?: number;
}): Promise<{
  success: true;
  rideId: string;
  driverId: string;
  driverName: string;
  offerExpiresAt: string;
  offerExpiresAtMs: number;
  timeoutSeconds: number;
}> {
  const { db, caller, rideId, driverId, messagingClient } = params;
  const nowMs = params.nowMs ?? Date.now();
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!isCallerAdmin(caller)) {
    throw new ForbiddenError("Admin privileges are required to manually dispatch rides.");
  }
  if (!db) throw new BadRequestError("Database backend unavailable.");

  const cleanRideId = String(rideId || "").trim();
  const cleanDriverId = String(driverId || "").trim();
  if (!cleanRideId || !cleanDriverId) {
    throw new BadRequestError("Valid rideId and driverId are required.");
  }

  const ridesConfig = await loadRidesFareConfig(db);
  const timeoutSeconds = Math.max(
    5,
    Math.min(60, Math.round(Number(ridesConfig.dispatchTimeoutSeconds || 15)))
  );
  const offerExpiresAtMs = nowMs + timeoutSeconds * 1000;
  const offerExpiresAt = new Date(offerExpiresAtMs).toISOString();

  const rideRef = db.collection("ride_requests").doc(cleanRideId);
  const driverUserRef = db.collection("users").doc(cleanDriverId);
  const driverStatusRef = db.collection("driver_status").doc(cleanDriverId);

  const txResult = await db.runTransaction(async (tx: any) => {
    const [rideSnap, driverSnap] = await Promise.all([tx.get(rideRef), tx.get(driverUserRef)]);

    const rideExists = rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
    if (!rideExists) throw new NotFoundError("Ride request not found.");

    const rideData = (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};
    const status = String(rideData.status || "").toLowerCase();
    if (!["pending", "searching", "offered"].includes(status) || rideData.driverId) {
      throw new ConflictError(`Ride cannot be manually dispatched from status '${status}'.`);
    }

    const driverExists =
      driverSnap && (typeof driverSnap.exists === "function" ? driverSnap.exists() : driverSnap.exists);
    const driverData = driverExists
      ? (typeof driverSnap.data === "function" ? driverSnap.data() : driverSnap.data) || {}
      : null;

    assertAuthoritativeDriverEligibility(driverData, cleanDriverId, nowMs);

    const passengerId = String(rideData.passengerId || rideData.riderId || rideData.userId || "").trim();
    if (passengerId && passengerId === cleanDriverId) {
      throw new BadRequestError("Cannot dispatch a ride to the same user who booked it.");
    }

    let passengerData: Record<string, any> | null = null;
    if (passengerId) {
      const passengerSnap = await tx.get(db.collection("users").doc(passengerId));
      const pExists =
        passengerSnap &&
        (typeof passengerSnap.exists === "function" ? passengerSnap.exists() : passengerSnap.exists);
      if (pExists) {
        passengerData =
          (typeof passengerSnap.data === "function" ? passengerSnap.data() : passengerSnap.data) || {};
      }
    }

    if (isUserAccountSuspended(passengerData)) {
      throw new ConflictError("Cannot dispatch ride: passenger account is suspended.");
    }

    if (
      areUsersMutuallyBlocked({
        passengerData,
        driverData,
        passengerId,
        driverId: cleanDriverId,
      })
    ) {
      throw new ForbiddenError(
        "Cannot dispatch to this driver: an active block exists between the passenger and driver."
      );
    }

    const previousOfferedDriverId =
      rideData.status === "offered" &&
      typeof rideData.assignedDriverId === "string" &&
      rideData.assignedDriverId.trim() &&
      rideData.assignedDriverId.trim() !== cleanDriverId
        ? rideData.assignedDriverId.trim()
        : null;

    const existingOffered = Array.isArray(rideData.offeredDriverIds) ? rideData.offeredDriverIds : [];
    const mergedOffered = Array.from(new Set([...existingOffered, cleanDriverId])).slice(0, 100);

    tx.update(rideRef, {
      status: "offered",
      assignedDriverId: cleanDriverId,
      offerExpiresAt,
      offerExpiresAtMs,
      dispatchMode: "admin_manual",
      manualDispatchedBy: caller.uid,
      manualAllocationDispatchedAt: admin.firestore.FieldValue.serverTimestamp(),
      lastOfferDispatchAt: admin.firestore.FieldValue.serverTimestamp(),
      lastOfferDispatchAtMs: nowMs,
      offeredDriverIds: mergedOffered,
      dispatchAttempts: admin.firestore.FieldValue.increment(1),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    tx.set(
      driverStatusRef,
      {
        pendingRideId: cleanRideId,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    if (previousOfferedDriverId) {
      tx.set(
        db.collection("driver_status").doc(previousOfferedDriverId),
        {
          pendingRideId: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }

    const driverName =
      driverData?.displayName ||
      driverData?.name ||
      [driverData?.firstName, driverData?.lastName].filter(Boolean).join(" ").trim() ||
      "Driver";

    return { rideData, driverName };
  });

  // Fire urgent FCM offer push so driver terminal wakes immediately
  try {
    const fareEstimateNum = Number(txResult.rideData.fareEstimate ?? txResult.rideData.estimatedFare ?? 0);
    const fareStr = Number.isFinite(fareEstimateNum) && fareEstimateNum > 0 ? fareEstimateNum.toFixed(2) : "";
    const pickupShort = String(txResult.rideData.pickupAddress || txResult.rideData.pickup || "Pickup").slice(0, 80);
    const dropoffShort = String(txResult.rideData.dropoffAddress || txResult.rideData.dropoff || "Destination").slice(0, 80);
    await dispatchAuthoritativeFcmPush(db, messagingClient, {
      recipientId: cleanDriverId,
      title: fareStr ? `Direct Dispatch Offer — £${fareStr}` : "Direct Dispatch Ride Offer",
      body: `${pickupShort} → ${dropoffShort}`,
      channelId: RIDE_OFFER_CHANNEL_ID,
      eventType: "ride_offer",
      data: {
        type: "ride_offer",
        rideId: cleanRideId,
        pickupAddress: pickupShort,
        dropoffAddress: dropoffShort,
        pickupLat: String(txResult.rideData.pickupLat ?? ""),
        pickupLng: String(txResult.rideData.pickupLng ?? ""),
        dropoffLat: String(txResult.rideData.dropoffLat ?? ""),
        dropoffLng: String(txResult.rideData.dropoffLng ?? ""),
        fareEstimate: fareStr,
        dispatchMode: "admin_manual",
        offeredAtMs: String(nowMs),
        expiresAtMs: String(offerExpiresAtMs),
        route: `/driver-terminal?rideId=${encodeURIComponent(cleanRideId)}`,
      },
    });
  } catch {
    // Non-fatal push
  }

  return {
    success: true,
    rideId: cleanRideId,
    driverId: cleanDriverId,
    driverName: txResult.driverName,
    offerExpiresAt,
    offerExpiresAtMs,
    timeoutSeconds,
  };
}

export interface LiveDemandZone {
  lat: number;
  lng: number;
  radius: number;
  intensity: "high" | "medium" | "low";
  label: string;
  surgeMultiplier: number;
  maxWaitTimeMins: number;
  waitWarning: boolean;
  extraFee: number;
  isFixedModel: boolean;
  uiColor: string;
  uiOpacity: number;
}

export interface ComputedSurgeResolution {
  surgeEnabled: boolean;
  surgeModel: "fixed" | "multiplier";
  surgeMultiplier: number;
  surgeFixedAmount: number;
  matchedZone: LiveDemandZone | null;
  zones: LiveDemandZone[];
}

/**
 * 4. Single Authoritative Live Demand Zone & Surge Calculator.
 *
 * Shared by:
 * - `GET /api/rides/demand-zones`
 * - `executeCreateRideBookingCommand` (eliminating client-spoofable surge bypass!)
 * - `executePassengerUpdateRideCommand`
 */
export async function computeLiveDemandZonesAndSurge(params: {
  db: any;
  ridesConfig?: RidesFareConfig;
  pickupLat?: number | null;
  pickupLng?: number | null;
  nowMs?: number;
}): Promise<ComputedSurgeResolution> {
  const { db, pickupLat, pickupLng } = params;
  const nowMs = params.nowMs ?? Date.now();
  const ridesConfig = params.ridesConfig || (await loadRidesFareConfig(db));

  const surgeEnabled = ridesConfig.surgeEnabled !== false;
  const surgeModel: "fixed" | "multiplier" =
    ridesConfig.surgeModel === "multiplier" ? "multiplier" : "fixed";
  const isFixedModel = surgeModel === "fixed";
  const rules = ridesConfig.surgeRules;

  if (!db || !surgeEnabled) {
    return {
      surgeEnabled: false,
      surgeModel,
      surgeMultiplier: 1.0,
      surgeFixedAmount: 0,
      matchedZone: null,
      zones: [],
    };
  }

  let pendingRides: any[] = [];
  let onlineDrivers: any[] = [];
  try {
    const ridesQ = db
      .collection("ride_requests")
      .where("status", "in", ["pending", "searching", "offered"]);
    const driversQ = db.collection("live_tracking").where("isOnline", "==", true);

    const [ridesSnap, driversSnap] = await Promise.all([
      (typeof ridesQ.limit === "function" ? ridesQ.limit(200) : ridesQ).get(),
      (typeof driversQ.limit === "function" ? driversQ.limit(200) : driversQ).get(),
    ]);
    pendingRides = (ridesSnap?.docs || []).map((d: any) =>
      typeof d.data === "function" ? d.data() : d.data || {}
    );
    onlineDrivers = (driversSnap?.docs || []).map((d: any) =>
      typeof d.data === "function" ? d.data() : d.data || {}
    );
  } catch (err: any) {
    if (err?.code === 7 || String(err?.message || "").includes("PERMISSION_DENIED")) {
      return {
        surgeEnabled,
        surgeModel,
        surgeMultiplier: 1.0,
        surgeFixedAmount: 0,
        matchedZone: null,
        zones: [],
      };
    }
    // In minimal unit mocks without composite/in queries, fail closed to 0 surge cleanly
    return {
      surgeEnabled,
      surgeModel,
      surgeMultiplier: 1.0,
      surgeFixedAmount: 0,
      matchedZone: null,
      zones: [],
    };
  }

  const SCHEDULED_SURGE_WINDOW_MS = 25 * 60 * 1000;
  const STALE_RIDE_SURGE_MAX_AGE_MS = 4 * 60 * 60 * 1000;
  const DRIVER_SUPPLY_HEARTBEAT_MAX_AGE_MS = 10 * 60 * 1000;

  const hotSpots = new Map<string, { rideCount: number; lat: number; lng: number; rides: any[] }>();
  for (const ride of pendingRides) {
    // Exclude future pre-booked scheduled rides (>25m in the future) so they never trigger false red surge
    const rawSched = ride.scheduledTime ?? ride.scheduledFor ?? ride.scheduledAt;
    if (rawSched !== null && rawSched !== undefined && rawSched !== "") {
      const schedMs = parseTimestampMs(rawSched);
      if (schedMs && schedMs - nowMs > SCHEDULED_SURGE_WINDOW_MS) {
        continue;
      }
    }
    // Exclude stale abandoned requests (>4 hours old)
    const createdAtMs = parseTimestampMs(ride.createdAt);
    if (createdAtMs && createdAtMs > 0 && nowMs - createdAtMs > STALE_RIDE_SURGE_MAX_AGE_MS) {
      continue;
    }

    const lat = Number(ride.pickupLat);
    const lng = Number(ride.pickupLng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
      const gridLat = Math.round(lat * 50) / 50;
      const gridLng = Math.round(lng * 50) / 50;
      const key = `${gridLat},${gridLng}`;
      if (!hotSpots.has(key)) {
        hotSpots.set(key, { rideCount: 0, lat: gridLat, lng: gridLng, rides: [] });
      }
      const spot = hotSpots.get(key)!;
      spot.rideCount += 1;
      spot.rides.push(ride);
    }
  }

  // Only count FREE, online, non-break, non-last-job, fresh-heartbeat drivers as available supply
  const freeOnlineDrivers = onlineDrivers.filter((driver) => {
    if (driver.isOnline !== true) return false;
    if (driver.onBreak === true) return false;
    if (driver.isLastJob === true || driver.lastJobMode === true) return false;
    const status = String(driver.status || "available").toLowerCase();
    if (status === "on_ride" || status === "busy" || status === "offline") return false;
    const hbMs =
      parseTimestampMs(driver.lastHeartbeatAtMs) ??
      parseTimestampMs(driver.updatedAt) ??
      parseTimestampMs(driver.lastUpdated);
    if (hbMs && hbMs > 0 && nowMs - hbMs > DRIVER_SUPPLY_HEARTBEAT_MAX_AGE_MS) {
      return false;
    }
    return true;
  });

  const highRatioThreshold =
    Number.isFinite(Number(rules.highRatioThreshold)) && Number(rules.highRatioThreshold) > 0
      ? Number(rules.highRatioThreshold)
      : 3.0;
  const mediumRatioThreshold =
    Number.isFinite(Number(rules.mediumRatioThreshold)) && Number(rules.mediumRatioThreshold) > 0
      ? Number(rules.mediumRatioThreshold)
      : 2.0;
  const lowRatioThreshold =
    Number.isFinite(Number(rules.lowRatioThreshold)) && Number(rules.lowRatioThreshold) > 0
      ? Number(rules.lowRatioThreshold)
      : 1.0;

  const zones: LiveDemandZone[] = [];
  hotSpots.forEach((spot) => {
    let nearbyFreeDrivers = 0;
    for (const driver of freeOnlineDrivers) {
      const dLat = Number(driver.lat);
      const dLng = Number(driver.lng);
      if (Number.isFinite(dLat) && Number.isFinite(dLng)) {
        if (haversineMilesBetween(spot.lat, spot.lng, dLat, dLng) <= 3) {
          nearbyFreeDrivers += 1;
        }
      }
    }

    let maxWaitTimeMins = 0;
    for (const r of spot.rides) {
      const createdAtMs = parseTimestampMs(r.createdAt);
      if (createdAtMs && createdAtMs > 0) {
        const waitMins = Math.max(0, (nowMs - createdAtMs) / 60000);
        if (waitMins > maxWaitTimeMins) maxWaitTimeMins = waitMins;
      }
    }

    const ratio = nearbyFreeDrivers > 0 ? spot.rideCount / nearbyFreeDrivers : spot.rideCount;
    let intensity: "high" | "medium" | "low" | null = null;
    let multiplier = 1.0;
    let extraFee = 0.0;

    if (spot.rideCount >= 2) {
      if (maxWaitTimeMins >= rules.highWaitMins || ratio >= highRatioThreshold) {
        intensity = "high";
        multiplier = rules.highMultiplier;
        extraFee = rules.highFee;
      } else if (maxWaitTimeMins >= rules.mediumWaitMins || ratio >= mediumRatioThreshold) {
        intensity = "medium";
        multiplier = rules.mediumMultiplier;
        extraFee = rules.mediumFee;
      } else if (maxWaitTimeMins >= rules.lowWaitMins || ratio >= lowRatioThreshold) {
        intensity = "low";
        multiplier = rules.lowMultiplier;
        extraFee = rules.lowFee;
      }
    }

    if (intensity) {
      zones.push({
        lat: spot.lat,
        lng: spot.lng,
        radius: intensity === "high" ? 800 : intensity === "medium" ? 600 : 400,
        intensity,
        label: isFixedModel ? `£${Number(extraFee).toFixed(2)} Surge` : `${multiplier}x Surge`,
        surgeMultiplier: multiplier,
        maxWaitTimeMins,
        waitWarning: maxWaitTimeMins >= rules.highWaitMins,
        extraFee,
        isFixedModel,
        uiColor:
          intensity === "high"
            ? rules.highColor || "red"
            : intensity === "medium"
              ? rules.mediumColor || "amber"
              : rules.lowColor || "green",
        uiOpacity: rules.surgeOpacity,
      });
    }
  });

  zones.sort((a, b) => b.surgeMultiplier - a.surgeMultiplier);

  const matchRes = matchPickupToDemandZone(pickupLat, pickupLng, zones, surgeModel);

  return {
    surgeEnabled,
    surgeModel,
    surgeMultiplier: matchRes.surgeMultiplier,
    surgeFixedAmount: matchRes.surgeFixedAmount,
    matchedZone: matchRes.matchedZone,
    zones,
  };
}

/**
 * 5a. Server-Authoritative Live SOS Alert Creation (Passenger & Driver).
 */
export async function executeCreateSosAlertCommand(params: {
  db: any;
  caller: SyncCallerContext;
  body: Record<string, any>;
}): Promise<{
  success: true;
  alertId: string;
  status: "active";
}> {
  const { db, caller, body } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!db) throw new BadRequestError("Database backend unavailable.");

  const reporterRole = body.reporterRole === "driver" ? "driver" : "passenger";
  const rideId = typeof body.rideId === "string" && body.rideId.trim() ? body.rideId.trim().slice(0, 128) : null;
  const lat = Number.isFinite(Number(body.lat)) && Math.abs(Number(body.lat)) <= 90 ? Number(body.lat) : null;
  const lng = Number.isFinite(Number(body.lng)) && Math.abs(Number(body.lng)) <= 180 ? Number(body.lng) : null;
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";

  const userSnap = await db.collection("users").doc(caller.uid).get();
  const userExists = userSnap && (typeof userSnap.exists === "function" ? userSnap.exists() : userSnap.exists);
  const userData = userExists ? (typeof userSnap.data === "function" ? userSnap.data() : userSnap.data) || {} : {};

  let counterpartyId: string | null = null;
  let counterpartyName: string | null = null;
  let pickupAddress: string | null = null;
  let dropoffAddress: string | null = null;
  let vehicleInfo: string | null = null;
  let vehiclePlate: string | null = null;

  if (rideId) {
    const rideSnap = await db.collection("ride_requests").doc(rideId).get();
    const rideExists = rideSnap && (typeof rideSnap.exists === "function" ? rideSnap.exists() : rideSnap.exists);
    if (rideExists) {
      const ride = (typeof rideSnap.data === "function" ? rideSnap.data() : rideSnap.data) || {};
      const passengerId = String(ride.passengerId || ride.riderId || ride.userId || "").trim();
      const driverId = String(ride.driverId || ride.assignedDriverId || "").trim();
      const isParticipant = caller.uid === passengerId || caller.uid === driverId || isCallerAdmin(caller);
      if (!isParticipant) {
        throw new ForbiddenError("You are not a participant in the specified ride.");
      }
      counterpartyId = caller.uid === passengerId ? driverId || null : passengerId || null;
      counterpartyName =
        caller.uid === passengerId
          ? String(ride.driverName || "").slice(0, 100) || null
          : String(ride.passengerName || "").slice(0, 100) || null;
      pickupAddress = String(ride.pickup || ride.pickupAddress || "").slice(0, 220) || null;
      dropoffAddress = String(ride.dropoff || ride.dropoffAddress || "").slice(0, 220) || null;
      vehicleInfo = String(ride.vehicleInfo || "").slice(0, 120) || null;
      vehiclePlate = String(ride.vehiclePlate || "").slice(0, 32) || null;
    }
  }

  const reporterName =
    userData.displayName ||
    userData.name ||
    [userData.firstName, userData.lastName].filter(Boolean).join(" ").trim() ||
    caller.email ||
    "AnyRoller User";
  const reporterPhone = String(userData.phone || userData.phoneNumber || "").slice(0, 32);

  const alertRef = db.collection("sos_alerts").doc();
  await alertRef.set({
    alertId: alertRef.id,
    reporterId: caller.uid,
    reporterRole,
    reporterName: String(reporterName).slice(0, 100),
    reporterPhone,
    rideId,
    counterpartyId,
    counterpartyName,
    pickupAddress,
    dropoffAddress,
    vehicleInfo,
    vehiclePlate,
    lat,
    lng,
    note,
    status: "active",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return {
    success: true,
    alertId: alertRef.id,
    status: "active",
  };
}

/**
 * 5b. Server-Authoritative Admin SOS Status Update Command.
 */
export async function executeUpdateSosAlertCommand(params: {
  db: any;
  caller: SyncCallerContext;
  alertId: string;
  status: "active" | "acknowledged" | "resolved";
  adminNotes?: string;
}): Promise<{
  success: true;
  alertId: string;
  status: "active" | "acknowledged" | "resolved";
}> {
  const { db, caller, alertId, status, adminNotes } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!isCallerAdmin(caller)) {
    throw new ForbiddenError("Admin privileges are required to manage SOS alerts.");
  }
  if (!db) throw new BadRequestError("Database backend unavailable.");
  const cleanAlertId = String(alertId || "").trim();
  if (!cleanAlertId) throw new BadRequestError("Valid alertId is required.");
  if (!["active", "acknowledged", "resolved"].includes(status)) {
    throw new BadRequestError("Invalid SOS status.");
  }

  const alertRef = db.collection("sos_alerts").doc(cleanAlertId);
  const snap = await alertRef.get();
  const exists = snap && (typeof snap.exists === "function" ? snap.exists() : snap.exists);
  if (!exists) throw new NotFoundError("SOS alert not found.");

  const patch: Record<string, any> = {
    status,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    handledBy: caller.uid,
  };
  if (typeof adminNotes === "string") {
    patch.adminNotes = adminNotes.trim().slice(0, 1000);
  }
  if (status === "acknowledged") {
    patch.acknowledgedAt = admin.firestore.FieldValue.serverTimestamp();
  } else if (status === "resolved") {
    patch.resolvedAt = admin.firestore.FieldValue.serverTimestamp();
  }

  await alertRef.update(patch);
  return { success: true, alertId: cleanAlertId, status };
}

/**
 * 6. Server-Authoritative Role-Filtered Admin AnyRoller Roster Listing.
 *
 * Eliminates the `collection("users"), limit(100)` truncation bug where AnyTrader
 * accounts crowd out AnyRoller drivers and riders in Admin tables. Also enriches
 * each user with bidirectional block counts & UIDs for Admin visibility + unblock override.
 */
export async function executeListAnyRollerUsersCommand(params: {
  db: any;
  caller: SyncCallerContext;
  role: "driver" | "rider";
  search?: string;
  limit?: number;
}): Promise<{
  success: true;
  role: "driver" | "rider";
  users: Array<Record<string, any>>;
  total: number;
}> {
  const { db, caller, role } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!isCallerAdmin(caller)) {
    throw new ForbiddenError("Admin privileges are required to list AnyRoller users.");
  }
  if (!db) throw new BadRequestError("Database backend unavailable.");

  const maxLimit = Math.max(1, Math.min(500, Math.floor(Number(params.limit) || 250)));
  const searchLower = typeof params.search === "string" ? params.search.trim().toLowerCase() : "";

  const userMap = new Map<string, Record<string, any>>();
  const addSnap = (snap: any) => {
    for (const d of snap?.docs || []) {
      const data = (typeof d.data === "function" ? d.data() : d.data) || {};
      userMap.set(d.id, { id: d.id, ...data });
    }
  };

  if (role === "driver") {
    const queries = [
      db.collection("users").where("isDriver", "==", true),
      db.collection("users").where("role", "==", "driver"),
      db.collection("users").where("role", "==", "fleet_driver"),
      db.collection("users").where("role", "==", "taxi_driver"),
    ];
    for (const q of queries) {
      try {
        const snap = await (typeof q.limit === "function" ? q.limit(maxLimit) : q).get();
        addSnap(snap);
      } catch {
        // Fallback safely if index/query unsupported in mocks
      }
    }
  } else {
    const queries = [
      db.collection("users").where("role", "==", "passenger"),
      db.collection("users").where("role", "==", "rider"),
      db.collection("users").where("role", "==", "homeowner"),
      db.collection("users").where("role", "==", "user"),
    ];
    for (const q of queries) {
      try {
        const snap = await (typeof q.limit === "function" ? q.limit(maxLimit) : q).get();
        addSnap(snap);
      } catch {
        // Fallback safely
      }
    }
    // Also include users who have taken rides or have R- member IDs if under cap
    if (userMap.size < maxLimit) {
      try {
        const recentSnap = await db.collection("users").limit(maxLimit).get();
        for (const d of recentSnap?.docs || []) {
          const data = (typeof d.data === "function" ? d.data() : d.data) || {};
          const isDriverDoc =
            data.isDriver === true ||
            data.role === "driver" ||
            data.role === "fleet_driver" ||
            data.role === "taxi_driver" ||
            String(data.memberId || "").startsWith("D-");
          if (!isDriverDoc && !userMap.has(d.id)) {
            userMap.set(d.id, { id: d.id, ...data });
          }
        }
      } catch {
        // Non-fatal
      }
    }
  }

  let rows = Array.from(userMap.values()).map((u) => {
    const blockedDrivers = normalizeUidList(u.blockedDrivers);
    const blockedPassengers = normalizeUidList(u.blockedPassengers);
    return {
      id: u.id,
      name: u.name || u.displayName || [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || "",
      displayName: u.displayName || u.name || "",
      email: u.email || "",
      phone: u.phone || u.phoneNumber || "",
      avatarUrl: u.avatarUrl || u.photoURL || "",
      emailVerified: u.emailVerified === true,
      stripeOnboardingComplete: u.stripeOnboardingComplete === true,
      memberId: u.memberId || "",
      role: u.role || (u.isDriver ? "driver" : "passenger"),
      isDriver: Boolean(u.isDriver || u.role === "driver"),
      driverApproved: u.driverApproved === true,
      isDisabled: isUserAccountSuspended(u),
      isSuspended: isUserAccountSuspended(u),
      accountStatus: isUserAccountSuspended(u) ? "suspended" : (u.accountStatus || "active"),
      pendingLockAfterActiveRide: u.pendingLockAfterActiveRide === true,
      suspensionReason: u.suspensionReason || "",
      rating: typeof u.driverRating === "number" ? u.driverRating : typeof u.rating === "number" ? u.rating : 5.0,
      passengerRating: typeof u.passengerRating === "number" ? u.passengerRating : 5.0,
      totalReviews: Number(u.totalReviews || u.reviewCount || 0),
      jobsCompleted: Number(u.jobsCompleted || 0),
      totalRides: Number(u.totalRides || u.jobsCompleted || 0),
      pendingCharges: Number(u.pendingCharges || 0),
      pendingPlatformFees: Number(u.pendingPlatformFees || 0),
      cancellationCount: Number(u.cancellationCount || 0),
      vehicle: u.vehicle || u.vehicleInfo || [u.vehicleMake, u.vehicleModel].filter(Boolean).join(" ").trim() || "",
      vehicleType: u.vehicleType || u.carCategory || "Standard",
      vehicleCategory: u.vehicleCategory || u.carCategory || "",
      vehicleMake: u.vehicleMake || "",
      vehicleModel: u.vehicleModel || "",
      vehicleYear: u.vehicleYear || "",
      vehicleColor: u.vehicleColor || "",
      vehicleRegistration: u.vehicleRegistration || u.vehiclePlate || u.plateNumber || "",
      plate: u.plate || u.vehicleRegistration || u.vehiclePlate || u.plateNumber || "",
      vehicleCategories: Array.isArray(u.vehicleCategories) ? u.vehicleCategories : [],
      requestedVehicleCategories: Array.isArray(u.requestedVehicleCategories) ? u.requestedVehicleCategories : [],
      isPetFriendly: u.isPetFriendly === true,
      zoneEnabled: u.zoneEnabled === true,
      zoneMaxDistance: Number(u.zoneMaxDistance || 0),
      homeLat: typeof u.homeLat === "number" ? u.homeLat : null,
      homeLng: typeof u.homeLng === "number" ? u.homeLng : null,
      homeAddress: u.homeAddress || "",
      verificationDocs: Array.isArray(u.verificationDocs) ? u.verificationDocs : [],
      photoUrl: u.photoUrl || u.avatarUrl || u.photoURL || "",
      subscriptionTier: u.subscriptionTier || "standard",
      isGoldDriver: u.isGoldDriver === true,
      blockedDrivers,
      blockedPassengers,
      lastActive: u.lastActive || u.updatedAt || null,
      createdAt: u.createdAt || null,
    };
  });

  if (searchLower) {
    rows = rows.filter(
      (u) =>
        u.name.toLowerCase().includes(searchLower) ||
        u.email.toLowerCase().includes(searchLower) ||
        u.phone.toLowerCase().includes(searchLower) ||
        u.memberId.toLowerCase().includes(searchLower) ||
        u.vehicleRegistration.toLowerCase().includes(searchLower) ||
        u.id.toLowerCase().includes(searchLower)
    );
  }

  rows.sort((a, b) => {
    const ta = parseTimestampMs(a.createdAt) ?? 0;
    const tb = parseTimestampMs(b.createdAt) ?? 0;
    return tb - ta;
  });

  return {
    success: true,
    role,
    users: rows.slice(0, maxLimit),
    total: rows.length,
  };
}

/**
 * 7. Server-Authoritative AnyRoller Account Deletion (Super Admin Only).
 *
 * Delegates to canonical `suspendOrDeleteAccount(mode: "delete")` (revoking Firebase Auth,
 * deleting `users/{uid}` and `public_profiles/{uid}`, writing `deleted_accounts_audit`),
 * and additionally purges AnyRoller presence collections (`live_tracking/{uid}` &
 * `driver_status/{uid}`) so no ghost online pins remain on live maps.
 */
export async function executeDeleteAnyRollerUserCommand(params: {
  db: any;
  authClient?: any;
  caller: SyncCallerContext;
  targetUid: string;
  reason?: string;
}): Promise<{
  success: true;
  targetUid: string;
  liveTrackingRemoved: boolean;
  driverStatusRemoved: boolean;
  authDeleted: boolean;
}> {
  const { db, authClient, caller, targetUid, reason } = params;
  if (!caller?.uid) throw new UnauthorizedError("Authentication required.");
  if (!isCallerAdmin(caller)) {
    throw new ForbiddenError("Admin privileges are required to delete AnyRoller accounts.");
  }
  if (!db) throw new BadRequestError("Database backend unavailable.");
  const cleanTargetUid = String(targetUid || "").trim();
  if (!cleanTargetUid) {
    throw new BadRequestError("Valid targetUid is required.");
  }

  const lifecycleRes = await suspendOrDeleteAccount({
    db,
    authClient,
    adminUid: caller.uid,
    adminEmail: caller.email,
    targetUid: cleanTargetUid,
    reason: reason?.trim() || "AnyRoller Admin account deletion",
    mode: "delete",
  });

  let liveTrackingRemoved = false;
  let driverStatusRemoved = false;

  for (const colName of ["live_tracking", "driver_status"] as const) {
    try {
      const ref = db.collection(colName).doc(cleanTargetUid);
      const snap = await ref.get();
      const exists = typeof snap?.exists === "function" ? snap.exists() : Boolean(snap?.exists);
      if (exists) {
        await ref.delete();
        if (colName === "live_tracking") liveTrackingRemoved = true;
        else driverStatusRemoved = true;
      }
    } catch (cleanupErr) {
      console.warn(`[AnyRollerDelete] Failed to purge ${colName}/${cleanTargetUid}:`, cleanupErr);
    }
  }

  try {
    await db.collection("admin_audit_logs").add({
      action: "ANYROLLER_USER_DELETED",
      actorUid: caller.uid,
      actorEmail: caller.email || null,
      targetUid: cleanTargetUid,
      reason: reason?.trim() || "AnyRoller Admin account deletion",
      liveTrackingRemoved,
      driverStatusRemoved,
      authDeleted: Boolean(lifecycleRes?.authDeleted),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch {
    // Non-blocking audit log fallback
  }

  return {
    success: true,
    targetUid: cleanTargetUid,
    liveTrackingRemoved,
    driverStatusRemoved,
    authDeleted: Boolean(lifecycleRes?.authDeleted),
  };
}
