import { describe, it, expect, vi } from "vitest";
import {
  DEFAULT_DIRECT_EMERGENCY_MONTHLY_LIMIT,
  DEFAULT_EMERGENCY_REQUIRES_PAID_UPGRADE,
  DEFAULT_FREE_MONTHLY_EMERGENCY_LIMIT,
  EMERGENCY_QUOTA_COLLECTION,
  computeEmergencyAllowanceState,
  getEmergencyQuotaDocId,
  getUtcMonthKey,
  resolveDirectEmergencyMonthlyLimit,
  resolveEmergencyRequiresPaidUpgrade,
  resolveFreeMonthlyEmergencyLimit,
} from "../../src/lib/emergencyAllowance.ts";
import {
  CANONICAL_EMERGENCY_BOOST_PRICE_ID,
  CANONICAL_INSTANT_MATCH_PRICE_ID,
  DEFAULT_EMERGENCY_BOOST_DURATION_HOURS,
  DEFAULT_EMERGENCY_BOOST_EXTRA_RADIUS_MILES,
  DEFAULT_EMERGENCY_BOOST_MAX_RECIPIENTS,
  DEFAULT_EMERGENCY_BOOST_PRICE_GBP,
  DEFAULT_INSTANT_MATCH_PRICE_GBP,
  isEmergencyBoostEnabled,
  isInstantMatchEnabled,
  resolveEmergencyBoostPriceGbp,
  resolveInstantMatchPriceGbp,
} from "../../src/lib/paidAddonPricing.ts";
import { getEmergencyBoostCopy, getInstantMatchCopy } from "../../src/lib/boosts.ts";
import {
  executeCreateJobCommand,
  executeUpdateJobCommand,
} from "../../src/server/createJobCommand.ts";
import { sanitizeJobToPublicCard } from "../../src/server/projectionSync.ts";
import { publishPlatformPricingConfigAtomic } from "../../src/server/pricingConfigPublish.ts";
import {
  invalidateDynamicConfigCache,
  resolveAuthoritativeLineItem,
} from "../../src/server/pricingCatalog.ts";
import {
  countEligibleEmergencyLocalPros,
  distributeJobLeadsAuthoritative,
  notifyFifteenMinEmergencyUpgradeOffers,
} from "../../src/server/leadDistribution.ts";
import { processSmsQueueCommand } from "../../src/server/cronWorkers.ts";
import {
  expireAndRefundInstantMatch,
  setInstantMatchAlertHooks,
} from "../../instantMatchWorker.ts";
import type { CanonicalIdentity } from "../../src/server/identity.ts";

