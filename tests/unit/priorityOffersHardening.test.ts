import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import {
  computeExclusiveUntilIso,
  hasExclusiveLeadAccess,
} from "../../src/lib/unifiedJobMatching.ts";
import { executeCreateJobCommand } from "../../src/server/createJobCommand.ts";
import { executeQuoteCommand } from "../../src/server/quoteCommands.ts";
import { ForbiddenError } from "../../src/server/httpErrors.ts";
import { CanonicalIdentity } from "../../src/server/identity.ts";

function createInMemoryFirestore(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, JSON.parse(JSON.stringify(v)));
  }

  let autoCounter = 0;

  const buildCollection = (basePath: string): any => {
    const col: any = {
      doc: (docId?: string) => {
        const id = docId || `auto_${++autoCounter}`;
        const fullPath = `${basePath}/${id}`;
        const ref: any = {
          id,
          path: fullPath,
          get: async () => ({
            exists: store.has(fullPath),
            id,
            ref,
            data: () => (store.has(fullPath) ? JSON.parse(JSON.stringify(store.get(fullPath))) : undefined),
          }),
          set: async (data: any, opts?: { merge?: boolean }) => {
            if (opts?.merge && store.has(fullPath)) {
              store.set(fullPath, { ...store.get(fullPath), ...JSON.parse(JSON.stringify(data)) });
            } else {
              store.set(fullPath, JSON.parse(JSON.stringify(data)));
            }
          },
          update: async (data: any) => {
            if (!store.has(fullPath)) {
              throw new Error(`Missing document at ${fullPath}`);
            }
            store.set(fullPath, { ...store.get(fullPath), ...JSON.parse(JSON.stringify(data)) });
          },
          delete: async () => {
            store.delete(fullPath);
          },
          collection: (sub: string) => buildCollection(`${fullPath}/${sub}`),
        };
        return ref;
      },
      where: (field: string, op: string, value: any) => {
        const filters = [{ field, op, value }];
        const buildQuery = (currentFilters: Array<{ field: string; op: string; value: any }>): any => ({
          where: (f2: string, o2: string, v2: any) =>
            buildQuery([...currentFilters, { field: f2, op: o2, value: v2 }]),
          limit: () => buildQuery(currentFilters),
          get: async () => {
            const prefix = `${basePath}/`;
            const docs = Array.from(store.entries())
              .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
              .filter(([, data]) =>
                currentFilters.every((flt) => {
                  if (flt.op === "==") return data[flt.field] === flt.value;
                  if (flt.op === "in") return Array.isArray(flt.value) && flt.value.includes(data[flt.field]);
                  return true;
                })
              )
              .map(([k, data]) => {
                const id = k.slice(prefix.length);
                return {
                  id,
                  ref: buildCollection(basePath).doc(id),
                  data: () => JSON.parse(JSON.stringify(data)),
                };
              });
            return { empty: docs.length === 0, size: docs.length, docs };
          },
        });
        return buildQuery(filters);
      },
      limit: () => col,
      get: async () => {
        const prefix = `${basePath}/`;
        const docs = Array.from(store.entries())
          .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
          .map(([k, data]) => {
            const id = k.slice(prefix.length);
            return {
              id,
              ref: buildCollection(basePath).doc(id),
              data: () => JSON.parse(JSON.stringify(data)),
            };
          });
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
    return col;
  };

  const mockDb: any = {
    collection: (name: string) => buildCollection(name),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (target: any) => target.get(),
        set: (ref: any, data: any, opts?: { merge?: boolean }) => {
          if (opts?.merge && store.has(ref.path)) {
            store.set(ref.path, { ...store.get(ref.path), ...JSON.parse(JSON.stringify(data)) });
          } else {
            store.set(ref.path, JSON.parse(JSON.stringify(data)));
          }
        },
        update: (ref: any, data: any) => {
          if (!store.has(ref.path)) {
            throw new Error(`Missing document at ${ref.path}`);
          }
          store.set(ref.path, { ...store.get(ref.path), ...JSON.parse(JSON.stringify(data)) });
        },
        delete: (ref: any) => {
          store.delete(ref.path);
        },
      };
      return await fn(tx);
    },
  };

  return { mockDb, store };
}

