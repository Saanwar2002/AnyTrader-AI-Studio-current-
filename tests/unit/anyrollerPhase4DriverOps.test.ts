import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  DEFAULT_MAX_DAILY_DRIVER_HOURS,
  resolveMaxDailyDriverHours,
} from "../../src/lib/anyrollerVehicleAndFare.ts";
import {
  buildExternalNavigationUrl,
  categorizeDriverNotification,
  deriveDriverComplianceAlerts,
  resolveDriverAnalyticsSnapshot,
} from "../../src/lib/driverOperationalHelpers.ts";
import { recordDriverOnlineHeartbeat } from "../../src/server/rideLifecycleCommands.ts";

function createMinimalHeartbeatDb(seed: Record<string, Record<string, any>> = {}) {
  const store: Record<string, Record<string, any>> = {};
  for (const [k, v] of Object.entries(seed)) {
    store[k] = { ...v };
  }
  const makeRef = (col: string, id: string) => {
    const docPath = `${col}/${id}`;
    return {
      id,
      path: docPath,
      async get() {
        const data = store[docPath];
        return {
          exists: Boolean(data),
          id,
          ref: makeRef(col, id),
          data: () => (data ? { ...data } : undefined),
        };
      },
    };
  };
  return {
    _store: store,
    collection(col: string) {
      return {
        doc(id: string) {
          return makeRef(col, id);
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
          store[ref.path] = opts?.merge ? { ...(store[ref.path] || {}), ...data } : { ...data };
        },
      };
      return fn(tx);
    },
  };
}

