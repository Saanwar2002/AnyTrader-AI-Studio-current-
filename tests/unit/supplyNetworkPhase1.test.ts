import { describe, it, expect, vi, beforeEach } from "vitest";
import { UNSORTED_TRADE_CATEGORIES } from "@/src/constants";
import {
  BOM_PROFILE_CONFIGS,
  resolveCategoryBomProfile,
} from "@/src/lib/bomCategoryProfiles";
import {
  computeAllInclusiveUpgradeDelta,
  computeMerchantPrepWindow,
  detectBulkyBomItems,
  isPrepSlaOverdue,
  normalizeBomFulfillmentType,
} from "@/src/lib/bomMaterialsHelpers";
import {
  executeConfirmMaterialsOnSiteCommand,
  executeCreateShowroomPassCommand,
  executeRecordSelfPurchaseCommand,
  executeTraderBomSpecCheckCommand,
  executeUpdateBomDraftCommand,
} from "@/src/server/bomCollaboration";
import { executeCreateBomOrderCommand } from "@/src/server/stage1Commands";
import { updateBomOrderStatusCommand } from "@/src/server/bomOrderLifecycle";
import { createOrGetJobInvoiceCommand } from "@/src/server/invoiceCreation";
import type { CanonicalIdentity } from "@/src/server/identity";

function makeIdentity(uid: string, role = "homeowner", isAdmin = false): CanonicalIdentity {
  return {
    uid,
    email: `${uid}@anytrader.test`,
    role,
    isAdmin,
  } as unknown as CanonicalIdentity;
}

// Lightweight in-memory Firestore mock matching Firebase Admin SDK transactions/reads/writes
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
      for (const [key, val] of Object.entries(patch)) {
        if (key.includes(".")) {
          const parts = key.split(".");
          let cursor = next;
          for (let i = 0; i < parts.length - 1; i++) {
            cursor[parts[i]] = { ...(cursor[parts[i]] || {}) };
            cursor = cursor[parts[i]];
          }
          cursor[parts[parts.length - 1]] = structuredClone(val);
        } else {
          next[key] = structuredClone(val);
        }
      }
      col.set(docId, next);
    },
    collection: (subCol: string) => makeCollectionRef(`${colName}/${docId}/${subCol}`),
  });

  const makeCollectionRef = (colName: string): any => ({
    doc: (docId?: string) => makeDocRef(colName, docId || `auto_${colName.replace(/\//g, "_")}_${autoIdSeq++}`),
    add: async (data: any) => {
      const id = `auto_${colName.replace(/\//g, "_")}_${autoIdSeq++}`;
      getCol(colName).set(id, structuredClone(data));
      return makeDocRef(colName, id);
    },
    where: (field: string, _op: string, value: any) => ({
      limit: (_n: number) => ({
        get: async () => {
          const matches: any[] = [];
          for (const [id, data] of getCol(colName).entries()) {
            if (data?.[field] === value) {
              matches.push({ id, exists: true, data: () => structuredClone(data) });
            }
          }
          return { empty: matches.length === 0, docs: matches };
        },
      }),
      get: async () => {
        const matches: any[] = [];
        for (const [id, data] of getCol(colName).entries()) {
          if (data?.[field] === value) {
            matches.push({ id, exists: true, data: () => structuredClone(data) });
          }
        }
        return { empty: matches.length === 0, docs: matches };
      },
    }),
  });

  const db: any = {
    collection: (name: string) => makeCollectionRef(name),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: (ref: any) => ref.get(),
        set: (ref: any, data: any, opts?: any) => ref.set(data, opts),
        update: (ref: any, patch: any) => ref.update(patch),
      };
      return fn(tx);
    },
    __store: store,
  };

  return db;
}

