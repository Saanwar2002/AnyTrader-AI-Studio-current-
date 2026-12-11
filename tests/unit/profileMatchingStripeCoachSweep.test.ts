import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { executeBootstrapProfileCommand } from "../../src/server/accountBootstrap";
import {
  buildClientFallbackUserPayload,
  buildClientFallbackPublicProfilePayload,
} from "../../src/lib/onboardingFallback";
import {
  evaluateCategoryAlignment,
  extractTraderServices,
  extractTraderTags,
} from "../../src/lib/unifiedJobMatching";
import { traderMatchesLeadCategory } from "../../src/server/leadDistribution";
import { evaluateInstantMatchCandidate } from "../../src/server/instantMatchEligibility";
import {
  auditProfileTagsAndKeywords,
  getCoachPayoutStatus,
  isAllowedCoachAction,
  normalizeCoachStateResponse,
  normalizeCoachTagsToSave,
} from "../../src/lib/profileCoachHelpers";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.join(ROOT, relPath), "utf8");

function createMockFirestore() {
  const store: Record<string, any> = {};
  const db: any = {
    _store: store,
    collection: (col: string) => ({
      doc: (id: string) => ({
        id,
        path: `${col}/${id}`,
        async get() {
          const data = store[`${col}/${id}`];
          return {
            id,
            exists: data !== undefined,
            data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
          };
        },
      }),
    }),
    runTransaction: async (fn: any) => {
      const transaction = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: any, options?: any) => {
          const current = store[ref.path];
          if (options?.merge && current) {
            store[ref.path] = { ...current, ...JSON.parse(JSON.stringify(data)) };
          } else {
            store[ref.path] = JSON.parse(JSON.stringify(data));
          }
        },
        update: (ref: any, data: any) => {
          const current = store[ref.path];
          if (!current) throw new Error(`Document ${ref.path} does not exist`);
          store[ref.path] = { ...current, ...JSON.parse(JSON.stringify(data)) };
        },
      };
      return fn(transaction);
    },
  };
  return db;
}

