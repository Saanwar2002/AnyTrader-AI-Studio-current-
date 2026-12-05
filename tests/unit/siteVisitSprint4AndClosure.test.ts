import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";
import {
  fulfillSiteVisitInvoicePaymentCommand,
  runSiteVisitOverdueRemindersCron,
  recordSiteVisitOverageUsage,
  reconcileSiteVisitTierDiscount,
} from "../../src/server/siteVisitSprint3";
import {
  encryptIntegrationSecret,
  decryptIntegrationSecret,
  draftSiteVisitLinesWithAiCommand,
  createXeroAuthUrlCommand,
  handleXeroOAuthCallbackCommand,
  syncSiteVisitInvoiceToXeroCommand,
  exportSiteVisitAccountingCsvCommand,
  getSiteVisitAdminAnalyticsCommand,
} from "../../src/server/siteVisitSprint4";
import {
  enqueueOfflineSiteVisitMedia,
  listOfflineSiteVisitMedia,
  flushOfflineSiteVisitMediaQueue,
} from "../../src/lib/siteVisitOfflineQueue";

function createMockDb(initialDocs: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [path, data] of Object.entries(initialDocs)) {
    store.set(path, JSON.parse(JSON.stringify(data)));
  }

  function makeDocRef(path: string): any {
    return {
      path,
      id: path.split("/").pop(),
      async get() {
        const val = store.get(path);
        return {
          id: path.split("/").pop(),
          exists: val !== undefined,
          data: () => (val ? JSON.parse(JSON.stringify(val)) : undefined),
        };
      },
      async set(payload: Record<string, any>, opts?: { merge?: boolean }) {
        if (opts?.merge && store.has(path)) {
          store.set(path, { ...store.get(path)!, ...JSON.parse(JSON.stringify(payload)) });
        } else {
          store.set(path, JSON.parse(JSON.stringify(payload)));
        }
      },
      collection(subName: string) {
        return makeCollectionRef(`${path}/${subName}`);
      },
    };
  }

  function makeQuery(prefix: string, filters: Array<{ field: string; op: string; val: any }> = []): any {
    return {
      where(field: string, op: string, val: any) {
        return makeQuery(prefix, [...filters, { field, op, val }]);
      },
      async get() {
        const docs: any[] = [];
        for (const [key, data] of store.entries()) {
          if (!key.startsWith(`${prefix}/`)) continue;
          const rest = key.slice(prefix.length + 1);
          if (rest.includes("/")) continue;
          const matches = filters.every((f) => {
            if (f.op === "==") return data[f.field] === f.val;
            return true;
          });
          if (matches) {
            docs.push({
              id: rest,
              exists: true,
              data: () => JSON.parse(JSON.stringify(data)),
            });
          }
        }
        return { docs, size: docs.length, empty: docs.length === 0 };
      },
    };
  }

  function makeCollectionRef(prefix: string): any {
    return {
      doc(id: string) {
        return makeDocRef(`${prefix}/${id}`);
      },
      where(field: string, op: string, val: any) {
        return makeQuery(prefix, [{ field, op, val }]);
      },
      async get() {
        return makeQuery(prefix).get();
      },
    };
  }

  return {
    store,
    collection(name: string) {
      return makeCollectionRef(name);
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, payload: Record<string, any>, opts?: { merge?: boolean }) {
          if (opts?.merge && store.has(ref.path)) {
            store.set(ref.path, { ...store.get(ref.path)!, ...JSON.parse(JSON.stringify(payload)) });
          } else {
            store.set(ref.path, JSON.parse(JSON.stringify(payload)));
          }
        },
      };
      return fn(tx);
    },
  };
}

function hashKey(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 24);
}

const BIZ_UID = "biz_s4_01";
const ACCOUNTANT_UID = "acct_s4_01";
const ENGINEER_UID = "eng_s4_01";

