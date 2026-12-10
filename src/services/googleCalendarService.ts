// Google Calendar Integration Service for AnyTrader & AnyRoller
// Handles Google OAuth 2.0 GIS token acquisition, event syncing, and calendar event creation.

export interface CalendarEventParams {
  summary: string;
  description?: string;
  location?: string;
  startTime: string; // ISO string e.g. "2026-08-01T10:00:00.000Z" or "YYYY-MM-DDTHH:mm:ss"
  endTime?: string;   // ISO string; if omitted defaults to 1 hour after start
  attendees?: string[]; // email addresses
  remindersMinutesBefore?: number[]; // e.g. [15, 60]
}

// In-memory token store for security (H-02: Never persist OAuth bearer tokens in localStorage)
// AT-CJ-CALENDAR-01: Scoped strictly to active Firebase session UID
let inMemoryAccessToken: string | null = null;
let inMemoryTokenExpiry: number | null = null;
let inMemoryTokenOwnerUid: string | null = null;
let activeSessionUid: string | null = null;

/**
 * Binds Google Calendar token cache to the current authenticated Firebase UID.
 * Clears and best-effort revokes any prior user's bearer token immediately on UID change or logout.
 */
export function bindGoogleCalendarSessionUid(uid: string | null): void {
  const normalizedUid = uid || null;
  if (normalizedUid !== activeSessionUid) {
    if (inMemoryAccessToken && (!normalizedUid || inMemoryTokenOwnerUid !== normalizedUid)) {
      disconnectGoogleCalendar();
    }
    activeSessionUid = normalizedUid;
  }
}

export function getBoundGoogleCalendarSessionUid(): string | null {
  return activeSessionUid;
}

/**
 * Dynamically loads the Google Identity Services (GIS) client script if not already present.
 */
export function ensureGsiLoaded(): Promise<boolean> {
  return new Promise((resolve) => {
    if ((window as any).google?.accounts?.oauth2) {
      resolve(true);
      return;
    }

    const existingScript = document.getElementById("google-gis-script");
    if (existingScript) {
      existingScript.addEventListener("load", () => resolve(true));
      existingScript.addEventListener("error", () => resolve(false));
      return;
    }

    const script = document.createElement("script");
    script.id = "google-gis-script";
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

/**
 * Retrieves a non-expired stored Google Calendar access token from memory for the active UID.
 */
export function getStoredAccessToken(expectedUid: string | null = activeSessionUid): string | null {
  if (!inMemoryAccessToken || !inMemoryTokenExpiry) return null;

  const normalizedExpected = expectedUid ?? activeSessionUid ?? null;
  if (inMemoryTokenOwnerUid !== null && normalizedExpected !== inMemoryTokenOwnerUid) {
    // Owner UID mismatch — fail closed and purge stale token immediately
    inMemoryAccessToken = null;
    inMemoryTokenExpiry = null;
    inMemoryTokenOwnerUid = null;
    return null;
  }

  const now = Date.now();
  if (now >= inMemoryTokenExpiry) {
    inMemoryAccessToken = null;
    inMemoryTokenExpiry = null;
    inMemoryTokenOwnerUid = null;
    return null;
  }

  return inMemoryAccessToken;
}

/**
 * Saves access token in memory with expiration timestamp and owner UID binding.
 */
export function setStoredAccessToken(
  token: string,
  expiresInSeconds: number = 3600,
  ownerUid: string | null = activeSessionUid
) {
  const expiryTime = Date.now() + (expiresInSeconds - 60) * 1000; // 1 min buffer
  inMemoryAccessToken = token;
  inMemoryTokenExpiry = expiryTime;
  inMemoryTokenOwnerUid = ownerUid ?? activeSessionUid ?? null;
}

/**
 * Clears and best-effort revokes in-memory Google Calendar access credentials.
 */
export function disconnectGoogleCalendar(): void {
  const tokenToRevoke = inMemoryAccessToken;
  inMemoryAccessToken = null;
  inMemoryTokenExpiry = null;
  inMemoryTokenOwnerUid = null;

  if (tokenToRevoke && typeof window !== "undefined") {
    try {
      const revoke = (window as any).google?.accounts?.oauth2?.revoke;
      if (typeof revoke === "function") {
        revoke(tokenToRevoke, () => {});
      }
    } catch {
      // Non-fatal if GIS script is not loaded in this context
    }
  }
}

/**
 * Checks if a valid, non-expired Google Calendar access token is stored for the active UID.
 */
export function isGoogleCalendarConnected(): boolean {
  return getStoredAccessToken() !== null;
}

/**
 * Triggers Google OAuth GIS popup to request access to calendar.events scope.
 */
export async function requestCalendarAccessToken(): Promise<string> {
  const loaded = await ensureGsiLoaded();
  if (!loaded) {
    throw new Error("Unable to load Google Authentication client script.");
  }

  return new Promise((resolve, reject) => {
    try {
      const googleObj = (window as any).google;
      if (!googleObj?.accounts?.oauth2) {
        reject(new Error("Google Identity Services unavailable."));
        return;
      }

      const client = googleObj.accounts.oauth2.initTokenClient({
        client_id: "437256678397-applet-client.apps.googleusercontent.com", // standard AI Studio client
        scope: "https://www.googleapis.com/auth/calendar.events",
        callback: (response: any) => {
          if (response.error) {
            reject(new Error(response.error_description || response.error));
            return;
          }
          if (response.access_token) {
            const expiresIn = response.expires_in ? parseInt(response.expires_in, 10) : 3600;
            setStoredAccessToken(response.access_token, expiresIn);
            resolve(response.access_token);
          } else {
            reject(new Error("No access token returned from Google."));
          }
        },
      });

      client.requestAccessToken({ prompt: "consent" });
    } catch (err: any) {
      reject(err);
    }
  });
}

/**
 * Creates an event in the user's primary Google Calendar.
 */
export async function createCalendarEvent(
  params: CalendarEventParams,
  overrideToken?: string
): Promise<{ success: boolean; eventId?: string; htmlLink?: string; error?: string }> {
  try {
    let token = overrideToken || getStoredAccessToken();

    // If no active token, prompt user via GIS
    if (!token) {
      token = await requestCalendarAccessToken();
    }

    if (!token) {
      return { success: false, error: "Google Calendar authorization required." };
    }

    // Default start/end calculation
    const startIso = new Date(params.startTime).toISOString();
    const endDateObj = params.endTime ? new Date(params.endTime) : new Date(new Date(params.startTime).getTime() + 60 * 60 * 1000);
    const endIso = endDateObj.toISOString();

    const remindersList = (params.remindersMinutesBefore || [30, 120]).map((mins) => ({
      method: "popup",
      minutes: mins,
    }));

    const eventPayload: any = {
      summary: params.summary,
      description: params.description || "Scheduled via AnyTrader Platform",
      location: params.location || "",
      start: {
        dateTime: startIso,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London",
      },
      end: {
        dateTime: endIso,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London",
      },
      reminders: {
        useDefault: false,
        overrides: remindersList,
      },
    };

    if (params.attendees && params.attendees.length > 0) {
      eventPayload.attendees = params.attendees.map((email) => ({ email }));
    }

    const response = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(eventPayload),
    });

    if (response.status === 401) {
      // Token expired during call, clear token and retry once
      disconnectGoogleCalendar();
      const freshToken = await requestCalendarAccessToken();
      return createCalendarEvent(params, freshToken);
    }

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      return {
        success: false,
        error: errData.error?.message || `Google Calendar API returned HTTP ${response.status}`,
      };
    }

    const data = await response.json();
    return {
      success: true,
      eventId: data.id,
      htmlLink: data.htmlLink,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to connect to Google Calendar API.",
    };
  }
}

