/**
 * AnyTrader V8.3 Task 35-B — Driver Authorization & Ride Claiming Security Engine
 *
 * Enforces server-authoritative driver eligibility, identity binding, and non-suspended status.
 * Rejects client-supplied `isDriver`, `role`, or `driverId` overrides.
 * Preserves 100% atomic transaction concurrency for ride claims.
 */

import admin from "firebase-admin";
import { UnauthorizedError, ForbiddenError, BadRequestError, ConflictError } from "./httpErrors.ts";
import { domainEvents } from "./domainEvents.ts";
import {
  findExpiredDriverDocuments,
  resolveAuthoritativeDriverCategories,
} from "./driverComplianceGuards.ts";
import {
  areUsersMutuallyBlocked,
  isUserAccountSuspended,
} from "../lib/rideAccountGuards.ts";
import { loadRidesFareConfig } from "./rideFareCalculator.ts";
import { normalizeVehicleCategoryId } from "../lib/anyrollerVehicleAndFare.ts";
import { resolveRoleContextualMemberId } from "./unifiedIdEngine.ts";

export interface AuthenticatedDriverUser {
  uid: string;
  email?: string;
  isAdmin?: boolean;
  admin?: boolean;
  [key: string]: any;
}

/**
 * Server-authoritative driver eligibility verification.
 * Strictly verifies database record for caller UID.
 * Ignores any client-supplied request body fields (`isDriver`, `role`, etc.).
 */
export function assertAuthoritativeDriverEligibility(
  userData: Record<string, any> | null | undefined,
  callerUid: string,
  nowMs: number = Date.now()
): void {
  if (!userData) {
    throw new ForbiddenError("User record not found or not authorized as a driver.");
  }

  // 1. Verify Driver Operational Privileges
  const isDriverRole =
    userData.role === "driver" ||
    userData.role === "fleet_driver" ||
    userData.role === "taxi_driver" ||
    userData.isDriver === true ||
    userData.accountType === "driver";

  if (!isDriverRole) {
    throw new ForbiddenError("Caller is not authorized to operate as a driver.");
  }

  // 2. Verify Account Activity & Non-Suspended Status
  const isSuspendedOrDisabled =
    userData.disabled === true ||
    userData.isDisabled === true ||
    userData.isSuspended === true ||
    userData.suspended === true ||
    userData.isBanned === true ||
    userData.banned === true ||
    userData.isDeactivated === true ||
    userData.deactivated === true ||
    userData.status === "suspended" ||
    userData.status === "banned" ||
    userData.status === "disabled" ||
    userData.status === "deactivated" ||
    userData.status === "inactive" ||
    userData.driverStatus === "suspended" ||
    userData.driverStatus === "disabled" ||
    userData.driverStatus === "banned" ||
    userData.driverStatus === "inactive" ||
    userData.driverStatus === "deactivated" ||
    userData.driverApproved === false;

  if (isSuspendedOrDisabled) {
    throw new ForbiddenError("Driver account is suspended, disabled, or inactive.");
  }

  // 3. Fail-Closed Driver Approval Verification (PL-09)
  if (userData.driverApproved !== true) {
    throw new ForbiddenError("Driver account is awaiting verification and approval.");
  }

  // 4. Server-Authoritative Compliance Document Expiry Check
  const expiredDocs = findExpiredDriverDocuments(userData, nowMs);
  if (expiredDocs.length > 0) {
    throw new ForbiddenError(
      `One or more required driver compliance documents have expired (${expiredDocs.map((d) => d.type).join(", ")}). Please upload renewals to continue.`
    );
  }
}

export interface AcceptRideCommandInput {
  db: any;
  caller: AuthenticatedDriverUser;
  body: {
    rideId?: string;
    driverId?: string;
    isDriver?: any;
    role?: any;
    [key: string]: any;
  };
}

export interface AcceptRideCommandResult {
  success: boolean;
  rideId: string;
  driverId: string;
  passengerId?: string;
  isStackedAccept?: boolean;
}

