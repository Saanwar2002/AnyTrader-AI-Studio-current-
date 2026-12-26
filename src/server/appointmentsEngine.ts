import admin from "firebase-admin";
import crypto from "crypto";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from "./httpErrors";
import { isTradeProviderAccount } from "../lib/accountRoles";
import { isProfileAcceptingNewWork } from "../lib/marketplaceContracts";
import { isTraderCalendarAvailableForDate } from "../lib/unifiedJobMatching";
import { isAppointmentsAddonActive } from "../lib/availabilityCalendarHelpers";

export interface AppointmentServiceItem {
  id: string;
  name: string;
  price: number;
  durationMinutes: number;
}

export interface DaySlotEntry {
  appointmentId: string;
  startTime: string;
  durationMinutes: number;
  status: "pending" | "confirmed";
}

export const DEFAULT_APPOINTMENT_TIMEZONE = "Europe/London";

const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isValidCalendarDate(dateStr: string): boolean {
  if (!VALID_DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function validateTimeZoneOrDefault(rawTz?: unknown): string {
  if (typeof rawTz === "string" && rawTz.trim()) {
    const candidate = rawTz.trim();
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: candidate }).format(new Date(0));
      return candidate;
    } catch {
      throw new BadRequestError(`Invalid IANA time zone '${candidate}'.`);
    }
  }
  return DEFAULT_APPOINTMENT_TIMEZONE;
}

function getTodayDateStrInTimeZone(nowMs: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(nowMs));
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== "literal") map[p.type] = p.value;
    }
    if (map.year && map.month && map.day) {
      return `${map.year}-${map.month}-${map.day}`;
    }
  } catch {
    // Fallback to UTC
  }
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function parseTimeToMinutes(timeStr: string): number | null {
  if (typeof timeStr !== "string" || !VALID_TIME_RE.test(timeStr.trim())) return null;
  const [hours, minutes] = timeStr.trim().split(":").map(Number);
  return hours * 60 + minutes;
}

function makeDaySlotDocId(traderId: string, date: string): string {
  return `${traderId}__${date}`;
}

function normalizeDaySlots(raw: unknown): DaySlotEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: DaySlotEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const appointmentId = String((item as any).appointmentId || (item as any).id || "").trim();
    const startTime = String((item as any).startTime || "").trim();
    const status = String((item as any).status || "").toLowerCase();
    if (!appointmentId || !VALID_TIME_RE.test(startTime)) continue;
    if (status !== "pending" && status !== "confirmed") continue;
    const durationMinutes = Math.min(480, Math.max(15, Math.round(Number((item as any).durationMinutes || 60))));
    out.push({ appointmentId, startTime, durationMinutes, status });
  }
  return out;
}

export function hasOverlappingAppointmentSlot(
  existingAppointments: Array<Record<string, any>>,
  params: {
    date: string;
    startTime: string;
    durationMinutes: number;
    excludeAppointmentId?: string;
    statuses?: string[];
  }
): { conflict: boolean; conflictingAppointment?: Record<string, any> } {
  const newStart = parseTimeToMinutes(params.startTime);
  if (newStart === null) return { conflict: false };
  const newDuration = Math.min(480, Math.max(15, Math.round(Number(params.durationMinutes || 60))));
  const newEnd = newStart + newDuration;
  const allowedStatuses = new Set(
    (params.statuses || ["pending", "confirmed"]).map((s) => s.toLowerCase())
  );

  for (const existing of existingAppointments) {
    if (!existing) continue;
    const existingId = String(existing.appointmentId || existing.id || "");
    if (params.excludeAppointmentId && existingId === params.excludeAppointmentId) {
      continue;
    }
    const existingStatus = String(existing.status || "").toLowerCase();
    if (!allowedStatuses.has(existingStatus)) continue;
    if (existing.date !== undefined && String(existing.date || "").trim() !== params.date) continue;

    const existingStart = parseTimeToMinutes(String(existing.startTime || ""));
    if (existingStart === null) continue;
    const existingDuration = Math.min(480, Math.max(15, Math.round(Number(existing.durationMinutes || 60))));
    const existingEnd = existingStart + existingDuration;

    if (newStart < existingEnd && existingStart < newEnd) {
      return { conflict: true, conflictingAppointment: existing };
    }
  }
  return { conflict: false };
}

