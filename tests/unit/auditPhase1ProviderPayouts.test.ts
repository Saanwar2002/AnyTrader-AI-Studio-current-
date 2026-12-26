import { describe, it, expect, vi } from "vitest";
import {
  executeProviderPayoutCommand,
  finalizeProviderPayoutWithVersionGuard,
  isDefiniteStripePayoutRejection,
  reconcileStaleProviderPayoutsCommand,
} from "../../src/server/providerPayoutCommand.ts";

function createInMemoryPayoutDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, JSON.parse(JSON.stringify(v)));
  }

  let failNextSetPrefix: { prefix: string; remaining: number } | null = null;

  const makeDocRef = (col: string, id: string) => {
    const key = `${col}/${id}`;
    return {
      id,
      path: key,
      async get() {
        const val = store.get(key);
        return {
          id,
          exists: Boolean(val),
          data: () => (val ? JSON.parse(JSON.stringify(val)) : undefined),
        };
      },
      async set(data: any, opts?: { merge?: boolean }) {
        if (failNextSetPrefix && key.startsWith(failNextSetPrefix.prefix) && failNextSetPrefix.remaining > 0) {
          failNextSetPrefix.remaining--;
          throw new Error("Simulated Firestore completion write failure");
        }
        const prev = opts?.merge ? store.get(key) || {} : {};
        store.set(key, JSON.parse(JSON.stringify({ ...prev, ...data })));
      },
      async update(data: any) {
        const prev = store.get(key) || {};
        store.set(key, JSON.parse(JSON.stringify({ ...prev, ...data })));
      },
    };
  };

  const db: any = {
    _store: store,
    failNextSetPrefix(prefix: string, times = 1) {
      failNextSetPrefix = { prefix, remaining: times };
    },
    findIdemDoc(authUid: string) {
      for (const [k, v] of store.entries()) {
        if (k.startsWith(`provider_payout_idempotency/${authUid}__`)) {
          return { key: k, data: v };
        }
      }
      return null;
    },
    collection(col: string) {
      return {
        doc(id?: string) {
          const docId = id || `auto_${store.size + 1}`;
          return makeDocRef(col, docId);
        },
        async add(data: any) {
          const docId = `add_${store.size + 1}`;
          store.set(`${col}/${docId}`, JSON.parse(JSON.stringify(data)));
          return { id: docId };
        },
        where(field: string, op: string, value: any) {
          const filters: Array<{ field: string; op: string; value: any }> = [{ field, op, value }];
          const query: any = {
            where(f2: string, o2: string, v2: any) {
              filters.push({ field: f2, op: o2, value: v2 });
              return query;
            },
            limit(n: number) {
              return {
                async get() {
                  const matched: any[] = [];
                  for (const [k, v] of store.entries()) {
                    if (!k.startsWith(`${col}/`)) continue;
                    const ok = filters.every((fl) => {
                      if (fl.op === "==") return v[fl.field] === fl.value;
                      if (fl.op === "in") return Array.isArray(fl.value) && fl.value.includes(v[fl.field]);
                      return true;
                    });
                    if (ok) {
                      const docId = k.slice(col.length + 1);
                      matched.push({
                        id: docId,
                        exists: true,
                        ref: makeDocRef(col, docId),
                        data: () => JSON.parse(JSON.stringify(v)),
                      });
                    }
                  }
                  return { docs: matched.slice(0, n) };
                },
              };
            },
            async get() {
              return query.limit(500).get();
            },
          };
          return query;
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const stagedWrites: Array<{ path: string; data: any; merge: boolean }> = [];
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, data: any, opts?: { merge?: boolean }) {
          stagedWrites.push({ path: ref.path, data, merge: Boolean(opts?.merge) });
        },
        update(ref: any, data: any) {
          stagedWrites.push({ path: ref.path, data, merge: true });
        },
      };
      const result = await fn(tx);
      for (const w of stagedWrites) {
        if (failNextSetPrefix && w.path.startsWith(failNextSetPrefix.prefix) && failNextSetPrefix.remaining > 0) {
          failNextSetPrefix.remaining--;
          throw new Error("Simulated Firestore transaction commit failure");
        }
        const prev = w.merge ? store.get(w.path) || {} : {};
        store.set(w.path, JSON.parse(JSON.stringify({ ...prev, ...w.data })));
      }
      return result;
    },
  };

  return db;
}

