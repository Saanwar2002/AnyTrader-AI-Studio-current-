import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  EXPECTED_PRODUCTION_DATABASE_ID,
  runProductionChecks,
  redactSecretsFromText,
  probeFirestoreReadiness,
  runRuntimeReadinessCheck,
  evaluateStartupPreflightPolicy,
  createRuntimeReadinessGate,
} from "../../src/server/productionChecks";

function makeSyntheticSecretFixtures() {
  return {
    stripeLive: ["sk", "live", "000000000000000000000000"].join("_"),
    stripeWebhook: ["whsec", "000000000000000000000000"].join("_"),
    googleApi: ["AIza", "SyFakeKeyForUnitTestOnly12345678"].join(""),
    dirtyStripe: ["sk", "live", "1234567890abcdef"].join("_"),
    dirtyWebhook: ["whsec", "abcdef1234567890"].join("_"),
    dirtyGoogle: ["AIza", "SyAbCdEfGhIjKlMnOpQrStUv"].join(""),
    probeStripe: ["sk", "live", "abcdef1234567890"].join("_"),
  };
}

function makeValidProdEnv(): Record<string, string> {
  const secrets = makeSyntheticSecretFixtures();
  return {
    NODE_ENV: "production",
    STRIPE_SECRET_KEY: secrets.stripeLive,
    STRIPE_WEBHOOK_SECRET: secrets.stripeWebhook,
    GEMINI_API_KEY: secrets.googleApi,
    JWT_SECRET: "super-strong-jwt-secret-value-for-testing",
    CRON_SECRET: "super-strong-cron-secret-value-for-testing",
    APP_URL: "https://anytrader.example.com",
    ALLOWED_ORIGINS: "https://anytrader.example.com",
    FIRESTORE_DATABASE_ID: EXPECTED_PRODUCTION_DATABASE_ID,
    ALLOW_MOCK_PAYMENTS: "false",
    ALLOW_DEGRADED_AUTH: "false",
  };
}

function makeWorkingDbMock() {
  return {
    collection: () => ({
      doc: () => ({
        get: async () => ({ exists: true, data: () => ({ ok: true }) }),
      }),
    }),
  };
}

