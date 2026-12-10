import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  buildPassengerLiveTrackingDocId,
  PASSENGER_LIVE_TRACKING_PREFIX,
} from "../../src/lib/anyrollerVehicleAndFare";
import { executeAcceptRideCommand } from "../../src/server/driverAuthorization";

const ROOT = path.resolve(__dirname, "../..");

function createMockDb(initialDocs: Record<string, Record<string, any>>) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(initialDocs)) {
    store.set(k, { ...v });
  }

  const applyMerge = (existing: Record<string, any> | undefined, data: Record<string, any>) => {
    const next: Record<string, any> = { ...(existing || {}) };
    for (const [k, val] of Object.entries(data)) {
      if (val && typeof val === "object" && (val as any)._methodName === "FieldValue.delete") {
        delete next[k];
      } else {
        next[k] = val;
      }
    }
    return next;
  };

  const makeRef = (colPath: string, id: string) => ({
    id,
    path: `${colPath}/${id}`,
    get: async () => {
      const data = store.get(`${colPath}/${id}`);
      return {
        exists: Boolean(data),
        id,
        data: () => (data ? { ...data } : undefined),
      };
    },
    set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
      const key = `${colPath}/${id}`;
      store.set(key, opts?.merge ? applyMerge(store.get(key), data) : { ...data });
    },
    update: async (data: Record<string, any>) => {
      const key = `${colPath}/${id}`;
      store.set(key, applyMerge(store.get(key), data));
    },
  });

  return {
    _store: store,
    collection: (colPath: string) => ({
      doc: (id: string) => makeRef(colPath, id),
    }),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          const key = ref.path;
          store.set(key, opts?.merge ? applyMerge(store.get(key), data) : { ...data });
        },
        update: (ref: any, data: Record<string, any>) => {
          const key = ref.path;
          store.set(key, applyMerge(store.get(key), data));
        },
      };
      return fn(tx);
    },
  };
}

