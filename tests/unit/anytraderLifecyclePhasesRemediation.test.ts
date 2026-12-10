import { describe, it, expect, vi } from "vitest";
import {
  normalizeQuoteScope,
  isMaterialsOnlyScope,
  formatQuoteScopeLabel,
} from "../../src/lib/marketplaceContracts.ts";
import { buildQuoteMilestonesForDepositTerm } from "../../src/lib/jobFeedHelpers.ts";
import { calculateInvoiceSummary } from "../../src/services/invoiceService.ts";
import { createOrGetJobInvoiceCommand } from "../../src/server/invoiceCreation.ts";
import {
  executeQuoteCommand,
  reconcileMilestonesForApprovedVariation,
} from "../../src/server/quoteCommands.ts";
import {
  distributeJobLeadsAuthoritative,
  dispatchDeferredExclusiveWindowPushes,
} from "../../src/server/leadDistribution.ts";
import {
  executeJobLifecycleCommand,
  executeRequestCompletionSignOffCommand,
} from "../../src/server/jobLifecycleCommands.ts";
import { CanonicalIdentity } from "../../src/server/identity.ts";

function createInMemoryFirestore(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, JSON.parse(JSON.stringify(v)));
  }

  let autoCounter = 0;

  const applyFieldValue = (current: Record<string, any>, patch: Record<string, any>) => {
    const out = { ...current };
    for (const [key, val] of Object.entries(patch)) {
      if (val && typeof val === "object" && typeof (val as any).operand === "number") {
        out[key] = Number(out[key] || 0) + (val as any).operand;
      } else if (val && typeof val === "object" && (val as any).constructor?.name === "DeleteTransform") {
        delete out[key];
      } else if (val && typeof val === "object" && (val as any).constructor?.name === "ServerTimestampTransform") {
        out[key] = new Date().toISOString();
      } else {
        out[key] = val === undefined ? out[key] : JSON.parse(JSON.stringify(val));
      }
    }
    return out;
  };

  const buildCollection = (basePath: string): any => {
    const col: any = {
      doc: (docId?: string) => {
        const id = docId || `auto_${++autoCounter}`;
        const fullPath = `${basePath}/${id}`;
        const ref: any = {
          id,
          path: fullPath,
          get: async () => ({
            exists: store.has(fullPath),
            id,
            ref,
            data: () => (store.has(fullPath) ? JSON.parse(JSON.stringify(store.get(fullPath))) : undefined),
          }),
          set: async (data: any, opts?: { merge?: boolean }) => {
            if (opts?.merge && store.has(fullPath)) {
              store.set(fullPath, applyFieldValue(store.get(fullPath)!, data));
            } else {
              store.set(fullPath, applyFieldValue({}, data));
            }
          },
          update: async (data: any) => {
            if (!store.has(fullPath)) {
              throw new Error(`Missing document at ${fullPath}`);
            }
            store.set(fullPath, applyFieldValue(store.get(fullPath)!, data));
          },
          delete: async () => {
            store.delete(fullPath);
          },
          collection: (sub: string) => buildCollection(`${fullPath}/${sub}`),
        };
        return ref;
      },
      add: async (data: any) => {
        const ref = col.doc();
        await ref.set(data);
        return ref;
      },
      where: (field: string, op: string, value: any) => {
        const filters = [{ field, op, value }];
        const buildQuery = (currentFilters: Array<{ field: string; op: string; value: any }>): any => ({
          where: (f2: string, o2: string, v2: any) =>
            buildQuery([...currentFilters, { field: f2, op: o2, value: v2 }]),
          limit: () => buildQuery(currentFilters),
          get: async () => {
            const prefix = `${basePath}/`;
            const docs = Array.from(store.entries())
              .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
              .filter(([, data]) =>
                currentFilters.every((flt) => {
                  const actual = data[flt.field];
                  if (flt.op === "==") return actual === flt.value;
                  if (flt.op === "in") return Array.isArray(flt.value) && flt.value.includes(actual);
                  if (flt.op === "!=") return actual !== flt.value;
                  if (flt.op === "array-contains") return Array.isArray(actual) && actual.includes(flt.value);
                  if (flt.op === "array-contains-any") {
                    return Array.isArray(actual) && Array.isArray(flt.value) && flt.value.some((v) => actual.includes(v));
                  }
                  return true;
                })
              )
              .map(([k, data]) => {
                const id = k.slice(prefix.length);
                return {
                  id,
                  ref: buildCollection(basePath).doc(id),
                  data: () => JSON.parse(JSON.stringify(data)),
                };
              });
            return { empty: docs.length === 0, size: docs.length, docs };
          },
        });
        return buildQuery(filters);
      },
      limit: () => col,
      get: async () => {
        const prefix = `${basePath}/`;
        const docs = Array.from(store.entries())
          .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
          .map(([k, data]) => {
            const id = k.slice(prefix.length);
            return {
              id,
              ref: buildCollection(basePath).doc(id),
              data: () => JSON.parse(JSON.stringify(data)),
            };
          });
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
    return col;
  };

  const mockDb: any = {
    collection: (name: string) => buildCollection(name),
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        set: (ref: any, data: any, opts?: { merge?: boolean }) => {
          ops.push(() => ref.set(data, opts));
        },
        update: (ref: any, data: any) => {
          ops.push(() => ref.update(data));
        },
        delete: (ref: any) => {
          ops.push(() => ref.delete());
        },
        commit: async () => {
          for (const op of ops) {
            await op();
          }
        },
      };
    },
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (target: any) => target.get(),
        set: (ref: any, data: any, opts?: { merge?: boolean }) => {
          if (opts?.merge && store.has(ref.path)) {
            store.set(ref.path, applyFieldValue(store.get(ref.path)!, data));
          } else {
            store.set(ref.path, applyFieldValue({}, data));
          }
        },
        update: (ref: any, data: any) => {
          if (!store.has(ref.path)) {
            throw new Error(`Missing document at ${ref.path}`);
          }
          store.set(ref.path, applyFieldValue(store.get(ref.path)!, data));
        },
        delete: (ref: any) => {
          store.delete(ref.path);
        },
      };
      return fn(tx);
    },
    _store: store,
  };

  return mockDb;
}

