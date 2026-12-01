import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  BOM_ORDER_STATUSES,
  computeBomFinancialTotals,
  computeItemsSubtotal,
  formatBomStatusLabel,
  getAllowedNextBomStatuses,
  getNextPrimaryBomAction,
  isBasketTotalConsistentWithItems,
  isLabourOnlyScope,
  isTerminalBomStatus,
  mapBomStatusToTrackerStage,
  resolveScheduledDeliveryLabel,
  roundGbp,
  sanitizeMaterialItemInput,
} from "../../src/lib/bomMaterialsHelpers.ts";
import { compareMerchantsForBOM } from "../../src/services/bomMerchantService.ts";
import { executeCreateBomOrderCommand } from "../../src/server/stage1Commands.ts";
import { updateBomOrderStatusCommand } from "../../src/server/bomOrderLifecycle.ts";

function createMockDb(initialDocs: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [key, val] of Object.entries(initialDocs)) {
    store.set(key, structuredClone(val));
  }

  let autoIdCounter = 1;

  const makeDocRef = (colPath: string, id?: string) => {
    const docId = id || `auto_${autoIdCounter++}`;
    const fullPath = `${colPath}/${docId}`;
    return {
      id: docId,
      path: fullPath,
      async get() {
        const data = store.get(fullPath);
        return {
          exists: data !== undefined,
          id: docId,
          data: () => (data ? structuredClone(data) : undefined),
        };
      },
      async set(data: Record<string, any>) {
        store.set(fullPath, structuredClone(data));
      },
      async update(patch: Record<string, any>) {
        const current = store.get(fullPath);
        if (!current) throw new Error(`Document ${fullPath} not found`);
        store.set(fullPath, { ...current, ...structuredClone(patch) });
      },
    };
  };

  const db = {
    store,
    collection(colName: string) {
      return {
        doc(id?: string) {
          return makeDocRef(colName, id);
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, data: Record<string, any>) {
          store.set(ref.path, structuredClone(data));
        },
        update(ref: any, patch: Record<string, any>) {
          const current = store.get(ref.path);
          if (!current) throw new Error(`Document ${ref.path} not found`);
          store.set(ref.path, { ...current, ...structuredClone(patch) });
        },
      };
      return fn(tx);
    },
  };

  return db;
}