describe("AnyRoller Phase 2 — Live Tracking Isolation, Driver Preferences Rules & Bounded Listeners", () => {
  describe("R2-01: Ride-Scoped Passenger Live Tracking Isolation", () => {
    it("builds deterministic passenger_{rideId} doc IDs without double-prefixing", () => {
      expect(PASSENGER_LIVE_TRACKING_PREFIX).toBe("passenger_");
      expect(buildPassengerLiveTrackingDocId("ride_abc123")).toBe("passenger_ride_abc123");
      expect(buildPassengerLiveTrackingDocId("passenger_ride_abc123")).toBe("passenger_ride_abc123");
      expect(buildPassengerLiveTrackingDocId("   ")).toBe("");
    });

    it("stamps live_tracking/passenger_{rideId} on accept AND protects dual-role online driver's own live_tracking/{uid}", async () => {
      const futureIso = new Date(Date.now() + 90 * 86400 * 1000).toISOString();
      const db = createMockDb({
        "users/driver_assigned": {
          role: "fleet_driver",
          isDriver: true,
          driverApproved: true,
          name: "Assigned Driver",
          stripeAccountId: "acct_assigned",
          chargesEnabled: true,
          payoutsEnabled: true,
          vehicleCategories: ["standard"],
          verificationDocs: {
            drivingLicense: { status: "approved", expiryDate: futureIso },
            taxiBadge: { status: "approved", expiryDate: futureIso },
            insurance: { status: "approved", expiryDate: futureIso },
            vehiclePlate: { status: "approved", expiryDate: futureIso },
          },
        },
        "live_tracking/driver_assigned": {
          driverId: "driver_assigned",
          isOnline: true,
          status: "available",
          lat: 53.646,
          lng: -1.785,
        },
        // Dual-role passenger who ALSO has an online driver presence doc at live_tracking/dual_role_user
        "live_tracking/dual_role_user": {
          driverId: "dual_role_user",
          isOnline: true,
          status: "available",
          lat: 53.65,
          lng: -1.79,
        },
        "ride_requests/ride_dual_1": {
          status: "offered",
          assignedDriverId: "driver_assigned",
          passengerId: "dual_role_user",
          riderId: "dual_role_user",
          pickupLat: 53.646,
          pickupLng: -1.785,
          dropoffLat: 53.66,
          dropoffLng: -1.77,
          vehicleCategory: "standard",
        },
      });

      await executeAcceptRideCommand({
        db,
        caller: { uid: "driver_assigned", role: "fleet_driver" },
        body: { rideId: "ride_dual_1" },
      });

      // New isolated ride-scoped passenger pin doc is stamped with assigned driver
      const isolatedPaxTrack = db._store.get("live_tracking/passenger_ride_dual_1");
      expect(isolatedPaxTrack).toBeDefined();
      expect(isolatedPaxTrack?.rideId).toBe("ride_dual_1");
      expect(isolatedPaxTrack?.passengerId).toBe("dual_role_user");
      expect(isolatedPaxTrack?.driverId).toBe("driver_assigned");
      expect(isolatedPaxTrack?.isPassenger).toBe(true);

      // Dual-role user's own driver presence doc MUST NOT be overwritten with another driver's ID!
      const dualDriverOwnDoc = db._store.get("live_tracking/dual_role_user");
      expect(dualDriverOwnDoc?.driverId).toBe("dual_role_user");
      expect(dualDriverOwnDoc?.isOnline).toBe(true);
      expect(dualDriverOwnDoc?.isPassenger).toBeUndefined();
    });

    it("enforces ride-scoped passenger_{rideId} participant checks in firestore.rules and client components", () => {
      const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
      expect(rules).toContain("function isPassengerLiveTrackingDocId(docId)");
      expect(rules).toContain("function isRidePassengerForTrackingDoc(docId)");
      expect(rules).toContain("function isRideParticipantForTrackingDoc(docId)");
      expect(rules).toContain("!request.resource.data.keys().hasAny(['driverId', 'isOnline'])");

      const bookingSrc = fs.readFileSync(
        path.join(ROOT, "src/components/passenger/PassengerBooking.tsx"),
        "utf8"
      );
      expect(bookingSrc).toContain("buildPassengerLiveTrackingDocId(currentRideId)");
      expect(bookingSrc).not.toContain('doc(db, "live_tracking", user.uid)');

      const terminalSrc = fs.readFileSync(
        path.join(ROOT, "src/components/driver/DriverTerminal.tsx"),
        "utf8"
      );
      expect(terminalSrc).toContain("buildPassengerLiveTrackingDocId(activeRide.id)");
      expect(terminalSrc).not.toContain('doc(db, "live_tracking", activeRide.userId)');
    });
  });

  describe("R2-02 & R2-03: Driver Preferences (isPetFriendly & requestedVehicleCategories) Rules", () => {
    it("allowlists and strictly validates isPetFriendly and requestedVehicleCategories while keeping vehicleCategories admin-only", () => {
      const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
      expect(rules).toContain("'isPetFriendly', 'requestedVehicleCategories'");
      expect(rules).toContain("request.resource.data.isPetFriendly is bool");
      expect(rules).toContain(
        "request.resource.data.requestedVehicleCategories.hasOnly(['standard', 'electric', 'luxury', '6seater', '8seater', 'wav'])"
      );
      // Approved vehicleCategories MUST NOT appear inside the user self-update allowlist
      const updateAllowlistMatch = rules.match(
        /affectedKeys\(\)\.hasOnly\(\[([\s\S]*?)\]\)/
      );
      expect(updateAllowlistMatch).toBeTruthy();
      expect(updateAllowlistMatch?.[1]).not.toContain("'vehicleCategories'");
      expect(updateAllowlistMatch?.[1]).not.toContain("'vehicleCategory'");
    });
  });

  describe("R2-04: Bounded Real-Time onSnapshot Listeners Across AnyRoller", () => {
    it("bounds reported_hazards, ride offers, ride chat, and ride history listeners with explicit limit(...)", () => {
      const terminalSrc = fs.readFileSync(
        path.join(ROOT, "src/components/driver/DriverTerminal.tsx"),
        "utf8"
      );
      expect(terminalSrc).toMatch(/collection\(db,\s*"reported_hazards"\),[\s\S]{0,120}limit\(50\)/);
      expect(terminalSrc).toMatch(/where\("assignedDriverId",\s*"==",\s*user\.uid\),[\s\S]{0,80}limit\(25\)/);
      expect(terminalSrc).toMatch(/where\("offeredDriverIds",\s*"array-contains",\s*user\.uid\),[\s\S]{0,80}limit\(25\)/);
      expect(terminalSrc).toMatch(/collection\(db,\s*"ride_requests",\s*activeRide\.id,\s*"chat"\),[\s\S]{0,80}limit\(100\)/);

      const bookingSrc = fs.readFileSync(
        path.join(ROOT, "src/components/passenger/PassengerBooking.tsx"),
        "utf8"
      );
      expect(bookingSrc).toMatch(/collection\(db,\s*"ride_requests",\s*currentRideId,\s*"chat"\),[\s\S]{0,80}limit\(100\)/);

      const historySrc = fs.readFileSync(
        path.join(ROOT, "src/components/passenger/PassengerRideHistory.tsx"),
        "utf8"
      );
      expect(historySrc).toMatch(/where\("riderId",\s*"==",\s*user\.uid\),[\s\S]{0,80}limit\(100\)/);

      const rideChatSrc = fs.readFileSync(
        path.join(ROOT, "src/components/driver/RideChat.tsx"),
        "utf8"
      );
      expect(rideChatSrc).toMatch(/collection\(db,\s*"ride_requests",\s*rideId,\s*"chat"\),[\s\S]{0,80}limit\(100\)/);
    });

    it("preserves the locked Driver Terminal HUD styling (#2563EB transparent + faint white drop shadow)", () => {
      const terminalSrc = fs.readFileSync(
        path.join(ROOT, "src/components/driver/DriverTerminal.tsx"),
        "utf8"
      );
      expect(terminalSrc).toContain("#2563EB");
      expect(terminalSrc).toContain("drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]");
    });
  });
});
