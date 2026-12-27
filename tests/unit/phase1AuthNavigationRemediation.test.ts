import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  canAccessGothamHousingPortal,
  isAccountSuspended,
} from "../../src/lib/accountRoles";
import {
  buildClientFallbackPublicProfilePayload,
  buildClientFallbackUserPayload,
} from "../../src/lib/onboardingFallback";

const ROOT = process.cwd();
const readSource = (relPath: string) => fs.readFileSync(path.join(ROOT, relPath), "utf8");

describe("Phase 1 Remediation — Auth, Onboarding, Roles, Suspended Gate & Global Navigation", () => {
  describe("P1-01 & P1-04: AnyTrader Profile Menu Routing & Hash Completeness", () => {
    const profileSrc = readSource("src/components/Profile.tsx");

    it("routes Property Business 'Gotham Housing & Portfolio Portal' to /gotham-portal (never AnyRoller /corporate)", () => {
      const propBlockStart = profileSrc.indexOf("const propertyBusinessMenuGroups =");
      const propBlockEnd = profileSrc.indexOf("const menuGroups =", propBlockStart);
      expect(propBlockStart).toBeGreaterThan(-1);
      expect(propBlockEnd).toBeGreaterThan(propBlockStart);

      const propBlock = profileSrc.slice(propBlockStart, propBlockEnd);
      expect(propBlock).toContain('path: "/gotham-portal"');
      expect(propBlock).not.toContain('path: "/corporate"');
      expect(propBlock).not.toContain('path: "#switch_portal"');
    });

    it("ensures every AnyTrader Profile #hash menu item has a dedicated handler", () => {
      const homeownerStart = profileSrc.indexOf("const homeownerMenuGroups =");
      const passengerStart = profileSrc.indexOf("const passengerMenuGroups =");
      const traderStart = profileSrc.indexOf("const tradespersonMenuGroups =");
      const menuEnd = profileSrc.indexOf("const menuGroups =", traderStart);

      const anytraderMenus =
        profileSrc.slice(homeownerStart, passengerStart) +
        "\n" +
        profileSrc.slice(traderStart, menuEnd);

      const hashes = new Set(
        [...anytraderMenus.matchAll(/path:\s*["'](#[^"']+)["']/g)].map((m) => m[1])
      );
      expect(hashes.size).toBeGreaterThan(8);

      const rendererSection = profileSrc.slice(profileSrc.indexOf("{/* Phase 3: Grouped Menu List */}"));
      for (const hash of hashes) {
        expect(
          rendererSection.includes(`"${hash}"`) || rendererSection.includes(`'${hash}'`),
          `Expected AnyTrader Profile renderer to handle menu hash ${hash}`
        ).toBe(true);
      }
    });
  });

  describe("P1-02: Gotham Housing Portal Role-Guard Parity (App.tsx & BusinessDashboard.tsx)", () => {
    it("authorizes property businesses, landlords, Landlord Pro subscribers, admins, and ecosystem managers", () => {
      expect(canAccessGothamHousingPortal({ role: "business", businessLayer: "properties" })).toBe(true);
      expect(canAccessGothamHousingPortal({ role: "landlord" })).toBe(true);
      expect(canAccessGothamHousingPortal({ role: "property_manager" })).toBe(true);
      expect(canAccessGothamHousingPortal({ role: "estate_agent" })).toBe(true);
      expect(canAccessGothamHousingPortal({ role: "homeowner", hasLandlordPro: true })).toBe(true);
      expect(canAccessGothamHousingPortal({ role: "homeowner", capabilities: ["landlord"] })).toBe(true);
      expect(canAccessGothamHousingPortal({ role: "admin" })).toBe(true);
      expect(canAccessGothamHousingPortal({ role: "super_admin" })).toBe(true);
      expect(canAccessGothamHousingPortal({ role: "ecosystem_manager" })).toBe(true);
    });

    it("denies non-property business accounts, solo tradespeople, and ordinary homeowners so links never bounce", () => {
      expect(canAccessGothamHousingPortal({ role: "business" })).toBe(false);
      expect(canAccessGothamHousingPortal({ role: "business", businessLayer: "field_services" })).toBe(false);
      expect(canAccessGothamHousingPortal({ role: "business", businessLayer: "consultancy" })).toBe(false);
      expect(canAccessGothamHousingPortal({ role: "tradesperson" })).toBe(false);
      expect(canAccessGothamHousingPortal({ role: "homeowner" })).toBe(false);
      expect(canAccessGothamHousingPortal(null)).toBe(false);
    });

    it("wires BusinessDashboard.tsx and App.tsx to the same canonical canAccessGothamHousingPortal helper", () => {
      const appSrc = readSource("src/App.tsx");
      const bizSrc = readSource("src/components/BusinessDashboard.tsx");
      expect(appSrc).toContain("canAccessGothamHousingPortal(profile)");
      expect(bizSrc).toContain("canAccessGothamHousingPortal(profile)");
      expect(bizSrc).toContain('to={canOpenGothamPortal ? "/gotham-portal" : "/billing"}');
    });
  });

  describe("P1-03: Onboarding Client Fallback Firestore Rules Compliance (Create vs Update)", () => {
    const rulesText = readSource("firestore.rules");

    const extractQuotedKeysFromText = (snippet: string) =>
      new Set([...snippet.matchAll(/'([a-zA-Z0-9_]+)'/g)].map((m) => m[1]));

    const extractArrayAfter = (section: string, anchorRegex: RegExp): Set<string> => {
      const m = section.match(anchorRegex);
      if (!m || m.index === undefined) return new Set();
      const bracketStart = section.indexOf("[", m.index);
      const bracketEnd = section.indexOf("]", bracketStart);
      if (bracketStart === -1 || bracketEnd === -1) return new Set();
      return extractQuotedKeysFromText(section.slice(bracketStart, bracketEnd + 1));
    };

    const ppStart = rulesText.indexOf("match /public_profiles/{userId}");
    const usersStart = rulesText.indexOf("match /users/{userId}");
    const nextMatchAfterUsers = rulesText.indexOf("\n    match /", usersStart + 30);
    const ppBlock = rulesText.slice(ppStart, usersStart);
    const usersBlock = rulesText.slice(usersStart, nextMatchAfterUsers > usersStart ? nextMatchAfterUsers : usersStart + 9000);

    const ppCreateBlock = ppBlock.slice(ppBlock.indexOf("allow create:"), ppBlock.indexOf("allow update:"));
    const ppUpdateBlock = ppBlock.slice(ppBlock.indexOf("allow update:"));
    const usersCreateBlock = usersBlock.slice(usersBlock.indexOf("allow create:"), usersBlock.indexOf("allow update:"));
    const usersUpdateBlock = usersBlock.slice(usersBlock.indexOf("allow update:"));

    const usersCreateAllowed = extractArrayAfter(usersCreateBlock, /request\.resource\.data\.keys\(\)\.hasOnly\(/);
    const usersUpdateAllowed = extractArrayAfter(usersUpdateBlock, /request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(/);
    [
      "verificationDocs",
      "verificationStatus",
      "insuranceExpiry",
      "videoVerificationUrl",
      "videoVerificationTimestamp",
      "videoVerificationStatus",
    ].forEach((k) => usersUpdateAllowed.delete(k));

    const ppCreateAllowed = extractArrayAfter(ppCreateBlock, /request\.resource\.data\.keys\(\)\.hasOnly\(/);
    const ppUpdateAllowed = extractArrayAfter(ppUpdateBlock, /request\.resource\.data\.keys\(\)\.hasOnly\(/);
    for (const denied of extractArrayAfter(ppUpdateBlock, /!request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasAny\(/)) {
      ppUpdateAllowed.delete(denied);
    }

    const sampleProfile = {
      name: "Alex Taylor",
      phone: "07700900123",
      role: "tradesperson",
      businessLayer: "field_services",
      businessCategory: "Plumbing & Heating",
      category: "Plumbing & Heating",
      primaryTrade: "Plumbing & Heating",
      postcode: "M1 3AP",
      city: "Manchester",
      county: "Greater Manchester",
      trades: ["Plumbing & Heating"],
      subcategories: ["Boiler Repair"],
      vehicleCategories: [],
      isPetFriendly: false,
      referralCode: "AT1234",
    };

    it("produces 100% firestore.rules-allowlisted users payload on CREATE (new user)", () => {
      const payload = buildClientFallbackUserPayload({
        uid: "u_new",
        email: "alex@example.com",
        isAnonymous: false,
        safeClientRole: "tradesperson",
        profile: sampleProfile,
        existingUserDoc: false,
        nowValue: "TS",
      });
      for (const key of Object.keys(payload)) {
        expect(usersCreateAllowed.has(key), `Key '${key}' must be in users allow create`).toBe(true);
      }
      expect(payload.role).toBe("tradesperson");
      expect(payload.createdAt).toBe("TS");
    });

    it("omits create-only keys on users UPDATE (existing business-team stub or retry)", () => {
      const payload = buildClientFallbackUserPayload({
        uid: "u_stub",
        email: "alex@example.com",
        isAnonymous: false,
        safeClientRole: "tradesperson",
        profile: sampleProfile,
        existingUserDoc: true,
        nowValue: "TS",
      });
      for (const key of Object.keys(payload)) {
        expect(usersUpdateAllowed.has(key), `Key '${key}' must be in users allow update`).toBe(true);
      }
      expect("role" in payload).toBe(false);
      expect("businessLayer" in payload).toBe(false);
      expect("isAnonymous" in payload).toBe(false);
      expect("referralCode" in payload).toBe(false);
    });

    it("produces 100% firestore.rules-allowlisted public_profiles payload on CREATE", () => {
      const payload = buildClientFallbackPublicProfilePayload({
        uid: "u_new",
        profile: sampleProfile,
        existingPublicProfileDoc: false,
        nowValue: "TS",
      });
      for (const key of Object.keys(payload)) {
        expect(ppCreateAllowed.has(key), `Key '${key}' must be in public_profiles allow create`).toBe(true);
      }
      expect(payload.rating).toBe(0);
      expect(payload.verificationStatus).toBe("unverified");
    });

    it("omits protected rating/verification keys on public_profiles UPDATE (existing doc)", () => {
      const payload = buildClientFallbackPublicProfilePayload({
        uid: "u_existing",
        profile: sampleProfile,
        existingPublicProfileDoc: true,
        nowValue: "TS",
      });
      for (const key of Object.keys(payload)) {
        expect(ppUpdateAllowed.has(key), `Key '${key}' must be in public_profiles allow update`).toBe(true);
      }
      for (const forbidden of [
        "rating",
        "trustScore",
        "totalReviews",
        "verifiedTrader",
        "isVerified",
        "videoVerified",
        "verificationStatus",
      ]) {
        expect(forbidden in payload, `Protected key '${forbidden}' must not be written on update`).toBe(false);
      }
    });
  });

  describe("P1-05: FindTrades Production Seed Button Removal", () => {
    it("removes the broken Seed Sample Tradespeople direct users write from FindTrades.tsx", () => {
      const src = readSource("src/components/FindTrades.tsx");
      expect(src).not.toContain("Seed Sample Tradespeople");
      expect(src).not.toContain('setDoc(doc(db, "users"');
      expect(src).toContain("Reset Search &amp; Filters");
    });
  });

  describe("Persona F: Suspended / Disabled Account Gate", () => {
    it("flags suspended, disabled, banned, and frozen accounts while never locking out admins", () => {
      expect(isAccountSuspended({ role: "homeowner", isSuspended: true })).toBe(true);
      expect(isAccountSuspended({ role: "tradesperson", isDisabled: true })).toBe(true);
      expect(isAccountSuspended({ role: "tradesperson", isBanned: true })).toBe(true);
      expect(isAccountSuspended({ role: "tradesperson", banned: true })).toBe(true);
      expect(isAccountSuspended({ role: "tradesperson", isFrozen: true })).toBe(true);
      expect(isAccountSuspended({ role: "homeowner", status: "suspended" })).toBe(true);
      expect(isAccountSuspended({ role: "business", accountStatus: "banned" })).toBe(true);

      expect(isAccountSuspended({ role: "homeowner", isSuspended: false })).toBe(false);
      expect(isAccountSuspended({ role: "admin", isSuspended: true })).toBe(false);
      expect(isAccountSuspended({ role: "super_admin", isDisabled: true })).toBe(false);
      expect(isAccountSuspended(null)).toBe(false);
    });

    it("renders the Suspended Account gate with logout in App.tsx", () => {
      const appSrc = readSource("src/App.tsx");
      expect(appSrc).toContain("isAccountSuspended(profile)");
      expect(appSrc).toContain("Account Suspended");
      expect(appSrc).toContain("void logout()");
    });
  });
});
