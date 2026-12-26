import {
  DEFAULT_ANYTRADER_COMMISSIONS,
  normalizeTraderTier,
  resolveClientCommissionConfig,
  STRIPE_CONFIG,
} from "../lib/traderTierPricing.ts";
import { calculateCanonicalGothamPlan, resolveGothamPricingConfig } from "../lib/gothamPricing.ts";
import { enqueueAdminBroadcastCommand, type AdminActor } from "./adminGovernance.ts";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  TooManyRequestsError,
} from "./httpErrors.ts";
import * as geminiServer from "../services/geminiServer.ts";

export const CANONICAL_AI_AGENT_TOGGLE_KEYS = [
  "sentinelGuardEnabled",
  "profileOptimizationCoachEnabled",
  "complianceGuardianEnabled",
  "disputeMediatorEnabled",
  "financialIntelligenceEnabled",
  "leadConciergeEnabled",
  "materialsArbitrageEnabled",
  "traderChurnPredictorEnabled",
  "demandSurgePredictorEnabled",
  "socialCampaignEngineEnabled",
  "selfHealingDiagnosticsEnabled",
  "traderOutreachAgentEnabled",
] as const;

export type CanonicalAiAgentToggleKey = (typeof CANONICAL_AI_AGENT_TOGGLE_KEYS)[number];

export interface ServerAiAgentSettings {
  sentinelGuardEnabled: boolean;
  selfHealingDiagnosticsEnabled: boolean;
  socialCampaignEngineEnabled: boolean;
  financialIntelligenceEnabled: boolean;
  disputeMediatorEnabled: boolean;
  complianceGuardianEnabled: boolean;
  leadConciergeEnabled: boolean;
  traderOutreachAgentEnabled: boolean;
  materialsArbitrageEnabled: boolean;
  traderChurnPredictorEnabled: boolean;
  demandSurgePredictorEnabled: boolean;
  profileOptimizationCoachEnabled: boolean;
  autoExecuteComplianceDispatches: boolean;
  complianceEmailAlertsEnabled?: boolean;
  autoExecuteDisputeSettlements: boolean;
  autoPublishSocial: boolean;
  fraudSensitivity: "low" | "medium" | "high";
  maxDailyPosts: number;
  targetRegions: string[];
  perAgentDailyBudgetGbp: number;
  perAgentDailyMaxRuns: number;
  updatedAt?: string;
}

export const SERVER_DEFAULT_AI_AGENT_SETTINGS: ServerAiAgentSettings = {
  sentinelGuardEnabled: false,
  selfHealingDiagnosticsEnabled: false,
  socialCampaignEngineEnabled: false,
  financialIntelligenceEnabled: false,
  disputeMediatorEnabled: false,
  complianceGuardianEnabled: false,
  leadConciergeEnabled: false,
  traderOutreachAgentEnabled: false,
  materialsArbitrageEnabled: false,
  traderChurnPredictorEnabled: false,
  demandSurgePredictorEnabled: false,
  profileOptimizationCoachEnabled: true,
  autoExecuteComplianceDispatches: false,
  complianceEmailAlertsEnabled: false,
  autoExecuteDisputeSettlements: false,
  autoPublishSocial: false,
  fraudSensitivity: "medium",
  maxDailyPosts: 3,
  targetRegions: ["Greater Manchester", "London", "West Midlands", "Yorkshire"],
  perAgentDailyBudgetGbp: 5.0,
  perAgentDailyMaxRuns: 50,
};

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "mailinator.com",
  "tempmail.com",
  "10minutemail.com",
  "guerrillamail.com",
  "trashmail.com",
  "yopmail.com",
  "sharklasers.com",
]);

const UK_REGION_COORDS: Record<string, { lat: number; lon: number; label: string }> = {
  "UK Wide": { lat: 52.4862, lon: -1.8904, label: "UK Wide (Midlands Reference)" },
  "Greater Manchester": { lat: 53.4808, lon: -2.2426, label: "Greater Manchester" },
  "London & M25": { lat: 51.5074, lon: -0.1278, label: "London & M25" },
  "West Midlands": { lat: 52.4862, lon: -1.8904, label: "West Midlands" },
  "Yorkshire & Humber": { lat: 53.8008, lon: -1.5491, label: "Yorkshire & Humber" },
  "North West": { lat: 53.4084, lon: -2.9916, label: "North West" },
};

const DEFAULT_MONTHLY_SUBSCRIPTION_PRICES_GBP: Record<string, number> = {
  payg: 0,
  pro: 19.99,
  premium: 39.99,
  platinum: 79.99,
};

function parseTimestampMs(raw: any): number | null {
  if (!raw) return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof raw?.toMillis === "function") {
    const ms = raw.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw?._seconds === "number") {
    return raw._seconds * 1000;
  }
  if (typeof raw?.seconds === "number") {
    return raw.seconds * 1000;
  }
  return null;
}