function createInMemoryFirestore(initial: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Map<string, any>>();
  let autoIdSeq = 1;

  for (const [col, docs] of Object.entries(initial)) {
    const colMap = new Map<string, any>();
    for (const [id, data] of Object.entries(docs)) {
      colMap.set(id, JSON.parse(JSON.stringify(data)));
    }
    store.set(col, colMap);
  }

  const getCol = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };

  const makeDocRef = (colName: string, docId: string) => ({
    id: docId,
    path: `${colName}/${docId}`,
    async get() {
      const data = getCol(colName).get(docId);
      return {
        id: docId,
        exists: data !== undefined,
        data: () => (data !== undefined ? JSON.parse(JSON.stringify(data)) : undefined),
      };
    },
    async set(data: any, opts?: { merge?: boolean }) {
      const col = getCol(colName);
      if (opts?.merge && col.has(docId)) {
        col.set(docId, { ...col.get(docId), ...JSON.parse(JSON.stringify(data)) });
      } else {
        col.set(docId, JSON.parse(JSON.stringify(data)));
      }
    },
    async update(data: any) {
      const col = getCol(colName);
      if (!col.has(docId)) throw new Error(`Doc ${colName}/${docId} does not exist`);
      col.set(docId, { ...col.get(docId), ...JSON.parse(JSON.stringify(data)) });
    },
    async delete() {
      getCol(colName).delete(docId);
    },
  });

  const makeQuery = (colName: string, filters: Array<{ field: string; op: string; value: any }> = []) => ({
    where(field: string, op: string, value: any) {
      return makeQuery(colName, [...filters, { field, op, value }]);
    },
    limit() {
      return this;
    },
    async get() {
      const col = getCol(colName);
      const docs: any[] = [];
      for (const [id, data] of col.entries()) {
        const matches = filters.every((f) => {
          const v = data[f.field];
          if (f.op === "==") return v === f.value;
          if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(v);
          if (f.op === "array-contains") return Array.isArray(v) && v.includes(f.value);
          return true;
        });
        if (matches) {
          docs.push({
            id,
            ref: makeDocRef(colName, id),
            exists: true,
            data: () => JSON.parse(JSON.stringify(data)),
          });
        }
      }
      return { docs, size: docs.length, empty: docs.length === 0 };
    },
  });

  const db: any = {
    _store: store,
    collection(colName: string) {
      return {
        doc(docId?: string) {
          const resolvedId = docId || `auto_${autoIdSeq++}`;
          return makeDocRef(colName, resolvedId);
        },
        where(field: string, op: string, value: any) {
          return makeQuery(colName, [{ field, op, value }]);
        },
        limit() {
          return makeQuery(colName, []);
        },
        async get() {
          return makeQuery(colName, []).get();
        },
      };
    },
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        set(ref: any, data: any, opts?: { merge?: boolean }) {
          ops.push(() => ref.set(data, opts));
        },
        update(ref: any, data: any) {
          ops.push(() => ref.update(data));
        },
        delete(ref: any) {
          ops.push(() => ref.delete());
        },
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const pendingOps: Array<() => Promise<void>> = [];
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, data: any, opts?: { merge?: boolean }) {
          pendingOps.push(() => ref.set(data, opts));
        },
        create(ref: any, data: any) {
          pendingOps.push(async () => {
            const existing = await ref.get();
            if (existing.exists) throw new Error(`Already exists: ${ref.path}`);
            await ref.set(data);
          });
        },
        update(ref: any, data: any) {
          pendingOps.push(() => ref.update(data));
        },
        delete(ref: any) {
          pendingOps.push(() => ref.delete());
        },
      };
      const result = await fn(tx);
      for (const op of pendingOps) await op();
      return result;
    },
  };

  return db;
}

const baseHomeownerIdentity: CanonicalIdentity = {
  uid: "homeowner_1",
  email: "owner@example.com",
  accountType: "consumer",
  capabilities: ["homeowner"],
  verification: { status: "verified" },
  subscription: { tierId: "payg", status: "active" },
  activeContext: { portal: "anytrader", role: "homeowner" },
};

