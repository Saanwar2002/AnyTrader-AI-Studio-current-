import { describe, it, expect, vi } from "vitest";
import { executeBootstrapProfileCommand } from "../../src/server/accountBootstrap.ts";
import { executeUpgradeHomeownerToTraderCommand } from "../../src/server/accountUpgrade.ts";
import { verifyTraderAccountWithProjection } from "../../src/server/accountLifecycle.ts";
import { executeCreateJobCommand } from "../../src/server/createJobCommand.ts";
import { executeQuoteCommand } from "../../src/server/quoteCommands.ts";
import { executeCreateRideBookingCommand } from "../../src/server/rideOfferDispatch.ts";
import { executeAcceptRideCommand } from "../../src/server/driverAuthorization.ts";
import {
  buildFoundingRevocationPatch,
  buildProfileRoleMemberIds,
  resolveProfileIdPrefix,
  resolveRoleContextualMemberId,
} from "../../src/server/unifiedIdEngine.ts";
import {
  lookupAdminEntities,
  getAdminEntityTree,
} from "../../src/server/adminEntityTree.ts";

function createFullMockFirestore() {
  const store = new Map<string, Record<string, any>>();
  let autoIdCounter = 1;

  const matchesFilter = (docData: Record<string, any>, field: string, op: string, value: any): boolean => {
    const actual = docData?.[field];
    if (op === "==") return actual === value;
    if (op === "array-contains") return Array.isArray(actual) && actual.includes(value);
    return false;
  };

  const makeDocRef = (path: string): any => {
    const segments = path.split("/");
    const id = segments[segments.length - 1];
    return {
      id,
      path,
      async get() {
        const data = store.get(path);
        return {
          id,
          exists: Boolean(data),
          data: () => (data ? structuredClone(data) : undefined),
          ref: makeDocRef(path),
        };
      },
      async set(data: Record<string, any>, opts?: { merge?: boolean }) {
        if (opts?.merge && store.has(path)) {
          store.set(path, { ...store.get(path)!, ...structuredClone(data) });
        } else {
          store.set(path, structuredClone(data));
        }
      },
      async update(data: Record<string, any>) {
        const prev = store.get(path) || {};
        store.set(path, { ...prev, ...structuredClone(data) });
      },
      async delete() {
        store.delete(path);
      },
      collection(subName: string) {
        return makeCollectionRef(`${path}/${subName}`);
      },
    };
  };

  const makeQuery = (prefix: string, filters: Array<{ field: string; op: string; value: any }>, isGroup = false, groupName = ""): any => ({
    where(field: string, op: string, value: any) {
      return makeQuery(prefix, [...filters, { field, op, value }], isGroup, groupName);
    },
    limit() {
      return this;
    },
    orderBy() {
      return this;
    },
    async get() {
      const docs: any[] = [];
      for (const [key, value] of store.entries()) {
        const parts = key.split("/");
        let matchCollection = false;
        if (isGroup) {
          matchCollection = parts.length >= 2 && parts[parts.length - 2] === groupName;
        } else {
          const prefixParts = prefix.split("/");
          matchCollection =
            parts.length === prefixParts.length + 1 &&
            parts.slice(0, prefixParts.length).join("/") === prefix;
        }
        if (!matchCollection) continue;
        if (filters.every((f) => matchesFilter(value, f.field, f.op, f.value))) {
          const id = parts[parts.length - 1];
          docs.push({
            id,
            exists: true,
            data: () => structuredClone(value),
            ref: makeDocRef(key),
          });
        }
      }
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });

  const makeCollectionRef = (prefix: string): any => ({
    doc(id?: string) {
      const docId = id || `auto_${autoIdCounter++}`;
      return makeDocRef(`${prefix}/${docId}`);
    },
    async add(data: Record<string, any>) {
      const docId = `auto_${autoIdCounter++}`;
      store.set(`${prefix}/${docId}`, structuredClone(data));
      return makeDocRef(`${prefix}/${docId}`);
    },
    where(field: string, op: string, value: any) {
      return makeQuery(prefix, [{ field, op, value }]);
    },
    limit() {
      return makeQuery(prefix, []);
    },
    async get() {
      return makeQuery(prefix, []).get();
    },
  });

  const db: any = {
    _store: store,
    collection(name: string) {
      return makeCollectionRef(name);
    },
    collectionGroup(name: string) {
      return makeQuery("", [], true, name);
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        async get(refOrQuery: any) {
          return refOrQuery.get();
        },
        set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
          if (opts?.merge && store.has(ref.path)) {
            store.set(ref.path, { ...store.get(ref.path)!, ...structuredClone(data) });
          } else {
            store.set(ref.path, structuredClone(data));
          }
        },
        update(ref: any, data: Record<string, any>) {
          const prev = store.get(ref.path) || {};
          store.set(ref.path, { ...prev, ...structuredClone(data) });
        },
        delete(ref: any) {
          store.delete(ref.path);
        },
      };
      return fn(tx);
    },
  };

  return { db, store };
}