function roundMoney(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export async function getAiAgentSettingsServer(db: any): Promise<ServerAiAgentSettings> {
  if (!db) return { ...SERVER_DEFAULT_AI_AGENT_SETTINGS };
  try {
    const snap = await db.collection("platform_settings").doc("ai_agent_ecosystem").get();
    if (snap && snap.exists) {
      const raw = typeof snap.data === "function" ? snap.data() || {} : {};
      return {
        ...SERVER_DEFAULT_AI_AGENT_SETTINGS,
        ...raw,
      };
    }
  } catch (err) {
    console.warn("[AiAgentOps] Could not load ai_agent_ecosystem settings:", err);
  }
  return { ...SERVER_DEFAULT_AI_AGENT_SETTINGS };
}

export async function isAiAgentEnabledServer(
  db: any,
  key: CanonicalAiAgentToggleKey
): Promise<boolean> {
  const settings = await getAiAgentSettingsServer(db);
  return Boolean(settings[key]);
}

export async function updateAiAgentSettingsServer(
  db: any,
  actor: AdminActor,
  rawUpdates: Record<string, unknown>
): Promise<ServerAiAgentSettings> {
  if (!db) throw new ServiceUnavailableError("Database unavailable.");
  const sanitized: Record<string, any> = {};

  const allowedBooleans: Array<keyof ServerAiAgentSettings> = [
    ...CANONICAL_AI_AGENT_TOGGLE_KEYS,
    "autoExecuteComplianceDispatches",
    "complianceEmailAlertsEnabled",
    "autoPublishSocial",
  ];

  for (const key of allowedBooleans) {
    if (typeof rawUpdates[key] === "boolean") {
      sanitized[key] = rawUpdates[key];
    }
  }

  // Escrow integrity invariant: dispute settlements always remain human-approved
  if (typeof rawUpdates.autoExecuteDisputeSettlements === "boolean") {
    sanitized.autoExecuteDisputeSettlements = false;
  }

  if (
    rawUpdates.fraudSensitivity === "low" ||
    rawUpdates.fraudSensitivity === "medium" ||
    rawUpdates.fraudSensitivity === "high"
  ) {
    sanitized.fraudSensitivity = rawUpdates.fraudSensitivity;
  }

  if (typeof rawUpdates.maxDailyPosts === "number" && Number.isFinite(rawUpdates.maxDailyPosts)) {
    sanitized.maxDailyPosts = Math.min(20, Math.max(1, Math.round(rawUpdates.maxDailyPosts)));
  }

  if (
    typeof rawUpdates.perAgentDailyBudgetGbp === "number" &&
    Number.isFinite(rawUpdates.perAgentDailyBudgetGbp)
  ) {
    sanitized.perAgentDailyBudgetGbp = roundMoney(
      Math.min(500, Math.max(0.1, rawUpdates.perAgentDailyBudgetGbp))
    );
  }

  if (
    typeof rawUpdates.perAgentDailyMaxRuns === "number" &&
    Number.isFinite(rawUpdates.perAgentDailyMaxRuns)
  ) {
    sanitized.perAgentDailyMaxRuns = Math.min(500, Math.max(1, Math.round(rawUpdates.perAgentDailyMaxRuns)));
  }

  if (Array.isArray(rawUpdates.targetRegions)) {
    sanitized.targetRegions = rawUpdates.targetRegions
      .map((r) => String(r || "").trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 20);
  }

  if (Object.keys(sanitized).length === 0) {
    throw new BadRequestError("No valid AI agent settings provided.");
  }

  const nowIso = new Date().toISOString();
  await db
    .collection("platform_settings")
    .doc("ai_agent_ecosystem")
    .set(
      {
        ...sanitized,
        updatedAt: nowIso,
        updatedBy: actor.uid,
      },
      { merge: true }
    );

  if (typeof sanitized.profileOptimizationCoachEnabled === "boolean") {
    await db
      .collection("platform_settings")
      .doc("public_flags")
      .set(
        {
          profileOptimizationCoachEnabled: sanitized.profileOptimizationCoachEnabled,
          updatedAt: nowIso,
        },
        { merge: true }
      )
      .catch(() => {});
  }

  await db
    .collection("ai_agent_audit_logs")
    .add({
      agentType: "ai_governance",
      action: "SETTINGS_UPDATED",
      details: `Updated AI agent controls: ${Object.entries(sanitized)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(", ")}`,
      payload: sanitized,
      adminUid: actor.uid,
      adminEmail: actor.email || null,
      latencyMs: 0,
      tokensUsed: 0,
      modelUsed: "control_plane",
      timestamp: nowIso,
      status: "success",
      triggerSource: "admin_portal",
    })
    .catch(() => {});

  return getAiAgentSettingsServer(db);
}

export interface LiveUkWeatherSnapshot {
  region: string;
  source: "open_meteo_live" | "manual_scenario";
  temperatureC: number | null;
  minTemp24hC: number | null;
  maxWindGustKmh: number | null;
  totalPrecip24hMm: number | null;
  derivedAlert: string;
  severity: "info" | "warning" | "emergency";
  fetchedAt: string;
}

export async function fetchLiveUkRegionalWeather(
  region: string = "UK Wide",
  manualScenario?: string
): Promise<LiveUkWeatherSnapshot> {
  const nowIso = new Date().toISOString();
  const normalizedRegion = UK_REGION_COORDS[region] ? region : "UK Wide";
  const coords = UK_REGION_COORDS[normalizedRegion];

  if (manualScenario && manualScenario !== "LIVE_UK_WEATHER") {
    const lower = manualScenario.toLowerCase();
    const severity: "info" | "warning" | "emergency" =
      lower.includes("freeze") || lower.includes("flood") || lower.includes("storm")
        ? "warning"
        : "info";
    return {
      region: coords.label,
      source: "manual_scenario",
      temperatureC: null,
      minTemp24hC: null,
      maxWindGustKmh: null,
      totalPrecip24hMm: null,
      derivedAlert: manualScenario,
      severity,
      fetchedAt: nowIso,
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    if (typeof (timer as any)?.unref === "function") (timer as any).unref();
    let data: any;
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,precipitation,wind_gusts_10m&hourly=temperature_2m,precipitation,wind_gusts_10m&forecast_days=2&timezone=Europe%2FLondon`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
      data = await res.json();
    } finally {
      clearTimeout(timer);
    }
    const currentTemp = Number(data?.current?.temperature_2m);
    const hourlyTemps: number[] = Array.isArray(data?.hourly?.temperature_2m)
      ? data.hourly.temperature_2m.slice(0, 24).map(Number).filter(Number.isFinite)
      : [];
    const hourlyWind: number[] = Array.isArray(data?.hourly?.wind_gusts_10m)
      ? data.hourly.wind_gusts_10m.slice(0, 24).map(Number).filter(Number.isFinite)
      : [];
    const hourlyPrecip: number[] = Array.isArray(data?.hourly?.precipitation)
      ? data.hourly.precipitation.slice(0, 24).map(Number).filter(Number.isFinite)
      : [];

    const minTemp24hC = hourlyTemps.length > 0 ? Math.min(...hourlyTemps) : Number.isFinite(currentTemp) ? currentTemp : null;
    const maxWindGustKmh = hourlyWind.length > 0 ? Math.max(...hourlyWind) : null;
    const totalPrecip24hMm = hourlyPrecip.length > 0 ? roundMoney(hourlyPrecip.reduce((s, v) => s + v, 0)) : null;

    let derivedAlert = "Live UK Seasonal Conditions (Normal Operations)";
    let severity: "info" | "warning" | "emergency" = "info";

    if (minTemp24hC !== null && minTemp24hC <= 0) {
      derivedAlert = `Live Freeze & Frost Alert (Min ${minTemp24hC.toFixed(1)}°C in 24h)`;
      severity = minTemp24hC <= -3 ? "emergency" : "warning";
    } else if (maxWindGustKmh !== null && maxWindGustKmh >= 65) {
      derivedAlert = `Live High Wind & Storm Gust Warning (${Math.round(maxWindGustKmh)} km/h gusts)`;
      severity = maxWindGustKmh >= 85 ? "emergency" : "warning";
    } else if (totalPrecip24hMm !== null && totalPrecip24hMm >= 25) {
      derivedAlert = `Live Heavy Rain & Flood Watch (${totalPrecip24hMm.toFixed(1)}mm / 24h)`;
      severity = totalPrecip24hMm >= 45 ? "emergency" : "warning";
    } else if (Number.isFinite(currentTemp) && currentTemp >= 28) {
      derivedAlert = `Live UK Heatwave Advisory (${currentTemp.toFixed(1)}°C)`;
      severity = "warning";
    }

    return {
      region: coords.label,
      source: "open_meteo_live",
      temperatureC: Number.isFinite(currentTemp) ? roundMoney(currentTemp) : null,
      minTemp24hC: minTemp24hC !== null ? roundMoney(minTemp24hC) : null,
      maxWindGustKmh: maxWindGustKmh !== null ? roundMoney(maxWindGustKmh) : null,
      totalPrecip24hMm,
      derivedAlert,
      severity,
      fetchedAt: nowIso,
    };
  } catch {
    return {
      region: coords.label,
      source: "manual_scenario",
      temperatureC: null,
      minTemp24hC: null,
      maxWindGustKmh: null,
      totalPrecip24hMm: null,
      derivedAlert: "UK Seasonal Weather Outlook (Live Weather Feed Temporarily Unavailable)",
      severity: "info",
      fetchedAt: nowIso,
    };
  }
}

function resolveLiveTierMonthlyPriceGbp(
  normalizedTier: "payg" | "pro" | "premium" | "platinum",
  globalConfig: any,
  globalTiers: any
): number {
  const tierEntry = globalTiers?.providerModels?.one_off_trades?.tiers?.[normalizedTier];
  if (tierEntry && typeof tierEntry.monthlyPrice === "number" && Number.isFinite(tierEntry.monthlyPrice)) {
    return tierEntry.monthlyPrice;
  }
  if (Array.isArray(globalConfig?.feeTiers)) {
    const matched = globalConfig.feeTiers.find(
      (ft: any) => normalizeTraderTier(ft?.name) === normalizedTier
    );
    if (matched && typeof matched.price === "number" && Number.isFinite(matched.price)) {
      return matched.price;
    }
  }
  return DEFAULT_MONTHLY_SUBSCRIPTION_PRICES_GBP[normalizedTier] ?? 0;
}

export interface RealTraderActivityStats {
  id: string;
  name: string;
  tradeCategory: string;
  cityLocation: string;
  rating: number | null;
  completedJobs: number;
  verified: boolean;
  daysSinceLastQuote: number;
  quotesSubmittedLast30Days: number;
  quoteWinRatePct: number;
  lastActiveAt: string | null;
}

export async function collectRealTraderActivityStats(
  db: any,
  maxTraders: number = 40
): Promise<RealTraderActivityStats[]> {
  const tradersSnap = await db
    .collection("users")
    .where("role", "==", "tradesperson")
    .limit(maxTraders)
    .get();

  const traderDocs = tradersSnap.docs || [];
  if (traderDocs.length === 0) return [];

  const traderIds = new Set(traderDocs.map((d: any) => d.id));
  const nowMs = Date.now();
  const cutoff30dMs = nowMs - 30 * 86_400_000;

  // Attempt to aggregate real quotes across the quotes collectionGroup (graceful fallback to user counters)
  const quoteStatsByTrader: Record<
    string,
    { total: number; won: number; last30d: number; latestQuoteMs: number | null }
  > = {};

  try {
    if (typeof db.collectionGroup === "function") {
      const quotesSnap = await db.collectionGroup("quotes").limit(400).get();
      for (const qDoc of quotesSnap.docs || []) {
        const q = typeof qDoc.data === "function" ? qDoc.data() || {} : {};
        const tid = String(q.traderId || q.tradespersonId || "");
        if (!tid || !traderIds.has(tid)) continue;
        if (!quoteStatsByTrader[tid]) {
          quoteStatsByTrader[tid] = { total: 0, won: 0, last30d: 0, latestQuoteMs: null };
        }
        const entry = quoteStatsByTrader[tid];
        entry.total += 1;
        const st = String(q.status || "").toLowerCase();
        if (st === "accepted" || st === "completed" || st === "won") {
          entry.won += 1;
        }
        const qMs = parseTimestampMs(q.createdAt || q.submittedAt || q.updatedAt);
        if (qMs !== null) {
          if (qMs >= cutoff30dMs) entry.last30d += 1;
          if (entry.latestQuoteMs === null || qMs > entry.latestQuoteMs) {
            entry.latestQuoteMs = qMs;
          }
        }
      }
    }
  } catch (err) {
    console.warn("[AiAgentOps] collectionGroup('quotes') fallback to trader counters:", (err as any)?.message || err);
  }

  return traderDocs.map((d: any) => {
    const u = typeof d.data === "function" ? d.data() || {} : {};
    const qStats = quoteStatsByTrader[d.id];

    const totalSubmitted =
      qStats && qStats.total > 0
        ? qStats.total
        : Math.max(0, Number(u.totalQuotesSubmitted) || 0);
    const totalWon =
      qStats && qStats.total > 0
        ? qStats.won
        : Math.max(0, Number(u.totalQuotesWon) || Number(u.completedJobs) || 0);

    const winRatePct =
      totalSubmitted > 0
        ? Math.min(100, Math.round((totalWon / totalSubmitted) * 100))
        : typeof u.quoteWinRate === "number" && Number.isFinite(u.quoteWinRate)
          ? Math.min(100, Math.max(0, Math.round(u.quoteWinRate <= 1 ? u.quoteWinRate * 100 : u.quoteWinRate)))
          : 0;

    const latestActivityMs =
      qStats?.latestQuoteMs ??
      parseTimestampMs(u.lastQuoteAt) ??
      parseTimestampMs(u.lastActiveAt) ??
      parseTimestampMs(u.updatedAt) ??
      parseTimestampMs(u.createdAt);

    const daysSinceLastQuote =
      latestActivityMs !== null
        ? Math.max(0, Math.floor((nowMs - latestActivityMs) / 86_400_000))
        : 0;

    const quotesSubmittedLast30Days =
      qStats ? qStats.last30d : Math.min(totalSubmitted, Number(u.quotesLast30Days) || 0);

    return {
      id: d.id,
      name: u.businessName || u.name || "Tradesperson",
      tradeCategory:
        u.primaryTrade ||
        u.category ||
        (Array.isArray(u.trades) && u.trades[0]) ||
        "General Maintenance",
      cityLocation: u.city || u.postcodeArea || u.postcode || "UK",
      rating: typeof u.rating === "number" ? roundMoney(u.rating) : null,
      completedJobs: Math.max(0, Number(u.completedJobs) || 0),
      verified: Boolean(u.idVerified || u.verifiedTrader),
      daysSinceLastQuote,
      quotesSubmittedLast30Days,
      quoteWinRatePct: winRatePct,
      lastActiveAt: latestActivityMs ? new Date(latestActivityMs).toISOString() : null,
    };
  });
}

async function writeAgentAuditLog(
  db: any,
  entry: {
    agentType: string;
    action: string;
    details: string;
    summary?: string;
    payload?: Record<string, any>;
    latencyMs: number;
    tokensUsed: number;
    modelUsed: string;
    status: "success" | "failed" | "executed" | "skipped";
    triggerSource: "autonomous_cron" | "admin_one_click" | "admin_portal";
    adminUid?: string | null;
    adminEmail?: string | null;
  }
) {
  if (!db) return;
  try {
    await db.collection("ai_agent_audit_logs").add({
      ...entry,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.warn("[AiAgentOps] Audit log write notice:", (err as any)?.message || err);
  }
}

function getTodayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

async function getCollectionTotalCount(
  db: any,
  collectionName: string,
  fallbackCount: number
): Promise<number> {
  try {
    const col = db.collection(collectionName);
    if (typeof col?.count === "function") {
      const aggSnap = await col.count().get();
      const countVal = typeof aggSnap?.data === "function" ? aggSnap.data()?.count : aggSnap?.count;
      if (typeof countVal === "number" && Number.isFinite(countVal)) {
        return countVal;
      }
    }
  } catch {
    // Graceful fallback to scanned count when count() aggregation is unavailable
  }
  return fallbackCount;
}

function estimateTokenCostGbp(tokensUsed: number): number {
  const safeTokens = Math.max(0, Number(tokensUsed) || 0);
  // Conservative blended Gemini Flash/Pro estimate (~£0.0005 per 1k tokens)
  return roundMoney((safeTokens / 1000) * 0.0005);
}

export async function assertPerAgentDailyGuardrail(
  db: any,
  agentType: string,
  settings?: ServerAiAgentSettings
): Promise<void> {
  if (!db) return;
  const resolvedSettings = settings || (await getAiAgentSettingsServer(db));
  const maxRuns = Math.max(1, Number(resolvedSettings.perAgentDailyMaxRuns || 50));
  const maxBudgetGbp = Math.max(0.1, Number(resolvedSettings.perAgentDailyBudgetGbp || 5.0));
  const usageId = `${getTodayDateKey()}_${String(agentType || "unknown").replace(/[^a-zA-Z0-9_-]/g, "")}`;

  try {
    const snap = await db.collection("ai_agent_daily_usage").doc(usageId).get();
    if (snap && snap.exists) {
      const data = snap.data() || {};
      const runs = Number(data.runs || 0);
      const costGbp = Number(data.estimatedCostGbp || 0);
      if (runs >= maxRuns) {
        throw new TooManyRequestsError(
          `Daily run guardrail reached for ${agentType} (${runs}/${maxRuns} runs today). Adjust per-agent caps in Admin AI Agents settings if needed.`
        );
      }
      if (costGbp >= maxBudgetGbp) {
        throw new TooManyRequestsError(
          `Daily spend guardrail reached for ${agentType} (£${costGbp.toFixed(2)} / £${maxBudgetGbp.toFixed(2)} today).`
        );
      }
    }
  } catch (err) {
    if (err instanceof TooManyRequestsError) throw err;
  }
}

export async function recordPerAgentUsageAndFailureStatus(
  db: any,
  agentType: string,
  entry: {
    success: boolean;
    tokensUsed?: number;
    latencyMs?: number;
    errorMessage?: string;
  }
): Promise<{ runs: number; estimatedCostGbp: number; consecutiveFailures: number; alertTriggered: boolean }> {
  const dateKey = getTodayDateKey();
  const cleanAgent = String(agentType || "unknown").replace(/[^a-zA-Z0-9_-]/g, "");
  const usageId = `${dateKey}_${cleanAgent}`;
  const nowIso = new Date().toISOString();
  const addedTokens = Math.max(0, Number(entry.tokensUsed) || 0);
  const addedCostGbp = estimateTokenCostGbp(addedTokens);

  let prev: any = {};
  try {
    const snap = await db.collection("ai_agent_daily_usage").doc(usageId).get();
    if (snap && snap.exists) prev = snap.data() || {};
  } catch {
    prev = {};
  }

  const runs = Number(prev.runs || 0) + 1;
  const totalTokens = Number(prev.tokensUsed || 0) + addedTokens;
  const estimatedCostGbp = roundMoney(Number(prev.estimatedCostGbp || 0) + addedCostGbp);
  const consecutiveFailures = entry.success ? 0 : Number(prev.consecutiveFailures || 0) + 1;
  const failureCount = Number(prev.failureCount || 0) + (entry.success ? 0 : 1);
  let alertTriggered = false;

  try {
    await db.collection("ai_agent_daily_usage").doc(usageId).set(
      {
        dateKey,
        agentType: cleanAgent,
        runs,
        tokensUsed: totalTokens,
        estimatedCostGbp,
        failureCount,
        consecutiveFailures,
        lastLatencyMs: Math.max(1, Number(entry.latencyMs) || 1),
        lastStatus: entry.success ? "success" : "failed",
        lastError: entry.success ? null : String(entry.errorMessage || "Execution error").slice(0, 300),
        updatedAt: nowIso,
      },
      { merge: true }
    );

    if (!entry.success && consecutiveFailures >= 3) {
      alertTriggered = true;
      await db.collection("security_alerts").add({
        type: "agent_consecutive_failures",
        severity: "high",
        agentType: cleanAgent,
        consecutiveFailures,
        message: `AI Agent "${cleanAgent}" recorded ${consecutiveFailures} consecutive failures. Last error: ${String(entry.errorMessage || "Unknown error").slice(0, 220)}`,
        resolved: false,
        createdAt: nowIso,
      });
    }
  } catch (err) {
    console.warn("[AiAgentOps] Daily usage write notice:", (err as any)?.message || err);
  }

  return { runs, estimatedCostGbp, consecutiveFailures, alertTriggered };
}

export async function executeServerAgentScan(
  db: any,
  agentType: string,
  payload: Record<string, any> = {},
  actor?: AdminActor
): Promise<{
  data: any;
  telemetry: { latencyMs: number; tokensUsed: number; modelUsed: string };
}> {
  if (!db) {
    throw new ServiceUnavailableError("Firestore telemetry database is required for live agent scans.");
  }

  const startedAt = Date.now();
  const settings = await getAiAgentSettingsServer(db);
  await assertPerAgentDailyGuardrail(db, agentType, settings);

  const activeModel = await geminiServer.getGlobalAiModel();
  let tokensUsed = 0;
  let modelUsed = activeModel;
  let result: any;
  let summary = `Completed ${agentType} scan`;

  try {
  switch (agentType) {
    case "financial_intelligence": {
      const timeframe: "daily" | "weekly" | "monthly" | "yearly" =
        payload.timeframe === "daily" ||
        payload.timeframe === "weekly" ||
        payload.timeframe === "yearly"
          ? payload.timeframe
          : "monthly";

      const timeframeDays =
        timeframe === "daily" ? 1 : timeframe === "weekly" ? 7 : timeframe === "yearly" ? 365 : 30;
      const periodMultiplier =
        timeframe === "daily" ? 1 / 30 : timeframe === "weekly" ? 7 / 30 : timeframe === "yearly" ? 12 : 1;
      const cutoffMs = Date.now() - timeframeDays * 86_400_000;

      const [usersSnap, jobsSnap, propsSnap, ledgerSnap, globalCfgSnap, globalTiersSnap] =
        await Promise.all([
          db.collection("users").limit(500).get(),
          db.collection("jobs").limit(500).get(),
          db.collection("properties").limit(500).get(),
          db.collection("payment_ledger").limit(500).get().catch(() => ({ docs: [] })),
          db.collection("platform_config").doc("global").get().catch(() => null),
          db.collection("platform_config").doc("global_tiers").get().catch(() => null),
        ]);

      const globalCfg = globalCfgSnap?.exists ? globalCfgSnap.data() || {} : {};
      const globalTiers = globalTiersSnap?.exists ? globalTiersSnap.data() || {} : {};
      const gothamCfg = resolveGothamPricingConfig(globalCfg);

      const allUsers = (usersSnap.docs || []).map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
      const allJobs = (jobsSnap.docs || []).map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
      const allProps = (propsSnap.docs || []).map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
      const ledgerDocs = (ledgerSnap.docs || []).map((d: any) => ({ id: d.id, ...(d.data() || {}) }));

      const traders = allUsers.filter((u: any) => u.role === "tradesperson");
      let proCount = 0;
      let premiumCount = 0;
      let platinumCount = 0;
      let landlordProCount = 0;
      let gothamDoorsCount = 0;

      for (const u of allUsers) {
        const subStatus = String(u.subscriptionStatus || "").toLowerCase();
        const isActiveSub = !subStatus || subStatus === "active" || subStatus === "trialing";
        if (u.role === "tradesperson" && isActiveSub) {
          const tier = normalizeTraderTier(u.traderTier || u.subscriptionTier || u.tier);
          if (tier === "pro") proCount++;
          else if (tier === "premium") premiumCount++;
          else if (tier === "platinum") platinumCount++;
        }
        if (
          u.landlordProStatus === "active" ||
          u.landlordProStatus === "trialing" ||
          u.landlordProActive === true
        ) {
          landlordProCount++;
        }
        if (
          u.gothamSubscription?.status === "active" ||
          u.gothamSubscription?.status === "trialing"
        ) {
          gothamDoorsCount += Math.max(0, Number(u.gothamSubscription?.doorsCount || u.portfolioSize || 0));
        }
      }

      if (gothamDoorsCount === 0) {
        const gothamProps = allProps.filter((p: any) => Boolean(p.gothamManaged || p.housingAssociationId));
        gothamDoorsCount = gothamProps.length;
      }

      const proPrice = resolveLiveTierMonthlyPriceGbp("pro", globalCfg, globalTiers);
      const premiumPrice = resolveLiveTierMonthlyPriceGbp("premium", globalCfg, globalTiers);
      const platinumPrice = resolveLiveTierMonthlyPriceGbp("platinum", globalCfg, globalTiers);
      const landlordProPrice = Number(globalCfg?.paidAddons?.landlordPro?.monthlyPrice ?? 19);

      const monthlyTraderSubs =
        proCount * proPrice + premiumCount * premiumPrice + platinumCount * platinumPrice;
      const monthlyLandlordPro = landlordProCount * landlordProPrice;
      const monthlyGothamSaas =
        gothamDoorsCount > 0
          ? calculateCanonicalGothamPlan(gothamDoorsCount, "monthly", gothamCfg).monthlyFee
          : 0;

      // Real job commission & Stripe fee computation from payment_ledger first, falling back to completed jobs in window
      let periodGrossEscrow = 0;
      let periodCommission = 0;
      let periodStripeFees = 0;
      let ledgerMatched = 0;

      for (const entry of ledgerDocs) {
        const ts = parseTimestampMs(entry.createdAt || entry.releasedAt || entry.updatedAt);
        if (ts !== null && ts < cutoffMs) continue;
        const status = String(entry.status || "").toLowerCase();
        if (status === "released" || status === "completed" || status === "settled" || status === "captured") {
          const gross = Number(entry.grossAmount ?? entry.amount ?? 0);
          if (gross > 0) {
            ledgerMatched++;
            periodGrossEscrow += gross;
            const fee = Number(entry.platformFee ?? entry.commissionAmount ?? 0);
            periodCommission += fee > 0 ? fee : gross * DEFAULT_ANYTRADER_COMMISSIONS.payg;
            const stripeFee =
              Number(entry.stripeFee ?? 0) ||
              (gross >= STRIPE_CONFIG.PAYMENT_RAIL_THRESHOLD
                ? Math.min(gross * STRIPE_CONFIG.BANK_TRANSFER_FEE_PERCENT, STRIPE_CONFIG.BANK_TRANSFER_FEE_MAX)
                : gross * STRIPE_CONFIG.CARD_FEE_PERCENT + STRIPE_CONFIG.CARD_FEE_FLAT);
            periodStripeFees += stripeFee;
          }
        }
      }

      if (ledgerMatched === 0) {
        for (const job of allJobs) {
          const status = String(job.status || "").toLowerCase();
          if (status !== "completed" && status !== "paid" && status !== "closed") continue;
          const ts = parseTimestampMs(job.completedAt || job.updatedAt || job.createdAt);
          if (ts !== null && ts < cutoffMs) continue;
          const gross = Number(job.finalPrice ?? job.agreedAmount ?? job.acceptedQuote?.amount ?? job.budget ?? 0);
          if (gross <= 0) continue;
          periodGrossEscrow += gross;
          const trader = allUsers.find((u: any) => u.id === (job.assignedTraderId || job.acceptedTraderId));
          const cfg = resolveClientCommissionConfig(
            trader?.traderTier || trader?.subscriptionTier || "payg",
            globalTiers,
            globalCfg
          );
          const rawCommission = gross * cfg.commissionRate;
          const cappedCommission = cfg.commissionCapGbp > 0 ? Math.min(rawCommission, cfg.commissionCapGbp) : rawCommission;
          periodCommission += cappedCommission;
          periodStripeFees +=
            gross >= STRIPE_CONFIG.PAYMENT_RAIL_THRESHOLD
              ? Math.min(gross * STRIPE_CONFIG.BANK_TRANSFER_FEE_PERCENT, STRIPE_CONFIG.BANK_TRANSFER_FEE_MAX)
              : gross * STRIPE_CONFIG.CARD_FEE_PERCENT + STRIPE_CONFIG.CARD_FEE_FLAT;
        }
      }

      const periodTraderSubs = roundMoney(monthlyTraderSubs * periodMultiplier);
      const periodLandlordPro = roundMoney(monthlyLandlordPro * periodMultiplier);
      const periodGotham = roundMoney(monthlyGothamSaas * periodMultiplier);
      const periodCommissionsRounded = roundMoney(periodCommission);
      const totalRevenue = roundMoney(
        periodTraderSubs + periodLandlordPro + periodGotham + periodCommissionsRounded
      );

      const recordedMonthlyAiSpend = Math.max(0, Number(globalCfg?.aiCurrentSpend ?? 0));
      const periodAiSpend = roundMoney(recordedMonthlyAiSpend * periodMultiplier);
      const periodStripeFeesRounded = roundMoney(periodStripeFees);
      const totalOutgoings = roundMoney(periodAiSpend + periodStripeFeesRounded);
      const netProfit = roundMoney(totalRevenue - totalOutgoings);
      const profitMarginPct = totalRevenue > 0 ? roundMoney((netProfit / totalRevenue) * 100) : 0;

      const revenueBreakdown = [
        {
          source: "Trade Escrow Commissions",
          amount: periodCommissionsRounded,
          percentage: totalRevenue > 0 ? Math.round((periodCommissionsRounded / totalRevenue) * 100) : 0,
        },
        {
          source: `Trader Tier Subscriptions (Pro: ${proCount}, Prem: ${premiumCount}, Plat: ${platinumCount})`,
          amount: periodTraderSubs,
          percentage: totalRevenue > 0 ? Math.round((periodTraderSubs / totalRevenue) * 100) : 0,
        },
        {
          source: `B2B Gotham SaaS (${gothamDoorsCount} Doors)`,
          amount: periodGotham,
          percentage: totalRevenue > 0 ? Math.round((periodGotham / totalRevenue) * 100) : 0,
        },
        {
          source: `Landlord Pro Memberships (${landlordProCount})`,
          amount: periodLandlordPro,
          percentage: totalRevenue > 0 ? Math.round((periodLandlordPro / totalRevenue) * 100) : 0,
        },
      ];

      const outgoingBreakdown = [
        {
          category: "Stripe Payment Processing Fees (Actual Rail Rates)",
          amount: periodStripeFeesRounded,
          percentage: totalOutgoings > 0 ? Math.round((periodStripeFeesRounded / totalOutgoings) * 100) : 0,
          isVariable: true,
        },
        {
          category: "Gemini AI Metered Spend (Live platform_config/global)",
          amount: periodAiSpend,
          percentage: totalOutgoings > 0 ? Math.round((periodAiSpend / totalOutgoings) * 100) : 0,
          isVariable: true,
        },
      ];

      let optimizationSuggestions: any[] = [];
      try {
        const aiSuggestions = await geminiServer.runServerAutonomousAgentTask("cfo_financial_suggestions", {
          timeframe,
          periodRevenue: totalRevenue,
          periodOutgoings: totalOutgoings,
          periodNetProfit: netProfit,
          profitMarginPct,
          tradersCount: traders.length,
          goldCount: premiumCount,
          platinumCount,
          totalGothamDoors: gothamDoorsCount,
        });
        if (Array.isArray(aiSuggestions)) {
          optimizationSuggestions = aiSuggestions;
        }
      } catch (aiErr) {
        console.warn("[AiAgentOps] CFO Gemini suggestions skipped:", (aiErr as any)?.message || aiErr);
      }

      const [totalUsersCount, totalJobsCount, totalPropertiesCount, totalLedgerCount] = await Promise.all([
        getCollectionTotalCount(db, "users", allUsers.length),
        getCollectionTotalCount(db, "jobs", allJobs.length),
        getCollectionTotalCount(db, "properties", allProps.length),
        getCollectionTotalCount(db, "payment_ledger", ledgerDocs.length),
      ]);

      result = {
        timeframe,
        totalRevenue,
        totalOutgoings,
        netProfit,
        profitMarginPct,
        grossEscrowVolume: roundMoney(periodGrossEscrow),
        revenueBreakdown,
        outgoingBreakdown,
        optimizationSuggestions,
        dataScope: {
          usersScanned: allUsers.length,
          jobsScanned: allJobs.length,
          propertiesScanned: allProps.length,
          ledgerEntriesScanned: ledgerMatched,
          totalUsersCount,
          totalJobsCount,
          totalPropertiesCount,
          totalLedgerCount,
          isSampled:
            totalUsersCount > allUsers.length ||
            totalJobsCount > allJobs.length ||
            totalPropertiesCount > allProps.length ||
            totalLedgerCount > ledgerDocs.length,
          pricingSource: "live_platform_config",
        },
        generatedAt: new Date().toISOString(),
      };
      summary = `CFO live analysis (${timeframe}): £${totalRevenue.toFixed(2)} revenue across ${allUsers.length}/${totalUsersCount} users & ${allJobs.length}/${totalJobsCount} jobs.`;
      break;
    }

    case "compliance_guardian": {
      const [tradersSnap, propertiesSnap, jobsSnap] = await Promise.all([
        db.collection("users").where("role", "==", "tradesperson").limit(500).get(),
        db.collection("properties").limit(500).get(),
        db.collection("jobs").where("status", "in", ["open", "in_progress", "pending"]).limit(200).get().catch(() => ({ docs: [] })),
      ]);

      const nowMs = Date.now();
      const alerts: any[] = [];

      for (const docSnap of tradersSnap.docs || []) {
        const u = docSnap.data() || {};
        const displayName = u.businessName || u.name || u.email || `Trader ${docSnap.id.slice(0, 6)}`;

        const checkExpiry = (field: string, label: string) => {
          const ms = parseTimestampMs(u[field]);
          if (ms === null) return;
          const daysRemaining = Math.ceil((ms - nowMs) / 86_400_000);
          if (daysRemaining <= 30) {
            alerts.push({
              id: `comp-${docSnap.id}-${field}`,
              targetUserId: docSnap.id,
              entityType: "trader_credential",
              entityName: displayName,
              issueType: daysRemaining <= 0 ? "expired" : "expiring_soon",
              daysRemaining,
              details: `${label} certificate ${daysRemaining <= 0 ? `expired ${Math.abs(daysRemaining)} day(s) ago` : `expires in ${daysRemaining} day(s)`}.`,
              recommendedAction: `Send statutory ${label} renewal reminder to ${displayName} and verify updated certificate before next dispatch.`,
              autoActionTaken: false,
              status: "flagged",
              auditDate: new Date().toISOString(),
            });
          }
        };

        checkExpiry("gasSafeExpiry", "Gas Safe");
        checkExpiry("eicrExpiry", "NICEIC / EICR");
        checkExpiry("pliExpiry", "Public Liability Insurance");

        if (!u.idVerified && !u.verifiedTrader && u.verificationStatus !== "approved") {
          alerts.push({
            id: `comp-${docSnap.id}-unverified`,
            targetUserId: docSnap.id,
            entityType: "trader_credential",
            entityName: displayName,
            issueType: "unverified_registration",
            daysRemaining: 0,
            details: `Tradesperson account lacks completed ID / trade verification (${u.verificationStatus || "unverified"}).`,
            recommendedAction: `Notify ${displayName} to submit ID & credential verification in Profile → Verification.`,
            autoActionTaken: false,
            status: "flagged",
            auditDate: new Date().toISOString(),
          });
        }
      }

      for (const pDoc of propertiesSnap.docs || []) {
        const p = pDoc.data() || {};
        const ownerId = p.ownerId || p.landlordId || p.userId || null;
        const propName = p.address || p.title || `Property ${pDoc.id.slice(0, 6)}`;

        const cp12Ms = parseTimestampMs(p.cp12Expiry || p.gasSafetyExpiry);
        if (cp12Ms !== null) {
          const daysRemaining = Math.ceil((cp12Ms - nowMs) / 86_400_000);
          if (daysRemaining <= 30) {
            alerts.push({
              id: `comp-prop-${pDoc.id}-cp12`,
              targetUserId: ownerId,
              propertyId: pDoc.id,
              entityType: "gotham_cp12",
              entityName: propName,
              issueType: daysRemaining <= 0 ? "expired" : "expiring_soon",
              daysRemaining,
              details: `Property CP12 Gas Safety certificate ${daysRemaining <= 0 ? "expired" : `due in ${daysRemaining} day(s)`}.`,
              recommendedAction: `Alert property owner/landlord to schedule a Gas Safe CP12 renewal immediately.`,
              autoActionTaken: false,
              status: "flagged",
              auditDate: new Date().toISOString(),
            });
          }
        }

        const eicrMs = parseTimestampMs(p.eicrExpiry);
        if (eicrMs !== null) {
          const daysRemaining = Math.ceil((eicrMs - nowMs) / 86_400_000);
          if (daysRemaining <= 30) {
            alerts.push({
              id: `comp-prop-${pDoc.id}-eicr`,
              targetUserId: ownerId,
              propertyId: pDoc.id,
              entityType: "gotham_eicr",
              entityName: propName,
              issueType: daysRemaining <= 0 ? "expired" : "expiring_soon",
              daysRemaining,
              details: `Property EICR Electrical Safety certificate ${daysRemaining <= 0 ? "expired" : `due in ${daysRemaining} day(s)`}.`,
              recommendedAction: `Alert property owner/landlord to book an EICR electrical inspection.`,
              autoActionTaken: false,
              status: "flagged",
              auditDate: new Date().toISOString(),
            });
          }
        }
      }

      for (const jDoc of jobsSnap.docs || []) {
        const j = jDoc.data() || {};
        const text = `${j.title || ""} ${j.description || ""} ${j.category || ""}`.toLowerCase();
        if (text.includes("damp") || text.includes("mould") || text.includes("mold")) {
          const createdMs = parseTimestampMs(j.createdAt);
          const ageHours = createdMs ? Math.round((nowMs - createdMs) / 3_600_000) : 0;
          alerts.push({
            id: `comp-awaab-${jDoc.id}`,
            targetUserId: j.homeownerId || j.userId || null,
            jobId: jDoc.id,
            entityType: "awaabs_law_damp",
            entityName: j.title || `Damp/Mould Job #${jDoc.id.slice(0, 6)}`,
            issueType: "damp_mould_sla_warning",
            daysRemaining: Math.max(0, 14 - Math.floor(ageHours / 24)),
            details: `Active damp/mould case open for ${ageHours}h (Awaab's Law statutory investigation tracking).`,
            recommendedAction: `Prioritize damp & mould specialist assignment and document inspection within statutory SLA.`,
            autoActionTaken: false,
            status: "flagged",
            auditDate: new Date().toISOString(),
          });
        }
      }

      alerts.sort((a, b) => a.daysRemaining - b.daysRemaining);

      if (alerts.length > 0) {
        try {
          const refined = await geminiServer.runServerAutonomousAgentTask("compliance_guardian_refine", {
            alerts: alerts.slice(0, 3),
          });
          if (refined?.refinedAction) {
            alerts[0].recommendedAction = refined.refinedAction;
          }
        } catch (aiErr) {
          console.warn("[AiAgentOps] Compliance Gemini refine notice:", (aiErr as any)?.message || aiErr);
        }
      }

      result = {
        alerts: alerts.slice(0, 50),
        scannedCounts: {
          traders: (tradersSnap.docs || []).length,
          properties: (propertiesSnap.docs || []).length,
          activeJobs: (jobsSnap.docs || []).length,
        },
        generatedAt: new Date().toISOString(),
      };
      summary = `Audited ${(tradersSnap.docs || []).length} traders & ${(propertiesSnap.docs || []).length} properties: ${alerts.length} compliance alert(s).`;
      break;
    }

    case "sentinel_guard": {
      const [usersSnap, dealsSnap] = await Promise.all([
        db.collection("users").limit(500).get(),
        db.collection("flash_deals").limit(200).get().catch(() => ({ docs: [] })),
      ]);

      const users = (usersSnap.docs || []).map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
      const deals = (dealsSnap.docs || []).map((d: any) => ({ id: d.id, ...(d.data() || {}) }));
      const threats: any[] = [];
      const phoneMap: Record<string, any[]> = {};

      for (const u of users) {
        const domain = typeof u.email === "string" ? u.email.split("@")[1]?.toLowerCase() : "";
        if (domain && DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
          threats.push({
            id: `threat-disp-${u.id}`,
            type: "disposable_email",
            severity: "high",
            userId: u.id,
            userName: u.name || u.email || u.id,
            details: `Account registered with known disposable email domain (@${domain}).`,
            detectedAt: new Date().toISOString(),
            status: "flagged",
          });
        }
        const phone = String(u.phone || u.phoneNumber || "").replace(/\s+/g, "");
        if (phone.length >= 8) {
          if (!phoneMap[phone]) phoneMap[phone] = [];
          phoneMap[phone].push(u);
        }
      }

      for (const [phone, cluster] of Object.entries(phoneMap)) {
        if (cluster.length > 1) {
          threats.push({
            id: `threat-dup-phone-${phone.slice(-4)}`,
            type: "sybil_multi_account",
            severity: cluster.length >= 3 ? "high" : "medium",
            userId: cluster[0].id,
            userName: cluster.map((c: any) => c.name || c.email || c.id).slice(0, 3).join(", "),
            details: `${cluster.length} accounts share normalized phone ending in ${phone.slice(-4)}.`,
            detectedAt: new Date().toISOString(),
            status: "flagged",
          });
        }
      }

      for (const deal of deals) {
        if (Number(deal.discountPercentage) >= 75) {
          threats.push({
            id: `threat-deal-${deal.id}`,
            type: "pricing_inflation",
            severity: "medium",
            userId: deal.traderId || null,
            dealId: deal.id,
            details: `Flash deal "${deal.service || deal.title || deal.id}" advertises ${deal.discountPercentage}% off (possible inflated anchor price).`,
            detectedAt: new Date().toISOString(),
            status: "flagged",
          });
        }
      }

      const sampleUsers = users.slice(0, 15).map((u: any) => ({
        id: u.id,
        role: u.role,
        emailDomain: typeof u.email === "string" ? u.email.split("@")[1] : null,
        verified: Boolean(u.idVerified || u.verifiedTrader),
        createdAt: u.createdAt || null,
      }));
      try {
        const aiThreats = await geminiServer.runServerAutonomousAgentTask("sentinel_evaluate_users", {
          sampleUsers,
        });
        if (Array.isArray(aiThreats)) {
          aiThreats.slice(0, 5).forEach((t: any, idx: number) => {
            threats.push({
              id: `threat-ai-${Date.now()}-${idx}`,
              type: t.type || "ai_anomaly",
              severity: t.severity || "medium",
              userId: t.userId || null,
              details: t.details || "Flagged by Sentinel AI user telemetry evaluation.",
              detectedAt: new Date().toISOString(),
              status: "flagged",
            });
          });
        }
      } catch (aiErr) {
        console.warn("[AiAgentOps] Sentinel Gemini evaluation skipped:", (aiErr as any)?.message || aiErr);
      }

      result = {
        threats,
        scannedCounts: { users: users.length, flashDeals: deals.length },
        generatedAt: new Date().toISOString(),
      };
      summary = `Sentinel scanned ${users.length} users & ${deals.length} flash deals: ${threats.length} threat signal(s).`;
      break;
    }

    case "dispute_mediator": {
      const disputedSnap = await db
        .collection("jobs")
        .where("status", "==", "disputed")
        .limit(100)
        .get();

      const cases: any[] = [];
      for (const docSnap of disputedSnap.docs || []) {
        const j = docSnap.data() || {};
        const amount = Number(j.finalPrice ?? j.agreedAmount ?? j.acceptedQuote?.amount ?? j.budget ?? 0);
        const halfSplit = roundMoney(amount / 2);
        cases.push({
          id: `disp-${docSnap.id}`,
          jobId: docSnap.id,
          category: j.category || "General Trade",
          customerName: j.homeownerName || j.customerName || "Homeowner",
          traderName: j.assignedTraderName || j.acceptedTraderName || "Tradesperson",
          amountInDispute: amount,
          disputeReason: j.dispute?.reason || j.disputeReason || "Quality or scope disagreement",
          evidenceSummary: `Disputed job "${j.title || docSnap.id}" (${j.dispute?.evidenceUrls?.length || 0} evidence attachment(s)).`,
          proposedSettlement: {
            traderPayout: halfSplit,
            customerRefund: roundMoney(amount - halfSplit),
            actionRequired: "Review job chat & evidence in the Disputes console before executing Stripe escrow split.",
            rationale: "Initial 50/50 baseline pending AI UK-standards assessment and Admin evidence verification.",
          },
          status: "open",
          createdAt: j.dispute?.createdAt || j.updatedAt || j.createdAt || new Date().toISOString(),
        });
      }

      // Refine top 3 disputed jobs with Gemini
      for (let i = 0; i < Math.min(3, cases.length); i++) {
        try {
          const refined = await geminiServer.runServerAutonomousAgentTask("dispute_mediator_refine", {
            disputeCase: cases[i],
          });
          if (refined && typeof refined === "object") {
            cases[i].proposedSettlement = {
              traderPayout: Number.isFinite(Number(refined.traderPayout))
                ? roundMoney(Number(refined.traderPayout))
                : cases[i].proposedSettlement.traderPayout,
              customerRefund: Number.isFinite(Number(refined.customerRefund))
                ? roundMoney(Number(refined.customerRefund))
                : cases[i].proposedSettlement.customerRefund,
              actionRequired: refined.actionRequired || cases[i].proposedSettlement.actionRequired,
              rationale: refined.rationale || cases[i].proposedSettlement.rationale,
            };
            cases[i].status = "proposed";
          }
        } catch (aiErr) {
          console.warn("[AiAgentOps] Dispute Gemini refine notice:", (aiErr as any)?.message || aiErr);
        }
      }

      result = { cases, totalDisputedJobs: cases.length, generatedAt: new Date().toISOString() };
      summary = `Evaluated ${cases.length} active disputed job(s) across full platform.`;
      break;
    }

    case "lead_concierge": {
      const openJobsSnap = await db
        .collection("jobs")
        .where("status", "in", ["open", "pending"])
        .limit(50)
        .get();

      const specs: any[] = [];
      for (const docSnap of openJobsSnap.docs || []) {
        const j = docSnap.data() || {};
        const desc = String(j.description || "");
        const hasPhotos =
          (Array.isArray(j.photos) && j.photos.length > 0) ||
          (Array.isArray(j.images) && j.images.length > 0);
        const hasPostcode = Boolean(j.postcode || j.location);
        const score =
          35 +
          (desc.length >= 60 ? 25 : desc.length >= 25 ? 12 : 0) +
          (hasPhotos ? 20 : 0) +
          (hasPostcode ? 10 : 0) +
          (j.budget ? 10 : 0);

        specs.push({
          id: `lead-${docSnap.id}`,
          jobId: docSnap.id,
          customerName: j.homeownerName || j.customerName || "Homeowner",
          rawJobTitle: j.title || "Untitled Job Request",
          category: j.category || "General Maintenance",
          qualityScore: Math.min(100, score),
          alreadyAttached: Boolean(j.conciergeSummary),
          structuredPassportSpec: {
            applianceBrandModel: j.applianceModel || undefined,
            diagnosticQuestionsAnswered: [
              hasPostcode ? `Location: ${j.postcode || j.location}` : "Postcode missing",
              j.budget ? `Guide budget: £${j.budget}` : "Budget open to quotes",
            ],
            photoVideoAttached: hasPhotos,
            urgencyLevel:
              j.urgency === "emergency" || j.isEmergency
                ? "emergency"
                : j.urgency === "same_day"
                  ? "same_day"
                  : "standard",
            estimatedLaborHours: j.estimatedHours ? Number(j.estimatedHours) : 2,
          },
          conciergeSummary:
            j.conciergeSummary ||
            `${j.category || "Trade"} request: ${(j.title || desc).slice(0, 140)}`,
          status: j.conciergeSummary ? "dispatched_to_traders" : "prequalified",
          processedAt: new Date().toISOString(),
        });
      }

      // Enrich top 3 un-summarized open jobs via Gemini
      let enrichedCount = 0;
      for (const spec of specs) {
        if (spec.alreadyAttached || enrichedCount >= 3) continue;
        try {
          const parsed = await geminiServer.runServerAutonomousAgentTask("lead_concierge_summarize", {
            spec,
          });
          if (parsed?.conciergeSummary) {
            spec.conciergeSummary = parsed.conciergeSummary;
            enrichedCount++;
          }
        } catch (aiErr) {
          console.warn("[AiAgentOps] Lead concierge Gemini notice:", (aiErr as any)?.message || aiErr);
          break;
        }
      }

      result = { leads: specs, scannedOpenJobs: specs.length, generatedAt: new Date().toISOString() };
      summary = `Pre-qualified ${specs.length} open job(s) (${enrichedCount} freshly summarized by AI).`;
      break;
    }

    case "platform_diagnostics": {
      const probeStart = Date.now();
      await db.collection("platform_settings").doc("ai_agent_ecosystem").get();
      const measuredFirestoreLatencyMs = Math.max(1, Date.now() - probeStart);

      const [usersSnap, jobsSnap] = await Promise.all([
        db.collection("users").limit(500).get(),
        db.collection("jobs").limit(500).get(),
      ]);

      const users = (usersSnap.docs || []).map((d: any) => d.data() || {});
      const jobs = (jobsSnap.docs || []).map((d: any) => d.data() || {});

      const tradersByCat: Record<string, number> = {};
      let verifiedTraders = 0;
      let totalTraders = 0;
      for (const u of users) {
        if (u.role === "tradesperson" || u.businessLayer === "consultancy" || u.businessLayer === "field_services") {
          totalTraders++;
          if (u.idVerified || u.verifiedTrader) verifiedTraders++;
          const cats = new Set<string>();
          if (u.primaryTrade) cats.add(String(u.primaryTrade));
          if (u.category) cats.add(String(u.category));
          if (Array.isArray(u.trades)) u.trades.forEach((t: any) => t && cats.add(String(t)));
          if (Array.isArray(u.categories)) u.categories.forEach((c: any) => c && cats.add(String(c)));
          cats.forEach((cat) => {
            tradersByCat[cat] = (tradersByCat[cat] || 0) + 1;
          });
        }
      }

      const openJobsByCat: Record<string, number> = {};
      for (const j of jobs) {
        const st = String(j.status || "").toLowerCase();
        if (st === "open" || st === "pending") {
          const cat = String(j.category || "Uncategorized");
          openJobsByCat[cat] = (openJobsByCat[cat] || 0) + 1;
        }
      }

      const diagnostics: any[] = [];
      diagnostics.push({
        id: `diag-db-latency-${Date.now()}`,
        category: "performance",
        title: `Live Firestore Read Probe: ${measuredFirestoreLatencyMs}ms`,
        description: `Measured direct server-to-Firestore round-trip latency at ${measuredFirestoreLatencyMs}ms across ${users.length} users and ${jobs.length} jobs.`,
        recommendedFix:
          measuredFirestoreLatencyMs > 300
            ? "Investigate elevated Firestore latency or regional routing."
            : "Database response latency is healthy within operational bounds.",
        impactLevel: measuredFirestoreLatencyMs > 500 ? "high" : measuredFirestoreLatencyMs > 250 ? "medium" : "low",
        detectedAt: new Date().toISOString(),
      });

      for (const [cat, openCount] of Object.entries(openJobsByCat)) {
        const supplyCount = tradersByCat[cat] || 0;
        if (supplyCount === 0 || openCount / Math.max(1, supplyCount) >= 3) {
          diagnostics.push({
            id: `diag-supply-${cat.toLowerCase().replace(/[^a-z0-9]/g, "-")}`,
            category: "matching_gap",
            title: supplyCount === 0 ? `Zero Trader Supply in "${cat}"` : `Supply Shortage in "${cat}"`,
            description: `${openCount} active open job(s) competing for ${supplyCount} registered provider(s) in ${cat}.`,
            recommendedFix: `Launch targeted trader outreach in ${cat} via Trader Outreach CRM and notify adjacent verified pros.`,
            impactLevel: supplyCount === 0 ? "high" : "medium",
            detectedAt: new Date().toISOString(),
          });
        }
      }

      if (totalTraders > 0 && verifiedTraders < totalTraders) {
        const pendingCount = totalTraders - verifiedTraders;
        diagnostics.push({
          id: `diag-kyc-backlog`,
          category: "trust_supply",
          title: `${pendingCount} Unverified Tradesperson Account(s)`,
          description: `${verifiedTraders} of ${totalTraders} providers are fully verified. Unverified pros reduce instant match liquidity.`,
          recommendedFix: `Review pending applications in Admin → Verifications and ensure Profile Optimization Coach is enabled.`,
          impactLevel: pendingCount > 10 ? "high" : "medium",
          detectedAt: new Date().toISOString(),
        });
      }

      const [totalUsersCount, totalJobsCount] = await Promise.all([
        getCollectionTotalCount(db, "users", users.length),
        getCollectionTotalCount(db, "jobs", jobs.length),
      ]);

      modelUsed = "deterministic_probe";
      result = {
        diagnostics,
        measuredFirestoreLatencyMs,
        scannedCounts: { users: users.length, jobs: jobs.length },
        totalCounts: { users: totalUsersCount, jobs: totalJobsCount },
        isSampled: totalUsersCount > users.length || totalJobsCount > jobs.length,
        generatedAt: new Date().toISOString(),
      };
      summary = `Measured live DB probe (${measuredFirestoreLatencyMs}ms) across ${totalUsersCount} users & ${totalJobsCount} jobs; found ${diagnostics.length - 1} supply/trust gap(s).`;
      break;
    }

    case "social_campaigns": {
      const [jobsSnap, reviewsSnap] = await Promise.all([
        db.collection("jobs").limit(200).get(),
        db.collection("reviews").limit(50).get().catch(() => ({ docs: [] })),
      ]);

      const catCounts: Record<string, number> = {};
      const regionCounts: Record<string, number> = {};
      for (const d of jobsSnap.docs || []) {
        const j = d.data() || {};
        if (j.category) catCounts[j.category] = (catCounts[j.category] || 0) + 1;
        const area = String(j.city || j.postcode || "").split(" ")[0];
        if (area) regionCounts[area] = (regionCounts[area] || 0) + 1;
      }

      const topJobCategories = Object.entries(catCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([cat, count]) => `${cat} (${count} jobs)`);
      const targetRegions = Object.entries(regionCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([r]) => r);

      const sampleReviews = (reviewsSnap.docs || [])
        .map((d: any) => d.data() || {})
        .filter((r: any) => Number(r.rating) >= 4 && typeof r.comment === "string" && r.comment.trim().length > 10)
        .slice(0, 5)
        .map((r: any) => ({ rating: r.rating, snippet: String(r.comment).slice(0, 140) }));

      const generated = await geminiServer.runServerAutonomousAgentTask("growth_generate_campaigns", {
        topJobCategories: topJobCategories.length > 0 ? topJobCategories : ["Plumbing", "Electrical", "Roofing"],
        sampleReviews,
        targetRegions: targetRegions.length > 0 ? targetRegions : ["Greater Manchester", "London"],
      });

      const campaigns = Array.isArray(generated)
        ? generated.map((c: any, idx: number) => ({
            id: `camp-${Date.now()}-${idx}`,
            platform: c.platform || "Facebook",
            headline: c.headline || "Verified Local Trades on AnyTrader",
            bodyText: c.bodyText || "",
            callToAction: c.callToAction || "Get Free Quotes",
            targetAudience: c.targetAudience || "Homeowners",
            hashtags: Array.isArray(c.hashtags) ? c.hashtags : ["#AnyTrader", "#UKTrades"],
            suggestedImagePrompt: c.suggestedImagePrompt || "",
            status: "draft",
            createdAt: new Date().toISOString(),
          }))
        : [];

      let queuedCount = 0;
      if (settings.autoPublishSocial && campaigns.length > 0) {
        const cap = Math.max(1, Math.min(20, Number(settings.maxDailyPosts || 3)));
        for (const c of campaigns.slice(0, cap)) {
          await db.collection("social_campaign_queue").add({
            ...c,
            status: "queued_for_review",
            queuedBy: actor?.uid || "system",
            queuedAt: new Date().toISOString(),
          });
          queuedCount++;
        }
      }

      result = {
        campaigns,
        queuedCount,
        autoQueueActive: Boolean(settings.autoPublishSocial),
        basedOnJobs: (jobsSnap.docs || []).length,
        generatedAt: new Date().toISOString(),
      };
      summary = `Generated ${campaigns.length} localized social campaign drafts from ${(jobsSnap.docs || []).length} live jobs${queuedCount > 0 ? ` (${queuedCount} queued)` : ""}.`;
      break;
    }

    case "materials_arbitrage": {
      const region = String(payload?.region || "Greater Manchester");
      const [jobsSnap, catalogSnap] = await Promise.all([
        db.collection("jobs").limit(60).get(),
        db.collection("merchant_price_catalog").limit(200).get().catch(() => ({ docs: [] })),
      ]);

      const observedDemandSignals = (jobsSnap.docs || []).map((d: any) => {
        const j = d.data() || {};
        return {
          category: j.category,
          title: j.title,
          postcode: j.postcode,
          budget: j.budget || j.agreedPrice || null,
          materials: Array.isArray(j.materialList) ? j.materialList.slice(0, 5) : undefined,
        };
      });

      const verifiedCatalogItems: any[] = [];
      for (const docSnap of catalogSnap.docs || []) {
        const row = docSnap.data() || {};
        const tradePrice = roundMoney(Number(row.tradePrice || 0));
        const retailPrice = roundMoney(Number(row.retailPrice || tradePrice * 1.18));
        if (!row.materialName || tradePrice <= 0) continue;
        const rowRegion = String(row.region || "UK Wide");
        if (
          rowRegion !== "UK Wide" &&
          region !== "UK Wide" &&
          !rowRegion.toLowerCase().includes(region.toLowerCase()) &&
          !region.toLowerCase().includes(rowRegion.toLowerCase())
        ) {
          continue;
        }
        const savingsAmount = roundMoney(Math.max(0, retailPrice - tradePrice));
        const savingsPercentage = retailPrice > 0 ? Math.round((savingsAmount / retailPrice) * 100) : 0;
        verifiedCatalogItems.push({
          id: `cat_${docSnap.id}`,
          materialName: String(row.materialName),
          sku: row.sku || undefined,
          category: String(row.category || "General Building"),
          region: rowRegion,
          bestMerchant: String(row.merchantName || "Verified UK Trade Merchant"),
          bestPrice: tradePrice,
          averageMarketPrice: retailPrice,
          savingsAmount,
          savingsPercentage,
          unit: String(row.unit || "unit"),
          priceSource: "verified_catalog",
          merchantsCompared: [
            {
              merchantName: String(row.merchantName || "Verified Trade Merchant"),
              price: tradePrice,
              stockStatus: "Verified Catalog",
              distanceLabel: rowRegion,
            },
            {
              merchantName: "UK Retail Benchmark",
              price: retailPrice,
              stockStatus: "Standard",
              distanceLabel: "UK Average",
            },
          ],
          suggestedTraderBroadcast: `Verified Trade Price (${row.sku || "SKU"}): ${row.materialName} at £${tradePrice.toFixed(2)}/${row.unit || "unit"} via ${row.merchantName} (save £${savingsAmount.toFixed(2)} / ${savingsPercentage}% vs retail).`,
        });
      }

      let scanRes: any = {
        items: [],
        executiveSummary: "",
        topSavingsCategory: verifiedCatalogItems[0]?.category || "Plumbing & Heating",
        generatedAt: new Date().toISOString(),
      };
      try {
        scanRes = await geminiServer.runServerMaterialsArbitrage(region, observedDemandSignals);
        tokensUsed = Number(scanRes?._telemetry?.tokensUsed || 0);
        modelUsed = scanRes?._telemetry?.modelUsed || activeModel;
      } catch (aiErr) {
        if (verifiedCatalogItems.length === 0) throw aiErr;
        modelUsed = "verified_catalog";
      }

      const aiItems = (Array.isArray(scanRes?.items) ? scanRes.items : []).map((it: any) => ({
        ...it,
        priceSource: "ai_benchmark",
      }));

      const combinedItems = [...verifiedCatalogItems, ...aiItems];
      result = {
        ...scanRes,
        items: combinedItems,
        verifiedCatalogCount: verifiedCatalogItems.length,
        aiBenchmarkCount: aiItems.length,
        executiveSummary:
          verifiedCatalogItems.length > 0
            ? `Matched ${verifiedCatalogItems.length} verified UK merchant SKU price(s) from your Admin Price Feed alongside ${aiItems.length} AI market benchmark(s). ${scanRes?.executiveSummary || ""}`.trim()
            : scanRes?.executiveSummary || "Materials arbitrage benchmark scan completed.",
      };
      summary = result.executiveSummary;
      break;
    }

    case "trader_churn": {
      // ALWAYS compute authoritative quote + activity stats from Firestore (never rely on 50-item browser props or AI guesses)
      const realTraders = await collectRealTraderActivityStats(db, 40);
      const scanRes = await geminiServer.runServerTraderChurnPredictor(realTraders);
      tokensUsed = Number(scanRes?._telemetry?.tokensUsed || 0);
      modelUsed = scanRes?._telemetry?.modelUsed || activeModel;
      result = {
        ...scanRes,
        authoritativeTradersCount: realTraders.length,
      };
      summary =
        scanRes.recommendedInterventionSummary ||
        `Evaluated ${realTraders.length} real tradespeople using live quote & activity telemetry.`;
      break;
    }

    case "demand_surge": {
      const region = String(payload?.region || "UK Wide");
      const weatherCondition = String(payload?.weatherCondition || "LIVE_UK_WEATHER");

      const [weatherSnapshot, jobsSnap, tradersSnap] = await Promise.all([
        fetchLiveUkRegionalWeather(region, weatherCondition),
        db.collection("jobs").limit(200).get(),
        db.collection("users").where("role", "==", "tradesperson").limit(300).get(),
      ]);

      const traderSupplyByCategory: Record<string, number> = {};
      for (const tDoc of tradersSnap.docs || []) {
        const u = tDoc.data() || {};
        if (u.suspended || u.banned) continue;
        const cats = new Set<string>();
        if (u.primaryTrade) cats.add(String(u.primaryTrade));
        if (Array.isArray(u.trades)) u.trades.forEach((t: any) => t && cats.add(String(t)));
        cats.forEach((c) => {
          traderSupplyByCategory[c] = (traderSupplyByCategory[c] || 0) + 1;
        });
      }

      const platformDemandSignals = (jobsSnap.docs || []).map((d: any) => {
        const j = d.data() || {};
        return {
          category: j.category,
          urgency: j.urgency || (j.isEmergency ? "emergency" : "standard"),
          postcode: j.postcode,
          status: j.status,
          availableVerifiedTradersInCategory: traderSupplyByCategory[String(j.category || "")] || 0,
        };
      });

      const weatherPromptText =
        weatherSnapshot.source === "open_meteo_live"
          ? `${weatherSnapshot.derivedAlert} | Current: ${weatherSnapshot.temperatureC}°C, 24h Min: ${weatherSnapshot.minTemp24hC}°C, Max Gusts: ${weatherSnapshot.maxWindGustKmh} km/h, 24h Precip: ${weatherSnapshot.totalPrecip24hMm}mm (Live Open-Meteo UK Feed)`
          : weatherSnapshot.derivedAlert;

      const scanRes = await geminiServer.runServerDemandSurgePredictor(
        weatherSnapshot.region,
        weatherPromptText,
        platformDemandSignals
      );
      tokensUsed = Number(scanRes?._telemetry?.tokensUsed || 0);
      modelUsed = scanRes?._telemetry?.modelUsed || activeModel;
      result = {
        ...scanRes,
        liveWeather: weatherSnapshot,
        traderSupplySnapshot: traderSupplyByCategory,
      };
      summary = `${weatherSnapshot.derivedAlert} (${weatherSnapshot.source}) correlated with ${platformDemandSignals.length} live jobs.`;
      break;
    }

    default:
      throw new BadRequestError(`Unknown agentType: ${agentType}`);
  }

  const latencyMs = Math.max(1, Date.now() - startedAt);
  await recordPerAgentUsageAndFailureStatus(db, agentType, {
    success: true,
    tokensUsed,
    latencyMs,
  });

  await writeAgentAuditLog(db, {
    agentType,
    action: "SCAN_COMPLETED",
    details: summary,
    summary,
    payload: {
      region: payload?.region || undefined,
      timeframe: payload?.timeframe || undefined,
    },
    latencyMs,
    tokensUsed,
    modelUsed,
    status: "success",
    triggerSource: payload?._triggerSource === "autonomous_cron" ? "autonomous_cron" : "admin_portal",
    adminUid: actor?.uid || null,
    adminEmail: actor?.email || null,
  });

  return {
    data: result,
    telemetry: { latencyMs, tokensUsed, modelUsed },
  };
  } catch (scanErr: any) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    await recordPerAgentUsageAndFailureStatus(db, agentType, {
      success: false,
      tokensUsed,
      latencyMs,
      errorMessage: scanErr?.message || String(scanErr),
    });
    await writeAgentAuditLog(db, {
      agentType,
      action: "SCAN_FAILED",
      details: String(scanErr?.message || "Agent scan failed").slice(0, 300),
      latencyMs,
      tokensUsed,
      modelUsed,
      status: "failed",
      triggerSource: payload?._triggerSource === "autonomous_cron" ? "autonomous_cron" : "admin_portal",
      adminUid: actor?.uid || null,
      adminEmail: actor?.email || null,
    });
    throw scanErr;
  }
}

