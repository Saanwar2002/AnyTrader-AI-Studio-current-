/**
 * Canonical AnyTrader Notification Preferences, Quiet Hours & Safe Route Helpers
 *
 * Pure TypeScript module (safe for both browser client and Node.js server imports).
 * Unifies:
 * 1. `notificationSettings` (`quietHoursEnabled`, `quietHoursStart`, `quietHoursEnd`, `pushEnabled`, `emailEnabled`)
 *    with legacy top-level `pushNotifications` / `emailNotifications` fields on `users/{uid}`.
 * 2. Strict HH:MM quiet-hours validation, degenerate-window detection, and active-window evaluation.
 * 3. Server-side push & WhatsApp suppression rules (preserving AnyRoller ride events and emergency bypass).
 * 4. Open-redirect / XSS-safe notification target route sanitization.
 * 5. Client-side UK mobile phone validation mirroring server E.164 normalization.
 * 6. Trader match timing & radius normalization.
 */

export interface UserNotificationSettings {
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  pushEnabled: boolean;
  emailEnabled: boolean;
}

export const DEFAULT_USER_NOTIFICATION_SETTINGS: UserNotificationSettings = {
  quietHoursEnabled: false,
  quietHoursStart: "22:00",
  quietHoursEnd: "07:00",
  pushEnabled: true,
  emailEnabled: true,
};

export type CanonicalMatchSchedule =
  | "every_5_hours"
  | "morning_8am"
  | "afternoon_2pm"
  | "silent_in_app_only";

export const ALLOWED_MATCH_SCHEDULES: readonly CanonicalMatchSchedule[] = [
  "every_5_hours",
  "morning_8am",
  "afternoon_2pm",
  "silent_in_app_only",
] as const;

export const ALLOWED_MATCH_RADII: readonly number[] = [5, 10, 15, 25, 50] as const;

const HH_MM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Validates strict 24-hour `HH:MM` format (`00:00` to `23:59`).
 */
export function isValidQuietHourTime(value: unknown): value is string {
  return typeof value === "string" && HH_MM_REGEX.test(value.trim());
}

/**
 * Parses `HH:MM` into total minutes since midnight, or `null` if invalid.
 */
export function parseQuietHourToMinutes(value: unknown): number | null {
  if (!isValidQuietHourTime(value)) return null;
  const [hoursStr, minsStr] = value.trim().split(":");
  return Number(hoursStr) * 60 + Number(minsStr);
}

/**
 * Detects whether a raw argument is a React SyntheticEvent / DOM Event accidentally
 * passed as a `settings` parameter (e.g. `onClick={handleSaveNotifications}`).
 */
export function isDomOrSyntheticEvent(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.preventDefault === "function" ||
    typeof v.stopPropagation === "function" ||
    "nativeEvent" in v ||
    typeof v.isDefaultPrevented === "function"
  );
}

/**
 * Normalizes `notificationSettings` safely while reconciling legacy top-level
 * `pushNotifications` / `emailNotifications` fields on the user document.
 */
export function normalizeUserNotificationSettings(
  raw: unknown,
  topLevelFallback?: { pushNotifications?: unknown; emailNotifications?: unknown } | null
): UserNotificationSettings {
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw) && !isDomOrSyntheticEvent(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const fallbackPush =
    typeof topLevelFallback?.pushNotifications === "boolean"
      ? topLevelFallback.pushNotifications
      : DEFAULT_USER_NOTIFICATION_SETTINGS.pushEnabled;

  const fallbackEmail =
    typeof topLevelFallback?.emailNotifications === "boolean"
      ? topLevelFallback.emailNotifications
      : DEFAULT_USER_NOTIFICATION_SETTINGS.emailEnabled;

  const quietHoursStart = isValidQuietHourTime(src.quietHoursStart)
    ? src.quietHoursStart.trim()
    : DEFAULT_USER_NOTIFICATION_SETTINGS.quietHoursStart;

  const quietHoursEnd = isValidQuietHourTime(src.quietHoursEnd)
    ? src.quietHoursEnd.trim()
    : DEFAULT_USER_NOTIFICATION_SETTINGS.quietHoursEnd;

  return {
    quietHoursEnabled: src.quietHoursEnabled === true,
    quietHoursStart,
    quietHoursEnd,
    pushEnabled: typeof src.pushEnabled === "boolean" ? src.pushEnabled : fallbackPush,
    emailEnabled: typeof src.emailEnabled === "boolean" ? src.emailEnabled : fallbackEmail,
  };
}

/**
 * Returns true when Quiet Hours start and end are identical (ambiguous / zero-length window).
 */
