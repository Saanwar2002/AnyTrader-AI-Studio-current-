import { describe, it, expect } from "vitest";
import admin from "firebase-admin";
import {
  areUsersMutuallyBlocked,
  isUserAccountSuspended,
  normalizeUidList,
} from "../../src/lib/rideAccountGuards";
import {
  computeLiveDemandZonesAndSurge,
  executeAdminManualDispatchCommand,
  executeAdminSetUserSuspensionCommand,
  executeCreateSosAlertCommand,
  executeListAnyRollerUsersCommand,
  executeUpdateRideBlocklistCommand,
  executeUpdateSosAlertCommand,
} from "../../src/server/anyrollerTerminalSync";
import {
  computeDriverFairnessScore,
  evaluateDriverOfferCandidate,
  executeCreateRideBookingCommand,
  executePassengerUpdateRideCommand,
  getSanitizedNearbyDrivers,
  runFairnessDispatchCycle,
  runFairnessDispatchForRide,
} from "../../src/server/rideOfferDispatch";
import { executeAcceptRideCommand } from "../../src/server/driverAuthorization";
import {
  executeCompleteRideCommand,
  recordDriverOnlineHeartbeat,
} from "../../src/server/rideLifecycleCommands";
import { loadRidesFareConfig } from "../../src/server/rideFareCalculator";

function applyFieldTransform(target: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  const next = { ...target };
  const deleteSentinel = admin.firestore.FieldValue.delete();
  const serverTsSentinel = admin.firestore.FieldValue.serverTimestamp();
  for (const [key, val] of Object.entries(patch)) {
    if (val && typeof val === "object") {
      if (typeof (val as any).isEqual === "function" && (val as any).isEqual(deleteSentinel)) {
        delete next[key];
        continue;
      }
      if (typeof (val as any).isEqual === "function" && (val as any).isEqual(serverTsSentinel)) {
        next[key] = new Date().toISOString();
        continue;
      }
      if ((val as any).constructor?.name === "NumericIncrementTransform" || typeof (val as any).operand === "number") {
        const delta = Number((val as any).operand ?? (val as any)._operand ?? 0);
        next[key] = Number(next[key] || 0) + delta;
        continue;
      }
    }
    next[key] = val === undefined ? undefined : JSON.parse(JSON.stringify(val));
  }
  return next;
}

function createMockDb(initialDocs: Record<string, Record<string, any>>) {
  const store: Record<string, Record<string, any>> = {};
  for (const [k, v] of Object.entries(initialDocs)) {
    store[k] = JSON.parse(JSON.stringify(v));
  }

  let autoCounter = 1;

  const makeDocRef = (colPath: string, docId?: string) => {
    const id = docId || `auto_${autoCounter++}`;
    const fullPath = `${colPath}/${id}`;
    return {
      id,
      path: fullPath,
      get: async () => ({
        exists: Object.prototype.hasOwnProperty.call(store, fullPath),
        id,
        ref: makeDocRef(colPath, id),
        data: () => (store[fullPath] ? JSON.parse(JSON.stringify(store[fullPath])) : undefined),
      }),
      set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
        if (opts?.merge && store[fullPath]) {
          store[fullPath] = applyFieldTransform(store[fullPath], data);
        } else {
          store[fullPath] = applyFieldTransform({}, data);
        }
      },
      update: async (data: Record<string, any>) => {
        if (!store[fullPath]) store[fullPath] = {};
        store[fullPath] = applyFieldTransform(store[fullPath], data);
      },
      delete: async () => {
        delete store[fullPath];
      },
    };
  };

  const makeQuery = (
    colName: string,
    filters: Array<{ field: string; op: string; value: any }>,
    maxLimit?: number
  ) => ({
    where: (field: string, op: string, value: any) =>
      makeQuery(colName, [...filters, { field, op, value }], maxLimit),
    orderBy: () => makeQuery(colName, filters, maxLimit),
    limit: (n: number) => makeQuery(colName, filters, n),
    get: async () => {
      let docs = Object.entries(store)
        .filter(([k, v]) => {
          if (!k.startsWith(`${colName}/`)) return false;
          // Exclude nested subcollections
          if (k.slice(colName.length + 1).includes("/")) return false;
          return filters.every((f) => {
            if (f.op === "==") return v[f.field] === f.value;
            if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(v[f.field]);
            return true;
          });
        })
        .map(([k, v]) => {
          const id = k.slice(colName.length + 1);
          return {
            id,
            ref: makeDocRef(colName, id),
            data: () => JSON.parse(JSON.stringify(v)),
          };
        });
      if (typeof maxLimit === "number") {
        docs = docs.slice(0, maxLimit);
      }
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });

  return {
    store,
    collection: (colName: string) => ({
      doc: (docId?: string) => makeDocRef(colName, docId),
      add: async (data: Record<string, any>) => {
        const ref = makeDocRef(colName);
        await ref.set(data);
        return ref;
      },
      where: (field: string, op: string, value: any) =>
        makeQuery(colName, [{ field, op, value }]),
      limit: (n: number) => makeQuery(colName, [], n),
      get: async () => makeQuery(colName, []).get(),
    }),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (docRef: any) => docRef.get(),
        set: (docRef: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          void docRef.set(data, opts);
        },
        update: (docRef: any, data: Record<string, any>) => {
          void docRef.update(data);
        },
        delete: (docRef: any) => {
          void docRef.delete();
        },
      };
      return fn(tx);
    },
  };
}

