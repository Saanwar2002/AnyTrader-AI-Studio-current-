import { describe, it, expect } from "vitest";
import admin from "firebase-admin";
import {
  CANONICAL_DEFAULT_VEHICLE_MULTIPLIERS,
  CANONICAL_VEHICLE_CATEGORIES,
  CANONICAL_VEHICLE_CATEGORY_IDS,
  buildCanonicalVehicleTypesArray,
  computeUnifiedFarePreview,
  estimateRealisticDurationFloorMinutes,
  estimateRoadAdjustedPickupEtaMins,
  matchPickupToDemandZone,
  normalizeVehicleCategoriesList,
  normalizeVehicleCategoryId,
  resolveUnifiedWaitPolicy,
  resolveVehicleMultipliers,
} from "../../src/lib/anyrollerVehicleAndFare";
import {
  DEFAULT_RIDES_FARE_CONFIG,
  computeServerBookingFareEstimate,
  loadRidesFareConfig,
} from "../../src/server/rideFareCalculator";
import { computeLiveDemandZonesAndSurge } from "../../src/server/anyrollerTerminalSync";
import {
  evaluateDriverOfferCandidate,
  executeCreateRideBookingCommand,
  executePassengerUpdateRideCommand,
  getSanitizedNearbyDrivers,
  runFairnessDispatchForRide,
} from "../../src/server/rideOfferDispatch";
import { executeAcceptRideCommand } from "../../src/server/driverAuthorization";
import {
  executeCancelRideCommand,
  executeCompleteRideCommand,
  executeTransitionRideCommand,
} from "../../src/server/rideLifecycleCommands";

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

  const makeDocRef = (colPath: string, docId?: string): any => {
    const id = docId || `auto_${autoCounter++}`;
    const fullPath = `${colPath}/${id}`;
    return {
      id,
      path: fullPath,
      collection: (subCol: string) => makeCollection(`${fullPath}/${subCol}`),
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
  ): any => ({
    where: (field: string, op: string, value: any) =>
      makeQuery(colName, [...filters, { field, op, value }], maxLimit),
    orderBy: () => makeQuery(colName, filters, maxLimit),
    limit: (n: number) => makeQuery(colName, filters, n),
    get: async () => {
      let docs = Object.entries(store)
        .filter(([k, v]) => {
          if (!k.startsWith(`${colName}/`)) return false;
          if (k.slice(colName.length + 1).includes("/")) return false;
          return filters.every((f) => {
            if (f.op === "==") return v[f.field] === f.value;
            if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(v[f.field]);
            if (f.op === "array-contains" && Array.isArray(v[f.field])) return v[f.field].includes(f.value);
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
      if (typeof maxLimit === "number") docs = docs.slice(0, maxLimit);
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });

  const makeCollection = (colName: string) => ({
    doc: (id?: string) => makeDocRef(colName, id),
    add: async (data: Record<string, any>) => {
      const ref = makeDocRef(colName);
      await ref.set(data);
      return ref;
    },
    where: (field: string, op: string, value: any) => makeQuery(colName, [{ field, op, value }]),
    orderBy: () => makeQuery(colName, []),
    limit: (n: number) => makeQuery(colName, [], n),
    get: async () => makeQuery(colName, []).get(),
  });

  const db: any = {
    store,
    collection: (colName: string) => makeCollection(colName),
    getAll: async (...refs: any[]) => Promise.all(refs.map((r) => r.get())),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (refOrQuery: any) => refOrQuery.get(),
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          if (opts?.merge && store[ref.path]) {
            store[ref.path] = applyFieldTransform(store[ref.path], data);
          } else {
            store[ref.path] = applyFieldTransform({}, data);
          }
        },
        update: (ref: any, data: Record<string, any>) => {
          if (!store[ref.path]) store[ref.path] = {};
          store[ref.path] = applyFieldTransform(store[ref.path], data);
        },
        delete: (ref: any) => {
          delete store[ref.path];
        },
      };
      return fn(tx);
    },
  };

  return db;
}

describe("AnyRoller Ecosystem Overhaul", () => {
  describe("1. Six Canonical Vehicle Categories & Live Multipliers", () => {
    it("exports exactly 6 canonical categories with Luxur (2.2x) and no Executive", () => {
      expect(CANONICAL_VEHICLE_CATEGORY_IDS).toEqual([
        "standard",
        "electric",
        "luxury",
        "6seater",
        "8seater",
        "wav",
      ]);
      expect(CANONICAL_VEHICLE_CATEGORIES).toHaveLength(6);
      const luxur = CANONICAL_VEHICLE_CATEGORIES.find((c) => c.id === "luxury");
      expect(luxur?.name).toBe("Luxur");
      expect(luxur?.defaultMultiplier).toBe(2.2);
      expect(CANONICAL_VEHICLE_CATEGORIES.some((c) => (c.id as string) === "executive")).toBe(false);
    });

    it("normalizes legacy category aliases at read-time without data migration", () => {
      expect(normalizeVehicleCategoryId("executive")).toBe("luxury");
      expect(normalizeVehicleCategoryId("Executive Class")).toBe("luxury");
      expect(normalizeVehicleCategoryId("vip")).toBe("luxury");
      expect(normalizeVehicleCategoryId("luxur")).toBe("luxury");
      expect(normalizeVehicleCategoryId("mpv")).toBe("6seater");
      expect(normalizeVehicleCategoryId("van")).toBe("8seater");
      expect(normalizeVehicleCategoryId("minibus")).toBe("8seater");
      expect(normalizeVehicleCategoryId("wheelchair")).toBe("wav");
      expect(normalizeVehicleCategoryId("ev")).toBe("electric");
      expect(normalizeVehicleCategoriesList(["standard", "executive", "luxury", "mpv", "van"])).toEqual([
        "standard",
        "luxury",
        "6seater",
        "8seater",
      ]);
    });

    it("resolves live Admin multipliers across vehicleMultipliers and vehicleTypes arrays including <1.0x discounts", () => {
      const resolved = resolveVehicleMultipliers({
        vehicleMultipliers: {
          standard: 1.0,
          electric: 0.9,
          luxury: 2.5,
          wav: 2.75,
        },
      });
      expect(resolved.electric).toBe(0.9);
      expect(resolved.luxury).toBe(2.5);
      expect(resolved.wav).toBe(2.75);
      expect(resolved["6seater"]).toBe(CANONICAL_DEFAULT_VEHICLE_MULTIPLIERS["6seater"]);

      const typesArray = buildCanonicalVehicleTypesArray(resolved);
      expect(typesArray).toHaveLength(6);
      expect(typesArray.find((t) => t.id === "luxury")?.name).toBe("Luxur");
      expect(typesArray.find((t) => t.id === "luxury")?.multiplier).toBe(2.5);
    });

    it("produces 1:1 fare parity between client computeUnifiedFarePreview and server computeServerBookingFareEstimate", () => {
      const ridesConfig = {
        ...DEFAULT_RIDES_FARE_CONFIG,
        vehicleMultipliers: {
          standard: 1.0,
          electric: 0.9,
          luxury: 2.2,
          "6seater": 1.4,
          "8seater": 2.0,
          wav: 2.5,
        },
      };

      for (const cat of ["standard", "electric", "luxury", "executive", "wav"]) {
        const client = computeUnifiedFarePreview({
          distanceMiles: 8,
          durationMinutes: 18,
          carCategory: cat,
          baseFare: ridesConfig.baseFare,
          distanceRate: ridesConfig.distanceRate,
          timeRate: ridesConfig.timeRate,
          minFare: ridesConfig.minFare,
          priorityFee: ridesConfig.priorityFee,
          petFee: ridesConfig.petFee,
          vehicleMultipliers: ridesConfig.vehicleMultipliers,
          surgeModel: "multiplier",
          surgeMultiplier: 1.5,
          isPriority: true,
          isPetFriendly: true,
        });
        const server = computeServerBookingFareEstimate({
          distanceMiles: 8,
          durationMinutes: 18,
          carCategory: cat,
          ridesConfig,
          surgeModel: "multiplier",
          surgeMultiplier: 1.5,
          isPriority: true,
          isPetFriendly: true,
        });
        expect(client.totalEstimate).toBe(server.fareEstimate);
        expect(client.baseCalc).toBe(server.baseCalc);
      }
      // Realistic motorway duration floor prevents inflated estimates on 100mi trips
      expect(estimateRealisticDurationFloorMinutes(100)).toBe(95);
    });
  });

  describe("2. Live Surge Engine & Unified Pickup Zone Matcher", () => {
    it("counts only free/online/non-break/non-last-job drivers as supply, excludes scheduled (>25m) & stale (>4h) rides, and respects Admin ratio thresholds", async () => {
      const nowIso = new Date().toISOString();
      const scheduled2hIso = new Date(Date.now() + 120 * 60_000).toISOString();
      const stale5hIso = new Date(Date.now() - 5 * 60 * 60_000).toISOString();

      const db = createMockDb({
        "platform_config/rides": {
          surgeEnabled: true,
          surgeModel: "fixed",
          surgeRules: {
            lowRatioThreshold: 1.5,
            mediumRatioThreshold: 2.5,
            highRatioThreshold: 4.0,
            lowFee: 2.0,
            mediumFee: 4.0,
            highFee: 7.0,
            lowMultiplier: 1.25,
            mediumMultiplier: 1.6,
            highMultiplier: 2.2,
          },
        },
        // 3 active live rides at Huddersfield center -> demand = 3
        "ride_requests/r1": { status: "pending", pickupLat: 53.6458, pickupLng: -1.785, createdAt: nowIso },
        "ride_requests/r2": { status: "searching", pickupLat: 53.646, pickupLng: -1.7851, createdAt: nowIso },
        "ride_requests/r3": { status: "offered", pickupLat: 53.6459, pickupLng: -1.7849, createdAt: nowIso },
        // Excluded: scheduled 2 hours from now
        "ride_requests/r_sched": {
          status: "pending",
          pickupLat: 53.6458,
          pickupLng: -1.785,
          createdAt: nowIso,
          scheduledFor: scheduled2hIso,
        },
        // Excluded: stale 5 hours old
        "ride_requests/r_stale": {
          status: "pending",
          pickupLat: 53.6458,
          pickupLng: -1.785,
          createdAt: stale5hIso,
        },
        // Supply: only d_free counts (1 free driver). d_busy (on_ride), d_break (onBreak), d_last (isLastJob) do NOT dilute surge!
        "live_tracking/d_free": { isOnline: true, status: "available", lat: 53.646, lng: -1.785, updatedAt: nowIso },
        "live_tracking/d_busy": { isOnline: true, status: "on_ride", lat: 53.646, lng: -1.785, updatedAt: nowIso },
        "live_tracking/d_break": { isOnline: true, status: "available", onBreak: true, lat: 53.646, lng: -1.785, updatedAt: nowIso },
        "live_tracking/d_last": { isOnline: true, status: "available", isLastJob: true, lat: 53.646, lng: -1.785, updatedAt: nowIso },
      });

      const result = await computeLiveDemandZonesAndSurge({
        db,
        pickupLat: 53.6458,
        pickupLng: -1.785,
      });
      expect(result.zones).toHaveLength(1);
      // 3 active rides / 1 free driver = ratio 3.0 >= mediumRatioThreshold (2.5) and < highRatioThreshold (4.0) -> Medium surge (£4.00)
      expect(result.zones[0].intensity).toBe("medium");
      expect(result.zones[0].extraFee).toBe(4.0);
      expect(result.surgeModel).toBe("fixed");
      expect(result.surgeFixedAmount).toBe(4.0);

      // Exact center overlap (dist === 0) must still match identically on client & server
      const exactMatch = matchPickupToDemandZone(
        result.zones[0].lat,
        result.zones[0].lng,
        result.zones,
        "fixed"
      );
      expect(exactMatch.surgeFixedAmount).toBe(4.0);
      expect(exactMatch.matchedZone).not.toBeNull();
      expect(exactMatch.matchedZone?.intensity).toBe("medium");
    });
  });

  describe("3. Nearby Drivers Dispatch Parity, Per-Category ETAs & Fairness Policy", () => {
    it("filters nearby drivers identically to dispatch (isLastJob, Stripe chargesEnabled, pending fees, expired docs, pet opt-in, Working Zone dropoff) and computes per-category ETAs", async () => {
      const nowIso = new Date().toISOString();
      const expiredIso = new Date(Date.now() - 86_400_000).toISOString();
      const validIso = new Date(Date.now() + 90 * 86_400_000).toISOString();

      const db = createMockDb({
        "platform_config/rides": {
          maxPendingPlatformFeesGbp: 20,
          maxDailyDriverHours: 12,
        },
        // Eligible Luxur + Standard pet-friendly driver ~0.6 mile away
        "users/d_good": {
          role: "fleet_driver",
          chargesEnabled: true,
          pendingPlatformFees: 5,
          isPetFriendly: true,
          vehicleCategories: ["standard", "executive"], // legacy executive normalizes to luxury
          verificationDocs: [{ type: "Driving License", status: "approved", expiryDate: validIso }],
        },
        "live_tracking/d_good": {
          isOnline: true,
          status: "available",
          lat: 53.655,
          lng: -1.785,
          updatedAt: nowIso,
          isPetFriendly: true,
          vehicleCategories: ["standard", "executive"],
        },
        // Excluded: isLastJob active
        "users/d_lastjob": { role: "fleet_driver", chargesEnabled: true, isLastJob: true, isPetFriendly: true, vehicleCategories: ["electric"] },
        "live_tracking/d_lastjob": { isOnline: true, status: "available", lat: 53.646, lng: -1.785, updatedAt: nowIso, isPetFriendly: true, vehicleCategories: ["electric"] },
        // Excluded: Stripe chargesEnabled false
        "users/d_nostripe": { role: "fleet_driver", chargesEnabled: false, isPetFriendly: true, vehicleCategories: ["6seater"] },
        "live_tracking/d_nostripe": { isOnline: true, status: "available", lat: 53.646, lng: -1.785, updatedAt: nowIso, isPetFriendly: true, vehicleCategories: ["6seater"] },
        // Excluded: pendingPlatformFees over cap
        "users/d_debt": { role: "fleet_driver", chargesEnabled: true, pendingPlatformFees: 25, isPetFriendly: true, vehicleCategories: ["8seater"] },
        "live_tracking/d_debt": { isOnline: true, status: "available", lat: 53.646, lng: -1.785, updatedAt: nowIso, isPetFriendly: true, vehicleCategories: ["8seater"] },
        // Excluded: expired document
        "users/d_expired": {
          role: "fleet_driver",
          chargesEnabled: true,
          isPetFriendly: true,
          vehicleCategories: ["wav"],
          insuranceExpiry: expiredIso,
          verificationDocs: [{ type: "Hire & Reward Insurance", status: "approved", expiryDate: expiredIso }],
        },
        "live_tracking/d_expired": { isOnline: true, status: "available", lat: 53.646, lng: -1.785, updatedAt: nowIso, isPetFriendly: true, vehicleCategories: ["wav"] },
        // Excluded: Working Zone 2mi radius fails because dropoff is ~10.6mi away
        "users/d_zone": {
          role: "fleet_driver",
          chargesEnabled: true,
          isPetFriendly: true,
          zoneEnabled: true,
          zoneMaxDistance: 2,
          homeLat: 53.6458,
          homeLng: -1.785,
          vehicleCategories: ["wav"],
        },
        "live_tracking/d_zone": { isOnline: true, status: "available", lat: 53.646, lng: -1.785, updatedAt: nowIso, isPetFriendly: true, vehicleCategories: ["wav"] },
        // Excluded: Pet-friendly undefined (strict opt-in required!)
        "users/d_nopet": { role: "fleet_driver", chargesEnabled: true, vehicleCategories: ["electric"] },
        "live_tracking/d_nopet": { isOnline: true, status: "available", lat: 53.646, lng: -1.785, updatedAt: nowIso, vehicleCategories: ["electric"] },
      });

      const res = await getSanitizedNearbyDrivers({
        db,
        lat: 53.6458,
        lng: -1.785,
        dropoffLat: 53.8, // ~10.6 miles north
        dropoffLng: -1.785,
        radiusMiles: 15,
        isPetFriendly: true,
      });

      expect(res.count).toBe(1);
      expect(res.availableCategories.sort()).toEqual(["luxury", "standard"]);
      expect(res.categoryAvailability.luxury.availableCount).toBe(1);
      expect(res.categoryAvailability.luxury.estimatedEtaMins).toBeGreaterThanOrEqual(2);
      expect(res.categoryAvailability.electric?.availableCount ?? 0).toBe(0);
      expect(res.categoryAvailability.wav?.availableCount ?? 0).toBe(0);
    });

    it("enforces strict pet opt-in and road-adjusted ETA in evaluateDriverOfferCandidate", () => {
      const nowMs = Date.now();
      const rejectNoPet = evaluateDriverOfferCandidate({
        driverUid: "d1",
        trackingData: {
          isOnline: true,
          status: "available",
          lat: 53.646,
          lng: -1.785,
          vehicleCategories: ["standard"],
          updatedAt: new Date(nowMs).toISOString(),
        },
        rideData: {
          pickupLat: 53.6458,
          pickupLng: -1.785,
          dropoffLat: 53.67,
          dropoffLng: -1.785,
          carCategory: "standard",
          isPetFriendly: true,
        },
        radiusMiles: 15,
        nowMs,
      });
      expect(rejectNoPet.eligible).toBe(false);
      expect(rejectNoPet.reason).toBe("not_pet_friendly");
      expect(estimateRoadAdjustedPickupEtaMins(3)).toBe(13);
    });

    it("honours live Admin dispatchRadiusMiles in runFairnessDispatchForRide", async () => {
      const nowIso = new Date().toISOString();
      const db = createMockDb({
        "platform_config/rides": {
          autoDispatchEnabled: true,
          dispatchRadiusMiles: 2, // Driver is ~4 miles away -> should NOT be offered
          dispatchTimeoutSeconds: 25,
          maxDailyDriverHours: 12,
        },
        "ride_requests/r_far": {
          status: "pending",
          riderId: "p1",
          pickupLat: 53.6458,
          pickupLng: -1.785,
          dropoffLat: 53.67,
          dropoffLng: -1.785,
          carCategory: "standard",
          declinedDriverIds: [],
          offeredDriverIds: [],
        },
        "users/d_4mi": { role: "fleet_driver", chargesEnabled: true, vehicleCategories: ["standard"] },
        "live_tracking/d_4mi": {
          isOnline: true,
          status: "available",
          lat: 53.704, // ~4.0 miles north
          lng: -1.785,
          updatedAt: nowIso,
          vehicleCategories: ["standard"],
        },
      });

      const res = await runFairnessDispatchForRide({ db, rideId: "r_far" });
      expect(res.dispatchedCount).toBe(0);
      expect(res.reason).toBe("no_eligible_drivers");
    });
  });

  describe("4. Wait Policy, Pickup No-Show Protection, Pre-Accept vs Active Surge & Stacked Promotion", () => {
    it("supports freeWaitMinutes = 0 across unified wait policy and booking creation", async () => {
      const zeroPolicy = resolveUnifiedWaitPolicy({ freeWaitMinutes: 0, driverWaitTimeLimitMins: 5 });
      expect(zeroPolicy.freeWaitMinutes).toBe(0);
      expect(zeroPolicy.freeWaitSeconds).toBe(0);
      expect(zeroPolicy.maxWaitSeconds).toBe(300);

      const db = createMockDb({
        "platform_config/rides": {
          baseFare: 3.5,
          distanceRate: 1.3,
          timeRate: 0.15,
          minFare: 5,
          freeWaitMinutes: 0,
          driverWaitTimeLimitMins: 5,
        },
        "users/p1": { role: "homeowner", name: "Pat" },
      });

      const created = await executeCreateRideBookingCommand({
        db,
        caller: { uid: "p1" },
        body: {
          pickup: "A",
          dropoff: "B",
          pickupLat: 53.6458,
          pickupLng: -1.785,
          dropoffLat: 53.7,
          dropoffLng: -1.785,
          distanceMiles: 4,
          durationMinutes: 10,
          carCategory: "executive", // legacy alias -> normalized to luxury
        },
      });
      expect(db.store[`ride_requests/${created.rideId}`].carCategory).toBe("luxury");
      expect(db.store[`ride_requests/${created.rideId}`].freeWaitMinutes).toBe(0);
      expect(db.store[`ride_requests/${created.rideId}`].driverWaitTimeLimitMins).toBe(5);
    });

    it("never trusts client surge on pre-accept edit and locks surge on active rides", async () => {
      const db = createMockDb({
        "platform_config/rides": {
          baseFare: 3.5,
          distanceRate: 1.3,
          timeRate: 0.15,
          minFare: 5,
          surgeEnabled: false,
          surgeModel: "fixed",
        },
        "ride_requests/r_pre": {
          status: "pending",
          riderId: "p1",
          pickup: "A",
          dropoff: "B",
          pickupLat: 53.6458,
          pickupLng: -1.785,
          dropoffLat: 53.7,
          dropoffLng: -1.785,
          distanceMiles: 4,
          durationMinutes: 10,
          carCategory: "standard",
          fareEstimate: 10.2,
          baseCalc: 10.2,
          surgeModel: "fixed",
          surgeMultiplier: 1.0,
          surgeFixedAmount: 0,
        },
        "ride_requests/r_active": {
          status: "in_progress",
          riderId: "p1",
          driverId: "d1",
          pickup: "A",
          dropoff: "B",
          pickupLat: 53.6458,
          pickupLng: -1.785,
          dropoffLat: 53.7,
          dropoffLng: -1.785,
          distanceMiles: 4,
          durationMinutes: 10,
          carCategory: "standard",
          fareEstimate: 15.2,
          baseCalc: 10.2,
          surgeModel: "fixed",
          surgeMultiplier: 1.0,
          surgeFixedAmount: 5.0,
        },
      });

      // Pre-accept: spoofed client surgeMultiplier/surgeFixedAmount is ignored -> server recomputes 0 surge
      await executePassengerUpdateRideCommand({
        db,
        caller: { uid: "p1" },
        rideId: "r_pre",
        body: { distanceMiles: 5, durationMinutes: 12, surgeMultiplier: 9.0, surgeFixedAmount: 50 },
      });
      expect(db.store["ride_requests/r_pre"].surgeFixedAmount).toBe(0);
      expect(db.store["ride_requests/r_pre"].surgeMultiplier).toBe(1.0);

      // Active ride: original £5.00 surge stays locked even when route changes
      await executePassengerUpdateRideCommand({
        db,
        caller: { uid: "p1" },
        rideId: "r_active",
        body: { distanceMiles: 5, durationMinutes: 12, surgeFixedAmount: 0 },
      });
      expect(db.store["ride_requests/r_active"].surgeFixedAmount).toBe(5.0);
    });

    it("enforces Pickup No-Show Driver Cancellation Protection after wait limit elapses", async () => {
      const sixMinsAgo = new Date(Date.now() - 6 * 60_000).toISOString();
      const db = createMockDb({
        "platform_config/rides": {
          baseFare: 3.5,
          abandonmentFeeGbp: 5.5,
          freeWaitMinutes: 3,
          driverWaitTimeLimitMins: 5,
        },
        "users/p1": { role: "homeowner", pendingCharges: 0, cancellationCount: 0 },
        "users/d1": { role: "fleet_driver", isStackingEnabled: true },
        "driver_metrics/d1": { date: new Date().toISOString().split("T")[0], dailyEarnings: 10 },
        "live_tracking/d1": { driverId: "d1", status: "on_ride", isOnline: true },
        "driver_status/d1": { isBusy: true, currentRideId: "r_noshow" },
        "ride_requests/r_noshow": {
          status: "arrived",
          riderId: "p1",
          driverId: "d1",
          arrivedAt: sixMinsAgo,
          driverWaitTimeLimitMins: 5,
          freeWaitMinutes: 3,
        },
      });

      const res = await executeCancelRideCommand({
        db,
        caller: { uid: "d1" },
        rideId: "r_noshow",
        cancelledBy: "driver",
        reason: "passenger_no_show",
      });

      expect(res.status).toBe("cancelled");
      expect(res.cancellationFee).toBe(5.5);
      expect(db.store["users/p1"].pendingCharges).toBe(5.5);
      expect(db.store["users/p1"].pendingChargesReason).toBe("Passenger pickup no-show fee");
      expect(db.store["driver_metrics/d1"].dailyEarnings).toBe(15.5);
      expect(db.store["live_tracking/d1"].status).toBe("available");
    });

    it("stamps stacked metadata on accept, lets passenger dismiss stacked delay via transition, and cleanly promotes Ride #2 on Ride #1 completion", async () => {
      const nowIso = new Date().toISOString();
      const db = createMockDb({
        "platform_config/rides": { maxPendingPlatformFeesGbp: 20, commissionRate: 0.12 },
        "users/d1": {
          role: "fleet_driver",
          driverApproved: true,
          name: "Sam Driver",
          chargesEnabled: true,
          isStackingEnabled: true,
          isPetFriendly: true,
          vehicleCategories: ["standard"],
          pendingPlatformFees: 0,
        },
        "users/p1": { role: "homeowner", name: "Rider One" },
        "users/p2": { role: "homeowner", name: "Rider Two" },
        "live_tracking/d1": {
          driverId: "d1",
          isOnline: true,
          status: "on_ride",
          activeRideId: "r1",
          isStackingEnabled: true,
          lat: 53.65,
          lng: -1.78,
          dropoffLat: 53.66,
          dropoffLng: -1.79,
          updatedAt: nowIso,
        },
        "driver_status/d1": { online: true, isBusy: true, currentRideId: "r1" },
        "ride_requests/r1": {
          status: "in_progress",
          riderId: "p1",
          driverId: "d1",
          fareEstimate: 12,
          distanceMiles: 3,
          durationMinutes: 8,
          dropoffLat: 53.66,
          dropoffLng: -1.79,
          paymentMethod: "cash",
        },
        "ride_requests/r2": {
          status: "offered",
          assignedDriverId: "d1",
          riderId: "p2",
          pickupLat: 53.665,
          pickupLng: -1.79,
          dropoffLat: 53.71,
          dropoffLng: -1.81,
          carCategory: "standard",
          isPetFriendly: true,
          fareEstimate: 18,
        },
      });

      // Driver accepts stacked Ride #2 while on Ride #1
      await executeAcceptRideCommand({ db, caller: { uid: "d1" }, body: { rideId: "r2" } });
      expect(db.store["ride_requests/r2"].isStacked).toBe(true);
      expect(db.store["ride_requests/r2"].isFinishingTrip).toBe(true);
      expect(db.store["ride_requests/r2"].stackedActiveDropoffLat).toBe(53.66);
      expect(db.store["live_tracking/d1"].queuedRideId).toBe("r2");

      // Simulate stacked delay notice & Passenger #2 dismissing it via server API
      db.store["ride_requests/r2"].stackedDriverDelay = 4;
      await executeTransitionRideCommand({
        db,
        caller: { uid: "p2" },
        rideId: "r2",
        action: "dismiss_stacked_delay",
      });
      expect(db.store["ride_requests/r2"].stackedDriverDelay).toBeUndefined();

      // Complete Ride #1 -> promotes Ride #2 cleanly
      await executeCompleteRideCommand({
        db,
        caller: { uid: "d1" },
        rideId: "r1",
        action: "auto_card",
      });
      expect(db.store["driver_status/d1"].currentRideId).toBe("r2");
      expect(db.store["live_tracking/d1"].isStackingEnabled).toBe(true);
      expect(db.store["live_tracking/d1"].dropoffLat).toBe(53.71);
      expect(db.store["live_tracking/d1"].dropoffLng).toBe(-1.81);
      expect(db.store["ride_requests/r2"].isFinishingTrip).toBe(false);
      expect(db.store["ride_requests/r2"].stackedActiveDropoffLat).toBeUndefined();
    });

    it("computes server-authoritative pickup wait on start trip and enforces live maxPendingPlatformFeesGbp on accept", async () => {
      const fiveMinsAgo = new Date(Date.now() - 5 * 60_000).toISOString();
      const db = createMockDb({
        "platform_config/rides": {
          maxPendingPlatformFeesGbp: 10,
          freeWaitMinutes: 3,
          driverWaitTimeLimitMins: 5,
        },
        "users/d_debt": { role: "fleet_driver", driverApproved: true, chargesEnabled: true, pendingPlatformFees: 12, vehicleCategories: ["standard"] },
        "ride_requests/r_debt": { status: "offered", assignedDriverId: "d_debt", riderId: "p1", carCategory: "standard" },
        "ride_requests/r_wait": {
          status: "arrived",
          riderId: "p1",
          driverId: "d_ok",
          arrivedAt: fiveMinsAgo,
          freeWaitMinutes: 3,
        },
      });

      await expect(
        executeAcceptRideCommand({ db, caller: { uid: "d_debt" }, body: { rideId: "r_debt" } })
      ).rejects.toThrow(/reached the £10\.00 platform limit/i);

      // Start trip after 5m arrived with 3m free wait -> server computes ~120s paid wait (not client 0s)
      await executeTransitionRideCommand({
        db,
        caller: { uid: "d_ok" },
        rideId: "r_wait",
        action: "in_progress",
        paidWaitSeconds: 0,
      });
      expect(db.store["ride_requests/r_wait"].paidWaitSeconds).toBeGreaterThanOrEqual(115);
    });
  });

  describe("5. loadRidesFareConfig defaults", () => {
    it("defaults maxDailyDriverHours to 12 and includes canonical 6-category multipliers & surge thresholds", async () => {
      const db = createMockDb({});
      const cfg = await loadRidesFareConfig(db);
      expect(cfg.maxDailyDriverHours).toBe(12);
      expect(Object.keys(cfg.vehicleMultipliers).sort()).toEqual([
        "6seater",
        "8seater",
        "electric",
        "luxury",
        "standard",
        "wav",
      ]);
      expect(cfg.surgeRules.lowRatioThreshold).toBe(1.0);
      expect(cfg.surgeRules.mediumRatioThreshold).toBe(2.0);
      expect(cfg.surgeRules.highRatioThreshold).toBe(3.0);
    });

    it("honours explicit £0.00 baseFare, timeRate, waitRatePerMinute and enforces global minFare floor on <1.0x promo multipliers", async () => {
      const db = createMockDb({
        "platform_config/rides": {
          baseFare: 0,
          distanceRate: 1.5,
          timeRate: 0,
          waitRatePerMinute: 0,
          minFare: 6.0,
          vehicleMultipliers: { standard: 1.0, electric: 0.75 },
        },
      });
      const cfg = await loadRidesFareConfig(db);
      expect(cfg.baseFare).toBe(0);
      expect(cfg.distanceRate).toBe(1.5);
      expect(cfg.timeRate).toBe(0);
      expect(cfg.waitRatePerMinute).toBe(0);
      expect(cfg.minFare).toBe(6.0);

      // 2 miles × £1.50 = £3.00 -> floored to minFare £6.00; electric 0.75x = £4.50 -> floored to global minFare £6.00
      const server = computeServerBookingFareEstimate({
        distanceMiles: 2,
        durationMinutes: 10,
        carCategory: "electric",
        ridesConfig: cfg,
      });
      const client = computeUnifiedFarePreview({
        distanceMiles: 2,
        durationMinutes: 10,
        carCategory: "electric",
        baseFare: cfg.baseFare,
        distanceRate: cfg.distanceRate,
        timeRate: cfg.timeRate,
        minFare: cfg.minFare,
        priorityFee: cfg.priorityFee,
        petFee: cfg.petFee,
        vehicleMultipliers: cfg.vehicleMultipliers,
      });
      expect(server.fareEstimate).toBe(6.0);
      expect(client.totalEstimate).toBe(6.0);
    });
  });
});