describe("Supply Network Phase 1 — Category BOM Profiles, Lead-Time, Collaboration & Showroom Pass", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. 6-Archetype Category BOM Profile Engine", () => {
    it("maps construction, automotive, made-to-measure, events, hire, and service-only categories accurately", () => {
      expect(resolveCategoryBomProfile("Plumbing").profile).toBe("construction_supply");
      expect(resolveCategoryBomProfile("Electrical").profile).toBe("construction_supply");
      expect(resolveCategoryBomProfile("Bathroom & Kitchen Fitting").allowShowroomPass).toBe(true);

      expect(resolveCategoryBomProfile("Vehicle Repair & Maintenance").profile).toBe("automotive_parts");
      expect(resolveCategoryBomProfile("Tyres, Wheels & Mobile Tyre Fitting").profile).toBe("automotive_parts");
      expect(resolveCategoryBomProfile("Tyres, Wheels & Mobile Tyre Fitting").allowShowroomPass).toBe(false);

      expect(resolveCategoryBomProfile("Windows & Doors").profile).toBe("made_to_measure");
      expect(resolveCategoryBomProfile("Curtains, Blinds & Shutters").profile).toBe("made_to_measure");

      expect(resolveCategoryBomProfile("Bake n Cake").profile).toBe("event_lifestyle_supplies");
      expect(resolveCategoryBomProfile("Event Management").profile).toBe("event_lifestyle_supplies");

      expect(resolveCategoryBomProfile("Van Hire & Commercial Vehicle Rental").profile).toBe("hire_and_logistics");
      expect(resolveCategoryBomProfile("Waste & Skip Services").profile).toBe("hire_and_logistics");
      expect(resolveCategoryBomProfile("Scaffolding").profile).toBe("hire_and_logistics");

      const cleaning = resolveCategoryBomProfile("Home Cleaning");
      expect(cleaning.profile).toBe("service_only");
      expect(cleaning.showBomTab).toBe(false);
      expect(cleaning.optionalConsumablesOnly).toBe(true);
      expect(resolveCategoryBomProfile("Legal Services (Solicitors)").profile).toBe("service_only");
      expect(resolveCategoryBomProfile("Online Lessons & Tutoring").profile).toBe("service_only");
    });

    it("honours explicit Admin bomProfile overrides over default classification", () => {
      const overridden = resolveCategoryBomProfile("Home Cleaning", "construction_supply");
      expect(overridden.profile).toBe("construction_supply");
      expect(overridden.showBomTab).toBe(true);
    });

    it("deterministically resolves every single category in UNSORTED_TRADE_CATEGORIES", () => {
      expect(UNSORTED_TRADE_CATEGORIES.length).toBeGreaterThanOrEqual(80);
      for (const cat of UNSORTED_TRADE_CATEGORIES) {
        const resolved = resolveCategoryBomProfile(cat.name);
        expect(BOM_PROFILE_CONFIGS[resolved.profile]).toBeDefined();
        expect(resolved.sectionTitle.length).toBeGreaterThan(3);
      }
    });
  });

  describe("2. 2–3 Hour Standard Merchant Prep Lead-Time & Urgent Priority Prep", () => {
    it("calculates 120–180 min standard prep window and 30–60 min urgent prep window with Do-Not-Travel notice", () => {
      const now = new Date("2026-12-11T10:00:00.000Z");
      const standard = computeMerchantPrepWindow("standard", now);
      expect(standard.prepUrgency).toBe("standard");
      expect(standard.prepWindowMinMinutes).toBe(120);
      expect(standard.prepWindowMaxMinutes).toBe(180);
      expect(standard.prepWindowLabel).toContain("2–3 hours");
      expect(standard.doNotTravelNotice).toContain("do NOT travel");
      expect(standard.estimatedReadyByIso).toBe("2026-12-11T13:00:00.000Z");

      const urgent = computeMerchantPrepWindow("urgent", now);
      expect(urgent.prepUrgency).toBe("urgent");
      expect(urgent.prepWindowMinMinutes).toBe(30);
      expect(urgent.prepWindowMaxMinutes).toBe(60);
      expect(urgent.prepWindowLabel).toContain("30–60 mins");
      expect(urgent.doNotTravelNotice).toContain("URGENT");
      expect(urgent.estimatedReadyByIso).toBe("2026-12-11T11:00:00.000Z");
    });

    it("flags SLA overdue only while ordered/merchant_preparing and past estimatedReadyByIso", () => {
      const estimatedReadyByIso = "2026-12-11T12:00:00.000Z";
      expect(
        isPrepSlaOverdue({ status: "ordered", estimatedReadyByIso }, new Date("2026-12-11T11:30:00.000Z"))
      ).toBe(false);
      expect(
        isPrepSlaOverdue({ status: "ordered", estimatedReadyByIso }, new Date("2026-12-11T12:05:00.000Z"))
      ).toBe(true);
      expect(
        isPrepSlaOverdue({ status: "merchant_preparing", estimatedReadyByIso }, new Date("2026-12-11T12:05:00.000Z"))
      ).toBe(true);
      expect(
        isPrepSlaOverdue({ status: "ready_for_pickup", estimatedReadyByIso }, new Date("2026-12-11T13:00:00.000Z"))
      ).toBe(false);
    });

    it("creates homeowner_collect order in 'ordered' status with 2–3h prep SLA, Do-Not-Travel lock, and 6-digit Handover PIN", async () => {
      const db = createMockFirestore({
        jobs: {
          job_1: {
            homeownerId: "home_1",
            homeownerName: "Jane Doe",
            assignedTraderId: "trader_1",
            title: "Boiler Radiator Valve Upgrade",
            bomApprovalStatus: "approved",
          },
        },
      });

      const order = await executeCreateBomOrderCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        payload: {
          idempotencyKey: "idem_home_collect_1",
          jobId: "job_1",
          jobTitle: "Boiler Radiator Valve Upgrade",
          homeownerId: "home_1",
          homeownerName: "Jane Doe",
          tradespersonId: "trader_1",
          tradespersonName: "Sam Heating",
          items: [
            { id: "i1", name: "15mm TRV Valve Pair", quantity: 2, unit: "pair", unitCost: 18, totalCost: 36, retailCost: 24 },
          ],
          selectedMerchant: { merchantName: "Screwfix Trade", brand: "screwfix", branchAddress: "SW1 Trade Counter", basketTotal: 36 },
          fulfillmentType: "homeowner_collect",
          paymentSource: "homeowner_materials_escrow",
          prepUrgency: "standard",
          phaseLabel: "Phase 1 — Valves",
        },
      });

      expect(order.status).toBe("ordered");
      expect(order.fulfillmentType).toBe("homeowner_collect");
      expect(order.doNotTravelUntilReady).toBe(true);
      expect(order.prepWindowMinMinutes).toBe(120);
      expect(order.prepWindowMaxMinutes).toBe(180);
      expect(order.handoverPin).toMatch(/^\d{6}$/);
      expect(order.orderSequence).toBe(1);

      const jobDoc = db.__store.jobs.get("job_1");
      expect(jobDoc.bomOrderIds).toEqual([order.id]);

      // Transition ordered -> merchant_preparing -> ready_for_pickup clears doNotTravelUntilReady
      await updateBomOrderStatusCommand({
        db,
        identity: makeIdentity("admin_1", "admin", true),
        orderId: order.id,
        input: { status: "merchant_preparing" },
      });
      const readyRes = await updateBomOrderStatusCommand({
        db,
        identity: makeIdentity("admin_1", "admin", true),
        orderId: order.id,
        input: { status: "ready_for_pickup" },
      });
      expect(readyRes.status).toBe("ready_for_pickup");
      const updatedOrder = db.__store.bom_orders.get(order.id);
      expect(updatedOrder.doNotTravelUntilReady).toBe(false);
    });

    it("supports Urgent Priority Prep (30–60 mins) with urgentMerchantAlertQueued flag", async () => {
      const db = createMockFirestore({
        jobs: {
          job_urgent: {
            homeownerId: "home_1",
            assignedTraderId: "trader_1",
            title: "Emergency Burst Pipe",
          },
        },
      });

      const order = await executeCreateBomOrderCommand({
        db,
        identity: makeIdentity("trader_1", "tradesperson"),
        payload: {
          idempotencyKey: "idem_urgent_1",
          jobId: "job_urgent",
          jobTitle: "Emergency Burst Pipe",
          homeownerId: "home_1",
          tradespersonId: "trader_1",
          items: [{ id: "u1", name: "22mm Brass Compression Coupling", quantity: 2, unit: "item", unitCost: 4.5, totalCost: 9 }],
          selectedMerchant: { merchantName: "Toolstation", brand: "toolstation", branchAddress: "E1 Branch", basketTotal: 9 },
          fulfillmentType: "trader_collect",
          paymentSource: "trader_trade_credit",
          prepUrgency: "urgent",
          urgentReason: "Water shut off on site — active leak repair",
        },
      });

      expect(order.prepUrgency).toBe("urgent");
      expect(order.prepWindowMinMinutes).toBe(30);
      expect(order.prepWindowMaxMinutes).toBe(60);
      expect(order.urgentMerchantAlertQueued).toBe(true);
      expect(order.urgentReason).toContain("active leak");
    });
  });

  describe("3. Collaborative BOM Editing & Trader 1-Tap Spec-Check Guardrail", () => {
    it("locks checkout when Homeowner edits BOM until Tradesperson signs off via 1-tap Spec Check", async () => {
      const db = createMockFirestore({
        jobs: {
          job_collab: {
            homeownerId: "home_1",
            assignedTraderId: "trader_1",
            title: "Bathroom Suite Refit",
            billOfMaterials: [
              {
                id: "tech_1",
                name: "Geberit Concealed Cistern Frame",
                quantity: 1,
                unitCost: 195,
                totalCost: 195,
                itemClass: "technical_locked",
              },
            ],
          },
        },
      });

      // Outsider blocked (403)
      await expect(
        executeUpdateBomDraftCommand({
          db,
          identity: makeIdentity("attacker_99", "homeowner"),
          jobId: "job_collab",
          payload: {
            items: [{ id: "x", name: "Fake", quantity: 1, unitCost: 1 }],
          },
        })
      ).rejects.toMatchObject({ statusCode: 403 });

      // Homeowner adds brushed brass mixer & saves draft -> triggers trader_spec_check
      const draftRes = await executeUpdateBomDraftCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        jobId: "job_collab",
        payload: {
          items: [
            {
              id: "tech_1",
              name: "Geberit Concealed Cistern Frame",
              quantity: 1,
              unitCost: 195,
              itemClass: "homeowner_finish_allowance", // Attempted downgrade must stay technical_locked
            },
            {
              id: "finish_1",
              name: "Brushed Brass Wall-Mounted Basin Mixer",
              quantity: 1,
              unitCost: 165,
              itemClass: "homeowner_finish_allowance",
              variantSelection: "Brushed Brass Matte",
            },
          ],
        },
      });

      expect(draftRes.bomApprovalStatus).toBe("trader_spec_check");
      expect(draftRes.items.find((i: any) => i.id === "tech_1")?.itemClass).toBe("technical_locked");

      // Checkout blocked while trader_spec_check is pending
      await expect(
        executeCreateBomOrderCommand({
          db,
          identity: makeIdentity("home_1", "homeowner"),
          payload: {
            idempotencyKey: "blocked_order_1",
            jobId: "job_collab",
            jobTitle: "Bathroom Suite Refit",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            items: draftRes.items.map((item: any) => ({ ...item, unit: item.unit || "item" })),
            selectedMerchant: { merchantName: "City Plumbing", brand: "city_plumbing", basketTotal: 360 },
            fulfillmentType: "homeowner_collect",
            paymentSource: "homeowner_materials_escrow",
          },
        })
      ).rejects.toMatchObject({ statusCode: 409 });

      // Trader approves with £95 labour variation for wall-mounted concealed pipework
      const specRes = await executeTraderBomSpecCheckCommand({
        db,
        identity: makeIdentity("trader_1", "tradesperson"),
        jobId: "job_collab",
        payload: {
          decision: "approve_with_labour_variation",
          labourVariationGbp: 95,
          note: "Wall-mounted brass mixer requires chasing extra recessed pipework.",
        },
      });

      expect(specRes.bomApprovalStatus).toBe("approved");
      expect(specRes.specCheck.labourVariationGbp).toBe(95);
      expect(db.__store.jobs.get("job_collab").bomApprovalStatus).toBe("approved");
    });
  });

  describe("4. Digital Showroom Pass, Self-Purchase Receipt, Upgrade Delta & Zero Double-Billing", () => {
    it("creates Showroom Visit Pass, logs Homeowner in-store self-purchase, syncs Property Passport, and prevents invoice double-billing", async () => {
      const db = createMockFirestore({
        jobs: {
          job_showroom: {
            homeownerId: "home_1",
            homeownerName: "Claire Smith",
            assignedTraderId: "trader_1",
            traderName: "Alex Tiling",
            propertyId: "prop_42",
            title: "Hallway Porcelain Tiling",
            status: "in_progress",
            acceptedQuoteId: "quote_1",
            materialsCost: 500,
            quoteScope: "all_inclusive",
            bomOrderIds: ["existing_phase1_order"],
          },
        },
        properties: {
          prop_42: {
            ownerId: "home_1",
            componentRegistry: { installedParts: [] },
          },
        },
        users: {
          trader_1: { firstName: "Alex", lastName: "Tiling", vatRegistered: false },
          home_1: { firstName: "Claire", lastName: "Smith" },
        },
        "jobs/job_showroom/quotes": {
          quote_1: {
            traderId: "trader_1",
            status: "accepted",
            amount: 600,
            quoteScope: "labor_only",
            materialsIncluded: false,
          },
        },
      });

      // 1. Create Showroom Visit Pass (no payment charged now)
      const passOrder = await executeCreateShowroomPassCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        jobId: "job_showroom",
        payload: {
          preferredShowroomName: "Topps Tiles Fulham",
          phaseLabel: "Phase 2 — Porcelain Tiles",
          items: [
            {
              id: "tile_1",
              name: "600x600 Matt Porcelain Floor Tiles (15m²)",
              quantity: 15,
              unitCost: 20,
              sku: "TT-600-MATT",
              itemClass: "homeowner_finish_allowance",
            },
          ],
        },
      });

      expect(passOrder.status).toBe("showroom_visit_pending");
      expect(passOrder.visitPassCode).toMatch(/^AT-PASS-/);
      expect(passOrder.allowanceTotalGbp).toBe(300);
      expect(passOrder.doNotTravelUntilReady).toBe(false);
      expect(passOrder.orderSequence).toBe(2);
      expect(db.__store.jobs.get("job_showroom").bomOrderIds).toEqual([
        "existing_phase1_order",
        passOrder.id,
      ]);

      // 2. Homeowner visits Topps Tiles, upgrades to Italian Stone (£420 vs £300 allowance) and logs till receipt
      const selfRes = await executeRecordSelfPurchaseCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        orderId: passOrder.id,
        payload: {
          merchantName: "Topps Tiles Fulham",
          actualAmountPaidGbp: 420,
          receiptReference: "TT-REC-88412",
          variantNotes: "Calacatta Matt 600x600 Batch #B19",
        },
      });

      expect(selfRes.status).toBe("self_purchased");
      expect(selfRes.upgradeDeltaGbp).toBe(120);
      expect(selfRes.allowanceCreditGbp).toBe(300);
      expect(selfRes.excludeFromTraderInvoice).toBe(true);
      expect(selfRes.propertyPassportSynced).toBe(true);

      const propDoc = db.__store.properties.get("prop_42");
      expect(propDoc.componentRegistry.installedParts.length).toBe(1);
      expect(propDoc.componentRegistry.installedParts[0].receiptReference).toBe("TT-REC-88412");

      // 3. Verify All-Inclusive delta helper when homeowner spends less than allowance
      const creditDelta = computeAllInclusiveUpgradeDelta({
        allowanceTotalGbp: 300,
        actualPaidGbp: 240,
        quoteScope: "all_inclusive",
      });
      expect(creditDelta.upgradeDeltaGbp).toBe(0);
      expect(creditDelta.allowanceCreditGbp).toBe(240);

      // 4. Verify Invoice Creation deducts bomSelfPurchasedTotal so homeowner is NEVER double-billed
      expect(db.__store.jobs.get("job_showroom").bomSelfPurchasedTotal).toBe(420);
      const invoiceRes = await createOrGetJobInvoiceCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        jobId: "job_showroom",
      });

      expect(invoiceRes.invoice.laborAmount).toBe(600);
      expect(invoiceRes.invoice.materialsAmount).toBe(80); // £500 - £420 self-purchased = £80 (zero double-billing!)
    });
  });

  describe("5. Bulky Load Advisory, Fulfillment Modes & 2-Step Confirm Materials On Site", () => {
    it("detects bulky items and normalizes all 5 fulfillment types", () => {
      const advisory = detectBulkyBomItems([
        { name: "2400x1200mm Acoustic Plasterboard Sheet", quantity: 8 },
        { name: "PTFE Tape", quantity: 2 },
      ]);
      expect(advisory.isBulky).toBe(true);
      expect(advisory.reasons.length).toBeGreaterThanOrEqual(1);
      expect(advisory.recommendedVehicle).toBe("swb_or_luton_van");

      expect(normalizeBomFulfillmentType("homeowner_collect")).toBe("homeowner_collect");
      expect(normalizeBomFulfillmentType("trader_collect")).toBe("trader_collect");
      expect(normalizeBomFulfillmentType("merchant_fleet")).toBe("merchant_fleet");
      expect(normalizeBomFulfillmentType("courier_dispatch")).toBe("courier_dispatch");
      expect(normalizeBomFulfillmentType("click_and_collect")).toBe("click_and_collect");
    });

    it("requires collected/delivered/self_purchased before confirming materials are on site", async () => {
      const db = createMockFirestore({
        bom_orders: {
          ord_pending: {
            jobId: "job_os",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            status: "ordered",
            selectedMerchant: "Screwfix",
            pickupReferenceCode: "AT-BOM-1234",
          },
          ord_collected: {
            jobId: "job_os",
            homeownerId: "home_1",
            tradespersonId: "trader_1",
            status: "collected",
            selectedMerchant: "Screwfix",
            pickupReferenceCode: "AT-BOM-5678",
          },
        },
        jobs: {
          job_os: {
            homeownerId: "home_1",
            assignedTraderId: "trader_1",
            title: "Kitchen Tap Swap",
          },
        },
      });

      // Premature confirmation rejected (409)
      await expect(
        executeConfirmMaterialsOnSiteCommand({
          db,
          identity: makeIdentity("home_1", "homeowner"),
          orderId: "ord_pending",
          payload: {},
        })
      ).rejects.toMatchObject({ statusCode: 409 });

      // Collected order confirmed on site -> updates order + notifies tradesperson
      const confirmed = await executeConfirmMaterialsOnSiteCommand({
        db,
        identity: makeIdentity("home_1", "homeowner"),
        orderId: "ord_collected",
        payload: { note: "Boxes stacked in hallway ready for 8am start." },
      });

      expect(confirmed.onSiteConfirmed).toBe(true);
      expect(db.__store.bom_orders.get("ord_collected").onSiteConfirmed).toBe(true);
      expect(db.__store.notifications.size).toBe(1);
    });
  });
});
