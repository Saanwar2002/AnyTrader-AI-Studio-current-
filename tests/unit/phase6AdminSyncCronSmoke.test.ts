import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  assertAiBudgetAvailable,
  recordAiSpendIncrement,
  invalidateAiBudgetCache,
  resolveEstimatedAiCallCostGbp,
} from "../../src/server/aiBudgetGuard";
import {
  verifyTraderAccountWithProjection,
  saveTraderDocumentAiAnalysis,
} from "../../src/server/accountLifecycle";
import { resolveClientAdminCapabilities } from "../../src/lib/adminCapabilities";
import {
  isMaintenanceModeActive,
  invalidateMaintenanceCache,
} from "../../src/server/maintenanceGate";
import { isBannerAdsGloballyEnabled } from "../../src/server/adEngine";
import {
  invalidateDynamicConfigCache,
  resolveAuthoritativeLineItem,
  resolveAnyTraderCommission,
} from "../../src/server/pricingCatalog";
import { buildCronDispatchResponse } from "../../src/server/cronWorkers";

/**
 * Lightweight in-memory Firestore harness supporting get/set/update/delete/add/runTransaction
 * for deterministic server-module testing without network dependencies.
 */
function createInMemoryFirestore(initial: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Map<string, Record<string, any>>>();
  let autoIdCounter = 1;

  for (const [col, docs] of Object.entries(initial)) {
    const colMap = new Map<string, Record<string, any>>();
    for (const [id, data] of Object.entries(docs)) {
      colMap.set(id, JSON.parse(JSON.stringify(data)));
    }
    store.set(col, colMap);
  }

  const getCol = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  };

  const makeSnap = (id: string, data: Record<string, any> | undefined) => ({
    id,
    exists: data !== undefined,
    data: () => (data !== undefined ? JSON.parse(JSON.stringify(data)) : undefined),
  });

  const makeDocRef = (colName: string, docId: string) => ({
    id: docId,
    path: `${colName}/${docId}`,
    _colName: colName,
    async get() {
      return makeSnap(docId, getCol(colName).get(docId));
    },
    async set(data: Record<string, any>, opts?: { merge?: boolean }) {
      const col = getCol(colName);
      if (opts?.merge && col.has(docId)) {
        col.set(docId, { ...col.get(docId)!, ...JSON.parse(JSON.stringify(data)) });
      } else {
        col.set(docId, JSON.parse(JSON.stringify(data)));
      }
    },
    async update(data: Record<string, any>) {
      const col = getCol(colName);
      const existing = col.get(docId);
      if (!existing) throw new Error(`Document ${colName}/${docId} does not exist`);
      col.set(docId, { ...existing, ...JSON.parse(JSON.stringify(data)) });
    },
    async delete() {
      getCol(colName).delete(docId);
    },
  });

  const db: any = {
    __isInMemoryTestDb: true,
    _store: store,
    collection(colName: string) {
      return {
        doc(docId?: string) {
          const id = docId || `auto_${autoIdCounter++}`;
          return makeDocRef(colName, id);
        },
        async add(data: Record<string, any>) {
          const id = `auto_${autoIdCounter++}`;
          getCol(colName).set(id, JSON.parse(JSON.stringify(data)));
          return makeDocRef(colName, id);
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      let wroteAny = false;
      const tx = {
        async get(ref: any) {
          if (wroteAny) {
            throw new Error("Firestore transactions require all reads to be executed before all writes.");
          }
          return ref.get();
        },
        set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
          wroteAny = true;
          const col = getCol(ref._colName);
          if (opts?.merge && col.has(ref.id)) {
            col.set(ref.id, { ...col.get(ref.id)!, ...JSON.parse(JSON.stringify(data)) });
          } else {
            col.set(ref.id, JSON.parse(JSON.stringify(data)));
          }
        },
        update(ref: any, data: Record<string, any>) {
          wroteAny = true;
          const col = getCol(ref._colName);
          const existing = col.get(ref.id);
          if (!existing) throw new Error(`Document ${ref.path} does not exist`);
          col.set(ref.id, { ...existing, ...JSON.parse(JSON.stringify(data)) });
        },
        delete(ref: any) {
          wroteAny = true;
          getCol(ref._colName).delete(ref.id);
        },
      };
      return fn(tx);
    },
  };

  return db;
}