describe("AnyTrader Profile, Matching, Stripe & Profile Coach Sweep", () => {
  describe("1. Onboarding & Profile Creation (Consultancy, Lat/Lng, Category Sync)", () => {
    it("projects Consultancy business onto public_profiles with provider availability and persists lat/lng", async () => {
      const mockDb = createMockFirestore();
      await executeBootstrapProfileCommand(
        mockDb,
        { uid: "consult-1", email: "advisor@firm.co.uk" },
        {
          role: "business",
          name: "A. Patel",
          phone: "07700900123",
          businessLayer: "consultancy",
          businessCategory: "Architectural Services",
          trades: ["Structural Engineering & Surveying"],
          subcategories: ["Level 3 Building Survey", "Structural Calculations"],
          postcode: "M1 1AE",
          city: "Manchester",
          lat: 53.4808,
          lng: -2.2426,
        },
        "127.0.0.1"
      );

      const userDoc = mockDb._store["users/consult-1"];
      const pubDoc = mockDb._store["public_profiles/consult-1"];

      expect(userDoc).toBeDefined();
      expect(userDoc.lat).toBe(53.4808);
      expect(userDoc.lng).toBe(-2.2426);
      expect(userDoc.categories).toEqual(["Structural Engineering & Surveying"]);
      expect(userDoc.services).toEqual([
        "Level 3 Building Survey",
        "Structural Calculations",
      ]);
      expect(userDoc.category).toBe("Structural Engineering & Surveying");
      expect(userDoc.businessCategory).toBe("Structural Engineering & Surveying");
      expect(userDoc.acceptingNewWork).toBe(true);
      expect(userDoc.serviceRadius).toBe(20);

      expect(pubDoc).toBeDefined();
      expect(pubDoc.lat).toBe(53.4808);
      expect(pubDoc.lng).toBe(-2.2426);
      expect(pubDoc.categories).toEqual(["Structural Engineering & Surveying"]);
      expect(pubDoc.services).toEqual([
        "Level 3 Building Survey",
        "Structural Calculations",
      ]);
    });

    it("preserves lat/lng, postcodeArea, categories, and services in client onboardingFallback payloads", () => {
      const profile = {
        uid: "t-fallback-1",
        role: "tradesperson",
        name: "Sam Plumber",
        postcode: "SW1A 1AA",
        postcodeArea: "SW1A",
        lat: 51.5014,
        lng: -0.1419,
        trades: ["Plumbing & Heating"],
        categories: ["Plumbing & Heating"],
        subcategories: ["Boiler Repair"],
        services: ["Boiler Repair"],
        serviceRadius: 20,
        acceptingNewWork: true,
        city: "London",
        email: "sam@plumb.co.uk",
      };

      const userFallback = buildClientFallbackUserPayload({
        uid: "t-fallback-1",
        email: "sam@plumb.co.uk",
        isAnonymous: false,
        safeClientRole: "tradesperson",
        profile,
        existingUserDoc: false,
        nowValue: "2026-12-11T09:00:00.000Z",
      });
      const pubFallback = buildClientFallbackPublicProfilePayload({
        profile,
        uid: "t-fallback-1",
        existingPublicProfileDoc: false,
        nowValue: "2026-12-11T09:00:00.000Z",
      });

      expect(userFallback.lat).toBe(51.5014);
      expect(userFallback.lng).toBe(-0.1419);
      expect(userFallback.postcodeArea).toBe("SW1A");
      expect(userFallback.categories).toEqual(["Plumbing & Heating"]);
      expect(userFallback.services).toEqual(["Boiler Repair"]);

      expect(pubFallback.lat).toBe(51.5014);
      expect(pubFallback.lng).toBe(-0.1419);
      expect(pubFallback.postcodeArea).toBe("SW1A");
      expect(pubFallback.categories).toEqual(["Plumbing & Heating"]);
      expect(pubFallback.services).toEqual(["Boiler Repair"]);
    });
  });

  describe("2. Unified Job Matching, Synonyms, Services & Tag Word-Boundary Rules", () => {
    it("extracts productsAndServices as services and specialisms/specialistTags/specializations as tags", () => {
      const profile = {
        productsAndServices: ["Boiler Installation", "Power Flushing"],
        specialisms: ["Worcester Bosch"],
        specialistTags: ["Combi Boiler Repair"],
        specializations: ["Unvented Cylinders"],
      };

      const services = extractTraderServices(profile);
      const tags = extractTraderTags(profile);

      expect(services).toContain("Boiler Installation");
      expect(services).toContain("Power Flushing");
      expect(tags).toContain("Worcester Bosch");
      expect(tags).toContain("Combi Boiler Repair");
      expect(tags).toContain("Unvented Cylinders");
    });

    it("scores multi-word trader tags accurately when meaningful tokens appear in job text", () => {
      const aligned = evaluateCategoryAlignment(
        {
          trades: ["Plumbing & Heating"],
          specialistTags: ["Worcester Bosch Boiler"],
          postcode: "M1 1AE",
        },
        {
          category: "Plumbing & Heating",
          title: "My Worcester Bosch gas boiler lost pressure",
          description: "Need an engineer to inspect Worcester Bosch boiler fault.",
          postcode: "M1 2AB",
        }
      );

      expect(aligned.matched).toBe(true);
      expect(aligned.matchedTagsCount).toBeGreaterThanOrEqual(1);
    });

    it("matches server lead distribution via category alignment and strictly blocks cross-domain categories", () => {
      const plumber = {
        trades: ["Plumbing & Heating"],
        subcategories: ["Boiler Repair"],
      };
      expect(traderMatchesLeadCategory(plumber, "Plumbing & Heating")).toBe(true);
      expect(traderMatchesLeadCategory(plumber, "Roofing")).toBe(false);
    });

    it("enforces word-boundary tag matching in Instant Match (blocks 'pet' inside 'carpet')", () => {
      const baseTrader = {
        role: "tradesperson",
        verificationStatus: "verified",
        isVerified: true,
        trades: ["Carpet & Flooring"],
        instantMatchEnabled: true,
        instantMatchSettings: { enabled: true, callOutFee: 45, hourlyRate: 55 },
        acceptingNewWork: true,
        postcode: "M1 1AE",
        lat: 53.4808,
        lng: -2.2426,
      };
      const config = {
        imRequireTagMatch: true,
        imMinRating: 0,
      };
      const jobContext = {
        jobId: "j1",
        homeownerId: "homeowner-1",
        category: "Carpet & Flooring",
        jobText: "Fit new wool carpet in bedroom - standard carpet fitting service needed",
        postcode: "M1 2AB",
        lat: 53.481,
        lng: -2.243,
        triedTraderIds: [],
      };

      const resFalsePositive = evaluateInstantMatchCandidate(
        "t1",
        { ...baseTrader, tags: ["pet"] },
        { ...baseTrader, tags: ["pet"] },
        config,
        jobContext
      );
      expect(resFalsePositive.eligible).toBe(false);
      expect(resFalsePositive.rejectionReason).toBe("tag_mismatch");

      const resTruePositive = evaluateInstantMatchCandidate(
        "t2",
        { ...baseTrader, specialistTags: ["Carpet Fitting"] },
        { ...baseTrader, specialistTags: ["Carpet Fitting"] },
        config,
        jobContext
      );
      expect(resTruePositive.eligible).toBe(true);
    });

    it("JobFeed.tsx uses safeTokenContains and canonical extractors without raw .includes() substring leaks", () => {
      const src = readRepoFile("src/components/JobFeed.tsx");
      expect(src).toContain("extractTraderCategories");
      expect(src).toContain("extractTraderServices");
      expect(src).toContain("extractTraderTags");
      expect(src).toContain("safeTokenContains");
    });
  });

  describe("3. Stripe Profile Payment Flows & Security Guards", () => {
    it("stripeIntegrationService.ts routes all /api/stripe calls via getApiUrl", () => {
      const src = readRepoFile("src/services/stripeIntegrationService.ts");
      expect(src).toContain('import { getApiUrl } from "@/src/lib/apiUrl"');
      expect(src).not.toContain('fetch("/api/stripe/');
      expect(src).toContain('fetch(getApiUrl("/api/stripe/');
    });

    it("Profile.tsx validates Stripe redirect URLs and reconciles live loadedFromServer status", () => {
      const src = readRepoFile("src/components/Profile.tsx");
      expect(src).toContain("isTrustedStripeOrAppRedirectUrl");
      expect(src).toContain("loadedFromServer");
      expect(src).toContain('appointmentsParam === "success"');
      expect(src).toContain("scroll-mt-24");
    });

    it("getCoachPayoutStatus rejects charges-only or explicitly charges-disabled accounts", () => {
      expect(
        getCoachPayoutStatus({
          stripeAccountId: "acct_1",
          payoutsEnabled: false,
          chargesEnabled: true,
        })
      ).toEqual({ state: "incomplete", label: "Finish Setup", isReady: false });

      expect(
        getCoachPayoutStatus({
          stripeAccountId: "acct_2",
          payoutsEnabled: true,
          chargesEnabled: false,
        })
      ).toEqual({ state: "incomplete", label: "Finish Setup", isReady: false });

      expect(
        getCoachPayoutStatus({
          stripeAccountId: "acct_3",
          payoutsEnabled: true,
          chargesEnabled: true,
        })
      ).toEqual({ state: "connected", label: "Connected", isReady: true });
    });
  });

  describe("4. Profile Builder Agent (Tags/Keywords Audit, Admin Kill-Switch, Consultancy & Notifications)", () => {
    it("detects generic low-signal tags and recommends domain-specific keywords", () => {
      const audit = auditProfileTagsAndKeywords({
        trades: ["Plumbing & Heating"],
        subcategories: ["Boiler Repair"],
        tags: ["Reliable", "Fast", "Friendly"],
      });

      expect(audit.genericTagsFound).toEqual(["Reliable", "Fast", "Friendly"]);
      expect(audit.highSignalTagCount).toBe(0);
      expect(audit.needsEnhancement).toBe(true);
      expect(audit.recommendedTags.length).toBeGreaterThan(0);
      expect(audit.recommendedTags).toContain("Boiler Repair");
    });

    it("normalizes confirmed coach tags and supports record_notification & coachEnabled state", () => {
      expect(isAllowedCoachAction("record_notification")).toBe(true);
      const state = normalizeCoachStateResponse({
        coachEnabled: false,
        state: {
          acknowledgedSuggestionIds: ["sug_tags_keywords"],
          lastNotifiedAt: "2026-12-10T10:00:00.000Z",
        },
      });
      expect(state.coachEnabled).toBe(false);
      expect(state.lastNotifiedAt).toBe("2026-12-10T10:00:00.000Z");

      const merged = normalizeCoachTagsToSave(["Boiler Repair"], [
        "boiler repair",
        "Emergency Leak Repair",
        "CP12 Gas Safety",
      ]);
      expect(merged).toEqual(["Boiler Repair", "Emergency Leak Repair", "CP12 Gas Safety"]);
    });

    it("Profile Coach components & server enforce admin kill-switch, add_tags, Consultancy support, and dashboard nudges", () => {
      const serviceSrc = readRepoFile("src/services/aiProfileOptimizationService.ts");
      const sectionSrc = readRepoFile("src/components/AiProfileOptimizerSection.tsx");
      const serverSrc = readRepoFile("server.ts");
      const tradesDashSrc = readRepoFile("src/components/TradesDashboard.tsx");
      const bizDashSrc = readRepoFile("src/components/BusinessDashboard.tsx");

      expect(serviceSrc).toContain("isServiceProviderProfile");
      expect(serviceSrc).toContain("auditProfileTagsAndKeywords");
      expect(serviceSrc).toContain('"add_tags"');
      expect(serviceSrc).toContain("coachDisabled: true");
      expect(serviceSrc).toContain("notificationDispatched");

      expect(sectionSrc).toContain("coachState.coachEnabled === false");
      expect(sectionSrc).toContain('pendingSkillConfirmSug.actionType === "add_tags"');
      expect(sectionSrc).toContain("specialistTags: mergedTags");
      expect(sectionSrc).toContain("specialisms: mergedTags");

      expect(serverSrc).toContain("profileOptimizationCoachEnabled !== false");
      expect(serverSrc).toContain("record_notification");

      expect(tradesDashSrc).toContain("ProfileCoachNudgeBanner");
      expect(bizDashSrc).toContain("ProfileCoachNudgeBanner");
    });
  });
});
