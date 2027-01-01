import { auth } from "@/src/firebase";
import { getApiUrl } from "@/src/lib/apiUrl";

export interface GeocodeProxyAddressComponent {
  long_name: string;
  short_name: string;
  types: string[];
}

export interface GeocodeProxyResult {
  formatted_address: string;
  address_components: GeocodeProxyAddressComponent[];
  place_id?: string;
  location?: { lat: number; lng: number };
}

export interface GeocodeProxyResponse {
  status: string;
  result: GeocodeProxyResult | null;
  errorMessage?: string;
}

export type GeocodeProxyRequest =
  | { lat: number; lng: number }
  | { placeId: string }
  | { address: string };

export function notifyGmpQuotaExceeded(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("gmp-quota-exceeded"));
  }
}

export function isGmpQuotaError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || "");
  const status = String((err as any)?.status || (err as any)?.code || "");
  return (
    msg.includes("OVER_QUERY_LIMIT") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.includes("OverQuotaMapError") ||
    msg.includes("QuotaExceededError") ||
    status === "RESOURCE_EXHAUSTED" ||
    status === "OVER_QUERY_LIMIT" ||
    status === "429"
  );
}

export function extractHouseNumberFromComponents(
  components: GeocodeProxyAddressComponent[] = []
): string {
  let subpremise = "";
  let streetNumber = "";
  for (const comp of components) {
    const types = Array.isArray(comp?.types) ? comp.types : [];
    const longName = String(comp?.long_name || "").trim();
    if (!longName) continue;
    if (types.includes("subpremise") && !subpremise) subpremise = longName;
    if (types.includes("street_number") && !streetNumber) streetNumber = longName;
  }
  if (subpremise && streetNumber) {
    if (subpremise.toLowerCase().includes(streetNumber.toLowerCase())) {
      return subpremise;
    }
    return `${subpremise}, ${streetNumber}`;
  }
  return streetNumber || subpremise;
}

export function formatDetectedUkAddress(
  result: Pick<GeocodeProxyResult, "formatted_address" | "address_components"> | null | undefined
): string {
  if (!result) return "";
  const components = Array.isArray(result.address_components) ? result.address_components : [];
  let formatted = String(result.formatted_address || "").trim();

  // Strip redundant trailing country suffix when street/town/postcode details are present
  const stripped = formatted.replace(/,\s*(?:UK|United Kingdom)$/i, "").trim();
  if (stripped.length >= 6) {
    formatted = stripped;
  }

  const housePrefix = extractHouseNumberFromComponents(components);
  if (housePrefix) {
    const escapedHouse = housePrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const alreadyHasHouse = new RegExp(`(^|[,\\s])${escapedHouse}\\b`, "i").test(formatted);
    if (!alreadyHasHouse) {
      formatted = formatted ? `${housePrefix} ${formatted}` : housePrefix;
    }
  }

  const postcode = components
    .find((c) => Array.isArray(c?.types) && c.types.includes("postal_code"))
    ?.long_name?.trim();
  if (postcode && formatted && !formatted.toUpperCase().includes(postcode.toUpperCase())) {
    formatted = `${formatted}, ${postcode}`;
  }

  return formatted;
}

export function parseUkAddressFields(
  formattedAddress: string,
  components: GeocodeProxyAddressComponent[] = [],
  fallbackLabel = ""
): { city: string; area: string; postcode: string; houseNumber: string } {
  let city = "";
  let area = "";
  let postcode = "";
  let houseNumber = extractHouseNumberFromComponents(components);

  for (const comp of components) {
    const types = Array.isArray(comp?.types) ? comp.types : [];
    const longName = String(comp?.long_name || "").trim();
    if (!longName) continue;
    if ((types.includes("postal_town") || types.includes("locality")) && !city) city = longName;
    if ((types.includes("sublocality") || types.includes("sublocality_level_1") || types.includes("neighborhood")) && !area) area = longName;
    if (types.includes("postal_code") && !postcode) postcode = longName;
  }

  const sourceText = formattedAddress || fallbackLabel;
  if (!postcode && sourceText) {
    const pcMatch = sourceText.match(/[A-Z]{1,2}[0-9][A-Z0-9]?\s?[0-9][A-Z]{2}/i);
    postcode = pcMatch ? pcMatch[0].toUpperCase() : "";
  }
  if (!houseNumber && sourceText) {
    const numMatch = sourceText.match(
      /^(?:(?:Flat|Apt|Apartment|Unit|Suite)\s+[A-Za-z0-9/-]+(?:,\s*\d+[A-Za-z]?)?|\d+[A-Za-z]?(?:[-/]\d+[A-Za-z]?)?)\b/i
    );
    if (numMatch) houseNumber = numMatch[0].trim();
  }

  return { city, area, postcode, houseNumber };
}

