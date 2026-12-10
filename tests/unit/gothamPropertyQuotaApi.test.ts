import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import http from "http";
import type { AddressInfo } from "net";
import admin from "firebase-admin";
import { registerPropertyQuotaRoutes } from "../../src/server/propertyQuotaRoutes.ts";

/**
 * In-memory Firestore engine with real Optimistic Concurrency Control (OCC):
 * - Every document and collection tracks a monotonic version number.
 * - Transactions record every read document/collection version and buffer writes.
 * - On commit, if any read version changed concurrently, the transaction aborts
 *   and retries up to 15 times (matching Firestore OCC serialization semantics).
 */
class OccMemoryFirestore {
  private collections = new Map<string, Map<string, { data: Record<string, any>; version: number }>>();
  private collectionVersions = new Map<string, number>();
  private globalVersion = 0;
  private autoIdSeq = 0;
  public yieldBeforeCommitMs = 0;

  reset() {
    this.collections.clear();
    this.collectionVersions.clear();
    this.globalVersion = 0;
    this.autoIdSeq = 0;
    this.yieldBeforeCommitMs = 0;
  }

  private getColMap(name: string) {
    let col = this.collections.get(name);
    if (!col) {
      col = new Map();
      this.collections.set(name, col);
    }
    return col;
  }

  private getColVersion(name: string) {
    return this.collectionVersions.get(name) || 0;
  }

  private bumpColVersion(name: string) {
    this.globalVersion += 1;
    this.collectionVersions.set(name, this.globalVersion);
    return this.globalVersion;
  }

  seed(colName: string, docId: string, data: Record<string, any>) {
    const col = this.getColMap(colName);
    const ver = this.bumpColVersion(colName);
    col.set(docId, { data: structuredClone(data), version: ver });
  }

  getDocData(colName: string, docId: string): Record<string, any> | undefined {
    const entry = this.collections.get(colName)?.get(docId);
    return entry ? structuredClone(entry.data) : undefined;
  }

  listDocs(colName: string): Array<{ id: string; data: Record<string, any> }> {
    const col = this.collections.get(colName);
    if (!col) return [];
    return Array.from(col.entries()).map(([id, entry]) => ({
      id,
      data: structuredClone(entry.data),
    }));
  }

