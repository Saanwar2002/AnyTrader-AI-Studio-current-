import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  MAX_OFFERINGS_ITEMS,
  MAX_PORTFOLIO_IMAGES,
  MAX_SEARCH_FEED_BADGES,
  SELECTABLE_GUARANTEE_BADGE_IDS,
  dedupePortfolioUrls,
  extractCanonicalPortfolioMedia,
  getCanonicalCompletedJobsCount,
  getCanonicalRating,
  getCanonicalResponseRate,
  getCanonicalReviewCount,
  getCanonicalTrustScore,
  getMemberSinceYear,
  getSelectableGuaranteeCatalog,
  getSystemEarnedBadgeIds,
  isCanonicalTraderInsured,
  isCanonicalTraderVerified,
  isSelectableGuaranteeBadgeId,
  isSystemEarnedBadgeId,
  movePortfolioUrl,
  normalizeOfferingsList,
  replacePortfolioUrlAtIndex,
  resolveTraderCardBadges,
  sanitizeSearchFeedBadges,
  sanitizeSelectableProfessionalBadges,
  validatePortfolioImageFile,
} from "../../src/lib/profileOfferingsAndBadges";
import { getTraderBadges, resolveBadgeChipForCard } from "../../src/lib/badges";
import { sanitizePublicProfilePayload } from "../../src/lib/publicProfileProjection";
import { buildSanitizedPublicProfileProjection } from "../../src/server/accountLifecycle";

const ROOT = path.resolve(__dirname, "../..");