export async function geocodeViaProxy(
  payload: GeocodeProxyRequest
): Promise<GeocodeProxyResponse> {
  const token = await auth.currentUser?.getIdToken().catch(() => null);
  const res = await fetch(getApiUrl("/api/maps/geocode"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => null);

  if (
    res.status === 429 ||
    data?.status === "OVER_QUERY_LIMIT" ||
    data?.error?.status === "RESOURCE_EXHAUSTED"
  ) {
    notifyGmpQuotaExceeded();
    return {
      status: "OVER_QUERY_LIMIT",
      result: null,
      errorMessage: data?.error?.message || "Google Maps Platform quota reached.",
    };
  }

  if (!res.ok) {
    return {
      status: String(data?.status || "ERROR"),
      result: null,
      errorMessage: String(data?.error?.message || data?.error || `Geocoding failed (${res.status})`),
    };
  }

  return {
    status: String(data?.status || (data?.result ? "OK" : "ZERO_RESULTS")),
    result: data?.result ?? null,
    errorMessage: data?.errorMessage,
  };
}

export interface RouteProxyLatLng {
  lat: number;
  lng: number;
}

export interface RouteProxyStep {
  distanceMeters: number;
  durationSeconds: number;
  encodedPolyline: string;
  startLocation?: RouteProxyLatLng;
  endLocation?: RouteProxyLatLng;
  instructions: string;
  maneuver?: string;
}

export interface RouteProxyLeg {
  distanceMeters: number;
  durationSeconds: number;
  startLocation?: RouteProxyLatLng;
  endLocation?: RouteProxyLatLng;
  steps?: RouteProxyStep[];
}

export interface RouteProxyResult {
  distanceMeters: number;
  durationSeconds: number;
  encodedPolyline: string;
  legs: RouteProxyLeg[];
}

export interface RouteProxyResponse {
  status: string;
  httpStatus?: number;
  route: RouteProxyResult | null;
  errorMessage?: string;
}

export function decodeEncodedPolyline(encoded: string): RouteProxyLatLng[] {
  const points: RouteProxyLatLng[] = [];
  if (!encoded) return points;
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    const dlat = (result & 1) ? ~(result >> 1) : (result >> 1);
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    const dlng = (result & 1) ? ~(result >> 1) : (result >> 1);
    lng += dlng;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

function formatImperialDistanceText(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return "0 m";
  if (meters < 400) return `${Math.round(meters)} m`;
  return `${(meters * 0.000621371).toFixed(1)} mi`;
}

function formatDurationText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "1 min";
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs} hr ${rem} min` : `${hrs} hr`;
}

export function normalizeRoutesApiManeuver(maneuver?: string): string {
  if (!maneuver) return "";
  return String(maneuver)
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
}

function toGoogleLatLng(pt: RouteProxyLatLng): any {
  if (typeof window !== "undefined" && (window as any).google?.maps?.LatLng) {
    return new (window as any).google.maps.LatLng(pt.lat, pt.lng);
  }
  return {
    lat: () => pt.lat,
    lng: () => pt.lng,
    toJSON: () => ({ lat: pt.lat, lng: pt.lng }),
  };
}

export function buildDirectionsResultFromRouteProxy(
  route: RouteProxyResult
): google.maps.DirectionsResult {
  const overviewCoords = decodeEncodedPolyline(route.encodedPolyline);
  const overviewPath = overviewCoords.map(toGoogleLatLng);

  let bounds: any = undefined;
  if (typeof window !== "undefined" && (window as any).google?.maps?.LatLngBounds && overviewCoords.length > 0) {
    bounds = new (window as any).google.maps.LatLngBounds();
    overviewCoords.forEach((pt) => bounds.extend(pt));
  }

  const legs = (Array.isArray(route.legs) ? route.legs : []).map((leg) => {
    const rawSteps = Array.isArray(leg.steps) ? leg.steps : [];
    const steps = rawSteps.map((step) => {
      const stepCoords = decodeEncodedPolyline(step.encodedPolyline);
      const startCoord = step.startLocation || stepCoords[0] || overviewCoords[0] || { lat: 0, lng: 0 };
      const endCoord = step.endLocation || stepCoords[stepCoords.length - 1] || startCoord;
      const stepPath = stepCoords.length > 0 ? stepCoords.map(toGoogleLatLng) : [toGoogleLatLng(startCoord), toGoogleLatLng(endCoord)];
      return {
        distance: {
          value: step.distanceMeters,
          text: formatImperialDistanceText(step.distanceMeters),
        },
        duration: {
          value: step.durationSeconds,
          text: formatDurationText(step.durationSeconds),
        },
        instructions: step.instructions || "Continue on route",
        maneuver: normalizeRoutesApiManeuver(step.maneuver),
        path: stepPath,
        start_location: toGoogleLatLng(startCoord),
        end_location: toGoogleLatLng(endCoord),
      };
    });

    const legStart = leg.startLocation || overviewCoords[0] || { lat: 0, lng: 0 };
    const legEnd = leg.endLocation || overviewCoords[overviewCoords.length - 1] || legStart;

    return {
      distance: {
        value: leg.distanceMeters,
        text: formatImperialDistanceText(leg.distanceMeters),
      },
      duration: {
        value: leg.durationSeconds,
        text: formatDurationText(leg.durationSeconds),
      },
      duration_in_traffic: {
        value: leg.durationSeconds,
        text: formatDurationText(leg.durationSeconds),
      },
      start_location: toGoogleLatLng(legStart),
      end_location: toGoogleLatLng(legEnd),
      steps,
    };
  });

  return {
    routes: [
      {
        bounds,
        overview_path: overviewPath,
        overview_polyline: route.encodedPolyline,
        legs,
      },
    ],
  } as unknown as google.maps.DirectionsResult;
}

const ROUTE_CACHE_TTL_MS = 15_000;
const routeResponseCache = new Map<string, { expiresAt: number; response: RouteProxyResponse }>();
const latchedFailedRouteKeys = new Set<string>();

function buildRouteRequestKey(
  origin: RouteProxyLatLng,
  destination: RouteProxyLatLng,
  intermediates: RouteProxyLatLng[] = [],
  includeSteps = false
): string {
  const fmt = (p: RouteProxyLatLng) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
  return `${fmt(origin)}|${fmt(destination)}|${intermediates.map(fmt).join(";")}|${includeSteps ? "steps" : "basic"}`;
}

export function resetRouteProxyGuardsForTests(): void {
  routeResponseCache.clear();
  latchedFailedRouteKeys.clear();
}

export async function computeRouteViaProxy(params: {
  origin: RouteProxyLatLng;
  destination: RouteProxyLatLng;
  intermediates?: RouteProxyLatLng[];
  includeSteps?: boolean;
}): Promise<RouteProxyResponse> {
  const intermediates = Array.isArray(params.intermediates) ? params.intermediates : [];
  const includeSteps = params.includeSteps === true;
  const key = buildRouteRequestKey(params.origin, params.destination, intermediates, includeSteps);
  const now = Date.now();

  // Routes API guardrail: never auto-retry latched 429/403/400 failures for identical payloads
  if (latchedFailedRouteKeys.has(key)) {
    return {
      status: "LATCHED_ERROR",
      route: null,
      errorMessage: "Route calculation paused after an upstream error. Adjust the route to retry.",
    };
  }

  const cached = routeResponseCache.get(key);
  if (cached && now < cached.expiresAt) {
    return cached.response;
  }

  const token = await auth.currentUser?.getIdToken().catch(() => null);
  const res = await fetch(getApiUrl("/api/maps/routes"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      origin: params.origin,
      destination: params.destination,
      intermediates,
      includeSteps,
    }),
  });

  const data = await res.json().catch(() => null);

  if (
    res.status === 429 ||
    data?.status === "OVER_QUERY_LIMIT" ||
    data?.error?.status === "RESOURCE_EXHAUSTED"
  ) {
    latchedFailedRouteKeys.add(key);
    notifyGmpQuotaExceeded();
    return {
      status: "OVER_QUERY_LIMIT",
      httpStatus: 429,
      route: null,
      errorMessage: data?.error?.message || "Google Maps Platform quota reached.",
    };
  }

  if (res.status === 400 || res.status === 403) {
    latchedFailedRouteKeys.add(key);
    return {
      status: String(data?.status || "REQUEST_DENIED"),
      httpStatus: res.status,
      route: null,
      errorMessage: String(data?.error?.message || `Route request failed (${res.status})`),
    };
  }

  if (!res.ok) {
    return {
      status: String(data?.status || "ERROR"),
      httpStatus: res.status,
      route: null,
      errorMessage: String(data?.error?.message || data?.error || `Route request failed (${res.status})`),
    };
  }

  const normalized: RouteProxyResponse = {
    status: String(data?.status || (data?.route ? "OK" : "ZERO_RESULTS")),
    httpStatus: res.status,
    route: data?.route ?? null,
    errorMessage: data?.errorMessage,
  };

  if (normalized.status === "OK" && normalized.route) {
    if (routeResponseCache.size > 100) {
      routeResponseCache.clear();
    }
    routeResponseCache.set(key, { expiresAt: now + ROUTE_CACHE_TTL_MS, response: normalized });
  }

  return normalized;
}

export interface PlaceSuggestionProxyItem {
  label: string;
  placeId: string;
  distanceMeters?: number;
  lat?: number;
  lng?: number;
  placePrediction?: any;
  source?: "autocomplete" | "searchText";
}

export interface PlaceSuggestProxyResponse {
  status: string;
  suggestions: PlaceSuggestionProxyItem[];
  errorMessage?: string;
}

export function computeHaversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = Math.PI / 180;
  const R = 6371000;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (lng2 - lng1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function formatMilesBadge(distanceMeters?: number): string {
  if (typeof distanceMeters !== "number" || !Number.isFinite(distanceMeters) || distanceMeters < 0) {
    return "";
  }
  return `${(distanceMeters / 1609.34).toFixed(1)} mi`;
}

function stripTrailingUkSuffix(addr: string): string {
  const cleaned = addr.replace(/,\s*(?:UK|United Kingdom)$/i, "").trim();
  return cleaned.length >= 4 ? cleaned : addr.trim();
}

function extractPlaceLatLng(location: any): RouteProxyLatLng | null {
  if (!location) return null;
  const lat = typeof location.lat === "function" ? location.lat() : Number(location.lat ?? location.latitude);
  const lng = typeof location.lng === "function" ? location.lng() : Number(location.lng ?? location.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

async function raceWithTimeoutAndAbort<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error("TIMEOUT")), timeoutMs);
        if (signal) {
          onAbort = () => reject(new DOMException("Aborted", "AbortError"));
          signal.addEventListener("abort", onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export async function suggestPlacesViaProxy(params: {
  input: string;
  origin?: RouteProxyLatLng | null;
  radiusMeters?: number;
  signal?: AbortSignal;
}): Promise<PlaceSuggestProxyResponse> {
  const trimmed = params.input.trim();
  if (trimmed.length < 2) {
    return { status: "OK", suggestions: [] };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 5000);

  const onExternalAbort = () => controller.abort();
  if (params.signal) {
    if (params.signal.aborted) {
      clearTimeout(timeoutId);
      return { status: "ABORTED", suggestions: [] };
    }
    params.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const token = await auth.currentUser?.getIdToken().catch(() => null);
    const res = await fetch(getApiUrl("/api/maps/places-suggest"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        input: trimmed,
        origin: params.origin ?? undefined,
        radiusMeters: params.radiusMeters ?? 15000,
      }),
      signal: controller.signal,
    });

    const data = await res.json().catch(() => null);

    if (
      res.status === 429 ||
      data?.status === "OVER_QUERY_LIMIT" ||
      data?.error?.status === "RESOURCE_EXHAUSTED"
    ) {
      notifyGmpQuotaExceeded();
      return {
        status: "OVER_QUERY_LIMIT",
        suggestions: [],
        errorMessage: data?.error?.message || "Google Maps Platform quota reached.",
      };
    }

    if (!res.ok) {
      return {
        status: String(data?.status || "ERROR"),
        suggestions: [],
        errorMessage: String(data?.error?.message || data?.error || `Places search failed (${res.status})`),
      };
    }

    return {
      status: String(data?.status || "OK"),
      suggestions: Array.isArray(data?.suggestions) ? data.suggestions : [],
      errorMessage: data?.errorMessage,
    };
  } catch (err: any) {
    if (params.signal?.aborted) {
      return { status: "ABORTED", suggestions: [] };
    }
    return {
      status: timedOut ? "TIMEOUT" : "ERROR",
      suggestions: [],
      errorMessage: timedOut ? "Place search timed out." : String(err?.message || "Place search failed."),
    };
  } finally {
    clearTimeout(timeoutId);
    if (params.signal) {
      params.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export function buildLatLngBoundsLiteralFromCircle(
  origin: RouteProxyLatLng,
  radiusMeters: number
): { north: number; south: number; east: number; west: number } {
  const latDelta = radiusMeters / 111_320;
  const cosLat = Math.max(0.01, Math.cos((origin.lat * Math.PI) / 180));
  const lngDelta = radiusMeters / (111_320 * cosLat);
  return {
    north: Math.min(90, origin.lat + latDelta),
    south: Math.max(-90, origin.lat - latDelta),
    east: Math.min(180, origin.lng + lngDelta),
    west: Math.max(-180, origin.lng - lngDelta),
  };
}

let cachedAutocompleteSessionToken: { token: any; createdAt: number } | null = null;
const SESSION_TOKEN_TTL_MS = 120_000;

export function resetPlacesSessionToken(): void {
  cachedAutocompleteSessionToken = null;
}

function getOrCreateSessionToken(AutocompleteSessionTokenCtor: any): any {
  if (typeof AutocompleteSessionTokenCtor !== "function") return undefined;
  const now = Date.now();
  if (cachedAutocompleteSessionToken && now - cachedAutocompleteSessionToken.createdAt < SESSION_TOKEN_TTL_MS) {
    return cachedAutocompleteSessionToken.token;
  }
  try {
    const token = new AutocompleteSessionTokenCtor();
    cachedAutocompleteSessionToken = { token, createdAt: now };
    return token;
  } catch {
    return undefined;
  }
}

const UK_POSTCODE_EXACT_RE = /^[A-Z]{1,2}[0-9][A-Z0-9]?\s?[0-9][A-Z]{2}$/i;

async function fallbackLookupUkPostcodeSuggestion(
  input: string,
  origin: RouteProxyLatLng | null
): Promise<PlaceSuggestionProxyItem | null> {
  if (!UK_POSTCODE_EXACT_RE.test(input)) return null;
  try {
    const pcRes = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(input)}`);
    if (!pcRes.ok) return null;
    const data = await pcRes.json().catch(() => null);
    const r = data?.result;
    if (!r || typeof r.latitude !== "number" || typeof r.longitude !== "number") return null;
    const areaParts = [r.parish, r.admin_ward, r.admin_district, r.region]
      .filter((p): p is string => typeof p === "string" && p.trim().length > 0 && !p.toLowerCase().includes("kirklees"));
    const uniqueAreas = Array.from(new Set(areaParts)).slice(0, 2);
    const label = [r.postcode, ...uniqueAreas].filter(Boolean).join(", ");
    const distanceMeters = origin
      ? computeHaversineMeters(origin.lat, origin.lng, r.latitude, r.longitude)
      : undefined;
    return {
      label,
      placeId: `postcode:${String(r.postcode).replace(/\s+/g, "")}`,
      distanceMeters,
      lat: r.latitude,
      lng: r.longitude,
      source: "searchText",
    };
  } catch {
    return null;
  }
}

