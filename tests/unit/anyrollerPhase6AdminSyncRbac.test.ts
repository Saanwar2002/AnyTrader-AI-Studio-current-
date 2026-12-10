import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  executeDeleteAnyRollerUserCommand,
  executeListAnyRollerUsersCommand,
} from "../../src/server/anyrollerTerminalSync.ts";
import { loadRidesFareConfig } from "../../src/server/rideFareCalculator.ts";
import {
  evaluateDriverOfferCandidate,
  runFairnessDispatchForRide,
} from "../../src/server/rideOfferDispatch.ts";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.join(ROOT, relPath), "utf8");

function createMockFirestore(initialCollections: Record<string, Record<string, any>> = {}) {
  const store: Record<string, Record<string, any>> = {};
  for (const [col, docs] of Object.entries(initialCollections)) {
    store[col] = {};
    for (const [id, data] of Object.entries(docs)) {
      store[col][id] = { ...data };
    }
  }
  const addedDocs: Record<string, Array<{ id: string; data: any }>> = {};

  const makeSnap = (col: string, id: string) => {
    const exists = Boolean(store[col] && Object.prototype.hasOwnProperty.call(store[col], id));
    const data = exists ? { ...store[col][id] } : undefined;
    return {
      id,
      exists,
      data: () => data,
    };
  };

  const makeQuery = (col: string, filters: Array<{ field: string; op: string; value: any }> = [], maxLimit?: number) => {
    const queryObj: any = {
      where: (field: string, op: string, value: any) =>
        makeQuery(col, [...filters, { field, op, value }], maxLimit),
      limit: (n: number) => makeQuery(col, filters, n),
      get: async () => {
        const colDocs = store[col] || {};
        let entries = Object.entries(colDocs);
        for (const f of filters) {
          entries = entries.filter(([, d]) => {
            const v = d?.[f.field];
            if (f.op === "==") return v === f.value;
            if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(v);
            return true;
          });
        }
        if (typeof maxLimit === "number") {
          entries = entries.slice(0, maxLimit);
        }
        return {
          docs: entries.map(([id, data]) => ({
            id,
            exists: true,
            data: () => ({ ...data }),
          })),
        };
      },
    };
    return queryObj;
  };

  const db: any = {
    store,
    addedDocs,
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: any, opts?: { merge?: boolean }) => ref.set(data, opts),
        update: (ref: any, patch: any) => ref.update(patch),
        delete: (ref: any) => ref.delete(),
      };
      return fn(tx);
    },
    collection: (col: string) => ({
      doc: (id?: string) => {
        const docId = id || `${col}_${Math.random().toString(36).slice(2, 10)}`;
        return {
          id: docId,
          get: async () => makeSnap(col, docId),
          set: async (data: any, opts?: { merge?: boolean }) => {
            if (!store[col]) store[col] = {};
            store[col][docId] = opts?.merge ? { ...(store[col][docId] || {}), ...data } : { ...data };
          },
          update: async (patch: any) => {
            if (!store[col]) store[col] = {};
            store[col][docId] = { ...(store[col][docId] || {}), ...patch };
          },
          delete: async () => {
            if (store[col]) delete store[col][docId];
          },
        };
      },
      add: async (data: any) => {
        const docId = `${col}_${Math.random().toString(36).slice(2, 10)}`;
        if (!store[col]) store[col] = {};
        store[col][docId] = { ...data };
        if (!addedDocs[col]) addedDocs[col] = [];
        addedDocs[col].push({ id: docId, data });
        return { id: docId };
      },
      where: (field: string, op: string, value: any) =>
        makeQuery(col, [{ field, op, value }]),
      limit: (n: number) => makeQuery(col, [], n),
      get: async () => makeQuery(col).get(),
    }),
  };

  return db;
}

