import { describe, it, expect } from "vitest";
import {
  archivePriceBookItemCommand,
  approveSiteVisitInvoiceCommand,
  completeSiteVisitCommand,
  createPriceBookItemCommand,
  createSiteVisitCommand,
  createSiteVisitCustomerCommand,
  listPriceBookItemsCommand,
  listSiteVisitInvoicesCommand,
  listSiteVisitTeamMembersCommand,
  normalizeUkPhoneE164,
  recordSiteVisitManualPaymentCommand,
  rejectSiteVisitInvoiceCommand,
  removeSiteVisitTeamMemberCommand,
  updateSiteVisitCommand,
  updateSiteVisitCustomerCommand,
  upsertSiteVisitTeamMemberCommand,
  voidSiteVisitInvoiceCommand,
} from "../../src/server/siteVisitOperations";
import { createManualInvoiceCommand } from "../../src/server/invoiceCreation";

function createRichInMemoryDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, structuredClone(v));
  }
  let autoIdSeq = 1;

  const makeCollectionRef = (colPath: string) => {
    const queryDocs = (filters: Array<{ field: string; op: string; value: any }>) => {
      const prefix = `${colPath}/`;
      const results: Array<{ id: string; data: () => Record<string, any> }> = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(prefix)) continue;
        const remainder = k.slice(prefix.length);
        if (remainder.includes("/")) continue; // direct children only
        const matches = filters.every((f) => {
          if (f.op === "==") return v[f.field] === f.value;
          return true;
        });
        if (matches) {
          results.push({ id: remainder, data: () => structuredClone(v) });
        }
      }
      return { docs: results, empty: results.length === 0, size: results.length };
    };

    const makeQuery = (filters: Array<{ field: string; op: string; value: any }> = []) => ({
      where(field: string, op: string, value: any) {
        return makeQuery([...filters, { field, op, value }]);
      },
      async get() {
        return queryDocs(filters);
      },
    });

    const makeDocRef = (id?: string) => {
      const docId = id || `auto_${autoIdSeq++}`;
      const fullPath = `${colPath}/${docId}`;
      return {
        id: docId,
        path: fullPath,
        collection(subCol: string) {
          return makeCollectionRef(`${fullPath}/${subCol}`);
        },
        async get() {
          const data = store.get(fullPath);
          return {
            exists: data !== undefined,
            id: docId,
            data: () => (data ? structuredClone(data) : undefined),
          };
        },
        async set(val: Record<string, any>, opts?: { merge?: boolean }) {
          const prev = opts?.merge ? store.get(fullPath) || {} : {};
          store.set(fullPath, structuredClone({ ...prev, ...val }));
        },
        async update(val: Record<string, any>) {
          const prev = store.get(fullPath);
          if (!prev) throw new Error(`Doc ${fullPath} not found`);
          store.set(fullPath, structuredClone({ ...prev, ...val }));
        },
        async delete() {
          store.delete(fullPath);
        },
      };
    };

    return {
      doc: (id?: string) => makeDocRef(id),
      where: (field: string, op: string, value: any) => makeQuery([{ field, op, value }]),
      async get() {
        return queryDocs([]);
      },
    };
  };

  return {
    store,
    collection: (col: string) => makeCollectionRef(col),
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        get: (ref: any) => ref.get(),
        set: (ref: any, val: any, opts?: any) => ref.set(val, opts),
        update: (ref: any, val: any) => ref.update(val),
        create: (ref: any, val: any) => ref.set(val),
      };
      return fn(tx);
    },
  };
}

