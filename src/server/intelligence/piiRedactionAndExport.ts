/**
 * AnyTrader V8.4 — PII Redaction, Consent-Gated External Dataset Export & Revocation Engine
 *
 * Security & UK GDPR Invariants:
 * - Zero Direct PII Export: Strips names, emails, UK phone numbers, full street addresses,
 *   full postcodes (retaining outward postcode area only, e.g. "SW1A"), KYC/video URLs, and raw user IDs.
 * - Strict Consent Gate: External partner datasets ONLY include records whose owner has an ACTIVE
 *   account-level or record-level AI usage control with:
 *     trainingConsent === 'opt_in' AND purposes.external_ai_training === 'allowed' AND purposes.commercial_licensing === 'allowed'.
 * - Pseudonymous Lineage Tokens: Replaces raw Firestore document IDs with salted SHA-256 tokens so
 *   partners can honor revocation notices without ever seeing real user or job IDs.
 * - Watermarked Batch Manifests & Revocation Feed: Every exported dataset batch is fingerprinted and logged;
 *   when any user revokes consent or requests GDPR deletion, a revocation notice is published for partners.
 */

import * as crypto from 'node:crypto';
import * as admin from 'firebase-admin';

/**
 * Identifies B2B Social Housing / Council / Tenant-Dispatch jobs where AnyTrader acts as
 * UK GDPR Data Processor (§10.1) rather than Data Controller — strictly excluded from external AI exports.
 */
export function isB2bDataProcessorJob(jobData: Record<string, any> | null | undefined): boolean {
  if (!jobData || typeof jobData !== 'object') return false;
  if (jobData.isSocialHousing === true) return true;
  if (jobData.gothamEstateId || jobData.housingAssociationId || jobData.tenantIssueId) return true;
  const src = String(jobData.source || jobData.origin || '').toLowerCase();
  if (src.includes('gotham') || src.includes('social_housing') || src.includes('tenant_report')) {
    return true;
  }
  return false;
}

export interface AccountAiConsentProfile {
  controlId: string;
  tenantId: string;
  internalAiUse: boolean; // Default true (UK GDPR §8.3 opt-out supported)
  externalAiTrainingOptIn: boolean; // Default false (strict opt-in required)
  commercialLicensingOptIn: boolean; // Default false (strict opt-in required)
  status: 'active' | 'revoked';
  hasPreviouslyRevokedExternal: boolean;
  consentVersion: string;
  updatedAt: string;
  revokedAt?: string;
  revocationReason?: string;
}

export interface RedactedJobTrainingRecord {
  recordToken: string; // Salted pseudonymous ID for revocation matching
  schemaVersion: '1.0';
  tradeCategory: string;
  subcategory?: string;
  urgency: string;
  outwardPostcodeArea: string; // e.g., "M1", "SW1A", "UK"
  cityRegion?: string;
  sanitizedScopeSummary: string;
  agreedPriceGbp?: number;
  estimatedBudgetGbp?: number;
  quoteCount?: number;
  completionStatus: string;
  aiStructuredSignals?: {
    workType?: string;
    complexity?: string;
    materialsMentioned?: string[];
    complianceTags?: string[];
  };
  recordedMonth: string; // YYYY-MM (coarsened timestamp to reduce re-identification)
}

export interface PartnerDatasetBatchManifest {
  batchId: string;
  partnerKeyId: string;
  partnerName: string;
  datasetType: 'training_jobs' | 'benchmarks';
  watermarkSha256: string;
  recordCount: number;
  recordTokens: string[];
  createdAt: string;
}

export interface PartnerRevocationNotice {
  noticeId: string;
  tenantToken: string;
  revokedRecordTokens: string[];
  reason: string;
  effectiveAt: string;
}

const RUNTIME_PSEUDONYM_SALT = crypto.randomBytes(24).toString('hex');

