import { describe, expect, it, vi } from "vitest";
import {
  acceptStaffInvitationToken,
  hashInvitationToken,
  revokeStaffAdminAccessCommand,
  StaffInvitationError,
  updateStaffAdminAccessCommand,
} from "../../src/server/staffInvitations";
import {
  reinstateSuspendedAccount,
  suspendOrDeleteAccount,
} from "../../src/server/accountLifecycle";

function createInMemoryDb(seed: Record<string, Record<string, any>> = {}) {
  const store: Record<string, Map<string, Record<string, any>>> = {};
  for (const [col, docs] of Object.entries(seed)) {
    store[col] = new Map(Object.entries(docs).map(([id, data]) => [id, { ...data }]));
  }
  const getColMap = (col: string) => {
    if (!store[col]) store[col] = new Map();
    return store[col];
  };

  const makeDocRef = (col: string, id: string) => ({
    id,
    _col: col,
    async get() {
      const data = getColMap(col).get(id);
      return {
        id,
        exists: Boolean(data),
        data: () => (data ? { ...data } : undefined),
      };
    },
    async set(payload: Record<string, any>, opts?: { merge?: boolean }) {
      const existing = getColMap(col).get(id) || {};
      getColMap(col).set(id, opts?.merge ? { ...existing, ...payload } : { ...payload });
    },
    async update(payload: Record<string, any>) {
      const existing = getColMap(col).get(id) || {};
      getColMap(col).set(id, { ...existing, ...payload });
    },
    async delete() {
      getColMap(col).delete(id);
    },
  });

  const db = {
    _store: store,
    collection(col: string) {
      return {
        doc(id: string) {
          return makeDocRef(col, id);
        },
        async add(payload: Record<string, any>) {
          const id = `auto_${getColMap(col).size + 1}`;
          getColMap(col).set(id, { ...payload });
          return { id };
        },
        where() {
          return {
            async get() {
              return { docs: [], empty: true };
            },
          };
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        async set(ref: any, payload: Record<string, any>, opts?: { merge?: boolean }) {
          return ref.set(payload, opts);
        },
        async update(ref: any, payload: Record<string, any>) {
          return ref.update(payload);
        },
        async delete(ref: any) {
          return ref.delete();
        },
      };
      return fn(tx);
    },
  };

  return db;
}

describe("Staff Remote Access Lifecycle Hardening", () => {
  it("acceptStaffInvitationToken allocates a unified A-10001+ memberId and full profile for brand-new remote staff", async () => {
    const rawToken = "secret_staff_invite_token_001";
    const db = createInMemoryDb({
      platform_counters: {
        member_id: { currentValue: 10040 },
      },
      invitations: {
        inv_1: {
          id: "inv_1",
          email: "sarah.jones@anytrader.co.uk",
          role: "admin",
          allowedPortals: ["anytrader"],
          assignedLocation: "Leeds Hub",
          permissions: ["manage_users", "manage_disputes"],
          status: "pending",
          tokenHash: hashInvitationToken(rawToken),
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          invitedBy: "super_admin_1",
        },
      },
    });

    const authClient = {
      getUser: vi.fn().mockResolvedValue({ customClaims: {} }),
      setCustomUserClaims: vi.fn().mockResolvedValue(undefined),
      revokeRefreshTokens: vi.fn().mockResolvedValue(undefined),
    };

    const result = await acceptStaffInvitationToken({
      db,
      invitationId: "inv_1",
      token: rawToken,
      callerUid: "staff_uid_1",
      callerEmail: "sarah.jones@anytrader.co.uk",
      emailVerified: true,
      authClient,
    });

    expect(result.status).toBe("accepted");
    expect(result.memberId).toBe("A-10041");
    expect(result.name).toBe("Sarah Jones");
    expect(result.allowedPortals).toEqual(["anytrader"]);
    expect(result.assignedLocation).toBe("Leeds Hub");
    expect(result.claimsSynced).toBe(true);

    const userDoc = db._store.users.get("staff_uid_1");
    expect(userDoc).toMatchObject({
      uid: "staff_uid_1",
      email: "sarah.jones@anytrader.co.uk",
      name: "Sarah Jones",
      accountType: "admin",
      role: "admin",
      memberId: "A-10041",
      memberSequence: 10041,
      isDisabled: false,
      isSuspended: false,
      status: "active",
    });
    expect(userDoc?.createdAt).toBeTruthy();

    const adminDoc = db._store.admins.get("staff_uid_1");
    expect(adminDoc).toMatchObject({
      uid: "staff_uid_1",
      email: "sarah.jones@anytrader.co.uk",
      name: "Sarah Jones",
      memberId: "A-10041",
      role: "admin",
      allowedPortals: ["anytrader"],
      assignedLocation: "Leeds Hub",
      status: "active",
    });
    expect(authClient.setCustomUserClaims).toHaveBeenCalledTimes(1);
  });

  it("acceptStaffInvitationToken upgrades an existing homeowner H-10025 into A-10025 while preserving previousMemberIds", async () => {
    const rawToken = "secret_staff_invite_token_002";
    const db = createInMemoryDb({
      users: {
        existing_uid: {
          uid: "existing_uid",
          email: "alex@anytrader.co.uk",
          name: "Alex Mercer",
          role: "homeowner",
          memberId: "H-10025",
          memberSequence: 10025,
          originalMemberId: "H-10025",
          previousMemberIds: [],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      },
      invitations: {
        inv_2: {
          id: "inv_2",
          email: "alex@anytrader.co.uk",
          role: "ecosystem_manager",
          allowedPortals: ["ecosystem"],
          assignedLocation: "London HQ",
          permissions: ["view_analytics", "manage_ecosystem"],
          status: "pending",
          tokenHash: hashInvitationToken(rawToken),
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          invitedBy: "super_admin_1",
        },
      },
    });

    const result = await acceptStaffInvitationToken({
      db,
      invitationId: "inv_2",
      token: rawToken,
      callerUid: "existing_uid",
      callerEmail: "alex@anytrader.co.uk",
      emailVerified: true,
      authClient: {
        getUser: vi.fn().mockResolvedValue({ customClaims: {} }),
        setCustomUserClaims: vi.fn().mockResolvedValue(undefined),
      },
    });

    expect(result.role).toBe("ecosystem_manager");
    expect(result.memberId).toBe("A-10025");
    expect(result.name).toBe("Alex Mercer");

    const userDoc = db._store.users.get("existing_uid");
    expect(userDoc?.memberId).toBe("A-10025");
    expect(userDoc?.previousMemberIds).toContain("H-10025");
    expect(userDoc?.createdAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("updateStaffAdminAccessCommand syncs custom claims AND immediately revokes refresh tokens", async () => {
    const db = createInMemoryDb({
      admins: {
        staff_2: {
          uid: "staff_2",
          email: "ops@anytrader.co.uk",
          role: "admin",
          allowedPortals: ["anytrader", "anyroller"],
          permissions: ["manage_users", "manage_rides"],
        },
      },
      users: {
        staff_2: {
          uid: "staff_2",
          email: "ops@anytrader.co.uk",
          name: "Ops Lead",
          role: "admin",
        },
      },
    });

    const authClient = {
      getUser: vi.fn().mockResolvedValue({ customClaims: { admin: true, allowedPortals: ["anytrader", "anyroller"] } }),
      setCustomUserClaims: vi.fn().mockResolvedValue(undefined),
      revokeRefreshTokens: vi.fn().mockResolvedValue(undefined),
    };

    const res = await updateStaffAdminAccessCommand({
      db,
      targetUid: "staff_2",
      actorUid: "super_admin_1",
      actorEmail: "boss@anytrader.co.uk",
      allowedPortals: ["anyroller"],
      permissions: ["manage_rides"],
      assignedLocation: "Manchester Dispatch",
      authClient,
    });

    expect(res.success).toBe(true);
    expect(res.allowedPortals).toEqual(["anyroller"]);
    expect(res.claimsSynced).toBe(true);
    expect(res.tokensRevoked).toBe(true);
    expect(authClient.revokeRefreshTokens).toHaveBeenCalledWith("staff_2");
  });

  it("revokeStaffAdminAccessCommand removes admins/{uid}, downgrades users/{uid}, strips claims, revokes tokens, and blocks self-revocation", async () => {
    const db = createInMemoryDb({
      admins: {
        staff_3: {
          uid: "staff_3",
          email: "former.staff@anytrader.co.uk",
          role: "admin",
          allowedPortals: ["anytrader"],
          permissions: ["manage_users"],
        },
      },
      users: {
        staff_3: {
          uid: "staff_3",
          email: "former.staff@anytrader.co.uk",
          name: "Former Staff",
          role: "admin",
          accountType: "admin",
          memberId: "A-10050",
          memberSequence: 10050,
          originalMemberId: "A-10050",
          previousMemberIds: [],
          isSuperAdmin: false,
          allowedPortals: ["anytrader"],
          permissions: ["manage_users"],
        },
      },
    });

    const authClient = {
      getUser: vi.fn().mockResolvedValue({
        customClaims: {
          admin: true,
          isAdmin: true,
          adminTier: "ops_admin",
          allowedPortals: ["anytrader"],
          customKeep: "preserved",
        },
      }),
      setCustomUserClaims: vi.fn().mockResolvedValue(undefined),
      revokeRefreshTokens: vi.fn().mockResolvedValue(undefined),
    };

    // Self-revocation blocked
    await expect(
      revokeStaffAdminAccessCommand({
        db,
        targetUid: "super_admin_1",
        actorUid: "super_admin_1",
        authClient,
      })
    ).rejects.toThrow(StaffInvitationError);

    const revoked = await revokeStaffAdminAccessCommand({
      db,
      targetUid: "staff_3",
      actorUid: "super_admin_1",
      actorEmail: "boss@anytrader.co.uk",
      reason: "Left company",
      authClient,
    });

    expect(revoked.success).toBe(true);
    expect(revoked.memberId).toBe("H-10050");
    expect(revoked.claimsCleared).toBe(true);
    expect(revoked.tokensRevoked).toBe(true);
    expect(db._store.admins.has("staff_3")).toBe(false);

    const downgradedUser = db._store.users.get("staff_3");
    expect(downgradedUser).toMatchObject({
      role: "homeowner",
      accountType: "consumer",
      memberId: "H-10050",
      memberSequence: 10050,
      isSuperAdmin: false,
      adminTier: null,
      allowedPortals: [],
      permissions: [],
      adminPermissions: [],
      adminAccessRevokedBy: "super_admin_1",
      adminAccessRevokeReason: "Left company",
    });
    expect(downgradedUser?.previousMemberIds).toContain("A-10050");

    expect(authClient.setCustomUserClaims).toHaveBeenCalledWith("staff_3", { customKeep: "preserved" });
    expect(authClient.revokeRefreshTokens).toHaveBeenCalledWith("staff_3");
  });

  it("suspendOrDeleteAccount and reinstateSuspendedAccount keep admins/{uid} synchronized alongside users/{uid}", async () => {
    const db = createInMemoryDb({
      admins: {
        staff_4: {
          uid: "staff_4",
          email: "remote.ops@anytrader.co.uk",
          role: "admin",
          status: "active",
          isDisabled: false,
          isSuspended: false,
        },
      },
      users: {
        staff_4: {
          uid: "staff_4",
          email: "remote.ops@anytrader.co.uk",
          role: "admin",
          status: "active",
          isDisabled: false,
          isSuspended: false,
        },
      },
    });

    const authClient = {
      updateUser: vi.fn().mockResolvedValue(undefined),
      revokeRefreshTokens: vi.fn().mockResolvedValue(undefined),
    };

    await suspendOrDeleteAccount({
      db,
      authClient,
      adminUid: "super_admin_1",
      adminEmail: "boss@anytrader.co.uk",
      targetUid: "staff_4",
      reason: "Temporary remote security lock",
      mode: "suspend",
    });

    expect(db._store.users.get("staff_4")?.isSuspended).toBe(true);
    expect(db._store.admins.get("staff_4")?.isSuspended).toBe(true);
    expect(db._store.admins.get("staff_4")?.status).toBe("suspended");

    await reinstateSuspendedAccount({
      db,
      authClient,
      adminUid: "super_admin_1",
      adminEmail: "boss@anytrader.co.uk",
      targetUid: "staff_4",
      reason: "Identity verified",
    });

    expect(db._store.users.get("staff_4")?.isSuspended).toBe(false);
    expect(db._store.admins.get("staff_4")?.isSuspended).toBe(false);
    expect(db._store.admins.get("staff_4")?.status).toBe("active");
  });
});
