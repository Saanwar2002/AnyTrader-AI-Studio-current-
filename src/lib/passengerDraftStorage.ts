/**
 * Canonical passenger booking draft storage & URL parameter precedence helpers.
 * Ensures URL parameters (?pickup, ?dropoff, ?edit, ?comments, optional lat/lng)
 * strictly override stale localStorage drafts and drafts are reliably cleared on
 * ride creation, edit save, cancellation, completion, and reset.
 */

export const PASSENGER_TEMP_KEYS = {
  pickup: "passenger_temp_pickup",
  dropoff: "passenger_temp_dropoff",
  comments: "passenger_temp_comments",
  pickupCoords: "passenger_temp_pickup_coords",
  dropoffCoords: "passenger_temp_dropoff_coords",
  stops: "passenger_temp_stops",
} as const;

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface PassengerDraftStop {
  address: string;
  coords: LatLngPoint | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem?(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted webviews
  }
  return null;
}

export function clearPassengerBookingDraft(storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(PASSENGER_TEMP_KEYS.pickup);
    storage.removeItem(PASSENGER_TEMP_KEYS.dropoff);
    storage.removeItem(PASSENGER_TEMP_KEYS.comments);
    storage.removeItem(PASSENGER_TEMP_KEYS.pickupCoords);
    storage.removeItem(PASSENGER_TEMP_KEYS.dropoffCoords);
    storage.removeItem(PASSENGER_TEMP_KEYS.stops);
  } catch {
    // Non-fatal storage cleanup failure
  }
}

export function parseLatLngParam(
  latRaw: string | null | undefined,
  lngRaw: string | null | undefined
): LatLngPoint | null {
  if (latRaw == null || lngRaw == null || latRaw === "" || lngRaw === "") return null;
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001) return null;
  return { lat, lng };
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface ResolvedInitialBookingDraft {
  pickup: string;
  dropoff: string;
  comments: string;
  pickupCoords: LatLngPoint | null;
  dropoffCoords: LatLngPoint | null;
  stops: PassengerDraftStop[];
  hasUrlRouteOverride: boolean;
}

/**
 * Resolves initial PassengerBooking inputs.
 * When `?edit=`, `?pickup=`, or `?dropoff=` is present in the URL, URL parameters
 * strictly take precedence and stale localStorage coordinates/stops are never reused.
 */
export function resolveInitialBookingDraft(
  searchParams: URLSearchParams,
  storage: StorageLike | null = getDefaultStorage()
): ResolvedInitialBookingDraft {
  const urlEdit = searchParams.get("edit");
  const urlPickup = searchParams.get("pickup");
  const urlDropoff = searchParams.get("dropoff");
  const urlComments = searchParams.get("comments");
  const urlPickupCoords = parseLatLngParam(
    searchParams.get("pickupLat"),
    searchParams.get("pickupLng")
  );
  const urlDropoffCoords = parseLatLngParam(
    searchParams.get("dropoffLat"),
    searchParams.get("dropoffLng")
  );

  // Editing an existing ride: start clean until Firestore snapshot hydrates exact ride data
  if (urlEdit) {
    return {
      pickup: "",
      dropoff: "",
      comments: "",
      pickupCoords: null,
      dropoffCoords: null,
      stops: [],
      hasUrlRouteOverride: true,
    };
  }

  const hasUrlPickup = Boolean(urlPickup && urlPickup.trim());
  const hasUrlDropoff = Boolean(urlDropoff && urlDropoff.trim());
  const hasUrlRouteOverride = hasUrlPickup || hasUrlDropoff;

  if (hasUrlRouteOverride) {
    return {
      pickup: hasUrlPickup ? urlPickup!.trim() : "",
      dropoff: hasUrlDropoff ? urlDropoff!.trim() : "",
      comments: urlComments ? urlComments.trim() : "",
      pickupCoords: hasUrlPickup ? urlPickupCoords : null,
      dropoffCoords: hasUrlDropoff ? urlDropoffCoords : null,
      stops: [],
      hasUrlRouteOverride: true,
    };
  }

  const cachedPickup = storage?.getItem(PASSENGER_TEMP_KEYS.pickup) || "";
  const cachedDropoff = storage?.getItem(PASSENGER_TEMP_KEYS.dropoff) || "";
  const cachedComments = urlComments || storage?.getItem(PASSENGER_TEMP_KEYS.comments) || "";
  const cachedPickupCoords = safeParseJson<LatLngPoint | null>(
    storage?.getItem(PASSENGER_TEMP_KEYS.pickupCoords) || null,
    null
  );
  const cachedDropoffCoords = safeParseJson<LatLngPoint | null>(
    storage?.getItem(PASSENGER_TEMP_KEYS.dropoffCoords) || null,
    null
  );
  const cachedStops = safeParseJson<PassengerDraftStop[]>(
    storage?.getItem(PASSENGER_TEMP_KEYS.stops) || null,
    []
  );

  return {
    pickup: cachedPickup,
    dropoff: cachedDropoff,
    comments: cachedComments,
    pickupCoords: cachedPickupCoords,
    dropoffCoords: cachedDropoffCoords,
    stops: Array.isArray(cachedStops) ? cachedStops : [],
    hasUrlRouteOverride: false,
  };
}

/**
 * Checks whether a user profile has blocked the other ride participant
 * via AnyRoller's blockedDrivers or blockedPassengers arrays.
 */
export function isUserBlockedInRideProfile(
  userProfile: Record<string, any> | null | undefined,
  otherUserId: string | null | undefined
): boolean {
  if (!userProfile || !otherUserId) return false;
  const target = String(otherUserId).trim();
  if (!target) return false;
  const blockedDrivers = Array.isArray(userProfile.blockedDrivers) ? userProfile.blockedDrivers : [];
  const blockedPassengers = Array.isArray(userProfile.blockedPassengers)
    ? userProfile.blockedPassengers
    : [];
  return blockedDrivers.includes(target) || blockedPassengers.includes(target);
}
