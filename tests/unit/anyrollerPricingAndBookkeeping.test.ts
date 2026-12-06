import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  DEFAULT_DRIVER_BOOKKEEPING_ANNUAL_PRICE_GBP,
  DEFAULT_GOLD_DRIVER_COMMISSION,
  DEFAULT_GOLD_DRIVER_MONTHLY_PRICE_GBP,
  DEFAULT_STANDARD_DRIVER_COMMISSION,
  calculateDriverNetPayoutGbp,
  calculateHmrcMileageDeduction,
  escapeCsvCell,
  evaluateDriverBookkeepingAccess,
  getUkTaxYearBounds,
  getUkTaxYearStartYearForDate,
  isDriverGoldActive,
  resolveEffectiveDriverRate,
  resolveLiveDriverPricingConfig,
} from "../../src/lib/driverPricingAndBookkeeping";
import { analyzeOfferIntelligence } from "../../src/lib/offerIntelligence";
import {
  computeAuthoritativeRideFare,
  loadRidesFareConfig,
  resolveEffectiveCommissionRate,
} from "../../src/server/rideFareCalculator";
import {
  invalidateDynamicConfigCache,
  resolveAuthoritativeLineItem,
} from "../../src/server/pricingCatalog";
import { publishPlatformPricingConfigAtomic } from "../../src/server/pricingConfigPublish";
import { buildSubscriptionLifecyclePatch } from "../../src/server/subscriptionLifecycle";
import { resolveVerifiedSubscriptionTarget } from "../../src/server/stripeSubscriptionGuards";
import { SERVER_OWNED_PROTECTED_KEYS } from "../../src/server/authorization";
import { executeDriverPayoutOrchestrationCommand } from "../../src/server/driverPayoutOrchestration";