function buildActiveTradeBusinessSeed() {
  const futureIso = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
  return {
    "users/biz_owner": {
      role: "business",
      businessLayer: "trades",
      businessName: "Apex Heating & Plumbing Ltd",
      name: "Alex Owner",
      email: "owner@apex.co.uk",
      vatRegistered: true,
      vatNumber: "GB123456789",
      vatVerified: true,
      hasSiteVisitAddon: true,
      siteVisitPlan: "pro",
      siteVisitStatus: "active",
      siteVisitSubscriptionId: "sub_sv_pro_1",
      siteVisitInvoiceLimit: 100,
      siteVisitSeatLimit: 3,
      siteVisitInvoicesCreatedThisPeriod: 0,
      siteVisitCurrentPeriodEnd: futureIso,
      siteVisitCompanySettings: {
        invoicePrefix: "APX-",
        nextInvoiceNumber: 1,
        paymentTermsDays: 14,
        invoiceFooter: "Thank you for choosing Apex Heating.",
        defaultVatScheme: "standard",
      },
    },
    "users/non_vat_trader": {
      role: "tradesperson",
      name: "Sam Sole Trader",
      email: "sam@sole.co.uk",
      vatRegistered: false,
      hasSiteVisitAddon: true,
      siteVisitPlan: "trial",
      siteVisitStatus: "trialing",
      siteVisitTrialStartedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      siteVisitTrialEndsAt: futureIso,
      siteVisitTrialConsumedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      siteVisitInvoiceLimit: 10,
      siteVisitSeatLimit: 3,
      siteVisitInvoicesCreatedThisPeriod: 0,
    },
    "users/eng_1": {
      role: "tradesperson",
      name: "Ben Engineer",
      email: "ben@apex.co.uk",
    },
    "users/appr_1": {
      role: "tradesperson",
      name: "Claire Approver",
      email: "claire@apex.co.uk",
    },
    "users/extra_4": {
      role: "tradesperson",
      name: "Dan Fourth",
      email: "dan@apex.co.uk",
    },
    "users/homeowner_1": {
      role: "homeowner",
      name: "Hannah Homeowner",
      email: "hannah@home.co.uk",
    },
    "users/other_trader": {
      role: "tradesperson",
      name: "Other Trader",
      email: "other@trade.co.uk",
    },
  };
}

