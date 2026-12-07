import { describe, expect, it } from "vitest";
import {
  computeDriverFairnessScore,
  evaluateDriverOfferCandidate,
  executePassengerUpdateRideCommand,
  getSanitizedNearbyDrivers,
  STACKING_MAX_REMAINING_ACTIVE_MILES,
} from "../../src/server/rideOfferDispatch.ts";
import { executeAcceptRideCommand } from "../../src/server/driverAuthorization.ts";
import {
  executeCancelRideCommand,
  executeCompleteRideCommand,
} from "../../src/server/rideLifecycleCommands.ts";

function createMockDb(initialCollections: Record<string, Record<string, any>>) {
  const store = new Map<string, Map<string, any>>();
  for (const [col, docs] of Object.entries(initialCollections)) {
    const m = new Map<string, any>();
    for (const [id, data] of Object.entries(docs)) {
      m.set(id, { ...data });
    }
    store.set(col, m);
  }

  const getCol = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };

  const applyFieldPatch = (existing: Record<string, any>, patch: Record<string, any>) => {
    const next = { ...existing };
    for (const [k, v] of Object.entries(patch)) {
      const ctorName = v && typeof v === "object" ? (v as any).constructor?.name : "";
      if (
        v &&
        typeof v === "object" &&
        ((v as any)._methodName === "FieldValue.delete" || ctorName === "DeleteTransform")
      ) {
        delete next[k];
      } else if (
        v &&
        typeof v === "object" &&
        ((v as any)._methodName === "FieldValue.increment" || ctorName === "NumericIncrementTransform")
      ) {
        next[k] = Number(next[k] || 0) + Number((v as any)._operand ?? (v as any).operand ?? 0);
      } else {
        next[k] = v;
      }
    }
    return next;
  };

  const makeDocRef = (colName: string, docId: string) => ({
    id: docId,
    _col: colName,
    get: async () => {
      const col = getCol(colName);
      const exists = col.has(docId);
      const data = exists ? { ...col.get(docId) } : undefined;
      return {
        id: docId,
        exists,
        data: () => (data ? { ...data } : undefined),
      };
    },
    set: async (data: any, opts?: { merge?: boolean }) => {
      const col = getCol(colName);
      const prev = opts?.merge && col.has(docId) ? col.get(docId) : {};
      col.set(docId, applyFieldPatch(prev, data));
    },
    update: async (patch: any) => {
      const col = getCol(colName);
      const prev = col.get(docId) || {};
      col.set(docId, applyFieldPatch(prev, patch));
    },
  });

  const db: any = {
    _store: store,
    collection: (colName: string) => ({
      doc: (docId: string) => makeDocRef(colName, docId),
      where: (field?: string, op?: string, val?: any) => {
        const fetchDocs = async () => {
          const col = getCol(colName);
          const docs = Array.from(col.entries())
            .filter(([, data]) => (field && op === "==" ? data?.[field] === val : true))
            .map(([id, data]) => ({
              id,
              exists: true,
              data: () => ({ ...data }),
            }));
          return { docs };
        };
        return {
          limit: () => ({ get: fetchDocs }),
          get: fetchDocs,
        };
      },
    }),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: any, opts?: { merge?: boolean }) => {
          const col = getCol(ref._col);
          const prev = opts?.merge && col.has(ref.id) ? col.get(ref.id) : {};
          col.set(ref.id, applyFieldPatch(prev, data));
        },
        update: (ref: any, patch: any) => {
          const col = getCol(ref._col);
          const prev = col.get(ref.id) || {};
          col.set(ref.id, applyFieldPatch(prev, patch));
        },
        create: (ref: any, data: any) => {
          const col = getCol(ref._col);
          col.set(ref.id, { ...data });
        },
      };
      return fn(tx);
    },
  };

  return db;
}

