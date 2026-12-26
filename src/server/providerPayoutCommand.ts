/**
 * SERVER-AUTHORITATIVE PROVIDER PAYOUT COMMAND (AT-PAY-09 + Audit AT-01, AT-02)
 * Shared by both AnyTrader tradespeople and AnyRoller drivers.
 * Enforces:
 * - Mandatory durable Idempotency-Key (replays return cached result; mismatched payloads throw 409)
 * - Transactional per-provider payout lock with TTL lease AND unresolved-operation barrier (AT-01)
 * - Exact resolvedAmountPence persisted BEFORE calling Stripe; uncertain timeouts transition to
 *   `reconciliation_required` (blocking fresh keys) while definite Stripe rejections clear the barrier
 * - Stripe lookup reconciliation (`lookupExistingStripePayout`) on same-key retry after write failure
 * - Version + lease-token guarded finalizer (`finalizeProviderPayoutWithVersionGuard`) fencing stale workers (AT-02)
 * - Background stale payout reconciler (`reconcileStaleProviderPayoutsCommand`) with >15m alerting (AT-02)
 */

import * as admin from "firebase-admin";
import * as crypto from "crypto";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from "./httpErrors.ts";
import { domainEvents } from "./domainEvents.ts";

function serverTimestampOrNow(): any {
  try {
    return admin.firestore.FieldValue.serverTimestamp();
  } catch {
    return new Date().toISOString();
  }
}

function hashIdempotencyKey(key: string): string {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 32);
}

export interface ExecuteProviderPayoutInput {
  db: any;
  stripe: any | null;
  authUid: string;
  idempotencyKey?: string | null;
  amountGbp?: unknown;
  isMockDisallowed?: boolean;
  nowMs?: number;
}

export interface ExecuteProviderPayoutResult {
  success: true;
  payout: Record<string, any>;
  idempotentReplay?: boolean;
  mock?: boolean;
}

export interface ReconcileStalePayoutsResult {
  success: true;
  inspectedCount: number;
  reconciledCompletedCount: number;
  clearedNeverSubmittedCount: number;
  escalatedManualReviewCount: number;
  stillPendingCount: number;
  failedCount: number;
  alerts: Array<{
    idemDocId: string;
    authUid: string;
    operationId: string;
    ageMinutes: number;
    reason: string;
  }>;
  errors: string[];
}

const PAYOUT_LOCK_TTL_MS = 60 * 1000; // 60-second active lease
const STALE_ALERT_THRESHOLD_MS = 15 * 60 * 1000; // 15-minute operator alert threshold

/**
 * AT-01: Classifies whether a Stripe payout error is a DEFINITE rejection (guaranteed not created)
 * versus an uncertain network/timeout/5xx error (payout may have been accepted by Stripe).
 */
export function isDefiniteStripePayoutRejection(err: any): boolean {
  if (!err || typeof err !== "object") return false;
  if (
    err instanceof BadRequestError ||
    err instanceof ForbiddenError ||
    err instanceof NotFoundError
  ) {
    return true;
  }

  const errCode = String(err.code || "").toLowerCase();
  const errType = String(err.type || "").toLowerCase();
  const statusCode = Number(err.statusCode ?? err.status ?? 0);

  // Network / timeout / server errors are ALWAYS uncertain
  if (
    ["etimedout", "econnreset", "econnrefused", "enotfound", "epipe", "econnaborted", "abort_err"].includes(errCode) ||
    errType.includes("connection") ||
    errType.includes("apierror") ||
    statusCode >= 500 ||
    statusCode === 429 ||
    statusCode === 408
  ) {
    return false;
  }

  // Definite Stripe 4xx client rejections (excluding 408/409/429)
  if (
    (statusCode >= 400 && statusCode < 500 && statusCode !== 409) ||
    errType === "stripeinvalidrequesterror" ||
    errType === "stripecarderror" ||
    errType === "stripeauthenticationerror" ||
    errType === "stripepermissionerror" ||
    [
      "balance_insufficient",
      "payouts_not_allowed",
      "account_invalid",
      "invalid_request_error",
      "amount_too_small",
      "amount_too_large",
    ].includes(errCode)
  ) {
    return true;
  }

  return false;
}

