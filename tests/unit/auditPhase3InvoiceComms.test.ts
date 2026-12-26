import { describe, it, expect, vi } from "vitest";
import crypto from "node:crypto";
import {
  dispatchSiteVisitOutboxItemCommand,
  evaluateSiteVisitWhatsAppConsent,
  runSiteVisitOverdueRemindersCron,
  sendSiteVisitInvoiceCommand,
} from "../../src/server/siteVisitSprint3.ts";

function hashPhone(e164: string): string {
  return crypto.createHash("sha256").update(e164).digest("hex").slice(0, 24);
}

function createInMemorySiteVisitDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, JSON.parse(JSON.stringify(v)));
  }

  let autoId = 0;
  let txChain = Promise.resolve();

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
    collection(col: string) {
      return {
        doc(id?: string) {
          const docId = id || `${col}_${++autoId}`;
          return makeDocRef(col, docId);
        },
        async add(data: any) {
          const docId = `${col}_add_${++autoId}`;
          store.set(`${col}/${docId}`, JSON.parse(JSON.stringify(data)));
          return { id: docId };
        },
        where(field: string, op: string, value: any) {
          const filters = [{ field, op, value }];
          const q: any = {
            where(f2: string, o2: string, v2: any) {
              filters.push({ field: f2, op: o2, value: v2 });
              return q;
            },
            limit(n: number) {
              return {
                async get() {
                  const docs: any[] = [];
                  for (const [k, v] of store.entries()) {
                    if (!k.startsWith(`${col}/`)) continue;
                    const ok = filters.every((fl) => {
                      if (fl.op === "==") return v[fl.field] === fl.value;
                      if (fl.op === "in") return Array.isArray(fl.value) && fl.value.includes(v[fl.field]);
                      return true;
                    });
                    if (ok) {
                      const id = k.slice(col.length + 1);
                      docs.push({
                        id,
                        exists: true,
                        ref: makeDocRef(col, id),
                        data: () => JSON.parse(JSON.stringify(v)),
                      });
                    }
                  }
                  return { docs: docs.slice(0, n) };
                },
              };
            },
            async get() {
              return q.limit(500).get();
            },
          };
          return q;
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const run = txChain.then(async () => {
        const staged: Array<{ path: string; data: any; merge: boolean }> = [];
        const tx = {
          async get(ref: any) {
            return ref.get();
          },
          set(ref: any, data: any, opts?: { merge?: boolean }) {
            staged.push({ path: ref.path, data, merge: Boolean(opts?.merge) });
          },
          update(ref: any, data: any) {
            staged.push({ path: ref.path, data, merge: true });
          },
        };
        const res = await fn(tx);
        for (const w of staged) {
          const prev = w.merge ? store.get(w.path) || {} : {};
          store.set(w.path, JSON.parse(JSON.stringify({ ...prev, ...w.data })));
        }
        return res;
      });
      txChain = run.catch(() => {});
      return run;
    },
  };

  return db;
}

