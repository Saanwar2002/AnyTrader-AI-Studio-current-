import { describe, expect, it, vi, afterEach } from "vitest";
import {
  buildBookkeepingAccountantCsv,
  calculateHmrcMileageDeduction,
  computeBookkeepingPeriodSummary,
  evaluateBookkeepingAccess,
  getUkMtdQuarterBounds,
  getUkTaxYearBounds,
  resolveBookkeepingRoleGroup,
  resolvePeriodBounds,
  resolveUkTaxYearKey,
  sanitizeBookkeepingCsvCell,
  type BookkeepingEntry,
} from "../../src/lib/bookkeepingCore";
import { estimateUkSoleTraderTaxReserve } from "../../src/lib/ukTaxEstimator";
import { SERVER_OWNED_PROTECTED_KEYS } from "../../src/server/authorization";
import { resolveAuthoritativeLineItem } from "../../src/server/pricingCatalog";
import { buildSubscriptionLifecyclePatch } from "../../src/server/subscriptionLifecycle";
import { resolveVerifiedSubscriptionTarget } from "../../src/server/stripeSubscriptionGuards";
import {
  createBookkeepingEntryCommand,
  deleteBookkeepingEntryCommand,
  exportBookkeepingAccountantCsvCommand,
  getBookkeepingLedgerCommand,
  getLiveTaxYearSummaryCommand,
  recordPlatformBillingChargeForBookkeeping,
  scanBookkeepingReceiptWithAiCommand,
  startBookkeepingTrialCommand,
} from "../../src/server/bookkeepingService";

// ---------------------------------------------------------------------------
// Minimal In-Memory Firestore Mock for Server Command Verification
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

