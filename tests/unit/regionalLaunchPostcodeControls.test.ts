import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../src/server/emailTransport.ts", () => ({
  dispatchTransactionalEmail: vi.fn(async () => ({ delivered: true, status: "sent", provider: "mock" })),
}));

import {
  evaluateLocationAgainstPostcodeCoords,
  evaluatePostcodeAgainstAllowedRules,
  extractUkPostcodeFromAddress,
  haversineDistanceMiles,
  isProfileRoleRestrictedByPolicy,
  parseLaunchPostcodeRule,
  parseUkPostcode,
  resolveAnyRollerLaunchPostcodePolicy,
  resolveLaunchPostcodePolicy,
  sanitizeAllowedPostcodesList,
} from "../../src/lib/launchPostcodePolicy.ts";
import {
  assertAnyRollerRidePostcodeAllowed,
  assertJobPostcodeAllowed,
  assertProfilePostcodeAllowedAndVerified,
  clearPostcodeLookupCacheForTests,
} from "../../src/server/launchPostcodeGuard.ts";
import {
  executeCreatePostcodeChangeRequestCommand,
  executeJoinLaunchWaitlistCommand,
  executeReviewPostcodeChangeRequestCommand,
  listAdminLaunchWaitlist,
  notifyLaunchWaitlistAreaCommand,
} from "../../src/server/launchWaitlistAndPostcodeChange.ts";
import { publishPlatformPricingConfigAtomic } from "../../src/server/pricingConfigPublish.ts";
import { dispatchTransactionalEmail } from "../../src/server/emailTransport.ts";

function createInMemoryFirestore(initialDocs: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [path, data] of Object.entries(initialDocs)) {
    store.set(path, { ...data });
  }

  const makeDocRef = (path: string): any => ({
    id: path.split("/").pop() || "",
    path,
    async get() {
      const data = store.get(path);
      return {
        exists: data !== undefined,
        id: path.split("/").pop() || "",
        ref: makeDocRef(path),
        data: () => (data ? { ...data } : undefined),
      };
    },
    async set(data: Record<string, any>, opts?: { merge?: boolean }) {
      const existing = opts?.merge ? store.get(path) || {} : {};
      store.set(path, { ...existing, ...data });
    },
    async update(data: Record<string, any>) {
      const existing = store.get(path) || {};
      store.set(path, { ...existing, ...data });
    },
  });

  const makeQuery = (colPath: string, filters: Array<{ field: string; op: string; val: any }> = []): any => ({
    where(field: string, op: string, val: any) {
      return makeQuery(colPath, [...filters, { field, op, val }]);
    },
    orderBy() {
      return makeQuery(colPath, filters);
    },
    limit() {
      return makeQuery(colPath, filters);
    },
    async get() {
      const docs: any[] = [];
      for (const [k, v] of store.entries()) {
        const parts = k.split("/");
        if (parts.length === 2 && parts[0] === colPath) {
          let match = true;
          for (const f of filters) {
            if (f.op === "==" && v[f.field] !== f.val) match = false;
          }
          if (match) {
            docs.push({
              id: parts[1],
              ref: makeDocRef(k),
              data: () => ({ ...v }),
            });
          }
        }
      }
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
      };
    },
  });

  let autoCounter = 1;
  const db: any = {
    _store: store,
    doc(path: string) {
      return makeDocRef(path);
    },
    collection(colPath: string) {
      return {
        doc(id?: string) {
          const docId = id || `auto_${autoCounter++}`;
          return makeDocRef(`${colPath}/${docId}`);
        },
        where(field: string, op: string, val: any) {
          return makeQuery(colPath, [{ field, op, val }]);
        },
        orderBy() {
          return makeQuery(colPath, []);
        },
        limit() {
          return makeQuery(colPath, []);
        },
        async add(data: Record<string, any>) {
          const docId = `auto_${autoCounter++}`;
          const ref = makeDocRef(`${colPath}/${docId}`);
          await ref.set(data);
          return ref;
        },
        async get() {
          return makeQuery(colPath, []).get();
        },
      };
    },
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
          ops.push(() => ref.set(data, opts));
        },
        update(ref: any, data: Record<string, any>) {
          ops.push(() => ref.update(data));
        },
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        get: (ref: any) => ref.get(),
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => ref.set(data, opts),
        update: (ref: any, data: Record<string, any>) => ref.update(data),
      };
      return await fn(tx);
    },
  };
  return db;
}

