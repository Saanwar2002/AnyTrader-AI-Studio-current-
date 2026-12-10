import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_DRIVER_EXPENSE_CATEGORIES,
  MAX_DRIVER_EXPENSE_AMOUNT_GBP,
  MAX_DRIVER_EXPENSE_NOTES_LENGTH,
  MAX_DRIVER_EXPENSE_RECEIPT_URL_LENGTH,
  MAX_DRIVER_RECEIPT_FILE_BYTES,
  validateDriverExpenseInput,
  validateDriverReceiptFile,
} from "../../src/lib/driverExpenseValidation";
import {
  evaluateDriverBookkeepingAccess,
  isDriverGoldActive,
} from "../../src/lib/driverPricingAndBookkeeping";
import { buildSubscriptionLifecyclePatch } from "../../src/server/subscriptionLifecycle";
import { resolveVerifiedSubscriptionTarget } from "../../src/server/stripeSubscriptionGuards";

const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");

describe("AnyRoller Phase 5 — Settlements, Monetization, Expenses & CorporatePortal (R5-01 & R5-02)", () => {
  describe("R5-01(a): Driver expense & receipt validation parity with firestore.rules:1005-1035", () => {
    it("accepts valid categories, amounts, ISO dates, notes, and safe receipt URLs", () => {
      for (const category of ALLOWED_DRIVER_EXPENSE_CATEGORIES) {
        const res = validateDriverExpenseInput({
          amount: "42.555",
          category,
          date: "2026-10-15",
          notes: "  Shell V-Power Diesel  ",
          receiptUrl: "https://storage.googleapis.com/anytrader/receipt.jpg",
          receiptStoragePath: "users/drv1/private/driver_receipts/123_receipt.jpg",
        });
        expect(res.valid).toBe(true);
        if (res.valid && res.payload) {
          expect(res.payload.amount).toBe(42.56);
          expect(res.payload.category).toBe(category);
          expect(res.payload.date).toBe("2026-10-15");
          expect(res.payload.notes).toBe("Shell V-Power Diesel");
        }
      }
    });

    it("rejects out-of-range amounts, disallowed categories, invalid dates, and oversized receipt URLs", () => {
      expect(
        validateDriverExpenseInput({ amount: 0, category: "Fuel", date: "2026-10-15" }).valid
      ).toBe(false);
      expect(
        validateDriverExpenseInput({
          amount: MAX_DRIVER_EXPENSE_AMOUNT_GBP + 0.01,
          category: "Fuel",
          date: "2026-10-15",
        }).valid
      ).toBe(false);
      expect(
        validateDriverExpenseInput({ amount: 20, category: "Repairs", date: "2026-10-15" }).valid
      ).toBe(false);
      expect(
        validateDriverExpenseInput({ amount: 20, category: "Fuel", date: "2026-02-31" }).valid
      ).toBe(false);
      expect(
        validateDriverExpenseInput({ amount: 20, category: "Fuel", date: "2026" }).valid
      ).toBe(false);
      expect(
        validateDriverExpenseInput({
          amount: 20,
          category: "Fuel",
          date: "2026-10-15",
          receiptUrl: "x".repeat(MAX_DRIVER_EXPENSE_RECEIPT_URL_LENGTH + 1),
        }).valid
      ).toBe(false);
    });

    it("clamps notes to 500 chars and strips undefined optional keys", () => {
      const res = validateDriverExpenseInput({
        amount: 15,
        category: "Tolls",
        date: "2026-10-15",
        notes: "A".repeat(MAX_DRIVER_EXPENSE_NOTES_LENGTH + 50),
      });
      expect(res.valid).toBe(true);
      if (res.valid && res.payload) {
        expect(res.payload.notes.length).toBe(MAX_DRIVER_EXPENSE_NOTES_LENGTH);
        expect("receiptUrl" in res.payload).toBe(false);
        expect("receiptStoragePath" in res.payload).toBe(false);
      }
    });

    it("accepts safe raster receipt images and rejects SVGs, HTML, and >5MB files", () => {
      expect(validateDriverReceiptFile({ size: 250_000, type: "image/jpeg", name: "r.jpg" }).valid).toBe(true);
      expect(validateDriverReceiptFile({ size: 250_000, type: "image/png", name: "r.png" }).valid).toBe(true);
      expect(validateDriverReceiptFile({ size: 250_000, type: "image/webp", name: "r.webp" }).valid).toBe(true);
      expect(validateDriverReceiptFile({ size: 250_000, type: "image/heic", name: "r.heic" }).valid).toBe(true);

      expect(validateDriverReceiptFile({ size: 1024, type: "image/svg+xml", name: "x.svg" }).valid).toBe(false);
      expect(validateDriverReceiptFile({ size: 1024, type: "text/html", name: "x.html" }).valid).toBe(false);
      expect(validateDriverReceiptFile({ size: MAX_DRIVER_RECEIPT_FILE_BYTES + 1, type: "image/jpeg", name: "big.jpg" }).valid).toBe(false);
      expect(validateDriverReceiptFile({ size: 0, type: "image/jpeg", name: "empty.jpg" }).valid).toBe(false);
    });
  });

  describe("R5-01(b): Driver Gold & Bookkeeping subscription lifecycle & grace-state parity", () => {
    it("retains Gold & Bookkeeping access during cancel_at_period_end grace period and revokes on canceled", () => {
      const graceGoldPatch = buildSubscriptionLifecyclePatch("gold_driver", {
        status: "active",
        cancel_at_period_end: true,
        current_period_end: Math.floor(Date.now() / 1000) + 86400 * 15,
      });
      const graceDriver = {
        driverSubscriptionId: "sub_gold_1",
        ...graceGoldPatch,
      };
      expect(isDriverGoldActive(graceDriver)).toBe(true);
      expect(evaluateDriverBookkeepingAccess(graceDriver).accessSource).toBe("gold_driver_included");

      const pastDueGoldPatch = buildSubscriptionLifecyclePatch("gold_driver", {
        status: "past_due",
        cancel_at_period_end: false,
      });
      const pastDueDriver = {
        driverSubscriptionId: "sub_gold_1",
        isGoldDriver: true,
        ...pastDueGoldPatch,
      };
      expect(isDriverGoldActive(pastDueDriver)).toBe(false);
      expect(evaluateDriverBookkeepingAccess(pastDueDriver).isEntitled).toBe(false);

      const canceledGoldPatch = buildSubscriptionLifecyclePatch(
        "gold_driver",
        { status: "canceled", cancel_at_period_end: false },
        true
      );
      const expiredDriver = {
        driverSubscriptionId: "sub_gold_1",
        ...canceledGoldPatch,
      };
      expect(isDriverGoldActive(expiredDriver)).toBe(false);
      expect(evaluateDriverBookkeepingAccess(expiredDriver).isEntitled).toBe(false);
    });

    it("supports driver_bookkeeping standalone cancel/reactivate targeting and rejects terminal subscriptions", () => {
      const target = resolveVerifiedSubscriptionTarget({
        userData: {
          driverBookkeepingSubscriptionId: "sub_bk_123",
          driverBookkeepingSubscriptionStatus: "active",
          driverBookkeepingCancelAtPeriodEnd: false,
          hasDriverBookkeepingAddon: true,
        },
        requestedType: "driver_bookkeeping",
        action: "cancel",
      });
      expect(target.subscriptionType).toBe("driver_bookkeeping");
      expect(target.subscriptionId).toBe("sub_bk_123");

      expect(() =>
        resolveVerifiedSubscriptionTarget({
          userData: {
            driverBookkeepingSubscriptionId: "sub_bk_123",
            driverBookkeepingSubscriptionStatus: "canceled",
            hasDriverBookkeepingAddon: false,
          },
          requestedType: "driver_bookkeeping",
          action: "reactivate",
        })
      ).toThrow(/terminal/i);
    });
  });

  describe("R5-01(c): Static regression guards across DriverEarnings, DriverExpenses, and PlatformFeeSuccess", () => {
    it("sends zero client unit_amount payloads, bounds historical queries, removes fabricated +12% badge, and validates Stripe redirects", () => {
      const earningsSrc = readRepoFile("src/components/driver/DriverEarnings.tsx");
      const expensesSrc = readRepoFile("src/components/driver/DriverExpenses.tsx");
      const feeSuccessSrc = readRepoFile("src/components/driver/PlatformFeeSuccess.tsx");

      expect(earningsSrc).not.toContain("unit_amount");
      expect(expensesSrc).not.toContain("unit_amount");
      expect(earningsSrc).not.toContain(">+12%<");
      expect(earningsSrc).toContain("limit(500)");
      expect(earningsSrc).toContain("isTrustedStripeOrAppRedirectUrl(");
      expect(expensesSrc).toContain("isTrustedStripeOrAppRedirectUrl(");
      expect(expensesSrc).toContain("validateDriverReceiptFile");
      expect(expensesSrc).toContain("validateDriverExpenseInput");
      expect(expensesSrc).toContain("updatedAt: serverTimestamp()");
      expect(feeSuccessSrc).toContain("isRefreshing");
      expect(feeSuccessSrc).toContain("setCheckedAt");
      expect(feeSuccessSrc).toContain("maxPendingPlatformFeesGbp");
    });
  });

  describe("R5-02: AnyRoller CorporatePortal dead mock removal & CTA", () => {
    it("removes all dead corporate mock datasets and includes Return to Book a Ride CTA", () => {
      const portalSrc = readRepoFile("src/components/anyroller/CorporatePortal.tsx");
      expect(portalSrc).not.toContain("_CorporatePortalPreviewDisabled");
      expect(portalSrc).not.toContain("initialDepartments");
      expect(portalSrc).not.toContain("initialActiveRides");
      expect(portalSrc).not.toContain("Eleanor Vance");
      expect(portalSrc).toContain("Return to Book a Ride");
      expect(portalSrc).toContain('navigate("/book-ride")');
    });
  });
});