/**
 * Builds a direct Google Calendar Web Event Template URL.
 */
export function generateGoogleCalendarUrl(params: {
  title: string;
  description?: string;
  location?: string;
  startDate?: string;
  endDate?: string;
}): string {
  const summary = encodeURIComponent(params.title);
  const details = encodeURIComponent(params.description || "");
  const location = encodeURIComponent(params.location || "");

  let startIso = params.startDate ? new Date(params.startDate) : new Date();
  if (isNaN(startIso.getTime())) {
    startIso = new Date();
  }
  let endIso = params.endDate ? new Date(params.endDate) : new Date(startIso.getTime() + 60 * 60 * 1000);
  if (isNaN(endIso.getTime())) {
    endIso = new Date(startIso.getTime() + 60 * 60 * 1000);
  }

  const formatDate = (d: Date) => d.toISOString().replace(/-|:|\.\d\d\d/g, "");
  const dates = `${formatDate(startIso)}/${formatDate(endIso)}`;

  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${summary}&details=${details}&location=${location}&dates=${dates}`;
}

/**
 * Strictly validates that a URL targets Google Calendar over HTTPS.
 */
export function sanitizeGoogleCalendarUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host === "calendar.google.com") {
      return parsed.toString();
    }
    if (host === "www.google.com" && parsed.pathname.toLowerCase().startsWith("/calendar")) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Safely opens a validated Google Calendar URL in a new tab.
 * Returns false if the URL is invalid or if the popup was blocked (never hijacks an iframe with window.location.href).
 */
export function openGoogleCalendarUrl(url: string): boolean {
  const safeUrl = sanitizeGoogleCalendarUrl(url);
  if (!safeUrl || typeof window === "undefined") return false;
  try {
    const win = window.open(safeUrl, "_blank", "noopener,noreferrer");
    if (win && !win.closed && typeof win.closed !== "undefined") {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Attempts to open a Google Calendar URL in a new tab; when popups are blocked (e.g. inside an iFrame
 * or mobile WebView), copies the calendar link to the clipboard so callers can show a clear fallback message.
 */
export async function openOrCopyGoogleCalendarUrl(
  url: string
): Promise<{ opened: boolean; copied: boolean; safeUrl: string | null }> {
  const safeUrl = sanitizeGoogleCalendarUrl(url);
  if (!safeUrl) {
    return { opened: false, copied: false, safeUrl: null };
  }
  if (openGoogleCalendarUrl(safeUrl)) {
    return { opened: true, copied: false, safeUrl };
  }
  let copied = false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(safeUrl);
      copied = true;
    } else if (typeof document !== "undefined") {
      const textarea = document.createElement("textarea");
      textarea.value = safeUrl;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      copied = document.execCommand("copy");
      document.body.removeChild(textarea);
    }
  } catch {
    copied = false;
  }
  return { opened: false, copied, safeUrl };
}

/**
 * Quick helper to sync a scheduled trade job into Google Calendar.
 */
export async function syncJobToGoogleCalendar(job: {
  title: string;
  category?: string;
  address?: string;
  postcode?: string;
  startDate?: string;
  description?: string;
  clientEmail?: string;
}): Promise<{ success: boolean; url: string; method: "api" | "web"; error?: string }> {
  const startDateStr = job.startDate ? new Date(job.startDate).toISOString() : new Date().toISOString();
  const summary = `[AnyTrader Task] ${job.title}`;
  const location = [job.address, job.postcode].filter(Boolean).join(", ") || "Home";
  const description = `Job Category: ${job.category || "General Maintenance"}\nDetails: ${job.description || "N/A"}\n\nManaged via AnyTrader Ecosystem`;

  const webUrl = generateGoogleCalendarUrl({
    title: summary,
    description,
    location,
    startDate: startDateStr,
  });

  const storedToken = getStoredAccessToken();
  if (storedToken) {
    const apiResult = await createCalendarEvent({
      summary,
      description,
      location,
      startTime: startDateStr,
      attendees: job.clientEmail ? [job.clientEmail] : undefined,
      remindersMinutesBefore: [30, 120, 1440],
    }, storedToken);

    if (apiResult.success) {
      return { success: true, url: apiResult.htmlLink || webUrl, method: "api" };
    }
  }

  return { success: true, url: webUrl, method: "web" };
}

/**
 * Quick helper to sync an AnyRoller pre-booked ride into Google Calendar.
 */
export async function syncRideToGoogleCalendar(ride: {
  pickup: string;
  destination: string;
  pickupTime: string;
  driverName?: string;
  fareEstimate?: number | string;
}): Promise<{ success: boolean; url: string; method: "api" | "web"; error?: string }> {
  const startDateStr = new Date(ride.pickupTime).toISOString();
  const summary = `[AnyRoller Ride] Taxi to ${ride.destination}`;
  const description = `Pickup Location: ${ride.pickup}\nDestination: ${ride.destination}\nDriver: ${ride.driverName || "Assigned Driver"}\nEstimated Fare: £${ride.fareEstimate || "0.00"}\n\nBooked via AnyRoller Taxi Ecosystem`;

  const webUrl = generateGoogleCalendarUrl({
    title: summary,
    description,
    location: ride.pickup,
    startDate: startDateStr,
  });

  const storedToken = getStoredAccessToken();
  if (storedToken) {
    const apiResult = await createCalendarEvent({
      summary,
      description,
      location: ride.pickup,
      startTime: startDateStr,
      remindersMinutesBefore: [15, 60],
    }, storedToken);

    if (apiResult.success) {
      return { success: true, url: apiResult.htmlLink || webUrl, method: "api" };
    }
  }

  return { success: true, url: webUrl, method: "web" };
}

/**
 * Quick helper to sync a site inspection or consultancy meeting into Google Calendar.
 */
export async function syncSiteInspectionToGoogleCalendar(inspection: {
  projectName: string;
  clientName?: string;
  address?: string;
  scheduledTime: string;
  notes?: string;
}): Promise<{ success: boolean; url: string; method: "api" | "web"; error?: string }> {
  const startDateStr = new Date(inspection.scheduledTime).toISOString();
  const summary = `[Site Inspection] ${inspection.projectName}`;
  const description = `Client: ${inspection.clientName || "Property Owner"}\nInspection Notes: ${inspection.notes || "Site visit & quote assessment"}\n\nScheduled via AnyTrader Agency Portal`;

  const webUrl = generateGoogleCalendarUrl({
    title: summary,
    description,
    location: inspection.address || "",
    startDate: startDateStr,
  });

  const storedToken = getStoredAccessToken();
  if (storedToken) {
    const apiResult = await createCalendarEvent({
      summary,
      description,
      location: inspection.address || "",
      startTime: startDateStr,
      remindersMinutesBefore: [30, 120],
    }, storedToken);

    if (apiResult.success) {
      return { success: true, url: apiResult.htmlLink || webUrl, method: "api" };
    }
  }

  return { success: true, url: webUrl, method: "web" };
}

/**
 * Fetches upcoming calendar events from Google Calendar to prevent double bookings.
 */
export async function fetchUpcomingEvents(): Promise<any[]> {
  const token = getStoredAccessToken();
  if (!token) return [];

  try {
    const timeMin = new Date().toISOString();
    const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(timeMin)}&singleEvents=true&orderBy=startTime&maxResults=20`;
    
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });

    if (!res.ok) return [];
    const data = await res.json();
    return data.items || [];
  } catch (err) {
    console.error("Failed to fetch Google Calendar events:", err);
    return [];
  }
}