/**
 * AT-04: Fail-closed legacy day-slot hydration.
 * Queries existing `appointments` for `(traderId, date)` whenever `appointment_day_slots/{traderId}__{date}`
 * does not exist yet. Any query error throws HTTP 503 `ServiceUnavailableError` instead of silently
 * allowing potentially double-booked slots.
 */
async function hydrateLegacyDaySlotsStrict(
  db: any,
  traderId: string,
  date: string
): Promise<DaySlotEntry[]> {
  try {
    const col = db.collection("appointments");
    if (!col || typeof col.where !== "function") {
      throw new Error("Appointments collection does not support availability queries.");
    }
    const snap = await col
      .where("traderId", "==", traderId)
      .where("date", "==", date)
      .get();

    const slots: DaySlotEntry[] = [];
    for (const d of snap?.docs || []) {
      const row = typeof d.data === "function" ? d.data() : d.data || {};
      const status = String(row.status || "").toLowerCase();
      if (status !== "pending" && status !== "confirmed") continue;
      const startTime = String(row.startTime || "").trim();
      if (!VALID_TIME_RE.test(startTime)) continue;
      slots.push({
        appointmentId: String(d.id || row.id || ""),
        startTime,
        durationMinutes: Math.min(480, Math.max(15, Math.round(Number(row.durationMinutes || 60)))),
        status,
      });
    }
    return slots;
  } catch (err: any) {
    if (err instanceof ServiceUnavailableError) throw err;
    throw new ServiceUnavailableError(
      "Appointment availability could not be verified due to a temporary database issue. Please try again shortly."
    );
  }
}

/**
 * Server-authoritative appointment request creation (Phase B9 + Audit AT-03, AT-04).
 * Enforces:
 * - Subscription entitlement, trader availability, non-self-booking, authoritative service pricing/duration
 * - Overnight (> 24:00) slot rejection and IANA timezone validation (AT-03)
 * - Transactional per-trader/per-day slot reservation in `appointment_day_slots/{traderId}__{date}` (AT-03)
 * - Strict fail-closed HTTP 503 (`ServiceUnavailableError`) when availability hydration fails (AT-04)
 */
