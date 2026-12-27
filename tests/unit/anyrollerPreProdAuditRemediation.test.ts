import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import {
  verifyAndSyncTripCheckoutPayment,
  refundTaxiRidePaymentCommand,
  submitDriverComplianceDocumentCommand,
  reviewDriverComplianceDocumentCommand,
} from "../../src/server/rideLifecycleCommands.ts";
import { executeRateDriverCommand } from "../../src/server/rideOfferDispatch.ts";
import { findExpiredDriverDocuments } from "../../src/server/driverComplianceGuards.ts";
import { BadRequestError, ConflictError, ForbiddenError } from "../../src/server/httpErrors.ts";

function createMockDb(seed: Record<string, Record<string, any>>) {
  const store: Record<string, Record<string, any>> = {};
  for (const [k, v] of Object.entries(seed)) {
    store[k] = JSON.parse(JSON.stringify(v));
  }

  const makeDocRef = (col: string, id: string) => {
    const key = `${col}/${id}`;
    return {
      id,
      _key: key,
      get: async () => ({
        id,
        exists: Object.prototype.hasOwnProperty.call(store, key),
        data: () => (store[key] ? JSON.parse(JSON.stringify(store[key])) : undefined),
      }),
      set: async (data: any, opts?: { merge?: boolean }) => {
        if (opts?.merge && store[key]) {
          store[key] = { ...store[key], ...JSON.parse(JSON.stringify(data)) };
        } else {
          store[key] = JSON.parse(JSON.stringify(data));
        }
      },
      update: async (patch: Record<string, any>) => {
        if (!store[key]) throw new Error(`Missing doc ${key}`);
        for (const [field, val] of Object.entries(patch)) {
          if (field.includes(".")) {
            const [parent, child] = field.split(".");
            store[key][parent] = { ...(store[key][parent] || {}), [child]: val };
          } else {
            store[key][field] = JSON.parse(JSON.stringify(val));
          }
        }
      },
    };
  };

  return {
    _store: store,
    collection: (col: string) => ({
      doc: (id: string) => makeDocRef(col, id),
      add: async (data: any) => {
        const id = `auto_${Object.keys(store).length + 1}`;
        store[`${col}/${id}`] = JSON.parse(JSON.stringify(data));
        return makeDocRef(col, id);
      },
    }),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: any, opts?: any) => ref.set(data, opts),
        update: (ref: any, patch: any) => ref.update(patch),
      };
      return fn(tx);
    },
  };
}

