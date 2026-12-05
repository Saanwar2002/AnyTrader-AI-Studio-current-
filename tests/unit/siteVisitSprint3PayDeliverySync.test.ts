import { describe, it, expect, beforeEach, vi } from "vitest";
import crypto from "crypto";
import {
  createSiteVisitPayLinkCommand,
  getPublicSiteVisitInvoiceCommand,
  createPublicSiteVisitCheckoutCommand,
  fulfillSiteVisitInvoicePaymentCommand,
  sendSiteVisitInvoiceCommand,
  syncSiteVisitToPropertyPassportCommand,
} from "../../src/server/siteVisitSprint3";
import {
  enqueueOfflineSiteVisitAction,
  listOfflineSiteVisitActions,
  removeOfflineSiteVisitAction,
  flushOfflineSiteVisitQueue,
} from "../../src/lib/siteVisitOfflineQueue";

/**
 * In-memory Firestore double supporting nested subcollections
 * (e.g. `properties/{id}/maintenance_logs/{logId}`) and `runTransaction`.
 */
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

  function makeCollectionRef(prefix: string): any {
    return {
      doc(id: string) {
        return makeDocRef(`${prefix}/${id}`);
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

const VALID_SHARE_TOKEN = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6";
const TRADER_UID = "trader_s3_01";

function buildBaseUser(overrides: Record<string, any> = {}) {
  return {
    uid: TRADER_UID,
    role: "tradesperson",
    name: "Sam Spark Electrical",
    businessName: "Sam Spark Electrical Ltd",
    stripeAccountId: "acct_1TestTraderConnect99",
    stripeChargesEnabled: true,
    siteVisitPlan: "pro",
    siteVisitSubscriptionStatus: "active",
    siteVisitSeatLimit: 3,
    siteVisitMonthlyInvoiceLimit: 100,
    siteVisitInvoicesUsedThisPeriod: 4,
    ...overrides,
  };
}

function buildPrivateInvoice(overrides: Record<string, any> = {}) {
  return {
    id: "svinv_001",
    invoiceNumber: "INV-0007",
    source: "site_visit",
    businessId: TRADER_UID,
    traderId: TRADER_UID,
    traderName: "Sam Spark Electrical",
    tradespersonBusinessName: "Sam Spark Electrical Ltd",
    clientName: "Alice Homeowner",
    clientEmail: "alice@example.com",
    clientPhone: "+447700900123",
    clientAddress: "14 High Street, Bristol BS1 4TR",
    postcode: "BS1 4TR",
    customerId: "cust_alice",
    title: "Consumer Unit Replacement",
    status: "unpaid",
    approvalStatus: "approved",
    paid: false,
    isPaid: false,
    subtotal: 400,
    vatRate: 20,
    vatAmount: 80,
    totalAmount: 480,
    amount: 480,
    amountPaid: 0,
    shareToken: VALID_SHARE_TOKEN,
    grossMarginAmount: 210,
    grossMarginPercent: 52.5,
    lines: [
      {
        description: "18th Edition RCBO Consumer Unit",
        category: "parts",
        unit: "each",
        quantity: 1,
        unitPrice: 250,
        costPrice: 120,
        vatRate: 20,
        lineSubtotal: 250,
        lineVat: 50,
        lineTotal: 300,
      },
      {
        description: "Installation & EICR Testing",
        category: "labour",
        unit: "job",
        quantity: 1,
        unitPrice: 150,
        costPrice: 70,
        vatRate: 20,
        lineSubtotal: 150,
        lineVat: 30,
        lineTotal: 180,
      },
    ],
    serviceRecord: {
      engineerName: "Sam Spark",
      completedAt: "2026-12-04T10:00:00.000Z",
      workSummary: "Installed 10-way RCBO board and verified RCD trip times.",
      photoCount: 1,
      photos: [
        {
          kind: "after",
          caption: "Finished board",
          downloadUrl: "https://storage.example.com/after.jpg",
          capturedAt: "2026-12-04T09:55:00.000Z",
        },
      ],
      signature: {
        signerName: "Alice Homeowner",
        signedAt: "2026-12-04T09:58:00.000Z",
        downloadUrl: "https://storage.example.com/sig.png",
      },
    },
    ...overrides,
  };
}

describe("Site Visit to Invoice Pro — Sprint 3 Pay Links, Delivery, Passport Sync & Offline Queue", () => {
  describe("1. Stripe Connect 1-Tap Pay Links (0% AnyTrader Commission)", () => {
    it("creates a destination-charge Stripe Checkout session with application_fee_amount: 0 for approved private Site Visit invoices", async () => {
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser(),
        "invoices/svinv_001": buildPrivateInvoice(),
      });

      const createdSessions: any[] = [];
      const mockStripe = {
        checkout: {
          sessions: {
            create: vi.fn(async (params: any) => {
              createdSessions.push(params);
              return {
                id: "cs_live_sv_12345",
                url: "https://checkout.stripe.com/c/pay/cs_live_sv_12345",
              };
            }),
          },
        },
      };

      const res = await createSiteVisitPayLinkCommand({
        db,
        stripe: mockStripe,
        uid: TRADER_UID,
        invoiceId: "svinv_001",
        originUrl: "https://anytrader.app",
      });

      expect(res.mode).toBe("stripe_connect");
      expect(res.sessionId).toBe("cs_live_sv_12345");
      expect(res.amountDue).toBe(480);
      expect(res.sharePortalUrl).toBe(
        `https://anytrader.app/pay/invoice/svinv_001?token=${VALID_SHARE_TOKEN}`
      );

      expect(createdSessions).toHaveLength(1);
      const args = createdSessions[0];
      expect(args.payment_intent_data.application_fee_amount).toBe(0);
      expect(args.payment_intent_data.transfer_data.destination).toBe("acct_1TestTraderConnect99");
      expect(args.line_items[0].price_data.unit_amount).toBe(48000);
      expect(args.metadata.type).toBe("site_visit_invoice_payment");
      expect(args.metadata.invoiceId).toBe("svinv_001");
      expect(args.metadata.businessId).toBe(TRADER_UID);

      const updatedInv = db.store.get("invoices/svinv_001");
      expect(updatedInv?.latestCheckoutSessionId).toBe("cs_live_sv_12345");
      expect(updatedInv?.paymentLinkUrl).toBe("https://checkout.stripe.com/c/pay/cs_live_sv_12345");
    });

    it("blocks Stripe Connect Pay Link generation when trader has not completed Stripe Connect onboarding", async () => {
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser({
          stripeAccountId: "",
          stripeChargesEnabled: false,
        }),
        "invoices/svinv_001": buildPrivateInvoice(),
      });

      const mockStripe = {
        checkout: { sessions: { create: vi.fn() } },
      };

      await expect(
        createSiteVisitPayLinkCommand({
          db,
          stripe: mockStripe,
          uid: TRADER_UID,
          invoiceId: "svinv_001",
        })
      ).rejects.toThrow(/Stripe Connect payout setup/i);
      expect(mockStripe.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it("blocks Pay Link generation for official AnyTrader Escrow job invoices (INV_{jobId}), unapproved drafts, and voided invoices", async () => {
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser(),
        "invoices/INV_job_77": buildPrivateInvoice({
          id: "INV_job_77",
          jobId: "job_77",
          source: "platform_escrow",
        }),
        "invoices/svinv_pending": buildPrivateInvoice({
          id: "svinv_pending",
          approvalStatus: "pending_approval",
        }),
        "invoices/svinv_void": buildPrivateInvoice({
          id: "svinv_void",
          status: "void",
        }),
      });

      const mockStripe = { checkout: { sessions: { create: vi.fn() } } };

      await expect(
        createSiteVisitPayLinkCommand({ db, stripe: mockStripe, uid: TRADER_UID, invoiceId: "INV_job_77" })
      ).rejects.toThrow(/AnyTrader Escrow/i);

      await expect(
        createSiteVisitPayLinkCommand({ db, stripe: mockStripe, uid: TRADER_UID, invoiceId: "svinv_pending" })
      ).rejects.toThrow(/Approve this invoice/i);

      await expect(
        createSiteVisitPayLinkCommand({ db, stripe: mockStripe, uid: TRADER_UID, invoiceId: "svinv_void" })
      ).rejects.toThrow(/Voided invoices/i);
    });
  });

  describe("2. Public Capability-Token Portal & Margin Stripping", () => {
    it("returns sanitized client invoice with valid shareToken and strips internal costPrice & gross margin data", async () => {
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser(),
        "invoices/svinv_001": buildPrivateInvoice(),
      });

      const pub = await getPublicSiteVisitInvoiceCommand({
        db,
        invoiceId: "svinv_001",
        token: VALID_SHARE_TOKEN,
      });

      expect(pub.invoiceNumber).toBe("INV-0007");
      expect(pub.totalAmount).toBe(480);
      expect(pub.clientArea).toBe("BS1");
      expect(pub.canPayOnline).toBe(true);
      expect(pub.serviceRecord?.engineerName).toBe("Sam Spark");
      expect(pub.serviceRecord?.signature?.signerName).toBe("Alice Homeowner");

      // Strictly verify internal cost/margin fields are stripped from public response
      expect((pub as any).grossMarginAmount).toBeUndefined();
      expect((pub as any).grossMarginPercent).toBeUndefined();
      expect((pub as any).shareToken).toBeUndefined();
      for (const line of pub.lines) {
        expect((line as any).costPrice).toBeUndefined();
      }
    });

    it("rejects invalid/missing shareToken and unapproved/void invoices on public portal & public checkout", async () => {
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser(),
        "invoices/svinv_001": buildPrivateInvoice(),
        "invoices/svinv_pending": buildPrivateInvoice({
          id: "svinv_pending",
          approvalStatus: "pending_approval",
        }),
      });

      await expect(
        getPublicSiteVisitInvoiceCommand({ db, invoiceId: "svinv_001", token: "wrong_token_1234567890" })
      ).rejects.toThrow(/Invalid or expired/i);

      await expect(
        getPublicSiteVisitInvoiceCommand({ db, invoiceId: "svinv_pending", token: VALID_SHARE_TOKEN })
      ).rejects.toThrow(/office review/i);

      await expect(
        createPublicSiteVisitCheckoutCommand({
          db,
          stripe: null,
          invoiceId: "svinv_001",
          token: "short",
        })
      ).rejects.toThrow(/Invalid or missing/i);
    });
  });

  describe("3. Idempotent Stripe Webhook Fulfillment", () => {
    it("records immutable invoice_payments/stripe_{sessionId}, flips invoice to paid, notifies trader, and safely replays duplicates", async () => {
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser(),
        "invoices/svinv_001": buildPrivateInvoice(),
      });

      const first = await fulfillSiteVisitInvoicePaymentCommand({
        db,
        invoiceId: "svinv_001",
        sessionId: "cs_test_settled_99",
        amountPaidPence: 48000,
        paymentIntentId: "pi_test_99",
        eventId: "evt_test_99",
      });

      expect(first.idempotentReplay).toBe(false);
      expect(first.invoice.status).toBe("paid");
      expect(first.invoice.paid).toBe(true);
      expect(first.invoice.isPaid).toBe(true);
      expect(first.invoice.deliveryStatus).toBe("paid");
      expect(first.invoice.amountPaid).toBe(480);
      expect(first.payment.id).toBe("stripe_cs_test_settled_99");
      expect(first.payment.method).toBe("stripe_pay_link");

      const notifEntries = [...db.store.entries()].filter(([k]) => k.startsWith("notifications/"));
      expect(notifEntries).toHaveLength(1);
      expect(notifEntries[0][1].userId).toBe(TRADER_UID);

      // Replay identical webhook event — must be idempotent with zero double-counting or duplicate notifications
      const replay = await fulfillSiteVisitInvoicePaymentCommand({
        db,
        invoiceId: "svinv_001",
        sessionId: "cs_test_settled_99",
        amountPaidPence: 48000,
        paymentIntentId: "pi_test_99",
        eventId: "evt_test_99",
      });

      expect(replay.idempotentReplay).toBe(true);
      expect(replay.invoice.amountPaid).toBe(480);
      const notifEntriesAfter = [...db.store.entries()].filter(([k]) => k.startsWith("notifications/"));
      expect(notifEntriesAfter).toHaveLength(1);
    });
  });

  describe("4. Branded Email & UK GDPR Consent-Gated WhatsApp Delivery", () => {
    it("enqueues branded email with portal link and increments reminderCount on reminder sends", async () => {
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser(),
        "invoices/svinv_001": buildPrivateInvoice(),
      });

      const sendRes = await sendSiteVisitInvoiceCommand({
        db,
        uid: TRADER_UID,
        invoiceId: "svinv_001",
        rawBody: { channel: "email", isReminder: false },
        originUrl: "https://anytrader.app",
      });

      expect(sendRes.dispatchedChannels).toEqual(["email"]);
      expect(sendRes.deliveryStatus).toBe("sent");
      expect(sendRes.reminderCount).toBe(0);

      const remindRes = await sendSiteVisitInvoiceCommand({
        db,
        uid: TRADER_UID,
        invoiceId: "svinv_001",
        rawBody: { channel: "email", isReminder: true, customMessage: "Friendly reminder — thank you!" },
        originUrl: "https://anytrader.app",
      });

      expect(remindRes.deliveryStatus).toBe("reminded");
      expect(remindRes.reminderCount).toBe(1);

      const emails = [...db.store.entries()].filter(([k]) => k.startsWith("email_queue/"));
      expect(emails).toHaveLength(2);
      expect(emails[0][1].payPortalUrl).toContain(`/pay/invoice/svinv_001?token=${VALID_SHARE_TOKEN}`);
      expect(emails[1][1].type).toBe("site_visit_invoice_reminder");
    });

    it("strictly blocks WhatsApp dispatch without UK GDPR opt-in and permits dispatch once consent is recorded", async () => {
      const phoneE164 = "+447700900123";
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser(),
        "invoices/svinv_001": buildPrivateInvoice(),
        "site_visit_customers/cust_alice": {
          id: "cust_alice",
          businessId: TRADER_UID,
          name: "Alice Homeowner",
          phoneE164,
          whatsappOptIn: false,
        },
      });

      await expect(
        sendSiteVisitInvoiceCommand({
          db,
          uid: TRADER_UID,
          invoiceId: "svinv_001",
          rawBody: { channel: "whatsapp", isReminder: false },
        })
      ).rejects.toThrow(/UK GDPR consent required/i);

      // Record UK GDPR consent in whatsapp_consents
      const consentId = `${TRADER_UID}_${hashKey(phoneE164)}`;
      db.store.set(`whatsapp_consents/${consentId}`, {
        businessId: TRADER_UID,
        phoneE164,
        status: "opted_in",
      });

      const ok = await sendSiteVisitInvoiceCommand({
        db,
        uid: TRADER_UID,
        invoiceId: "svinv_001",
        rawBody: { channel: "both", isReminder: false },
        originUrl: "https://anytrader.app",
      });

      expect(ok.dispatchedChannels).toEqual(["email", "whatsapp"]);
      const waItems = [...db.store.entries()].filter(([k]) => k.startsWith("whatsapp_fallback_queue/"));
      expect(waItems).toHaveLength(1);
      expect(waItems[0][1].toPhoneE164).toBe(phoneE164);
      expect(waItems[0][1].payPortalUrl).toContain(VALID_SHARE_TOKEN);
    });
  });

  describe("5. Property Passport Maintenance History Sync", () => {
    it("syncs an AnyTrader Escrow Job site visit via authoritative job.propertyId", async () => {
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser(),
        "site_visits/sv_escrow_01": {
          id: "sv_escrow_01",
          businessId: TRADER_UID,
          anyTraderJobId: "job_500",
          status: "completed",
          title: "Boiler Annual Service",
          workSummary: "Cleaned burner, checked flue gas analysis, passed CP12.",
          engineerName: "Sam Spark",
          photos: [{ kind: "after" }],
          completedAt: "2026-12-04T11:00:00.000Z",
        },
        "jobs/job_500": {
          id: "job_500",
          propertyId: "prop_901",
        },
        "properties/prop_901": {
          id: "prop_901",
          ownerId: "homeowner_99",
          postcode: "BS1 4TR",
        },
      });

      const res = await syncSiteVisitToPropertyPassportCommand({
        db,
        uid: TRADER_UID,
        visitId: "sv_escrow_01",
      });

      expect(res.success).toBe(true);
      expect(res.propertyId).toBe("prop_901");
      expect(res.maintenanceLogId).toBe("sv_sv_escrow_01");

      const logDoc = db.store.get("properties/prop_901/maintenance_logs/sv_sv_escrow_01");
      expect(logDoc?.source).toBe("site_visit_pro");
      expect(logDoc?.anyTraderJobId).toBe("job_500");
      expect(db.store.get("site_visits/sv_escrow_01")?.syncedPropertyId).toBe("prop_901");
    });

    it("blocks private visit sync without matching postcode & homeowner consent, and succeeds when both match", async () => {
      const db = createMockDb({
        [`users/${TRADER_UID}`]: buildBaseUser(),
        "site_visits/sv_priv_01": {
          id: "sv_priv_01",
          businessId: TRADER_UID,
          status: "invoiced",
          title: "EV Charger Installation",
          workSummary: "Installed 7kW tethered EV charger with PME earthing.",
          postcode: "bs1 4tr",
          engineerName: "Sam Spark",
          photos: [],
          completedAt: "2026-12-04T12:00:00.000Z",
        },
        "properties/prop_priv_01": {
          id: "prop_priv_01",
          ownerId: "homeowner_42",
          postcode: "BS1 4TR",
        },
        "properties/prop_other": {
          id: "prop_other",
          ownerId: "homeowner_88",
          postcode: "SW1A 1AA",
        },
      });

      // Missing consent
      await expect(
        syncSiteVisitToPropertyPassportCommand({
          db,
          uid: TRADER_UID,
          visitId: "sv_priv_01",
          rawBody: { propertyId: "prop_priv_01", customerConsentConfirmed: false },
        })
      ).rejects.toThrow(/matching postcode and confirmed homeowner consent/i);

      // Wrong postcode even with consent flag
      await expect(
        syncSiteVisitToPropertyPassportCommand({
          db,
          uid: TRADER_UID,
          visitId: "sv_priv_01",
          rawBody: { propertyId: "prop_other", customerConsentConfirmed: true },
        })
      ).rejects.toThrow(/matching postcode and confirmed homeowner consent/i);

      // Matching postcode + confirmed homeowner consent succeeds
      const ok = await syncSiteVisitToPropertyPassportCommand({
        db,
        uid: TRADER_UID,
        visitId: "sv_priv_01",
        rawBody: { propertyId: "prop_priv_01", customerConsentConfirmed: true },
      });
      expect(ok.success).toBe(true);
      expect(ok.propertyId).toBe("prop_priv_01");
      expect(db.store.get("properties/prop_priv_01/maintenance_logs/sv_sv_priv_01")?.title).toBe(
        "EV Charger Installation"
      );
    });
  });

  describe("6. Offline Field Capture Queue", () => {
    const storageMap = new Map<string, string>();

    beforeEach(() => {
      storageMap.clear();
      (globalThis as any).window = {
        localStorage: {
          getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
          setItem: (k: string, v: string) => storageMap.set(k, v),
          removeItem: (k: string) => storageMap.delete(k),
        },
      };
    });

    it("queues offline private visits, coalesces repeated updates for the same visitId, and flushes cleanly", async () => {
      enqueueOfflineSiteVisitAction({
        businessId: TRADER_UID,
        type: "create_visit",
        payload: { title: "Emergency Leak Fix", clientName: "Bob" },
      });
      enqueueOfflineSiteVisitAction({
        businessId: TRADER_UID,
        type: "update_visit",
        visitId: "sv_99",
        payload: { workSummary: "Draft v1" },
      });
      const latestUpdate = enqueueOfflineSiteVisitAction({
        businessId: TRADER_UID,
        type: "update_visit",
        visitId: "sv_99",
        payload: { workSummary: "Draft v2 final" },
      });

      const queued = listOfflineSiteVisitActions(TRADER_UID);
      expect(queued).toHaveLength(2);
      expect(queued[1].id).toBe(latestUpdate.id);
      expect(queued[1].payload.workSummary).toBe("Draft v2 final");

      // Simulate partial flush failure (first succeeds, second fails once)
      const executed: string[] = [];
      const firstFlush = await flushOfflineSiteVisitQueue({
        businessId: TRADER_UID,
        executor: async (action) => {
          executed.push(action.type);
          if (action.type === "update_visit") {
            throw new Error("Temporary timeout");
          }
        },
      });

      expect(firstFlush.syncedCount).toBe(1);
      expect(firstFlush.failedCount).toBe(1);
      expect(firstFlush.remaining).toHaveLength(1);
      expect(firstFlush.remaining[0].attempts).toBe(1);
      expect(firstFlush.remaining[0].lastError).toBe("Temporary timeout");

      // Manual removal or second successful flush clears queue
      removeOfflineSiteVisitAction(TRADER_UID, firstFlush.remaining[0].id);
      expect(listOfflineSiteVisitActions(TRADER_UID)).toHaveLength(0);
    });
  });
});