export async function createAppointmentCommand(params: {
  db: admin.firestore.Firestore;
  authUid: string;
  payload: Record<string, any>;
  nowMs?: number;
}) {
  const { db, authUid, payload } = params;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const traderId = typeof payload?.traderId === "string" ? payload.traderId.trim() : "";
  const date = typeof payload?.date === "string" ? payload.date.trim() : "";
  const startTime = typeof payload?.startTime === "string" ? payload.startTime.trim() : "";
  const serviceId = typeof payload?.serviceId === "string" ? payload.serviceId.trim() : "general";
  const notes = typeof payload?.notes === "string" ? payload.notes.trim().slice(0, 500) : "";

  if (!traderId) {
    throw new BadRequestError("A valid tradesperson ID is required.");
  }
  if (traderId === authUid) {
    throw new ForbiddenError("You cannot book an appointment with yourself.");
  }
  if (!isValidCalendarDate(date)) {
    throw new BadRequestError("Please choose a valid appointment date (YYYY-MM-DD).");
  }
  const startMinutes = parseTimeToMinutes(startTime);
  if (startMinutes === null) {
    throw new BadRequestError("Please choose a valid start time (HH:mm).");
  }

  const requestedTimeZone =
    payload?.timeZone !== undefined ? validateTimeZoneOrDefault(payload.timeZone) : null;

  const traderRef = db.collection("users").doc(traderId);
  const customerRef = db.collection("users").doc(authUid);
  const daySlotRef = db.collection("appointment_day_slots").doc(makeDaySlotDocId(traderId, date));
  const apptRef = db.collection("appointments").doc();

  // Pre-check day slot existence outside tx so legacy hydration runs fail-closed before writes
  let preDaySlotSnap: any;
  try {
    preDaySlotSnap = await daySlotRef.get();
  } catch {
    throw new ServiceUnavailableError(
      "Appointment availability could not be verified due to a temporary database issue. Please try again shortly."
    );
  }
  let legacySeedSlots: DaySlotEntry[] | null = null;
  if (!preDaySlotSnap?.exists) {
    legacySeedSlots = await hydrateLegacyDaySlotsStrict(db, traderId, date);
  }

  const appointmentRecord = await db.runTransaction(async (tx: any) => {
    const [traderSnap, customerSnap, daySlotSnap] = await Promise.all([
      tx.get(traderRef),
      tx.get(customerRef),
      tx.get(daySlotRef),
    ]);

    if (!traderSnap.exists) {
      throw new NotFoundError("Tradesperson profile not found.");
    }
    const traderData = traderSnap.data() || {};
    if (traderData.isDisabled === true || traderData.accountStatus === "suspended") {
      throw new ForbiddenError("This tradesperson is currently unavailable.");
    }
    if (!isProfileAcceptingNewWork(traderData)) {
      throw new ConflictError("This tradesperson has temporarily paused new work requests.");
    }
    if (!isAppointmentsAddonActive(traderData)) {
      throw new ForbiddenError("Direct appointment booking is not enabled on this tradesperson's profile.");
    }

    const timeZone =
      requestedTimeZone ||
      validateTimeZoneOrDefault(traderData.timeZone || traderData.appointmentSettings?.timeZone);

    if (date < getTodayDateStrInTimeZone(nowMs, timeZone)) {
      throw new BadRequestError("Appointment date cannot be in the past.");
    }

    // Verify calendar availability for the chosen date (explicit busy/booked or weekly off-day)
    if (!isTraderCalendarAvailableForDate(traderData, date)) {
      throw new ConflictError("This tradesperson is marked unavailable or booked on the selected date. Please pick another day.");
    }

    // Resolve service catalog authoritatively from trader's stored settings (never trust client price)
    const catalogServices: any[] = Array.isArray(traderData.appointmentSettings?.services)
      ? traderData.appointmentSettings.services
      : Array.isArray(traderData.appointmentServices)
      ? traderData.appointmentServices
      : [];

    let resolvedService: AppointmentServiceItem = {
      id: "general",
      name: "General Consultation",
      price: 0,
      durationMinutes: 60,
    };

    if (catalogServices.length > 0 && serviceId && serviceId !== "general") {
      const matched = catalogServices.find((s) => String(s?.id || "") === serviceId);
      if (!matched) {
        throw new BadRequestError("Selected appointment service is no longer available.");
      }
      resolvedService = {
        id: String(matched.id),
        name: String(matched.name || "Appointment").trim().slice(0, 80),
        price: Math.max(0, Math.round(Number(matched.price || 0) * 100) / 100),
        durationMinutes: Math.min(480, Math.max(15, Math.round(Number(matched.durationMinutes || 60)))),
      };
    }

    // AT-03: Reject overnight slots crossing midnight (> 24:00)
    if (startMinutes + resolvedService.durationMinutes > 1440) {
      throw new BadRequestError(
        "Appointment slot cannot extend past midnight into the next calendar day. Please choose an earlier start time."
      );
    }

    const currentSlots: DaySlotEntry[] = daySlotSnap?.exists
      ? normalizeDaySlots(daySlotSnap.data()?.slots)
      : legacySeedSlots || [];

    const overlap = hasOverlappingAppointmentSlot(currentSlots, {
      date,
      startTime,
      durationMinutes: resolvedService.durationMinutes,
      statuses: ["pending", "confirmed"],
    });

    if (overlap.conflict) {
      throw new ConflictError(
        `This time slot (${startTime}) overlaps an existing appointment on ${date}. Please choose another time.`
      );
    }

    const customerData = customerSnap?.exists ? customerSnap.data() || {} : {};
    const customerName = String(
      customerData.name || customerData.displayName || "Customer"
    )
      .trim()
      .slice(0, 80);
    const traderName = String(
      traderData.businessName || traderData.companyName || traderData.name || traderData.displayName || "Tradesperson"
    )
      .trim()
      .slice(0, 80);

    const record = {
      id: apptRef.id,
      customerId: authUid,
      customerName,
      traderId,
      traderName,
      serviceId: resolvedService.id,
      serviceName: resolvedService.name,
      price: resolvedService.price,
      durationMinutes: resolvedService.durationMinutes,
      date,
      startTime,
      timeZone,
      notes,
      status: "pending" as const,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const nextSlots: DaySlotEntry[] = [
      ...currentSlots,
      {
        appointmentId: apptRef.id,
        startTime,
        durationMinutes: resolvedService.durationMinutes,
        status: "pending",
      },
    ];

    tx.set(apptRef, record);
    tx.set(
      daySlotRef,
      {
        traderId,
        date,
        timeZone,
        slots: nextSlots,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    return record;
  });

  // Dispatch server-authoritative notification to trader directly to Availability -> Appointments
  try {
    await db.collection("notifications").add({
      userId: traderId,
      title: "New Appointment Request",
      message: `${appointmentRecord.customerName} requested "${appointmentRecord.serviceName}" on ${date} at ${startTime}.`,
      type: "system",
      link: "/availability?tab=appointments",
      appointmentId: apptRef.id,
      read: false,
      createdAt: nowIso,
    });
  } catch (notifyErr) {
    console.warn("Appointment trader notification failed (non-fatal):", notifyErr);
  }

  return {
    success: true,
    appointmentId: apptRef.id,
    appointment: appointmentRecord,
  };
}

/**
 * Server-authoritative appointment status transition (Phase B9 + Audit AT-03, AT-04, AT-08).
 * Enforces:
 * - Role-based transitions and transactional overlap prevention on confirm via `appointment_day_slots` (AT-03)
 * - Strict fail-closed 503 (`ServiceUnavailableError`) when availability hydration fails (AT-04)
 * - Provenance-tracked `appointmentDateOverrides` across `users` & `public_profiles`: cancelling the final
 *   confirmed booking restores availability while preserving multi-booking days, manual `"busy"`
 *   overrides, and flagging ambiguous legacy `"booked"` overrides safely (AT-08)
 */
export async function updateAppointmentStatusCommand(params: {
  db: admin.firestore.Firestore;
  authUid: string;
  isAdminUser: boolean;
  appointmentId: string;
  payload: Record<string, any>;
  nowMs?: number;
}) {
  const { db, authUid, isAdminUser, appointmentId, payload } = params;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const nextStatus = String(payload?.status || "").trim().toLowerCase();
  const reason = typeof payload?.reason === "string" ? payload.reason.trim().slice(0, 300) : "";

  if (!appointmentId || !appointmentId.trim()) {
    throw new BadRequestError("Valid appointmentId is required.");
  }
  if (!["confirmed", "declined", "cancelled"].includes(nextStatus)) {
    throw new BadRequestError("Status must be 'confirmed', 'declined', or 'cancelled'.");
  }

  const apptRef = db.collection("appointments").doc(appointmentId);

  // Pre-read appointment & day slot to hydrate legacy appointments strictly if needed
  let preApptSnap: any;
  try {
    preApptSnap = await apptRef.get();
  } catch {
    throw new ServiceUnavailableError(
      "Appointment record could not be read due to a temporary database issue. Please try again shortly."
    );
  }
  if (!preApptSnap?.exists) {
    throw new NotFoundError("Appointment not found.");
  }
  const preAppt = preApptSnap.data() || {};
  const preTraderId = String(preAppt.traderId || "");
  const preDate = typeof preAppt.date === "string" && isValidCalendarDate(preAppt.date) ? preAppt.date : null;

  let legacySeedSlots: DaySlotEntry[] | null = null;
  if (preTraderId && preDate) {
    const preDaySlotRef = db.collection("appointment_day_slots").doc(makeDaySlotDocId(preTraderId, preDate));
    let preDaySlotSnap: any;
    try {
      preDaySlotSnap = await preDaySlotRef.get();
    } catch {
      throw new ServiceUnavailableError(
        "Appointment availability could not be verified due to a temporary database issue. Please try again shortly."
      );
    }
    if (!preDaySlotSnap?.exists) {
      legacySeedSlots = await hydrateLegacyDaySlotsStrict(db, preTraderId, preDate);
    }
  }

  const txResult = await db.runTransaction(async (tx: any) => {
    const apptSnap = await tx.get(apptRef);
    if (!apptSnap.exists) {
      throw new NotFoundError("Appointment not found.");
    }
    const appt = apptSnap.data() || {};
    const traderId = String(appt.traderId || "");
    const customerId = String(appt.customerId || "");
    const currentStatus = String(appt.status || "pending").toLowerCase();
    const apptDate = typeof appt.date === "string" && isValidCalendarDate(appt.date) ? appt.date : null;

    const isTrader = authUid === traderId;
    const isCustomer = authUid === customerId;
    if (!isTrader && !isCustomer && !isAdminUser) {
      throw new ForbiddenError("You are not authorized to modify this appointment.");
    }

    // Strict role & state transition matrix
    if (nextStatus === "confirmed" || nextStatus === "declined") {
      if (!isTrader && !isAdminUser) {
        throw new ForbiddenError("Only the tradesperson can confirm or decline an appointment.");
      }
      if (currentStatus !== "pending") {
        throw new ConflictError(`Cannot change appointment from '${currentStatus}' to '${nextStatus}'.`);
      }
    } else if (nextStatus === "cancelled") {
      if (!["pending", "confirmed"].includes(currentStatus)) {
        throw new ConflictError(`Cannot cancel an appointment that is already '${currentStatus}'.`);
      }
    }

    // Perform ALL reads BEFORE any writes in the transaction
    const traderRef = traderId ? db.collection("users").doc(traderId) : null;
    const pubRef = traderId ? db.collection("public_profiles").doc(traderId) : null;
    const daySlotRef =
      traderId && apptDate ? db.collection("appointment_day_slots").doc(makeDaySlotDocId(traderId, apptDate)) : null;

    const needTraderDocs =
      (nextStatus === "confirmed" || (nextStatus === "cancelled" && currentStatus === "confirmed")) &&
      Boolean(traderRef && pubRef);

    const [traderSnap, pubSnap, daySlotSnap] = await Promise.all([
      needTraderDocs && traderRef ? tx.get(traderRef) : Promise.resolve(null),
      needTraderDocs && pubRef ? tx.get(pubRef) : Promise.resolve(null),
      daySlotRef ? tx.get(daySlotRef) : Promise.resolve(null),
    ]);

    const currentSlots: DaySlotEntry[] = daySlotSnap?.exists
      ? normalizeDaySlots(daySlotSnap.data()?.slots)
      : legacySeedSlots || [];

    // AT-03: Enforce transactional overlap check against confirmed slots on confirm
    if (nextStatus === "confirmed" && apptDate && typeof appt.startTime === "string") {
      const overlap = hasOverlappingAppointmentSlot(currentSlots, {
        date: apptDate,
        startTime: appt.startTime,
        durationMinutes: Number(appt.durationMinutes || 60),
        excludeAppointmentId: appointmentId,
        statuses: ["confirmed"],
      });
      if (overlap.conflict) {
        throw new ConflictError(
          `Another confirmed appointment already overlaps ${appt.startTime} on ${apptDate}.`
        );
      }
    }

    // Update transactional day-slot reservation array
    let nextSlots = [...currentSlots];
    if (nextStatus === "confirmed" && typeof appt.startTime === "string" && VALID_TIME_RE.test(appt.startTime.trim())) {
      const idx = nextSlots.findIndex((s) => s.appointmentId === appointmentId);
      const confirmedEntry: DaySlotEntry = {
        appointmentId,
        startTime: appt.startTime.trim(),
        durationMinutes: Math.min(480, Math.max(15, Math.round(Number(appt.durationMinutes || 60)))),
        status: "confirmed",
      };
      if (idx >= 0) nextSlots[idx] = confirmedEntry;
      else nextSlots.push(confirmedEntry);
    } else if (nextStatus === "declined" || nextStatus === "cancelled") {
      nextSlots = nextSlots.filter((s) => s.appointmentId !== appointmentId);
    }

    const apptUpdate: Record<string, any> = {
      status: nextStatus,
      updatedAt: nowIso,
      statusUpdatedBy: authUid,
    };
    if (nextStatus === "confirmed") apptUpdate.confirmedAt = nowIso;
    if (nextStatus === "declined") {
      apptUpdate.declinedAt = nowIso;
      if (reason) apptUpdate.declineReason = reason;
    }
    if (nextStatus === "cancelled") {
      apptUpdate.cancelledAt = nowIso;
      apptUpdate.cancelledBy = authUid;
      if (reason) apptUpdate.cancelReason = reason;
    }

    tx.update(apptRef, apptUpdate);

    if (daySlotRef) {
      tx.set(
        daySlotRef,
        {
          traderId,
          date: apptDate,
          slots: nextSlots,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    }

    let calendarSynced = false;
    let calendarRestored = false;
    let calendarReviewFlagged = false;

    if (nextStatus === "confirmed" && apptDate && traderRef && traderSnap?.exists) {
      const traderData = traderSnap.data() || {};
      const dateOverrides: Record<string, string> = { ...(traderData.dateOverrides || {}) };
      const apptOverrides: Record<string, string[]> = {};
      for (const [dKey, ids] of Object.entries(traderData.appointmentDateOverrides || {})) {
        if (Array.isArray(ids)) apptOverrides[dKey] = [...ids];
      }

      const existingIds = new Set<string>(apptOverrides[apptDate] || []);
      existingIds.add(appointmentId);
      apptOverrides[apptDate] = Array.from(existingIds);

      // Preserve explicit manual non-"booked" overrides (e.g. "busy") while still tracking appointment provenance
      const currentOverrideVal = dateOverrides[apptDate];
      if (!currentOverrideVal || currentOverrideVal === "available" || currentOverrideVal === "booked") {
        dateOverrides[apptDate] = "booked";
      }

      const patch = {
        dateOverrides,
        appointmentDateOverrides: apptOverrides,
        updatedAt: nowIso,
      };
      tx.update(traderRef, patch);
      if (pubRef && pubSnap?.exists) {
        tx.update(pubRef, patch);
      }
      calendarSynced = true;
    } else if (
      nextStatus === "cancelled" &&
      currentStatus === "confirmed" &&
      apptDate &&
      traderRef &&
      traderSnap?.exists
    ) {
      const traderData = traderSnap.data() || {};
      const dateOverrides: Record<string, string> = { ...(traderData.dateOverrides || {}) };
      const apptOverrides: Record<string, string[]> = {};
      for (const [dKey, ids] of Object.entries(traderData.appointmentDateOverrides || {})) {
        if (Array.isArray(ids)) apptOverrides[dKey] = [...ids];
      }

      const trackedIds = Array.isArray(apptOverrides[apptDate]) ? apptOverrides[apptDate] : null;
      const remainingConfirmedSlots = nextSlots.filter((s) => s.status === "confirmed");

      if (trackedIds !== null) {
        const remainingIds = trackedIds.filter((id) => id !== appointmentId);
        if (remainingIds.length > 0 || remainingConfirmedSlots.length > 0) {
          apptOverrides[apptDate] = Array.from(
            new Set([...remainingIds, ...remainingConfirmedSlots.map((s) => s.appointmentId)])
          );
        } else {
          delete apptOverrides[apptDate];
          // Only remove dateOverrides[apptDate] if it is appointment-derived "booked" (never wipe manual "busy"!)
          if (dateOverrides[apptDate] === "booked") {
            delete dateOverrides[apptDate];
            calendarRestored = true;
          }
        }
        const patch = {
          dateOverrides,
          appointmentDateOverrides: apptOverrides,
          updatedAt: nowIso,
        };
        tx.update(traderRef, patch);
        if (pubRef && pubSnap?.exists) {
          tx.update(pubRef, patch);
        }
        calendarSynced = true;
      } else if (dateOverrides[apptDate] === "booked" && remainingConfirmedSlots.length === 0) {
        // Legacy "booked" override with NO appointment provenance: flag for review instead of wiping blindly!
        const ambiguousMap: Record<string, any> = {
          ...(traderData.ambiguousLegacyDateOverrides || {}),
          [apptDate]: {
            flaggedAt: nowIso,
            cancelledAppointmentId: appointmentId,
            reason: "legacy_booked_override_without_provenance",
          },
        };
        tx.update(traderRef, {
          ambiguousLegacyDateOverrides: ambiguousMap,
          updatedAt: nowIso,
        });
        calendarReviewFlagged = true;
      }
    }

    return {
      appointmentId,
      previousStatus: currentStatus,
      status: nextStatus,
      traderId,
      customerId,
      serviceName: String(appt.serviceName || "Appointment"),
      date: String(appt.date || ""),
      startTime: String(appt.startTime || ""),
      traderName: String(appt.traderName || "Your tradesperson"),
      customerName: String(appt.customerName || "The customer"),
      calendarSynced,
      calendarRestored,
      calendarReviewFlagged,
    };
  });

  // Notify the counterparty
  try {
    const isTraderAction = authUid === txResult.traderId || isAdminUser;
    const recipientId = isTraderAction ? txResult.customerId : txResult.traderId;
    if (recipientId && recipientId !== authUid) {
      const title =
        txResult.status === "confirmed"
          ? "Appointment Confirmed!"
          : txResult.status === "declined"
          ? "Appointment Request Declined"
          : "Appointment Cancelled";
      const message =
        txResult.status === "confirmed"
          ? `${txResult.traderName} confirmed your "${txResult.serviceName}" appointment on ${txResult.date} at ${txResult.startTime}.`
          : txResult.status === "declined"
          ? `${txResult.traderName} declined your "${txResult.serviceName}" request for ${txResult.date}${reason ? `: ${reason}` : "."}`
          : `${isTraderAction ? txResult.traderName : txResult.customerName} cancelled the "${txResult.serviceName}" appointment for ${txResult.date}.`;

      await db.collection("notifications").add({
        userId: recipientId,
        title,
        message,
        type: "system",
        link: isTraderAction ? `/profile/${txResult.traderId}` : "/availability?tab=appointments",
        appointmentId,
        read: false,
        createdAt: nowIso,
      });
    }
  } catch (notifyErr) {
    console.warn("Appointment status notification failed (non-fatal):", notifyErr);
  }

  return {
    success: true,
    ...txResult,
  };
}

/**
 * Server-authoritative bookable services settings update (Phase B9).
 * Prevents unsubscribed traders from self-enabling `appointmentSettings.enabled`
 * and syncs bookable services to both `users` and `public_profiles`.
 */
export async function updateAppointmentServicesCommand(params: {
  db: admin.firestore.Firestore;
  authUid: string;
  isAdminUser: boolean;
  payload: Record<string, any>;
  nowMs?: number;
}) {
  const { db, authUid, isAdminUser, payload } = params;
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();

  const rawServices = Array.isArray(payload?.services) ? payload.services : null;
  if (!rawServices) {
    throw new BadRequestError("A valid services list is required.");
  }
  if (rawServices.length > 12) {
    throw new BadRequestError("You can configure up to 12 bookable appointment services.");
  }

  const sanitizedServices: AppointmentServiceItem[] = rawServices.map((item: any, idx: number) => {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    if (name.length < 2 || name.length > 80) {
      throw new BadRequestError(`Service #${idx + 1} name must be between 2 and 80 characters.`);
    }
    const price = Number(item?.price);
    if (!Number.isFinite(price) || price < 0 || price > 10000) {
      throw new BadRequestError(`Service "${name}" must have a valid price between £0 and £10,000.`);
    }
    const durationMinutes = Math.round(Number(item?.durationMinutes));
    if (!Number.isFinite(durationMinutes) || durationMinutes < 15 || durationMinutes > 480) {
      throw new BadRequestError(`Service "${name}" must have a duration between 15 and 480 minutes.`);
    }
    const rawId = typeof item?.id === "string" ? item.id.trim().replace(/[^a-zA-Z0-9_-]/g, "") : "";
    return {
      id: rawId || `svc_${crypto.randomBytes(4).toString("hex")}`,
      name,
      price: Math.round(price * 100) / 100,
      durationMinutes,
    };
  });

  const userRef = db.collection("users").doc(authUid);
  const pubRef = db.collection("public_profiles").doc(authUid);

  const result = await db.runTransaction(async (tx: any) => {
    const [userSnap, pubSnap] = await Promise.all([tx.get(userRef), tx.get(pubRef)]);
    if (!userSnap.exists) {
      throw new NotFoundError("User profile not found.");
    }
    const userData = userSnap.data() || {};
    if (!isTradeProviderAccount(userData) && !isAdminUser) {
      throw new ForbiddenError("Only active trade providers can configure appointment services.");
    }
    if (!isAppointmentsAddonActive(userData) && !isAdminUser) {
      throw new ForbiddenError("An active Appointment Booking add-on subscription is required to manage bookable services.");
    }

    const nextSettings = {
      ...(userData.appointmentSettings || {}),
      enabled: isAppointmentsAddonActive(userData),
      services: sanitizedServices,
      updatedAt: nowIso,
    };

    tx.update(userRef, {
      appointmentSettings: nextSettings,
      updatedAt: nowIso,
    });
    if (pubSnap.exists) {
      tx.update(pubRef, {
        appointmentSettings: nextSettings,
        updatedAt: nowIso,
      });
    }
    return nextSettings;
  });

  return {
    success: true,
    appointmentSettings: result,
  };
}