function sanitizeStripePayout(payout: any): Record<string, any> {
  return {
    id: payout.id,
    amount: payout.amount,
    currency: payout.currency || "gbp",
    status: payout.status || "pending",
    arrival_date: payout.arrival_date ?? null,
  };
}

/**
 * AT-01 / AT-02: Looks up an existing Stripe payout matching operationId / idempotencyKeyHash / idempotencyKey
 * on the connected Stripe account to reconcile after an uncertain timeout or completion write failure.
 */
export async function lookupExistingStripePayout(params: {
  stripe: any;
  stripeAccountId: string;
  operationId?: string | null;
  idempotencyKeyHash?: string | null;
  idempotencyKey?: string | null;
  authUid?: string | null;
}): Promise<Record<string, any> | null> {
  const { stripe, stripeAccountId, operationId, idempotencyKeyHash, idempotencyKey, authUid } = params;
  if (!stripe?.payouts?.list || !stripeAccountId) return null;

  try {
    const listed = await stripe.payouts.list(
      { limit: 25 },
      { stripeAccount: stripeAccountId }
    );
    const items: any[] = Array.isArray(listed?.data) ? listed.data : [];
    for (const p of items) {
      const md = p?.metadata || {};
      const matchesOp = Boolean(operationId && md.operationId && md.operationId === operationId);
      const matchesKeyHash = Boolean(
        idempotencyKeyHash && md.idempotencyKeyHash && md.idempotencyKeyHash === idempotencyKeyHash
      );
      const matchesRawKey = Boolean(
        idempotencyKey && md.idempotencyKey && md.idempotencyKey === idempotencyKey
      );
      const ownerMatches =
        !authUid ||
        !md.userId && !md.providerId ||
        md.userId === authUid ||
        md.providerId === authUid;

      if (ownerMatches && (matchesOp || matchesKeyHash || matchesRawKey)) {
        return sanitizeStripePayout(p);
      }
    }
  } catch (err) {
    console.warn("[ProviderPayout] Stripe lookup failed during reconciliation:", err);
  }
  return null;
}

/**
 * AT-02: Version + lease-token guarded finalizer.
 * Atomically transitions an idempotency document ONLY when the caller still holds the expected
 * `(version, leaseToken)` pair, preventing a slow/stale worker from clobbering a reconciled or
 * successor record.
 */