describe("Regional Launch Postcode Policy, Anti-Spoofing GPS, Waitlist & Relocation", () => {
  beforeEach(() => {
    clearPostcodeLookupCacheForTests();
    vi.clearAllMocks();
  });

  describe("1. Canonical UK Postcode Parsing & Prefix-Collision Prevention", () => {
    it("matches Area 'B' strictly to Birmingham (B1-B99) and NEVER to BD, BL, BN, BS, BA, BB, BR", () => {
      expect(evaluatePostcodeAgainstAllowedRules("B1 1AA", ["B"]).allowed).toBe(true);
      expect(evaluatePostcodeAgainstAllowedRules("B99 1ZZ", ["B"]).allowed).toBe(true);
      expect(evaluatePostcodeAgainstAllowedRules("BD1 1AA", ["B"]).allowed).toBe(false);
      expect(evaluatePostcodeAgainstAllowedRules("BL1 1AA", ["B"]).allowed).toBe(false);
      expect(evaluatePostcodeAgainstAllowedRules("BN1 1AA", ["B"]).allowed).toBe(false);
      expect(evaluatePostcodeAgainstAllowedRules("BS1 1AA", ["B"]).allowed).toBe(false);
      expect(evaluatePostcodeAgainstAllowedRules("BR1 1AA", ["B"]).allowed).toBe(false);
    });

    it("matches District 'B1' strictly to B1 postcodes and NEVER to B10 or B11", () => {
      expect(evaluatePostcodeAgainstAllowedRules("B1 1AA", ["B1"]).allowed).toBe(true);
      expect(evaluatePostcodeAgainstAllowedRules("B10 0AA", ["B1"]).allowed).toBe(false);
      expect(evaluatePostcodeAgainstAllowedRules("B11 4AA", ["B1"]).allowed).toBe(false);
    });

    it("supports Sector (B1 1) and Full Postcode (SW1A 1AA) granularity", () => {
      expect(evaluatePostcodeAgainstAllowedRules("B1 1AA", ["B1 1"]).allowed).toBe(true);
      expect(evaluatePostcodeAgainstAllowedRules("B1 2AA", ["B1 1"]).allowed).toBe(false);
      expect(evaluatePostcodeAgainstAllowedRules("SW1A 1AA", ["SW1A 1AA"]).allowed).toBe(true);
      expect(evaluatePostcodeAgainstAllowedRules("SW1A 2AA", ["SW1A 1AA"]).allowed).toBe(false);
    });

    it("extracts UK postcodes cleanly from full street addresses and sanitizes rule lists", () => {
      expect(extractUkPostcodeFromAddress("10 Downing Street, London, SW1A 2AA, UK")?.normalized).toBe("SW1A 2AA");
      expect(parseUkPostcode("m11ae")?.normalized).toBe("M1 1AE");
      expect(parseLaunchPostcodeRule("b1").scope).toBe("district");
      const sanitized = sanitizeAllowedPostcodesList(["b", "B", "m1", "NOT_A_POSTCODE_12345", "sw1a 1aa"]);
      expect(sanitized.validRules).toEqual(["B", "M1", "SW1A 1AA"]);
      expect(sanitized.invalidRules).toEqual(["NOT_A_POSTCODE_12345"]);
    });
  });

  describe("2. Separate Sub-Toggles: Trader Pre-Launch Mode vs Homeowner/Job Restriction", () => {
    it("allows Traders to pre-register nationwide while blocking Homeowner signup and Job Posting", async () => {
      const globalConfig = {
        onboardingRestrictionsEnabled: true,
        allowedPostcodes: ["B1", "B2"],
        restrictProfileCreation: true,
        restrictJobPosting: true,
        restrictHomeownerSignup: true,
        restrictTraderSignup: false,
        restrictBusinessSignup: false,
        restrictDriverSignup: true,
        requireLocationCrossCheck: false,
      };
      const db = createInMemoryFirestore({
        "platform_config/global": globalConfig,
      });

      const policy = resolveLaunchPostcodePolicy(globalConfig);
      expect(isProfileRoleRestrictedByPolicy(policy, "tradesperson")).toBe(false);
      expect(isProfileRoleRestrictedByPolicy(policy, "homeowner")).toBe(true);

      // Trader from Manchester (M1 1AE) CAN pre-sign up
      const traderRes = await assertProfilePostcodeAllowedAndVerified({
        db,
        role: "tradesperson",
        postcode: "M1 1AE",
      });
      expect(traderRes.enforced).toBe(false);

      // Homeowner from Manchester (M1 1AE) is BLOCKED with POSTCODE_NOT_LAUNCHED
      await expect(
        assertProfilePostcodeAllowedAndVerified({
          db,
          role: "homeowner",
          postcode: "M1 1AE",
        })
      ).rejects.toMatchObject({ statusCode: 403 });

      // Homeowner job posting in Manchester is BLOCKED, in B1 is ALLOWED, Admin is exempt
      expect(() =>
        assertJobPostcodeAllowed({
          globalConfig,
          postcode: "M1 1AE",
          isAdmin: false,
        })
      ).toThrow();

      const jobAllowed = assertJobPostcodeAllowed({
        globalConfig,
        postcode: "B1 1AA",
        isAdmin: false,
      });
      expect(jobAllowed.enforced).toBe(true);
      expect(jobAllowed.matchedRule).toBe("B1");

      const adminOverride = assertJobPostcodeAllowed({
        globalConfig,
        postcode: "M1 1AE",
        isAdmin: true,
      });
      expect(adminOverride.enforced).toBe(false);
    });
  });

  describe("3. Anti-Spoofing GPS Location Cross-Check", () => {
    it("blocks missing GPS and spoofed GPS far from entered postcode, and verifies matching GPS", async () => {
      // Birmingham B1 1AA (~52.4796, -1.9026) vs London (~51.5074, -0.1278) -> ~101 miles apart
      expect(haversineDistanceMiles(52.4796, -1.9026, 51.5074, -0.1278)).toBeGreaterThan(95);
      expect(
        evaluateLocationAgainstPostcodeCoords({
          deviceLat: 52.481,
          deviceLng: -1.901,
          postcodeLat: 52.4796,
          postcodeLng: -1.9026,
          maxDistanceMiles: 15,
        }).verified
      ).toBe(true);
      expect(
        evaluateLocationAgainstPostcodeCoords({
          deviceLat: 51.5074,
          deviceLng: -0.1278,
          postcodeLat: 52.4796,
          postcodeLng: -1.9026,
          maxDistanceMiles: 15,
        }).verified
      ).toBe(false);

      const db = createInMemoryFirestore({
        "platform_config/global": {
          onboardingRestrictionsEnabled: true,
          allowedPostcodes: ["B"],
          restrictProfileCreation: true,
          restrictHomeownerSignup: true,
          requireLocationCrossCheck: true,
          locationMaxDistanceMiles: 15,
        },
      });

      const mockFetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          result: {
            postcode: "B1 1AA",
            latitude: 52.4796,
            longitude: -1.9026,
            admin_district: "Birmingham",
            country: "England",
          },
        }),
      })) as any;

      // 1. Missing GPS rejected
      await expect(
        assertProfilePostcodeAllowedAndVerified({
          db,
          role: "homeowner",
          postcode: "B1 1AA",
          fetchFn: mockFetch,
        })
      ).rejects.toMatchObject({ statusCode: 403 });

      // 2. Spoofed GPS (in London while claiming Birmingham B1 1AA) rejected
      await expect(
        assertProfilePostcodeAllowedAndVerified({
          db,
          role: "homeowner",
          postcode: "B1 1AA",
          deviceLocation: { lat: 51.5074, lng: -0.1278, accuracyMeters: 25 },
          fetchFn: mockFetch,
        })
      ).rejects.toMatchObject({ statusCode: 403 });

      // 3. Genuine GPS (~0.2 miles away from B1 1AA) passes and returns verification audit metadata
      const genuineGps = await assertProfilePostcodeAllowedAndVerified({
        db,
        role: "homeowner",
        postcode: "B1 1AA",
        deviceLocation: { lat: 52.482, lng: -1.9, accuracyMeters: 18 },
        fetchFn: mockFetch,
      });
      expect(genuineGps.locationVerification?.verified).toBe(true);
      expect(genuineGps.locationVerification?.distanceMiles).toBeLessThan(1);
    });
  });

  describe("4. Independent AnyRoller Driver Signup & Ride Coverage Postcodes", () => {
    it("enforces AnyRoller driver signups and ride bookings independently of AnyTrader", async () => {
      const ridesConfig = {
        anyrollerPostcodeRestrictionsEnabled: true,
        anyrollerAllowedPostcodes: ["CV", "B1"],
        anyrollerRestrictDriverSignup: true,
        anyrollerRestrictRideBooking: true,
        anyrollerRequireLocationCrossCheck: false,
      };
      const db = createInMemoryFirestore({
        "platform_config/global": {
          onboardingRestrictionsEnabled: false,
        },
        "platform_config/rides": ridesConfig,
      });

      const arPolicy = resolveAnyRollerLaunchPostcodePolicy(ridesConfig);
      expect(arPolicy.enabled).toBe(true);
      expect(arPolicy.allowedPostcodes).toEqual(["CV", "B1"]);

      // Driver outside CV / B1 blocked
      await expect(
        assertProfilePostcodeAllowedAndVerified({
          db,
          role: "fleet_driver",
          postcode: "M1 1AE",
        })
      ).rejects.toMatchObject({ statusCode: 403 });

      // Driver inside CV1 allowed
      const driverAllowed = await assertProfilePostcodeAllowedAndVerified({
        db,
        role: "fleet_driver",
        postcode: "CV1 2GT",
      });
      expect(driverAllowed.enforced).toBe(true);
      expect(driverAllowed.matchedRule).toBe("CV");

      // Ride booking with out-of-area pickup address blocked
      await expect(
        assertAnyRollerRidePostcodeAllowed({
          ridesConfig,
          pickupAddress: "Piccadilly Station, Manchester, M1 2PB",
        })
      ).rejects.toMatchObject({ statusCode: 403 });

      // Ride booking inside CV allowed
      const rideAllowed = await assertAnyRollerRidePostcodeAllowed({
        ridesConfig,
        pickupAddress: "Coventry Station, CV1 2GT",
      });
      expect(rideAllowed.enforced).toBe(true);
      expect(rideAllowed.matchedRule).toBe("CV");
    });
  });

  describe("5. Out-of-Area Waitlist, Area Demand & Role-Filtered Launch Notifications", () => {
    it("captures waitlist signups, groups demand by area & district, and emails matching roles once", async () => {
      const db = createInMemoryFirestore({});

      await executeJoinLaunchWaitlistCommand({
        db,
        rawInput: {
          email: "trader1@example.com",
          name: "Sam Plumber",
          postcode: "M1 1AE",
          role: "tradesperson",
          portal: "anytrader",
        },
      });
      await executeJoinLaunchWaitlistCommand({
        db,
        rawInput: {
          email: "homeowner1@example.com",
          name: "Jane Home",
          postcode: "M1 2PB",
          role: "homeowner",
          portal: "anytrader",
        },
      });
      await executeJoinLaunchWaitlistCommand({
        db,
        rawInput: {
          email: "leeds@example.com",
          postcode: "LS1 4DY",
          role: "tradesperson",
          portal: "anytrader",
        },
      });

      const listing = await listAdminLaunchWaitlist({ db, portal: "anytrader" });
      expect(listing.entries.length).toBe(3);
      const mArea = listing.areaSummary.find((a) => a.postcodeArea === "M");
      expect(mArea?.waiting).toBe(2);
      expect(mArea?.traders).toBe(1);
      expect(mArea?.homeowners).toBe(1);
      expect(mArea?.districts["M1"]).toBe(2);

      // Notify ONLY tradespeople in Manchester ('M') first
      const notifyTraders = await notifyLaunchWaitlistAreaCommand({
        db,
        adminUid: "admin-1",
        adminEmail: "boss@anytrader.co.uk",
        postcodeRule: "M",
        portal: "anytrader",
        roles: ["tradesperson"],
      });
      expect(notifyTraders.matchedCount).toBe(1);
      expect(notifyTraders.deliveredCount).toBe(1);
      expect(dispatchTransactionalEmail).toHaveBeenCalledTimes(1);

      // Re-running for tradespeople in 'M' should NOT double-email
      const secondRun = await notifyLaunchWaitlistAreaCommand({
        db,
        adminUid: "admin-1",
        adminEmail: "boss@anytrader.co.uk",
        postcodeRule: "M",
        portal: "anytrader",
        roles: ["tradesperson"],
      });
      expect(secondRun.matchedCount).toBe(0);

      // Now open for homeowners in M1
      const notifyHomeowners = await notifyLaunchWaitlistAreaCommand({
        db,
        adminUid: "admin-1",
        adminEmail: "boss@anytrader.co.uk",
        postcodeRule: "M1",
        portal: "anytrader",
        roles: ["homeowner"],
      });
      expect(notifyHomeowners.matchedCount).toBe(1);
      expect(notifyHomeowners.deliveredCount).toBe(1);
    });
  });

  describe("6. Relocation / Profile Postcode Change Workflow with Supporting Documents", () => {
    it("rejects relocation to a closed postcode, accepts open postcode with proof docs, and updates user on admin approval", async () => {
      const db = createInMemoryFirestore({
        "platform_config/global": {
          onboardingRestrictionsEnabled: true,
          allowedPostcodes: ["B", "M1"],
        },
        "users/trader_u1": {
          uid: "trader_u1",
          email: "trader@example.com",
          name: "Alex Sparky",
          role: "tradesperson",
          postcode: "B1 1AA",
          memberId: "T-10005",
        },
        "public_profiles/trader_u1": {
          uid: "trader_u1",
          name: "Alex Sparky",
          postcode: "B1 1AA",
          postcodeArea: "B1",
        },
      });

      // Closed target area (LS1 4DY) -> rejected
      await expect(
        executeCreatePostcodeChangeRequestCommand({
          db,
          caller: { uid: "trader_u1", email: "trader@example.com" },
          rawInput: {
            requestedPostcode: "LS1 4DY",
            reason: "Moving my electrical business to Leeds next month.",
            supportingDocs: [
              {
                type: "Utility Bill",
                fileName: "utility_bill.pdf",
                fileUrl: "https://firebasestorage.googleapis.com/v0/b/test/o/utility_bill.pdf",
                storagePath: "users/trader_u1/private/postcode-change/utility_bill.pdf",
              },
            ],
          },
        })
      ).rejects.toThrow(/not currently open/i);

      const mockFetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          result: {
            postcode: "M1 1AE",
            latitude: 53.4808,
            longitude: -2.2426,
            admin_district: "Manchester",
            admin_county: "Greater Manchester",
          },
        }),
      })) as any;

      // Open target area (M1 1AE) with caller-owned supporting doc -> created
      const created = await executeCreatePostcodeChangeRequestCommand({
        db,
        caller: { uid: "trader_u1", email: "trader@example.com" },
        rawInput: {
          requestedPostcode: "M1 1AE",
          reason: "Relocated my electrical van & office to Manchester city centre.",
          supportingDocs: [
            {
              type: "Council Tax Statement",
              fileName: "council_tax.pdf",
              fileUrl: "https://firebasestorage.googleapis.com/v0/b/test/o/council_tax.pdf",
              storagePath: "users/trader_u1/private/postcode-change/council_tax.pdf",
            },
          ],
        },
        fetchFn: mockFetch,
      });
      expect(created.status).toBe("pending");
      expect(created.requestedPostcode).toBe("M1 1AE");

      // Admin approves -> atomically updates users/{uid} + public_profiles/{uid} & emails user
      const reviewed = await executeReviewPostcodeChangeRequestCommand({
        db,
        requestId: created.requestId,
        decision: "approved",
        reviewNotes: "Council tax verified.",
        adminUid: "admin-1",
        adminEmail: "admin@anytrader.co.uk",
        fetchFn: mockFetch,
      });
      expect(reviewed.decision).toBe("approved");
      expect(reviewed.newPostcode).toBe("M1 1AE");

      const updatedUser = db._store.get("users/trader_u1");
      const updatedPub = db._store.get("public_profiles/trader_u1");
      expect(updatedUser?.postcode).toBe("M1 1AE");
      expect(updatedUser?.postcodeArea).toBe("M1");
      expect(updatedUser?.city).toBe("Manchester");
      expect(updatedPub?.postcode).toBe("M1");
      expect(updatedPub?.postcodeArea).toBe("M1");
    });
  });

  describe("7. Admin Config Publish Validation", () => {
    it("rejects enabling onboardingRestrictionsEnabled with empty allowedPostcodes and normalizes valid rules", async () => {
      const db = createInMemoryFirestore({});

      await expect(
        publishPlatformPricingConfigAtomic({
          db,
          adminUid: "admin-1",
          adminEmail: "admin@anytrader.co.uk",
          tempConfig: {
            onboardingRestrictionsEnabled: true,
            allowedPostcodes: [],
          },
          feeTiers: [{ id: "free", name: "Free", price: 0, quoteLimit: 10 }],
          businessTiers: [{ id: "starter", name: "Starter", price: 0, jobLimit: 5 }],
        })
      ).rejects.toThrow(/at least one.*uk postcode/i);

      const ok = await publishPlatformPricingConfigAtomic({
        db,
        adminUid: "admin-1",
        adminEmail: "admin@anytrader.co.uk",
        tempConfig: {
          onboardingRestrictionsEnabled: true,
          allowedPostcodes: ["b", "m1", "sw1a 1aa"],
          restrictProfileCreation: true,
          restrictJobPosting: true,
          restrictHomeownerSignup: true,
          restrictTraderSignup: false,
          requireLocationCrossCheck: true,
          locationMaxDistanceMiles: 20,
        },
        feeTiers: [{ id: "free", name: "Free", price: 0, quoteLimit: 10 }],
        businessTiers: [{ id: "starter", name: "Starter", price: 0, jobLimit: 5 }],
      });
      expect(ok.success).toBe(true);
      const saved = db._store.get("platform_config/global");
      expect(saved?.allowedPostcodes).toEqual(["B", "M1", "SW1A 1AA"]);
      expect(saved?.restrictTraderSignup).toBe(false);
      expect(saved?.requireLocationCrossCheck).toBe(true);
      expect(saved?.locationMaxDistanceMiles).toBe(20);
    });
  });
});