describe("Phase C14 — Bio, Professional Badges, Offerings, Portfolio & Cross-Card Badge Integrity", () => {
  describe("1. Badge Anti-Spoofing & Separation of Selectable Guarantees vs Server-Awarded Badges", () => {
    it("strictly separates self-selectable service guarantees from system-verified / earned badges", () => {
      const selectableIds = getSelectableGuaranteeCatalog().map((b) => b.id);
      expect(selectableIds).toEqual([...SELECTABLE_GUARANTEE_BADGE_IDS]);
      expect(selectableIds).not.toContain("id_verified");
      expect(selectableIds).not.toContain("fully_insured");
      expect(selectableIds).not.toContain("community_hero");

      expect(isSelectableGuaranteeBadgeId("no_call_out")).toBe(true);
      expect(isSelectableGuaranteeBadgeId("free_estimates")).toBe(true);
      expect(isSelectableGuaranteeBadgeId("id_verified")).toBe(false);
      expect(isSelectableGuaranteeBadgeId("fully_insured")).toBe(false);
      expect(isSelectableGuaranteeBadgeId("community_hero")).toBe(false);

      expect(isSystemEarnedBadgeId("id_verified")).toBe(true);
      expect(isSystemEarnedBadgeId("fully_insured")).toBe(true);
      expect(isSystemEarnedBadgeId("community_hero")).toBe(true);
      expect(isSystemEarnedBadgeId("video_verified")).toBe(true);
      expect(isSystemEarnedBadgeId("no_call_out")).toBe(false);
    });

    it("strips spoofed id_verified, fully_insured, community_hero, and invalid seed IDs from professionalBadges", () => {
      const cleaned = sanitizeSelectableProfessionalBadges([
        "id_verified",
        "fully_insured",
        "community_hero",
        "no_call_out",
        "no_call_out",
        "free_estimates",
        "verified",
        "fast_reply",
        "top_rated",
        "guarantee",
      ]);

      expect(cleaned).toEqual(["no_call_out", "free_estimates"]);
    });

    it("blocks unverified traders from pinning unearned verification or milestone badges onto Search Feed cards", () => {
      const unverifiedTrader = {
        uid: "t-unverified",
        verificationStatus: "unverified",
        isVerified: false,
        publicLiabilityVerified: false,
        boostedEmergencyJobsDone: 0,
        totalJobsDone: 0,
        totalReviews: 0,
        rating: 0,
        professionalBadges: ["no_call_out", "id_verified", "fully_insured"],
        searchFeedBadges: ["id_verified", "fully_insured", "community_hero", "top_rated", "no_call_out"],
      };

      const sanitizedSearch = sanitizeSearchFeedBadges(
        unverifiedTrader.searchFeedBadges,
        unverifiedTrader.professionalBadges,
        unverifiedTrader
      );
      expect(sanitizedSearch).toEqual(["no_call_out"]);

      const resolved = resolveTraderCardBadges(unverifiedTrader);
      expect(resolved.earnedBadgeIds).toEqual([]);
      expect(resolved.selectableGuaranteeIds).toEqual(["no_call_out"]);
      expect(resolved.searchCardBadgeIds).toEqual(["no_call_out"]);
    });

    it("awards earned badges strictly from verified server facts and allows verified traders to pin up to 4 on Search Cards", () => {
      const verifiedTrader = {
        uid: "t-pro",
        verificationStatus: "vetted",
        isVerified: true,
        publicLiabilityVerified: true,
        videoVerified: true,
        videoVerificationStatus: "verified",
        videoVerificationUrl: "https://storage.googleapis.com/anytrader/videos/pro.mp4",
        rating: 4.9,
        totalReviews: 12,
        responseRate: 96,
        totalJobsDone: 55,
        boostedEmergencyJobsDone: 4,
        isFoundingMember: true,
        isLocalFavorite: true,
        tierId: "Gold Elite",
        professionalBadges: ["no_call_out", "free_estimates", "guaranteed_work", "senior_discount"],
        searchFeedBadges: [
          "id_verified",
          "fully_insured",
          "video_verified",
          "no_call_out",
          "free_estimates",
        ],
      };

      const earnedIds = getSystemEarnedBadgeIds(verifiedTrader);
      expect(earnedIds).toContain("founding_member");
      expect(earnedIds).toContain("top_rated");
      expect(earnedIds).toContain("fast_responder");
      expect(earnedIds).toContain("community_hero");
      expect(earnedIds).toContain("milestone_50");
      expect(earnedIds).toContain("vetted_pro");
      expect(earnedIds).toContain("id_verified");
      expect(earnedIds).toContain("fully_insured");
      expect(earnedIds).toContain("video_verified");
      expect(earnedIds).toContain("guarantee_1k");
      expect(earnedIds).toContain("local_favorite");

      const resolved = resolveTraderCardBadges(verifiedTrader);
      expect(resolved.searchCardBadgeIds).toHaveLength(MAX_SEARCH_FEED_BADGES);
      expect(resolved.searchCardBadgeIds).toEqual([
        "id_verified",
        "fully_insured",
        "video_verified",
        "no_call_out",
      ]);

      const chips = resolved.searchCardBadgeIds
        .map((id) => resolveBadgeChipForCard(id, verifiedTrader))
        .filter(Boolean);
      expect(chips).toHaveLength(4);
      expect(chips[0]?.label).toBe("Vetted Pro");
      expect(chips[1]?.label).toBe("Fully Insured");
      expect(chips[2]?.label).toBe("Video Verified");
      expect(chips[3]?.label).toBe("No call out charges");
    });

    it("never awards Video Verified when videoVerificationStatus is pending or rejected even if URL exists", () => {
      const pendingVideoTrader = {
        videoVerificationStatus: "pending",
        videoVerified: true,
        videoVerificationUrl: "https://storage.googleapis.com/anytrader/videos/pending.mp4",
      };
      const rejectedVideoTrader = {
        videoVerificationStatus: "rejected",
        videoVerified: false,
        videoVerificationUrl: "https://storage.googleapis.com/anytrader/videos/rejected.mp4",
      };

      expect(getSystemEarnedBadgeIds(pendingVideoTrader)).not.toContain("video_verified");
      expect(getSystemEarnedBadgeIds(rejectedVideoTrader)).not.toContain("video_verified");
      expect(getTraderBadges(pendingVideoTrader).map((b) => b.id)).not.toContain("video_verified");
    });

    it("denies verified status when verificationStatus is explicitly rejected or revoked", () => {
      expect(isCanonicalTraderVerified({ verificationStatus: "rejected", isVerified: true })).toBe(false);
      expect(isCanonicalTraderVerified({ verificationStatus: "revoked", verifiedTrader: true })).toBe(false);
      expect(isCanonicalTraderVerified({ verificationStatus: "vetted" })).toBe(true);
      expect(isCanonicalTraderVerified({ verificationStatus: "auditioned" })).toBe(true);
      expect(isCanonicalTraderInsured({ publicLiabilityVerified: true })).toBe(true);
      expect(isCanonicalTraderInsured({ publicLiabilityVerified: false, insuranceVerified: false })).toBe(false);
    });
  });

  describe("2. Truthful Metric Helpers & Zero Fabricated Defaults", () => {
    it("returns null for rating, responseRate, and trustScore when a new trader has 0 reviews / no metrics", () => {
      const brandNewTrader = { totalReviews: 0, rating: 0, totalJobsDone: 0 };
      expect(getCanonicalRating(brandNewTrader)).toBeNull();
      expect(getCanonicalResponseRate(brandNewTrader)).toBeNull();
      expect(getCanonicalTrustScore(brandNewTrader)).toBeNull();
      expect(getCanonicalCompletedJobsCount(brandNewTrader)).toBe(0);
      expect(getCanonicalReviewCount(brandNewTrader)).toBe(0);
      expect(getTraderBadges(brandNewTrader)).toEqual([]);
    });

    it("reconciles alternate job count and review count field names and ISO/Timestamp createdAt years", () => {
      expect(getCanonicalCompletedJobsCount({ completedJobsCount: 14 })).toBe(14);
      expect(getCanonicalCompletedJobsCount({ totalJobsCompleted: 52 })).toBe(52);
      expect(getCanonicalReviewCount({ reviewsCount: 7 })).toBe(7);
      expect(getMemberSinceYear("2025-04-12T10:00:00.000Z")).toBe(2025);
      expect(getMemberSinceYear({ seconds: 1704067200 })).toBe(2024);
      expect(getMemberSinceYear(null)).toBeNull();
    });
  });

  describe("3. Offerings Normalization & Portfolio Upload Validation", () => {
    it("deduplicates offerings case-insensitively, strips # prefixes, and caps at 15", () => {
      const raw = [
        "Boiler Repair",
        " boiler repair ",
        "#Emergency Plumbing",
        "EMERGENCY PLUMBING",
        ...Array.from({ length: 20 }, (_, i) => `Service ${i + 1}`),
      ];
      const normalized = normalizeOfferingsList(raw);
      expect(normalized).toHaveLength(MAX_OFFERINGS_ITEMS);
      expect(normalized[0]).toBe("Boiler Repair");
      expect(normalized[1]).toBe("Emergency Plumbing");
    });

    it("rejects SVG uploads, oversized >10MB images, empty files, and allows valid raster photos", () => {
      expect(validatePortfolioImageFile({ name: "xss.svg", type: "image/svg+xml", size: 1024 }).valid).toBe(false);
      expect(validatePortfolioImageFile({ name: "huge.jpg", type: "image/jpeg", size: 11 * 1024 * 1024 }).valid).toBe(false);
      expect(validatePortfolioImageFile({ name: "empty.png", type: "image/png", size: 0 }).valid).toBe(false);
      expect(validatePortfolioImageFile({ name: "doc.pdf", type: "application/pdf", size: 2048 }).valid).toBe(false);
      expect(validatePortfolioImageFile({ name: "bathroom.webp", type: "image/webp", size: 512 * 1024 }).valid).toBe(true);
      expect(validatePortfolioImageFile({ name: "kitchen.jpg", type: "image/jpeg", size: 2 * 1024 * 1024 }).valid).toBe(true);
    });

    it("deduplicates portfolio URLs and enforces max 20 image cap", () => {
      const urls = [
        "https://cdn.example.com/1.jpg",
        "https://cdn.example.com/1.jpg",
        ...Array.from({ length: 25 }, (_, i) => `https://cdn.example.com/p-${i}.jpg`),
      ];
      const deduped = dedupePortfolioUrls(urls);
      expect(deduped).toHaveLength(MAX_PORTFOLIO_IMAGES);
      expect(new Set(deduped).size).toBe(MAX_PORTFOLIO_IMAGES);
    });
  });

  describe("4. Public Profile Projection, Server Sync & Firestore Security Rules Enforcement", () => {
    it("sanitizes professionalBadges and searchFeedBadges on client public_profiles writes while stripping server-only fields", () => {
      const clientWrite = sanitizePublicProfilePayload({
        professionalBadges: ["no_call_out", "id_verified", "fully_insured", "community_hero"],
        searchFeedBadges: ["no_call_out", "free_estimates", "guaranteed_work", "local_business", "senior_discount"],
        isFoundingMember: true,
        isLocalFavorite: true,
        boostedEmergencyJobsDone: 99,
        idVerified: true,
        isVerified: true,
        badges: ["top_rated"],
        email: "private@example.com",
      });

      expect(clientWrite.professionalBadges).toEqual(["no_call_out"]);
      expect(clientWrite.searchFeedBadges).toHaveLength(4);
      expect(clientWrite.isFoundingMember).toBeUndefined();
      expect(clientWrite.isLocalFavorite).toBeUndefined();
      expect(clientWrite.boostedEmergencyJobsDone).toBeUndefined();
      expect(clientWrite.idVerified).toBeUndefined();
      expect(clientWrite.isVerified).toBeUndefined();
      expect(clientWrite.badges).toBeUndefined();
      expect(clientWrite.email).toBeUndefined();
    });

    it("projects server-earned badge fields and sanitized guarantees in buildSanitizedPublicProfileProjection", () => {
      const projection = buildSanitizedPublicProfileProjection("trader-123", {
        name: "Trusted Plumber",
        verificationStatus: "verified",
        isVerified: true,
        idVerified: true,
        publicLiabilityVerified: true,
        isFoundingMember: true,
        isLocalFavorite: true,
        boostedEmergencyJobsDone: 3,
        totalJobsDone: 25,
        responseRate: 95,
        professionalBadges: ["no_call_out", "id_verified"],
        searchFeedBadges: ["no_call_out", "id_verified"],
        email: "hidden@example.com",
      });

      expect(projection?.professionalBadges).toEqual(["no_call_out"]);
      expect(projection?.searchFeedBadges).toEqual(["no_call_out", "id_verified"]);
      expect(projection?.isFoundingMember).toBe(true);
      expect(projection?.isLocalFavorite).toBe(true);
      expect(projection?.boostedEmergencyJobsDone).toBe(3);
      expect(projection?.idVerified).toBe(true);
      expect(projection?.email).toBeUndefined();
    });

    it("enforces badge allowlists and server-only locks in firestore.rules and syncs boostedEmergencyJobsDone on job completion", () => {
      const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
      expect(rules).toContain("function isValidSelectableGuaranteeBadges(list)");
      expect(rules).toContain("function isValidSearchFeedBadges(list)");
      expect(rules).toContain("isValidSelectableGuaranteeBadges(request.resource.data.professionalBadges)");
      expect(rules).toContain("isValidSearchFeedBadges(request.resource.data.searchFeedBadges)");
      expect(rules).toContain("'boostedEmergencyJobsDone'");
      expect(rules).toContain("'isFoundingMember'");
      expect(rules).toContain("'isLocalFavorite'");
      expect(rules).toContain("'idVerified'");

      const jobLifecycle = fs.readFileSync(path.join(ROOT, "src/server/jobLifecycleCommands.ts"), "utf8");
      expect(jobLifecycle).toContain("boostedEmergencyJobsDone: nextBoostedDone");
    });

    it("removes hardcoded fake Top Rated / Verified AnyTrader Member / placeholder portfolio fallbacks across UI cards", () => {
      const identityCard = fs.readFileSync(path.join(ROOT, "src/components/profile/TraderIdentityCard.tsx"), "utf8");
      expect(identityCard).not.toContain('profile.rating?.toFixed(1) || "5.0"');
      expect(identityCard).not.toContain("profile.trustScore || 95");
      expect(identityCard).not.toContain("profile.acceptanceRate || 100");

      const findTrades = fs.readFileSync(path.join(ROOT, "src/components/FindTrades.tsx"), "utf8");
      expect(findTrades).not.toContain("Verified AnyTrader Member");
      expect(findTrades).toContain("searchCardBadgeChips");

      const profileCode = fs.readFileSync(path.join(ROOT, "src/components/Profile.tsx"), "utf8");
      expect(profileCode).toContain("sanitizeSelectableProfessionalBadges");
      expect(profileCode).not.toMatch(/finalData\.badges\s*=/);
      expect(profileCode).not.toContain("placehold.co/600x400?text=Portfolio+Item");

      const quoteComparison = fs.readFileSync(path.join(ROOT, "src/components/QuoteComparisonModal.tsx"), "utf8");
      expect(quoteComparison).toContain("isCanonicalTraderVideoVerified(tpProfile)");
    });
  });

  describe("5. Live Portfolio Showcase (Option A Main/Midi Carousel + Option C Search Mini-Card Media Button, Max 20)", () => {
    it("keeps MAX_PORTFOLIO_IMAGES at 20 and extracts canonical deduplicated media with Cover flag and safe URLs", () => {
      expect(MAX_PORTFOLIO_IMAGES).toBe(20);
      const profile = {
        businessName: "Apex Plumbing",
        portfolio: [
          "https://cdn.example.com/cover.jpg",
          "javascript:alert(1)",
          "https://cdn.example.com/boiler.jpg",
          "https://cdn.example.com/cover.jpg",
        ],
      };
      const structured = [
        {
          id: "doc-1",
          title: "Bathroom Refit",
          description: "Full wet-room installation",
          imageUrls: ["https://cdn.example.com/boiler.jpg", "https://cdn.example.com/bath.jpg"],
        },
      ];

      const media = extractCanonicalPortfolioMedia(profile, structured);
      expect(media).toHaveLength(3);
      expect(media[0].url).toBe("https://cdn.example.com/cover.jpg");
      expect(media[0].isCover).toBe(true);
      expect(media[1].url).toBe("https://cdn.example.com/boiler.jpg");
      expect(media[1].isCover).toBe(false);
      expect(media[2].url).toBe("https://cdn.example.com/bath.jpg");
      expect(media[2].title).toBe("Bathroom Refit");
      expect(media[2].description).toBe("Full wet-room installation");
    });

    it("enforces max 20 items across combined profile.portfolio and structured portfolioItems", () => {
      const profile = {
        name: "Pro Builder",
        portfolio: Array.from({ length: 18 }, (_, i) => `https://cdn.example.com/p-${i}.jpg`),
      };
      const structured = Array.from({ length: 10 }, (_, i) => ({
        id: `s-${i}`,
        imageUrl: `https://cdn.example.com/s-${i}.jpg`,
      }));
      const media = extractCanonicalPortfolioMedia(profile, structured);
      expect(media).toHaveLength(20);
      expect(media[0].isCover).toBe(true);
    });

    it("supports in-place slot replacement and mobile reorder / Set-as-Cover without changing other slots", () => {
      const initial = [
        "https://cdn.example.com/a.jpg",
        "https://cdn.example.com/b.jpg",
        "https://cdn.example.com/c.jpg",
      ];

      const replacedCover = replacePortfolioUrlAtIndex(initial, 0, "https://cdn.example.com/new-cover.jpg");
      expect(replacedCover).toEqual([
        "https://cdn.example.com/new-cover.jpg",
        "https://cdn.example.com/b.jpg",
        "https://cdn.example.com/c.jpg",
      ]);

      const promotedToCover = movePortfolioUrl(replacedCover, 2, 0);
      expect(promotedToCover).toEqual([
        "https://cdn.example.com/c.jpg",
        "https://cdn.example.com/new-cover.jpg",
        "https://cdn.example.com/b.jpg",
      ]);

      const movedRight = movePortfolioUrl(promotedToCover, 0, 1);
      expect(movedRight).toEqual([
        "https://cdn.example.com/new-cover.jpg",
        "https://cdn.example.com/c.jpg",
        "https://cdn.example.com/b.jpg",
      ]);
    });

    it("wires Option A carousel on Main Public Profile & Midi Preview Drawer and Option C Camera viewer on Search Mini Card with live Firestore sync", () => {
      const publicProfileCode = fs.readFileSync(path.join(ROOT, "src/components/PublicProfile.tsx"), "utf8");
      expect(publicProfileCode).toContain("PortfolioShowcaseCarousel");
      expect(publicProfileCode).toContain("extractCanonicalPortfolioMedia");
      expect(publicProfileCode).toContain("onSnapshot(");
      expect(publicProfileCode).toContain('variant="main"');

      const findTradesCode = fs.readFileSync(path.join(ROOT, "src/components/FindTrades.tsx"), "utf8");
      expect(findTradesCode).toContain("PortfolioShowcaseCarousel");
      expect(findTradesCode).toContain("PortfolioLightboxModal");
      expect(findTradesCode).toContain("extractCanonicalPortfolioMedia");
      expect(findTradesCode).toContain('variant="midi"');
      expect(findTradesCode).toContain("liveSelectedTrader");
      expect(findTradesCode).toContain("liveLightboxMedia");
      expect(findTradesCode).toContain("setLightboxTraderId(tp.uid)");

      const profileCode = fs.readFileSync(path.join(ROOT, "src/components/Profile.tsx"), "utf8");
      expect(profileCode).toContain("replacePortfolioImage");
      expect(profileCode).toContain("movePortfolioImage");
      expect(profileCode).toContain("compressPortfolioImageFile");
      expect(profileCode).toContain("deleteObject");

      const bioCardCode = fs.readFileSync(path.join(ROOT, "src/components/profile/BioOfferingsCard.tsx"), "utf8");
      expect(bioCardCode).toContain("handleReplacePortfolioImage");
      expect(bioCardCode).toContain("handleMovePortfolioImage");
      expect(bioCardCode).toContain("Set as Cover photo");
    });
  });
});
