import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";
import { formatRideReceiptText } from "../../src/lib/rideReceiptExport";
import {
  clearPassengerBookingDraft,
  isUserBlockedInRideProfile,
  parseLatLngParam,
  PASSENGER_TEMP_KEYS,
  resolveInitialBookingDraft,
} from "../../src/lib/passengerDraftStorage";
import {
  MAX_RIDE_CHAT_IMAGE_BYTES,
  validateRideChatImageFile,
} from "../../src/lib/rideChatValidation";
import { authorizeNotificationRequest } from "../../src/server/authorization";

const ROOT = path.resolve(__dirname, "../..");

function createMockDb(docs: Record<string, Record<string, any>>) {
  const store = new Map<string, Record<string, any>>(Object.entries(docs));
  return {
    collection(colName: string) {
      return {
        doc(docId: string) {
          const fullKey = `${colName}/${docId}`;
          return {
            async get() {
              const data = store.get(fullKey);
              return {
                id: docId,
                exists: Boolean(data),
                data: () => data,
              };
            },
          };
        },
      };
    },
  };
}

describe("AnyRoller Phase 3 — Passenger Journey, Ride Chat Hardening, Receipts & Drafts", () => {
  describe("R3-01: Ride History, Edit Reload & Receipt Export Accuracy", () => {
    it("formats complete trip receipts including Base Fare, Surge, Priority, Pet, Paid Wait (custom rate), Prior Fee, Tip, Stops, and LUXUR label", () => {
      const receipt = formatRideReceiptText({
        id: "ride_phase3_receipt_1",
        status: "completed",
        carCategory: "luxury",
        rideContext: "business",
        pickup: "10 High Street, Huddersfield",
        stops: [{ address: "5 Market Place, Huddersfield" }],
        dropoff: "Huddersfield Train Station",
        driverName: "Ali Khan",
        vehicleInfo: "Mercedes E-Class",
        vehiclePlate: "HD26 ABC",
        paymentMethod: "stripe_auto",
        fareContractVersion: "v2_excl_tip",
        finalFare: 28.5,
        totalFarePaid: 33.5,
        isPriority: true,
        priorityFee: 3.0,
        isPetFriendly: true,
        petFee: 3.0,
        surgeModel: "fixed",
        surgeFixedAmount: 2.0,
        paidWaitSeconds: 240,
        waitRatePerMinute: 0.5,
        unpaidCancellationFeesOwed: 5.0,
        tipAmount: 5.0,
      });

      expect(receipt).toContain("Category:    LUXUR");
      expect(receipt).toContain("Trip Type:   Business");
      expect(receipt).toContain("Stop 1:      5 Market Place, Huddersfield");
      // Base fare = 28.50 - 5.00(cancel) - 3.00(priority) - 3.00(pet) - 2.00(4m*0.50) - 2.00(fixed surge) = 13.50
      expect(receipt).toContain("Base Fare:   £13.50");
      expect(receipt).toContain("Surge Fee:   +£2.00");
      expect(receipt).toContain("Priority:    +£3.00");
      expect(receipt).toContain("Pet Friendly:+£3.00");
      expect(receipt).toContain("Paid Wait:   +£2.00 (4m)");
      expect(receipt).toContain("Prior Fee:   +£5.00");
      expect(receipt).toContain("Driver Tip:  +£5.00");
      expect(receipt).toContain("TOTAL PAID:  £33.50");
    });

    it("formats multiplier surge label cleanly without double-counting", () => {
      const receipt = formatRideReceiptText({
        id: "ride_phase3_mult",
        status: "completed",
        carCategory: "electric",
        pickup: "A",
        dropoff: "B",
        fareContractVersion: "v2_excl_tip",
        finalFare: 18.0,
        totalFarePaid: 18.0,
        surgeModel: "multiplier",
        surgeMultiplier: 1.4,
      });

      expect(receipt).toContain("Category:    ELECTRIC");
      expect(receipt).toContain("Base Fare:   £18.00");
      expect(receipt).toContain("Demand Surge:1.40x (included in base fare)");
      expect(receipt).toContain("TOTAL PAID:  £18.00");
    });

    it("verifies PassengerRideHistory merges riderId and passengerId bounded listeners and supports ?report=lost_found", () => {
      const historySrc = fs.readFileSync(
        path.join(ROOT, "src/components/passenger/PassengerRideHistory.tsx"),
        "utf8"
      );
      expect(historySrc).toContain('where("riderId", "==", user.uid)');
      expect(historySrc).toContain('where("passengerId", "==", user.uid)');
      expect(historySrc).toContain('params.get("report") === "lost_found"');
      expect(historySrc).toContain("downloadRideReceipt(selectedRideDetails, liveRidePricing)");
    });

    it("verifies PassengerBooking ?edit= hydrates coords, stops, priority, pet-friendly, and normalized vehicle class once per editId", () => {
      const bookingSrc = fs.readFileSync(
        path.join(ROOT, "src/components/passenger/PassengerBooking.tsx"),
        "utf8"
      );
      expect(bookingSrc).toContain("loadedEditIdRef.current !== editId");
      expect(bookingSrc).toContain("setStops(Array.isArray(data.stops) ? data.stops : [])");
      expect(bookingSrc).toContain("setIsPriority(Boolean(data.isPriority))");
      expect(bookingSrc).toContain("setIsPetFriendly(Boolean(data.isPetFriendly))");
      expect(bookingSrc).toContain("normalizeVehicleCategoryId(data.carCategory || data.vehicleCategory || \"standard\")");
    });
  });

  describe("R3-02: Ride Chat Photo Validation, Push Contract & Blocked-User Enforcement", () => {
    it("validates RideChat image MIME types and 10MB cap in strict parity with storage.rules", () => {
      expect(
        validateRideChatImageFile({ type: "image/jpeg", size: 512_000, name: "pickup.jpg" })
      ).toEqual({ ok: true, contentType: "image/jpeg" });

      expect(
        validateRideChatImageFile({ type: "image/webp", size: MAX_RIDE_CHAT_IMAGE_BYTES, name: "ok.webp" })
      ).toEqual({ ok: true, contentType: "image/webp" });

      // Oversized > 10MB rejected
      const tooBig = validateRideChatImageFile({
        type: "image/png",
        size: MAX_RIDE_CHAT_IMAGE_BYTES + 1,
        name: "huge.png",
      });
      expect(tooBig.ok).toBe(false);

      // SVG explicitly rejected (XSS risk & forbidden by storage.rules)
      const svg = validateRideChatImageFile({
        type: "image/svg+xml",
        size: 1024,
        name: "evil.svg",
      });
      expect(svg.ok).toBe(false);

      // Non-image rejected
      const pdf = validateRideChatImageFile({
        type: "application/pdf",
        size: 1024,
        name: "doc.pdf",
      });
      expect(pdf.ok).toBe(false);

      // Empty file rejected
      const empty = validateRideChatImageFile({
        type: "image/jpeg",
        size: 0,
        name: "empty.jpg",
      });
      expect(empty.ok).toBe(false);
    });

    it("blocks /api/chat-push via authorizeNotificationRequest when passenger or driver is on blockedDrivers/blockedPassengers", async () => {
      const dbBlocked = createMockDb({
        "ride_requests/ride_chat_1": {
          passengerId: "pax_1",
          riderId: "pax_1",
          driverId: "drv_1",
          assignedDriverId: "drv_1",
          status: "in_progress",
        },
        "users/pax_1": {
          blockedDrivers: ["drv_1"],
        },
        "users/drv_1": {
          blockedPassengers: [],
        },
      });

      // Driver trying to push passenger who blocked them -> DENIED
      const drvToPax = await authorizeNotificationRequest(dbBlocked, "drv_1", { uid: "drv_1" }, {
        recipientId: "pax_1",
        type: "chat",
        rideId: "ride_chat_1",
      });
      expect(drvToPax).toBe(false);

      // Passenger trying to push driver they blocked -> DENIED
      const paxToDrv = await authorizeNotificationRequest(dbBlocked, "pax_1", { uid: "pax_1" }, {
        recipientId: "drv_1",
        type: "chat",
        rideId: "ride_chat_1",
      });
      expect(paxToDrv).toBe(false);

      // Unblocked ride participants -> ALLOWED
      const dbUnblocked = createMockDb({
        "ride_requests/ride_chat_2": {
          passengerId: "pax_2",
          riderId: "pax_2",
          driverId: "drv_2",
          assignedDriverId: "drv_2",
          status: "in_progress",
        },
        "users/pax_2": { blockedDrivers: [] },
        "users/drv_2": { blockedPassengers: [] },
      });

      const allowed = await authorizeNotificationRequest(dbUnblocked, "drv_2", { uid: "drv_2" }, {
        recipientId: "pax_2",
        type: "chat",
        rideId: "ride_chat_2",
      });
      expect(allowed).toBe(true);
    });

    it("detects blocked counterparties in client profile helper and verifies firestore.rules + RideChat enforcement", () => {
      expect(isUserBlockedInRideProfile({ blockedDrivers: ["drv_9"] }, "drv_9")).toBe(true);
      expect(isUserBlockedInRideProfile({ blockedPassengers: ["pax_9"] }, "pax_9")).toBe(true);
      expect(isUserBlockedInRideProfile({ blockedDrivers: ["drv_9"] }, "drv_1")).toBe(false);

      const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
      expect(rules).toContain("function isUserBlockedBy(ownerUid, targetUid)");
      expect(rules).toContain("request.resource.data.get('senderId', '') == request.auth.uid");
      expect(rules).toContain("allow update, delete: if isAdmin();");

      const rideChatSrc = fs.readFileSync(
        path.join(ROOT, "src/components/driver/RideChat.tsx"),
        "utf8"
      );
      expect(rideChatSrc).toContain("validateRideChatImageFile(file)");
      expect(rideChatSrc).toContain("isUserBlockedInRideProfile(profile, passengerId)");
      expect(rideChatSrc).toContain("Messaging is disabled because this user is blocked.");

      // Verify locked Driver Terminal HUD styling remains untouched
      const terminalSrc = fs.readFileSync(
        path.join(ROOT, "src/components/driver/DriverTerminal.tsx"),
        "utf8"
      );
      expect(terminalSrc).toContain("#2563EB");
      expect(terminalSrc).toContain("drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]");
    });
  });

  describe("R3-03: Draft Storage Clearing & URL Query Parameter Precedence", () => {
    it("gives URL params strict precedence over stale localStorage coords/stops and parses valid coordinates", () => {
      const store = new Map<string, string>([
        [PASSENGER_TEMP_KEYS.pickup, "Old Stale Pickup"],
        [PASSENGER_TEMP_KEYS.dropoff, "Old Stale Dropoff"],
        [PASSENGER_TEMP_KEYS.comments, "Old notes"],
        [PASSENGER_TEMP_KEYS.pickupCoords, JSON.stringify({ lat: 51.5, lng: -0.12 })],
        [PASSENGER_TEMP_KEYS.dropoffCoords, JSON.stringify({ lat: 51.52, lng: -0.1 })],
        [PASSENGER_TEMP_KEYS.stops, JSON.stringify([{ address: "Stale Stop", coords: { lat: 51.51, lng: -0.11 } }])],
      ]);
      const mockStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        removeItem: (k: string) => {
          store.delete(k);
        },
      };

      // SavedJourneys "Return" URL without coords -> MUST NOT reuse stale London coords or stops!
      const fromSavedJourney = resolveInitialBookingDraft(
        new URLSearchParams("pickup=Leeds+Station&dropoff=Huddersfield+Station"),
        mockStorage
      );
      expect(fromSavedJourney.pickup).toBe("Leeds Station");
      expect(fromSavedJourney.dropoff).toBe("Huddersfield Station");
      expect(fromSavedJourney.pickupCoords).toBeNull();
      expect(fromSavedJourney.dropoffCoords).toBeNull();
      expect(fromSavedJourney.stops).toEqual([]);
      expect(fromSavedJourney.hasUrlRouteOverride).toBe(true);

      // SavedJourneys / Rebook URL WITH explicit coords -> parses cleanly
      const withCoords = resolveInitialBookingDraft(
        new URLSearchParams("dropoff=My+Gym&dropoffLat=53.6458&dropoffLng=-1.785"),
        mockStorage
      );
      expect(withCoords.pickup).toBe("");
      expect(withCoords.dropoff).toBe("My Gym");
      expect(withCoords.pickupCoords).toBeNull();
      expect(withCoords.dropoffCoords).toEqual({ lat: 53.6458, lng: -1.785 });

      // Edit mode -> starts clean without stale localStorage bleed
      const editDraft = resolveInitialBookingDraft(
        new URLSearchParams("edit=ride_abc"),
        mockStorage
      );
      expect(editDraft.pickup).toBe("");
      expect(editDraft.pickupCoords).toBeNull();
      expect(editDraft.stops).toEqual([]);

      // Fresh booking (no URL params) -> restores cached draft
      const cachedDraft = resolveInitialBookingDraft(new URLSearchParams(""), mockStorage);
      expect(cachedDraft.pickup).toBe("Old Stale Pickup");
      expect(cachedDraft.pickupCoords).toEqual({ lat: 51.5, lng: -0.12 });
      expect(cachedDraft.stops).toHaveLength(1);

      // Clearing draft removes all 6 keys
      clearPassengerBookingDraft(mockStorage);
      expect(store.size).toBe(0);

      // Invalid coords rejected
      expect(parseLatLngParam("0", "0")).toBeNull();
      expect(parseLatLngParam("999", "-1")).toBeNull();
      expect(parseLatLngParam("abc", "-1.7")).toBeNull();
    });

    it("verifies PassengerBooking gates localStorage writes to fresh details step and clears drafts on booking/completion/reset", () => {
      const bookingSrc = fs.readFileSync(
        path.join(ROOT, "src/components/passenger/PassengerBooking.tsx"),
        "utf8"
      );
      expect(bookingSrc).toContain('const canPersistDraft = step === "details" && !currentRideId && !editId;');
      const clearCalls = bookingSrc.match(/clearPassengerBookingDraft\(\)/g) || [];
      expect(clearCalls.length).toBeGreaterThanOrEqual(5);
    });
  });
});
