import { describe, it, expect, vi } from "vitest";
import type { CanonicalIdentity } from "@/src/server/identity";
import { executeCreateBomOrderCommand } from "@/src/server/stage1Commands";
import { updateBomOrderStatusCommand } from "@/src/server/bomOrderLifecycle";
import {
  DEFAULT_BOM_SETTLEMENT_CONFIG,
  computeAuthoritativeBomChargePence,
  computeFairLineDisputeAllocation,
  createBomCheckoutSessionCommand,
  executeConfirmBomInspectionCommand,
  executeFlagBomLineIssueCommand,
  executeResolveBomLineDisputeCommand,
  executeSwitchToExpressCourierCommand,
  fulfillBomOrderPaymentCommand,
  getBomSettlementConfig,
  publishJustInTimeCourierJob,
  runBomEscrowAutoReleaseCron,
  runPreStartSiteReadinessCheckCron,
  saveBomSettlementConfigCommand,
  syncCourierJobLifecycleToBomOrder,
} from "@/src/server/bomSettlementEngine";

function makeIdentity(uid: string, accountType = "homeowner", isAdmin = false): CanonicalIdentity {
  return {
    uid,
    email: `${uid}@anytrader.test`,
    accountType,
    role: accountType,
    isAdmin,
  } as unknown as CanonicalIdentity;
}

// Lightweight in-memory Firestore mock supporting queries, transactions, reads, and writes
function createMockFirestore(initialCollections: Record<string, Record<string, any>> = {}) {
  const store: Record<string, Map<string, any>> = {};
  for (const [col, docs] of Object.entries(initialCollections)) {
    store[col] = new Map(Object.entries(docs).map(([id, data]) => [id, structuredClone(data)]));
  }
  const getCol = (name: string) => {
    if (!store[name]) store[name] = new Map();
    return store[name];
  };
  let autoIdSeq = 1;

  const makeDocRef = (colName: string, docId: string): any => ({
    id: docId,
    path: `${colName}/${docId}`,
    get: async () => {
      const data = getCol(colName).get(docId);
      return {
        id: docId,
        exists: data !== undefined,
        data: () => (data !== undefined ? structuredClone(data) : undefined),
      };
    },
    set: async (data: any, opts?: { merge?: boolean }) => {
      const col = getCol(colName);
      if (opts?.merge && col.has(docId)) {
        col.set(docId, { ...col.get(docId), ...structuredClone(data) });
      } else {
        col.set(docId, structuredClone(data));
      }
    },
    update: async (patch: any) => {
      const col = getCol(colName);
      const current = col.get(docId) || {};
      const next = { ...current };
      for (const [k, v] of Object.entries(patch)) {
        next[k] = structuredClone(v);
      }
      col.set(docId, next);
    },
    collection: (sub: string) => makeCollectionRef(`${colName}/${docId}/${sub}`),
  });

  const makeQuery = (colName: string, filters: Array<{ field: string; op: string; value: any }>) => ({
    where: (field: string, op: string, value: any) =>
      makeQuery(colName, [...filters, { field, op, value }]),
    limit: (_n: number) => makeQuery(colName, filters),
    get: async () => {
      const matches: any[] = [];
      for (const [id, data] of getCol(colName).entries()) {
        const ok = filters.every((f) => {
          const v = data?.[f.field];
          if (f.op === "==") return v === f.value;
          if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(v);
          return true;
        });
        if (ok) {
          matches.push({ id, exists: true, data: () => structuredClone(data) });
        }
      }
      return { empty: matches.length === 0, docs: matches };
    },
  });

  const makeCollectionRef = (colName: string): any => ({
    doc: (docId?: string) =>
      makeDocRef(colName, docId || `auto_${colName.replace(/\//g, "_")}_${autoIdSeq++}`),
    add: async (data: any) => {
      const id = `auto_${colName.replace(/\//g, "_")}_${autoIdSeq++}`;
      getCol(colName).set(id, structuredClone(data));
      return makeDocRef(colName, id);
    },
    where: (field: string, op: string, value: any) =>
      makeQuery(colName, [{ field, op, value }]),
    limit: (_n: number) => makeQuery(colName, []),
    get: async () => makeQuery(colName, []).get(),
  });

  return {
    collection: (colName: string) => makeCollectionRef(colName),
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      const tx = {
        get: (ref: any) => ref.get(),
        set: (ref: any, data: any, opts?: any) => ref.set(data, opts),
        update: (ref: any, patch: any) => ref.update(patch),
      };
      return fn(tx);
    },
    _store: store,
    _getCol: getCol,
  };
}

