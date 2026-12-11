import { describe, it, expect, beforeEach } from 'vitest';
import {
  PartnerApiKeyService,
  hashPartnerApiKey,
  calculateEstimatedPartnerBillGbp,
  isIpAllowed,
} from '../../src/server/intelligence/partnerApiKeyService';
import {
  extractOutwardPostcodeOnly,
  scrubFreeTextPii,
  redactJobForExternalTraining,
  buildPseudonymousToken,
  isB2bDataProcessorJob,
} from '../../src/server/intelligence/piiRedactionAndExport';
import {
  buildBotKnowledgeSnapshotFromRecords,
  formatBotGroundedBenchmarkBlock,
} from '../../src/server/intelligence/botAutoTrainingEngine';
import {
  DEFAULT_AMBER_OPT_IN_CAMPAIGN,
  evaluateAmberOptInPromptEligibility,
  resolveAmberAudienceForUser,
  normalizeAmberCampaignConfig,
} from '../../src/server/intelligence/amberOptInCampaign';

describe('V8.4 Partner API Key Anti-Misuse & Commercial Licensing Engine', () => {
  let service: PartnerApiKeyService;

  beforeEach(() => {
    service = new PartnerApiKeyService();
    service.resetInMemoryState();
  });

  it('mints hashed API keys (never exposing plaintext hash to Admin view) and verifies valid requests', async () => {
    const { record, rawApiKey } = await service.mintPartnerKey({
      partnerName: 'UK HomeStats AI',
      partnerEmail: 'eng@homestats.co.uk',
      licenseTier: 'growth_api',
      scopes: ['benchmarks:read', 'training:jobs_read', 'revocations:read'],
      rateLimitPerMinute: 10,
      dailyRecordQuota: 100,
      createdBy: 'admin_1',
    });

    expect(rawApiKey.startsWith('at_live_')).toBe(true);
    expect(record.keyHash).toBe('[REDACTED_HMAC_SHA256]');
    expect(hashPartnerApiKey(rawApiKey)).not.toBe(rawApiKey);

    const auth = await service.verifyAndAuthorizeRequest({
      rawApiKey,
      requiredScope: 'training:jobs_read',
      clientIp: '51.140.10.2',
      endpoint: '/api/v1/partner/training/jobs',
      requestedRecordCount: 25,
    });
    expect(auth.allowed).toBe(true);
    expect(auth.statusCode).toBe(200);
  });

  it('rejects sandbox keys requesting paid training dataset scopes', async () => {
    await expect(
      service.mintPartnerKey({
        partnerName: 'Free Trial Bot',
        partnerEmail: 'trial@bot.co.uk',
        licenseTier: 'sandbox_eval',
        scopes: ['training:jobs_read'],
        createdBy: 'admin_1',
      })
    ).rejects.toThrow(/require a paid Growth or Enterprise/);
  });

  it('blocks unauthorized scopes, IP mismatches, and auto-suspends key after 5 misuse strikes', async () => {
    const { record, rawApiKey } = await service.mintPartnerKey({
      partnerName: 'Scoped Partner',
      partnerEmail: 'ops@scoped.co.uk',
      licenseTier: 'growth_api',
      scopes: ['benchmarks:read'],
      allowedIps: ['10.20.30.40', '192.168.5.0/24'],
      createdBy: 'admin_1',
    });

    expect(isIpAllowed('10.20.30.40', record.allowedIps)).toBe(true);
    expect(isIpAllowed('192.168.5.99', record.allowedIps)).toBe(true);
    expect(isIpAllowed('203.0.113.9', record.allowedIps)).toBe(false);

    // 3 IP mismatch strikes + 2 unauthorized scope strikes = 5 strikes -> auto-suspend
    for (let i = 0; i < 3; i++) {
      const ipDeny = await service.verifyAndAuthorizeRequest({
        rawApiKey,
        requiredScope: 'benchmarks:read',
        clientIp: '203.0.113.9',
        endpoint: '/api/v1/partner/benchmarks',
      });
      expect(ipDeny.allowed).toBe(false);
      expect(ipDeny.errorCode).toBe('IP_NOT_ALLOWED');
    }

    for (let i = 0; i < 2; i++) {
      const scopeDeny = await service.verifyAndAuthorizeRequest({
        rawApiKey,
        requiredScope: 'training:jobs_read',
        clientIp: '10.20.30.40',
        endpoint: '/api/v1/partner/training/jobs',
      });
      expect(scopeDeny.allowed).toBe(false);
      expect(scopeDeny.errorCode).toBe('INSUFFICIENT_SCOPE');
    }

    // 6th call even with valid IP and valid scope MUST be blocked because key was auto-suspended
    const postSuspend = await service.verifyAndAuthorizeRequest({
      rawApiKey,
      requiredScope: 'benchmarks:read',
      clientIp: '10.20.30.40',
      endpoint: '/api/v1/partner/benchmarks',
    });
    expect(postSuspend.allowed).toBe(false);
    expect(postSuspend.statusCode).toBe(403);
    expect(postSuspend.errorCode).toBe('API_KEY_INACTIVE');
  });

  it('enforces global kill switch, rate limits, daily quotas, and immediate key rotation invalidation', async () => {
    const { record, rawApiKey } = await service.mintPartnerKey({
      partnerName: 'Metered Partner',
      partnerEmail: 'api@metered.co.uk',
      licenseTier: 'growth_api',
      scopes: ['benchmarks:read', 'training:jobs_read'],
      rateLimitPerMinute: 2,
      dailyRecordQuota: 30,
      createdBy: 'admin_1',
    });

    // Global kill switch immediately blocks traffic with 503
    service.setGlobalApiEnabledForTests(false);
    const killed = await service.verifyAndAuthorizeRequest({
      rawApiKey,
      requiredScope: 'benchmarks:read',
      endpoint: '/api/v1/partner/benchmarks',
    });
    expect(killed.allowed).toBe(false);
    expect(killed.statusCode).toBe(503);
    expect(killed.errorCode).toBe('PARTNER_API_DISABLED');
    service.setGlobalApiEnabledForTests(true);

    // Per-minute rate limit (2/min)
    const r1 = await service.verifyAndAuthorizeRequest({
      rawApiKey,
      requiredScope: 'training:jobs_read',
      endpoint: '/api/v1/partner/training/jobs',
      requestedRecordCount: 20,
    });
    expect(r1.allowed).toBe(true);
    await service.recordSuccessfulUsage({
      keyId: record.keyId,
      endpoint: '/api/v1/partner/training/jobs',
      requiredScope: 'training:jobs_read',
      recordsReturned: 20,
    });

    // Requesting 15 more exceeds daily quota of 30 (20 + 15 = 35)
    const quotaHit = await service.verifyAndAuthorizeRequest({
      rawApiKey,
      requiredScope: 'training:jobs_read',
      endpoint: '/api/v1/partner/training/jobs',
      requestedRecordCount: 15,
    });
    expect(quotaHit.allowed).toBe(false);
    expect(quotaHit.errorCode).toBe('DAILY_QUOTA_EXCEEDED');

    // 3rd request within the same minute hits per-minute rate limit (2/min)
    const rateHit = await service.verifyAndAuthorizeRequest({
      rawApiKey,
      requiredScope: 'benchmarks:read',
      endpoint: '/api/v1/partner/benchmarks',
    });
    expect(rateHit.allowed).toBe(false);
    expect(rateHit.statusCode).toBe(429);
    expect(rateHit.errorCode).toBe('RATE_LIMIT_EXCEEDED');

    // Rotate key -> old secret immediately fails, new secret works
    const { rawApiKey: rotatedKey } = await service.rotatePartnerKey(record.keyId, 'admin_1');
    const oldCheck = await service.verifyAndAuthorizeRequest({
      rawApiKey,
      requiredScope: 'benchmarks:read',
      endpoint: '/api/v1/partner/benchmarks',
    });
    expect(oldCheck.allowed).toBe(false);
    expect(oldCheck.statusCode).toBe(401);

    const newCheck = await service.verifyAndAuthorizeRequest({
      rawApiKey: rotatedKey,
      requiredScope: 'benchmarks:read',
      endpoint: '/api/v1/partner/benchmarks',
    });
    expect(newCheck.allowed).toBe(true);

    // Commercial billing overage calculation
    expect(calculateEstimatedPartnerBillGbp('growth_api', 25000)).toBe(499);
    expect(calculateEstimatedPartnerBillGbp('growth_api', 26500)).toBe(535); // +2k overage @ £18/1k
  });
});

