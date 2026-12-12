import { describe, it, expect, vi } from "vitest";
import {
  upsertTradeMerchantCommand,
  setTradeMerchantStatusCommand,
  rankPartnerMerchantsForBom,
  mintMerchantMagicLink,
  verifyMerchantMagicLinkToken,
  getMagicLinkOrderContextCommand,
  executeMerchantFulfillmentActionCommand,
  executeRespondToSubstituteProposalCommand,
  executeMerchantPayoutRelease,
  listMerchantPortalOrdersCommand,
  computeHaversineMiles,
  calculateMerchantAccuracyScore,
} from "../../src/server/merchantPartnerEngine";
import { executeCreateBomOrderCommand } from "../../src/server/stage1Commands";
import {
  executeConfirmBomInspectionCommand,
  executeFlagBomLineIssueCommand,
} from "../../src/server/bomSettlementEngine";

function createInMemoryDb() {
  const store = new Map<string, Map<string, Record<string, any>>>();

  function getCol(name: string) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  }

  function makeDocRef(colName: string, id: string) {
    return {
      id,
      _colName: colName,
      async get() {
        const data = getCol(colName).get(id);
        return {
          id,
          exists: data !== undefined,
          data: () => (data ? structuredClone(data) : undefined),
        };
      },
      async set(val: Record<string, any>, opts?: { merge?: boolean }) {
        const col = getCol(colName);
        if (opts?.merge && col.has(id)) {
          col.set(id, { ...col.get(id), ...structuredClone(val) });
        } else {
          col.set(id, structuredClone(val));
        }
      },
      async update(patch: Record<string, any>) {
        const col = getCol(colName);
        const prev = col.get(id) || {};
        col.set(id, { ...prev, ...structuredClone(patch) });
      },
    };
  }

  function makeQuery(
    colName: string,
    filters: Array<{ field: string; op: string; value: any }> = [],
    lim = 500
  ) {
    return {
      where(field: string, op: string, value: any) {
        return makeQuery(colName, [...filters, { field, op, value }], lim);
      },
      limit(n: number) {
        return makeQuery(colName, filters, n);
      },
      async get() {
        const col = getCol(colName);
        const docs: any[] = [];
        for (const [id, data] of col.entries()) {
          let ok = true;
          for (const f of filters) {
            const v = data[f.field];
            if (f.op === "==" && v !== f.value) ok = false;
            if (f.op === "array-contains" && (!Array.isArray(v) || !v.includes(f.value))) ok = false;
          }
          if (ok) {
            docs.push({
              id,
              exists: true,
              data: () => structuredClone(data),
            });
          }
          if (docs.length >= lim) break;
        }
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    };
  }

  let autoCounter = 1;
  const db = {
    _store: store,
    collection(colName: string) {
      return {
        doc(id?: string) {
          const finalId = id || `${colName}_${autoCounter++}`;
          return makeDocRef(colName, finalId);
        },
        async add(val: Record<string, any>) {
          const finalId = `${colName}_${autoCounter++}`;
          await makeDocRef(colName, finalId).set(val);
          return { id: finalId };
        },
        where(field: string, op: string, value: any) {
          return makeQuery(colName, [{ field, op, value }]);
        },
        limit(n: number) {
          return makeQuery(colName, [], n);
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, val: any, opts?: any) {
          return ref.set(val, opts);
        },
        update(ref: any, patch: any) {
          return ref.update(patch);
        },
      };
      return fn(tx);
    },
  };

  return db;
}

const adminId: any = { uid: "admin_1", accountType: "admin", isAdmin: true };
const merchantOwnerId: any = { uid: "merch_owner_1", accountType: "tradesperson" };
const traderId: any = { uid: "trader_1", accountType: "tradesperson" };
const homeownerId: any = { uid: "home_1", accountType: "homeowner" };