describe("Site Visit to Invoice — Sprint 2 Operations, Escrow Guard & Approval Queue", () => {
  describe("1. Customer Directory & UK GDPR WhatsApp Consent", () => {
    it("normalizes UK phone numbers to E.164 and logs WhatsApp consent + opt-out", async () => {
      expect(normalizeUkPhoneE164("07700 900123")).toBe("+447700900123");
      expect(normalizeUkPhoneE164("+44 7700 900123")).toBe("+447700900123");
      expect(normalizeUkPhoneE164("123")).toBe("");

      const db = createRichInMemoryDb(buildActiveTradeBusinessSeed());
      const created = await createSiteVisitCustomerCommand({
        db,
        uid: "biz_owner",
        rawBody: {
          name: "Mrs Sarah Jenkins",
          phone: "07700 900123",
          email: "sarah@example.co.uk",
          billingAddress: "12 High St, Bristol",
          postcode: "bs1 4tr",
          whatsappOptIn: true,
          whatsappConsentSource: "site_visit_form",
        },
      });

      expect(created.customer.phoneE164).toBe("+447700900123");
      expect(created.customer.postcode).toBe("BS1 4TR");
      expect(created.customer.whatsappOptIn).toBe(true);
      expect(created.customer.whatsappConsentCapturedAt).toBeTruthy();

      const consentKeys = [...db.store.keys()].filter((k) => k.startsWith("whatsapp_consents/"));
      expect(consentKeys).toHaveLength(1);
      expect(db.store.get(consentKeys[0])?.status).toBe("opted_in");

      // Opt-out updates audit record
      const updated = await updateSiteVisitCustomerCommand({
        db,
        uid: "biz_owner",
        customerId: created.id,
        rawBody: { whatsappOptIn: false },
      });
      expect(updated.customer.whatsappOptIn).toBe(false);
      expect(db.store.get(consentKeys[0])?.status).toBe("opted_out");
    });

    it("blocks homeowners from accessing Site Visit operational commands", async () => {
      const db = createRichInMemoryDb(buildActiveTradeBusinessSeed());
      await expect(
        createSiteVisitCustomerCommand({
          db,
          uid: "homeowner_1",
          rawBody: { name: "Blocked Client" },
        })
      ).rejects.toThrow(/exclusively available/i);
    });
  });

  describe("2. Reusable Price Book, Margin Calculation & RBAC", () => {
    it("computes profit margin server-side, allows archiving, and blocks Field Engineers from editing", async () => {
      const db = createRichInMemoryDb(buildActiveTradeBusinessSeed());

      // Assign eng_1 as Field Engineer
      await upsertSiteVisitTeamMemberCommand({
        db,
        uid: "biz_owner",
        rawBody: { memberEmail: "ben@apex.co.uk", role: "engineer" },
      });

      const created = await createPriceBookItemCommand({
        db,
        uid: "biz_owner",
        rawBody: {
          name: "Boiler Service & Safety Check",
          category: "service",
          unit: "job",
          costPrice: 30,
          sellPrice: 100,
          vatRate: 20,
          sku: "blr-svc-01",
        },
      });

      expect(created.item.marginAmount).toBe(70);
      expect(created.item.marginPercent).toBe(70);
      expect(created.item.sku).toBe("BLR-SVC-01");

      // Engineer can read Price Book
      const engRead = await listPriceBookItemsCommand({
        db,
        uid: "eng_1",
        businessId: "biz_owner",
      });
      expect(engRead.items).toHaveLength(1);

      // Engineer CANNOT edit Price Book
      await expect(
        createPriceBookItemCommand({
          db,
          uid: "eng_1",
          businessId: "biz_owner",
          rawBody: { name: "Unauthorized Item", sellPrice: 50 },
        })
      ).rejects.toThrow(/not permitted/i);

      // Owner can archive
      await archivePriceBookItemCommand({ db, uid: "biz_owner", itemId: created.id });
      const activeAfter = await listPriceBookItemsCommand({ db, uid: "biz_owner" });
      expect(activeAfter.items).toHaveLength(0);
    });
  });

  describe("3. Team Seat Cap Enforcement & Instant Revocation", () => {
    it("enforces Pro 3-seat cap (Owner + 2 members) and immediately revokes removed seats", async () => {
      const db = createRichInMemoryDb(buildActiveTradeBusinessSeed());

      const m1 = await upsertSiteVisitTeamMemberCommand({
        db,
        uid: "biz_owner",
        rawBody: { memberEmail: "ben@apex.co.uk", role: "engineer" },
      });
      expect(m1.seatsUsed).toBe(2);

      const m2 = await upsertSiteVisitTeamMemberCommand({
        db,
        uid: "biz_owner",
        rawBody: { memberEmail: "claire@apex.co.uk", role: "approver" },
      });
      expect(m2.seatsUsed).toBe(3);

      // 4th seat exceeds Pro 3-seat limit
      await expect(
        upsertSiteVisitTeamMemberCommand({
          db,
          uid: "biz_owner",
          rawBody: { memberEmail: "dan@apex.co.uk", role: "engineer" },
        })
      ).rejects.toThrow(/Seat limit reached/i);

      // Revoke Claire -> immediately loses access and frees seat
      await removeSiteVisitTeamMemberCommand({
        db,
        uid: "biz_owner",
        memberUid: "appr_1",
      });

      await expect(
        listPriceBookItemsCommand({
          db,
          uid: "appr_1",
          businessId: "biz_owner",
        })
      ).rejects.toThrow(/inactive or revoked/i);

      const roster = await listSiteVisitTeamMembersCommand({ db, uid: "biz_owner" });
      expect(roster.seatsUsed).toBe(2);
    });
  });

  describe("4. Escrow vs Private Routing Guard (Zero Double-Billing)", () => {
    it("attaches Service Record onto existing Official INV_{jobId} with ZERO duplicate invoices and ZERO quota consumption", async () => {
      const seed = {
        ...buildActiveTradeBusinessSeed(),
        "jobs/job_escrow_99": {
          title: "Combi Boiler Installation",
          category: "Plumbing & Heating",
          postcode: "BS1 4TR",
          homeownerId: "homeowner_1",
          homeownerName: "Hannah Homeowner",
          acceptedQuoteId: "q_1",
          acceptedTradespersonId: "biz_owner",
          status: "in_progress",
        },
        "jobs/job_escrow_99/quotes/q_1": {
          status: "accepted",
          tradespersonId: "biz_owner",
          amount: 1800,
          platformFee: 75,
        },
      };
      const db = createRichInMemoryDb(seed);

      // Unassigned trader cannot link a site visit to biz_owner's job (BOLA protection)
      await expect(
        createSiteVisitCommand({
          db,
          uid: "non_vat_trader",
          rawBody: {
            anyTraderJobId: "job_escrow_99",
            title: "Hijack attempt",
          },
        })
      ).rejects.toThrow(/assigned to your trade business/i);

      const visit = await createSiteVisitCommand({
        db,
        uid: "biz_owner",
        rawBody: {
          anyTraderJobId: "job_escrow_99",
          title: "Combi Boiler Commissioning Visit",
        },
      });
      expect(visit.visit.billingMode).toBe("escrow_service_record");
      expect(visit.visit.isEscrowJob).toBe(true);

      const completed = await completeSiteVisitCommand({
        db,
        uid: "biz_owner",
        visitId: visit.id,
        rawBody: {
          workSummary: "Installed Worcester 30i, flushed system, tested flue gas & safety controls.",
          photos: [
            {
              clientId: "ph_1",
              storagePath: `site_visits/biz_owner/${visit.id}/photos/ph_1.jpg`,
              kind: "after",
              caption: "Commissioned boiler",
            },
          ],
          signature: {
            signerName: "Hannah Homeowner",
            storagePath: `site_visits/biz_owner/${visit.id}/signature_1.png`,
          },
        },
      });

      expect(completed.mode).toBe("escrow_service_record");
      expect(completed.invoiceId).toBe("INV_job_escrow_99");
      expect(completed.quotaConsumed).toBe(false);
      expect(completed.invoice.serviceRecord.workSummary).toContain("Worcester 30i");
      expect(completed.invoice.serviceRecord.signature.signerName).toBe("Hannah Homeowner");

      // Only 1 invoice doc exists (INV_job_escrow_99) — zero double-billing!
      const allInvoices = [...db.store.keys()].filter((k) => k.startsWith("invoices/"));
      expect(allInvoices).toEqual(["invoices/INV_job_escrow_99"]);

      // Monthly Site Visit quota untouched (remains 0)
      expect(db.store.get("users/biz_owner")?.siteVisitInvoicesCreatedThisPeriod).toBe(0);

      // Escrow job invoice cannot be manually voided or have manual payment recorded
      await expect(
        voidSiteVisitInvoiceCommand({
          db,
          uid: "biz_owner",
          invoiceId: "INV_job_escrow_99",
          rawBody: { reason: "Attempt bypass" },
        })
      ).rejects.toThrow(/escrow job invoices cannot be voided/i);
    });
  });

  describe("5. Private Visit -> Sequential Invoice, HMRC VAT Guard, Storage Path Guard & Trial Cap", () => {
    it("issues sequential invoices, enforces HMRC VAT & cross-tenant storage path rejection, and blocks past trial cap (402)", async () => {
      const db = createRichInMemoryDb(buildActiveTradeBusinessSeed());

      const v1 = await createSiteVisitCommand({
        db,
        uid: "non_vat_trader",
        rawBody: {
          customerName: "Private Client A",
          title: "Kitchen Tap Replacement",
        },
      });

      // Reject cross-tenant storage path injection
      await expect(
        updateSiteVisitCommand({
          db,
          uid: "non_vat_trader",
          visitId: v1.id,
          rawBody: {
            photos: [
              {
                clientId: "bad_1",
                storagePath: "site_visits/biz_owner/other_visit/photos/steal.jpg",
              },
            ],
          },
        })
      ).rejects.toThrow(/Invalid photo storage path/i);

      // Non-VAT trader blocked from charging 20% VAT
      await expect(
        completeSiteVisitCommand({
          db,
          uid: "non_vat_trader",
          visitId: v1.id,
          rawBody: {
            workSummary: "Replaced kitchen mixer tap",
            lines: [
              { description: "Labour", quantity: 1, unitPrice: 90, vatRate: 20 },
            ],
          },
        })
      ).rejects.toThrow(/UK VAT/i);

      // 0% VAT succeeds with sequential INV-0001
      const c1 = await completeSiteVisitCommand({
        db,
        uid: "non_vat_trader",
        visitId: v1.id,
        rawBody: {
          workSummary: "Replaced kitchen mixer tap and pressure tested.",
          lines: [
            { description: "Tap replacement labour", quantity: 1.5, unit: "hour", unitPrice: 60, costPrice: 20, vatRate: 0 },
            { description: "Chrome mixer tap", quantity: 1, unit: "each", unitPrice: 55, costPrice: 35, vatRate: 0 },
          ],
        },
      });
      expect(c1.mode).toBe("private_invoice");
      expect(c1.quotaConsumed).toBe(true);
      expect(c1.invoice.invoiceNumber).toBe("INV-0001");
      expect(c1.invoice.source).toBe("site_visit");
      expect(c1.invoice.subtotal).toBe(145);
      expect(c1.invoice.totalAmount).toBe(145);
      expect(c1.invoice.shareToken).toMatch(/^[a-f0-9]{48}$/);
      expect(db.store.get("users/non_vat_trader")?.siteVisitInvoicesCreatedThisPeriod).toBe(1);

      // Push trial usage to cap (10/10) -> HTTP 402 lock on next visit
      const traderDoc = db.store.get("users/non_vat_trader")!;
      traderDoc.siteVisitInvoicesCreatedThisPeriod = 10;
      db.store.set("users/non_vat_trader", traderDoc);

      await expect(
        createSiteVisitCommand({
          db,
          uid: "non_vat_trader",
          rawBody: { customerName: "Blocked Client", title: "11th Visit" },
        })
      ).rejects.toMatchObject({ statusCode: 402 });

      // Existing FREE Manual TradeOS invoicing remains 100% unaffected!
      const manual = await createManualInvoiceCommand({
        db,
        identity: {
          uid: "non_vat_trader",
          email: "sam@sole.co.uk",
          accountType: "service_provider",
          capabilities: ["tradesperson"],
          verification: { status: "unverified" },
          subscription: { tierId: "payg", status: "active" },
        },
        rawBody: {
          clientName: "Manual Client",
          title: "Manual Repair",
          items: [{ description: "Call out", amount: 75 }],
          includeVat: false,
        },
      });
      expect(manual.invoice.source).toBe("manual");
      expect(manual.invoice.totalAmount).toBe(75);
    });
  });

  describe("6. Engineer -> Office Approval Queue, Manual Payments & Mandatory-Reason Voiding", () => {
    it("routes engineer drafts to pending_approval, allows approver to approve/record payment, and protects paid invoices from voiding", async () => {
      const db = createRichInMemoryDb(buildActiveTradeBusinessSeed());

      await upsertSiteVisitTeamMemberCommand({
        db,
        uid: "biz_owner",
        rawBody: { memberEmail: "ben@apex.co.uk", role: "engineer" },
      });
      await upsertSiteVisitTeamMemberCommand({
        db,
        uid: "biz_owner",
        rawBody: { memberEmail: "claire@apex.co.uk", role: "approver" },
      });

      // Engineer creates and completes a Private Site Visit -> pending_approval draft
      const visit = await createSiteVisitCommand({
        db,
        uid: "eng_1",
        businessId: "biz_owner",
        rawBody: {
          customerName: "Oakwood Estates",
          title: "Radiator Valve Replacement",
        },
      });

      const completed = await completeSiteVisitCommand({
        db,
        uid: "eng_1",
        businessId: "biz_owner",
        visitId: visit.id,
        rawBody: {
          workSummary: "Fitted 2 TRVs and balanced radiators.",
          lines: [
            { description: "TRV Valves", quantity: 2, unit: "each", unitPrice: 50, costPrice: 20, vatRate: 20 },
          ],
        },
      });

      expect(completed.invoice.invoiceNumber).toBe("APX-0001");
      expect(completed.invoice.approvalStatus).toBe("pending_approval");
      expect(completed.invoice.status).toBe("draft");
      expect(completed.invoice.subtotal).toBe(100);
      expect(completed.invoice.vatAmount).toBe(20);
      expect(completed.invoice.totalAmount).toBe(120);

      // Owner received approval notification
      const notifs = [...db.store.values()].filter((v) => v.type === "site_visit_approval_needed");
      expect(notifs).toHaveLength(1);

      // Engineer CANNOT self-approve
      await expect(
        approveSiteVisitInvoiceCommand({
          db,
          uid: "eng_1",
          businessId: "biz_owner",
          invoiceId: completed.invoiceId,
        })
      ).rejects.toThrow(/not permitted/i);

      // Approver rejects with note, then approves after editing line
      const rejected = await rejectSiteVisitInvoiceCommand({
        db,
        uid: "appr_1",
        businessId: "biz_owner",
        invoiceId: completed.invoiceId,
        rawBody: { rejectionNote: "Add labour charge too" },
      });
      expect(rejected.invoice.approvalStatus).toBe("rejected");

      const approved = await approveSiteVisitInvoiceCommand({
        db,
        uid: "appr_1",
        businessId: "biz_owner",
        invoiceId: completed.invoiceId,
        rawBody: {
          lines: [
            { description: "TRV Valves", quantity: 2, unit: "each", unitPrice: 50, costPrice: 20, vatRate: 20 },
            { description: "Fitting Labour", quantity: 1, unit: "hour", unitPrice: 50, costPrice: 25, vatRate: 20 },
          ],
        },
      });
      expect(approved.invoice.approvalStatus).toBe("approved");
      expect(approved.invoice.status).toBe("unpaid");
      expect(approved.invoice.totalAmount).toBe(180); // £150 + 20% VAT (£30)

      // Partial payment -> part_paid, then final payment -> paid
      const pay1 = await recordSiteVisitManualPaymentCommand({
        db,
        uid: "biz_owner",
        invoiceId: completed.invoiceId,
        rawBody: { amount: 80, method: "bank_transfer", reference: "BACS-1" },
      });
      expect(pay1.invoice.status).toBe("part_paid");
      expect(pay1.invoice.amountPaid).toBe(80);
      expect(pay1.invoice.paid).toBe(false);

      // Cannot overpay
      await expect(
        recordSiteVisitManualPaymentCommand({
          db,
          uid: "biz_owner",
          invoiceId: completed.invoiceId,
          rawBody: { amount: 150, method: "cash" },
        })
      ).rejects.toThrow(/exceeds the remaining/i);

      const pay2 = await recordSiteVisitManualPaymentCommand({
        db,
        uid: "biz_owner",
        invoiceId: completed.invoiceId,
        rawBody: { amount: 100, method: "bank_transfer", reference: "BACS-2" },
      });
      expect(pay2.invoice.status).toBe("paid");
      expect(pay2.invoice.paid).toBe(true);
      expect(pay2.invoice.isPaid).toBe(true);

      // Immutable invoice_payments ledger has 2 entries
      const payments = [...db.store.keys()].filter((k) => k.startsWith("invoice_payments/"));
      expect(payments).toHaveLength(2);

      // Paid invoice CANNOT be voided
      await expect(
        voidSiteVisitInvoiceCommand({
          db,
          uid: "biz_owner",
          invoiceId: completed.invoiceId,
          rawBody: { reason: "Trying to void paid invoice" },
        })
      ).rejects.toThrow(/Paid or partially paid invoices cannot be voided/i);

      // Unpaid invoice CAN be voided with mandatory reason
      const v2 = await createSiteVisitCommand({
        db,
        uid: "biz_owner",
        rawBody: { customerName: "Cancel Client", title: "Cancelled Callout" },
      });
      const c2 = await completeSiteVisitCommand({
        db,
        uid: "biz_owner",
        visitId: v2.id,
        rawBody: {
          workSummary: "Inspection only",
          lines: [{ description: "Callout", quantity: 1, unitPrice: 50, vatRate: 0 }],
        },
      });
      expect(c2.invoice.invoiceNumber).toBe("APX-0002");

      const voided = await voidSiteVisitInvoiceCommand({
        db,
        uid: "biz_owner",
        invoiceId: c2.invoiceId,
        rawBody: { reason: "Customer cancelled prior to dispatch" },
      });
      expect(voided.invoice.status).toBe("void");
      expect(voided.invoice.voidReason).toBe("Customer cancelled prior to dispatch");

      const listRes = await listSiteVisitInvoicesCommand({ db, uid: "biz_owner" });
      expect(listRes.summary.paidCount).toBe(1);
      expect(listRes.summary.voidCount).toBe(1);
      expect(listRes.summary.paidTotal).toBe(180);
    });
  });
});