export async function finalizeProviderPayoutWithVersionGuard(params: {
  db: any;
  authUid: string;
  idemDocId: string;
  expectedVersion: number;
  expectedLeaseToken: string;
  nextStatus: "completed" | "rejected" | "reconciliation_required" | "manual_review_required" | "failed";
  patch?: Record<string, any>;
  clearActiveLock?: boolean;
  clearUnresolvedBarrier?: boolean;
  nowMs?: number;
}): Promise<{ applied: boolean; reason?: string; currentStatus?: string; nextVersion?: number }> {
  const {
    db,
    authUid,
    idemDocId,
    expectedVersion,
    expectedLeaseToken,
    nextStatus,
    patch = {},
    clearActiveLock = true,
    clearUnresolvedBarrier = false,
    nowMs = Date.now(),
  } = params;

  const idemRef = db.collection("provider_payout_idempotency").doc(idemDocId);
  const lockRef = db.collection("provider_payout_locks").doc(authUid);

  return await db.runTransaction(async (tx: any) => {
    const [idemSnap, lockSnap] = await Promise.all([tx.get(idemRef), tx.get(lockRef)]);
    if (!idemSnap.exists) {
      return { applied: false, reason: "idempotency_doc_missing" };
    }
    const current = idemSnap.data() || {};
    const currentVersion = Number(current.version ?? 1);
    const currentLease = String(current.leaseToken ?? current.lockToken ?? "");

    if (currentVersion !== expectedVersion || currentLease !== expectedLeaseToken) {
      return {
        applied: false,
        reason: "version_or_lease_mismatch",
        currentStatus: String(current.status || ""),
      };
    }

    const nextVersion = currentVersion + 1;
    tx.set(
      idemRef,
      {
        ...patch,
        status: nextStatus,
        version: nextVersion,
        updatedAtMs: nowMs,
        updatedAt: serverTimestampOrNow(),
      },
      { merge: true }
    );

    if (lockSnap.exists) {
      const lockData = lockSnap.data() || {};
      const lockPatch: Record<string, any> = {};
      const lockOwnsLease =
        lockData.lockToken === expectedLeaseToken ||
        lockData.leaseToken === expectedLeaseToken ||
        lockData.activeOperationId === current.operationId;

      if (clearActiveLock && lockOwnsLease) {
        lockPatch.active = false;
        lockPatch.lockToken = null;
        lockPatch.leaseToken = null;
        lockPatch.activeOperationId = null;
        lockPatch.releasedAtMs = nowMs;
      }

      if (
        clearUnresolvedBarrier &&
        (lockData.unresolvedOperationId === current.operationId ||
          lockData.unresolvedOperationId === idemDocId ||
          lockData.unresolvedIdemDocId === idemDocId)
      ) {
        lockPatch.unresolvedOperationId = null;
        lockPatch.unresolvedIdemDocId = null;
      }

      if (Object.keys(lockPatch).length > 0) {
        lockPatch.updatedAt = serverTimestampOrNow();
        tx.set(lockRef, lockPatch, { merge: true });
      }
    }

    return { applied: true, nextVersion };
  });
}