describe("Phase A3: Priority Offers (Exclusive Leads Add-on) Hardening", () => {
  const homeownerIdentity: CanonicalIdentity = {
    uid: "homeowner_a3_1",
    accountType: "consumer",
    capabilities: ["homeowner"],
    verification: { status: "verified", credentials: [] },
    subscription: { tierId: "PAYG", status: "active", isFoundingMember: false },
  };

  const traderIdentity: CanonicalIdentity = {
    uid: "trader_a3_1",
    accountType: "service_provider",
    capabilities: ["tradesperson"],
    verification: { status: "verified", credentials: [] },
    subscription: { tierId: "pro", status: "active", isFoundingMember: false },
  };

  const validBroadcastJob = {
    title: "Install new kitchen sink mixer tap",
    description: "Replace existing mixer tap in ground-floor kitchen and check isolation valves.",
    category: "Plumbing",
    postcode: "SW1A 1AA",
    urgency: "standard" as const,
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Canonical Exclusive Window Computation (computeExclusiveUntilIso)", () => {
    it("computes exclusiveUntil using configured earlyAccessMinutes when paywall and addon are enabled", () => {
      const nowMs = Date.parse("2026-11-30T10:00:00.000Z");
      const iso = computeExclusiveUntilIso(
        {
          paywallEnabled: true,
          paidAddons: { exclusiveLeads: { enabled: true, earlyAccessMinutes: 45 } },
        },
        nowMs
      );
      expect(iso).toBe("2026-11-30T10:45:00.000Z");
    });

    it("defaults to 30 minutes and clamps extreme earlyAccessMinutes to [5, 120]", () => {
      const nowMs = Date.parse("2026-11-30T10:00:00.000Z");
      expect(computeExclusiveUntilIso({ paywallEnabled: true }, nowMs)).toBe("2026-11-30T10:30:00.000Z");
      expect(
        computeExclusiveUntilIso(
          { paywallEnabled: true, paidAddons: { exclusiveLeads: { enabled: true, earlyAccessMinutes: 1 } } },
          nowMs
        )
      ).toBe("2026-11-30T10:05:00.000Z");
      expect(
        computeExclusiveUntilIso(
          { paywallEnabled: true, paidAddons: { exclusiveLeads: { enabled: true, earlyAccessMinutes: 999 } } },
          nowMs
        )
      ).toBe("2026-11-30T12:00:00.000Z");
    });

    it("returns null when global config is missing, paywall is disabled, or exclusiveLeads addon is disabled", () => {
      const nowMs = Date.parse("2026-11-30T10:00:00.000Z");
      expect(computeExclusiveUntilIso(null, nowMs)).toBeNull();
      expect(computeExclusiveUntilIso(undefined, nowMs)).toBeNull();
      expect(computeExclusiveUntilIso({ paywallEnabled: false }, nowMs)).toBeNull();
      expect(
        computeExclusiveUntilIso(
          { paywallEnabled: true, paidAddons: { exclusiveLeads: { enabled: false, earlyAccessMinutes: 30 } } },
          nowMs
        )
      ).toBeNull();
    });
  });

  describe("2. Unified Exclusive Entitlement Check (hasExclusiveLeadAccess)", () => {
    const nowMs = Date.parse("2026-11-30T10:00:00.000Z");

    it("grants access ONLY to traders with active paid hasExclusiveAddon and non-paused state", () => {
      expect(
        hasExclusiveLeadAccess(
          {
            hasExclusiveAddon: true,
            isExclusiveActive: true,
            exclusiveSubscriptionStatus: "active",
            exclusiveSubscriptionPeriodEnd: "2026-12-30T10:00:00.000Z",
          },
          nowMs
        )
      ).toBe(true);

      // Legacy subscriber without explicit isExclusiveActive field defaults to active
      expect(hasExclusiveLeadAccess({ hasExclusiveAddon: true }, nowMs)).toBe(true);
    });

    it("rejects Pro/Gold/Enterprise traders who have NOT purchased the Exclusive Leads add-on", () => {
      expect(
        hasExclusiveLeadAccess(
          {
            subscriptionTier: "gold_pro",
            tier: "enterprise",
            priorityOffersEnabled: true,
            hasExclusiveAddon: false,
          },
          nowMs
        )
      ).toBe(false);
    });

    it("rejects paused, canceled, unpaid, or expired Priority Offers subscribers", () => {
      expect(
        hasExclusiveLeadAccess({ hasExclusiveAddon: true, isExclusiveActive: false }, nowMs)
      ).toBe(false);
      expect(
        hasExclusiveLeadAccess(
          { hasExclusiveAddon: true, isExclusiveActive: true, exclusiveSubscriptionStatus: "canceled" },
          nowMs
        )
      ).toBe(false);
      expect(
        hasExclusiveLeadAccess(
          { hasExclusiveAddon: true, isExclusiveActive: true, exclusiveSubscriptionStatus: "unpaid" },
          nowMs
        )
      ).toBe(false);
      expect(
        hasExclusiveLeadAccess(
          {
            hasExclusiveAddon: true,
            isExclusiveActive: true,
            exclusiveSubscriptionStatus: "active",
            exclusiveSubscriptionPeriodEnd: "2026-11-29T10:00:00.000Z",
          },
          nowMs
        )
      ).toBe(false);
    });
  });

  describe("3. Authoritative exclusiveUntil Stamping in executeCreateJobCommand", () => {
    it("stamps exclusiveUntil on new standard broadcast jobs and public_job_cards when enabled", async () => {
      const { mockDb, store } = createInMemoryFirestore({
        "platform_config/global": {
          paywallEnabled: true,
          paidAddons: {
            exclusiveLeads: { enabled: true, price: 29, earlyAccessMinutes: 30 },
          },
        },
      });

      const res = await executeCreateJobCommand({
        db: mockDb,
        identity: homeownerIdentity,
        rawPayload: validBroadcastJob,
        idempotencyKey: "a3_std_broadcast_key_1",
        quota: {
          enabled: true,
          limit: 5,
          periodKey: "2026-11",
          periodStart: "2026-11-01T00:00:00.000Z",
          isUnlimited: false,
          tierId: "consumer_standard",
        },
      });

      expect(res.job.exclusiveUntil).toBeTruthy();
      const deltaMs = Date.parse(res.job.exclusiveUntil) - Date.parse(res.job.createdAt);
      expect(deltaMs).toBeGreaterThanOrEqual(29 * 60_000);
      expect(deltaMs).toBeLessThanOrEqual(31 * 60_000);

      const publicCard = store.get(`public_job_cards/${res.jobId}`);
      expect(publicCard).toBeDefined();
      expect(publicCard.exclusiveUntil).toBe(res.job.exclusiveUntil);
    });

    it("does NOT stamp exclusiveUntil on emergency jobs or direct 1-to-1 invites", async () => {
      const { mockDb } = createInMemoryFirestore({
        "platform_config/global": {
          paywallEnabled: true,
          paidAddons: {
            exclusiveLeads: { enabled: true, price: 29, earlyAccessMinutes: 30 },
          },
        },
        "users/trader_direct_1": {
          role: "tradesperson",
          capabilities: ["tradesperson"],
          acceptingNewWork: true,
        },
      });

      const emergencyRes = await executeCreateJobCommand({
        db: mockDb,
        identity: homeownerIdentity,
        rawPayload: {
          ...validBroadcastJob,
          urgency: "emergency",
        },
        idempotencyKey: "a3_emergency_job_key_1",
        quota: {
          enabled: true,
          limit: 5,
          periodKey: "2026-11",
          periodStart: "2026-11-01T00:00:00.000Z",
          isUnlimited: false,
          tierId: "consumer_standard",
        },
      });
      expect(emergencyRes.job.exclusiveUntil).toBeNull();

      const directRes = await executeCreateJobCommand({
        db: mockDb,
        identity: homeownerIdentity,
        rawPayload: {
          ...validBroadcastJob,
          isDirectQuote: true,
          targetTradespersonId: "trader_direct_1",
        },
        idempotencyKey: "a3_direct_job_key_1",
        quota: {
          enabled: true,
          limit: 5,
          periodKey: "2026-11",
          periodStart: "2026-11-01T00:00:00.000Z",
          isUnlimited: false,
          tierId: "consumer_standard",
        },
      });
      expect(directRes.job.exclusiveUntil).toBeNull();
    });
  });

  describe("4. Server-Authoritative Exclusive Window Enforcement in executeQuoteCommand", () => {
    const futureWindowIso = new Date(Date.now() + 20 * 60_000).toISOString();

    const baseJobDoc = {
      title: "Fix radiator leak",
      description: "Leaking valve",
      category: "Plumbing",
      postcode: "SW1A 1AA",
      status: "open",
      homeownerId: "homeowner_a3_1",
      quoteCount: 0,
      exclusiveUntil: futureWindowIso,
    };

    const baseConfigDoc = {
      paywallEnabled: true,
      paidAddons: {
        exclusiveLeads: { enabled: true, price: 29, earlyAccessMinutes: 30 },
      },
    };

    it("blocks a Pro trader WITHOUT Priority Offers add-on during the exclusive window", async () => {
      const { mockDb } = createInMemoryFirestore({
        "platform_config/global": baseConfigDoc,
        "jobs/job_ex_1": baseJobDoc,
        "users/trader_a3_1": {
          role: "tradesperson",
          capabilities: ["tradesperson"],
          isVerified: true,
          verificationStatus: "verified",
          subscriptionTier: "pro",
          hasExclusiveAddon: false,
        },
      });

      await expect(
        executeQuoteCommand({
          db: mockDb,
          identity: traderIdentity,
          command: {
            type: "CreateQuote",
            payload: { jobId: "job_ex_1", amount: 180, message: "Can do today" },
          },
          idempotencyKey: "a3_quote_block_non_addon_1",
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it("blocks a PAUSED (isExclusiveActive: false) Priority Offers subscriber during the exclusive window", async () => {
      const { mockDb } = createInMemoryFirestore({
        "platform_config/global": baseConfigDoc,
        "jobs/job_ex_2": baseJobDoc,
        "users/trader_a3_1": {
          role: "tradesperson",
          capabilities: ["tradesperson"],
          isVerified: true,
          verificationStatus: "verified",
          hasExclusiveAddon: true,
          isExclusiveActive: false,
          exclusiveSubscriptionStatus: "active",
        },
      });

      await expect(
        executeQuoteCommand({
          db: mockDb,
          identity: traderIdentity,
          command: {
            type: "CreateQuote",
            payload: { jobId: "job_ex_2", amount: 180, message: "Trying while paused" },
          },
          idempotencyKey: "a3_quote_block_paused_1",
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it("allows an active Priority Offers subscriber during the exclusive window and increments daily slot usage", async () => {
      const { mockDb, store } = createInMemoryFirestore({
        "platform_config/global": baseConfigDoc,
        "jobs/job_ex_3": baseJobDoc,
        "users/trader_a3_1": {
          role: "tradesperson",
          capabilities: ["tradesperson"],
          isVerified: true,
          verificationStatus: "verified",
          hasExclusiveAddon: true,
          isExclusiveActive: true,
          exclusiveSubscriptionStatus: "active",
          exclusiveSlotsUsedToday: 0,
        },
      });

      const res = await executeQuoteCommand({
        db: mockDb,
        identity: traderIdentity,
        command: {
          type: "CreateQuote",
          payload: { jobId: "job_ex_3", amount: 180, message: "Priority quote" },
        },
        idempotencyKey: "a3_quote_allow_active_1",
      });

      expect(res.success).toBe(true);
      const updatedTrader = store.get("users/trader_a3_1");
      expect(updatedTrader?.exclusiveSlotsUsedToday).toBe(1);
    });
  });

  describe("5. Static UI & Server Regression Guards", () => {
    it("removes misleading £19 Enterprise price claim in TradesDashboard and legacy Fast Pass copy in server.ts", () => {
      const dashboardSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/TradesDashboard.tsx"),
        "utf8"
      );
      const serverSrc = fs.readFileSync(path.resolve(process.cwd(), "server.ts"), "utf8");

      expect(dashboardSrc).not.toContain('return 19;');
      expect(dashboardSrc).toContain("paidAddons?.exclusiveLeads?.enabled !== false");
      expect(dashboardSrc).toContain("public_profiles");

      expect(serverSrc).not.toContain("Fast Pass members");
      expect(serverSrc).toContain("hasExclusiveLeadAccess(userData)");
      expect(serverSrc).toContain("getUTCFullYear()");
    });
  });
});
