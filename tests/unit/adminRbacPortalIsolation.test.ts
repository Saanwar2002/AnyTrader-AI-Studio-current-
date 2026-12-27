import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";
import {
  ALL_ADMIN_PORTALS,
  ADMIN_PERMISSION_CATALOG,
  STAFF_ROLE_PRESETS,
  resolveAdminAccess,
  canAccessPortalScope,
  hasGranularAdminPermission,
  canAccessAnyTraderTab,
  canAccessAnyRollerScreen,
  buildCompactAdminClaims,
} from "../../src/lib/adminRbacPolicy";
import { resolveClientAdminCapabilities } from "../../src/lib/adminCapabilities";
import {
  resolveAdminActorContext,
  assertAdminScope,
  type AdminActor,
} from "../../src/server/adminGovernance";
import {
  createAndDispatchStaffInvitation,
  acceptStaffInvitationToken,
  updateStaffAdminAccessCommand,
  hashInvitationToken,
} from "../../src/server/staffInvitations";
import { ForbiddenError } from "../../src/server/httpErrors";

function createInMemoryFirestore() {
  const store = new Map<string, Record<string, any>>();
  const key = (col: string, id: string) => `${col}/${id}`;
  let autoId = 1;

  const makeDocRef = (col: string, id: string) => ({
    id,
    get: async () => {
      const val = store.get(key(col, id));
      return {
        exists: val !== undefined,
        id,
        data: () => (val ? { ...val } : undefined),
      };
    },
    set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
      const existing = opts?.merge ? store.get(key(col, id)) || {} : {};
      store.set(key(col, id), { ...existing, ...data });
    },
  });

  const db = {
    _store: store,
    collection: (col: string) => ({
      doc: (id?: string) => makeDocRef(col, id || `auto_${autoId++}`),
      add: async (data: Record<string, any>) => {
        const id = `auto_${autoId++}`;
        store.set(key(col, id), { ...data });
        return { id };
      },
    }),
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      const tx = {
        get: (ref: any) => ref.get(),
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) =>
          ref.set(data, opts),
      };
      return fn(tx);
    },
  };

  return db;
}

