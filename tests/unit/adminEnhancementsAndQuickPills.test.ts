import { describe, expect, it, beforeEach } from "vitest";
import {
  computeTopQuickFillPillsFromPlatformData,
  refreshDailyQuickFillPillsCommand,
  saveQuickFillPillsAdminConfigCommand,
  stripSensitiveLocationTokens,
} from "../../src/server/quickFillPillsEngine.ts";
import {
  assertAiBudgetAvailable,
  getUtcMonthKey,
  invalidateAiBudgetCache,
  resetMonthlyAiSpendCommand,
} from "../../src/server/aiBudgetGuard.ts";
import { getOperationalHealthSnapshot } from "../../src/server/adminGovernance.ts";
import { MAX_QUICK_JOB_PILLS, MAX_QUICK_PILL_LABEL_LENGTH, resolveQuickJobPrompts } from "../../src/lib/voiceDictation.ts";

function createInMemoryFirestore(initial: Record<string, Record<string, any>> = {}) {
  const store: Record<string, Record<string, any>> = {};
  for (const [col, docs] of Object.entries(initial)) {
    store[col] = { ...docs };
  }

  const ensureCol = (name: string) => {
    if (!store[name]) store[name] = {};
    return store[name];
  };

  const makeQuery = (colName: string, filters: Array<{ field: string; val: any }> = [], maxLimit = 500) => ({
    where(field: string, _op: string, val: any) {
      return makeQuery(colName, [...filters, { field, val }], maxLimit);
    },
    orderBy() {
      return makeQuery(colName, filters, maxLimit);
    },
    limit(n: number) {
      return makeQuery(colName, filters, n);
    },
    async get() {
      const col = ensureCol(colName);
      const docs = Object.entries(col)
        .filter(([, data]) => filters.every((f) => data?.[f.field] === f.val))
        .slice(0, maxLimit)
        .map(([id, data]) => ({ id, exists: true, data: () => ({ ...data }) }));
      return { docs };
    },
  });

  return {
    __isInMemoryTestDb: true,
    store,
    collection(colName: string) {
      return {
        ...makeQuery(colName),
        doc(id: string) {
          return {
            id,
            async get() {
              const col = ensureCol(colName);
              const val = col[id];
              return {
                id,
                exists: Boolean(val),
                data: () => (val ? { ...val } : undefined),
              };
            },
            async set(data: Record<string, any>, opts?: { merge?: boolean }) {
              const col = ensureCol(colName);
              col[id] = opts?.merge && col[id] ? { ...col[id], ...data } : { ...data };
            },
          };
        },
        async add(data: Record<string, any>) {
          const col = ensureCol(colName);
          const id = `auto_${Object.keys(col).length + 1}`;
          col[id] = { ...data };
          return { id };
        },
      };
    },
  };
}

