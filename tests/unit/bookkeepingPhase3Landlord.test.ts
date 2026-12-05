import { describe, expect, it } from "vitest";
import {
  DEFAULT_BOOKKEEPING_ADMIN_CONFIG,
  evaluateBookkeepingAccess,
  getBookkeepingCategoriesForRole,
  resolveBookkeepingRoleGroup,
} from "../../src/lib/bookkeepingCore";
import { resolveAuthoritativeLineItem } from "../../src/server/pricingCatalog";
import {
  createBookkeepingEntryCommand,
  exportBookkeepingAccountantCsvCommand,
  getBookkeepingLedgerCommand,
  recordPlatformBillingChargeForBookkeeping,
  startBookkeepingTrialCommand,
} from "../../src/server/bookkeepingService";

// ---------------------------------------------------------------------------
// Minimal In-Memory Firestore Mock for Landlord Phase 3 Verification
// ---------------------------------------------------------------------------
function createInMemoryFirestore(initial: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Map<string, Record<string, any>>>();
  for (const [colName, docs] of Object.entries(initial)) {
    const colMap = new Map<string, Record<string, any>>();
    for (const [docId, data] of Object.entries(docs)) {
      colMap.set(docId, { ...data });
    }
    store.set(colName, colMap);
  }

  const getColMap = (name: string) => {
    let m = store.get(name);
    if (!m) {
      m = new Map();
      store.set(name, m);
    }
    return m;
  };

  const makeDocRef = (colName: string, docId: string) => ({
    id: docId,
    async get() {
      const data = getColMap(colName).get(docId);
      return {
        id: docId,
        exists: data !== undefined,
        data: () => (data ? { ...data } : undefined),
      };
    },
    async set(data: Record<string, any>, opts?: { merge?: boolean }) {
      const col = getColMap(colName);
      if (opts?.merge && col.has(docId)) {
        col.set(docId, { ...col.get(docId), ...data });
      } else {
        col.set(docId, { ...data });
      }
    },
    async update(patch: Record<string, any>) {
      const col = getColMap(colName);
      const existing = col.get(docId) || {};
      col.set(docId, { ...existing, ...patch });
    },
  });

  const makeQuery = (
    colName: string,
    filters: Array<{ field: string; op: string; value: any }> = []
  ): any => ({
    where(field: string, op: string, value: any) {
      return makeQuery(colName, [...filters, { field, op, value }]);
    },
    orderBy() {
      return makeQuery(colName, filters);
    },
    limit() {
      return makeQuery(colName, filters);
    },
    async get() {
      const col = getColMap(colName);
      const docs: any[] = [];
      for (const [id, data] of col.entries()) {
        const ok = filters.every((f) => {
          const val = data[f.field];
          if (f.op === "==") return val === f.value;
          if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(val);
          return true;
        });
        if (ok) {
          docs.push({
            id,
            exists: true,
            data: () => ({ ...data }),
          });
        }
      }
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });

  return {
    collection(colName: string) {
      return {
        doc(docId: string) {
          return makeDocRef(colName, docId);
        },
        where(field: string, op: string, value: any) {
          return makeQuery(colName, [{ field, op, value }]);
        },
        async get() {
          return makeQuery(colName).get();
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
          return ref.set(data, opts);
        },
        update(ref: any, data: Record<string, any>) {
          return ref.update(data);
        },
      };
      return fn(tx);
    },
    _dump(colName: string) {
      return Object.fromEntries(getColMap(colName).entries());
    },
  };
}

describe("AnyTrader Bookkeeping Suite — Phase 3 (Landlords: Private & Portfolio SA105)", () => {
  // -------------------------------------------------------------------------
  // 1. Landlord Role Resolution, Homeowner Exclusion & Phase 3 Entitlements
  // -------------------------------------------------------------------------
  describe("Landlord Role Detection & Monetization Policy", () => {
    it("enables landlord and agency_property live by default while strictly excluding standard homeowners and AnyRoller drivers", () => {
      expect(DEFAULT_BOOKKEEPING_ADMIN_CONFIG.enabledRoleGroups).toEqual([
        "trades",
        "consultancy",
        "landlord",
        "agency_property",
      ]);

      // All valid Landlord profile shapes resolve to "landlord"
      expect(
        resolveBookkeepingRoleGroup({
          role: "business",
          businessLayer: "properties",
          businessCategory: "private_landlord",
        })
      ).toBe("landlord");
      expect(
        resolveBookkeepingRoleGroup({
          role: "business",
          businessLayer: "properties",
          businessCategory: "portfolio_landlord",
        })
      ).toBe("landlord");
      expect(resolveBookkeepingRoleGroup({ role: "landlord" })).toBe("landlord");
      expect(
        resolveBookkeepingRoleGroup({
          role: "homeowner",
          isLandlordPro: true,
        })
      ).toBe("landlord");
      expect(
        resolveBookkeepingRoleGroup({
          role: "homeowner",
          homeownerTierId: "landlord",
        })
      ).toBe("landlord");

      // Standard non-business Homeowner & AnyRoller Driver remain 100% excluded
      expect(resolveBookkeepingRoleGroup({ role: "homeowner" })).toBe("ineligible");
      expect(
        resolveBookkeepingRoleGroup({ role: "homeowner", tier: "standard" })
      ).toBe("ineligible");
      expect(
        resolveBookkeepingRoleGroup({ role: "driver", tierId: "gold_driver" })
      ).toBe("ineligible");

      // Phase 4 Estate Agency is now live by default and still cleanly separable from Landlord
      const agencyAccess = evaluateBookkeepingAccess({
        role: "business",
        businessLayer: "properties",
        businessCategory: "estate_agency",
        isGothamSubscriber: true,
        gothamSubscriptionStatus: "active",
      });
      expect(agencyAccess.roleGroup).toBe("agency_property");
      expect(agencyAccess.phaseLive).toBe(true);
      expect(agencyAccess.isTopTierUnlimited).toBe(true);
    });

    it("grants Gotham Enterprise B2B landlords free unlimited access forever and blocks £9.99 add-on double-billing", async () => {
      const db = createInMemoryFirestore({
        users: {
          ll_gotham_free_guard: {
            role: "business",
            businessLayer: "properties",
            businessCategory: "portfolio_landlord",
            isGothamSubscriber: true,
            gothamSubscriptionStatus: "active",
          },
        },
      });
      const gothamLandlord = db._dump("users").ll_gotham_free_guard;
      const access = evaluateBookkeepingAccess(gothamLandlord);
      expect(access.roleGroup).toBe("landlord");
      expect(access.phaseLive).toBe(true);
      expect(access.isTopTierUnlimited).toBe(true);
      expect(access.includedVia).toBe("gotham_saas");
      expect(access.canWrite).toBe(true);
      expect(access.canExport).toBe(true);
      expect(access.canSubscribeAddon).toBe(false);

      // Authoritative Stripe checkout guard rejects double-billing on Gotham B2B
      await expect(
        resolveAuthoritativeLineItem(
          { priceId: "price_bookkeeping_addon" },
          "ll_gotham_free_guard",
          db
        )
      ).rejects.toMatchObject({ statusCode: 400 });
    });

    it("grants Landlord Pro a 30-day one-time trial + £9.99/mo standalone add-on (and honors optional admin top-tier override)", async () => {
      const nowMs = Date.parse("2026-08-01T10:00:00.000Z");
      const db = createInMemoryFirestore({
        users: {
          ll_pro_1: {
            role: "homeowner",
            isLandlordPro: true,
            subscriptionStatus: "active",
            email: "landlord@example.com",
          },
          ll_free_1: {
            role: "business",
            businessLayer: "properties",
            businessCategory: "private_landlord",
            subscriptionStatus: "free",
          },
        },
      });

      const proBefore = evaluateBookkeepingAccess(
        (await db.collection("users").doc("ll_pro_1").get()).data() as any,
        null,
        nowMs
      );
      expect(proBefore.roleGroup).toBe("landlord");
      expect(proBefore.phaseLive).toBe(true);
      expect(proBefore.canStartTrial).toBe(true);
      expect(proBefore.canSubscribeAddon).toBe(true);

      // Start one-time 30-day trial
      const started = await startBookkeepingTrialCommand({
        db: db as any,
        uid: "ll_pro_1",
        nowMs,
      });
      expect(started.access.isTrial).toBe(true);
      expect(started.access.canWrite).toBe(true);
      expect(started.access.trialDaysRemaining).toBe(30);

      // After 31 days -> Read-Only HMRC Archive with £9.99/mo add-on or Gotham upgrade
      const expired = evaluateBookkeepingAccess(
        (await db.collection("users").doc("ll_pro_1").get()).data() as any,
        null,
        nowMs + 31 * 86_400_000
      );
      expect(expired.isTrial).toBe(false);
      expect(expired.isReadOnlyArchive).toBe(true);
      expect(expired.canWrite).toBe(false);
      expect(expired.canExport).toBe(true);
      expect(expired.canSubscribeAddon).toBe(true);

      // Optional admin config override treats Landlord Pro as top-tier unlimited
      const adminOverride = evaluateBookkeepingAccess(
        (await db.collection("users").doc("ll_pro_1").get()).data() as any,
        {
          paidAddons: {
            bookkeeping: { landlordProCountsAsTopTierForPrivateLandlord: true },
          },
        },
        nowMs + 31 * 86_400_000
      );
      expect(adminOverride.isTopTierUnlimited).toBe(true);
      expect(adminOverride.canWrite).toBe(true);

      // Free private landlord can subscribe to the £9.99/mo standalone add-on
      const freeAccess = evaluateBookkeepingAccess(
        (await db.collection("users").doc("ll_free_1").get()).data() as any,
        null,
        nowMs
      );
      expect(freeAccess.canStartTrial).toBe(false);
      expect(freeAccess.canSubscribeAddon).toBe(true);

      const lineItem = await resolveAuthoritativeLineItem(
        { priceId: "price_bookkeeping_addon" },
        "ll_free_1",
        db
      );
      expect(lineItem.authoritativeAmountPence).toBe(999);
      expect(lineItem.metadata.type).toBe("bookkeeping_subscription");
    });
  });

  // -------------------------------------------------------------------------
  // 2. Complete HMRC SA105 Landlord Category Pack
  // -------------------------------------------------------------------------
  describe("HMRC SA105 Landlord Category Pack", () => {
    it("exposes all Landlord SA105 expense and income categories including separate Section 24 finance costs", () => {
      const expenseCategories = getBookkeepingCategoriesForRole("landlord", "expense");
      const expenseCodes = expenseCategories.map((c) => c.code);
      expect(expenseCodes).toEqual(
        expect.arrayContaining([
          "property_repairs",
          "property_rates_insurance",
          "property_management_letting_fees",
          "property_compliance_certs",
          "property_utilities_voids",
          "property_finance_s24",
          "software_subscriptions",
        ])
      );

      const s24 = expenseCategories.find((c) => c.code === "property_finance_s24");
      expect(s24).toBeDefined();
      expect(s24?.hmrcBox).toContain("SA105 Box 44");

      const incomeCodes = getBookkeepingCategoriesForRole("landlord", "income").map(
        (c) => c.code
      );
      expect(incomeCodes).toEqual(
        expect.arrayContaining([
          "rental_income",
          "deposit_retention_dilapidations",
          "parking_garage_ancillary_rent",
          "other_business_income",
        ])
      );
    });
  });

  // -------------------------------------------------------------------------
  // 3. End-to-End SA105 Ledger: Suggested Maintenance Sync, Section 24,
  //    Per-Property P&L, Property Filter, Platform Fees & CSV Accountant Pack
  // -------------------------------------------------------------------------
  describe("End-to-End Landlord SA105 Ledger, Suggested Maintenance & Per-Property P&L", () => {
    it("auto-syncs Landlord Pro/Gotham fees, suggests completed AnyTrader jobs read-only, enforces Section 24 Box 44 separation, computes Per-Property P&L, and filters exports by propertyId", async () => {
      const nowMs = Date.parse("2026-09-15T12:00:00.000Z");
      const db = createInMemoryFirestore({
        users: {
          ll_gotham_1: {
            role: "business",
            businessLayer: "properties",
            businessCategory: "portfolio_landlord",
            isGothamSubscriber: true,
            gothamSubscriptionStatus: "active",
            isVatRegistered: false,
            businessName: "Oakridge Residential Lettings",
          },
        },
        properties: {
          prop_a: {
            ownerId: "ll_gotham_1",
            nickname: "14 Maple Street",
            address: "14 Maple Street, Bristol",
            postcode: "BS1 4AA",
          },
          prop_b: {
            ownerId: "ll_gotham_1",
            nickname: "Flat 2B Harbour View",
            address: "2B Harbour View, Bristol",
            postcode: "BS1 6BB",
          },
        },
        jobs: {
          job_cp12: {
            homeownerId: "ll_gotham_1",
            propertyId: "prop_a",
            title: "Annual CP12 Gas Safety Certificate & Boiler Service",
            category: "Gas & Heating",
            status: "completed",
            acceptedPrice: 120,
            assignedTraderName: "SafeFlame Heating Ltd",
            completedAt: "2026-06-12T14:00:00.000Z",
          },
          job_roof: {
            homeownerId: "ll_gotham_1",
            propertyId: "prop_b",
            title: "Emergency Roof Tile Replacement",
            category: "Roofing",
            status: "paid",
            finalAmount: 450,
            traderName: "Apex Roofing Bristol",
            updatedAt: "2026-07-04T10:30:00.000Z",
          },
          job_open_ignored: {
            homeownerId: "ll_gotham_1",
            propertyId: "prop_a",
            title: "Pending Garden Quote",
            status: "open",
            budget: 200,
            createdAt: "2026-07-10T09:00:00.000Z",
          },
        },
        payment_intents: {
          pi_ll_pro: {
            userId: "ll_gotham_1",
            type: "landlord_pro",
            status: "completed",
            amountPence: 1900,
            currency: "gbp",
            createdAt: "2026-05-01T09:00:00.000Z",
          },
          pi_boost: {
            userId: "ll_gotham_1",
            type: "emergency_boost",
            status: "succeeded",
            amountPence: 499,
            currency: "gbp",
            createdAt: "2026-06-15T11:00:00.000Z",
          },
        },
      });

      // Record recurring Gotham SaaS renewal via webhook helper
      await recordPlatformBillingChargeForBookkeeping({
        db: db as any,
        ownerUid: "ll_gotham_1",
        stripeInvoiceId: "in_gotham_aug_2026",
        chargeType: "gotham_saas",
        description: "Gotham Enterprise B2B Monthly Subscription",
        amountPence: 9000,
        paidAtIso: "2026-08-01T09:00:00.000Z",
      });

      // 1. Add manual Rental Income with notes for Property A and Property B
      await createBookkeepingEntryCommand({
        db: db as any,
        uid: "ll_gotham_1",
        rawBody: {
          entryType: "income",
          entryDate: "2026-06-01",
          description: "June Rent — Tenant J. Davies (Standing Order)",
          notes: "Paid on time via Faster Payments ref MAPLE14-JUN.",
          counterpartyName: "J. Davies",
          categoryCode: "rental_income",
          grossAmountGbp: 1500,
          vatAmountGbp: 0,
          linkType: "property",
          linkedPropertyId: "prop_a",
          linkedLabel: "14 Maple Street (BS1 4AA)",
        },
      });
      await createBookkeepingEntryCommand({
        db: db as any,
        uid: "ll_gotham_1",
        rawBody: {
          entryType: "income",
          entryDate: "2026-07-01",
          description: "July Rent — Flat 2B Harbour View",
          notes: "Monthly AST rent received in full.",
          counterpartyName: "M. Patel",
          categoryCode: "rental_income",
          grossAmountGbp: 1100,
          vatAmountGbp: 0,
          linkType: "property",
          linkedPropertyId: "prop_b",
          linkedLabel: "Flat 2B Harbour View (BS1 6BB)",
        },
      });

      // 2. Add Section 24 Residential Mortgage Interest (SA105 Box 44) on Property A
      await createBookkeepingEntryCommand({
        db: db as any,
        uid: "ll_gotham_1",
        rawBody: {
          entryType: "expense",
          entryDate: "2026-06-28",
          description: "Buy-to-Let Mortgage Interest — June",
          notes: "Interest-only portion from lender statement.",
          counterpartyName: "NatWest BTL",
          categoryCode: "property_finance_s24",
          grossAmountGbp: 600,
          vatAmountGbp: 0,
          linkType: "property",
          linkedPropertyId: "prop_a",
          linkedLabel: "14 Maple Street (BS1 4AA)",
        },
      });

      // 3. Initial ledger check: both completed AnyTrader jobs appear as Suggested Maintenance
      const initialLedger = await getBookkeepingLedgerCommand({
        db: db as any,
        uid: "ll_gotham_1",
        preset: "tax_year",
        taxYear: "2026-27",
        nowMs,
      });

      expect(initialLedger.access.roleGroup).toBe("landlord");
      expect(initialLedger.suggestedMaintenanceExpenses).toHaveLength(2);

      const cp12Suggestion = initialLedger.suggestedMaintenanceExpenses.find(
        (s) => s.jobId === "job_cp12"
      );
      expect(cp12Suggestion).toBeDefined();
      expect(cp12Suggestion?.suggestedCategoryCode).toBe("property_compliance_certs");
      expect(cp12Suggestion?.grossAmountGbp).toBe(120);
      expect(cp12Suggestion?.linkedPropertyId).toBe("prop_a");
      expect(cp12Suggestion?.linkedPropertyLabel).toContain("14 Maple Street");

      const roofSuggestion = initialLedger.suggestedMaintenanceExpenses.find(
        (s) => s.jobId === "job_roof"
      );
      expect(roofSuggestion).toBeDefined();
      expect(roofSuggestion?.suggestedCategoryCode).toBe("property_repairs");
      expect(roofSuggestion?.grossAmountGbp).toBe(450);

      // Verify read-only guarantee: jobs collection was NOT modified
      expect(db._dump("jobs").job_cp12.status).toBe("completed");
      expect(db._dump("jobs").job_open_ignored.status).toBe("open");

      // 4. Confirm the CP12 suggested maintenance expense into the SA105 ledger
      await createBookkeepingEntryCommand({
        db: db as any,
        uid: "ll_gotham_1",
        rawBody: {
          entryType: "expense",
          entryDate: cp12Suggestion!.entryDate,
          description: cp12Suggestion!.description,
          counterpartyName: cp12Suggestion!.contractorName,
          categoryCode: cp12Suggestion!.suggestedCategoryCode,
          grossAmountGbp: cp12Suggestion!.grossAmountGbp,
          vatAmountGbp: 0,
          linkType: "property",
          linkedJobId: cp12Suggestion!.jobId,
          linkedPropertyId: cp12Suggestion!.linkedPropertyId,
          linkedLabel: cp12Suggestion!.linkedPropertyLabel,
          sourceRefId: `suggested_job_${cp12Suggestion!.jobId}`,
        },
      });

      // Reload ledger: CP12 is now logged in SA105 and removed from suggestions!
      const updatedLedger = await getBookkeepingLedgerCommand({
        db: db as any,
        uid: "ll_gotham_1",
        preset: "tax_year",
        taxYear: "2026-27",
        nowMs,
      });

      expect(updatedLedger.suggestedMaintenanceExpenses).toHaveLength(1);
      expect(updatedLedger.suggestedMaintenanceExpenses[0].jobId).toBe("job_roof");

      // Verify Summary Math:
      // Total Gross Income = £1500 + £1100 = £2600
      // Auto AnyTrader Platform Expenses = £19 (Landlord Pro) + £4.99 (Boost) + £90 (Gotham SaaS) = £113.99
      // Confirmed CP12 Allowable Expense = £120
      // Total Allowable Operating Expenses = £113.99 + £120 = £233.99
      // Section 24 Finance Costs = £600 (STRICTLY EXCLUDED from Allowable Operating Expenses & Operating Profit)
      // Section 24 Basic-Rate 20% Credit = £120
      // Net Operating Profit = £2600 - £233.99 = £2366.01
      expect(updatedLedger.summary.totalIncomeGrossGbp).toBe(2600);
      expect(updatedLedger.summary.autoPlatformExpensesGrossGbp).toBe(113.99);
      expect(updatedLedger.summary.totalAllowableExpensesGrossGbp).toBe(233.99);
      expect(updatedLedger.summary.section24FinanceCostsGbp).toBe(600);
      expect(updatedLedger.summary.section24BasicRateCreditGbp).toBe(120);
      expect(updatedLedger.summary.netOperatingProfitGbp).toBe(2366.01);

      // Verify Per-Property SA105 Breakdown
      expect(updatedLedger.summary.propertyBreakdown).toHaveLength(3);
      const rowA = updatedLedger.summary.propertyBreakdown.find(
        (p) => p.propertyId === "prop_a"
      );
      const rowB = updatedLedger.summary.propertyBreakdown.find(
        (p) => p.propertyId === "prop_b"
      );
      const rowPortfolio = updatedLedger.summary.propertyBreakdown.find(
        (p) => p.propertyId === "unassigned"
      );

      expect(rowA).toBeDefined();
      expect(rowA?.grossIncomeGbp).toBe(1500);
      expect(rowA?.allowableExpensesGbp).toBe(120);
      expect(rowA?.netPropertyProfitGbp).toBe(1380);
      expect(rowA?.section24FinanceCostsGbp).toBe(600);

      expect(rowB).toBeDefined();
      expect(rowB?.grossIncomeGbp).toBe(1100);
      expect(rowB?.allowableExpensesGbp).toBe(0);
      expect(rowB?.netPropertyProfitGbp).toBe(1100);

      expect(rowPortfolio).toBeDefined();
      expect(rowPortfolio?.allowableExpensesGbp).toBe(113.99);

      // 5. Property-specific filter (?propertyId=prop_a) isolates Ledger & Accountant CSV
      const propALedger = await getBookkeepingLedgerCommand({
        db: db as any,
        uid: "ll_gotham_1",
        preset: "tax_year",
        taxYear: "2026-27",
        propertyId: "prop_a",
        nowMs,
      });
      expect(propALedger.selectedPropertyId).toBe("prop_a");
      expect(propALedger.summary.totalIncomeGrossGbp).toBe(1500);
      expect(propALedger.summary.totalAllowableExpensesGrossGbp).toBe(120);
      expect(propALedger.summary.section24FinanceCostsGbp).toBe(600);
      expect(propALedger.summary.netOperatingProfitGbp).toBe(1380);

      // 6. Accountant CSV Export (Full Portfolio) includes Section 24 + Per-Property SA105 P&L Table
      const fullCsv = await exportBookkeepingAccountantCsvCommand({
        db: db as any,
        uid: "ll_gotham_1",
        preset: "tax_year",
        taxYear: "2026-27",
        nowMs,
      });
      expect(fullCsv.csv).toContain(
        "Section 24 Residential Finance Costs (SA105 Box 44, Excluded from Operating P&L): £600.00"
      );
      expect(fullCsv.csv).toContain(
        "Illustrative Section 24 Basic-Rate Tax Credit (20%): £120.00"
      );
      expect(fullCsv.csv).toContain("PER-PROPERTY SA105 P&L SUMMARY");
      expect(fullCsv.csv).toContain("14 Maple Street");
      expect(fullCsv.csv).toContain("Flat 2B Harbour View");

      // Property-filtered CSV only includes Property A entries
      const propACsv = await exportBookkeepingAccountantCsvCommand({
        db: db as any,
        uid: "ll_gotham_1",
        preset: "tax_year",
        taxYear: "2026-27",
        propertyId: "prop_a",
        nowMs,
      });
      expect(propACsv.csv).toContain("14 Maple Street");
      expect(propACsv.csv).not.toContain("Flat 2B Harbour View");
    });
  });
});
