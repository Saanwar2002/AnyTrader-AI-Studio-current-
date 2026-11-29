/**
 * Server-Side Firebase App Check (Play Integrity / reCAPTCHA v3) Verification Middleware
 *
 * Protects sensitive ride, driver, and payment API routes from tampered/modded Android APKs
 * and scripted automation once Firebase App Check is enabled in the Firebase Console.
 *
 * Environment flags:
 * - `ENFORCE_APP_CHECK="true"`      -> Fail-closed: rejects missing or invalid `X-Firebase-AppCheck` tokens with 401.
 * - `APP_CHECK_MONITOR_ONLY="true"` -> Dry-run rollout: verifies and logs failures without blocking requests.
 * - Both unset / `"false"`          -> Pass-through for local development, preview, and unit test environments.
 */

import admin from "firebase-admin";
import type { Request, Response, NextFunction } from "express";

export interface AppCheckMiddlewareOptions {
  verifyToken?: (token: string) => Promise<Record<string, any>>;
  getEnforceFlag?: () => boolean;
  getMonitorFlag?: () => boolean;
  logger?: Pick<Console, "warn" | "error">;
}

function defaultVerifyAppCheckToken(token: string): Promise<Record<string, any>> {
  return admin.appCheck().verifyToken(token) as Promise<Record<string, any>>;
}

function extractAppCheckToken(req: Request): string {
  const fromHeaderFn = typeof req.header === "function" ? req.header("X-Firebase-AppCheck") : undefined;
  const fromHeadersMap =
    (req.headers?.["x-firebase-appcheck"] as string | string[] | undefined) ??
    (req.headers?.["X-Firebase-AppCheck"] as string | string[] | undefined);
  const raw = fromHeaderFn ?? (Array.isArray(fromHeadersMap) ? fromHeadersMap[0] : fromHeadersMap);
  return typeof raw === "string" ? raw.trim() : "";
}

export function createAppCheckMiddleware(options: AppCheckMiddlewareOptions = {}) {
  const verifyToken = options.verifyToken ?? defaultVerifyAppCheckToken;
  const getEnforceFlag = options.getEnforceFlag ?? (() => process.env.ENFORCE_APP_CHECK === "true");
  const getMonitorFlag = options.getMonitorFlag ?? (() => process.env.APP_CHECK_MONITOR_ONLY === "true");
  const logger = options.logger ?? console;

  return async function requireAppCheck(req: Request, res: Response, next: NextFunction) {
    const enforce = getEnforceFlag();
    const monitorOnly = getMonitorFlag();

    if (!enforce && !monitorOnly) {
      return next();
    }

    const token = extractAppCheckToken(req);
    if (!token) {
      if (enforce) {
        return res.status(401).json({
          error: "App integrity verification required. Please use the official app.",
          code: "APP_CHECK_MISSING",
        });
      }
      logger.warn(`[AppCheck Monitor] Missing X-Firebase-AppCheck header on ${req.method} ${req.path}`);
      return next();
    }

    try {
      const decoded = await verifyToken(token);
      (req as any).appCheck = decoded;
      return next();
    } catch (err: any) {
      const reason = typeof err?.message === "string" ? err.message.slice(0, 120) : "verification_failed";
      if (enforce) {
        logger.warn(`[AppCheck] Rejected invalid token on ${req.method} ${req.path}: ${reason}`);
        return res.status(401).json({
          error: "App integrity verification failed. Please update or restart the official app.",
          code: "APP_CHECK_INVALID",
        });
      }
      logger.warn(`[AppCheck Monitor] Invalid token on ${req.method} ${req.path}: ${reason}`);
      return next();
    }
  };
}
