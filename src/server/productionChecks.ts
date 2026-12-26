import fs from "node:fs";
import path from "node:path";

/**
 * Pre-Production Readiness Invariant Checks & Live Runtime Readiness Gate for AnyTrader V6+
 *
 * Covers:
 * - AT-ADMIN-PROD-AUDIT-01: Mandatory secret entropy, Stripe webhook prefix, named DB ID
 * - Audit Phase 5 (AT-07):
 *   - Non-production environments NEVER receive "GO" / "GO_WITH_ACCEPTED_RISKS" — strictly "NON_PRODUCTION_NOT_APPROVED"
 *   - Bounded real Firestore live readiness probe (`probeFirestoreReadiness`) with timeout and secret redaction
 *   - Fail-closed startup preflight policy + self-healing runtime readiness gate (`/api/ready` + middleware + scheduler gate)
 */
export const EXPECTED_PRODUCTION_DATABASE_ID = "ai-studio-anytrader-44dab8b3-bbc9-4352-b725-2cbe7a1dfd2a";

export type ProductionOverallStatus =
  | "GO"
  | "GO_WITH_ACCEPTED_RISKS"
  | "NO_GO"
  | "NON_PRODUCTION_NOT_APPROVED";

export interface ProductionCheckResult {
  name: string;
  category: "SECURITY" | "FINANCIAL" | "DATABASE" | "CONFIG";
  status: "PASS" | "WARN" | "FAIL";
  message: string;
  details?: Record<string, any>;
}

export interface ProductionAuditReport {
  timestamp: string;
  environment: string;
  overallStatus: ProductionOverallStatus;
  productionApprovalGranted: boolean;
  databaseProbeStatus: "UNTESTED_STATIC_CHECK" | "PASS" | "FAIL";
  checks: ProductionCheckResult[];
}

export interface FirestoreReadinessProbeResult {
  status: "PASS" | "FAIL";
  tested: boolean;
  latencyMs: number;
  message: string;
  errorCode?: string;
  error?: string;
}

export interface RuntimeReadinessReport extends ProductionAuditReport {
  ready: boolean;
  databaseProbe: FirestoreReadinessProbeResult;
}

export interface StartupPreflightPolicyDecision {
  isProd: boolean;
  shouldExitProcess: boolean;
  blockProtectedTraffic: boolean;
  pauseBackgroundSchedulers: boolean;
  failedChecks: string[];
  degradedReason: string | null;
}