function createMockDb(initialDocs: Record<string, Record<string, any>>) {
  const store: Record<string, Record<string, any>> = {};
  for (const [k, v] of Object.entries(initialDocs)) {
    store[k] = JSON.parse(JSON.stringify(v));
  }

  const makeDocRef = (colPath: string, docId: string) => {
    const fullPath = `${colPath}/${docId}`;
    return {
      id: docId,
      path: fullPath,
      get: async () => ({
        exists: Object.prototype.hasOwnProperty.call(store, fullPath),
        id: docId,
        data: () => (store[fullPath] ? JSON.parse(JSON.stringify(store[fullPath])) : undefined),
      }),
      set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
        if (opts?.merge && store[fullPath]) {
          store[fullPath] = { ...store[fullPath], ...JSON.parse(JSON.stringify(data)) };
        } else {
          store[fullPath] = JSON.parse(JSON.stringify(data));
        }
      },
      update: async (data: Record<string, any>) => {
        store[fullPath] = { ...(store[fullPath] || {}), ...JSON.parse(JSON.stringify(data)) };
      },
    };
  };

  const makeQuery = (colName: string, filters: Array<{ field: string; op: string; value: any }>) => ({
    where: (field: string, op: string, value: any) =>
      makeQuery(colName, [...filters, { field, op, value }]),
    limit: (_n: number) => makeQuery(colName, filters),
    get: async () => {
      const docs = Object.entries(store)
        .filter(([k, v]) => {
          if (!k.startsWith(`${colName}/`)) return false;
          return filters.every((f) => {
            if (f.op === "==") return v[f.field] === f.value;
            if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(v[f.field]);
            return true;
          });
        })
        .map(([k, v]) => {
          const id = k.slice(colName.length + 1);
          return {
            id,
            ref: makeDocRef(colName, id),
            data: () => JSON.parse(JSON.stringify(v)),
          };
        });
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });

  return {
    store,
    collection: (colName: string) => ({
      doc: (docId: string) => makeDocRef(colName, docId),
      add: async (data: Record<string, any>) => {
        const id = `auto_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        store[`${colName}/${id}`] = JSON.parse(JSON.stringify(data));
        return makeDocRef(colName, id);
      },
      where: (field: string, op: string, value: any) =>
        makeQuery(colName, [{ field, op, value }]),
    }),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (docRef: any) => docRef.get(),
        set: (docRef: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          void docRef.set(data, opts);
        },
        update: (docRef: any, data: Record<string, any>) => {
          void docRef.update(data);
        },
      };
      return fn(tx);
    },
  };
}

const ACTIVE_GOLD_DRIVER = {
  isGoldDriver: true,
  driverTier: "gold",
  driverSubscriptionId: "sub_gold_active_1",
  driverSubscriptionStatus: "active",
};

describe("AnyRoller Driver Tiers, Admin Real-Time Sync & HMRC Bookkeeping", () => {
  it("enforces owner canonical defaults (Standard 12% £0, Gold 10% £49/mo, Bookkeeping £10/yr)", () => {
    const cfg = resolveLiveDriverPricingConfig(null, null);
    expect(cfg.standardCommissionRate).toBe(DEFAULT_STANDARD_DRIVER_COMMISSION);
    expect(cfg.standardCommissionRate).toBe(0.12);
    expect(cfg.goldCommissionRate).toBe(DEFAULT_GOLD_DRIVER_COMMISSION);
    expect(cfg.goldCommissionRate).toBe(0.1);
    expect(cfg.goldMonthlyPriceGbp).toBe(DEFAULT_GOLD_DRIVER_MONTHLY_PRICE_GBP);
    expect(cfg.goldMonthlyPriceGbp).toBe(49);
    expect(cfg.driverBookkeepingAnnualPriceGbp).toBe(DEFAULT_DRIVER_BOOKKEEPING_ANNUAL_PRICE_GBP);
    expect(cfg.driverBookkeepingAnnualPriceGbp).toBe(10);
  });

  it("reads lowercase and uppercase global_tiers keys and honors newer rides overrides", () => {
    const fromLowercase = resolveLiveDriverPricingConfig(null, {
      providerModels: {
        on_demand_transport: {
          driverBookkeepingAnnualPriceGbp: 14,
          tiers: {
            standard: { commission: 0.15, fixedTripFee: 0.25 },
            gold: { price: 39, commission: 0.08, fixedTripFee: 0 },
          },
        },
      },
    });
    expect(fromLowercase.standardCommissionRate).toBe(0.15);
    expect(fromLowercase.standardFixedTripFeeGbp).toBe(0.25);
    expect(fromLowercase.goldMonthlyPriceGbp).toBe(39);
    expect(fromLowercase.goldCommissionRate).toBe(0.08);
    expect(fromLowercase.driverBookkeepingAnnualPriceGbp).toBe(14);

    const fromUppercase = resolveLiveDriverPricingConfig(null, {
      providerModels: {
        on_demand_transport: {
          tiers: {
            STANDARD: { commission: 0.14 },
            GOLD: { price: 45, commission: 0.09 },
          },
        },
      },
    });
    expect(fromUppercase.standardCommissionRate).toBe(0.14);
    expect(fromUppercase.goldMonthlyPriceGbp).toBe(45);
    expect(fromUppercase.goldCommissionRate).toBe(0.09);

    const ridesOverride = resolveLiveDriverPricingConfig(
      {
        commissionRate: 0.11,
        goldCommissionRate: 0.07,
        goldMonthlyPriceGbp: 42,
        driverBookkeepingAnnualPriceGbp: 12,
        updatedAt: "2026-12-06T12:00:00.000Z",
      },
      {
        updatedAt: "2026-12-05T12:00:00.000Z",
        providerModels: {
          on_demand_transport: {
            tiers: {
              standard: { commission: 0.15 },
              gold: { price: 49, commission: 0.1 },
            },
          },
        },
      }
    );
    expect(ridesOverride.standardCommissionRate).toBe(0.11);
    expect(ridesOverride.goldCommissionRate).toBe(0.07);
    expect(ridesOverride.goldMonthlyPriceGbp).toBe(42);
    expect(ridesOverride.driverBookkeepingAnnualPriceGbp).toBe(12);
  });

  it("applies live admin Standard & Gold commissions dynamically in backend fare calculator", async () => {
    const mockDb = createMockDb({
      "platform_config/rides": {
        baseFare: 3.5,
        distanceRate: 1.5,
        minFare: 5.0,
        commissionRate: 0.15,
        goldCommissionRate: 0.08,
        goldMonthlyPriceGbp: 39,
        driverBookkeepingAnnualPriceGbp: 12,
        fixedTripFee: 0,
        goldFixedTripFee: 0,
      },
    });

    const liveConfig = await loadRidesFareConfig(mockDb);
    expect(liveConfig.commissionRate).toBe(0.15);
    expect(liveConfig.goldCommissionRate).toBe(0.08);
    expect(liveConfig.goldMonthlyPriceGbp).toBe(39);

    const stdDriver = { driverTier: "standard", isGoldDriver: false };

    expect(resolveEffectiveCommissionRate(stdDriver, liveConfig).commissionRate).toBe(0.15);
    expect(resolveEffectiveCommissionRate(ACTIVE_GOLD_DRIVER, liveConfig).commissionRate).toBe(0.08);

    const stdFare = computeAuthoritativeRideFare({
      rideData: { distanceMiles: 10, paymentMethod: "card" },
      ridesConfig: liveConfig,
      driverData: stdDriver,
    });
    const goldFare = computeAuthoritativeRideFare({
      rideData: { distanceMiles: 10, paymentMethod: "card" },
      ridesConfig: liveConfig,
      driverData: ACTIVE_GOLD_DRIVER,
    });

    expect(stdFare.commissionRate).toBe(0.15);
    expect(goldFare.commissionRate).toBe(0.08);
    expect(goldFare.driverEarningsGbp).toBeGreaterThan(stdFare.driverEarningsGbp);
  });

  it("atomically syncs on_demand_transport edits from publishPlatformPricingConfigAtomic to platform_config/rides", async () => {
    const mockDb = createMockDb({
      "platform_config/global_tiers": { version: 1, providerModels: {} },
      "platform_config/rides": { baseFare: 3.5, distanceRate: 1.3, minFare: 5.0 },
    });

    const result = await publishPlatformPricingConfigAtomic({
      db: mockDb,
      adminUid: "admin_1",
      adminEmail: "admin@anytrader.co.uk",
      tempConfig: {
        feeTiers: [],
        businessTiers: [],
      },
      globalTiersProviderModels: {
        on_demand_transport: {
          label: "On-Demand Transport (AnyRoller)",
          driverBookkeepingAnnualPriceGbp: 15,
          tiers: {
            standard: { name: "Standard Driver", price: 0, commission: 0.14, fixedTripFee: 0.5 },
            gold: { name: "Gold Driver", price: 44, commission: 0.08, fixedTripFee: 0 },
          },
        },
      },
    });

    expect(result.success).toBe(true);
    expect(result.configVersion).toBeGreaterThanOrEqual(1);
    const syncedRides = mockDb.store["platform_config/rides"];
    expect(syncedRides.commissionRate).toBe(0.14);
    expect(syncedRides.goldCommissionRate).toBe(0.08);
    expect(syncedRides.goldMonthlyPriceGbp).toBe(44);
    expect(syncedRides.driverBookkeepingAnnualPriceGbp).toBe(15);
    expect(syncedRides.fixedTripFee).toBe(0.5);
    expect(syncedRides.goldFixedTripFee).toBe(0);
    // Preserve unrelated fare fields
    expect(syncedRides.baseFare).toBe(3.5);
  });

  it("resolves price_driver_bookkeeping (£10/yr default + admin override), rejects active Gold Drivers, and preserves AnyTrader bookkeeping (£9.99/mo)", async () => {
    const stdUserDb = createMockDb({
      "users/driver_std": { uid: "driver_std", role: "fleet_driver", driverTier: "standard" },
      "users/driver_gold": {
        uid: "driver_gold",
        role: "fleet_driver",
        ...ACTIVE_GOLD_DRIVER,
      },
      "users/trader_1": { uid: "trader_1", role: "tradesperson", tier: "payg" },
      "platform_config/rides": {
        commissionRate: 0.12,
        goldCommissionRate: 0.1,
        goldMonthlyPriceGbp: 49,
        driverBookkeepingAnnualPriceGbp: 10,
      },
    });

    const defaultBk = await resolveAuthoritativeLineItem(
      { priceId: "price_driver_bookkeeping" },
      "driver_std",
      stdUserDb
    );
    expect(defaultBk.authoritativeAmountPence).toBe(1000);
    expect(defaultBk.lineItem.price_data.recurring?.interval).toBe("year");
    expect(defaultBk.metadata.subscriptionType).toBe("driver_bookkeeping");

    // Admin overrides annual bookkeeping to £12.50/yr and Gold Driver to £45/mo
    stdUserDb.store["platform_config/rides"].driverBookkeepingAnnualPriceGbp = 12.5;
    stdUserDb.store["platform_config/rides"].goldMonthlyPriceGbp = 45;
    invalidateDynamicConfigCache(stdUserDb);

    const overriddenBk = await resolveAuthoritativeLineItem(
      { priceId: "price_driver_bookkeeping" },
      "driver_std",
      stdUserDb
    );
    expect(overriddenBk.authoritativeAmountPence).toBe(1250);

    const overriddenGold = await resolveAuthoritativeLineItem(
      { priceId: "price_driver_gold" },
      "driver_std",
      stdUserDb
    );
    expect(overriddenGold.authoritativeAmountPence).toBe(4500);
    expect(overriddenGold.lineItem.price_data.recurring?.interval).toBe("month");

    // Active Gold Drivers MUST NOT be double-charged for Driver Bookkeeping
    await expect(
      resolveAuthoritativeLineItem({ priceId: "price_driver_bookkeeping" }, "driver_gold", stdUserDb)
    ).rejects.toThrow(/already included free/i);

    // Zero regression on AnyTrader Bookkeeping Add-On (£9.99/mo)
    const anyTraderBk = await resolveAuthoritativeLineItem(
      { priceId: "price_bookkeeping_addon", metadata: { type: "bookkeeping_subscription" } },
      "trader_1",
      stdUserDb
    );
    expect(anyTraderBk.authoritativeAmountPence).toBe(999);
    expect(anyTraderBk.lineItem.price_data.recurring?.interval).toBe("month");
  });

  it("evaluates driver bookkeeping entitlement accurately for Standard, Annual Add-On, Active Gold, and Cancelled Gold", () => {
    const cfg = resolveLiveDriverPricingConfig(null, null);

    const stdLocked = evaluateDriverBookkeepingAccess({ driverTier: "standard" }, cfg);
    expect(stdLocked.isEntitled).toBe(false);
    expect(stdLocked.isGoldIncluded).toBe(false);
    expect(stdLocked.hasPaidBookkeepingAddon).toBe(false);

    const stdAnnual = evaluateDriverBookkeepingAccess(
      {
        driverTier: "standard",
        hasDriverBookkeepingAddon: true,
        driverBookkeepingSubscriptionId: "sub_bk_annual_1",
        driverBookkeepingSubscriptionStatus: "active",
      },
      cfg
    );
    expect(stdAnnual.isEntitled).toBe(true);
    expect(stdAnnual.hasPaidBookkeepingAddon).toBe(true);
    expect(stdAnnual.isGoldIncluded).toBe(false);

    const goldFree = evaluateDriverBookkeepingAccess(ACTIVE_GOLD_DRIVER, cfg);
    expect(goldFree.isEntitled).toBe(true);
    expect(goldFree.isGoldIncluded).toBe(true);

    const goldCanceled = evaluateDriverBookkeepingAccess(
      {
        ...ACTIVE_GOLD_DRIVER,
        driverSubscriptionStatus: "canceled",
      },
      cfg
    );
    expect(isDriverGoldActive({ ...ACTIVE_GOLD_DRIVER, driverSubscriptionStatus: "canceled" })).toBe(false);
    expect(goldCanceled.isEntitled).toBe(false);
    expect(goldCanceled.isGoldIncluded).toBe(false);
  });

  it("handles Stripe lifecycle patches and subscription target guards for driver_bookkeeping and gold_driver", () => {
    const activePatch = buildSubscriptionLifecyclePatch(
      "driver_bookkeeping",
      {
        id: "sub_bk_123",
        status: "active",
        cancel_at_period_end: false,
        current_period_end: 1828051200,
      },
      false
    );
    expect(activePatch.hasDriverBookkeepingAddon).toBe(true);
    expect(activePatch.driverBookkeepingSubscriptionStatus).toBe("active");

    const canceledPatch = buildSubscriptionLifecyclePatch(
      "driver_bookkeeping",
      {
        id: "sub_bk_123",
        status: "canceled",
        cancel_at_period_end: false,
        current_period_end: 1828051200,
      },
      true
    );
    expect(canceledPatch.hasDriverBookkeepingAddon).toBe(false);
    expect(canceledPatch.driverBookkeepingSubscriptionStatus).toBe("canceled");

    const goldCanceledPatch = buildSubscriptionLifecyclePatch(
      "gold_driver",
      {
        id: "sub_gold_123",
        status: "canceled",
        cancel_at_period_end: false,
        current_period_end: 1828051200,
      },
      true
    );
    expect(goldCanceledPatch.isGoldDriver).toBe(false);
    expect(goldCanceledPatch.driverTier).toBe("standard");
    expect(goldCanceledPatch.driverSubscriptionStatus).toBe("canceled");

    const verified = resolveVerifiedSubscriptionTarget({
      userData: {
        driverBookkeepingSubscriptionId: "sub_bk_123",
        driverBookkeepingSubscriptionStatus: "active",
        hasDriverBookkeepingAddon: true,
      },
      requestedType: "driver_bookkeeping",
      action: "cancel",
    });
    expect(verified.subscriptionType).toBe("driver_bookkeeping");
    expect(verified.subscriptionId).toBe("sub_bk_123");
  });

  it("updates Ride Offer Card net payout and £/hr / £/mi intelligence cleanly for Standard vs Gold rates", () => {
    const cfg = resolveLiveDriverPricingConfig(
      { commissionRate: 0.12, goldCommissionRate: 0.1, fixedTripFee: 0, goldFixedTripFee: 0 },
      null
    );
    const stdRate = resolveEffectiveDriverRate({ driverTier: "standard" }, cfg);
    const goldRate = resolveEffectiveDriverRate(ACTIVE_GOLD_DRIVER, cfg);

    const stdNet = calculateDriverNetPayoutGbp(20, stdRate);
    const goldNet = calculateDriverNetPayoutGbp(20, goldRate);
    expect(stdNet).toBe(17.6);
    expect(goldNet).toBe(18);

    const mockOffer = {
      pickupLat: 53.6458,
      pickupLng: -1.785,
      dropoffLat: 53.71,
      dropoffLng: -1.75,
      fareEstimate: 20,
      distanceMiles: 5,
      durationMinutes: 25,
    };

    const stdIntel = analyzeOfferIntelligence({
      offer: mockOffer,
      driverLat: 53.64,
      driverLng: -1.78,
      netEarningsGbp: stdNet,
    });
    const goldIntel = analyzeOfferIntelligence({
      offer: mockOffer,
      driverLat: 53.64,
      driverLng: -1.78,
      netEarningsGbp: goldNet,
    });

    expect(goldIntel.estimatedGbpPerHour).toBeGreaterThan(stdIntel.estimatedGbpPerHour);
    expect(goldIntel.estimatedGbpPerMile).toBeGreaterThan(stdIntel.estimatedGbpPerMile);
    // Gross fallback still works when netEarningsGbp is omitted
    const grossIntel = analyzeOfferIntelligence({
      offer: mockOffer,
      driverLat: 53.64,
      driverLng: -1.78,
    });
    expect(grossIntel.estimatedGbpPerHour).toBeGreaterThan(goldIntel.estimatedGbpPerHour);
  });

  it("uses live admin commission rates in batch driver payout orchestration", async () => {
    const mockDb = createMockDb({
      "platform_config/rides": {
        commissionRate: 0.15,
        goldCommissionRate: 0.08,
        fixedTripFee: 0,
        goldFixedTripFee: 0,
      },
      "users/drv_gold_live": {
        uid: "drv_gold_live",
        role: "driver",
        isDriver: true,
        ...ACTIVE_GOLD_DRIVER,
        stripeAccountId: "acct_gold_live_1",
      },
      "ride_requests/ride_gold_live": {
        id: "ride_gold_live",
        driverId: "drv_gold_live",
        assignedDriverId: "drv_gold_live",
        status: "completed",
        paymentStatus: "paid",
        paymentMethod: "card",
        payoutTransferred: false,
        payoutStatus: "pending_payout",
        stripePaymentIntentId: "pi_live_gold_1",
        finalFare: 100,
        tipAmount: 0,
      },
    });

    let transferredPence = 0;
    const stripeMock = {
      paymentIntents: {
        retrieve: async () => ({
          id: "pi_live_gold_1",
          status: "succeeded",
          amount_received: 10000,
          currency: "gbp",
        }),
      },
      accounts: {
        retrieve: async () => ({
          id: "acct_gold_live_1",
          charges_enabled: true,
          payouts_enabled: true,
        }),
      },
      transfers: {
        create: async (params: any) => {
          transferredPence = params.amount;
          return {
            id: "tr_live_gold_1",
            amount: params.amount,
            destination: params.destination,
            currency: params.currency,
            metadata: params.metadata,
          };
        },
      },
    };

    const result = await executeDriverPayoutOrchestrationCommand({
      db: mockDb,
      stripeClient: stripeMock as any,
      logger: { log: () => {}, warn: () => {}, error: () => {} },
    });

    expect(result.success).toBe(true);
    expect(result.processedCount).toBe(1);
    // £100 fare minus live 8% Gold commission = £92.00 = 9200 pence
    expect(transferredPence).toBe(9200);
  });

  it("enforces official UK Tax Year (6 Apr – 5 Apr), HMRC 45p/25p mileage math, and CSV formula sanitization", () => {
    expect(getUkTaxYearStartYearForDate(new Date(2026, 3, 5, 12, 0, 0))).toBe(2025); // 5 Apr 2026 -> 2025/26
    expect(getUkTaxYearStartYearForDate(new Date(2026, 3, 6, 12, 0, 0))).toBe(2026); // 6 Apr 2026 -> 2026/27

    const bounds = getUkTaxYearBounds(2026);
    expect(bounds.shortLabel).toBe("2026/27");
    expect(bounds.label).toContain("6 Apr 2026 – 5 Apr 2027");
    expect(bounds.startDate.getMonth()).toBe(3); // April
    expect(bounds.startDate.getDate()).toBe(6);
    expect(bounds.endDate.getFullYear()).toBe(2027);
    expect(bounds.endDate.getMonth()).toBe(3);
    expect(bounds.endDate.getDate()).toBe(5);

    const under10k = calculateHmrcMileageDeduction(2000);
    expect(under10k.first10kMiles).toBe(2000);
    expect(under10k.over10kMiles).toBe(0);
    expect(under10k.deductionGbp).toBe(900);

    const over10k = calculateHmrcMileageDeduction(12000);
    expect(over10k.first10kMiles).toBe(10000);
    expect(over10k.over10kMiles).toBe(2000);
    expect(over10k.deductionGbp).toBe(5000); // 10,000 * 0.45 (4500) + 2,000 * 0.25 (500)

    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe(`"'=CMD|' /C calc'!A0"`);
    expect(escapeCsvCell("+SUM(A1:A5)")).toBe(`"'+SUM(A1:A5)"`);
    expect(escapeCsvCell('Fuel "Shell"')).toBe(`"Fuel ""Shell"""`);
  });

  it("protects driver bookkeeping subscription fields from client mass assignment and preserves locked Driver Terminal HUD styling", () => {
    expect(SERVER_OWNED_PROTECTED_KEYS).toContain("hasDriverBookkeepingAddon");
    expect(SERVER_OWNED_PROTECTED_KEYS).toContain("driverBookkeepingSubscriptionStatus");
    expect(SERVER_OWNED_PROTECTED_KEYS).toContain("driverBookkeepingSubscriptionId");
    expect(SERVER_OWNED_PROTECTED_KEYS).toContain("proFeaturesEnabled");

    const terminalSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/driver/DriverTerminal.tsx"),
      "utf8"
    );
    expect(terminalSource).toContain("text-[#2563EB]");
    expect(terminalSource).toContain("drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]");
  });
});