/**
 * Browser-first Google Maps Places API (New) address & local POI search.
 * 1) Runs AutocompleteSuggestion.fetchAutocompleteSuggestions directly in the browser using LatLngBoundsLiteral
 *    locationBias (compatible with quarterly, weekly, and beta channels) + AutocompleteSessionToken.
 * 2) When an origin is available and fewer than 3 autocomplete suggestions are within 12 miles, enriches with
 *    distance-ranked Place.searchByText so generic queries ("Train station", "Hospital") surface nearest local places first.
 * 3) Falls back to POST /api/maps/places-suggest when the browser Maps JS SDK is unavailable or returns empty,
 *    and resolves exact UK postcodes via postcodes.io if Places API quota/access is temporarily unavailable.
 */
export async function searchPlacesNearestFirst(params: {
  input: string;
  origin?: RouteProxyLatLng | null;
  radiusMeters?: number;
  signal?: AbortSignal;
}): Promise<PlaceSuggestProxyResponse> {
  const trimmed = params.input.trim();
  if (trimmed.length < 2) {
    return { status: "OK", suggestions: [] };
  }
  if (params.signal?.aborted) {
    return { status: "ABORTED", suggestions: [] };
  }

  const origin =
    params.origin &&
    Number.isFinite(params.origin.lat) &&
    Number.isFinite(params.origin.lng)
      ? { lat: params.origin.lat, lng: params.origin.lng }
      : null;
  const clampedRadius = Math.min(Math.max(Number(params.radiusMeters) || 15000, 1000), 50000);
  const boundsBias = origin ? buildLatLngBoundsLiteralFromCircle(origin, clampedRadius) : null;

  let lastSdkErrorStatus = "";
  let lastSdkErrorMessage = "";

  const gMaps = typeof window !== "undefined" ? (window as any).google?.maps : null;
  if (gMaps && typeof gMaps.importLibrary === "function") {
    try {
      const placesLib: any = await raceWithTimeoutAndAbort(
        gMaps.importLibrary("places"),
        4000,
        params.signal
      );
      if (params.signal?.aborted) {
        return { status: "ABORTED", suggestions: [] };
      }

      const AutocompleteSuggestion = placesLib?.AutocompleteSuggestion;
      const AutocompleteSessionToken = placesLib?.AutocompleteSessionToken;
      const Place = placesLib?.Place;
      const SearchByTextRankPreference = placesLib?.SearchByTextRankPreference;

      const mergedById = new Map<string, PlaceSuggestionProxyItem>();

      if (AutocompleteSuggestion && typeof AutocompleteSuggestion.fetchAutocompleteSuggestions === "function") {
        let acRes: any = null;
        const sessionToken = getOrCreateSessionToken(AutocompleteSessionToken);
        const primaryRequest: any = {
          input: trimmed,
          includedRegionCodes: ["gb"],
          language: "en-GB",
          region: "gb",
          ...(sessionToken ? { sessionToken } : {}),
          ...(origin && boundsBias
            ? {
                origin: { lat: origin.lat, lng: origin.lng },
                locationBias: boundsBias,
              }
            : {}),
        };

        try {
          acRes = await raceWithTimeoutAndAbort(
            AutocompleteSuggestion.fetchAutocompleteSuggestions(primaryRequest),
            4500,
            params.signal
          );
        } catch (primaryErr: any) {
          if (params.signal?.aborted || primaryErr?.name === "AbortError") {
            return { status: "ABORTED", suggestions: [] };
          }
          if (isGmpQuotaError(primaryErr)) {
            notifyGmpQuotaExceeded();
            const pcItem = await fallbackLookupUkPostcodeSuggestion(trimmed, origin);
            if (pcItem) {
              return { status: "OK", suggestions: [pcItem] };
            }
            return {
              status: "OVER_QUERY_LIMIT",
              suggestions: [],
              errorMessage: "Google Maps Platform quota reached.",
            };
          }
          lastSdkErrorMessage = String(primaryErr?.message || primaryErr || "");
          if (/REQUEST_DENIED|PERMISSION_DENIED|LegacyApiNotActivated|ApiNotActivated/i.test(lastSdkErrorMessage)) {
            lastSdkErrorStatus = "REQUEST_DENIED";
          }
          // Defensive retry with minimal GB-only request in case optional bias/origin parameters were rejected
          try {
            acRes = await raceWithTimeoutAndAbort(
              AutocompleteSuggestion.fetchAutocompleteSuggestions({
                input: trimmed,
                includedRegionCodes: ["gb"],
              }),
              4500,
              params.signal
            );
          } catch (retryErr: any) {
            if (params.signal?.aborted || retryErr?.name === "AbortError") {
              return { status: "ABORTED", suggestions: [] };
            }
            if (isGmpQuotaError(retryErr)) {
              notifyGmpQuotaExceeded();
              const pcItem = await fallbackLookupUkPostcodeSuggestion(trimmed, origin);
              if (pcItem) {
                return { status: "OK", suggestions: [pcItem] };
              }
              return {
                status: "OVER_QUERY_LIMIT",
                suggestions: [],
                errorMessage: "Google Maps Platform quota reached.",
              };
            }
            lastSdkErrorMessage = String(retryErr?.message || retryErr || lastSdkErrorMessage);
            if (/REQUEST_DENIED|PERMISSION_DENIED|LegacyApiNotActivated|ApiNotActivated/i.test(lastSdkErrorMessage)) {
              lastSdkErrorStatus = "REQUEST_DENIED";
            }
            console.warn("Places AutocompleteSuggestion retry failed:", retryErr);
          }
        }

        const predictions = Array.isArray(acRes?.suggestions) ? acRes.suggestions : [];
        for (const item of predictions) {
          const pred = item?.placePrediction;
          const rawText = String(pred?.text?.text ?? pred?.text?.toString?.() ?? "").trim();
          const placeId = typeof pred?.placeId === "string" ? pred.placeId : "";
          if (!rawText || !placeId) continue;
          const dist =
            typeof pred?.distanceMeters === "number" && Number.isFinite(pred.distanceMeters)
              ? Math.round(pred.distanceMeters)
              : undefined;
          mergedById.set(placeId, {
            label: stripTrailingUkSuffix(rawText),
            placeId,
            distanceMeters: dist,
            placePrediction: pred,
            source: "autocomplete",
          });
        }
      }

      // Enrich generic / semantic queries (e.g. "Train station", "Hospital") with distance-ranked local POIs
      const LOCAL_RADIUS_METERS = 19312; // ~12 miles
      const nearbyAcCount = Array.from(mergedById.values()).filter(
        (s) => typeof s.distanceMeters === "number" && s.distanceMeters <= LOCAL_RADIUS_METERS
      ).length;

      if (
        origin &&
        boundsBias &&
        trimmed.length >= 3 &&
        nearbyAcCount < 3 &&
        !params.signal?.aborted &&
        Place &&
        typeof Place.searchByText === "function"
      ) {
        try {
          const stRes: any = await raceWithTimeoutAndAbort(
            Place.searchByText({
              textQuery: trimmed,
              fields: ["displayName", "formattedAddress", "location"],
              region: "gb",
              language: "en-GB",
              rankPreference: SearchByTextRankPreference?.DISTANCE ?? "DISTANCE",
              maxResultCount: 6,
              locationBias: boundsBias,
            }),
            3500,
            params.signal
          );

          const stPlaces = Array.isArray(stRes?.places) ? stRes.places : [];
          for (const p of stPlaces) {
            const placeId = typeof p?.id === "string" ? p.id : "";
            const displayName =
              typeof p?.displayName === "string"
                ? p.displayName.trim()
                : typeof p?.displayName?.text === "string"
                  ? p.displayName.text.trim()
                  : "";
            const rawAddr =
              typeof p?.formattedAddress === "string" ? stripTrailingUkSuffix(p.formattedAddress) : "";
            if (!placeId || (!displayName && !rawAddr)) continue;

            let label = rawAddr;
            if (displayName && rawAddr) {
              label = rawAddr.toLowerCase().includes(displayName.toLowerCase())
                ? rawAddr
                : `${displayName}, ${rawAddr}`;
            } else if (displayName) {
              label = displayName;
            }

            const coords = extractPlaceLatLng(p?.location);
            const distanceMeters = coords
              ? computeHaversineMeters(origin.lat, origin.lng, coords.lat, coords.lng)
              : undefined;

            const existing = mergedById.get(placeId);
            mergedById.set(placeId, {
              label,
              placeId,
              distanceMeters: distanceMeters ?? existing?.distanceMeters,
              lat: coords?.lat ?? existing?.lat,
              lng: coords?.lng ?? existing?.lng,
              placePrediction: existing?.placePrediction,
              source: "searchText",
            });
          }
        } catch (stErr: any) {
          if (params.signal?.aborted || stErr?.name === "AbortError") {
            return { status: "ABORTED", suggestions: [] };
          }
          if (isGmpQuotaError(stErr)) {
            notifyGmpQuotaExceeded();
          }
          // Non-fatal: keep autocomplete predictions even if searchByText is unavailable or fails
        }
      }

      if (params.signal?.aborted) {
        return { status: "ABORTED", suggestions: [] };
      }

      const seenLabels = new Set<string>();
      const browserSuggestions = Array.from(mergedById.values())
        .sort((a, b) => {
          const distA = typeof a.distanceMeters === "number" ? a.distanceMeters : Number.POSITIVE_INFINITY;
          const distB = typeof b.distanceMeters === "number" ? b.distanceMeters : Number.POSITIVE_INFINITY;
          return distA - distB;
        })
        .filter((s) => {
          const norm = s.label.trim().toLowerCase();
          if (seenLabels.has(norm)) return false;
          seenLabels.add(norm);
          return true;
        })
        .slice(0, 8);

      if (browserSuggestions.length > 0) {
        return { status: "OK", suggestions: browserSuggestions };
      }
    } catch (sdkErr: any) {
      if (params.signal?.aborted || sdkErr?.name === "AbortError") {
        return { status: "ABORTED", suggestions: [] };
      }
      if (isGmpQuotaError(sdkErr)) {
        notifyGmpQuotaExceeded();
        const pcItem = await fallbackLookupUkPostcodeSuggestion(trimmed, origin);
        if (pcItem) {
          return { status: "OK", suggestions: [pcItem] };
        }
        return {
          status: "OVER_QUERY_LIMIT",
          suggestions: [],
          errorMessage: "Google Maps Platform quota reached.",
        };
      }
      lastSdkErrorMessage = String(sdkErr?.message || sdkErr || "");
      console.warn("Browser Places API (New) lookup failed, trying server proxy fallback:", sdkErr);
    }
  }

  // Secondary fallback: server-side Places API (New) proxy
  const proxyRes = await suggestPlacesViaProxy({
    input: trimmed,
    origin,
    radiusMeters: clampedRadius,
    signal: params.signal,
  });
  if (proxyRes.status === "OK" && proxyRes.suggestions.length > 0) {
    return proxyRes;
  }

  // Last-resort UK postcode resolution if Google Places is quota-limited or unavailable
  if (proxyRes.status !== "ABORTED") {
    const pcItem = await fallbackLookupUkPostcodeSuggestion(trimmed, origin);
    if (pcItem) {
      return { status: "OK", suggestions: [pcItem] };
    }
  }

  if (lastSdkErrorStatus && proxyRes.status === "ERROR") {
    return {
      status: lastSdkErrorStatus,
      suggestions: [],
      errorMessage: lastSdkErrorMessage || proxyRes.errorMessage,
    };
  }

  return proxyRes;
}