function baseOwner(overrides: Record<string, any> = {}) {
  return {
    uid: BIZ_UID,
    role: "business",
    businessLayer: "trades",
    name: "Apex Heating Ltd",
    businessName: "Apex Heating Ltd",
    vatRegistered: true,
    vatNumber: "GB123456789",
    vatVerified: true,
    hmrcVatStatus: "verified",
    stripeCustomerId: "cus_test_apex",
    siteVisitPlan: "pro",
    siteVisitStatus: "active",
    siteVisitSubscriptionId: "sub_sv_pro_01",
    siteVisitOverageEnabled: true,
    siteVisitAppliedDiscountPct: 0,
    siteVisitSeatLimit: 3,
    siteVisitInvoiceLimit: 100,
    ...overrides,
  };
}

describe("Site Visit Pro — Sprint 4 & Blueprint Closure Verification", () => {
  describe("1. Automatic Customer Receipt Email & Automated Overdue Reminders Cron", () => {
    it("enqueues an automatic branded customer payment receipt email on Stripe webhook fulfillment", async () => {
      const db = createMockDb({
        [`users/${BIZ_UID}`]: baseOwner(),
        "invoices/sv_rec_1": {
          id: "sv_rec_1",
          invoiceNumber: "INV-0010",
          source: "site_visit",
          businessId: BIZ_UID,
          traderId: BIZ_UID,
          tradespersonBusinessName: "Apex Heating Ltd",
          clientName: "Claire Taylor",
          clientEmail: "claire@example.com",
          totalAmount: 240,
          amount: 240,
          amountPaid: 0,
          status: "unpaid",
          paid: false,
        },
      });

      const res = await fulfillSiteVisitInvoicePaymentCommand({
        db,
        invoiceId: "sv_rec_1",
        sessionId: "cs_receipt_001",
        amountPaidPence: 24000,
      });

      expect(res.idempotentReplay).toBe(false);
      const receipt = db.store.get("email_queue/sv_receipt_cs_receipt_001");
      expect(receipt).toBeDefined();
      expect(receipt?.type).toBe("site_visit_payment_receipt");
      expect(receipt?.to).toBe("claire@example.com");
      expect(receipt?.amountPaid).toBe(240);
      expect(receipt?.remainingBalance).toBe(0);
    });

    it("sends automated overdue reminders via email + GDPR-opted-in WhatsApp and skips paid/cooling-down/maxed invoices", async () => {
      const phoneE164 = "+447700900555";
      const nowMs = Date.parse("2026-12-20T10:00:00.000Z");
      const db = createMockDb({
        [`whatsapp_consents/${BIZ_UID}_${hashKey(phoneE164)}`]: {
          businessId: BIZ_UID,
          phoneE164,
          status: "opted_in",
        },
        "invoices/inv_overdue": {
          id: "inv_overdue",
          invoiceNumber: "INV-0021",
          source: "site_visit",
          businessId: BIZ_UID,
          clientName: "Dan Overdue",
          clientEmail: "dan@example.com",
          clientPhone: phoneE164,
          status: "unpaid",
          approvalStatus: "approved",
          paid: false,
          dueDate: "2026-12-01",
          totalAmount: 180,
          amountPaid: 0,
          reminderCount: 0,
          shareToken: "tok_overdue_12345678901234567890",
        },
        "invoices/inv_cooldown": {
          id: "inv_cooldown",
          invoiceNumber: "INV-0022",
          source: "site_visit",
          businessId: BIZ_UID,
          clientEmail: "cool@example.com",
          status: "unpaid",
          approvalStatus: "approved",
          paid: false,
          dueDate: "2026-12-01",
          totalAmount: 100,
          reminderCount: 1,
          lastSentAt: "2026-12-18T10:00:00.000Z", // 2 days ago (< 7d cooldown)
        },
        "invoices/inv_paid": {
          id: "inv_paid",
          source: "site_visit",
          businessId: BIZ_UID,
          status: "paid",
          paid: true,
          dueDate: "2026-12-01",
          totalAmount: 300,
        },
      });

      const outcome = await runSiteVisitOverdueRemindersCron({
        db,
        originUrl: "https://anytrader.app",
        nowMs,
      });

      expect(outcome.executedCount).toBe(1);
      expect(outcome.skippedCount).toBe(2);
      expect(outcome.remindedInvoiceIds).toEqual(["inv_overdue"]);
      expect(db.store.get("invoices/inv_overdue")?.reminderCount).toBe(1);
      expect(db.store.get("invoices/inv_overdue")?.deliveryStatus).toBe("reminded");
      const emails = [...db.store.keys()].filter((k) => k.startsWith("email_queue/"));
      const wa = [...db.store.keys()].filter((k) => k.startsWith("whatsapp_fallback_queue/"));
      expect(emails).toHaveLength(1);
      expect(wa).toHaveLength(1);
    });
  });

  describe("2. Stripe Metered Overage Reporting & Mid-Subscription Gold/Platinum Discount Sync", () => {
    it("creates an idempotent Stripe InvoiceItem when an opt-in paid subscriber issues an overage invoice", async () => {
      const db = createMockDb({ [`users/${BIZ_UID}`]: baseOwner() });
      const createSpy = vi.fn(async () => ({ id: "ii_overage_01" }));
      const stripe = { invoiceItems: { create: createSpy } };

      const res = await recordSiteVisitOverageUsage({
        db,
        stripe,
        businessId: BIZ_UID,
        invoiceId: "sv_over_99",
        invoiceNumber: "INV-0101",
        plan: "pro",
        overageRateGbp: 0.5,
      });

      expect(res.billed).toBe(true);
      expect(res.stripeInvoiceItemId).toBe("ii_overage_01");
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: "cus_test_apex",
          subscription: "sub_sv_pro_01",
          currency: "gbp",
          amount: 50,
        }),
        { idempotencyKey: "sv_overage_sv_over_99" }
      );
    });

    it("applies 25% Gold coupon on upgrade and revokes Platinum Included Solo on cancellation", async () => {
      const db = createMockDb({
        [`users/${BIZ_UID}`]: baseOwner({ siteVisitAppliedDiscountPct: 0 }),
        "users/plat_trader": baseOwner({
          uid: "plat_trader",
          siteVisitIncludedViaPlatinum: true,
          siteVisitPlan: "solo",
          siteVisitStatus: "active",
          siteVisitSubscriptionId: "",
        }),
      });

      const stripe = {
        coupons: { create: vi.fn(async () => ({ id: "coup_gold_25" })) },
        subscriptions: { update: vi.fn(async () => ({})) },
      };

      const goldSync = await reconcileSiteVisitTierDiscount({
        db,
        stripe,
        uid: BIZ_UID,
        newCoreTier: "gold",
      });
      expect(goldSync.updated).toBe(true);
      expect(goldSync.appliedDiscountPct).toBe(25);
      expect(stripe.subscriptions.update).toHaveBeenCalledWith(
        "sub_sv_pro_01",
        expect.objectContaining({ discounts: [{ coupon: "coup_gold_25" }] })
      );

      const platRevoke = await reconcileSiteVisitTierDiscount({
        db,
        stripe,
        uid: "plat_trader",
        newCoreTier: "payg",
      });
      expect(platRevoke.updated).toBe(true);
      expect(platRevoke.action).toBe("platinum_included_revoked");
      expect(db.store.get("users/plat_trader")?.siteVisitStatus).toBe("expired");
    });
  });

  describe("3. Offline Binary Media Queue (Photos & Signatures)", () => {
    it("queues binary photo and signature blobs offline and flushes them deterministically", async () => {
      const blob = new Blob(["fake-jpeg-bytes"], { type: "image/jpeg" });
      await enqueueOfflineSiteVisitMedia({
        clientId: "media_test_01",
        businessId: BIZ_UID,
        visitId: "sv_off_1",
        mediaKind: "photo",
        photoKind: "after",
        caption: "Boiler flue sealed",
        mimeType: "image/jpeg",
        blob,
      });

      const queued = await listOfflineSiteVisitMedia(BIZ_UID);
      expect(queued).toHaveLength(1);
      expect(queued[0].clientId).toBe("media_test_01");

      const uploadedIds: string[] = [];
      const flush = await flushOfflineSiteVisitMediaQueue({
        businessId: BIZ_UID,
        executor: async (item) => {
          uploadedIds.push(item.clientId);
        },
      });
      expect(flush.syncedCount).toBe(1);
      expect(flush.failedCount).toBe(0);
      expect(uploadedIds).toEqual(["media_test_01"]);
      expect(await listOfflineSiteVisitMedia(BIZ_UID)).toHaveLength(0);
    });
  });

  describe("4. AI Site-Note / Voice / Photo-to-Line-Items Assistant (Gemini 3.5 Transcribe + Gemini 4 Hydrogen)", () => {
    it("transcribes audio with gemini-3.5-transcribe, drafts matched Price Book lines with gemini-4-hydrogen, and enforces non-VAT 0% lock", async () => {
      const db = createMockDb({
        [`users/${BIZ_UID}`]: baseOwner({ vatRegistered: false, vatNumber: "", vatVerified: false, hmrcVatStatus: "unverified" }),
        "price_book_items/pb_callout": {
          id: "pb_callout",
          businessId: BIZ_UID,
          name: "Boiler Emergency Call-Out",
          category: "labour",
          unit: "hour",
          unitPrice: 85,
          costPrice: 30,
          vatRate: 20,
          archived: false,
        },
      });

      const generateContent = vi
        .fn()
        .mockResolvedValueOnce({ text: "Spent 2 hours on boiler callout and replaced the pressure relief valve." })
        .mockResolvedValueOnce({
          text: JSON.stringify({
            polishedWorkSummary: "Completed 2-hour emergency boiler repair and replaced pressure relief valve.",
            suggestedLines: [
              {
                priceBookItemId: "pb_callout",
                description: "Boiler Callout",
                category: "labour",
                unit: "hour",
                quantity: 2,
                unitPrice: 999, // server must trust Price Book unitPrice (85)
                vatRate: 20, // server must clamp to 0 for non-VAT business
              },
              {
                priceBookItemId: "",
                description: "Pressure Relief Valve 3 Bar",
                category: "parts",
                unit: "each",
                quantity: 1,
                unitPrice: 34.5,
                costPrice: 18,
                vatRate: 20,
              },
            ],
          }),
        });

      const result = await draftSiteVisitLinesWithAiCommand({
        db,
        uid: BIZ_UID,
        rawBody: {
          visitTitle: "Boiler Leak",
          siteNotes: "Replaced PRV",
          audioBase64: Buffer.from("audio-bytes").toString("base64"),
          audioMimeType: "audio/webm",
        },
        aiClient: { models: { generateContent } },
      });

      expect(result.modelsUsed).toEqual(["gemini-3.5-transcribe", "gemini-4-hydrogen"]);
      expect(result.requiresHumanReview).toBe(true);
      expect(result.vatEligible).toBe(false);
      expect(result.transcript).toContain("pressure relief valve");
      expect(result.suggestedLines).toHaveLength(2);
      expect(result.suggestedLines[0].matchedFromPriceBook).toBe(true);
      expect(result.suggestedLines[0].unitPrice).toBe(85);
      expect(result.suggestedLines[0].vatRate).toBe(0);
      expect(result.suggestedLines[1].vatRate).toBe(0);
    });

    it("refuses to fabricate AI drafts when GEMINI_API_KEY is missing", async () => {
      const prevKey = process.env.GEMINI_API_KEY;
      delete process.env.GEMINI_API_KEY;
      try {
        const db = createMockDb({ [`users/${BIZ_UID}`]: baseOwner() });
        await expect(
          draftSiteVisitLinesWithAiCommand({
            db,
            uid: BIZ_UID,
            rawBody: { siteNotes: "Replaced kitchen tap" },
          })
        ).rejects.toThrow(/GEMINI_API_KEY/i);
      } finally {
        if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
      }
    });
  });

  describe("5. Xero OAuth 2.0 Encryption, State Validation, Idempotent Sync & Retry/Dead-Letter Queue", () => {
    beforeEach(() => {
      process.env.XERO_CLIENT_ID = "xero_client_test";
      process.env.XERO_CLIENT_SECRET = "xero_secret_test";
      process.env.INTEGRATION_ENCRYPTION_KEY = "unit-test-encryption-key-32-bytes-minimum";
    });

    it("encrypts and decrypts Xero tokens with AES-256-GCM", () => {
      const enc = encryptIntegrationSecret("xero_access_token_super_secret");
      expect(enc.alg).toBe("aes-256-gcm");
      expect(enc.ciphertext).not.toContain("xero_access_token");
      expect(decryptIntegrationSecret(enc)).toBe("xero_access_token_super_secret");
    });

    it("completes Xero OAuth callback, stores encrypted tokens, syncs idempotently, and moves repeated failures to dead_letter", async () => {
      const db = createMockDb({
        [`users/${BIZ_UID}`]: baseOwner(),
        "invoices/sv_xero_1": {
          id: "sv_xero_1",
          invoiceNumber: "INV-0050",
          source: "site_visit",
          businessId: BIZ_UID,
          clientName: "Green Estates",
          clientEmail: "accounts@green.co.uk",
          status: "unpaid",
          approvalStatus: "approved",
          subtotal: 200,
          vatAmount: 40,
          vatRate: 20,
          totalAmount: 240,
          createdAt: "2026-12-04T10:00:00.000Z",
          dueDate: "2026-12-18",
        },
        "invoices/sv_xero_fail": {
          id: "sv_xero_fail",
          invoiceNumber: "INV-0051",
          source: "site_visit",
          businessId: BIZ_UID,
          clientName: "Fail Corp",
          status: "unpaid",
          approvalStatus: "approved",
          subtotal: 100,
          totalAmount: 100,
        },
      });

      const { url, state } = await createXeroAuthUrlCommand({
        db,
        uid: BIZ_UID,
        originUrl: "https://anytrader.app",
      });
      expect(url).toContain("https://login.xero.com/identity/connect/authorize");
      expect(state.length).toBe(48);

      const mockFetch = vi.fn(async (target: any) => {
        const u = String(target);
        if (u.includes("identity.xero.com/connect/token")) {
          return {
            ok: true,
            json: async () => ({
              access_token: "live_xero_access_123",
              refresh_token: "live_xero_refresh_456",
              expires_in: 1800,
            }),
          } as any;
        }
        if (u.includes("api.xero.com/connections")) {
          return {
            ok: true,
            json: async () => [{ tenantId: "tenant_uk_1", tenantName: "Apex Heating Xero Ltd" }],
          } as any;
        }
        if (u.includes("api.xero.com/api.xro/2.0/Invoices")) {
          return {
            ok: true,
            json: async () => ({ Invoices: [{ InvoiceID: "xero-guid-999" }] }),
          } as any;
        }
        return { ok: false, status: 500 } as any;
      });

      const cb = await handleXeroOAuthCallbackCommand({
        db,
        code: "auth_code_1",
        state,
        fetchImpl: mockFetch as any,
      });
      expect(cb.tenantName).toBe("Apex Heating Xero Ltd");

      const storedConn = db.store.get(`integration_connections/${BIZ_UID}_xero`);
      expect(storedConn?.encryptedAccessToken?.alg).toBe("aes-256-gcm");
      expect(JSON.stringify(storedConn)).not.toContain("live_xero_access_123");

      // Sync invoice 1st time -> synced
      const s1 = await syncSiteVisitInvoiceToXeroCommand({
        db,
        uid: BIZ_UID,
        invoiceId: "sv_xero_1",
        fetchImpl: mockFetch as any,
      });
      expect(s1.status).toBe("synced");
      expect(s1.xeroInvoiceId).toBe("xero-guid-999");

      // Sync invoice 2nd time -> already_synced (idempotent)
      const s2 = await syncSiteVisitInvoiceToXeroCommand({
        db,
        uid: BIZ_UID,
        invoiceId: "sv_xero_1",
        fetchImpl: mockFetch as any,
      });
      expect(s2.status).toBe("already_synced");

      // Repeated failure -> retry_queued (1, 2) -> dead_letter (3)
      const failFetch = vi.fn(async () => ({ ok: false, status: 503 } as any));
      const f1 = await syncSiteVisitInvoiceToXeroCommand({ db, uid: BIZ_UID, invoiceId: "sv_xero_fail", fetchImpl: failFetch as any });
      const f2 = await syncSiteVisitInvoiceToXeroCommand({ db, uid: BIZ_UID, invoiceId: "sv_xero_fail", fetchImpl: failFetch as any });
      const f3 = await syncSiteVisitInvoiceToXeroCommand({ db, uid: BIZ_UID, invoiceId: "sv_xero_fail", fetchImpl: failFetch as any });
      expect(f1.status).toBe("retry_queued");
      expect(f2.status).toBe("retry_queued");
      expect(f3.status).toBe("dead_letter");
    });
  });

  describe("6. Accountant UK VAT CSV Export & Admin Conversion Analytics", () => {
    it("allows Accountant to export formula-safe VAT CSV while blocking Field Engineers", async () => {
      const db = createMockDb({
        [`users/${BIZ_UID}`]: baseOwner(),
        [`site_visit_team_members/${BIZ_UID}_${ACCOUNTANT_UID}`]: {
          businessId: BIZ_UID,
          memberUid: ACCOUNTANT_UID,
          role: "accountant",
          status: "active",
        },
        [`site_visit_team_members/${BIZ_UID}_${ENGINEER_UID}`]: {
          businessId: BIZ_UID,
          memberUid: ENGINEER_UID,
          role: "engineer",
          status: "active",
        },
        "invoices/inv_csv_1": {
          id: "inv_csv_1",
          invoiceNumber: "INV-0060",
          source: "site_visit",
          businessId: BIZ_UID,
          traderId: BIZ_UID,
          clientName: "=CMD('calc')", // Formula injection test
          subtotal: 500,
          vatRate: 20,
          vatAmount: 100,
          totalAmount: 600,
          amountPaid: 600,
          paid: true,
          status: "paid",
          createdAt: "2026-12-03T09:00:00.000Z",
          dueDate: "2026-12-17",
        },
      });

      await expect(
        exportSiteVisitAccountingCsvCommand({
          db,
          uid: ENGINEER_UID,
          businessId: BIZ_UID,
        })
      ).rejects.toThrow(/not permitted/i);

      const exported = await exportSiteVisitAccountingCsvCommand({
        db,
        uid: ACCOUNTANT_UID,
        businessId: BIZ_UID,
      });

      expect(exported.summary.invoiceCount).toBe(1);
      expect(exported.summary.netSalesGbp).toBe(500);
      expect(exported.summary.outputVatGbp).toBe(100);
      expect(exported.summary.paidTotalGbp).toBe(600);
      // Verify formula-injection cell is prefixed with single quote
      expect(exported.csv).toContain("'=CMD('calc')");
    });

    it("aggregates live Admin Site Visit conversion rate, MRR, seats, and Xero adoption", async () => {
      const db = createMockDb({
        "users/u_trial_active": {
          siteVisitPlan: "trial",
          siteVisitStatus: "trialing",
          siteVisitTrialStartedAt: "2026-12-01T00:00:00.000Z",
          siteVisitTrialEndsAt: "2026-12-29T00:00:00.000Z",
          siteVisitTrialConsumedAt: "2026-12-01T00:00:00.000Z",
        },
        "users/u_converted_pro_gold": {
          siteVisitPlan: "pro",
          siteVisitStatus: "active",
          siteVisitAppliedDiscountPct: 25,
          siteVisitTrialConsumedAt: "2026-11-01T00:00:00.000Z",
        },
        "users/u_plat_solo": {
          siteVisitPlan: "solo",
          siteVisitStatus: "active",
          siteVisitIncludedViaPlatinum: true,
        },
        "site_visit_team_members/m1": { status: "active" },
        "site_visits/v1": { businessId: "u_converted_pro_gold" },
        "invoices/i1": { source: "site_visit", paid: true, totalAmount: 350 },
        "integration_connections/u_converted_pro_gold_xero": { provider: "xero", status: "connected" },
      });

      const stats = await getSiteVisitAdminAnalyticsCommand({
        db,
        nowMs: Date.parse("2026-12-04T12:00:00.000Z"),
      });

      expect(stats.trialsActive).toBe(1);
      expect(stats.trialsConvertedToPaid).toBe(1);
      expect(stats.trialConversionRatePct).toBe(50);
      expect(stats.paidSubscribers.pro).toBe(1);
      expect(stats.platinumIncludedSolo).toBe(1);
      expect(stats.activeTeamSeats).toBe(1);
      expect(stats.totalSiteVisits).toBe(1);
      expect(stats.paidSiteVisitVolumeGbp).toBe(350);
      expect(stats.xeroConnectedBusinesses).toBe(1);
      // Pro £39 with 25% Gold off = £29.25
      expect(stats.estimatedMrrGbp).toBe(29.25);
    });
  });
});