describe("AnyRoller Stacked Rides Integrity & Notifications", () => {
  const nowMs = Date.now();
  // Bristol centre coords
  const basePickup = { pickupLat: 51.4545, pickupLng: -2.5879 };
  const nearbyDropoff = { dropoffLat: 51.4600, dropoffLng: -2.5879 }; // ~0.38 mi from pickup

  it("blocks double-stacking in evaluateDriverOfferCandidate when driver already has queuedRideId", () => {
    const res = evaluateDriverOfferCandidate({
      driverUid: "driver-1",
      trackingData: {
        isOnline: true,
        status: "on_ride",
        isStackingEnabled: true,
        queuedRideId: "ride-queued-already",
        lat: 51.4700,
        lng: -2.5879,
        ...nearbyDropoff,
        updatedAt: nowMs,
      },
      rideData: {
        ...basePickup,
        carCategory: "standard",
        waitTolerance: "any",
      },
      radiusMiles: 10,
      nowMs,
    });

    expect(res.eligible).toBe(false);
    expect(res.reason).toBe("already_has_queued_ride");
  });

  it("honors profile isStackingEnabled === false even if live_tracking is stale true", () => {
    const res = evaluateDriverOfferCandidate({
      driverUid: "driver-1",
      trackingData: {
        isOnline: true,
        status: "on_ride",
        isStackingEnabled: true,
        lat: 51.4700,
        lng: -2.5879,
        ...nearbyDropoff,
        updatedAt: nowMs,
      },
      userData: {
        isStackingEnabled: false,
      },
      rideData: {
        ...basePickup,
        carCategory: "standard",
        waitTolerance: "any",
      },
      radiusMiles: 10,
      nowMs,
    });

    expect(res.eligible).toBe(false);
    expect(res.reason).toBe("busy_no_stacking");
  });

  it("caps remaining active trip distance so drivers far from drop-off are not stacked", () => {
    // Driver is ~15 miles north of their current drop-off (well over STACKING_MAX_REMAINING_ACTIVE_MILES = 5.0)
    const farDriverRes = evaluateDriverOfferCandidate({
      driverUid: "driver-far",
      trackingData: {
        isOnline: true,
        status: "on_ride",
        isStackingEnabled: true,
        lat: 51.6800,
        lng: -2.5879,
        ...nearbyDropoff,
        updatedAt: nowMs,
      },
      rideData: {
        ...basePickup,
        carCategory: "standard",
        waitTolerance: "any",
      },
      radiusMiles: 15,
      nowMs,
    });

    expect(farDriverRes.eligible).toBe(false);
    expect(farDriverRes.reason).toBe("stacking_active_trip_too_long");
    expect(Number(farDriverRes.remainingActiveLegMiles)).toBeGreaterThan(STACKING_MAX_REMAINING_ACTIVE_MILES);

    // Driver ~1.5 miles from current drop-off IS eligible
    const nearDriverRes = evaluateDriverOfferCandidate({
      driverUid: "driver-near",
      trackingData: {
        isOnline: true,
        status: "on_ride",
        isStackingEnabled: true,
        lat: 51.4800,
        lng: -2.5879,
        ...nearbyDropoff,
        updatedAt: nowMs,
      },
      rideData: {
        ...basePickup,
        carCategory: "standard",
        waitTolerance: "any",
      },
      radiusMiles: 15,
      nowMs,
    });

    expect(nearDriverRes.eligible).toBe(true);
    expect(Number(nearDriverRes.remainingActiveLegMiles)).toBeLessThanOrEqual(STACKING_MAX_REMAINING_ACTIVE_MILES);
  });

  it("prioritizes an available nearby driver over a busy stacked driver still miles from drop-off", () => {
    const freeScore = computeDriverFairnessScore({
      distanceMiles: 1.5,
      isStacked: false,
      nowMs,
    });
    const busyStackedScore = computeDriverFairnessScore({
      distanceMiles: 0.5,
      remainingActiveLegMiles: 3.5,
      isStacked: true,
      nowMs,
    });

    expect(freeScore.totalScore).toBeGreaterThan(busyStackedScore.totalScore);
  });

  it("atomically rejects double-stacking and disabled-stacking inside executeAcceptRideCommand", async () => {
    const dbDouble = createMockDb({
      users: {
        "driver-1": {
          role: "driver",
          driverApproved: true,
          driverStatus: "approved",
          isVerified: true,
          isStackingEnabled: true,
          vehicleCategory: "standard",
        },
      },
      live_tracking: {
        "driver-1": {
          isOnline: true,
          status: "on_ride",
          activeRideId: "ride-1",
          queuedRideId: "ride-2",
          dropoffLat: 51.46,
          dropoffLng: -2.5879,
        },
      },
      ride_requests: {
        "ride-3": {
          status: "pending",
          passengerId: "pass-3",
          carCategory: "standard",
        },
      },
    });

    await expect(
      executeAcceptRideCommand({
        db: dbDouble,
        caller: { uid: "driver-1" },
        body: { rideId: "ride-3", isStacked: true },
      })
    ).rejects.toThrow(/already have a stacked next ride queued/i);

    const dbDisabled = createMockDb({
      users: {
        "driver-1": {
          role: "driver",
          driverApproved: true,
          driverStatus: "approved",
          isVerified: true,
          isStackingEnabled: false,
          vehicleCategory: "standard",
        },
      },
      live_tracking: {
        "driver-1": {
          isOnline: true,
          status: "on_ride",
          activeRideId: "ride-1",
          dropoffLat: 51.46,
          dropoffLng: -2.5879,
        },
      },
      ride_requests: {
        "ride-2": {
          status: "pending",
          passengerId: "pass-2",
          carCategory: "standard",
        },
      },
    });

    await expect(
      executeAcceptRideCommand({
        db: dbDisabled,
        caller: { uid: "driver-1" },
        body: { rideId: "ride-2", isStacked: true },
      })
    ).rejects.toThrow(/Ride Stacking is turned off/i);
  });

  it("promotes queued stacked ride on Ride #1 completion and returns promotedRideId + promotedPassengerId", async () => {
    const db = createMockDb({
      users: {
        "driver-1": {
          role: "driver",
          isStackingEnabled: true,
          driverStatus: "approved",
        },
        "pass-1": { name: "Rider 1" },
      },
      live_tracking: {
        "driver-1": {
          isOnline: true,
          status: "on_ride",
          activeRideId: "ride-1",
          passengerId: "pass-1",
          queuedRideId: "ride-2",
          queuedPassengerId: "pass-2",
          isStackingEnabled: false,
          dropoffLat: 51.46,
          dropoffLng: -2.5879,
        },
      },
      driver_status: {
        "driver-1": { status: "busy", isBusy: true, currentRideId: "ride-1", queuedRideId: "ride-2" },
      },
      ride_requests: {
        "ride-1": {
          status: "in_progress",
          driverId: "driver-1",
          assignedDriverId: "driver-1",
          passengerId: "pass-1",
          fareEstimate: 12.5,
          paymentMethod: "cash",
        },
        "ride-2": {
          status: "accepted",
          driverId: "driver-1",
          assignedDriverId: "driver-1",
          passengerId: "pass-2",
          isStacked: true,
          isFinishingTrip: true,
          stackedActiveDropoffLat: 51.46,
          stackedActiveDropoffLng: -2.5879,
          stackedDriverDelay: 5,
          dropoffLat: 51.48,
          dropoffLng: -2.6,
        },
      },
    });

    const result: any = await executeCompleteRideCommand({
      db,
      caller: { uid: "driver-1" },
      rideId: "ride-1",
      action: "cash_report",
      cashCollected: 12.5,
    });

    expect(result.success).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.promotedRideId).toBe("ride-2");
    expect(result.promotedPassengerId).toBe("pass-2");

    const ride2 = db._store.get("ride_requests").get("ride-2");
    expect(ride2.isFinishingTrip).toBe(false);
    expect(ride2.stackedActiveDropoffLat).toBeUndefined();
    expect(ride2.stackedDriverDelay).toBeUndefined();

    const driverTracking = db._store.get("live_tracking").get("driver-1");
    expect(driverTracking.activeRideId).toBe("ride-2");
    expect(driverTracking.passengerId).toBe("pass-2");
    expect(driverTracking.queuedRideId).toBeUndefined();
    expect(driverTracking.isStackingEnabled).toBe(true);
  });

  it("syncs stackedActiveDropoff and stackedDriverDelay automatically when Ride #1 is extended mid-journey", async () => {
    const db = createMockDb({
      users: {
        "pass-1": { name: "Rider 1" },
      },
      live_tracking: {
        "driver-1": {
          isOnline: true,
          status: "on_ride",
          activeRideId: "ride-1",
          passengerId: "pass-1",
          queuedRideId: "ride-2",
          queuedPassengerId: "pass-2",
          lat: 51.4545,
          lng: -2.5879,
          dropoffLat: 51.46,
          dropoffLng: -2.5879,
        },
      },
      ride_requests: {
        "ride-1": {
          status: "in_progress",
          driverId: "driver-1",
          assignedDriverId: "driver-1",
          passengerId: "pass-1",
          pickup: "Bristol Centre",
          pickupLat: 51.4545,
          pickupLng: -2.5879,
          dropoff: "Clifton",
          dropoffLat: 51.46,
          dropoffLng: -2.5879,
          distanceMiles: 1.5,
          durationMinutes: 6,
          fareEstimate: 8.5,
          carCategory: "standard",
        },
        "ride-2": {
          status: "accepted",
          driverId: "driver-1",
          assignedDriverId: "driver-1",
          passengerId: "pass-2",
          isStacked: true,
          isFinishingTrip: true,
          stackedActiveDropoffLat: 51.46,
          stackedActiveDropoffLng: -2.5879,
        },
      },
    });

    const result = await executePassengerUpdateRideCommand({
      db,
      caller: { uid: "pass-1" },
      rideId: "ride-1",
      body: {
        dropoff: "Cribbs Causeway",
        dropoffLat: 51.525,
        dropoffLng: -2.596,
        distanceMiles: 6.2,
        durationMinutes: 18,
      },
    });

    expect(result.success).toBe(true);
    expect(result.stackedUpdate?.queuedRideId).toBe("ride-2");
    expect(result.stackedUpdate?.queuedPassengerId).toBe("pass-2");
    expect(Number(result.stackedUpdate?.addedDelayMins)).toBeGreaterThanOrEqual(10);

    const ride2 = db._store.get("ride_requests").get("ride-2");
    expect(ride2.stackedActiveDropoffLat).toBeCloseTo(51.525, 4);
    expect(ride2.stackedActiveDropoffLng).toBeCloseTo(-2.596, 4);
    expect(ride2.stackedDriverDelay).toBeGreaterThanOrEqual(10);
  });

  it("waives cancellation fee strictly to £0.00 while stacked driver is finishing another drop-off even after 10 minutes", async () => {
    const tenMinsAgo = Date.now() - 10 * 60 * 1000;
    const db = createMockDb({
      users: {
        "pass-2": { name: "Stacked Rider" },
        "driver-1": { role: "driver", isStackingEnabled: true },
      },
      live_tracking: {
        "driver-1": {
          isOnline: true,
          status: "on_ride",
          activeRideId: "ride-1",
          queuedRideId: "ride-2",
          queuedPassengerId: "pass-2",
        },
      },
      ride_requests: {
        "ride-2": {
          status: "accepted",
          driverId: "driver-1",
          assignedDriverId: "driver-1",
          passengerId: "pass-2",
          isStacked: true,
          isFinishingTrip: true,
          acceptedAt: tenMinsAgo,
        },
      },
    });

    const res: any = await executeCancelRideCommand({
      db,
      caller: { uid: "pass-2" },
      rideId: "ride-2",
      cancelledBy: "passenger",
    });

    expect(res.success).toBe(true);
    expect(res.cancellationFee).toBe(0);
    const saved = db._store.get("ride_requests").get("ride-2");
    expect(saved.cancellationFee).toBe(0);
    expect(saved.cancellationFeeWaivedReason).toBe("stacked_finishing_trip");
  });

  it("starts the 2-minute free grace window from promotedAt once Ride #1 completes", async () => {
    const now = Date.now();
    // Accepted 10 minutes ago as stacked, promoted 60 seconds ago -> still FREE (£0)
    const dbWithinPromotedGrace = createMockDb({
      users: { "pass-2": { name: "Rider 2" }, "driver-1": { role: "driver" } },
      live_tracking: {
        "driver-1": { isOnline: true, status: "on_ride", activeRideId: "ride-2", passengerId: "pass-2" },
      },
      ride_requests: {
        "ride-2": {
          status: "accepted",
          driverId: "driver-1",
          assignedDriverId: "driver-1",
          passengerId: "pass-2",
          isStacked: true,
          isFinishingTrip: false,
          acceptedAt: now - 10 * 60 * 1000,
          promotedAt: now - 60 * 1000,
        },
      },
    });

    const freeRes: any = await executeCancelRideCommand({
      db: dbWithinPromotedGrace,
      caller: { uid: "pass-2" },
      rideId: "ride-2",
      cancelledBy: "passenger",
    });
    expect(freeRes.cancellationFee).toBe(0);

    // Promoted 3 minutes ago (driver heading directly to Passenger #2 for >2 mins) -> standard fee applies
    const dbPastPromotedGrace = createMockDb({
      users: { "pass-2": { name: "Rider 2" }, "driver-1": { role: "driver" } },
      live_tracking: {
        "driver-1": { isOnline: true, status: "on_ride", activeRideId: "ride-2", passengerId: "pass-2" },
      },
      ride_requests: {
        "ride-2": {
          status: "accepted",
          driverId: "driver-1",
          assignedDriverId: "driver-1",
          passengerId: "pass-2",
          isStacked: true,
          isFinishingTrip: false,
          acceptedAt: now - 10 * 60 * 1000,
          promotedAt: now - 3 * 60 * 1000,
        },
      },
    });

    const feeRes: any = await executeCancelRideCommand({
      db: dbPastPromotedGrace,
      caller: { uid: "pass-2" },
      rideId: "ride-2",
      cancelledBy: "passenger",
    });
    expect(feeRes.cancellationFee).toBeGreaterThan(0);
  });

  it("excludes the current stacked driver and returns honest freeDriversCount & fastestFreeDriverEtaMins", async () => {
    const now = Date.now();
    const db = createMockDb({
      users: {
        "driver-current": { role: "driver", driverApproved: true, vehicleCategory: "standard" },
        "driver-free-fast": { role: "driver", driverApproved: true, vehicleCategory: "standard" },
        "driver-other-busy": { role: "driver", driverApproved: true, vehicleCategory: "standard", isStackingEnabled: true },
      },
      live_tracking: {
        "driver-current": {
          driverId: "driver-current",
          isOnline: true,
          status: "available",
          lat: 51.4546,
          lng: -2.5879,
          vehicleCategory: "standard",
          lastHeartbeatAtMs: now - 2000,
        },
        "driver-free-fast": {
          driverId: "driver-free-fast",
          isOnline: true,
          status: "available",
          lat: 51.464, // ~0.65 mi away
          lng: -2.5879,
          vehicleCategory: "standard",
          lastHeartbeatAtMs: now - 2000,
        },
        "driver-other-busy": {
          driverId: "driver-other-busy",
          isOnline: true,
          status: "on_ride",
          isStackingEnabled: true,
          lat: 51.47,
          lng: -2.5879,
          dropoffLat: 51.455,
          dropoffLng: -2.5879,
          vehicleCategory: "standard",
          lastHeartbeatAtMs: now - 2000,
        },
      },
    });

    const res = await getSanitizedNearbyDrivers({
      db,
      lat: 51.4545,
      lng: -2.5879,
      vehicleCategory: "standard",
      excludeDriverId: "driver-current",
      nowMs: now,
    });

    expect(res.freeDriversCount).toBe(1);
    expect(res.availableSoonCount).toBe(1);
    expect(typeof res.fastestFreeDriverEtaMins).toBe("number");
    expect(res.fastestFreeDriverEtaMins!).toBeGreaterThanOrEqual(2);
    expect(res.fastestFreeDriverEtaMins!).toBeLessThanOrEqual(6);
  });
});