export function isQuietHoursWindowDegenerate(start: string, end: string): boolean {
  const startMins = parseQuietHourToMinutes(start);
  const endMins = parseQuietHourToMinutes(end);
  if (startMins === null || endMins === null) return true;
  return startMins === endMins;
}

/**
 * Evaluates whether Quiet Hours are currently active using a half-open `[start, end)` window.
 * Supports both overnight wrap (e.g. `22:00` -> `07:00`) and daytime windows (e.g. `13:00` -> `15:00`).
 * Accepts either a `UserNotificationSettings` object or a user profile containing `notificationSettings`.
 */
export function isQuietHoursActiveNow(
  settingsOrUser: unknown,
  nowDate: Date = new Date()
): boolean {
  if (!settingsOrUser || typeof settingsOrUser !== "object") return false;
  const candidate = settingsOrUser as Record<string, unknown>;
  const settingsObj =
    candidate.notificationSettings && typeof candidate.notificationSettings === "object"
      ? (candidate.notificationSettings as Record<string, unknown>)
      : candidate;

  if (settingsObj.quietHoursEnabled !== true) return false;

  const startMins = parseQuietHourToMinutes(settingsObj.quietHoursStart);
  const endMins = parseQuietHourToMinutes(settingsObj.quietHoursEnd);
  if (startMins === null || endMins === null || startMins === endMins) {
    return false;
  }

  const currentMins = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (startMins > endMins) {
    // Overnight window (e.g. 22:00 -> 07:00): active from 22:00 through 06:59
    return currentMins >= startMins || currentMins < endMins;
  }
  // Same-day window (e.g. 13:00 -> 15:00): active from 13:00 through 14:59
  return currentMins >= startMins && currentMins < endMins;
}

/**
 * Determines whether a server-dispatched push or WhatsApp alert should be suppressed
 * based on the recipient's notification preferences and Quiet Hours.
 *
 * Invariants:
 * - AnyRoller ride notifications (`contextType === "anyroller_ride"`, non-empty `rideId`, or ride event types)
 *   are NEVER suppressed here to preserve AnyRoller behavior untouched.
 * - Emergency / instant-match urgent alerts bypass Quiet Hours when the user has enabled
 *   emergency availability or `matchNotificationSettings.bypassEmergency`.
 */
export function shouldSuppressAlertForPreferences(
  userData: Record<string, any> | null | undefined,
  options: {
    channel: "push" | "whatsapp";
    eventType?: string;
    urgent?: boolean;
    contextType?: string;
    rideId?: string;
    nowDate?: Date;
  }
): { suppressed: boolean; reason?: "push_disabled" | "quiet_hours" } {
  if (!userData || typeof userData !== "object") {
    return { suppressed: false };
  }

  const eventLower = String(options.eventType || "").toLowerCase();
  const isAnyRollerRideEvent =
    options.contextType === "anyroller_ride" ||
    Boolean(options.rideId && String(options.rideId).trim().length > 0) ||
    eventLower.includes("ride") ||
    eventLower.includes("driver_arrived");

  if (isAnyRollerRideEvent) {
    return { suppressed: false };
  }

  // 1. Explicit Push channel opt-out check (reconciles both schema representations)
  if (options.channel === "push") {
    const pushDisabled =
      userData.pushNotifications === false ||
      userData.notificationSettings?.pushEnabled === false;
    if (pushDisabled) {
      return { suppressed: true, reason: "push_disabled" };
    }
  }

  // 2. Quiet Hours suppression (with emergency bypass opt-in)
  if (isQuietHoursActiveNow(userData, options.nowDate)) {
    const isEmergencyAlert =
      options.urgent === true ||
      eventLower.includes("emergency") ||
      eventLower.includes("instant_match");

    const allowsEmergencyBypass =
      userData.isAvailableForEmergency === true ||
      userData.isAvailableForInstantMatch === true ||
      userData.matchNotificationSettings?.bypassEmergency === true;

    if (isEmergencyAlert && allowsEmergencyBypass) {
      return { suppressed: false };
    }
    return { suppressed: true, reason: "quiet_hours" };
  }

  return { suppressed: false };
}

/**
 * Sanitizes a notification navigation target into a guaranteed safe internal app path.
 * Blocks open redirects (`https://evil.com`, `//evil.com`), script/data URIs (`javascript:`, `data:`),
 * backslash tricks (`/\evil.com`), and control characters.
 * Also rewrites legacy AnyTrader routes (`/jobs/:id` -> `/job/:id`, `/hiring` -> `/my-jobs`, etc.).
 */
