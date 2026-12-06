import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  createManualInvoiceCommand,
  updateManualInvoiceStatusCommand,
  deleteManualInvoiceCommand,
  getSanitizedSharedInvoiceCommand,
} from "../../src/server/invoiceCreation.ts";
import { BadRequestError, ForbiddenError, NotFoundError } from "../../src/server/httpErrors.ts";
import { CanonicalIdentity } from "../../src/server/identity.ts";

function createInMemoryDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, JSON.parse(JSON.stringify(v)));
  }
  let counter = 0;

  const buildCollection = (basePath: string): any => ({
    doc: (docId?: string) => {
      const id = docId || `inv_auto_${++counter}`;
      const fullPath = `${basePath}/${id}`;
      return {
        id,
        path: fullPath,
        get: async () => ({
          exists: store.has(fullPath),
          id,
          data: () => (store.has(fullPath) ? JSON.parse(JSON.stringify(store.get(fullPath))) : undefined),
        }),
        set: async (data: any, opts?: { merge?: boolean }) => {
          if (opts?.merge && store.has(fullPath)) {
            store.set(fullPath, { ...store.get(fullPath), ...JSON.parse(JSON.stringify(data)) });
          } else {
            store.set(fullPath, JSON.parse(JSON.stringify(data)));
          }
        },
        delete: async () => {
          store.delete(fullPath);
        },
        collection: (sub: string) => buildCollection(`${fullPath}/${sub}`),
      };
    },
  });

  return {
    _store: store,
    collection: (name: string) => buildCollection(name),
  };
}

