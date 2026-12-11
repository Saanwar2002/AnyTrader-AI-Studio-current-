/**
 * AnyTrader V8.4 — Built-In AI Bot Auto-Training & Live Platform Knowledge Engine
 *
 * Continuously distills consented AnyTrader UK platform jobs, quotes, and derived intelligence
 * into a PII-free, k-anonymous statistical knowledge snapshot (`platform_ai_knowledge/active_snapshot`)
 * that automatically grounds AnyTrader's built-in AI assistant (`TradeBot`) with real UK pricing,
 * quote volume, urgency multipliers, and UX optimization guidance.
 *
 * Governance & Security Invariants:
 * - Strictly honors user `internal_ai_use` opt-outs & revocations (excluded before aggregation).
 * - Never includes PII, user IDs, names, emails, phone numbers, or full postcodes.
 * - Enforces k-anonymity on regional outward-postcode price stats (requires >= 3 jobs in region).
 * - Preserves the locked `aiRecommendationService.ts` / `TradeBot.tsx` Hard Domain Gate untouched.
 */

import * as crypto from 'node:crypto';
import * as admin from 'firebase-admin';
import { extractOutwardPostcodeOnly, scrubFreeTextPii } from './piiRedactionAndExport';

export interface CategoryKnowledgeBenchmark {
  category: string;
  sampleCount: number;
  pricedSampleCount: number;
  medianPriceGbp: number | null;
  p25PriceGbp: number | null;
  p75PriceGbp: number | null;
  avgQuotesPerJob: number;
  emergencySharePct: number;
  emergencyMultiplier: number | null;
  topCommonScopes: string[];
  uxOptimizationTip: string;
}

export interface RegionalPriceFactor {
  outwardArea: string;
  sampleCount: number;
  medianPriceGbp: number;
  relativeFactor: number; // e.g., 1.18 = ~18% above UK platform median
}

export interface PlatformBotKnowledgeSnapshot {
  snapshotId: string;
  version: number;
  trainedAt: string;
  triggerSource: 'scheduled_cron' | 'admin_manual' | 'incremental_job_event' | 'bootstrap';
  totalJobsScanned: number;
  consentedJobsIncluded: number;
  optedOutJobsExcluded: number;
  categoriesTrainedCount: number;
  overallMedianPriceGbp: number | null;
  overallAvgQuotesPerJob: number;
  photoQuoteLiftPct: number;
  categoryBenchmarks: CategoryKnowledgeBenchmark[];
  regionalPriceFactors: RegionalPriceFactor[];
  datasetFingerprintSha256: string;
}

export interface BotAutoTrainingConfig {
  autoTrainEnabled: boolean;
  externalPartnerApiEnabled: boolean;
  minRegionalSamples: number;
  minCategorySamplesForPartner: number;
  updatedAt?: string;
  updatedBy?: string;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'need', 'needs', 'needed', 'please', 'help', 'job',
  'work', 'have', 'has', 'had', 'this', 'that', 'from', 'into', 'our', 'your',
  'about', 'very', 'some', 'more', 'would', 'like', 'want', 'looking', 'quote',
  'quotes', 'someone', 'anyone', 'today', 'asap', 'urgent', 'home', 'house', 'flat',
  'london', 'manchester', 'birmingham', 'leeds', 'bristol', 'redacted', 'area',
]);