  private applyPatch(base: Record<string, any>, patch: Record<string, any>, merge: boolean): Record<string, any> {
    const target = merge ? structuredClone(base) : {};
    const deleteSentinel = admin.firestore.FieldValue.delete();
    const serverTsSentinel = admin.firestore.FieldValue.serverTimestamp();
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === "object" && (v === deleteSentinel || (typeof (v as any).isEqual === "function" && (v as any).isEqual(deleteSentinel)))) {
        delete target[k];
      } else if (v && typeof v === "object" && (v === serverTsSentinel || (typeof (v as any).isEqual === "function" && (v as any).isEqual(serverTsSentinel)))) {
        target[k] = new Date().toISOString();
      } else {
        target[k] = structuredClone(v);
      }
    }
    return target;
  }

  collection(colName: string) {
    const self = this;
    const makeDocRef = (id?: string) => {
      const docId = id || `auto_${++self.autoIdSeq}`;
      return {
        __kind: "docRef" as const,
        colName,
        id: docId,
        async get() {
          const entry = self.collections.get(colName)?.get(docId);
          return {
            id: docId,
            ref: makeDocRef(docId),
            exists: Boolean(entry),
            data: () => (entry ? structuredClone(entry.data) : undefined),
          };
        },
      };
    };

    const makeQuery = (filters: Array<{ field: string; op: string; value: any }> = [], limitCount?: number) => ({
      __kind: "query" as const,
      colName,
      filters,
      limitCount,
      where(field: string, op: string, value: any) {
        return makeQuery([...filters, { field, op, value }], limitCount);
      },
      limit(n: number) {
        return makeQuery(filters, n);
      },
      async get() {
        const col = self.collections.get(colName);
        const matched: Array<{ id: string; ref: any; exists: true; data: () => Record<string, any> }> = [];
        if (col) {
          for (const [docId, entry] of col.entries()) {
            const ok = filters.every((f) => f.op === "==" && entry.data[f.field] === f.value);
            if (ok) {
              matched.push({
                id: docId,
                ref: makeDocRef(docId),
                exists: true,
                data: () => structuredClone(entry.data),
              });
              if (limitCount !== undefined && matched.length >= limitCount) break;
            }
          }
        }
        return {
          empty: matched.length === 0,
          size: matched.length,
          docs: matched,
        };
      },
    });

    return {
      doc: (id?: string) => makeDocRef(id),
      where: (field: string, op: string, value: any) => makeQuery([{ field, op, value }]),
      limit: (n: number) => makeQuery([], n),
    };
  }

  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const maxAttempts = 20;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const readDocVersions = new Map<string, number>();
      const readColVersions = new Map<string, number>();
      const pendingWrites: Array<
        | { op: "create"; colName: string; id: string; data: Record<string, any> }
        | { op: "set"; colName: string; id: string; data: Record<string, any>; merge: boolean }
        | { op: "update"; colName: string; id: string; data: Record<string, any> }
        | { op: "delete"; colName: string; id: string }
      > = [];

      const tx = {
        get: async (target: any) => {
          if (target.__kind === "docRef") {
            const key = `${target.colName}/${target.id}`;
            const entry = this.collections.get(target.colName)?.get(target.id);
            if (!readDocVersions.has(key)) {
              readDocVersions.set(key, entry ? entry.version : 0);
            }
            return {
              id: target.id,
              ref: target,
              exists: Boolean(entry),
              data: () => (entry ? structuredClone(entry.data) : undefined),
            };
          }
          if (target.__kind === "query") {
            if (!readColVersions.has(target.colName)) {
              readColVersions.set(target.colName, this.getColVersion(target.colName));
            }
            return target.get();
          }
          throw new Error("Unsupported tx.get target");
        },
        create: (ref: any, data: Record<string, any>) => {
          pendingWrites.push({ op: "create", colName: ref.colName, id: ref.id, data });
        },
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          pendingWrites.push({ op: "set", colName: ref.colName, id: ref.id, data, merge: Boolean(opts?.merge) });
        },
        update: (ref: any, data: Record<string, any>) => {
          pendingWrites.push({ op: "update", colName: ref.colName, id: ref.id, data });
        },
        delete: (ref: any) => {
          pendingWrites.push({ op: "delete", colName: ref.colName, id: ref.id });
        },
      };

      const result = await fn(tx);

      // Force async interleaving before commit so concurrent promises actually collide under OCC
      if (this.yieldBeforeCommitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.yieldBeforeCommitMs));
      } else {
        await Promise.resolve();
      }

      // Verify OCC read set versions before applying buffered writes atomically
      let conflict = false;
      for (const [key, expectedVer] of readDocVersions.entries()) {
        const [colName, docId] = key.split("/");
        const currentVer = this.collections.get(colName)?.get(docId)?.version || 0;
        if (currentVer !== expectedVer) {
          conflict = true;
          break;
        }
      }
      if (!conflict) {
        for (const [colName, expectedVer] of readColVersions.entries()) {
          if (this.getColVersion(colName) !== expectedVer) {
            conflict = true;
            break;
          }
        }
      }
      if (!conflict) {
        for (const w of pendingWrites) {
          if (w.op === "create" && this.collections.get(w.colName)?.has(w.id)) {
            conflict = true;
            break;
          }
        }
      }

      if (conflict) {
        if (attempt === maxAttempts) {
          throw new Error("ABORTED: Transaction conflict exceeded max retries");
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(5, attempt)));
        continue;
      }

      // Commit atomically (synchronous in Node single-threaded event loop)
      for (const w of pendingWrites) {
        const col = this.getColMap(w.colName);
        const existing = col.get(w.id);
        const nextVer = this.bumpColVersion(w.colName);
        if (w.op === "create") {
          col.set(w.id, { data: this.applyPatch({}, w.data, false), version: nextVer });
        } else if (w.op === "set") {
          col.set(w.id, {
            data: this.applyPatch(existing?.data || {}, w.data, w.merge),
            version: nextVer,
          });
        } else if (w.op === "update") {
          col.set(w.id, {
            data: this.applyPatch(existing?.data || {}, w.data, true),
            version: nextVer,
          });
        } else if (w.op === "delete") {
          col.delete(w.id);
        }
      }
      return result;
    }
    throw new Error("Unreachable");
  }
}

interface TestUser {
  uid: string;
  email?: string;
  email_verified?: boolean;
  admin?: boolean;
}

const VALID_PROPERTY_PAYLOAD = {
  name: "14 Oak Lane",
  propertyType: "Terraced House",
  address: {
    line1: "14 Oak Lane",
    city: "London",
    postcode: "sw1a 1aa",
    country: "UK",
  },
  epcRating: "B",
  unitCount: 1,
};

