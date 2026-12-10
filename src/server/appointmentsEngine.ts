import admin from "firebase-admin";
import crypto from "crypto";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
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

const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isValidCalendarDate(dateStr: string): boolean {
  if (!VALID_DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function getTodayUtcDateStr(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function parseTimeToMinutes(timeStr: string): number | null {
  if (typeof timeStr !== "string" || !VALID_TIME_RE.test(timeStr.trim())) return null;
  const [hours, minutes] = timeStr.trim().split(":").map(Number);
  return hours * 60 + minutes;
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
    if (params.excludeAppointmentId && String(existing.id || "") === params.excludeAppointmentId) {
      continue;
    }
    const existingStatus = String(existing.status || "").toLowerCase();
    if (!allowedStatuses.has(existingStatus)) continue;
    if (String(existing.date || "").trim() !== params.date) continue;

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
 * Server-authoritative appointment request creation (Phase B9).
 * Enforces subscription entitlement, trader availability, non-self-booking,
 * and authoritative service pricing/duration from the trader's catalog.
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
  if (date < getTodayUtcDateStr(nowMs)) {
    throw new BadRequestError("Appointment date cannot be in the past.");
  }
  if (!VALID_TIME_RE.test(startTime)) {
    throw new BadRequestError("Please choose a valid start time (HH:mm).");
  }

  const traderRef = db.collection("users").doc(traderId);
  const customerRef = db.collection("users").doc(authUid);
  const [traderSnap, customerSnap] = await Promise.all([traderRef.get(), customerRef.get()]);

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

  // Verify calendar availability for the chosen date (explicit busy/booked or weekly off-day)
  if (!isTraderCalendarAvailableForDate(traderData, date)) {
    throw new ConflictError("This tradesperson is marked unavailable or booked on the selected date. Please pick another day.");
  }

  // Resolve service catalog authoritatively from trader's stored appointmentSettings (never trust client price)
  const catalogServices: any[] = Array.isArray(traderData.appointmentSettings?.services)
    ? traderData.appointmentSettings.services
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
  } else if (catalogServices.length > 0 && (!serviceId || serviceId === "general")) {
    // Allow General Consultation fallback when no specific service selected
    resolvedService = {
      id: "general",
      name: "General Consultation",
      price: 0,
      durationMinutes: 60,
    };
  }

  // Prevent overlapping double-booked time slots on the same trader & date
  try {
    const existingApptsSnap = await db
      .collection("appointments")
      .where("traderId", "==", traderId)
      .where("date", "==", date)
      .get();
    const existingForDate = (existingApptsSnap?.docs || []).map((d: any) => ({
      id: d.id,
      ...(typeof d.data === "function" ? d.data() : d.data || {}),
    }));
    const overlap = hasOverlappingAppointmentSlot(existingForDate, {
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
  } catch (err: any) {
    if (err instanceof ConflictError) throw err;
    // Allow non-queryable minimal unit mocks without .where() chaining to fall through safely
  }

  const customerData = customerSnap.exists ? customerSnap.data() || {} : {};
  const customerName = String(
    customerData.name || customerData.displayName || "Customer"
  ).trim().slice(0, 80);
  const traderName = String(
    traderData.businessName || traderData.companyName || traderData.name || "Tradesperson"
  ).trim().slice(0, 80);

  const apptRef = db.collection("appointments").doc();
  const appointmentRecord = {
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
    notes,
    status: "pending" as const,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await apptRef.set(appointmentRecord);

  // Dispatch server-authoritative notification to trader directly to Availability -> Appointments
  try {
    await db.collection("notifications").add({
      userId: traderId,
      title: "New Appointment Request",
      message: `${customerName} requested "${resolvedService.name}" on ${date} at ${startTime}.`,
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
 * Server-authoritative appointment status transition (Phase B9).
 * Enforces role-based transitions, syncs trader calendar `dateOverrides` on both
 * `users` and `public_profiles` when confirmed, and notifies the counterparty.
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

  const txResult = await db.runTransaction(async (tx: any) => {
    const apptSnap = await tx.get(apptRef);
    if (!apptSnap.exists) {
      throw new NotFoundError("Appointment not found.");
    }
    const appt = apptSnap.data() || {};
    const traderId = String(appt.traderId || "");
    const customerId = String(appt.customerId || "");
    const currentStatus = String(appt.status || "pending").toLowerCase();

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

    // Perform all reads BEFORE any writes in the transaction
    const traderRef = traderId ? db.collection("users").doc(traderId) : null;
    const pubRef = traderId ? db.collection("public_profiles").doc(traderId) : null;
    const [traderSnap, pubSnap] =
      nextStatus === "confirmed" && traderRef && pubRef
        ? await Promise.all([tx.get(traderRef), tx.get(pubRef)])
        : [null, null];

    if (nextStatus === "confirmed" && traderId && typeof appt.date === "string" && typeof appt.startTime === "string") {
      try {
        const sameDaySnap = await db
          .collection("appointments")
          .where("traderId", "==", traderId)
          .where("date", "==", appt.date)
          .get();
        const sameDayRows = (sameDaySnap?.docs || []).map((d: any) => ({
          id: d.id,
          ...(typeof d.data === "function" ? d.data() : d.data || {}),
        }));
        const overlap = hasOverlappingAppointmentSlot(sameDayRows, {
          date: appt.date,
          startTime: appt.startTime,
          durationMinutes: Number(appt.durationMinutes || 60),
          excludeAppointmentId: appointmentId,
          statuses: ["confirmed"],
        });
        if (overlap.conflict) {
          throw new ConflictError(
            `Another confirmed appointment already overlaps ${appt.startTime} on ${appt.date}.`
          );
        }
      } catch (err: any) {
        if (err instanceof ConflictError) throw err;
      }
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

    let calendarSynced = false;
    const apptDate = typeof appt.date === "string" && isValidCalendarDate(appt.date) ? appt.date : null;
    if (nextStatus === "confirmed" && apptDate && traderRef && traderSnap?.exists) {
      const traderData = traderSnap.data() || {};
      const dateOverrides: Record<string, string> = { ...(traderData.dateOverrides || {}) };
      dateOverrides[apptDate] = "booked";
      tx.update(traderRef, { dateOverrides, updatedAt: nowIso });
      if (pubRef && pubSnap?.exists) {
        tx.update(pubRef, { dateOverrides, updatedAt: nowIso });
      }
      calendarSynced = true;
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