describe('V8.4 PII Redaction & Anonymized External Training Dataset Exporter', () => {
  it('truncates UK postcodes strictly to outward area and scrubs all direct PII from descriptions', () => {
    expect(extractOutwardPostcodeOnly('SW1A 1AA')).toBe('SW1A');
    expect(extractOutwardPostcodeOnly('m1 4bt')).toBe('M1');
    expect(extractOutwardPostcodeOnly('invalid')).toBe('UK');

    const scrubbed = scrubFreeTextPii(
      'My name is Sarah Connor. Fix boiler at 14 Oak Street, SW1A 1AA. Call +44 7700 900123 or email sarah@example.co.uk. Photos at https://storage.example.com/kyc/id.jpg'
    );
    expect(scrubbed).not.toContain('sarah@example.co.uk');
    expect(scrubbed).not.toContain('7700 900123');
    expect(scrubbed).not.toContain('SW1A 1AA');
    expect(scrubbed).not.toContain('https://storage.example.com');
    expect(scrubbed).not.toContain('14 Oak Street');
    expect(scrubbed).toContain('[REDACTED_EMAIL]');
    expect(scrubbed).toContain('[REDACTED_PHONE]');
    expect(scrubbed).toContain('[REDACTED_URL]');
    expect(scrubbed).toContain('SW1A [AREA]');
  });

  it('produces pseudonymous job tokens and omits raw user IDs and photo URLs', () => {
    const redacted = redactJobForExternalTraining(
      'job_real_999',
      {
        homeownerId: 'uid_secret_homeowner',
        category: 'Plumbing',
        title: 'Leaking copper pipe under kitchen sink',
        description: 'Call John on 07700900555 at 22 High Road, E1 6AN',
        postcode: 'E1 6AN',
        agreedAmount: 240,
        quoteCount: 4,
        status: 'completed',
        photos: ['https://firebasestorage.googleapis.com/private/job_photo.jpg'],
        createdAt: '2026-11-15T10:00:00Z',
      },
      null
    );

    const serialized = JSON.stringify(redacted);
    expect(redacted.recordToken).toBe(buildPseudonymousToken('job', 'job_real_999'));
    expect(redacted.outwardPostcodeArea).toBe('E1');
    expect(redacted.agreedPriceGbp).toBe(240);
    expect(redacted.recordedMonth).toBe('2026-11');
    expect(serialized).not.toContain('uid_secret_homeowner');
    expect(serialized).not.toContain('job_real_999');
    expect(serialized).not.toContain('07700900555');
    expect(serialized).not.toContain('E1 6AN');
    expect(serialized).not.toContain('firebasestorage');
  });
});

