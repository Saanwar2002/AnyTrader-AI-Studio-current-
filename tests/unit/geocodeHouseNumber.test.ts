import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  extractHouseNumberFromComponents,
  formatDetectedUkAddress,
  parseUkAddressFields,
  decodeEncodedPolyline,
  computeRouteViaProxy,
  buildDirectionsResultFromRouteProxy,
  resetRouteProxyGuardsForTests,
  computeHaversineMeters,
  formatMilesBadge,
  searchPlacesNearestFirst,
} from "../../src/lib/geocodeProxy";

describe("Auto-Detect Address House Number Preservation (AnyTrader & AnyRoller)", () => {
  it("preserves street_number and UK postcode in formatDetectedUkAddress and strips trailing UK", () => {
    const formatted = formatDetectedUkAddress({
      formatted_address: "14 Colne St, Paddock, Huddersfield HD1 4RX, UK",
      address_components: [
        { long_name: "14", short_name: "14", types: ["street_number"] },
        { long_name: "Colne St", short_name: "Colne St", types: ["route"] },
        { long_name: "Paddock", short_name: "Paddock", types: ["sublocality"] },
        { long_name: "Huddersfield", short_name: "Huddersfield", types: ["postal_town"] },
        { long_name: "HD1 4RX", short_name: "HD1 4RX", types: ["postal_code"] },
      ],
    });

    expect(formatted).toBe("14 Colne St, Paddock, Huddersfield HD1 4RX");
  });

  it("prepends house number from address_components if omitted in formatted_address", () => {
    const formatted = formatDetectedUkAddress({
      formatted_address: "Colne St, Paddock, Huddersfield HD1 4RX, UK",
      address_components: [
        { long_name: "Flat 2", short_name: "Flat 2", types: ["subpremise"] },
        { long_name: "14A", short_name: "14A", types: ["street_number"] },
        { long_name: "Colne St", short_name: "Colne St", types: ["route"] },
        { long_name: "HD1 4RX", short_name: "HD1 4RX", types: ["postal_code"] },
      ],
    });

    expect(formatted).toBe("Flat 2, 14A Colne St, Paddock, Huddersfield HD1 4RX");
    expect(
      extractHouseNumberFromComponents([
        { long_name: "Flat 2", short_name: "Flat 2", types: ["subpremise"] },
        { long_name: "14A", short_name: "14A", types: ["street_number"] },
      ])
    ).toBe("Flat 2, 14A");
  });

  it("extracts house number cleanly and does NOT misread street names as house numbers", () => {
    const streetOnly = parseUkAddressFields("Colne St, Paddock, Huddersfield HD1 4RX", [
      { long_name: "Colne St", short_name: "Colne St", types: ["route"] },
      { long_name: "Paddock", short_name: "Paddock", types: ["sublocality"] },
      { long_name: "Huddersfield", short_name: "Huddersfield", types: ["postal_town"] },
      { long_name: "HD1 4RX", short_name: "HD1 4RX", types: ["postal_code"] },
    ]);

    expect(streetOnly.houseNumber).toBe("");
    expect(streetOnly.city).toBe("Huddersfield");
    expect(streetOnly.area).toBe("Paddock");
    expect(streetOnly.postcode).toBe("HD1 4RX");

    const withHouse = parseUkAddressFields("24B Colne St, Paddock, Huddersfield HD1 4RX", []);
    expect(withHouse.houseNumber).toBe("24B");
    expect(withHouse.postcode).toBe("HD1 4RX");
  });

  it("uses server Google Geocoding REST v4/v3 proxy with street_number prioritization across AnyTrader and AnyRoller", () => {
    const serverSrc = fs.readFileSync(path.resolve("server.ts"), "utf-8");
    const emergencySrc = fs.readFileSync(path.resolve("src/components/EmergencyJobWizard.tsx"), "utf-8");
    const postJobSrc = fs.readFileSync(path.resolve("src/components/PostJobWizard.tsx"), "utf-8");
    const passengerBookingSrc = fs.readFileSync(path.resolve("src/components/passenger/PassengerBooking.tsx"), "utf-8");

    expect(serverSrc).toContain("https://geocode.googleapis.com/v4/geocode/location");
    expect(serverSrc).toContain("https://maps.googleapis.com/maps/api/geocode/json");
    expect(serverSrc).toContain('compTypes.has("street_number")');
    expect(serverSrc).toContain("gmp_mcp_codeassist_v1_aistudio");

    expect(emergencySrc).toContain("formatDetectedUkAddress");
    expect(postJobSrc).toContain("formatDetectedUkAddress");
    expect(postJobSrc).not.toContain("houseNumber: parsed.houseNumber");

    expect(passengerBookingSrc).toContain("geocodeViaProxy");
    expect(passengerBookingSrc).toContain("formatDetectedUkAddress");
    // Flat input must stay manual-only (never auto-populate street number as flat number)
    expect(passengerBookingSrc).not.toContain("setHouseNumber(parsed.houseNumber");
    // Auto-detect must only run when user taps target icon, never auto-geocoding on mount
    expect(passengerBookingSrc).not.toContain("autoGeocodedMountRef");
    expect(passengerBookingSrc).not.toContain("new window.google.maps.Geocoder()");
  });

  it("ranks nearest places first via browser-first searchPlacesNearestFirst with server fallback", () => {
    const serverSrc = fs.readFileSync(path.resolve("server.ts"), "utf-8");
    const emergencySrc = fs.readFileSync(path.resolve("src/components/EmergencyJobWizard.tsx"), "utf-8");
    const postJobSrc = fs.readFileSync(path.resolve("src/components/PostJobWizard.tsx"), "utf-8");
    const passengerBookingSrc = fs.readFileSync(path.resolve("src/components/passenger/PassengerBooking.tsx"), "utf-8");

    expect(serverSrc).toContain('app.post("/api/maps/places-suggest"');
    expect(serverSrc).toContain("https://places.googleapis.com/v1/places:autocomplete");
    expect(serverSrc).toContain("https://places.googleapis.com/v1/places:searchText");
    expect(serverSrc).toContain('rankPreference: "DISTANCE"');

    expect(passengerBookingSrc).toContain("searchPlacesNearestFirst");
    expect(emergencySrc).toContain("searchPlacesNearestFirst");
    expect(postJobSrc).toContain("searchPlacesNearestFirst");

    // Verify distance helpers (Huddersfield Paddock to Huddersfield Train Station ~0.8 mi)
    const meters = computeHaversineMeters(53.6418, -1.7998, 53.6484, -1.7844);
    expect(meters).toBeGreaterThan(1000);
    expect(meters).toBeLessThan(2000);
    expect(formatMilesBadge(meters)).toMatch(/^\d+\.\d mi$/);
    expect(formatMilesBadge(0)).toBe("0.0 mi");
  });

  it("uses browser Google Maps Places SDK first, enriches local POIs nearest-first, and skips server proxy", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const fetchAutocompleteSuggestions = vi.fn().mockResolvedValue({
      suggestions: [
        {
          placePrediction: {
            placeId: "place-nottingham",
            text: { text: "Nottingham Train Station, Carrington St, Nottingham, UK" },
            distanceMeters: 88674,
          },
        },
      ],
    });

    const searchByText = vi.fn().mockResolvedValue({
      places: [
        {
          id: "place-huddersfield",
          displayName: "Huddersfield Railway Station",
          formattedAddress: "St George's Square, Huddersfield HD1 1JB, UK",
          location: { lat: () => 53.6484, lng: () => -1.7844 },
        },
      ],
    });

    vi.stubGlobal("window", {
      google: {
        maps: {
          importLibrary: vi.fn().mockResolvedValue({
            AutocompleteSuggestion: { fetchAutocompleteSuggestions },
            Place: { searchByText },
            SearchByTextRankPreference: { DISTANCE: "DISTANCE" },
          }),
        },
      },
      dispatchEvent: vi.fn(),
    });

    try {
      const res = await searchPlacesNearestFirst({
        input: "Train station",
        origin: { lat: 53.6418, lng: -1.7998 },
        radiusMeters: 15000,
      });

      expect(res.status).toBe("OK");
      expect(res.suggestions.length).toBe(2);
      // Verify LatLngBoundsLiteral is passed to AutocompleteSuggestion and valid fields to Place.searchByText
      expect(fetchAutocompleteSuggestions).toHaveBeenCalledWith(
        expect.objectContaining({
          locationBias: expect.objectContaining({
            north: expect.any(Number),
            south: expect.any(Number),
            east: expect.any(Number),
            west: expect.any(Number),
          }),
        })
      );
      expect(searchByText).toHaveBeenCalledWith(
        expect.objectContaining({
          fields: ["displayName", "formattedAddress", "location"],
          locationBias: expect.objectContaining({
            north: expect.any(Number),
            south: expect.any(Number),
            east: expect.any(Number),
            west: expect.any(Number),
          }),
        })
      );
      // Huddersfield Railway Station (~0.8 mi) MUST appear at the very top ahead of Nottingham (55.1 mi)
      expect(res.suggestions[0].placeId).toBe("place-huddersfield");
      expect(res.suggestions[0].label).toBe(
        "Huddersfield Railway Station, St George's Square, Huddersfield HD1 1JB"
      );
      expect(res.suggestions[0].distanceMeters).toBeLessThan(2000);
      expect(res.suggestions[1].placeId).toBe("place-nottingham");
      expect(res.suggestions[1].label).toBe("Nottingham Train Station, Carrington St, Nottingham");
      // Server proxy must NOT be called when browser SDK succeeds
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to POST /api/maps/places-suggest when browser Google Maps SDK is unavailable", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: "OK",
        suggestions: [
          {
            label: "Huddersfield Royal Infirmary, Acre St, Lindley, Huddersfield HD3 3EA",
            placeId: "place-hri",
            distanceMeters: 1650,
            source: "searchText",
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });

    try {
      const res = await searchPlacesNearestFirst({
        input: "Hri hudd",
        origin: { lat: 53.6418, lng: -1.7998 },
      });

      expect(res.status).toBe("OK");
      expect(res.suggestions).toHaveLength(1);
      expect(res.suggestions[0].placeId).toBe("place-hri");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Google Maps Routes API v2 Migration (Replacing Legacy DirectionsService)", () => {
  afterEach(() => {
    resetRouteProxyGuardsForTests();
    vi.restoreAllMocks();
  });

  it("decodes Google Encoded Polylines accurately without external geometry library dependency", () => {
    const decoded = decodeEncodedPolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
    expect(decoded).toHaveLength(3);
    expect(decoded[0].lat).toBeCloseTo(38.5, 4);
    expect(decoded[0].lng).toBeCloseTo(-120.2, 4);
    expect(decoded[1].lat).toBeCloseTo(40.7, 4);
    expect(decoded[1].lng).toBeCloseTo(-120.95, 4);
    expect(decoded[2].lat).toBeCloseTo(43.252, 4);
    expect(decoded[2].lng).toBeCloseTo(-126.453, 4);
  });

  it("latches 429/403/400 failures and deduplicates OK responses in computeRouteViaProxy", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    // 1) OK response should be cached for identical coordinates
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        status: "OK",
        route: {
          distanceMeters: 2100,
          durationSeconds: 360,
          encodedPolyline: "_p~iF~ps|U_ulLnnqC",
          legs: [{ distanceMeters: 2100, durationSeconds: 360 }],
        },
      }),
    });

    const ok1 = await computeRouteViaProxy({
      origin: { lat: 53.6418, lng: -1.7998 },
      destination: { lat: 53.6471, lng: -1.7822 },
    });
    const ok2 = await computeRouteViaProxy({
      origin: { lat: 53.6418, lng: -1.7998 },
      destination: { lat: 53.6471, lng: -1.7822 },
    });
    expect(ok1.status).toBe("OK");
    expect(ok2.status).toBe("OK");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2) 429 failure should latch and prevent retry storms for identical coordinates
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: async () => ({
        status: "OVER_QUERY_LIMIT",
        error: { status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" },
      }),
    });

    const fail1 = await computeRouteViaProxy({
      origin: { lat: 53.65, lng: -1.8 },
      destination: { lat: 53.66, lng: -1.79 },
    });
    const fail2 = await computeRouteViaProxy({
      origin: { lat: 53.65, lng: -1.8 },
      destination: { lat: 53.66, lng: -1.79 },
    });
    expect(fail1.status).toBe("OVER_QUERY_LIMIT");
    expect(fail2.status).toBe("LATCHED_ERROR");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("builds DirectionsResult-compatible turn-by-turn steps and normalized maneuvers from Routes API v2 payload", () => {
    const result = buildDirectionsResultFromRouteProxy({
      distanceMeters: 2450,
      durationSeconds: 420,
      encodedPolyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
      legs: [
        {
          distanceMeters: 2450,
          durationSeconds: 420,
          startLocation: { lat: 38.5, lng: -120.2 },
          endLocation: { lat: 43.252, lng: -126.453 },
          steps: [
            {
              distanceMeters: 350,
              durationSeconds: 60,
              encodedPolyline: "_p~iF~ps|U_ulLnnqC",
              startLocation: { lat: 38.5, lng: -120.2 },
              endLocation: { lat: 40.7, lng: -120.95 },
              instructions: "Turn slight left onto Colne St",
              maneuver: "TURN_SLIGHT_LEFT",
            },
          ],
        },
      ],
    });

    expect(result.routes[0].overview_path).toHaveLength(3);
    expect(result.routes[0].legs[0].duration?.value).toBe(420);
    expect(result.routes[0].legs[0].steps[0].instructions).toBe("Turn slight left onto Colne St");
    expect((result.routes[0].legs[0].steps[0] as any).maneuver).toBe("turn-slight-left");
    expect(result.routes[0].legs[0].steps[0].path).toHaveLength(2);
  });

  it("proxies Routes API v2 computeRoutes on server.ts and removes legacy DirectionsService from PassengerBooking.tsx and DriverTerminal.tsx", () => {
    const serverSrc = fs.readFileSync(path.resolve("server.ts"), "utf-8");
    const passengerBookingSrc = fs.readFileSync(path.resolve("src/components/passenger/PassengerBooking.tsx"), "utf-8");
    const driverTerminalSrc = fs.readFileSync(path.resolve("src/components/driver/DriverTerminal.tsx"), "utf-8");

    expect(serverSrc).toContain('app.post("/api/maps/routes"');
    expect(serverSrc).toContain("https://routes.googleapis.com/directions/v2:computeRoutes");
    expect(serverSrc).toContain("X-Goog-FieldMask");
    expect(serverSrc).toContain("gmp_mcp_codeassist_v1_aistudio");

    expect(passengerBookingSrc).toContain("computeRouteViaProxy");
    expect(passengerBookingSrc).toContain("decodeEncodedPolyline");
    expect(passengerBookingSrc).not.toContain("new window.google.maps.DirectionsService()");

    expect(driverTerminalSrc).toContain("computeRouteViaProxy");
    expect(driverTerminalSrc).toContain("buildDirectionsResultFromRouteProxy");
    expect(driverTerminalSrc).not.toContain("DirectionsService");
    expect(driverTerminalSrc).not.toContain("DirectionsRenderer");
    // Preserve locked Driver Terminal HUD styling
    expect(driverTerminalSrc).toContain("text-[#2563EB]");
    expect(driverTerminalSrc).toContain("drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]");
  });
});

