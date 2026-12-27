import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import {
  buildCanonicalProfileUrl,
  buildPublicProfileSeoData,
  getSafePublicImageUrl,
  isValidShareType,
  resolvePublicProfileDisplayHeader,
  safeJsonLdStringify,
  shareProfileWithFallback,
} from "../../src/lib/publicProfileHelpers";
import { getPrivacyShareUrl, maskSensitiveInfo } from "../../src/utils/shareUtils";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.join(ROOT, relPath), "utf8");

describe("Phase C16: Public Trader Profile (/profile/:id), SEO & Privacy Share Hardening", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. XSS-Safe JSON-LD Serialization", () => {
    it("escapes script breakout tags, HTML delimiters, and JS line separators", () => {
      const payload = {
        name: "Bob </script><script>alert(1)</script>",
        description: "Plumbing & Heating <!-- comment --> \u2028 \u2029",
      };
      const serialized = safeJsonLdStringify(payload);
      expect(serialized).not.toContain("</script>");
      expect(serialized).not.toContain("<script>");
      expect(serialized).not.toContain("<!--");
      expect(serialized).not.toContain("&");
      expect(serialized).toContain("\\u003c/script\\u003e");
      expect(serialized).toContain("\\u0026");
      expect(serialized).toContain("\\u2028");
      expect(serialized).toContain("\\u2029");
      expect(JSON.parse(serialized)).toEqual(payload);
    });
  });

  describe("2. Safe Public Image URL & Canonical Profile URL Helpers", () => {
    it("allows valid HTTPS image URLs and rejects unsafe schemes", () => {
      expect(getSafePublicImageUrl("https://cdn.anytrader.co.uk/avatar.jpg")).toBe(
        "https://cdn.anytrader.co.uk/avatar.jpg"
      );
      expect(getSafePublicImageUrl("javascript:alert(1)")).toBeUndefined();
      expect(getSafePublicImageUrl("data:text/html,<script>alert(1)</script>")).toBeUndefined();
      expect(getSafePublicImageUrl("vbscript:msgbox(1)")).toBeUndefined();
      expect(getSafePublicImageUrl("   ")).toBeUndefined();
      expect(getSafePublicImageUrl(null)).toBeUndefined();
    });

    it("builds clean canonical profile URLs without transient query params or hashes", () => {
      expect(buildCanonicalProfileUrl("trader_abc123", "https://www.anytrader.co.uk/")).toBe(
        "https://www.anytrader.co.uk/profile/trader_abc123"
      );
      expect(buildCanonicalProfileUrl("id with/slash", "https://www.anytrader.co.uk")).toBe(
        "https://www.anytrader.co.uk/profile/id%20with%2Fslash"
      );
      expect(buildCanonicalProfileUrl("", "https://www.anytrader.co.uk")).toBe(
        "https://www.anytrader.co.uk/find-trades"
      );
    });
  });

  describe("3. Truthful Display Header & SEO Bundle Generation", () => {
    it("never stamps Verified on unverified traders in display header or SEO title", () => {
      const unverified = {
        uid: "t-unverified",
        name: "Sam Taylor",
        businessName: "Taylor Plumbing Ltd",
        displayNamePreference: "business_only",
        trades: ["Plumbing & Heating"],
        verified: false,
        idVerified: false,
        rating: 0,
        totalReviews: 0,
        avatarUrl: "https://cdn.anytrader.co.uk/sam.jpg",
      };

      const header = resolvePublicProfileDisplayHeader(unverified);
      expect(header.mainHeading).toBe("Taylor Plumbing Ltd");
      expect(header.isBusinessOnly).toBe(true);
      expect(header.isVerified).toBe(false);
      expect(header.verifiedBusinessLabel).toBe("Trading Business");
      expect(header.verifiedBusinessLabel).not.toContain("Verified");

      const seo = buildPublicProfileSeoData("t-unverified", unverified, "https://www.anytrader.co.uk");
      expect(seo.title).toBe("Taylor Plumbing Ltd | Plumbing & Heating");
      expect(seo.title).not.toContain("Verified");
      expect(seo.canonical).toBe("https://www.anytrader.co.uk/profile/t-unverified");
      expect(seo.ogImage).toBe("https://cdn.anytrader.co.uk/sam.jpg");
      expect(seo.structuredData.aggregateRating).toBeUndefined();
    });

    it("includes Verified label and AggregateRating only when genuinely verified and reviewed", () => {
      const verified = {
        uid: "t-verified",
        name: "Alex Morgan",
        businessName: "Morgan Electrical Ltd",
        trades: ["Electrical"],
        verified: true,
        city: "Bristol",
        postcode: "BS1 4ST",
        rating: 4.86,
        totalReviews: 14,
        photoURL: "https://cdn.anytrader.co.uk/alex.jpg",
        bio: "NICEIC approved electrician covering Bristol.",
      };

      const header = resolvePublicProfileDisplayHeader(verified);
      expect(header.mainHeading).toBe("Alex Morgan");
      expect(header.businessSubtitle).toBe("Morgan Electrical Ltd");
      expect(header.isVerified).toBe(true);
      expect(header.verifiedBusinessLabel).toBe("Verified Trading Business");

      const seo = buildPublicProfileSeoData("t-verified", verified, "https://www.anytrader.co.uk");
      expect(seo.title).toBe("Alex Morgan | Verified Electrical");
      expect(seo.ogImage).toBe("https://cdn.anytrader.co.uk/alex.jpg");
      expect(seo.structuredData.areaServed).toBe("Bristol, BS1 4ST");
      expect(seo.structuredData.aggregateRating).toEqual({
        "@type": "AggregateRating",
        ratingValue: 4.9,
        reviewCount: 14,
      });
    });

    it("omits unsafe avatar URLs from ogImage and structuredData", () => {
      const profileWithBadImg = {
        uid: "t-xss",
        name: "Bad Avatar Trader",
        photoURL: "javascript:alert(1)",
        trades: ["Roofing"],
      };
      const seo = buildPublicProfileSeoData("t-xss", profileWithBadImg, "https://www.anytrader.co.uk");
      expect(seo.ogImage).toBeUndefined();
      expect(seo.structuredData.image).toBeUndefined();
    });
  });

  describe("4. Share Type Validation, Privacy Masking & Share URLs", () => {
    it("strictly allowlists valid share types including profile", () => {
      expect(isValidShareType("job")).toBe(true);
      expect(isValidShareType("quote")).toBe(true);
      expect(isValidShareType("invoice")).toBe(true);
      expect(isValidShareType("passport")).toBe(true);
      expect(isValidShareType("profile")).toBe(true);
      expect(isValidShareType("users")).toBe(false);
      expect(isValidShareType("admin")).toBe(false);
      expect(isValidShareType("")).toBe(false);
      expect(isValidShareType(null)).toBe(false);
    });

    it("masks UK mobile numbers, UK landlines, and email addresses", () => {
      const raw =
        "Call me on 07700 900123 or +44 7911 123456 or office 020 7946 0958 or 0161 496 0000 or email bob.smith@example.co.uk";
      const masked = maskSensitiveInfo(raw);
      expect(masked).not.toContain("900123");
      expect(masked).not.toContain("123456");
      expect(masked).not.toContain("0958");
      expect(masked).not.toContain("0000");
      expect(masked).not.toContain("bob.smith@example.co.uk");
      expect(masked).toContain("*** ***");
      expect(masked).toContain("*** ****");
      expect(masked).toContain("b***h@example.co.uk");
    });

    it("builds clean canonical /profile/:id URL for profile shares and root query URLs for other shares", () => {
      expect(getPrivacyShareUrl("profile", "trader_42")).toMatch(/\/profile\/trader_42$/);
      expect(getPrivacyShareUrl("quote", "q-9", undefined, "job-7")).toContain(
        "/?shareType=quote&shareId=q-9&jobId=job-7"
      );
      expect(getPrivacyShareUrl("invoice", "inv-5", "sec-tok")).toContain(
        "/?shareType=invoice&shareId=inv-5&token=sec-tok"
      );
    });

    it("falls back to clipboard copy when navigator.share is blocked by iframe/desktop permissions", async () => {
      const shareMock = vi.fn().mockRejectedValue(Object.assign(new Error("Blocked"), { name: "NotAllowedError" }));
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", {
        share: shareMock,
        clipboard: { writeText: writeTextMock },
      });

      const outcome = await shareProfileWithFallback({
        uid: "trader_99",
        displayName: "Jane Sparks",
        origin: "https://www.anytrader.co.uk",
      });

      expect(shareMock).toHaveBeenCalledTimes(1);
      expect(writeTextMock).toHaveBeenCalledWith("https://www.anytrader.co.uk/profile/trader_99");
      expect(outcome).toEqual({
        status: "copied",
        url: "https://www.anytrader.co.uk/profile/trader_99",
      });
    });

    it("returns cancelled without clipboard fallback when user cancels native Web Share sheet", async () => {
      const shareMock = vi.fn().mockRejectedValue(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", {
        share: shareMock,
        clipboard: { writeText: writeTextMock },
      });

      const outcome = await shareProfileWithFallback({
        uid: "trader_99",
        displayName: "Jane Sparks",
        origin: "https://www.anytrader.co.uk",
      });

      expect(outcome).toEqual({ status: "cancelled" });
      expect(writeTextMock).not.toHaveBeenCalled();
    });
  });

  describe("5. Static Regression Guards Across SEO, PublicProfile, ShareViewModal, TradesDashboard & App", () => {
    it("SEO.tsx uses safeJsonLdStringify, sanitizes canonical/ogImage, supports noindex, and avoids raw JSON.stringify", () => {
      const seoSrc = readRepoFile("src/components/SEO.tsx");
      expect(seoSrc).toContain("safeJsonLdStringify");
      expect(seoSrc).toContain("noindex?: boolean");
      expect(seoSrc).toContain('property="og:url"');
      expect(seoSrc).not.toContain("JSON.stringify(structuredData)");
    });

    it("PublicProfile.tsx enforces truthful SEO/header, route-change race guard, self-contact/booking guard, owner preview bar, and safe images", () => {
      const src = readRepoFile("src/components/PublicProfile.tsx");
      expect(src).toContain("buildPublicProfileSeoData");
      expect(src).toContain("resolvePublicProfileDisplayHeader");
      expect(src).toContain("shareProfileWithFallback");
      expect(src).toContain("getSafePublicImageUrl");
      expect(src).toContain("getMemberSinceYear");
      expect(src).toContain('getApiUrl("/api/appointments")');
      expect(src).toContain("let cancelled = false;");
      expect(src).toContain("You cannot message your own profile.");
      expect(src).toContain("You cannot request a quote from your own profile.");
      expect(src).toContain("Viewing Your Public Profile");
      expect(src).toContain("PortfolioShowcaseCarousel");
      expect(src).toContain("noindex");
      expect(src).not.toContain("Verified Trader");
      expect(src).not.toContain("🏢 Verified Trading Business");
    });

    it("ShareViewModal.tsx validates shareType, supports profile shares, blocks self-chat, and uses getApiUrl", () => {
      const src = readRepoFile("src/components/ShareViewModal.tsx");
      expect(src).toContain("isValidShareType");
      expect(src).toContain('shareType === "profile"');
      expect(src).toContain("getApiUrl(");
      expect(src).toContain("copyTextWithFallback");
      expect(src).toContain("isSelfRecord");
    });

    it("TradesDashboard.tsx uses shareProfileWithFallback for its Share Profile button", () => {
      const src = readRepoFile("src/components/TradesDashboard.tsx");
      expect(src).toContain('import { shareProfileWithFallback } from "@/src/lib/publicProfileHelpers"');
      expect(src).toContain("await shareProfileWithFallback(");
    });

    it("App.tsx validates shareType in ShareGlobalContainer and uses getApiUrl for chat blocks", () => {
      const src = readRepoFile("src/App.tsx");
      expect(src).toContain("isValidShareType");
      expect(src).toContain('getApiUrl("/api/chat/blocks")');
      expect(src).toContain('url.searchParams.delete("token")');
      expect(src).toContain('url.searchParams.delete("jobId")');
    });
  });
});
