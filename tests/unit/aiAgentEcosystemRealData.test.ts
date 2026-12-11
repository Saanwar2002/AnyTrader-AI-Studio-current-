import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  CANONICAL_AI_AGENT_TOGGLE_KEYS,
  getAiAgentSettingsServer,
  isAiAgentEnabledServer,
  updateAiAgentSettingsServer,
  collectRealTraderActivityStats,
  executeServerAgentScan,
  executeServerAgentAction,
  executeSentinelMitigationServer,
} from "../../src/server/aiAgentOperations.ts";
import {
  calculateAiAgentsTelemetry,
  calculateFlashDealsTelemetry,
} from "../../src/services/adminAnalyticsService.ts";

vi.mock("../../src/services/geminiServer.ts", () => ({
  getGlobalAiModel: vi.fn(async () => "gemini-4-hydrogen"),
  runServerAutonomousAgentTask: vi.fn(async (taskType: string) => {
    if (taskType === "cfo_financial_suggestions") {
      return [
        {
          category: "Monetization",
          impact: "high",
          suggestion: "Promote annual Gotham SaaS billing to improve cashflow.",
          potentialMonthlySavings: "+£450 ARR",
        },
      ];
    }
    if (taskType === "dispute_mediator_refine") {
      return {
        traderPayout: 300,
        customerRefund: 100,
        actionRequired: "Partial refund for snagging work.",
        rationale: "UK Consumer Rights Act 2015 Section 49.",
      };
    }
    if (taskType === "compliance_guardian_refine") {
      return { refinedAction: "Issue 7-day Gas Safe renewal notice immediately." };
    }
    if (taskType === "lead_concierge_summarize") {
      return { conciergeSummary: "Worcester Bosch combi leak; emergency plumber required." };
    }
    if (taskType === "sentinel_evaluate_users") {
      return [];
    }
    if (taskType === "growth_generate_campaigns") {
      return [
        {
          platform: "LinkedIn",
          headline: "Live UK Plumbing Surge",
          bodyText: "Verified engineers available now.",
          callToAction: "Post Job",
          targetAudience: "Homeowners",
          hashtags: ["#AnyTrader"],
          suggestedImagePrompt: "UK engineer",
        },
      ];
    }
    return null;
  }),
  runServerMaterialsArbitrage: vi.fn(async () => ({
    items: [],
    executiveSummary: "Benchmark summary",
    topSavingsCategory: "Plumbing",
    generatedAt: new Date().toISOString(),
    _telemetry: { modelUsed: "gemini-4-hydrogen", latencyMs: 120, tokensUsed: 410 },
  })),
  runServerTraderChurnPredictor: vi.fn(async () => ({
    profiles: [],
    overallRetentionHealthScore: 82,
    highRiskCount: 1,
    recommendedInterventionSummary: "Target inactive traders.",
    generatedAt: new Date().toISOString(),
    _telemetry: { modelUsed: "gemini-4-hydrogen", latencyMs: 180, tokensUsed: 520 },
  })),
  runServerDemandSurgePredictor: vi.fn(async () => ({
    forecastRegion: "Greater Manchester",
    activeWeatherAlert: "Live UK Seasonal Conditions",
    severity: "info",
    temperatureForecast: "11°C",
    impactWindow: "Next 24h",
    projectedDemandSurges: [],
    recommendedSurgeModeActive: false,
    estimatedSurgeCommissionGross: 240,
    generatedAt: new Date().toISOString(),
    _telemetry: { modelUsed: "gemini-4-hydrogen", latencyMs: 150, tokensUsed: 380 },
  })),
}));

type StoreMap = Record<string, Record<string, any>>;

