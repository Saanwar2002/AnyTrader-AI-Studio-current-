import { describe, it, expect, vi } from "vitest";
import {
  redeemTraderRetentionOfferServer,
  dismissTraderRetentionOfferServer,
  runAutoComplianceDispatchesIfEnabled,
  upsertMerchantPriceCatalogServer,
  lookupVerifiedMerchantPrices,
  assertPerAgentDailyGuardrail,
  recordPerAgentUsageAndFailureStatus,
  getAgentRoiAndGuardrailSummaryServer,
  executeServerAgentScan,
  updateAiAgentSettingsServer,
} from "../../src/server/aiAgentOperations.ts";
import {
  CREATE_QUOTE_SCHEMA,
  RESPOND_TO_REQUOTE_SCHEMA,
  validateQuoteCommandPayload,
} from "../../src/server/quoteCommands.ts";

vi.mock("../../src/services/geminiServer.ts", () => ({
  getGlobalAiModel: vi.fn(async () => "gemini-4-hydrogen"),
  runServerAutonomousAgentTask: vi.fn(async () => null),
  runServerMaterialsArbitrage: vi.fn(async () => ({
    items: [
      {
        id: "ai-item-1",
        materialName: "22mm Isolation Valve",
        category: "Plumbing & Heating",
        retailBenchmarkPrice: 12.0,
        bestPrice: 8.5,
        bestMerchant: "Toolstation",
        savingsAmount: 3.5,
        arbitrageOpportunityRating: "medium",
        merchants: [],
        suggestedTraderBroadcast: "Save £3.50 on 22mm valves at Toolstation.",
      },
    ],
    executiveSummary: "Benchmark + verified catalog summary",
    topSavingsCategory: "Plumbing & Heating",
    generatedAt: new Date().toISOString(),
    _telemetry: { modelUsed: "gemini-4-hydrogen", latencyMs: 110, tokensUsed: 320 },
  })),
  runServerTraderChurnPredictor: vi.fn(async () => ({
    profiles: [],
    overallRetentionHealthScore: 85,
    highRiskCount: 0,
    recommendedInterventionSummary: "All healthy",
    generatedAt: new Date().toISOString(),
    _telemetry: { modelUsed: "gemini-4-hydrogen", latencyMs: 90, tokensUsed: 210 },
  })),
  runServerDemandSurgePredictor: vi.fn(async () => ({
    forecastRegion: "UK Wide",
    activeWeatherAlert: "Clear",
    severity: "info",
    temperatureForecast: "12°C",
    impactWindow: "Next 24h",
    projectedDemandSurges: [],
    recommendedSurgeModeActive: false,
    estimatedSurgeCommissionGross: 0,
    generatedAt: new Date().toISOString(),
    _telemetry: { modelUsed: "gemini-4-hydrogen", latencyMs: 80, tokensUsed: 200 },
  })),
}));

type StoreMap = Record<string, Record<string, any>>;

