import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ALLOWED_SUPPORT_CATEGORIES,
  MAX_DELETE_REASON_LENGTH,
  MAX_SUPPORT_MESSAGE_LENGTH,
  MAX_SUPPORT_SUBJECT_LENGTH,
  formatHiringProjectStatus,
  formatPhantomFeesSaved,
  hasPasswordAuthProvider,
  normalizeUiMode,
  readSafeLocalStorage,
  removeSafeLocalStorage,
  validateAndBuildSupportTicketPayload,
  validateGdprDeleteConfirmation,
  writeSafeLocalStorage,
} from "../../src/lib/profileUtilitiesHelpers";
import { BiometricService } from "../../src/services/biometricService";

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Phase D23 — Minor Profile Utilities & Account Settings Hardening", () => {
  describe("normalizeUiMode", () => {
    it("normalizes classic and mobile case-insensitively and falls back safely", () => {
      expect(normalizeUiMode("classic")).toBe("classic");
      expect(normalizeUiMode("  CLASSIC ")).toBe("classic");
      expect(normalizeUiMode("mobile")).toBe("mobile");
      expect(normalizeUiMode("Mobile")).toBe("mobile");
      expect(normalizeUiMode("tablet")).toBe("mobile");
      expect(normalizeUiMode(null)).toBe("mobile");
      expect(normalizeUiMode(undefined, "classic")).toBe("classic");
      expect(normalizeUiMode(123)).toBe("mobile");
    });
  });

  describe("hasPasswordAuthProvider", () => {
    it("distinguishes email/password accounts from federated Google-only accounts", () => {
      expect(hasPasswordAuthProvider([{ providerId: "password" }])).toBe(true);
      expect(
        hasPasswordAuthProvider([
          { providerId: "google.com" },
          { providerId: "password" },
        ])
      ).toBe(true);
      expect(hasPasswordAuthProvider([{ providerId: "google.com" }])).toBe(false);
      expect(hasPasswordAuthProvider([])).toBe(false);
      expect(hasPasswordAuthProvider(null)).toBe(false);
      expect(hasPasswordAuthProvider(undefined)).toBe(false);
    });
  });

  describe("formatPhantomFeesSaved", () => {
    it("formats GBP amounts safely and protects against NaN/strings/negatives", () => {
      expect(formatPhantomFeesSaved(0)).toEqual({
        amount: 0,
        formatted: "£0.00",
        hasSavings: false,
      });
      expect(formatPhantomFeesSaved(125.5)).toEqual({
        amount: 125.5,
        formatted: "£125.50",
        hasSavings: true,
      });
      expect(formatPhantomFeesSaved(1425.756)).toEqual({
        amount: 1425.76,
        formatted: "£1,425.76",
        hasSavings: true,
      });
      expect(formatPhantomFeesSaved("49.9")).toEqual({
        amount: 49.9,
        formatted: "£49.90",
        hasSavings: true,
      });
      expect(formatPhantomFeesSaved(-25)).toEqual({
        amount: 0,
        formatted: "£0.00",
        hasSavings: false,
      });
      expect(formatPhantomFeesSaved(NaN)).toEqual({
        amount: 0,
        formatted: "£0.00",
        hasSavings: false,
      });
      expect(formatPhantomFeesSaved(Infinity)).toEqual({
        amount: 0,
        formatted: "£0.00",
        hasSavings: false,
      });
      expect(formatPhantomFeesSaved(undefined)).toEqual({
        amount: 0,
        formatted: "£0.00",
        hasSavings: false,
      });
      expect(formatPhantomFeesSaved({ bad: true })).toEqual({
        amount: 0,
        formatted: "£0.00",
        hasSavings: false,
      });
    });
  });

  describe("formatHiringProjectStatus", () => {
    it("formats multi-underscore statuses and handles missing/null values safely", () => {
      expect(formatHiringProjectStatus("in_progress")).toEqual({
        normalized: "in_progress",
        label: "in progress",
      });
      expect(formatHiringProjectStatus("awaiting_escrow_release")).toEqual({
        normalized: "awaiting_escrow_release",
        label: "awaiting escrow release",
      });
      expect(formatHiringProjectStatus("  COMPLETED ")).toEqual({
        normalized: "completed",
        label: "completed",
      });
      expect(formatHiringProjectStatus(undefined)).toEqual({
        normalized: "open",
        label: "open",
      });
      expect(formatHiringProjectStatus(null)).toEqual({
        normalized: "open",
        label: "open",
      });
      expect(formatHiringProjectStatus("")).toEqual({
        normalized: "open",
        label: "open",
      });
    });
  });

  describe("validateAndBuildSupportTicketPayload", () => {
    const validIdentity = {
      uid: "trader-uid-123",
      email: "sparky@example.co.uk",
      name: "Sam Sparks",
      role: "tradesperson",
    };

    it("builds a sanitized AnyTrader support_tickets payload with zero admin-protected fields", () => {
      const result = validateAndBuildSupportTicketPayload(
        {
          category: "payments_billing",
          subject: "  Payout   timing\u0007 question  ",
          message: "When does my Stripe Connect payout arrive after milestone release?",
          jobId: "job_987-abc!@#",
        },
        validIdentity
      );

      expect(result.valid).toBe(true);
      expect(result.payload).toBeDefined();
      expect(result.payload?.userId).toBe("trader-uid-123");
      expect(result.payload?.portal).toBe("anytrader");
      expect(result.payload?.category).toBe("payments_billing");
      expect(result.payload?.subject).toBe("Payout timing question");
      expect(result.payload?.jobId).toBe("job_987-abc");
      expect(result.payload?.status).toBe("open");

      // Never sets admin-protected fields guarded by firestore.rules
      expect("priority" in (result.payload || {})).toBe(false);
      expect("adminAssigned" in (result.payload || {})).toBe(false);
      expect("internalNotes" in (result.payload || {})).toBe(false);
    });

    it("falls back unknown categories to 'other' and rejects invalid inputs", () => {
      expect(ALLOWED_SUPPORT_CATEGORIES).toContain("other");

      const fallbackRes = validateAndBuildSupportTicketPayload(
        {
          category: "unknown_category",
          subject: "Help with quote",
          message: "I need assistance editing my submitted quote details.",
        },
        validIdentity
      );
      expect(fallbackRes.valid).toBe(true);
      expect(fallbackRes.payload?.category).toBe("other");

      expect(
        validateAndBuildSupportTicketPayload(
          { subject: "Help with quote", message: "Detailed message here..." },
          { uid: "" }
        ).valid
      ).toBe(false);

      expect(
        validateAndBuildSupportTicketPayload(
          { subject: "Hi", message: "Detailed message with enough characters." },
          validIdentity
        ).valid
      ).toBe(false);

      expect(
        validateAndBuildSupportTicketPayload(
          {
            subject: "a".repeat(MAX_SUPPORT_SUBJECT_LENGTH + 1),
            message: "Detailed message with enough characters.",
          },
          validIdentity
        ).valid
      ).toBe(false);

      expect(
        validateAndBuildSupportTicketPayload(
          { subject: "Valid subject", message: "Too short" },
          validIdentity
        ).valid
      ).toBe(false);

      expect(
        validateAndBuildSupportTicketPayload(
          {
            subject: "Valid subject",
            message: "x".repeat(MAX_SUPPORT_MESSAGE_LENGTH + 1),
          },
          validIdentity
        ).valid
      ).toBe(false);
    });
  });

  describe("validateGdprDeleteConfirmation", () => {
    it("enforces exact DELETE confirmation and trims/caps optional reason", () => {
      expect(validateGdprDeleteConfirmation({ confirmationText: "delete" })).toEqual({
        valid: true,
        confirmationText: "DELETE",
        reason: undefined,
      });

      const withReason = validateGdprDeleteConfirmation({
        confirmationText: "  DELETE ",
        reason: "  Retiring\u0000 from trade " + "x".repeat(300),
      });
      expect(withReason.valid).toBe(true);
      expect(withReason.reason?.length).toBeLessThanOrEqual(MAX_DELETE_REASON_LENGTH);
      expect(withReason.reason).not.toContain("\u0000");

      expect(validateGdprDeleteConfirmation({ confirmationText: "DEL" }).valid).toBe(
        false
      );
      expect(validateGdprDeleteConfirmation({ confirmationText: "" }).valid).toBe(
        false
      );
    });
  });

  describe("Safe localStorage wrappers & BiometricService", () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
    };

    beforeEach(() => {
      store.clear();
      vi.stubGlobal("localStorage", mockStorage);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("enrolls, reads, recovers from malformed JSON, and disables without storing passwords", async () => {
      expect(BiometricService.isEnabled()).toBe(false);
      expect(await BiometricService.enroll("not-an-email")).toBe(false);
      expect(await BiometricService.enroll("  trader@anytrader.co.uk ")).toBe(true);

      expect(BiometricService.isEnabled()).toBe(true);
      const creds = await BiometricService.getCredentials();
      expect(creds).toMatchObject({
        email: "trader@anytrader.co.uk",
      });
      expect("password" in (creds || {})).toBe(false);

      // Raw payload must never contain a password field
      const raw = store.get("anytrader_biometric_credentials") || "";
      expect(raw).not.toContain("password");
      expect(raw).toContain("trader@anytrader.co.uk");

      // Corrupt JSON recovers safely
      store.set("anytrader_biometric_credentials", "{broken-json");
      expect(BiometricService.getCredentials()).toBeNull();

      BiometricService.disable();
      expect(BiometricService.isEnabled()).toBe(false);
    });

    it("never throws when browser localStorage denies access", () => {
      vi.stubGlobal("localStorage", {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("SecurityError");
        },
        removeItem: () => {
          throw new Error("SecurityError");
        },
      });

      expect(readSafeLocalStorage("app_ui_mode")).toBeNull();
      expect(writeSafeLocalStorage("app_ui_mode", "classic")).toBe(false);
      expect(removeSafeLocalStorage("app_ui_mode")).toBe(false);
      expect(BiometricService.isEnabled()).toBe(false);
      expect(() => BiometricService.disable()).not.toThrow();
    });
  });

  describe("Static Regression Guards — Phase D23 Surfaces", () => {
    it("Profile.tsx hardens biometrics, uiMode, Rate App, Help tickets, GDPR, and modals", () => {
      const source = readProjectFile("src/components/Profile.tsx");
      expect(source).toContain("hasPasswordAuthProvider");
      expect(source).toContain("normalizeUiMode");
      expect(source).toContain("readSafeLocalStorage");
      expect(source).toContain("writeSafeLocalStorage");
      expect(source).toContain("<SupportTicketPanel");
      expect(source).toContain('getApiUrl("/api/account/gdpr/export")');
      expect(source).toContain('getApiUrl("/api/account/gdpr/delete-account")');
      expect(source).toContain("validateGdprDeleteConfirmation");
      expect(source).toContain("BiometricService.disable()");
      expect(source).toContain("userGuideDialogRef");
      expect(source).toContain("deleteAccountDialogRef");
      expect(source).toContain("logoutDialogRef");
      expect(source).toContain('aria-label="Toggle Device Quick-Sign-In Preference"');
      expect(source).toContain("handleRateApp");
    });

    it("AppUpdateModal.tsx renders truthful up-to-date state and dialog accessibility", () => {
      const source = readProjectFile("src/components/common/AppUpdateModal.tsx");
      expect(source).toContain("useDialogA11y");
      expect(source).toContain('role="dialog"');
      expect(source).toContain('aria-modal="true"');
      expect(source).toContain("You're on the Latest Version");
      expect(source).toContain("readSafeLocalStorage");
      expect(source).toContain("writeSafeLocalStorage");
    });

    it("SupportTicketPanel.tsx queries owner-scoped support_tickets safely without admin fields", () => {
      const source = readProjectFile("src/components/profile/SupportTicketPanel.tsx");
      expect(source).toContain('collection(db, "support_tickets")');
      expect(source).toContain('where("userId", "==", user.uid)');
      expect(source).toContain("validateAndBuildSupportTicketPayload");
      expect(source).not.toContain("adminAssigned");
      expect(source).not.toContain("internalNotes");
    });

    it("TradesDashboard.tsx & BillingManager.tsx harden phantomFeesSaved and My Hiring Projects", () => {
      const dashboard = readProjectFile("src/components/TradesDashboard.tsx");
      expect(dashboard).toContain("formatPhantomFeesSaved");
      expect(dashboard).toContain("formatHiringProjectStatus");
      expect(dashboard).toContain("aria-expanded={showSavingsInfo}");
      const postedJobsBlock = dashboard.slice(
        dashboard.indexOf("const unsubscribePostedJobs"),
        dashboard.indexOf("const unsubscribeDeals")
      );
      expect(postedJobsBlock).not.toContain("handleFirestoreError");
      expect(postedJobsBlock).toContain("setPostedJobs([])");

      const billing = readProjectFile("src/components/BillingManager.tsx");
      expect(billing).toContain("formatPhantomFeesSaved");
      expect(billing).not.toContain("(profile?.phantomFeesSaved || 0).toFixed(2)");
    });

    it("firestore.rules preserves owner-scoped support_tickets security", () => {
      const rules = readProjectFile("firestore.rules");
      expect(rules).toContain("match /support_tickets/{ticketId}");
      expect(rules).toContain("request.resource.data.userId == request.auth.uid");
      expect(rules).toContain("'adminAssigned', 'priority', 'internalNotes'");
    });
  });
});