describe('V8.4 Built-In AI Bot Auto-Training Engine & TradeBot Grounding', () => {
  it('excludes opted-out users, computes k-anonymous UK benchmarks, and formats TradeBot context cleanly', () => {
    const jobs = [
      {
        homeownerId: 'u_opted_out',
        category: 'Plumbing',
        title: 'Secret boiler job john@secret.com',
        agreedAmount: 9999,
        postcode: 'SW1A 1AA',
        quoteCount: 1,
      },
      {
        homeownerId: 'u_1',
        category: 'Plumbing',
        title: 'Boiler service and radiator bleed',
        agreedAmount: 180,
        postcode: 'M1 2AB',
        quoteCount: 4,
        photos: ['p1.jpg'],
      },
      {
        homeownerId: 'u_2',
        category: 'Plumbing',
        title: 'Emergency burst pipe repair under floorboards',
        isEmergency: true,
        agreedAmount: 360,
        postcode: 'M2 4CD',
        quoteCount: 3,
        photos: ['p2.jpg'],
      },
      {
        homeownerId: 'u_3',
        category: 'Plumbing',
        title: 'Leaking tap cartridge replacement',
        agreedAmount: 120,
        postcode: 'M4 5EF',
        quoteCount: 2,
      },
      {
        homeownerId: 'u_4',
        category: 'Electrical',
        title: 'Consumer unit fuse board upgrade EICR',
        agreedAmount: 650,
        postcode: 'LS1 1AA',
        quoteCount: 3,
      },
    ];

    const snapshot = buildBotKnowledgeSnapshotFromRecords({
      jobs,
      optedOutTenantIds: new Set(['u_opted_out']),
      previousVersion: 2,
      triggerSource: 'scheduled_cron',
      minRegionalSamples: 3,
    });

    expect(snapshot.version).toBe(3);
    expect(snapshot.consentedJobsIncluded).toBe(4);
    expect(snapshot.optedOutJobsExcluded).toBe(1);

    const plumbing = snapshot.categoryBenchmarks.find((b) => b.category === 'Plumbing');
    expect(plumbing).toBeDefined();
    expect(plumbing?.sampleCount).toBe(3);
    expect(plumbing?.medianPriceGbp).toBe(180);
    expect(plumbing?.emergencyMultiplier).toBe(2.4); // 360 / 150

    // M area has 3 jobs -> meets k-anonymity; LS has 1 job -> excluded
    expect(snapshot.regionalPriceFactors.some((r) => r.outwardArea === 'M')).toBe(true);
    expect(snapshot.regionalPriceFactors.some((r) => r.outwardArea === 'LS')).toBe(false);

    // Format TradeBot grounded context for a Manchester plumbing query
    const promptBlock = formatBotGroundedBenchmarkBlock(
      snapshot,
      'How much does an emergency burst pipe plumbing repair cost?',
      'M1 7AA'
    );
    expect(promptBlock).toContain('<anytrader_auto_trained_platform_benchmarks');
    expect(promptBlock).toContain('Plumbing (3 consented UK jobs)');
    expect(promptBlock).toContain('median £180');
    expect(promptBlock).toContain('Regional UK adjustment (M area');
    expect(promptBlock).not.toContain('9999');
    expect(promptBlock).not.toContain('john@secret.com');
  });

  it('excludes B2B Gotham / Social Housing Data-Processor jobs and enforces k>=5 default regional anonymity', () => {
    expect(isB2bDataProcessorJob({ gothamEstateId: 'estate_1' })).toBe(true);
    expect(isB2bDataProcessorJob({ tenantIssueId: 'ti_42' })).toBe(true);
    expect(isB2bDataProcessorJob({ isSocialHousing: true })).toBe(true);
    expect(isB2bDataProcessorJob({ source: 'gotham_dispatch' })).toBe(true);
    expect(isB2bDataProcessorJob({ category: 'Plumbing', source: 'homeowner_web' })).toBe(false);

    // With default minRegionalSamples (5), 3 jobs in M area must NOT emit a regional factor
    const smallJobs = [1, 2, 3].map((i) => ({
      homeownerId: `u_${i}`,
      category: 'Plumbing',
      agreedAmount: 200,
      postcode: `M${i} 1AA`,
    }));
    const snap = buildBotKnowledgeSnapshotFromRecords({
      jobs: smallJobs,
      optedOutTenantIds: new Set(),
      triggerSource: 'scheduled_cron',
    });
    expect(snap.regionalPriceFactors).toHaveLength(0);
  });
});

