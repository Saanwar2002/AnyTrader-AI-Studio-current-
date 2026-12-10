import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  computeBehavioralAndFairnessScore,
  resolveFairnessEngineConfig,
} from "../../src/lib/unifiedJobMatching";
import { resolveInstantMatchDispatchLimits } from "../../src/server/instantMatchEligibility";
import { evaluateSerialComplainerAdjustment } from "../../src/server/reviewAuthorization";

const ROOT = path.resolve(__dirname, "../..");
const readSource = (relPath: string) => fs.readFileSync(path.join(ROOT, relPath), "utf8");

describe("Full-Platform End-to-End Walkthrough Sweep (AnyTrader + AnyRoller + Admin)", () => {
  describe("1. Cross-App Deep Links & Hash/Query Navigation", () => {
    it("resolves /profile#trader-video-verification and /profile?tab=documents cleanly", () => {
      const profileSrc = readSource("src/components/Profile.tsx");
      const trustCardSrc = readSource("src/components/profile/TrustVerificationCard.tsx");

      expect(trustCardSrc).toContain('id="trader-video-verification"');
      expect(profileSrc).toContain('params.get("tab")');
      expect(profileSrc).toContain('tabParam === "documents"');
      expect(profileSrc).toContain("trader-video-verification");
      expect(profileSrc).toContain("setIsVerificationExpanded(true)");
    });

    it("resolves /billing#site-visit-pro anchor and hash scroll effect in BillingManager", () => {
      const billingSrc = readSource("src/components/BillingManager.tsx");

      expect(billingSrc).toContain('id="site-visit-pro"');
      expect(billingSrc).toContain("location.hash.substring(1)");
      expect(billingSrc).toContain("scrollIntoView");
    });

    it("suppresses AnyTrader GlobalInstantMatchOverlay on ALL AnyRoller passenger & driver routes", () => {
      const overlaySrc = readSource("src/components/GlobalInstantMatchOverlay.tsx");

      expect(overlaySrc).toContain('location.pathname.startsWith("/rides")');
      expect(overlaySrc).toContain('location.pathname.startsWith("/driver")');
      expect(overlaySrc).toContain('location.pathname.startsWith("/book-ride")');
      expect(overlaySrc).toContain('location.pathname.startsWith("/my-rides")');
      expect(overlaySrc).toContain('location.pathname.startsWith("/saved-journeys")');
      expect(overlaySrc).toContain("limit(10)");
    });
  });

  describe("2. End-User Dashboards (Customer, Business, Consultancy, Driver)", () => {
    it("wires BusinessDashboard Contact Manager modal, accurate spend sum, active subscription check, and bounded jobs listener", () => {
      const bizSrc = readSource("src/components/BusinessDashboard.tsx");

      expect(bizSrc).toContain("setShowContactManagerModal(true)");
      expect(bizSrc).toContain('source: "business_priority_manager"');
      expect(bizSrc).toContain("support_tickets");
      expect(bizSrc).toContain("j.agreedAmount");
      expect(bizSrc).toContain("j.acceptedQuote?.amount");
      expect(bizSrc).toContain("gothamSubscription");
      expect(bizSrc).toContain("landlordProStatus");
      expect(bizSrc).toContain('subStatus === "trialing"');
      expect(bizSrc).toContain("limit(100)");
    });

    it("bounds Customer Dashboard, JobTimeline, and MyJobs listeners and excludes withdrawn/rejected quotes", () => {
      const dashSrc = readSource("src/components/Dashboard.tsx");
      const timelineSrc = readSource("src/components/JobTimeline.tsx");
      const myJobsSrc = readSource("src/components/MyJobs.tsx");

      expect(dashSrc).toContain("limit(100)");
      expect(dashSrc).toContain("limit(50)");
      expect(dashSrc).toContain('!["withdrawn", "rejected", "cancelled"].includes(st)');
      expect(timelineSrc).toContain("limit(50)");
      expect(myJobsSrc).toContain("limit(50)");
    });

    it("wires ConsultancyPortfolio Edit action with updateDoc and removes simulated sample image copy", () => {
      const portfolioSrc = readSource("src/components/ConsultancyPortfolio.tsx");

      expect(portfolioSrc).toContain("openEditModal(item)");
      expect(portfolioSrc).toContain("updateDoc(doc(db, \"portfolioItems\", editingItemId)");
      expect(portfolioSrc).toContain("limit(100)");
      expect(portfolioSrc.toLowerCase()).not.toContain("simulated sample image");
    });

    it("wires DriverTerminal road hazard modal help button while preserving locked HUD styling", () => {
      const driverSrc = readSource("src/components/driver/DriverTerminal.tsx");

      expect(driverSrc).toContain('aria-label="Road issue reporting help"');
      // Locked HUD invariant: transparent background + dark blue #2563EB + faint white drop shadow
      expect(driverSrc).toContain("#2563EB");
      expect(driverSrc).toContain("drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]");
    });
  });

  describe("3. Admin Controls & Sub-Tab RBAC Enforcement", () => {
    it("wires Security Risk Alert View Details and RBAC-gates Suspend User in AnyTraderAdmin", () => {
      const adminSrc = readSource("src/components/AnyTraderAdmin.tsx");

      expect(adminSrc).toContain("disabled={!canMutateAdmin}");
      expect(adminSrc).toContain("Opened user record for");
      expect(adminSrc).toContain("navigate(`/job/${alert.targetId}`)");
    });

    it("enforces useAdminCapabilities RBAC across all mutating Admin sub-tabs and modals", () => {
      const files = [
        "src/components/EcosystemAdmin.tsx",
        "src/components/AffiliatesManager.tsx",
        "src/components/admin/AdminReviewsModerationTab.tsx",
        "src/components/admin/AdminSystemToolsTab.tsx",
        "src/components/AdminAlertThresholdsModal.tsx",
        "src/components/AdminFlashDealsAndAiAnalyticsTab.tsx",
      ];

      for (const rel of files) {
        const src = readSource(rel);
        expect(src, `${rel} must use useAdminCapabilities`).toContain("useAdminCapabilities");
        expect(src, `${rel} must check canMutate`).toContain("canMutate");
      }

      expect(readSource("src/components/AffiliatesManager.tsx")).toContain("limit(200)");
    });
  });

  describe("4. Real-Time Admin ↔ Server Config Synchronization", () => {
    it("resolves Instant Match dispatch limits (imMaxAttempts, imAttemptIntervalSeconds) with safe clamps", () => {
      expect(resolveInstantMatchDispatchLimits(null)).toEqual({
        maxAttempts: 10,
        attemptIntervalSeconds: 60,
      });
      expect(
        resolveInstantMatchDispatchLimits({ imMaxAttempts: 18, imAttemptIntervalSeconds: 45 })
      ).toEqual({
        maxAttempts: 18,
        attemptIntervalSeconds: 45,
      });
      expect(
        resolveInstantMatchDispatchLimits({ imMaxAttempts: 999, imAttemptIntervalSeconds: 999 })
      ).toEqual({
        maxAttempts: 50,
        attemptIntervalSeconds: 300,
      });
      expect(
        resolveInstantMatchDispatchLimits({ imMaxAttempts: 0, imAttemptIntervalSeconds: 5 })
      ).toEqual({
        maxAttempts: 10,
        attemptIntervalSeconds: 60,
      });

      const serverSrc = readSource("server.ts");
      expect(serverSrc).toContain("resolveInstantMatchDispatchLimits");
      expect(serverSrc).toContain("maxAttempts: imLimits.maxAttempts");
      expect(serverSrc).toContain("attemptIntervalSeconds: imLimits.attemptIntervalSeconds");
    });

    it("honors Admin Fairness Engine job distribution & newcomer boost days live in matching", () => {
      const nowMs = Date.parse("2026-12-10T12:00:00.000Z");
      const tenDaysAgoIso = new Date(nowMs - 10 * 24 * 60 * 60 * 1000).toISOString();
      const fortyDaysAgoIso = new Date(nowMs - 40 * 24 * 60 * 60 * 1000).toISOString();

      const busyTrader = {
        isVerified: true,
        verificationStatus: "verified",
        completedJobs: 10,
        recentLeadsReceived24h: 10,
      };
      const withFairnessOn = computeBehavioralAndFairnessScore(busyTrader, {
        fairness_jobDistribution: true,
        nowMs,
      });
      const withFairnessOff = computeBehavioralAndFairnessScore(busyTrader, {
        fairness_jobDistribution: false,
        nowMs,
      });
      expect(withFairnessOn.bonusPoints).toBeLessThan(withFairnessOff.bonusPoints);

      const recentNewcomer = {
        isVerified: true,
        verificationStatus: "verified",
        completedJobs: 1,
        createdAt: tenDaysAgoIso,
      };
      const olderNewcomer = {
        isVerified: true,
        verificationStatus: "verified",
        completedJobs: 1,
        createdAt: fortyDaysAgoIso,
      };

      expect(
        computeBehavioralAndFairnessScore(recentNewcomer, {
          fairness_newcomerBoostDays: 30,
          nowMs,
        }).highlights
      ).toContain("Verified Newcomer Boost");

      expect(
        computeBehavioralAndFairnessScore(olderNewcomer, {
          fairness_newcomerBoostDays: 30,
          nowMs,
        }).highlights
      ).not.toContain("Verified Newcomer Boost");

      expect(
        computeBehavioralAndFairnessScore(recentNewcomer, {
          fairness_newcomerBoostDays: 0,
          nowMs,
        }).highlights
      ).not.toContain("Verified Newcomer Boost");

      expect(resolveFairnessEngineConfig({ fairness_newcomerBoostDays: 14 }).newcomerBoostDays).toBe(14);
      expect(readSource("src/server/leadDistribution.ts")).toContain("fairness_jobDistribution");
      expect(readSource("src/server/leadDistribution.ts")).toContain("fairness_newcomerBoostDays");
    });

    it("enforces Admin Serial Complainer Protection & threshold live in /api/reviews/submit", () => {
      // Reviewer with 3 prior low reviews averaging 1.67 <= 2.5 threshold
      const flagged = evaluateSerialComplainerAdjustment([1, 2, 2], 2, {
        fairness_serialComplainerProtection: true,
        fairness_complainerThreshold: 2.5,
      });
      expect(flagged.isSerialComplainer).toBe(true);
      expect(flagged.effectiveWeight).toBe(0.5);
      expect(flagged.forceCoolingOff).toBe(true);

      // Same reviewer when Admin disables Serial Complainer Protection
      const disabled = evaluateSerialComplainerAdjustment([1, 2, 2], 2, {
        fairness_serialComplainerProtection: false,
        fairness_complainerThreshold: 2.5,
      });
      expect(disabled.isSerialComplainer).toBe(false);
      expect(disabled.effectiveWeight).toBe(1);
      expect(disabled.forceCoolingOff).toBe(false);

      // Fair reviewer averaging 4.67 stars is unaffected
      const normal = evaluateSerialComplainerAdjustment([5, 5, 4], 2, {
        fairness_serialComplainerProtection: true,
        fairness_complainerThreshold: 2.5,
      });
      expect(normal.isSerialComplainer).toBe(false);
      expect(normal.effectiveWeight).toBe(1);

      // Reviewer averaging 3.0 triggers custom raised Admin threshold of 3.2
      const customThreshold = evaluateSerialComplainerAdjustment([3, 3, 3], 3, {
        fairness_serialComplainerProtection: true,
        fairness_complainerThreshold: 3.2,
      });
      expect(customThreshold.isSerialComplainer).toBe(true);
      expect(customThreshold.effectiveWeight).toBe(0.5);
      expect(customThreshold.forceCoolingOff).toBe(true);

      expect(readSource("server.ts")).toContain("evaluateSerialComplainerAdjustment");
      expect(readSource("server.ts")).toContain("serialComplainerProtectionApplied");
    });
  });
});