function createInMemoryFirestore(initial: StoreMap = {}, quotesGroup: Array<Record<string, any>> = []) {
  const store: StoreMap = JSON.parse(JSON.stringify(initial));
  let autoIdCounter = 1;

  const ensureCol = (name: string) => {
    if (!store[name]) store[name] = {};
    return store[name];
  };

  const makeQuery = (colName: string, filters: Array<{ field: string; op: string; value: any }> = [], maxDocs?: number) => {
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
      async get() {
        const col = ensureCol(colName);
        let entries = Object.entries(col).filter(([, data]) => {
          return filters.every((f) => {
            const val = data?.[f.field];
            if (f.op === "==") return val === f.value;
            if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(val);
            if (f.op === ">=") return Number(val) >= Number(f.value);
            return true;
          });
        });
        if (typeof maxDocs === "number") {
          entries = entries.slice(0, maxDocs);
        }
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
      const q = makeQuery(colName);
      return {
        ...q,
        doc(docId?: string) {
          const id = docId || `auto_${autoIdCounter++}`;
          return {
            id,
            async get() {
              const col = ensureCol(colName);
              const exists = Object.prototype.hasOwnProperty.call(col, id);
              return {
                id,
                exists,
                data: () => (exists ? { ...col[id] } : undefined),
              };
            },
            async set(payload: Record<string, any>, opts?: { merge?: boolean }) {
              const col = ensureCol(colName);
              col[id] = opts?.merge ? { ...(col[id] || {}), ...payload } : { ...payload };
            },
            async update(payload: Record<string, any>) {
              const col = ensureCol(colName);
              col[id] = { ...(col[id] || {}), ...payload };
            },
          };
        },
        async add(payload: Record<string, any>) {
          const id = `auto_${autoIdCounter++}`;
          const col = ensureCol(colName);
          col[id] = { ...payload };
          return { id };
        },
      };
    },
    collectionGroup(groupName: string) {
      return {
        limit(n: number) {
          return {
            async get() {
              const items = groupName === "quotes" ? quotesGroup.slice(0, n) : [];
              return {
                empty: items.length === 0,
                size: items.length,
                docs: items.map((item, idx) => ({
                  id: item.id || `q_${idx}`,
                  exists: true,
                  data: () => ({ ...item }),
                })),
              };
            },
          };
        },
      };
    },
    batch() {
      const ops: Array<() => void> = [];
      return {
        set(ref: any, payload: any, opts?: any) {
          ops.push(() => {
            void ref.set(payload, opts);
          });
        },
        update(ref: any, payload: any) {
          ops.push(() => {
            void ref.update(payload);
          });
        },
        async commit() {
          for (const op of ops) op();
        },
      };
    },
  };

  return db;
}

const ADMIN_ACTOR = {
  uid: "admin_1",
  email: "admin@anytrader.co.uk",
  role: "super_admin",
  tier: "super_admin" as const,
};