export async function executeServerAgentAction(
  db: any,
  actor: AdminActor,
  actionType: string,
  payload: Record<string, any> = {},
  agentName: string = "AI_ECOSYSTEM_AGENT",
  env: Record<string, string | undefined> = process.env
): Promise<{
  success: boolean;
  executed: boolean;
  actionType: string;
  outcomeMessage: string;
  redirectTab?: string;
  details?: Record<string, any>;
  executedAt: string;
}> {
  if (!db) throw new ServiceUnavailableError("Database unavailable.");
  const startedAt = Date.now();
  const cleanAction = String(actionType || "UNKNOWN_ACTION").trim().slice(0, 80);
  const nowIso = new Date().toISOString();

  switch (cleanAction) {
    case "BROADCAST_ARBITRAGE_ALERT": {
      const materialName = String(payload.materialName || "Trade Materials Deal").trim().slice(0, 120);
      const merchantName = String(payload.merchantName || "UK Trade Merchant").trim().slice(0, 80);
      const bestPrice = Number(payload.bestPrice);
      const bodyText =
        String(payload.suggestedBroadcast || "").trim() ||
        `Benchmark savings alert: ${materialName} available around £${Number.isFinite(bestPrice) ? bestPrice.toFixed(2) : "TBC"} via ${merchantName}.`;

      const wantsEmail = Boolean(payload?.channels?.email);
      const wantsPush = Boolean(payload?.channels?.push);
      const broadcastRes = await enqueueAdminBroadcastCommand(
        db,
        actor,
        {
          title: `Materials Savings Alert: ${materialName}`.slice(0, 200),
          content: bodyText.slice(0, 4000),
          type: "announcement",
          targetSegments: ["tradesperson"],
          targetTrades: payload.category ? [String(payload.category)] : [],
          channels: { inApp: true, email: wantsEmail, sms: false },
        },
        env
      );

      if (wantsPush) {
        await db.collection("push_notification_queue").add({
          type: "materials_arbitrage_broadcast",
          broadcastId: broadcastRes.broadcastId,
          title: `Materials Savings Alert: ${materialName}`.slice(0, 120),
          body: bodyText.slice(0, 240),
          targetTrades: payload.category ? [String(payload.category)] : [],
          status: "queued",
          createdBy: actor.uid,
          createdAt: nowIso,
        });
      }

      const latencyMs = Math.max(1, Date.now() - startedAt);
      const channelSummary = [
        `${broadcastRes.sentCount} in-app`,
        wantsEmail ? `${broadcastRes.emailQueuedCount || 0} email` : null,
        wantsPush ? "push queued" : null,
      ]
        .filter(Boolean)
        .join(", ");
      const outcomeMessage = `Broadcast dispatched (${channelSummary}) via Admin Broadcasts.`;
      await writeAgentAuditLog(db, {
        agentType: agentName,
        action: cleanAction,
        details: outcomeMessage,
        payload: {
          materialName,
          merchantName,
          broadcastId: broadcastRes.broadcastId,
          deliveredInApp: broadcastRes.sentCount,
          emailQueuedCount: broadcastRes.emailQueuedCount || 0,
          pushQueued: wantsPush,
        },
        latencyMs,
        tokensUsed: 0,
        modelUsed: "action_executor",
        status: "executed",
        triggerSource: "admin_one_click",
        adminUid: actor.uid,
        adminEmail: actor.email || null,
      });

      return {
        success: true,
        executed: true,
        actionType: cleanAction,
        outcomeMessage,
        details: {
          broadcastId: broadcastRes.broadcastId,
          deliveredInApp: broadcastRes.sentCount,
          emailQueuedCount: broadcastRes.emailQueuedCount || 0,
          pushQueued: wantsPush,
        },
        executedAt: nowIso,
      };
    }

    case "BROADCAST_DEMAND_SURGE_ALERT": {
      const region = String(payload.region || "UK Wide").trim().slice(0, 80);
      const weatherAlert = String(payload.weatherAlert || "Demand Surge Alert").trim().slice(0, 140);
      const surges: any[] = Array.isArray(payload.surges) ? payload.surges : [];
      const categories = surges.map((s) => String(s?.category || "")).filter(Boolean).slice(0, 8);
      const draftSummary =
        surges[0]?.automatedSmsBroadcastDraft ||
        `${weatherAlert} in ${region}. High incoming demand expected for ${categories.join(", ") || "emergency trades"}. Keep your AnyTrader availability active for priority requests.`;

      const wantsEmail = Boolean(payload?.channels?.email);
      const wantsPush = Boolean(payload?.channels?.push);
      const broadcastRes = await enqueueAdminBroadcastCommand(
        db,
        actor,
        {
          title: `Urgent Demand Alert (${region}): ${weatherAlert}`.slice(0, 200),
          content: String(draftSummary).slice(0, 4000),
          type: "announcement",
          targetSegments: ["tradesperson"],
          targetTrades: categories,
          channels: { inApp: true, email: wantsEmail, sms: false },
        },
        env
      );

      if (wantsPush) {
        await db.collection("push_notification_queue").add({
          type: "demand_surge_broadcast",
          broadcastId: broadcastRes.broadcastId,
          title: `Urgent Demand Alert (${region})`.slice(0, 120),
          body: String(draftSummary).slice(0, 240),
          targetTrades: categories,
          status: "queued",
          createdBy: actor.uid,
          createdAt: nowIso,
        });
      }

      const latencyMs = Math.max(1, Date.now() - startedAt);
      const channelSummary = [
        `${broadcastRes.sentCount} in-app`,
        wantsEmail ? `${broadcastRes.emailQueuedCount || 0} email` : null,
        wantsPush ? "push queued" : null,
      ]
        .filter(Boolean)
        .join(", ");
      const outcomeMessage = `Surge readiness alert sent (${channelSummary}) to matching tradespeople.`;
      await writeAgentAuditLog(db, {
        agentType: agentName,
        action: cleanAction,
        details: outcomeMessage,
        payload: {
          region,
          weatherAlert,
          categories,
          broadcastId: broadcastRes.broadcastId,
          deliveredInApp: broadcastRes.sentCount,
          emailQueuedCount: broadcastRes.emailQueuedCount || 0,
          pushQueued: wantsPush,
        },
        latencyMs,
        tokensUsed: 0,
        modelUsed: "action_executor",
        status: "executed",
        triggerSource: "admin_one_click",
        adminUid: actor.uid,
        adminEmail: actor.email || null,
      });

      return {
        success: true,
        executed: true,
        actionType: cleanAction,
        outcomeMessage,
        details: {
          broadcastId: broadcastRes.broadcastId,
          deliveredInApp: broadcastRes.sentCount,
          emailQueuedCount: broadcastRes.emailQueuedCount || 0,
          pushQueued: wantsPush,
        },
        executedAt: nowIso,
      };
    }

    case "DISPATCH_COMPLIANCE_REMINDER":
    case "DISPATCH_COMPLIANCE_JOB": {
      const targetUserId = String(payload.targetUserId || "").trim();
      const entityName = String(payload.entityName || "Account").trim().slice(0, 120);
      const recommendedAction = String(
        payload.recommendedAction || "Please review and renew your expiring statutory compliance certificate."
      ).slice(0, 600);
      const wantsEmail = Boolean(payload?.channels?.email);
      const wantsPush = Boolean(payload?.channels?.push);
      let emailQueued = false;
      let pushQueued = false;

      if (targetUserId) {
        await db.collection("notifications").add({
          userId: targetUserId,
          type: "compliance_alert",
          title: `Statutory Compliance Action Required: ${entityName}`.slice(0, 140),
          message: recommendedAction,
          link: payload.propertyId ? `/profile#properties` : `/profile?tab=verification`,
          read: false,
          source: "compliance_guardian_agent",
          createdAt: nowIso,
        });

        if (wantsEmail) {
          const targetUserSnap = await db.collection("users").doc(targetUserId).get().catch(() => null);
          const targetEmail = targetUserSnap?.exists ? targetUserSnap.data()?.email : null;
          if (targetEmail) {
            await db.collection("email_queue").add({
              to: targetEmail,
              userId: targetUserId,
              subject: `Statutory Compliance Action Required: ${entityName}`.slice(0, 140),
              body: recommendedAction,
              type: "compliance_alert",
              status: "queued",
              createdAt: nowIso,
            });
            emailQueued = true;
          }
        }

        if (wantsPush) {
          await db.collection("push_notification_queue").add({
            userId: targetUserId,
            title: `Compliance Reminder: ${entityName}`.slice(0, 120),
            body: recommendedAction.slice(0, 240),
            type: "compliance_alert",
            status: "queued",
            createdAt: nowIso,
          });
          pushQueued = true;
        }
      }

      const latencyMs = Math.max(1, Date.now() - startedAt);
      const outcomeMessage = targetUserId
        ? `Compliance renewal notice delivered to ${entityName} (in-app${emailQueued ? " + email" : ""}${pushQueued ? " + push" : ""}).`
        : `Compliance reminder logged for ${entityName} (no direct user UID linked on record; manage via Property Passport).`;

      await writeAgentAuditLog(db, {
        agentType: agentName,
        action: "DISPATCH_COMPLIANCE_REMINDER",
        details: outcomeMessage,
        payload: {
          alertId: payload.alertId || null,
          targetUserId: targetUserId || null,
          entityName,
          emailQueued,
          pushQueued,
        },
        latencyMs,
        tokensUsed: 0,
        modelUsed: "action_executor",
        status: "executed",
        triggerSource: "admin_one_click",
        adminUid: actor.uid,
        adminEmail: actor.email || null,
      });

      return {
        success: true,
        executed: true,
        actionType: "DISPATCH_COMPLIANCE_REMINDER",
        outcomeMessage,
        details: { emailQueued, pushQueued },
        executedAt: nowIso,
      };
    }

    case "ATTACH_CONCIERGE_SUMMARY": {
      const jobId = String(payload.jobId || "").trim();
      const conciergeSummary = String(payload.conciergeSummary || "").trim().slice(0, 1200);
      if (!jobId || !conciergeSummary) {
        throw new BadRequestError("jobId and conciergeSummary are required.");
      }
      const jobRef = db.collection("jobs").doc(jobId);
      const jobSnap = await jobRef.get();
      if (!jobSnap || !jobSnap.exists) {
        throw new NotFoundError(`Job ${jobId} not found.`);
      }

      await jobRef.set(
        {
          conciergeSummary,
          conciergeQualityScore: Math.min(100, Math.max(0, Number(payload.qualityScore) || 75)),
          conciergeUpdatedAt: nowIso,
          conciergeUpdatedBy: actor.uid,
        },
        { merge: true }
      );

      const latencyMs = Math.max(1, Date.now() - startedAt);
      const outcomeMessage = `Attached AI pre-qualification summary directly to Job #${jobId}.`;
      await writeAgentAuditLog(db, {
        agentType: agentName,
        action: cleanAction,
        details: outcomeMessage,
        payload: { jobId, qualityScore: payload.qualityScore || null },
        latencyMs,
        tokensUsed: 0,
        modelUsed: "action_executor",
        status: "executed",
        triggerSource: "admin_one_click",
        adminUid: actor.uid,
        adminEmail: actor.email || null,
      });

      return {
        success: true,
        executed: true,
        actionType: cleanAction,
        outcomeMessage,
        executedAt: nowIso,
      };
    }

    case "APPLY_TRADER_RETENTION_INCENTIVE": {
      const traderId = String(payload.traderId || "").trim();
      if (!traderId) {
        throw new BadRequestError("traderId is required to issue a retention offer.");
      }
      const userRef = db.collection("users").doc(traderId);
      const userSnap = await userRef.get();
      if (!userSnap || !userSnap.exists) {
        throw new NotFoundError(`Tradesperson account ${traderId} not found.`);
      }

      const title = String(payload.title || "Priority Visibility & Retention Offer").trim().slice(0, 140);
      const discountCode = String(payload.discountCode || `KEEP-${traderId.slice(0, 6).toUpperCase()}`).trim().slice(0, 40);
      const expiresAt = new Date(Date.now() + 14 * 86_400_000).toISOString();

      await userRef.set(
        {
          activeRetentionOffer: {
            title,
            code: discountCode,
            discountCode,
            description: String(
              payload.description ||
                "Claim your personalised loyalty perk for boosted local job visibility and priority quote momentum."
            ).slice(0, 300),
            perkType: String(payload.perkType || payload.actionType || "visibility_boost").slice(0, 60),
            actionType: String(payload.actionType || "visibility_boost").slice(0, 60),
            grantedAt: nowIso,
            expiresAt,
            grantedBy: actor.uid,
            status: "active",
          },
          updatedAt: nowIso,
        },
        { merge: true }
      );

      await db.collection("notifications").add({
        userId: traderId,
        type: "retention_offer",
        title: `Exclusive AnyTrader Offer: ${title}`.slice(0, 140),
        message: `Use code ${discountCode} within 14 days — ${String(payload.description || "Unlock priority job opportunities and profile support on AnyTrader.").slice(0, 300)}`,
        link: "/billing",
        read: false,
        source: "trader_churn_predictor_agent",
        createdAt: nowIso,
      });

      const latencyMs = Math.max(1, Date.now() - startedAt);
      const outcomeMessage = `Retention offer (${discountCode}) saved on ${payload.traderName || traderId}'s account and trader notified in-app.`;
      await writeAgentAuditLog(db, {
        agentType: agentName,
        action: cleanAction,
        details: outcomeMessage,
        payload: { traderId, discountCode, title, expiresAt },
        latencyMs,
        tokensUsed: 0,
        modelUsed: "action_executor",
        status: "executed",
        triggerSource: "admin_one_click",
        adminUid: actor.uid,
        adminEmail: actor.email || null,
      });

      return {
        success: true,
        executed: true,
        actionType: cleanAction,
        outcomeMessage,
        details: { traderId, discountCode, expiresAt },
        executedAt: nowIso,
      };
    }

    case "EXECUTE_DISPUTE_SETTLEMENT": {
      const guidance =
        "Stripe escrow settlements require direct evidence verification in the Disputes Console (/api/admin/disputes/:jobId/resolve).";
      await writeAgentAuditLog(db, {
        agentType: agentName,
        action: cleanAction,
        details: `Redirected admin to authoritative Disputes Console for Job ${payload.jobId || "unknown"}.`,
        payload: { jobId: payload.jobId || null },
        latencyMs: Math.max(1, Date.now() - startedAt),
        tokensUsed: 0,
        modelUsed: "governance_guard",
        status: "skipped",
        triggerSource: "admin_one_click",
        adminUid: actor.uid,
        adminEmail: actor.email || null,
      });

      return {
        success: false,
        executed: false,
        actionType: cleanAction,
        outcomeMessage: guidance,
        redirectTab: "disputes",
        executedAt: nowIso,
      };
    }

    default:
      throw new BadRequestError(`Unsupported AI agent actionType: ${cleanAction}`);
  }
}

