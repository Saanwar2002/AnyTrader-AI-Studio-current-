import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_BOOKKEEPING_ADMIN_CONFIG,
  evaluateBookkeepingAccess,
  getBookkeepingCategoriesForRole,
  mapLegacyConsultancyCategoryToHmrc,
} from "../../src/lib/bookkeepingCore";
import { resolveAuthoritativeLineItem } from "../../src/server/pricingCatalog";
import {
  createBookkeepingEntryCommand,
  deleteBookkeepingEntryCommand,
  exportBookkeepingAccountantCsvCommand,
  getBookkeepingLedgerCommand,
  recordPlatformBillingChargeForBookkeeping,
  scanBookkeepingReceiptWithAiCommand,
  startBookkeepingTrialCommand,
} from "../../src/server/bookkeepingService";

// ---------------------------------------------------------------------------
// Minimal In-Memory Firestore Mock for Consultancy Phase 2 Verification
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

describe("AnyTrader Bookkeeping Suite — Phase 2 (Consultancy & Professional Services)", () => {
  // -------------------------------------------------------------------------
  // 1. Default Phase 2 Live Entitlements & Pricing Parity
  // -------------------------------------------------------------------------
  describe("Consultancy Phase 2 Entitlements & Monetization", () => {
    it("enables consultancy alongside trades, landlords, and agency_property in default config", () => {
      expect(DEFAULT_BOOKKEEPING_ADMIN_CONFIG.enabledRoleGroups).toEqual([
        "trades",
        "consultancy",
        "landlord",
        "agency_property",
      ]);
    });

    it("grants Platinum Enterprise and Site Visit Team consultants free unlimited access forever", () => {
      const plat = evaluateBookkeepingAccess({
        role: "business",
        businessLayer: "consultancy",
        tierId: "platinum",
        subscriptionStatus: "active",
      });
      expect(plat.roleGroup).toBe("consultancy");
      expect(plat.phaseLive).toBe(true);
      expect(plat.isTopTierUnlimited).toBe(true);
      expect(plat.includedVia).toBe("platinum");
      expect(plat.canWrite).toBe(true);
      expect(plat.canExport).toBe(true);
      expect(plat.canSubscribeAddon).toBe(false);

      const svTeam = evaluateBookkeepingAccess({
        role: "business",
        businessLayer: "consultancy",
        tierId: "payg",
        subscriptionStatus: "free",
        hasSiteVisitAddon: true,
        siteVisitPlan: "team",
        siteVisitStatus: "active",
      });
      expect(svTeam.phaseLive).toBe(true);
      expect(svTeam.isTopTierUnlimited).toBe(true);
      expect(svTeam.includedVia).toBe("site_visit_team");
      expect(svTeam.canWrite).toBe(true);
    });

    it("gives Silver/Gold consultants a 30-day trial + £9.99/mo add-on, and Free Explorer consultants the £9.99/mo add-on", async () => {
      const nowMs = Date.parse("2026-07-01T10:00:00.000Z");
      const db = createInMemoryFirestore({
        users: {
          cons_gold: {
            role: "business",
            businessLayer: "consultancy",
            companyName: "Meridian Architectural Advisory",
            tierId: "gold",
            subscriptionStatus: "active",
          },
          cons_free: {
            role: "business",
            businessLayer: "consultancy",
            companyName: "Solo Tax Coach",
            tierId: "payg",
            subscriptionStatus: "free",
          },
        },
      });

      const goldPre = evaluateBookkeepingAccess(db._dump("users").cons_gold, null, nowMs);
      expect(goldPre.phaseLive).toBe(true);
      expect(goldPre.canStartTrial).toBe(true);
      expect(goldPre.canSubscribeAddon).toBe(true);
      expect(goldPre.monthlyAddonPriceGbp).toBe(9.99);

      const trial = await startBookkeepingTrialCommand({
        db,
        uid: "cons_gold",
        nowMs,
      });
      expect(trial.access.isTrial).toBe(true);
      expect(trial.access.canWrite).toBe(true);
      expect(trial.access.trialDaysRemaining).toBe(30);

      // Free Explorer consultant can subscribe directly to £9.99/mo add-on via server catalog
      const freeAccess = evaluateBookkeepingAccess(db._dump("users").cons_free, null, nowMs);
      expect(freeAccess.canStartTrial).toBe(false);
      expect(freeAccess.canSubscribeAddon).toBe(true);

      const lineItem = await resolveAuthoritativeLineItem(
        { priceId: "price_bookkeeping_addon" },
        "cons_free",
        db
      );
      expect(lineItem.authoritativeAmountPence).toBe(999);
      expect(lineItem.metadata.type).toBe("bookkeeping_subscription");
    });
  });

  // -------------------------------------------------------------------------
  // 2. Consultancy SA103 Category Pack & Legacy Category Mapper
  // -------------------------------------------------------------------------
  describe("Consultancy SA103 Category Pack & Legacy Mapper", () => {
    it("exposes dedicated Consultancy SA103 expense and income categories", () => {
      const expCodes = getBookkeepingCategoriesForRole("consultancy", "expense").map(
        (c) => c.code
      );
      expect(expCodes).toContain("client_software_licenses");
      expect(expCodes).toContain("professional_indemnity");
      expect(expCodes).toContain("client_travel_subsistence");
      expect(expCodes).toContain("cpd_training_memberships");
      expect(expCodes).toContain("home_office_coworking");
      expect(expCodes).toContain("subcontractors");
      expect(expCodes).toContain("software_subscriptions");

      const incCodes = getBookkeepingCategoriesForRole("consultancy", "income").map(
        (c) => c.code
      );
      expect(incCodes).toContain("consultancy_project_income");
      expect(incCodes).toContain("consultancy_session_fee");
      expect(incCodes).toContain("consultancy_retainer");
      expect(incCodes).toContain("consultancy_milestone_fee");

      // Trades-only materials_stock is NOT offered to Consultancy
      expect(expCodes).not.toContain("materials_stock");
    });

    it("maps free-text legacy Consultancy project expense categories accurately to HMRC SA103 codes", () => {
      expect(mapLegacyConsultancyCategoryToHmrc("Train & Hotel Travel")).toBe(
        "client_travel_subsistence"
      );
      expect(mapLegacyConsultancyCategoryToHmrc("Figma SaaS License")).toBe(
        "client_software_licenses"
      );
      expect(mapLegacyConsultancyCategoryToHmrc("Studio Venue Hire")).toBe(
        "home_office_coworking"
      );
      expect(mapLegacyConsultancyCategoryToHmrc("Professional Indemnity Insurance")).toBe(
        "professional_indemnity"
      );
      expect(mapLegacyConsultancyCategoryToHmrc("Freelance Crew & Sub-Consultant")).toBe(
        "subcontractors"
      );
      expect(mapLegacyConsultancyCategoryToHmrc("Paid Ads & Marketing")).toBe(
        "platform_marketing"
      );
      expect(mapLegacyConsultancyCategoryToHmrc("Accountant & Legal Review")).toBe(
        "legal_professional"
      );
      expect(mapLegacyConsultancyCategoryToHmrc("RIBA CPD Seminar")).toBe(
        "cpd_training_memberships"
      );
      expect(mapLegacyConsultancyCategoryToHmrc("Camera Equipment Rental")).toBe(
        "tools_equipment"
      );
      expect(mapLegacyConsultancyCategoryToHmrc("Unclassified Misc")).toBe("other_allowable");
    });
  });

  // -------------------------------------------------------------------------
  // 3. Auto-Sync Consultancy Invoices + Optional Read-Only Legacy Expenses Bridge
  // -------------------------------------------------------------------------
  describe("Consultancy Invoice Auto-Sync & Read-Only Legacy Project Expenses Bridge", () => {
    it("auto-syncs paid consultantId invoices, platform fees, and optional read-only legacy expenses with zero mutation to legacy collection", async () => {
      const db = createInMemoryFirestore({
        users: {
          cons_1: {
            role: "business",
            businessLayer: "consultancy",
            companyName: "Northstar Structural Consulting Ltd",
            tierId: "platinum",
            subscriptionStatus: "active",
            vatRegistered: false,
          },
        },
        projects: {
          proj_alpha: {
            managerId: "cons_1",
            title: "Canary Wharf Structural Audit",
            budget: 15000,
            status: "active",
          },
        },
        invoices: {
          inv_paid_1: {
            consultantId: "cons_1",
            projectId: "proj_alpha",
            clientName: "Harbour Developments Ltd",
            description: "Phase 1 Structural Report & Sign-Off",
            amount: 2500,
            status: "paid",
            dueDate: "2026-06-15",
            createdAt: "2026-06-10T09:00:00.000Z",
          },
          inv_pending_2: {
            consultantId: "cons_1",
            projectId: "proj_alpha",
            clientName: "Harbour Developments Ltd",
            description: "Phase 2 Milestone (Not Paid Yet)",
            amount: 1500,
            status: "pending",
            dueDate: "2026-07-01",
            createdAt: "2026-06-20T09:00:00.000Z",
          },
        },
        expenses: {
          legacy_exp_1: {
            consultantId: "cons_1",
            managerId: "cons_1",
            projectId: "proj_alpha",
            amount: 180,
            category: "Client Travel & Rail",
            description: "Return rail ticket to London client site",
            date: "2026-06-11",
            status: "approved",
          },
          legacy_exp_2: {
            consultantId: "cons_1",
            managerId: "cons_1",
            projectId: "proj_alpha",
            amount: 95,
            category: "CAD Software License",
            description: "1-month structural FEA seat",
            date: "2026-06-12",
            status: "approved",
          },
        },
      });

      // Record an AnyTrader Platinum subscription renewal
      await recordPlatformBillingChargeForBookkeeping({
        db,
        ownerUid: "cons_1",
        stripeInvoiceId: "in_cons_plat_jun",
        stripeSubscriptionId: "sub_cons_plat",
        amountPence: 9999,
        chargeType: "platinum",
        description: "AnyTrader Platinum Enterprise Renewal",
        paidAtIso: "2026-06-05T08:00:00.000Z",
      });

      // Add a manual consultancy expense linked to the project
      const created = await createBookkeepingEntryCommand({
        db,
        uid: "cons_1",
        rawBody: {
          entryType: "expense",
          entryDate: "2026-06-14",
          counterpartyName: "Hiscox UK",
          description: "Annual Professional Indemnity Policy Instalment",
          categoryCode: "professional_indemnity",
          grossAmountGbp: 125,
          paymentMethod: "bank_transfer",
          linkType: "consultancy_project",
          linkedProjectId: "proj_alpha",
          linkedLabel: "Canary Wharf Structural Audit",
        },
      });
      expect(created.entry.roleGroup).toBe("consultancy");
      expect(created.entry.linkType).toBe("consultancy_project");
      expect(created.entry.linkedProjectId).toBe("proj_alpha");

      // 1) Ledger WITH legacy project expenses bridge INCLUDED (default)
      const ledgerIncluded = await getBookkeepingLedgerCommand({
        db,
        uid: "cons_1",
        preset: "tax_year",
        taxYear: "2026-27",
        includeLegacyProjectExpenses: true,
      });

      expect(ledgerIncluded.includeLegacyProjectExpenses).toBe(true);
      expect(ledgerIncluded.legacyProjectExpenseCount).toBe(2);

      // Paid invoice £2,500 synced; pending invoice £1,500 excluded
      expect(ledgerIncluded.summary.autoPlatformIncomeGrossGbp).toBe(2500);
      expect(ledgerIncluded.summary.totalIncomeGrossGbp).toBe(2500);

      const syncedInvoice = ledgerIncluded.entries.find(
        (e) => e.source === "auto_consultancy_invoice"
      );
      expect(syncedInvoice).toBeDefined();
      expect(syncedInvoice?.categoryCode).toBe("consultancy_project_income");
      expect(syncedInvoice?.linkedProjectId).toBe("proj_alpha");
      expect(syncedInvoice?.linkedLabel).toBe("Canary Wharf Structural Audit");

      // AnyTrader Platform Fees MUST ONLY include the £99.99 Platinum renewal (NOT legacy project expenses!)
      expect(ledgerIncluded.summary.autoPlatformExpensesGrossGbp).toBe(99.99);
      // Legacy project expenses = £180 + £95 = £275.00
      expect(ledgerIncluded.summary.legacyProjectExpensesGrossGbp).toBe(275);
      // Manual + bridged operating expenses = £125 + £275 = £400.00
      expect(ledgerIncluded.summary.manualExpensesGrossGbp).toBe(400);
      // Total allowable = £99.99 + £400.00 = £499.99
      expect(ledgerIncluded.summary.totalAllowableExpensesGrossGbp).toBe(499.99);
      // Net operating profit = £2,500.00 - £499.99 = £2,000.01
      expect(ledgerIncluded.summary.netOperatingProfitGbp).toBe(2000.01);

      // Verify bridged legacy expenses mapped to canonical SA103 categories & marked read-only
      const bridgedTravel = ledgerIncluded.entries.find(
        (e) => e.id === "auto_legacy_exp_legacy_exp_1"
      );
      expect(bridgedTravel?.source).toBe("auto_consultancy_project_expense");
      expect(bridgedTravel?.categoryCode).toBe("client_travel_subsistence");
      expect(bridgedTravel?.isReadOnly).toBe(true);
      expect(bridgedTravel?.linkedLabel).toBe("Canary Wharf Structural Audit");

      // Deleting a bridged legacy project expense must be blocked read-only
      await expect(
        deleteBookkeepingEntryCommand({
          db,
          uid: "cons_1",
          entryId: "auto_legacy_exp_legacy_exp_1",
        })
      ).rejects.toThrow(/read-only/i);

      // 2) Ledger WITH legacy project expenses bridge EXCLUDED
      const ledgerExcluded = await getBookkeepingLedgerCommand({
        db,
        uid: "cons_1",
        preset: "tax_year",
        taxYear: "2026-27",
        includeLegacyProjectExpenses: false,
      });

      expect(ledgerExcluded.includeLegacyProjectExpenses).toBe(false);
      // Available count remains visible for UI toggle, while bridged entries & totals are cleanly excluded
      expect(ledgerExcluded.legacyProjectExpenseCount).toBe(2);
      expect(
        ledgerExcluded.entries.filter((e) => e.source === "auto_consultancy_project_expense")
      ).toHaveLength(0);
      expect(ledgerExcluded.summary.legacyProjectExpensesGrossGbp).toBe(0);
      expect(ledgerExcluded.summary.autoPlatformExpensesGrossGbp).toBe(99.99);
      expect(ledgerExcluded.summary.manualExpensesGrossGbp).toBe(125);
      expect(ledgerExcluded.summary.totalAllowableExpensesGrossGbp).toBe(224.99);
      expect(ledgerExcluded.summary.netOperatingProfitGbp).toBe(2275.01);

      // 3) Accountant CSV export honors includeLegacyProjectExpenses toggle cleanly
      const csvIncluded = await exportBookkeepingAccountantCsvCommand({
        db,
        uid: "cons_1",
        preset: "tax_year",
        taxYear: "2026-27",
        includeLegacyProjectExpenses: true,
      });
      expect(csvIncluded.csv).toContain("Return rail ticket to London client site");

      const csvExcluded = await exportBookkeepingAccountantCsvCommand({
        db,
        uid: "cons_1",
        preset: "tax_year",
        taxYear: "2026-27",
        includeLegacyProjectExpenses: false,
      });
      expect(csvExcluded.csv).not.toContain("Return rail ticket to London client site");
      expect(csvExcluded.csv).toContain("Annual Professional Indemnity Policy Instalment");

      // 4) Legacy `expenses` collection was NEVER mutated
      const legacyDump = db._dump("expenses");
      expect(Object.keys(legacyDump)).toEqual(["legacy_exp_1", "legacy_exp_2"]);
      expect(legacyDump.legacy_exp_1.amount).toBe(180);
      expect(legacyDump.legacy_exp_2.amount).toBe(95);
    });

    it("passes Consultancy SA103 categories into gemini-4-hydrogen receipt scanner", async () => {
      const db = createInMemoryFirestore({
        users: {
          cons_ai: {
            role: "business",
            businessLayer: "consultancy",
            companyName: "Apex Digital Strategy Ltd",
            tierId: "platinum",
            subscriptionStatus: "active",
            vatRegistered: true,
            vatNumber: "GB123456789",
          },
        },
      });

      const generateContent = vi.fn().mockResolvedValue({
        text: JSON.stringify({
          supplierName: "Figma Inc",
          entryDate: "2026-06-18",
          grossAmountGbp: 72.0,
          vatAmountGbp: 12.0,
          description: "Figma Organization Monthly Seat",
          suggestedCategoryCode: "client_software_licenses",
          receiptReference: "FG-4410",
          confidence: "high",
        }),
      });

      const draft = await scanBookkeepingReceiptWithAiCommand({
        db,
        uid: "cons_ai",
        rawBody: {
          fileBase64: "B".repeat(120),
          mimeType: "image/jpeg",
        },
        aiClient: { models: { generateContent } },
      });

      expect(generateContent).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "gemini-4-hydrogen",
          contents: expect.objectContaining({
            parts: expect.arrayContaining([
              expect.objectContaining({
                text: expect.stringContaining("client_software_licenses"),
              }),
            ]),
          }),
        })
      );
      expect(draft.supplierName).toBe("Figma Inc");
      expect(draft.suggestedCategoryCode).toBe("client_software_licenses");
      expect(draft.vatAmountGbp).toBe(12);
      expect(draft.requiresHumanReview).toBe(true);
    });
  });
});