describe("AnyRoller Pre-Production Audit Remediation Suite", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("1. Rejects cross-session payment forgery when Checkout Session lacks metadata.rideId or has wrong type", async () => {
    const db = createMockDb({
      "ride_requests/ride_unpaid_1": {
        passengerId: "pax_1",
        assignedDriverId: "drv_1",
        status: "in_progress",
        paymentStatus: "unpaid",
        finalFare: 25,
      },
    });

    // Attacker supplies a paid £4.99 Emergency Boost session (no metadata.rideId)
    const mockStripeBoost: any = {
      checkout: {
        sessions: {
          retrieve: vi.fn().mockResolvedValue({
            id: "cs_boost_499",
            payment_status: "paid",
            amount_total: 499,
            metadata: { product: "emergency_boost", userId: "pax_1" },
          }),
        },
      },
    };

    await expect(
      verifyAndSyncTripCheckoutPayment({
        db,
        caller: { uid: "pax_1" },
        rideId: "ride_unpaid_1",
        sessionId: "cs_boost_499",
        stripeClient: mockStripeBoost,
      })
    ).rejects.toThrow(ForbiddenError);

    // Attacker supplies a paid session with non-taxi_trip type even if rideId is injected
    const mockStripeWrongType: any = {
      checkout: {
        sessions: {
          retrieve: vi.fn().mockResolvedValue({
            id: "cs_wrong_type",
            payment_status: "paid",
            amount_total: 2500,
            metadata: { rideId: "ride_unpaid_1", type: "subscription_checkout" },
          }),
        },
      },
    };

    await expect(
      verifyAndSyncTripCheckoutPayment({
        db,
        caller: { uid: "pax_1" },
        rideId: "ride_unpaid_1",
        sessionId: "cs_wrong_type",
        stripeClient: mockStripeWrongType,
      })
    ).rejects.toThrow(ForbiddenError);

    expect(db._store["ride_requests/ride_unpaid_1"].paymentStatus).toBe("unpaid");
  });

  it("2. Blocks unauthenticated public receipt lookup with mismatched or missing sessionId", async () => {
    const db = createMockDb({
      "ride_requests/ride_paid_secret": {
        passengerId: "pax_1",
        assignedDriverId: "drv_1",
        status: "completed",
        paymentStatus: "paid",
        stripeSessionId: "cs_real_bound_123",
        finalFare: 42.5,
        totalFarePaid: 47.5,
      },
    });

    await expect(
      verifyAndSyncTripCheckoutPayment({
        db,
        rideId: "ride_paid_secret",
        sessionId: "cs_wrong_guess_999",
        allowPublicReceiptLookup: true,
      })
    ).rejects.toThrow(ForbiddenError);

    await expect(
      verifyAndSyncTripCheckoutPayment({
        db,
        rideId: "ride_paid_secret",
        allowPublicReceiptLookup: true,
      })
    ).rejects.toThrow(ForbiddenError);

    const validReceipt = await verifyAndSyncTripCheckoutPayment({
      db,
      rideId: "ride_paid_secret",
      sessionId: "cs_real_bound_123",
      allowPublicReceiptLookup: true,
    });
    expect(validReceipt.paid).toBe(true);
    expect(validReceipt.totalFarePaid).toBe(47.5);
  });

  it("3. Enforces cumulative partial refund cap, distinct idempotency keys, and admin_audit_logs", async () => {
    const db = createMockDb({
      "ride_requests/ride_partial_refund": {
        passengerId: "pax_1",
        assignedDriverId: "drv_1",
        status: "completed",
        paymentStatus: "paid",
        payoutStatus: "direct_destination_charge",
        payoutTransferred: true,
        stripePaymentIntentId: "pi_partial_100",
        finalFare: 20,
        totalFarePaid: 20,
      },
    });

    let refundIdx = 0;
    const refundCreateSpy = vi.fn().mockImplementation(async (params: any) => {
      refundIdx += 1;
      return { id: `re_part_${refundIdx}`, status: "succeeded", amount: params.amount };
    });
    const mockStripe: any = { refunds: { create: refundCreateSpy } };

    // First partial refund £12 of £20
    const r1 = await refundTaxiRidePaymentCommand({
      db,
      caller: { uid: "admin_fin_1", isAdmin: true, email: "fin@anyroller.test" },
      rideId: "ride_partial_refund",
      stripeClient: mockStripe,
      amountGbp: 12,
    });
    expect(r1.refundedAmountGbp).toBe(12);
    expect(r1.cumulativeRefundedAmountGbp).toBe(12);
    expect(r1.remainingRefundableGbp).toBe(8);
    expect(db._store["ride_requests/ride_partial_refund"].paymentStatus).toBe("partially_refunded");

    // Over-refund attempt (£10 when only £8 remains) MUST be rejected
    await expect(
      refundTaxiRidePaymentCommand({
        db,
        caller: { uid: "admin_fin_1", isAdmin: true },
        rideId: "ride_partial_refund",
        stripeClient: mockStripe,
        amountGbp: 10,
      })
    ).rejects.toThrow(BadRequestError);

    // Second partial refund £8 completes the £20 refund
    const r2 = await refundTaxiRidePaymentCommand({
      db,
      caller: { uid: "admin_fin_1", isAdmin: true },
      rideId: "ride_partial_refund",
      stripeClient: mockStripe,
      amountGbp: 8,
    });
    expect(r2.cumulativeRefundedAmountGbp).toBe(20);
    expect(r2.remainingRefundableGbp).toBe(0);
    expect(db._store["ride_requests/ride_partial_refund"].paymentStatus).toBe("refunded");
    expect(refundCreateSpy).toHaveBeenCalledTimes(2);
    expect(refundCreateSpy.mock.calls[0][1].idempotencyKey).not.toBe(
      refundCreateSpy.mock.calls[1][1].idempotencyKey
    );

    // Third refund attempt must fail with ConflictError
    await expect(
      refundTaxiRidePaymentCommand({
        db,
        caller: { uid: "admin_fin_1", isAdmin: true },
        rideId: "ride_partial_refund",
        stripeClient: mockStripe,
      })
    ).rejects.toThrow(ConflictError);

    expect(db._store["admin_audit_logs/taxi_refund_re_part_1"].action).toBe("TAXI_RIDE_REFUND");
    expect(db._store["admin_audit_logs/taxi_refund_re_part_2"].cumulativeRefundedPence).toBe(2000);
  });

  it("4. Driver document submission rejects fake-url.com and preserves expired status until admin approval", async () => {
    const db = createMockDb({
      "users/drv_expired_1": {
        role: "driver",
        driverApproved: true,
        insuranceExpiry: "2024-01-01",
        verificationDocs: [
          {
            type: "insurance",
            status: "approved",
            expiryDate: "2024-01-01",
            fileUrl: "https://firebasestorage.googleapis.com/v0/b/app/o/users%2Fdrv_expired_1%2Fold.pdf",
          },
        ],
      },
    });

    // Reject fake-url.com
    await expect(
      submitDriverComplianceDocumentCommand({
        db,
        caller: { uid: "drv_expired_1" },
        docType: "insurance",
        fileUrl: "https://fake-url.com/insurance.pdf",
      })
    ).rejects.toThrow(BadRequestError);

    // Reject another user's Firebase Storage path
    await expect(
      submitDriverComplianceDocumentCommand({
        db,
        caller: { uid: "drv_expired_1" },
        docType: "insurance",
        fileUrl: "https://firebasestorage.googleapis.com/v0/b/app/o/users%2Fother_driver%2Fprivate%2Fdoc.pdf",
      })
    ).rejects.toThrow(BadRequestError);

    // Valid Firebase Storage renewal submission keeps existing expired date intact until admin approval
    const submitRes = await submitDriverComplianceDocumentCommand({
      db,
      caller: { uid: "drv_expired_1" },
      docType: "insurance",
      fileUrl: "https://firebasestorage.googleapis.com/v0/b/app/o/users%2Fdrv_expired_1%2Fprivate%2Fdriver_docs%2Fnew_ins.pdf",
      fileName: "new_ins.pdf",
      expiryDate: "2028-06-01",
    });
    expect(submitRes.success).toBe(true);

    // Compliance guard MUST STILL detect the driver as expired prior to admin approval!
    const expiredBeforeApproval = findExpiredDriverDocuments(db._store["users/drv_expired_1"]);
    expect(expiredBeforeApproval.length).toBeGreaterThan(0);

    // Admin approves renewal -> promotes new expiry & clears expired compliance block
    const approveRes = await reviewDriverComplianceDocumentCommand({
      db,
      caller: { uid: "admin_ops_1", isAdmin: true },
      driverId: "drv_expired_1",
      docType: "insurance",
      decision: "approved",
      expiryDate: "2028-06-01",
    });
    expect(approveRes.success).toBe(true);

    const expiredAfterApproval = findExpiredDriverDocuments(db._store["users/drv_expired_1"]);
    expect(expiredAfterApproval).toHaveLength(0);
  });

  it("5. Server-authoritative passenger-to-driver rating enforces ownership, completion, bounds, and 1 review per ride", async () => {
    const db = createMockDb({
      "ride_requests/ride_rate_1": {
        passengerId: "pax_1",
        assignedDriverId: "drv_1",
        status: "completed",
      },
      "ride_requests/ride_pending_2": {
        passengerId: "pax_1",
        assignedDriverId: "drv_1",
        status: "in_progress",
      },
      "users/drv_1": {
        role: "driver",
        driverRating: 5.0,
        driverRatingCount: 1,
      },
    });

    // Non-passenger cannot rate driver
    await expect(
      executeRateDriverCommand({
        db,
        caller: { uid: "stranger_99" },
        rideId: "ride_rate_1",
        rating: 1,
      })
    ).rejects.toThrow(ForbiddenError);

    // Cannot rate before ride completion
    await expect(
      executeRateDriverCommand({
        db,
        caller: { uid: "pax_1" },
        rideId: "ride_pending_2",
        rating: 5,
      })
    ).rejects.toThrow(ConflictError);

    // Out-of-bounds rating rejected
    await expect(
      executeRateDriverCommand({
        db,
        caller: { uid: "pax_1" },
        rideId: "ride_rate_1",
        rating: 99,
      })
    ).rejects.toThrow(BadRequestError);

    // Valid rating succeeds and enforces 14-day cooling off for <= 3 stars
    const rateRes = await executeRateDriverCommand({
      db,
      caller: { uid: "pax_1" },
      rideId: "ride_rate_1",
      rating: 3,
      tags: ["Late"],
      comment: "Took a detour",
    });
    expect(rateRes.success).toBe(true);
    expect(rateRes.driverAverageRating).toBe(4);
    expect(db._store["driver_reviews/ride_rate_1"].rating).toBe(3);

    // Duplicate review for same ride rejected
    await expect(
      executeRateDriverCommand({
        db,
        caller: { uid: "pax_1" },
        rideId: "ride_rate_1",
        rating: 1,
      })
    ).rejects.toThrow(ConflictError);
  });

  it("6. Static verification of hardened AnyRoller Firestore rules, server RBAC, demand-zones, and UI hygiene", () => {
    const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
    const serverSrc = fs.readFileSync(path.resolve("server.ts"), "utf8");
    const driverDocsSrc = fs.readFileSync(path.resolve("src/components/driver/DriverDocuments.tsx"), "utf8");
    const driverTermSrc = fs.readFileSync(path.resolve("src/components/driver/DriverTerminal.tsx"), "utf8");
    const driverEarnSrc = fs.readFileSync(path.resolve("src/components/driver/DriverEarnings.tsx"), "utf8");

    // Firestore rules hardening
    expect(rules).not.toContain("'insuranceExpiry',");
    expect(rules).toContain("!request.resource.data.diff(resource.data).affectedKeys().hasAny(['verificationDocs', 'verificationStatus', 'insuranceExpiry'])");
    expect(rules).toMatch(/match \/driver_reviews\/\{reviewId\}[\s\S]*?allow create: if false;/);
    expect(rules).toMatch(/match \/ride_requests\/\{rideId\}[\s\S]*?allow create: if isPortalMutatingAdmin\('anyroller', 'manage_rides'\);/);
    expect(rules).toContain("affectedKeys().hasOnly(['passengerDeleted', 'stackedDriverDelay'])");
    expect(rules).toMatch(/match \/driver_status\/\{driverId\}[\s\S]*?allow read: if isOwner\(driverId\) \|\| isPortalAdmin\('anyroller'\);/);

    const syncEngineSrc = fs.readFileSync(path.resolve("src/server/anyrollerTerminalSync.ts"), "utf8");

    // Server hardening
    expect(serverSrc).toContain('requireAdminTier("financial_operator", "issuing taxi ride refunds")');
    expect(serverSrc).toContain("computeLiveDemandZonesAndSurge");
    expect(syncEngineSrc).toContain("lat: gridLat, lng: gridLng");
    expect(syncEngineSrc).toContain("if (spot.rideCount >= 2)");
    expect(serverSrc).toContain('"/api/rides/rate-driver"');
    expect(serverSrc).toContain('"/api/driver/documents/submit"');
    expect(serverSrc).toContain('"/api/admin/driver-documents/review"');

    // UI hygiene & locked Driver Terminal HUD preservation
    expect(driverDocsSrc).not.toContain("fake-url.com");
    expect(driverDocsSrc).not.toContain("YT68 XYZ");
    expect(driverTermSrc).not.toContain("nearby Huddersfield of the map");
    expect(driverTermSrc).toContain("openSafeExternalUrl(built.url)");
    const safeUrlSrc = fs.readFileSync(path.resolve("src/lib/safeExternalUrl.ts"), "utf8");
    expect(safeUrlSrc).toContain("noopener,noreferrer");
    // Verify locked HUD styling was NOT modified
    expect(driverTermSrc).toContain("text-[#2563EB]");
    expect(driverTermSrc).toContain("drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]");
    // Verify CSV formula neutralization & URL cleanup
    expect(driverEarnSrc).toContain("escapeCsvCell");
    expect(driverEarnSrc).toContain("URL.revokeObjectURL");
  });
});