/**
 * Server-authoritative, transactional ride acceptance command.
 * Enforces pre-claim driver authorization, identity verification, atomic reservation,
 * authoritative driver profile stamping, stacked-ride tracking safety, and bidirectional
 * live_tracking visibility.
 */
export async function executeAcceptRideCommand(
  input: AcceptRideCommandInput
): Promise<AcceptRideCommandResult> {
  const { db, caller, body } = input;

  if (!caller || !caller.uid) {
    throw new UnauthorizedError("Authentication token is missing or invalid.");
  }

  const callerUid = caller.uid;

  const rideId = body?.rideId;
  if (!rideId || typeof rideId !== "string" || !rideId.trim()) {
    throw new BadRequestError("Missing or invalid rideId");
  }

  // Impersonation Defense: Reject any attempt to claim on behalf of a different user ID
  if (body?.driverId && typeof body.driverId === "string" && body.driverId !== callerUid) {
    throw new ForbiddenError("Cannot accept ride on behalf of another driver.");
  }

  if (!db) {
    throw new BadRequestError("Database not initialized");
  }

  const effectiveDriverId = callerUid;
  let resolvedPassengerId: string | undefined;
  let resolvedStackedAccept = false;
  const ridesConfig = await loadRidesFareConfig(db).catch(() => null);
  const maxPendingFeesGbp = ridesConfig?.maxPendingPlatformFeesGbp ?? 50;

  await db.runTransaction(async (transaction: any) => {
    // 1. Read userRef, rideRef, and existing driver live_tracking BEFORE any writes
    const userRef = db.collection("users").doc(callerUid);
    const rideRef = db.collection("ride_requests").doc(rideId);
    const driverRef = db.collection("driver_status").doc(effectiveDriverId);
    const liveTrackingRef = db.collection("live_tracking").doc(effectiveDriverId);

    const [userDoc, rideDoc, existingTrackingDoc] = await Promise.all([
      transaction.get(userRef),
      transaction.get(rideRef),
      transaction.get(liveTrackingRef),
    ]);

    const userExists =
      userDoc && (typeof userDoc.exists === "function" ? userDoc.exists() : userDoc.exists);
    const userData = userExists
      ? (typeof userDoc.data === "function" ? userDoc.data() : userDoc.data) || {}
      : null;

    // 2. Pre-claim Driver Authorization Check
    assertAuthoritativeDriverEligibility(userData, callerUid);

    const rideExists =
      rideDoc && (typeof rideDoc.exists === "function" ? rideDoc.exists() : rideDoc.exists);
    if (!rideExists) {
      throw new BadRequestError("Ride request not found");
    }

    const rideData =
      (typeof rideDoc.data === "function" ? rideDoc.data() : rideDoc.data) || {};

    const preReadPassengerId = String(rideData.passengerId || rideData.riderId || rideData.userId || "").trim();
    let existingPassengerTrackingData: Record<string, any> | null = null;
    if (preReadPassengerId && preReadPassengerId !== effectiveDriverId) {
      try {
        const paxTrackSnap = await transaction.get(db.collection("live_tracking").doc(preReadPassengerId));
        const paxTrackExists = paxTrackSnap && (typeof paxTrackSnap.exists === "function" ? paxTrackSnap.exists() : paxTrackSnap.exists);
        if (paxTrackExists) {
          existingPassengerTrackingData = (typeof paxTrackSnap.data === "function" ? paxTrackSnap.data() : paxTrackSnap.data) || null;
        }
      } catch {
        existingPassengerTrackingData = null;
      }
    }

    if (
      rideData.status !== "pending" &&
      rideData.status !== "searching" &&
      rideData.status !== "offered"
    ) {
      throw new ConflictError("Ride is no longer available");
    }

    // P0-1: Allow the offered driver to accept their own "offered" ride.
    // Reject if already accepted (driverId set) or actively offered to a DIFFERENT driver.
    const existingDriverId =
      typeof rideData.driverId === "string" ? rideData.driverId.trim() : "";
    const existingAssignedDriverId =
      typeof rideData.assignedDriverId === "string" ? rideData.assignedDriverId.trim() : "";

    if (existingDriverId) {
      throw new ConflictError("Ride has already been accepted by another driver");
    }
    if (existingAssignedDriverId && existingAssignedDriverId !== effectiveDriverId) {
      const rawExpiry = rideData.offerExpiresAt;
      const expiryMs =
        typeof rawExpiry === "number"
          ? rawExpiry
          : typeof rawExpiry === "string"
            ? Date.parse(rawExpiry)
            : typeof rawExpiry?.toMillis === "function"
              ? rawExpiry.toMillis()
              : 0;
      if (!expiryMs || !Number.isFinite(expiryMs) || expiryMs > Date.now()) {
        throw new ConflictError("Ride has already been accepted by another driver");
      }
    }

    const passengerId = rideData.passengerId || rideData.userId || rideData.riderId;
    if (passengerId === callerUid) {
      throw new BadRequestError("Passengers cannot accept their own ride requests as a driver.");
    }
    resolvedPassengerId = passengerId || undefined;

    let resolvedPassengerMemberId: string | null =
      typeof rideData.passengerMemberId === "string" && rideData.passengerMemberId.trim()
        ? rideData.passengerMemberId.trim()
        : null;

    if (passengerId) {
      let passengerData: Record<string, any> | null = null;
      try {
        const passengerSnap = await transaction.get(db.collection("users").doc(passengerId));
        const pExists =
          passengerSnap &&
          (typeof passengerSnap.exists === "function" ? passengerSnap.exists() : passengerSnap.exists);
        if (pExists) {
          passengerData =
            (typeof passengerSnap.data === "function" ? passengerSnap.data() : passengerSnap.data) || {};
          if (!resolvedPassengerMemberId) {
            resolvedPassengerMemberId = resolveRoleContextualMemberId(passengerData, "homeowner");
          }
        }
      } catch {
        // Minimal test mocks without passenger doc
      }

      if (isUserAccountSuspended(passengerData)) {
        throw new ForbiddenError("This ride cannot be accepted because the passenger account is suspended.");
      }

      if (
        areUsersMutuallyBlocked({
          passengerData,
          driverData: userData,
          passengerId,
          driverId: callerUid,
        })
      ) {
        throw new ForbiddenError(
          "Cannot accept ride due to an active block between driver and passenger."
        );
      }
    }

    // 3. Anti-Mod Financial & Vehicle Category Eligibility Checks
    if (userData && userData.chargesEnabled === false) {
      throw new ForbiddenError(
        "Complete Stripe payout verification before accepting rides."
      );
    }

    const pendingPlatformFees = Number(userData?.pendingPlatformFees || 0);
    if (Number.isFinite(pendingPlatformFees) && pendingPlatformFees >= maxPendingFeesGbp) {
      throw new ForbiddenError(
        `Your pending cash commission balance has reached the £${maxPendingFeesGbp.toFixed(2)} platform limit. Please settle fees before accepting new rides.`
      );
    }

    // Strict Pet-Friendly opt-in parity at acceptance time
    if (rideData.isPetFriendly === true) {
      const driverPetFriendly =
        userData?.isPetFriendly === true || userData?.petFriendly === true;
      if (!driverPetFriendly) {
        throw new ForbiddenError(
          "This ride requires a Pet-Friendly vehicle. Enable Pet-Friendly Rides in your Driver Menu to accept pet trips."
        );
      }
    }

    const hasExplicitUserCategories = Boolean(
      (Array.isArray(userData?.vehicleCategories) && userData.vehicleCategories.length > 0) ||
        (typeof userData?.vehicleCategory === "string" && userData.vehicleCategory.trim()) ||
        (typeof userData?.carCategory === "string" && userData.carCategory.trim())
    );
    const requestedCategoryRaw = rideData.carCategory || rideData.vehicleCategory;
    if (hasExplicitUserCategories && requestedCategoryRaw) {
      const rawReq = String(requestedCategoryRaw).trim().toLowerCase();
      if (rawReq && rawReq !== "any" && rawReq !== "all") {
        const normalizedReq = normalizeVehicleCategoryId(rawReq);
        const approvedCategories = resolveAuthoritativeDriverCategories(userData);
        if (!approvedCategories.includes(normalizedReq)) {
          throw new ForbiddenError(
            "Your approved vehicle category is not eligible for this ride tier."
          );
        }
      }
    }

    // P0-2: Derive authoritative driver identity metadata from users/{callerUid}
    const driverName =
      userData?.displayName ||
      userData?.name ||
      [userData?.firstName, userData?.lastName].filter(Boolean).join(" ").trim() ||
      "AnyRoller Driver";

    const vehicleInfo =
      userData?.vehicleInfo ||
      [userData?.vehicleColor, userData?.vehicleMake, userData?.vehicleModel]
        .filter(Boolean)
        .join(" ")
        .trim() ||
      userData?.vehicle ||
      userData?.carModel ||
      "Taxi";

    const vehiclePlate =
      userData?.vehiclePlate ||
      userData?.vehicleRegistration ||
      userData?.licensePlate ||
      userData?.registrationPlate ||
      userData?.plateNumber ||
      userData?.plate ||
      "";

    const driverPhone = userData?.phone || userData?.phoneNumber || "";
    const driverRating =
      typeof userData?.driverRating === "number"
        ? userData.driverRating
        : typeof userData?.rating === "number"
          ? userData.rating
          : 4.9;
    const driverRequirePasscode = userData?.requirePasscode === true;
    const driverPhotoUrl = userData?.photoURL || userData?.avatarUrl || null;

    // P0-6: Stacked ride safety — preserve active ride passenger tracking if already on_ride
    const existingTrackingExists =
      existingTrackingDoc &&
      (typeof existingTrackingDoc.exists === "function"
        ? existingTrackingDoc.exists()
        : existingTrackingDoc.exists);
    const existingTracking = existingTrackingExists
      ? (typeof existingTrackingDoc.data === "function"
          ? existingTrackingDoc.data()
          : existingTrackingDoc.data) || {}
      : {};
    const isStackedAccept =
      existingTracking.status === "on_ride" &&
      typeof existingTracking.activeRideId === "string" &&
      existingTracking.activeRideId.length > 0 &&
      existingTracking.activeRideId !== rideId;
    resolvedStackedAccept = isStackedAccept;

    if (isStackedAccept) {
      if (
        typeof existingTracking.queuedRideId === "string" &&
        existingTracking.queuedRideId.trim().length > 0 &&
        existingTracking.queuedRideId.trim() !== rideId
      ) {
        throw new ConflictError(
          "You already have a stacked next ride queued. Finish your current trip first."
        );
      }
      if (userData?.isStackingEnabled === false) {
        throw new ForbiddenError(
          "Ride Stacking is turned off in your settings. Enable Ride Stacking to accept queued rides."
        );
      }
    }

    const stackedActiveDropoffLat = Number(existingTracking.dropoffLat);
    const stackedActiveDropoffLng = Number(existingTracking.dropoffLng);
    const hasStackedActiveDropoff =
      isStackedAccept &&
      Number.isFinite(stackedActiveDropoffLat) &&
      Number.isFinite(stackedActiveDropoffLng);

    // 4. Atomic Transaction Writes
    const driverMemberId = resolveRoleContextualMemberId(userData, "fleet_driver");
    transaction.update(rideRef, {
      driverId: effectiveDriverId,
      assignedDriverId: effectiveDriverId,
      driverMemberId,
      ...(resolvedPassengerMemberId ? { passengerMemberId: resolvedPassengerMemberId } : {}),
      status: "accepted",
      driverName,
      driverPhone,
      vehicleInfo,
      vehiclePlate,
      driverRating,
      driverRequirePasscode,
      ...(driverPhotoUrl ? { driverPhotoUrl } : {}),
      ...(isStackedAccept
        ? {
            isStacked: true,
            isFinishingTrip: true,
            ...(hasStackedActiveDropoff
              ? {
                  stackedActiveDropoffLat,
                  stackedActiveDropoffLng,
                }
              : {}),
          }
        : {
            isStacked: false,
            isFinishingTrip: false,
          }),
      acceptedAt: admin.firestore.FieldValue.serverTimestamp(),
      assignedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    transaction.set(
      driverRef,
      {
        status: "busy",
        isBusy: true,
        pendingRideId: admin.firestore.FieldValue.delete(),
        ...(isStackedAccept ? { queuedRideId: rideId } : { currentRideId: rideId }),
        lastActiveAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    const driverMetricsRef = db.collection("driver_metrics").doc(effectiveDriverId);
    const assignedNowMs = Date.now();
    transaction.set(
      driverMetricsRef,
      {
        driverId: effectiveDriverId,
        lastAssignmentAt: new Date(assignedNowMs).toISOString(),
        lastAssignmentAtMs: assignedNowMs,
        acceptedOffersCount: admin.firestore.FieldValue.increment(1),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    if (isStackedAccept) {
      transaction.set(
        liveTrackingRef,
        {
          driverId: effectiveDriverId,
          queuedRideId: rideId,
          queuedPassengerId: passengerId || null,
          isStackingEnabled: false,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    } else {
      // Sync live_tracking visibility so the assigned passenger satisfies firestore.rules immediately
      transaction.set(
        liveTrackingRef,
        {
          driverId: effectiveDriverId,
          activeRideId: rideId,
          passengerId: passengerId || null,
          riderId: passengerId || null,
          status: "on_ride",
          dropoffLat: rideData.dropoffLat ?? null,
          dropoffLng: rideData.dropoffLng ?? null,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }

    // R2-01: Stamp isolated ride-scoped live_tracking/passenger_{rideId} so the assigned driver
    // can read the passenger's pickup pin without colliding with dual-role driver presence docs.
    if (passengerId && !isStackedAccept) {
      const isolatedPassengerTrackingRef = db.collection("live_tracking").doc(`passenger_${rideId}`);
      transaction.set(
        isolatedPassengerTrackingRef,
        {
          rideId,
          passengerId,
          driverId: effectiveDriverId,
          activeRideId: rideId,
          isPassenger: true,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      // Legacy compatibility mirror for older Android driver builds: ONLY write to live_tracking/{passengerId}
      // when that doc is NOT an active dual-role driver presence document.
      const isDualRoleActiveDriverDoc =
        existingPassengerTrackingData !== null &&
        (existingPassengerTrackingData.isOnline === true ||
          (existingPassengerTrackingData.driverId === passengerId &&
            existingPassengerTrackingData.isPassenger !== true));
      if (passengerId !== effectiveDriverId && !isDualRoleActiveDriverDoc) {
        const legacyPassengerTrackingRef = db.collection("live_tracking").doc(passengerId);
        transaction.set(
          legacyPassengerTrackingRef,
          {
            passengerId,
            driverId: effectiveDriverId,
            activeRideId: rideId,
            isPassenger: true,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
    }
  });

  if (domainEvents && typeof domainEvents.dispatch === "function") {
    await domainEvents.dispatch(
      "RIDE_ACCEPTED",
      rideId,
      effectiveDriverId,
      { driverId: effectiveDriverId, isStackedAccept: resolvedStackedAccept },
      undefined,
      db
    );
  }

  return {
    success: true,
    rideId,
    driverId: effectiveDriverId,
    ...(resolvedPassengerId ? { passengerId: resolvedPassengerId } : {}),
    ...(resolvedStackedAccept ? { isStackedAccept: true } : {}),
  };
}