describe("Part 1 Admin RBAC Hardening — Portal Isolation, Granular Permissions, Zero Drift & Ecosystem Separation", () => {
  it("1. Enforces strict product/portal isolation across AnyTrader, AnyRoller, and Ecosystem staff", () => {
    const anyTraderOps = resolveAdminAccess(
      { admin: true, allowedPortals: ["anytrader"], adminTier: "financial_operator" },
      { role: "admin" },
      {
        role: "admin",
        allowedPortals: ["anytrader"],
        permissions: ["view_analytics", "manage_users", "manage_jobs"],
        assignedLocation: "London Ops Hub",
      }
    );

    expect(canAccessPortalScope(anyTraderOps, "anytrader")).toBe(true);
    expect(canAccessPortalScope(anyTraderOps, "anyroller")).toBe(false);
    expect(canAccessPortalScope(anyTraderOps, "ecosystem")).toBe(false);
    expect(canAccessAnyTraderTab(anyTraderOps, "users")).toBe(true);
    expect(canAccessAnyTraderTab(anyTraderOps, "jobs")).toBe(true);
    expect(canAccessAnyRollerScreen(anyTraderOps, "dispatch")).toBe(false);
    expect(canAccessAnyRollerScreen(anyTraderOps, "dashboard")).toBe(false);
    expect(anyTraderOps.assignedLocation).toBe("London Ops Hub");

    const anyRollerLead = resolveAdminAccess(
      { admin: true, allowedPortals: ["anyroller"], adminTier: "financial_operator" },
      { role: "admin" },
      {
        role: "admin",
        allowedPortals: ["anyroller"],
        permissions: ["view_analytics", "manage_rides", "manage_drivers", "manage_sos"],
        assignedLocation: "Manchester Dispatch Center",
      }
    );

    expect(canAccessPortalScope(anyRollerLead, "anyroller")).toBe(true);
    expect(canAccessPortalScope(anyRollerLead, "anytrader")).toBe(false);
    expect(canAccessPortalScope(anyRollerLead, "ecosystem")).toBe(false);
    expect(canAccessAnyRollerScreen(anyRollerLead, "dispatch")).toBe(true);
    expect(canAccessAnyRollerScreen(anyRollerLead, "sos")).toBe(true);
    expect(canAccessAnyRollerScreen(anyRollerLead, "settings")).toBe(false);
    expect(canAccessAnyTraderTab(anyRollerLead, "users")).toBe(false);
    expect(canAccessAnyTraderTab(anyRollerLead, "jobs")).toBe(false);
  });

  it("2. Enforces true granular per-section permissions (adverts manager cannot touch users, jobs, disputes, or payouts)", () => {
    const advertsManager = resolveAdminAccess(
      { admin: true, allowedPortals: ["anytrader"], adminTier: "financial_operator" },
      { role: "admin" },
      {
        role: "admin",
        allowedPortals: ["anytrader"],
        permissions: ["view_analytics", "manage_adverts"],
      }
    );

    expect(hasGranularAdminPermission(advertsManager, "manage_adverts")).toBe(true);
    expect(hasGranularAdminPermission(advertsManager, "manage_users")).toBe(false);
    expect(hasGranularAdminPermission(advertsManager, "manage_jobs")).toBe(false);
    expect(hasGranularAdminPermission(advertsManager, "manage_disputes")).toBe(false);
    expect(hasGranularAdminPermission(advertsManager, "manage_payouts")).toBe(false);
    expect(hasGranularAdminPermission(advertsManager, "manage_rides")).toBe(false);

    expect(canAccessAnyTraderTab(advertsManager, "advertising")).toBe(true);
    expect(canAccessAnyTraderTab(advertsManager, "affiliates")).toBe(true);
    expect(canAccessAnyTraderTab(advertsManager, "analytics")).toBe(true);
    expect(canAccessAnyTraderTab(advertsManager, "disputes")).toBe(false);
    expect(canAccessAnyTraderTab(advertsManager, "reconciliation")).toBe(false);
    expect(canAccessAnyTraderTab(advertsManager, "verifications")).toBe(false);
    expect(canAccessAnyTraderTab(advertsManager, "team")).toBe(false);
    expect(canAccessAnyTraderTab(advertsManager, "settings")).toBe(false);

    const actor: AdminActor = {
      uid: "ad-mgr-1",
      tier: advertsManager.tier,
      allowedPortals: advertsManager.allowedPortals,
      permissions: advertsManager.permissions,
      isSuperAdmin: advertsManager.isSuperAdmin,
      isEcosystemManagerOnly: advertsManager.isEcosystemManagerOnly,
      hasUnrestrictedPermissions: advertsManager.hasUnrestrictedPermissions,
    };

    expect(() =>
      assertAdminScope(actor, {
        portal: "anytrader",
        permissions: ["manage_adverts"],
        actionLabel: "updating banner ads",
      })
    ).not.toThrow();

    expect(() =>
      assertAdminScope(actor, {
        portal: "anytrader",
        permissions: ["manage_users"],
        actionLabel: "suspending users",
      })
    ).toThrow(ForbiddenError);

    expect(() =>
      assertAdminScope(actor, {
        portal: "anyroller",
        permissions: ["manage_rides"],
        actionLabel: "dispatching AnyRoller rides",
      })
    ).toThrow(ForbiddenError);
  });

  it("3. Eliminates client/server capability drift across every role preset", () => {
    for (const preset of STAFF_ROLE_PRESETS) {
      const isEco = preset.id === "ecosystem_manager";
      const claims = buildCompactAdminClaims({
        role: isEco ? "ecosystem_manager" : "admin",
        tier: isEco ? "financial_operator" : "financial_operator",
        allowedPortals: [...preset.allowedPortals],
      });
      const adminDoc = {
        role: isEco ? "ecosystem_manager" : "admin",
        allowedPortals: [...preset.allowedPortals],
        permissions: [...preset.permissions],
        assignedLocation: preset.suggestedLocation,
      };
      const profile = {
        role: isEco ? "ecosystem_manager" : "admin",
      };

      const clientCap = resolveClientAdminCapabilities(claims, profile, adminDoc);
      const serverCap = resolveAdminActorContext(claims, profile, adminDoc);

      expect(clientCap.tier).toBe(serverCap.tier);
      expect(clientCap.isReadOnly).toBe(serverCap.isReadOnly);
      expect(clientCap.canMutate).toBe(serverCap.canMutate);
      expect(clientCap.canSuperAdmin).toBe(serverCap.canSuperAdmin);
      expect(clientCap.isEcosystemManagerOnly).toBe(serverCap.isEcosystemManagerOnly);
      expect(clientCap.allowedPortals).toEqual(serverCap.allowedPortals);
      expect(clientCap.permissions).toEqual(serverCap.permissions);
      expect(clientCap.assignedLocation).toBe(serverCap.assignedLocation);

      // Compact Firebase Auth custom claims stay far below Firebase's 1000-byte limit
      expect(JSON.stringify(claims).length).toBeLessThan(300);
    }
  });

  it("4. Strictly separates ecosystem_manager from full platform isAdmin()", () => {
    const ecoClaims = buildCompactAdminClaims({
      role: "ecosystem_manager",
      tier: "financial_operator",
      allowedPortals: ["ecosystem"],
    });
    expect(ecoClaims.admin).toBe(false);
    expect(ecoClaims.isAdmin).toBe(false);
    expect(ecoClaims.isSuperAdmin).toBe(false);
    expect(ecoClaims.ecosystemManager).toBe(true);
    expect(ecoClaims.allowedPortals).toEqual(["ecosystem"]);

    const ecoAccess = resolveAdminAccess(
      ecoClaims,
      { role: "ecosystem_manager" },
      { role: "ecosystem_manager", permissions: ["view_analytics", "manage_ecosystem"] }
    );

    expect(ecoAccess.isEcosystemManagerOnly).toBe(true);
    expect(ecoAccess.isSuperAdmin).toBe(false);
    expect(ecoAccess.allowedPortals).toEqual(["ecosystem"]);
    expect(canAccessPortalScope(ecoAccess, "ecosystem")).toBe(true);
    expect(canAccessPortalScope(ecoAccess, "anytrader")).toBe(false);
    expect(canAccessPortalScope(ecoAccess, "anyroller")).toBe(false);
    expect(canAccessAnyTraderTab(ecoAccess, "users")).toBe(false);
    expect(canAccessAnyRollerScreen(ecoAccess, "dashboard")).toBe(false);
  });

  it("5. Persists allowedPortals, assignedLocation, granular permissions & compact claims through invitation and live edit flows", async () => {
    const db = createInMemoryFirestore();
    const setCustomUserClaims = vi.fn().mockResolvedValue(undefined);
    const authClient = {
      getUser: vi.fn().mockResolvedValue({ customClaims: { existingFlag: true } }),
      setCustomUserClaims,
    };

    const created = await createAndDispatchStaffInvitation({
      db,
      email: "dispatch.lead@anyroller.co.uk",
      permissions: ["view_analytics", "manage_rides", "manage_sos"],
      allowedPortals: ["anyroller"],
      assignedLocation: "Birmingham Dispatch Hub",
      invitedByUid: "super-1",
      invitedByEmail: "owner@anytrader.co.uk",
      env: { RESEND_API_KEY: "re_test_valid_key_12345" } as any,
      fetchFn: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ id: "msg_123" }),
      }) as any,
    });

    expect(created.success).toBe(true);
    expect(created.allowedPortals).toEqual(["anyroller"]);
    expect(created.assignedLocation).toBe("Birmingham Dispatch Hub");
    expect(created.role).toBe("admin");

    // Seed deterministic token hash so we can exercise acceptStaffInvitationToken end-to-end
    const rawToken = "test_raw_invite_token_999";
    const invDoc = db._store.get(`invitations/${created.invitationId}`)!;
    invDoc.tokenHash = hashInvitationToken(rawToken);
    db._store.set(`invitations/${created.invitationId}`, invDoc);

    const accepted = await acceptStaffInvitationToken({
      db,
      invitationId: created.invitationId,
      token: rawToken,
      callerUid: "staff-roller-1",
      callerEmail: "dispatch.lead@anyroller.co.uk",
      emailVerified: true,
      authClient,
    });

    expect(accepted.allowedPortals).toEqual(["anyroller"]);
    expect(accepted.assignedLocation).toBe("Birmingham Dispatch Hub");
    expect(accepted.claimsSynced).toBe(true);
    expect(setCustomUserClaims).toHaveBeenCalledWith(
      "staff-roller-1",
      expect.objectContaining({
        existingFlag: true,
        admin: true,
        isAdmin: true,
        isSuperAdmin: false,
        ecosystemManager: false,
        allowedPortals: ["anyroller"],
      })
    );

    // Super Admin reassigns staff member strictly to Ecosystem Manager role at a new hub
    const updated = await updateStaffAdminAccessCommand({
      db,
      targetUid: "staff-roller-1",
      actorUid: "super-1",
      actorEmail: "owner@anytrader.co.uk",
      role: "ecosystem_manager",
      allowedPortals: ["ecosystem"],
      permissions: ["view_analytics", "manage_ecosystem"],
      assignedLocation: "Leeds Partnerships Desk",
      authClient,
    });

    expect(updated.role).toBe("ecosystem_manager");
    expect(updated.allowedPortals).toEqual(["ecosystem"]);
    expect(updated.assignedLocation).toBe("Leeds Partnerships Desk");
    expect(setCustomUserClaims).toHaveBeenLastCalledWith(
      "staff-roller-1",
      expect.objectContaining({
        admin: false,
        isAdmin: false,
        ecosystemManager: true,
        allowedPortals: ["ecosystem"],
      })
    );
  });

  it("6. Verifies firestore.rules and server.ts wire portal-isolated and granular RBAC guards", () => {
    const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
    const serverSrc = fs.readFileSync(path.resolve("server.ts"), "utf8");

    // Firestore rules checks
    expect(rules).toContain("function isEcosystemManager()");
    expect(rules).toContain("function hasPortalAccess(portal)");
    expect(rules).toContain("function hasAdminPermission(perm)");
    expect(rules).toContain("function isPortalAdmin(portal)");
    expect(rules).toContain("function isPortalMutatingAdmin(portal, perm)");
    expect(rules).toContain("function isEcosystemPortalReader()");
    expect(rules).toContain("function isEcosystemPortalWriter()");
    // Ensure ecosystem_manager is explicitly excluded from isAdmin()
    const isAdminFnMatch = rules.match(/function isAdmin\(\) \{[\s\S]*?\n    \}/);
    expect(isAdminFnMatch?.[0] || "").toContain("adminDocData().get('role', '') != 'ecosystem_manager'");
    expect(isAdminFnMatch?.[0] || "").not.toContain("== 'ecosystem_manager'");
    // Ensure AnyRoller collections enforce anyroller portal scope
    expect(rules).toContain("isPortalMutatingAdmin('anyroller', 'manage_rides')");
    expect(rules).toContain("isPortalAdmin('anyroller')");
    // Ensure Ecosystem collections use Ecosystem helpers
    expect(rules).toContain("isEcosystemPortalReader()");
    expect(rules).toContain("isEcosystemPortalWriter()");

    // Server middleware & route wiring checks
    expect(serverSrc).toContain("const requireAdminScope =");
    expect(serverSrc).toContain("const requireEcosystemAccess = async");
    expect(serverSrc).toContain('"/api/admin/staff/:uid/access"');
    expect(serverSrc).toContain('portal: "anyroller"');
    expect(serverSrc).toContain('portal: "anytrader"');
    expect(ALL_ADMIN_PORTALS).toEqual(["anytrader", "anyroller", "ecosystem"]);
    expect(ADMIN_PERMISSION_CATALOG.length).toBeGreaterThanOrEqual(19);
  });
});
