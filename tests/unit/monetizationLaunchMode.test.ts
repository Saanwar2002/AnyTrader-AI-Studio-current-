import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import {
  DEFAULT_LAUNCH_GROWTH_CONFIG,
  resolveEffectiveMonetizationPolicy,
  evaluateCheckoutMonetizationGate,
  getPromoCountdownInfo,
} from "../../src/lib/monetizationMode";
import { resolveClientCommissionConfig } from "../../src/lib/traderTierPricing";
import {
  resolveAnyTraderCommission,
  resolveAuthoritativeLineItem,
  invalidateDynamicConfigCache,
} from "../../src/server/pricingCatalog";
import { resolveCreateJobQuota } from "../../src/server/createJobCommand";
import { resolveTier } from "../../src/lib/useEntitlements";
import {
  assertAiBudgetAvailable,
  recordAiSpendIncrement,
  invalidateAiBudgetCache,
  resetUserDailyAiCountsForTests,
} from "../../src/server/aiBudgetGuard";
import { processSmsQueueCommand } from "../../src/server/cronWorkers";
import { TooManyRequestsError } from "../../src/server/httpErrors";

function createMockDb(docsMap: Record<string, Record<string, any>>) {
  return {
    collection: (colName: string) => ({
      doc: (docId: string) => ({
        get: async () => {
          const key = `${colName}/${docId}`;
          const data = docsMap[key];
          return {
            exists: Boolean(data),
            id: docId,
            data: () => (data ? { ...data } : undefined),
          };
        },
        set: async () => {},
        update: async () => {},
      }),
    }),
  };
}