function createMockDb(initial: StoreMap = {}) {
  const store: StoreMap = JSON.parse(JSON.stringify(initial));
  let autoId = 1;

  const ensureCol = (name: string) => {
    if (!store[name]) store[name] = {};
    return store[name];
  };

  const makeQuery = (
    colName: string,
    filters: Array<{ field: string; op: string; value: any }> = [],
    maxDocs?: number
  ) => {
    const queryObj: any = {
      where(field: string, op: string, value: any) {
        return makeQuery(colName, [...filters, { field, op, value }], maxDocs);
      },
      orderBy() {
        return makeQuery(colName, filters, maxDocs);
      },
      limit(n: number) {
        return makeQuery(colName, filters, n);
      },
      count() {
        return {
          async get() {
            const col = ensureCol(colName);
            const count = Object.keys(col).length;
            return { data: () => ({ count }) };
          },
        };
      },
      async get() {
        const col = ensureCol(colName);
        let entries = Object.entries(col).filter(([, data]) =>
          filters.every((f) => {
            const val = data?.[f.field];
            if (f.op === "==") return val === f.value;
            if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(val);
            if (f.op === ">=") return Number(val) >= Number(f.value);
            return true;
          })
        );
        if (typeof maxDocs === "number") entries = entries.slice(0, maxDocs);
        return {
          empty: entries.length === 0,
          size: entries.length,
          docs: entries.map(([id, data]) => ({
            id,
            exists: true,
            data: () => ({ ...data }),
          })),
        };
      },
    };
    return queryObj;
  };

  const db: any = {
    _store: store,
    collection(colName: string) {
      const col = ensureCol(colName);
      const q = makeQuery(colName);
      return {
        ...q,
        doc(docId?: string) {
          const id = docId || `auto_${autoId++}`;
          return {
            id,
            async get() {
              const exists = Object.prototype.hasOwnProperty.call(col, id);
              return { id, exists, data: () => (exists ? { ...col[id] } : undefined) };
            },
            async set(data: Record<string, any>, opts?: { merge?: boolean }) {
              col[id] = opts?.merge && col[id] ? { ...col[id], ...data } : { ...data };
            },
            async update(data: Record<string, any>) {
              col[id] = { ...(col[id] || {}), ...data };
            },
            async delete() {
              delete col[id];
            },
          };
        },
        async add(data: Record<string, any>) {
          const id = `auto_${autoId++}`;
          col[id] = { ...data };
          return { id };
        },
      };
    },
  };
  return db;
}