describe("AnyRoller Phase 4 — Driver Terminal Operations, Real Inbox, Analytics, Documents & Fatigue Limits", () => {
  const root = process.cwd();

  describe("R4-01: Real DriverInbox (Firestore Notifications + Derived Compliance Alerts)", () => {
    it("derives real compliance alerts for expired, rejected, and soon-expiring docs while staying empty for valid profiles", () => {
      const nowMs = Date.parse("2026-12-09T12:00:00.000Z");

      // Clean driver with future-dated documents produces zero false alerts
      expect(
        deriveDriverComplianceAlerts(
          {
            verificationDocs: [
              { type: "mot", status: "approved", expiryDate: "2027-08-01" },
              { type: "insurance", status: "approved", expiryDate: "2027-06-15" },
            ],
          },
          nowMs
        )
      ).toEqual([]);

      // Expired MOT, rejected PHV, expiring Insurance (12 days) are prioritized Expired > Rejected > Expiring
      const alerts = deriveDriverComplianceAlerts(
        {
          verificationDocs: [
            { type: "insurance", status: "approved", expiryDate: "2026-12-21" },
            { type: "phv_license", status: "rejected", rejectionReason: "Photo blurry" },
            { type: "mot", status: "approved", expiryDate: "2026-12-01" },
          ],
        },
        nowMs
      );

      expect(alerts).toHaveLength(3);
      expect(alerts[0].severity).toBe("expired");
      expect(alerts[0].docType).toBe("mot");
      expect(alerts[1].severity).toBe("rejected");
      expect(alerts[1].docType).toBe("phv_license");
      expect(alerts[1].summary).toContain("Photo blurry");
      expect(alerts[2].severity).toBe("expiring");
      expect(alerts[2].docType).toBe("insurance");
    });

    it("categorizes notifications into real navigation targets and removes all hardcoded mock inbox content", () => {
      expect(categorizeDriverNotification({ type: "driver_document_rejected", title: "Doc Rejected" })).toEqual({
        category: "alerts",
        actionTab: "documents",
        actionLabel: "Open Vehicle & Docs",
      });
      expect(categorizeDriverNotification({ type: "stripe_payout_paid", title: "Payout sent" })).toEqual({
        category: "alerts",
        actionTab: "earnings",
        actionLabel: "View Earnings",
      });
      expect(categorizeDriverNotification({ type: "ride_chat", rideId: "ride_123" })).toEqual({
        category: "rides",
        actionTab: "home",
        actionLabel: "Open Driver Terminal",
      });

      const inboxSrc = fs.readFileSync(path.join(root, "src/components/driver/DriverInbox.tsx"), "utf-8");
      expect(inboxSrc).toContain('collection(db, "notifications")');
      expect(inboxSrc).toContain('where("userId", "==", user.uid)');
      expect(inboxSrc).toContain("limit(50)");
      expect(inboxSrc).toContain("deriveDriverComplianceAlerts");
      expect(inboxSrc).toContain("updateDoc(doc(db, \"notifications\"");
      expect(inboxSrc).toContain("deleteDoc(doc(db, \"notifications\"");
      // Mock data and fake console.log reply completely purged
      expect(inboxSrc).not.toContain("Leakin pipe in SE15");
      expect(inboxSrc).not.toContain("You made £845.20 last week");
      expect(inboxSrc).not.toContain("Sarah T.");
      expect(inboxSrc).not.toContain("John from Mobile Mechanics");
      expect(inboxSrc).not.toContain('console.log("Replying:"');
    });
  });

  describe("R4-02: Real DriverAnalytics (driver_metrics/{uid}, Completed Rides, Live Demand & Auth Pulse)", () => {
    it("shows honest zero-trip placeholders instead of fabricated 4.92/94%/2%/8s KPIs or unearned Top 15% Earner badge", () => {
      const emptySnap = resolveDriverAnalyticsSnapshot({
        metricsDoc: null,
        profile: {},
        completedRides: [],
        liveDemandZones: [],
      });

      expect(emptySnap.hasCompletedTrips).toBe(false);
      expect(emptySnap.isTopPerformer).toBe(false);
      expect(emptySnap.ratingLabel).toBe("—");
      expect(emptySnap.acceptanceLabel).toBe("—");
      expect(emptySnap.cancellationLabel).toBe("—");
      expect(emptySnap.responseTimeLabel).toBe("—");
      expect(emptySnap.tierHeadline).toBe("No completed trips yet");
      expect(emptySnap.hourlyBuckets.every((b) => b.trips === 0)).toBe(true);
    });

    it("computes truthful operational metrics and hourly buckets from real driver_metrics and completed trips", () => {
      const activeSnap = resolveDriverAnalyticsSnapshot({
        metricsDoc: {
          date: "2026-12-09",
          completedTrips: 14,
          offersReceived: 20,
          offersAccepted: 18,
          driverCancellations: 1,
          avgResponseTimeSeconds: 6,
          onlineSecondsToday: 7200,
          dailyEarnings: 142.5,
          rating: 4.91,
        },
        profile: { rating: 4.91, ratingCount: 12 },
        completedRides: [
          { status: "completed", completedAt: Date.parse("2026-12-09T09:15:00.000Z") },
          { status: "completed", completedAt: Date.parse("2026-12-09T18:30:00.000Z") },
          { status: "completed", completedAt: Date.parse("2026-12-09T18:45:00.000Z") },
        ],
        todayIsoDate: "2026-12-09",
      });

      expect(activeSnap.hasCompletedTrips).toBe(true);
      expect(activeSnap.completedTrips).toBe(14);
      expect(activeSnap.ratingLabel).toBe("4.91");
      expect(activeSnap.acceptanceLabel).toBe("90%");
      expect(activeSnap.cancellationLabel).toBe("7%");
      expect(activeSnap.responseTimeLabel).toBe("6s");
      expect(activeSnap.onlineHoursToday).toBe(2);
      expect(activeSnap.hourlyBuckets.reduce((sum, b) => sum + b.trips, 0)).toBe(3);

      const analyticsSrc = fs.readFileSync(
        path.join(root, "src/components/driver/DriverAnalytics.tsx"),
        "utf-8"
      );
      expect(analyticsSrc).toContain('doc(db, "driver_metrics", user.uid)');
      expect(analyticsSrc).toContain("fetchLiveDemandZones");
      expect(analyticsSrc).toContain("Authorization: `Bearer ${token}`");
      expect(analyticsSrc).not.toContain('"4.92"');
      expect(analyticsSrc).not.toContain('"94%"');
      expect(analyticsSrc).not.toContain("Top 15% Earner");
    });
  });

  describe("R4-03: DriverDocuments & InsuranceMarketplace Honesty & Bounded Queries", () => {
    it("removes fabricated Zego/25-day defaults, wires Update Policy CTA, bounds partners query, and drops trackingUrl # fallbacks", () => {
      const docsSrc = fs.readFileSync(
        path.join(root, "src/components/driver/DriverDocuments.tsx"),
        "utf-8"
      );
      const marketSrc = fs.readFileSync(
        path.join(root, "src/components/driver/InsuranceMarketplace.tsx"),
        "utf-8"
      );

      expect(docsSrc).not.toContain('|| "Zego"');
      expect(docsSrc).not.toContain("daysUntilExpiry ?? 25");
      expect(docsSrc).toContain("onUploadInsurance={handleTriggerInsuranceUpload}");
      expect(docsSrc).toContain("ALLOWED_DRIVER_DOC_MIME_TYPES");

      expect(marketSrc).toContain("limit(25)");
      expect(marketSrc).toContain("No active PHV policy on file");
      expect(marketSrc).toContain("onClick={handleUpdatePolicy}");
      expect(marketSrc).toContain("Partner quotes coming soon");
      expect(marketSrc).not.toContain('trackingUrl: "#"');
      expect(marketSrc).not.toContain("fallbackPartners");
    });
  });

  describe("R4-04: Canonical 12h Fatigue Limit Default, Safe External Navigation & Locked HUD Preservation", () => {
    it("unifies DEFAULT_MAX_DAILY_DRIVER_HOURS = 12 across shared lib, server heartbeat, DriverTerminal, DriverAvailability, and DispatchEngine", async () => {
      expect(DEFAULT_MAX_DAILY_DRIVER_HOURS).toBe(12);
      expect(resolveMaxDailyDriverHours(undefined)).toBe(12);
      expect(resolveMaxDailyDriverHours(0)).toBe(12);
      expect(resolveMaxDailyDriverHours(10)).toBe(10);
      expect(resolveMaxDailyDriverHours(30)).toBe(24);

      // Server recordDriverOnlineHeartbeat defaults to 12h when platform_config/rides omits maxDailyDriverHours
      const db = createMinimalHeartbeatDb({
        "users/drv_12h": { uid: "drv_12h", role: "driver" },
        "platform_config/rides": {},
      });
      const hb = await recordDriverOnlineHeartbeat({
        db,
        caller: { uid: "drv_12h" },
        nowMs: Date.parse("2026-12-09T10:00:00.000Z"),
      });
      expect(hb.maxDailyDriverHours).toBe(12);

      const terminalSrc = fs.readFileSync(
        path.join(root, "src/components/driver/DriverTerminal.tsx"),
        "utf-8"
      );
      const dispatchSrc = fs.readFileSync(
        path.join(root, "src/components/anyroller/DispatchEngine.tsx"),
        "utf-8"
      );
      const availSrc = fs.readFileSync(
        path.join(root, "src/components/driver/DriverAvailability.tsx"),
        "utf-8"
      );

      expect(terminalSrc).toContain("maxDailyDriverHours: DEFAULT_MAX_DAILY_DRIVER_HOURS");
      expect(terminalSrc).toContain("maxDailyDriverHours: resolveMaxDailyDriverHours(data.maxDailyDriverHours)");
      expect(terminalSrc).not.toContain("fareConfig.maxDailyDriverHours || 24");
      expect(dispatchSrc).toContain("maxDailyDriverHours: DEFAULT_MAX_DAILY_DRIVER_HOURS");
      expect(dispatchSrc).not.toContain("maxDailyDriverHours: 24");
      expect(availSrc).toContain("useState(DEFAULT_MAX_DAILY_DRIVER_HOURS)");
      expect(availSrc).not.toContain("useState(24)");
    });

    it("builds safe HTTPS navigation URLs for Google Maps, Waze, and Apple Maps with inline popup-blocked fallback and untouched locked HUD", () => {
      const ride = {
        pickupLat: 51.5074,
        pickupLng: -0.1278,
        dropoffLat: 51.5155,
        dropoffLng: -0.1419,
        stops: [{ coords: { lat: 51.511, lng: -0.133 } }],
      };

      const gmaps = buildExternalNavigationUrl({
        navApp: "Google Maps",
        rideState: "in_progress",
        activeRide: ride,
        currentLegIndex: 0,
      });
      expect(gmaps?.url).toContain("https://www.google.com/maps/dir/?api=1");
      expect(gmaps?.url).toContain("waypoints=51.511%2C-0.133");

      const apple = buildExternalNavigationUrl({
        navApp: "Apple Maps",
        rideState: "en_route_pickup",
        activeRide: ride,
      });
      expect(apple?.url).toMatch(/^https:\/\/maps\.apple\.com\/\?daddr=51\.5074,-0\.1278/);

      const waze = buildExternalNavigationUrl({
        navApp: "Waze",
        rideState: "en_route_pickup",
        activeRide: ride,
      });
      expect(waze?.url).toMatch(/^https:\/\/waze\.com\/ul\?ll=51\.5074,-0\.1278/);

      const terminalSrc = fs.readFileSync(
        path.join(root, "src/components/driver/DriverTerminal.tsx"),
        "utf-8"
      );
      expect(terminalSrc).toContain("openSafeExternalUrl(built.url)");
      expect(terminalSrc).toContain("externalNavFallback");
      expect(terminalSrc).toContain('rel="noopener noreferrer"');
      // Locked transparent #2563EB Heads-Up Navigation HUD preserved intact
      expect(terminalSrc).toContain("#2563EB");
      expect(terminalSrc).toContain("drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]");
    });
  });
});