describe("AnyTrader 3-Mode Launch & Monetization Control", () => {
  beforeEach(() => {
    invalidateAiBudgetCache();
    resetUserDailyAiCountsForTests();
  });

  it("1. Resolves 3-Mode policies, clamps limits, and preserves legacy paywallEnabled: false compatibility", () => {
    const defaultLive = resolveEffectiveMonetizationPolicy({});
    expect(defaultLive.mode).toBe("live");
    expect(defaultLive.isPaused).toBe(false);
    expect(defaultLive.paywallEnabled).toBe(true);
    expect(defaultLive.waivePlatformCommissions).toBe(false);
    expect(defaultLive.waiveSubscriptions).toBe(false);

    const legacyPaused = resolveEffectiveMonetizationPolicy({ paywallEnabled: false });
    expect(legacyPaused.mode).toBe("full_beta");
    expect(legacyPaused.isPaused).toBe(true);
    expect(legacyPaused.waivePlatformCommissions).toBe(true);
    expect(legacyPaused.waiveSubscriptions).toBe(true);
    expect(legacyPaused.fairUseMonthlyJobLimit).toBe(0); // unlimited for legacy beta
    expect(legacyPaused.fairUseMonthlyQuoteLimit).toBe(0);

    const launchGrowth = resolveEffectiveMonetizationPolicy({
      monetizationMode: "launch_growth",
      paywallEnabled: false,
      launchGrowthConfig: {
        fairUseMonthlyJobLimit: 9999,
        fairUseMonthlyQuoteLimit: -5,
        fairUseDailyAiCallsPerUser: 500,
        promoEndDate: "2027-06-30",
      },
    });
    expect(launchGrowth.mode).toBe("launch_growth");
    expect(launchGrowth.isPaused).toBe(true);
    expect(launchGrowth.waivePlatformCommissions).toBe(true);
    expect(launchGrowth.waiveSubscriptions).toBe(true);
    expect(launchGrowth.keepCostRecoveryAddonsPaid).toBe(true);
    expect(launchGrowth.suppressFreeSmsAlerts).toBe(true);
    expect(launchGrowth.fairUseMonthlyJobLimit).toBe(500); // clamped max
    expect(launchGrowth.fairUseMonthlyQuoteLimit).toBe(0); // clamped min
    expect(launchGrowth.fairUseDailyAiCallsPerUser).toBe(200); // clamped max
    expect(launchGrowth.promoEndDate).toBe("2027-06-30");
    expect(launchGrowth.promoBannerText).toBe(DEFAULT_LAUNCH_GROWTH_CONFIG.promoBannerText);
  });

  it("2. Enforces 0% commission waiver on both server and client while preserving standard rate for price anchoring", async () => {
    const launchGlobalConfig = {
      monetizationMode: "launch_growth",
      paywallEnabled: false,
      launchGrowthConfig: {
        waivePlatformCommissions: true,
        waiveSubscriptions: true,
      },
    };
    const mockDb = createMockDb({
      "platform_config/global": launchGlobalConfig,
      "platform_config/global_tiers": {},
    });

    const serverWaived = await resolveAnyTraderCommission({
      amountPence: 10000,
      firestoreDb: mockDb,
      traderTier: "payg",
    });
    expect(serverWaived.commissionRate).toBe(0);
    expect(serverWaived.platformFeePence).toBe(0);
    expect(serverWaived.netPayoutPence).toBe(10000);
    expect(serverWaived.isCommissionWaived).toBe(true);
    expect(serverWaived.standardCommissionRate).toBeGreaterThan(0);

    const clientWaived = resolveClientCommissionConfig("payg", null, launchGlobalConfig);
    expect(clientWaived.commissionRate).toBe(0);
    expect(clientWaived.isCommissionWaived).toBe(true);
    expect(clientWaived.standardCommissionRate).toBeGreaterThan(0);

    const liveDb = createMockDb({
      "platform_config/global": { monetizationMode: "live", paywallEnabled: true },
      "platform_config/global_tiers": {},
    });
    invalidateDynamicConfigCache(liveDb);
    const serverLive = await resolveAnyTraderCommission({
      amountPence: 10000,
      firestoreDb: liveDb,
      traderTier: "payg",
    });
    expect(serverLive.commissionRate).toBeGreaterThan(0);
    expect(serverLive.isCommissionWaived).toBe(false);
    expect(serverLive.standardCommissionRate).toBe(serverLive.commissionRate);
  });

  it("3. Gates Stripe Checkout on server: blocks waived subscriptions, keeps cost-recovery add-ons paid in launch_growth, and always allows escrow", async () => {
    const launchConfig = {
      monetizationMode: "launch_growth",
      paywallEnabled: false,
      launchGrowthConfig: {
        waiveSubscriptions: true,
        keepCostRecoveryAddonsPaid: true,
      },
    };
    const mockDb = createMockDb({
      "platform_config/global": launchConfig,
      "platform_config/global_tiers": {},
      "jobs/job_1": {
        homeownerId: "homeowner-1",
        title: "Fix burst pipe",
        status: "open",
      },
    });

    // Waived trader subscription must be blocked server-side
    await expect(
      resolveAuthoritativeLineItem(
        {
          priceId: "price_silver",
          metadata: { type: "subscription", tierId: "silver" },
        },
        "trader-1",
        mockDb
      )
    ).rejects.toThrow(/Launch Offer|waived/i);

    // Cost-recovery add-on (Emergency Boost) stays PAID in launch_growth
    const boostLineItem = await resolveAuthoritativeLineItem(
      {
        priceId: "price_emergency_boost",
        metadata: { type: "boost", jobId: "job_1" },
      },
      "homeowner-1",
      mockDb
    );
    expect(boostLineItem.authoritativeAmountPence).toBeGreaterThan(0);

    // Escrow milestone funding ALWAYS allowed regardless of monetization mode
    const escrowDecision = evaluateCheckoutMonetizationGate("milestone_funding", launchConfig);
    expect(escrowDecision.allowed).toBe(true);

    // In Full Free Beta with keepCostRecoveryAddonsPaid: false, cost-recovery add-on is paused
    const fullBetaDecision = evaluateCheckoutMonetizationGate("boost", {
      monetizationMode: "full_beta",
      paywallEnabled: false,
      launchGrowthConfig: { keepCostRecoveryAddonsPaid: false },
    });
    expect(fullBetaDecision.allowed).toBe(false);
  });

  it("4. Enforces fair-use monthly job quota in launch_growth, preserves unlimited for legacy beta, and promotes PAYG traders to Silver perks", () => {
    const launchQuota = resolveCreateJobQuota(
      { role: "homeowner" },
      {
        monetizationMode: "launch_growth",
        paywallEnabled: false,
        launchGrowthConfig: { fairUseMonthlyJobLimit: 12 },
      },
      null
    );
    expect(launchQuota.enabled).toBe(true);
    expect(launchQuota.isUnlimited).toBe(false);
    expect(launchQuota.limit).toBe(12);

    const legacyQuota = resolveCreateJobQuota(
      { role: "homeowner" },
      { paywallEnabled: false },
      null
    );
    expect(legacyQuota.enabled).toBe(false);
    expect(legacyQuota.isUnlimited).toBe(true);

    const promotedTier = resolveTier(
      { role: "tradesperson", tier: "payg", tierId: "payg" },
      {
        monetizationMode: "launch_growth",
        paywallEnabled: false,
        launchGrowthConfig: {
          waiveSubscriptions: true,
          waivePlatformCommissions: true,
        },
      }
    );
    expect(promotedTier).toBe("Silver Professional");

    const liveTier = resolveTier(
      { role: "tradesperson", tier: "payg", tierId: "payg" },
      { monetizationMode: "live", paywallEnabled: true }
    );
    expect(liveTier).toBe("PAYG");
  });

  it("5. Enforces per-user daily free AI cap (HTTP 429) in launch_growth while exempting admins and bypassing in live mode", async () => {
    const launchDb = createMockDb({
      "platform_config/global": {
        monetizationMode: "launch_growth",
        paywallEnabled: false,
        aiBudgetEnabled: true,
        aiBudgetLimit: 50,
        aiCurrentSpend: 0,
        launchGrowthConfig: { fairUseDailyAiCallsPerUser: 2 },
      },
    });

    const r1 = await assertAiBudgetAvailable(launchDb, {
      userId: "user-abc",
      operationName: "callTradeBot",
      bypassCache: true,
    });
    expect(r1.userDailyUsed).toBe(0);
    expect(r1.userDailyLimit).toBe(2);
    await recordAiSpendIncrement(launchDb, "callTradeBot", undefined, "user-abc");

    const r2 = await assertAiBudgetAvailable(launchDb, {
      userId: "user-abc",
      operationName: "callTradeBot",
    });
    expect(r2.userDailyUsed).toBe(1);
    await recordAiSpendIncrement(launchDb, "callTradeBot", undefined, "user-abc");

    // 3rd call on same UTC day must throw HTTP 429 TooManyRequestsError
    await expect(
      assertAiBudgetAvailable(launchDb, {
        userId: "user-abc",
        operationName: "callTradeBot",
      })
    ).rejects.toThrow(TooManyRequestsError);

    // Admins are exempt from per-user fair-use AI cap
    const adminCall = await assertAiBudgetAvailable(launchDb, {
      userId: "user-abc",
      isAdmin: true,
      operationName: "callTradeBot",
    });
    expect(adminCall.userDailyLimit).toBe(0);

    // Live mode bypasses the free launch daily cap
    const liveDb = createMockDb({
      "platform_config/global": {
        monetizationMode: "live",
        paywallEnabled: true,
        aiBudgetEnabled: false,
      },
    });
    invalidateAiBudgetCache();
    const liveCall = await assertAiBudgetAvailable(liveDb, {
      userId: "user-abc",
      operationName: "callTradeBot",
      bypassCache: true,
    });
    expect(liveCall.userDailyLimit).toBe(0);
  });

  it("6. Suppresses free non-emergency SMS under Launch Cost Shield while delivering paid Emergency Boost SMS", async () => {
    const updates: Record<string, Record<string, any>> = {};
    const sentMessages: any[] = [];

    const smsDocs = [
      {
        id: "sms_free_1",
        data: () => ({
          to: "+447700900001",
          body: "Standard quote reminder",
          status: "pending",
          isPaidBoost: false,
          isEmergency: false,
        }),
        ref: {
          update: async (payload: Record<string, any>) => {
            updates["sms_free_1"] = payload;
          },
        },
      },
      {
        id: "sms_emergency_1",
        data: () => ({
          to: "+447700900002",
          body: "URGENT: Burst pipe emergency boost nearby!",
          status: "pending",
          isPaidBoost: true,
          isEmergency: true,
          category: "emergency_boost",
        }),
        ref: {
          update: async (payload: Record<string, any>) => {
            updates["sms_emergency_1"] = payload;
          },
        },
      },
    ];

    const mockDb = {
      collection: (name: string) => {
        if (name === "sms_queue") {
          return {
            where: () => ({
              limit: () => ({
                get: async () => ({ docs: smsDocs }),
              }),
            }),
          };
        }
        return {
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({
                monetizationMode: "launch_growth",
                paywallEnabled: false,
                launchGrowthConfig: { suppressFreeSmsAlerts: true },
              }),
            }),
          }),
        };
      },
    };

    const summary = await processSmsQueueCommand({
      db: mockDb,
      env: {
        TWILIO_ACCOUNT_SID: "AC_real_sid_1234567890",
        TWILIO_AUTH_TOKEN: "real_auth_token_abcdef",
        TWILIO_PHONE_NUMBER: "+441234567890",
      },
      twilioFactory: () => ({
        messages: {
          create: async (payload) => {
            sentMessages.push(payload);
            return { sid: "SM_12345", status: "queued" };
          },
        },
      }),
    });

    expect(summary.executedCount).toBe(1);
    expect(summary.skippedCount).toBe(1);
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0].to).toBe("+447700900002");
    expect(updates["sms_free_1"]?.status).toBe("skipped_launch_cost_shield");
    expect(updates["sms_emergency_1"]?.status).toBe("sent");
  });

  it("7. Computes promo countdown and automatic 14-day advance notice window accurately", () => {
    const nowMs = Date.parse("2026-12-25T12:00:00Z");

    const farFuture = getPromoCountdownInfo("2027-02-01", nowMs);
    expect(farFuture).not.toBeNull();
    expect(farFuture!.isExpired).toBe(false);
    expect(farFuture!.isEndingSoon).toBe(false);
    expect(farFuture!.daysRemaining).toBeGreaterThan(14);

    const within14Days = getPromoCountdownInfo("2027-01-05", nowMs);
    expect(within14Days).not.toBeNull();
    expect(within14Days!.isExpired).toBe(false);
    expect(within14Days!.isEndingSoon).toBe(true);
    expect(within14Days!.daysRemaining).toBeLessThanOrEqual(14);

    const expired = getPromoCountdownInfo("2026-12-20", nowMs);
    expect(expired).not.toBeNull();
    expect(expired!.isExpired).toBe(true);
    expect(expired!.isEndingSoon).toBe(false);
    expect(expired!.daysRemaining).toBe(0);

    expect(getPromoCountdownInfo(null, nowMs)).toBeNull();
    expect(getPromoCountdownInfo("invalid-date", nowMs)).toBeNull();
  });

  it("8. Verifies AnyTraderAdmin.tsx wires 3-Mode controls, fixed navigation shortcut, and Super Admin protection", () => {
    const adminSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/AnyTraderAdmin.tsx"),
      "utf8"
    );
    expect(adminSource).toContain('id="monetization-control"');
    expect(adminSource).toContain("launch_growth");
    expect(adminSource).toContain("full_beta");
    expect(adminSource).toContain("canSuperAdmin");
    expect(adminSource).not.toContain('tab: "platform_config"');
  });
});
