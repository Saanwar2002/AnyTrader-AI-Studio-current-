import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  isAnyRollerDriverAccount,
  resolveAnyRollerPortalMode,
  shouldRenderDriverEarningsOnBilling,
} from "../../src/lib/accountRoles";

const ROOT = path.resolve(__dirname, "../..");

describe("AnyRoller Phase 1 — Portal Access, Dual-Role Billing, Launch Gating & Profile/Drawer Remediation", () => {
  describe("R1-01: Driver Role Parity & Dual-Role /billing Routing", () => {
    it("recognizes driver, fleet_driver, taxi_driver, accountType=driver, isDriver, and capabilities", () => {
      expect(isAnyRollerDriverAccount({ role: "driver" })).toBe(true);
      expect(isAnyRollerDriverAccount({ role: "fleet_driver" })).toBe(true);
      expect(isAnyRollerDriverAccount({ role: "taxi_driver" })).toBe(true);
      expect(isAnyRollerDriverAccount({ role: "homeowner", accountType: "driver" })).toBe(true);
      expect(isAnyRollerDriverAccount({ role: "tradesperson", isDriver: true })).toBe(true);
      expect(isAnyRollerDriverAccount({ role: "homeowner", capabilities: ["taxi_driver"] })).toBe(true);
      expect(isAnyRollerDriverAccount({ role: "homeowner" })).toBe(false);
      expect(isAnyRollerDriverAccount({ role: "tradesperson" })).toBe(false);
    });

    it("routes pure drivers to DriverEarnings on /billing regardless of portal state", () => {
      expect(shouldRenderDriverEarningsOnBilling({ role: "driver" }, "anytrader", "homeowner")).toBe(true);
      expect(shouldRenderDriverEarningsOnBilling({ role: "fleet_driver" }, "anytrader", "homeowner")).toBe(true);
      expect(shouldRenderDriverEarningsOnBilling({ role: "taxi_driver" }, "anytrader", "homeowner")).toBe(true);
      expect(shouldRenderDriverEarningsOnBilling({ role: "homeowner", accountType: "driver" }, "anytrader", "homeowner")).toBe(true);
    });

    it("routes dual-role Trader+Driver accounts to DriverEarnings in AnyRoller/driver mode and BillingManager in AnyTrader mode", () => {
      const dualProfile = { role: "tradesperson", isDriver: true };
      expect(shouldRenderDriverEarningsOnBilling(dualProfile, "anyroller", "driver")).toBe(true);
      expect(shouldRenderDriverEarningsOnBilling(dualProfile, "anyroller", "passenger")).toBe(true);
      expect(shouldRenderDriverEarningsOnBilling(dualProfile, "anytrader", "driver")).toBe(true);
      expect(shouldRenderDriverEarningsOnBilling(dualProfile, "anytrader", "tradesperson")).toBe(false);
      expect(shouldRenderDriverEarningsOnBilling(dualProfile, "anytrader", "homeowner")).toBe(false);
    });

    it("keeps non-drivers (homeowners, pure tradespeople, property businesses) on BillingManager", () => {
      expect(shouldRenderDriverEarningsOnBilling({ role: "homeowner" }, "anyroller", "passenger")).toBe(false);
      expect(shouldRenderDriverEarningsOnBilling({ role: "tradesperson" }, "anytrader", "tradesperson")).toBe(false);
      expect(
        shouldRenderDriverEarningsOnBilling({ role: "business", businessLayer: "properties" }, "anytrader", "business")
      ).toBe(false);
    });
  });

  describe("R1-02: AnyRoller Launch Gating (taxiPortalMode) & Route Protection", () => {
    it("resolves explicit taxiPortalMode and legacy config flags accurately", () => {
      expect(resolveAnyRollerPortalMode(null)).toBe("active");
      expect(resolveAnyRollerPortalMode({})).toBe("active");
      expect(resolveAnyRollerPortalMode({ taxiPortalMode: "active" })).toBe("active");
      expect(resolveAnyRollerPortalMode({ taxiPortalMode: "coming_soon" })).toBe("coming_soon");
      expect(resolveAnyRollerPortalMode({ taxiPortalMode: "hidden" })).toBe("hidden");
      expect(resolveAnyRollerPortalMode({ taxiComingSoon: true })).toBe("coming_soon");
      expect(resolveAnyRollerPortalMode({ showBookTaxiButton: "coming_soon" })).toBe("coming_soon");
      expect(resolveAnyRollerPortalMode({ showBookTaxiButton: false })).toBe("hidden");
      // Explicit hidden wins over legacy coming_soon flag
      expect(resolveAnyRollerPortalMode({ taxiPortalMode: "hidden", taxiComingSoon: true })).toBe("hidden");
    });

    it("wraps all AnyRoller entry routes in AnyRollerPortalRoute and uses BillingRoute in App.tsx", () => {
      const appSource = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
      expect(appSource).toContain('<Route path="billing" element={<BillingRoute />} />');
      expect(appSource).toContain('path="driver-terminal" element={<AnyRollerPortalRoute platformConfig={platformConfig}>');
      expect(appSource).toContain('path="book-ride" element={<AnyRollerPortalRoute platformConfig={platformConfig}>');
      expect(appSource).toContain('path="my-rides" element={<AnyRollerPortalRoute platformConfig={platformConfig}>');
      expect(appSource).toContain('path="saved-journeys" element={<AnyRollerPortalRoute platformConfig={platformConfig}>');
      expect(appSource).toContain('path="platform-fee-success" element={<AnyRollerPortalRoute platformConfig={platformConfig}>');
    });
  });

  describe("R1-03: Server-Authoritative AnyRoller Launch Waitlist", () => {
    it("mounts POST /api/anyroller/waitlist in server.ts and locks anyroller_waitlist writes in firestore.rules", () => {
      const serverSource = fs.readFileSync(path.join(ROOT, "server.ts"), "utf8");
      expect(serverSource).toContain('app.post("/api/anyroller/waitlist", generalLimiter');

      const rulesSource = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
      expect(rulesSource).toMatch(/match \/anyroller_waitlist\/\{entryId\}/);
      expect(rulesSource).toMatch(/match \/anyroller_waitlist\/\{entryId\}[\s\S]*?allow get, list: if isAdmin\(\);[\s\S]*?allow create, update, delete: if false;/);
    });

    it("submits waitlist via /api/anyroller/waitlist without silently swallowing errors in TaxiComingSoonModal.tsx", () => {
      const modalSource = fs.readFileSync(
        path.join(ROOT, "src/components/shared/TaxiComingSoonModal.tsx"),
        "utf8"
      );
      expect(modalSource).toContain('"/api/anyroller/waitlist"');
      expect(modalSource).not.toContain('doc(db, "anyroller_waitlist"');
      expect(modalSource).not.toContain("Fallback local acknowledgment");
    });
  });

  describe("R1-04: Passenger Profile Stubs, Dynamic Tier Badge & Drawer Lost & Found", () => {
    it("removes all 'Settings coming soon.' stubs, hardcoded 'Gold Member' pill, and border-black0 typo in Profile.tsx", () => {
      const profileSource = fs.readFileSync(path.join(ROOT, "src/components/Profile.tsx"), "utf8");
      expect(profileSource).not.toContain("Settings coming soon.");
      expect(profileSource).not.toContain("border-black0");
      expect(profileSource).not.toContain(">Gold Member</span>");
      expect(profileSource).toContain('case "#promotions":');
      expect(profileSource).toContain('case "#referrals":');
      expect(profileSource).toContain('case "#accessibility":');
      expect(profileSource).toContain('case "#help":');
      expect(profileSource).toContain('case "#chat":');
      expect(profileSource).toContain('case "#language":');
      expect(profileSource).toContain('case "#privacy":');
    });

    it("wires Layout.tsx Lost & Found to /my-rides?report=lost_found and handles it in PassengerRideHistory.tsx", () => {
      const layoutSource = fs.readFileSync(path.join(ROOT, "src/components/Layout.tsx"), "utf8");
      expect(layoutSource).not.toContain("Lost & Found report service coming soon");
      expect(layoutSource).toContain('navigate("/my-rides?report=lost_found")');

      const historySource = fs.readFileSync(
        path.join(ROOT, "src/components/passenger/PassengerRideHistory.tsx"),
        "utf8"
      );
      expect(historySource).toContain('params.get("report") === "lost_found"');
      expect(historySource).toContain('category: "lost_and_found"');
    });
  });

  describe("Android Driver App Master Handover Reconciliation", () => {
    it("documents Part 4 Pre-Production Audit Reconciliation Addendum in ANDROID_DRIVER_APP_MASTER_HANDOVER_SPEC.md", () => {
      const handoverSource = fs.readFileSync(
        path.join(ROOT, "ANDROID_DRIVER_APP_MASTER_HANDOVER_SPEC.md"),
        "utf8"
      );
      expect(handoverSource).toContain("PART 4: Pre-Production Audit Reconciliation Addendum");
      expect(handoverSource).toContain("live_tracking/passenger_${rideId}");
      expect(handoverSource).toContain("POST /api/anyroller/waitlist");
      expect(handoverSource).toContain("Luxur");
    });
  });
});