export async function executeSentinelMitigationServer(
  db: any,
  actor: AdminActor,
  input: {
    anomalyId: string;
    actionType: "revoke_deal" | "throttle_ai" | "flag_kyc" | "dismiss" | "whitelist";
    targetUserId?: string;
    targetDealId?: string;
    note?: string;
  }
): Promise<{ success: boolean; message: string; resolutionStatus: string }> {
  if (!db) throw new ServiceUnavailableError("Database unavailable.");
  const anomalyId = String(input.anomalyId || "").trim().slice(0, 120);
  if (!anomalyId) throw new BadRequestError("anomalyId is required.");

  const nowIso = new Date().toISOString();
  const note = String(input.note || "").trim().slice(0, 400);
  let message = "";
  let resolutionStatus: "mitigated" | "dismissed" | "whitelisted" = "mitigated";

  switch (input.actionType) {
    case "revoke_deal": {
      if (!input.targetDealId) throw new BadRequestError("targetDealId is required to revoke a flash deal.");
      await db.collection("flash_deals").doc(input.targetDealId).set(
        {
          status: "paused",
          revokedByAdmin: true,
          revokedReason: note || "Sentinel security anomaly mitigation",
          updatedAt: nowIso,
        },
        { merge: true }
      );
      message = `Flash deal ${input.targetDealId} paused by Sentinel mitigation.`;
      break;
    }

    case "throttle_ai": {
      if (!input.targetUserId) throw new BadRequestError("targetUserId is required to throttle AI access.");
      const throttleUntil = new Date(Date.now() + 24 * 3_600_000).toISOString();
      await db.collection("users").doc(input.targetUserId).set(
        {
          aiThrottledUntil: throttleUntil,
          aiThrottleReason: note || "Sentinel anomaly AI rate throttle (24h)",
          updatedAt: nowIso,
        },
        { merge: true }
      );
      message = `AI endpoints throttled for user ${input.targetUserId} until ${throttleUntil}.`;
      break;
    }

    case "flag_kyc": {
      if (!input.targetUserId) throw new BadRequestError("targetUserId is required to flag KYC re-verification.");
      await db.collection("users").doc(input.targetUserId).set(
        {
          verificationStatus: "review_required",
          idVerified: false,
          kycFlagReason: note || "Sentinel anomaly mandatory KYC re-check",
          updatedAt: nowIso,
        },
        { merge: true }
      );
      await db.collection("public_profiles").doc(input.targetUserId).set(
        {
          idVerified: false,
          updatedAt: nowIso,
        },
        { merge: true }
      ).catch(() => {});
      await db.collection("notifications").add({
        userId: input.targetUserId,
        type: "kyc_review_required",
        title: "Account Verification Check Required",
        message: "Please re-confirm your identity documents in Profile → Verification to keep your verified badge active.",
        link: "/profile?tab=verification",
        read: false,
        source: "sentinel_guard",
        createdAt: nowIso,
      });
      message = `User ${input.targetUserId} flagged for mandatory KYC re-verification and notified.`;
      break;
    }

    case "dismiss": {
      resolutionStatus = "dismissed";
      message = `Anomaly ${anomalyId} dismissed and recorded.`;
      break;
    }

    case "whitelist": {
      resolutionStatus = "whitelisted";
      message = `Anomaly ${anomalyId} whitelisted and suppressed from active alerts.`;
      break;
    }

    default:
      throw new BadRequestError(`Unsupported Sentinel mitigation action: ${input.actionType}`);
  }

  // Persist resolution so dismissed/whitelisted/mitigated incidents stay resolved across refreshes
  await db.collection("sentinel_anomaly_resolutions").doc(anomalyId).set(
    {
      anomalyId,
      status: resolutionStatus,
      actionType: input.actionType,
      targetUserId: input.targetUserId || null,
      targetDealId: input.targetDealId || null,
      note: note || null,
      mitigatedBy: actor.email || actor.uid,
      mitigatedAt: nowIso,
    },
    { merge: true }
  );

  await writeAgentAuditLog(db, {
    agentType: "sentinel_guard",
    action: `SENTINEL_${input.actionType.toUpperCase()}`,
    details: message,
    payload: {
      anomalyId,
      targetUserId: input.targetUserId || null,
      targetDealId: input.targetDealId || null,
      note,
    },
    latencyMs: 1,
    tokensUsed: 0,
    modelUsed: "sentinel_enforcement",
    status: "executed",
    triggerSource: "admin_one_click",
    adminUid: actor.uid,
    adminEmail: actor.email || null,
  });

  return { success: true, message, resolutionStatus };
}

