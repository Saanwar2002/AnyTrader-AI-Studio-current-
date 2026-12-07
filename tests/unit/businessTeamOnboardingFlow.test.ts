import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  classifyInvitationKind,
  selectActiveOnboardingInvitation,
  isIncompleteBusinessTeamStubProfile,
} from "../../src/lib/invitationOnboarding.ts";
import {
  executeSendBusinessTeamInviteCommand,
  executeAcceptBusinessTeamInviteCommand,
  hashTeamInvitationToken,
} from "../../src/server/slice1AccountCommands.ts";
import { executeBootstrapProfileCommand } from "../../src/server/accountBootstrap.ts";
import { ConflictError } from "../../src/server/httpErrors.ts";

function createInMemoryTeamOnboardingDb(seed?: Record<string, Record<string, any>>) {
  const store: Record<string, Record<string, any>> = seed ? JSON.parse(JSON.stringify(seed)) : {};

  const applyFilter = (colName: string, filters: Array<{ field: string; op: string; val: any }>) => {
    const entries = Object.entries(store[colName] || {}).filter(([, docData]) =>
      filters.every((f) => (f.op === "==" ? docData[f.field] === f.val : true))
    );
    return {
      empty: entries.length === 0,
      docs: entries.map(([id, data]) => ({
        id,
        exists: true,
        data: () => JSON.parse(JSON.stringify(data)),
      })),
    };
  };

  const makeCollection = (colName: string) => ({
    doc: (docId: string) => ({
      id: docId,
      path: `${colName}/${docId}`,
      async get() {
        const data = store[colName]?.[docId];
        return {
          id: docId,
          exists: data !== undefined,
          data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
        };
      },
      async set(data: Record<string, any>, options?: { merge?: boolean }) {
        if (!store[colName]) store[colName] = {};
        const prev = store[colName][docId] || {};
        store[colName][docId] = options?.merge
          ? { ...prev, ...JSON.parse(JSON.stringify(data)) }
          : JSON.parse(JSON.stringify(data));
      },
    }),
    async add(data: Record<string, any>) {
      if (!store[colName]) store[colName] = {};
      const id = `auto_${Object.keys(store[colName]).length + 1}`;
      store[colName][id] = JSON.parse(JSON.stringify(data));
      return { id };
    },
    where(field: string, op: string, val: any) {
      const filters = [{ field, op, val }];
      const queryObj: any = {
        where: (f2: string, o2: string, v2: any) => {
          filters.push({ field: f2, op: o2, val: v2 });
          return queryObj;
        },
        limit: () => queryObj,
        async get() {
          return applyFilter(colName, filters);
        },
      };
      return queryObj;
    },
  });

  return {
    store,
    collection: (colName: string) => makeCollection(colName),
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const tx = {
        get: (ref: any) => ref.get(),
        set: (ref: any, data: Record<string, any>, options?: { merge?: boolean }) => {
          const [col, id] = ref.path.split("/");
          if (!store[col]) store[col] = {};
          const prev = store[col][id] || {};
          store[col][id] = options?.merge
            ? { ...prev, ...JSON.parse(JSON.stringify(data)) }
            : JSON.parse(JSON.stringify(data));
        },
      };
      return fn(tx);
    },
  };
}