export function sanitizeNotificationTargetRoute(
  rawPath: unknown,
  fallback = "/notifications"
): string {
  if (typeof rawPath !== "string") return fallback;
  const trimmed = rawPath.trim();
  if (!trimmed) return fallback;

  // Reject control characters (CR, LF, NUL, tabs)
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return fallback;
  }

  // Reject protocol-relative, backslash, or scheme-bearing URLs
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("\\")
  ) {
    return fallback;
  }

  // Extra guard against embedded scheme payloads after decoding
  const lower = trimmed.toLowerCase();
  if (
    lower.includes("javascript:") ||
    lower.includes("vbscript:") ||
    lower.includes("data:")
  ) {
    return fallback;
  }

  const capped = trimmed.slice(0, 240);

  // Normalize legacy internal paths
  if (/^\/jobs\/([^/?#]+)/i.test(capped)) {
    return capped.replace(/^\/jobs\//i, "/job/");
  }
  if (/^\/messages\?chatId=([^&#]+)/i.test(capped)) {
    const match = capped.match(/chatId=([^&#]+)/i);
    if (match?.[1]) {
      return `/chat/${encodeURIComponent(decodeURIComponent(match[1]))}`;
    }
  }
  if (capped === "/hiring") return "/my-jobs";
  if (capped === "/financials") return "/billing";

  return capped;
}

/**
 * Client-side UK & E.164 mobile phone validation mirroring server `normalizeUkPhoneToE164`.
 */
export function validateWhatsAppMobileInput(raw: string): {
  valid: boolean;
  normalized?: string;
  error?: string;
} {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return {
      valid: false,
      error: "Please enter a UK mobile number (e.g. 07700 900123 or +447700900123).",
    };
  }

  let cleaned = trimmed.replace(/[\s\-().]/g, "");
  if (cleaned.startsWith("00")) {
    cleaned = `+${cleaned.slice(2)}`;
  } else if (cleaned.startsWith("07") && cleaned.length === 11) {
    cleaned = `+44${cleaned.slice(1)}`;
  } else if (cleaned.startsWith("447") && cleaned.length === 12) {
    cleaned = `+${cleaned}`;
  } else if (!cleaned.startsWith("+") && /^[1-9]\d{9,14}$/.test(cleaned)) {
    cleaned = `+${cleaned}`;
  }

  if (!/^\+[1-9]\d{9,14}$/.test(cleaned)) {
    return {
      valid: false,
      error: "Enter a valid UK mobile number (e.g. 07700 900123 or +447700900123).",
    };
  }

  return { valid: true, normalized: cleaned };
}

/**
 * Normalizes trader `matchNotificationSettings` before saving so invalid schedules/radii
 * cannot be persisted and dedup metadata (`lastNotifiedAt`, `notifiedEmergencyJobIds`) is preserved.
 */
export function normalizeMatchNotificationSettings(
  input: {
    schedule?: unknown;
    radiusMiles?: unknown;
    bypassEmergency?: unknown;
    soundEnabled?: unknown;
  },
  existing?: Record<string, any> | null,
  nowMs: number = Date.now()
): {
  schedule: CanonicalMatchSchedule;
  radiusMiles: number;
  bypassEmergency: boolean;
  soundEnabled: boolean;
  lastCheckedAt: number;
  lastNotifiedAt?: number;
  notifiedEmergencyJobIds?: string[];
} {
  const schedule: CanonicalMatchSchedule =
    typeof input.schedule === "string" &&
    (ALLOWED_MATCH_SCHEDULES as readonly string[]).includes(input.schedule)
      ? (input.schedule as CanonicalMatchSchedule)
      : "every_5_hours";

  const parsedRadius = Number(input.radiusMiles);
  const radiusMiles = Number.isFinite(parsedRadius)
    ? Math.min(100, Math.max(5, Math.round(parsedRadius)))
    : 25;

  const bypassEmergency = input.bypassEmergency !== false;
  const soundEnabled = schedule === "silent_in_app_only" ? false : input.soundEnabled !== false;

  const result: {
    schedule: CanonicalMatchSchedule;
    radiusMiles: number;
    bypassEmergency: boolean;
    soundEnabled: boolean;
    lastCheckedAt: number;
    lastNotifiedAt?: number;
    notifiedEmergencyJobIds?: string[];
  } = {
    schedule,
    radiusMiles,
    bypassEmergency,
    soundEnabled,
    lastCheckedAt: nowMs,
  };

  if (typeof existing?.lastNotifiedAt === "number" && Number.isFinite(existing.lastNotifiedAt)) {
    result.lastNotifiedAt = existing.lastNotifiedAt;
  }
  if (Array.isArray(existing?.notifiedEmergencyJobIds)) {
    result.notifiedEmergencyJobIds = existing.notifiedEmergencyJobIds
      .filter((id: unknown): id is string => typeof id === "string" && id.trim().length > 0)
      .slice(-40);
  }

  return result;
}