export async function executeProviderPayoutCommand({
  db,
  stripe,
  authUid,
  idempotencyKey,
  amountGbp,
  isMockDisallowed = process.env.NODE_ENV === "production" || process.env.ALLOW_MOCK_PAYMENTS !== "true",
  nowMs = Date.now(),
}: ExecuteProviderPayoutInput): Promise<ExecuteProviderPayoutResult> {
  if (!db) throw new BadRequestError("Database not connected");
  if (!authUid) throw new ForbiddenError("Authentication required");

  const cleanKey = typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";
  if (cleanKey.length < 8) {
    throw new BadRequestError(
      "A durable Idempotency-Key header (minimum 8 characters) is required for provider payout requests."
    );
  }

  let requestedAmountPence: number | null = null;
  if (amountGbp !== undefined && amountGbp !== null && amountGbp !== "") {
    const parsedGbp = Number(amountGbp);
    if (!Number.isFinite(parsedGbp) || parsedGbp <= 0) {
      throw new BadRequestError("Requested payout amount must be a positive GBP amount.");
    }
    requestedAmountPence = Math.round(parsedGbp * 100);
    if (requestedAmountPence < 100) {
      throw new BadRequestError("Minimum payout request is £1.00.");
    }
  }

  const requestFingerprint = requestedAmountPence !== null ? `pence:${requestedAmountPence}` : "full_available";
  const keyHash = hashIdempotencyKey(cleanKey);
  const idemDocId = `${authUid}__${keyHash}`;
  const idemRef = db.collection("provider_payout_idempotency").doc(idemDocId);
  const lockRef = db.collection("provider_payout_locks").doc(authUid);
  const userRef = db.collection("users").doc(authUid);
  const leaseToken = crypto.randomUUID();

  let stripeAccountId = "";
  let operationId = `op_${keyHash.slice(0, 16)}_${crypto.randomBytes(4).toString("hex")}`;
  let currentVersion = 1;
  let cachedReplayResult: ExecuteProviderPayoutResult | null = null;
  let needsReconciliationLookup = false;
  let existingOperationId: string | null = null;

  await db.runTransaction(async (tx: any) => {
    const [userDoc, idemDoc, lockDoc] = await Promise.all([
      tx.get(userRef),
      tx.get(idemRef),
      tx.get(lockRef),
    ]);

    if (!userDoc.exists) {
      throw new NotFoundError("User not found");
    }

    const userData = userDoc.data() || {};
    if (
      userData.isSuspended === true ||
      userData.isFrozen === true ||
      userData.banned === true ||
      userData.payoutsFrozenByChargeback === true ||
      userData.payoutFrozen === true
    ) {
      throw new ForbiddenError("Payouts are currently frozen on your account. Please contact support.");
    }

    stripeAccountId = String(userData.stripeAccountId || "").trim();
    if (!stripeAccountId) {
      throw new BadRequestError("No Stripe account connected");
    }

    const lockData = lockDoc.exists ? lockDoc.data() || {} : {};
    const unresolvedOp = lockData.unresolvedOperationId || null;

    if (idemDoc.exists) {
      const idemData = idemDoc.data() || {};
      if (idemData.requestFingerprint && idemData.requestFingerprint !== requestFingerprint) {
        throw new ConflictError(
          "Idempotency-Key was already used with a different payout amount."
        );
      }
      if (idemData.status === "completed" && idemData.payout) {
        cachedReplayResult = {
          success: true,
          idempotentReplay: true,
          mock: Boolean(idemData.mock),
          payout: idemData.payout,
        };
        return;
      }

      // AT-01: Same-key retry on a reconciliation_required or stale/completed-write-failed attempt
      // acquires a new lease + increments version and reconciles via Stripe lookup BEFORE creating anything
      if (
        idemData.status === "reconciliation_required" ||
        (idemData.status === "in_progress" &&
          (Number(idemData.leaseExpiresAtMs || 0) <= nowMs || Boolean(idemData.stripeSubmittedAtMs)))
      ) {
        existingOperationId = String(idemData.operationId || operationId);
        operationId = existingOperationId;
        currentVersion = Number(idemData.version || 1) + 1;
        needsReconciliationLookup = true;

        tx.set(
          idemRef,
          {
            version: currentVersion,
            leaseToken,
            lockToken: leaseToken,
            leaseExpiresAtMs: nowMs + PAYOUT_LOCK_TTL_MS,
            updatedAtMs: nowMs,
            updatedAt: serverTimestampOrNow(),
          },
          { merge: true }
        );
        tx.set(
          lockRef,
          {
            active: true,
            lockToken: leaseToken,
            leaseToken,
            authUid,
            activeOperationId: operationId,
            unresolvedOperationId: operationId,
            unresolvedIdemDocId: idemDocId,
            startedAtMs: nowMs,
            expiresAtMs: nowMs + PAYOUT_LOCK_TTL_MS,
            updatedAt: serverTimestampOrNow(),
          },
          { merge: true }
        );
        return;
      }

      if (idemData.status === "in_progress") {
        throw new ConflictError("A payout request with this Idempotency-Key is already in progress.");
      }
      if (idemData.status === "manual_review_required") {
        throw new ConflictError(
          "This payout requires manual reconciliation before retrying. Please contact support."
        );
      }
      if (idemData.status === "failed" || idemData.status === "rejected") {
        throw new ConflictError(
          "The previous payout attempt using this Idempotency-Key failed. Please generate a new Idempotency-Key to retry."
        );
      }
    }

    // AT-01: Block ANY fresh Idempotency-Key while an unresolved payout barrier exists for this provider!
    if (unresolvedOp) {
      throw new ConflictError(
        "An unresolved payout attempt is awaiting reconciliation for your account. Please retry with the original Idempotency-Key or wait for reconciliation."
      );
    }

    if (lockDoc.exists && lockData.active === true && Number(lockData.expiresAtMs || 0) > nowMs) {
      throw new ConflictError(
        "Another payout request is currently being processed for your account. Please wait a moment and try again."
      );
    }

    currentVersion = 1;
    tx.set(lockRef, {
      active: true,
      lockToken: leaseToken,
      leaseToken,
      authUid,
      activeOperationId: operationId,
      unresolvedOperationId: operationId,
      unresolvedIdemDocId: idemDocId,
      idempotencyKeyHash: keyHash,
      startedAtMs: nowMs,
      expiresAtMs: nowMs + PAYOUT_LOCK_TTL_MS,
      updatedAt: serverTimestampOrNow(),
    });

    tx.set(idemRef, {
      operationId,
      authUid,
      stripeAccountId,
      idempotencyKey: cleanKey,
      idempotencyKeyHash: keyHash,
      requestFingerprint,
      requestedAmountPence,
      resolvedAmountPence: requestedAmountPence,
      stripeSubmittedAtMs: null,
      status: "in_progress",
      version: currentVersion,
      lockToken: leaseToken,
      leaseToken,
      leaseExpiresAtMs: nowMs + PAYOUT_LOCK_TTL_MS,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      createdAt: serverTimestampOrNow(),
      updatedAt: serverTimestampOrNow(),
    });
  });

  if (cachedReplayResult) {
    return cachedReplayResult;
  }

  // AT-01: If retrying an uncertain / reconciliation_required attempt with the SAME key, check Stripe FIRST!
  if (needsReconciliationLookup && stripe && !stripeAccountId.startsWith("acct_mock_")) {
    const existingPayout = await lookupExistingStripePayout({
      stripe,
      stripeAccountId,
      operationId: existingOperationId || operationId,
      idempotencyKeyHash: keyHash,
      idempotencyKey: cleanKey,
      authUid,
    });

    if (existingPayout) {
      await finalizeProviderPayoutWithVersionGuard({
        db,
        authUid,
        idemDocId,
        expectedVersion: currentVersion,
        expectedLeaseToken: leaseToken,
        nextStatus: "completed",
        patch: {
          mock: false,
          payoutId: existingPayout.id,
          payout: existingPayout,
          reconciledOnRetry: true,
          completedAt: serverTimestampOrNow(),
        },
        clearActiveLock: true,
        clearUnresolvedBarrier: true,
        nowMs: Date.now(),
      });
      return {
        success: true,
        idempotentReplay: true,
        mock: false,
        payout: existingPayout,
      };
    }

    // Still uncertain on Stripe — keep barrier intact and surface explicit 503 reconciliation error
    await finalizeProviderPayoutWithVersionGuard({
      db,
      authUid,
      idemDocId,
      expectedVersion: currentVersion,
      expectedLeaseToken: leaseToken,
      nextStatus: "reconciliation_required",
      patch: {
        errorMessage: "Stripe payout status remains uncertain; awaiting reconciliation.",
      },
      clearActiveLock: true,
      clearUnresolvedBarrier: false,
      nowMs: Date.now(),
    });
    throw new ServiceUnavailableError(
      "Your previous payout request status could not be confirmed with Stripe and is queued for reconciliation."
    );
  }

  let stripeSubmitted = false;
  let stripeAcceptedPayout: Record<string, any> | null = null;

  try {
    if (stripeAccountId.startsWith("acct_mock_")) {
      if (isMockDisallowed) {
        throw new BadRequestError("Payouts cannot be requested for mock Stripe accounts in live environments.");
      }
      const mockPayout = {
        id: `po_mock_${keyHash.slice(0, 12)}`,
        amount: requestedAmountPence ?? 5000,
        currency: "gbp",
        status: "in_transit",
      };
      await finalizeProviderPayoutWithVersionGuard({
        db,
        authUid,
        idemDocId,
        expectedVersion: currentVersion,
        expectedLeaseToken: leaseToken,
        nextStatus: "completed",
        patch: {
          mock: true,
          payoutId: mockPayout.id,
          resolvedAmountPence: mockPayout.amount,
          payout: mockPayout,
          completedAt: serverTimestampOrNow(),
        },
        clearActiveLock: true,
        clearUnresolvedBarrier: true,
        nowMs: Date.now(),
      });
      return { success: true, mock: true, payout: mockPayout };
    }

    if (!stripe) {
      if (isMockDisallowed) {
        throw new ServiceUnavailableError("Stripe payout service is unavailable: Gateway is unconfigured.");
      }
      const mockPayout = {
        id: `po_mock_${keyHash.slice(0, 12)}`,
        amount: requestedAmountPence ?? 5000,
        currency: "gbp",
        status: "in_transit",
      };
      await finalizeProviderPayoutWithVersionGuard({
        db,
        authUid,
        idemDocId,
        expectedVersion: currentVersion,
        expectedLeaseToken: leaseToken,
        nextStatus: "completed",
        patch: {
          mock: true,
          payoutId: mockPayout.id,
          resolvedAmountPence: mockPayout.amount,
          payout: mockPayout,
          completedAt: serverTimestampOrNow(),
        },
        clearActiveLock: true,
        clearUnresolvedBarrier: true,
        nowMs: Date.now(),
      });
      return { success: true, mock: true, payout: mockPayout };
    }

    const balance = await stripe.balance.retrieve({
      stripeAccount: stripeAccountId,
    });

    const available =
      balance?.available?.find((b: any) => String(b.currency).toLowerCase() === "gbp")?.amount || 0;
    if (available <= 0) {
      throw new BadRequestError("No available balance for payout");
    }

    const payoutAmountPence = requestedAmountPence !== null ? requestedAmountPence : available;
    if (payoutAmountPence > available) {
      throw new BadRequestError(
        `Requested payout (${(payoutAmountPence / 100).toFixed(2)}) exceeds available balance (${(available / 100).toFixed(2)})`
      );
    }

    const stripeIdempotencyKey = `provider-payout:${authUid}:${keyHash}`;
    const submitTimestampMs = Date.now();

    // AT-01: Persist resolvedAmountPence & stripeSubmittedAtMs durably BEFORE invoking stripe.payouts.create
    await idemRef.set(
      {
        resolvedAmountPence: payoutAmountPence,
        stripeIdempotencyKey,
        stripeSubmittedAtMs: submitTimestampMs,
        updatedAtMs: submitTimestampMs,
        updatedAt: serverTimestampOrNow(),
      },
      { merge: true }
    );
    stripeSubmitted = true;

    const payout = await stripe.payouts.create(
      {
        amount: payoutAmountPence,
        currency: "gbp",
        metadata: {
          userId: authUid,
          providerId: authUid,
          operationId,
          idempotencyKey: cleanKey,
          idempotencyKeyHash: keyHash,
        },
      },
      {
        stripeAccount: stripeAccountId,
        idempotencyKey: stripeIdempotencyKey,
      }
    );

    const sanitizedPayout = sanitizeStripePayout(payout);
    stripeAcceptedPayout = sanitizedPayout;

    const finalized = await finalizeProviderPayoutWithVersionGuard({
      db,
      authUid,
      idemDocId,
      expectedVersion: currentVersion,
      expectedLeaseToken: leaseToken,
      nextStatus: "completed",
      patch: {
        mock: false,
        payoutId: sanitizedPayout.id,
        payoutAmountPence,
        resolvedAmountPence: payoutAmountPence,
        stripeIdempotencyKey,
        payout: sanitizedPayout,
        completedAt: serverTimestampOrNow(),
      },
      clearActiveLock: true,
      clearUnresolvedBarrier: true,
      nowMs: Date.now(),
    });

    if (!finalized.applied) {
      throw new ConflictError("Payout state was modified concurrently by a reconciler; please refresh.");
    }

    await domainEvents.dispatch(
      "PROVIDER_PAYOUT_INITIATED",
      sanitizedPayout.id,
      authUid,
      {
        amount: payoutAmountPence,
        currency: "gbp",
        idempotencyKeyHash: keyHash,
        operationId,
      },
      undefined,
      db
    );

    return {
      success: true,
      payout: sanitizedPayout,
    };
  } catch (err: any) {
    const errMsg = String(err?.message || "Payout failed").slice(0, 300);

    // AT-01: Post-Stripe-acceptance write failure OR uncertain Stripe error -> reconciliation_required (KEEP BARRIER!)
    if (stripeAcceptedPayout || (stripeSubmitted && !isDefiniteStripePayoutRejection(err))) {
      try {
        await finalizeProviderPayoutWithVersionGuard({
          db,
          authUid,
          idemDocId,
          expectedVersion: currentVersion,
          expectedLeaseToken: leaseToken,
          nextStatus: "reconciliation_required",
          patch: {
            errorMessage: errMsg,
            ...(stripeAcceptedPayout
              ? { payoutId: stripeAcceptedPayout.id, payout: stripeAcceptedPayout }
              : {}),
            reconciliationRequiredAt: serverTimestampOrNow(),
          },
          clearActiveLock: true,
          clearUnresolvedBarrier: false, // KEEP BARRIER until confirmed!
          nowMs: Date.now(),
        });
      } catch (reconcileMarkErr) {
        console.warn("[ProviderPayout] Could not persist reconciliation_required state:", reconcileMarkErr);
      }

      throw new ServiceUnavailableError(
        "Your payout request timed out or could not be confirmed yet. It has been queued for automatic reconciliation to prevent duplicate payouts."
      );
    }

    // Definite pre-submission or Stripe 4xx rejection -> mark rejected & CLEAR BARRIER so a fresh key can succeed
    try {
      await finalizeProviderPayoutWithVersionGuard({
        db,
        authUid,
        idemDocId,
        expectedVersion: currentVersion,
        expectedLeaseToken: leaseToken,
        nextStatus: "rejected",
        patch: {
          errorMessage: errMsg,
          failedAt: serverTimestampOrNow(),
        },
        clearActiveLock: true,
        clearUnresolvedBarrier: true,
        nowMs: Date.now(),
      });
    } catch (markErr) {
      console.warn("[ProviderPayout] Failed to persist rejected state:", markErr);
    }

    throw err;
  }
}