describe("Unified Server-Side Profile IDs, Shared AT-/AR- Job IDs & Admin Entity Tree", () => {
  it("resolves canonical prefixes across roles and enforces sequential server-side profile IDs while ignoring spoofed client IDs", async () => {
    expect(resolveProfileIdPrefix("tradesperson")).toBe("T");
    expect(resolveProfileIdPrefix("business")).toBe("B");
    expect(resolveProfileIdPrefix("homeowner")).toBe("H");
    expect(resolveProfileIdPrefix("driver")).toBe("D");
    expect(resolveProfileIdPrefix("fleet_driver")).toBe("D");
    expect(resolveProfileIdPrefix("admin")).toBe("A");

    const { db, store } = createFullMockFirestore();

    const r1 = await executeBootstrapProfileCommand(
      db,
      { uid: "u_trader", email: "trader@example.com" },
      { role: "tradesperson", name: "Tom Spark", trades: ["Electrical"], memberId: "T-001" },
      "198.51.100.1"
    );
    const r2 = await executeBootstrapProfileCommand(
      db,
      { uid: "u_biz", email: "biz@example.com" },
      { role: "business", name: "BuildCo Ltd", businessLayer: "trades", trades: ["Plumbing"] },
      "198.51.100.2"
    );
    const r3 = await executeBootstrapProfileCommand(
      db,
      { uid: "u_home", email: "home@example.com" },
      { role: "homeowner", name: "Hannah Home" },
      "198.51.100.3"
    );
    const r4 = await executeBootstrapProfileCommand(
      db,
      { uid: "u_driver", email: "driver@example.com" },
      { role: "fleet_driver", name: "Dan Driver" },
      "198.51.100.4"
    );

    expect(r1.memberId).toBe("T-10001");
    expect(r2.memberId).toBe("B-10002");
    expect(r3.memberId).toBe("H-10003");
    expect(r4.memberId).toBe("D-10004");

    // Client-supplied spoofed Founding ID was ignored and public_profiles is in sync
    expect(store.get("users/u_trader")?.memberId).toBe("T-10001");
    expect(store.get("public_profiles/u_trader")?.memberId).toBe("T-10001");
    expect(store.get("public_profiles/u_biz")?.memberId).toBe("B-10002");
  });

  it("preserves numeric sequence and historical ID lineage when upgrading Homeowner -> Trader and during Founding Trader assignment & revocation", async () => {
    const { db, store } = createFullMockFirestore();

    await executeBootstrapProfileCommand(
      db,
      { uid: "u_upgrade", email: "up@example.com" },
      { role: "homeowner", name: "Alex Upgrade", phone: "07700900111", postcode: "SW1A 1AA" },
      "198.51.100.10"
    );
    expect(store.get("users/u_upgrade")?.memberId).toBe("H-10001");

    // Upgrade Homeowner -> Tradesperson: H-10001 -> T-10001 with previousMemberIds: ["H-10001"]
    const upgradeRes = await executeUpgradeHomeownerToTraderCommand(
      db,
      { uid: "u_upgrade", email: "up@example.com" },
      {
        displayName: "Alex Plumbing",
        phone: "07700900111",
        postcode: "SW1A 1AA",
        city: "London",
        bio: "Experienced London residential plumber offering same-day callouts and repairs.",
        trades: ["Plumbing"],
        acceptedComplianceDeclaration: true,
      }
    );
    expect(upgradeRes.success).toBe(true);
    expect(store.get("users/u_upgrade")?.memberId).toBe("T-10001");
    expect(store.get("users/u_upgrade")?.memberSequence).toBe(10001);
    expect(store.get("users/u_upgrade")?.previousMemberIds).toContain("H-10001");
    expect(store.get("public_profiles/u_upgrade")?.memberId).toBe("T-10001");

    // Admin verifies trader -> atomic Founding Trader ID T-001 assigned server-side
    const verifyRes = await verifyTraderAccountWithProjection({
      db,
      adminUid: "admin_1",
      adminEmail: "admin@anytrader.co.uk",
      targetUid: "u_upgrade",
      verificationStatus: "verified",
    });
    expect(verifyRes.foundingMemberId).toBe("T-001");
    expect(store.get("users/u_upgrade")?.memberId).toBe("T-001");
    expect(store.get("users/u_upgrade")?.isFoundingMember).toBe(true);
    expect(store.get("users/u_upgrade")?.standardMemberId).toBe("T-10001");
    expect(store.get("users/u_upgrade")?.previousMemberIds).toEqual(expect.arrayContaining(["H-10001", "T-10001"]));
    expect(store.get("public_profiles/u_upgrade")?.memberId).toBe("T-001");

    // Founding revocation restores T-10001 and keeps T-001 searchable in previousMemberIds
    const revokeOutcome = buildFoundingRevocationPatch({
      uid: "u_upgrade",
      existingUser: store.get("users/u_upgrade")!,
    });
    expect(revokeOutcome.restoredMemberId).toBe("T-10001");
    expect(revokeOutcome.userPatch.memberId).toBe("T-10001");
    expect(revokeOutcome.userPatch.isFoundingMember).toBe(false);
    expect(revokeOutcome.userPatch.previousMemberIds).toEqual(expect.arrayContaining(["H-10001", "T-001"]));
    expect(revokeOutcome.publicPatch.memberId).toBe("T-10001");

    // Admin lookup resolves historical ID H-10001 directly to u_upgrade
    const histLookup = await lookupAdminEntities(db, "H-10001");
    expect(histLookup.profiles).toHaveLength(1);
    expect(histLookup.profiles[0].uid).toBe("u_upgrade");
    expect(histLookup.profiles[0].memberId).toBe("T-001");
  });

  it("issues shared monotonic AT-/AR- job IDs interlinked across profiles from creation to acceptance and exposes full Admin Entity Trees", async () => {
    const { db, store } = createFullMockFirestore();

    // 1. Bootstrap Homeowner (H-10001), Trader (T-10002), Driver (D-10003)
    await executeBootstrapProfileCommand(db, { uid: "u_home", email: "home@test.com" }, { role: "homeowner", name: "Helen Home", phone: "07700900100" }, "10.0.0.1");
    await executeBootstrapProfileCommand(db, { uid: "u_trader", email: "trader@test.com" }, { role: "tradesperson", name: "Terry Trader", trades: ["Plumbing"] }, "10.0.0.2");
    await executeBootstrapProfileCommand(db, { uid: "u_driver", email: "driver@test.com" }, { role: "fleet_driver", name: "Dave Driver" }, "10.0.0.3");

    // Verify trader (gets T-001) & approve driver
    await verifyTraderAccountWithProjection({ db, adminUid: "admin_1", targetUid: "u_trader", verificationStatus: "verified" });
    store.set("users/u_driver", {
      ...store.get("users/u_driver")!,
      role: "driver",
      driverApproved: true,
      verificationStatus: "verified",
      isVerified: true,
      chargesEnabled: true,
      vehicleMake: "Toyota",
      vehicleModel: "Prius",
      vehiclePlate: "LD26ABC",
    });

    // 2. Create AnyTrader Job -> gets AT-100001 interlinked with H-10001
    const jobRes = await executeCreateJobCommand({
      db,
      identity: {
        uid: "u_home",
        email: "home@test.com",
        accountType: "consumer",
        capabilities: ["homeowner"],
        verification: { status: "verified" },
      } as any,
      rawPayload: {
        title: "Replace kitchen mixer tap",
        description: "Leaking kitchen mixer tap needs full replacement.",
        category: "Plumbing",
        postcode: "SW1A 1AA",
        city: "London",
        urgency: "standard",
      },
      idempotencyKey: "idem_unified_job_0001",
    });
    expect(jobRes.job.jobNo).toBe("AT-100001");
    expect(jobRes.job.unifiedJobId).toBe("AT-100001");
    expect(jobRes.job.jobPlatform).toBe("anytrader");
    expect(jobRes.job.homeownerMemberId).toBe("H-10001");

    // 3. Trader submits quote -> interlinked with AT-100001, T-001, H-10001
    const quoteRes = await executeQuoteCommand({
      db,
      identity: {
        uid: "u_trader",
        email: "trader@test.com",
        accountType: "service_provider",
        capabilities: ["tradesperson"],
        verification: { status: "verified" },
      } as any,
      command: {
        type: "CreateQuote",
        payload: {
          jobId: jobRes.jobId,
          amount: 180,
          coverNote: "Can complete tomorrow morning.",
        },
      },
      idempotencyKey: "idem_unified_quote_0001",
    });
    expect(quoteRes.quote?.unifiedJobId).toBe("AT-100001");
    expect(quoteRes.quote?.traderMemberId).toBe("T-001");
    expect(quoteRes.quote?.homeownerMemberId).toBe("H-10001");

    // 4. Homeowner accepts quote -> job gets acceptedTraderMemberId = T-001
    await executeQuoteCommand({
      db,
      identity: {
        uid: "u_home",
        email: "home@test.com",
        accountType: "consumer",
        capabilities: ["homeowner"],
        verification: { status: "verified" },
      } as any,
      command: {
        type: "AcceptQuote",
        payload: {
          jobId: jobRes.jobId,
          quoteId: quoteRes.quoteId,
        },
      },
      idempotencyKey: "idem_unified_accept_0001",
    });
    expect(store.get(`jobs/${jobRes.jobId}`)?.acceptedTraderMemberId).toBe("T-001");

    // 5. Same Homeowner books an AnyRoller Ride -> shares counter & gets AR-100002 interlinked with H-10001
    const rideRes = await executeCreateRideBookingCommand({
      db,
      caller: { uid: "u_home", email: "home@test.com" },
      body: {
        pickup: "10 Downing Street, London",
        dropoff: "Paddington Station, London",
        pickupLat: 51.5034,
        pickupLng: -0.1276,
        dropoffLat: 51.5154,
        dropoffLng: -0.1755,
        distanceMiles: 3.1,
        durationMinutes: 15,
        carCategory: "standard",
      },
    });
    expect(rideRes.jobNo).toBe("AR-100002");
    expect(rideRes.rideNo).toBe("AR-100002");
    expect(rideRes.unifiedJobId).toBe("AR-100002");
    expect(rideRes.jobPlatform).toBe("anyroller");
    expect(store.get(`ride_requests/${rideRes.rideId}`)?.passengerMemberId).toBe("H-10001");

    // 6. Driver accepts ride -> ride gets driverMemberId = D-10003
    await executeAcceptRideCommand({
      db,
      caller: { uid: "u_driver", email: "driver@test.com" },
      body: { rideId: rideRes.rideId },
    });
    expect(store.get(`ride_requests/${rideRes.rideId}`)?.driverMemberId).toBe("D-10003");

    // 7. Admin lookup & full tree traversal across Profile, Job, and Ride
    const lookupJob = await lookupAdminEntities(db, "AT-100001");
    expect(lookupJob.jobs).toHaveLength(1);
    expect(lookupJob.jobs[0].id).toBe(jobRes.jobId);

    const lookupRide = await lookupAdminEntities(db, "AR-100002");
    expect(lookupRide.rides).toHaveLength(1);
    expect(lookupRide.rides[0].id).toBe(rideRes.rideId);

    const homeTree = await getAdminEntityTree(db, "profile", "H-10001");
    expect(homeTree.root.memberId).toBe("H-10001");
    expect(homeTree.summary.anyTraderJobsAsHomeowner).toBe(1);
    expect(homeTree.summary.anyRollerRidesAsPassenger).toBe(1);
    expect(homeTree.branches.anyTraderJobsAsHomeowner[0].jobNo).toBe("AT-100001");
    expect(homeTree.branches.anyRollerRidesAsPassenger[0].rideNo).toBe("AR-100002");

    const jobTree = await getAdminEntityTree(db, "job", "AT-100001");
    expect(jobTree.root.jobNo).toBe("AT-100001");
    expect(jobTree.profiles.homeowner?.memberId).toBe("H-10001");
    expect(jobTree.profiles.acceptedTrader?.memberId).toBe("T-001");
    expect(jobTree.branches.quotes).toHaveLength(1);
    expect(jobTree.branches.quotes[0].traderMemberId).toBe("T-001");

    const rideTree = await getAdminEntityTree(db, "ride", "AR-100002");
    expect(rideTree.root.rideNo).toBe("AR-100002");
    expect(rideTree.profiles.passenger?.memberId).toBe("H-10001");
    expect(rideTree.profiles.driver?.memberId).toBe("D-10003");
  });

  it("uses one permanent numeric sequence with role-contextual prefixes across multi-role accounts (Trader as Homeowner, Driver upgraded to Trader) and resolves any prefix in Admin Entity Tree", async () => {
    const { db, store } = createFullMockFirestore();

    // 1. Bootstrap Founding Trader (T-10001 -> T-001) and Driver (D-10002)
    await executeBootstrapProfileCommand(
      db,
      { uid: "u_dual_trader", email: "dual.trader@test.com" },
      { role: "tradesperson", name: "Sam Spark", trades: ["Electrical"], phone: "07700900201" },
      "10.0.1.1"
    );
    await verifyTraderAccountWithProjection({
      db,
      adminUid: "admin_1",
      targetUid: "u_dual_trader",
      verificationStatus: "verified",
    });
    expect(store.get("users/u_dual_trader")?.memberId).toBe("T-001");
    expect(store.get("users/u_dual_trader")?.memberSequence).toBe(10001);

    await executeBootstrapProfileCommand(
      db,
      { uid: "u_dual_driver", email: "dual.driver@test.com" },
      { role: "fleet_driver", name: "Dana Driver", phone: "07700900202", postcode: "M1 1AE" },
      "10.0.1.2"
    );
    expect(store.get("users/u_dual_driver")?.memberId).toBe("D-10002");
    expect(store.get("users/u_dual_driver")?.memberSequence).toBe(10002);

    // 2. Founding Trader posts an AnyTrader job as a Homeowner -> stamps H-10001 (NOT T-001)
    const traderAsHomeownerJob = await executeCreateJobCommand({
      db,
      identity: {
        uid: "u_dual_trader",
        email: "dual.trader@test.com",
        accountType: "service_provider",
        capabilities: ["homeowner", "tradesperson"],
        verification: { status: "verified" },
      } as any,
      rawPayload: {
        title: "Paint hallway walls",
        description: "Need two coats of white matte emulsion in hallway.",
        category: "Painting & Decorating",
        postcode: "SW1A 1AA",
        city: "London",
        urgency: "standard",
      },
      idempotencyKey: "idem_dual_trader_homeowner_job",
    });
    expect(traderAsHomeownerJob.job.homeownerMemberId).toBe("H-10001");

    // 3. Founding Trader books an AnyRoller ride as a Passenger -> stamps H-10001
    const traderPassengerRide = await executeCreateRideBookingCommand({
      db,
      caller: { uid: "u_dual_trader", email: "dual.trader@test.com" },
      body: {
        pickup: "Victoria Station, London",
        dropoff: "King's Cross, London",
        pickupLat: 51.4952,
        pickupLng: -0.1441,
        dropoffLat: 51.5308,
        dropoffLng: -0.1238,
        distanceMiles: 3.4,
        durationMinutes: 18,
        carCategory: "standard",
      },
    });
    expect(store.get(`ride_requests/${traderPassengerRide.rideId}`)?.passengerMemberId).toBe("H-10001");

    // 4. Driver upgrades to add Tradesperson capability on the SAME profile
    //    -> retains fleet_driver + isDriver: true, switches active memberId D-10002 -> T-10002, keeps memberSequence 10002
    const driverUpgrade = await executeUpgradeHomeownerToTraderCommand(
      db,
      { uid: "u_dual_driver", email: "dual.driver@test.com" },
      {
        displayName: "Dana Decorating",
        phone: "07700900202",
        postcode: "M1 1AE",
        city: "Manchester",
        bio: "Reliable interior painter and decorator covering Greater Manchester.",
        trades: ["Painting & Decorating"],
        acceptedComplianceDeclaration: true,
      }
    );
    expect(driverUpgrade.success).toBe(true);
    expect(driverUpgrade.memberId).toBe("T-10002");
    expect(driverUpgrade.memberSequence).toBe(10002);

    const upgradedDriverDoc = store.get("users/u_dual_driver")!;
    expect(upgradedDriverDoc.memberId).toBe("T-10002");
    expect(upgradedDriverDoc.memberSequence).toBe(10002);
    expect(upgradedDriverDoc.previousMemberIds).toContain("D-10002");
    expect(upgradedDriverDoc.isDriver).toBe(true);
    expect(upgradedDriverDoc.capabilities).toEqual(
      expect.arrayContaining(["homeowner", "fleet_driver", "tradesperson"])
    );
    expect(resolveRoleContextualMemberId(upgradedDriverDoc, "homeowner")).toBe("H-10002");
    expect(resolveRoleContextualMemberId(upgradedDriverDoc, "tradesperson")).toBe("T-10002");
    expect(resolveRoleContextualMemberId(upgradedDriverDoc, "fleet_driver")).toBe("D-10002");
    expect(buildProfileRoleMemberIds(upgradedDriverDoc)).toEqual({
      homeowner: "H-10002",
      tradesperson: "T-10002",
      driver: "D-10002",
    });

    // 5. Dual Driver+Trader quotes on Trader's job (stamps T-10002) AND accepts Trader's ride (stamps D-10002)
    store.set("users/u_dual_driver", {
      ...upgradedDriverDoc,
      driverApproved: true,
      verificationStatus: "verified",
      isVerified: true,
      chargesEnabled: true,
      vehicleMake: "Skoda",
      vehicleModel: "Octavia",
      vehiclePlate: "MC26XYZ",
    });

    const dualQuote = await executeQuoteCommand({
      db,
      identity: {
        uid: "u_dual_driver",
        email: "dual.driver@test.com",
        accountType: "service_provider",
        capabilities: ["homeowner", "fleet_driver", "tradesperson"],
        verification: { status: "verified" },
      } as any,
      command: {
        type: "CreateQuote",
        payload: {
          jobId: traderAsHomeownerJob.jobId,
          amount: 240,
          coverNote: "Happy to complete this week.",
        },
      },
      idempotencyKey: "idem_dual_driver_quote",
    });
    expect(dualQuote.quote?.traderMemberId).toBe("T-10002");
    expect(dualQuote.quote?.homeownerMemberId).toBe("H-10001");

    await executeAcceptRideCommand({
      db,
      caller: { uid: "u_dual_driver", email: "dual.driver@test.com" },
      body: { rideId: traderPassengerRide.rideId },
    });
    expect(store.get(`ride_requests/${traderPassengerRide.rideId}`)?.driverMemberId).toBe("D-10002");

    // 6. Admin lookup resolves ANY role prefix or bare permanent sequence to the single unified profile
    for (const query of ["H-10002", "T-10002", "D-10002", "10002"]) {
      const lookup = await lookupAdminEntities(db, query);
      expect(lookup.profiles).toHaveLength(1);
      expect(lookup.profiles[0].uid).toBe("u_dual_driver");
      expect(lookup.profiles[0].roleMemberIds).toEqual({
        homeowner: "H-10002",
        tradesperson: "T-10002",
        driver: "D-10002",
      });
    }

    // Admin tree lookup via H-10001 resolves the Founding Trader (T-001) and includes both job + ride
    const foundingViaHomeId = await getAdminEntityTree(db, "profile", "H-10001");
    expect(foundingViaHomeId.root.uid).toBe("u_dual_trader");
    expect(foundingViaHomeId.root.memberId).toBe("T-001");
    expect(foundingViaHomeId.root.roleMemberIds).toEqual({
      homeowner: "H-10001",
      tradesperson: "T-001",
    });
    expect(foundingViaHomeId.summary.anyTraderJobsAsHomeowner).toBe(1);
    expect(foundingViaHomeId.summary.anyRollerRidesAsPassenger).toBe(1);
  });
});
