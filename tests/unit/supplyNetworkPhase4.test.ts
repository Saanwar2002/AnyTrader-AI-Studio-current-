import { describe, it, expect } from "vitest";
import {
  executeBroadcastBomRfqCommand,
  listJobBomRfqsCommand,
  mintRfqMagicLink,
  verifyRfqMagicLinkToken,
  getRfqMagicLinkContextCommand,
  executeSubmitBomRfqQuoteCommand,
  executeSelectBomRfqQuoteCommand,
  executeRefreshBomRfqPriceCommand,
  executeSetJobContingencyCapCommand,
  executeCreateUrgentVariationBomCommand,
  executeRespondUrgentVariationBomCommand,
  executeRecordBomLeftoverCommand,
} from "../../src/server/bomPhase4Engine";
import {
  upsertTradeMerchantCommand,
  listMerchantPortalOrdersCommand,
} from "../../src/server/merchantPartnerEngine";

function createInMemoryDb() {
  const store = new Map<string, Map<string, Record<string, any>>>();

  function getCol(name: string) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name)!;
  }

  function applyDotPatch(prev: Record<string, any>, patch: Record<string, any>) {
    const next = structuredClone(prev);
    for (const [k, v] of Object.entries(patch)) {
      if (k.includes(".")) {
        const parts = k.split(".");
        let cursor: any = next;
        for (let i = 0; i < parts.length - 1; i++) {
          const p = parts[i];
          if (!cursor[p] || typeof cursor[p] !== "object") cursor[p] = {};
          cursor = cursor[p];
        }
        cursor[parts[parts.length - 1]] = structuredClone(v);
      } else {
        next[k] = structuredClone(v);
      }
    }
    return next;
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
          col.set(id, applyDotPatch(col.get(id)!, val));
        } else {
          col.set(id, structuredClone(val));
        }
      },
      async update(patch: Record<string, any>) {
        const col = getCol(colName);
        const prev = col.get(id) || {};
        col.set(id, applyDotPatch(prev, patch));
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
  return {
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
}

const adminId: any = { uid: "admin_1", accountType: "admin", isAdmin: true };
const traderId: any = { uid: "trader_1", accountType: "tradesperson" };
const homeownerId: any = { uid: "home_1", accountType: "homeowner" };
const outsiderId: any = { uid: "outsider_9", accountType: "homeowner" };
const merchOwner1: any = { uid: "merch_owner_1", accountType: "tradesperson" };
const merchOwner2: any = { uid: "merch_owner_2", accountType: "tradesperson" };

describe("AnyTrader Supply Network — Phase 4 (1-Tap Auto-RFQ, Mid-Job Variations & Post-Job Leftovers)", () => {
  it("broadcasts 1-Tap Local Auto-RFQ to top 3 nearby partners, secures HMAC magic link, enforces quote expiry + Refresh Price, and converts winning quote into a live BOM order", async () => {
    const db = createInMemoryDb();

    // Seed 4 active local partners so we prove top-3 capping + ranking
    const merchants = [];
    for (let i = 1; i <= 4; i++) {
      const m = await upsertTradeMerchantCommand({
        db,
        identity: adminId,
        mode: "admin",
        payload: {
          businessName: `London Plumbing Supply #${i}`,
          branchName: `Branch ${i}`,
          address: `${i * 10} High St, London`,
          postcode: "SW18 4AQ",
          lat: 51.456 + i * 0.01,
          lng: -0.193,
          merchantTypes: ["plumbing_heating", "builders_merchant"],
          ownerUid: i === 1 ? merchOwner1.uid : i === 2 ? merchOwner2.uid : `merch_owner_${i}`,
          contactEmail: `counter${i}@plumbsupply.co.uk`,
          contactPhone: `0207946000${i}`,
          status: "active",
        },
      });
      merchants.push(m);
    }

    await db.collection("users").doc(traderId.uid).set({ name: "Alex Plumber" });
    await db.collection("users").doc(homeownerId.uid).set({ name: "Sam Homeowner" });
    await db.collection("jobs").doc("job_rfq_1").set({
      title: "Combi Boiler & Radiator Swap",
      category: "Plumbing & Heating",
      homeownerId: homeownerId.uid,
      acceptedTradespersonId: traderId.uid,
      status: "in_progress",
      postcode: "SW18 4AQ",
    });

    const broadcast = await executeBroadcastBomRfqCommand({
      db,
      identity: traderId,
      jobId: "job_rfq_1",
      originUrl: "https://anytrader.example",
      payload: {
        items: [
          {
            id: "i1",
            name: "15mm Copper Pipe 3m",
            sku: "CU-15",
            category: "Plumbing & Heating",
            quantity: 10,
            unit: "lengths",
            unitCost: 10,
            totalCost: 100,
          },
          {
            id: "i2",
            name: "TRV Radiator Valve Pack",
            sku: "TRV-15",
            category: "Plumbing & Heating",
            quantity: 4,
            unit: "packs",
            unitCost: 25,
            totalCost: 100,
          },
        ],
        prepUrgency: "urgent",
        fulfillmentType: "trader_collect",
        postcode: "SW18 4AQ",
        category: "Plumbing & Heating",
        responseWindowMinutes: 15,
      },
    });

    expect(broadcast.success).toBe(true);
    expect(broadcast.invitedCount).toBe(3); // Capped strictly at top 3 local partners
    expect(broadcast.rfq.invitedMerchantIds).toHaveLength(3);

    // Merchant 1 sees this open urgent RFQ inside Merchant Counter Portal
    const portal = await listMerchantPortalOrdersCommand({ db, identity: merchOwner1 });
    expect(portal.openRfqs.length).toBe(1);
    expect(portal.openRfqs[0].id).toBe(broadcast.rfq.id);
    expect(portal.openRfqs[0].prepUrgency).toBe("urgent");

    // Mint an RFQ magic link for Merchant 1 and verify raw token is NEVER stored in Firestore
    const minted = await mintRfqMagicLink({
      db,
      rfqId: broadcast.rfq.id,
      merchantId: merchants[0].id,
      merchantName: merchants[0].businessName,
      originUrl: "https://anytrader.example",
    });

    const linkDoc = (await db.collection("bom_rfq_magic_links").doc(minted.tokenId).get()).data()!;
    expect(linkDoc.tokenHash).toBeTruthy();
    expect(JSON.stringify(linkDoc)).not.toContain(minted.rawToken);

    await expect(
      verifyRfqMagicLinkToken({ db, rawToken: `${minted.tokenId}.forgedSecretPayload` })
    ).rejects.toThrow();

    const magicCtx = await getRfqMagicLinkContextCommand({ db, rawToken: minted.rawToken });
    expect(magicCtx.verified).toBe(true);
    expect(magicCtx.rfqId).toBe(broadcast.rfq.id);

    // Merchant 1 submits a live confirmed quote (£180 ex-VAT = £216 inc. VAT) via zero-login magic link
    const q1 = await executeSubmitBomRfqQuoteCommand({
      db,
      actor: { via: "magic_link", uid: `rfq_magic:${minted.tokenId}`, merchantId: merchants[0].id },
      rfqId: broadcast.rfq.id,
      payload: {
        confirmedBasketTotalGbp: 180,
        stockStatus: "all_in_stock",
        prepEtaMinutes: 45,
        priceValidMinutes: 60,
        notes: "Trade discount applied; ready at Bay 2",
      },
    });
    expect(q1.quote.confirmedBasketTotalGbp).toBe(180);
    expect(q1.quote.totalIncVatGbp).toBe(216);

    // Simulate price expiry and verify buyer CANNOT select expired quote until refreshed
    await db
      .collection("bom_rfq_quotes")
      .doc(q1.quote.id)
      .update({ priceValidUntil: new Date(Date.now() - 60_000).toISOString() });

    await expect(
      executeSelectBomRfqQuoteCommand({
        db,
        identity: homeownerId,
        rfqId: broadcast.rfq.id,
        quoteId: q1.quote.id,
        payload: {},
      })
    ).rejects.toThrow(/expired/i);

    // Buyer taps "Refresh Price" -> merchant re-submits valid live quote -> buyer selects winning quote
    const refreshRes = await executeRefreshBomRfqPriceCommand({
      db,
      identity: homeownerId,
      rfqId: broadcast.rfq.id,
      quoteId: q1.quote.id,
      originUrl: "https://anytrader.example",
    });
    expect(refreshRes.success).toBe(true);

    const q1Refreshed = await executeSubmitBomRfqQuoteCommand({
      db,
      actor: { via: "portal_auth", uid: merchOwner1.uid, merchantId: merchants[0].id },
      rfqId: broadcast.rfq.id,
      payload: {
        confirmedBasketTotalGbp: 185,
        stockStatus: "all_in_stock",
        prepEtaMinutes: 40,
        priceValidMinutes: 120,
      },
    });
    expect(q1Refreshed.quote.id).toBe(q1.quote.id);

    const jobRfqs = await listJobBomRfqsCommand({ db, identity: homeownerId, jobId: "job_rfq_1" });
    expect(jobRfqs).toHaveLength(1);
    expect(jobRfqs[0].quotes[0].confirmedBasketTotalGbp).toBe(185);
    expect(jobRfqs[0].quotes[0].isExpired).toBe(false);

    // Select winning live quote -> automatically creates authoritative bom_orders document!
    const selected = await executeSelectBomRfqQuoteCommand({
      db,
      identity: homeownerId,
      rfqId: broadcast.rfq.id,
      quoteId: q1.quote.id,
      payload: {
        fulfillmentType: "trader_collect",
        prepUrgency: "urgent",
      },
    });

    expect(selected.success).toBe(true);
    expect(selected.order.merchantId).toBe(merchants[0].id);
    expect(selected.order.subtotalCost).toBeCloseTo(185, 1);
    expect(selected.order.totalAmount).toBeCloseTo(222, 1);

    const awardedRfq = (await db.collection("bom_rfqs").doc(broadcast.rfq.id).get()).data()!;
    expect(awardedRfq.status).toBe("awarded");
    expect(awardedRfq.createdOrderId).toBe(selected.order.id);
  });

  it("enforces homeowner pre-authorized contingency cap for mid-job urgent variations and queues 1-tap approval when exceeding remaining cap", async () => {
    const db = createInMemoryDb();

    await db.collection("jobs").doc("job_var_1").set({
      title: "Bathroom Refurbishment",
      category: "Plumbing & Heating",
      homeownerId: homeownerId.uid,
      acceptedTradespersonId: traderId.uid,
      status: "in_progress",
      postcode: "SW18 4AQ",
    });

    // Outsider or trader cannot set homeowner contingency cap
    await expect(
      executeSetJobContingencyCapCommand({
        db,
        identity: traderId,
        jobId: "job_var_1",
        payload: { enabled: true, contingencyCapGbp: 500 },
      })
    ).rejects.toThrow();

    // Homeowner pre-authorises £200 contingency cap
    const capRes = await executeSetJobContingencyCapCommand({
      db,
      identity: homeownerId,
      jobId: "job_var_1",
      payload: { enabled: true, contingencyCapGbp: 200 },
    });
    expect(capRes.bomContingencyEnabled).toBe(true);
    expect(capRes.bomContingencyCapGbp).toBe(200);

    // Variation #1: £100 ex-VAT (£120 inc. VAT) <= £200 cap -> auto-approves & creates live order immediately!
    const var1 = await executeCreateUrgentVariationBomCommand({
      db,
      identity: traderId,
      jobId: "job_var_1",
      payload: {
        reason: "Corroded isolation valve discovered under floorboards",
        items: [
          {
            id: "v1_item",
            name: "22mm Brass Full-Bore Isolation Valve",
            quantity: 2,
            unit: "unit",
            unitCost: 50,
            totalCost: 100,
          },
        ],
        selectedMerchant: {
          brand: "Screwfix",
          merchantName: "Screwfix Trade — Wandsworth",
          branchAddress: "SW18 4AQ",
          basketTotal: 100,
        },
        fulfillmentType: "trader_collect",
        prepUrgency: "urgent",
      },
    });
    expect(var1.mode).toBe("auto_approved_order_created");
    expect(var1.variationTotalIncVatGbp).toBe(120);
    expect(var1.remainingContingencyGbp).toBe(80);
    expect(var1.order?.isUrgentVariation).toBe(true);

    // Variation #2: £125 ex-VAT (£150 inc. VAT) > £80 remaining cap -> queued for 1-tap homeowner approval!
    const var2 = await executeCreateUrgentVariationBomCommand({
      db,
      identity: traderId,
      jobId: "job_var_1",
      payload: {
        reason: "Hidden rotten subfloor joists require marine ply sheet replacement",
        items: [
          {
            id: "v2_item",
            name: "18mm Marine Plywood Sheet 2440x1220",
            quantity: 5,
            unit: "sheets",
            unitCost: 25,
            totalCost: 125,
          },
        ],
        selectedMerchant: {
          brand: "Selco",
          merchantName: "Selco Builders Warehouse",
          branchAddress: "SW18 4AQ",
          basketTotal: 125,
        },
        fulfillmentType: "trader_collect",
        prepUrgency: "urgent",
      },
    });
    expect(var2.mode).toBe("pending_homeowner_approval");
    expect(var2.order).toBeUndefined();

    // Homeowner approves in 1 tap -> creates live urgent variation order
    const approved = await executeRespondUrgentVariationBomCommand({
      db,
      identity: homeownerId,
      jobId: "job_var_1",
      payload: {
        variationId: var2.variationId,
        decision: "approve",
        note: "Approved — please proceed today",
      },
    });
    expect(approved.decision).toBe("approve");
    expect(approved.order?.isUrgentVariation).toBe(true);
    expect(approved.order?.totalAmount).toBeCloseTo(150, 1);
  });

  it("logs post-job leftover materials: syncs stored_as_spare into Property Passport and notifies merchant on return_requested", async () => {
    const db = createInMemoryDb();

    await db.collection("properties").doc("prop_p4_1").set({
      id: "prop_p4_1",
      ownerId: homeownerId.uid,
      address: "14 Abbeville Rd, SW4",
      componentRegistry: { installedParts: [], spareMaterials: [] },
      maintenanceLog: [],
    });

    await db.collection("bom_orders").doc("bom_left_1").set({
      id: "bom_left_1",
      jobId: "job_left_1",
      jobTitle: "Hallway Tiling & Paint",
      propertyId: "prop_p4_1",
      homeownerId: homeownerId.uid,
      tradespersonId: traderId.uid,
      merchantOwnerUid: merchOwner1.uid,
      selectedMerchant: "Clapham Tiles & Paint",
      status: "delivered",
      items: [
        { id: "tile_1", name: "Porcelain Floor Tile 600x600 Slate", sku: "TILE-600", unit: "box", unitCost: 34 },
        { id: "adh_1", name: "Flexible Tile Adhesive 20kg", sku: "ADH-20", unit: "bag", unitCost: 18 },
      ],
    });

    // Outsider rejected
    await expect(
      executeRecordBomLeftoverCommand({
        db,
        identity: outsiderId,
        orderId: "bom_left_1",
        payload: {
          itemName: "Porcelain Floor Tile 600x600 Slate",
          leftoverQuantity: 2,
          unit: "box",
          unitCost: 34,
          disposition: "stored_as_spare",
        },
      })
    ).rejects.toThrow();

    // 1. Store 2 leftover boxes of tiles as spare in Property Passport
    const spareRes = await executeRecordBomLeftoverCommand({
      db,
      identity: homeownerId,
      orderId: "bom_left_1",
      payload: {
        itemId: "tile_1",
        itemName: "Porcelain Floor Tile 600x600 Slate",
        sku: "TILE-600",
        leftoverQuantity: 2,
        unit: "box",
        unitCost: 34,
        disposition: "stored_as_spare",
        storageLocation: "Under Stairs Cupboard",
        notes: "Batch #B42-SLATE for future repairs",
      },
    });
    expect(spareRes.success).toBe(true);
    expect(spareRes.passportUpdated).toBe(true);
    expect(spareRes.leftover.estimatedValueGbp).toBe(68);

    const propData = (await db.collection("properties").doc("prop_p4_1").get()).data()!;
    expect(propData.componentRegistry.spareMaterials).toHaveLength(1);
    expect(propData.componentRegistry.spareMaterials[0].storageLocation).toBe("Under Stairs Cupboard");
    expect(propData.maintenanceLog).toHaveLength(1);

    // 2. Request return for credit on 3 unopened bags of adhesive -> notifies merchant owner
    const returnRes = await executeRecordBomLeftoverCommand({
      db,
      identity: traderId,
      orderId: "bom_left_1",
      payload: {
        itemId: "adh_1",
        itemName: "Flexible Tile Adhesive 20kg",
        sku: "ADH-20",
        leftoverQuantity: 3,
        unit: "bag",
        unitCost: 18,
        disposition: "return_requested",
        notes: "Unopened dry bags — returning Friday morning",
      },
    });
    expect(returnRes.success).toBe(true);
    expect(returnRes.leftover.estimatedValueGbp).toBe(54);

    const orderDoc = (await db.collection("bom_orders").doc("bom_left_1").get()).data()!;
    expect(orderDoc.leftovers).toHaveLength(2);

    const merchantNotifs = await db
      .collection("notifications")
      .where("userId", "==", merchOwner1.uid)
      .get();
    expect(merchantNotifs.docs.length).toBeGreaterThanOrEqual(1);
  });
});