describe("AnyRoller Phase 6 — Admin ↔ Live App Sync, RBAC, User Deletion & Dispatch Controls", () => {
  describe("R6-01: Authoritative Driver Queries & Live Tracking Sync", () => {
    it("executeListAnyRollerUsersCommand includes dual-role isDriver accounts and exposes vehicle, zone, and compliance fields", async () => {
      const db = createMockFirestore({
        users: {
          dual_driver_1: {
            name: "Tariq Dual",
            email: "tariq@example.com",
            role: "tradesperson",
            isDriver: true,
            driverApproved: true,
            vehicleCategory: "electric",
            vehicleCategories: ["standard", "electric"],
            requestedVehicleCategories: ["standard", "electric", "luxury"],
            isPetFriendly: true,
            zoneEnabled: true,
            zoneMaxDistance: 8,
            homeLat: 51.5074,
            homeLng: -0.1278,
            homeAddress: "London SW1A",
            verificationDocs: [{ type: "PHV Licence", status: "pending" }],
            plate: "EV26 ANY",
          },
          pure_trader_1: {
            name: "Bob Plumber",
            email: "bob@example.com",
            role: "tradesperson",
            isDriver: false,
          },
        },
      });

      const res = await executeListAnyRollerUsersCommand({
        db,
        caller: { uid: "admin_1", isAdmin: true },
        role: "driver",
        limit: 300,
      });

      expect(res.success).toBe(true);
      expect(res.users.map((u) => u.id)).toEqual(["dual_driver_1"]);
      const row = res.users[0];
      expect(row.vehicleCategories).toEqual(["standard", "electric"]);
      expect(row.requestedVehicleCategories).toEqual(["standard", "electric", "luxury"]);
      expect(row.isPetFriendly).toBe(true);
      expect(row.zoneEnabled).toBe(true);
      expect(row.zoneMaxDistance).toBe(8);
      expect(row.homeLat).toBe(51.5074);
      expect(row.homeLng).toBe(-0.1278);
      expect(row.homeAddress).toBe("London SW1A");
      expect(row.verificationDocs).toHaveLength(1);
      expect(row.plate).toBe("EV26 ANY");
    });

    it("ZonesGeofences, VehicleManagement, and DocumentCompliance use authoritative driver listing and conditional live_tracking sync", () => {
      const zonesSrc = readRepoFile("src/components/anyroller/ZonesGeofences.tsx");
      const vehiclesSrc = readRepoFile("src/components/anyroller/VehicleManagement.tsx");
      const docsSrc = readRepoFile("src/components/anyroller/DocumentCompliance.tsx");

      for (const src of [zonesSrc, vehiclesSrc, docsSrc]) {
        expect(src).toContain("/api/admin/anyroller/users?role=driver&limit=300");
        expect(src).not.toMatch(/query\(\s*collection\(\s*db,\s*["']users["']\s*\),\s*limit\(/);
      }

      // Live tracking sync strictly checks trackingSnap.exists() so offline drivers are never created as online
      expect(zonesSrc).toContain('doc(db, "live_tracking", driverId)');
      expect(zonesSrc).toContain("if (trackingSnap.exists())");
      expect(vehiclesSrc).toContain('doc(db, "live_tracking", driverId)');
      expect(vehiclesSrc).toContain("if (trackingSnap.exists())");
    });
  });

  describe("R6-02: PaymentsRevenue, RidesCommandCenter & DriversList Live Parity", () => {
    it("PaymentsRevenue uses live config commission fallback, genuine timeRange filtering, real CSV export, and zero hardcoded trends", () => {
      const src = readRepoFile("src/components/anyroller/PaymentsRevenue.tsx");
      expect(src).toContain("resolveLiveDriverPricingConfig");
      expect(src).toContain("escapeCsvCell");
      expect(src).toContain("openSafeExternalUrl");
      expect(src).toContain("https://dashboard.stripe.com");
      expect(src).toContain("Card / Wallet");
      expect(src).toContain("Stripe QR");
      expect(src).toContain("Cash");
      expect(src).toContain("Sync Stripe");
      expect(src).toContain("Export Report");
      expect(src).not.toContain("+8.4%");
      expect(src).not.toContain("+1.2%");
      expect(src).not.toMatch(/\*\s*0\.12\b/);
    });

    it("RidesCommandCenter aligns strictly to canonical stateMachine statuses with zero in_transit or Math.random", () => {
      const src = readRepoFile("src/components/RidesCommandCenter.tsx");
      expect(src).not.toContain("in_transit");
      expect(src).not.toContain("Math.random()");
      expect(src).toContain("in_progress");
      expect(src).toContain("arriving");
      expect(src).toContain("searching");
      expect(src).toContain("offered");
      expect(src).toContain("rider_abandoned");
    });

    it("DriversList checks live online/busy flags and surfaces ON RIDE / BREAK badge", () => {
      const src = readRepoFile("src/components/anyroller/DriversList.tsx");
      expect(src).toContain("statusDoc.online === true");
      expect(src).toContain('statusDoc.status === "busy"');
      expect(src).toContain("ON RIDE / BREAK");
    });
  });

  describe("R6-03: AnyRoller Admin RBAC & Authoritative Super-Admin User Deletion", () => {
    it("executeDeleteAnyRollerUserCommand rejects non-admins and purges users, live_tracking, driver_status, and writes audit log", async () => {
      const db = createMockFirestore({
        users: {
          driver_del_1: {
            name: "Delete Me",
            email: "delete@example.com",
            role: "driver",
            isDriver: true,
          },
        },
        public_profiles: {
          driver_del_1: { name: "Delete Me" },
        },
        live_tracking: {
          driver_del_1: { isOnline: true, lat: 51.5, lng: -0.1 },
        },
        driver_status: {
          driver_del_1: { online: true, status: "online" },
        },
      });

      await expect(
        executeDeleteAnyRollerUserCommand({
          db,
          caller: { uid: "regular_user", isAdmin: false },
          targetUid: "driver_del_1",
        })
      ).rejects.toThrow(/Admin privileges are required/i);

      const updateUserMock = vi.fn(async () => undefined);
      const deleteUserMock = vi.fn(async () => undefined);
      const revokeTokensMock = vi.fn(async () => undefined);
      const authClient = {
        updateUser: updateUserMock,
        deleteUser: deleteUserMock,
        revokeRefreshTokens: revokeTokensMock,
      };

      const res = await executeDeleteAnyRollerUserCommand({
        db,
        authClient,
        caller: { uid: "super_admin_1", isAdmin: true, email: "boss@anytrader.uk" },
        targetUid: "driver_del_1",
        reason: "Duplicate test driver",
      });

      expect(res.success).toBe(true);
      expect(res.targetUid).toBe("driver_del_1");
      expect(res.liveTrackingRemoved).toBe(true);
      expect(res.driverStatusRemoved).toBe(true);
      expect(res.authDeleted).toBe(true);
      expect(deleteUserMock).toHaveBeenCalledWith("driver_del_1");
      expect(db.store.users.driver_del_1).toBeUndefined();
      expect(db.store.public_profiles.driver_del_1).toBeUndefined();
      expect(db.store.live_tracking.driver_del_1).toBeUndefined();
      expect(db.store.driver_status.driver_del_1).toBeUndefined();
      expect(db.addedDocs.admin_audit_logs?.some((e: any) => e.data?.action === "ANYROLLER_USER_DELETED")).toBe(true);
    });

    it("server.ts mounts super-admin deletion route and DriversList/RidersList never call direct client deleteDoc", () => {
      const serverSrc = readRepoFile("server.ts");
      expect(serverSrc).toContain('"/api/admin/anyroller/users/:userId/delete"');
      expect(serverSrc).toContain('requireAdminTier("super_admin", "deleting AnyRoller user accounts")');

      const driversSrc = readRepoFile("src/components/anyroller/DriversList.tsx");
      const ridersSrc = readRepoFile("src/components/anyroller/RidersList.tsx");
      expect(driversSrc).not.toContain("deleteDoc");
      expect(ridersSrc).not.toContain("deleteDoc");
      expect(driversSrc).toContain("/api/admin/anyroller/users/");
      expect(ridersSrc).toContain("/api/admin/anyroller/users/");
    });

    it("useAdminCapabilities RBAC is wired across AnyRollerAdmin and all mutating tabs", () => {
      const files = [
        "src/components/AnyRollerAdmin.tsx",
        "src/components/RidesCommandCenter.tsx",
        "src/components/anyroller/ZonesGeofences.tsx",
        "src/components/anyroller/VehicleManagement.tsx",
        "src/components/anyroller/DocumentCompliance.tsx",
        "src/components/anyroller/DriversList.tsx",
        "src/components/anyroller/RidersList.tsx",
        "src/components/anyroller/DispatchEngine.tsx",
        "src/components/anyroller/PricingFares.tsx",
        "src/components/anyroller/PrioritySettings.tsx",
        "src/components/anyroller/SOSManager.tsx",
        "src/components/anyroller/SupportTickets.tsx",
        "src/components/anyroller/GlobalSettings.tsx",
      ];
      for (const file of files) {
        const src = readRepoFile(file);
        expect(src, `${file} must import and use useAdminCapabilities`).toContain("useAdminCapabilities");
      }
    });
  });

  describe("R6-04: Live Dispatch Toggles (staggeredPriorityMatching & stackedRidesEnabled) & GlobalSettings", () => {
    it("loadRidesFareConfig reads staggeredPriorityMatching and stackedRidesEnabled with true defaults", async () => {
      const dbDisabled = createMockFirestore({
        platform_config: {
          rides: {
            staggeredPriorityMatching: false,
            stackedRidesEnabled: false,
          },
        },
      });
      const cfgOff = await loadRidesFareConfig(dbDisabled);
      expect(cfgOff.staggeredPriorityMatching).toBe(false);
      expect(cfgOff.stackedRidesEnabled).toBe(false);

      const dbDefault = createMockFirestore({
        platform_config: { rides: {} },
      });
      const cfgDefault = await loadRidesFareConfig(dbDefault);
      expect(cfgDefault.staggeredPriorityMatching).toBe(true);
      expect(cfgDefault.stackedRidesEnabled).toBe(true);
    });

    it("evaluateDriverOfferCandidate rejects busy on_ride stacking when stackedRidesEnabled is false", () => {
      const nowMs = Date.now();
      const baseParams = {
        driverUid: "driver_busy_1",
        trackingData: {
          isOnline: true,
          status: "on_ride",
          isStackingEnabled: true,
          lat: 51.5074,
          lng: -0.1278,
          dropoffLat: 51.508,
          dropoffLng: -0.128,
          lastHeartbeatAtMs: nowMs,
          vehicleCategories: ["standard"],
        },
        userData: {
          isDriver: true,
          driverApproved: true,
          vehicleCategories: ["standard"],
          isStackingEnabled: true,
        },
        rideData: {
          pickupLat: 51.5085,
          pickupLng: -0.1282,
          dropoffLat: 51.52,
          dropoffLng: -0.14,
          carCategory: "standard",
        },
        passengerId: "rider_1",
        radiusMiles: 10,
        nowMs,
      };

      const disabledEval = evaluateDriverOfferCandidate({
        ...baseParams,
        stackedRidesEnabled: false,
      });
      expect(disabledEval.eligible).toBe(false);
      expect(disabledEval.reason).toBe("stacking_disabled_globally");

      const enabledEval = evaluateDriverOfferCandidate({
        ...baseParams,
        stackedRidesEnabled: true,
      });
      expect(enabledEval.eligible).toBe(true);
    });

    it("runFairnessDispatchForRide bypasses Wave 1/2 exclusive matching and dispatches in broadcast_fallback when staggeredPriorityMatching is false", async () => {
      const nowMs = Date.now();
      const db = createMockFirestore({
        platform_config: {
          rides: {
            autoDispatchEnabled: true,
            staggeredPriorityMatching: false,
            stackedRidesEnabled: true,
            dispatchRadiusMiles: 10,
          },
        },
        ride_requests: {
          ride_broadcast_1: {
            status: "pending",
            passengerId: "rider_1",
            pickupLat: 51.5074,
            pickupLng: -0.1278,
            dropoffLat: 51.52,
            dropoffLng: -0.14,
            carCategory: "standard",
            dispatchAttempts: 0,
            fareEstimate: 14.5,
          },
        },
        live_tracking: {
          driver_1: {
            driverId: "driver_1",
            isOnline: true,
            status: "available",
            lat: 51.5076,
            lng: -0.1279,
            lastHeartbeatAtMs: nowMs,
            vehicleCategories: ["standard"],
          },
          driver_2: {
            driverId: "driver_2",
            isOnline: true,
            status: "available",
            lat: 51.508,
            lng: -0.1281,
            lastHeartbeatAtMs: nowMs,
            vehicleCategories: ["standard"],
          },
        },
        users: {
          driver_1: { isDriver: true, driverApproved: true, vehicleCategories: ["standard"] },
          driver_2: { isDriver: true, driverApproved: true, vehicleCategories: ["standard"] },
          rider_1: { role: "passenger" },
        },
      });

      const res = await runFairnessDispatchForRide({
        db,
        rideId: "ride_broadcast_1",
        nowMs,
        force: true,
      });

      expect(res.success).toBe(true);
      expect(res.mode).toBe("broadcast_fallback");
      expect(res.matchedDrivers).toBe(2);
      expect(db.store.ride_requests.ride_broadcast_1.dispatchMode).toBe("broadcast_fallback");
    });

    it("DispatchEngine replaces dead biddingFallbackEnabled with live stackedRidesEnabled and GlobalSettings exposes live jump cards + super-admin gate", () => {
      const dispatchSrc = readRepoFile("src/components/anyroller/DispatchEngine.tsx");
      expect(dispatchSrc).toContain("stackedRidesEnabled");
      expect(dispatchSrc).toContain("staggeredPriorityMatching");
      expect(dispatchSrc).not.toContain("biddingFallbackEnabled");

      const settingsSrc = readRepoFile("src/components/anyroller/GlobalSettings.tsx");
      expect(settingsSrc).toContain("onNavigateTab");
      expect(settingsSrc).toContain("Super-Admin Local Preview Simulator");
      expect(settingsSrc).toContain("canSuperAdmin");
    });
  });

  describe("R6-05 & Safety Locks: Stub Cleanup and Locked HUD Preservation", () => {
    it("AnyRollerAdmin no longer eagerly imports any of the 13 dead stub/mock admin components", () => {
      const adminSrc = readRepoFile("src/components/AnyRollerAdmin.tsx");
      const prunedModules = [
        "./anyroller/RideHistory",
        "./anyroller/ScheduledRides",
        "./anyroller/LiveMap",
        "./anyroller/SubscriptionManager",
        "./anyroller/CorporatePortal",
        "./anyroller/RatingsReviews",
        "./anyroller/BroadcastMessaging",
        "./anyroller/Promotions",
        "./anyroller/Referrals",
        "./anyroller/Analytics",
        "./anyroller/AnyTraderIntegration",
        "./anyroller/AdminUsers",
        "./anyroller/AuditLog",
      ];
      for (const mod of prunedModules) {
        expect(adminSrc, `AnyRollerAdmin must not import dead stub ${mod}`).not.toContain(mod);
      }
      expect(adminSrc).toContain("onNavigateTab={setActiveScreen}");
    });

    it("DriverTerminal locked HUD navigation styling (#2563EB transparent + white drop-shadow) remains untouched", () => {
      const terminalSrc = readRepoFile("src/components/driver/DriverTerminal.tsx");
      expect(terminalSrc).toContain("#2563EB");
      expect(terminalSrc).toContain("drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]");
    });
  });
});