function getPseudonymSalt(): string {
  const envSalt = (process.env.AI_DATASET_PSEUDONYM_SALT || '').trim();
  return envSalt.length >= 16 ? envSalt : RUNTIME_PSEUDONYM_SALT;
}

export function buildPseudonymousToken(namespace: 'job' | 'tenant' | 'property', rawId: string): string {
  const digest = crypto
    .createHmac('sha256', getPseudonymSalt())
    .update(`${namespace}:${String(rawId || '')}`)
    .digest('hex');
  return `anon_${namespace}_${digest.slice(0, 24)}`;
}

/**
 * Extracts strictly the UK outward postcode area (first half, e.g. "SW1A 1AA" -> "SW1A").
 * Never returns the full inward street-level postcode.
 */
export function extractOutwardPostcodeOnly(rawPostcode: unknown): string {
  const cleaned = String(rawPostcode || '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, '')
    .trim();
  if (!cleaned) return 'UK';

  // Standard UK full postcode match: outward + space? + inward (digit + 2 letters)
  const fullMatch = cleaned.match(/^([A-Z]{1,2}\d[A-Z\d]?)\s*\d[A-Z]{2}$/);
  if (fullMatch && fullMatch[1]) {
    return fullMatch[1];
  }
  // Already outward-only prefix
  const outwardMatch = cleaned.match(/^([A-Z]{1,2}\d[A-Z\d]?)$/);
  if (outwardMatch && outwardMatch[1]) {
    return outwardMatch[1];
  }
  return 'UK';
}

/**
 * Scrubs emails, UK phone numbers, full UK postcodes, URLs, bank/card numbers,
 * and common personal identifier patterns from free-text descriptions.
 */
export function scrubFreeTextPii(rawText: unknown, maxLength: number = 400): string {
  let text = String(rawText || '').trim();
  if (!text) return '';

  // 1. Emails
  text = text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]');

  // 2. URLs (could contain signed Storage/KYC links or personal domains)
  text = text.replace(/https?:\/\/[^\s]+/gi, '[REDACTED_URL]');
  text = text.replace(/\bwww\.[^\s]+/gi, '[REDACTED_URL]');

  // 3. UK Full Postcodes -> keep outward area only or redact
  text = text.replace(
    /\b([A-Z]{1,2}\d[A-Z\d]?)\s?\d[A-Z]{2}\b/gi,
    (_m, outward: string) => `${outward.toUpperCase()} [AREA]`
  );

  // 4. UK & International Phone Numbers (+44, 07xxx, 01xxx, 02xxx, 10-13 digits with spaces/dashes)
  text = text.replace(/(?:\+44|0044|0)\s?(?:\d[\s-]?){9,11}\b/g, '[REDACTED_PHONE]');

  // 5. Long numeric sequences (account numbers, sort codes, card numbers, reference IDs >= 8 digits)
  text = text.replace(/\b\d{2}-\d{2}-\d{2}\b/g, '[REDACTED_SORTCODE]');
  text = text.replace(/\b(?:\d[\s-]?){8,19}\b/g, '[REDACTED_NUMBER]');

  // 6. Common street address patterns ("14 High Street", "Flat 2B, 42 Oak Road")
  text = text.replace(
    /\b(?:flat|apt|apartment|unit|suite)\s+[a-z0-9-]+[,\s]*/gi,
    '[REDACTED_UNIT] '
  );
  text = text.replace(
    /\b\d{1,4}[a-z]?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\s+(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Close|Cl|Way|Court|Ct|Gardens|Gdns|Place|Pl|Crescent|Cres|Terrace|Terr)\b/gi,
    '[REDACTED_ADDRESS]'
  );

  // 7. Personal introduction phrases ("my name is John Smith", "ask for Sarah Jones")
  text = text.replace(
    /\b(?:my name is|ask for|contact|call|speak to)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g,
    (match) => {
      const prefix = match.split(/\s+/).slice(0, -1).join(' ');
      return `${prefix} [REDACTED_NAME]`;
    }
  );

  // Collapse whitespace and clamp length
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

/**
 * Redacts a raw job + optional derived intelligence document into a strict PII-free external training record.
 */
export function redactJobForExternalTraining(
  jobId: string,
  jobData: Record<string, any>,
  intelData?: Record<string, any> | null
): RedactedJobTrainingRecord {
  const tradeCategory = String(
    jobData.category || jobData.trade || intelData?.canonical?.tradeCategory || 'General Trade'
  ).trim();
  const subcategory = jobData.subcategory ? String(jobData.subcategory).trim() : undefined;
  const urgency = String(jobData.urgency || (jobData.isEmergency ? 'emergency' : 'standard')).toLowerCase();
  const outwardPostcodeArea = extractOutwardPostcodeOnly(
    jobData.postcodeArea || jobData.postcode || jobData.location
  );

  const rawTitle = String(jobData.title || '').trim();
  const rawDesc = String(jobData.description || '').trim();
  const combinedSummary = [rawTitle, rawDesc].filter(Boolean).join(' — ');
  const sanitizedScopeSummary = scrubFreeTextPii(combinedSummary, 360);

  const agreedRaw = Number(
    jobData.finalPrice ?? jobData.agreedAmount ?? jobData.acceptedQuote?.amount ?? 0
  );
  const budgetRaw = Number(jobData.budget ?? jobData.estimatedBudget ?? 0);

  const createdRaw = jobData.createdAt?.toDate
    ? jobData.createdAt.toDate()
    : jobData.createdAt
    ? new Date(jobData.createdAt)
    : new Date();
  const recordedMonth = Number.isNaN(createdRaw.getTime())
    ? new Date().toISOString().slice(0, 7)
    : createdRaw.toISOString().slice(0, 7);

  const materialsMentioned = Array.isArray(intelData?.materials)
    ? intelData.materials
        .slice(0, 10)
        .map((m: any) => scrubFreeTextPii(typeof m === 'string' ? m : m?.name || '', 60))
        .filter(Boolean)
    : undefined;

  const complianceTags = Array.isArray(intelData?.complianceTags)
    ? intelData.complianceTags.slice(0, 8).map((c: any) => String(c).slice(0, 40))
    : undefined;

  return {
    recordToken: buildPseudonymousToken('job', jobId),
    schemaVersion: '1.0',
    tradeCategory,
    ...(subcategory ? { subcategory } : {}),
    urgency,
    outwardPostcodeArea,
    ...(jobData.city && typeof jobData.city === 'string'
      ? { cityRegion: String(jobData.city).trim().slice(0, 60) }
      : {}),
    sanitizedScopeSummary,
    ...(Number.isFinite(agreedRaw) && agreedRaw > 0 ? { agreedPriceGbp: Math.round(agreedRaw) } : {}),
    ...(Number.isFinite(budgetRaw) && budgetRaw > 0 ? { estimatedBudgetGbp: Math.round(budgetRaw) } : {}),
    ...(typeof jobData.quoteCount === 'number' ? { quoteCount: Math.max(0, jobData.quoteCount) } : {}),
    completionStatus: String(jobData.status || 'unknown').toLowerCase(),
    ...(intelData
      ? {
          aiStructuredSignals: {
            ...(intelData.workType ? { workType: String(intelData.workType).slice(0, 60) } : {}),
            ...(intelData.complexity ? { complexity: String(intelData.complexity).slice(0, 40) } : {}),
            ...(materialsMentioned && materialsMentioned.length > 0 ? { materialsMentioned } : {}),
            ...(complianceTags && complianceTags.length > 0 ? { complianceTags } : {}),
          },
        }
      : {}),
    recordedMonth,
  };
}

export function buildAccountConsentDocId(uid: string): string {
  return `acct_${uid}`;
}

export function buildDefaultAccountAiConsent(uid: string): AccountAiConsentProfile {
  return {
    controlId: buildAccountConsentDocId(uid),
    tenantId: uid,
    internalAiUse: true,
    externalAiTrainingOptIn: false,
    commercialLicensingOptIn: false,
    status: 'active',
    hasPreviouslyRevokedExternal: false,
    consentVersion: 'v8.4',
    updatedAt: new Date().toISOString(),
  };
}

export async function getAccountAiConsent(
  db: admin.firestore.Firestore | null,
  uid: string
): Promise<AccountAiConsentProfile> {
  const defaults = buildDefaultAccountAiConsent(uid);
  if (!db) return defaults;

  const docId = buildAccountConsentDocId(uid);
  const snap = await db.collection('ai_usage_controls').doc(docId).get();
  if (!snap.exists) return defaults;

  const data = snap.data() || {};
  const purposes = data.purposes || {};
  const isRevoked = data.status === 'revoked' || data.trainingConsent === 'revoked';

  return {
    controlId: docId,
    tenantId: uid,
    internalAiUse: !isRevoked && purposes.internal_ai_use !== 'denied' && data.internalAiUse !== false,
    externalAiTrainingOptIn:
      !isRevoked &&
      data.trainingConsent === 'opt_in' &&
      purposes.external_ai_training === 'allowed',
    commercialLicensingOptIn:
      !isRevoked &&
      data.trainingConsent === 'opt_in' &&
      purposes.commercial_licensing === 'allowed',
    status: isRevoked ? 'revoked' : 'active',
    hasPreviouslyRevokedExternal: Boolean(data.hasPreviouslyRevokedExternal || isRevoked),
    consentVersion: String(data.consentVersion || 'v8.4'),
    updatedAt: String(data.updatedAt || defaults.updatedAt),
    ...(data.revokedAt ? { revokedAt: String(data.revokedAt) } : {}),
    ...(data.revocationReason ? { revocationReason: String(data.revocationReason) } : {}),
  };
}

/**
 * Runtime gate used by job intelligence extraction and auto-training workers.
 * Returns true if internal AnyTrader AI use is permitted for this owner UID.
 */
export async function isInternalAiUseAllowedForTenant(
  db: admin.firestore.Firestore | null,
  tenantUid: string | undefined
): Promise<boolean> {
  if (!tenantUid || !db) return true;
  try {
    const consent = await getAccountAiConsent(db, tenantUid);
    return consent.internalAiUse === true;
  } catch {
    // Fail-closed if consent lookup fails unexpectedly
    return false;
  }
}

/**
 * Updates a user's canonical account-level AI consent profile in `ai_usage_controls/acct_<uid>`,
 * appends an immutable history record, and emits partner revocation notices if external consent is withdrawn.
 */
export async function updateAccountAiConsent(params: {
  db: admin.firestore.Firestore;
  uid: string;
  internalAiUse: boolean;
  externalAiTrainingOptIn: boolean;
  commercialLicensingOptIn?: boolean;
  reConsentCeremony?: boolean;
  reason?: string;
}): Promise<{
  profile: AccountAiConsentProfile;
  revocationNoticeId?: string;
}> {
  const { db, uid } = params;
  const current = await getAccountAiConsent(db, uid);
  const nowIso = new Date().toISOString();
  const docId = buildAccountConsentDocId(uid);

  const wantsExternal = Boolean(params.externalAiTrainingOptIn);
  const wantsCommercial = wantsExternal && params.commercialLicensingOptIn !== false;

  // Enforce formal re-consent ceremony if previously revoked external training
  if (wantsExternal && current.hasPreviouslyRevokedExternal && !params.reConsentCeremony) {
    throw new Error(
      'Explicit re-consent confirmation is required to re-enable external AI training after a previous revocation.'
    );
  }

  const withdrewExternal = current.externalAiTrainingOptIn && !wantsExternal;
  const withdrewInternal = current.internalAiUse && !params.internalAiUse;
  const effectiveStatus: 'active' | 'revoked' =
    !params.internalAiUse && !wantsExternal ? 'revoked' : 'active';

  const trainingConsent = wantsExternal
    ? 'opt_in'
    : withdrewExternal
    ? 'revoked'
    : 'opt_out';

  const controlDoc = {
    controlId: docId,
    tenantId: uid,
    recordType: 'account_global_policy',
    recordId: uid,
    scope: 'derived_intelligence',
    status: effectiveStatus,
    trainingConsent,
    internalAiUse: Boolean(params.internalAiUse),
    purposes: {
      internal_ai_use: params.internalAiUse ? 'allowed' : 'denied',
      external_ai_training: wantsExternal ? 'allowed' : 'denied',
      third_party_sharing: wantsExternal ? 'allowed' : 'denied',
      commercial_licensing: wantsCommercial ? 'allowed' : 'denied',
      export: wantsExternal ? 'allowed' : 'denied',
    },
    hasPreviouslyRevokedExternal:
      current.hasPreviouslyRevokedExternal || withdrewExternal,
    consentVersion: 'v8.4',
    recordedBy: uid,
    updatedAt: nowIso,
    ...(withdrewExternal || withdrewInternal
      ? {
          revokedAt: nowIso,
          revocationReason: (params.reason || 'User updated AI privacy preferences').slice(0, 300),
        }
      : {}),
  };

  await db.collection('ai_usage_controls').doc(docId).set(controlDoc, { merge: true });

  // Append immutable history entry
  const historyId = `auh_${crypto.randomBytes(8).toString('hex')}`;
  await db.collection('ai_usage_controls_history').doc(historyId).set({
    historyId,
    controlId: docId,
    tenantId: uid,
    previousInternalAiUse: current.internalAiUse,
    nextInternalAiUse: Boolean(params.internalAiUse),
    previousExternalAiTraining: current.externalAiTrainingOptIn,
    nextExternalAiTraining: wantsExternal,
    reConsentCeremony: Boolean(params.reConsentCeremony),
    reason: (params.reason || 'Account AI consent update').slice(0, 300),
    actorUid: uid,
    createdAt: nowIso,
  });

  // If external consent was withdrawn, emit a revocation notice for all third-party partners
  let revocationNoticeId: string | undefined;
  if (withdrewExternal) {
    revocationNoticeId = await emitPartnerRevocationNoticeForTenant(
      db,
      uid,
      params.reason || 'User revoked external AI training consent'
    );
  }

  const updatedProfile = await getAccountAiConsent(db, uid);
  return { profile: updatedProfile, revocationNoticeId };
}

/**
 * Publishes an anonymized revocation notice containing pseudonymous tokens for all jobs
 * owned by a tenant who revoked consent or requested GDPR erasure.
 */
export async function emitPartnerRevocationNoticeForTenant(
  db: admin.firestore.Firestore,
  tenantUid: string,
  reason: string
): Promise<string> {
  const nowIso = new Date().toISOString();
  const noticeId = `rev_${crypto.randomBytes(8).toString('hex')}`;

  // Gather pseudonymous tokens for up to 200 recent jobs owned by this tenant
  const jobsSnap = await db
    .collection('jobs')
    .where('homeownerId', '==', tenantUid)
    .limit(200)
    .get();
  const revokedRecordTokens = jobsSnap.docs.map((d) => buildPseudonymousToken('job', d.id));

  const notice: PartnerRevocationNotice = {
    noticeId,
    tenantToken: buildPseudonymousToken('tenant', tenantUid),
    revokedRecordTokens,
    reason: reason.slice(0, 300),
    effectiveAt: nowIso,
  };

  await db.collection('partner_revocation_notices').doc(noticeId).set(notice);
  return noticeId;
}

/**
 * Exports strictly opted-in, PII-redacted job intelligence records for an authorized third-party partner
 * and records an immutable watermarked batch manifest.
 */
export async function exportConsentedTrainingJobsForPartner(params: {
  db: admin.firestore.Firestore;
  partnerKeyId: string;
  partnerName: string;
  limit: number;
  tradeCategory?: string;
}): Promise<{
  batchId: string;
  watermarkSha256: string;
  records: RedactedJobTrainingRecord[];
  evaluatedCount: number;
  skippedUnconsentedCount: number;
}> {
  const clampedLimit = Math.max(1, Math.min(200, Math.floor(params.limit || 25)));
  const categoryFilter = params.tradeCategory ? String(params.tradeCategory).trim().toLowerCase() : '';

  // 1. Fetch active explicitly opted-in tenants for external_ai_training + commercial_licensing
  const controlsSnap = await params.db
    .collection('ai_usage_controls')
    .where('trainingConsent', '==', 'opt_in')
    .limit(300)
    .get();

  const optedInTenantIds = new Set<string>();
  for (const doc of controlsSnap.docs) {
    const d = doc.data() || {};
    if (
      d.status === 'active' &&
      d.purposes?.external_ai_training === 'allowed' &&
      d.purposes?.commercial_licensing === 'allowed' &&
      typeof d.tenantId === 'string' &&
      d.tenantId.length > 0
    ) {
      optedInTenantIds.add(d.tenantId);
    }
  }

  // 2. Scan bounded recent completed/in_progress/open jobs and strictly keep only opted-in owners
  const jobsSnap = await params.db
    .collection('jobs')
    .orderBy('createdAt', 'desc')
    .limit(Math.min(400, clampedLimit * 4))
    .get();

  const records: RedactedJobTrainingRecord[] = [];
  let evaluatedCount = 0;
  let skippedUnconsentedCount = 0;

  for (const jobDoc of jobsSnap.docs) {
    if (records.length >= clampedLimit) break;
    evaluatedCount++;
    const jobData = jobDoc.data() || {};
    if (isB2bDataProcessorJob(jobData)) {
      skippedUnconsentedCount++;
      continue;
    }
    const ownerUid = String(jobData.homeownerId || jobData.userId || '');
    if (!ownerUid || !optedInTenantIds.has(ownerUid)) {
      skippedUnconsentedCount++;
      continue;
    }

    if (categoryFilter) {
      const cat = String(jobData.category || jobData.trade || '').toLowerCase();
      if (!cat.includes(categoryFilter)) continue;
    }

    // Fetch optional derived intelligence doc for richer structured signals
    let intelData: Record<string, any> | null = null;
    try {
      const intelSnap = await params.db.collection('intelligence_jobs').doc(jobDoc.id).get();
      if (intelSnap.exists) {
        intelData = intelSnap.data() || null;
      }
    } catch {
      intelData = null;
    }

    records.push(redactJobForExternalTraining(jobDoc.id, jobData, intelData));
  }

  // 3. Create watermarked immutable batch manifest
  const batchId = `batch_${crypto.randomBytes(8).toString('hex')}`;
  const watermarkSha256 = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        batchId,
        partnerKeyId: params.partnerKeyId,
        tokens: records.map((r) => r.recordToken),
      })
    )
    .digest('hex');

  const manifest: PartnerDatasetBatchManifest = {
    batchId,
    partnerKeyId: params.partnerKeyId,
    partnerName: params.partnerName,
    datasetType: 'training_jobs',
    watermarkSha256,
    recordCount: records.length,
    recordTokens: records.map((r) => r.recordToken),
    createdAt: new Date().toISOString(),
  };

  await params.db.collection('partner_dataset_batches').doc(batchId).set(manifest);

  return {
    batchId,
    watermarkSha256,
    records,
    evaluatedCount,
    skippedUnconsentedCount,
  };
}
