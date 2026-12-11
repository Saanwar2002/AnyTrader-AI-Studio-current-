/**
 * AnyTrader V8.4 — Partner API Key Lifecycle, Anti-Misuse & Commercial Licensing Engine
 *
 * Security Invariants:
 * - Zero Plaintext Storage: Raw keys are shown ONCE at mint/rotate time and hashed with HMAC-SHA256 + server pepper.
 * - Constant-Time Comparison: Uses crypto.timingSafeEqual to prevent timing side-channels.
 * - Least-Privilege Scopes: Closed allowlist of scopes; external partners can never invoke internal user/admin routes.
 * - Multi-Layer Anti-Misuse: Global kill switch, expiry date, IP allowlist, per-minute sliding-window rate limits,
 *   daily & monthly record quotas, and automated anomaly suspension after repeated security violations.
 * - Commercial Licensing Tiers: Built-in monetization metadata for sandbox, growth, and enterprise partner contracts.
 */

import * as crypto from 'node:crypto';
import * as admin from 'firebase-admin';

export const PARTNER_API_SCOPES = [
  'benchmarks:read',
  'training:jobs_read',
  'training:property_read',
  'revocations:read',
] as const;

export type PartnerApiScope = (typeof PARTNER_API_SCOPES)[number];

export const PARTNER_LICENSE_TIERS = {
  sandbox_eval: {
    id: 'sandbox_eval',
    label: 'Sandbox Evaluation',
    monthlyBaseFeeGbp: 0,
    includedRecordsPerMonth: 250,
    overagePer1kRecordsGbp: 0,
    defaultRateLimitPerMinute: 15,
    defaultDailyRecordQuota: 50,
    allowedScopes: ['benchmarks:read', 'revocations:read'] as PartnerApiScope[],
  },
  growth_api: {
    id: 'growth_api',
    label: 'Growth AI Partner',
    monthlyBaseFeeGbp: 499,
    includedRecordsPerMonth: 25000,
    overagePer1kRecordsGbp: 18,
    defaultRateLimitPerMinute: 60,
    defaultDailyRecordQuota: 2500,
    allowedScopes: [
      'benchmarks:read',
      'training:jobs_read',
      'training:property_read',
      'revocations:read',
    ] as PartnerApiScope[],
  },
  enterprise_license: {
    id: 'enterprise_license',
    label: 'Enterprise Training License',
    monthlyBaseFeeGbp: 1999,
    includedRecordsPerMonth: 250000,
    overagePer1kRecordsGbp: 10,
    defaultRateLimitPerMinute: 180,
    defaultDailyRecordQuota: 25000,
    allowedScopes: [
      'benchmarks:read',
      'training:jobs_read',
      'training:property_read',
      'revocations:read',
    ] as PartnerApiScope[],
  },
} as const;

export type PartnerLicenseTierId = keyof typeof PARTNER_LICENSE_TIERS;

export type PartnerKeyStatus = 'active' | 'suspended' | 'revoked';

export interface PartnerApiKeyRecord {
  keyId: string;
  partnerName: string;
  partnerEmail: string;
  organization?: string;
  licenseTier: PartnerLicenseTierId;
  monthlyFeeGbp: number;
  overagePer1kRecordsGbp: number;
  keyPrefix: string; // e.g., at_live_a1b2c3d4
  keyHash: string; // HMAC-SHA256 hex digest (never raw key)
  scopes: PartnerApiScope[];
  status: PartnerKeyStatus;
  allowedIps: string[]; // Empty means any IP; non-empty enforces strict match
  rateLimitPerMinute: number;
  dailyRecordQuota: number;
  monthlyRecordQuota: number;
  usage: {
    totalRequests: number;
    totalRecordsExported: number;
    dailyRecordsUsed: number;
    dailyWindowDate: string; // YYYY-MM-DD
    monthlyRecordsUsed: number;
    monthlyWindowKey: string; // YYYY-MM
    estimatedMonthlyBillGbp: number;
    lastUsedAt?: string;
    lastUsedIp?: string;
  };
  security: {
    misuseStrikeCount: number;
    lastViolationReason?: string;
    lastViolationAt?: string;
    autoSuspended?: boolean;
    autoSuspendedReason?: string;
  };
  expiresAt?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  rotatedAt?: string;
  revokedAt?: string;
  revokedReason?: string;
}