const homeownerActor: CanonicalIdentity = {
  uid: "homeowner_1",
  email: "owner@example.com",
  accountType: "consumer",
  capabilities: ["homeowner"],
  verification: { status: "verified", credentials: [] },
  subscription: { tierId: "PAYG", status: "active", isFoundingMember: false },
};

const traderActor: CanonicalIdentity = {
  uid: "trader_1",
  email: "trader@example.com",
  accountType: "service_provider",
  capabilities: ["tradesperson"],
  verification: { status: "verified", credentials: [] },
  subscription: { tierId: "PAYG", status: "active", isFoundingMember: false },
};

const otherTraderActor: CanonicalIdentity = {
  uid: "trader_2",
  email: "trader2@example.com",
  accountType: "service_provider",
  capabilities: ["tradesperson"],
  verification: { status: "verified", credentials: [] },
  subscription: { tierId: "PAYG", status: "active", isFoundingMember: false },
};

describe("AnyTrader Phases 1–3 & Priority Offers Lifecycle Remediation", () => {
  describe("Phase 1: Quote Scope, Deposit Milestones, Update/Requote & Invoice Integrity", () => {
    it("preserves canonical materials_only quote scope without converting to full_project", () => {
      expect(normalizeQuoteScope("materials_only")).toBe("materials_only");
      expect(normalizeQuoteScope("supply_only")).toBe("materials_only");
      expect(isMaterialsOnlyScope("materials_only")).toBe(true);
      expect(formatQuoteScopeLabel("materials_only")).toBe("Materials Only");
      expect(normalizeQuoteScope("labour_only")).toBe("labor_only");
      expect(normalizeQuoteScope("complete_package")).toBe("full_project");
    });

    it("builds milestones aligned to depositTerm and Quick Track (< £400)", () => {
      const quick = buildQuoteMilestonesForDepositTerm(250, "25_percent_upfront");
      expect(quick).toHaveLength(1);
      expect(quick[0].amount).toBe(250);

      const zeroDep = buildQuoteMilestonesForDepositTerm(1000, "0_percent_completion");
      expect(zeroDep).toHaveLength(1);
      expect(zeroDep[0].amount).toBe(1000);

      const dep25 = buildQuoteMilestonesForDepositTerm(1000, "25_percent_upfront");
      expect(dep25).toHaveLength(2);
      expect(dep25[0].amount).toBe(250);
      expect(dep25[1].amount).toBe(750);

      const split50 = buildQuoteMilestonesForDepositTerm(1000, "50_percent_milestone");
      expect(split50).toHaveLength(2);
      expect(split50[0].amount).toBe(500);
      expect(split50[1].amount).toBe(500);

      const default3 = buildQuoteMilestonesForDepositTerm(1000);
      expect(default3).toHaveLength(3);
      expect(default3.reduce((s, m) => s + m.amount, 0)).toBe(1000);
    });

    it("prevents invoice double-charging AI materialsCost on full_project quotes while preserving confirmed labor_only BOM billing", async () => {
      const fullProjectSummary = calculateInvoiceSummary(
        { amount: 600, quoteScope: "full_project", materialsIncluded: true },
        { id: "j1", title: "Boiler Service", materialsCost: 120 },
        { tier: "payg" }
      );
      expect(fullProjectSummary.materialsAmount).toBe(0);
      expect(fullProjectSummary.subtotal).toBe(600);

      // Confirmed separate BOM order on labor_only quote IS billed separately
      const laborOnlySummary = calculateInvoiceSummary(
        { amount: 600, quoteScope: "labor_only", materialsIncluded: false },
        { id: "j2", title: "Boiler Service", hasBOMOrder: true, bomOrderTotal: 120 },
        { tier: "payg" }
      );
      expect(laborOnlySummary.materialsAmount).toBe(120);
      expect(laborOnlySummary.subtotal).toBe(720);

      // Server invoice creation also skips AI estimate on full_project AND syncs unpaid invoice after variation
      const db = createInMemoryFirestore({
        "jobs/job_inv": {
          homeownerId: "homeowner_1",
          acceptedTradespersonId: "trader_1",
          title: "Kitchen Rewire",
          materialsCost: 150,
          status: "completed",
        },
        "jobs/job_inv/quotes/q_inv": {
          tradespersonId: "trader_1",
          status: "accepted",
          amount: 500,
          quoteScope: "full_project",
          materialsIncluded: true,
        },
        "users/trader_1": { name: "Sparky Pro", tier: "payg" },
        "users/homeowner_1": { name: "Alice Owner" },
      });

      const first = await createOrGetJobInvoiceCommand({ db, identity: homeownerActor, jobId: "job_inv" });
      expect(first.invoice.materialsAmount).toBe(0);
      expect(first.invoice.totalAmount).toBe(500);

      // Simulate approved mid-job variation raising accepted quote amount from £500 -> £650
      await db.collection("jobs").doc("job_inv").collection("quotes").doc("q_inv").update({
        amount: 650,
        variations: [{ id: "var_1", status: "approved", deltaAmount: 150, reason: "Extra sockets" }],
      });

      const synced = await createOrGetJobInvoiceCommand({ db, identity: homeownerActor, jobId: "job_inv" });
      expect(synced.created).toBe(false);
      expect(synced.invoice.totalAmount).toBe(650);
    });

    it("accepts expanded quote fields in UpdateQuote and RespondToRequote and persists canonical lineItems", async () => {
      const db = createInMemoryFirestore({
        "jobs/job_q1": {
          homeownerId: "homeowner_1",
          title: "Tap Replacement",
          status: "open",
          quoteCount: 0,
          quotesCount: 0,
        },
        "users/trader_1": {
          name: "Plumb Pro",
          role: "tradesperson",
          verificationStatus: "verified",
          tier: "payg",
          totalQuotesSubmitted: 0,
          totalQuotesWon: 0,
        },
      });

      const created = await executeQuoteCommand({
        db,
        identity: traderActor,
        idempotencyKey: "k_create_1",
        command: {
          type: "CreateQuote",
          payload: {
            jobId: "job_q1",
            amount: 320,
            coverNote: "Includes supply and fit of mixer tap.",
            quoteScope: "materials_only",
            depositTerm: "25_percent_upfront",
            guaranteeTerm: "2_year_workmanship",
            partsWarranty: "10_year_parts",
            isImmediateStart: true,
            lineItems: [{ description: "Mixer Tap Unit", amount: 320 }],
          },
        },
      });

      const createdSnap = await db.collection("jobs").doc("job_q1").collection("quotes").doc(created.quoteId).get();
      expect(createdSnap.data().quoteScope).toBe("materials_only");
      expect(createdSnap.data().lineItems).toEqual([{ description: "Mixer Tap Unit", amount: 320 }]);

      // UpdateQuote with all expanded form fields (previously failed Zod strict validation with HTTP 400)
      await executeQuoteCommand({
        db,
        identity: traderActor,
        idempotencyKey: "k_update_1",
        command: {
          type: "UpdateQuote",
          payload: {
            jobId: "job_q1",
            quoteId: created.quoteId,
            amount: 340,
            isImmediateStart: false,
            depositTerm: "0_percent_completion",
            guaranteeTerm: "3_year_workmanship",
            partsWarranty: "standard_parts",
            materialsFinalized: true,
            materialList: ["Mixer Tap", "Flexi Hoses"],
            lineItems: [
              { description: "Mixer Tap", amount: 280 },
              { description: "Hoses", amount: 60 },
            ],
          },
        },
      });

      const updatedSnap = await db.collection("jobs").doc("job_q1").collection("quotes").doc(created.quoteId).get();
      expect(updatedSnap.data().amount).toBe(340);
      expect(updatedSnap.data().depositTerm).toBe("0_percent_completion");
      expect(updatedSnap.data().materialsFinalized).toBe(true);
      expect(updatedSnap.data().lineItems).toHaveLength(2);

      // Request requote -> RespondToRequote with expanded fields
      await executeQuoteCommand({
        db,
        identity: homeownerActor,
        idempotencyKey: "key_requote_req_1",
        command: {
          type: "RequestRequote",
          payload: {
            jobId: "job_q1",
            quoteId: created.quoteId,
            message: "Can you include old tap disposal?",
          },
        },
      });

      await executeQuoteCommand({
        db,
        identity: traderActor,
        idempotencyKey: "key_requote_resp_1",
        command: {
          type: "RespondToRequote",
          payload: {
            jobId: "job_q1",
            quoteId: created.quoteId,
            amount: 360,
            coverNote: "Added old tap disposal.",
            isImmediateStart: true,
            depositTerm: "50_percent_milestone",
            guaranteeTerm: "5_year_workmanship",
            partsWarranty: "10_year_parts",
            lineItems: [{ description: "Tap + Disposal", amount: 360 }],
          },
        },
      });

      const requotedSnap = await db.collection("jobs").doc("job_q1").collection("quotes").doc(created.quoteId).get();
      expect(requotedSnap.data().status).toBe("requoted");
      expect(requotedSnap.data().amount).toBe(360);
      expect(requotedSnap.data().depositTerm).toBe("50_percent_milestone");
      expect(requotedSnap.data().lineItems).toEqual([{ description: "Tap + Disposal", amount: 360 }]);
    });
  });

  describe("Phase 2: Mid-Job Variations & Protected Milestone Reconciliation", () => {
    it("reconciles milestones safely on price increase (appends var_ milestone) and decrease (protects funded stages)", () => {
      const existing = [
        { id: "m1", title: "Deposit", amount: 300, status: "funded" },
        { id: "m2", title: "Final", amount: 700, status: "pending" },
      ];

      const increased = reconcileMilestonesForApprovedVariation(existing, 1200, {
        id: "v_extra",
        reason: "Additional circuit breaker box",
      });
      expect(increased).toHaveLength(3);
      expect(increased[0]).toMatchObject({ id: "m1", amount: 300, status: "funded" });
      expect(increased[1]).toMatchObject({ id: "m2", amount: 700, status: "pending" });
      expect(increased[2]).toMatchObject({
        id: "var_v_extra",
        amount: 200,
        status: "pending",
        isVariation: true,
      });

      const decreased = reconcileMilestonesForApprovedVariation(existing, 850, {
        id: "v_reduce",
        reason: "Homeowner supplied fixture",
      });
      expect(decreased[0]).toMatchObject({ id: "m1", amount: 300, status: "funded" });
      expect(decreased[1]).toMatchObject({ id: "m2", amount: 550, status: "pending" });
    });

    it("executes full ProposeVariation -> ApproveVariation and RejectVariation lifecycle with authorization & floor guards", async () => {
      const db = createInMemoryFirestore({
        "jobs/job_var": {
          homeownerId: "homeowner_1",
          acceptedTradespersonId: "trader_1",
          acceptedQuoteId: "q_var",
          title: "Bathroom Tiling",
          status: "in_progress",
          agreedAmount: 1000,
          originalAgreedAmount: 1000,
        },
        "jobs/job_var/quotes/q_var": {
          tradespersonId: "trader_1",
          status: "accepted",
          amount: 1000,
          quoteScope: "full_project",
          paymentPreference: "fixed_price",
          milestones: [
            { id: "m1", title: "Deposit", amount: 400, status: "funded" },
            { id: "m2", title: "Completion", amount: 600, status: "pending" },
          ],
        },
      });

      // Unassigned trader cannot propose variation
      await expect(
        executeQuoteCommand({
          db,
          identity: otherTraderActor,
          idempotencyKey: "var_unauth_01",
          command: {
            type: "ProposeVariation",
            payload: { jobId: "job_var", quoteId: "q_var", newAmount: 1200, reason: "Unauthorized attempt" },
          },
        })
      ).rejects.toThrow();

      // Proposed amount below locked funded floor (£400) must be rejected
      await expect(
        executeQuoteCommand({
          db,
          identity: traderActor,
          idempotencyKey: "var_below_floor_01",
          command: {
            type: "ProposeVariation",
            payload: { jobId: "job_var", quoteId: "q_var", newAmount: 300, reason: "Trying to go below funded deposit" },
          },
        })
      ).rejects.toThrow(/cannot be lower than/i);

      // Valid proposal by assigned trader (£1000 -> £1250)
      const proposed = await executeQuoteCommand({
        db,
        identity: traderActor,
        idempotencyKey: "var_prop_01",
        command: {
          type: "ProposeVariation",
          payload: {
            jobId: "job_var",
            quoteId: "q_var",
            newAmount: 1250,
            reason: "Rotten subfloor joists discovered requiring replacement.",
          },
        },
      });
      const pendingVarId = proposed.quote?.pendingVariation?.id;
      expect(pendingVarId).toBeTruthy();

      // Homeowner declines first -> accepted quote MUST remain accepted at £1000
      await executeQuoteCommand({
        db,
        identity: homeownerActor,
        idempotencyKey: "var_rej_01",
        command: {
          type: "RejectVariation",
          payload: {
            jobId: "job_var",
            quoteId: "q_var",
            variationId: pendingVarId,
            reason: "Too expensive, let's adjust.",
          },
        },
      });

      let quoteSnap = await db.collection("jobs").doc("job_var").collection("quotes").doc("q_var").get();
      expect(quoteSnap.data().status).toBe("accepted");
      expect(quoteSnap.data().amount).toBe(1000);
      expect(quoteSnap.data().pendingVariation).toBeNull();

      // Trader proposes revised variation (£1000 -> £1180) and homeowner approves
      const proposed2 = await executeQuoteCommand({
        db,
        identity: traderActor,
        idempotencyKey: "var_prop_02",
        command: {
          type: "ProposeVariation",
          payload: {
            jobId: "job_var",
            quoteId: "q_var",
            newAmount: 1180,
            reason: "Agreed revised subfloor repair materials & labour.",
          },
        },
      });
      const pendingVarId2 = proposed2.quote?.pendingVariation?.id;
      expect(pendingVarId2).toBeTruthy();

      const approved = await executeQuoteCommand({
        db,
        identity: homeownerActor,
        idempotencyKey: "var_app_02",
        command: {
          type: "ApproveVariation",
          payload: {
            jobId: "job_var",
            quoteId: "q_var",
            variationId: pendingVarId2,
          },
        },
      });
      expect(approved.quote?.amount).toBe(1180);

      quoteSnap = await db.collection("jobs").doc("job_var").collection("quotes").doc("q_var").get();
      const jobSnap = await db.collection("jobs").doc("job_var").get();
      expect(quoteSnap.data().amount).toBe(1180);
      expect(quoteSnap.data().milestones).toHaveLength(3);
      expect(quoteSnap.data().milestones[2].amount).toBe(180);
      expect(quoteSnap.data().milestones[2].status).toBe("pending");
      expect(jobSnap.data().agreedAmount).toBe(1180);
      expect(jobSnap.data().approvedVariationCount).toBe(1);
    });
  });

  describe("Phase 3: Fairness Counters, Two-Step Completion Sign-Off & Priority Offers Distribution", () => {
    it("maintains Fairness Engine counters across CreateQuote -> AcceptQuote -> CompleteJob and supports two-step sign-off", async () => {
      const db = createInMemoryFirestore({
        "jobs/job_f1": {
          homeownerId: "homeowner_1",
          title: "Garden Fencing",
          status: "open",
          quoteCount: 0,
          quotesCount: 0,
        },
        "users/trader_1": {
          name: "Fence Pro",
          role: "tradesperson",
          verificationStatus: "verified",
          tier: "payg",
          totalQuotesSubmitted: 0,
          totalQuotesWon: 0,
          activeJobsCount: 0,
        },
      });

      const created = await executeQuoteCommand({
        db,
        identity: traderActor,
        idempotencyKey: "f_create_1",
        command: {
          type: "CreateQuote",
          payload: {
            jobId: "job_f1",
            amount: 800,
            coverNote: "New featheredge panels.",
          },
        },
      });

      let traderDoc = (await db.collection("users").doc("trader_1").get()).data();
      expect(traderDoc.totalQuotesSubmitted).toBe(1);

      await executeQuoteCommand({
        db,
        identity: homeownerActor,
        idempotencyKey: "f_accept_1",
        command: {
          type: "AcceptQuote",
          payload: {
            jobId: "job_f1",
            quoteId: created.quoteId,
          },
        },
      });

      traderDoc = (await db.collection("users").doc("trader_1").get()).data();
      expect(traderDoc.totalQuotesWon).toBe(1);
      expect(traderDoc.activeJobsCount).toBe(1);
      expect(traderDoc.quoteWinRate).toBe(1);

      // Start job -> Request completion sign-off -> Complete job
      await db.collection("jobs").doc("job_f1").update({ status: "in_progress" });

      // Unauthorized actor (homeowner) cannot request trader completion sign-off
      await expect(
        executeRequestCompletionSignOffCommand({
          db,
          identity: homeownerActor,
          jobId: "job_f1",
        })
      ).rejects.toThrow();

      const signOff = await executeRequestCompletionSignOffCommand({
        db,
        identity: traderActor,
        jobId: "job_f1",
        completionNotes: "All 12 panels fitted and waste cleared.",
      });
      expect(signOff.success).toBe(true);
      expect(signOff.completionNotes).toBe("All 12 panels fitted and waste cleared.");

      await executeJobLifecycleCommand({
        db,
        identity: homeownerActor,
        idempotencyKey: "f_complete_1",
        command: {
          type: "CompleteJob",
          payload: { jobId: "job_f1" },
        },
      });

      traderDoc = (await db.collection("users").doc("trader_1").get()).data();
      expect(traderDoc.activeJobsCount).toBe(0);
    });

    it("honors Priority Offers admin toggle, updates rolling 24h lead saturation, blocks suspended direct invites, and dispatches deferred pushes once exclusiveUntil expires", async () => {
      const futureExclusive = new Date(Date.now() + 30 * 60 * 1000).toISOString();

      // 1. Admin disables exclusiveLeads gating -> non-exclusive trader notified immediately
      const dbDisabled = createInMemoryFirestore({
        "platform_config/global": {
          paywallEnabled: true,
          paidAddons: { exclusiveLeads: { enabled: false } },
        },
        "jobs/job_p1": {
          title: "Leak Repair",
          category: "Plumbing",
          status: "open",
          quoteCount: 0,
          exclusiveUntil: futureExclusive,
        },
        "users/t_std": {
          role: "tradesperson",
          verificationStatus: "verified",
          verified: true,
          primaryTrade: "Plumbing",
          trades: ["Plumbing"],
          city: "London",
          postcode: "SW1A 1AA",
          serviceArea: "London",
          recentLeadsTimestamps: [],
        },
      });

      const resDisabled = await distributeJobLeadsAuthoritative({
        db: dbDisabled,
        jobId: "job_p1",
        jobData: {
          title: "Leak Repair",
          category: "Plumbing",
          city: "London",
          postcode: "SW1A 1AA",
          exclusiveUntil: futureExclusive,
        },
      });
      expect(resDisabled.notifiedCount).toBe(1);
      const jobAfterDisabled = (await dbDisabled.collection("jobs").doc("job_p1").get()).data();
      expect(jobAfterDisabled.deferredPushTraderIds || []).toEqual([]);
      const traderAfterDisabled = (await dbDisabled.collection("users").doc("t_std").get()).data();
      expect(traderAfterDisabled.recentLeadsReceived24h).toBe(1);

      // 2. Direct 1-to-1 invite skips suspended trader
      const dbSuspended = createInMemoryFirestore({
        "users/t_susp": {
          role: "tradesperson",
          verificationStatus: "verified",
          isSuspended: true,
          primaryTrade: "Plumbing",
        },
      });
      const resSusp = await distributeJobLeadsAuthoritative({
        db: dbSuspended,
        jobId: "job_s1",
        jobData: {
          title: "Tap Fix",
          category: "Plumbing",
          isDirectJob: true,
          visibility: "private",
          targetTradespersonId: "t_susp",
        },
      });
      expect(resSusp.notifiedCount).toBe(0);

      // 3. Deferred FCM pushes fire when exclusiveUntil expires, and skip full (5-quote) jobs
      const pastExclusive = new Date(Date.now() - 60_000).toISOString();
      const dbDeferred = createInMemoryFirestore({
        "jobs/job_open": {
          title: "Socket Install",
          category: "Electrical",
          city: "Leeds",
          status: "open",
          quoteCount: 2,
          exclusiveUntil: pastExclusive,
          deferredPushTraderIds: ["t_a", "t_b"],
        },
        "jobs/job_full": {
          title: "Full Job",
          category: "Electrical",
          city: "Leeds",
          status: "quoted",
          quoteCount: 5,
          exclusiveUntil: pastExclusive,
          deferredPushTraderIds: ["t_c"],
        },
      });

      const pushMock = vi.fn(async () => {});
      const unlocked = await dispatchDeferredExclusiveWindowPushes({
        db: dbDeferred,
        nowMs: Date.now(),
        dispatchFcmPush: pushMock,
      });

      expect(unlocked.jobsUnlocked).toBe(1);
      expect(unlocked.pushesDispatched).toBe(2);
      expect(pushMock).toHaveBeenCalledTimes(2);
      expect((await dbDeferred.collection("jobs").doc("job_open").get()).data().deferredPushDispatchedAt).toBeTruthy();

      // Re-running after dispatch must be idempotent (0 duplicate pushes)
      const secondRun = await dispatchDeferredExclusiveWindowPushes({
        db: dbDeferred,
        nowMs: Date.now(),
        dispatchFcmPush: pushMock,
      });
      expect(secondRun.jobsUnlocked).toBe(0);
      expect(secondRun.pushesDispatched).toBe(0);
    });
  });
});