// ============================================================================
// PRIORITY 2 SERVER COMMANDS
// 1. Trader Retention Offer Redemption & Dismissal
// 2. Automated 7-Day Deduped Compliance Dispatches
// 3. Admin Verified UK Merchant Price Catalog CRUD + BOM Enrichment
// 4. Real Agent ROI & Daily Guardrail Summary
// ============================================================================

export async function redeemTraderRetentionOfferServer(
  db: any,
  uid: string,
  offerCode?: string
): Promise<{
  success: true;
  perkType: string;
  message: string;
  redeemedAt: string;
}> {
  if (!db) throw new ServiceUnavailableError("Database unavailable.");
  if (!uid) throw new ForbiddenError("Authentication required.");

  const userRef = db.collection("users").doc(uid);
  const userSnap = await userRef.get();
  if (!userSnap || !userSnap.exists) {
    throw new NotFoundError("Account not found.");
  }

  const userData = userSnap.data() || {};
  const offer = userData.activeRetentionOffer;
  if (!offer || typeof offer !== "object") {
    throw new NotFoundError("No active retention offer found on your account.");
  }

  const currentStatus = String(offer.status || "active").toLowerCase();
  if (currentStatus === "redeemed") {
    throw new BadRequestError("This retention offer has already been redeemed.");
  }
  if (currentStatus === "dismissed") {
    throw new BadRequestError("This retention offer was previously dismissed.");
  }
  if (offerCode && offer.discountCode && String(offerCode).trim() !== String(offer.discountCode).trim()) {
    throw new BadRequestError("Offer code does not match your active retention offer.");
  }

  const expiresMs = parseTimestampMs(offer.expiresAt);
  if (expiresMs !== null && expiresMs < Date.now()) {
    throw new BadRequestError("This retention offer has expired.");
  }

  const nowIso = new Date().toISOString();
  const rawPerk = String(offer.perkType || offer.actionType || "visibility_boost").toLowerCase();
  let perkType = "visibility_boost";
  let userUpdates: Record<string, any> = {};
  let publicProfileUpdates: Record<string, any> | null = null;
  let message = "14-day Priority Visibility Boost activated on your AnyTrader profile!";

  if (rawPerk.includes("quote") || rawPerk.includes("credit")) {
    perkType = "bonus_quotes";
    const currentCredits = Math.max(0, Number(userData.bonusQuoteCredits || 0));
    userUpdates = {
      bonusQuoteCredits: currentCredits + 5,
    };
    message = "5 Bonus Quote Credits have been added to your AnyTrader account!";
  } else if (rawPerk.includes("commission") || rawPerk.includes("discount")) {
    perkType = "commission_discount";
    const validUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
    userUpdates = {
      retentionCommissionDiscountPct: 2,
      retentionDiscountValidUntil: validUntil,
    };
    message = "2% Commission Discount activated for the next 30 days on completed jobs!";
  } else {
    perkType = "visibility_boost";
    const boostUntil = new Date(Date.now() + 14 * 86_400_000).toISOString();
    userUpdates = {
      visibilityBoostUntil: boostUntil,
      featuredRankBoost: 1.35,
    };
    publicProfileUpdates = {
      visibilityBoostUntil: boostUntil,
      featuredRankBoost: 1.35,
      updatedAt: nowIso,
    };
  }

  await userRef.set(
    {
      ...userUpdates,
      activeRetentionOffer: {
        ...offer,
        perkType,
        status: "redeemed",
        redeemedAt: nowIso,
      },
      updatedAt: nowIso,
    },
    { merge: true }
  );

  if (publicProfileUpdates) {
    await db
      .collection("public_profiles")
      .doc(uid)
      .set(publicProfileUpdates, { merge: true })
      .catch(() => {});
  }

  await writeAgentAuditLog(db, {
    agentType: "trader_churn",
    action: "RETENTION_OFFER_REDEEMED",
    details: `Trader ${uid} redeemed retention offer (${offer.discountCode || offer.code || "PERK"}) → ${perkType}.`,
    payload: { traderId: uid, perkType, discountCode: offer.discountCode || offer.code || null },
    latencyMs: 1,
    tokensUsed: 0,
    modelUsed: "perk_redeemer",
    status: "executed",
    triggerSource: "admin_one_click",
  });

  return { success: true, perkType, message, redeemedAt: nowIso };
}