describe('V8.4 Periodic Amber Zone Opt-In Campaign (90-Day Cooldown, 3-Decline Stop & Role Perks)', () => {
  it('routes homeowners vs tradespeople/consultancy cleanly and excludes admins, drivers, and suspended accounts', () => {
    expect(resolveAmberAudienceForUser({ role: 'homeowner' })).toBe('homeowner');
    expect(resolveAmberAudienceForUser({ role: 'tradesperson' })).toBe('trader');
    expect(resolveAmberAudienceForUser({ role: 'business', businessLayer: 'consultancy' })).toBe('trader');
    expect(resolveAmberAudienceForUser({ role: 'business', businessLayer: 'property' })).toBe('homeowner');
    expect(resolveAmberAudienceForUser({ role: 'admin', isAdmin: true })).toBe('excluded');
    expect(resolveAmberAudienceForUser({ role: 'taxi_driver' })).toBe('excluded');
    expect(resolveAmberAudienceForUser({ role: 'homeowner', isSuspended: true })).toBe('excluded');
  });

  it('enforces 90-day cooldown between asks, hard stop after 3 declines, and instant never_ask suppression', () => {
    const campaign = normalizeAmberCampaignConfig({
      ...DEFAULT_AMBER_OPT_IN_CAMPAIGN,
      homeownerPerkId: 'emergency_boost_credit',
      traderPerkId: 'profile_visibility_boost_14d',
    });

    const day0 = Date.parse('2026-01-01T12:00:00Z');
    const day45 = day0 + 45 * 86_400_000;
    const day91 = day0 + 91 * 86_400_000;
    const yearLater = day0 + 400 * 86_400_000;

    // 1. Fresh user -> eligible with role-specific perk
    const firstAsk = evaluateAmberOptInPromptEligibility({
      campaign,
      roleAudience: 'trader',
      externalAiTrainingOptIn: false,
      promptState: { promptDeclineCount: 0, promptPermanentlySuppressed: false },
      nowMs: day0,
    });
    expect(firstAsk.shouldPrompt).toBe(true);
    expect(firstAsk.perk.id).toBe('profile_visibility_boost_14d');

    // 2. After 1st decline -> blocked on day 45 (within 90-day cooldown)
    const duringCooldown = evaluateAmberOptInPromptEligibility({
      campaign,
      roleAudience: 'trader',
      externalAiTrainingOptIn: false,
      promptState: {
        promptDeclineCount: 1,
        promptPermanentlySuppressed: false,
        lastPromptedAt: new Date(day0).toISOString(),
        lastAction: 'declined',
      },
      nowMs: day45,
    });
    expect(duringCooldown.shouldPrompt).toBe(false);
    expect(duringCooldown.reason).toBe('cooldown_active');

    // 3. On day 91 -> eligible for 2nd ask
    const secondAsk = evaluateAmberOptInPromptEligibility({
      campaign,
      roleAudience: 'homeowner',
      externalAiTrainingOptIn: false,
      promptState: {
        promptDeclineCount: 1,
        promptPermanentlySuppressed: false,
        lastPromptedAt: new Date(day0).toISOString(),
        lastAction: 'declined',
      },
      nowMs: day91,
    });
    expect(secondAsk.shouldPrompt).toBe(true);
    expect(secondAsk.perk.id).toBe('emergency_boost_credit');

    // 4. After 3 declines -> permanently stopped even 400 days later
    const afterThreeDeclines = evaluateAmberOptInPromptEligibility({
      campaign,
      roleAudience: 'homeowner',
      externalAiTrainingOptIn: false,
      promptState: {
        promptDeclineCount: 3,
        promptPermanentlySuppressed: false,
        lastPromptedAt: new Date(day0).toISOString(),
        lastAction: 'declined',
      },
      nowMs: yearLater,
    });
    expect(afterThreeDeclines.shouldPrompt).toBe(false);
    expect(afterThreeDeclines.reason).toBe('max_declines_reached');

    // 5. Explicit "never_ask" -> permanently suppressed immediately
    const neverAsk = evaluateAmberOptInPromptEligibility({
      campaign,
      roleAudience: 'trader',
      externalAiTrainingOptIn: false,
      promptState: {
        promptDeclineCount: 1,
        promptPermanentlySuppressed: true,
        lastAction: 'never_ask',
      },
      nowMs: yearLater,
    });
    expect(neverAsk.shouldPrompt).toBe(false);
    expect(neverAsk.reason).toBe('permanently_suppressed');

    // 6. Already opted in -> never prompted
    const alreadyOpted = evaluateAmberOptInPromptEligibility({
      campaign,
      roleAudience: 'trader',
      externalAiTrainingOptIn: true,
      promptState: { promptDeclineCount: 0, promptPermanentlySuppressed: false },
      nowMs: day0,
    });
    expect(alreadyOpted.shouldPrompt).toBe(false);
    expect(alreadyOpted.reason).toBe('already_opted_in');
  });
});