describe("Premium Emergency Posting Policy, 1/Month Direct Cap & End-to-End Value Delivery", () => {
  it("defaults to Paid-Only Emergency Broadcasts (£4.99 Boost / £9.99 Instant Match) and 1/month overall direct try", () => {
    expect(DEFAULT_EMERGENCY_REQUIRES_PAID_UPGRADE).toBe(true);
    expect(DEFAULT_DIRECT_EMERGENCY_MONTHLY_LIMIT).toBe(1);
    expect(DEFAULT_EMERGENCY_BOOST_PRICE_GBP).toBe(4.99);
    expect(DEFAULT_INSTANT_MATCH_PRICE_GBP).toBe(9.99);
    expect(DEFAULT_EMERGENCY_BOOST_DURATION_HOURS).toBe(4);
    expect(DEFAULT_EMERGENCY_BOOST_MAX_RECIPIENTS).toBe(40);
    expect(DEFAULT_EMERGENCY_BOOST_EXTRA_RADIUS_MILES).toBe(10);

    expect(resolveEmergencyRequiresPaidUpgrade(null)).toBe(true);
    expect(resolveEmergencyRequiresPaidUpgrade({ emergencyRequiresPaidUpgrade: false })).toBe(false);
    expect(resolveDirectEmergencyMonthlyLimit(null)).toBe(1);
    expect(resolveDirectEmergencyMonthlyLimit({ directEmergencyMonthlyLimit: 0 })).toBe(0);
    expect(resolveDirectEmergencyMonthlyLimit({ directEmergencyMonthlyLimit: 99 })).toBe(10);
    expect(resolveFreeMonthlyEmergencyLimit(null)).toBe(DEFAULT_FREE_MONTHLY_EMERGENCY_LIMIT);

    expect(resolveEmergencyBoostPriceGbp(null)).toBe(4.99);
    expect(resolveInstantMatchPriceGbp(null)).toBe(9.99);
    expect(isEmergencyBoostEnabled(null)).toBe(true);
    expect(isInstantMatchEnabled({ paidAddons: { instantMatch: { enabled: false } } })).toBe(false);

    const state = computeEmergencyAllowanceState(0, 2, "2026-12", {
      emergencyRequiresPaidUpgrade: true,
      directUsed: 1,
      directLimit: 1,
    });
    expect(state.emergencyRequiresPaidUpgrade).toBe(true);
    expect(state.directUsed).toBe(1);
    expect(state.directLimit).toBe(1);
    expect(state.directRemaining).toBe(0);
    expect(state.isDirectExhausted).toBe(true);
  });

  it("blocks unpaid broadcast emergency posts with EMERGENCY_PAYMENT_REQUIRED and allows paid held-draft checkout", async () => {
    const db = createInMemoryFirestore({
      platform_config: {
        global: { emergencyRequiresPaidUpgrade: true, directEmergencyMonthlyLimit: 1 },
      },
      users: {
        homeowner_1: { uid: "homeowner_1", memberId: "H-10001", memberSequence: 10001 },
      },
    });

    await expect(
      executeCreateJobCommand({
        db,
        identity: baseHomeownerIdentity,
        idempotencyKey: "em-unpaid-broadcast-0001",
        rawPayload: {
          title: "Emergency Burst Pipe",
          description: "Water pouring from upstairs bathroom ceiling.",
          category: "Plumbing",
          postcode: "SW1A 1AA",
          urgency: "emergency",
          isEmergency: true,
        },
      })
    ).rejects.toThrow(/premium service|Emergency Boost or Instant Match/i);

    // Paid Emergency Boost -> held in private draft until Stripe confirms
    const draftJob = await executeCreateJobCommand({
      db,
      identity: baseHomeownerIdentity,
      idempotencyKey: "em-paid-draft-0001",
      rawPayload: {
        title: "Emergency Burst Pipe",
        description: "Water pouring from upstairs bathroom ceiling.",
        category: "Plumbing",
        postcode: "SW1A 1AA",
        urgency: "emergency",
        isEmergency: true,
        holdForBoostPayment: true,
        requestedBoostTier: "emergency_boost",
        isInstantMatch: true, // client spoof attempt -> must be stripped to false
      },
    });

    expect(draftJob.job.status).toBe("draft");
    expect(draftJob.job.awaitingBoostPayment).toBe(true);
    expect(draftJob.job.pendingBoostTier).toBe("emergency_boost");
    expect(draftJob.job.isInstantMatch).toBe(false);

    const cardSnap = await db.collection("public_job_cards").doc(draftJob.jobId).get();
    expect(cardSnap.exists).toBe(false);

    // Standard job with paid boost add-on ALSO holds in draft until Stripe confirms
    const stdDraft = await executeCreateJobCommand({
      db,
      identity: baseHomeownerIdentity,
      idempotencyKey: "std-paid-draft-0001",
      rawPayload: {
        title: "Boiler Servicing",
        description: "Annual combi boiler check needed this week.",
        category: "Gas & Heating",
        postcode: "SW1A 1AA",
        urgency: "asap",
        isEmergency: false,
        holdForBoostPayment: true,
        requestedBoostTier: "instant_match",
      },
    });
    expect(stdDraft.job.status).toBe("draft");
    expect(stdDraft.job.awaitingBoostPayment).toBe(true);
    expect((await db.collection("public_job_cards").doc(stdDraft.jobId).get()).exists).toBe(false);
  });

  it("enforces strict profile-wide 1/month overall cap for Direct 1-to-1 emergencies across different traders & categories", async () => {
    const db = createInMemoryFirestore({
      platform_config: {
        global: { emergencyRequiresPaidUpgrade: true, directEmergencyMonthlyLimit: 1 },
      },
      users: {
        homeowner_1: { uid: "homeowner_1", memberId: "H-10001", memberSequence: 10001 },
        plumber_1: { uid: "plumber_1", role: "tradesperson", memberId: "T-10002", memberSequence: 10002 },
        electrician_2: { uid: "electrician_2", role: "tradesperson", memberId: "T-10003", memberSequence: 10003 },
      },
    });

    // 1st direct 1-to-1 emergency (Plumbing -> plumber_1) succeeds
    const first = await executeCreateJobCommand({
      db,
      identity: baseHomeownerIdentity,
      idempotencyKey: "direct-em-0001",
      rawPayload: {
        title: "Emergency Pipe Leak",
        description: "Stopcock leaking water under kitchen sink.",
        category: "Plumbing",
        postcode: "SW1A 1AA",
        urgency: "emergency",
        isEmergency: true,
        isDirectJob: true,
        visibility: "private",
        targetTradespersonId: "plumber_1",
      },
    });
    expect(first.job.status).toBe("open");
    expect(first.job.directEmergencySlotConsumed).toBe(true);

    const quotaSnap = await db
      .collection(EMERGENCY_QUOTA_COLLECTION)
      .doc(getEmergencyQuotaDocId("homeowner_1", getUtcMonthKey()))
      .get();
    expect(quotaSnap.data()?.directCount).toBe(1);

    // 2nd direct 1-to-1 emergency to a DIFFERENT trader & DIFFERENT category in the same month -> BLOCKED!
    await expect(
      executeCreateJobCommand({
        db,
        identity: baseHomeownerIdentity,
        idempotencyKey: "direct-em-0002",
        rawPayload: {
          title: "Emergency Fuse Box Trip",
          description: "Power out across downstairs sockets.",
          category: "Electrical",
          postcode: "SW1A 1AA",
          urgency: "emergency",
          isEmergency: true,
          isDirectJob: true,
          visibility: "private",
          targetTradespersonId: "electrician_2",
        },
      })
    ).rejects.toThrow(/free direct emergency request for this month/i);
  });

  it("blocks free repostAsEmergency bypass when Paid-Only Emergency Broadcast policy is active", async () => {
    const db = createInMemoryFirestore({
      platform_config: {
        global: { emergencyRequiresPaidUpgrade: true },
      },
      jobs: {
        expired_em_1: {
          id: "expired_em_1",
          homeownerId: "homeowner_1",
          status: "open",
          urgency: "emergency",
          isEmergency: true,
          title: "Emergency Leak",
          description: "Still leaking under sink.",
          category: "Plumbing",
          postcode: "SW1A 1AA",
          retryCount: 0,
        },
      },
    });

    await expect(
      executeUpdateJobCommand({
        db,
        identity: baseHomeownerIdentity,
        jobId: "expired_em_1",
        rawPayload: { repostAsEmergency: true },
      })
    ).rejects.toThrow(/Emergency Boost or Instant Match/i);
  });

  it("mutes both Push and SMS when trader Emergency toggle is OFF, ranks paid boosts on merit only, and flushes SMS immediately", async () => {
    const db = createInMemoryFirestore({
      platform_config: {
        global: {
          monetizationMode: "launch_growth",
          launchGrowthConfig: { suppressFreeSmsAlerts: true },
          paidAddons: {
            emergencyBoost: { enabled: true, price: 4.99, durationHours: 4, maxRecipients: 40, extraRadiusMiles: 10 },
          },
        },
      },
      jobs: {
        em_paid_boost_job: {
          id: "em_paid_boost_job",
          homeownerId: "homeowner_1",
          status: "open",
          urgency: "emergency",
          isEmergency: true,
          isBoosted: true,
          isEmergencyBoost: true,
          category: "Plumbing",
          title: "Burst Mains Pipe",
          postcode: "SW1A 1AA",
          lat: 51.501,
          lng: -0.141,
        },
      },
      users: {
        trader_off: {
          uid: "trader_off",
          role: "tradesperson",
          accountType: "service_provider",
          verificationStatus: "verified",
          isVerified: true,
          phone: "+447700900111",
          isAvailableForEmergency: false,
          isAvailableForInstantMatch: true, // Emergency OFF must still mute BOTH Push and SMS
          categories: ["Plumbing"],
          lat: 51.501,
          lng: -0.141,
          rating: 5.0,
        },
        trader_merit_high: {
          uid: "trader_merit_high",
          role: "tradesperson",
          accountType: "service_provider",
          verificationStatus: "verified",
          isVerified: true,
          phone: "+447700900222",
          isAvailableForEmergency: true,
          categories: ["Plumbing"],
          lat: 51.501,
          lng: -0.141,
          rating: 5.0,
          reviewCount: 45,
          responseSpeedMinutes: 5,
          paidAddons: { exclusiveLeads: { active: false } },
        },
        trader_priority_low_merit: {
          uid: "trader_priority_low_merit",
          role: "tradesperson",
          accountType: "service_provider",
          verificationStatus: "verified",
          isVerified: true,
          phone: "+447700900333",
          isAvailableForEmergency: true,
          categories: ["Plumbing"],
          lat: 51.52,
          lng: -0.16,
          rating: 3.8,
          reviewCount: 2,
          paidAddons: { exclusiveLeads: { active: true } },
        },
      },
    });

    const pushCalls: any[] = [];
    const flushSmsSpy = vi.fn().mockResolvedValue(undefined);

    const dist = await distributeJobLeadsAuthoritative({
      db,
      jobId: "em_paid_boost_job",
      callerUid: "homeowner_1",
      wave: 1,
      isPaidBoost: true,
      maxRecipients: 40,
      extraRadiusMiles: 10,
      dispatchFcmPush: async (payload) => {
        pushCalls.push(payload);
        return { ok: true };
      },
      onSmsEnqueued: flushSmsSpy,
    });

    // Only the 2 pros with Emergency ON receive Push + SMS; trader_off is completely muted!
    expect(dist.notifiedCount).toBe(2);
    expect(dist.recipientIds).not.toContain("trader_off");
    // Merit-only ranking: high-merit closer pro must rank ahead of lower-merit Priority Offers subscriber on paid Emergency Boost
    expect(dist.recipientIds[0]).toBe("trader_merit_high");
    expect(dist.recipientIds[1]).toBe("trader_priority_low_merit");

    // Push title clearly distinguishes paid Emergency Boost
    expect(pushCalls.length).toBe(2);
    expect(pushCalls[0].title).toMatch(/PRIORITY BOOSTED/i);

    // Immediate SMS flush callback was triggered right after enqueueing emergency SMS alerts
    expect(flushSmsSpy).toHaveBeenCalledTimes(1);

    const smsDocs = Array.from(db._store.get("sms_queue")?.values() || []) as Array<Record<string, any>>;
    expect(smsDocs.length).toBe(2);
    expect(smsDocs.every((d) => d.isEmergency === true && d.priority === "emergency")).toBe(true);

    // Verify processSmsQueueCommand sends emergency SMS even when suppressFreeSmsAlerts is ON
    const sendSms = vi.fn().mockResolvedValue({ sid: "SM_TEST_999", status: "queued" });
    const smsRes = await processSmsQueueCommand({
      db,
      env: {
        TWILIO_ACCOUNT_SID: "AC_TEST_SID",
        TWILIO_AUTH_TOKEN: "TEST_AUTH_TOKEN",
        TWILIO_PHONE_NUMBER: "+441234567890",
      },
      twilioFactory: () => ({ messages: { create: sendSms } }),
    });
    expect(smsRes.skippedCount).toBe(0);
    expect(smsRes.executedCount).toBe(2);

    // Privacy-safe local supply check returns ONLY aggregate counts (zero trader PII) and excludes Emergency OFF traders
    const supply = await countEligibleEmergencyLocalPros({
      db,
      callerUid: "homeowner_1",
      category: "Plumbing",
      postcode: "SW1A 1AA",
      lat: 51.501,
      lng: -0.141,
    });
    expect(supply.eligibleBoostProsCount).toBe(2);
    expect(supply.canBookEmergencyBoost).toBe(true);
    expect(Object.keys(supply).sort()).toEqual([
      "boostExtraRadiusMiles",
      "canBookEmergencyBoost",
      "canBookInstantMatch",
      "eligibleBoostProsCount",
      "eligibleInstantMatchProsCount",
    ]);
  });

  it("resolves live Admin Emergency Boost & Instant Match prices/enabled toggles in Stripe checkout catalog", async () => {
    const db = createInMemoryFirestore({
      platform_config: {
        global: {
          paidAddons: {
            emergencyBoost: { enabled: true, price: 6.5, durationHours: 6, maxRecipients: 50, extraRadiusMiles: 15 },
            instantMatch: { enabled: false, price: 11.99, slaMinutes: 15 },
          },
        },
      },
      jobs: {
        draft_job_1: {
          id: "draft_job_1",
          homeownerId: "homeowner_1",
          status: "draft",
          awaitingBoostPayment: true,
          urgency: "emergency",
        },
      },
    });

    invalidateDynamicConfigCache(db);
    const boostLine = await resolveAuthoritativeLineItem(
      {
        priceId: CANONICAL_EMERGENCY_BOOST_PRICE_ID,
        metadata: { type: "boost", jobId: "draft_job_1", tier: "emergency_boost" },
      },
      "homeowner_1",
      db
    );
    expect(boostLine.authoritativeAmountPence).toBe(650);
    expect(boostLine.lineItem.price_data.product_data.description).toMatch(/6-hour/i);

    // Disabled add-on must be rejected by server checkout resolver
    await expect(
      resolveAuthoritativeLineItem(
        {
          priceId: CANONICAL_INSTANT_MATCH_PRICE_ID,
          metadata: { type: "boost", jobId: "draft_job_1", tier: "instant_match" },
        },
        "homeowner_1",
        db
      )
    ).rejects.toThrow(/currently disabled/i);
  });

  it("publishes Premium Emergency policy, 1/month direct limit, and £4.99/£9.99 add-on config atomically via Admin", async () => {
    const db = createInMemoryFirestore({
      platform_config: {
        global: { paywallEnabled: true },
      },
    });

    const result = await publishPlatformPricingConfigAtomic({
      db,
      adminUid: "admin_1",
      adminEmail: "admin@anytrader.app",
      tempConfig: {
        emergencyRequiresPaidUpgrade: true,
        directEmergencyMonthlyLimit: 1,
        freeMonthlyEmergencyLimit: 2,
      },
      paidAddons: {
        emergencyBoost: { enabled: true, price: 4.99, durationHours: 4, maxRecipients: 40, extraRadiusMiles: 10 },
        instantMatch: { enabled: true, price: 9.99, slaMinutes: 15 },
      },
    });

    expect(result.success).toBe(true);
    const saved = (await db.collection("platform_config").doc("global").get()).data();
    expect(saved?.emergencyRequiresPaidUpgrade).toBe(true);
    expect(saved?.directEmergencyMonthlyLimit).toBe(1);
    expect(saved?.emergencyBoostFee).toBe(4.99);
    expect(saved?.instantMatchFee).toBe(9.99);
    expect(saved?.paidAddons?.emergencyBoost?.maxRecipients).toBe(40);
    expect(saved?.paidAddons?.emergencyBoost?.extraRadiusMiles).toBe(10);
  });

  it("triggers automatic Wave 1 local quote fallback when Instant Match expires without a match", async () => {
    const db = createInMemoryFirestore({
      jobs: {
        im_job_1: {
          id: "im_job_1",
          homeownerId: "homeowner_1",
          status: "open",
          urgency: "emergency",
          isEmergency: true,
          category: "Plumbing",
          postcode: "SW1A 1AA",
        },
      },
      instant_matches: {
        im_sess_1: {
          jobId: "im_job_1",
          customerId: "homeowner_1",
          status: "searching",
          chargeAmountPence: 999,
          currency: "gbp",
          stripePaymentIntentId: "pi_test123456",
        },
      },
    });

    const fallbackSpy = vi.fn().mockResolvedValue(undefined);
    setInstantMatchAlertHooks({ dispatchFallbackLeads: fallbackSpy });

    try {
      const matchRef = db.collection("instant_matches").doc("im_sess_1");
      await expireAndRefundInstantMatch(db, matchRef, null, "No specialists accepted in time");

      expect(fallbackSpy).toHaveBeenCalledTimes(1);
      expect(fallbackSpy).toHaveBeenCalledWith({
        jobId: "im_job_1",
        callerUid: "homeowner_1",
      });
      const updatedJob = (await db.collection("jobs").doc("im_job_1").get()).data();
      expect(updatedJob?.instantMatchStatus).toBe("expired");
    } finally {
      setInstantMatchAlertHooks({});
    }
  });

  it("suppresses legacy 15-minute free-emergency nudge when paid-only mode is ON and fixes case-insensitive Instant Match copy", async () => {
    const nowMs = Date.now();
    const twentyMinsAgo = new Date(nowMs - 20 * 60 * 1000).toISOString();

    const dbPaidOnly = createInMemoryFirestore({
      platform_config: { global: { emergencyRequiresPaidUpgrade: true } },
      jobs: {
        eligible_job: {
          id: "eligible_job",
          homeownerId: "homeowner_1",
          status: "open",
          urgency: "emergency",
          isEmergency: true,
          category: "Plumbing",
          isBoosted: false,
          createdAt: twentyMinsAgo,
        },
      },
    });

    const pushSpy = vi.fn().mockResolvedValue({ ok: true });
    const skippedRes = await notifyFifteenMinEmergencyUpgradeOffers({
      db: dbPaidOnly,
      nowMs,
      dispatchFcmPush: pushSpy,
    });
    expect(skippedRes.jobsNotified).toBe(0);
    expect(pushSpy).not.toHaveBeenCalled();

    // Case-insensitive Instant Match copy & £9.99 default
    const plumbingCopy = getInstantMatchCopy("Plumbing");
    expect(plumbingCopy.price).toBe(9.99);
    expect(plumbingCopy.formattedPrice).toBe("£9.99");
    expect(plumbingCopy.title).toBe("Immediate Rescue Dispatch");

    const boostCopy = getEmergencyBoostCopy({ priceGbp: 4.99, durationHours: 4, maxRecipients: 40, extraRadiusMiles: 10 });
    expect(boostCopy.formattedPrice).toBe("£4.99");
    expect(boostCopy.desc).toMatch(/4 hours/i);

    // Public job card projection preserves boost fields cleanly
    const boostExpiresAt = new Date(nowMs + 4 * 60 * 60 * 1000).toISOString();
    const card = sanitizeJobToPublicCard("job_boost_1", {
      title: "Emergency Pipe Repair",
      category: "Plumbing",
      postcode: "SW1A 1AA",
      urgency: "emergency",
      isEmergency: true,
      isBoosted: true,
      isEmergencyBoost: true,
      boostTier: "emergency_boost",
      boostExpiresAt,
      status: "open",
    });
    expect(card.isBoosted).toBe(true);
    expect(card.boostExpiresAt).toBe(boostExpiresAt);
  });
});