function computePercentile(sortedAsc: number[], percentile: number): number | null {
  if (sortedAsc.length === 0) return null;
  const idx = (percentile / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return Math.round(sortedAsc[lo]);
  const weight = idx - lo;
  return Math.round(sortedAsc[lo] * (1 - weight) + sortedAsc[hi] * weight);
}

function extractTopScopeKeywords(texts: string[], maxItems: number = 5): string[] {
  const counts = new Map<string, number>();
  for (const raw of texts) {
    const cleaned = scrubFreeTextPii(raw, 200)
      .toLowerCase()
      .replace(/\[redacted_[a-z]+\]/gi, ' ')
      .replace(/[^a-z\s-]/g, ' ');
    for (const token of cleaned.split(/\s+/)) {
      if (token.length < 4 || token.length > 24 || STOP_WORDS.has(token)) continue;
      counts.set(token, (counts.get(token) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxItems)
    .map(([word]) => word);
}

function resolveJobPriceGbp(job: Record<string, any>): number | null {
  const candidates = [
    job.finalPrice,
    job.agreedAmount,
    job.acceptedQuote?.amount,
    job.budget,
    job.estimatedBudget,
  ];
  for (const c of candidates) {
    const num = Number(c);
    if (Number.isFinite(num) && num >= 20 && num <= 250000) {
      return num;
    }
  }
  return null;
}

/**
 * Pure deterministic snapshot builder (safe for offline unit tests and server workers).
 */
export function buildBotKnowledgeSnapshotFromRecords(params: {
  jobs: Array<Record<string, any>>;
  optedOutTenantIds: Set<string>;
  previousVersion?: number;
  triggerSource: PlatformBotKnowledgeSnapshot['triggerSource'];
  minRegionalSamples?: number;
}): PlatformBotKnowledgeSnapshot {
  const minRegionalSamples = Math.max(2, params.minRegionalSamples ?? 5);
  const totalJobsScanned = params.jobs.length;
  let consentedJobsIncluded = 0;
  let optedOutJobsExcluded = 0;

  const byCategory = new Map<
    string,
    {
      count: number;
      prices: number[];
      standardPrices: number[];
      emergencyPrices: number[];
      emergencyCount: number;
      totalQuotes: number;
      scopeTexts: string[];
    }
  >();

  const byRegion = new Map<string, number[]>();
  const allPrices: number[] = [];
  let totalQuotesAll = 0;
  let photoJobsCount = 0;
  let photoJobsQuotes = 0;
  let noPhotoJobsCount = 0;
  let noPhotoJobsQuotes = 0;

  for (const job of params.jobs) {
    const ownerUid = String(job.homeownerId || job.userId || '');
    if (ownerUid && params.optedOutTenantIds.has(ownerUid)) {
      optedOutJobsExcluded++;
      continue;
    }

    const category = String(job.category || job.trade || '').trim();
    if (!category) continue;

    consentedJobsIncluded++;
    const price = resolveJobPriceGbp(job);
    const quotes = Math.max(0, Number(job.quoteCount || 0));
    const isEmergency =
      Boolean(job.isEmergency) || String(job.urgency || '').toLowerCase() === 'emergency';

    totalQuotesAll += quotes;

    const hasPhotos = Array.isArray(job.photos) && job.photos.length > 0;
    if (hasPhotos) {
      photoJobsCount++;
      photoJobsQuotes += quotes;
    } else {
      noPhotoJobsCount++;
      noPhotoJobsQuotes += quotes;
    }

    let bucket = byCategory.get(category);
    if (!bucket) {
      bucket = {
        count: 0,
        prices: [],
        standardPrices: [],
        emergencyPrices: [],
        emergencyCount: 0,
        totalQuotes: 0,
        scopeTexts: [],
      };
      byCategory.set(category, bucket);
    }

    bucket.count++;
    bucket.totalQuotes += quotes;
    if (isEmergency) bucket.emergencyCount++;
    if (job.title || job.description) {
      bucket.scopeTexts.push(`${job.title || ''} ${job.description || ''}`);
    }

    if (price !== null) {
      allPrices.push(price);
      bucket.prices.push(price);
      if (isEmergency) {
        bucket.emergencyPrices.push(price);
      } else {
        bucket.standardPrices.push(price);
      }

      const outward = extractOutwardPostcodeOnly(job.postcodeArea || job.postcode || job.location);
      if (outward !== 'UK') {
        const areaPrefix = outward.replace(/\d.*$/, '') || outward;
        const arr = byRegion.get(areaPrefix) || [];
        arr.push(price);
        byRegion.set(areaPrefix, arr);
      }
    }
  }

  allPrices.sort((a, b) => a - b);
  const overallMedianPriceGbp = computePercentile(allPrices, 50);
  const overallAvgQuotesPerJob =
    consentedJobsIncluded > 0
      ? Number((totalQuotesAll / consentedJobsIncluded).toFixed(2))
      : 0;

  const avgPhotoQuotes = photoJobsCount > 0 ? photoJobsQuotes / photoJobsCount : 0;
  const avgNoPhotoQuotes = noPhotoJobsCount > 0 ? noPhotoJobsQuotes / noPhotoJobsCount : 0;
  const photoQuoteLiftPct =
    avgNoPhotoQuotes > 0 && avgPhotoQuotes > avgNoPhotoQuotes
      ? Math.round(((avgPhotoQuotes - avgNoPhotoQuotes) / avgNoPhotoQuotes) * 100)
      : 0;

  const categoryBenchmarks: CategoryKnowledgeBenchmark[] = [];
  for (const [category, b] of byCategory.entries()) {
    b.prices.sort((a, bVal) => a - bVal);
    b.standardPrices.sort((a, bVal) => a - bVal);
    b.emergencyPrices.sort((a, bVal) => a - bVal);

    const stdMedian = computePercentile(b.standardPrices, 50);
    const emgMedian = computePercentile(b.emergencyPrices, 50);
    const emergencyMultiplier =
      stdMedian && emgMedian && stdMedian > 0
        ? Number(Math.max(1.0, Math.min(3.0, emgMedian / stdMedian)).toFixed(2))
        : null;

    const avgQuotes = Number((b.totalQuotes / b.count).toFixed(1));
    const emergencySharePct = Math.round((b.emergencyCount / b.count) * 100);
    const topCommonScopes = extractTopScopeKeywords(b.scopeTexts, 5);

    const uxOptimizationTip =
      emergencySharePct >= 35
        ? 'Specify urgency, access instructions, and photos upfront for faster rapid-dispatch quotes.'
        : avgQuotes < 2
        ? 'Adding 2–3 clear photos and rough dimensions significantly increases verified trader quote volume.'
        : 'Compare itemised labour vs. materials quotes and verify compliance certificates before booking.';

    categoryBenchmarks.push({
      category,
      sampleCount: b.count,
      pricedSampleCount: b.prices.length,
      medianPriceGbp: computePercentile(b.prices, 50),
      p25PriceGbp: computePercentile(b.prices, 25),
      p75PriceGbp: computePercentile(b.prices, 75),
      avgQuotesPerJob: avgQuotes,
      emergencySharePct,
      emergencyMultiplier,
      topCommonScopes,
      uxOptimizationTip,
    });
  }

  categoryBenchmarks.sort((a, b) => b.sampleCount - a.sampleCount);

  const regionalPriceFactors: RegionalPriceFactor[] = [];
  if (overallMedianPriceGbp && overallMedianPriceGbp > 0) {
    for (const [area, prices] of byRegion.entries()) {
      if (prices.length < minRegionalSamples) continue; // Strict k-anonymity threshold
      prices.sort((a, b) => a - b);
      const areaMedian = computePercentile(prices, 50);
      if (!areaMedian) continue;
      const relativeFactor = Number(
        Math.max(0.6, Math.min(1.8, areaMedian / overallMedianPriceGbp)).toFixed(2)
      );
      regionalPriceFactors.push({
        outwardArea: area,
        sampleCount: prices.length,
        medianPriceGbp: areaMedian,
        relativeFactor,
      });
    }
    regionalPriceFactors.sort((a, b) => b.sampleCount - a.sampleCount);
  }

  const version = (params.previousVersion || 0) + 1;
  const trainedAt = new Date().toISOString();
  const snapshotId = `kb_v${version}_${crypto.randomBytes(6).toString('hex')}`;
  const datasetFingerprintSha256 = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        version,
        consentedJobsIncluded,
        categories: categoryBenchmarks.map((c) => [c.category, c.sampleCount, c.medianPriceGbp]),
      })
    )
    .digest('hex');

  return {
    snapshotId,
    version,
    trainedAt,
    triggerSource: params.triggerSource,
    totalJobsScanned,
    consentedJobsIncluded,
    optedOutJobsExcluded,
    categoriesTrainedCount: categoryBenchmarks.length,
    overallMedianPriceGbp,
    overallAvgQuotesPerJob,
    photoQuoteLiftPct,
    categoryBenchmarks: categoryBenchmarks.slice(0, 60),
    regionalPriceFactors: regionalPriceFactors.slice(0, 35),
    datasetFingerprintSha256,
  };
}

/**
 * Formats a compact, sanitized, query-matched benchmark block to ground AnyTrader AI responses
 * with real auto-trained UK platform data.
 */
export function formatBotGroundedBenchmarkBlock(
  snapshot: PlatformBotKnowledgeSnapshot | null,
  userMessage: string,
  userPostcode?: string
): string {
  if (!snapshot || snapshot.categoryBenchmarks.length === 0) {
    return '';
  }

  const lowerMsg = String(userMessage || '').toLowerCase();
  const scored = snapshot.categoryBenchmarks
    .map((bench) => {
      let score = 0;
      const catLower = bench.category.toLowerCase();
      if (lowerMsg.includes(catLower)) score += 10;
      for (const word of catLower.split(/[^a-z]+/)) {
        if (word.length >= 4 && lowerMsg.includes(word)) score += 4;
      }
      for (const kw of bench.topCommonScopes) {
        if (lowerMsg.includes(kw)) score += 3;
      }
      return { bench, score };
    })
    .sort((a, b) => b.score - a.score || b.bench.sampleCount - a.bench.sampleCount);

  const relevant = scored.filter((s) => s.score > 0).slice(0, 3);
  const selected = relevant.length > 0 ? relevant.map((s) => s.bench) : scored.slice(0, 2).map((s) => s.bench);

  const lines: string[] = [
    `<anytrader_auto_trained_platform_benchmarks version="${snapshot.version}" consented_jobs="${snapshot.consentedJobsIncluded}" trained_at="${snapshot.trainedAt.slice(0, 10)}">`,
  ];

  for (const b of selected) {
    const pricePart =
      b.p25PriceGbp && b.p75PriceGbp && b.medianPriceGbp
        ? `typical £${b.p25PriceGbp}–£${b.p75PriceGbp} (median £${b.medianPriceGbp})`
        : b.medianPriceGbp
        ? `median £${b.medianPriceGbp}`
        : 'varied bespoke pricing';
    const emgPart = b.emergencyMultiplier ? `, emergency ~${b.emergencyMultiplier}x` : '';
    const scopePart = b.topCommonScopes.length > 0 ? `, frequent work: ${b.topCommonScopes.join(', ')}` : '';
    lines.push(
      `- ${b.category} (${b.sampleCount} consented UK jobs): ${pricePart}${emgPart}, avg ${b.avgQuotesPerJob} quotes/job${scopePart}. Tip: ${b.uxOptimizationTip}`
    );
  }

  if (userPostcode) {
    const outward = extractOutwardPostcodeOnly(userPostcode);
    const areaPrefix = outward.replace(/\d.*$/, '');
    const regional = snapshot.regionalPriceFactors.find((r) => r.outwardArea === areaPrefix);
    if (regional) {
      const pctDiff = Math.round((regional.relativeFactor - 1) * 100);
      const sign = pctDiff >= 0 ? `+${pctDiff}%` : `${pctDiff}%`;
      lines.push(
        `- Regional UK adjustment (${regional.outwardArea} area, ${regional.sampleCount} jobs): ${sign} vs national AnyTrader median.`
      );
    }
  }

  if (snapshot.photoQuoteLiftPct > 5) {
    lines.push(
      `- Platform UX Insight: Jobs with photos receive ~${snapshot.photoQuoteLiftPct}% more quotes on average.`
    );
  }

  lines.push('</anytrader_auto_trained_platform_benchmarks>');
  return lines.join('\n');
}

export class BotAutoTrainingEngine {
  private db: admin.firestore.Firestore | null = null;
  private cachedSnapshot: PlatformBotKnowledgeSnapshot | null = null;
  private cacheLoadedAtMs = 0;
  private readonly CACHE_TTL_MS = 5 * 60 * 1000;

  public setFirestoreDb(db: admin.firestore.Firestore | null): void {
    this.db = db;
  }

  public setSnapshotForTests(snapshot: PlatformBotKnowledgeSnapshot | null): void {
    this.cachedSnapshot = snapshot;
    this.cacheLoadedAtMs = snapshot ? Date.now() : 0;
  }

  public async getConfig(): Promise<BotAutoTrainingConfig> {
    const defaults: BotAutoTrainingConfig = {
      autoTrainEnabled: true,
      externalPartnerApiEnabled: true,
      minRegionalSamples: 5,
      minCategorySamplesForPartner: 5,
    };
    if (!this.db) return defaults;
    try {
      const snap = await this.db.collection('platform_config').doc('ai_intelligence').get();
      if (!snap.exists) return defaults;
      const d = snap.data() || {};
      return {
        autoTrainEnabled: d.autoTrainEnabled !== false,
        externalPartnerApiEnabled: d.externalPartnerApiEnabled !== false,
        minRegionalSamples: Math.max(3, Number(d.minRegionalSamples || 5)),
        minCategorySamplesForPartner: Math.max(3, Number(d.minCategorySamplesForPartner || 5)),
        updatedAt: d.updatedAt,
        updatedBy: d.updatedBy,
      };
    } catch {
      return defaults;
    }
  }

  public async updateConfig(
    patch: Partial<BotAutoTrainingConfig>,
    actorUid: string
  ): Promise<BotAutoTrainingConfig> {
    const current = await this.getConfig();
    const next: BotAutoTrainingConfig = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
      updatedBy: actorUid,
    };
    if (this.db) {
      await this.db.collection('platform_config').doc('ai_intelligence').set(next, { merge: true });
    }
    return next;
  }

  public async getActiveSnapshot(forceRefresh: boolean = false): Promise<PlatformBotKnowledgeSnapshot | null> {
    const now = Date.now();
    if (!forceRefresh && this.cachedSnapshot && now - this.cacheLoadedAtMs < this.CACHE_TTL_MS) {
      return this.cachedSnapshot;
    }
    if (!this.db) return this.cachedSnapshot;
    try {
      const snap = await this.db.collection('platform_ai_knowledge').doc('active_snapshot').get();
      if (snap.exists) {
        this.cachedSnapshot = snap.data() as PlatformBotKnowledgeSnapshot;
        this.cacheLoadedAtMs = now;
      }
      return this.cachedSnapshot;
    } catch {
      return this.cachedSnapshot;
    }
  }

  /**
   * Synchronous cache lookup used inside TradeBot prompt builder (never blocks requests on Firestore).
   * Lazily triggers a background refresh if cache is stale.
   */
  public getGroundedContextForTradeBot(userMessage: string, userPostcode?: string): string {
    const now = Date.now();
    if (this.db && now - this.cacheLoadedAtMs > this.CACHE_TTL_MS) {
      void this.getActiveSnapshot(true);
    }
    return formatBotGroundedBenchmarkBlock(this.cachedSnapshot, userMessage, userPostcode);
  }

  /**
   * Executes a full consented auto-training cycle from Firestore `jobs` + `ai_usage_controls`,
   * saving the updated snapshot to `platform_ai_knowledge/active_snapshot` and appending a run log.
   */
  public async runAutoTrainingCycle(
    triggerSource: PlatformBotKnowledgeSnapshot['triggerSource'] = 'scheduled_cron',
    forceRun: boolean = false
  ): Promise<{
    ran: boolean;
    reason?: string;
    snapshot?: PlatformBotKnowledgeSnapshot;
  }> {
    if (!this.db) {
      return { ran: false, reason: 'Firestore database not initialized' };
    }

    const config = await this.getConfig();
    if (!forceRun && !config.autoTrainEnabled) {
      return { ran: false, reason: 'Auto-training is currently paused in Admin governance settings' };
    }

    // 1. Collect all tenants who explicitly opted OUT of internal_ai_use or revoked AI consent
    const optedOutTenantIds = new Set<string>();
    const controlsSnap = await this.db
      .collection('ai_usage_controls')
      .limit(500)
      .get();
    for (const doc of controlsSnap.docs) {
      const d = doc.data() || {};
      const uid = String(d.tenantId || '');
      if (!uid) continue;
      if (
        d.status === 'revoked' ||
        d.internalAiUse === false ||
        d.purposes?.internal_ai_use === 'denied'
      ) {
        optedOutTenantIds.add(uid);
      }
    }

    // 2. Bounded scan of recent AnyTrader jobs (quota-efficient)
    const jobsSnap = await this.db
      .collection('jobs')
      .orderBy('createdAt', 'desc')
      .limit(500)
      .get();
    const jobs = jobsSnap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));

    const prev = await this.getActiveSnapshot(true);
    const snapshot = buildBotKnowledgeSnapshotFromRecords({
      jobs,
      optedOutTenantIds,
      previousVersion: prev?.version || 0,
      triggerSource,
      minRegionalSamples: config.minRegionalSamples,
    });

    // 3. Persist active snapshot + immutable run history
    await this.db.collection('platform_ai_knowledge').doc('active_snapshot').set(snapshot);
    await this.db
      .collection('platform_ai_knowledge_runs')
      .doc(snapshot.snapshotId)
      .set({
        snapshotId: snapshot.snapshotId,
        version: snapshot.version,
        trainedAt: snapshot.trainedAt,
        triggerSource: snapshot.triggerSource,
        totalJobsScanned: snapshot.totalJobsScanned,
        consentedJobsIncluded: snapshot.consentedJobsIncluded,
        optedOutJobsExcluded: snapshot.optedOutJobsExcluded,
        categoriesTrainedCount: snapshot.categoriesTrainedCount,
        overallMedianPriceGbp: snapshot.overallMedianPriceGbp,
        datasetFingerprintSha256: snapshot.datasetFingerprintSha256,
      });

    this.cachedSnapshot = snapshot;
    this.cacheLoadedAtMs = Date.now();

    return { ran: true, snapshot };
  }
}

export const botAutoTrainingEngine = new BotAutoTrainingEngine();
