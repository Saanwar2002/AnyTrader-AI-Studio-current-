/**
 * Server-Side AI Spend Metering & Monthly Budget-Cap Guard (Phase 6 — P6-01)
 *
 * Enforces `platform_config/global` AI budget controls:
 * - `aiBudgetEnabled: boolean`
 * - `aiBudgetLimit: number` (GBP)
 * - `aiCurrentSpend: number` (GBP)
 *
 * Wired into `/api/gemini/call`, `/api/gemini/stream`, and `/api/bookkeeping/ai/scan-receipt`.
 * Returns HTTP 503 (`AI_BUDGET_EXCEEDED`) when the budget cap is enabled and reached,
 * and atomically increments `aiCurrentSpend` after successful AI invocations.
 */

import * as admin from "firebase-admin";
import { ServiceUnavailableError, TooManyRequestsError } from "./httpErrors.ts";
import {
  resolveEffectiveMonetizationPolicy,
  type MonetizationMode,
} from "../lib/monetizationMode.ts";

export interface AiBudgetSnapshot {
  enabled: boolean;
  limitGbp: number;
  currentSpendGbp: number;
  spendMonthKey: string;
  monetizationMode: MonetizationMode;
  isMonetizationPaused: boolean;
  fairUseDailyAiCallsPerUser: number;
  fetchedAtMs: number;
}

const DEFAULT_CACHE_TTL_MS = 15_000;
let cachedBudget: AiBudgetSnapshot | null = null;
const userDailyAiUsage = new Map<string, number>();
let lastPrunedUtcDay = "";

