import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createAppCheckMiddleware } from "../../src/server/appCheckMiddleware.ts";
import {
  findExpiredDriverDocuments,
  resolveAuthoritativeDriverCategories,
  validateDriverGpsSignal,
  capPaidWaitSecondsAuthoritative,
} from "../../src/server/driverComplianceGuards.ts";
import {
  assertAuthoritativeDriverEligibility,
  executeAcceptRideCommand,
} from "../../src/server/driverAuthorization.ts";
import { evaluateDriverOfferCandidate } from "../../src/server/rideOfferDispatch.ts";
import { computeAuthoritativeRideFare, DEFAULT_RIDES_FARE_CONFIG } from "../../src/server/rideFareCalculator.ts";

function createMockFirestore(initial: Record<string, Record<string, any>>) {
  const store = new Map<string, Record<string, any>>();
  for (const [key, val] of Object.entries(initial)) {
    store.set(key, { ...val });
  }

  const makeDocRef = (col: string, id: string) => ({
    id,
    path: `${col}/${id}`,
    get: async () => {
      const data = store.get(`${col}/${id}`);
      return {
        id,
        exists: data !== undefined,
        data: () => (data ? { ...data } : undefined),
      };
    },
    update: async (patch: Record<string, any>) => {
      const existing = store.get(`${col}/${id}`) || {};
      store.set(`${col}/${id}`, { ...existing, ...patch });
    },
    set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
      const existing = opts?.merge ? store.get(`${col}/${id}`) || {} : {};
      store.set(`${col}/${id}`, { ...existing, ...data });
    },
  });

  const db: any = {
    _store: store,
    collection: (col: string) => ({
      doc: (id: string) => makeDocRef(col, id),
    }),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (ref: any) => ref.get(),
        update: (ref: any, patch: Record<string, any>) => {
          const existing = store.get(ref.path) || {};
          store.set(ref.path, { ...existing, ...patch });
        },
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          const existing = opts?.merge ? store.get(ref.path) || {} : {};
          store.set(ref.path, { ...existing, ...data });
        },
      };
      return fn(tx);
    },
  };
  return db;
}

