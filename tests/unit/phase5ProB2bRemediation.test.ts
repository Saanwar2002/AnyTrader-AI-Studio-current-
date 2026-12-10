import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { syncBomOrderToPropertyPassportCommand } from "../../src/server/bomOrderLifecycle.ts";
import {
  createBannerAdCommand,
  createCpcCampaignCommand,
  isBannerAdsGloballyEnabled,
  toggleAdActiveCommand,
} from "../../src/server/adEngine.ts";
import { validateCreateJobInput } from "../../src/server/createJobCommand.ts";
import type { CanonicalIdentity } from "../../src/server/identity.ts";

function createInMemoryFirestore(seed: Record<string, Record<string, Record<string, any>>>) {
  const store: Record<string, Record<string, Record<string, any>>> = {};
  for (const [col, docs] of Object.entries(seed)) {
    store[col] = {};
    for (const [id, data] of Object.entries(docs)) {
      store[col][id] = JSON.parse(JSON.stringify(data));
    }
  }
  let autoIdCounter = 1;

  const makeDocRef = (col: string, id: string) => ({
    __col: col,
    __id: id,
    id,
    get: async () => {
      const data = store[col]?.[id];
      return {
        exists: Boolean(data),
        id,
        data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
      };
    },
  });

  const db = {
    store,
    collection: (col: string) => {
      if (!store[col]) store[col] = {};
      return {
        doc: (id?: string) => {
          const docId = id || `auto_${autoIdCounter++}`;
          return makeDocRef(col, docId);
        },
      };
    },
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          if (!store[ref.__col]) store[ref.__col] = {};
          store[ref.__col][ref.__id] = opts?.merge
            ? { ...(store[ref.__col][ref.__id] || {}), ...data }
            : { ...data };
        },
        update: (ref: any, data: Record<string, any>) => {
          if (!store[ref.__col]?.[ref.__id]) {
            throw new Error(`Document ${ref.__col}/${ref.__id} does not exist`);
          }
          store[ref.__col][ref.__id] = {
            ...store[ref.__col][ref.__id],
            ...data,
          };
        },
        delete: (ref: any) => {
          if (store[ref.__col]) {
            delete store[ref.__col][ref.__id];
          }
        },
      };
      return fn(tx);
    },
  };
  return db;
}

function makeIdentity(
  uid: string,
  accountType: CanonicalIdentity["accountType"] = "service_provider"
): CanonicalIdentity {
  return {
    uid,
    email: `${uid}@example.test`,
    accountType,
    capabilities: accountType === "consumer" ? ["homeowner"] : ["tradesperson"],
    verification: { status: "verified" },
    subscription: { tierId: "PAYG", status: "active" },
  };
}