describe("AnyTrader Priority 2 AI Agents & BOM Material List Journey", () => {
  it("persists materialList and materialsFinalized in CreateQuote and RespondToRequote schemas while preserving labour_only scope", () => {
    const createParsed = validateQuoteCommandPayload("CreateQuote", {
      jobId: "job_101",
      amount: 320,
      quoteScope: "labor_only",
      materialsIncluded: false,
      materialList: ["15mm Copper Pipe 3m x2", "Compression Elbow 15mm x4"],
      materialsFinalized: true,
    });
    expect(createParsed.materialList).toEqual([
      "15mm Copper Pipe 3m x2",
      "Compression Elbow 15mm x4",
    ]);
    expect(createParsed.materialsFinalized).toBe(true);
    expect(createParsed.materialsIncluded).toBe(false);
    expect(createParsed.quoteScope).toBe("labor_only");

    const requoteParsed = RESPOND_TO_REQUOTE_SCHEMA.parse({
      jobId: "job_101",
      quoteId: "quote_1",
      amount: 360,
      materialList: ["15mm Copper Pipe 3m x3"],
      materialsFinalized: true,
    });
    expect(requoteParsed.materialList).toEqual(["15mm Copper Pipe 3m x3"]);
    expect(requoteParsed.materialsFinalized).toBe(true);

    expect(CREATE_QUOTE_SCHEMA.safeParse({ jobId: "j1", amount: 100, materialList: ["Solder"] }).success).toBe(true);
  });

  it("redeems a trader retention visibility boost offer, syncs public_profiles, blocks double redemption, and supports dismiss", async () => {
    const futureExpiry = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const db = createMockDb({
      users: {
        trader_1: {
          role: "tradesperson",
          activeRetentionOffer: {
            title: "14-Day Priority Visibility Boost",
            perkType: "visibility_boost",
            discountCode: "KEEP14",
            status: "active",
            expiresAt: futureExpiry,
          },
        },
        trader_2: {
          role: "tradesperson",
          bonusQuoteCredits: 2,
          activeRetentionOffer: {
            title: "5 Bonus Quote Credits",
            perkType: "bonus_quotes",
            discountCode: "QUOTES5",
            status: "active",
            expiresAt: futureExpiry,
          },
        },
        trader_3: {
          role: "tradesperson",
          activeRetentionOffer: {
            title: "2% Commission Discount",
            perkType: "commission_discount",
            discountCode: "DISC2",
            status: "active",
            expiresAt: futureExpiry,
          },
        },
      },
      public_profiles: {
        trader_1: { name: "Alpha Plumbing" },
      },
    });

    const res1 = await redeemTraderRetentionOfferServer(db, "trader_1", "KEEP14");
    expect(res1.success).toBe(true);
    expect(res1.perkType).toBe("visibility_boost");
    expect(db._store.users.trader_1.activeRetentionOffer.status).toBe("redeemed");
    expect(db._store.users.trader_1.visibilityBoostUntil).toBeTruthy();
    expect(db._store.public_profiles.trader_1.visibilityBoostUntil).toBe(
      db._store.users.trader_1.visibilityBoostUntil
    );

    // Double redeem rejected
    await expect(redeemTraderRetentionOfferServer(db, "trader_1", "KEEP14")).rejects.toThrow(
      /already been redeemed/i
    );

    // Bonus quotes perk
    const res2 = await redeemTraderRetentionOfferServer(db, "trader_2", "QUOTES5");
    expect(res2.perkType).toBe("bonus_quotes");
    expect(db._store.users.trader_2.bonusQuoteCredits).toBe(7);

    // Dismiss offer on trader_3
    await dismissTraderRetentionOfferServer(db, "trader_3");
    expect(db._store.users.trader_3.activeRetentionOffer.status).toBe("dismissed");
    await expect(redeemTraderRetentionOfferServer(db, "trader_3", "DISC2")).rejects.toThrow(
      /previously dismissed/i
    );
  });

  it("auto-dispatches compliance reminders with 7-day deduplication and optional email queue", async () => {
    const db = createMockDb({
      platform_settings: {
        ai_agent_ecosystem: {
          complianceGuardianEnabled: true,
          autoExecuteComplianceDispatches: true,
          complianceEmailAlertsEnabled: true,
        },
      },
      users: {
        landlord_1: {
          email: "landlord@example.co.uk",
          name: "Oak Estates",
        },
      },
    });

    const alerts = [
      {
        entityId: "prop_99",
        targetUserId: "landlord_1",
        entityName: "12 High St (CP12)",
        certificateType: "cp12",
        recommendedAction: "Renew Gas Safety CP12 within 5 days.",
        propertyId: "prop_99",
      },
    ];

    const first = await runAutoComplianceDispatchesIfEnabled(db, alerts);
    expect(first.dispatchedCount).toBe(1);
    expect(first.skippedCooldownCount).toBe(0);
    expect(first.emailQueuedCount).toBe(1);
    expect(Object.keys(db._store.notifications || {})).toHaveLength(1);
    expect(Object.keys(db._store.email_queue || {})).toHaveLength(1);

    // Second run within 7 days is deduped
    const second = await runAutoComplianceDispatchesIfEnabled(db, alerts);
    expect(second.dispatchedCount).toBe(0);
    expect(second.skippedCooldownCount).toBe(1);
    expect(Object.keys(db._store.notifications || {})).toHaveLength(1);
  });

  it("grounds Materials Arbitrage and BOM extraction via Admin Verified UK Merchant Price Catalog", async () => {
    const db = createMockDb({
      platform_settings: {
        ai_agent_ecosystem: {
          materialsArbitrageEnabled: true,
          perAgentDailyMaxRuns: 20,
          perAgentDailyBudgetGbp: 5,
        },
      },
    });

    const adminActor = { uid: "admin_1", email: "admin@anytrader.app", tier: "super_admin" as const };
    const saved = await upsertMerchantPriceCatalogServer(
      db,
      adminActor,
      [
        {
          materialName: "15mm Copper Pipe 3m",
          sku: "SF-42812",
          category: "Plumbing & Heating",
          merchantName: "Screwfix",
          unit: "3m length",
          tradePrice: 14.5,
          retailPrice: 19.99,
          region: "Greater Manchester",
        },
      ]
    );
    expect(saved.upsertedCount).toBe(1);

    // Verify BOM extraction lookup enriches matching BOM item
    const enrichedBom = await lookupVerifiedMerchantPrices(db, [
      { name: "15mm Copper Pipe 3m Length", quantity: 4, unitCost: 22 },
      { name: "Unlisted Custom Flange", quantity: 1, unitCost: 10 },
    ]);
    expect(enrichedBom[0].priceSource).toBe("verified_catalog");
    expect(enrichedBom[0].unitCost).toBe(14.5);
    expect(enrichedBom[0].sku).toBe("SF-42812");
    expect(enrichedBom[0].suggestedSupplier).toBe("Screwfix");
    expect(enrichedBom[1].priceSource).toBeUndefined();

    // Verify Materials Arbitrage scan surfaces verified_catalog item FIRST
    const scan = await executeServerAgentScan(
      db,
      "materials_arbitrage",
      { region: "Greater Manchester" },
      adminActor
    );
    expect(scan.data.items.length).toBeGreaterThanOrEqual(2);
    expect(scan.data.items[0].priceSource).toBe("verified_catalog");
    expect(scan.data.items[0].sku).toBe("SF-42812");
    expect(scan.data.items[0].bestPrice).toBe(14.5);
  });

  it("enforces per-agent daily run/spend caps (429), triggers security_alerts at >=3 consecutive failures, locks dispute auto-settlement to false, and computes Agent ROI summary", async () => {
    const db = createMockDb({
      platform_settings: {
        ai_agent_ecosystem: {
          perAgentDailyMaxRuns: 2,
          perAgentDailyBudgetGbp: 1.0,
        },
      },
      users: {
        t1: { activeRetentionOffer: { status: "redeemed" } },
        t2: { activeRetentionOffer: { status: "active" } },
      },
      jobs: {
        j1: { conciergeSummary: "Pre-qualified brief", quoteCount: 4 },
        j2: { conciergeSummary: "Pre-qualified brief 2", quoteCount: 2 },
      },
      merchant_price_catalog: {
        sku1: { materialName: "Pipe", tradePrice: 10, merchantName: "Screwfix" },
      },
      social_campaign_queue: {
        draft1: { headline: "Spring Boiler Check" },
      },
    });

    // Lock autoExecuteDisputeSettlements to false even if requested true
    const updated = await updateAiAgentSettingsServer(
      db,
      { uid: "admin_1", email: "admin@anytrader.app", tier: "super_admin" },
      { autoExecuteDisputeSettlements: true, perAgentDailyMaxRuns: 2, perAgentDailyBudgetGbp: 1.0 }
    );
    expect(updated.autoExecuteDisputeSettlements).toBe(false);

    // 3 consecutive failures trigger security_alerts
    await recordPerAgentUsageAndFailureStatus(db, "demand_surge", {
      success: false,
      errorMessage: "Open-Meteo timeout",
    });
    await recordPerAgentUsageAndFailureStatus(db, "demand_surge", {
      success: false,
      errorMessage: "Open-Meteo timeout",
    });
    const third = await recordPerAgentUsageAndFailureStatus(db, "demand_surge", {
      success: false,
      errorMessage: "Open-Meteo timeout",
    });
    expect(third.consecutiveFailures).toBe(3);
    expect(third.alertTriggered).toBe(true);
    expect(Object.keys(db._store.security_alerts || {})).toHaveLength(1);

    // Exceeded daily max runs (3 >= 2) rejects with TooManyRequestsError
    await expect(assertPerAgentDailyGuardrail(db, "demand_surge")).rejects.toThrow(
      /Daily run guardrail reached/i
    );

    // Real ROI & guardrail summary aggregates all metrics accurately
    const summary = await getAgentRoiAndGuardrailSummaryServer(db);
    expect(summary.roi.retentionOffersIssued).toBe(2);
    expect(summary.roi.retentionOffersRedeemed).toBe(1);
    expect(summary.roi.retentionRedemptionRatePct).toBe(50);
    expect(summary.roi.conciergeBriefedJobs).toBe(2);
    expect(summary.roi.avgQuotesOnBriefedJobs).toBe(3);
    expect(summary.roi.verifiedCatalogSkus).toBe(1);
    expect(summary.roi.queuedSocialDrafts).toBe(1);
    expect(summary.consecutiveFailureAlerts).toHaveLength(1);
    expect(summary.consecutiveFailureAlerts[0].agentType).toBe("demand_surge");
  });
});
