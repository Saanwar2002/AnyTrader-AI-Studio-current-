import { format, startOfDay, addDays } from "date-fns";

export type DayAvailabilityStatus = "available" | "off" | "busy" | "booked";
export type OverrideStatus = "available" | "busy" | "booked";

export interface WeeklyDaySchedule {
  active: boolean;
  start: string;
  end: string;
}

export type WeeklyAvailabilityMap = {
  monday: WeeklyDaySchedule;
  tuesday: WeeklyDaySchedule;
  wednesday: WeeklyDaySchedule;
  thursday: WeeklyDaySchedule;
  friday: WeeklyDaySchedule;
  saturday: WeeklyDaySchedule;
  sunday: WeeklyDaySchedule;
};

export const WEEKDAY_KEYS: Array<keyof WeeklyAvailabilityMap> = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

const JS_DAY_INDEX_TO_KEY: Array<keyof WeeklyAvailabilityMap> = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

export const DEFAULT_WEEKLY_AVAILABILITY: WeeklyAvailabilityMap = {
  monday: { active: true, start: "08:00", end: "17:00" },
  tuesday: { active: true, start: "08:00", end: "17:00" },
  wednesday: { active: true, start: "08:00", end: "17:00" },
  thursday: { active: true, start: "08:00", end: "17:00" },
  friday: { active: true, start: "08:00", end: "17:00" },
  saturday: { active: false, start: "09:00", end: "13:00" },
  sunday: { active: false, start: "09:00", end: "13:00" },
};

/**
 * Safely parses a date value from YYYY-MM-DD, ISO string, JS Date, number, or Firestore Timestamp.
 * For bare YYYY-MM-DD strings, constructs a local-midnight Date so timezone offsets never shift the day.
 */
export function parseCalendarDateSafe(raw: any): Date | null {
  if (!raw) return null;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw;
  }
  if (typeof raw === "object") {
    if (typeof raw.toDate === "function") {
      try {
        const d = raw.toDate();
        return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
      } catch {
        return null;
      }
    }
    const secs = typeof raw.seconds === "number" ? raw.seconds : typeof raw._seconds === "number" ? raw._seconds : null;
    if (secs !== null) {
      const d = new Date(secs * 1000);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
  }
  if (typeof raw === "number") {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnlyMatch) {
      const y = Number(dateOnlyMatch[1]);
      const m = Number(dateOnlyMatch[2]);
      const day = Number(dateOnlyMatch[3]);
      const d = new Date(y, m - 1, day);
      if (d.getFullYear() === y && d.getMonth() === m - 1 && d.getDate() === day) {
        return d;
      }
      return null;
    }
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/**
 * Converts a Date or raw date value to a canonical local `YYYY-MM-DD` string, or null if invalid.
 */
export function toLocalDateKey(raw: any): string | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnlyMatch) {
      const parsed = parseCalendarDateSafe(trimmed);
      return parsed ? trimmed : null;
    }
  }
  const parsed = parseCalendarDateSafe(raw);
  if (!parsed) return null;
  return format(parsed, "yyyy-MM-dd");
}

/**
 * Formats a date safely using date-fns format string; returns fallback instead of throwing RangeError.
 */
export function formatCalendarDateSafe(raw: any, pattern: string = "MMM d, yyyy", fallback: string = "Date TBC"): string {
  const parsed = parseCalendarDateSafe(raw);
  if (!parsed) return fallback;
  try {
    return format(parsed, pattern);
  } catch {
    return fallback;
  }
}

export function normalizeWeeklyAvailability(raw: any): WeeklyAvailabilityMap {
  const base: WeeklyAvailabilityMap = {
    monday: { ...DEFAULT_WEEKLY_AVAILABILITY.monday },
    tuesday: { ...DEFAULT_WEEKLY_AVAILABILITY.tuesday },
    wednesday: { ...DEFAULT_WEEKLY_AVAILABILITY.wednesday },
    thursday: { ...DEFAULT_WEEKLY_AVAILABILITY.thursday },
    friday: { ...DEFAULT_WEEKLY_AVAILABILITY.friday },
    saturday: { ...DEFAULT_WEEKLY_AVAILABILITY.saturday },
    sunday: { ...DEFAULT_WEEKLY_AVAILABILITY.sunday },
  };
  if (!raw || typeof raw !== "object") return base;

  for (const key of WEEKDAY_KEYS) {
    const entry = raw[key];
    if (typeof entry === "boolean") {
      base[key] = { ...base[key], active: entry };
    } else if (entry && typeof entry === "object") {
      const isActive =
        typeof entry.active === "boolean"
          ? entry.active
          : typeof entry.available === "boolean"
          ? entry.available
          : typeof entry.enabled === "boolean"
          ? entry.enabled
          : base[key].active;
      base[key] = {
        active: isActive,
        start: typeof entry.start === "string" && /^\d{2}:\d{2}$/.test(entry.start) ? entry.start : base[key].start,
        end: typeof entry.end === "string" && /^\d{2}:\d{2}$/.test(entry.end) ? entry.end : base[key].end,
      };
    }
  }
  return base;
}