const rootDir = process.cwd();
const readSource = (relPath: string) => fs.readFileSync(path.join(rootDir, relPath), "utf8");

describe("Phase 6 — Platform Admin Control Center, AI Budget Guard, RBAC & Cron Parity", () => {
  beforeEach(() => {
    invalidateAiBudgetCache();
    invalidateMaintenanceCache();
  });

  // ---------------------------------------------------------------------------
  // P6-01: Server-Side AI Spend Metering & Monthly Budget-Cap Guard
  // ---------------------------------------------------------------------------
  describe("P6-01: Server AI Spend Metering & Monthly Budget-Cap Guard", () => {
    it("allows AI calls when aiBudgetEnabled is false or spend is below limit", async () => {
      const db = createInMemoryFirestore({
        platform_config: {
          global: { aiBudgetEnabled: false, aiBudgetLimit: 10, aiCurrentSpend: 50 },
        },
      });
      const disabledResult = await assertAiBudgetAvailable(db, { operationName: "callTradeBot" });
      expect(disabledResult.enabled).toBe(false);

      invalidateAiBudgetCache();
      await db.collection("platform_config").doc("global").set({
        aiBudgetEnabled: true,
        aiBudgetLimit: 25,
        aiCurrentSpend: 12.5,
      });
      const underCapResult = await assertAiBudgetAvailable(db, { operationName: "callTradeBot" });
      expect(underCapResult.enabled).toBe(true);
      expect(underCapResult.currentSpendGbp).toBe(12.5);
    });

    it("throws ServiceUnavailableError (HTTP 503, AI_BUDGET_EXCEEDED) when cap is reached", async () => {
      const db = createInMemoryFirestore({
        platform_config: {
          global: { aiBudgetEnabled: true, aiBudgetLimit: 50, aiCurrentSpend: 50 },
        },
      });

      await expect(
        assertAiBudgetAvailable(db, { operationName: "scanReceipt" })
      ).rejects.toMatchObject({
        statusCode: 503,
        details: expect.objectContaining({
          code: "AI_BUDGET_EXCEEDED",
          aiBudgetLimit: 50,
          aiCurrentSpend: 50,
        }),
      });
    });

    it("meters AI spend increments, trips cap immediately in-process, and reloads after cache invalidation", async () => {
      const db = createInMemoryFirestore({
        platform_config: {
          global: { aiBudgetEnabled: true, aiBudgetLimit: 0.01, aiCurrentSpend: 0.005, aiCallCount: 1 },
        },
      });

      expect(resolveEstimatedAiCallCostGbp("scanReceipt")).toBe(0.008);
      expect(resolveEstimatedAiCallCostGbp("callTradeBot")).toBe(0.005);
      expect(resolveEstimatedAiCallCostGbp("suggestTags")).toBe(0.002);

      // Under cap initially
      await assertAiBudgetAvailable(db, { operationName: "scanReceipt" });

      // Record £0.008 spend -> reaches £0.013 >= £0.01 cap
      const inc = await recordAiSpendIncrement(db, "scanReceipt");
      expect(inc.recorded).toBe(true);
      expect(inc.deltaGbp).toBe(0.008);

      const globalDoc = (await db.collection("platform_config").doc("global").get()).data();
      expect(globalDoc.aiCurrentSpend).toBeCloseTo(0.013, 6);
      expect(globalDoc.aiCallCount).toBe(2);

      // Immediately blocked on next call (even without bypassing cache)
      await expect(
        assertAiBudgetAvailable(db, { operationName: "callTradeBot" })
      ).rejects.toMatchObject({ statusCode: 503 });

      // Admin increases budget limit & publishes config -> cache invalidated -> calls resume
      await db.collection("platform_config").doc("global").set(
        { aiBudgetLimit: 100 },
        { merge: true }
      );
      invalidateAiBudgetCache();
      const resumed = await assertAiBudgetAvailable(db, { operationName: "callTradeBot" });
      expect(resumed.limitGbp).toBe(100);
    });

    it("verifies server.ts wires AI budget guard + spend metering into all AI endpoints and cache invalidation on publish", () => {
      const serverSrc = readSource("server.ts");
      expect(serverSrc).toContain('from "./src/server/aiBudgetGuard.ts"');

      const geminiCallIdx = serverSrc.indexOf('app.post("/api/gemini/call"');
      const geminiStreamIdx = serverSrc.indexOf('app.post("/api/gemini/stream"');
      const scanReceiptIdx = serverSrc.lastIndexOf('"/api/bookkeeping/ai/scan-receipt"');
      const publishIdx = serverSrc.indexOf('app.post("/api/admin/pricing-config/publish"');

      expect(geminiCallIdx).toBeGreaterThan(-1);
      expect(geminiStreamIdx).toBeGreaterThan(-1);
      expect(scanReceiptIdx).toBeGreaterThan(-1);
      expect(publishIdx).toBeGreaterThan(-1);

      const geminiCallSlice = serverSrc.slice(geminiCallIdx, geminiCallIdx + 3500);
      expect(geminiCallSlice).toContain("assertAiBudgetAvailable");
      expect(geminiCallSlice).toContain("recordAiSpendIncrement");

      const geminiStreamSlice = serverSrc.slice(geminiStreamIdx, geminiStreamIdx + 3500);
      expect(geminiStreamSlice).toContain("assertAiBudgetAvailable");
      expect(geminiStreamSlice).toContain("recordAiSpendIncrement");

      const scanReceiptSlice = serverSrc.slice(scanReceiptIdx, scanReceiptIdx + 3500);
      expect(scanReceiptSlice).toContain("assertAiBudgetAvailable");
      expect(scanReceiptSlice).toContain("recordAiSpendIncrement");

      const publishSlice = serverSrc.slice(publishIdx, publishIdx + 5000);
      expect(publishSlice).toContain("invalidateAiBudgetCache()");
    });
  });

  // ---------------------------------------------------------------------------
  // P6-02: Server-Authoritative Admin Mutations & Client RBAC Capability Guards
  // ---------------------------------------------------------------------------
  describe("P6-02: Server Admin Mutations & RBAC UI Capability Alignment", () => {
    it("atomically grants referral boost to BOTH users and public_profiles on trader verification (idempotent)", async () => {
      const db = createInMemoryFirestore({
        platform_config: {
          global: { referralBoostDays: 14 },
        },
        users: {
          referrer_1: {
            name: "Alice Plumber",
            role: "tradesperson",
            isVerified: true,
          },
          trader_new: {
            name: "Bob Spark",
            role: "tradesperson",
            referredBy: "referrer_1",
            referralRewardProcessed: false,
            verificationStatus: "pending",
          },
        },
        public_profiles: {
          referrer_1: {
            uid: "referrer_1",
            name: "Alice Plumber",
            role: "tradesperson",
            isVerified: true,
          },
        },
      });

      const res = await verifyTraderAccountWithProjection({
        db,
        adminUid: "admin_1",
        adminEmail: "ops@anytrader.co.uk",
        targetUid: "trader_new",
        verificationStatus: "verified",
      });

      expect(res.success).toBe(true);
      expect(res.referralRewardGranted).toBe(true);
      expect(res.referrerUid).toBe("referrer_1");
      expect(res.referralBoostDays).toBe(14);
      expect(typeof res.referralBoostUntil).toBe("string");

      // Both private user doc and public_profiles projection receive referralBoostUntil
      const refUser = (await db.collection("users").doc("referrer_1").get()).data();
      const refPub = (await db.collection("public_profiles").doc("referrer_1").get()).data();
      expect(refUser.referralBoostUntil).toBe(res.referralBoostUntil);
      expect(refPub.referralBoostUntil).toBe(res.referralBoostUntil);

      const newTrader = (await db.collection("users").doc("trader_new").get()).data();
      expect(newTrader.referralRewardProcessed).toBe(true);

      // Notification & audit logs created
      const notifs = Array.from(db._store.get("notifications")?.values() || []);
      expect(notifs.some((n: any) => n.userId === "referrer_1" && n.title === "Referral Reward Granted!")).toBe(true);

      const auditLogs = Array.from(db._store.get("admin_audit_logs")?.values() || []);
      expect(auditLogs.some((l: any) => l.action === "grant_referral_boost" && l.targetId === "referrer_1")).toBe(true);

      // Re-verifying does NOT double-grant referral reward
      const repeatRes = await verifyTraderAccountWithProjection({
        db,
        adminUid: "admin_1",
        targetUid: "trader_new",
        verificationStatus: "vetted",
      });
      expect(repeatRes.referralRewardGranted).toBe(false);
    });

    it("saves sanitized AI KYC document analysis transactionally with audit log and rejects unknown docType", async () => {
      const db = createInMemoryFirestore({
        users: {
          trader_kyc: {
            name: "Sam Gas",
            role: "tradesperson",
            verificationDocs: [
              { type: "gas_safe", url: "https://example.com/cert.pdf", status: "pending" },
            ],
          },
        },
      });

      const saved = await saveTraderDocumentAiAnalysis({
        db,
        adminUid: "admin_fin_1",
        adminEmail: "kyc@anytrader.co.uk",
        targetUid: "trader_kyc",
        docType: "gas_safe",
        analysisResult: {
          isValid: true,
          confidence: 96,
          nameMatch: true,
          summary: "Valid Gas Safe ID matching applicant.",
          maliciousField: "should_be_stripped",
        },
      });

      expect(saved.success).toBe(true);
      expect(saved.verificationDocs[0].aiVerification.isValid).toBe(true);
      expect(saved.verificationDocs[0].aiVerification.confidence).toBe(96);
      expect(saved.verificationDocs[0].aiVerification.analyzedByAdminUid).toBe("admin_fin_1");
      expect((saved.verificationDocs[0].aiVerification as any).maliciousField).toBeUndefined();

      const auditLogs = Array.from(db._store.get("admin_audit_logs")?.values() || []);
      expect(auditLogs.some((l: any) => l.action === "ai_verify_doc" && l.targetId === "trader_kyc")).toBe(true);

      await expect(
        saveTraderDocumentAiAnalysis({
          db,
          adminUid: "admin_fin_1",
          targetUid: "trader_kyc",
          docType: "nonexistent_doc",
          analysisResult: { isValid: false },
        })
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it("resolves client admin capability tiers accurately across support_readonly, financial_operator, and super_admin", () => {
      const readOnly = resolveClientAdminCapabilities(
        { admin: true, adminTier: "support_readonly" },
        { role: "admin" },
        null
      );
      expect(readOnly).toMatchObject({
        tier: "support_readonly",
        isReadOnly: true,
        canMutate: false,
        canSuperAdmin: false,
      });

      const finOp = resolveClientAdminCapabilities(
        { admin: true },
        { role: "admin" },
        { permissions: ["manage_disputes", "manage_users"] }
      );
      expect(finOp).toMatchObject({
        tier: "financial_operator",
        isReadOnly: false,
        canMutate: true,
        canSuperAdmin: false,
      });

      const superAdm = resolveClientAdminCapabilities(
        { admin: true, isSuperAdmin: true },
        { role: "admin" },
        null
      );
      expect(superAdm).toMatchObject({
        tier: "super_admin",
        isReadOnly: false,
        canMutate: true,
        canSuperAdmin: true,
      });
    });

    it("confirms AnyTraderAdmin removed direct client referral/KYC writes and all 4 admin consoles wire useAdminCapabilities", () => {
      const anyTraderAdmin = readSource("src/components/AnyTraderAdmin.tsx");
      expect(anyTraderAdmin).toContain("useAdminCapabilities");
      expect(anyTraderAdmin).toContain("/documents/ai-analysis");
      expect(anyTraderAdmin).not.toContain("referralBoostUntil: boostUntil.toISOString()");
      expect(anyTraderAdmin).not.toContain("updateDoc(userRef, { verificationDocs: updatedDocs })");

      expect(readSource("src/components/AdminTierManager.tsx")).toContain("useAdminCapabilities");
      expect(readSource("src/components/AdminAdvertsTab.tsx")).toContain("useAdminCapabilities");
      expect(readSource("src/components/MasterAdminLayout.tsx")).toContain("useAdminCapabilities");
    });
  });

  // ---------------------------------------------------------------------------
  // P6-03: Live Admin Config ↔ App / Server Enforcement Sync Matrix
  // ---------------------------------------------------------------------------
  describe("P6-03: Live Admin Config <-> Live App & Server Enforcement Sync", () => {
    it("propagates maintenanceMode live toggle via isMaintenanceModeActive", async () => {
      const db = createInMemoryFirestore({
        platform_config: { global: { maintenanceMode: false } },
      });

      expect(await isMaintenanceModeActive({ db, env: {} })).toBe(false);

      await db.collection("platform_config").doc("global").set({ maintenanceMode: true }, { merge: true });
      invalidateMaintenanceCache();

      expect(await isMaintenanceModeActive({ db, env: {} })).toBe(true);
    });

    it("propagates live platform_config/global_tiers & paidAddons updates into pricing & commission calculations", async () => {
      const db = createInMemoryFirestore({
        jobs: {
          job_boost_1: {
            homeownerId: "user_homeowner_1",
            title: "Burst Pipe Emergency",
            status: "open",
          },
        },
        platform_config: {
          global: {
            paywallEnabled: true,
            commissionCapGbp: 180,
            paidAddons: {
              emergencyBoost: { enabled: true, price: 7.5 },
            },
          },
          global_tiers: {
            commissionCapGbp: 180,
            providerModels: {
              one_off_trades: {
                commissionCapGbp: 180,
                tiers: {
                  payg: { price: 0, commission: 0.06, maxQuotes: 5 },
                  pro: { price: 24.99, commission: 0.04, maxQuotes: 40 },
                },
              },
            },
          },
        },
      });

      invalidateDynamicConfigCache(db);

      const boostItem = await resolveAuthoritativeLineItem(
        { priceId: "price_emergency_boost", metadata: { jobId: "job_boost_1" } },
        "user_homeowner_1",
        db
      );
      expect(boostItem.authoritativeAmountPence).toBe(750);

      const proSub = await resolveAuthoritativeLineItem({ priceId: "price_pro" }, "user_trader_1", db);
      expect(proSub.authoritativeAmountPence).toBe(2499);

      // £10,000 job on payg (6% = £600) must be capped at dynamic £180 (18000p)
      const comm = await resolveAnyTraderCommission({
        firestoreDb: db,
        amountPence: 1_000_000,
        traderTier: "payg",
      });
      expect(comm.commissionRate).toBeCloseTo(0.06, 5);
      expect(comm.commissionCapGbp).toBe(180);
      expect(comm.platformFeePence).toBe(18_000);
      expect(comm.capApplied).toBe(true);
    });

    it("propagates platform_config/advertising.isBannerAdsEnabled into isBannerAdsGloballyEnabled", async () => {
      const db = createInMemoryFirestore({
        platform_config: {
          advertising: { isBannerAdsEnabled: false },
        },
      });
      expect(await isBannerAdsGloballyEnabled(db)).toBe(false);

      await db.collection("platform_config").doc("advertising").set({ isBannerAdsEnabled: true });
      expect(await isBannerAdsGloballyEnabled(db)).toBe(true);
    });

    it("verifies live admin server routes exist for Dispute Resolution, Review Moderation, GDPR, and Category Sync", () => {
      const serverSrc = readSource("server.ts");
      expect(serverSrc).toContain('"/api/admin/disputes/:jobId/resolve"');
      expect(serverSrc).toContain('"/api/admin/reviews/:reviewId/moderate"');
      expect(serverSrc).toContain('"/api/account/gdpr/export"');
      expect(serverSrc).toContain('"/api/account/gdpr/delete-account"');
      expect(serverSrc).toContain('"/api/admin/traders/:uid/documents/ai-analysis"');
      expect(serverSrc).toContain("startCategoryRegistrySyncWorker");
    });
  });

  // ---------------------------------------------------------------------------
  // P6-04: Cron Reliability & Cloud Scheduler Parity
  // ---------------------------------------------------------------------------
  describe("P6-04: Cron Scheduler Lease & Cloud Scheduler Parity", () => {
    it("formats Cron dispatch HTTP responses accurately for acquired vs skipped leases", () => {
      const acquiredRes = buildCronDispatchResponse("lead_wave_expansion", {
        acquired: true,
        fencedOut: false,
        result: { expanded: 3, pushesDispatched: 5 },
      });
      expect(acquiredRes.httpStatus).toBe(200);
      expect(acquiredRes.body).toMatchObject({
        success: true,
        executed: true,
        job: "lead_wave_expansion",
      });

      const skippedRes = buildCronDispatchResponse("lead_wave_expansion", {
        acquired: false,
        fencedOut: true,
        reason: "lease_held_by_peer",
      });
      expect(skippedRes.httpStatus).toBe(200);
      expect(skippedRes.body).toMatchObject({
        success: false,
        executed: false,
        job: "lead_wave_expansion",
        status: "skipped",
        reason: "lease_held_by_peer",
      });
    });

    it("confirms in-process cron scheduler and HTTP Cloud Scheduler endpoints have full parity including lead_wave_expansion & site_visit_overdue_reminders", () => {
      const serverSrc = readSource("server.ts");

      // Respects DISABLE_IN_PROCESS_CRON=true
      expect(serverSrc).toContain('process.env.DISABLE_IN_PROCESS_CRON === "true"');

      // In-process scheduler includes site_visit_overdue_reminders
      const schedStart = serverSrc.indexOf("const startBackgroundSchedulers = () => {");
      const schedEnd = serverSrc.indexOf("async function startServer()");
      expect(schedStart).toBeGreaterThan(-1);
      expect(schedEnd).toBeGreaterThan(schedStart);
      const schedBlock = serverSrc.slice(schedStart, schedEnd);
      expect(schedBlock).toContain('"site_visit_overdue_reminders"');
      expect(schedBlock).toContain('"lead_wave_expansion"');
      expect(schedBlock).toContain("dispatchDeferredExclusiveWindowPushes");
      expect(schedBlock).toContain("expandLowQuoteJobsWave2");

      // Cloud Scheduler POST /api/cron/lead-wave-expansion ALSO runs dispatchDeferredExclusiveWindowPushes
      const cronRouteStart = serverSrc.indexOf('app.post("/api/cron/:jobName"');
      expect(cronRouteStart).toBeGreaterThan(-1);
      const cronRouteBlock = serverSrc.slice(cronRouteStart, cronRouteStart + 5500);
      expect(cronRouteBlock).toContain('"lead-wave-expansion"');
      expect(cronRouteBlock).toContain("dispatchDeferredExclusiveWindowPushes");
      expect(cronRouteBlock).toContain("expandLowQuoteJobsWave2");
      expect(cronRouteBlock).toContain('"site-visit-overdue-reminders"');
      expect(cronRouteBlock).toContain("buildCronDispatchResponse");

      // GET /api/cron/status exposes registeredJobs
      const statusRouteStart = serverSrc.indexOf('app.get("/api/cron/status"');
      expect(statusRouteStart).toBeGreaterThan(-1);
      const statusRouteBlock = serverSrc.slice(statusRouteStart, statusRouteStart + 1800);
      expect(statusRouteBlock).toContain("registeredJobs");
      expect(statusRouteBlock).toContain("site-visit-overdue-reminders");
    });
  });
});