export function redactSecretsFromText(input: unknown): string {
  const raw = typeof input === "string" ? input : String(input ?? "");
  if (!raw) return "";
  return raw
    .replace(/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{8,}\b/g, "[REDACTED_STRIPE_KEY]")
    .replace(/\bwhsec_[A-Za-z0-9]{8,}\b/g, "[REDACTED_WEBHOOK_SECRET]")
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, "[REDACTED_GOOGLE_API_KEY]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g, "[REDACTED_JWT]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED_TOKEN]")
    .replace(/(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi, "$1[REDACTED_CREDENTIALS]@")
    .replace(/\b(AC[0-9a-fA-F]{32})\b/g, "[REDACTED_TWILIO_SID]")
    .replace(/((?:secret|token|password|apikey|api_key|auth_token|private_key)\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, "$1[REDACTED]");
}

function resolveConfiguredDatabaseId(env: Record<string, string | undefined>): string | null {
  if (env.FIRESTORE_DATABASE_ID && env.FIRESTORE_DATABASE_ID.trim()) {
    return env.FIRESTORE_DATABASE_ID.trim();
  }
  try {
    const configPath = path.join(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (typeof parsed?.firestoreDatabaseId === "string" && parsed.firestoreDatabaseId.trim()) {
        return parsed.firestoreDatabaseId.trim();
      }
    }
  } catch {
    // Fall through to null
  }
  return null;
}

export function runProductionChecks(env = process.env, dbInstance?: any): ProductionAuditReport {
  const isProd = env.NODE_ENV === "production";
  const checks: ProductionCheckResult[] = [];

  const sensitiveKeys = [
    { key: "STRIPE_SECRET_KEY", category: "FINANCIAL" as const, requiredInProd: true },
    { key: "STRIPE_WEBHOOK_SECRET", category: "FINANCIAL" as const, requiredInProd: true },
    { key: "GEMINI_API_KEY", category: "SECURITY" as const, requiredInProd: true },
    { key: "JWT_SECRET", category: "SECURITY" as const, requiredInProd: true },
    { key: "CRON_SECRET", category: "SECURITY" as const, requiredInProd: true },
    { key: "APP_URL", category: "CONFIG" as const, requiredInProd: true },
    { key: "ALLOWED_ORIGINS", category: "CONFIG" as const, requiredInProd: true },
  ];

  for (const { key, category, requiredInProd } of sensitiveKeys) {
    const val = env[key];
    if (!val) {
      if (isProd && requiredInProd) {
        checks.push({
          name: `Env Check: ${key}`,
          category,
          status: "FAIL",
          message: `Mandatory production secret '${key}' is missing.`,
        });
      } else {
        checks.push({
          name: `Env Check: ${key}`,
          category,
          status: "WARN",
          message: `Secret '${key}' is not configured. Development fallbacks may apply.`,
        });
      }
    } else if (val.length < 12 || ["test", "12345", "changeme", "default"].includes(val.toLowerCase())) {
      checks.push({
        name: `Entropy Check: ${key}`,
        category,
        status: isProd ? "FAIL" : "WARN",
        message: `Secret '${key}' exhibits dangerously low entropy or placeholder value.`,
      });
    } else {
      checks.push({
        name: `Entropy Check: ${key}`,
        category,
        status: "PASS",
        message: `Secret '${key}' is configured with valid entropy.`,
      });
    }
  }

  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
  if (webhookSecret && !webhookSecret.startsWith("whsec_")) {
    checks.push({
      name: "Stripe Webhook Secret Format",
      category: "FINANCIAL",
      status: isProd ? "FAIL" : "WARN",
      message: "STRIPE_WEBHOOK_SECRET must be a valid Stripe signing secret starting with 'whsec_'.",
    });
  } else if (webhookSecret) {
    checks.push({
      name: "Stripe Webhook Secret Format",
      category: "FINANCIAL",
      status: "PASS",
      message: "STRIPE_WEBHOOK_SECRET matches expected Stripe signing secret prefix.",
    });
  }

  if (isProd && env.ALLOW_MOCK_PAYMENTS === "true") {
    checks.push({
      name: "Mock Payment Gate",
      category: "FINANCIAL",
      status: "FAIL",
      message: "ALLOW_MOCK_PAYMENTS must strictly be disabled ('false') in production environments.",
    });
  } else {
    checks.push({
      name: "Mock Payment Gate",
      category: "FINANCIAL",
      status: "PASS",
      message: "Mock payments are correctly disabled or restricted to non-production environments.",
    });
  }

  if (env.ALLOW_DEGRADED_AUTH === "true") {
    checks.push({
      name: "Degraded Auth Gate",
      category: "SECURITY",
      status: isProd ? "FAIL" : "WARN",
      message: isProd
        ? "ALLOW_DEGRADED_AUTH must strictly be disabled ('false') in production environments."
        : "ALLOW_DEGRADED_AUTH is enabled for non-production development.",
    });
  } else {
    checks.push({
      name: "Degraded Auth Gate",
      category: "SECURITY",
      status: "PASS",
      message: "Degraded authentication fallback is disabled.",
    });
  }

  if (isProd) {
    if (env.APP_URL && !env.APP_URL.startsWith("https://")) {
      checks.push({
        name: "HTTPS Protocol Enforced",
        category: "SECURITY",
        status: "FAIL",
        message: "APP_URL must use https:// in production.",
      });
    }
    if (!env.ALLOWED_ORIGINS || env.ALLOWED_ORIGINS === "*" || env.ALLOWED_ORIGINS.includes("localhost")) {
      checks.push({
        name: "Strict CORS Configuration",
        category: "SECURITY",
        status: "FAIL",
        message: "ALLOWED_ORIGINS must be strictly defined (no wildcards or localhost) in production.",
      });
    } else {
      checks.push({
        name: "Strict CORS Configuration",
        category: "SECURITY",
        status: "PASS",
        message: "CORS strictly configured for production.",
      });
    }
  }

  const configuredDbId = resolveConfiguredDatabaseId(env);
  if (!configuredDbId || configuredDbId === "(default)") {
    checks.push({
      name: "Named Firestore Database Configuration",
      category: "DATABASE",
      status: isProd ? "FAIL" : "WARN",
      message: `Firestore database ID is '${configuredDbId || "unset"}'; expected named production database '${EXPECTED_PRODUCTION_DATABASE_ID}'.`,
    });
  } else if (configuredDbId !== EXPECTED_PRODUCTION_DATABASE_ID) {
    checks.push({
      name: "Named Firestore Database Configuration",
      category: "DATABASE",
      status: isProd ? "FAIL" : "WARN",
      message: `Configured Firestore database ID '${configuredDbId}' does not match expected '${EXPECTED_PRODUCTION_DATABASE_ID}'.`,
    });
  } else {
    checks.push({
      name: "Named Firestore Database Configuration",
      category: "DATABASE",
      status: "PASS",
      message: `Named Firestore database '${configuredDbId}' verified.`,
    });
  }

  if (dbInstance && typeof dbInstance.collection === "function") {
    checks.push({
      name: "Firestore Connectivity",
      category: "DATABASE",
      status: "PASS",
      message: "Firebase Admin Firestore client initialized (run live /api/ready probe to confirm live database round-trip).",
    });
  } else if (dbInstance) {
    checks.push({
      name: "Firestore Connectivity",
      category: "DATABASE",
      status: isProd ? "FAIL" : "WARN",
      message: "Firestore handle does not expose a valid collection() interface (placeholder objects are rejected).",
    });
  } else {
    checks.push({
      name: "Firestore Connectivity",
      category: "DATABASE",
      status: isProd ? "FAIL" : "WARN",
      message: "Server Firestore client not initialized (live database probe untested).",
    });
  }

  const hasFailures = checks.some((c) => c.status === "FAIL");
  const hasWarnings = checks.some((c) => c.status === "WARN");

  let overallStatus: ProductionOverallStatus;
  if (hasFailures) {
    overallStatus = "NO_GO";
  } else if (!isProd) {
    overallStatus = "NON_PRODUCTION_NOT_APPROVED";
  } else if (hasWarnings) {
    overallStatus = "GO_WITH_ACCEPTED_RISKS";
  } else {
    overallStatus = "GO";
  }

  return {
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV || "development",
    overallStatus,
    productionApprovalGranted: isProd && overallStatus === "GO",
    databaseProbeStatus: "UNTESTED_STATIC_CHECK",
    checks,
  };
}

export async function probeFirestoreReadiness(
  dbInstance: any,
  options: { timeoutMs?: number; probeCollection?: string; probeDocId?: string } = {}
): Promise<FirestoreReadinessProbeResult> {
  const { timeoutMs = 3000, probeCollection = "platform_config", probeDocId = "global" } = options;
  const startedAt = Date.now();

  if (!dbInstance || typeof dbInstance.collection !== "function") {
    return {
      status: "FAIL",
      tested: false,
      latencyMs: Date.now() - startedAt,
      message: "Firestore client is not initialized.",
      errorCode: "DB_UNINITIALIZED",
    };
  }

  let docRef: any;
  try {
    const colRef = dbInstance.collection(probeCollection);
    if (!colRef || typeof colRef.doc !== "function") {
      return {
        status: "FAIL",
        tested: false,
        latencyMs: Date.now() - startedAt,
        message: "Firestore client handle is invalid (missing collection().doc()).",
        errorCode: "DB_INVALID_HANDLE",
      };
    }
    docRef = colRef.doc(probeDocId);
    if (!docRef || typeof docRef.get !== "function") {
      return {
        status: "FAIL",
        tested: false,
        latencyMs: Date.now() - startedAt,
        message: "Firestore document reference is invalid (missing .get()).",
        errorCode: "DB_INVALID_DOC_REF",
      };
    }
  } catch (err: any) {
    return {
      status: "FAIL",
      tested: false,
      latencyMs: Date.now() - startedAt,
      message: "Failed to construct Firestore readiness probe reference.",
      errorCode: "DB_PROBE_SETUP_ERROR",
      error: redactSecretsFromText(err?.message || String(err)),
    };
  }

  let timerId: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      Promise.resolve(docRef.get()),
      new Promise((_, reject) => {
        timerId = setTimeout(() => {
          const timeoutErr: any = new Error(`Firestore readiness probe timed out after ${timeoutMs}ms`);
          timeoutErr.code = "PROBE_TIMEOUT";
          reject(timeoutErr);
        }, timeoutMs);
        if (typeof (timerId as any)?.unref === "function") {
          (timerId as any).unref();
        }
      }),
    ]);

    const latencyMs = Date.now() - startedAt;
    return {
      status: "PASS",
      tested: true,
      latencyMs,
      message: `Live Firestore read probe succeeded in ${latencyMs}ms.`,
    };
  } catch (err: any) {
    const latencyMs = Date.now() - startedAt;
    const redactedError = redactSecretsFromText(err?.message || String(err));
    const errorCode = String(err?.code || "PROBE_FAILED");
    return {
      status: "FAIL",
      tested: true,
      latencyMs,
      message: `Live Firestore read probe failed: ${redactedError}`,
      errorCode,
      error: redactedError,
    };
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

export async function runRuntimeReadinessCheck(
  env = process.env,
  dbInstance?: any,
  options: { timeoutMs?: number } = {}
): Promise<RuntimeReadinessReport> {
  const isProd = env.NODE_ENV === "production";
  const staticReport = runProductionChecks(env, dbInstance);
  const databaseProbe = await probeFirestoreReadiness(dbInstance, options);

  const checks: ProductionCheckResult[] = staticReport.checks.map((c) => {
    if (c.name !== "Firestore Connectivity") return c;
    return {
      name: "Firestore Connectivity",
      category: "DATABASE",
      status: databaseProbe.status === "PASS" ? "PASS" : "FAIL",
      message: databaseProbe.message,
      details: {
        tested: databaseProbe.tested,
        latencyMs: databaseProbe.latencyMs,
        ...(databaseProbe.errorCode ? { errorCode: databaseProbe.errorCode } : {}),
      },
    };
  });

  const hasFailures = checks.some((c) => c.status === "FAIL");
  const hasWarnings = checks.some((c) => c.status === "WARN");

  let overallStatus: ProductionOverallStatus;
  if (hasFailures) {
    overallStatus = "NO_GO";
  } else if (!isProd) {
    overallStatus = "NON_PRODUCTION_NOT_APPROVED";
  } else if (hasWarnings) {
    overallStatus = "GO_WITH_ACCEPTED_RISKS";
  } else {
    overallStatus = "GO";
  }

  const ready = isProd
    ? !hasFailures && databaseProbe.status === "PASS"
    : databaseProbe.status === "PASS";

  return {
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV || "development",
    overallStatus,
    productionApprovalGranted: isProd && overallStatus === "GO" && databaseProbe.status === "PASS",
    databaseProbeStatus: databaseProbe.status,
    ready,
    databaseProbe,
    checks,
  };
}

export function evaluateStartupPreflightPolicy(
  preflight: ProductionAuditReport,
  env = process.env
): StartupPreflightPolicyDecision {
  const isProd = env.NODE_ENV === "production";
  const failedChecks = preflight.checks.filter((c) => c.status === "FAIL").map((c) => c.name);

  if (isProd && preflight.overallStatus === "NO_GO") {
    return {
      isProd: true,
      shouldExitProcess: env.STRICT_PREFLIGHT_EXIT === "true",
      blockProtectedTraffic: true,
      pauseBackgroundSchedulers: true,
      failedChecks,
      degradedReason: redactSecretsFromText(
        `Production readiness checks failed (${failedChecks.join(", ") || "unknown"})`
      ),
    };
  }

  return {
    isProd,
    shouldExitProcess: false,
    blockProtectedTraffic: false,
    pauseBackgroundSchedulers: false,
    failedChecks,
    degradedReason: null,
  };
}

export interface RuntimeReadinessGate {
  isBlocked: () => boolean;
  getReason: () => string | null;
  getLastReport: () => RuntimeReadinessReport | null;
  setBlocked: (blocked: boolean, reason?: string | null) => void;
  shouldPauseSchedulers: () => boolean;
  refreshReadiness: (force?: boolean) => Promise<RuntimeReadinessReport>;
  middleware: () => (req: any, res: any, next: any) => Promise<void> | void;
}

const READINESS_BYPASS_PATHS = new Set([
  "/api/health",
  "/api/ready",
  "/api/maintenance/status",
]);

export function createRuntimeReadinessGate(options: {
  env?: Record<string, string | undefined>;
  getDb: () => any;
  initialBlocked?: boolean;
  initialReason?: string | null;
  probeIntervalMs?: number;
  timeoutMs?: number;
}): RuntimeReadinessGate {
  const envRef = options.env || process.env;
  const probeIntervalMs = options.probeIntervalMs ?? 5000;
  const timeoutMs = options.timeoutMs ?? 3000;

  let blocked = Boolean(options.initialBlocked);
  let reason: string | null = options.initialReason ? redactSecretsFromText(options.initialReason) : null;
  let lastReport: RuntimeReadinessReport | null = null;
  let lastCheckedAtMs = 0;

  const isProd = () => envRef.NODE_ENV === "production";

  const refreshReadiness = async (force = false): Promise<RuntimeReadinessReport> => {
    const now = Date.now();
    if (!force && lastReport && now - lastCheckedAtMs < probeIntervalMs) {
      return lastReport;
    }

    const report = await runRuntimeReadinessCheck(envRef, options.getDb(), { timeoutMs });
    lastReport = report;
    lastCheckedAtMs = Date.now();

    if (report.ready) {
      blocked = false;
      reason = null;
    } else if (isProd()) {
      blocked = true;
      const failedNames = report.checks.filter((c) => c.status === "FAIL").map((c) => c.name);
      reason = redactSecretsFromText(
        `Runtime readiness check failed: ${failedNames.join(", ") || report.databaseProbe.message}`
      );
    }
    return report;
  };

  return {
    isBlocked: () => blocked,
    getReason: () => reason,
    getLastReport: () => lastReport,
    setBlocked: (nextBlocked: boolean, nextReason?: string | null) => {
      blocked = Boolean(nextBlocked);
      reason = nextReason ? redactSecretsFromText(nextReason) : null;
    },
    shouldPauseSchedulers: () => isProd() && blocked,
    refreshReadiness,
    middleware: () => async (req: any, res: any, next: any) => {
      if (!isProd() || !blocked) {
        return next();
      }
      const reqPath = String(req?.path || req?.originalUrl || "").split("?")[0];
      if (!reqPath.startsWith("/api/") || READINESS_BYPASS_PATHS.has(reqPath)) {
        return next();
      }

      const report = await refreshReadiness(false);
      if (!blocked && report.ready) {
        return next();
      }

      return res.status(503).json({
        error: "Service temporarily unavailable: production readiness checks have not passed.",
        code: "SERVICE_NOT_READY",
        ready: false,
        reason: reason || "Production readiness gate active",
      });
    },
  };
}