describe("Phase B11 — Materials Tracker & BOM One-Click Ordering Hardening", () => {
  describe("1. Pure Helpers (Scope, Pricing, Delivery Labels, Lifecycle State Machine)", () => {
    it("normalizes both American and UK labour_only quote scopes", () => {
      expect(isLabourOnlyScope("labor_only")).toBe(true);
      expect(isLabourOnlyScope("labour_only")).toBe(true);
      expect(isLabourOnlyScope("Labour Only")).toBe(true);
      expect(isLabourOnlyScope("complete_package")).toBe(false);
      expect(isLabourOnlyScope(undefined)).toBe(false);
    });

    it("sanitizes material inputs and clamps negative costs & invalid quantities", () => {
      expect(sanitizeMaterialItemInput({ name: "   " })).toBeNull();
      const sanitized = sanitizeMaterialItemInput({
        name: "  15mm Copper Pipe ",
        quantity: -4,
        unitCost: -12.5,
        supplier: "  Screwfix  ",
      });
      expect(sanitized).toEqual({
        name: "15mm Copper Pipe",
        quantity: 1,
        unitCost: 0,
        totalCost: 0,
        supplier: "Screwfix",
      });

      const valid = sanitizeMaterialItemInput({
        name: "Copper Elbow",
        quantity: 3,
        unitCost: 4.555,
      });
      expect(valid?.unitCost).toBe(4.56);
      expect(valid?.totalCost).toBe(13.68);
    });

    it("computes penny-exact subtotals, UK 20% VAT, and basket consistency checks", () => {
      const subtotal = computeItemsSubtotal([
        { quantity: 2, unitCost: 14.99 },
        { quantity: 3, estimatedUnitPrice: 5.5 },
      ]);
      expect(subtotal).toBe(46.48);

      const totals = computeBomFinancialTotals(subtotal);
      expect(totals).toEqual({
        subtotalCost: 46.48,
        vatAmount: 9.3,
        totalAmount: 55.78,
      });

      expect(roundGbp(NaN)).toBe(0);

      // Valid trade discounts down to 70% of base items subtotal pass
      expect(isBasketTotalConsistentWithItems(85, 100)).toBe(true);
      expect(isBasketTotalConsistentWithItems(70, 100)).toBe(true);
      expect(isBasketTotalConsistentWithItems(105, 100)).toBe(true);

      // Tampered penny-pricing or inflated pricing is rejected
      expect(isBasketTotalConsistentWithItems(1, 100)).toBe(false);
      expect(isBasketTotalConsistentWithItems(50, 100)).toBe(false);
      expect(isBasketTotalConsistentWithItems(180, 100)).toBe(false);
      expect(isBasketTotalConsistentWithItems(0, 100)).toBe(false);
    });

    it("resolves all 3 delivery windows accurately including custom_slot", () => {
      expect(resolveScheduledDeliveryLabel("early_morning_0800")).toBe("Tomorrow 08:00 AM");
      expect(resolveScheduledDeliveryLabel("custom_slot")).toBe("Today 12:00 PM (Midday)");
      expect(resolveScheduledDeliveryLabel("asap_90min")).toBe("ASAP (Within 90 mins)");
    });

    it("enforces forward-only BOM lifecycle transitions and primary action labels", () => {
      expect(BOM_ORDER_STATUSES).toContain("cancelled");
      expect(isTerminalBomStatus("collected")).toBe(true);
      expect(isTerminalBomStatus("delivered")).toBe(true);
      expect(isTerminalBomStatus("cancelled")).toBe(true);
      expect(isTerminalBomStatus("ordered")).toBe(false);

      expect(getAllowedNextBomStatuses("ready_for_pickup", "click_and_collect")).toEqual([
        "collected",
        "cancelled",
      ]);
      expect(getAllowedNextBomStatuses("ordered", "courier_dispatch")).toEqual([
        "ready_for_pickup",
        "out_for_delivery",
        "cancelled",
      ]);
      expect(getAllowedNextBomStatuses("collected", "click_and_collect")).toEqual([]);
      expect(getAllowedNextBomStatuses("cancelled", "courier_dispatch")).toEqual([]);

      expect(getNextPrimaryBomAction("ready_for_pickup", "click_and_collect")).toEqual({
        status: "collected",
        label: "Confirm Collected at Counter",
      });
      expect(getNextPrimaryBomAction("out_for_delivery", "courier_dispatch")).toEqual({
        status: "delivered",
        label: "Confirm Delivered on Site",
      });
      expect(getNextPrimaryBomAction("delivered", "courier_dispatch")).toBeNull();

      expect(mapBomStatusToTrackerStage("collected")).toBe("delivered");
      expect(mapBomStatusToTrackerStage("out_for_delivery")).toBe("out_for_delivery");
      expect(formatBomStatusLabel("collected")).toBe("Collected at Counter");
      expect(formatBomStatusLabel("cancelled")).toBe("Cancelled");
    });

    it("prevents NaN% savings in compareMerchantsForBOM when items are empty or zero-cost", () => {
      const emptyResult = compareMerchantsForBOM([], "SW1");
      expect(emptyResult.length).toBeGreaterThan(0);
      for (const quote of emptyResult) {
        expect(Number.isFinite(quote.tradeSavingsPercent)).toBe(true);
        expect(quote.tradeSavingsPercent).toBe(0);
        expect(quote.basketTotal).toBe(0);
      }
    });
  });

  describe("2. Server-Authoritative executeCreateBomOrderCommand Hardening", () => {
    const basePayload = {
      jobId: "job_100",
      items: [
        {
          id: "item_1",
          name: "Worcester Magnetic Filter",
          category: "Plumbing & Heating",
          sku: "WM-22",
          quantity: 1,
          unit: "unit",
          unitCost: 100,
        },
      ],
      selectedMerchant: {
        brand: "Screwfix",
        merchantName: "Screwfix Trade",
        branchAddress: "SW1 Trade Counter",
        basketTotal: 95,
        tradeSavingsAmount: 25,
        affiliateBreakdown: { affiliateCommissionAmount: 25 },
      },
      fulfillmentType: "click_and_collect" as const,
      paymentSource: "homeowner_materials_escrow" as const,
    };

    it("rejects tampered basket totals inconsistent with itemized BOM costs", async () => {
      const db = createMockDb({
        "jobs/job_100": {
          id: "job_100",
          title: "Boiler Upgrade",
          homeownerId: "home_1",
          assignedTraderId: "trader_1",
          status: "accepted",
        },
      });

      await expect(
        executeCreateBomOrderCommand({
          db,
          identity: { uid: "trader_1", accountType: "service_provider" } as any,
          payload: {
            ...basePayload,
            selectedMerchant: { ...basePayload.selectedMerchant, basketTotal: 5 },
          },
        })
      ).rejects.toThrow(/does not match itemized material costs/i);
    });

    it("caps affiliate commission at 6%, preserves assigned tradesperson on homeowner-placed orders, syncs Property Passport server-side, and replays idempotently", async () => {
      const db = createMockDb({
        "jobs/job_100": {
          id: "job_100",
          title: "Boiler Upgrade",
          homeownerId: "home_1",
          assignedTraderId: "trader_1",
          propertyId: "prop_1",
          status: "accepted",
        },
        "users/trader_1": { uid: "trader_1", businessName: "Alpha Heating Ltd" },
        "properties/prop_1": {
          id: "prop_1",
          ownerId: "home_1",
          componentRegistry: { installedParts: [], paintCodes: "" },
          maintenanceLog: [],
        },
      });

      const order1 = await executeCreateBomOrderCommand({
        db,
        identity: { uid: "home_1", accountType: "consumer" } as any,
        payload: {
          ...basePayload,
          idempotencyKey: "req_home_100",
        },
      });

      // Homeowner placed the order, yet assigned trader keeps read access
      expect(order1.tradespersonId).toBe("trader_1");
      expect(order1.homeownerId).toBe("home_1");
      expect(order1.orderedByUid).toBe("home_1");
      expect(order1.orderedByRole).toBe("homeowner");

      // Affiliate commission capped at 6% of 95 = 5.70 (not client-inflated 25)
      expect(order1.affiliateCommissionEarned).toBe(5.7);
      expect(order1.propertyPassportSynced).toBe(true);
      expect(order1.syncedComponentsCount).toBe(1);

      // Property Passport updated server-side
      const propDoc = db.store.get("properties/prop_1");
      expect(propDoc?.componentRegistry?.installedParts).toHaveLength(1);
      expect(propDoc?.componentRegistry?.installedParts[0].name).toBe("Worcester Magnetic Filter");
      expect(propDoc?.maintenanceLog).toHaveLength(1);

      // Counterparty (trader_1) notified with /job/job_100 link
      const notifs = Array.from(db.store.entries())
        .filter(([k]) => k.startsWith("notifications/"))
        .map(([, v]) => v);
      expect(notifs.some((n) => n.userId === "trader_1" && n.link === "/job/job_100")).toBe(true);

      // Idempotency replay returns identical order without duplicating
      const order2 = await executeCreateBomOrderCommand({
        db,
        identity: { uid: "home_1", accountType: "consumer" } as any,
        payload: {
          ...basePayload,
          idempotencyKey: "req_home_100",
        },
      });
      expect(order2.id).toBe(order1.id);
      const bomDocs = Array.from(db.store.keys()).filter((k) => k.startsWith("bom_orders/"));
      expect(bomDocs).toHaveLength(1);
    });

    it("rejects BOM orders on cancelled or disputed jobs and forces courierDetails.status to unassigned", async () => {
      const db = createMockDb({
        "jobs/job_cancelled": {
          id: "job_cancelled",
          homeownerId: "home_1",
          acceptedTradespersonId: "trader_1",
          status: "cancelled",
        },
        "jobs/job_active": {
          id: "job_active",
          homeownerId: "home_1",
          acceptedTradespersonId: "trader_1",
          status: "in_progress",
        },
      });

      await expect(
        executeCreateBomOrderCommand({
          db,
          identity: { uid: "trader_1", accountType: "service_provider" } as any,
          payload: { ...basePayload, jobId: "job_cancelled" },
        })
      ).rejects.toThrow(/cannot place a materials order on a job with status/i);

      const courierOrder = await executeCreateBomOrderCommand({
        db,
        identity: { uid: "trader_1", accountType: "service_provider" } as any,
        payload: {
          ...basePayload,
          jobId: "job_active",
          fulfillmentType: "courier_dispatch",
          courierDetails: {
            vanType: "small_van",
            status: "assigned",
            deliveryAddress: "12 High St",
          },
        },
      });

      expect(courierOrder.status).toBe("ordered");
      expect(courierOrder.courierDetails?.status).toBe("unassigned");
    });
  });

  describe("3. Server-Authoritative updateBomOrderStatusCommand Lifecycle", () => {
    it("advances Click & Collect order, syncs parent job bomStatus, notifies counterparty, and locks terminal status", async () => {
      const db = createMockDb({
        "bom_orders/bom_1": {
          id: "bom_1",
          jobId: "job_55",
          tradespersonId: "trader_55",
          homeownerId: "home_55",
          selectedMerchant: "Screwfix Trade",
          pickupReferenceCode: "AT-SCR-555111",
          fulfillmentType: "click_and_collect",
          status: "ready_for_pickup",
          statusHistory: [],
        },
        "jobs/job_55": {
          id: "job_55",
          bomOrderId: "bom_1",
          bomStatus: "ready_for_pickup",
        },
      });

      // Stranger blocked
      await expect(
        updateBomOrderStatusCommand({
          db,
          identity: { uid: "stranger_9", accountType: "service_provider" } as any,
          orderId: "bom_1",
          input: { status: "collected" },
        })
      ).rejects.toThrow(/only participants/i);

      // Invalid transition for click_and_collect blocked
      await expect(
        updateBomOrderStatusCommand({
          db,
          identity: { uid: "trader_55", accountType: "service_provider" } as any,
          orderId: "bom_1",
          input: { status: "out_for_delivery" },
        })
      ).rejects.toThrow(/cannot transition/i);

      // Valid forward transition succeeds
      const res = await updateBomOrderStatusCommand({
        db,
        identity: { uid: "trader_55", accountType: "service_provider" } as any,
        orderId: "bom_1",
        input: { status: "collected", note: "Picked up at Trade Counter" },
      });

      expect(res.success).toBe(true);
      expect(res.previousStatus).toBe("ready_for_pickup");
      expect(res.status).toBe("collected");
      expect(db.store.get("bom_orders/bom_1")?.status).toBe("collected");
      expect(db.store.get("jobs/job_55")?.bomStatus).toBe("collected");

      // Counterparty (home_55) notified & audit logged
      const notifs = Array.from(db.store.entries())
        .filter(([k]) => k.startsWith("notifications/"))
        .map(([, v]) => v);
      expect(notifs.some((n) => n.userId === "home_55" && n.link === "/job/job_55")).toBe(true);

      const audits = Array.from(db.store.entries())
        .filter(([k]) => k.startsWith("audit_logs/"))
        .map(([, v]) => v);
      expect(audits.some((a) => a.action === "bom_order_status_updated" && a.newStatus === "collected")).toBe(true);

      // Further transitions after terminal status are blocked
      await expect(
        updateBomOrderStatusCommand({
          db,
          identity: { uid: "home_55", accountType: "consumer" } as any,
          orderId: "bom_1",
          input: { status: "cancelled" },
        })
      ).rejects.toThrow(/already collected and cannot be modified/i);
    });
  });

  describe("4. Static Regression Guards (No Fake Data, No Unauthenticated Fetches, No TDZ Crashes)", () => {
    const readSrc = (relPath: string) =>
      fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");

    it("ensures BomOrderStatusTracker uses local QRCodeSVG with zero external QR API or fake driver strings", () => {
      const tracker = readSrc("src/components/BomOrderStatusTracker.tsx");
      expect(tracker).toContain("QRCodeSVG");
      expect(tracker).not.toContain("api.qrserver.com");
      expect(tracker).not.toContain("Dave Kowalski");
      expect(tracker).not.toContain("Interactive Status Simulator");
      expect(tracker).toContain("updateBOMOrderStatus");
    });

    it("ensures MaterialsTracker avoids TDZ crash, removes fake AT-SCR-829104 barcode, and sends Bearer token", () => {
      const mt = readSrc("src/components/MaterialsTracker.tsx");
      expect(mt).not.toContain("AT-SCR-829104");
      expect(mt).not.toContain("VAT-BOM-2026-49102");
      expect(mt).toContain("fetchBOMOrderById");
      expect(mt).toContain("Authorization");
      expect(mt).toContain("sanitizeMaterialItemInput");
    });

    it("ensures BomOneClickOrderingModal removes fake courier driver, job_demo fallback, and sends idempotencyKey", () => {
      const modal = readSrc("src/components/BomOneClickOrderingModal.tsx");
      expect(modal).not.toContain("Dave M.");
      expect(modal).not.toContain("job_demo");
      expect(modal).not.toContain("allowManualStageTesting");
      expect(modal).toContain("resolveScheduledDeliveryLabel");
      expect(modal).toContain("isLabourOnlyScope");
      expect(modal).toContain("idempotencyKey");
      expect(modal).toContain("fetchBOMOrderById");
    });

    it("ensures bomMerchantService sends Authorization header on /api/job/extract-bom and JobDetails on /api/job/procure-materials", () => {
      const svc = readSrc("src/services/bomMerchantService.ts");
      expect(svc).toContain("Authorization");
      expect(svc).toContain("/api/job/extract-bom");
      expect(svc).toContain("updateBOMOrderStatus");

      const jd = readSrc("src/components/JobDetails.tsx");
      expect(jd).toContain("formatBomStatusLabel");
      expect(jd).toContain("isLabourOnlyScope");
      expect(jd).toContain("onOrderStatusUpdated");
    });
  });
});