/**
 * AT-02: Background stale provider payout reconciler.
 * Sweeps `in_progress` and `reconciliation_required` records whose lease has expired:
 * - Never-submitted (stripeSubmittedAtMs === null && operationId present): safely marks `rejected` & clears barrier
 * - Post-submission: queries Stripe connected account; if found, marks `completed` & clears barrier;
 *   if unresolved > 15 min, emits operator alert; legacy records lacking operationId/stripeSubmittedAtMs
 *   escalate to `manual_review_required` (never auto-cleared blindly!).
 */
export async function reconcileStaleProviderPayoutsCommand(params: {
  db: any;
  stripeClient: any | null;
  nowMs?: number;
  limit?: number;
}): Promise<ReconcileStalePayoutsResult> {
  const { db, stripeClient, nowMs = Date.now(), limit = 50 } = params;
  const result: ReconcileStalePayoutsResult = {
    success: true,
    inspectedCount: 0,
    reconciledCompletedCount: 0,
    clearedNeverSubmittedCount: 0,
    escalatedManualReviewCount: 0,
    stillPendingCount: 0,
    failedCount: 0,
    alerts: [],
    errors: [],
  };

  if (!db) return result;

  try {
    const snap = await db
      .collection("provider_payout_idempotency")
      .where("status", "in", ["in_progress", "reconciliation_required"])
      .limit(limit)
      .get();

    const docs: any[] = Array.isArray(snap?.docs) ? snap.docs : [];
    for (const docSnap of docs) {
      result.inspectedCount++;
      const data = (typeof docSnap.data === "function" ? docSnap.data() : docSnap.data) || {};
      const idemDocId = docSnap.id;
      const authUid = String(data.authUid || data.targetProviderId || "").trim();
      const leaseExpiresAtMs = Number(data.leaseExpiresAtMs || 0);
      const createdAtMs = Number(data.createdAtMs || data.updatedAtMs || nowMs);
      const ageMs = Math.max(0, nowMs - createdAtMs);
      const ageMinutes = Math.round(ageMs / 60_000);

      // Still actively leased by a live worker -> skip
      if (data.status === "in_progress" && leaseExpiresAtMs > nowMs) {
        result.stillPendingCount++;
        continue;
      }

      const expectedVersion = Number(data.version ?? 1);
      const expectedLeaseToken = String(data.leaseToken ?? data.lockToken ?? "");
      const hasOperationId = typeof data.operationId === "string" && data.operationId.trim().length > 0;
      const hasExplicitSubmissionField = "stripeSubmittedAtMs" in data;
      const stripeSubmittedAtMs = data.stripeSubmittedAtMs ?? null;

      try {
        // Legacy record lacking operationId or explicit submission marker -> escalate safely to manual_review_required
        if (!hasOperationId || !hasExplicitSubmissionField) {
          const escalated = await finalizeProviderPayoutWithVersionGuard({
            db,
            authUid,
            idemDocId,
            expectedVersion,
            expectedLeaseToken,
            nextStatus: "manual_review_required",
            patch: {
              manualReviewReason: "legacy_record_missing_submission_provenance",
              escalatedAtMs: nowMs,
            },
            clearActiveLock: true,
            clearUnresolvedBarrier: false,
            nowMs,
          });
          if (escalated.applied) {
            result.escalatedManualReviewCount++;
          }
          if (ageMs >= STALE_ALERT_THRESHOLD_MS) {
            result.alerts.push({
              idemDocId,
              authUid,
              operationId: String(data.operationId || idemDocId),
              ageMinutes,
              reason: "legacy_record_escalated_to_manual_review",
            });
          }
          continue;
        }

        // Case 1: Stopped BEFORE Stripe submission (stripeSubmittedAtMs === null) -> safe to mark rejected & clear barrier
        if (stripeSubmittedAtMs === null && data.status === "in_progress") {
          const cleared = await finalizeProviderPayoutWithVersionGuard({
            db,
            authUid,
            idemDocId,
            expectedVersion,
            expectedLeaseToken,
            nextStatus: "rejected",
            patch: {
              errorMessage: "Reconciler cleared stale attempt that stopped before Stripe submission.",
              reconciledAtMs: nowMs,
            },
            clearActiveLock: true,
            clearUnresolvedBarrier: true,
            nowMs,
          });
          if (cleared.applied) {
            result.clearedNeverSubmittedCount++;
          }
          continue;
        }

        // Case 2: Stopped AFTER submission / reconciliation_required -> query Stripe to verify real outcome
        const stripeAccountId = String(data.stripeAccountId || "").trim();
        const foundPayout = stripeClient
          ? await lookupExistingStripePayout({
              stripe: stripeClient,
              stripeAccountId,
              operationId: data.operationId,
              idempotencyKeyHash: data.idempotencyKeyHash,
              idempotencyKey: data.idempotencyKey,
              authUid,
            })
          : null;

        if (foundPayout) {
          const completed = await finalizeProviderPayoutWithVersionGuard({
            db,
            authUid,
            idemDocId,
            expectedVersion,
            expectedLeaseToken,
            nextStatus: "completed",
            patch: {
              mock: false,
              payoutId: foundPayout.id,
              payout: foundPayout,
              reconciledByCron: true,
              reconciledAtMs: nowMs,
              completedAt: serverTimestampOrNow(),
            },
            clearActiveLock: true,
            clearUnresolvedBarrier: true,
            nowMs,
          });
          if (completed.applied) {
            result.reconciledCompletedCount++;
          }
          continue;
        }

        // Not found on Stripe yet — keep barrier & raise operator alert if unresolved > 15m
        result.stillPendingCount++;
        if (ageMs >= STALE_ALERT_THRESHOLD_MS) {
          result.alerts.push({
            idemDocId,
            authUid,
            operationId: String(data.operationId || idemDocId),
            ageMinutes,
            reason: stripeClient
              ? "unresolved_payout_exceeded_15m_not_found_on_stripe"
              : "unresolved_payout_exceeded_15m_stripe_unconfigured",
          });
        }
      } catch (itemErr: any) {
        result.failedCount++;
        result.errors.push(`${idemDocId}: ${itemErr?.message || String(itemErr)}`);
      }
    }
  } catch (err: any) {
    result.failedCount++;
    result.errors.push(err?.message || String(err));
  }

  return result;
}