export interface PartnerApiAuditEvent {
  eventId: string;
  keyId: string;
  partnerName: string;
  action:
    | 'key_minted'
    | 'key_rotated'
    | 'key_suspended'
    | 'key_reactivated'
    | 'key_revoked'
    | 'api_request_allowed'
    | 'api_request_denied'
    | 'auto_suspended_misuse';
  outcome: 'allowed' | 'denied' | 'info';
  endpoint?: string;
  requiredScope?: string;
  recordsReturned?: number;
  ipAddress?: string;
  reason?: string;
  actorUid?: string;
  createdAt: string;
}

export interface MintPartnerKeyInput {
  partnerName: string;
  partnerEmail: string;
  organization?: string;
  licenseTier: PartnerLicenseTierId;
  scopes: PartnerApiScope[];
  allowedIps?: string[];
  rateLimitPerMinute?: number;
  dailyRecordQuota?: number;
  monthlyRecordQuota?: number;
  expiresInDays?: number;
  createdBy: string;
}

export interface PartnerAuthVerificationResult {
  allowed: boolean;
  statusCode: number;
  errorCode?: string;
  errorMessage?: string;
  retryAfterSeconds?: number;
  keyRecord?: PartnerApiKeyRecord;
}

const MAX_MISUSE_STRIKES_BEFORE_AUTO_SUSPEND = 5;

// Runtime pepper: uses env secret if set, otherwise a stable process-lifetime random key
// (Note: production deployments should configure PARTNER_API_KEY_PEPPER in env secrets).
const RUNTIME_FALLBACK_PEPPER = crypto.randomBytes(32).toString('hex');

function getApiKeyPepper(): string {
  const envPepper = (process.env.PARTNER_API_KEY_PEPPER || '').trim();
  if (envPepper.length >= 16) return envPepper;
  return RUNTIME_FALLBACK_PEPPER;
}

export function hashPartnerApiKey(rawKey: string): string {
  return crypto
    .createHmac('sha256', getApiKeyPepper())
    .update(rawKey)
    .digest('hex');
}