const APPROVED_DRIVER = {
  uid: "drv_1",
  name: "Alex Driver",
  role: "driver",
  isDriver: true,
  driverApproved: true,
  accountStatus: "active",
  isDisabled: false,
  vehicleMake: "Toyota",
  vehicleModel: "Prius",
  vehicleRegistration: "AB12 CDE",
  vehicleCategories: ["standard"],
  driverRating: 4.9,
};

const ACTIVE_PASSENGER = {
  uid: "pax_1",
  name: "Sam Passenger",
  role: "passenger",
  isDriver: false,
  accountStatus: "active",
  isDisabled: false,
};

const ADMIN_CALLER = {
  uid: "admin_1",
  email: "admin@anyroller.co.uk",
  isAdmin: true,
};

describe("AnyRoller 3-Way Terminal Synchronization & Integrity", () => {
  describe("1. Shared Account Guards", () => {
    it("detects suspension across all flag shapes and checks bidirectional blocks", () => {
      expect(isUserAccountSuspended({ isDisabled: true })).toBe(true);
      expect(isUserAccountSuspended({ disabled: true })).toBe(true);
      expect(isUserAccountSuspended({ isSuspended: true })).toBe(true);
      expect(isUserAccountSuspended({ accountStatus: "suspended" })).toBe(true);
      expect(isUserAccountSuspended({ isDisabled: false, accountStatus: "active" })).toBe(false);

      expect(normalizeUidList(["u1", " u1 ", "", "u2"])).toEqual(["u1", "u2"]);

      expect(
        areUsersMutuallyBlocked({
          passengerData: { blockedDrivers: ["drv_1"] },
          driverData: {},
          passengerId: "pax_1",
          driverId: "drv_1",
        })
      ).toBe(true);

      expect(
        areUsersMutuallyBlocked({
          passengerData: {},
          driverData: { blockedPassengers: ["pax_1"] },
          passengerId: "pax_1",
          driverId: "drv_1",
        })
      ).toBe(true);

      expect(
        areUsersMutuallyBlocked({
          passengerData: { blockedDrivers: ["drv_other"] },
          driverData: { blockedPassengers: ["pax_other"] },
          passengerId: "pax_1",
          driverId: "drv_1",
        })
      ).toBe(false);
    });
  });

  describe("2. Admin Suspension Policy (Lock Immediately, Cancel/Reassign Pre-Pickup, Finish Active Safely)", () => {
    it("reassigns driver pre-pickup ride to pending and forces driver offline immediately", async () => {
      const db = createMockDb({
        "users/drv_1": { ...APPROVED_DRIVER },
        "users/pax_1": { ...ACTIVE_PASSENGER },
        "ride_requests/ride_pre": {
          status: "accepted",
          driverId: "drv_1",
          passengerId: "pax_1",
          pickup: "Leeds Station",
          dropoff: "Bradford",
        },
        "live_tracking/drv_1": { isOnline: true, status: "busy", activeRideId: "ride_pre" },
        "live_tracking/pax_1": { driverId: "drv_1", activeRideId: "ride_pre" },
        "driver_status/drv_1": { isOnline: true, isBusy: true, status: "online", currentRideId: "ride_pre" },
      });

      const res = await executeAdminSetUserSuspensionCommand({
        db,
        caller: ADMIN_CALLER,
        targetUid: "drv_1",
        suspend: true,
        reason: "Expired insurance",
      });

      expect(res.suspended).toBe(true);
      expect(res.pendingLockAfterActiveRide).toBe(false);
      expect(res.reassignedRideIds).toEqual(["ride_pre"]);
      expect(db.store["ride_requests/ride_pre"].status).toBe("pending");
      expect(db.store["ride_requests/ride_pre"].driverId).toBeUndefined();
      expect(db.store["ride_requests/ride_pre"].declinedDriverIds).toContain("drv_1");
      expect(db.store["live_tracking/drv_1"].isOnline).toBe(false);
      expect(db.store["driver_status/drv_1"].isOnline).toBe(false);
      expect(db.store["users/drv_1"].isDisabled).toBe(true);
      expect(db.store["users/drv_1"].accountStatus).toBe("suspended");
    });

    it("cancels passenger pre-pickup ride and frees assigned driver", async () => {
      const db = createMockDb({
        "users/drv_1": { ...APPROVED_DRIVER },
        "users/pax_1": { ...ACTIVE_PASSENGER },
        "ride_requests/ride_pax_pre": {
          status: "arrived",
          driverId: "drv_1",
          passengerId: "pax_1",
        },
        "live_tracking/drv_1": { isOnline: true, status: "busy", activeRideId: "ride_pax_pre" },
        "driver_status/drv_1": { isOnline: true, isBusy: true, status: "online", currentRideId: "ride_pax_pre" },
      });

      const res = await executeAdminSetUserSuspensionCommand({
        db,
        caller: ADMIN_CALLER,
        targetUid: "pax_1",
        suspend: true,
        reason: "Abuse report",
      });

      expect(res.cancelledRideIds).toEqual(["ride_pax_pre"]);
      expect(db.store["ride_requests/ride_pax_pre"].status).toBe("cancelled");
      expect(db.store["ride_requests/ride_pax_pre"].cancelledBy).toBe("admin");
      expect(db.store["live_tracking/drv_1"].status).toBe("available");
      expect(db.store["driver_status/drv_1"].isBusy).toBe(false);
      expect(db.store["users/pax_1"].isDisabled).toBe(true);
    });

    it("allows in_progress ride to finish safely with pendingLockAfterActiveRide, then forces driver offline on completion", async () => {
      const db = createMockDb({
        "users/drv_1": { ...APPROVED_DRIVER },
        "users/pax_1": { ...ACTIVE_PASSENGER },
        "ride_requests/ride_active": {
          status: "in_progress",
          driverId: "drv_1",
          passengerId: "pax_1",
          paymentMethod: "cash",
          fareEstimate: 20,
          estimatedFare: 20,
        },
        "live_tracking/drv_1": { isOnline: true, status: "busy", activeRideId: "ride_active" },
        "driver_status/drv_1": { isOnline: true, isBusy: true, status: "online", currentRideId: "ride_active" },
      });

      const suspendRes = await executeAdminSetUserSuspensionCommand({
        db,
        caller: ADMIN_CALLER,
        targetUid: "drv_1",
        suspend: true,
        reason: "Safety hold",
      });

      expect(suspendRes.pendingLockAfterActiveRide).toBe(true);
      expect(suspendRes.inProgressRideIds).toEqual(["ride_active"]);
      // Trip stays in_progress and driver stays online to finish drop-off
      expect(db.store["ride_requests/ride_active"].status).toBe("in_progress");
      expect(db.store["live_tracking/drv_1"].isOnline).toBe(true);
      expect(db.store["users/drv_1"].pendingLockAfterActiveRide).toBe(true);

      // Now driver completes the ride -> should immediately force offline and clear pendingLockAfterActiveRide
      const completeRes = await executeCompleteRideCommand({
        db,
        caller: { uid: "drv_1" },
        rideId: "ride_active",
        action: "cash_finalize",
      });
      expect(completeRes.status).toBe("completed");
      expect(db.store["live_tracking/drv_1"].isOnline).toBe(false);
      expect(db.store["live_tracking/drv_1"].status).toBe("offline");
      expect(db.store["driver_status/drv_1"].isOnline).toBe(false);
      expect(db.store["users/drv_1"].pendingLockAfterActiveRide).toBe(false);
    });

    it("rejects driver heartbeat when isDisabled is true and rejects suspended passenger ride creation", async () => {
      const db = createMockDb({
        "users/drv_disabled": { ...APPROVED_DRIVER, uid: "drv_disabled", isDisabled: true },
        "users/pax_disabled": { ...ACTIVE_PASSENGER, uid: "pax_disabled", isDisabled: true },
      });

      await expect(
        recordDriverOnlineHeartbeat({
          db,
          caller: { uid: "drv_disabled" },
        })
      ).rejects.toThrow(/suspended|disabled/i);

      await expect(
        executeCreateRideBookingCommand({
          db,
          caller: { uid: "pax_disabled" },
          body: {
            pickup: "Station",
            dropoff: "Airport",
            pickupLat: 53.645,
            pickupLng: -1.785,
            dropoffLat: 53.865,
            dropoffLng: -1.66,
            distanceMiles: 12,
          },
        })
      ).rejects.toThrow(/suspended/i);
    });
  });

  describe("3. Two-Way Mutual Blocking & Admin Override", () => {
    it("supports passenger & driver block/unblock, removes from preferredDrivers, and allows admin unblock override", async () => {
      const db = createMockDb({
        "users/pax_1": {
          ...ACTIVE_PASSENGER,
          preferredDrivers: [{ uid: "drv_1", name: "Alex Driver" }, "drv_2"],
        },
        "users/drv_1": { ...APPROVED_DRIVER },
      });

      const blockRes = await executeUpdateRideBlocklistCommand({
        db,
        caller: { uid: "pax_1" },
        targetUid: "drv_1",
        direction: "passenger_blocks_driver",
        action: "block",
      });
      expect(blockRes.blocklist).toEqual(["drv_1"]);
      expect(db.store["users/pax_1"].preferredDrivers).toEqual(["drv_2"]);

      const driverBlockRes = await executeUpdateRideBlocklistCommand({
        db,
        caller: { uid: "drv_1" },
        targetUid: "pax_1",
        direction: "driver_blocks_passenger",
        action: "block",
      });
      expect(driverBlockRes.blocklist).toEqual(["pax_1"]);

      // Non-admin cannot unblock someone else's list
      await expect(
        executeUpdateRideBlocklistCommand({
          db,
          caller: { uid: "pax_1" },
          ownerUid: "drv_1",
          targetUid: "pax_1",
          direction: "driver_blocks_passenger",
          action: "unblock",
        })
      ).rejects.toThrow(/own ride blocklist/i);

      // Admin CAN unblock on behalf of driver
      const adminUnblock = await executeUpdateRideBlocklistCommand({
        db,
        caller: ADMIN_CALLER,
        ownerUid: "drv_1",
        targetUid: "pax_1",
        direction: "driver_blocks_passenger",
        action: "unblock",
      });
      expect(adminUnblock.blocklist).toEqual([]);
    });

    it("enforces mutual blocks in offer candidates, nearby drivers, and atomic ride acceptance", async () => {
      const blockedEval = evaluateDriverOfferCandidate({
        driverUid: "drv_1",
        rideData: { passengerId: "pax_1", pickupLat: 53.645, pickupLng: -1.785, carCategory: "standard" },
        userData: { ...APPROVED_DRIVER, blockedPassengers: ["pax_1"] },
        passengerId: "pax_1",
        passengerData: ACTIVE_PASSENGER,
        trackingData: { isOnline: true, status: "available", lat: 53.646, lng: -1.786, updatedAtMs: Date.now() },
        radiusMiles: 15,
        nowMs: Date.now(),
      });
      expect(blockedEval.eligible).toBe(false);
      expect(blockedEval.reason).toBe("mutually_blocked");

      const nowMs = Date.now();
      const db = createMockDb({
        "users/drv_1": { ...APPROVED_DRIVER, blockedPassengers: ["pax_1"] },
        "users/drv_2": { ...APPROVED_DRIVER, uid: "drv_2", name: "Bob Driver" },
        "users/pax_1": { ...ACTIVE_PASSENGER },
        "live_tracking/drv_1": { isOnline: true, status: "available", lat: 53.646, lng: -1.786, updatedAtMs: nowMs },
        "live_tracking/drv_2": { isOnline: true, status: "available", lat: 53.647, lng: -1.787, updatedAtMs: nowMs },
        "ride_requests/ride_blk": {
          status: "pending",
          passengerId: "pax_1",
          pickupLat: 53.645,
          pickupLng: -1.785,
          carCategory: "standard",
        },
      });

      const nearby = await getSanitizedNearbyDrivers({
        db,
        lat: 53.645,
        lng: -1.785,
        radiusMiles: 10,
        excludeUid: "pax_1",
        nowMs,
      });
      expect(nearby.drivers.length).toBe(1);

      await expect(
        executeAcceptRideCommand({
          db,
          caller: { uid: "drv_1" },
          body: { rideId: "ride_blk" },
        })
      ).rejects.toThrow(/active block/i);
    });
  });

  describe("4. Admin Manual Dispatch Integrity", () => {
    it("atomically offers ride with valid expiry + driver_status.pendingRideId and rejects non-admin / blocked pairs", async () => {
      const db = createMockDb({
        "platform_config/rides": { dispatchTimeoutSeconds: 20 },
        "users/drv_1": { ...APPROVED_DRIVER },
        "users/drv_blocked": { ...APPROVED_DRIVER, uid: "drv_blocked", blockedPassengers: ["pax_1"] },
        "users/pax_1": { ...ACTIVE_PASSENGER },
        "ride_requests/ride_m1": {
          status: "pending",
          passengerId: "pax_1",
          pickup: "High Street",
          dropoff: "Station",
          fareEstimate: 15,
        },
      });

      await expect(
        executeAdminManualDispatchCommand({
          db,
          caller: { uid: "drv_1", isAdmin: false },
          rideId: "ride_m1",
          driverId: "drv_1",
        })
      ).rejects.toThrow(/Admin privileges/i);

      await expect(
        executeAdminManualDispatchCommand({
          db,
          caller: ADMIN_CALLER,
          rideId: "ride_m1",
          driverId: "drv_blocked",
        })
      ).rejects.toThrow(/active block/i);

      const nowMs = 1_750_000_000_000;
      const res = await executeAdminManualDispatchCommand({
        db,
        caller: ADMIN_CALLER,
        rideId: "ride_m1",
        driverId: "drv_1",
        nowMs,
      });

      expect(res.timeoutSeconds).toBe(20);
      expect(res.offerExpiresAtMs).toBe(nowMs + 20_000);
      expect(db.store["ride_requests/ride_m1"].status).toBe("offered");
      expect(db.store["ride_requests/ride_m1"].assignedDriverId).toBe("drv_1");
      expect(db.store["ride_requests/ride_m1"].offerExpiresAt).toBe(new Date(nowMs + 20_000).toISOString());
      expect(db.store["driver_status/drv_1"].pendingRideId).toBe("ride_m1");
    });
  });

  describe("5. Server-Authoritative Surge, AutoDispatch Lock, Priority Policies & Wait Tolerance", () => {
    it("computes live surge server-side and ignores client-spoofed surgeMultiplier=1.0", async () => {
      const nowMs = Date.now();
      const db = createMockDb({
        "platform_config/rides": {
          surgeEnabled: true,
          surgeModel: "multiplier",
          surgeRules: {
            lowWaitMins: 3,
            mediumWaitMins: 6,
            highWaitMins: 10,
            lowMultiplier: 1.25,
            mediumMultiplier: 1.5,
            highMultiplier: 2.0,
          },
        },
        "users/pax_1": { ...ACTIVE_PASSENGER },
        // 3 pending rides at same hotspot with 0 nearby drivers -> ratio 3+ / high wait -> 2.0x surge
        "ride_requests/hot_1": { status: "pending", pickupLat: 53.645, pickupLng: -1.785, createdAt: nowMs - 15 * 60_000 },
        "ride_requests/hot_2": { status: "pending", pickupLat: 53.645, pickupLng: -1.785, createdAt: nowMs - 12 * 60_000 },
        "ride_requests/hot_3": { status: "pending", pickupLat: 53.645, pickupLng: -1.785, createdAt: nowMs - 11 * 60_000 },
      });

      const surge = await computeLiveDemandZonesAndSurge({
        db,
        pickupLat: 53.645,
        pickupLng: -1.785,
        nowMs,
      });
      expect(surge.surgeMultiplier).toBe(2.0);

      const booking = await executeCreateRideBookingCommand({
        db,
        caller: { uid: "pax_1" },
        body: {
          pickup: "Hotspot",
          dropoff: "Dest",
          pickupLat: 53.645,
          pickupLng: -1.785,
          dropoffLat: 53.69,
          dropoffLng: -1.785,
          distanceMiles: 5,
          waitTolerance: "30",
          // Attempt to spoof zero surge from client:
          surgeMultiplier: 1.0,
          surgeFixedAmount: 0,
        },
      });

      const createdRide = db.store[`ride_requests/${booking.rideId}`];
      expect(createdRide.surgeMultiplier).toBe(2.0);
      expect(createdRide.waitTolerance).toBe("30");
      expect(createdRide.waitRatePerMinute).toBeGreaterThan(0);

      // Updating wait tolerance to "20" is also preserved
      await executePassengerUpdateRideCommand({
        db,
        caller: { uid: "pax_1" },
        rideId: booking.rideId,
        body: { waitTolerance: "20" },
      });
      expect(db.store[`ride_requests/${booking.rideId}`].waitTolerance).toBe("20");
    });

    it("honors autoDispatchEnabled=false by skipping new offers while reclaiming expired offers", async () => {
      const nowMs = 1_750_000_000_000;
      const db = createMockDb({
        "platform_config/rides": { autoDispatchEnabled: false },
        "users/drv_1": { ...APPROVED_DRIVER },
        "users/pax_1": { ...ACTIVE_PASSENGER },
        "live_tracking/drv_1": { isOnline: true, status: "available", lat: 53.645, lng: -1.785 },
        "ride_requests/r_pending": {
          status: "pending",
          passengerId: "pax_1",
          pickupLat: 53.645,
          pickupLng: -1.785,
          carCategory: "standard",
        },
        "ride_requests/r_expired": {
          status: "offered",
          passengerId: "pax_1",
          assignedDriverId: "drv_1",
          offerExpiresAtMs: nowMs - 5000,
          pickupLat: 53.645,
          pickupLng: -1.785,
          carCategory: "standard",
        },
      });

      const direct = await runFairnessDispatchForRide({ db, rideId: "r_pending", nowMs });
      expect(direct.mode).toBe("skipped");
      expect(direct.reason).toBe("auto_dispatch_disabled");
      expect(db.store["ride_requests/r_pending"].status).toBe("pending");

      const cycle = await runFairnessDispatchCycle({ db, nowMs });
      expect(cycle.expiredReclaimed).toBe(1);
      expect(cycle.processedPending).toBe(0);
      expect(cycle.dispatchedExclusive).toBe(0);
      expect(cycle.dispatchedBroadcast).toBe(0);
      expect(db.store["ride_requests/r_expired"].status).toBe("pending");
    });

    it("applies all PrioritySettings toggles & serial canceller protection cleanly", async () => {
      const db = createMockDb({
        "platform_config/rides": {
          driverNewcomerBoost: true,
          driverNewcomerDurationDays: 14,
          driverFairDistribution: true,
          vipPriorityMatching: true,
          highRatingPriority: true,
          highRatingThreshold: 4.8,
          passengerSerialCancellerProtection: true,
          passengerCancelThreshold: 3,
        },
        "users/pax_serial": {
          ...ACTIVE_PASSENGER,
          uid: "pax_serial",
          cancellationCount: 4,
        },
      });

      const config = await loadRidesFareConfig(db);
      const nowMs = Date.now();

      const vipNewcomerScore = computeDriverFairnessScore({
        distanceMiles: 2,
        userData: {
          uid: "drv_new_vip",
          driverRating: 4.95,
          isGoldDriver: true,
          createdAt: nowMs - 2 * 24 * 3600_000,
        },
        metricsData: { dailyEarnings: 0 },
        passengerData: {
          preferredDrivers: [{ uid: "drv_new_vip", name: "Fav Driver" }],
        },
        nowMs,
        ridesConfig: config,
      });

      const veteranBusyScore = computeDriverFairnessScore({
        distanceMiles: 2,
        userData: {
          uid: "drv_busy",
          driverRating: 4.5,
          isGoldDriver: false,
          createdAt: nowMs - 120 * 24 * 3600_000,
        },
        metricsData: { dailyEarnings: 250 },
        passengerData: {},
        nowMs,
        ridesConfig: config,
      });

      expect(vipNewcomerScore.totalScore).toBeGreaterThan(veteranBusyScore.totalScore);

      // Serial canceller without saved card trying to book cash ride -> rejected
      await expect(
        executeCreateRideBookingCommand({
          db,
          caller: { uid: "pax_serial" },
          body: {
            pickup: "A",
            dropoff: "B",
            pickupLat: 53.645,
            pickupLng: -1.785,
            dropoffLat: 53.66,
            dropoffLng: -1.785,
            distanceMiles: 2,
            paymentMethod: "cash",
          },
        })
      ).rejects.toThrow(/payment card on file/i);
    });
  });

  describe("6. Live SOS Alerts & Uncapped Role-Filtered Admin Rosters", () => {
    it("creates SOS alert for ride participant, blocks outsiders, and allows admin resolve", async () => {
      const db = createMockDb({
        "users/pax_1": { ...ACTIVE_PASSENGER, phone: "07700900123" },
        "ride_requests/ride_sos": {
          passengerId: "pax_1",
          driverId: "drv_1",
          driverName: "Alex Driver",
          pickup: "City Center",
          dropoff: "Airport",
          vehiclePlate: "AB12 CDE",
        },
      });

      await expect(
        executeCreateSosAlertCommand({
          db,
          caller: { uid: "stranger_99" },
          body: { rideId: "ride_sos", reporterRole: "passenger" },
        })
      ).rejects.toThrow(/not a participant/i);

      const created = await executeCreateSosAlertCommand({
        db,
        caller: { uid: "pax_1" },
        body: {
          rideId: "ride_sos",
          reporterRole: "passenger",
          lat: 53.645,
          lng: -1.785,
          note: "Driver deviated off route",
        },
      });
      expect(created.status).toBe("active");
      expect(db.store[`sos_alerts/${created.alertId}`].counterpartyId).toBe("drv_1");

      const updated = await executeUpdateSosAlertCommand({
        db,
        caller: ADMIN_CALLER,
        alertId: created.alertId,
        status: "resolved",
        adminNotes: "Confirmed safe via phone",
      });
      expect(updated.status).toBe("resolved");
      expect(db.store[`sos_alerts/${created.alertId}`].adminNotes).toBe("Confirmed safe via phone");
    });

    it("lists AnyRoller drivers and riders with role filtering and blocklist metadata", async () => {
      const db = createMockDb({
        "users/drv_1": { ...APPROVED_DRIVER, blockedPassengers: ["pax_1"] },
        "users/pax_1": { ...ACTIVE_PASSENGER, blockedDrivers: ["drv_1"] },
        "users/trader_1": { uid: "trader_1", name: "Builder", role: "tradesperson", isDriver: false },
      });

      const driversRes = await executeListAnyRollerUsersCommand({
        db,
        caller: ADMIN_CALLER,
        role: "driver",
      });
      expect(driversRes.users.map((u) => u.id)).toEqual(["drv_1"]);
      expect(driversRes.users[0].blockedPassengers).toEqual(["pax_1"]);

      const ridersRes = await executeListAnyRollerUsersCommand({
        db,
        caller: ADMIN_CALLER,
        role: "rider",
      });
      expect(ridersRes.users.some((u) => u.id === "pax_1")).toBe(true);
      expect(ridersRes.users.find((u) => u.id === "pax_1")?.blockedDrivers).toEqual(["drv_1"]);
    });
  });
});