export async function dismissTraderRetentionOfferServer(
  db: any,
  uid: string
): Promise<{ success: true }> {
  if (!db) throw new ServiceUnavailableError("Database unavailable.");
  if (!uid) throw new ForbiddenError("Authentication required.");

  const userRef = db.collection("users").doc(uid);
  const snap = await userRef.get();
  if (snap && snap.exists && snap.data()?.activeRetentionOffer) {
    const nowIso = new Date().toISOString();
    await userRef.set(
      {
        activeRetentionOffer: {
          ...snap.data().activeRetentionOffer,
          status: "dismissed",
          dismissedAt: nowIso,
        },
        updatedAt: nowIso,
      },
      { merge: true }
    );
  }
  return { success: true };
}

export async function runAutoComplianceDispatchesIfEnabled(
  db: any,
  complianceAlerts: Array<{
    id?: string;
    entityId?: string;
    targetUserId?: string;
    entityName?: string;
    certificateType?: string;
    recommendedAction?: string;
    propertyId?: string;
  }>
): Promise<{ dispatchedCount: number; skippedCooldownCount: number; emailQueuedCount: number }> {
  if (!db) return { dispatchedCount: 0, skippedCooldownCount: 0, emailQueuedCount: 0 };
  const settings = await getAiAgentSettingsServer(db);
  if (!settings.complianceGuardianEnabled || !settings.autoExecuteComplianceDispatches) {
    return { dispatchedCount: 0, skippedCooldownCount: 0, emailQueuedCount: 0 };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cooldownMs = 7 * 86_400_000;
  let dispatchedCount = 0;
  let skippedCooldownCount = 0;
  let emailQueuedCount = 0;

  for (const alert of complianceAlerts.slice(0, 50)) {
    const targetUserId = String(alert.targetUserId || "").trim();
    if (!targetUserId) continue;
    const dedupeKey = `${String(alert.entityId || targetUserId).replace(/[^a-zA-Z0-9_-]/g, "")}_${String(
      alert.certificateType || "compliance"
    ).replace(/[^a-zA-Z0-9_-]/g, "")}`.slice(0, 100);

    const logRef = db.collection("compliance_dispatch_log").doc(dedupeKey);
    const prevSnap = await logRef.get().catch(() => null);
    if (prevSnap && prevSnap.exists) {
      const lastSentMs = parseTimestampMs(prevSnap.data()?.lastDispatchedAt);
      if (lastSentMs !== null && nowMs - lastSentMs < cooldownMs) {
        skippedCooldownCount++;
        continue;
      }
    }

    const entityName = String(alert.entityName || "Account").slice(0, 120);
    const message = String(
      alert.recommendedAction || "Your statutory compliance certificate is expiring soon. Please renew promptly."
    ).slice(0, 600);

    await db.collection("notifications").add({
      userId: targetUserId,
      type: "compliance_alert",
      title: `Automated Compliance Reminder: ${entityName}`.slice(0, 140),
      message,
      link: alert.propertyId ? `/profile#properties` : `/profile?tab=verification`,
      read: false,
      source: "compliance_guardian_auto_cron",
      createdAt: nowIso,
    });

    if (settings.complianceEmailAlertsEnabled) {
      const userSnap = await db.collection("users").doc(targetUserId).get().catch(() => null);
      const email = userSnap?.exists ? userSnap.data()?.email : null;
      if (email) {
        await db.collection("email_queue").add({
          to: email,
          userId: targetUserId,
          subject: `Automated Compliance Reminder: ${entityName}`.slice(0, 140),
          body: message,
          type: "compliance_alert",
          status: "queued",
          createdAt: nowIso,
        });
        emailQueuedCount++;
      }
    }

    await logRef.set(
      {
        dedupeKey,
        targetUserId,
        entityName,
        certificateType: alert.certificateType || "compliance",
        lastDispatchedAt: nowIso,
      },
      { merge: true }
    );
    dispatchedCount++;
  }

  if (dispatchedCount > 0) {
    await writeAgentAuditLog(db, {
      agentType: "compliance_guardian",
      action: "AUTO_DISPATCH_COMPLIANCE_REMINDERS",
      details: `Auto-dispatched ${dispatchedCount} compliance reminder(s) (${skippedCooldownCount} skipped by 7-day cooldown, ${emailQueuedCount} email(s) queued).`,
      payload: { dispatchedCount, skippedCooldownCount, emailQueuedCount },
      latencyMs: 1,
      tokensUsed: 0,
      modelUsed: "deterministic_cron",
      status: "executed",
      triggerSource: "autonomous_cron",
    });
  }

  return { dispatchedCount, skippedCooldownCount, emailQueuedCount };
}

export interface MerchantCatalogItem {
  id: string;
  materialName: string;
  sku: string;
  category: string;
  merchantName: string;
  unit: string;
  tradePrice: number;
  retailPrice: number;
  region: string;
  updatedAt: string;
  updatedBy?: string;
}

export async function listMerchantPriceCatalogServer(
  db: any,
  maxItems: number = 200
): Promise<MerchantCatalogItem[]> {
  if (!db) return [];
  const snap = await db.collection("merchant_price_catalog").limit(Math.min(200, Math.max(1, maxItems))).get();
  return (snap.docs || []).map((d: any) => ({
    id: d.id,
    ...(d.data() || {}),
  })) as MerchantCatalogItem[];
}

export async function upsertMerchantPriceCatalogServer(
  db: any,
  actor: AdminActor,
  rawItems: Array<Record<string, any>>
): Promise<{ upsertedCount: number; items: MerchantCatalogItem[] }> {
  if (!db) throw new ServiceUnavailableError("Database unavailable.");
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new BadRequestError("Provide at least one merchant catalog item.");
  }
  if (rawItems.length > 200) {
    throw new BadRequestError("Maximum 200 merchant catalog items per upload.");
  }

  const nowIso = new Date().toISOString();
  const saved: MerchantCatalogItem[] = [];

  for (const raw of rawItems) {
    const materialName = String(raw.materialName || raw.name || "").trim().slice(0, 140);
    const merchantName = String(raw.merchantName || raw.merchant || "").trim().slice(0, 80);
    const tradePrice = roundMoney(Number(raw.tradePrice ?? raw.price ?? 0));
    const retailPrice = roundMoney(Number(raw.retailPrice ?? tradePrice * 1.18));
    if (!materialName || !merchantName || !Number.isFinite(tradePrice) || tradePrice <= 0) {
      continue;
    }

    const sku = String(raw.sku || "").trim().slice(0, 50);
    const category = String(raw.category || "General Building").trim().slice(0, 60);
    const unit = String(raw.unit || "unit").trim().slice(0, 40);
    const region = String(raw.region || "UK Wide").trim().slice(0, 60);

    const safeId =
      String(raw.id || "")
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 80) ||
      `${merchantName}_${sku || materialName}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 80);

    const record: MerchantCatalogItem = {
      id: safeId,
      materialName,
      sku: sku || `SKU-${safeId.slice(-6).toUpperCase()}`,
      category,
      merchantName,
      unit,
      tradePrice,
      retailPrice: retailPrice >= tradePrice ? retailPrice : roundMoney(tradePrice * 1.15),
      region,
      updatedAt: nowIso,
      updatedBy: actor.email || actor.uid,
    };

    await db.collection("merchant_price_catalog").doc(safeId).set(record, { merge: true });
    saved.push(record);
  }

  if (saved.length === 0) {
    throw new BadRequestError("No valid merchant rows found (materialName, merchantName, and positive tradePrice are required).");
  }

  await writeAgentAuditLog(db, {
    agentType: "materials_arbitrage",
    action: "MERCHANT_CATALOG_UPSERTED",
    details: `Upserted ${saved.length} verified UK merchant SKU price(s).`,
    payload: { upsertedCount: saved.length },
    latencyMs: 1,
    tokensUsed: 0,
    modelUsed: "catalog_manager",
    status: "executed",
    triggerSource: "admin_portal",
    adminUid: actor.uid,
    adminEmail: actor.email || null,
  });

  return { upsertedCount: saved.length, items: saved };
}

export async function deleteMerchantPriceCatalogItemServer(
  db: any,
  actor: AdminActor,
  itemId: string
): Promise<{ success: true }> {
  if (!db) throw new ServiceUnavailableError("Database unavailable.");
  const cleanId = String(itemId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (!cleanId) throw new BadRequestError("Valid itemId is required.");

  await db.collection("merchant_price_catalog").doc(cleanId).delete();
  await writeAgentAuditLog(db, {
    agentType: "materials_arbitrage",
    action: "MERCHANT_CATALOG_DELETED",
    details: `Deleted verified merchant SKU ${cleanId}.`,
    payload: { itemId: cleanId },
    latencyMs: 1,
    tokensUsed: 0,
    modelUsed: "catalog_manager",
    status: "executed",
    triggerSource: "admin_portal",
    adminUid: actor.uid,
    adminEmail: actor.email || null,
  });

  return { success: true };
}

export async function lookupVerifiedMerchantPrices(
  db: any,
  items: Array<Record<string, any>>
): Promise<Array<Record<string, any>>> {
  if (!db || !Array.isArray(items) || items.length === 0) return items;
  try {
    const catalog = await listMerchantPriceCatalogServer(db, 200);
    if (catalog.length === 0) return items;

    return items.map((item) => {
      const nameLower = String(item?.name || "").toLowerCase();
      if (!nameLower) return item;
      const match = catalog.find((c) => {
        const cName = c.materialName.toLowerCase();
        if (nameLower.includes(cName) || cName.includes(nameLower)) return true;
        const cTokens = cName.split(/\s+/).filter((t) => t.length >= 4);
        const hits = cTokens.filter((t) => nameLower.includes(t));
        return cTokens.length >= 2 && hits.length >= 2;
      });
      if (!match) return item;
      return {
        ...item,
        sku: match.sku || item.sku,
        unitCost: match.tradePrice,
        retailCost: match.retailPrice,
        suggestedSupplier: match.merchantName,
        priceSource: "verified_catalog",
      };
    });
  } catch {
    return items;
  }
}

export async function getAgentRoiAndGuardrailSummaryServer(db: any): Promise<{
  dateKey: string;
  guardrailSettings: {
    perAgentDailyBudgetGbp: number;
    perAgentDailyMaxRuns: number;
  };
  roi: {
    retentionOffersIssued: number;
    retentionOffersRedeemed: number;
    retentionRedemptionRatePct: number;
    conciergeBriefedJobs: number;
    avgQuotesOnBriefedJobs: number;
    complianceRemindersDispatched: number;
    verifiedCatalogSkus: number;
    queuedSocialDrafts: number;
  };
  dailyUsageByAgent: Array<{
    agentType: string;
    runs: number;
    tokensUsed: number;
    estimatedCostGbp: number;
    failureCount: number;
    consecutiveFailures: number;
    lastStatus: string;
    lastError: string | null;
    isAlerting: boolean;
  }>;
  consecutiveFailureAlerts: Array<{
    agentType: string;
    consecutiveFailures: number;
    lastError: string | null;
  }>;
  generatedAt: string;
}> {
  if (!db) throw new ServiceUnavailableError("Database unavailable.");
  const dateKey = getTodayDateKey();
  const [settings, usersSnap, jobsSnap, logsSnap, usageSnap, catalogCount, socialQueueCount] =
    await Promise.all([
      getAiAgentSettingsServer(db),
      db.collection("users").limit(500).get(),
      db.collection("jobs").limit(500).get(),
      db.collection("ai_agent_audit_logs").limit(200).get().catch(() => ({ docs: [] })),
      db.collection("ai_agent_daily_usage").where("dateKey", "==", dateKey).limit(50).get().catch(() => ({ docs: [] })),
      getCollectionTotalCount(db, "merchant_price_catalog", 0),
      getCollectionTotalCount(db, "social_campaign_queue", 0),
    ]);

  let retentionOffersIssued = 0;
  let retentionOffersRedeemed = 0;
  for (const d of usersSnap.docs || []) {
    const offer = d.data()?.activeRetentionOffer;
    if (offer && typeof offer === "object") {
      retentionOffersIssued++;
      if (String(offer.status || "").toLowerCase() === "redeemed") {
        retentionOffersRedeemed++;
      }
    }
  }

  let conciergeBriefedJobs = 0;
  let briefedJobsQuoteSum = 0;
  for (const d of jobsSnap.docs || []) {
    const j = d.data() || {};
    if (j.conciergeSummary) {
      conciergeBriefedJobs++;
      briefedJobsQuoteSum += Math.max(0, Number(j.quoteCount || 0));
    }
  }

  let complianceRemindersDispatched = 0;
  for (const d of logsSnap.docs || []) {
    const log = d.data() || {};
    const act = String(log.action || "");
    if (act === "DISPATCH_COMPLIANCE_REMINDER") {
      complianceRemindersDispatched++;
    } else if (act === "AUTO_DISPATCH_COMPLIANCE_REMINDERS") {
      complianceRemindersDispatched += Math.max(1, Number(log.payload?.dispatchedCount || 1));
    }
  }

  const dailyUsageByAgent = (usageSnap.docs || []).map((d: any) => {
    const row = d.data() || {};
    const consecutiveFailures = Number(row.consecutiveFailures || 0);
    return {
      agentType: String(row.agentType || d.id),
      runs: Number(row.runs || 0),
      tokensUsed: Number(row.tokensUsed || 0),
      estimatedCostGbp: roundMoney(Number(row.estimatedCostGbp || 0)),
      failureCount: Number(row.failureCount || 0),
      consecutiveFailures,
      lastStatus: String(row.lastStatus || "unknown"),
      lastError: row.lastError || null,
      isAlerting: consecutiveFailures >= 3,
    };
  });

  const consecutiveFailureAlerts = dailyUsageByAgent
    .filter((a) => a.isAlerting)
    .map((a) => ({
      agentType: a.agentType,
      consecutiveFailures: a.consecutiveFailures,
      lastError: a.lastError,
    }));

  return {
    dateKey,
    guardrailSettings: {
      perAgentDailyBudgetGbp: Number(settings.perAgentDailyBudgetGbp || 5.0),
      perAgentDailyMaxRuns: Number(settings.perAgentDailyMaxRuns || 50),
    },
    roi: {
      retentionOffersIssued,
      retentionOffersRedeemed,
      retentionRedemptionRatePct:
        retentionOffersIssued > 0
          ? Math.round((retentionOffersRedeemed / retentionOffersIssued) * 100)
          : 0,
      conciergeBriefedJobs,
      avgQuotesOnBriefedJobs:
        conciergeBriefedJobs > 0
          ? Math.round((briefedJobsQuoteSum / conciergeBriefedJobs) * 10) / 10
          : 0,
      complianceRemindersDispatched,
      verifiedCatalogSkus: catalogCount,
      queuedSocialDrafts: socialQueueCount,
    },
    dailyUsageByAgent,
    consecutiveFailureAlerts,
    generatedAt: new Date().toISOString(),
  };
}

