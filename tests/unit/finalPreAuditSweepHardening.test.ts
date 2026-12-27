import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleXeroOAuthCallbackCommand } from "../../src/server/siteVisitSprint4";
import { sendMetaWhatsAppMessage } from "../../src/server/whatsappNotificationEngine";
import { dispatchTransactionalEmail } from "../../src/server/emailTransport";
import {
  backfillPublicJobCards,
  backfillPublicProperties,
  backfillPublicAds,
} from "../../src/server/projectionSync";

function createTransactionalMockDb(initialCollections: Record<string, Record<string, any>> = {}) {
  const store: Record<string, Record<string, any>> = {};
  for (const [col, docs] of Object.entries(initialCollections)) {
    store[col] = {};
    for (const [id, data] of Object.entries(docs)) {
      store[col][id] = structuredClone(data);
    }
  }

  let txChain = Promise.resolve();

  const makeDocRef = (col: string, id: string) => ({
    __col: col,
    __id: id,
    id,
    async get() {
      const data = store[col]?.[id];
      return {
        exists: data !== undefined,
        id,
        data: () => (data !== undefined ? structuredClone(data) : undefined),
      };
    },
    async set(data: any, opts?: { merge?: boolean }) {
      if (!store[col]) store[col] = {};
      if (opts?.merge && store[col][id]) {
        store[col][id] = { ...store[col][id], ...structuredClone(data) };
      } else {
        store[col][id] = structuredClone(data);
      }
    },
    async update(data: any) {
      if (!store[col]?.[id]) throw new Error(`Missing doc ${col}/${id}`);
      store[col][id] = { ...store[col][id], ...structuredClone(data) };
    },
  });

  return {
    store,
    collection(col: string) {
      return {
        doc(id: string) {
          return makeDocRef(col, id);
        },
        async add(data: any) {
          if (!store[col]) store[col] = {};
          const id = `auto_${Object.keys(store[col]).length + 1}`;
          store[col][id] = structuredClone(data);
          return makeDocRef(col, id);
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      // Serialize concurrent transactions to model Firestore optimistic locking
      const run = txChain.then(async () => {
        const pendingWrites: Array<() => void> = [];
        const tx = {
          async get(ref: any) {
            return ref.get();
          },
          set(ref: any, data: any, opts?: { merge?: boolean }) {
            pendingWrites.push(() => {
              if (!store[ref.__col]) store[ref.__col] = {};
              if (opts?.merge && store[ref.__col][ref.__id]) {
                store[ref.__col][ref.__id] = {
                  ...store[ref.__col][ref.__id],
                  ...structuredClone(data),
                };
              } else {
                store[ref.__col][ref.__id] = structuredClone(data);
              }
            });
          },
        };
        const result = await fn(tx);
        for (const apply of pendingWrites) apply();
        return result;
      });
      txChain = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    },
  };
}

describe("Final Pre-3rd-Party-Audit Sweep Hardening", () => {
  const prevXeroId = process.env.XERO_CLIENT_ID;
  const prevXeroSecret = process.env.XERO_CLIENT_SECRET;

  beforeEach(() => {
    process.env.XERO_CLIENT_ID = "test_xero_client_id";
    process.env.XERO_CLIENT_SECRET = "test_xero_client_secret";
  });

  afterEach(() => {
    if (prevXeroId === undefined) delete process.env.XERO_CLIENT_ID;
    else process.env.XERO_CLIENT_ID = prevXeroId;
    if (prevXeroSecret === undefined) delete process.env.XERO_CLIENT_SECRET;
    else process.env.XERO_CLIENT_SECRET = prevXeroSecret;
  });

  it("1. Xero OAuth callback atomically consumes state to block concurrent replay & passes AbortSignal", async () => {
    const state = "state_replay_guard_123";
    const db = createTransactionalMockDb({
      oauth_states: {
        [`xero_${state}`]: {
          provider: "xero",
          state,
          businessId: "biz_1",
          uid: "trader_1",
          callbackUrl: "https://anytrader.app/api/site-visit/integrations/xero/callback",
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        },
      },
    });

    const seenSignals: Array<AbortSignal | undefined> = [];
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      seenSignals.push(init?.signal ?? undefined);
      if (url.includes("/connect/token")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              access_token: "xero_tok_abc",
              refresh_token: "xero_ref_xyz",
              expires_in: 1800,
            }),
          json: async () => ({
            access_token: "xero_tok_abc",
            refresh_token: "xero_ref_xyz",
            expires_in: 1800,
          }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([{ tenantId: "tenant_1", tenantName: "Acme Plumbing Ltd" }]),
        json: async () => [{ tenantId: "tenant_1", tenantName: "Acme Plumbing Ltd" }],
      } as any;
    });

    const [first, second] = await Promise.allSettled([
      handleXeroOAuthCallbackCommand({ db, code: "auth_code_1", state, fetchImpl: mockFetch as any }),
      handleXeroOAuthCallbackCommand({ db, code: "auth_code_1", state, fetchImpl: mockFetch as any }),
    ]);

    const fulfilled = [first, second].filter((r) => r.status === "fulfilled");
    const rejected = [first, second].filter((r) => r.status === "rejected");

    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason?.message || "")).toMatch(
      /expired|invalid/i
    );
    expect(mockFetch).toHaveBeenCalledTimes(2); // token + connections only once!
    expect(seenSignals.length).toBe(2);
    expect(seenSignals.every((sig) => sig instanceof AbortSignal)).toBe(true);
    expect(db.store.oauth_states[`xero_${state}`].consumedAt).toBeTruthy();
  });

  it("2. Outbound WhatsApp and transactional email transports attach AbortSignal timeouts", async () => {
    const db = createTransactionalMockDb();

    let waSignal: AbortSignal | undefined;
    const waFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      waSignal = init?.signal ?? undefined;
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: "wamid.123" }] }),
      } as any;
    });

    const waResult = await sendMetaWhatsAppMessage(
      db,
      {
        recipientUid: "user_1",
        toE164: "+447700900123",
        senderLabel: "AnyTrader",
        contextSummary: "New quote ready",
        deepLinkPath: "/jobs/job_1",
        windowExpiresAtMs: Date.now() + 60_000,
      },
      {
        config: {
          accessToken: "meta_token_test",
          phoneNumberId: "1234567890",
          appSecret: "secret",
          verifyToken: "verify",
          businessPhoneDisplay: "+447700900000",
          businessPhoneDigits: "447700900000",
          graphVersion: "v21.0",
          utilityTemplateName: "anytrader_offline_alert",
          utilityTemplateLang: "en_GB",
          appBaseUrl: "https://anytrader.co.uk",
        },
        fetchImpl: waFetch as any,
      }
    );
    expect(waResult.sent).toBe(true);
    expect(waSignal instanceof AbortSignal).toBe(true);

    let emailSignal: AbortSignal | undefined;
    const emailFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      emailSignal = init?.signal ?? undefined;
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: "re_123" }),
        text: async () => JSON.stringify({ id: "re_123" }),
      } as any;
    });

    const emailResult = await dispatchTransactionalEmail({
      db,
      to: "homeowner@example.com",
      subject: "Invoice Ready",
      html: "<p>Hello</p>",
      env: { RESEND_API_KEY: ["re", "test", "key", "12345"].join("_") } as any,
      fetchFn: emailFetch as any,
    });
    expect(emailResult.delivered).toBe(true);
    expect(emailSignal instanceof AbortSignal).toBe(true);
  });

  it("3. Server security & reliability invariants hold across Stripe webhook, Site Visit redirects, Xero callback, AI budget, Supply Network admin tiers, and Cron dispatch", () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), "server.ts"), "utf8");
    const aiOpsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/aiAgentOperations.ts"),
      "utf8"
    );

    // 3a. Stripe webhook never silently ACKs with 200 "Ignored" when Stripe init fails
    const webhookIdx = serverSrc.indexOf("app.post('/api/webhook'");
    expect(webhookIdx).toBeGreaterThan(-1);
    const webhookSlice = serverSrc.slice(webhookIdx, webhookIdx + 1200);
    expect(webhookSlice.includes('res.status(503).send("Stripe payment processor unavailable")')).toBe(
      true
    );
    expect(webhookSlice.includes('res.status(200).send("Ignored")')).toBe(false);

    // 3b. Site Visit pay-link, send, public checkout, and Xero routes use getAuthoritativeAppUrl() (not req.headers.origin)
    for (const routeNeedle of [
      'app.post("/api/site-visit/invoices/:invoiceId/pay-link"',
      'app.post("/api/site-visit/invoices/:invoiceId/send"',
      'app.post("/api/public/site-visit-invoice/:invoiceId/checkout"',
      'app.get("/api/site-visit/integrations/xero/status"',
      'app.get("/api/site-visit/integrations/xero/auth-url"',
    ]) {
      const idx = serverSrc.indexOf(routeNeedle);
      expect(idx).toBeGreaterThan(-1);
      const slice = serverSrc.slice(idx, idx + 700);
      expect(slice.includes("getAuthoritativeAppUrl()")).toBe(true);
      expect(slice.includes("req.headers.origin")).toBe(false);
    }

    // 3c. Site Visit AI draft-lines enforces platform AI budget and daily fair-use limits
    const aiDraftIdx = serverSrc.indexOf('app.post("/api/site-visit/ai/draft-lines"');
    expect(aiDraftIdx).toBeGreaterThan(-1);
    const aiDraftSlice = serverSrc.slice(aiDraftIdx, aiDraftIdx + 1400);
    expect(aiDraftSlice.includes("assertAiBudgetAvailable")).toBe(true);
    expect(aiDraftSlice.includes("recordAiSpendIncrement")).toBe(true);

    // 3d. Xero OAuth callback escapes inline script JSON and uses authoritative targetOrigin (never '*')
    const xeroCbIdx = serverSrc.indexOf('"/api/site-visit/integrations/xero/callback"');
    expect(xeroCbIdx).toBeGreaterThan(-1);
    const xeroCbSlice = serverSrc.slice(xeroCbIdx, xeroCbIdx + 2800);
    expect(xeroCbSlice.includes("safeInlineJson")).toBe(true);
    expect(xeroCbSlice.includes("new URL(getAuthoritativeAppUrl()).origin")).toBe(true);
    expect(xeroCbSlice.includes("postMessage(") && !xeroCbSlice.includes(", '*')")).toBe(true);

    // 3e. Supply Network admin routes enforce requireAdmin + financial_operator tier on writes
    const bomGetIdx = serverSrc.indexOf('app.get("/api/admin/bom/settlement-config"');
    expect(bomGetIdx).toBeGreaterThan(-1);
    expect(serverSrc.slice(bomGetIdx, bomGetIdx + 120).includes("requireAdmin")).toBe(true);

    const bomPostMatch = serverSrc.match(/app\.post\(\s*"\/api\/admin\/bom\/settlement-config"[\s\S]{0,240}/);
    expect(Boolean(bomPostMatch)).toBe(true);
    expect(
      Boolean(bomPostMatch?.[0].includes("requireAdmin")) &&
        Boolean(bomPostMatch?.[0].includes('requireAdminTier("financial_operator"'))
    ).toBe(true);

    const merchGetIdx = serverSrc.indexOf('app.get("/api/admin/merchants"');
    expect(merchGetIdx).toBeGreaterThan(-1);
    expect(serverSrc.slice(merchGetIdx, merchGetIdx + 120).includes("requireAdmin")).toBe(true);

    const merchPostMatch = serverSrc.match(/app\.post\(\s*"\/api\/admin\/merchants"[\s\S]{0,240}/);
    expect(Boolean(merchPostMatch)).toBe(true);
    expect(
      Boolean(merchPostMatch?.[0].includes("requireAdmin")) &&
        Boolean(merchPostMatch?.[0].includes('requireAdminTier("financial_operator"'))
    ).toBe(true);

    const merchPatchMatch = serverSrc.match(
      /app\.patch\(\s*"\/api\/admin\/merchants\/:merchantId\/status"[\s\S]{0,260}/
    );
    expect(Boolean(merchPatchMatch)).toBe(true);
    expect(
      Boolean(merchPatchMatch?.[0].includes("requireAdmin")) &&
        Boolean(merchPatchMatch?.[0].includes('requireAdminTier("financial_operator"'))
    ).toBe(true);

    // 3f. Cron router directly handles bot-auto-training and refresh-quick-fill-pills with no shadowed route
    const cronRouterIdx = serverSrc.indexOf('app.post("/api/cron/:jobName"');
    expect(cronRouterIdx).toBeGreaterThan(-1);
    const cronRouterEnd = serverSrc.indexOf("buildCronDispatchResponse", cronRouterIdx);
    expect(cronRouterEnd).toBeGreaterThan(cronRouterIdx);
    const cronRouterSlice = serverSrc.slice(cronRouterIdx, cronRouterEnd);
    expect(cronRouterSlice.includes('case "bot-auto-training":')).toBe(true);
    expect(cronRouterSlice.includes('case "refresh-quick-fill-pills":')).toBe(true);
    expect(serverSrc.includes('app.post("/api/cron/bot-auto-training"')).toBe(false);
    expect(serverSrc.includes('app.post("/api/cron/refresh-quick-fill-pills"')).toBe(false);

    // 3g. Open-Meteo weather fetch keeps timer cleanup in finally after reading body
    const weatherIdx = aiOpsSrc.indexOf("api.open-meteo.com");
    expect(weatherIdx).toBeGreaterThan(-1);
    const weatherSlice = aiOpsSrc.slice(weatherIdx - 250, weatherIdx + 650);
    expect(weatherSlice.includes("finally")).toBe(true);
    expect(weatherSlice.includes("clearTimeout(timer)")).toBe(true);
  });

  it("4. Trusted client IP extraction on ad tracking & legal terms, plus sanitized 500 errors across hardened routes", () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), "server.ts"), "utf8");

    // 4a. Ad click/impression tracking must derive IP from Express trust-proxy req.ip (never raw x-forwarded-for)
    const adTrackIdx = serverSrc.indexOf('app.post("/api/ads/:id/track"');
    expect(adTrackIdx).toBeGreaterThan(-1);
    const adTrackSlice = serverSrc.slice(adTrackIdx, adTrackIdx + 1200);
    expect(adTrackSlice.includes("normalizeIpForRateLimiting(req.ip || req.socket.remoteAddress)")).toBe(true);
    expect(adTrackSlice.includes('req.headers["x-forwarded-for"]')).toBe(false);

    // 4b. Terms acceptance audit log must derive IP from Express trust-proxy req.ip (never raw x-forwarded-for)
    const termsIdx = serverSrc.indexOf('app.post("/api/account/accept-terms"');
    expect(termsIdx).toBeGreaterThan(-1);
    const termsSlice = serverSrc.slice(termsIdx, termsIdx + 1200);
    expect(termsSlice.includes("normalizeIpForRateLimiting(req.ip || req.socket.remoteAddress)")).toBe(true);
    expect(termsSlice.includes('req.headers["x-forwarded-for"]')).toBe(false);

    // 4c. All 8 hardened endpoints must not leak raw error.message / e.message in HTTP 500 JSON
    const sendHttpErrorRoutes = [
      'app.post("/api/create-setup-session"',
      'app.post("/api/check-job-limit"',
      'app.post("/api/check-quote-limit"',
      'app.get("/api/gemini/cache-stats"',
      'app.post("/api/gemini/cache-clear"',
      'app.post("/api/gemini/sync-categories"',
      'app.post("/api/admin/agents/audit-logs"',
    ];
    for (const needle of sendHttpErrorRoutes) {
      const idx = serverSrc.indexOf(needle);
      expect(idx).toBeGreaterThan(-1);
      const nextAppIdx = serverSrc.indexOf("\n  app.", idx + needle.length);
      const slice = serverSrc.slice(idx, nextAppIdx > idx ? nextAppIdx : idx + 2500);
      expect(slice.includes("sendHttpError(res,")).toBe(true);
      expect(slice.includes("res.status(500).json({ error: error.message")).toBe(false);
      expect(slice.includes("res.status(500).json({ error: e.message")).toBe(false);
    }

    const emailAlertIdx = serverSrc.indexOf('app.post("/api/admin/send-email-alert"');
    expect(emailAlertIdx).toBeGreaterThan(-1);
    const nextAfterEmail = serverSrc.indexOf("\n  app.", emailAlertIdx + 30);
    const emailAlertSlice = serverSrc.slice(emailAlertIdx, nextAfterEmail > emailAlertIdx ? nextAfterEmail : emailAlertIdx + 2500);
    expect(emailAlertSlice.includes('error: "Failed to dispatch email alert"')).toBe(true);
    expect(emailAlertSlice.includes("error.message")).toBe(false);
  });

  it("5. Projection backfill helpers paginate across >500 docs via __name__ cursor and fall back safely for minimal mocks", async () => {
    const createPaginatedDb = (collections: Record<string, Array<{ id: string; data: Record<string, any> }>>) => {
      const queryCalls: Array<{ col: string; limit: number; after?: string }> = [];
      const written: Record<string, Record<string, any>> = {};
      const deleted: Array<{ col: string; id: string }> = [];

      const db: any = {
        queryCalls,
        written,
        deleted,
        collection(col: string) {
          const rows = [...(collections[col] || [])].sort((a, b) => a.id.localeCompare(b.id));
          return {
            doc(id: string) {
              return { __col: col, __id: id };
            },
            orderBy(_field: string) {
              let cursor: string | undefined;
              const chain: any = {
                startAfter(val: string) {
                  cursor = val;
                  return chain;
                },
                limit(n: number) {
                  return {
                    async get() {
                      queryCalls.push({ col, limit: n, after: cursor });
                      const filtered = cursor ? rows.filter((r) => r.id > cursor!) : rows;
                      const page = filtered.slice(0, n).map((r) => ({
                        id: r.id,
                        data: () => ({ ...r.data }),
                      }));
                      return { docs: page, size: page.length };
                    },
                  };
                },
              };
              return chain;
            },
          };
        },
        batch() {
          const ops: Array<() => void> = [];
          return {
            set(ref: any, data: any) {
              ops.push(() => {
                if (!written[ref.__col]) written[ref.__col] = {};
                written[ref.__col][ref.__id] = data;
              });
            },
            delete(ref: any) {
              ops.push(() => {
                deleted.push({ col: ref.__col, id: ref.__id });
              });
            },
            async commit() {
              for (const fn of ops) fn();
            },
          };
        },
      };
      return db;
    };

    // 520 eligible jobs -> must require 2 cursor-paginated pages (500 + 20)
    const manyJobs = Array.from({ length: 520 }, (_, i) => ({
      id: `job_${String(i).padStart(4, "0")}`,
      data: {
        title: `Boiler service ${i}`,
        category: "Plumbing & Heating",
        status: "posted",
        postcode: "SW1A 1AA",
        city: "London",
        description: "Routine annual boiler service",
      },
    }));

    const dbJobs = createPaginatedDb({
      jobs: manyJobs,
      public_job_cards: [{ id: "job_stale_9999", data: {} }],
    });
    const jobRes = await backfillPublicJobCards(dbJobs);
    expect(jobRes.total).toBe(520);
    expect(jobRes.synced).toBe(520);
    expect(jobRes.retracted).toBe(1);
    expect(dbJobs.queryCalls.filter((c: any) => c.col === "jobs").length).toBe(2);
    expect(dbJobs.queryCalls.find((c: any) => c.col === "jobs" && c.after === "job_0499")).toBeTruthy();

    // Verify properties and ads backfills also traverse paginated queries cleanly
    const dbProps = createPaginatedDb({
      properties: [
        {
          id: "prop_1",
          data: { name: "Oak House", isPublicPassport: true, publicConsent: true, status: "active", postcode: "EC1A 1BB" },
        },
      ],
      public_properties: [],
    });
    const propRes = await backfillPublicProperties(dbProps);
    expect(propRes.synced).toBe(1);
    expect(dbProps.queryCalls.some((c: any) => c.col === "properties" && c.limit === 500)).toBe(true);

    const futureIso = new Date(Date.now() + 86_400_000).toISOString();
    const dbAds = createPaginatedDb({
      advertisements: [
        {
          id: "ad_1",
          data: {
            title: "Local Boiler Specialists",
            approvalStatus: "approved",
            isActive: true,
            status: "active",
            paymentStatus: "paid",
            isTraderAd: true,
            paidAmountGbp: 49,
            endDate: futureIso,
          },
        },
      ],
      public_ads: [],
    });
    const adRes = await backfillPublicAds(dbAds);
    expect(adRes.synced).toBe(1);
    expect(dbAds.queryCalls.some((c: any) => c.col === "advertisements" && c.limit === 500)).toBe(true);

    // Minimal mock without orderBy/limit must still work via safe fallback
    const minimalDb: any = {
      collection(col: string) {
        return {
          doc(id: string) {
            return { __col: col, __id: id };
          },
          async get() {
            return { docs: [] };
          },
        };
      },
      batch() {
        return { set() {}, delete() {}, async commit() {} };
      },
    };
    const fallbackRes = await backfillPublicJobCards(minimalDb);
    expect(fallbackRes).toEqual({ total: 0, synced: 0, retracted: 0, batchesCommitted: 0 });
  });

  it("6. Dead unreferenced scratch mutation scripts have been removed from the workspace", () => {
    const removedScripts = [
      "src/script2.cjs",
      "src/script2.js",
      "src/script3.cjs",
      "src/script4.cjs",
      "src/script5.cjs",
      "workspace/replace.cjs",
      "workspace/src/script.js",
    ];
    for (const relPath of removedScripts) {
      expect(fs.existsSync(path.resolve(process.cwd(), relPath))).toBe(false);
    }
  });
});
