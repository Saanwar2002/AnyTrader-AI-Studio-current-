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
  updateBookkeepingEntryCommand,
} from "../../src/server/bookkeepingService";

// ---------------------------------------------------------------------------
// Minimal In-Memory Firestore Mock for Agency / Property Phase 4 Verification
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

describe("AnyTrader Bookkeeping Suite — Phase 4 (Estate & Letting Agencies, Block Management, Commercial, Housing Associations & Developers)", () => {
  // -------------------------------------------------------------------------
  // 1. Role Resolution, All 4 Phases Live, & Strict Non-Eligibility Guards
  // -------------------------------------------------------------------------
  describe("Agency / Property Role Resolution & Monetization Policy", () => {
    it("enables all 4 AnyTrader role groups live while strictly excluding standard Homeowners and AnyRoller drivers", () => {
      expect(DEFAULT_BOOKKEEPING_ADMIN_CONFIG.enabledRoleGroups).toEqual([
        "trades",
        "consultancy",
        "landlord",
        "agency_property",
      ]);

      const agencyCategories = [
        "estate_agency",
        "letting_agency",
        "block_management",
        "commercial_property",
        "housing_association",
        "property_developer",
      ];
      for (const businessCategory of agencyCategories) {
        expect(
          resolveBookkeepingRoleGroup({
            role: "business",
            businessLayer: "properties",
            businessCategory,
          })
        ).toBe("agency_property");
      }

      expect(resolveBookkeepingRoleGroup({ role: "estate_agent" })).toBe("agency_property");
      expect(resolveBookkeepingRoleGroup({ role: "property_manager" })).toBe("agency_property");

      // Standard non-business Homeowner & AnyRoller Driver stay strictly ineligible
      expect(resolveBookkeepingRoleGroup({ role: "homeowner" })).toBe("ineligible");
      expect(
        resolveBookkeepingRoleGroup({ role: "driver", tierId: "gold_driver" })
      ).toBe("ineligible");
    });

    it("grants Gotham Enterprise B2B agencies free unlimited access forever and rejects £9.99 double-billing", async () => {
      const db = createInMemoryFirestore({
        users: {
          agency_gotham_1: {
            role: "business",
            businessLayer: "properties",
            businessCategory: "housing_association",
            isGothamSubscriber: true,
            gothamSubscriptionStatus: "active",
            vatRegistered: true,
          },
        },
      });
      const access = evaluateBookkeepingAccess(db._dump("users").agency_gotham_1);
      expect(access.roleGroup).toBe("agency_property");
      expect(access.phaseLive).toBe(true);
      expect(access.isTopTierUnlimited).toBe(true);
      expect(access.includedVia).toBe("gotham_saas");
      expect(access.canWrite).toBe(true);
      expect(access.canExport).toBe(true);
      expect(access.canSubscribeAddon).toBe(false);

      await expect(
        resolveAuthoritativeLineItem(
          { priceId: "price_bookkeeping_addon" },
          "agency_gotham_1",
          db
        )
      ).rejects.toMatchObject({ statusCode: 400 });
    });

    it("grants paid non-top-tier agencies a 30-day one-time trial + £9.99/mo add-on, and offers £9.99/mo add-on to free agencies", async () => {
      const nowMs = Date.parse("2026-09-01T10:00:00.000Z");
      const db = createInMemoryFirestore({
        users: {
          agency_mid_1: {
            role: "business",
            businessLayer: "properties",
            businessCategory: "letting_agency",
            isLandlordPro: true,
            subscriptionStatus: "active",
          },
          agency_free_1: {
            role: "business",
            businessLayer: "properties",
            businessCategory: "estate_agency",
            subscriptionStatus: "free",
          },
        },
      });

      const midBefore = evaluateBookkeepingAccess(
        (await db.collection("users").doc("agency_mid_1").get()).data() as any,
        null,
        nowMs
      );
      expect(midBefore.roleGroup).toBe("agency_property");
      expect(midBefore.phaseLive).toBe(true);
      expect(midBefore.canStartTrial).toBe(true);
      expect(midBefore.canSubscribeAddon).toBe(true);

      const started = await startBookkeepingTrialCommand({
        db: db as any,
        uid: "agency_mid_1",
        nowMs,
      });
      expect(started.access.isTrial).toBe(true);
      expect(started.access.canWrite).toBe(true);

      // Expires after 30 days into Read-Only HMRC Archive
      const expired = evaluateBookkeepingAccess(
        (await db.collection("users").doc("agency_mid_1").get()).data() as any,
        null,
        nowMs + 31 * 86_400_000
      );
      expect(expired.isTrial).toBe(false);
      expect(expired.isReadOnlyArchive).toBe(true);
      expect(expired.canWrite).toBe(false);
      expect(expired.canExport).toBe(true);
      expect(expired.canSubscribeAddon).toBe(true);

      // Free agency -> £9.99/mo add-on with server-authoritative price
      const freeAccess = evaluateBookkeepingAccess(
        (await db.collection("users").doc("agency_free_1").get()).data() as any,
        null,
        nowMs
      );
      expect(freeAccess.canStartTrial).toBe(false);
      expect(freeAccess.canSubscribeAddon).toBe(true);

      const lineItem = await resolveAuthoritativeLineItem(
        { priceId: "price_bookkeeping_addon" },
        "agency_free_1",
        db
      );
      expect(lineItem.authoritativeAmountPence).toBe(999);
      expect(lineItem.metadata.type).toBe("bookkeeping_subscription");
    });

    it("exposes dedicated Estate Agency, Block Management, Commercial & Developer categories", () => {
      const expenseCodes = getBookkeepingCategoriesForRole("agency_property", "expense").map(
        (c) => c.code
      );
      const incomeCodes = getBookkeepingCategoriesForRole("agency_property", "income").map(
        (c) => c.code
      );

      expect(expenseCodes).toContain("agency_portal_listing_fees");
      expect(expenseCodes).toContain("agency_staff_branch_costs");
      expect(expenseCodes).toContain("property_repairs");
      expect(expenseCodes).toContain("property_compliance_certs");
      expect(expenseCodes).toContain("platform_marketing");
      expect(expenseCodes).toContain("software_subscriptions");

      expect(incomeCodes).toContain("agency_commission_fee");
      expect(incomeCodes).toContain("agency_sales_commission");
      expect(incomeCodes).toContain("block_service_charge_mgmt");
      expect(incomeCodes).toContain("developer_project_fee");
      expect(incomeCodes).toContain("maintenance_retainer");
    });
  });

  // -------------------------------------------------------------------------
  // 2. Agency Operating P&L vs. Client Recharges / Disbursements Math & VAT
  // -------------------------------------------------------------------------
  describe("Agency Operating Expenses vs. Recharged Landlord Disbursements & Estate Cost Centres", () => {
    it("strictly excludes Client Disbursements from Agency Operating Expenses, Agency Input VAT, and Agency Net Operating Profit, tracks Pending/Settled status, and exports Section C CSV", async () => {
      const db = createInMemoryFirestore({
        users: {
          agency_1: {
            role: "business",
            businessLayer: "properties",
            businessCategory: "estate_agency",
            isGothamSubscriber: true,
            gothamSubscriptionStatus: "active",
            vatRegistered: true,
            isVatRegistered: true,
            vatNumber: "GB123456789",
            businessName: "Oakwood Estates & Block Management Ltd",
            email: "accounts@oakwoodestates.co.uk",
          },
          other_agency: {
            role: "business",
            businessLayer: "properties",
            businessCategory: "letting_agency",
            isGothamSubscriber: true,
            gothamSubscriptionStatus: "active",
          },
        },
        properties: {
          est_oak: {
            ownerId: "agency_1",
            name: "Oakwood Court Block A",
            postcode: "SW1A 1AA",
            unitsCount: 40,
          },
          est_elm: {
            ownerId: "agency_1",
            name: "Elmwood Commercial Parade",
            postcode: "E1 6AN",
            unitsCount: 12,
          },
        },
        jobs: {
          job_roof_1: {
            homeownerId: "agency_1",
            propertyId: "est_oak",
            title: "Emergency communal roof repair",
            category: "Roofing",
            status: "completed",
            finalPrice: 1200,
            completedAt: "2026-07-14T15:00:00.000Z",
          },
          job_cert_2: {
            homeownerId: "agency_1",
            propertyId: "est_elm",
            title: "Annual EICR electrical compliance certificate",
            category: "Electrical",
            status: "paid",
            finalPrice: 240,
            completedAt: "2026-07-18T11:00:00.000Z",
          },
        },
      });

      // 1. Auto-record Gotham Enterprise SaaS platform charge (£180 gross, £30 Input VAT) -> Agency Operating Expense
      await recordPlatformBillingChargeForBookkeeping({
        db: db as any,
        ownerUid: "agency_1",
        stripeInvoiceId: "in_gotham_2026_07",
        amountPence: 18000,
        vatPence: 3000,
        chargeType: "gotham_saas",
        description: "AnyTrader Gotham B2B SaaS — July 2026 (52 doors)",
        paidAtIso: "2026-07-05T09:00:00.000Z",
      });

      // 2. Log Agency Management Fee Income for Oakwood Court (£5,000 gross, £833.33 Output VAT)
      await createBookkeepingEntryCommand({
        db: db as any,
        uid: "agency_1",
        rawBody: {
          entryType: "income",
          categoryCode: "agency_commission_fee",
          description: "July Management & Letting Fees — Oakwood Court",
          counterpartyName: "Oakwood Freeholders Ltd",
          entryDate: "2026-07-10",
          grossAmountGbp: 5000,
          vatAmountGbp: 833.33,
          linkType: "property",
          linkedPropertyId: "est_oak",
          linkedLabel: "Oakwood Court Block A",
          notes: "10% monthly management commission across 40 managed flats",
        },
      });

      // 3. Log Agency Operating Expense (Rightmove / Zoopla portal fee — £600 gross, £100 Input VAT)
      await createBookkeepingEntryCommand({
        db: db as any,
        uid: "agency_1",
        rawBody: {
          entryType: "expense",
          categoryCode: "agency_portal_listing_fees",
          description: "Rightmove & Zoopla Monthly Portal Subscription",
          counterpartyName: "Rightmove PLC",
          entryDate: "2026-07-11",
          grossAmountGbp: 600,
          vatAmountGbp: 100,
          accountingTreatment: "agency_operating",
        },
      });

      // 4. Verify completed AnyTrader contractor jobs surface in Suggested Maintenance before confirmation
      const initialLedger = await getBookkeepingLedgerCommand({
        db: db as any,
        uid: "agency_1",
        preset: "custom",
        startDate: "2026-07-01",
        endDate: "2026-07-31",
      });
      expect(initialLedger.suggestedMaintenanceExpenses).toHaveLength(2);
      expect(
        initialLedger.suggestedMaintenanceExpenses.find((s) => s.jobId === "job_roof_1")
          ?.linkedPropertyLabel
      ).toContain("Oakwood Court Block A");
      expect(
        initialLedger.suggestedMaintenanceExpenses.find((s) => s.jobId === "job_cert_2")
          ?.suggestedCategoryCode
      ).toBe("property_compliance_certs");

      // 5. Confirm completed contractor job (£1,200 gross, £200 contractor VAT) as Recharged to Landlord (Client Disbursement — Pending)
      const disbursementCreated = await createBookkeepingEntryCommand({
        db: db as any,
        uid: "agency_1",
        rawBody: {
          entryType: "expense",
          categoryCode: "property_repairs",
          description: "Emergency communal roof repair",
          counterpartyName: "AnyTrader Contractor",
          entryDate: "2026-07-14",
          grossAmountGbp: 1200,
          vatAmountGbp: 200,
          linkType: "property",
          linkedPropertyId: "est_oak",
          linkedLabel: "Oakwood Court Block A",
          linkedJobId: "job_roof_1",
          sourceRefId: "suggested_job_job_roof_1",
          accountingTreatment: "client_disbursement",
          rechargeStatus: "pending",
          notes: "=SUM(A1:A2) recharge to Oakwood Freeholders Ltd",
        },
      });
      const disbursementId = disbursementCreated.entry.id;

      // 6. Inspect Agency Period Summary — strict separation verification
      const ledgerPending = await getBookkeepingLedgerCommand({
        db: db as any,
        uid: "agency_1",
        preset: "custom",
        startDate: "2026-07-01",
        endDate: "2026-07-31",
      });

      // Suggested queue drops confirmed job_roof_1, keeps job_cert_2
      expect(ledgerPending.suggestedMaintenanceExpenses).toHaveLength(1);
      expect(ledgerPending.suggestedMaintenanceExpenses[0].jobId).toBe("job_cert_2");

      // Agency Operating Expenses MUST ONLY include Gotham SaaS (£180) + Portal Fee (£600) = £780
      expect(ledgerPending.summary.totalAllowableExpensesGrossGbp).toBe(780);
      expect(ledgerPending.summary.autoPlatformExpensesGrossGbp).toBe(180);

      // Agency Input VAT MUST ONLY include Gotham SaaS VAT (£30) + Portal Fee VAT (£100) = £130
      // The £200 VAT on the landlord's roof repair disbursement MUST NOT be reclaimed by the agency!
      expect(ledgerPending.summary.vatSummary.outputVatGbp).toBe(833.33);
      expect(ledgerPending.summary.vatSummary.inputVatGbp).toBe(130);
      expect(ledgerPending.summary.vatSummary.netVatPayableGbp).toBe(703.33);

      // Net Operating Profit = (5000 - 833.33) - (780 - 130) = 4166.67 - 650 = 3516.67
      expect(ledgerPending.summary.netOperatingProfitGbp).toBe(3516.67);

      // Section C Client Disbursements tracked cleanly & separately
      expect(ledgerPending.summary.clientDisbursementsTotalGbp).toBe(1200);
      expect(ledgerPending.summary.clientDisbursementsPendingGbp).toBe(1200);
      expect(ledgerPending.summary.clientDisbursementsSettledGbp).toBe(0);

      // Estate A cost-centre row tracks clientDisbursements separately without distorting Estate Operating P&L
      const oakRow = ledgerPending.summary.propertyBreakdown.find(
        (p) => p.propertyId === "est_oak"
      );
      expect(oakRow).toBeDefined();
      expect(oakRow?.grossIncomeGbp).toBe(4166.67); // Net of £833.33 Output VAT for VAT-registered agency
      expect(oakRow?.allowableExpensesGbp).toBe(0);
      expect(oakRow?.clientDisbursementsGbp).toBe(1200);
      expect(oakRow?.clientDisbursementsPendingGbp).toBe(1200);
      expect(oakRow?.clientDisbursementsSettledGbp).toBe(0);
      expect(oakRow?.netPropertyProfitGbp).toBe(4166.67);

      // 7. Export Accountant CSV (with pending disbursement) & verify Section C + formula sanitization
      const csvPending = await exportBookkeepingAccountantCsvCommand({
        db: db as any,
        uid: "agency_1",
        preset: "custom",
        startDate: "2026-07-01",
        endDate: "2026-07-31",
      });
      expect(csvPending.csv).toContain("CLIENT_DISBURSEMENT");
      expect(csvPending.csv).toContain("SECTION C: CLIENT RECHARGES & DISBURSEMENTS SCHEDULE");
      expect(csvPending.csv).toContain("ESTATE / PROPERTY COST-CENTRE SUMMARY");
      expect(csvPending.csv).toContain("Client_Disbursements_GBP");
      expect(csvPending.csv).toContain("Client Disbursements Pending Recharge: £1200.00");
      expect(csvPending.csv).toContain("'=SUM(A1:A2)");

      // Single-estate filter isolates Oakwood Court cleanly
      const oakFiltered = await getBookkeepingLedgerCommand({
        db: db as any,
        uid: "agency_1",
        preset: "custom",
        startDate: "2026-07-01",
        endDate: "2026-07-31",
        propertyId: "est_oak",
      });
      expect(oakFiltered.entries.every((e) => e.linkedPropertyId === "est_oak")).toBe(true);
      expect(oakFiltered.entries).toHaveLength(2); // management fee + roof disbursement

      // 8. Security check: another agency cannot modify agency_1's disbursement entry (HTTP 403)
      await expect(
        updateBookkeepingEntryCommand({
          db: db as any,
          uid: "other_agency",
          entryId: disbursementId,
          rawBody: { rechargeStatus: "settled" },
        })
      ).rejects.toMatchObject({ statusCode: 403 });

      // 9. Mark Client Disbursement as Settled -> Pending drops to 0, Settled rises to 1200, Operating Profit unchanged
      await updateBookkeepingEntryCommand({
        db: db as any,
        uid: "agency_1",
        entryId: disbursementId,
        rawBody: { rechargeStatus: "settled" },
      });
      const ledgerSettled = await getBookkeepingLedgerCommand({
        db: db as any,
        uid: "agency_1",
        preset: "custom",
        startDate: "2026-07-01",
        endDate: "2026-07-31",
      });
      expect(ledgerSettled.summary.clientDisbursementsPendingGbp).toBe(0);
      expect(ledgerSettled.summary.clientDisbursementsSettledGbp).toBe(1200);
      expect(ledgerSettled.summary.netOperatingProfitGbp).toBe(3516.67);

      // 10. Toggle accounting treatment from Client Disbursement -> Agency Operating Expense
      // Now the £1,200 roof cost & £200 VAT DO enter Agency Operating Expenses and Agency Input VAT!
      await updateBookkeepingEntryCommand({
        db: db as any,
        uid: "agency_1",
        entryId: disbursementId,
        rawBody: { accountingTreatment: "agency_operating" },
      });
      const ledgerOperating = await getBookkeepingLedgerCommand({
        db: db as any,
        uid: "agency_1",
        preset: "custom",
        startDate: "2026-07-01",
        endDate: "2026-07-31",
      });
      expect(ledgerOperating.summary.clientDisbursementsTotalGbp).toBe(0);
      expect(ledgerOperating.summary.totalAllowableExpensesGrossGbp).toBe(1980);
      expect(ledgerOperating.summary.vatSummary.inputVatGbp).toBe(330);
      expect(ledgerOperating.summary.netOperatingProfitGbp).toBe(2516.67);
    });
  });
});