export function timingSafeHexEquals(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function generateRawPartnerApiKey(): {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
} {
  const prefixBytes = crypto.randomBytes(4).toString('hex'); // 8 hex chars
  const secretBytes = crypto.randomBytes(24).toString('hex'); // 48 hex chars (192 bits entropy)
  const keyPrefix = `at_live_${prefixBytes}`;
  const rawKey = `${keyPrefix}_${secretBytes}`;
  const keyHash = hashPartnerApiKey(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

export function normalizeClientIp(rawIp: string | undefined): string {
  if (!rawIp) return 'unknown';
  const first = rawIp.split(',')[0].trim();
  return first.replace(/^::ffff:/i, '') || 'unknown';
}

export function validateAllowedIps(ips: string[] | undefined): string[] {
  if (!Array.isArray(ips)) return [];
  const clean: string[] = [];
  for (const raw of ips) {
    const ip = String(raw || '').trim();
    if (!ip) continue;
    // Allow IPv4, IPv6, or simple /prefix notation
    if (/^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(ip) && ip.length <= 64) {
      if (!clean.includes(ip)) clean.push(ip);
    }
  }
  return clean.slice(0, 25);
}

export function isIpAllowed(clientIp: string, allowedIps: string[]): boolean {
  if (!allowedIps || allowedIps.length === 0) return true;
  const normalized = normalizeClientIp(clientIp);
  return allowedIps.some((allowed) => {
    const target = normalizeClientIp(allowed);
    if (target === normalized) return true;
    // Support simple IPv4 /24 or /16 prefix matching cleanly
    if (target.endsWith('/24')) {
      const prefix = target.replace('/24', '').split('.').slice(0, 3).join('.') + '.';
      return normalized.startsWith(prefix);
    }
    if (target.endsWith('/16')) {
      const prefix = target.replace('/16', '').split('.').slice(0, 2).join('.') + '.';
      return normalized.startsWith(prefix);
    }
    return false;
  });
}

export function calculateEstimatedPartnerBillGbp(
  tierId: PartnerLicenseTierId,
  monthlyRecordsUsed: number
): number {
  const tier = PARTNER_LICENSE_TIERS[tierId] || PARTNER_LICENSE_TIERS.sandbox_eval;
  const overageRecords = Math.max(0, monthlyRecordsUsed - tier.includedRecordsPerMonth);
  const overageUnits = Math.ceil(overageRecords / 1000);
  return Number((tier.monthlyBaseFeeGbp + overageUnits * tier.overagePer1kRecordsGbp).toFixed(2));
}

function getTodayDateKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function getMonthKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export class PartnerApiKeyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PartnerApiKeyValidationError';
  }
}

export class PartnerApiKeyService {
  private db: admin.firestore.Firestore | null = null;
  private memoryKeys = new Map<string, PartnerApiKeyRecord>();
  private memoryAudits: PartnerApiAuditEvent[] = [];
  private rateLimitBuckets = new Map<string, number[]>();
  private globalKillSwitchOverride: boolean | null = null;

  public setFirestoreDb(db: admin.firestore.Firestore | null): void {
    this.db = db;
  }

  public setGlobalApiEnabledForTests(enabled: boolean | null): void {
    this.globalKillSwitchOverride = enabled;
  }

  public resetInMemoryState(): void {
    this.memoryKeys.clear();
    this.memoryAudits = [];
    this.rateLimitBuckets.clear();
    this.globalKillSwitchOverride = null;
  }

  public async isExternalPartnerApiGloballyEnabled(): Promise<boolean> {
    if (this.globalKillSwitchOverride !== null) {
      return this.globalKillSwitchOverride;
    }
    if (!this.db) return true;
    try {
      const snap = await this.db.collection('platform_config').doc('ai_intelligence').get();
      if (!snap.exists) return true;
      const data = snap.data() || {};
      return data.externalPartnerApiEnabled !== false;
    } catch {
      // Fail-closed on config read error in production? Keep accessible only if explicitly enabled.
      return false;
    }
  }

  public async mintPartnerKey(input: MintPartnerKeyInput): Promise<{
    record: PartnerApiKeyRecord;
    rawApiKey: string;
  }> {
    const partnerName = String(input.partnerName || '').trim();
    const partnerEmail = String(input.partnerEmail || '').trim().toLowerCase();
    if (partnerName.length < 2 || partnerName.length > 120) {
      throw new PartnerApiKeyValidationError('Partner name must be between 2 and 120 characters.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(partnerEmail)) {
      throw new PartnerApiKeyValidationError('A valid partner contact email is required.');
    }

    const tier = PARTNER_LICENSE_TIERS[input.licenseTier];
    if (!tier) {
      throw new PartnerApiKeyValidationError(`Unsupported license tier: ${String(input.licenseTier)}`);
    }

    const requestedScopes = Array.isArray(input.scopes) ? input.scopes : [];
    const validScopes = Array.from(
      new Set(
        requestedScopes.filter((s): s is PartnerApiScope =>
          (PARTNER_API_SCOPES as readonly string[]).includes(s)
        )
      )
    );
    if (validScopes.length === 0) {
      throw new PartnerApiKeyValidationError('At least one valid API scope must be granted.');
    }

    const disallowedForTier = validScopes.filter((s) => !tier.allowedScopes.includes(s));
    if (disallowedForTier.length > 0) {
      throw new PartnerApiKeyValidationError(
        `Scopes [${disallowedForTier.join(', ')}] require a paid Growth or Enterprise partner license tier.`
      );
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const { rawKey, keyPrefix, keyHash } = generateRawPartnerApiKey();
    const keyId = `pak_${crypto.randomBytes(8).toString('hex')}`;

    const rateLimitPerMinute = Math.max(
      1,
      Math.min(600, Math.floor(Number(input.rateLimitPerMinute || tier.defaultRateLimitPerMinute)))
    );
    const dailyRecordQuota = Math.max(
      10,
      Math.min(500000, Math.floor(Number(input.dailyRecordQuota || tier.defaultDailyRecordQuota)))
    );
    const monthlyRecordQuota = Math.max(
      dailyRecordQuota,
      Math.min(5000000, Math.floor(Number(input.monthlyRecordQuota || tier.includedRecordsPerMonth)))
    );

    let expiresAt: string | undefined;
    if (input.expiresInDays && Number(input.expiresInDays) > 0) {
      const clampedDays = Math.min(365, Math.max(1, Math.floor(Number(input.expiresInDays))));
      expiresAt = new Date(now.getTime() + clampedDays * 86400000).toISOString();
    }

    const record: PartnerApiKeyRecord = {
      keyId,
      partnerName,
      partnerEmail,
      organization: input.organization ? String(input.organization).trim().slice(0, 120) : undefined,
      licenseTier: input.licenseTier,
      monthlyFeeGbp: tier.monthlyBaseFeeGbp,
      overagePer1kRecordsGbp: tier.overagePer1kRecordsGbp,
      keyPrefix,
      keyHash,
      scopes: validScopes,
      status: 'active',
      allowedIps: validateAllowedIps(input.allowedIps),
      rateLimitPerMinute,
      dailyRecordQuota,
      monthlyRecordQuota,
      usage: {
        totalRequests: 0,
        totalRecordsExported: 0,
        dailyRecordsUsed: 0,
        dailyWindowDate: getTodayDateKey(now),
        monthlyRecordsUsed: 0,
        monthlyWindowKey: getMonthKey(now),
        estimatedMonthlyBillGbp: tier.monthlyBaseFeeGbp,
      },
      security: {
        misuseStrikeCount: 0,
      },
      ...(expiresAt ? { expiresAt } : {}),
      createdBy: input.createdBy,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.saveKeyRecord(record);
    await this.recordAuditEvent({
      keyId,
      partnerName,
      action: 'key_minted',
      outcome: 'info',
      actorUid: input.createdBy,
      reason: `Minted ${tier.label} key with scopes [${validScopes.join(', ')}]`,
    });

    return { record: this.sanitizeForAdminView(record), rawApiKey: rawKey };
  }

  public async rotatePartnerKey(
    keyId: string,
    actorUid: string
  ): Promise<{ record: PartnerApiKeyRecord; rawApiKey: string }> {
    const existing = await this.getKeyById(keyId);
    if (!existing) {
      throw new PartnerApiKeyValidationError(`Partner API key '${keyId}' not found.`);
    }
    if (existing.status === 'revoked') {
      throw new PartnerApiKeyValidationError('Cannot rotate a permanently revoked key. Mint a new key instead.');
    }

    const { rawKey, keyPrefix, keyHash } = generateRawPartnerApiKey();
    const nowIso = new Date().toISOString();
    const updated: PartnerApiKeyRecord = {
      ...existing,
      keyPrefix,
      keyHash,
      status: 'active',
      security: {
        ...existing.security,
        misuseStrikeCount: 0,
        autoSuspended: false,
        autoSuspendedReason: undefined,
      },
      rotatedAt: nowIso,
      updatedAt: nowIso,
    };

    await this.saveKeyRecord(updated);
    this.rateLimitBuckets.delete(keyId);
    await this.recordAuditEvent({
      keyId,
      partnerName: existing.partnerName,
      action: 'key_rotated',
      outcome: 'info',
      actorUid,
      reason: 'Key secret rotated; previous secret immediately invalidated.',
    });

    return { record: this.sanitizeForAdminView(updated), rawApiKey: rawKey };
  }

  public async updatePartnerKeyStatus(
    keyId: string,
    status: PartnerKeyStatus,
    actorUid: string,
    reason?: string
  ): Promise<PartnerApiKeyRecord> {
    const existing = await this.getKeyById(keyId);
    if (!existing) {
      throw new PartnerApiKeyValidationError(`Partner API key '${keyId}' not found.`);
    }
    if (existing.status === 'revoked' && status !== 'revoked') {
      throw new PartnerApiKeyValidationError('Permanently revoked API keys cannot be reactivated.');
    }

    const nowIso = new Date().toISOString();
    const updated: PartnerApiKeyRecord = {
      ...existing,
      status,
      updatedAt: nowIso,
      ...(status === 'revoked'
        ? { revokedAt: nowIso, revokedReason: (reason || 'Revoked by administrator').slice(0, 300) }
        : {}),
      ...(status === 'active'
        ? {
            security: {
              ...existing.security,
              misuseStrikeCount: 0,
              autoSuspended: false,
              autoSuspendedReason: undefined,
            },
          }
        : {}),
    };

    await this.saveKeyRecord(updated);
    await this.recordAuditEvent({
      keyId,
      partnerName: existing.partnerName,
      action:
        status === 'revoked'
          ? 'key_revoked'
          : status === 'suspended'
          ? 'key_suspended'
          : 'key_reactivated',
      outcome: 'info',
      actorUid,
      reason: reason || `Status changed to ${status}`,
    });

    return this.sanitizeForAdminView(updated);
  }

  public async listPartnerKeys(limitCount: number = 100): Promise<PartnerApiKeyRecord[]> {
    const clamped = Math.max(1, Math.min(200, limitCount));
    if (this.db) {
      const snap = await this.db
        .collection('partner_api_keys')
        .orderBy('createdAt', 'desc')
        .limit(clamped)
        .get();
      return snap.docs.map((d) => this.sanitizeForAdminView(d.data() as PartnerApiKeyRecord));
    }
    return Array.from(this.memoryKeys.values())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, clamped)
      .map((r) => this.sanitizeForAdminView(r));
  }

  public async listAuditLogs(limitCount: number = 80): Promise<PartnerApiAuditEvent[]> {
    const clamped = Math.max(1, Math.min(200, limitCount));
    if (this.db) {
      const snap = await this.db
        .collection('partner_api_audit_logs')
        .orderBy('createdAt', 'desc')
        .limit(clamped)
        .get();
      return snap.docs.map((d) => d.data() as PartnerApiAuditEvent);
    }
    return this.memoryAudits.slice(0, clamped);
  }

  /**
   * Authenticates and authorizes an incoming partner API request with full anti-misuse enforcement.
   */
  public async verifyAndAuthorizeRequest(params: {
    rawApiKey: string | undefined;
    requiredScope: PartnerApiScope;
    clientIp?: string;
    endpoint: string;
    requestedRecordCount?: number;
  }): Promise<PartnerAuthVerificationResult> {
    const ipAddress = normalizeClientIp(params.clientIp);

    // 1. Global Kill Switch
    const globallyEnabled = await this.isExternalPartnerApiGloballyEnabled();
    if (!globallyEnabled) {
      return {
        allowed: false,
        statusCode: 503,
        errorCode: 'PARTNER_API_DISABLED',
        errorMessage: 'AnyTrader Partner AI API is currently paused by platform governance.',
      };
    }

    // 2. Key Format Check
    const rawKey = String(params.rawApiKey || '').trim();
    if (!rawKey || !rawKey.startsWith('at_live_') || rawKey.length < 32 || rawKey.length > 128) {
      return {
        allowed: false,
        statusCode: 401,
        errorCode: 'INVALID_API_KEY_FORMAT',
        errorMessage: 'Missing or malformed X-AnyTrader-API-Key credential.',
      };
    }

    const prefixParts = rawKey.split('_');
    if (prefixParts.length !== 4) {
      return {
        allowed: false,
        statusCode: 401,
        errorCode: 'INVALID_API_KEY_FORMAT',
        errorMessage: 'Malformed API key format.',
      };
    }
    const keyPrefix = `${prefixParts[0]}_${prefixParts[1]}_${prefixParts[2]}`;
    const candidateHash = hashPartnerApiKey(rawKey);

    // 3. Lookup by Prefix & Timing-Safe HMAC Verification
    const keyRecord = await this.findKeyByPrefix(keyPrefix);
    if (!keyRecord || !timingSafeHexEquals(keyRecord.keyHash, candidateHash)) {
      await this.recordAuditEvent({
        keyId: keyRecord?.keyId || 'unknown',
        partnerName: keyRecord?.partnerName || 'unknown',
        action: 'api_request_denied',
        outcome: 'denied',
        endpoint: params.endpoint,
        requiredScope: params.requiredScope,
        ipAddress,
        reason: 'Invalid API key signature',
      });
      return {
        allowed: false,
        statusCode: 401,
        errorCode: 'UNAUTHORIZED_API_KEY',
        errorMessage: 'Invalid or unrecognized API key.',
      };
    }

    // 4. Status & Expiry Gate
    if (keyRecord.status !== 'active') {
      await this.recordAuditEvent({
        keyId: keyRecord.keyId,
        partnerName: keyRecord.partnerName,
        action: 'api_request_denied',
        outcome: 'denied',
        endpoint: params.endpoint,
        requiredScope: params.requiredScope,
        ipAddress,
        reason: `Key status is '${keyRecord.status}'`,
      });
      return {
        allowed: false,
        statusCode: 403,
        errorCode: 'API_KEY_INACTIVE',
        errorMessage: `API key is ${keyRecord.status}. Contact AnyTrader Partner Support.`,
      };
    }

    if (keyRecord.expiresAt && new Date(keyRecord.expiresAt).getTime() <= Date.now()) {
      await this.recordAuditEvent({
        keyId: keyRecord.keyId,
        partnerName: keyRecord.partnerName,
        action: 'api_request_denied',
        outcome: 'denied',
        endpoint: params.endpoint,
        requiredScope: params.requiredScope,
        ipAddress,
        reason: 'API key expired',
      });
      return {
        allowed: false,
        statusCode: 401,
        errorCode: 'API_KEY_EXPIRED',
        errorMessage: 'API key has expired. Request a key rotation from AnyTrader.',
      };
    }

    // 5. IP Allowlist Enforcement (with Misuse Strike Escalation)
    if (!isIpAllowed(ipAddress, keyRecord.allowedIps)) {
      await this.registerMisuseStrike(
        keyRecord,
        `Caller IP '${ipAddress}' is not in key allowlist`,
        params.endpoint,
        params.requiredScope,
        ipAddress
      );
      return {
        allowed: false,
        statusCode: 403,
        errorCode: 'IP_NOT_ALLOWED',
        errorMessage: 'Request origin IP is not authorized for this API key.',
      };
    }

    // 6. Granular Scope Enforcement (with Misuse Strike Escalation)
    if (!keyRecord.scopes.includes(params.requiredScope)) {
      await this.registerMisuseStrike(
        keyRecord,
        `Attempted unauthorized scope '${params.requiredScope}'`,
        params.endpoint,
        params.requiredScope,
        ipAddress
      );
      return {
        allowed: false,
        statusCode: 403,
        errorCode: 'INSUFFICIENT_SCOPE',
        errorMessage: `API key lacks required scope '${params.requiredScope}'.`,
      };
    }

    // 7. Sliding-Window Per-Minute Rate Limiter
    const nowMs = Date.now();
    const windowStart = nowMs - 60_000;
    const recentTimestamps = (this.rateLimitBuckets.get(keyRecord.keyId) || []).filter(
      (ts) => ts > windowStart
    );
    if (recentTimestamps.length >= keyRecord.rateLimitPerMinute) {
      const oldestMs = recentTimestamps[0] || nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestMs + 60_000 - nowMs) / 1000));
      await this.registerMisuseStrike(
        keyRecord,
        `Exceeded per-minute rate limit (${keyRecord.rateLimitPerMinute}/min)`,
        params.endpoint,
        params.requiredScope,
        ipAddress
      );
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'RATE_LIMIT_EXCEEDED',
        errorMessage: `Rate limit exceeded (${keyRecord.rateLimitPerMinute} requests/min).`,
        retryAfterSeconds,
      };
    }
    recentTimestamps.push(nowMs);
    this.rateLimitBuckets.set(keyRecord.keyId, recentTimestamps);

    // 8. Daily & Monthly Record Quota Gate
    const todayKey = getTodayDateKey();
    const monthKey = getMonthKey();
    const currentDaily =
      keyRecord.usage.dailyWindowDate === todayKey ? keyRecord.usage.dailyRecordsUsed : 0;
    const currentMonthly =
      keyRecord.usage.monthlyWindowKey === monthKey ? keyRecord.usage.monthlyRecordsUsed : 0;
    const requestedCount = Math.max(0, Math.floor(params.requestedRecordCount || 0));

    if (requestedCount > 0 && currentDaily + requestedCount > keyRecord.dailyRecordQuota) {
      await this.recordAuditEvent({
        keyId: keyRecord.keyId,
        partnerName: keyRecord.partnerName,
        action: 'api_request_denied',
        outcome: 'denied',
        endpoint: params.endpoint,
        requiredScope: params.requiredScope,
        ipAddress,
        reason: `Daily record quota exceeded (${currentDaily}/${keyRecord.dailyRecordQuota})`,
      });
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'DAILY_QUOTA_EXCEEDED',
        errorMessage: `Daily record quota exceeded (${currentDaily}/${keyRecord.dailyRecordQuota}).`,
        retryAfterSeconds: 3600,
      };
    }

    if (requestedCount > 0 && currentMonthly + requestedCount > keyRecord.monthlyRecordQuota) {
      await this.recordAuditEvent({
        keyId: keyRecord.keyId,
        partnerName: keyRecord.partnerName,
        action: 'api_request_denied',
        outcome: 'denied',
        endpoint: params.endpoint,
        requiredScope: params.requiredScope,
        ipAddress,
        reason: `Monthly licensed record cap exceeded (${currentMonthly}/${keyRecord.monthlyRecordQuota})`,
      });
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'MONTHLY_QUOTA_EXCEEDED',
        errorMessage: `Monthly licensed record cap reached (${currentMonthly}/${keyRecord.monthlyRecordQuota}). Upgrade partner license tier to expand quota.`,
      };
    }

    return {
      allowed: true,
      statusCode: 200,
      keyRecord,
    };
  }

  /**
   * Records metered usage and estimated monthly billing after a successful partner API response.
   */
  public async recordSuccessfulUsage(params: {
    keyId: string;
    endpoint: string;
    requiredScope: PartnerApiScope;
    recordsReturned: number;
    clientIp?: string;
  }): Promise<void> {
    const existing = await this.getKeyById(params.keyId);
    if (!existing) return;

    const now = new Date();
    const todayKey = getTodayDateKey(now);
    const monthKey = getMonthKey(now);
    const ipAddress = normalizeClientIp(params.clientIp);
    const returned = Math.max(0, Math.floor(params.recordsReturned || 0));

    const dailyRecordsUsed =
      (existing.usage.dailyWindowDate === todayKey ? existing.usage.dailyRecordsUsed : 0) +
      returned;
    const monthlyRecordsUsed =
      (existing.usage.monthlyWindowKey === monthKey ? existing.usage.monthlyRecordsUsed : 0) +
      returned;

    const updated: PartnerApiKeyRecord = {
      ...existing,
      usage: {
        totalRequests: existing.usage.totalRequests + 1,
        totalRecordsExported: existing.usage.totalRecordsExported + returned,
        dailyRecordsUsed,
        dailyWindowDate: todayKey,
        monthlyRecordsUsed,
        monthlyWindowKey: monthKey,
        estimatedMonthlyBillGbp: calculateEstimatedPartnerBillGbp(
          existing.licenseTier,
          monthlyRecordsUsed
        ),
        lastUsedAt: now.toISOString(),
        lastUsedIp: ipAddress,
      },
      updatedAt: now.toISOString(),
    };

    await this.saveKeyRecord(updated);
    await this.recordAuditEvent({
      keyId: existing.keyId,
      partnerName: existing.partnerName,
      action: 'api_request_allowed',
      outcome: 'allowed',
      endpoint: params.endpoint,
      requiredScope: params.requiredScope,
      recordsReturned: returned,
      ipAddress,
    });
  }

  private async registerMisuseStrike(
    keyRecord: PartnerApiKeyRecord,
    reason: string,
    endpoint: string,
    requiredScope: string,
    ipAddress: string
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const newStrikes = (keyRecord.security?.misuseStrikeCount || 0) + 1;
    const shouldAutoSuspend = newStrikes >= MAX_MISUSE_STRIKES_BEFORE_AUTO_SUSPEND;

    const updated: PartnerApiKeyRecord = {
      ...keyRecord,
      status: shouldAutoSuspend ? 'suspended' : keyRecord.status,
      security: {
        misuseStrikeCount: newStrikes,
        lastViolationReason: reason,
        lastViolationAt: nowIso,
        ...(shouldAutoSuspend
          ? {
              autoSuspended: true,
              autoSuspendedReason: `Auto-suspended after ${newStrikes} security violations (latest: ${reason})`,
            }
          : {}),
      },
      updatedAt: nowIso,
    };

    await this.saveKeyRecord(updated);
    await this.recordAuditEvent({
      keyId: keyRecord.keyId,
      partnerName: keyRecord.partnerName,
      action: shouldAutoSuspend ? 'auto_suspended_misuse' : 'api_request_denied',
      outcome: 'denied',
      endpoint,
      requiredScope,
      ipAddress,
      reason: shouldAutoSuspend
        ? `AUTO-SUSPENDED (${newStrikes} strikes): ${reason}`
        : `Strike ${newStrikes}/${MAX_MISUSE_STRIKES_BEFORE_AUTO_SUSPEND}: ${reason}`,
    });

    if (shouldAutoSuspend && this.db) {
      try {
        await this.db.collection('security_alerts').add({
          type: 'partner_api_key_auto_suspended',
          severity: 'high',
          title: `Partner API Key Auto-Suspended: ${keyRecord.partnerName}`,
          description: `Key ${keyRecord.keyPrefix} (${keyRecord.keyId}) triggered ${newStrikes} security violations from IP ${ipAddress}. Latest: ${reason}`,
          keyId: keyRecord.keyId,
          partnerName: keyRecord.partnerName,
          ipAddress,
          status: 'open',
          createdAt: nowIso,
        });
      } catch {
        // Non-fatal alert log write
      }
    }
  }

  private async getKeyById(keyId: string): Promise<PartnerApiKeyRecord | null> {
    if (this.db) {
      const snap = await this.db.collection('partner_api_keys').doc(keyId).get();
      if (!snap.exists) return null;
      return snap.data() as PartnerApiKeyRecord;
    }
    return this.memoryKeys.get(keyId) || null;
  }

  private async findKeyByPrefix(keyPrefix: string): Promise<PartnerApiKeyRecord | null> {
    if (this.db) {
      const snap = await this.db
        .collection('partner_api_keys')
        .where('keyPrefix', '==', keyPrefix)
        .limit(1)
        .get();
      if (snap.empty) return null;
      return snap.docs[0].data() as PartnerApiKeyRecord;
    }
    for (const rec of this.memoryKeys.values()) {
      if (rec.keyPrefix === keyPrefix) return rec;
    }
    return null;
  }

  private async saveKeyRecord(record: PartnerApiKeyRecord): Promise<void> {
    if (this.db) {
      await this.db.collection('partner_api_keys').doc(record.keyId).set(record);
    } else {
      this.memoryKeys.set(record.keyId, record);
    }
  }

  private async recordAuditEvent(
    event: Omit<PartnerApiAuditEvent, 'eventId' | 'createdAt'>
  ): Promise<void> {
    const fullEvent: PartnerApiAuditEvent = {
      ...event,
      eventId: `pka_${crypto.randomBytes(8).toString('hex')}`,
      createdAt: new Date().toISOString(),
    };
    if (this.db) {
      await this.db.collection('partner_api_audit_logs').doc(fullEvent.eventId).set(fullEvent);
    } else {
      this.memoryAudits.unshift(fullEvent);
      if (this.memoryAudits.length > 500) this.memoryAudits.pop();
    }
  }

  private sanitizeForAdminView(record: PartnerApiKeyRecord): PartnerApiKeyRecord {
    // Never leak internal hash digest out to Admin browser UI
    return {
      ...record,
      keyHash: '[REDACTED_HMAC_SHA256]',
    };
  }
}

export const partnerApiKeyService = new PartnerApiKeyService();