describe("Audit Phase 1 — Provider Payouts (AT-01, AT-02)", () => {
  it("AT-01: uncertain Stripe timeout transitions to reconciliation_required and blocks a fresh idempotency key from double-paying", async () => {
    const db = createInMemoryPayoutDb({
      "users/trader_1": {
        role: "tradesperson",
        stripeAccountId: "acct_trader_1",
      },
    });

    const stripe = {
      balance: {
        retrieve: vi.fn().mockResolvedValue({ available: [{ currency: "gbp", amount: 50000 }] }),
      },
      payouts: {
        create: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error("ETIMEDOUT reading Stripe response"), { code: "ETIMEDOUT" })),
        list: vi.fn().mockResolvedValue({ data: [] }),
      },
    };

    await expect(
      executeProviderPayoutCommand({
        db,
        stripe,
        authUid: "trader_1",
        idempotencyKey: "key_timeout_1",
      })
    ).rejects.toThrow(/reconciliation|uncertain|pending|timed out|could not be confirmed/i);

    const idemEntry = db.findIdemDoc("trader_1");
    expect(idemEntry?.data?.status).toBe("reconciliation_required");
    expect(idemEntry?.data?.resolvedAmountPence).toBe(50000);

    // Fresh idempotency key MUST be blocked while unresolved payout barrier exists
    await expect(
      executeProviderPayoutCommand({
        db,
        stripe,
        authUid: "trader_1",
        idempotencyKey: "key_fresh_attempt_2",
      })
    ).rejects.toThrow(/unresolved|reconciliation|in progress|already/i);

    expect(stripe.payouts.create).toHaveBeenCalledTimes(1);
  });

  it("AT-01: completion write failure after Stripe acceptance reconciles via Stripe lookup on same-key retry without a second payouts.create", async () => {
    const db = createInMemoryPayoutDb({
      "users/trader_2": {
        role: "tradesperson",
        stripeAccountId: "acct_trader_2",
      },
    });

    const createdPayout = {
      id: "po_live_12345",
      amount: 35000,
      currency: "gbp",
      status: "pending",
      arrival_date: 1800000000,
      metadata: {
        providerId: "trader_2",
        idempotencyKey: "key_write_fail_1",
        operationId: "",
      },
    };

    const stripe = {
      balance: {
        retrieve: vi.fn().mockResolvedValue({ available: [{ currency: "gbp", amount: 35000 }] }),
      },
      payouts: {
        create: vi.fn().mockImplementation(async (params: any) => {
          createdPayout.metadata.operationId = params?.metadata?.operationId || "";
          // Fail the completion write right after Stripe accepts so it transitions to reconciliation_required
          db.failNextSetPrefix("provider_payout_idempotency/trader_2__", 1);
          return createdPayout;
        }),
        list: vi.fn().mockResolvedValue({ data: [createdPayout] }),
      },
    };

    await expect(
      executeProviderPayoutCommand({
        db,
        stripe,
        authUid: "trader_2",
        idempotencyKey: "key_write_fail_1",
      })
    ).rejects.toThrow();

    // Same-key retry must reconcile via Stripe list and return original payout WITHOUT calling payouts.create again
    const retryRes = await executeProviderPayoutCommand({
      db,
      stripe,
      authUid: "trader_2",
      idempotencyKey: "key_write_fail_1",
    });

    expect(retryRes.payout.id).toBe("po_live_12345");
    expect(retryRes.payout.amount).toBe(35000);
    expect(stripe.payouts.create).toHaveBeenCalledTimes(1);
    expect(stripe.payouts.list).toHaveBeenCalled();
  });

  it("AT-01: definite Stripe rejection clears barrier so a subsequent payout with a new key succeeds", async () => {
    expect(
      isDefiniteStripePayoutRejection({
        type: "StripeInvalidRequestError",
        statusCode: 400,
        code: "balance_insufficient",
      })
    ).toBe(true);
    expect(isDefiniteStripePayoutRejection({ code: "ETIMEDOUT", message: "timeout" })).toBe(false);

    const db = createInMemoryPayoutDb({
      "users/trader_3": {
        role: "tradesperson",
        stripeAccountId: "acct_trader_3",
      },
    });

    const stripe = {
      balance: {
        retrieve: vi.fn().mockResolvedValue({ available: [{ currency: "gbp", amount: 12000 }] }),
      },
      payouts: {
        create: vi
          .fn()
          .mockRejectedValueOnce({
            type: "StripeInvalidRequestError",
            statusCode: 400,
            code: "balance_insufficient",
            message: "Insufficient balance",
          })
          .mockResolvedValueOnce({
            id: "po_retry_ok",
            amount: 12000,
            currency: "gbp",
            status: "pending",
            arrival_date: 1800000100,
          }),
        list: vi.fn().mockResolvedValue({ data: [] }),
      },
    };

    await expect(
      executeProviderPayoutCommand({
        db,
        stripe,
        authUid: "trader_3",
        idempotencyKey: "key_reject_1",
      })
    ).rejects.toThrow();

    const idemRejected = db.findIdemDoc("trader_3");
    expect(idemRejected?.data?.status).toBe("rejected");

    const okRes = await executeProviderPayoutCommand({
      db,
      stripe,
      authUid: "trader_3",
      idempotencyKey: "key_after_reject_2",
    });
    expect(okRes.payout.id).toBe("po_retry_ok");
    expect(okRes.payout.amount).toBe(12000);
  });

  it("AT-02: version + lease-token guard fences out a stale worker from clobbering a reconciled record", async () => {
    const db = createInMemoryPayoutDb({
      "provider_payout_idempotency/trader_4__key_v1": {
        operationId: "op_v1",
        authUid: "trader_4",
        status: "completed",
        version: 3,
        leaseToken: "lease_reconciler_new",
        payoutId: "po_real_999",
      },
      "provider_payout_locks/trader_4": {
        activeOperationId: null,
        unresolvedOperationId: null,
      },
    });

    const staleAttempt = await finalizeProviderPayoutWithVersionGuard({
      db,
      authUid: "trader_4",
      idemDocId: "trader_4__key_v1",
      expectedVersion: 1,
      expectedLeaseToken: "lease_stale_worker",
      nextStatus: "rejected",
      patch: { errorMessage: "stale overwrite attempt" },
      clearUnresolvedBarrier: true,
    });

    expect(staleAttempt.applied).toBe(false);
    const stored = db._store.get("provider_payout_idempotency/trader_4__key_v1");
    expect(stored?.status).toBe("completed");
    expect(stored?.payoutId).toBe("po_real_999");
  });

  it("AT-02: reconcileStaleProviderPayoutsCommand handles stopped-before-submission, stopped-after-acceptance, legacy escalation, and >15m alert", async () => {
    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    const oldMs = nowMs - 20 * 60 * 1000;

    const db = createInMemoryPayoutDb({
      "provider_payout_idempotency/u1__k1": {
        operationId: "op_pre_submit",
        authUid: "u1",
        targetProviderId: "u1",
        stripeAccountId: "acct_u1",
        idempotencyKey: "k1",
        status: "in_progress",
        resolvedAmountPence: 10000,
        stripeSubmittedAtMs: null,
        version: 1,
        leaseToken: "old_lease_1",
        leaseExpiresAtMs: oldMs,
        createdAtMs: oldMs,
        updatedAtMs: oldMs,
      },
      "provider_payout_locks/u1": {
        activeOperationId: "op_pre_submit",
        unresolvedOperationId: "op_pre_submit",
      },
      "provider_payout_idempotency/u2__k2": {
        operationId: "op_post_submit",
        authUid: "u2",
        targetProviderId: "u2",
        stripeAccountId: "acct_u2",
        idempotencyKey: "k2",
        status: "reconciliation_required",
        resolvedAmountPence: 25000,
        stripeSubmittedAtMs: oldMs,
        version: 2,
        leaseToken: "old_lease_2",
        leaseExpiresAtMs: oldMs,
        createdAtMs: oldMs,
        updatedAtMs: oldMs,
      },
      "provider_payout_locks/u2": {
        activeOperationId: "op_post_submit",
        unresolvedOperationId: "op_post_submit",
      },
      "provider_payout_idempotency/u3__k3": {
        authUid: "u3",
        targetProviderId: "u3",
        stripeAccountId: "acct_u3",
        idempotencyKey: "k3",
        status: "in_progress",
        version: 1,
        leaseToken: "old_lease_3",
        leaseExpiresAtMs: oldMs,
        createdAtMs: oldMs,
        updatedAtMs: oldMs,
      },
      "provider_payout_locks/u3": {
        activeOperationId: "u3__k3",
        unresolvedOperationId: "u3__k3",
      },
    });

    const stripeClient = {
      payouts: {
        list: vi.fn().mockImplementation(async (_params: any, opts: any) => {
          if (opts?.stripeAccount === "acct_u2") {
            return {
              data: [
                {
                  id: "po_reconciled_u2",
                  amount: 25000,
                  currency: "gbp",
                  status: "paid",
                  arrival_date: 1800000200,
                  metadata: {
                    operationId: "op_post_submit",
                    idempotencyKey: "k2",
                    providerId: "u2",
                  },
                },
              ],
            };
          }
          return { data: [] };
        }),
      },
    };

    const res = await reconcileStaleProviderPayoutsCommand({
      db,
      stripeClient,
      nowMs,
    });

    expect(res.clearedNeverSubmittedCount).toBe(1);
    expect(res.reconciledCompletedCount).toBe(1);
    expect(res.escalatedManualReviewCount).toBe(1);
    expect(res.alerts.length).toBeGreaterThanOrEqual(1);

    expect(db._store.get("provider_payout_idempotency/u1__k1")?.status).toBe("rejected");
    expect(db._store.get("provider_payout_idempotency/u2__k2")?.status).toBe("completed");
    expect(db._store.get("provider_payout_idempotency/u2__k2")?.payoutId).toBe("po_reconciled_u2");
    expect(db._store.get("provider_payout_idempotency/u3__k3")?.status).toBe("manual_review_required");
  });
});