describe("AnyTrader Admin Enhancements & Daily Top-6 Quick-Fill Pills", () => {
  beforeEach(() => {
    invalidateAiBudgetCache();
  });

  it("strips UK postcodes, emails, and phone numbers from search terms", () => {
    const cleaned = stripSensitiveLocationTokens(
      "boiler repair near SW1A 1AA call 07700900123 test@example.com"
    );
    expect(cleaned.toLowerCase()).not.toContain("sw1a");
    expect(cleaned).not.toContain("07700900123");
    expect(cleaned).not.toContain("test@example.com");
    expect(cleaned.toLowerCase()).toContain("boiler repair");
  });

  it("ranks Top-6 Normal and Emergency pills deterministically from real search logs and posted jobs", () => {
    const now = Date.now();
    const recentIso = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();

    const result = computeTopQuickFillPillsFromPlatformData({
      nowMs: now,
      windowDays: 30,
      searchLogs: [
        { query: "painter decorator SW6 4LP", createdAt: recentIso },
        { query: "interior painting", createdAt: recentIso },
        { query: "painter", createdAt: recentIso },
        { query: "garden fence repair", createdAt: recentIso },
        { query: "wasp nest removal urgent", createdAt: recentIso },
        { query: "smashed window glass emergency", createdAt: recentIso },
      ],
      jobs: [
        { title: "Paint 3 bedrooms", category: "Painting & Decorating", urgency: "flexible", createdAt: recentIso },
        { title: "Emergency broken window boarding up", category: "Windows, Doors & Glazing", urgency: "emergency", createdAt: recentIso },
      ],
    });

    expect(result.normal).toHaveLength(MAX_QUICK_JOB_PILLS);
    expect(result.emergency).toHaveLength(MAX_QUICK_JOB_PILLS);
    expect(result.normal[0].category).toBe("Painting & Decorating");
    expect(result.emergency.some((p) => p.label === "Broken glass")).toBe(true);
    expect(result.emergency.some((p) => p.label === "Pest callout")).toBe(true);

    for (const pill of [...result.normal, ...result.emergency]) {
      expect(pill.label.length).toBeLessThanOrEqual(MAX_QUICK_PILL_LABEL_LENGTH);
    }
  });

  it("persists daily auto-refreshed pills and supports Admin Manual Seasonal Override", async () => {
    const nowIso = new Date().toISOString();
    const db = createInMemoryFirestore({
      search_logs: {
        s1: { query: "plasterer skimming", createdAt: nowIso },
        s2: { query: "plastering ceiling", createdAt: nowIso },
      },
      jobs: {
        j1: { title: "Skim lounge walls", category: "Plastering & Rendering", urgency: "flexible", createdAt: nowIso },
      },
    });

    const refreshed = await refreshDailyQuickFillPillsCommand(db, { triggeredBy: "unit_test" });
    expect(refreshed.autoNormal[0].category).toBe("Plastering & Rendering");
    expect(refreshed.analyzedSearches).toBe(2);
    expect(refreshed.analyzedJobs).toBe(1);

    const saved = await saveQuickFillPillsAdminConfigCommand(
      db,
      { uid: "admin_1", email: "admin@anytrader.co.uk", tier: "super_admin" },
      {
        mode: "manual",
        manualNormal: [
          { icon: "❄️", label: "Frozen pipe SW1A 1AA", category: "Plumbing" },
        ],
        manualEmergency: [
          { icon: "🔥", label: "No heating", category: "Gas Engineering" },
        ],
      }
    );

    expect(saved.mode).toBe("manual");
    expect(saved.manualNormal[0].label).toBe("Frozen pipe");
    expect(saved.manualNormal[0].label).not.toContain("SW1A");
  });

  it("applies dynamic overrides in resolveQuickJobPrompts while preserving category filtering for targeted 1-to-1 quotes", () => {
    const categories = [
      { name: "Plumbing", subcategories: ["Boiler Servicing & Repair"] },
      { name: "Painting & Decorating", subcategories: ["Interior Painting"] },
    ];

    const overridePills = [
      {
        id: "override-paint",
        icon: "🎨",
        label: "Paint & decor",
        category: "Painting & Decorating",
        subcategory: "Interior Painting",
        title: "Interior Painting",
        description: "Paint lounge",
        urgency: "flexible" as const,
        quoteScope: "supply_and_fit" as const,
        estimatedCompletionTime: "1",
        estimatedCompletionTimeUnit: "days" as const,
        keyHighlights: ["Painting"],
        promptText: "Paint lounge",
      },
    ];

    const resolved = resolveQuickJobPrompts(categories, "normal", overridePills);
    expect(resolved[0].label).toBe("Paint & decor");

    // 1-to-1 trader with ONLY Plumbing ignores Painting override when dynamicOverrides is omitted/null
    const targetedOnlyPlumbing = resolveQuickJobPrompts([categories[0]], "normal", null);
    expect(targetedOnlyPlumbing.every((p) => p.category === "Plumbing")).toBe(true);
  });

  it("automatically rolls over monthly AI spend when UTC month changes", async () => {
    const db = createInMemoryFirestore({
      platform_config: {
        global: {
          aiBudgetEnabled: true,
          aiBudgetLimit: 50,
          aiCurrentSpend: 55,
          aiSpendMonthKey: "2020-01",
        },
      },
    });

    // Previous month exceeded cap, but rollover to current UTC month resets spend to £0 and allows calls
    const check = await assertAiBudgetAvailable(db, { bypassCache: true, operationName: "callTradeBot" });
    expect(check.currentSpendGbp).toBe(0);
    expect(db.store.platform_config.global.aiCurrentSpend).toBe(0);
    expect(db.store.platform_config.global.aiSpendMonthKey).toBe(getUtcMonthKey());
    expect(db.store.platform_config.global.aiPreviousMonthSpend).toBe(55);
  });

  it("resets monthly AI spend to £0 via Super-Admin command with audit log", async () => {
    const db = createInMemoryFirestore({
      platform_config: {
        global: {
          aiBudgetEnabled: true,
          aiBudgetLimit: 200,
          aiCurrentSpend: 42.5,
          aiSpendMonthKey: getUtcMonthKey(),
        },
      },
    });

    const result = await resetMonthlyAiSpendCommand(
      db,
      { uid: "super_1", email: "owner@anytrader.co.uk", tier: "super_admin" },
      "Billing cycle reconciled"
    );

    expect(result.previousSpendGbp).toBe(42.5);
    expect(result.currentSpendGbp).toBe(0);
    expect(db.store.platform_config.global.aiCurrentSpend).toBe(0);
    expect(Object.keys(db.store.admin_audit_logs || {}).length).toBe(1);
  });

  it("surfaces 3-Mode monetization, Cost-Shield suppressed SMS count, and AI Monthly Spend in Operational Health", async () => {
    const db = createInMemoryFirestore({
      platform_config: {
        global: {
          monetizationMode: "launch_growth",
          aiBudgetEnabled: true,
          aiBudgetLimit: 100,
          aiCurrentSpend: 12.5,
          aiSpendMonthKey: "2026-12",
        },
        rides: { autoDispatchEnabled: true, surgeEnabled: true },
      },
      sms_queue: {
        sms1: { status: "skipped_launch_cost_shield" },
        sms2: { status: "skipped_launch_cost_shield" },
        sms3: { status: "pending" },
      },
    });

    const snapshot = await getOperationalHealthSnapshot(db);
    expect(snapshot.killSwitches.monetizationMode).toBe("launch_growth");
    expect(snapshot.killSwitches.suppressFreeSmsAlerts).toBe(true);
    expect(snapshot.queueBacklogs.smsSuppressedCostShield).toBe(2);
    expect(snapshot.aiBudget.currentSpendGbp).toBe(12.5);
    expect(snapshot.aiBudget.limitGbp).toBe(100);
    expect(snapshot.aiBudget.utilizationPct).toBe(12.5);
  });
});