describe("Phase A4: TradeOS Invoicing & Cash Flow Engine Hardening", () => {
  const traderIdentity: CanonicalIdentity = {
    uid: "trader_a4_1",
    accountType: "service_provider",
    capabilities: ["tradesperson"],
    verification: { status: "verified", credentials: [] },
    subscription: { tierId: "pro", status: "active", isFoundingMember: false },
  };

  const rivalTraderIdentity: CanonicalIdentity = {
    uid: "trader_a4_rival",
    accountType: "service_provider",
    capabilities: ["tradesperson"],
    verification: { status: "verified", credentials: [] },
    subscription: { tierId: "PAYG", status: "active", isFoundingMember: false },
  };

  const homeownerIdentity: CanonicalIdentity = {
    uid: "homeowner_a4_1",
    accountType: "consumer",
    capabilities: ["homeowner"],
    verification: { status: "verified", credentials: [] },
    subscription: { tierId: "PAYG", status: "active", isFoundingMember: false },
  };

  describe("1. Hardened Manual Invoice Creation (createManualInvoiceCommand)", () => {
    it("blocks non-trader homeowner accounts and disabled/suspended traders", async () => {
      const db = createInMemoryDb({
        "users/homeowner_a4_1": { uid: "homeowner_a4_1", role: "homeowner" },
        "users/trader_a4_1": { uid: "trader_a4_1", role: "tradesperson", isSuspended: true },
      });

      await expect(
        createManualInvoiceCommand({
          db,
          identity: homeownerIdentity,
          rawBody: {
            clientName: "Alice",
            title: "Roof patch",
            items: [{ description: "Labour", amount: 120 }],
          },
        })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        createManualInvoiceCommand({
          db,
          identity: traderIdentity,
          rawBody: {
            clientName: "Alice",
            title: "Roof patch",
            items: [{ description: "Labour", amount: 120 }],
          },
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it("stamps invoiceNumber, source='manual', shareToken, tradespersonId, validated dueDate, and Pro bank details", async () => {
      const db = createInMemoryDb({
        "users/trader_a4_1": {
          uid: "trader_a4_1",
          role: "tradesperson",
          businessName: "Apex Heating Ltd",
          tier: "pro",
          subscriptionStatus: "active",
          vatRegistered: true,
          vatVerificationStatus: "verified",
          vatNumber: "GB987654321",
          bankName: "Barclays UK",
          sortCode: "20-40-60",
          accountNumber: "12345678",
        },
      });

      await expect(
        createManualInvoiceCommand({
          db,
          identity: traderIdentity,
          rawBody: {
            clientName: "Bob",
            title: "Boiler service",
            dueDate: "2026-02-31",
            items: [{ description: "Service", amount: 95 }],
          },
        })
      ).rejects.toThrow(BadRequestError);

      const res = await createManualInvoiceCommand({
        db,
        identity: traderIdentity,
        rawBody: {
          clientName: "Bob Smith",
          clientAddress: "14 Downing St, SW1A 2AA",
          title: "Annual Boiler Service",
          dueDate: "2026-12-20",
          notes: "Call 07123456789 or email bob@example.com with ref",
          items: [
            { description: "Labour", amount: 150 },
            { description: "Gasket kit", amount: 50 },
          ],
          includeVat: true,
          vatRate: 20,
        },
      });

      expect(res.invoice.invoiceNumber).toMatch(/^INV-\d{4}-[A-Z0-9]{6}$/);
      expect(res.invoice.source).toBe("manual");
      expect(res.invoice.tradespersonId).toBe("trader_a4_1");
      expect(res.invoice.shareToken).toMatch(/^[a-f0-9]{48}$/);
      expect(res.invoice.subtotal).toBe(200);
      expect(res.invoice.vatAmount).toBe(40);
      expect(res.invoice.amount).toBe(240);
      expect(res.invoice.totalAmount).toBe(240);
      expect(res.invoice.dueDate).toBe("2026-12-20");
      expect(res.invoice.tradespersonBankDetails).toEqual({
        bankName: "Barclays UK",
        sortCode: "20-40-60",
        accountNumber: "12345678",
      });
    });
  });

  describe("2. Manual Invoice Lifecycle (Mark Paid / Unpaid / Void / Delete)", () => {
    it("supports manual Paid -> Unpaid -> Void transitions and blocks invalid transitions or rival tampering", async () => {
      const db = createInMemoryDb({
        "users/trader_a4_1": { uid: "trader_a4_1", role: "tradesperson", businessName: "Apex Heating" },
      });

      const created = await createManualInvoiceCommand({
        db,
        identity: traderIdentity,
        rawBody: {
          clientName: "Claire",
          title: "Radiator bleed",
          items: [{ description: "Callout", amount: 85 }],
        },
      });

      // Rival trader cannot modify
      await expect(
        updateManualInvoiceStatusCommand({
          db,
          identity: rivalTraderIdentity,
          invoiceId: created.id,
          rawBody: { status: "paid", paymentMethod: "cash" },
        })
      ).rejects.toThrow(ForbiddenError);

      // Owner marks Paid
      const paid = await updateManualInvoiceStatusCommand({
        db,
        identity: traderIdentity,
        invoiceId: created.id,
        rawBody: { status: "paid", paymentMethod: "bank_transfer" },
      });
      expect(paid.invoice.status).toBe("paid");
      expect(paid.invoice.paid).toBe(true);
      expect(paid.invoice.isPaid).toBe(true);
      expect(paid.invoice.paymentMethod).toBe("bank_transfer");
      expect(paid.invoice.paidAt).toBeTruthy();

      // Paid manual invoice cannot be voided directly or deleted
      await expect(
        updateManualInvoiceStatusCommand({
          db,
          identity: traderIdentity,
          invoiceId: created.id,
          rawBody: { status: "void" },
        })
      ).rejects.toThrow(BadRequestError);

      await expect(
        deleteManualInvoiceCommand({
          db,
          identity: traderIdentity,
          invoiceId: created.id,
        })
      ).rejects.toThrow(ForbiddenError);

      // Revert to Unpaid, then Void, then Delete
      const unpaid = await updateManualInvoiceStatusCommand({
        db,
        identity: traderIdentity,
        invoiceId: created.id,
        rawBody: { status: "unpaid" },
      });
      expect(unpaid.invoice.paid).toBe(false);

      const voided = await updateManualInvoiceStatusCommand({
        db,
        identity: traderIdentity,
        invoiceId: created.id,
        rawBody: { status: "void" },
      });
      expect(voided.invoice.status).toBe("void");

      // Voided invoice cannot be marked Paid
      await expect(
        updateManualInvoiceStatusCommand({
          db,
          identity: traderIdentity,
          invoiceId: created.id,
          rawBody: { status: "paid" },
        })
      ).rejects.toThrow(BadRequestError);

      // Voided/unpaid manual invoice can be deleted by owner
      const del = await deleteManualInvoiceCommand({
        db,
        identity: traderIdentity,
        invoiceId: created.id,
      });
      expect(del.deleted).toBe(true);
      expect(db._store.has(`invoices/${created.id}`)).toBe(false);
    });

    it("strictly blocks manual status changes or deletion on job-linked escrow invoices", async () => {
      const db = createInMemoryDb({
        "invoices/INV_job999": {
          id: "INV_job999",
          jobId: "job999",
          traderId: "trader_a4_1",
          tradespersonId: "trader_a4_1",
          status: "unpaid",
          paid: false,
          isPaid: false,
          amount: 500,
        },
      });

      await expect(
        updateManualInvoiceStatusCommand({
          db,
          identity: traderIdentity,
          invoiceId: "INV_job999",
          rawBody: { status: "paid" },
        })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        deleteManualInvoiceCommand({
          db,
          identity: traderIdentity,
          invoiceId: "INV_job999",
        })
      ).rejects.toThrow(ForbiddenError);
    });
  });

  describe("3. Capability-Token Sanitized Shared Invoice View (getSanitizedSharedInvoiceCommand)", () => {
    it("enforces timing-safe shareToken, strips raw PII/shareToken, and blocks voided invoices", async () => {
      const db = createInMemoryDb({
        "users/trader_a4_1": {
          uid: "trader_a4_1",
          role: "tradesperson",
          businessName: "Apex Heating Ltd",
        },
      });

      const created = await createManualInvoiceCommand({
        db,
        identity: traderIdentity,
        rawBody: {
          clientName: "Jane Doe",
          clientAddress: "42 Secret Road, Westminster, SW1A 2AA",
          title: "Thermostat install",
          notes: "Text me on 07700900123 or jane.doe@example.com",
          items: [{ description: "Smart thermostat", amount: 180 }],
        },
      });

      // Missing or invalid token rejected
      await expect(
        getSanitizedSharedInvoiceCommand({ db, invoiceId: created.id, token: "" })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        getSanitizedSharedInvoiceCommand({
          db,
          invoiceId: created.id,
          token: "0".repeat(48),
        })
      ).rejects.toThrow(ForbiddenError);

      // Valid token returns strictly sanitized invoice
      const shared = await getSanitizedSharedInvoiceCommand({
        db,
        invoiceId: created.id,
        token: created.invoice.shareToken,
      });

      expect(shared.invoiceNumber).toBe(created.invoice.invoiceNumber);
      expect(shared.items).toEqual([{ description: "Smart thermostat", amount: 180 }]);
      expect(shared.clientArea).toBe("SW1A");
      expect(shared.clientAddress).toBeUndefined();
      expect(shared.shareToken).toBeUndefined();
      expect(shared.notes).not.toContain("07700900123");
      expect(shared.notes).not.toContain("jane.doe@example.com");

      // Voiding revokes public share view
      await updateManualInvoiceStatusCommand({
        db,
        identity: traderIdentity,
        invoiceId: created.id,
        rawBody: { status: "void" },
      });

      await expect(
        getSanitizedSharedInvoiceCommand({
          db,
          invoiceId: created.id,
          token: created.invoice.shareToken,
        })
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe("4. Security Rules & UI Integration Guards", () => {
    it("protects shareToken/jobId on /invoices update and blocks deleting paid or job-linked invoices in firestore.rules", () => {
      const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
      const blockMatch = rules.match(/match \/invoices\/\{id\} \{([\s\S]*?)\n    \}/);
      expect(blockMatch).toBeTruthy();
      const block = blockMatch![1];
      expect(block).toContain("'shareToken'");
      expect(block).toContain("'jobId'");
      expect(block).toContain("resource.data.get('jobId', '') == ''");
      expect(block).toContain("resource.data.get('status', 'unpaid') != 'paid'");
    });

    it("wires ex-VAT tax reserve math, PDF export, and tokenized share links in FinancialDashboardWidget", () => {
      const widgetSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/FinancialDashboardWidget.tsx"),
        "utf8"
      );
      expect(widgetSrc).toContain("totalEarnedExVat");
      expect(widgetSrc).toContain("grossPaidGbp: effectiveGrossTurnoverForTax");
      expect(widgetSrc).toContain("downloadInvoicePDF");
      expect(widgetSrc).toContain("token: inv.shareToken");
      expect(widgetSrc).toContain("inv.jobTitle");
      expect(widgetSrc).toContain("inv.homeownerName");
      expect(widgetSrc).toContain("/api/invoices/${encodeURIComponent(inv.id)}/status");
    });
  });
});