describe("PL-08 Follow-Up: Business Team Invitation Role & Onboarding Flow", () => {
  it("classifies business_team and member invitations separately from admin staff invitations", () => {
    expect(
      classifyInvitationKind({
        type: "business_team",
        role: "member",
        businessId: "biz_owner_1",
        permissions: ["post_job", "view_quotes"],
      })
    ).toBe("business_team");

    expect(
      classifyInvitationKind({ role: "member", businessId: "biz_owner_1" }, "inv_custom")
    ).toBe("business_team");

    expect(classifyInvitationKind({}, "team_inv_123456")).toBe("business_team");

    expect(
      classifyInvitationKind(
        {
          role: "admin",
          permissions: ["manage_users", "view_logs"],
        },
        "inv_admin_1"
      )
    ).toBe("admin");
  });

  it("selectActiveOnboardingInvitation ignores expired/accepted invites and never elevates business_team to admin", () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    const docs = [
      {
        id: "inv_expired_admin",
        data: { role: "admin", status: "pending", expiresAt: "2026-12-06T12:00:00Z" },
      },
      {
        id: "inv_accepted_admin",
        data: { role: "admin", status: "accepted", expiresAt: "2026-12-10T12:00:00Z" },
      },
      {
        id: "team_inv_active_1",
        data: {
          type: "business_team",
          role: "member",
          businessId: "biz_1",
          businessName: "Apex Plumbing Ltd",
          status: "pending",
          expiresAt: "2026-12-12T12:00:00Z",
        },
      },
    ];

    const selected = selectActiveOnboardingInvitation(docs, now);
    expect(selected).not.toBeNull();
    expect(selected!.id).toBe("team_inv_active_1");
    expect(selected!.kind).toBe("business_team");
  });

  it("isIncompleteBusinessTeamStubProfile detects only un-onboarded invite stubs", () => {
    expect(isIncompleteBusinessTeamStubProfile(null)).toBe(false);
    expect(isIncompleteBusinessTeamStubProfile({ role: "homeowner", name: "Alex" })).toBe(false);
    expect(
      isIncompleteBusinessTeamStubProfile({
        businessId: "biz_1",
        businessTeamRole: "member",
        businessTeamPermissions: ["post_job"],
      })
    ).toBe(true);
    expect(
      isIncompleteBusinessTeamStubProfile({
        uid: "u1",
        role: "homeowner",
        name: "Sam Worker",
        businessId: "biz_1",
        businessTeamRole: "member",
      })
    ).toBe(false);
  });

  it("allows a newly invited team member to accept /team-invite first and then finish onboarding via /api/account/bootstrap-profile", async () => {
    const db = createInMemoryTeamOnboardingDb({
      users: {
        biz_1: {
          uid: "biz_1",
          role: "business",
          businessLayer: "properties",
          businessName: "Oakridge Estates",
          email: "owner@oakridge.co.uk",
        },
      },
    });

    // 1. Owner invites new teammate email (not yet registered in users/)
    const sent = await executeSendBusinessTeamInviteCommand({
      db,
      caller: { uid: "biz_1", email: "owner@oakridge.co.uk" },
      email: "teammate@oakridge.co.uk",
      appOrigin: "https://anytrader.app",
      env: {},
    });
    expect(sent.success).toBe(true);

    // Inspect pending invite doc directly
    const invDoc = db.store.invitations[sent.invitationId];
    expect(invDoc.type).toBe("business_team");
    expect(invDoc.role).toBe("member");

    // 2. Simulate brand-new Firebase user accepting /team-invite with raw token matching stored hash
    const rawToken = "test_raw_token_for_team_invite";
    db.store.invitations[sent.invitationId].tokenHash = hashTeamInvitationToken(rawToken);

    const accepted = await executeAcceptBusinessTeamInviteCommand({
      db,
      caller: { uid: "new_teammate_uid", email: "teammate@oakridge.co.uk", email_verified: true },
      invitationId: sent.invitationId,
      token: rawToken,
    });
    expect(accepted.success).toBe(true);
    expect(accepted.businessId).toBe("biz_1");

    // Stub doc exists without role/name -> detected as incomplete stub profile
    const stubUser = db.store.users.new_teammate_uid;
    expect(isIncompleteBusinessTeamStubProfile(stubUser)).toBe(true);
    expect(stubUser.businessId).toBe("biz_1");
    expect(stubUser.businessTeamRole).toBe("member");

    // 3. Teammate completes Onboarding without admin claims -> succeeds & preserves business team binding
    const bootRes = await executeBootstrapProfileCommand(
      db,
      { uid: "new_teammate_uid", email: "teammate@oakridge.co.uk" },
      {
        role: "homeowner",
        name: "Sam Teammate",
        phone: "07700900123",
        postcode: "SW1A 1AA",
        city: "London",
      },
      "127.0.0.1"
    );
    expect(bootRes.success).toBe(true);

    const completedUser = db.store.users.new_teammate_uid;
    expect(isIncompleteBusinessTeamStubProfile(completedUser)).toBe(false);
    expect(completedUser.role).toBe("homeowner");
    expect(completedUser.name).toBe("Sam Teammate");
    expect(completedUser.businessId).toBe("biz_1");
    expect(completedUser.businessTeamRole).toBe("member");
    expect(completedUser.businessTeamPermissions).toEqual(["post_job", "view_quotes"]);

    // 4. Re-bootstrapping an already completed profile still fails closed with ConflictError
    await expect(
      executeBootstrapProfileCommand(
        db,
        { uid: "new_teammate_uid", email: "teammate@oakridge.co.uk" },
        {
          role: "tradesperson",
          name: "Attempted Overwrite",
          postcode: "SW1A 1AA",
        },
        "127.0.0.1"
      )
    ).rejects.toThrow(ConflictError);
  });

  it("verifies Onboarding.tsx, InviteAcceptPage.tsx, and App.tsx wire business_team invites cleanly without admin claims", () => {
    const onboardingSrc = fs.readFileSync(path.join(process.cwd(), "src/components/Onboarding.tsx"), "utf8");
    const invitePageSrc = fs.readFileSync(path.join(process.cwd(), "src/components/InviteAcceptPage.tsx"), "utf8");
    const appSrc = fs.readFileSync(path.join(process.cwd(), "src/App.tsx"), "utf8");

    expect(onboardingSrc).toContain("selectActiveOnboardingInvitation");
    expect(onboardingSrc).toContain("/api/business/team/invitations/");
    expect(onboardingSrc).toContain('invitationKind === "admin"');
    expect(invitePageSrc).toContain("isIncompleteBusinessTeamStubProfile");
    expect(invitePageSrc).toContain('kind === "admin"');
    expect(appSrc).toContain("isIncompleteBusinessTeamStubProfile(profile)");
  });
});