describe("Phase 5 — Pro & B2B Ecosystem Modules Remediation (P5-01..P5-05)", () => {
  describe("P5-01: Server-Authoritative BOM-to-Property-Passport Sync", () => {
    const baseSeed = () => ({
      bom_orders: {
        bom_1: {
          id: "bom_1",
          jobId: "job_1",
          propertyId: "prop_1",
          tradespersonId: "trader_1",
          homeownerId: "owner_1",
          selectedMerchant: "Screwfix",
          status: "delivered",
          subtotalCost: 145.5,
          propertyPassportSynced: false,
          items: [
            {
              id: "item_1",
              name: "Worcester Bosch 3-Way Diverter Valve",
              category: "Plumbing & Heating",
              sku: "WB-DV-30I",
              quantity: 1,
              unitCost: 120,
              totalCost: 120,
              suggestedSupplier: "City Plumbing",
            },
            {
              id: "item_2",
              name: "Dulux Trade Matt White Paint 5L",
              category: "Decorating",
              sku: "DLX-MW-5L",
              quantity: 1,
              unitCost: 25.5,
              totalCost: 25.5,
              suggestedSupplier: "Screwfix",
            },
          ],
        },
      },
      jobs: {
        job_1: {
          id: "job_1",
          homeownerId: "owner_1",
          acceptedTradespersonId: "trader_1",
          propertyId: "prop_1",
        },
      },
      properties: {
        prop_1: {
          id: "prop_1",
          ownerId: "owner_1",
          name: "14 Oak Lane",
          componentRegistry: {
            stopcockLocation: "Under kitchen sink",
            fuseboardLocation: "Hallway cupboard",
            paintCodes: "Farrow & Ball Hague Blue",
            installedParts: [],
          },
          maintenanceLog: [],
        },
        prop_other: {
          id: "prop_other",
          ownerId: "victim_owner",
          name: "99 Victim Road",
          componentRegistry: {},
          maintenanceLog: [],
        },
      },
      audit_logs: {},
    });

    it("allows the assigned tradesperson to sync BOM items to the linked Property Passport and preserves existing componentRegistry fields", async () => {
      const db = createInMemoryFirestore(baseSeed());
      const res = await syncBomOrderToPropertyPassportCommand({
        db,
        identity: makeIdentity("trader_1", "service_provider"),
        orderId: "bom_1",
        input: { propertyId: "prop_1" },
      });

      expect(res.success).toBe(true);
      expect(res.alreadySynced).toBe(false);
      expect(res.syncedCount).toBe(2);
      expect(res.propertyId).toBe("prop_1");

      const updatedProp = db.store.properties.prop_1;
      expect(updatedProp.componentRegistry.stopcockLocation).toBe("Under kitchen sink");
      expect(updatedProp.componentRegistry.fuseboardLocation).toBe("Hallway cupboard");
      expect(updatedProp.componentRegistry.paintCodes).toContain("Dulux Trade Matt White Paint 5L");
      expect(updatedProp.componentRegistry.installedParts).toHaveLength(2);
      expect(updatedProp.componentRegistry.installedParts[0].warrantyYears).toBe(5);
      expect(updatedProp.maintenanceLog).toHaveLength(1);
      expect(updatedProp.maintenanceLog[0].orderId).toBe("bom_1");
      expect(db.store.bom_orders.bom_1.propertyPassportSynced).toBe(true);
    });

    it("is strictly idempotent on repeated calls for the same orderId", async () => {
      const db = createInMemoryFirestore(baseSeed());
      const first = await syncBomOrderToPropertyPassportCommand({
        db,
        identity: makeIdentity("trader_1", "service_provider"),
        orderId: "bom_1",
      });
      const second = await syncBomOrderToPropertyPassportCommand({
        db,
        identity: makeIdentity("owner_1", "consumer"),
        orderId: "bom_1",
      });

      expect(first.alreadySynced).toBe(false);
      expect(second.alreadySynced).toBe(true);
      expect(second.syncedCount).toBe(2);
      expect(db.store.properties.prop_1.componentRegistry.installedParts).toHaveLength(2);
      expect(db.store.properties.prop_1.maintenanceLog).toHaveLength(1);
    });

    it("rejects unauthorized callers who are neither order/job participants nor property owners", async () => {
      const db = createInMemoryFirestore(baseSeed());
      await expect(
        syncBomOrderToPropertyPassportCommand({
          db,
          identity: makeIdentity("attacker_uid", "service_provider"),
          orderId: "bom_1",
        })
      ).rejects.toThrow(/Only participants/i);
    });

    it("blocks cross-property spoofing when requested propertyId does not match the job/order property", async () => {
      const db = createInMemoryFirestore(baseSeed());
      await expect(
        syncBomOrderToPropertyPassportCommand({
          db,
          identity: makeIdentity("trader_1", "service_provider"),
          orderId: "bom_1",
          input: { propertyId: "prop_other" },
        })
      ).rejects.toThrow(/does not match/i);
    });

    it("blocks non-owners from attaching an unlinked standalone order to another user's property", async () => {
      const seed = baseSeed();
      seed.bom_orders.bom_1.jobId = "";
      seed.bom_orders.bom_1.propertyId = "";
      const db = createInMemoryFirestore(seed);

      await expect(
        syncBomOrderToPropertyPassportCommand({
          db,
          identity: makeIdentity("trader_1", "service_provider"),
          orderId: "bom_1",
          input: { propertyId: "prop_other" },
        })
      ).rejects.toThrow(/Only the property owner/i);
    });

    it("rejects syncing cancelled BOM orders", async () => {
      const seed = baseSeed();
      seed.bom_orders.bom_1.status = "cancelled";
      const db = createInMemoryFirestore(seed);

      await expect(
        syncBomOrderToPropertyPassportCommand({
          db,
          identity: makeIdentity("trader_1", "service_provider"),
          orderId: "bom_1",
        })
      ).rejects.toThrow(/Cancelled materials orders/i);
    });

    it("removes direct client properties updateDoc from bomMerchantService.ts and mounts server route", () => {
      const svcSrc = fs.readFileSync(path.resolve("src/services/bomMerchantService.ts"), "utf8");
      const serverSrc = fs.readFileSync(path.resolve("server.ts"), "utf8");

      expect(svcSrc).not.toMatch(/doc\(db,\s*["']properties["']/);
      expect(svcSrc).toContain("/sync-passport");
      expect(serverSrc).toContain('app.post("/api/bom/orders/:orderId/sync-passport"');
    });
  });

  describe("P5-02: Xero OAuth Popup Fallback", () => {
    it("renders inline fallback anchor and copy-link controls when window.open is blocked", () => {
      const panelSrc = fs.readFileSync(
        path.resolve("src/components/SiteVisitAccountingPanel.tsx"),
        "utf8"
      );
      expect(panelSrc).toContain("blockedXeroAuthUrl");
      expect(panelSrc).toContain("handleCopyBlockedXeroUrl");
      expect(panelSrc).toContain('target="_blank"');
      expect(panelSrc).toContain('rel="noopener noreferrer"');
      expect(panelSrc).toContain("Open Xero Sign-In");
    });
  });

  describe("P5-03: Admin Banner Ad Kill-Switch Parity", () => {
    it("reads platform_config/advertising.isBannerAdsEnabled authoritatively (defaults true when absent)", async () => {
      const dbDisabled = createInMemoryFirestore({
        platform_config: { advertising: { isBannerAdsEnabled: false } },
      });
      const dbEnabled = createInMemoryFirestore({
        platform_config: { advertising: { isBannerAdsEnabled: true } },
      });
      const dbMissing = createInMemoryFirestore({});

      expect(await isBannerAdsGloballyEnabled(dbDisabled)).toBe(false);
      expect(await isBannerAdsGloballyEnabled(dbEnabled)).toBe(true);
      expect(await isBannerAdsGloballyEnabled(dbMissing)).toBe(true);
    });

    it("blocks createBannerAdCommand and preserves adWalletBalance when isBannerAdsEnabled === false", async () => {
      const db = createInMemoryFirestore({
        platform_config: { advertising: { isBannerAdsEnabled: false } },
        users: {
          trader_1: {
            name: "Sam Spark",
            trade: "Electrical",
            adWalletBalance: 100,
            isVerified: true,
          },
        },
        advertisements: {},
        ad_billing_events: {},
      });

      await expect(
        createBannerAdCommand({
          db,
          authUid: "trader_1",
          headline: "24/7 Emergency Electrician",
          durationDays: 7,
        })
      ).rejects.toThrow(/paused by platform administration/i);

      expect(db.store.users.trader_1.adWalletBalance).toBe(100);
      expect(Object.keys(db.store.advertisements)).toHaveLength(0);
    });

    it("blocks banner_ad and dual placements in createCpcCampaignCommand when paused, while still permitting search_feed", async () => {
      const db = createInMemoryFirestore({
        platform_config: { advertising: { isBannerAdsEnabled: false } },
        users: {
          trader_1: {
            name: "Sam Spark",
            trade: "Electrical",
            trades: ["Electrical"],
            adWalletBalance: 100,
            isVerified: true,
            subscriptionType: "pro",
          },
        },
        advertisements: {},
        ad_billing_events: {},
      });

      await expect(
        createCpcCampaignCommand({
          db,
          authUid: "trader_1",
          title: "Local Electrician",
          description: "Fast electrical repairs",
          placement: "banner_ad",
          totalBudget: 50,
        })
      ).rejects.toThrow(/Banner placements are currently paused/i);

      await expect(
        createCpcCampaignCommand({
          db,
          authUid: "trader_1",
          title: "Local Electrician",
          description: "Fast electrical repairs",
          placement: "both",
          totalBudget: 50,
        })
      ).rejects.toThrow(/Banner placements are currently paused/i);

      const ok = await createCpcCampaignCommand({
        db,
        authUid: "trader_1",
        title: "Local Electrician",
        description: "Fast electrical repairs",
        placement: "search_feed",
        totalBudget: 50,
      });
      expect(ok.success).toBe(true);
    });

    it("blocks non-admin resumption of a banner ad while isBannerAdsEnabled === false", async () => {
      const db = createInMemoryFirestore({
        platform_config: { advertising: { isBannerAdsEnabled: false } },
        advertisements: {
          ad_1: {
            advertiserUid: "trader_1",
            placement: "banner_ad",
            billingCycle: "fixed_banner",
            approvalStatus: "approved",
            isActive: false,
            paidAmountGbp: 14,
            endDate: new Date(Date.now() + 86400000).toISOString(),
          },
        },
        public_ads: {},
      });

      await expect(
        toggleAdActiveCommand({
          db,
          authUid: "trader_1",
          adId: "ad_1",
        })
      ).rejects.toThrow(/paused by platform administration/i);
    });

    it("subscribes both TradesBannerAdStudio and TraderAdStudio to platform_config/advertising", () => {
      const bannerStudioSrc = fs.readFileSync(
        path.resolve("src/components/TradesBannerAdStudio.tsx"),
        "utf8"
      );
      const cpcStudioSrc = fs.readFileSync(
        path.resolve("src/components/TraderAdStudio.tsx"),
        "utf8"
      );

      expect(bannerStudioSrc).toContain('doc(db, "platform_config", "advertising")');
      expect(bannerStudioSrc).toContain("isBannerAdsEnabled");
      expect(cpcStudioSrc).toContain('doc(db, "platform_config", "advertising")');
      expect(cpcStudioSrc).toContain("isBannerAdsEnabled");
    });
  });

  describe("P5-04: Property/Tenant Write Hygiene & Gotham 1-Tap Dispatch", () => {
    it("accepts schema-valid Gotham 1-tap tenant ticket dispatch payload including tenantIssueId", () => {
      const parsed = validateCreateJobInput({
        title: "Plumbing & Water Leak — Riverside Tower",
        category: "Plumbing",
        description: "Tenant repair report (Emergency 2h SLA) logged by Alex Johnson.",
        address: "10 Riverside Way",
        postcode: "SE1 9AA",
        city: "London",
        location: { lat: 51.5045, lng: -0.0865 },
        urgency: "emergency",
        isEmergency: true,
        budget: 0,
        propertyId: "estate_123",
        linkedPropertyId: "estate_123",
        propertyPassportId: "estate_123",
        tenantIssueId: "issue_987",
        metadata: {
          propertyName: "Riverside Tower",
          fromPropertyPassport: true,
          tenantIssueId: "issue_987",
        },
      });

      expect(parsed.tenantIssueId).toBe("issue_987");
      expect(parsed.propertyId).toBe("estate_123");
      expect(parsed.address).toBe("10 Riverside Way");
    });

    it("preserves componentRegistry.installedParts via dot-notation updates in PropertyPassportModal", () => {
      const modalSrc = fs.readFileSync(
        path.resolve("src/components/PropertyPassportModal.tsx"),
        "utf8"
      );
      expect(modalSrc).toContain('"componentRegistry.stopcockLocation"');
      expect(modalSrc).toContain('"componentRegistry.fuseboardLocation"');
      expect(modalSrc).toContain('"componentRegistry.paintCodes"');
    });

    it("ensures GothamHousingPortal dispatch uses schema-valid address & metadata (no top-level lat/lng/propertyName)", () => {
      const gothamSrc = fs.readFileSync(
        path.resolve("src/components/anytrader/GothamHousingPortal.tsx"),
        "utf8"
      );
      const dispatchBlockStart = gothamSrc.indexOf("const handleAutoDispatchTicket");
      const dispatchBlockEnd = gothamSrc.indexOf("const handleResolveTicket");
      const block = gothamSrc.slice(dispatchBlockStart, dispatchBlockEnd);

      const beforeMetadata = block.slice(0, block.indexOf("metadata:"));
      expect(block).toContain("address:");
      expect(block).toContain("tenantIssueId: ticket.id");
      expect(block).toContain("metadata: {");
      expect(block).toContain("propertyName: ticket.estateName");
      expect(beforeMetadata).not.toContain("propertyName:");
      expect(beforeMetadata).not.toContain("fromPropertyPassport:");
      expect(block).not.toMatch(/^\s+lat,\s*$/m);
    });
  });

  describe("P5-05: Cross-Module Routes & Query-Param Handoffs", () => {
    it("wires Consultancy, Portfolio, and Gotham bookkeeping routes + public Site Visit invoice page", () => {
      const appSrc = fs.readFileSync(path.resolve("src/App.tsx"), "utf8");
      const bookkeepingSrc = fs.readFileSync(
        path.resolve("src/components/BookkeepingWorkspace.tsx"),
        "utf8"
      );

      expect(appSrc).toContain('path="consultancy/bookkeeping"');
      expect(appSrc).toContain('path="portfolio/bookkeeping"');
      expect(appSrc).toContain('path="gotham-portal/bookkeeping"');
      expect(appSrc).toContain('path="/pay/invoice/:invoiceId"');

      expect(bookkeepingSrc).toContain('searchParams.get("propertyId")');
      expect(bookkeepingSrc).toContain('searchParams.get("propertyLabel")');
    });
  });
});