describe("Gotham Property Quota & Transfer API-Level Verification", () => {
  const db = new OccMemoryFirestore();
  let server: http.Server;
  let baseUrl = "";
  let stripeSubMap = new Map<string, any>();
  let stripeRetrieveCalls = 0;
  let stripeAvailable = true;
  let stripeShouldThrow = false;
  let authUsers = new Map<string, TestUser>();

  beforeAll(async () => {
    const app = express();
    app.use(express.json());

    const requireAuth: express.RequestHandler = (req, res, next) => {
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const user = token ? authUsers.get(token) : undefined;
      if (!user) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      (req as any).user = user;
      next();
    };

    const noopLimiter: express.RequestHandler = (_req, _res, next) => next();

    registerPropertyQuotaRoutes(app, {
      getDb: () => db,
      requireAuth,
      paymentLimiter: noopLimiter,
      getStripe: () => {
        if (!stripeAvailable) throw new Error("Stripe not configured");
        return {
          subscriptions: {
            retrieve: async (subId: string) => {
              stripeRetrieveCalls += 1;
              if (stripeShouldThrow) throw new Error("Stripe API transient error");
              const sub = stripeSubMap.get(subId);
              if (!sub) throw new Error(`No such subscription: ${subId}`);
              return sub;
            },
          },
        } as any;
      },
      checkIsAdmin: async (user: any) => Boolean(user?.admin === true),
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  beforeEach(() => {
    db.reset();
    stripeSubMap.clear();
    stripeRetrieveCalls = 0;
    stripeAvailable = true;
    stripeShouldThrow = false;
    authUsers.clear();
  });

  async function api(
    method: string,
    path: string,
    opts: { token?: string; body?: any; headers?: Record<string, string> } = {}
  ) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    };
    if (opts.token) {
      headers.Authorization = `Bearer ${opts.token}`;
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json };
  }

  function registerUser(token: string, user: TestUser, profile?: Record<string, any>) {
    authUsers.set(token, user);
    if (profile) {
      db.seed("users", user.uid, profile);
    }
  }

  describe("1. Ordinary homeowner unaffected", () => {
    it("allows a non-Gotham homeowner (even without a user profile doc) to create and delete properties with zero Stripe calls", async () => {
      registerUser("tok_home", { uid: "home_1", email: "home@example.com", email_verified: true });

      const c1 = await api("POST", "/api/properties", { token: "tok_home", body: VALID_PROPERTY_PAYLOAD });
      const c2 = await api("POST", "/api/properties", {
        token: "tok_home",
        body: { ...VALID_PROPERTY_PAYLOAD, name: "15 Oak Lane" },
      });

      expect(c1.status).toBe(201);
      expect(c2.status).toBe(201);
      expect(stripeRetrieveCalls).toBe(0);
      expect(db.getDocData("gotham_property_usage", "home_1")).toBeUndefined();

      const del = await api("DELETE", `/api/properties/${c1.body.id}`, { token: "tok_home" });
      expect(del.status).toBe(200);
      expect(db.getDocData("gotham_property_usage", "home_1")).toBeUndefined();
      expect(db.listDocs("properties")).toHaveLength(1);
    });
  });

  describe("2. Active & trialing Gotham quota boundaries", () => {
    it("allows active Gotham user to create strictly up to gothamDoorsCount and blocks the next door", async () => {
      registerUser("tok_gotham", { uid: "gotham_1", email: "g1@example.com", email_verified: true }, {
        subscriptionType: "gotham_saas",
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_gotham_1",
        gothamSubscriptionStatus: "active",
        gothamDoorsCount: 2,
      });
      stripeSubMap.set("sub_gotham_1", {
        id: "sub_gotham_1",
        status: "active",
        cancel_at_period_end: false,
        current_period_end: Math.floor(Date.now() / 1000) + 86400 * 30,
      });

      const p1 = await api("POST", "/api/properties", { token: "tok_gotham", body: { ...VALID_PROPERTY_PAYLOAD, name: "Door 1" } });
      expect(p1.status).toBe(201);
      expect(db.getDocData("gotham_property_usage", "gotham_1")?.propertyCount).toBe(1);

      const p2 = await api("POST", "/api/properties", { token: "tok_gotham", body: { ...VALID_PROPERTY_PAYLOAD, name: "Door 2" } });
      expect(p2.status).toBe(201);
      expect(db.getDocData("gotham_property_usage", "gotham_1")?.propertyCount).toBe(2);

      const p3 = await api("POST", "/api/properties", { token: "tok_gotham", body: { ...VALID_PROPERTY_PAYLOAD, name: "Door 3" } });
      expect(p3.status).toBe(403);
      expect(String(p3.body.error || "")).toMatch(/purchased property limit/i);
      expect(db.getDocData("gotham_property_usage", "gotham_1")?.propertyCount).toBe(2);
      expect(db.listDocs("properties")).toHaveLength(2);
    });

    it("supports trialing Gotham subscriptions up to allowance and fails closed on invalid door allowances", async () => {
      registerUser("tok_trial", { uid: "gotham_trial" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_trial_1",
        gothamDoorsCount: 1,
      });
      stripeSubMap.set("sub_trial_1", {
        id: "sub_trial_1",
        status: "trialing",
        cancel_at_period_end: false,
        current_period_end: Math.floor(Date.now() / 1000) + 86400 * 7,
      });

      expect((await api("POST", "/api/properties", { token: "tok_trial", body: VALID_PROPERTY_PAYLOAD })).status).toBe(201);
      expect((await api("POST", "/api/properties", { token: "tok_trial", body: { ...VALID_PROPERTY_PAYLOAD, name: "Door 2" } })).status).toBe(403);

      // Zero allowance must fail closed
      registerUser("tok_zero", { uid: "gotham_zero" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_zero",
        gothamDoorsCount: 0,
      });
      stripeSubMap.set("sub_zero", { id: "sub_zero", status: "active" });
      const resZero = await api("POST", "/api/properties", { token: "tok_zero", body: VALID_PROPERTY_PAYLOAD });
      expect(resZero.status).toBe(403);
      expect(String(resZero.body.error || "")).toMatch(/allowance is invalid/i);
    });
  });

  describe("3. Inactive, expired, cancel-at-period-end & Stripe failure semantics", () => {
    it("denies inactive/canceled/past_due/unpaid subscriptions and missing subscription IDs", async () => {
      for (const badStatus of ["canceled", "past_due", "unpaid", "incomplete_expired"]) {
        const uid = `gotham_${badStatus}`;
        registerUser(`tok_${badStatus}`, { uid }, {
          subscriptionType: "gotham_saas",
          isGothamSubscriber: true,
          gothamSubscriptionId: `sub_${badStatus}`,
          gothamDoorsCount: 10,
        });
        stripeSubMap.set(`sub_${badStatus}`, { id: `sub_${badStatus}`, status: badStatus });

        const res = await api("POST", "/api/properties", { token: `tok_${badStatus}`, body: VALID_PROPERTY_PAYLOAD });
        expect(res.status, `Expected 403 for ${badStatus}`).toBe(403);
      }

      // Missing subscription ID
      registerUser("tok_nosub", { uid: "gotham_nosub" }, {
        isGothamSubscriber: true,
        gothamDoorsCount: 10,
      });
      expect((await api("POST", "/api/properties", { token: "tok_nosub", body: VALID_PROPERTY_PAYLOAD })).status).toBe(403);
    });

    it("retains entitlement through paid-through period on cancel_at_period_end and denies once expired", async () => {
      registerUser("tok_cap", { uid: "gotham_cap" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_cap",
        gothamDoorsCount: 5,
      });

      // Future paid-through timestamp -> ALLOWED
      stripeSubMap.set("sub_cap", {
        id: "sub_cap",
        status: "active",
        cancel_at_period_end: true,
        current_period_end: Math.floor(Date.now() / 1000) + 3600,
      });
      const allowedRes = await api("POST", "/api/properties", { token: "tok_cap", body: VALID_PROPERTY_PAYLOAD });
      expect(allowedRes.status).toBe(201);

      // Past paid-through timestamp -> DENIED even if status briefly still says active
      stripeSubMap.set("sub_cap", {
        id: "sub_cap",
        status: "active",
        cancel_at_period_end: true,
        current_period_end: Math.floor(Date.now() / 1000) - 60,
      });
      const expiredRes = await api("POST", "/api/properties", {
        token: "tok_cap",
        body: { ...VALID_PROPERTY_PAYLOAD, name: "After Period End" },
      });
      expect(expiredRes.status).toBe(403);
    });

    it("fails closed with 503 when Stripe is unavailable, fails lookup, or mock sub is disabled", async () => {
      registerUser("tok_err", { uid: "gotham_err" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_live_err",
        gothamDoorsCount: 5,
      });

      stripeAvailable = false;
      expect((await api("POST", "/api/properties", { token: "tok_err", body: VALID_PROPERTY_PAYLOAD })).status).toBe(503);

      stripeAvailable = true;
      stripeShouldThrow = true;
      expect((await api("POST", "/api/properties", { token: "tok_err", body: VALID_PROPERTY_PAYLOAD })).status).toBe(503);
      stripeShouldThrow = false;

      // Mock subscription ID denied when ALLOW_MOCK_PAYMENTS !== "true"
      const prevMock = process.env.ALLOW_MOCK_PAYMENTS;
      process.env.ALLOW_MOCK_PAYMENTS = "false";
      try {
        registerUser("tok_mock", { uid: "gotham_mock" }, {
          isGothamSubscriber: true,
          gothamSubscriptionId: "mock_sub_123",
          gothamSubscriptionStatus: "active",
          gothamDoorsCount: 5,
        });
        expect((await api("POST", "/api/properties", { token: "tok_mock", body: VALID_PROPERTY_PAYLOAD })).status).toBe(503);
      } finally {
        if (prevMock === undefined) delete process.env.ALLOW_MOCK_PAYMENTS;
        else process.env.ALLOW_MOCK_PAYMENTS = prevMock;
      }
    });
  });

  describe("4. Forged fields, ownership protection & authorization", () => {
    it("rejects forged server-managed and unsupported fields on create and enforces auth", async () => {
      // Unauthenticated
      expect((await api("POST", "/api/properties", { body: VALID_PROPERTY_PAYLOAD })).status).toBe(401);

      registerUser("tok_user", { uid: "user_1" });
      const forgedCases = [
        { ownerId: "victim_uid" },
        { userId: "victim_uid" },
        { homeownerId: "victim_uid" },
        { landlordId: "victim_uid" },
        { gothamDoorsCount: 99999 },
        { gothamSubscriptionStatus: "active" },
        { propertyCount: 0 },
        { verifiedByAdmin: true },
        { isPublicPassport: true },
        { publicConsent: true },
        { managerId: "attacker" },
        { transferStatus: "pending" },
        { transferCode: "TRF-AAAAAA" },
      ];

      for (const extra of forgedCases) {
        const res = await api("POST", "/api/properties", {
          token: "tok_user",
          body: { ...VALID_PROPERTY_PAYLOAD, ...extra },
        });
        expect(res.status, `Expected 400 for forged field ${Object.keys(extra).join(",")}`).toBe(400);
      }

      // Client-sent status is forced to "active" and ownerId is derived strictly from auth
      const clean = await api("POST", "/api/properties", {
        token: "tok_user",
        body: { ...VALID_PROPERTY_PAYLOAD, status: "archived" },
      });
      expect(clean.status).toBe(201);
      const saved = db.getDocData("properties", clean.body.id)!;
      expect(saved.status).toBe("active");
      expect(saved.ownerId).toBe("user_1");
      expect(saved.isPublicPassport).toBe(false);
    });

    it("blocks non-owner deletion and allows admin deletion while decrementing the owner's Gotham counter", async () => {
      registerUser("tok_owner", { uid: "owner_g" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_owner_g",
        gothamDoorsCount: 5,
      });
      registerUser("tok_attacker", { uid: "attacker_1" });
      registerUser("tok_admin", { uid: "admin_1", admin: true });
      stripeSubMap.set("sub_owner_g", { id: "sub_owner_g", status: "active" });

      const created = await api("POST", "/api/properties", { token: "tok_owner", body: VALID_PROPERTY_PAYLOAD });
      expect(created.status).toBe(201);
      expect(db.getDocData("gotham_property_usage", "owner_g")?.propertyCount).toBe(1);

      // Non-owner cannot delete
      const attackerDel = await api("DELETE", `/api/properties/${created.body.id}`, { token: "tok_attacker" });
      expect(attackerDel.status).toBe(403);
      expect(db.getDocData("gotham_property_usage", "owner_g")?.propertyCount).toBe(1);

      // Admin can delete and owner's counter decrements cleanly
      const adminDel = await api("DELETE", `/api/properties/${created.body.id}`, { token: "tok_admin" });
      expect(adminDel.status).toBe(200);
      expect(db.getDocData("gotham_property_usage", "owner_g")?.propertyCount).toBe(0);
    });
  });

  describe("5. Idempotency replay & payload conflict defense", () => {
    it("replays identical Idempotency-Key without double-counting and rejects conflicting payload with 409", async () => {
      registerUser("tok_idem", { uid: "gotham_idem" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_idem",
        gothamDoorsCount: 2,
      });
      stripeSubMap.set("sub_idem", { id: "sub_idem", status: "active" });

      // Invalid key format rejected
      const badKey = await api("POST", "/api/properties", {
        token: "tok_idem",
        body: VALID_PROPERTY_PAYLOAD,
        headers: { "Idempotency-Key": "short" },
      });
      expect(badKey.status).toBe(400);

      const idemKey = "prop_create_key_123456";
      const first = await api("POST", "/api/properties", {
        token: "tok_idem",
        body: VALID_PROPERTY_PAYLOAD,
        headers: { "Idempotency-Key": idemKey },
      });
      expect(first.status).toBe(201);
      expect(first.body.duplicate).toBe(false);

      const replay = await api("POST", "/api/properties", {
        token: "tok_idem",
        body: VALID_PROPERTY_PAYLOAD,
        headers: { "Idempotency-Key": idemKey },
      });
      expect(replay.status).toBe(200);
      expect(replay.body.duplicate).toBe(true);
      expect(replay.body.id).toBe(first.body.id);
      expect(db.getDocData("gotham_property_usage", "gotham_idem")?.propertyCount).toBe(1);
      expect(db.listDocs("properties")).toHaveLength(1);

      // Same Idempotency-Key with mutated payload -> 409 Conflict
      const conflict = await api("POST", "/api/properties", {
        token: "tok_idem",
        body: { ...VALID_PROPERTY_PAYLOAD, name: "Different Property Name" },
        headers: { "Idempotency-Key": idemKey },
      });
      expect(conflict.status).toBe(409);
      expect(db.getDocData("gotham_property_usage", "gotham_idem")?.propertyCount).toBe(1);
    });

    it("serializes concurrent identical POST /api/properties with the same Idempotency-Key into one creation", async () => {
      db.yieldBeforeCommitMs = 5;
      registerUser("tok_cidem", { uid: "gotham_cidem" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_cidem",
        gothamDoorsCount: 5,
      });
      stripeSubMap.set("sub_cidem", { id: "sub_cidem", status: "active" });

      const key = "concurrent_idem_key_0001";
      const responses = await Promise.all([
        api("POST", "/api/properties", { token: "tok_cidem", body: VALID_PROPERTY_PAYLOAD, headers: { "Idempotency-Key": key } }),
        api("POST", "/api/properties", { token: "tok_cidem", body: VALID_PROPERTY_PAYLOAD, headers: { "Idempotency-Key": key } }),
        api("POST", "/api/properties", { token: "tok_cidem", body: VALID_PROPERTY_PAYLOAD, headers: { "Idempotency-Key": key } }),
      ]);

      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
      expect(responses.filter((r) => r.status === 200 && r.body.duplicate === true)).toHaveLength(2);
      const uniqueIds = new Set(responses.map((r) => r.body.id));
      expect(uniqueIds.size).toBe(1);
      expect(db.listDocs("properties")).toHaveLength(1);
      expect(db.getDocData("gotham_property_usage", "gotham_cidem")?.propertyCount).toBe(1);
    });
  });

  describe("6. Legacy backfill, deletion decrement & underflow reconciliation guard", () => {
    it("deduplicates legacy ownerId/userId/landlordId properties on first create backfill and enforces limit", async () => {
      registerUser("tok_leg", { uid: "gotham_legacy" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_legacy",
        gothamDoorsCount: 3,
      });
      stripeSubMap.set("sub_legacy", { id: "sub_legacy", status: "active" });

      // Two legacy properties before usage doc exists (prop_a has BOTH ownerId and userId -> must count once!)
      db.seed("properties", "prop_a", { name: "Legacy A", ownerId: "gotham_legacy", userId: "gotham_legacy" });
      db.seed("properties", "prop_b", { name: "Legacy B", landlordId: "gotham_legacy" });

      // Create #3 -> backfills 2 -> increments to 3
      const p3 = await api("POST", "/api/properties", { token: "tok_leg", body: { ...VALID_PROPERTY_PAYLOAD, name: "New #3" } });
      expect(p3.status).toBe(201);
      expect(db.getDocData("gotham_property_usage", "gotham_legacy")?.propertyCount).toBe(3);

      // Create #4 -> blocked at 3/3
      const p4 = await api("POST", "/api/properties", { token: "tok_leg", body: { ...VALID_PROPERTY_PAYLOAD, name: "Blocked #4" } });
      expect(p4.status).toBe(403);

      // Delete prop_a -> decrements 3 -> 2 -> now Create #4 succeeds!
      expect((await api("DELETE", "/api/properties/prop_a", { token: "tok_leg" })).status).toBe(200);
      expect(db.getDocData("gotham_property_usage", "gotham_legacy")?.propertyCount).toBe(2);

      const p4Retry = await api("POST", "/api/properties", { token: "tok_leg", body: { ...VALID_PROPERTY_PAYLOAD, name: "Allowed After Delete" } });
      expect(p4Retry.status).toBe(201);
      expect(db.getDocData("gotham_property_usage", "gotham_legacy")?.propertyCount).toBe(3);
    });

    it("backfills excluding the deleted property when legacy user deletes first, and rejects underflow on corrupted zero usage", async () => {
      registerUser("tok_legdel", { uid: "gotham_legdel" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_legdel",
        gothamDoorsCount: 5,
      });
      db.seed("properties", "leg_1", { name: "Legacy 1", ownerId: "gotham_legdel" });
      db.seed("properties", "leg_2", { name: "Legacy 2", landlordId: "gotham_legdel" });

      const del = await api("DELETE", "/api/properties/leg_1", { token: "tok_legdel" });
      expect(del.status).toBe(200);
      expect(db.getDocData("gotham_property_usage", "gotham_legdel")?.propertyCount).toBe(1);

      // Corrupted counter at 0 when deleting leg_2 -> fail closed requiring reconciliation
      db.seed("gotham_property_usage", "gotham_legdel", { userId: "gotham_legdel", propertyCount: 0 });
      const underflowDel = await api("DELETE", "/api/properties/leg_2", { token: "tok_legdel" });
      expect(underflowDel.status).toBe(403);
      expect(String(underflowDel.body.error || "")).toMatch(/reconciliation/i);
      expect(db.getDocData("properties", "leg_2")).toBeDefined();
    });
  });

  describe("7. Transfer initiation, buyer verification & cross-owner Gotham counter reconciliation", () => {
    it("atomically decrements Gotham seller and increments Gotham buyer on claim, and blocks over-quota buyer", async () => {
      registerUser("tok_seller", { uid: "seller_g", email: "seller@example.com", email_verified: true }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_seller",
        gothamDoorsCount: 2,
      });
      registerUser("tok_buyer", { uid: "buyer_g", email: "buyer@example.com", email_verified: true }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_buyer",
        gothamDoorsCount: 2,
      });
      stripeSubMap.set("sub_seller", { id: "sub_seller", status: "active" });
      stripeSubMap.set("sub_buyer", { id: "sub_buyer", status: "active" });

      // Seller fills 2/2, Buyer fills 2/2
      const s1 = await api("POST", "/api/properties", { token: "tok_seller", body: { ...VALID_PROPERTY_PAYLOAD, name: "S1" } });
      await api("POST", "/api/properties", { token: "tok_seller", body: { ...VALID_PROPERTY_PAYLOAD, name: "S2" } });
      const b1 = await api("POST", "/api/properties", { token: "tok_buyer", body: { ...VALID_PROPERTY_PAYLOAD, name: "B1" } });
      await api("POST", "/api/properties", { token: "tok_buyer", body: { ...VALID_PROPERTY_PAYLOAD, name: "B2" } });

      // Initiate transfer restricted to buyer@example.com
      const init = await api("POST", `/api/properties/${s1.body.id}/transfer`, {
        token: "tok_seller",
        body: { buyerName: "Buyer Ltd", buyerEmail: "buyer@example.com", validityDays: 14 },
      });
      expect(init.status).toBe(201);
      const code = init.body.code;

      // Buyer is at 2/2 -> claim MUST fail with 403 and leave both counters untouched
      const blockedClaim = await api("POST", "/api/properties/claim-transfer", {
        token: "tok_buyer",
        body: { code },
      });
      expect(blockedClaim.status).toBe(403);
      expect(db.getDocData("gotham_property_usage", "seller_g")?.propertyCount).toBe(2);
      expect(db.getDocData("gotham_property_usage", "buyer_g")?.propertyCount).toBe(2);
      expect(db.getDocData("properties", s1.body.id)?.ownerId).toBe("seller_g");

      // Unverified email buyer is also blocked
      registerUser("tok_unverified", { uid: "buyer_unv", email: "buyer@example.com", email_verified: false });
      const unvClaim = await api("POST", "/api/properties/claim-transfer", {
        token: "tok_unverified",
        body: { code },
      });
      expect(unvClaim.status).toBe(403);

      // Buyer frees 1 slot (2 -> 1), now claim succeeds -> seller 2->1, buyer 1->2
      expect((await api("DELETE", `/api/properties/${b1.body.id}`, { token: "tok_buyer" })).status).toBe(200);
      expect(db.getDocData("gotham_property_usage", "buyer_g")?.propertyCount).toBe(1);

      const claim = await api("POST", "/api/properties/claim-transfer", {
        token: "tok_buyer",
        body: { code },
      });
      expect(claim.status).toBe(200);
      expect(claim.body.duplicate).toBe(false);
      expect(db.getDocData("gotham_property_usage", "seller_g")?.propertyCount).toBe(1);
      expect(db.getDocData("gotham_property_usage", "buyer_g")?.propertyCount).toBe(2);
      expect(db.getDocData("properties", s1.body.id)?.ownerId).toBe("buyer_g");

      // Seller now has 1 free slot; buyer is back at limit 2/2
      expect((await api("POST", "/api/properties", { token: "tok_seller", body: { ...VALID_PROPERTY_PAYLOAD, name: "S3" } })).status).toBe(201);
      expect((await api("POST", "/api/properties", { token: "tok_buyer", body: { ...VALID_PROPERTY_PAYLOAD, name: "B3" } })).status).toBe(403);
    });

    it("handles mixed Gotham <-> ordinary homeowner transfers cleanly without creating spurious usage docs", async () => {
      registerUser("tok_g", { uid: "g_user", email: "g@example.com", email_verified: true }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_g_mix",
        gothamDoorsCount: 2,
      });
      registerUser("tok_h", { uid: "h_user", email: "h@example.com", email_verified: true });
      stripeSubMap.set("sub_g_mix", { id: "sub_g_mix", status: "active" });

      const gProp = await api("POST", "/api/properties", { token: "tok_g", body: { ...VALID_PROPERTY_PAYLOAD, name: "G to H" } });
      const init1 = await api("POST", `/api/properties/${gProp.body.id}/transfer`, {
        token: "tok_g",
        body: { validityDays: 14 },
      });
      const claim1 = await api("POST", "/api/properties/claim-transfer", {
        token: "tok_h",
        body: { code: init1.body.code },
      });
      expect(claim1.status).toBe(200);
      expect(db.getDocData("gotham_property_usage", "g_user")?.propertyCount).toBe(0);
      expect(db.getDocData("gotham_property_usage", "h_user")).toBeUndefined();

      // Transfer back from ordinary homeowner to Gotham user -> g_user increments 0 -> 1
      const init2 = await api("POST", `/api/properties/${gProp.body.id}/transfer`, {
        token: "tok_h",
        body: { validityDays: 14 },
      });
      const claim2 = await api("POST", "/api/properties/claim-transfer", {
        token: "tok_g",
        body: { code: init2.body.code },
      });
      expect(claim2.status).toBe(200);
      expect(db.getDocData("gotham_property_usage", "g_user")?.propertyCount).toBe(1);
      expect(db.getDocData("gotham_property_usage", "h_user")).toBeUndefined();
    });
  });

  describe("8. Concurrent quota-boundary & transfer/delete races (real OCC serialization)", () => {
    it("strictly allows only 1 of 5 simultaneous creates when 1 slot remains at the quota boundary", async () => {
      db.yieldBeforeCommitMs = 6;
      registerUser("tok_race", { uid: "gotham_race" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_race",
        gothamDoorsCount: 2,
      });
      stripeSubMap.set("sub_race", { id: "sub_race", status: "active" });

      // Consume 1 of 2 doors first
      expect((await api("POST", "/api/properties", { token: "tok_race", body: { ...VALID_PROPERTY_PAYLOAD, name: "Seed 1" } })).status).toBe(201);

      // Fire 5 simultaneous creates competing for the single remaining slot
      const results = await Promise.all(
        [1, 2, 3, 4, 5].map((n) =>
          api("POST", "/api/properties", {
            token: "tok_race",
            body: { ...VALID_PROPERTY_PAYLOAD, name: `Race Door ${n}` },
          })
        )
      );

      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 403)).toHaveLength(4);
      expect(db.listDocs("properties")).toHaveLength(2);
      expect(db.getDocData("gotham_property_usage", "gotham_race")?.propertyCount).toBe(2);
    });

    it("keeps usage count exact with zero drift under concurrent create + delete at the quota boundary", async () => {
      db.yieldBeforeCommitMs = 6;
      registerUser("tok_cd", { uid: "gotham_cd" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_cd",
        gothamDoorsCount: 2,
      });
      stripeSubMap.set("sub_cd", { id: "sub_cd", status: "active" });

      const p1 = await api("POST", "/api/properties", { token: "tok_cd", body: { ...VALID_PROPERTY_PAYLOAD, name: "CD 1" } });
      await api("POST", "/api/properties", { token: "tok_cd", body: { ...VALID_PROPERTY_PAYLOAD, name: "CD 2" } });

      // Fire concurrent delete of p1 + create of CD 3 at 2/2 boundary
      const [delRes, createRes] = await Promise.all([
        api("DELETE", `/api/properties/${p1.body.id}`, { token: "tok_cd" }),
        api("POST", "/api/properties", { token: "tok_cd", body: { ...VALID_PROPERTY_PAYLOAD, name: "CD 3" } }),
      ]);

      expect(delRes.status).toBe(200);
      expect([201, 403]).toContain(createRes.status);
      const actualOwned = db.listDocs("properties").filter((p) => p.data.ownerId === "gotham_cd").length;
      expect(db.getDocData("gotham_property_usage", "gotham_cd")?.propertyCount).toBe(actualOwned);
    });

    it("prevents double-decrement when seller DELETE races with buyer claim-transfer on the same property", async () => {
      db.yieldBeforeCommitMs = 6;
      registerUser("tok_s_race", { uid: "seller_race", email: "sr@example.com", email_verified: true }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_s_race",
        gothamDoorsCount: 3,
      });
      registerUser("tok_b_race", { uid: "buyer_race", email: "br@example.com", email_verified: true }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_b_race",
        gothamDoorsCount: 3,
      });
      stripeSubMap.set("sub_s_race", { id: "sub_s_race", status: "active" });
      stripeSubMap.set("sub_b_race", { id: "sub_b_race", status: "active" });

      const p1 = await api("POST", "/api/properties", { token: "tok_s_race", body: { ...VALID_PROPERTY_PAYLOAD, name: "Race Prop 1" } });
      await api("POST", "/api/properties", { token: "tok_s_race", body: { ...VALID_PROPERTY_PAYLOAD, name: "Race Prop 2" } });
      const init = await api("POST", `/api/properties/${p1.body.id}/transfer`, {
        token: "tok_s_race",
        body: { validityDays: 14 },
      });
      expect(init.status).toBe(201);

      // Race seller delete vs buyer claim-transfer
      const [delRes, claimRes] = await Promise.all([
        api("DELETE", `/api/properties/${p1.body.id}`, { token: "tok_s_race" }),
        api("POST", "/api/properties/claim-transfer", { token: "tok_b_race", body: { code: init.body.code } }),
      ]);

      // Exactly one succeeds: either delete wins (200) & claim gets 404, OR claim wins (200) & delete gets 403
      const deleteWon = delRes.status === 200 && claimRes.status === 404;
      const claimWon = claimRes.status === 200 && delRes.status === 403;
      expect(deleteWon || claimWon).toBe(true);

      // Seller MUST be decremented strictly ONCE (2 -> 1), never twice (2 -> 0)!
      const sellerActual = db.listDocs("properties").filter((p) => p.data.ownerId === "seller_race").length;
      const buyerActual = db.listDocs("properties").filter((p) => p.data.ownerId === "buyer_race").length;
      expect(sellerActual).toBe(1);
      expect(db.getDocData("gotham_property_usage", "seller_race")?.propertyCount).toBe(1);
      expect(db.getDocData("gotham_property_usage", "buyer_race")?.propertyCount ?? 0).toBe(buyerActual);
    });

    it("serializes concurrent duplicate buyer claim-transfer into idempotent replay and blocks competing dual-buyer claims", async () => {
      db.yieldBeforeCommitMs = 6;
      registerUser("tok_s2", { uid: "seller_2" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_s2",
        gothamDoorsCount: 5,
      });
      registerUser("tok_b1", { uid: "buyer_1" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_b1",
        gothamDoorsCount: 5,
      });
      registerUser("tok_b2", { uid: "buyer_2" }, {
        isGothamSubscriber: true,
        gothamSubscriptionId: "sub_b2",
        gothamDoorsCount: 5,
      });
      stripeSubMap.set("sub_s2", { id: "sub_s2", status: "active" });
      stripeSubMap.set("sub_b1", { id: "sub_b1", status: "active" });
      stripeSubMap.set("sub_b2", { id: "sub_b2", status: "active" });

      // Case A: Same buyer submits 2 simultaneous claims with the same code
      const propA = await api("POST", "/api/properties", { token: "tok_s2", body: { ...VALID_PROPERTY_PAYLOAD, name: "Same Buyer Race" } });
      const initA = await api("POST", `/api/properties/${propA.body.id}/transfer`, { token: "tok_s2", body: { validityDays: 14 } });

      const [cA1, cA2] = await Promise.all([
        api("POST", "/api/properties/claim-transfer", { token: "tok_b1", body: { code: initA.body.code } }),
        api("POST", "/api/properties/claim-transfer", { token: "tok_b1", body: { code: initA.body.code } }),
      ]);
      expect(cA1.status).toBe(200);
      expect(cA2.status).toBe(200);
      expect([cA1.body.duplicate, cA2.body.duplicate].sort()).toEqual([false, true]);
      expect(db.getDocData("gotham_property_usage", "seller_2")?.propertyCount).toBe(0);
      expect(db.getDocData("gotham_property_usage", "buyer_1")?.propertyCount).toBe(1);

      // Case B: Two different buyers race for the same open transfer code
      const propB = await api("POST", "/api/properties", { token: "tok_s2", body: { ...VALID_PROPERTY_PAYLOAD, name: "Two Buyers Race" } });
      const initB = await api("POST", `/api/properties/${propB.body.id}/transfer`, { token: "tok_s2", body: { validityDays: 14 } });

      const [r1, r2] = await Promise.all([
        api("POST", "/api/properties/claim-transfer", { token: "tok_b1", body: { code: initB.body.code } }),
        api("POST", "/api/properties/claim-transfer", { token: "tok_b2", body: { code: initB.body.code } }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([200, 404]);
      expect(db.getDocData("gotham_property_usage", "seller_2")?.propertyCount).toBe(0);

      const b1Actual = db.listDocs("properties").filter((p) => p.data.ownerId === "buyer_1").length;
      const b2Actual = db.listDocs("properties").filter((p) => p.data.ownerId === "buyer_2").length;
      expect(b1Actual + b2Actual).toBe(2);
      expect(db.getDocData("gotham_property_usage", "buyer_1")?.propertyCount).toBe(b1Actual);
      expect(db.getDocData("gotham_property_usage", "buyer_2")?.propertyCount ?? 0).toBe(b2Actual);
    });
  });
});