describe("AnyTrader Bookkeeping Suite — Phase 1 (Trades & Field Services + Multi-Role Core)", () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;

  afterEach(() => {
    if (originalGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    }
  });

  // -------------------------------------------------------------------------
  // 1. Role Gating & Scope Boundary (Strictly AnyTrader; Zero AnyRoller/Homeowners)
  // -------------------------------------------------------------------------
  describe("Role Gating & Phase Isolation", () => {
    it("recognizes tradespeople and field-services businesses as Phase 1 live", () => {
      expect(resolveBookkeepingRoleGroup({ role: "tradesperson" })).toBe("trades");
      expect(
        resolveBookkeepingRoleGroup({
          role: "business",
          businessLayer: "field_services",
        })
      ).toBe("trades");

      const access = evaluateBookkeepingAccess({
        role: "tradesperson",
        tierId: "platinum",
        subscriptionStatus: "active",
      });
      expect(access.eligible).toBe(true);
      expect(access.phaseLive).toBe(true);
      expect(access.roleGroup).toBe("trades");
    });

    it("strictly blocks Homeowners and AnyRoller Drivers/Passengers", () => {
      expect(resolveBookkeepingRoleGroup({ role: "homeowner" })).toBe("ineligible");
      expect(resolveBookkeepingRoleGroup({ role: "customer" })).toBe("ineligible");
      expect(resolveBookkeepingRoleGroup({ role: "driver" })).toBe("ineligible");
      expect(resolveBookkeepingRoleGroup({ role: "fleet_driver" })).toBe("ineligible");
      expect(resolveBookkeepingRoleGroup({ role: "tradesperson", portal: "rides" })).toBe("ineligible");
      expect(resolveBookkeepingRoleGroup({ role: "tradesperson", isAnonymous: true })).toBe("ineligible");

      const driverAccess = evaluateBookkeepingAccess({
        role: "driver",
        tierId: "gold_driver",
        subscriptionStatus: "active",
      });
      expect(driverAccess.eligible).toBe(false);
      expect(driverAccess.canWrite).toBe(false);
      expect(driverAccess.lockReason).toBe("not_eligible");
    });

    it("enables all 4 AnyTrader role groups live by default while preserving admin feature-flag gating", () => {
      expect(
        resolveBookkeepingRoleGroup({ role: "business", businessLayer: "consultancy" })
      ).toBe("consultancy");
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
          businessCategory: "estate_agency",
        })
      ).toBe("agency_property");

      // Phase 2: Consultancy is LIVE by default alongside Trades & Field Services
      const consultancyPhase2Default = evaluateBookkeepingAccess({
        role: "business",
        businessLayer: "consultancy",
        tierId: "platinum",
        subscriptionStatus: "active",
      });
      expect(consultancyPhase2Default.eligible).toBe(true);
      expect(consultancyPhase2Default.phaseLive).toBe(true);
      expect(consultancyPhase2Default.isTopTierUnlimited).toBe(true);
      expect(consultancyPhase2Default.canWrite).toBe(true);

      // Phase 3: Landlords (Private & Portfolio) are LIVE by default
      const landlordPhase3Live = evaluateBookkeepingAccess({
        role: "business",
        businessLayer: "properties",
        businessCategory: "private_landlord",
        isLandlordPro: true,
        subscriptionStatus: "active",
      });
      expect(landlordPhase3Live.eligible).toBe(true);
      expect(landlordPhase3Live.phaseLive).toBe(true);
      expect(landlordPhase3Live.canStartTrial).toBe(true);
      expect(landlordPhase3Live.canSubscribeAddon).toBe(true);

      // Phase 4: Estate Agencies / Block / Commercial / Housing / Developers are LIVE by default
      const agencyLive = evaluateBookkeepingAccess({
        role: "business",
        businessLayer: "properties",
        businessCategory: "estate_agency",
        isGothamSubscriber: true,
        gothamSubscriptionStatus: "active",
      });
      expect(agencyLive.eligible).toBe(true);
      expect(agencyLive.phaseLive).toBe(true);
      expect(agencyLive.isTopTierUnlimited).toBe(true);
      expect(agencyLive.canWrite).toBe(true);

      // Admin feature-flag override can still selectively gate any role group with zero schema change
      const agencyAdminGated = evaluateBookkeepingAccess(
        {
          role: "business",
          businessLayer: "properties",
          businessCategory: "estate_agency",
          isGothamSubscriber: true,
          gothamSubscriptionStatus: "active",
        },
        {
          paidAddons: {
            bookkeeping: {
              enabledRoleGroups: ["trades", "consultancy", "landlord"],
            },
          },
        }
      );
      expect(agencyAdminGated.eligible).toBe(true);
      expect(agencyAdminGated.phaseLive).toBe(false);
      expect(agencyAdminGated.lockReason).toBe("phase_not_launched");
    });
  });

  // -------------------------------------------------------------------------
  // 2. Monetization Policy: Top Tier Free Forever vs Paid-Tier 1-Month Trial -> Archive
  // -------------------------------------------------------------------------
  describe("Tier Monetization & 30-Day Trial Lifecycle", () => {
    it("locks Free Explorer (PAYG) accounts with upgrade CTA", () => {
      const access = evaluateBookkeepingAccess({
        role: "tradesperson",
        tierId: "payg",
        subscriptionStatus: "free",
      });
      expect(access.isEntitled).toBe(false);
      expect(access.canStartTrial).toBe(false);
      expect(access.canWrite).toBe(false);
      expect(access.lockReason).toBe("upgrade_required");
    });

    it("grants Platinum Enterprise (Top Tier) unlimited free forever with zero time limit", () => {
      const access = evaluateBookkeepingAccess({
        role: "tradesperson",
        tierId: "platinum",
        subscriptionStatus: "active",
      });
      expect(access.isTopTierUnlimited).toBe(true);
      expect(access.isEntitled).toBe(true);
      expect(access.isTrial).toBe(false);
      expect(access.canWrite).toBe(true);
      expect(access.canExport).toBe(true);
      expect(access.trialEndsAt).toBeNull();
    });

    it("grants Silver/Gold/Site Visit Pro a 1-time 30-day trial that degrades to Read-Only HMRC Archive on expiry", async () => {
      const nowMs = Date.parse("2026-06-01T10:00:00.000Z");
      const db = createInMemoryFirestore({
        users: {
          trader_silver: {
            role: "tradesperson",
            name: "Apex Plumbing",
            tierId: "pro", // Silver Professional
            subscriptionStatus: "active",
          },
        },
      });

      // Before activation
      const before = evaluateBookkeepingAccess(
        db._dump("users").trader_silver,
        null,
        nowMs
      );
      expect(before.canStartTrial).toBe(true);
      expect(before.canWrite).toBe(false);
      expect(before.lockReason).toBe("trial_not_started");

      // Activate transactional 30-day trial
      const started = await startBookkeepingTrialCommand({
        db,
        uid: "trader_silver",
        nowMs,
      });
      expect(started.access.isTrial).toBe(true);
      expect(started.access.canWrite).toBe(true);
      expect(started.access.trialDaysRemaining).toBe(30);

      // Second activation attempt must be rejected (strictly 1-time per account)
      await expect(
        startBookkeepingTrialCommand({ db, uid: "trader_silver", nowMs: nowMs + 1000 })
      ).rejects.toThrow(/already been used/i);

      // Day 31 -> Read-Only HMRC Archive (view & PDF/CSV export unlocked, writes blocked)
      const day31Ms = nowMs + 31 * 24 * 60 * 60 * 1000;
      const expired = evaluateBookkeepingAccess(
        db._dump("users").trader_silver,
        null,
        day31Ms
      );
      expect(expired.isReadOnlyArchive).toBe(true);
      expect(expired.canWrite).toBe(false);
      expect(expired.canReadHistorical).toBe(true);
      expect(expired.canExport).toBe(true);
      expect(expired.lockReason).toBe("trial_expired");
    });

    it("locks bookkeepingTrial* fields inside SERVER_OWNED_PROTECTED_KEYS", () => {
      expect(SERVER_OWNED_PROTECTED_KEYS.has("bookkeepingTrialStartedAt")).toBe(true);
      expect(SERVER_OWNED_PROTECTED_KEYS.has("bookkeepingTrialEndsAt")).toBe(true);
      expect(SERVER_OWNED_PROTECTED_KEYS.has("bookkeepingTrialConsumedAt")).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 3. UK HMRC Tax Year & MTD Quarter Boundaries
  // -------------------------------------------------------------------------
  describe("UK Tax Year & MTD Quarters", () => {
    it("splits 5 April and 6 April cleanly into adjacent UK tax years", () => {
      expect(resolveUkTaxYearKey("2026-04-05")).toBe("2025-26");
      expect(resolveUkTaxYearKey("2026-04-06")).toBe("2026-27");
      expect(resolveUkTaxYearKey("2027-01-20")).toBe("2026-27");

      const bounds = getUkTaxYearBounds("2026-27");
      expect(bounds.startDate).toBe("2026-04-06");
      expect(bounds.endDate).toBe("2027-04-05");
    });

    it("computes exact HMRC MTD Q1–Q4 dates", () => {
      expect(getUkMtdQuarterBounds("2026-27", 1)).toMatchObject({
        startDate: "2026-04-06",
        endDate: "2026-07-05",
      });
      expect(getUkMtdQuarterBounds("2026-27", 4)).toMatchObject({
        startDate: "2027-01-06",
        endDate: "2027-04-05",
      });

      const monthly = resolvePeriodBounds({ preset: "monthly", yearMonth: "2026-02" });
      expect(monthly.startDate).toBe("2026-02-01");
      expect(monthly.endDate).toBe("2026-02-28");
    });
  });

  // -------------------------------------------------------------------------
  // 4. HMRC Cumulative Business Mileage Engine
  // -------------------------------------------------------------------------
  describe("HMRC Cumulative Mileage Engine", () => {
    it("calculates 45p/mi under 10k, splits cleanly across 10,000 miles, and uses 25p/mi above", () => {
      const under = calculateHmrcMileageDeduction({
        vehicleType: "car_van",
        singleWayMiles: 25,
        isRoundTrip: true,
        cumulativeTaxYearMilesBefore: 100,
      });
      expect(under.effectiveMiles).toBe(50);
      expect(under.deductionGbp).toBe(22.5);

      // Straddles 10,000-mile boundary: 50mi @ 45p (£22.50) + 50mi @ 25p (£12.50) = £35.00
      const straddle = calculateHmrcMileageDeduction({
        vehicleType: "car_van",
        singleWayMiles: 100,
        isRoundTrip: false,
        cumulativeTaxYearMilesBefore: 9950,
      });
      expect(straddle.milesAtHighRate).toBe(50);
      expect(straddle.milesAtLowRate).toBe(50);
      expect(straddle.deductionGbp).toBe(35);

      const over = calculateHmrcMileageDeduction({
        vehicleType: "car_van",
        singleWayMiles: 40,
        isRoundTrip: false,
        cumulativeTaxYearMilesBefore: 10200,
      });
      expect(over.deductionGbp).toBe(10);

      const moto = calculateHmrcMileageDeduction({
        vehicleType: "motorcycle",
        singleWayMiles: 50,
        isRoundTrip: false,
        cumulativeTaxYearMilesBefore: 15000,
      });
      expect(moto.deductionGbp).toBe(12);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Auto-Synced Platform Income + Auto-Synced AnyTrader Platform Expenses
  //    + Manual Income w/ Notes + Live TradeOS Tax Reserve Sync
  // -------------------------------------------------------------------------
  describe("Auto-Sync Platform Income, Platform Fees & Manual CRUD", () => {
    it("auto-syncs paid invoices, escrow commissions, subscriptions, add-ons, and recurring Stripe renewals with zero double-deduction", async () => {
      const db = createInMemoryFirestore({
        users: {
          trader_plat: {
            role: "tradesperson",
            companyName: "Oakridge Electrical Ltd",
            tierId: "platinum",
            subscriptionStatus: "active",
            vatRegistered: false,
          },
        },
        invoices: {
          INV_job_101: {
            traderId: "trader_plat",
            status: "paid",
            invoiceNumber: "INV-101",
            customerName: "Sarah Jenkins",
            jobTitle: "Consumer Unit Upgrade",
            subtotal: 1000,
            vatAmount: 0,
            totalAmount: 1000,
            paidAt: "2026-06-10T12:00:00.000Z",
          },
          INV_sv_202: {
            traderId: "trader_plat",
            source: "site_visit",
            status: "paid",
            invoiceNumber: "SV-0009",
            customerName: "Private Client Ltd",
            jobTitle: "Emergency Lighting Test",
            subtotal: 400,
            vatAmount: 0,
            totalAmount: 400,
            paidAt: "2026-06-14T15:00:00.000Z",
          },
        },
        financial_ledger: {
          led_1: {
            payeeId: "trader_plat",
            jobId: "job_101",
            type: "ESCROW_RELEASE",
            status: "completed",
            platformFee: 12000, // £120.00 (12% escrow commission on £1,000 gross)
            createdAt: "2026-06-10T12:05:00.000Z",
          },
        },
        payment_intents: {
          pi_sub_1: {
            userId: "trader_plat",
            status: "completed",
            amountPence: 5900, // £59.00 Platinum checkout
            tierName: "Platinum Enterprise",
            createdAt: "2026-06-01T08:00:00.000Z",
          },
          pi_boost_1: {
            userId: "trader_plat",
            status: "completed",
            amountPence: 499, // £4.99 Emergency Boost
            tierName: "Emergency Boost",
            createdAt: "2026-06-12T09:00:00.000Z",
          },
          pi_refunded: {
            userId: "trader_plat",
            status: "completed",
            refunded: true,
            amountPence: 2500, // Refunded dispute stake MUST NOT count as expense
            tierName: "Dispute Mediation Stake",
            createdAt: "2026-06-13T09:00:00.000Z",
          },
        },
      });

      // Record a recurring monthly Stripe subscription renewal via webhook helper
      await recordPlatformBillingChargeForBookkeeping({
        db,
        ownerUid: "trader_plat",
        stripeInvoiceId: "in_renewal_july_2026",
        stripeSubscriptionId: "sub_plat_123",
        amountPence: 5900,
        chargeType: "platinum",
        description: "AnyTrader Platinum Enterprise Renewal",
        paidAtIso: "2026-07-01T08:00:00.000Z",
      });

      // Add manual off-platform income with rich notes
      const incRes = await createBookkeepingEntryCommand({
        db,
        uid: "trader_plat",
        rawBody: {
          entryType: "income",
          entryDate: "2026-06-18",
          counterpartyName: "Mr Patel",
          description: "EV Charger Installation",
          notes: "Paid via BACS ref EV-774; customer referred by neighbour on High St",
          categoryCode: "private_job_cash_bank",
          grossAmountGbp: 600,
          vatAmountGbp: 100, // Non-VAT trader: server MUST force VAT to 0
          paymentMethod: "bank_transfer",
        },
      });
      expect(incRes.entry.vatAmountGbp).toBe(0);
      expect(incRes.entry.notes).toContain("BACS ref EV-774");

      // Add manual materials expense + mileage
      const expRes = await createBookkeepingEntryCommand({
        db,
        uid: "trader_plat",
        rawBody: {
          entryType: "expense",
          entryDate: "2026-06-09",
          counterpartyName: "Screwfix Trade",
          description: "18th Edition RCBO Consumer Unit",
          categoryCode: "materials_stock",
          grossAmountGbp: 250,
          paymentMethod: "card",
          receiptStoragePath: "bookkeeping/trader_plat/draft1/receipt.jpg",
        },
      });
      expect(expRes.entry.grossAmountGbp).toBe(250);

      // Cross-tenant receipt path MUST be rejected
      await expect(
        createBookkeepingEntryCommand({
          db,
          uid: "trader_plat",
          rawBody: {
            entryType: "expense",
            entryDate: "2026-06-09",
            counterpartyName: "Screwfix",
            description: "Stolen Path Attempt",
            categoryCode: "materials_stock",
            grossAmountGbp: 50,
            receiptStoragePath: "bookkeeping/other_trader/draft1/receipt.jpg",
          },
        })
      ).rejects.toThrow(/private bookkeeping storage folder/i);

      await createBookkeepingEntryCommand({
        db,
        uid: "trader_plat",
        rawBody: {
          entryType: "mileage",
          entryDate: "2026-06-10",
          vehicleType: "car_van",
          originLabel: "Workshop",
          destinationLabel: "SW1A Job Site",
          singleWayMiles: 20,
          isRoundTrip: true, // 40 miles @ 45p = £18.00
        },
      });

      const ledger = await getBookkeepingLedgerCommand({
        db,
        uid: "trader_plat",
        preset: "tax_year",
        taxYear: "2026-27",
      });

      // Gross Income = £1,000 (platform) + £400 (site visit) + £600 (manual) = £2,000.00
      expect(ledger.summary.autoPlatformIncomeGrossGbp).toBe(1400);
      expect(ledger.summary.manualIncomeGrossGbp).toBe(600);
      expect(ledger.summary.totalIncomeGrossGbp).toBe(2000);

      // Auto Platform Expenses = £120 (commission) + £59 (checkout) + £4.99 (boost) + £59 (renewal) = £242.99
      // (Refunded £25 mediation stake excluded)
      expect(ledger.summary.autoPlatformExpensesGrossGbp).toBe(242.99);
      expect(ledger.summary.manualExpensesGrossGbp).toBe(250);
      expect(ledger.summary.mileageTotalMiles).toBe(40);
      expect(ledger.summary.mileageTotalDeductionGbp).toBe(18);
      expect(ledger.summary.totalAllowableExpensesGrossGbp).toBe(510.99);

      // Net Operating Profit = £2,000.00 - £510.99 = £1,489.01
      expect(ledger.summary.netOperatingProfitGbp).toBe(1489.01);

      // Auto-synced entries cannot be deleted manually
      await expect(
        deleteBookkeepingEntryCommand({
          db,
          uid: "trader_plat",
          entryId: "auto_inv_INV_job_101",
        })
      ).rejects.toThrow(/read-only/i);

      // Live TradeOS Tax Summary returns exact UK Tax Year totals
      const liveTax = await getLiveTaxYearSummaryCommand({
        db,
        uid: "trader_plat",
        nowMs: Date.parse("2026-07-10T10:00:00.000Z"),
      });
      expect(liveTax.taxYearKey).toBe("2026-27");
      expect(liveTax.totalIncomeGbp).toBe(2000);
      expect(liveTax.totalAllowableExpensesGbp).toBe(510.99);
      expect(liveTax.autoPlatformExpensesGbp).toBe(242.99);

      // Live Tax Reserve Estimator switches cleanly between Actual and Estimated %
      const actualEst = estimateUkSoleTraderTaxReserve({
        grossPaidGbp: 50000,
        actualExpensesGbp: 12000,
      });
      expect(actualEst.expenseMode).toBe("actual");
      expect(actualEst.estimatedExpensesGbp).toBe(12000);
      expect(actualEst.estimatedTaxableProfitGbp).toBe(38000);

      const pctEst = estimateUkSoleTraderTaxReserve({
        grossPaidGbp: 50000,
        expenseRatioPct: 20,
      });
      expect(pctEst.expenseMode).toBe("estimated");
      expect(pctEst.estimatedExpensesGbp).toBe(10000);
    });
  });

  // -------------------------------------------------------------------------
  // 6. Agency Operating vs Client Disbursement Separation & CSV Formula Safety
  // -------------------------------------------------------------------------
  describe("Agency Disbursement Math & Formula-Safe Accountant CSV", () => {
    it("strictly excludes client_disbursement expenses from Operating P&L and Agency Input VAT", () => {
      const entries: BookkeepingEntry[] = [
        {
          id: "inc_1",
          ownerUid: "agency_1",
          roleGroup: "agency_property",
          entryType: "income",
          source: "manual",
          isAutoSynced: false,
          isReadOnly: false,
          taxYear: "2026-27",
          entryDate: "2026-06-05",
          counterpartyName: "Landlord Holdings",
          description: "Monthly Management Commission",
          categoryCode: "agency_commission_fee",
          grossAmountGbp: 1200,
          vatAmountGbp: 200,
          netAmountGbp: 1000,
          paymentMethod: "bank_transfer",
          isAllowableForTax: true,
          accountingTreatment: "agency_operating",
          rechargeStatus: "na",
          linkType: "general",
        },
        {
          id: "exp_op",
          ownerUid: "agency_1",
          roleGroup: "agency_property",
          entryType: "expense",
          source: "manual",
          isAutoSynced: false,
          isReadOnly: false,
          taxYear: "2026-27",
          entryDate: "2026-06-06",
          counterpartyName: "Rightmove Portal",
          description: "Agency Portal Subscription",
          categoryCode: "platform_marketing",
          grossAmountGbp: 360,
          vatAmountGbp: 60,
          netAmountGbp: 300,
          paymentMethod: "card",
          isAllowableForTax: true,
          accountingTreatment: "agency_operating",
          rechargeStatus: "na",
          linkType: "general",
        },
        {
          id: "exp_disb",
          ownerUid: "agency_1",
          roleGroup: "agency_property",
          entryType: "expense",
          source: "manual",
          isAutoSynced: false,
          isReadOnly: false,
          taxYear: "2026-27",
          entryDate: "2026-06-08",
          counterpartyName: "Gas Safe Plumber",
          description: "=HYPERLINK(\"http://evil\",\"Boiler Repair\")",
          notes: "+cmd|' /C calc'!A0",
          categoryCode: "property_repairs",
          grossAmountGbp: 600,
          vatAmountGbp: 100,
          netAmountGbp: 500,
          paymentMethod: "bank_transfer",
          isAllowableForTax: true,
          accountingTreatment: "client_disbursement",
          rechargeStatus: "pending",
          linkType: "property",
        },
      ];

      const summary = computeBookkeepingPeriodSummary(entries, {
        isVatRegistered: true,
      });

      // Operating P&L: £1,000 net income - £300 net agency expense = £700 net profit
      // Client disbursement (£600 / £100 VAT) MUST NOT reduce Operating Profit or inflate Agency Input VAT!
      expect(summary.totalAllowableExpensesNetGbp).toBe(300);
      expect(summary.netOperatingProfitGbp).toBe(700);
      expect(summary.vatSummary.outputVatGbp).toBe(200);
      expect(summary.vatSummary.inputVatGbp).toBe(60);
      expect(summary.vatSummary.netVatPayableGbp).toBe(140);
      expect(summary.clientDisbursementsTotalGbp).toBe(600);
      expect(summary.clientDisbursementsPendingGbp).toBe(600);

      // CSV neutralizes formula injection prefixes
      expect(sanitizeBookkeepingCsvCell("=SUM(A1:A5)")).toBe("'=SUM(A1:A5)");
      expect(sanitizeBookkeepingCsvCell("+1+1")).toBe("'+1+1");
      expect(sanitizeBookkeepingCsvCell("-2+3")).toBe("'-2+3");
      expect(sanitizeBookkeepingCsvCell("@evil")).toBe("'@evil");

      const csv = buildBookkeepingAccountantCsv({
        entries,
        summary,
        periodLabel: "UK Tax Year 2026/27",
        businessName: "Mayfair Lettings Ltd",
        isVatRegistered: true,
        includeDisbursementColumns: true,
      });
      expect(csv).toContain("'=HYPERLINK");
      expect(csv).toContain("'+cmd|");
      expect(csv).toContain("CLIENT_DISBURSEMENT");
      expect(csv).toContain("Client Disbursements (Excluded from Operating P&L): £600.00");
    });
  });

  // -------------------------------------------------------------------------
  // 7. Server-Side AI Receipt Scanner (`gemini-4-hydrogen`) + Honest 503 Guard
  // -------------------------------------------------------------------------
  describe("AI Receipt Scanner & Export Endpoint Command", () => {
    it("extracts structured draft fields via gemini-4-hydrogen and enforces zero VAT for non-VAT traders", async () => {
      const db = createInMemoryFirestore({
        users: {
          trader_ai: {
            role: "tradesperson",
            companyName: "Spark Pro Electrical",
            tierId: "platinum",
            subscriptionStatus: "active",
            vatRegistered: false,
          },
        },
      });

      const generateContent = vi.fn().mockResolvedValue({
        text: JSON.stringify({
          supplierName: "Toolstation Ltd",
          entryDate: "2026-06-15",
          grossAmountGbp: 84.6,
          vatAmountGbp: 14.1,
          description: "Wago Connectors & Twin Earth Cable",
          suggestedCategoryCode: "materials_stock",
          receiptReference: "TS-98231",
          confidence: "high",
        }),
      });

      const draft = await scanBookkeepingReceiptWithAiCommand({
        db,
        uid: "trader_ai",
        rawBody: {
          fileBase64: "A".repeat(120),
          mimeType: "image/jpeg",
        },
        aiClient: { models: { generateContent } },
      });

      expect(generateContent).toHaveBeenCalledWith(
        expect.objectContaining({ model: "gemini-4-hydrogen" })
      );
      expect(draft.supplierName).toBe("Toolstation Ltd");
      expect(draft.grossAmountGbp).toBe(84.6);
      expect(draft.vatAmountGbp).toBe(0); // Forced 0 for non-VAT trader
      expect(draft.suggestedCategoryCode).toBe("materials_stock");
      expect(draft.requiresHumanReview).toBe(true);
    });

    it("returns honest 503 error when GEMINI_API_KEY is missing instead of fabricating data", async () => {
      delete process.env.GEMINI_API_KEY;
      const db = createInMemoryFirestore({
        users: {
          trader_ai: {
            role: "tradesperson",
            tierId: "platinum",
            subscriptionStatus: "active",
          },
        },
      });

      await expect(
        scanBookkeepingReceiptWithAiCommand({
          db,
          uid: "trader_ai",
          rawBody: {
            fileBase64: "A".repeat(120),
            mimeType: "image/jpeg",
          },
        })
      ).rejects.toMatchObject({ statusCode: 503 });
    });

    it("allows Read-Only HMRC Archive expired-trial accounts to export CSV while blocking new writes", async () => {
      const db = createInMemoryFirestore({
        users: {
          trader_exp: {
            role: "tradesperson",
            name: "Dave Builder",
            tierId: "pro",
            subscriptionStatus: "active",
            bookkeepingTrialStartedAt: "2026-01-01T00:00:00.000Z",
            bookkeepingTrialEndsAt: "2026-01-31T00:00:00.000Z",
            bookkeepingTrialConsumedAt: "2026-01-01T00:00:00.000Z",
            bookkeepingHasRecords: true,
          },
        },
      });

      const nowMs = Date.parse("2026-06-15T00:00:00.000Z");

      // Write blocked
      await expect(
        createBookkeepingEntryCommand({
          db,
          uid: "trader_exp",
          rawBody: {
            entryType: "expense",
            entryDate: "2026-06-15",
            counterpartyName: "Jewson",
            description: "Sand & Cement",
            categoryCode: "materials_stock",
            grossAmountGbp: 45,
          },
        })
      ).rejects.toThrow(/trial has ended/i);

      // Export still allowed for HMRC compliance
      const exported = await exportBookkeepingAccountantCsvCommand({
        db,
        uid: "trader_exp",
        preset: "tax_year",
        taxYear: "2026-27",
        nowMs,
      });
      expect(exported.filename).toContain("AnyTrader_Accountant_Pack_2026-04-06_to_2027-04-05.csv");
      expect(exported.csv).toContain("ACCOUNTANT PACK SUMMARY,Dave Builder");
    });
  });

  // -------------------------------------------------------------------------
  // 8. Standalone £9.99/mo Bookkeeping Add-On & Site Visit Team Free Inclusion
  // -------------------------------------------------------------------------
  describe("£9.99/mo Standalone Bookkeeping Add-On & Site Visit Team Free Inclusion", () => {
    it("includes Bookkeeping free forever for active Site Visit Team (£79/mo) even on Free Explorer main tier", () => {
      const access = evaluateBookkeepingAccess({
        role: "tradesperson",
        tierId: "payg",
        subscriptionStatus: "free",
        hasSiteVisitAddon: true,
        siteVisitPlan: "team",
        siteVisitStatus: "active",
      });

      expect(access.eligible).toBe(true);
      expect(access.isTopTierUnlimited).toBe(true);
      expect(access.includedVia).toBe("site_visit_team");
      expect(access.isEntitled).toBe(true);
      expect(access.canWrite).toBe(true);
      expect(access.canExport).toBe(true);
      expect(access.canSubscribeAddon).toBe(false);
    });

    it("grants Site Visit Solo (£19/mo) and Site Visit Pro (£39/mo) the 1-month trial plus £9.99/mo add-on option", () => {
      for (const plan of ["solo", "pro"] as const) {
        const beforeAddon = evaluateBookkeepingAccess({
          role: "tradesperson",
          tierId: "payg",
          subscriptionStatus: "free",
          hasSiteVisitAddon: true,
          siteVisitPlan: plan,
          siteVisitStatus: "active",
        });

        expect(beforeAddon.isTopTierUnlimited).toBe(false);
        expect(beforeAddon.isPaidMiddleOrBottomTier).toBe(true);
        expect(beforeAddon.canStartTrial).toBe(true);
        expect(beforeAddon.canSubscribeAddon).toBe(true);
        expect(beforeAddon.monthlyAddonPriceGbp).toBe(9.99);

        const withAddon = evaluateBookkeepingAccess({
          role: "tradesperson",
          tierId: "payg",
          subscriptionStatus: "free",
          hasSiteVisitAddon: true,
          siteVisitPlan: plan,
          siteVisitStatus: "active",
          hasBookkeepingAddon: true,
          bookkeepingSubscriptionStatus: "active",
        });

        expect(withAddon.hasPaidAddonSubscription).toBe(true);
        expect(withAddon.isEntitled).toBe(true);
        expect(withAddon.canWrite).toBe(true);
        expect(withAddon.canExport).toBe(true);
        expect(withAddon.canSubscribeAddon).toBe(false);
      }
    });

    it("allows Free Explorer accounts to subscribe directly for £9.99/mo and unlocks full write/export access", () => {
      const freeLocked = evaluateBookkeepingAccess({
        role: "tradesperson",
        tierId: "payg",
        subscriptionStatus: "free",
      });
      expect(freeLocked.canSubscribeAddon).toBe(true);
      expect(freeLocked.monthlyAddonPriceGbp).toBe(9.99);
      expect(freeLocked.canWrite).toBe(false);

      const freeWithAddon = evaluateBookkeepingAccess({
        role: "tradesperson",
        tierId: "payg",
        subscriptionStatus: "free",
        hasBookkeepingAddon: true,
        bookkeepingSubscriptionStatus: "active",
      });
      expect(freeWithAddon.hasPaidAddonSubscription).toBe(true);
      expect(freeWithAddon.canWrite).toBe(true);
      expect(freeWithAddon.canExport).toBe(true);
      expect(freeWithAddon.canSubscribeAddon).toBe(false);
    });

    it("resolves server-authoritative £9.99/mo checkout, honors admin price override, blocks ineligible roles, and rejects Platinum/Site Visit Team double-billing", async () => {
      const db = createInMemoryFirestore({
        users: {
          trader_sv_pro: {
            role: "tradesperson",
            tierId: "payg",
            subscriptionStatus: "free",
            hasSiteVisitAddon: true,
            siteVisitPlan: "pro",
            siteVisitStatus: "active",
          },
          trader_plat: {
            role: "tradesperson",
            tierId: "platinum",
            subscriptionStatus: "active",
          },
          trader_sv_team: {
            role: "tradesperson",
            tierId: "payg",
            subscriptionStatus: "free",
            hasSiteVisitAddon: true,
            siteVisitPlan: "team",
            siteVisitStatus: "active",
          },
          driver_user: {
            role: "driver",
            tierId: "gold_driver",
            subscriptionStatus: "active",
          },
          homeowner_user: {
            role: "homeowner",
          },
        },
      });

      // Site Visit Pro trader resolves authoritative 999p (ignores client tampered amount)
      const resolved = await resolveAuthoritativeLineItem(
        { priceId: "price_bookkeeping_addon", amount: 1 },
        "trader_sv_pro",
        db
      );
      expect(resolved.mode).toBe("subscription");
      expect(resolved.isClientMoney).toBe(false);
      expect(resolved.authoritativeAmountPence).toBe(999);
      expect(resolved.metadata.type).toBe("bookkeeping_subscription");
      expect(resolved.metadata.subscriptionType).toBe("bookkeeping");

      // Platinum Enterprise rejected with 400 (already included free)
      await expect(
        resolveAuthoritativeLineItem(
          { priceId: "price_bookkeeping_addon" },
          "trader_plat",
          db
        )
      ).rejects.toMatchObject({ statusCode: 400 });

      // Site Visit Team rejected with 400 (already included free)
      await expect(
        resolveAuthoritativeLineItem(
          { priceId: "price_bookkeeping_addon" },
          "trader_sv_team",
          db
        )
      ).rejects.toMatchObject({ statusCode: 400 });

      // AnyRoller driver & Homeowner rejected with 403
      await expect(
        resolveAuthoritativeLineItem(
          { priceId: "price_bookkeeping_addon" },
          "driver_user",
          db
        )
      ).rejects.toMatchObject({ statusCode: 403 });

      await expect(
        resolveAuthoritativeLineItem(
          { priceId: "price_bookkeeping_addon" },
          "homeowner_user",
          db
        )
      ).rejects.toMatchObject({ statusCode: 403 });

      // Admin dynamic price override respected (fresh DB instance so 5s config cache reads override)
      const overrideDb = createInMemoryFirestore({
        platform_config: {
          global: {
            paidAddons: {
              bookkeeping: {
                monthlyAddonPriceGbp: 12.5,
              },
            },
          },
        },
        users: {
          trader_sv_pro: {
            role: "tradesperson",
            tierId: "payg",
            subscriptionStatus: "free",
            hasSiteVisitAddon: true,
            siteVisitPlan: "pro",
            siteVisitStatus: "active",
          },
        },
      });
      const overridden = await resolveAuthoritativeLineItem(
        { priceId: "price_bookkeeping_addon" },
        "trader_sv_pro",
        overrideDb
      );
      expect(overridden.authoritativeAmountPence).toBe(1250);
    });

    it("locks bookkeeping subscription fields in SERVER_OWNED_PROTECTED_KEYS and handles Stripe lifecycle & guard resolution", () => {
      expect(SERVER_OWNED_PROTECTED_KEYS.has("hasBookkeepingAddon")).toBe(true);
      expect(SERVER_OWNED_PROTECTED_KEYS.has("bookkeepingSubscriptionStatus")).toBe(true);
      expect(SERVER_OWNED_PROTECTED_KEYS.has("bookkeepingStripeSubscriptionId")).toBe(true);

      const activePatch = buildSubscriptionLifecyclePatch("bookkeeping", {
        status: "active",
        cancel_at_period_end: false,
        current_period_end: 1800000000,
      });
      expect(activePatch.hasBookkeepingAddon).toBe(true);
      expect(activePatch.bookkeepingSubscriptionStatus).toBe("active");
      expect(activePatch.bookkeepingCancelAtPeriodEnd).toBe(false);

      const canceledPatch = buildSubscriptionLifecyclePatch(
        "bookkeeping",
        { status: "canceled", cancel_at_period_end: true },
        true
      );
      expect(canceledPatch.hasBookkeepingAddon).toBe(false);
      expect(canceledPatch.bookkeepingSubscriptionStatus).toBe("canceled");

      const verifiedTarget = resolveVerifiedSubscriptionTarget({
        userData: {
          bookkeepingStripeSubscriptionId: "sub_bk_123",
          bookkeepingSubscriptionStatus: "active",
          bookkeepingCancelAtPeriodEnd: false,
        },
        requestedType: "bookkeeping",
        action: "cancel",
      });
      expect(verifiedTarget.subscriptionType).toBe("bookkeeping");
      expect(verifiedTarget.subscriptionId).toBe("sub_bk_123");
    });

    it("auto-records £9.99/mo Bookkeeping add-on renewals under Software, Subscriptions & Platform Tools", async () => {
      const db = createInMemoryFirestore({
        users: {
          trader_bk_addon: {
            role: "tradesperson",
            name: "Bright Spark Heating",
            tierId: "pro",
            subscriptionStatus: "active",
            hasBookkeepingAddon: true,
            bookkeepingSubscriptionStatus: "active",
          },
        },
      });

      await recordPlatformBillingChargeForBookkeeping({
        db,
        ownerUid: "trader_bk_addon",
        stripeInvoiceId: "in_bk_addon_001",
        stripeSubscriptionId: "sub_bk_123",
        amountPence: 999,
        chargeType: "bookkeeping",
        description: "AnyTrader Bookkeeping Add-On Renewal",
        paidAtIso: "2026-08-01T09:00:00.000Z",
      });

      const ledger = await getBookkeepingLedgerCommand({
        db,
        uid: "trader_bk_addon",
        preset: "tax_year",
        taxYear: "2026-27",
      });

      const addonEntry = ledger.entries.find(
        (entry) => entry.sourceRefId === "in_bk_addon_001"
      );
      expect(addonEntry).toBeDefined();
      expect(addonEntry?.grossAmountGbp).toBe(9.99);
      expect(addonEntry?.categoryCode).toBe("software_subscriptions");
      expect(addonEntry?.isAutoSynced).toBe(true);
    });
  });
});