describe("Anti-Mod & Server-Side Abuse Security Hardening", () => {
  describe("Gap #1: Firebase App Check / Play Integrity Middleware", () => {
    const makeRes = () => {
      const res: any = {
        statusCode: 200,
        body: null,
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(payload: any) {
          this.body = payload;
          return this;
        },
      };
      return res;
    };

    it("passes through cleanly when neither enforce nor monitor flags are active", async () => {
      const verifyToken = vi.fn();
      const mw = createAppCheckMiddleware({
        verifyToken,
        getEnforceFlag: () => false,
        getMonitorFlag: () => false,
      });
      const next = vi.fn();
      await mw({ method: "POST", path: "/api/rides/accept", headers: {} } as any, makeRes(), next);
      expect(next).toHaveBeenCalledOnce();
      expect(verifyToken).not.toHaveBeenCalled();
    });

    it("rejects missing App Check header with 401 when ENFORCE_APP_CHECK=true", async () => {
      const mw = createAppCheckMiddleware({
        verifyToken: vi.fn(),
        getEnforceFlag: () => true,
        getMonitorFlag: () => false,
      });
      const res = makeRes();
      const next = vi.fn();
      await mw({ method: "POST", path: "/api/rides/accept", headers: {} } as any, res, next);
      expect(res.statusCode).toBe(401);
      expect(res.body?.code).toBe("APP_CHECK_MISSING");
      expect(next).not.toHaveBeenCalled();
    });

    it("rejects invalid App Check token with 401 when ENFORCE_APP_CHECK=true", async () => {
      const mw = createAppCheckMiddleware({
        verifyToken: vi.fn().mockRejectedValue(new Error("invalid signature")),
        getEnforceFlag: () => true,
        getMonitorFlag: () => false,
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      const res = makeRes();
      const next = vi.fn();
      await mw(
        {
          method: "POST",
          path: "/api/rides/complete",
          headers: { "x-firebase-appcheck": "forged_token" },
        } as any,
        res,
        next
      );
      expect(res.statusCode).toBe(401);
      expect(res.body?.code).toBe("APP_CHECK_INVALID");
      expect(next).not.toHaveBeenCalled();
    });

    it("allows valid App Check token and attaches decoded claims when ENFORCE_APP_CHECK=true", async () => {
      const mw = createAppCheckMiddleware({
        verifyToken: vi.fn().mockResolvedValue({ appId: "1:123:android:abc" }),
        getEnforceFlag: () => true,
        getMonitorFlag: () => false,
      });
      const req: any = {
        method: "POST",
        path: "/api/rides/accept",
        headers: { "x-firebase-appcheck": "valid_play_integrity_jwt" },
      };
      const res = makeRes();
      const next = vi.fn();
      await mw(req, res, next);
      expect(next).toHaveBeenCalledOnce();
      expect(req.appCheck).toEqual({ appId: "1:123:android:abc" });
    });

    it("logs and passes through in APP_CHECK_MONITOR_ONLY dry-run mode", async () => {
      const warn = vi.fn();
      const mw = createAppCheckMiddleware({
        verifyToken: vi.fn().mockRejectedValue(new Error("bad token")),
        getEnforceFlag: () => false,
        getMonitorFlag: () => true,
        logger: { warn, error: vi.fn() },
      });
      const next = vi.fn();
      await mw({ method: "POST", path: "/api/rides/accept", headers: {} } as any, makeRes(), next);
      expect(next).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
    });
  });

  describe("Gap #2: Authoritative Vehicle Categories (Blocks live_tracking Tier Spoofing)", () => {
    it("ignores spoofed luxury/executive categories in live_tracking when users doc only approves standard", () => {
      const categories = resolveAuthoritativeDriverCategories(
        { vehicleCategories: ["standard"] },
        { vehicleCategories: ["standard", "luxury", "executive", "wav"] }
      );
      expect(categories).toEqual(["standard"]);
    });

    it("rejects luxury ride dispatch offer for standard driver who spoofed live_tracking.vehicleCategories", () => {
      const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0);
      const res = evaluateDriverOfferCandidate({
        driverUid: "drv_mod_1",
        trackingData: {
          isOnline: true,
          status: "available",
          lat: 51.5074,
          lng: -0.1278,
          vehicleCategories: ["standard", "luxury"],
          lastHeartbeatAtMs: nowMs,
        },
        userData: {
          role: "fleet_driver",
          driverApproved: true,
          vehicleCategories: ["standard"],
        },
        rideData: {
          pickupLat: 51.508,
          pickupLng: -0.128,
          carCategory: "luxury",
        },
        radiusMiles: 10,
        nowMs,
      });
      expect(res.eligible).toBe(false);
      expect(res.reason).toBe("category_mismatch");
    });

    it("blocks executeAcceptRideCommand when a standard driver tries to accept a luxury ride", async () => {
      const db = createMockFirestore({
        "users/drv_std": {
          role: "fleet_driver",
          driverApproved: true,
          vehicleCategories: ["standard"],
          chargesEnabled: true,
          pendingPlatformFees: 0,
        },
        "ride_requests/ride_lux_1": {
          status: "pending",
          passengerId: "pass_1",
          carCategory: "luxury",
          pickupLat: 51.5074,
          pickupLng: -0.1278,
        },
      });

      await expect(
        executeAcceptRideCommand({
          db,
          caller: { uid: "drv_std" },
          body: { rideId: "ride_lux_1" },
        })
      ).rejects.toThrow(/vehicle category is not eligible/i);
    });

    it("blocks executeAcceptRideCommand when driver exceeds pendingPlatformFees cap or has chargesEnabled=false", async () => {
      const dbDebt = createMockFirestore({
        "users/drv_debt": {
          role: "fleet_driver",
          driverApproved: true,
          pendingPlatformFees: 65,
        },
        "ride_requests/ride_1": { status: "pending", passengerId: "pass_1" },
      });
      await expect(
        executeAcceptRideCommand({
          db: dbDebt,
          caller: { uid: "drv_debt" },
          body: { rideId: "ride_1" },
        })
      ).rejects.toThrow(/pending cash commission balance/i);

      const dbStripe = createMockFirestore({
        "users/drv_unverified_stripe": {
          role: "fleet_driver",
          driverApproved: true,
          chargesEnabled: false,
        },
        "ride_requests/ride_2": { status: "pending", passengerId: "pass_1" },
      });
      await expect(
        executeAcceptRideCommand({
          db: dbStripe,
          caller: { uid: "drv_unverified_stripe" },
          body: { rideId: "ride_2" },
        })
      ).rejects.toThrow(/Stripe payout verification/i);
    });
  });

  describe("Gap #3: Firestore Rules Lock Legacy Direct Driver Writes on ride_requests", () => {
    it("removes direct driver ride acceptance and status update branches from firestore.rules", () => {
      const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
      const rideRequestsBlockMatch = rules.match(/match \/ride_requests\/\{rideId\}[\s\S]*?allow delete: if isAdmin\(\);/);
      expect(rideRequestsBlockMatch).not.toBeNull();
      const rideRequestsBlock = rideRequestsBlockMatch![0];

      expect(rideRequestsBlock).not.toContain("// Assigned driver updates:");
      expect(rideRequestsBlock).not.toContain("// Driver accepting a pending ride:");
      expect(rideRequestsBlock).not.toContain("hasOnly(['status', 'driverId', 'assignedDriverId', 'updatedAt'])");
      expect(rideRequestsBlock).not.toContain("hasOnly(['status', 'location', 'updatedAt'])");
    });
  });

  describe("Gap #4: GPS Spoofing & Server-Timestamp Wait-Time Defenses", () => {
    it("rejects mock-location providers and Null-Island (0, 0) coordinates", () => {
      expect(validateDriverGpsSignal({ lat: 51.5, lng: -0.1, isFromMockProvider: true })).toEqual({
        valid: false,
        reason: "mock_location_detected",
      });
      expect(validateDriverGpsSignal({ lat: 51.5, lng: -0.1, mockLocation: true })).toEqual({
        valid: false,
        reason: "mock_location_detected",
      });
      expect(validateDriverGpsSignal({ lat: 0, lng: 0 })).toEqual({
        valid: false,
        reason: "null_island_coordinates",
      });
      expect(validateDriverGpsSignal({ lat: 51.5074, lng: -0.1278 })).toEqual({ valid: true });
    });

    it("rejects mock-location drivers in evaluateDriverOfferCandidate", () => {
      const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0);
      const res = evaluateDriverOfferCandidate({
        driverUid: "drv_spoof_gps",
        trackingData: {
          isOnline: true,
          status: "available",
          lat: 51.5074,
          lng: -0.1278,
          isFromMockProvider: true,
          lastHeartbeatAtMs: nowMs,
        },
        rideData: { pickupLat: 51.508, pickupLng: -0.128 },
        radiusMiles: 10,
        nowMs,
      });
      expect(res.eligible).toBe(false);
      expect(res.reason).toBe("mock_location_detected");
    });

    it("caps inflated client paidWaitSeconds against server arrivedAt and startedAt timestamps", () => {
      const arrivedMs = Date.UTC(2026, 10, 29, 12, 0, 0);
      const startedMs = arrivedMs + 4 * 60 * 1000; // 4 min at pickup -> 1 min (60s) past 3 min free wait
      const completedMs = startedMs + 3 * 60 * 1000; // 3 min (180s) trip duration

      // Modded driver APK tries to claim 7200s (2 hours!) wait time on a 7-minute total trip
      const capped = capPaidWaitSecondsAuthoritative({
        requestedWaitSeconds: 7200,
        ride: {
          arrivedAt: arrivedMs,
          startedAt: startedMs,
          completedAt: completedMs,
        },
        freeWaitSeconds: 180,
        nowMs: completedMs,
      });

      // Server bound = 60s pickup paid wait + 180s in-progress max + 60s clock skew grace = 300s
      expect(capped).toBe(300);

      const breakdown = computeAuthoritativeRideFare({
        rideData: {
          fareEstimate: 12.0,
          arrivedAt: arrivedMs,
          startedAt: startedMs,
          completedAt: completedMs,
        },
        ridesConfig: DEFAULT_RIDES_FARE_CONFIG,
        paidWaitSecondsOverride: 7200,
        nowMs: completedMs,
      });
      expect(breakdown.paidWaitSeconds).toBe(300);
      // 5 mins * £0.25/min = £1.25 wait fare instead of 120 mins * £0.25 = £30.00!
      expect(breakdown.waitFareGbp).toBe(1.25);
      expect(breakdown.baseFareGbp).toBe(13.25);
    });
  });

  describe("Gap #5: Server-Side Driver Compliance Document Expiry Enforcement", () => {
    it("detects expired verificationDocs and direct expiry fields while allowing valid future dates", () => {
      const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0); // 2026-11-29

      const valid = findExpiredDriverDocuments(
        {
          verificationDocs: [
            { type: "PHV License", status: "approved", expiryDate: "2027-06-30" },
          ],
          insurance: { expiryDate: "2027-01-15" },
        },
        nowMs
      );
      expect(valid).toEqual([]);

      const expired = findExpiredDriverDocuments(
        {
          verificationDocs: [
            { type: "PHV License", status: "approved", expiryDate: "2026-10-01" },
            { type: "MOT Certificate", status: "expired" },
          ],
          insurance: { expiryDate: "2026-11-01" },
        },
        nowMs
      );
      expect(expired.map((d) => d.type)).toEqual([
        "PHV License",
        "MOT Certificate",
        "Hire & Reward Insurance",
      ]);
    });

    it("blocks expired drivers in both evaluateDriverOfferCandidate and assertAuthoritativeDriverEligibility", () => {
      const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0);
      const expiredDriver = {
        role: "fleet_driver",
        driverApproved: true,
        verificationDocs: [
          { type: "Hire & Reward Insurance", status: "approved", expiryDate: "2026-09-15" },
        ],
      };

      const dispatchCheck = evaluateDriverOfferCandidate({
        driverUid: "drv_expired_1",
        trackingData: {
          isOnline: true,
          status: "available",
          lat: 51.5074,
          lng: -0.1278,
          lastHeartbeatAtMs: nowMs,
        },
        userData: expiredDriver,
        rideData: { pickupLat: 51.508, pickupLng: -0.128 },
        radiusMiles: 10,
        nowMs,
      });
      expect(dispatchCheck.eligible).toBe(false);
      expect(dispatchCheck.reason).toBe("expired_documents");

      expect(() =>
        assertAuthoritativeDriverEligibility(expiredDriver, "drv_expired_1", nowMs)
      ).toThrow(/compliance documents have expired/i);
    });
  });
});