describe("Audit Phase 5 — Release Checks & Live Readiness Gate (AT-07)", () => {
  it("never grants production GO in non-production and rejects truthy placeholder DB objects", () => {
    const devReport = runProductionChecks({ NODE_ENV: "development" }, {} as any);
    expect(devReport.overallStatus).toBe("NON_PRODUCTION_NOT_APPROVED");
    expect(devReport.productionApprovalGranted).toBe(false);
    expect(devReport.databaseProbeStatus).toBe("UNTESTED_STATIC_CHECK");

    const dbCheck = devReport.checks.find((c) => c.name === "Firestore Connectivity");
    expect(dbCheck?.status).toBe("WARN");
    expect(dbCheck?.message).toContain("placeholder");

    const prodPlaceholderReport = runProductionChecks(makeValidProdEnv(), {} as any);
    expect(prodPlaceholderReport.overallStatus).toBe("NO_GO");
    expect(prodPlaceholderReport.productionApprovalGranted).toBe(false);
  });

  it("redacts secrets from probe diagnostics and runs bounded live Firestore readiness checks", async () => {
    const secrets = makeSyntheticSecretFixtures();
    const dirty = `Auth error with ${secrets.dirtyStripe} ${secrets.dirtyWebhook} ${secrets.dirtyGoogle} Bearer secretToken999 https://user:pass123@db.internal`;
    const cleaned = redactSecretsFromText(dirty);
    expect(cleaned).not.toContain(secrets.dirtyStripe);
    expect(cleaned).not.toContain(secrets.dirtyWebhook);
    expect(cleaned).not.toContain(secrets.dirtyGoogle);
    expect(cleaned).not.toContain("secretToken999");
    expect(cleaned).not.toContain("pass123");

    const uninitProbe = await probeFirestoreReadiness(null);
    expect(uninitProbe.status).toBe("FAIL");
    expect(uninitProbe.errorCode).toBe("DB_UNINITIALIZED");

    const failingDb = {
      collection: () => ({
        doc: () => ({
          get: async () => {
            throw new Error(`Connection refused using ${secrets.probeStripe}`);
          },
        }),
      }),
    };
    const failProbe = await probeFirestoreReadiness(failingDb);
    expect(failProbe.status).toBe("FAIL");
    expect(failProbe.tested).toBe(true);
    expect(failProbe.message).toContain("[REDACTED_STRIPE_KEY]");
    expect(failProbe.message).not.toContain(secrets.probeStripe);

    const hangingDb = {
      collection: () => ({
        doc: () => ({
          get: () => new Promise(() => {}),
        }),
      }),
    };
    const timeoutProbe = await probeFirestoreReadiness(hangingDb, { timeoutMs: 25 });
    expect(timeoutProbe.status).toBe("FAIL");
    expect(timeoutProbe.errorCode).toBe("PROBE_TIMEOUT");

    const livePass = await runRuntimeReadinessCheck(makeValidProdEnv(), makeWorkingDbMock());
    expect(livePass.ready).toBe(true);
    expect(livePass.overallStatus).toBe("GO");
    expect(livePass.productionApprovalGranted).toBe(true);
    expect(livePass.databaseProbeStatus).toBe("PASS");
  });

  it("enforces fail-closed startup preflight policy in production and honors STRICT_PREFLIGHT_EXIT", () => {
    const failedProd = runProductionChecks({ NODE_ENV: "production" }, null);
    expect(failedProd.overallStatus).toBe("NO_GO");

    const degraded = evaluateStartupPreflightPolicy(failedProd, { NODE_ENV: "production" });
    expect(degraded.blockProtectedTraffic).toBe(true);
    expect(degraded.pauseBackgroundSchedulers).toBe(true);
    expect(degraded.shouldExitProcess).toBe(false);

    const strictExit = evaluateStartupPreflightPolicy(failedProd, {
      NODE_ENV: "production",
      STRICT_PREFLIGHT_EXIT: "true",
    });
    expect(strictExit.shouldExitProcess).toBe(true);
  });

  it("runtime readiness gate blocks protected APIs with 503, pauses schedulers, allows health/ready, and self-heals on DB recovery", async () => {
    let dbAvailable = false;
    const gate = createRuntimeReadinessGate({
      env: makeValidProdEnv(),
      getDb: () => (dbAvailable ? makeWorkingDbMock() : null),
      initialBlocked: true,
      initialReason: "Initial startup preflight failed",
      probeIntervalMs: 0,
    });

    expect(gate.isBlocked()).toBe(true);
    expect(gate.shouldPauseSchedulers()).toBe(true);

    const mw = gate.middleware();

    // Bypass health & ready routes
    let healthNext = false;
    await mw({ path: "/api/health" }, {}, () => {
      healthNext = true;
    });
    expect(healthNext).toBe(true);

    // Block protected API with 503 while DB unavailable
    let statusCode = 200;
    let body: any = null;
    await mw(
      { path: "/api/jobs" },
      {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: any) {
          body = payload;
          return this;
        },
      },
      () => {
        throw new Error("Should not call next() while blocked");
      }
    );
    expect(statusCode).toBe(503);
    expect(body?.code).toBe("SERVICE_NOT_READY");

    // Self-heal once DB becomes healthy
    dbAvailable = true;
    let healedNext = false;
    await mw({ path: "/api/jobs" }, {}, () => {
      healedNext = true;
    });
    expect(healedNext).toBe(true);
    expect(gate.isBlocked()).toBe(false);
    expect(gate.shouldPauseSchedulers()).toBe(false);
  });

  it("final-release-audit.mjs separates static audit from live DB probe and never grants GO in non-production", () => {
    const scriptPath = path.resolve(process.cwd(), "scripts/final-release-audit.mjs");

    const devRun = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, NODE_ENV: "development" },
      encoding: "utf8",
      timeout: 30000,
    });
    const devOutput = `${devRun.stdout || ""}\n${devRun.stderr || ""}`;
    expect(devRun.status).toBe(0);
    expect(devOutput).toContain("NON_PRODUCTION_NOT_APPROVED");
    expect(devOutput).toContain("LIVE DATABASE PROBE: UNTESTED");
    expect(devOutput).not.toContain("FINAL RELEASE DECISION: GO");

    const prodRun = spawnSync(process.execPath, [scriptPath], {
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
      },
      encoding: "utf8",
      timeout: 30000,
    });
    const prodOutput = `${prodRun.stdout || ""}\n${prodRun.stderr || ""}`;
    expect(prodRun.status).toBe(1);
    expect(prodOutput).toContain("FINAL RELEASE DECISION: NO-GO");
  });
});