export function isWeeklyDayActive(day: Date, availability?: Partial<WeeklyAvailabilityMap> | null): boolean {
  if (!availability || typeof availability !== "object") return true;
  const key = JS_DAY_INDEX_TO_KEY[day.getDay()];
  const entry = (availability as Record<string, any>)[key];
  if (entry === false) return false;
  if (entry && typeof entry === "object") {
    if (entry.active === false || entry.available === false || entry.enabled === false || entry.isAvailable === false) {
      return false;
    }
  }
  return true;
}

function timeToMinutes(hhmm: string): number | null {
  const match = String(hhmm || "").match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function validateWeeklyAvailabilityHours(
  availability: WeeklyAvailabilityMap
): { valid: boolean; invalidDays: string[]; message?: string } {
  const invalidDays: string[] = [];
  for (const key of WEEKDAY_KEYS) {
    const day = availability[key];
    if (!day?.active) continue;
    const startMins = timeToMinutes(day.start);
    const endMins = timeToMinutes(day.end);
    if (startMins === null || endMins === null || endMins <= startMins) {
      invalidDays.push(key.charAt(0).toUpperCase() + key.slice(1));
    }
  }
  if (invalidDays.length > 0) {
    return {
      valid: false,
      invalidDays,
      message: `End time must be after start time for: ${invalidDays.join(", ")}.`,
    };
  }
  return { valid: true, invalidDays: [] };
}

/**
 * Extracts the scheduled YYYY-MM-DD key from a trade job without ever defaulting undated jobs to today.
 */
export function extractJobScheduledDateKey(job: Record<string, any> | null | undefined): string | null {
  if (!job) return null;
  const raw = job.scheduledDate || job.confirmedDate || job.preferredDate || job.jobDate || job.date || null;
  return toLocalDateKey(raw);
}

/**
 * Returns a truthful time window label for a trade job (never a hardcoded fake time).
 */
export function extractJobDisplayTimeRange(job: Record<string, any> | null | undefined): string {
  if (!job) return "Time TBC";
  if (typeof job.scheduledTime === "string" && job.scheduledTime.trim()) return job.scheduledTime.trim();
  if (typeof job.startTime === "string" && job.startTime.trim()) {
    return typeof job.endTime === "string" && job.endTime.trim()
      ? `${job.startTime.trim()} - ${job.endTime.trim()}`
      : job.startTime.trim();
  }
  if (typeof job.preferredTime === "string" && job.preferredTime.trim()) return job.preferredTime.trim();
  if (typeof job.timeSlot === "string" && job.timeSlot.trim()) return job.timeSlot.trim();
  return "Flexible / Time TBC";
}

export function mergeCalendarTradeJobs<T extends Record<string, any> & { id: string }>(lists: T[][]): T[] {
  const byId = new Map<string, T>();
  for (const list of lists) {
    for (const item of list || []) {
      if (!item?.id) continue;
      if (item.clientDeleted === true) continue;
      const status = String(item.status || "").toLowerCase();
      if (["cancelled", "canceled", "deleted", "draft"].includes(status)) continue;
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values()).sort((a, b) => {
    const keyA = extractJobScheduledDateKey(a) || "9999-12-31";
    const keyB = extractJobScheduledDateKey(b) || "9999-12-31";
    return keyA.localeCompare(keyB);
  });
}

export function resolveCalendarDayStatus(
  day: Date,
  params: {
    dateOverrides?: Record<string, OverrideStatus | string> | null;
    availability?: Partial<WeeklyAvailabilityMap> | null;
    jobs?: Array<Record<string, any>>;
    appointments?: Array<Record<string, any>>;
  }
): { status: DayAvailabilityStatus; bookedBySystem: boolean } {
  const dateKey = toLocalDateKey(day);
  if (!dateKey) return { status: "available", bookedBySystem: false };

  const hasBookedJob = (params.jobs || []).some((j) => {
    const s = String(j.status || "").toLowerCase();
    if (!["accepted", "in_progress"].includes(s)) return false;
    return extractJobScheduledDateKey(j) === dateKey;
  });

  const hasConfirmedApt = (params.appointments || []).some((a) => {
    if (String(a.status || "").toLowerCase() !== "confirmed") return false;
    return toLocalDateKey(a.date) === dateKey;
  });

  if (hasBookedJob || hasConfirmedApt) {
    return { status: "booked", bookedBySystem: true };
  }

  const rawOverride = params.dateOverrides?.[dateKey];
  if (rawOverride === "busy" || rawOverride === "booked" || rawOverride === "available") {
    return { status: rawOverride, bookedBySystem: false };
  }

  if (!isWeeklyDayActive(day, params.availability)) {
    return { status: "off", bookedBySystem: false };
  }

  return { status: "available", bookedBySystem: false };
}

/**
 * Computes the next dateOverrides map when a trader marks selected dates as available/busy/booked.
 * Crucially, marking a standard OFF-day (e.g. Sunday) as 'available' stores `'available'` explicitly
 * so it overrides the weekly off-day; marking a normal working day as 'available' clears any override.
 */
export function buildNextDateOverrides(
  currentOverrides: Record<string, OverrideStatus>,
  selectedDates: Date[],
  targetStatus: OverrideStatus,
  availability?: Partial<WeeklyAvailabilityMap> | null
): Record<string, OverrideStatus> {
  const next: Record<string, OverrideStatus> = { ...(currentOverrides || {}) };
  for (const d of selectedDates) {
    const key = toLocalDateKey(d);
    if (!key) continue;
    if (targetStatus === "available") {
      if (!isWeeklyDayActive(d, availability)) {
        next[key] = "available";
      } else {
        delete next[key];
      }
    } else {
      next[key] = targetStatus;
    }
  }
  return next;
}

export function filterAppointmentsForDateRange<T extends Record<string, any>>(
  appointments: T[],
  rangeStart: Date,
  rangeEnd: Date
): T[] {
  const startKey = toLocalDateKey(rangeStart);
  const endKey = toLocalDateKey(rangeEnd);
  if (!startKey || !endKey) return [];
  return (appointments || []).filter((apt) => {
    const key = toLocalDateKey(apt.date);
    if (!key) return false;
    return key >= startKey && key <= endKey;
  });
}

export function sortAppointmentsForTrader<T extends Record<string, any>>(appointments: T[]): T[] {
  return [...(appointments || [])].sort((a, b) => {
    const aPending = String(a.status || "").toLowerCase() === "pending";
    const bPending = String(b.status || "").toLowerCase() === "pending";
    if (aPending && !bPending) return -1;
    if (!aPending && bPending) return 1;
    const keyA = toLocalDateKey(a.date) || "0000-00-00";
    const keyB = toLocalDateKey(b.date) || "0000-00-00";
    if (keyA !== keyB) return keyB.localeCompare(keyA);
    return String(a.startTime || "00:00").localeCompare(String(b.startTime || "00:00"));
  });
}

export function isAppointmentsAddonActive(profile: Record<string, any> | null | undefined): boolean {
  if (!profile) return false;
  const subStatus = String(profile.appointmentsSubscriptionStatus || "").toLowerCase();
  if (["canceled", "cancelled", "unpaid", "incomplete_expired"].includes(subStatus)) {
    return false;
  }
  return Boolean(profile.hasAppointmentsAddon || profile.appointmentSettings?.enabled);
}

export interface RealScheduleInsights {
  openDayCountNext7: number;
  nextOpenDateKey: string | null;
  scheduledCountOnSelectedDay: number;
  unscheduledActiveJobsCount: number;
  pendingAppointmentsCount: number;
  openEmergencyLeadsCount: number;
  openStandardLeadsCount: number;
  topOpenLeads: Array<{
    id: string;
    title: string;
    category: string;
    postcodeArea: string;
    urgency: string;
    estimateMax?: number;
  }>;
}

export function computeRealScheduleInsights(params: {
  selectedDate: Date;
  availability?: Partial<WeeklyAvailabilityMap> | null;
  dateOverrides?: Record<string, OverrideStatus | string> | null;
  jobs: Array<Record<string, any>>;
  appointments: Array<Record<string, any>>;
  openPublicJobs: Array<Record<string, any>>;
  today?: Date;
}): RealScheduleInsights {
  const todayStart = startOfDay(params.today || new Date());
  const selectedKey = toLocalDateKey(params.selectedDate);

  let openDayCountNext7 = 0;
  let nextOpenDateKey: string | null = null;
  for (let i = 0; i < 7; i++) {
    const day = addDays(todayStart, i);
    const { status } = resolveCalendarDayStatus(day, {
      dateOverrides: params.dateOverrides,
      availability: params.availability,
      jobs: params.jobs,
      appointments: params.appointments,
    });
    if (status === "available") {
      openDayCountNext7++;
      if (!nextOpenDateKey) {
        nextOpenDateKey = toLocalDateKey(day);
      }
    }
  }

  const jobsOnSelectedDay = (params.jobs || []).filter((j) => extractJobScheduledDateKey(j) === selectedKey);
  const confirmedAptsOnSelectedDay = (params.appointments || []).filter(
    (a) => String(a.status || "").toLowerCase() === "confirmed" && toLocalDateKey(a.date) === selectedKey
  );
  const unscheduledActiveJobsCount = (params.jobs || []).filter(
    (j) =>
      ["accepted", "in_progress"].includes(String(j.status || "").toLowerCase()) &&
      !extractJobScheduledDateKey(j)
  ).length;
  const pendingAppointmentsCount = (params.appointments || []).filter(
    (a) => String(a.status || "").toLowerCase() === "pending"
  ).length;

  const activeLeads = (params.openPublicJobs || []).filter((j) => {
    const st = String(j.status || "").toLowerCase();
    return ["open", "posted", "quoting", "quoted"].includes(st) && Number(j.quoteCount || 0) < 5;
  });
  const emergencyLeads = activeLeads.filter(
    (j) => String(j.urgency || "").toLowerCase() === "emergency" || j.isEmergency === true
  );

  const topOpenLeads = activeLeads.slice(0, 3).map((j) => ({
    id: String(j.id || ""),
    title: String(j.title || j.category || "Local Trade Job"),
    category: String(j.category || "General Trade"),
    postcodeArea: String(j.postcodeArea || j.city || j.area || "Local Area"),
    urgency: String(j.urgency || "standard"),
    estimateMax: typeof j.estimateMax === "number" && j.estimateMax > 0 ? j.estimateMax : undefined,
  }));

  return {
    openDayCountNext7,
    nextOpenDateKey,
    scheduledCountOnSelectedDay: jobsOnSelectedDay.length + confirmedAptsOnSelectedDay.length,
    unscheduledActiveJobsCount,
    pendingAppointmentsCount,
    openEmergencyLeadsCount: emergencyLeads.length,
    openStandardLeadsCount: Math.max(0, activeLeads.length - emergencyLeads.length),
    topOpenLeads,
  };
}

/**
 * Escapes untrusted text for RFC 5545 iCalendar fields so newlines/commas/semicolons cannot inject properties.
 */
function escapeIcsText(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .slice(0, 500);
}

function formatIcsUtcStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function formatIcsLocalDateTime(dateKey: string, timeHHMM: string): string {
  const cleanDate = dateKey.replace(/-/g, "");
  const cleanTime = (timeHHMM || "09:00").replace(":", "").padEnd(4, "0").slice(0, 4);
  return `${cleanDate}T${cleanTime}00`;
}

function addMinutesToTimeHHMM(timeHHMM: string, minsToAdd: number): string {
  const start = timeToMinutes(timeHHMM) ?? 540;
  const clamped = Math.min(23 * 60 + 59, start + Math.max(15, minsToAdd));
  const h = Math.floor(clamped / 60).toString().padStart(2, "0");
  const m = (clamped % 60).toString().padStart(2, "0");
  return `${h}:${m}`;
}

export interface IcsExportItem {
  id: string;
  title: string;
  dateKey: string;
  startTime?: string;
  durationMinutes?: number;
  location?: string;
  description?: string;
}

/**
 * Generates an RFC 5545 .ics calendar file compatible with Apple Calendar & Microsoft Outlook.
 */
export function buildIcsCalendarExport(items: IcsExportItem[], calendarName: string = "AnyTrader Schedule"): string {
  const nowStamp = formatIcsUtcStamp(new Date());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//AnyTrader//Smart Schedule//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
  ];

  for (const item of items) {
    if (!item.dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(item.dateKey)) continue;
    const safeUid = `${String(item.id || "evt").replace(/[^a-zA-Z0-9_-]/g, "")}@anytrader.co.uk`;
    const startTime = item.startTime && /^\d{2}:\d{2}$/.test(item.startTime) ? item.startTime : "09:00";
    const endTime = addMinutesToTimeHHMM(startTime, item.durationMinutes || 60);

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${safeUid}`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART:${formatIcsLocalDateTime(item.dateKey, startTime)}`);
    lines.push(`DTEND:${formatIcsLocalDateTime(item.dateKey, endTime)}`);
    lines.push(`SUMMARY:${escapeIcsText(item.title || "AnyTrader Booking")}`);
    if (item.location) {
      lines.push(`LOCATION:${escapeIcsText(item.location)}`);
    }
    if (item.description) {
      lines.push(`DESCRIPTION:${escapeIcsText(item.description)}`);
    }
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
