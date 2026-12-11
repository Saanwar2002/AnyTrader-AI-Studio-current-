/**
 * AnyTrader V8.4 — Express Routes for:
 * 1. End-User AI Data Rights & Consent Controls (`/api/intelligence/my-ai-consent`)
 * 2. Admin AI Governance, Auto-Training & Partner API Key Console (`/api/admin/intelligence/*`)
 * 3. Secured External Partner AI Training & Benchmark Gateway (`/api/v1/partner/*`)
 *
 * Security Guarantees:
 * - End-user routes strictly bind to Firebase Auth `req.user.uid`.
 * - Admin routes enforce `requireAdmin` + mutate checks (read-only auditors blocked from minting/revoking keys).
 * - External Partner Gateway authenticates ONLY via `X-AnyTrader-API-Key` verified with HMAC-SHA256 + timingSafeEqual,
 *   global kill switch, IP allowlist, granular scopes, per-minute sliding-window rate limits, daily/monthly quotas,
 *   and automated anomaly suspension on repeated misuse.
 */

import type { Express, Request, Response, NextFunction } from 'express';
import type * as admin from 'firebase-admin';
import {
  partnerApiKeyService,
  PARTNER_API_SCOPES,
  PARTNER_LICENSE_TIERS,
  PartnerApiKeyValidationError,
  type PartnerApiScope,
  type PartnerLicenseTierId,
  type PartnerKeyStatus,
} from './partnerApiKeyService';
import {
  getAccountAiConsent,
  updateAccountAiConsent,
  exportConsentedTrainingJobsForPartner,
} from './piiRedactionAndExport';
import { botAutoTrainingEngine } from './botAutoTrainingEngine';
import {
  HOMEOWNER_AMBER_PERKS,
  TRADER_AMBER_PERKS,
  getAmberCampaignConfig,
  updateAmberCampaignConfig,
  getUserAmberPromptEligibility,
  handleAmberOptInPromptResponse,
} from './amberOptInCampaign';

export interface IntelligenceApiRouteDeps {
  getDb: () => admin.firestore.Firestore | null;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  requireAdmin: (req: Request, res: Response, next: NextFunction) => void;
  requireAdminMutate?: (req: Request, res: Response, next: NextFunction) => void;
  requireCronOrAdmin: (req: Request, res: Response, next: NextFunction) => void;
  runWithSchedulerLease: (
    jobName: string,
    leaseMs: number,
    fn: () => Promise<any>
  ) => Promise<any>;
  sendHttpError: (res: Response, err: any, req?: Request) => void;
}

function getPartnerApiKeyHeader(req: Request): string | undefined {
  const direct = req.header('x-anytrader-api-key');
  if (direct && direct.trim()) return direct.trim();
  const authHeader = req.header('authorization') || '';
  if (authHeader.startsWith('ApiKey ')) {
    return authHeader.slice(7).trim();
  }
  return undefined;
}