describe("AnyTrader AI Agent Ecosystem Real-Data Engine & Admin Controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("enforces canonical 12-agent toggles, syncs public_flags, rejects unknown keys, and logs governance audit", async () => {
    const db = createInMemoryFirestore();
    expect(CANONICAL_AI_AGENT_TOGGLE_KEYS).toHaveLength(12);
    expect(await isAiAgentEnabledServer(db, "sentinelGuardEnabled")).toBe(false);
    expect(await isAiAgentEnabledServer(db, "profileOptimizationCoachEnabled")).toBe(true);

    const updated = await updateAiAgentSettingsServer(db, ADMIN_ACTOR, {
      sentinelGuardEnabled: true,
      profileOptimizationCoachEnabled: false,
      b2bLeadScoutEnabled: true, // ignored dead key
    });

    expect(updated.sentinelGuardEnabled).toBe(true);
    expect(updated.profileOptimizationCoachEnabled).toBe(false);
    expect((updated as any).b2bLeadScoutEnabled).toBeUndefined();
    expect(db._store.platform_settings.public_flags.profileOptimizationCoachEnabled).toBe(false);
    expect(Object.keys(db._store.ai_agent_audit_logs).length).toBe(1);

    await expect(
      updateAiAgentSettingsServer(db, ADMIN_ACTOR, { unknownFakeKey: true })
    ).rejects.toThrow(/No valid AI agent settings/);
  });

  it("computes Financial Intelligence from live Pricing Catalog, Gotham doors, payment_ledger, Stripe rail fees, and live Gemini spend", async () => {
    const nowIso = new Date().toISOString();
    const db = createInMemoryFirestore({
      platform_config: {
        global: {
          aiCurrentSpend: 14.5,
          paidAddons: { landlordPro: { monthlyPrice: 19 } },
        },
        global_tiers: {
          providerModels: {
            one_off_trades: {
              tiers: {
                pro: { monthlyPrice: 19.99 },
                premium: { monthlyPrice: 39.99 },
                platinum: { monthlyPrice: 79.99 },
              },
            },
          },
        },
      },
      users: {
        t1: { role: "tradesperson", traderTier: "pro", subscriptionStatus: "active" },
        t2: { role: "tradesperson", traderTier: "platinum", subscriptionStatus: "active" },
        l1: { role: "landlord", landlordProStatus: "active", gothamSubscription: { status: "active", doorsCount: 20 } },
      },
      jobs: {
        j1: { status: "completed", finalPrice: 500, createdAt: nowIso },
      },
      properties: {},
      payment_ledger: {
        led1: { status: "released", grossAmount: 500, platformFee: 60, createdAt: nowIso },
      },
    });

    const { data, telemetry } = await executeServerAgentScan(db, "financial_intelligence", { timeframe: "monthly" }, ADMIN_ACTOR);

    expect(data.grossEscrowVolume).toBe(500);
    // Revenue = 60 commission + (19.99 + 79.99) trader subs + 19 landlordPro + 20 * 4.50 Gotham Starter = 268.98
    expect(data.totalRevenue).toBeCloseTo(268.98, 2);
    // Outgoings = 14.50 AI spend + Stripe bank-transfer rail fee on £500 (500 * 0.005 = 2.50) = 17.00
    expect(data.totalOutgoings).toBeCloseTo(17.0, 2);
    expect(data.netProfit).toBeCloseTo(251.98, 2);
    expect(data.dataScope.usersScanned).toBe(3);
    expect(data.dataScope.ledgerEntriesScanned).toBe(1);
    expect(data.optimizationSuggestions).toHaveLength(1);
    expect(telemetry.modelUsed).toBe("gemini-4-hydrogen");
  });

  it("audits Gas Safe expiry, property CP12 expiry, and Awaab's Law damp jobs in Compliance Guardian", async () => {
    const in5Days = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const expired2DaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const db = createInMemoryFirestore({
      users: {
        trader_gas: {
          role: "tradesperson",
          name: "Alex Gas",
          gasSafeNumber: "554433",
          gasSafeExpiry: in5Days,
        },
      },
      properties: {
        prop_1: {
          ownerId: "landlord_1",
          address: "12 Oak Street",
          cp12Expiry: expired2DaysAgo,
        },
      },
      jobs: {
        job_damp: {
          status: "open",
          category: "Damp & Mould",
          title: "Severe black mould in bathroom",
          postcode: "M1 2AB",
        },
      },
    });

    const { data } = await executeServerAgentScan(db, "compliance_guardian", {}, ADMIN_ACTOR);
    const alerts = Array.isArray(data) ? data : data?.alerts || [];
    expect(alerts.some((a: any) => a.entityType === "trader_credential" && a.targetUserId === "trader_gas")).toBe(true);
    expect(alerts.some((a: any) => a.entityType === "gotham_cp12" && a.propertyId === "prop_1")).toBe(true);
    expect(alerts.some((a: any) => a.entityType === "awaabs_law_damp" && a.jobId === "job_damp")).toBe(true);
  });

  it("detects disposable emails, duplicate phone clusters, and inflated flash deals in Sentinel Guard", async () => {
    const db = createInMemoryFirestore({
      users: {
        u1: { email: "fake1@mailinator.com", phone: "07700900111", role: "homeowner" },
        u2: { email: "user2@example.co.uk", phone: "07700900111", role: "homeowner" },
      },
      flash_deals: {
        deal_1: { status: "active", title: "90% Off Boiler", discountPercentage: 85, traderId: "t1" },
      },
    });

    const { data } = await executeServerAgentScan(db, "sentinel_guard", { fraudSensitivity: "high" }, ADMIN_ACTOR);
    const threats = Array.isArray(data) ? data : data?.threats || [];
    expect(threats.some((t: any) => t.type === "disposable_email")).toBe(true);
    expect(threats.some((t: any) => t.type === "sybil_multi_account")).toBe(true);
    expect(threats.some((t: any) => t.type === "pricing_inflation")).toBe(true);
  });

  it("measures real Firestore latency and detects zero-supply trade categories in Platform Diagnostics", async () => {
    const db = createInMemoryFirestore({
      users: {
        t_elec: { role: "tradesperson", primaryTrade: "Electrical", idVerified: true },
        t_unver: { role: "tradesperson", primaryTrade: "Electrical", idVerified: false },
      },
      jobs: {
        j_roof: { status: "open", category: "Roofing", postcode: "M4 5AA" },
      },
    });

    const { data } = await executeServerAgentScan(db, "platform_diagnostics", {}, ADMIN_ACTOR);
    const insights = Array.isArray(data) ? data : data?.diagnostics || [];
    const dbProbe = insights.find((d: any) => d.category === "performance");
    const shortage = insights.find((d: any) => d.category === "matching_gap");
    expect(dbProbe).toBeTruthy();
    expect(dbProbe.description).not.toContain("<45ms");
    expect(typeof data.measuredFirestoreLatencyMs).toBe("number");
    expect(shortage).toBeTruthy();
    expect(shortage.description).toContain("Roofing");
  });

  it("computes real trader quote win rates and daysSinceLastQuote from collectionGroup('quotes')", async () => {
    const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000).toISOString();
    const db = createInMemoryFirestore(
      {
        users: {
          t_real: {
            role: "tradesperson",
            businessName: "North West Plumbing Ltd",
            primaryTrade: "Plumbing",
            city: "Manchester",
            idVerified: true,
          },
        },
      },
      [
        { id: "q1", traderId: "t_real", status: "accepted", createdAt: fiveDaysAgo },
        { id: "q2", traderId: "t_real", status: "rejected", createdAt: fiveDaysAgo },
        { id: "q3", traderId: "t_real", status: "rejected", createdAt: fiveDaysAgo },
        { id: "q4", traderId: "t_real", status: "accepted", createdAt: fiveDaysAgo },
      ]
    );

    const stats = await collectRealTraderActivityStats(db, 20);
    expect(stats).toHaveLength(1);
    expect(stats[0].quoteWinRatePct).toBe(50);
    expect(stats[0].quotesSubmittedLast30Days).toBe(4);
    expect(stats[0].daysSinceLastQuote).toBeGreaterThanOrEqual(4);
    expect(stats[0].daysSinceLastQuote).toBeLessThanOrEqual(6);
  });

  it("executes real closed-loop agent actions and safely redirects Dispute Settlements", async () => {
    const db = createInMemoryFirestore({
      users: {
        t_plumber: { role: "tradesperson", primaryTrade: "Plumbing", trades: ["Plumbing"], email: "p@test.uk" },
      },
      jobs: {
        job_open_1: { status: "open", title: "Leaking boiler", category: "Plumbing" },
      },
    });

    // 1. Broadcast Arbitrage Alert -> real admin broadcast + trader notification
    const arbRes = await executeServerAgentAction(
      db,
      ADMIN_ACTOR,
      "BROADCAST_ARBITRAGE_ALERT",
      { materialName: "15mm Copper Pipe", category: "Plumbing", merchantName: "Screwfix", bestPrice: 32, savingsAmount: 8 },
      "MATERIALS_ARBITRAGE_AGENT"
    );
    expect(arbRes.success).toBe(true);
    expect(arbRes.details?.deliveredInApp).toBe(1);

    // 2. Attach Concierge Summary -> writes directly onto jobs/job_open_1
    const concRes = await executeServerAgentAction(
      db,
      ADMIN_ACTOR,
      "ATTACH_CONCIERGE_SUMMARY",
      { jobId: "job_open_1", conciergeSummary: "Worcester combi F22 fault; photos attached.", qualityScore: 92 },
      "LEAD_CONCIERGE_AGENT"
    );
    expect(concRes.success).toBe(true);
    expect(db._store.jobs.job_open_1.conciergeSummary).toContain("F22 fault");
    expect(db._store.jobs.job_open_1.conciergeQualityScore).toBe(92);

    // 3. Apply Trader Retention Incentive -> writes activeRetentionOffer + notification
    const retRes = await executeServerAgentAction(
      db,
      ADMIN_ACTOR,
      "APPLY_TRADER_RETENTION_INCENTIVE",
      { traderId: "t_plumber", traderName: "Plumber Co", title: "14-Day Boost", discountCode: "STAY2026" },
      "TRADER_CHURN_PREDICTOR_AGENT"
    );
    expect(retRes.success).toBe(true);
    expect(db._store.users.t_plumber.activeRetentionOffer.discountCode).toBe("STAY2026");

    // 4. Compliance Reminder -> writes real in-app compliance_alert notification
    const compRes = await executeServerAgentAction(
      db,
      ADMIN_ACTOR,
      "DISPATCH_COMPLIANCE_REMINDER",
      { targetUserId: "t_plumber", entityName: "Plumber Co (Gas Safe)", recommendedAction: "Upload new cert." },
      "COMPLIANCE_GUARDIAN_AGENT"
    );
    expect(compRes.success).toBe(true);
    const notifValues = Object.values(db._store.notifications || {});
    expect(notifValues.some((n: any) => n.userId === "t_plumber" && n.type === "compliance_alert")).toBe(true);

    // 5. Dispute Settlement -> safe redirect to Disputes Console (never mutates Stripe escrow directly)
    const dispRes = await executeServerAgentAction(
      db,
      ADMIN_ACTOR,
      "EXECUTE_DISPUTE_SETTLEMENT",
      { jobId: "job_open_1" },
      "DISPUTE_MEDIATOR_AGENT"
    );
    expect(dispRes.success).toBe(false);
    expect(dispRes.redirectTab).toBe("disputes");
  });

  it("persists Sentinel mitigations (revoke_deal, throttle_ai, flag_kyc, dismiss, whitelist) into Firestore", async () => {
    const db = createInMemoryFirestore({
      users: { u_bad: { idVerified: true, role: "tradesperson" } },
      public_profiles: { u_bad: { idVerified: true } },
      flash_deals: { d_bad: { status: "active", title: "Fake 90% Deal" } },
    });

    await executeSentinelMitigationServer(db, ADMIN_ACTOR, {
      anomalyId: "anom_deal_1",
      actionType: "revoke_deal",
      targetDealId: "d_bad",
    });
    expect(db._store.flash_deals.d_bad.status).toBe("paused");
    expect(db._store.sentinel_anomaly_resolutions.anom_deal_1.status).toBe("mitigated");

    await executeSentinelMitigationServer(db, ADMIN_ACTOR, {
      anomalyId: "anom_ai_1",
      actionType: "throttle_ai",
      targetUserId: "u_bad",
    });
    expect(Date.parse(db._store.users.u_bad.aiThrottledUntil)).toBeGreaterThan(Date.now());

    await executeSentinelMitigationServer(db, ADMIN_ACTOR, {
      anomalyId: "anom_kyc_1",
      actionType: "flag_kyc",
      targetUserId: "u_bad",
    });
    expect(db._store.users.u_bad.verificationStatus).toBe("review_required");
    expect(db._store.public_profiles.u_bad.idVerified).toBe(false);

    await executeSentinelMitigationServer(db, ADMIN_ACTOR, {
      anomalyId: "anom_fp_1",
      actionType: "whitelist",
    });
    expect(db._store.sentinel_anomaly_resolutions.anom_fp_1.status).toBe("whitelisted");
  });

  it("computes real AI Agent latency, token totals, dormant status, and real Flash Deal peak hour window", () => {
    const nowIso = new Date().toISOString();
    const telemetry = calculateAiAgentsTelemetry(
      [
        { id: "log_1", agentType: "sentinel_guard", action: "SCAN", details: "Sentinel scan 1", triggerSource: "admin_portal", status: "success", latencyMs: 120, tokensUsed: 300, modelUsed: "gemini-4-hydrogen", timestamp: nowIso },
        { id: "log_2", agentType: "sentinel_guard", action: "SCAN", details: "Sentinel scan 2", triggerSource: "admin_portal", status: "success", latencyMs: 280, tokensUsed: 500, modelUsed: "gemini-4-hydrogen", timestamp: nowIso },
      ],
      { sentinelGuardEnabled: true, materialsArbitrageEnabled: false },
      "gemini-4-hydrogen"
    );

    expect(telemetry.avgResponseTimeMs).toBe(200);
    expect(telemetry.estimatedTokenUsage).toBe(800);
    const sentinelCard = telemetry.agentBreakdown.find((a) => a.agentId === "sentinel_guard");
    const matCard = telemetry.agentBreakdown.find((a) => a.agentId === "materials_arbitrage");
    expect(sentinelCard?.status).toBe("healthy");
    expect(sentinelCard?.avgLatencyMs).toBe(200);
    expect(matCard?.status).toBe("dormant");

    const dealAt14 = new Date();
    dealAt14.setHours(14, 15, 0, 0);
    const dealsTel = calculateFlashDealsTelemetry(
      [
        {
          id: "fd1",
          title: "Boiler Service",
          category: "Plumbing",
          status: "active",
          discountPercentage: 20,
          claimedCount: 3,
          createdAt: dealAt14.toISOString(),
          traderId: "t1",
          traderName: "Apex",
        } as any,
      ],
      []
    );
    expect(dealsTel.peakHourWindow).toBe("12:00 - 15:00");
  });
});