describe("AnyTrader Supply Network & Smart BOM — Phase 2", () => {
  // =========================================================================
  // 1. Real Stripe Checkout & Webhook Escrow Funding
  // =========================================================================
  describe("1. Real Stripe Checkout & Webhook Escrow Funding", () => {
    it("computes server-authoritative BOM charge including pre-funded courier fee and names VAT invoice recipient accurately", async () => {
      const db = createMockFirestore({
        users: {
          home_1: { name: "Sarah Jenkins", email: "sarah@example.com" },
          trader_1: { businessName: "Apex Heating Ltd", email: "apex@example.com" },
        },
        bom_orders: {
          bom_100: {
            id: "bom_100",
            jobId: "job_100",
            homeownerId: "home_1",
            homeownerName: "Sarah Jenkins",
            tradespersonId: "trader_1",
            tradespersonName: "Apex Heating Ltd",
            selectedMerchant: "Screwfix Trade",
            pickupReferenceCode: "AT-SCR-554433",
            fulfillmentType: "courier_dispatch",
            subtotalCost: 200,
            vatAmount: 40,
            totalAmount: 240,
            courierDetails: { courierFee: 28, dispatchHoldState: "held_until_ready" },
            bomOrderPaid: false,
            status: "ordered",
          },
        },
      });

      const stripeMock: any = {
        checkout: {
          sessions: {
            create: vi.fn(async (args: any) => ({
              id: "cs_test_bom_100",
              url: "https://checkout.stripe.com/c/pay/cs_test_bom_100",
              args,
            })),
          },
        },
      };

      const res = await createBomCheckoutSessionCommand({
        db,
        stripeClient: stripeMock,
        identity: makeIdentity("home_1", "homeowner"),
        orderId: "bom_100",
        originUrl: "https://anytrader.app",
        payload: { paymentKind: "order_full", returnPath: "/job/job_100" },
      });

      expect(res.chargeAmountGbp).toBe(268); // £240 inc VAT + £28 courier fee
      expect(res.vatInvoiceRecipientName).toBe("Sarah Jenkins");
      expect(res.sessionId).toBe("cs_test_bom_100");
      expect(stripeMock.checkout.sessions.create).toHaveBeenCalledTimes(1);
      const stripeArgs = stripeMock.checkout.sessions.create.mock.calls[0][0];
      expect(stripeArgs.line_items).toHaveLength(2);
      expect(stripeArgs.line_items[0].price_data.unit_amount).toBe(24000);
      expect(stripeArgs.line_items[1].price_data.unit_amount).toBe(2800);
      expect(stripeArgs.metadata.type).toBe("bom_order_payment");
      expect(stripeArgs.metadata.orderId).toBe("bom_100");
      expect(stripeArgs.metadata.payerRole).toBe("homeowner");

      // Non-participant blocked with 403
      await expect(
        createBomCheckoutSessionCommand({
          db,
          stripeClient: stripeMock,
          identity: makeIdentity("stranger_99", "homeowner"),
          orderId: "bom_100",
          originUrl: "https://anytrader.app",
          payload: {},
        })
      ).rejects.toThrow(/participants/i);
    });

    it("fulfills verified Stripe webhook payment idempotently, writes payment_ledger, syncs job.bomOrderPaid, and blocks underpayment", async () => {
      const db = createMockFirestore({
        jobs: {
          job_100: { id: "job_100", title: "Boiler Install", homeownerId: "home_1", tradespersonId: "trader_1" },
        },
        bom_orders: {
          bom_100: {
            id: "bom_100",
            jobId: "job_100",
            homeownerId: "home_1",
            homeownerName: "Sarah Jenkins",
            tradespersonId: "trader_1",
            tradespersonName: "Apex Heating Ltd",
            selectedMerchant: "Screwfix Trade",
            pickupReferenceCode: "AT-SCR-554433",
            fulfillmentType: "trader_collect",
            subtotalCost: 100,
            vatAmount: 20,
            totalAmount: 120,
            bomOrderPaid: false,
            status: "ordered",
          },
        },
      });

      // Underpayment rejected
      await expect(
        fulfillBomOrderPaymentCommand({
          db,
          orderId: "bom_100",
          sessionId: "cs_bad",
          amountPaidPence: 5000, // £50 instead of £120
        })
      ).rejects.toThrow(/below authoritative order total/i);

      // Exact payment succeeds
      const first = await fulfillBomOrderPaymentCommand({
        db,
        orderId: "bom_100",
        sessionId: "cs_live_100",
        amountPaidPence: 12000,
        paymentIntentId: "pi_live_100",
        eventId: "evt_live_100",
        payerUid: "trader_1",
        payerRole: "tradesperson",
        vatInvoiceRecipientName: "Apex Heating Ltd",
      });
      expect(first.alreadyFulfilled).toBe(false);
      expect(first.paidAmountGbp).toBe(120);

      const orderDoc = (await db.collection("bom_orders").doc("bom_100").get()).data();
      expect(orderDoc.bomOrderPaid).toBe(true);
      expect(orderDoc.escrowStatus).toBe("held_in_escrow");
      expect(orderDoc.vatInvoiceRecipientName).toBe("Apex Heating Ltd");
      expect(orderDoc.vatInvoiceRecipientRole).toBe("tradesperson");

      const jobDoc = (await db.collection("jobs").doc("job_100").get()).data();
      expect(jobDoc.bomOrderPaid).toBe(true);

      const ledgerDoc = (await db.collection("payment_ledger").doc("bom_pay_bom_100_order_full").get()).data();
      expect(ledgerDoc.amountGbp).toBe(120);

      // Replay is idempotent
      const replay = await fulfillBomOrderPaymentCommand({
        db,
        orderId: "bom_100",
        sessionId: "cs_live_100",
        amountPaidPence: 12000,
      });
      expect(replay.alreadyFulfilled).toBe(true);
    });

    it("supports upgrade_delta Stripe checkout for showroom finish upgrades", () => {
      const charge = computeAuthoritativeBomChargePence(
        { id: "bom_up", pickupReferenceCode: "AT-PASS-111222", upgradeDeltaGbp: 75.5 },
        "upgrade_delta"
      );
      expect(charge.chargeAmountGbp).toBe(75.5);
      expect(charge.chargeAmountPence).toBe(7550);
    });
  });

  // =========================================================================
  // 2. Just-in-Time Category 84 Courier Dispatch & 2-Way Live Sync
  // =========================================================================
  describe("2. Just-in-Time Category 84 Courier Dispatch & 2-Way Live Sync", () => {
    it("holds courier dispatch at creation, auto-publishes Category 84 job ONLY on ready_for_pickup, and mirrors driver_assigned -> picked_up -> delivered + 24h inspection start", async () => {
      const db = createMockFirestore({
        users: {
          trader_1: { businessName: "Prime Plumbing Ltd", role: "tradesperson" },
          home_1: { name: "Alex Homeowner", role: "homeowner" },
        },
        jobs: {
          job_200: {
            id: "job_200",
            title: "Bathroom Refit",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            acceptedTradespersonId: "trader_1",
            status: "accepted",
          },
        },
      });

      // Step A: Order created with courier_dispatch -> MUST be held_until_ready, NO courier job published yet!
      const created = await executeCreateBomOrderCommand({
        db,
        identity: makeIdentity("trader_1", "tradesperson"),
        payload: {
          jobId: "job_200",
          jobTitle: "Bathroom Refit",
          homeownerId: "home_1",
          homeownerName: "Alex Homeowner",
          items: [
            { id: "i1", name: "22mm Copper Pipe", quantity: 4, unit: "lengths", unitCost: 25, category: "Plumbing & Heating" },
          ],
          selectedMerchant: {
            brand: "Screwfix",
            merchantName: "Screwfix Trade",
            branchAddress: "Unit 3 Trade Park, London",
            basketTotal: 100,
          },
          fulfillmentType: "courier_dispatch",
          courierDetails: {
            vanType: "swb_transit",
            vanTypeLabel: "SWB Transit",
            deliveryWindow: "early_morning_0800",
            scheduledTime: "Tomorrow 08:00",
            pickupBranch: "Unit 3 Trade Park",
            pickupAddress: "Unit 3 Trade Park, London",
            deliveryAddress: "14 High Street, SW1A 1AA",
            estimatedDistanceMiles: 2.1,
            courierFee: 28,
            platformCommission: 3.36,
            driverPayout: 24.64,
            status: "unassigned",
          },
          paymentSource: "homeowner_materials_escrow",
        },
      });

      expect(created.status).toBe("ordered");
      expect(created.courierDetails.dispatchHoldState).toBe("held_until_ready");
      expect(created.courierDetails.status).toBe("unassigned");
      expect(created.courierDetails.linkedCourierJobId).toBeUndefined();

      // Premature publish call while still 'ordered' must refuse
      const earlyAttempt = await publishJustInTimeCourierJob({
        db,
        orderId: created.id,
        actorUid: "trader_1",
      });
      expect(earlyAttempt.published).toBe(false);

      // Mark order paid via Stripe webhook
      await fulfillBomOrderPaymentCommand({
        db,
        orderId: created.id,
        sessionId: "cs_200",
        amountPaidPence: Math.round((created.totalAmount + 28) * 100),
      });

      // Step B: Merchant marks ready_for_pickup -> auto-publishes Category 84 courier job with Handover PIN!
      const readyRes = await updateBomOrderStatusCommand({
        db,
        identity: makeIdentity("trader_1", "tradesperson"),
        orderId: created.id,
        input: { status: "ready_for_pickup", note: "Trade Bay 4" },
      });

      expect(readyRes.status).toBe("ready_for_pickup");
      expect(readyRes.courierDispatchPublished).toBe(true);
      expect(readyRes.linkedCourierJobId).toBe(`bom_courier_${created.id}`);

      const courierJobDoc = (await db.collection("jobs").doc(readyRes.linkedCourierJobId!).get()).data();
      expect(courierJobDoc.isBOMDeliveryJob).toBe(true);
      expect(courierJobDoc.bomOrderId).toBe(created.id);
      expect(courierJobDoc.metadata.handoverPin).toBe(created.handoverPin);
      expect(courierJobDoc.metadata.bayReference).toBe("Trade Bay 4");

      // Step C: 2-Way Live Sync — Driver Assigned
      await syncCourierJobLifecycleToBomOrder({
        db,
        courierJobData: courierJobDoc,
        courierJobId: courierJobDoc.id,
        eventType: "driver_assigned",
        driverUid: "courier_77",
        driverName: "Sam Van Services",
      });
      let syncedOrder = (await db.collection("bom_orders").doc(created.id).get()).data();
      expect(syncedOrder.courierDetails.status).toBe("driver_assigned");
      expect(syncedOrder.courierDetails.driverName).toBe("Sam Van Services");

      // Step D: 2-Way Live Sync — Driver Starts Job (Picked Up -> out_for_delivery)
      await syncCourierJobLifecycleToBomOrder({
        db,
        courierJobData: courierJobDoc,
        courierJobId: courierJobDoc.id,
        eventType: "picked_up",
        driverUid: "courier_77",
        driverName: "Sam Van Services",
      });
      syncedOrder = (await db.collection("bom_orders").doc(created.id).get()).data();
      expect(syncedOrder.status).toBe("out_for_delivery");
      expect(syncedOrder.courierDetails.status).toBe("picked_up");

      // Step E: 2-Way Live Sync — Driver Completes Job (Delivered + POD + 24h inspection countdown starts)
      await syncCourierJobLifecycleToBomOrder({
        db,
        courierJobData: courierJobDoc,
        courierJobId: courierJobDoc.id,
        eventType: "delivered",
        driverUid: "courier_77",
        driverName: "Sam Van Services",
        podPhotoUrl: "https://storage.googleapis.com/anytrader/pod/order200.jpg",
      });
      syncedOrder = (await db.collection("bom_orders").doc(created.id).get()).data();
      expect(syncedOrder.status).toBe("delivered");
      expect(syncedOrder.courierDetails.podPhotoUrl).toBe(
        "https://storage.googleapis.com/anytrader/pod/order200.jpg"
      );
      expect(syncedOrder.escrowStatus).toBe("inspection_window");
      expect(syncedOrder.inspectionWindowEndsAt).toBeTruthy();

      const parentJob = (await db.collection("jobs").doc("job_200").get()).data();
      expect(parentJob.bomStatus).toBe("delivered");
    });
  });

  // =========================================================================
  // 3. 24-Hour Pre-Start Site Readiness Check & 1-Tap Switch to Express Courier
  // =========================================================================
  describe("3. 24-Hour Pre-Start Site Readiness Check & Express Courier Upgrade", () => {
    it("alerts Homeowner & Trader within 24h of job start when materials are not on site, deduplicates, and skips confirmed jobs", async () => {
      const now = new Date("2026-12-12T10:00:00.000Z");
      const in12Hours = new Date(now.getTime() + 12 * 3600 * 1000).toISOString();

      const db = createMockFirestore({
        jobs: {
          job_unready: {
            id: "job_unready",
            title: "Kitchen Rewire",
            status: "accepted",
            scheduledStartDate: in12Hours,
            homeownerId: "home_1",
            acceptedTradespersonId: "trader_1",
            hasBOMOrder: true,
            bomOrderId: "bom_unready",
          },
          job_ready: {
            id: "job_ready",
            title: "Loft Boarding",
            status: "accepted",
            scheduledStartDate: in12Hours,
            homeownerId: "home_2",
            acceptedTradespersonId: "trader_2",
            hasBOMOrder: true,
            bomOrderId: "bom_ready",
          },
        },
        bom_orders: {
          bom_unready: {
            id: "bom_unready",
            jobId: "job_unready",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            selectedMerchant: "Toolstation",
            pickupReferenceCode: "AT-TOO-999111",
            status: "ready_for_pickup",
            onSiteConfirmed: false,
          },
          bom_ready: {
            id: "bom_ready",
            jobId: "job_ready",
            homeownerId: "home_2",
            tradespersonId: "trader_2",
            selectedMerchant: "Travis Perkins",
            pickupReferenceCode: "AT-TRA-222333",
            status: "collected",
            onSiteConfirmed: true,
          },
        },
      });

      const firstRun = await runPreStartSiteReadinessCheckCron(db, now);
      expect(firstRun.alertsDispatched).toBe(2); // Both homeowner & trader alerted
      expect(firstRun.flaggedJobIds).toEqual(["job_unready"]);
      expect(db._getCol("notifications").size).toBe(2);

      // Second run deduplicates cleanly
      const secondRun = await runPreStartSiteReadinessCheckCron(db, now);
      expect(secondRun.alertsDispatched).toBe(0);
    });

    it("upgrades an uncollected ready_for_pickup self-collect order to Express Courier and publishes immediately", async () => {
      const db = createMockFirestore({
        bom_orders: {
          bom_switch: {
            id: "bom_switch",
            jobId: "job_sw",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            selectedMerchant: "Screwfix Trade",
            merchantBranch: "Unit 3 Trade Park",
            pickupReferenceCode: "AT-SCR-777888",
            handoverPin: "482910",
            fulfillmentType: "homeowner_collect",
            status: "ready_for_pickup",
            items: [{ id: "i1", name: "Tiles", quantity: 5, unitCost: 20 }],
            itemCount: 1,
          },
        },
      });

      const switched = await executeSwitchToExpressCourierCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        orderId: "bom_switch",
        payload: { vanType: "swb_van", deliveryAddress: "22 Oak Road, W1A 1AA" },
      });

      expect(switched.success).toBe(true);
      expect(switched.courierFeeGbp).toBe(32);
      expect(switched.publishedImmediately).toBe(true);
      expect(switched.linkedCourierJobId).toBe("bom_courier_bom_switch");
    });
  });

  // =========================================================================
  // 4. Fair Line-Item Partial Hold, 24h Auto-Release & Micro-Dispute Auto-Credit
  // =========================================================================
  describe("4. Fair Line-Item Partial Hold, Micro-Dispute Auto-Credit & 24h Auto-Release", () => {
    it("holds ONLY the wrong low-value line item (£14.40 <= £25) while keeping undisputed balance (£485.60) releasable, and supports 1-tap Refund Without Return", async () => {
      const allocation = computeFairLineDisputeAllocation({
        orderTotalGbp: 500,
        disputedItemsTotalGbp: 14.4,
        isCatastrophic: false,
        microDisputeThresholdGbp: 25,
      });
      expect(allocation.holdType).toBe("line_item_partial");
      expect(allocation.heldAmountGbp).toBe(14.4);
      expect(allocation.undisputedReleaseAmountGbp).toBe(485.6);
      expect(allocation.isMicroDispute).toBe(true);

      const db = createMockFirestore({
        bom_orders: {
          bom_500: {
            id: "bom_500",
            jobId: "job_500",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            selectedMerchant: "City Plumbing",
            fulfillmentType: "courier_dispatch",
            status: "delivered",
            bomOrderPaid: true,
            paidAmountGbp: 500,
            totalAmount: 500,
            escrowStatus: "inspection_window",
            inspectionWindowEndsAt: "2026-12-10T10:00:00.000Z", // expired
            heldAmountGbp: 0,
            releasedAmountGbp: 0,
            refundedAmountGbp: 0,
            items: [
              { id: "boiler", name: "Combi Boiler Pack", quantity: 1, unitCost: 404.67 },
              { id: "elbow", name: "22mm Brass Elbow", quantity: 2, unitCost: 6.0 },
            ],
          },
        },
      });

      // Flag 2x £6 (+20% VAT = £14.40) wrong item
      const flagged = await executeFlagBomLineIssueCommand({
        db,
        identity: makeIdentity("trader_1", "tradesperson"),
        orderId: "bom_500",
        payload: {
          itemId: "elbow",
          affectedQuantity: 2,
          reason: "wrong_item",
          description: "Supplied 15mm compression elbows instead of 22mm",
          photoProofUrl: "https://storage.googleapis.com/anytrader/dispute/elbow.jpg",
        },
      });

      expect(flagged.holdType).toBe("line_item_partial");
      expect(flagged.disputedAmountGbp).toBe(14.4);
      expect(flagged.undisputedReleaseAmountGbp).toBe(485.6);
      expect(flagged.isMicroDispute).toBe(true);

      // Hourly 24h auto-release cron releases ONLY the £485.60 undisputed funds while £14.40 stays held!
      const autoRel = await runBomEscrowAutoReleaseCron(
        db,
        new Date("2026-12-12T12:00:00.000Z")
      );
      expect(autoRel.releasedOrders).toBe(1);
      expect(autoRel.totalReleasedGbp).toBe(485.6);

      const orderAfterRelease = (await db.collection("bom_orders").doc("bom_500").get()).data();
      expect(orderAfterRelease.releasedAmountGbp).toBe(485.6);
      expect(orderAfterRelease.heldAmountGbp).toBe(14.4);
      expect(orderAfterRelease.escrowStatus).toBe("partial_hold");

      // 1-tap Refund Without Return closes micro-dispute cleanly
      const resolved = await executeResolveBomLineDisputeCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        disputeId: flagged.disputeId,
        payload: { resolution: "refund_without_return", note: "Credit issued; keep fittings" },
      });
      expect(resolved.refundedGbp).toBe(14.4);

      const orderFinal = (await db.collection("bom_orders").doc("bom_500").get()).data();
      expect(orderFinal.heldAmountGbp).toBe(0);
      expect(orderFinal.refundedAmountGbp).toBe(14.4);
      expect(orderFinal.escrowStatus).toBe("released");
    });

    it("blocks non-admin direct refund_without_return above micro-dispute threshold and holds 100% on catastrophic not_delivered", async () => {
      const db = createMockFirestore({
        bom_orders: {
          bom_big: {
            id: "bom_big",
            jobId: "job_big",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            selectedMerchant: "Travis Perkins",
            status: "delivered",
            bomOrderPaid: true,
            paidAmountGbp: 600,
            totalAmount: 600,
            escrowStatus: "inspection_window",
            inspectionWindowEndsAt: "2026-12-10T10:00:00.000Z",
            items: [{ id: "door", name: "Oak Fire Door", quantity: 1, unitCost: 100 }],
          },
          bom_missing: {
            id: "bom_missing",
            jobId: "job_m",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            selectedMerchant: "Jewson",
            status: "delivered",
            bomOrderPaid: true,
            paidAmountGbp: 400,
            totalAmount: 400,
            escrowStatus: "inspection_window",
            inspectionWindowEndsAt: "2026-12-10T10:00:00.000Z",
            items: [{ id: "sand", name: "Bulk Sand Bag", quantity: 4, unitCost: 83.33 }],
          },
        },
      });

      // £120 inc VAT > £25 threshold -> NOT a micro-dispute
      const bigDispute = await executeFlagBomLineIssueCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        orderId: "bom_big",
        payload: {
          itemId: "door",
          affectedQuantity: 1,
          reason: "damaged",
          description: "Oak fire door cracked along hinge stile",
        },
      });
      expect(bigDispute.isMicroDispute).toBe(false);
      expect(bigDispute.disputedAmountGbp).toBe(120);

      // Non-admin blocked from 1-tap refund_without_return above £25 cap
      await expect(
        executeResolveBomLineDisputeCommand({
          db,
          identity: makeIdentity("home_1", "homeowner"),
          disputeId: bigDispute.disputeId,
          payload: { resolution: "refund_without_return" },
        })
      ).rejects.toThrow(/threshold/i);

      // Catastrophic not_delivered -> holds 100% & skipped by 24h auto-release cron
      const catDispute = await executeFlagBomLineIssueCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        orderId: "bom_missing",
        payload: {
          reason: "not_delivered",
          description: "Entire order never arrived at property",
        },
      });
      expect(catDispute.holdType).toBe("full_order");
      expect(catDispute.disputedAmountGbp).toBe(400);

      const cronOut = await runBomEscrowAutoReleaseCron(
        db,
        new Date("2026-12-12T12:00:00.000Z")
      );
      // bom_big releases £480 undisputed, bom_missing is skipped completely (0 released)
      expect(cronOut.releasedOrderIds).toEqual(["bom_big"]);
      expect(cronOut.totalReleasedGbp).toBe(480);
    });

    it("supports buyer 1-tap All Good inspection release and Admin settlement policy configuration", async () => {
      const db = createMockFirestore({
        bom_orders: {
          bom_ok: {
            id: "bom_ok",
            jobId: "job_ok",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            selectedMerchant: "Screwfix Trade",
            status: "collected",
            bomOrderPaid: true,
            paidAmountGbp: 180,
            totalAmount: 180,
            escrowStatus: "inspection_window",
            heldAmountGbp: 0,
            releasedAmountGbp: 0,
            refundedAmountGbp: 0,
          },
        },
      });

      const confirmRes = await executeConfirmBomInspectionCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        orderId: "bom_ok",
      });
      expect(confirmRes.releasedAmountGbp).toBe(180);
      expect(confirmRes.settlementStatus).toBe("released_to_merchant");

      // Admin settlement config saves and validates
      await expect(
        saveBomSettlementConfigCommand({
          db,
          identity: makeIdentity("home_1", "homeowner", false),
          payload: { microDisputeThresholdGbp: 40 },
        })
      ).rejects.toThrow(/administrators/i);

      const saved = await saveBomSettlementConfigCommand({
        db,
        identity: makeIdentity("admin_1", "admin", true),
        payload: { microDisputeThresholdGbp: 35, inspectionWindowHours: 48 },
      });
      expect(saved.microDisputeThresholdGbp).toBe(35);
      expect(saved.inspectionWindowHours).toBe(48);

      const loaded = await getBomSettlementConfig(db);
      expect(loaded.microDisputeThresholdGbp).toBe(35);
      expect(loaded.preStartReadinessHours).toBe(DEFAULT_BOM_SETTLEMENT_CONFIG.preStartReadinessHours);
    });
  });
});