function getUtcDayKey(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function getUtcMonthKey(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

function pruneStaleDailyUsageIfNeeded(todayKey: string): void {
  if (lastPrunedUtcDay === todayKey) return;
  for (const key of userDailyAiUsage.keys()) {
    if (!key.endsWith(`:${todayKey}`)) {
      userDailyAiUsage.delete(key);
    }
  }
  lastPrunedUtcDay = todayKey;
}

export function resetUserDailyAiCountsForTests(): void {
  userDailyAiUsage.clear();
  lastPrunedUtcDay = "";
}

const MULTIMODAL_OR_HEAVY_OPERATIONS = new Set<string>([
  "scanReceipt",
  "scanBookkeepingReceipt",
  "analyzeDocument",
  "analyzeJobPhotos",
  "analyzePropertyPhotos",
  "processVoiceAudio",
  "transcribeVoiceAudio",
  "generateBillOfMaterials",
  "generateJobBillOfMaterials",
  "runServerPlatformMisuseDeepScan",
  "runServerAutonomousAgentTask",
]);

const MEDIUM_OPERATIONS = new Set<string>([
  "callTradeBot",
  "callTradeBotStream",
  "streamDiagnostic",
  "generatePlatformInsights",
  "summarizeDispute",
  "analyzeRiskAlerts",
  "suggestNewCategories",
]);

export function resolveEstimatedAiCallCostGbp(operationName?: string): number {
  const op = String(operationName || "").trim();
  if (MULTIMODAL_OR_HEAVY_OPERATIONS.has(op)) {
    return 0.008;
  }
  if (MEDIUM_OPERATIONS.has(op)) {
    return 0.005;
  }
  return 0.002;
}

export function invalidateAiBudgetCache(): void {
  cachedBudget = null;
}

function toFiniteNonNegative(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

async function loadAiBudgetSnapshot(
  db: any,
  options?: { bypassCache?: boolean; cacheTtlMs?: number; nowMs?: number }
): Promise<AiBudgetSnapshot> {
  const now = options?.nowMs ?? Date.now();
  const currentMonthKey = getUtcMonthKey(now);
  const ttlMs = options?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  if (
    !options?.bypassCache &&
    cachedBudget &&
    now - cachedBudget.fetchedAtMs < ttlMs &&
    cachedBudget.spendMonthKey === currentMonthKey
  ) {
    return cachedBudget;
  }

  if (!db || typeof db.collection !== "function") {
    return {
      enabled: false,
      limitGbp: 0,
      currentSpendGbp: 0,
      spendMonthKey: currentMonthKey,
      monetizationMode: "live",
      isMonetizationPaused: false,
      fairUseDailyAiCallsPerUser: 0,
      fetchedAtMs: now,
    };
  }

  try {
    const configRef = db.collection("platform_config").doc("global");
    const snap = await configRef.get();
    const exists = typeof snap?.exists === "function" ? snap.exists() : Boolean(snap?.exists);
    const data = exists ? (typeof snap.data === "function" ? snap.data() : snap.data) || {} : {};
    const monetizationPolicy = resolveEffectiveMonetizationPolicy(data);

    const storedMonthKey = typeof data.aiSpendMonthKey === "string" ? data.aiSpendMonthKey.trim() : "";
    let currentSpendGbp = toFiniteNonNegative(data.aiCurrentSpend, 0);

    if (storedMonthKey && storedMonthKey !== currentMonthKey) {
      const archivedSpend = currentSpendGbp;
      currentSpendGbp = 0;
      const nowIso = new Date(now).toISOString();
      try {
        await configRef.set(
          {
            aiCurrentSpend: 0,
            aiCallCount: 0,
            aiSpendMonthKey: currentMonthKey,
            aiPreviousMonthSpend: archivedSpend,
            aiPreviousMonthKey: storedMonthKey,
            aiLastRolledOverAt: nowIso,
            aiBudgetAlertDismissedAt: null,
          },
          { merge: true }
        );
      } catch (rollErr: any) {
        console.warn("[AI Budget Guard] Monthly rollover write warning:", rollErr?.message || rollErr);
      }
    }

    const snapshot: AiBudgetSnapshot = {
      enabled: data.aiBudgetEnabled === true,
      limitGbp: toFiniteNonNegative(data.aiBudgetLimit, 0),
      currentSpendGbp,
      spendMonthKey: currentMonthKey,
      monetizationMode: monetizationPolicy.mode,
      isMonetizationPaused: monetizationPolicy.isPaused,
      fairUseDailyAiCallsPerUser: monetizationPolicy.fairUseDailyAiCallsPerUser,
      fetchedAtMs: now,
    };
    cachedBudget = snapshot;
    return snapshot;
  } catch (err: any) {
    if (cachedBudget && cachedBudget.spendMonthKey === currentMonthKey) {
      return cachedBudget;
    }
    console.warn("[AI Budget Guard] Could not read platform_config/global:", err?.message || err);
    const fallbackSnapshot: AiBudgetSnapshot = {
      enabled: false,
      limitGbp: 0,
      currentSpendGbp: 0,
      spendMonthKey: currentMonthKey,
      monetizationMode: "live",
      isMonetizationPaused: false,
      fairUseDailyAiCallsPerUser: 0,
      fetchedAtMs: now,
    };
    cachedBudget = fallbackSnapshot;
    return fallbackSnapshot;
  }
}

/**
 * Verifies that platform AI spend is within the admin-configured monthly budget cap,
 * and enforces per-user daily AI fair-use limits when Launch Growth / Beta mode is active.
 */
export async function assertAiBudgetAvailable(
  db: any,
  options?: {
    operationName?: string;
    bypassCache?: boolean;
    userId?: string | null;
    isAdmin?: boolean;
  }
): Promise<{
  enabled: boolean;
  limitGbp: number;
  currentSpendGbp: number;
  userDailyLimit: number;
  userDailyUsed: number;
}> {
  const snapshot = await loadAiBudgetSnapshot(db, { bypassCache: options?.bypassCache });

  if (snapshot.enabled && snapshot.currentSpendGbp >= snapshot.limitGbp) {
    throw new ServiceUnavailableError(
      `AI services are temporarily paused because the platform AI budget cap (£${snapshot.limitGbp.toFixed(2)}) has been reached.`,
      {
        code: "AI_BUDGET_EXCEEDED",
        aiBudgetLimit: snapshot.limitGbp,
        aiCurrentSpend: Number(snapshot.currentSpendGbp.toFixed(4)),
        operationName: options?.operationName || null,
      }
    );
  }

  let userDailyUsed = 0;
  const userDailyLimit =
    snapshot.isMonetizationPaused && !options?.isAdmin
      ? snapshot.fairUseDailyAiCallsPerUser
      : 0;

  if (userDailyLimit > 0 && options?.userId) {
    const todayKey = getUtcDayKey();
    pruneStaleDailyUsageIfNeeded(todayKey);
    const usageKey = `${options.userId}:${todayKey}`;
    userDailyUsed = userDailyAiUsage.get(usageKey) || 0;
    if (userDailyUsed >= userDailyLimit) {
      throw new TooManyRequestsError(
        `You have reached today's Launch fair-use limit of ${userDailyLimit} free AI assists. Your allowance resets automatically at midnight UTC.`
      );
    }
  }

  return {
    enabled: snapshot.enabled,
    limitGbp: snapshot.limitGbp,
    currentSpendGbp: snapshot.currentSpendGbp,
    userDailyLimit,
    userDailyUsed,
  };
}

/**
 * Atomically increments `platform_config/global.aiCurrentSpend` after a successful AI call.
 * Keeps in-process cache and per-user daily launch counter synchronized immediately.
 */
export async function recordAiSpendIncrement(
  db: any,
  operationName?: string,
  costOverrideGbp?: number,
  userId?: string | null
): Promise<{ recorded: boolean; deltaGbp: number }> {
  const deltaGbp =
    typeof costOverrideGbp === "number" && Number.isFinite(costOverrideGbp) && costOverrideGbp > 0
      ? Number(costOverrideGbp.toFixed(6))
      : resolveEstimatedAiCallCostGbp(operationName);

  if (userId) {
    const todayKey = getUtcDayKey();
    pruneStaleDailyUsageIfNeeded(todayKey);
    const usageKey = `${userId}:${todayKey}`;
    userDailyAiUsage.set(usageKey, (userDailyAiUsage.get(usageKey) || 0) + 1);
  }

  if (cachedBudget) {
    cachedBudget = {
      ...cachedBudget,
      currentSpendGbp: Number((cachedBudget.currentSpendGbp + deltaGbp).toFixed(6)),
    };
  }

  if (!db || typeof db.collection !== "function") {
    return { recorded: false, deltaGbp };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const currentMonthKey = getUtcMonthKey(nowMs);
  const configRef = db.collection("platform_config").doc("global");

  try {
    const canUseAdminIncrement =
      typeof admin?.firestore?.FieldValue?.increment === "function" &&
      typeof configRef.set === "function" &&
      !db.__isInMemoryTestDb;

    if (canUseAdminIncrement) {
      await configRef.set(
        {
          aiCurrentSpend: admin.firestore.FieldValue.increment(deltaGbp),
          aiCallCount: admin.firestore.FieldValue.increment(1),
          aiSpendMonthKey: currentMonthKey,
          aiLastSpendAt: nowIso,
          aiLastOperation: operationName || "gemini_call",
        },
        { merge: true }
      );
      return { recorded: true, deltaGbp };
    }

    const existingSnap = await configRef.get();
    const exists =
      typeof existingSnap?.exists === "function" ? existingSnap.exists() : Boolean(existingSnap?.exists);
    const existingData = exists
      ? (typeof existingSnap.data === "function" ? existingSnap.data() : existingSnap.data) || {}
      : {};
    const storedMonth = typeof existingData.aiSpendMonthKey === "string" ? existingData.aiSpendMonthKey.trim() : "";
    const baseSpend = storedMonth && storedMonth !== currentMonthKey ? 0 : toFiniteNonNegative(existingData.aiCurrentSpend, 0);
    const baseCount = storedMonth && storedMonth !== currentMonthKey ? 0 : toFiniteNonNegative(existingData.aiCallCount, 0);
    const nextSpend = Number((baseSpend + deltaGbp).toFixed(6));
    const nextCount = baseCount + 1;

    await configRef.set(
      {
        aiCurrentSpend: nextSpend,
        aiCallCount: nextCount,
        aiSpendMonthKey: currentMonthKey,
        aiLastSpendAt: nowIso,
        aiLastOperation: operationName || "gemini_call",
      },
      { merge: true }
    );
    if (cachedBudget) {
      cachedBudget = { ...cachedBudget, currentSpendGbp: nextSpend, spendMonthKey: currentMonthKey };
    }
    return { recorded: true, deltaGbp };
  } catch (err: any) {
    console.warn("[AI Budget Guard] Failed to persist AI spend increment:", err?.message || err);
    return { recorded: false, deltaGbp };
  }
}

export async function resetMonthlyAiSpendCommand(
  db: any,
  actor: { uid: string; email?: string; tier?: string },
  reason: string = "Admin manual monthly AI spend reset"
): Promise<{
  previousSpendGbp: number;
  currentSpendGbp: number;
  spendMonthKey: string;
  resetAt: string;
}> {
  if (!db || typeof db.collection !== "function") {
    throw new ServiceUnavailableError("Database unavailable for AI spend reset.");
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const currentMonthKey = getUtcMonthKey(nowMs);
  const configRef = db.collection("platform_config").doc("global");
  const snap = await configRef.get();
  const exists = typeof snap?.exists === "function" ? snap.exists() : Boolean(snap?.exists);
  const existing = exists ? (typeof snap.data === "function" ? snap.data() : snap.data) || {} : {};
  const previousSpendGbp = toFiniteNonNegative(existing.aiCurrentSpend, 0);

  await configRef.set(
    {
      aiCurrentSpend: 0,
      aiCallCount: 0,
      aiSpendMonthKey: currentMonthKey,
      aiPreviousMonthSpend: previousSpendGbp,
      aiLastManualResetAt: nowIso,
      aiLastManualResetByUid: actor.uid,
      aiBudgetAlertDismissedAt: null,
    },
    { merge: true }
  );

  await db.collection("admin_audit_logs").add({
    action: "AI_MONTHLY_SPEND_RESET",
    adminUid: actor.uid,
    adminEmail: actor.email || "",
    adminTier: actor.tier || "super_admin",
    previousSpendGbp,
    spendMonthKey: currentMonthKey,
    reason: String(reason || "Admin manual monthly AI spend reset").trim().slice(0, 300),
    timestamp: nowIso,
  });

  invalidateAiBudgetCache();

  return {
    previousSpendGbp,
    currentSpendGbp: 0,
    spendMonthKey: currentMonthKey,
    resetAt: nowIso,
  };
}
