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
import { ServiceUnavailableError } from "./httpErrors.ts";

export interface AiBudgetSnapshot {
  enabled: boolean;
  limitGbp: number;
  currentSpendGbp: number;
  fetchedAtMs: number;
}

const DEFAULT_CACHE_TTL_MS = 15_000;
let cachedBudget: AiBudgetSnapshot | null = null;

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
  options?: { bypassCache?: boolean; cacheTtlMs?: number }
): Promise<AiBudgetSnapshot> {
  const now = Date.now();
  const ttlMs = options?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  if (!options?.bypassCache && cachedBudget && now - cachedBudget.fetchedAtMs < ttlMs) {
    return cachedBudget;
  }

  if (!db || typeof db.collection !== "function") {
    return {
      enabled: false,
      limitGbp: 0,
      currentSpendGbp: 0,
      fetchedAtMs: now,
    };
  }

  try {
    const snap = await db.collection("platform_config").doc("global").get();
    const exists = typeof snap?.exists === "function" ? snap.exists() : Boolean(snap?.exists);
    const data = exists ? (typeof snap.data === "function" ? snap.data() : snap.data) || {} : {};
    const snapshot: AiBudgetSnapshot = {
      enabled: data.aiBudgetEnabled === true,
      limitGbp: toFiniteNonNegative(data.aiBudgetLimit, 0),
      currentSpendGbp: toFiniteNonNegative(data.aiCurrentSpend, 0),
      fetchedAtMs: now,
    };
    cachedBudget = snapshot;
    return snapshot;
  } catch (err: any) {
    // Fail-open on transient metadata read issues if cache exists; otherwise do not crash server ingress
    if (cachedBudget) {
      return cachedBudget;
    }
    console.warn("[AI Budget Guard] Could not read platform_config/global:", err?.message || err);
    return {
      enabled: false,
      limitGbp: 0,
      currentSpendGbp: 0,
      fetchedAtMs: now,
    };
  }
}

/**
 * Verifies that platform AI spend is within the admin-configured monthly budget cap.
 * Throws ServiceUnavailableError (HTTP 503, code: AI_BUDGET_EXCEEDED) when exceeded.
 */
export async function assertAiBudgetAvailable(
  db: any,
  options?: { operationName?: string; bypassCache?: boolean }
): Promise<{ enabled: boolean; limitGbp: number; currentSpendGbp: number }> {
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

  return {
    enabled: snapshot.enabled,
    limitGbp: snapshot.limitGbp,
    currentSpendGbp: snapshot.currentSpendGbp,
  };
}

/**
 * Atomically increments `platform_config/global.aiCurrentSpend` after a successful AI call.
 * Keeps in-process cache synchronized immediately so burst requests respect the cap.
 */
export async function recordAiSpendIncrement(
  db: any,
  operationName?: string,
  costOverrideGbp?: number
): Promise<{ recorded: boolean; deltaGbp: number }> {
  const deltaGbp =
    typeof costOverrideGbp === "number" && Number.isFinite(costOverrideGbp) && costOverrideGbp > 0
      ? Number(costOverrideGbp.toFixed(6))
      : resolveEstimatedAiCallCostGbp(operationName);

  if (cachedBudget) {
    cachedBudget = {
      ...cachedBudget,
      currentSpendGbp: Number((cachedBudget.currentSpendGbp + deltaGbp).toFixed(6)),
    };
  }

  if (!db || typeof db.collection !== "function") {
    return { recorded: false, deltaGbp };
  }

  const nowIso = new Date().toISOString();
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
          aiLastSpendAt: nowIso,
          aiLastOperation: operationName || "gemini_call",
        },
        { merge: true }
      );
      return { recorded: true, deltaGbp };
    }

    // Fallback for in-memory test harnesses without FieldValue.increment evaluation
    const existingSnap = await configRef.get();
    const exists =
      typeof existingSnap?.exists === "function" ? existingSnap.exists() : Boolean(existingSnap?.exists);
    const existingData = exists
      ? (typeof existingSnap.data === "function" ? existingSnap.data() : existingSnap.data) || {}
      : {};
    const nextSpend = Number(
      (toFiniteNonNegative(existingData.aiCurrentSpend, 0) + deltaGbp).toFixed(6)
    );
    const nextCount = toFiniteNonNegative(existingData.aiCallCount, 0) + 1;

    await configRef.set(
      {
        aiCurrentSpend: nextSpend,
        aiCallCount: nextCount,
        aiLastSpendAt: nowIso,
        aiLastOperation: operationName || "gemini_call",
      },
      { merge: true }
    );
    if (cachedBudget) {
      cachedBudget = { ...cachedBudget, currentSpendGbp: nextSpend };
    }
    return { recorded: true, deltaGbp };
  } catch (err: any) {
    console.warn("[AI Budget Guard] Failed to persist AI spend increment:", err?.message || err);
    return { recorded: false, deltaGbp };
  }
}