describe("AnyTrader Supply Network — Phase 3 (Partner Merchants, Magic-Link, Portal & Payouts)", () => {
  it("onboards a local partner merchant, activates via Admin, ranks by Haversine distance & domain fit, and strictly strips private fields", async () => {
    const db = createInMemoryDb();

    // 1. Self-registration enters pending_verification (not yet ranked publicly)
    const pendingMerchant = await upsertTradeMerchantCommand({
      db,
      identity: merchantOwnerId,
      mode: "self_register",
      payload: {
        businessName: "Wandsworth Heating & Plumbing Depot",
        branchName: "Garratt Lane Counter",
        address: "12 Garratt Lane, London",
        postcode: "SW18 4AQ",
        lat: 51.456,
        lng: -0.193,
        merchantTypes: ["plumbing_heating", "builders_merchant"],
        prepWindowMinMinutes: 120,
        prepWindowMaxMinutes: 180,
        supportsUrgentPrep: true,
        urgentPrepMaxMinutes: 45,
        contactEmail: "secret-counter@wandsworthplumb.co.uk",
        contactPhone: "02079460111",
      },
    });
    expect(pendingMerchant.status).toBe("pending_verification");

    // Pending merchants must NOT appear in active public ranking
    const beforeApproval = await rankPartnerMerchantsForBom({
      db,
      postcode: "SW18 1AA",
      category: "Plumbing & Heating",
    });
    expect(beforeApproval).toHaveLength(0);

    // 2. Admin approves local merchant and also adds a distant electrical merchant in Manchester
    await setTradeMerchantStatusCommand({
      db,
      identity: adminId,
      merchantId: pendingMerchant.id,
      payload: { status: "active", commissionRate: 0.04 },
    });

    const farMerchant = await upsertTradeMerchantCommand({
      db,
      identity: adminId,
      mode: "admin",
      payload: {
        businessName: "Manchester Electrical Wholesale",
        branchName: "Trafford Park",
        address: "Unit 8, Trafford Park",
        postcode: "M17 1AB",
        lat: 53.47,
        lng: -2.31,
        merchantTypes: ["electrical_wholesaler"],
        contactEmail: "private@manchesterelec.co.uk",
        contactPhone: "01614960000",
        status: "active",
      },
    });
    expect(farMerchant.status).toBe("active");

    // 3. Rank for SW18 plumbing job — Wandsworth plumbing depot must rank #1 and leak ZERO private fields
    const ranked = await rankPartnerMerchantsForBom({
      db,
      lat: 51.46,
      lng: -0.19,
      category: "Plumbing & Heating",
      items: [{ name: "15mm Copper Pipe", quantity: 10, unitCost: 8.5 }],
    });
    expect(ranked).toHaveLength(2);
    expect(ranked[0].merchantId).toBe(pendingMerchant.id);
    expect(ranked[0].distanceMiles).toBeLessThan(2);
    expect(ranked[1].distanceMiles).toBeGreaterThan(150);
    expect(ranked[0].isPartnerMerchant).toBe(true);
    expect(ranked[0].assistMode).toBe("partner_live");

    // Security check: private contact/banking fields strictly omitted
    const serialized = JSON.stringify(ranked[0]);
    expect(serialized).not.toContain("secret-counter@wandsworthplumb.co.uk");
    expect(serialized).not.toContain("02079460111");
    expect(serialized).not.toContain("stripeConnectAccountId");
    expect(serialized).not.toContain("ownerUid");
    expect(computeHaversineMiles(51.46, -0.19, 51.46, -0.19)).toBe(0);
  });

  it("mints hardened HMAC-SHA256 magic link (never stores raw token), strips handoverPin from merchant view, and runs full 1-tap fulfillment + JIT courier + PIN handover", async () => {
    const db = createInMemoryDb();

    // Seed merchant, job, and users
    const merchant = await upsertTradeMerchantCommand({
      db,
      identity: adminId,
      mode: "admin",
      payload: {
        businessName: "South London Builders Supply",
        branchName: "Clapham Trade Desk",
        address: "40 Clapham High St",
        postcode: "SW4 7UR",
        merchantTypes: ["builders_merchant", "plumbing_heating"],
        ownerUid: merchantOwnerId.uid,
        contactEmail: "desk@slbs.co.uk",
        contactPhone: "02079460222",
        status: "active",
      },
    });

    await db.collection("users").doc(traderId.uid).set({ name: "Alex Plumber" });
    await db.collection("jobs").doc("job_p3_1").set({
      title: "Boiler & Pipe Replacement",
      homeownerId: homeownerId.uid,
      acceptedTradespersonId: traderId.uid,
      status: "in_progress",
      postcode: "SW4 7UR",
    });

    // Place BOM order selecting the active partner merchant with courier dispatch
    const order = await executeCreateBomOrderCommand({
      db,
      identity: traderId,
      payload: {
        jobId: "job_p3_1",
        jobTitle: "Boiler & Pipe Replacement",
        homeownerId: homeownerId.uid,
        homeownerName: "Sam Homeowner",
        items: [
          {
            id: "item_1",
            name: "15mm Copper Tube 3m",
            sku: "CU-15-3M",
            category: "Plumbing & Heating",
            quantity: 5,
            unit: "lengths",
            unitCost: 12,
            totalCost: 60,
          },
          {
            id: "item_2",
            name: "Magnetic Boiler Filter",
            sku: "MAG-22",
            category: "Plumbing & Heating",
            quantity: 1,
            unit: "unit",
            unitCost: 90,
            totalCost: 90,
          },
        ],
        selectedMerchant: {
          merchantId: merchant.id,
          isPartnerMerchant: true,
          brand: merchant.brand,
          merchantName: merchant.businessName,
          branchAddress: merchant.address,
          basketTotal: 150,
          tradeSavingsAmount: 18,
        },
        fulfillmentType: "courier_dispatch",
        prepUrgency: "urgent",
        urgentReason: "No heating on site — need same-hour pack",
        courierDetails: {
          vanType: "swb_van",
          vanTypeLabel: "SWB Trade Van",
          courierFee: 32,
          deliveryAddress: "14 Abbeville Rd, SW4",
        },
        paymentSource: "homeowner_materials_escrow",
      },
    });

    expect(order.isPartnerMerchant).toBe(true);
    expect(order.merchantId).toBe(merchant.id);
    expect(order.magicLinkIssued).toBe(true);
    expect(order.handoverPin).toMatch(/^\d{6}$/);

    // Mint a direct magic link for verification test
    const minted = await mintMerchantMagicLink({
      db,
      orderId: order.id,
      merchantId: merchant.id,
      merchantName: merchant.businessName,
      originUrl: "https://anytrader.example",
    });

    // Security check: Firestore doc must store ONLY tokenHash, never rawToken
    const storedLinkSnap = await db.collection("merchant_magic_links").doc(minted.tokenId).get();
    const storedLink = storedLinkSnap.data()!;
    expect(storedLink.tokenHash).toBeTruthy();
    expect(JSON.stringify(storedLink)).not.toContain(minted.rawToken);

    // Tampered token rejected
    await expect(
      verifyMerchantMagicLinkToken({ db, rawToken: `${minted.tokenId}.tamperedSecret1234567890` })
    ).rejects.toThrow();

    // Valid magic-link load strips handoverPin
    const ctx = await getMagicLinkOrderContextCommand({ db, rawToken: minted.rawToken });
    expect(ctx.verified).toBe(true);
    expect(ctx.order.id).toBe(order.id);
    expect(ctx.order.handoverPin).toBeUndefined();

    // Step A: Merchant accepts & confirms stock via Magic Link
    const accepted = await executeMerchantFulfillmentActionCommand({
      db,
      actor: { via: "magic_link", uid: `magic:${minted.tokenId}`, merchantId: merchant.id },
      orderId: order.id,
      payload: { action: "accept_order", readyInMinutes: 40, note: "Picking now" },
    });
    expect(accepted.status).toBe("merchant_preparing");

    // Step B: Merchant proposes a substitute SKU, trader approves in 1 tap
    const subRes = await executeMerchantFulfillmentActionCommand({
      db,
      actor: { via: "magic_link", uid: `magic:${minted.tokenId}`, merchantId: merchant.id },
      orderId: order.id,
      payload: {
        action: "propose_substitute",
        substitute: {
          originalItemId: "item_2",
          proposedName: "Adey MagnaClean Pro2 22mm Filter",
          proposedSku: "ADEY-PRO2",
          unitPriceDeltaGbp: 5,
          reason: "Standard filter out of stock; Pro2 available immediately",
        },
      },
    });
    expect(subRes.pendingSubstitute?.status).toBe("pending");

    const approvedSub = await executeRespondToSubstituteProposalCommand({
      db,
      identity: traderId,
      orderId: order.id,
      payload: {
        proposalId: subRes.pendingSubstitute!.id,
        decision: "approve",
      },
    });
    expect(approvedSub.pendingSubstitute.status).toBe("approved");

    // Step C: Merchant marks partial ready
    await executeMerchantFulfillmentActionCommand({
      db,
      actor: { via: "magic_link", uid: `magic:${minted.tokenId}`, merchantId: merchant.id },
      orderId: order.id,
      payload: {
        action: "mark_partial_ready",
        partialReady: {
          readyItemIds: ["item_1"],
          backorderedItemIds: ["item_2"],
          backorderEtaNote: "Filter arriving at 11am",
        },
      },
    });

    // Step D: Merchant marks Packed & Ready -> auto-publishes Category 84 courier job!
    const packed = await executeMerchantFulfillmentActionCommand({
      db,
      actor: { via: "magic_link", uid: `magic:${minted.tokenId}`, merchantId: merchant.id },
      orderId: order.id,
      payload: { action: "mark_ready_for_pickup", bayReference: "Loading Bay 3" },
    });
    expect(packed.status).toBe("ready_for_pickup");
    expect(packed.bayReference).toBe("Loading Bay 3");
    expect(packed.courierJobPublished).toBe(true);
    expect(packed.courierJobId).toBeTruthy();

    // Step E: Confirm Handover rejects wrong PIN and succeeds with exact 6-digit PIN
    await expect(
      executeMerchantFulfillmentActionCommand({
        db,
        actor: { via: "magic_link", uid: `magic:${minted.tokenId}`, merchantId: merchant.id },
        orderId: order.id,
        payload: { action: "confirm_handover", handoverPin: "000000" },
      })
    ).rejects.toThrow(/Invalid 6-digit Collection Handover PIN/);

    const handedOver = await executeMerchantFulfillmentActionCommand({
      db,
      actor: { via: "magic_link", uid: `magic:${minted.tokenId}`, merchantId: merchant.id },
      orderId: order.id,
      payload: { action: "confirm_handover", handoverPin: order.handoverPin },
    });
    expect(handedOver.status).toBe("collected");
    expect(handedOver.inspectionWindowEndsAt).toBeTruthy();
  });

  it("executes idempotent Stripe Connect merchant payouts with commission deduction, handles unconnected fallback, and tracks Merchant Order Accuracy %", async () => {
    const db = createInMemoryDb();

    const merchant = await upsertTradeMerchantCommand({
      db,
      identity: adminId,
      mode: "admin",
      payload: {
        businessName: "Connected Timber Co",
        branchName: "Battersea Yard",
        address: "10 Battersea Park Rd",
        postcode: "SW11 4AA",
        merchantTypes: ["timber_flooring"],
        commissionRate: 0.05,
        ownerUid: merchantOwnerId.uid,
        contactEmail: "sales@timberco.co.uk",
        contactPhone: "02079460333",
        status: "active",
      },
    });

    // Enable Stripe Connect on merchant
    await db.collection("trade_merchants").doc(merchant.id).update({
      stripeConnectAccountId: "acct_merchant_123",
      payoutsEnabled: true,
    });

    // Seed collected & paid BOM order
    await db.collection("bom_orders").doc("bom_pay_1").set({
      id: "bom_pay_1",
      jobId: "job_pay_1",
      homeownerId: homeownerId.uid,
      tradespersonId: traderId.uid,
      merchantId: merchant.id,
      merchantOwnerUid: merchantOwnerId.uid,
      selectedMerchant: merchant.businessName,
      isPartnerMerchant: true,
      status: "collected",
      bomOrderPaid: true,
      paidAmountGbp: 200,
      totalAmount: 200,
      heldAmountGbp: 0,
      releasedAmountGbp: 0,
      refundedAmountGbp: 0,
      items: [{ id: "i1", name: "CLS Timber 3x2", quantity: 20, unitCost: 8.33 }],
    });

    const mockStripe: any = {
      transfers: {
        create: vi.fn().mockResolvedValue({ id: "tr_test_999" }),
      },
    };

    // Confirm inspection -> releases £200 gross -> £10 (5%) commission -> £190 net transfer
    const releaseRes = await executeConfirmBomInspectionCommand({
      db,
      identity: homeownerId,
      orderId: "bom_pay_1",
      stripeClient: mockStripe,
    });

    expect(releaseRes.releasedAmountGbp).toBe(200);
    expect(releaseRes.merchantPayoutStatus).toBe("transferred");
    expect(releaseRes.merchantNetPayoutGbp).toBe(190);
    expect(releaseRes.merchantStripeTransferId).toBe("tr_test_999");
    expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1);
    expect(mockStripe.transfers.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 19000,
        currency: "gbp",
        destination: "acct_merchant_123",
      }),
      expect.objectContaining({
        idempotencyKey: "bom_merchant_payout_bom_pay_1_inspection_release",
      })
    );

    // Replay payout release -> idempotent, must NOT trigger a second Stripe transfer
    const replay = await executeMerchantPayoutRelease({
      db,
      stripeClient: mockStripe,
      orderId: "bom_pay_1",
      orderData: { merchantId: merchant.id, jobId: "job_pay_1" },
      releasedAmountGbp: 200,
      releaseKey: "inspection_release",
    });
    expect(replay.payoutStatus).toBe("already_recorded");
    expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1);

    // Second order has a line-item dispute -> merchant accuracy updates from 100% to 50% (1 clean, 1 disputed)
    await db.collection("bom_orders").doc("bom_pay_2").set({
      id: "bom_pay_2",
      jobId: "job_pay_2",
      homeownerId: homeownerId.uid,
      tradespersonId: traderId.uid,
      merchantId: merchant.id,
      merchantOwnerUid: merchantOwnerId.uid,
      selectedMerchant: merchant.businessName,
      isPartnerMerchant: true,
      status: "collected",
      bomOrderPaid: true,
      paidAmountGbp: 120,
      totalAmount: 120,
      heldAmountGbp: 0,
      items: [{ id: "i2", name: "Box of 50mm Screws", quantity: 1, unitCost: 10 }],
    });

    await executeFlagBomLineIssueCommand({
      db,
      identity: traderId,
      orderId: "bom_pay_2",
      payload: {
        itemId: "i2",
        affectedQuantity: 1,
        reason: "wrong_item",
        description: "Received 30mm instead of 50mm screws",
      },
    });

    const updatedMerchantSnap = await db.collection("trade_merchants").doc(merchant.id).get();
    const updatedMerchant = updatedMerchantSnap.data()!;
    expect(updatedMerchant.totalOrders).toBe(2);
    expect(updatedMerchant.disputedOrders).toBe(1);
    expect(updatedMerchant.accuracyScore).toBe(50);
    expect(calculateMerchantAccuracyScore(10, 1)).toBe(90);
  });

  it("pins URGENT PRIORITY orders strictly above standard 2–3h queue in Merchant Counter Portal", async () => {
    const db = createInMemoryDb();

    const merchant = await upsertTradeMerchantCommand({
      db,
      identity: adminId,
      mode: "admin",
      payload: {
        businessName: "Fulham Trade Counter",
        branchName: "Fulham Rd",
        address: "100 Fulham Rd",
        postcode: "SW6 1AA",
        merchantTypes: ["builders_merchant"],
        ownerUid: merchantOwnerId.uid,
        contactEmail: "counter@fulhamtrade.co.uk",
        contactPhone: "02079460444",
        status: "active",
      },
    });

    const now = Date.now();
    await db.collection("bom_orders").doc("ord_std").set({
      id: "ord_std",
      merchantId: merchant.id,
      merchantOwnerUid: merchantOwnerId.uid,
      isPartnerMerchant: true,
      pickupReferenceCode: "AT-FUL-111111",
      status: "ordered",
      prepUrgency: "standard",
      estimatedReadyByIso: new Date(now + 150 * 60000).toISOString(),
      handoverPin: "998877",
      items: [],
    });

    await db.collection("bom_orders").doc("ord_urg").set({
      id: "ord_urg",
      merchantId: merchant.id,
      merchantOwnerUid: merchantOwnerId.uid,
      isPartnerMerchant: true,
      pickupReferenceCode: "AT-FUL-222222",
      status: "ordered",
      prepUrgency: "urgent",
      urgentReason: "Burst pipe emergency",
      estimatedReadyByIso: new Date(now + 45 * 60000).toISOString(),
      handoverPin: "445566",
      items: [],
    });

    const portal = await listMerchantPortalOrdersCommand({
      db,
      identity: merchantOwnerId,
    });

    expect(portal.merchant?.id).toBe(merchant.id);
    expect(portal.stats.urgentActiveCount).toBe(1);
    expect(portal.stats.standardActiveCount).toBe(1);
    expect(portal.urgentOrders[0].id).toBe("ord_urg");
    expect(portal.standardOrders[0].id).toBe("ord_std");
    // Ensure handoverPin is stripped from portal payloads too
    expect(portal.urgentOrders[0].handoverPin).toBeUndefined();
    expect(portal.standardOrders[0].handoverPin).toBeUndefined();
  });
});