function getRequestClientIp(req: Request): string {
  const forwarded = req.header('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function registerIntelligenceApiRoutes(
  app: Express,
  deps: IntelligenceApiRouteDeps
): void {
  const syncDbBindings = (): admin.firestore.Firestore | null => {
    const db = deps.getDb();
    partnerApiKeyService.setFirestoreDb(db);
    botAutoTrainingEngine.setFirestoreDb(db);
    return db;
  };
  const adminMutateGuard =
    deps.requireAdminMutate || ((_req: Request, _res: Response, next: NextFunction) => next());

  // =========================================================================
  // 1. END-USER AI DATA RIGHTS & CONSENT CONTROLS (Terms & Privacy §8.3)
  // =========================================================================

  app.get('/api/intelligence/my-ai-consent', deps.requireAuth, async (req, res) => {
    try {
      const db = syncDbBindings();
      const user = (req as any).user;
      const profile = await getAccountAiConsent(db, user.uid);
      res.json({ success: true, consent: profile });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  app.post('/api/intelligence/my-ai-consent', deps.requireAuth, async (req, res) => {
    try {
      const db = syncDbBindings();
      if (!db) {
        return res.status(503).json({ error: 'Database unavailable. Please try again shortly.' });
      }
      const user = (req as any).user;
      const {
        internalAiUse,
        externalAiTrainingOptIn,
        commercialLicensingOptIn,
        reConsentCeremony,
        reason,
      } = req.body || {};

      if (typeof internalAiUse !== 'boolean' || typeof externalAiTrainingOptIn !== 'boolean') {
        return res.status(400).json({
          error: 'Both internalAiUse and externalAiTrainingOptIn boolean flags are required.',
        });
      }

      const result = await updateAccountAiConsent({
        db,
        uid: user.uid,
        internalAiUse,
        externalAiTrainingOptIn,
        commercialLicensingOptIn:
          typeof commercialLicensingOptIn === 'boolean'
            ? commercialLicensingOptIn
            : externalAiTrainingOptIn,
        reConsentCeremony: Boolean(reConsentCeremony),
        reason: typeof reason === 'string' ? reason : undefined,
      });

      res.json({
        success: true,
        consent: result.profile,
        revocationNoticeId: result.revocationNoticeId || null,
      });
    } catch (err: any) {
      if (err?.message?.includes('re-consent')) {
        return res.status(409).json({ error: err.message, requiresReConsent: true });
      }
      deps.sendHttpError(res, err, req);
    }
  });

  // Periodic Amber Zone Opt-In Dialog Eligibility (every 90 days, max 3 declines -> permanent stop)
  app.get('/api/intelligence/amber-opt-in/eligibility', deps.requireAuth, async (req, res) => {
    try {
      const db = syncDbBindings();
      const user = (req as any).user;
      const eligibility = await getUserAmberPromptEligibility(db, user.uid);
      res.json({ success: true, eligibility });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  // Record user action on Periodic Amber Zone Opt-In Dialog (accept + grant real-time perk | decline | never_ask)
  app.post('/api/intelligence/amber-opt-in/respond', deps.requireAuth, async (req, res) => {
    try {
      const db = syncDbBindings();
      if (!db) {
        return res.status(503).json({ error: 'Database unavailable. Please try again shortly.' });
      }
      const user = (req as any).user;
      const action = req.body?.action;
      if (action !== 'accept' && action !== 'decline' && action !== 'never_ask') {
        return res.status(400).json({ error: "Invalid action. Must be 'accept', 'decline', or 'never_ask'." });
      }
      const outcome = await handleAmberOptInPromptResponse({
        db,
        uid: user.uid,
        action,
      });
      res.json(outcome);
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  // =========================================================================
  // 2. ADMIN AI GOVERNANCE, AUTO-TRAINING & PARTNER API KEY CONSOLE
  // =========================================================================

  app.get('/api/admin/intelligence/overview', deps.requireAdmin, async (req, res) => {
    try {
      const db = syncDbBindings();
      const [config, activeSnapshot, partnerKeys, auditLogs, amberCampaign] = await Promise.all([
        botAutoTrainingEngine.getConfig(),
        botAutoTrainingEngine.getActiveSnapshot(true),
        partnerApiKeyService.listPartnerKeys(100),
        partnerApiKeyService.listAuditLogs(60),
        getAmberCampaignConfig(db),
      ]);

      let internalOptOutCount = 0;
      let externalOptInCount = 0;
      let amberPerksClaimedCount = 0;
      let amberPermanentlySuppressedCount = 0;
      let totalConsentRecords = 0;
      let revocationNoticeCount = 0;
      let recentTrainingRuns: any[] = [];

      if (db) {
        const [controlsSnap, revocationsSnap, runsSnap] = await Promise.all([
          db.collection('ai_usage_controls').limit(500).get(),
          db.collection('partner_revocation_notices').orderBy('effectiveAt', 'desc').limit(50).get(),
          db.collection('platform_ai_knowledge_runs').orderBy('trainedAt', 'desc').limit(15).get(),
        ]);

        totalConsentRecords = controlsSnap.size;
        for (const doc of controlsSnap.docs) {
          const d = doc.data() || {};
          if (d.status === 'revoked' || d.internalAiUse === false || d.purposes?.internal_ai_use === 'denied') {
            internalOptOutCount++;
          }
          if (
            d.status === 'active' &&
            d.trainingConsent === 'opt_in' &&
            d.purposes?.external_ai_training === 'allowed'
          ) {
            externalOptInCount++;
          }
          if (d.amberPerkClaimedAt) amberPerksClaimedCount++;
          if (d.promptPermanentlySuppressed) amberPermanentlySuppressedCount++;
        }
        revocationNoticeCount = revocationsSnap.size;
        recentTrainingRuns = runsSnap.docs.map((d) => d.data());
      }

      const activeKeyCount = partnerKeys.filter((k) => k.status === 'active').length;
      const suspendedKeyCount = partnerKeys.filter((k) => k.status === 'suspended').length;
      const estimatedMonthlyPartnerRevenueGbp = Number(
        partnerKeys
          .filter((k) => k.status === 'active')
          .reduce((sum, k) => sum + Number(k.usage?.estimatedMonthlyBillGbp || k.monthlyFeeGbp || 0), 0)
          .toFixed(2)
      );
      const blockedMisuseCount = auditLogs.filter((e) => e.outcome === 'denied').length;

      res.json({
        success: true,
        config,
        amberCampaign,
        homeownerPerks: HOMEOWNER_AMBER_PERKS,
        traderPerks: TRADER_AMBER_PERKS,
        activeSnapshot,
        recentTrainingRuns,
        partnerKeys,
        auditLogs,
        tiers: PARTNER_LICENSE_TIERS,
        availableScopes: PARTNER_API_SCOPES,
        metrics: {
          totalConsentRecords,
          internalOptOutCount,
          externalOptInCount,
          amberPerksClaimedCount,
          amberPermanentlySuppressedCount,
          revocationNoticeCount,
          activeKeyCount,
          suspendedKeyCount,
          blockedMisuseCount,
          estimatedMonthlyPartnerRevenueGbp,
        },
      });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  app.post('/api/admin/intelligence/config', deps.requireAdmin, adminMutateGuard, async (req, res) => {
    try {
      syncDbBindings();
      const user = (req as any).user;
      const { autoTrainEnabled, externalPartnerApiEnabled, minRegionalSamples } = req.body || {};

      const patch: Record<string, any> = {};
      if (typeof autoTrainEnabled === 'boolean') patch.autoTrainEnabled = autoTrainEnabled;
      if (typeof externalPartnerApiEnabled === 'boolean') {
        patch.externalPartnerApiEnabled = externalPartnerApiEnabled;
      }
      if (typeof minRegionalSamples === 'number' && Number.isFinite(minRegionalSamples)) {
        patch.minRegionalSamples = Math.max(2, Math.min(50, Math.floor(minRegionalSamples)));
      }

      const updated = await botAutoTrainingEngine.updateConfig(patch, user.uid);
      res.json({ success: true, config: updated });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  // Admin: Configure Periodic Amber Zone Opt-In Campaign & Role-Specific Perks
  app.post('/api/admin/intelligence/amber-campaign', deps.requireAdmin, adminMutateGuard, async (req, res) => {
    try {
      const db = syncDbBindings();
      if (!db) {
        return res.status(503).json({ error: 'Database unavailable.' });
      }
      const user = (req as any).user;
      const updated = await updateAmberCampaignConfig(db, req.body || {}, user.uid);
      res.json({ success: true, amberCampaign: updated });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  app.post('/api/admin/intelligence/bot/retrain', deps.requireAdmin, adminMutateGuard, async (req, res) => {
    try {
      syncDbBindings();
      const result = await botAutoTrainingEngine.runAutoTrainingCycle('admin_manual', true);
      if (!result.ran) {
        return res.status(503).json({ success: false, error: result.reason || 'Retrain failed' });
      }
      res.json({ success: true, snapshot: result.snapshot });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  // Cloud Scheduler / Cron parity endpoint for automated built-in AI bot retraining
  app.post('/api/cron/bot-auto-training', deps.requireCronOrAdmin, async (req, res) => {
    try {
      syncDbBindings();
      const outcome = await deps.runWithSchedulerLease('bot_auto_training', 180000, async () =>
        botAutoTrainingEngine.runAutoTrainingCycle('scheduled_cron', false)
      );
      res.json({
        success: true,
        job: 'bot-auto-training',
        outcome: outcome || { ran: false, reason: 'lease_busy' },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  // Mint a new Partner API Key (returns raw key ONCE)
  app.post('/api/admin/intelligence/partner-keys', deps.requireAdmin, adminMutateGuard, async (req, res) => {
    try {
      syncDbBindings();
      const user = (req as any).user;
      const {
        partnerName,
        partnerEmail,
        organization,
        licenseTier,
        scopes,
        allowedIps,
        rateLimitPerMinute,
        dailyRecordQuota,
        monthlyRecordQuota,
        expiresInDays,
      } = req.body || {};

      const { record, rawApiKey } = await partnerApiKeyService.mintPartnerKey({
        partnerName,
        partnerEmail,
        organization,
        licenseTier: (licenseTier || 'sandbox_eval') as PartnerLicenseTierId,
        scopes: Array.isArray(scopes) ? (scopes as PartnerApiScope[]) : ['benchmarks:read'],
        allowedIps: Array.isArray(allowedIps)
          ? allowedIps
          : typeof allowedIps === 'string'
          ? allowedIps.split(',').map((s) => s.trim()).filter(Boolean)
          : [],
        rateLimitPerMinute,
        dailyRecordQuota,
        monthlyRecordQuota,
        expiresInDays,
        createdBy: user.uid,
      });

      res.status(201).json({
        success: true,
        key: record,
        rawApiKey,
        warning: 'Store this API key securely now. It is hashed with HMAC-SHA256 and cannot be retrieved again.',
      });
    } catch (err: any) {
      if (err instanceof PartnerApiKeyValidationError) {
        return res.status(400).json({ error: err.message });
      }
      deps.sendHttpError(res, err, req);
    }
  });

  // Rotate Partner API Key secret
  app.post('/api/admin/intelligence/partner-keys/:keyId/rotate', deps.requireAdmin, adminMutateGuard, async (req, res) => {
    try {
      syncDbBindings();
      const user = (req as any).user;
      const { keyId } = req.params;
      const { record, rawApiKey } = await partnerApiKeyService.rotatePartnerKey(keyId, user.uid);
      res.json({
        success: true,
        key: record,
        rawApiKey,
        warning: 'Previous API key secret is immediately invalidated. Copy the new key now.',
      });
    } catch (err: any) {
      if (err instanceof PartnerApiKeyValidationError) {
        return res.status(400).json({ error: err.message });
      }
      deps.sendHttpError(res, err, req);
    }
  });

  // Suspend, Reactivate, or Permanently Revoke Partner API Key
  app.post('/api/admin/intelligence/partner-keys/:keyId/status', deps.requireAdmin, adminMutateGuard, async (req, res) => {
    try {
      syncDbBindings();
      const user = (req as any).user;
      const { keyId } = req.params;
      const { status, reason } = req.body || {};
      if (!['active', 'suspended', 'revoked'].includes(status)) {
        return res.status(400).json({ error: "Invalid status. Must be 'active', 'suspended', or 'revoked'." });
      }

      const record = await partnerApiKeyService.updatePartnerKeyStatus(
        keyId,
        status as PartnerKeyStatus,
        user.uid,
        typeof reason === 'string' ? reason : undefined
      );
      res.json({ success: true, key: record });
    } catch (err: any) {
      if (err instanceof PartnerApiKeyValidationError) {
        return res.status(400).json({ error: err.message });
      }
      deps.sendHttpError(res, err, req);
    }
  });

  // =========================================================================
  // 3. SECURED EXTERNAL PARTNER AI TRAINING & BENCHMARK GATEWAY (`/api/v1/partner/*`)
  // =========================================================================

  // 3a. Aggregated, k-Anonymous UK Trade Benchmarks (scope: benchmarks:read)
  app.get('/api/v1/partner/benchmarks', async (req, res) => {
    try {
      syncDbBindings();
      const clientIp = getRequestClientIp(req);
      const authResult = await partnerApiKeyService.verifyAndAuthorizeRequest({
        rawApiKey: getPartnerApiKeyHeader(req),
        requiredScope: 'benchmarks:read',
        clientIp,
        endpoint: '/api/v1/partner/benchmarks',
        requestedRecordCount: 1,
      });

      if (!authResult.allowed || !authResult.keyRecord) {
        if (authResult.retryAfterSeconds) {
          res.setHeader('Retry-After', String(authResult.retryAfterSeconds));
        }
        return res.status(authResult.statusCode).json({
          success: false,
          code: authResult.errorCode,
          error: authResult.errorMessage,
        });
      }

      const [snapshot, cfg] = await Promise.all([
        botAutoTrainingEngine.getActiveSnapshot(false),
        botAutoTrainingEngine.getConfig(),
      ]);
      const minCatSamples = Math.max(3, cfg.minCategorySamplesForPartner || 5);
      const categoryQuery = String(req.query.category || '').trim().toLowerCase();
      // Green Zone k-anonymity guard: only expose category buckets with >= minCatSamples jobs
      const benchmarks = (snapshot?.categoryBenchmarks || []).filter(
        (b) =>
          b.sampleCount >= minCatSamples &&
          (categoryQuery ? b.category.toLowerCase().includes(categoryQuery) : true)
      );

      await partnerApiKeyService.recordSuccessfulUsage({
        keyId: authResult.keyRecord.keyId,
        endpoint: '/api/v1/partner/benchmarks',
        requiredScope: 'benchmarks:read',
        recordsReturned: benchmarks.length,
        clientIp,
      });

      res.json({
        success: true,
        partner: authResult.keyRecord.partnerName,
        licenseTier: authResult.keyRecord.licenseTier,
        snapshotVersion: snapshot?.version || 0,
        trainedAt: snapshot?.trainedAt || null,
        benchmarks,
        regionalFactors: snapshot?.regionalPriceFactors || [],
      });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  // 3b. Consent-Gated, PII-Redacted Training Jobs Feed (scope: training:jobs_read)
  app.get('/api/v1/partner/training/jobs', async (req, res) => {
    try {
      const db = syncDbBindings();
      if (!db) {
        return res.status(503).json({ success: false, error: 'Database unavailable' });
      }
      const clientIp = getRequestClientIp(req);
      const requestedLimit = Math.max(1, Math.min(100, Math.floor(Number(req.query.limit || 25))));

      const authResult = await partnerApiKeyService.verifyAndAuthorizeRequest({
        rawApiKey: getPartnerApiKeyHeader(req),
        requiredScope: 'training:jobs_read',
        clientIp,
        endpoint: '/api/v1/partner/training/jobs',
        requestedRecordCount: requestedLimit,
      });

      if (!authResult.allowed || !authResult.keyRecord) {
        if (authResult.retryAfterSeconds) {
          res.setHeader('Retry-After', String(authResult.retryAfterSeconds));
        }
        return res.status(authResult.statusCode).json({
          success: false,
          code: authResult.errorCode,
          error: authResult.errorMessage,
        });
      }

      const categoryFilter = typeof req.query.category === 'string' ? req.query.category : undefined;
      const exported = await exportConsentedTrainingJobsForPartner({
        db,
        partnerKeyId: authResult.keyRecord.keyId,
        partnerName: authResult.keyRecord.partnerName,
        limit: requestedLimit,
        tradeCategory: categoryFilter,
      });

      await partnerApiKeyService.recordSuccessfulUsage({
        keyId: authResult.keyRecord.keyId,
        endpoint: '/api/v1/partner/training/jobs',
        requiredScope: 'training:jobs_read',
        recordsReturned: exported.records.length,
        clientIp,
      });

      res.json({
        success: true,
        batchId: exported.batchId,
        watermarkSha256: exported.watermarkSha256,
        recordCount: exported.records.length,
        complianceNotice:
          'All records are strictly from explicitly opted-in accounts, PII-scrubbed, outward-postcode-only, and subject to AnyTrader revocation feed compliance.',
        records: exported.records,
      });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });

  // 3c. Partner Consent Revocation & Erasure Feed (scope: revocations:read)
  app.get('/api/v1/partner/revocations', async (req, res) => {
    try {
      const db = syncDbBindings();
      if (!db) {
        return res.status(503).json({ success: false, error: 'Database unavailable' });
      }
      const clientIp = getRequestClientIp(req);
      const authResult = await partnerApiKeyService.verifyAndAuthorizeRequest({
        rawApiKey: getPartnerApiKeyHeader(req),
        requiredScope: 'revocations:read',
        clientIp,
        endpoint: '/api/v1/partner/revocations',
        requestedRecordCount: 1,
      });

      if (!authResult.allowed || !authResult.keyRecord) {
        if (authResult.retryAfterSeconds) {
          res.setHeader('Retry-After', String(authResult.retryAfterSeconds));
        }
        return res.status(authResult.statusCode).json({
          success: false,
          code: authResult.errorCode,
          error: authResult.errorMessage,
        });
      }

      const since = typeof req.query.since === 'string' ? req.query.since.trim() : '';
      const snap = await db
        .collection('partner_revocation_notices')
        .orderBy('effectiveAt', 'desc')
        .limit(100)
        .get();

      const notices = snap.docs
        .map((d) => d.data())
        .filter((n: any) => (!since ? true : String(n.effectiveAt || '') >= since));

      await partnerApiKeyService.recordSuccessfulUsage({
        keyId: authResult.keyRecord.keyId,
        endpoint: '/api/v1/partner/revocations',
        requiredScope: 'revocations:read',
        recordsReturned: notices.length,
        clientIp,
      });

      res.json({
        success: true,
        noticeCount: notices.length,
        notices,
      });
    } catch (err: any) {
      deps.sendHttpError(res, err, req);
    }
  });
}