describe("Audit Phase 3 — Invoice Communications (AT-05, AT-06)", () => {
  it("AT-05: explicit withdrawal overrides stale whatsappOptIn:true, legacy flag without consent fails closed, and logs never leak phone/payLink", async () => {
    const phoneRaw = "07700 900123";
    const phoneE164 = "+447700900123";
    const phoneHash = hashPhone(phoneE164);

    const db = createInMemorySiteVisitDb({
      "users/biz_1": {
        role: "tradesperson",
        displayName: "Biz One Plumbing",
      },
      "invoices/inv_withdrawn": {
        source: "site_visit",
        businessId: "biz_1",
        traderId: "biz_1",
        status: "sent",
        totalAmount: 180,
        customerId: "cust_1",
        clientName: "Jane Doe",
        clientEmail: "jane@example.com",
        clientPhone: phoneRaw,
        dueDate: "2026-11-01",
        shareToken: "tok_secret_123456",
        reminderCount: 0,
      },
      "site_visit_customers/cust_1": {
        businessId: "biz_1",
        whatsappOptIn: true,
      },
      [`whatsapp_consents/biz_1_${phoneHash}`]: {
        businessId: "biz_1",
        phoneHash,
        status: "withdrawn",
        purposes: ["invoice_delivery", "invoice_reminder"],
        withdrawnAt: "2026-12-01T10:00:00.000Z",
      },
      "site_visit_customers/cust_legacy": {
        businessId: "biz_1",
        whatsappOptIn: true,
      },
    });

    // 1. Explicit withdrawal overrides stale customer.whatsappOptIn: true
    const decisionWithdrawn = await evaluateSiteVisitWhatsAppConsent({
      db,
      businessId: "biz_1",
      phoneRaw,
      customerId: "cust_1",
      purpose: "invoice_reminder",
      invoiceId: "inv_withdrawn",
    });
    expect(decisionWithdrawn.allowed).toBe(false);
    expect(decisionWithdrawn.reason).toBe("withdrawn");

    // 2. Manual send with channel=whatsapp MUST be blocked with HTTP 403
    await expect(
      sendSiteVisitInvoiceCommand({
        db,
        uid: "biz_1",
        businessId: "biz_1",
        invoiceId: "inv_withdrawn",
        rawBody: { channel: "whatsapp" },
        originUrl: "https://anytrader.uk",
      })
    ).rejects.toMatchObject({ statusCode: 403 });

    // 3. Stale legacy customer.whatsappOptIn:true without consent doc fails closed as unresolved_legacy_conflict
    const decisionLegacy = await evaluateSiteVisitWhatsAppConsent({
      db,
      businessId: "biz_1",
      phoneRaw: "07700 900999",
      customerId: "cust_legacy",
      purpose: "invoice_delivery",
      invoiceId: "inv_legacy",
    });
    expect(decisionLegacy.allowed).toBe(false);
    expect(decisionLegacy.reason).toBe("unresolved_legacy_conflict");

    // 4. Privacy check: consent audit logs NEVER store raw phone numbers or payment links/tokens
    for (const [k, v] of db._store.entries()) {
      if (k.startsWith("whatsapp_consent_audit/")) {
        const serialized = JSON.stringify(v);
        expect(serialized).not.toContain(phoneE164);
        expect(serialized).not.toContain("07700");
        expect(serialized).not.toContain("tok_secret_123456");
      }
    }
  });

  it("AT-06: concurrent overdue reminder sweeps produce strictly 1 logical reminder and deterministic sv_rem_* outbox IDs", async () => {
    const phoneE164 = "+447700900456";
    const phoneHash = hashPhone(phoneE164);
    const nowMs = Date.UTC(2026, 11, 25, 9, 0, 0);

    const db = createInMemorySiteVisitDb({
      "invoices/inv_due_1": {
        source: "site_visit",
        businessId: "biz_2",
        traderId: "biz_2",
        status: "sent",
        totalAmount: 240,
        customerId: "cust_2",
        clientName: "Mark Smith",
        clientEmail: "mark@example.com",
        clientPhone: phoneE164,
        dueDate: "2026-12-01",
        shareToken: "tok_due_1",
        reminderCount: 0,
      },
      [`whatsapp_consents/biz_2_${phoneHash}`]: {
        businessId: "biz_2",
        phoneHash,
        status: "opted_in",
        purposes: ["invoice_delivery", "invoice_reminder"],
      },
    });

    const [run1, run2] = await Promise.all([
      runSiteVisitOverdueRemindersCron({ db, originUrl: "https://anytrader.uk", nowMs }),
      runSiteVisitOverdueRemindersCron({ db, originUrl: "https://anytrader.uk", nowMs }),
    ]);

    expect(run1.executedCount + run2.executedCount).toBe(1);
    expect(db._store.get("invoices/inv_due_1")?.reminderCount).toBe(1);

    const emailOutbox = db._store.get("email_queue/sv_rem_inv_due_1_seq1_email");
    const waOutbox = db._store.get("whatsapp_fallback_queue/sv_rem_inv_due_1_seq1_whatsapp");
    expect(emailOutbox?.status).toBe("queued");
    expect(waOutbox?.status).toBe("queued");
    expect(emailOutbox?.providerDedupKey).toContain("sv_rem_inv_due_1_seq1");
    expect(waOutbox?.providerDedupKey).toContain("sv_rem_inv_due_1_seq1");
  });

  it("AT-06: dispatchSiteVisitOutboxItemCommand suppresses paid/void & post-queue withdrawal, isolates channel failures, and reconciles uncertain deliveries", async () => {
    const phoneE164 = "+447700900789";
    const phoneHash = hashPhone(phoneE164);

    const db = createInMemorySiteVisitDb({
      "invoices/inv_paid": {
        source: "site_visit",
        businessId: "biz_3",
        traderId: "biz_3",
        status: "paid",
        totalAmount: 180,
        clientPhone: phoneE164,
      },
      "email_queue/sv_rem_inv_paid_seq1_email": {
        invoiceId: "inv_paid",
        businessId: "biz_3",
        status: "queued",
        providerDedupKey: "sv_rem_inv_paid_seq1_email",
      },
      "invoices/inv_unpaid": {
        source: "site_visit",
        businessId: "biz_3",
        traderId: "biz_3",
        status: "sent",
        totalAmount: 180,
        amountPaid: 0,
        clientPhone: phoneE164,
      },
      [`whatsapp_consents/biz_3_${phoneHash}`]: {
        businessId: "biz_3",
        phoneHash,
        status: "withdrawn",
        purposes: ["invoice_reminder"],
      },
      "whatsapp_fallback_queue/sv_rem_inv_unpaid_seq1_whatsapp": {
        invoiceId: "inv_unpaid",
        businessId: "biz_3",
        toPhoneE164: phoneE164,
        status: "queued",
        providerDedupKey: "sv_rem_inv_unpaid_seq1_whatsapp",
      },
      "email_queue/sv_rem_inv_unpaid_seq1_email": {
        invoiceId: "inv_unpaid",
        businessId: "biz_3",
        status: "queued",
        providerDedupKey: "sv_rem_inv_unpaid_seq1_email",
      },
    });

    const adapter = vi.fn();

    // 1. Paid invoice is suppressed without calling provider
    const paidRes = await dispatchSiteVisitOutboxItemCommand({
      db,
      channel: "email",
      outboxId: "sv_rem_inv_paid_seq1_email",
      sendAdapter: adapter,
    });
    expect(paidRes.status).toBe("suppressed_paid_or_void");
    expect(adapter).not.toHaveBeenCalled();

    // 2. Post-queue WhatsApp withdrawal suppresses WhatsApp without affecting Email channel
    const waRes = await dispatchSiteVisitOutboxItemCommand({
      db,
      channel: "whatsapp",
      outboxId: "sv_rem_inv_unpaid_seq1_whatsapp",
      sendAdapter: adapter,
    });
    expect(waRes.status).toBe("suppressed_consent_withdrawn");
    expect(adapter).not.toHaveBeenCalled();

    // 3. Uncertain email delivery -> reconciled via provider status check without duplicate send
    adapter.mockResolvedValueOnce({ status: "uncertain", error: "socket hang up" });
    const uncertainRes = await dispatchSiteVisitOutboxItemCommand({
      db,
      channel: "email",
      outboxId: "sv_rem_inv_unpaid_seq1_email",
      sendAdapter: adapter,
    });
    expect(uncertainRes.status).toBe("uncertain");
    expect(adapter).toHaveBeenCalledTimes(1);

    const reconcileMock = vi.fn().mockResolvedValue("sent");
    const reconciledRes = await dispatchSiteVisitOutboxItemCommand({
      db,
      channel: "email",
      outboxId: "sv_rem_inv_unpaid_seq1_email",
      sendAdapter: adapter,
      reconcileProviderStatus: reconcileMock,
    });
    expect(reconciledRes.status).toBe("sent");
    expect(reconcileMock).toHaveBeenCalledWith("sv_rem_inv_unpaid_seq1_email");
    expect(adapter).toHaveBeenCalledTimes(1);
  });
});
