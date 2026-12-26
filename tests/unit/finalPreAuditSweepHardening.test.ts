import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleXeroOAuthCallbackCommand } from "../../src/server/siteVisitSprint4";
import { sendMetaWhatsAppMessage } from "../../src/server/whatsappNotificationEngine";
import { dispatchTransactionalEmail } from "../../src/server/emailTransport";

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
      env: { RESEND_API_KEY: "re_live_test_key_12345" } as any,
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
});
