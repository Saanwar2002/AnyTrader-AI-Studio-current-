/**
 * Server Cron Workers, SMS Delivery Gate, Consultancy Schedulers & Postcode Timeout Helper
 *
 * Covers:
 * - AT-ADMIN-OPS-03: Real Twilio/SMS config gate (failed_unconfigured / skipped_no_provider, never fake sent)
 * - AT-ADMIN-OPS-05: Real worker execution counts & error reporting for cron dispatcher
 * - AT-CONS-SCHED-01: Real consultancy recurring session & score recalculation workers with visible error propagation
 * - AT-POSTCODE-01: Single AbortController timeout covering fetch + response.json() body consumption
 * - Audit Phase 4 (AT-09 .. AT-15):
 *   - AT-09: Paginated traversal + persisted cursor (`cron_cursors/recurring_sessions`) for recurring session creator
 *   - AT-10: Paginated traversal + persisted cursor (`cron_cursors/match_scores`) for consultant score recalculator
 *   - AT-11: Zero-safe `parseConsultantResponseRate` (`0` / `"0"` -> 0; absent/blank/invalid -> 75)
 *   - AT-12: Transactional recurring child creation, stale parent pointer repair & foreign child collision flagging
 *   - AT-13: DST-aware calendar-month recurrence scheduling (`Europe/London` default) + read-only preview helper
 *   - AT-14: Paginated cooling-off review sweep (`cron_cursors/cooling_off_reviews`) + strict in-transaction recheck
 *   - AT-15: Post-transaction outcome accounting preventing double-counting on OCC retries or no-op exits
 */

import * as admin from "firebase-admin";
import { resolveEffectiveMonetizationPolicy } from "../lib/monetizationMode.ts";

export const DEFAULT_RECURRENCE_TIMEZONE = "Europe/London";

export interface CronWorkerRunSummary {
  worker: string;
  status: "executed" | "skipped" | "failed" | "partial";
  executedCount: number;
  skippedCount: number;
  failedCount: number;
  errors: string[];
  reason?: string;
  details?: Record<string, any>;
}

function serverTimestampOrIso(): any {
  return typeof admin?.firestore?.FieldValue?.serverTimestamp === "function"
    ? admin.firestore.FieldValue.serverTimestamp()
    : new Date().toISOString();
}

function isPlaceholderSecret(value?: string): boolean {
  if (!value || typeof value !== "string") return true;
  const trimmed = value.trim().toLowerCase();
  return (
    trimmed.length < 4 ||
    trimmed.includes("placeholder") ||
    trimmed.includes("changeme") ||
    trimmed.includes("your_") ||
    trimmed === "test"
  );
}

export function isTwilioSmsConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return (
    !isPlaceholderSecret(env.TWILIO_ACCOUNT_SID) &&
    !isPlaceholderSecret(env.TWILIO_AUTH_TOKEN) &&
    !isPlaceholderSecret(env.TWILIO_PHONE_NUMBER)
  );
}

/**
 * AT-11: Zero-safe parser for consultant response rate.
 * Preserves explicit 0 / "0" (never coerces 0 to 75 via `|| 75`).
 * Defaults absent, blank, or non-finite values to 75, and clamps finite values to [0, 100].
 */
export function parseConsultantResponseRate(raw: unknown): number {
  if (raw === null || raw === undefined) return 75;
  if (typeof raw === "string" && raw.trim() === "") return 75;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 75;
  return Math.max(0, Math.min(100, parsed));
}

export function parseTimestampMs(raw: unknown): number {
  if (!raw) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.getTime() : 0;
  if (typeof (raw as any)?.toMillis === "function") return Number((raw as any).toMillis()) || 0;
  if (typeof (raw as any)?.toDate === "function") return (raw as any).toDate().getTime() || 0;
  if (typeof (raw as any)?.seconds === "number") return (raw as any).seconds * 1000;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

function resolveValidTimeZone(rawTz?: unknown): string {
  if (typeof rawTz === "string" && rawTz.trim()) {
    const candidate = rawTz.trim();
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: candidate }).format(new Date(0));
      return candidate;
    } catch {
      // Invalid IANA timezone; fall back safely
    }
  }
  return DEFAULT_RECURRENCE_TIMEZONE;
}

interface ZonedWallClock {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number;
  minute: number;
  second: number;
}

function getZonedWallClock(utcMs: number, timeZone: string): ZonedWallClock {
  const dtf = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = dtf.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== "literal") {
      map[p.type] = Number(p.value);
    }
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
    second: map.second,
  };
}

function daysInCalendarMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function zonedWallClockToUtcMs(target: ZonedWallClock, timeZone: string): number {
  const targetAsUtc = Date.UTC(
    target.year,
    target.month - 1,
    target.day,
    target.hour,
    target.minute,
    target.second
  );
  let guessUtc = targetAsUtc;
  for (let i = 0; i < 3; i++) {
    const observed = getZonedWallClock(guessUtc, timeZone);
    const observedAsUtc = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second
    );
    const diffMs = targetAsUtc - observedAsUtc;
    if (diffMs === 0) break;
    guessUtc += diffMs;
  }
  return guessUtc;
}

export interface RecurrenceScheduleOptions {
  recurrenceFrequency?: string;
  recurrenceIntervalDays?: number;
  timeZone?: string;
  anchorDayOfMonth?: number;
}

export interface RecurrenceScheduleResult {
  nextOccurrenceMs: number;
  nextOccurrenceIso: string;
  dateKey: string;
  timeZone: string;
  mode: "calendar_month" | "interval_days";
  anchorDayOfMonth?: number;
}

export function computeNextRecurrenceSchedule(
  baseMs: number,
  options: RecurrenceScheduleOptions = {}
): RecurrenceScheduleResult {
  const timeZone = resolveValidTimeZone(options.timeZone);
  const baseWall = getZonedWallClock(baseMs, timeZone);
  const rawIntervalDays = Number(options.recurrenceIntervalDays);
  const hasExplicitCustomDays = Number.isFinite(rawIntervalDays) && rawIntervalDays > 0;
  const freq = String(options.recurrenceFrequency || "").trim().toLowerCase();
  const isMonthly = freq === "monthly" && (!hasExplicitCustomDays || rawIntervalDays === 30);

  if (isMonthly) {
    const anchorDay =
      Number.isInteger(options.anchorDayOfMonth) && Number(options.anchorDayOfMonth) >= 1 && Number(options.anchorDayOfMonth) <= 31
        ? Number(options.anchorDayOfMonth)
        : baseWall.day;

    const totalMonths = baseWall.year * 12 + (baseWall.month - 1) + 1;
    const nextYear = Math.floor(totalMonths / 12);
    const nextMonth = (totalMonths % 12) + 1;
    const clampedDay = Math.min(anchorDay, daysInCalendarMonth(nextYear, nextMonth));

    const nextUtcMs = zonedWallClockToUtcMs(
      {
        year: nextYear,
        month: nextMonth,
        day: clampedDay,
        hour: baseWall.hour,
        minute: baseWall.minute,
        second: baseWall.second,
      },
      timeZone
    );
    const dateKey = `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
    return {
      nextOccurrenceMs: nextUtcMs,
      nextOccurrenceIso: new Date(nextUtcMs).toISOString(),
      dateKey,
      timeZone,
      mode: "calendar_month",
      anchorDayOfMonth: anchorDay,
    };
  }

  const intervalDays = hasExplicitCustomDays ? Math.round(rawIntervalDays) : 7;
  const shiftedDate = new Date(Date.UTC(baseWall.year, baseWall.month - 1, baseWall.day + intervalDays));
  const nextYear = shiftedDate.getUTCFullYear();
  const nextMonth = shiftedDate.getUTCMonth() + 1;
  const nextDay = shiftedDate.getUTCDate();
  const nextUtcMs = zonedWallClockToUtcMs(
    {
      year: nextYear,
      month: nextMonth,
      day: nextDay,
      hour: baseWall.hour,
      minute: baseWall.minute,
      second: baseWall.second,
    },
    timeZone
  );
  const dateKey = `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-${String(nextDay).padStart(2, "0")}`;
  return {
    nextOccurrenceMs: nextUtcMs,
    nextOccurrenceIso: new Date(nextUtcMs).toISOString(),
    dateKey,
    timeZone,
    mode: "interval_days",
  };
}

export function previewMonthlyRecurrenceChanges(
  events: Array<{
    id: string;
    nextOccurrenceAt?: string | number;
    startTime?: string | number;
    recurrenceFrequency?: string;
    recurrenceIntervalDays?: number;
    timeZone?: string;
    anchorDayOfMonth?: number;
  }>
): Array<{
  eventId: string;
  timeZone: string;
  legacyNextIso: string;
  calendarMonthNextIso: string;
  deltaMinutes: number;
  changed: boolean;
}> {
  const results: Array<{
    eventId: string;
    timeZone: string;
    legacyNextIso: string;
    calendarMonthNextIso: string;
    deltaMinutes: number;
    changed: boolean;
  }> = [];

  for (const ev of events) {
    if (String(ev.recurrenceFrequency || "").trim().toLowerCase() !== "monthly") {
      continue;
    }
    const baseMs = parseTimestampMs(ev.nextOccurrenceAt || ev.startTime);
    if (!baseMs) continue;

    const legacyMs = baseMs + 30 * 86_400_000;
    const next = computeNextRecurrenceSchedule(baseMs, {
      recurrenceFrequency: "monthly",
      recurrenceIntervalDays: ev.recurrenceIntervalDays,
      timeZone: ev.timeZone,
      anchorDayOfMonth: ev.anchorDayOfMonth,
    });
    const deltaMinutes = Math.round((next.nextOccurrenceMs - legacyMs) / 60_000);
    results.push({
      eventId: ev.id,
      timeZone: next.timeZone,
      legacyNextIso: new Date(legacyMs).toISOString(),
      calendarMonthNextIso: next.nextOccurrenceIso,
      deltaMinutes,
      changed: deltaMinutes !== 0,
    });
  }
  return results;
}

async function readCronCursor(db: any, workerName: string): Promise<string | null> {
  try {
    const col = db?.collection?.("cron_cursors");
    if (!col || typeof col.doc !== "function") return null;
    const snap = await col.doc(workerName).get();
    const exists = typeof snap?.exists === "function" ? snap.exists() : Boolean(snap?.exists);
    if (!exists) return null;
    const data = (typeof snap.data === "function" ? snap.data() : snap.data) || {};
    return typeof data.lastDocId === "string" && data.lastDocId.trim() ? data.lastDocId.trim() : null;
  } catch {
    return null;
  }
}

async function writeCronCursor(
  db: any,
  workerName: string,
  lastDocId: string | null,
  nowIso: string
): Promise<void> {
  try {
    const col = db?.collection?.("cron_cursors");
    if (!col || typeof col.doc !== "function") return;
    await col.doc(workerName).set(
      {
        worker: workerName,
        lastDocId,
        completedSweep: lastDocId === null,
        updatedAt: nowIso,
      },
      { merge: true }
    );
  } catch {
    // Non-fatal on minimal mocks or transient cursor write errors
  }
}

async function fetchPaginatedQueryPage(
  baseQuery: any,
  pageSize: number,
  cursorDocId: string | null
): Promise<{ docs: any[]; paginationSupported: boolean }> {
  let q = baseQuery;
  const supportsOrderBy = typeof q?.orderBy === "function";
  const supportsStartAfter = typeof q?.startAfter === "function";
  const paginationSupported = supportsOrderBy && supportsStartAfter;

  if (paginationSupported) {
    q = q.orderBy("__name__");
    if (cursorDocId) {
      q = q.startAfter(cursorDocId);
    }
  }
  if (typeof q?.limit === "function") {
    q = q.limit(pageSize);
  }

  const snap = await q.get();
  const docs = Array.isArray(snap?.docs) ? snap.docs : [];
  return { docs, paginationSupported };
}

export interface ProcessSmsQueueOptions {
  db: any;
  env?: Record<string, string | undefined>;
  twilioFactory?: (sid: string, token: string) => {
    messages: { create: (payload: { body: string; from: string; to: string }) => Promise<{ sid: string; status?: string }> };
  };
  maintenanceActive?: boolean;
}

export async function processSmsQueueCommand(
  options: ProcessSmsQueueOptions
): Promise<CronWorkerRunSummary> {
  const { db, env = process.env, twilioFactory, maintenanceActive = false } = options;

  if (!db) {
    return {
      worker: "sms_queue",
      status: "skipped",
      executedCount: 0,
      skippedCount: 1,
      failedCount: 0,
      errors: [],
      reason: "database_unavailable",
    };
  }

  if (maintenanceActive) {
    return {
      worker: "sms_queue",
      status: "skipped",
      executedCount: 0,
      skippedCount: 1,
      failedCount: 0,
      errors: [],
      reason: "maintenance_mode_active",
    };
  }

  const configured = isTwilioSmsConfigured(env);
  const twilioClient =
    configured && twilioFactory
      ? twilioFactory(env.TWILIO_ACCOUNT_SID!.trim(), env.TWILIO_AUTH_TOKEN!.trim())
      : null;

  let executedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const errors: string[] = [];

  try {
    const queueSnap = await db.collection("sms_queue").where("status", "==", "pending").limit(50).get();
    const docs = queueSnap?.docs || [];
    if (docs.length === 0) {
      return {
        worker: "sms_queue",
        status: "executed",
        executedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        errors: [],
        details: { twilioConfigured: configured },
      };
    }

    let suppressFreeSmsAlerts = false;
    try {
      const globalSnap = await db.collection("platform_config").doc("global").get();
      const hasGlobal = typeof globalSnap?.exists === "function" ? globalSnap.exists() : Boolean(globalSnap?.exists);
      const globalData = hasGlobal
        ? (typeof globalSnap.data === "function" ? globalSnap.data() : globalSnap.data) || {}
        : {};
      suppressFreeSmsAlerts = resolveEffectiveMonetizationPolicy(globalData).suppressFreeSmsAlerts;
    } catch {
      suppressFreeSmsAlerts = false;
    }

    for (const docSnap of docs) {
      const data = (typeof docSnap.data === "function" ? docSnap.data() : docSnap.data) || {};
      if (!data.to || !data.body) {
        await docSnap.ref.update({
          status: "failed",
          error: "Missing to or body",
          processedAt: serverTimestampOrIso(),
        });
        failedCount++;
        errors.push(`sms:${docSnap.id}: missing to or body`);
        continue;
      }

      const isPaidOrEmergencySms = Boolean(
        data.isPaidBoost ||
          data.isEmergency ||
          String(data.priority || "").toLowerCase() === "emergency" ||
          String(data.category || "").toLowerCase() === "emergency_boost" ||
          String(data.eventType || "").toLowerCase().includes("emergency")
      );
      if (suppressFreeSmsAlerts && !isPaidOrEmergencySms) {
        await docSnap.ref.update({
          status: "skipped_launch_cost_shield",
          providerStatus: "suppressed_free_sms",
          processedAt: serverTimestampOrIso(),
        });
        skippedCount++;
        continue;
      }

      if (!configured || !twilioClient) {
        await docSnap.ref.update({
          status: "failed_unconfigured",
          providerStatus: "skipped_no_provider",
          error:
            "Twilio SMS provider is not configured (requires TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER).",
          processedAt: serverTimestampOrIso(),
        });
        skippedCount++;
        continue;
      }

      try {
        const msg = await twilioClient.messages.create({
          body: String(data.body),
          from: env.TWILIO_PHONE_NUMBER!.trim(),
          to: String(data.to).trim(),
        });
        await docSnap.ref.update({
          status: "sent",
          providerStatus: msg?.status || "queued",
          sentAt: serverTimestampOrIso(),
          twilioSid: msg?.sid || "",
        });
        executedCount++;
      } catch (err: any) {
        const errMsg = err?.message || String(err);
        await docSnap.ref.update({
          status: "failed",
          providerStatus: "provider_error",
          error: errMsg,
          failedAt: serverTimestampOrIso(),
        });
        failedCount++;
        errors.push(`sms:${docSnap.id}: ${errMsg}`);
      }
    }

    const status: CronWorkerRunSummary["status"] =
      failedCount > 0 && executedCount === 0
        ? "failed"
        : failedCount > 0
        ? "partial"
        : executedCount === 0 && skippedCount > 0
        ? "skipped"
        : "executed";

    return {
      worker: "sms_queue",
      status,
      executedCount,
      skippedCount,
      failedCount,
      errors,
      reason: !configured && skippedCount > 0 ? "skipped_no_provider" : undefined,
      details: { twilioConfigured: configured },
    };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    return {
      worker: "sms_queue",
      status: "failed",
      executedCount,
      skippedCount,
      failedCount: failedCount + 1,
      errors: [...errors, errMsg],
      reason: "sms_queue_worker_error",
    };
  }
}

export async function runConsultancyRecurringSessionCreatorCommand(
  db: any,
  options: {
    maintenanceActive?: boolean;
    nowMs?: number;
    pageSize?: number;
    maxPagesPerRun?: number;
    isFenced?: () => boolean;
  } = {}
): Promise<CronWorkerRunSummary> {
  const {
    maintenanceActive = false,
    nowMs = Date.now(),
    pageSize = 100,
    maxPagesPerRun = 20,
    isFenced,
  } = options;

  if (!db) {
    return {
      worker: "recurring_sessions",
      status: "skipped",
      executedCount: 0,
      skippedCount: 1,
      failedCount: 0,
      errors: [],
      reason: "database_unavailable",
    };
  }
  if (maintenanceActive) {
    return {
      worker: "recurring_sessions",
      status: "skipped",
      executedCount: 0,
      skippedCount: 1,
      failedCount: 0,
      errors: [],
      reason: "maintenance_mode_active",
    };
  }

  let executedCount = 0;
  let skippedCount = 0;
  let repairedCount = 0;
  let failedCount = 0;
  let inspectedEvents = 0;
  let pagesProcessed = 0;
  const errors: string[] = [];
  const nowIso = new Date(nowMs).toISOString();
  const horizonMs = nowMs + 7 * 24 * 60 * 60 * 1000;

  try {
    let cursorDocId = await readCronCursor(db, "recurring_sessions");
    let hasMore = false;

    for (let page = 0; page < maxPagesPerRun; page++) {
      if (isFenced?.()) {
        hasMore = true;
        break;
      }

      const baseQuery = db.collection("calendarEvents").where("isRecurring", "==", true);
      const { docs, paginationSupported } = await fetchPaginatedQueryPage(baseQuery, pageSize, cursorDocId);
      pagesProcessed++;

      if (docs.length === 0) {
        cursorDocId = null;
        hasMore = false;
        break;
      }

      for (const docSnap of docs) {
        if (isFenced?.()) {
          hasMore = true;
          break;
        }
        inspectedEvents++;
        const ev = (typeof docSnap.data === "function" ? docSnap.data() : docSnap.data) || {};
        if (ev.status === "cancelled" || ev.recurrenceActive === false) {
          skippedCount++;
          cursorDocId = docSnap.id;
          continue;
        }

        const baseMs = parseTimestampMs(ev.nextOccurrenceAt || ev.startTime || ev.date || "");
        if (!baseMs || baseMs > horizonMs) {
          skippedCount++;
          cursorDocId = docSnap.id;
          continue;
        }

        try {
          const scheduleOpts: RecurrenceScheduleOptions = {
            recurrenceFrequency: ev.recurrenceFrequency,
            recurrenceIntervalDays: ev.recurrenceIntervalDays,
            timeZone: ev.timeZone || DEFAULT_RECURRENCE_TIMEZONE,
            anchorDayOfMonth: ev.anchorDayOfMonth,
          };

          let occurrenceMs = baseMs;
          let dateKey: string;
          let resolvedTimeZone = resolveValidTimeZone(scheduleOpts.timeZone);
          let anchorDayOfMonth = scheduleOpts.anchorDayOfMonth;

          if (baseMs < nowMs) {
            const advanced = computeNextRecurrenceSchedule(baseMs, scheduleOpts);
            occurrenceMs = advanced.nextOccurrenceMs;
            dateKey = advanced.dateKey;
            resolvedTimeZone = advanced.timeZone;
            anchorDayOfMonth = advanced.anchorDayOfMonth;
          } else {
            const wall = getZonedWallClock(occurrenceMs, resolvedTimeZone);
            dateKey = `${String(wall.year).padStart(4, "0")}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
            if (!anchorDayOfMonth && String(ev.recurrenceFrequency || "").toLowerCase() === "monthly") {
              anchorDayOfMonth = wall.day;
            }
          }

          const occurrenceIso = new Date(occurrenceMs).toISOString();
          const nextFollowing = computeNextRecurrenceSchedule(occurrenceMs, {
            ...scheduleOpts,
            timeZone: resolvedTimeZone,
            anchorDayOfMonth,
          });
          const childId = `rec_${docSnap.id}_${dateKey}`;
          const childRef = db.collection("calendarEvents").doc(childId);

          type TxOutcome =
            | { type: "executed" }
            | { type: "repaired" }
            | { type: "skipped" }
            | { type: "collision"; childId: string; ownerParentId: string };

          const runAtomic = async (): Promise<TxOutcome> => {
            if (typeof db.runTransaction === "function") {
              return await db.runTransaction(async (tx: any): Promise<TxOutcome> => {
                const [freshParentSnap, existingChildSnap] = await Promise.all([
                  tx.get(docSnap.ref),
                  tx.get(childRef),
                ]);
                const parentExists =
                  typeof freshParentSnap?.exists === "function"
                    ? freshParentSnap.exists()
                    : Boolean(freshParentSnap?.exists);
                if (!parentExists) {
                  return { type: "skipped" };
                }
                const freshEv =
                  (typeof freshParentSnap.data === "function"
                    ? freshParentSnap.data()
                    : freshParentSnap.data) || {};
                if (freshEv.status === "cancelled" || freshEv.recurrenceActive === false) {
                  return { type: "skipped" };
                }

                const childExists =
                  typeof existingChildSnap?.exists === "function"
                    ? existingChildSnap.exists()
                    : Boolean(existingChildSnap?.exists);

                if (childExists) {
                  const childData =
                    (typeof existingChildSnap.data === "function"
                      ? existingChildSnap.data()
                      : existingChildSnap.data) || {};
                  if (childData.parentEventId === docSnap.id) {
                    const currentNextMs = parseTimestampMs(freshEv.nextOccurrenceAt);
                    if (!currentNextMs || currentNextMs <= occurrenceMs) {
                      tx.set(
                        docSnap.ref,
                        {
                          nextOccurrenceAt: nextFollowing.nextOccurrenceIso,
                          timeZone: resolvedTimeZone,
                          ...(anchorDayOfMonth ? { anchorDayOfMonth } : {}),
                          lastRepairedAt: nowIso,
                        },
                        { merge: true }
                      );
                      return { type: "repaired" };
                    }
                    return { type: "skipped" };
                  }

                  tx.set(
                    docSnap.ref,
                    {
                      recurrenceCollisionDetected: true,
                      recurrenceCollisionChildId: childId,
                      recurrenceCollisionOwnerParentId: childData.parentEventId || null,
                      recurrenceCollisionAt: nowIso,
                    },
                    { merge: true }
                  );
                  return {
                    type: "collision",
                    childId,
                    ownerParentId: String(childData.parentEventId || "unknown"),
                  };
                }

                tx.set(childRef, {
                  parentEventId: docSnap.id,
                  consultantId: freshEv.consultantId || freshEv.traderId || freshEv.userId || null,
                  clientId: freshEv.clientId || null,
                  title: freshEv.title || "Recurring Consultancy Session",
                  startTime: occurrenceIso,
                  timeZone: resolvedTimeZone,
                  durationMinutes: Number(freshEv.durationMinutes) || 60,
                  isRecurring: false,
                  generatedFromRecurrence: true,
                  status: "scheduled",
                  createdAt: serverTimestampOrIso(),
                });

                tx.set(
                  docSnap.ref,
                  {
                    lastGeneratedAt: nowIso,
                    nextOccurrenceAt: nextFollowing.nextOccurrenceIso,
                    timeZone: resolvedTimeZone,
                    ...(anchorDayOfMonth ? { anchorDayOfMonth } : {}),
                    recurrenceCollisionDetected: false,
                  },
                  { merge: true }
                );

                return { type: "executed" };
              });
            }

            const existingChild = await childRef.get();
            const childExists =
              typeof existingChild?.exists === "function"
                ? existingChild.exists()
                : Boolean(existingChild?.exists);
            if (childExists) {
              const childData =
                (typeof existingChild.data === "function" ? existingChild.data() : existingChild.data) || {};
              if (childData.parentEventId === docSnap.id) {
                const currentNextMs = parseTimestampMs(ev.nextOccurrenceAt);
                if (!currentNextMs || currentNextMs <= occurrenceMs) {
                  await docSnap.ref.set(
                    {
                      nextOccurrenceAt: nextFollowing.nextOccurrenceIso,
                      timeZone: resolvedTimeZone,
                      ...(anchorDayOfMonth ? { anchorDayOfMonth } : {}),
                      lastRepairedAt: nowIso,
                    },
                    { merge: true }
                  );
                  return { type: "repaired" };
                }
                return { type: "skipped" };
              }
              await docSnap.ref.set(
                {
                  recurrenceCollisionDetected: true,
                  recurrenceCollisionChildId: childId,
                  recurrenceCollisionOwnerParentId: childData.parentEventId || null,
                  recurrenceCollisionAt: nowIso,
                },
                { merge: true }
              );
              return {
                type: "collision",
                childId,
                ownerParentId: String(childData.parentEventId || "unknown"),
              };
            }

            await childRef.set({
              parentEventId: docSnap.id,
              consultantId: ev.consultantId || ev.traderId || ev.userId || null,
              clientId: ev.clientId || null,
              title: ev.title || "Recurring Consultancy Session",
              startTime: occurrenceIso,
              timeZone: resolvedTimeZone,
              durationMinutes: Number(ev.durationMinutes) || 60,
              isRecurring: false,
              generatedFromRecurrence: true,
              status: "scheduled",
              createdAt: serverTimestampOrIso(),
            });

            await docSnap.ref.set(
              {
                lastGeneratedAt: nowIso,
                nextOccurrenceAt: nextFollowing.nextOccurrenceIso,
                timeZone: resolvedTimeZone,
                ...(anchorDayOfMonth ? { anchorDayOfMonth } : {}),
                recurrenceCollisionDetected: false,
              },
              { merge: true }
            );
            return { type: "executed" };
          };

          const outcome = await runAtomic();
          if (outcome.type === "executed") {
            executedCount++;
          } else if (outcome.type === "repaired") {
            repairedCount++;
            skippedCount++;
          } else if (outcome.type === "collision") {
            failedCount++;
            errors.push(
              `recurring_event:${docSnap.id}: foreign_child_collision (${outcome.childId} belongs to ${outcome.ownerParentId})`
            );
          } else {
            skippedCount++;
          }
        } catch (itemErr: any) {
          failedCount++;
          errors.push(`recurring_event:${docSnap.id}: ${itemErr?.message || String(itemErr)}`);
        }

        cursorDocId = docSnap.id;
      }

      if (!paginationSupported || docs.length < pageSize) {
        cursorDocId = null;
        hasMore = false;
        break;
      }
      hasMore = true;
    }

    await writeCronCursor(db, "recurring_sessions", hasMore ? cursorDocId : null, nowIso);

    const status: CronWorkerRunSummary["status"] =
      failedCount > 0 && executedCount === 0
        ? "failed"
        : failedCount > 0
        ? "partial"
        : "executed";

    return {
      worker: "recurring_sessions",
      status,
      executedCount,
      skippedCount,
      failedCount,
      errors,
      details: {
        inspectedEvents,
        repairedCount,
        pagesProcessed,
        hasMore,
        nextCursor: hasMore ? cursorDocId : null,
      },
    };
  } catch (err: any) {
    return {
      worker: "recurring_sessions",
      status: "failed",
      executedCount,
      skippedCount,
      failedCount: failedCount + 1,
      errors: [...errors, err?.message || String(err)],
      reason: "recurring_sessions_worker_error",
    };
  }
}

export async function runConsultancyScoreRecalculatorCommand(
  db: any,
  options: {
    maintenanceActive?: boolean;
    nowMs?: number;
    pageSize?: number;
    maxPagesPerRun?: number;
    isFenced?: () => boolean;
  } = {}
): Promise<CronWorkerRunSummary> {
  const {
    maintenanceActive = false,
    nowMs = Date.now(),
    pageSize = 100,
    maxPagesPerRun = 20,
    isFenced,
  } = options;

  if (!db) {
    return {
      worker: "match_scores",
      status: "skipped",
      executedCount: 0,
      skippedCount: 1,
      failedCount: 0,
      errors: [],
      reason: "database_unavailable",
    };
  }
  if (maintenanceActive) {
    return {
      worker: "match_scores",
      status: "skipped",
      executedCount: 0,
      skippedCount: 1,
      failedCount: 0,
      errors: [],
      reason: "maintenance_mode_active",
    };
  }

  let executedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let inspectedConsultants = 0;
  let pagesProcessed = 0;
  const errors: string[] = [];
  const nowIso = new Date(nowMs).toISOString();

  try {
    let cursorDocId = await readCronCursor(db, "match_scores");
    let hasMore = false;

    for (let page = 0; page < maxPagesPerRun; page++) {
      if (isFenced?.()) {
        hasMore = true;
        break;
      }

      const baseQuery = db.collection("users").where("role", "==", "consultant");
      const { docs, paginationSupported } = await fetchPaginatedQueryPage(baseQuery, pageSize, cursorDocId);
      pagesProcessed++;

      if (docs.length === 0) {
        cursorDocId = null;
        hasMore = false;
        break;
      }

      for (const docSnap of docs) {
        if (isFenced?.()) {
          hasMore = true;
          break;
        }
        inspectedConsultants++;
        const u = (typeof docSnap.data === "function" ? docSnap.data() : docSnap.data) || {};
        if (u.suspended === true || u.status === "suspended") {
          skippedCount++;
          cursorDocId = docSnap.id;
          continue;
        }

        try {
          const rating = Math.max(0, Math.min(5, Number(u.rating) || 0));
          const reviewCount = Math.max(0, Number(u.reviewCount || u.completedSessions) || 0);
          const verifiedBonus = u.idVerified === true || u.verified === true ? 20 : 0;
          const responseRate = parseConsultantResponseRate(u.responseRate);

          const computedScore = Math.min(
            100,
            Math.round(
              (rating / 5) * 45 +
                Math.min(20, reviewCount * 2) +
                verifiedBonus +
                (responseRate / 100) * 15
            )
          );

          await docSnap.ref.set(
            {
              consultancyMatchScore: computedScore,
              consultancyScoreUpdatedAt: nowIso,
            },
            { merge: true }
          );
          executedCount++;
        } catch (itemErr: any) {
          failedCount++;
          errors.push(`consultant:${docSnap.id}: ${itemErr?.message || String(itemErr)}`);
        }

        cursorDocId = docSnap.id;
      }

      if (!paginationSupported || docs.length < pageSize) {
        cursorDocId = null;
        hasMore = false;
        break;
      }
      hasMore = true;
    }

    await writeCronCursor(db, "match_scores", hasMore ? cursorDocId : null, nowIso);

    const status: CronWorkerRunSummary["status"] =
      failedCount > 0 && executedCount === 0
        ? "failed"
        : failedCount > 0
        ? "partial"
        : "executed";

    return {
      worker: "match_scores",
      status,
      executedCount,
      skippedCount,
      failedCount,
      errors,
      details: {
        inspectedConsultants,
        pagesProcessed,
        hasMore,
        nextCursor: hasMore ? cursorDocId : null,
      },
    };
  } catch (err: any) {
    return {
      worker: "match_scores",
      status: "failed",
      executedCount,
      skippedCount,
      failedCount: failedCount + 1,
      errors: [...errors, err?.message || String(err)],
      reason: "match_scores_worker_error",
    };
  }
}

export function buildCronDispatchResponse(
  jobName: string,
  leaseOutcome: {
    acquired: boolean;
    fencedOut: boolean;
    reason?: string;
    result?: CronWorkerRunSummary | any;
  }
): { httpStatus: number; body: Record<string, any> } {
  const timestamp = new Date().toISOString();

  if (!leaseOutcome.acquired) {
    return {
      httpStatus: 200,
      body: {
        success: false,
        executed: false,
        job: jobName,
        status: "skipped",
        executedCount: 0,
        skippedCount: 1,
        failedCount: 0,
        errors: [],
        reason: leaseOutcome.reason || "lock_not_acquired",
        timestamp,
      },
    };
  }

  const workerResult = leaseOutcome.result;
  if (workerResult && typeof workerResult === "object" && "status" in workerResult && "executedCount" in workerResult) {
    const summary = workerResult as CronWorkerRunSummary;
    const isFailed = summary.status === "failed";
    const isSkipped = summary.status === "skipped";
    const isPartial = summary.status === "partial";

    return {
      httpStatus: isFailed ? 500 : isPartial ? 207 : 200,
      body: {
        success: !isFailed && !isSkipped,
        executed: !isFailed && !isSkipped,
        job: jobName,
        status: summary.status,
        fencedOut: leaseOutcome.fencedOut,
        executedCount: summary.executedCount,
        skippedCount: summary.skippedCount,
        failedCount: summary.failedCount,
        errors: summary.errors || [],
        reason: summary.reason,
        details: summary.details,
        timestamp,
      },
    };
  }

  if (workerResult && typeof workerResult === "object" && "success" in workerResult) {
    const failed = workerResult.success === false;
    const paused = workerResult.pausedByMaintenance === true;
    const failedCount = Number(workerResult.failedCount) || (failed ? 1 : 0);
    const executedCount = Number(workerResult.processedCount ?? workerResult.processed ?? workerResult.reconciled ?? 0);
    const skippedCount = Number(workerResult.skippedCount ?? (paused ? 1 : 0));
    const errors = workerResult.error ? [String(workerResult.error)] : [];

    return {
      httpStatus: failed && !paused ? 500 : failedCount > 0 && executedCount > 0 ? 207 : 200,
      body: {
        success: !failed && !paused,
        executed: !failed && !paused,
        job: jobName,
        status: paused ? "skipped" : failed ? "failed" : failedCount > 0 ? "partial" : "executed",
        fencedOut: leaseOutcome.fencedOut,
        executedCount,
        skippedCount,
        failedCount,
        errors,
        details: workerResult,
        timestamp,
      },
    };
  }

  return {
    httpStatus: 200,
    body: {
      success: !leaseOutcome.fencedOut,
      executed: true,
      job: jobName,
      status: leaseOutcome.fencedOut ? "partial" : "executed",
      fencedOut: leaseOutcome.fencedOut,
      executedCount: 1,
      skippedCount: 0,
      failedCount: 0,
      errors: [],
      details: workerResult,
      timestamp,
    },
  };
}

export async function fetchPostcodeWithTimeout(
  formattedPostcode: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = 5000
): Promise<{ status: number; ok: boolean; data: any }> {
  const encoded = encodeURIComponent(formattedPostcode);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(`https://api.postcodes.io/postcodes/${encoded}`, {
      signal: controller.signal,
    });

    const data = await new Promise<any>((resolve, reject) => {
      if (controller.signal.aborted) {
        const abortErr = new Error("The operation was aborted");
        abortErr.name = "AbortError";
        return reject(abortErr);
      }
      const onAbort = () => {
        const abortErr = new Error("The operation was aborted");
        abortErr.name = "AbortError";
        reject(abortErr);
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(response.json())
        .then((parsed) => {
          controller.signal.removeEventListener("abort", onAbort);
          resolve(parsed);
        })
        .catch((err) => {
          controller.signal.removeEventListener("abort", onAbort);
          reject(err);
        });
    });

    return {
      status: response.status,
      ok: response.ok,
      data,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function publishMatureCoolingOffReviewsCommand(
  db: any,
  options: {
    maintenanceActive?: boolean;
    nowMs?: number;
    limit?: number;
    maxPagesPerRun?: number;
    isFenced?: () => boolean;
  } = {}
): Promise<CronWorkerRunSummary> {
  const {
    maintenanceActive = false,
    nowMs = Date.now(),
    limit = 100,
    maxPagesPerRun = 20,
    isFenced,
  } = options;

  if (!db) {
    return {
      worker: "cooling_off_reviews",
      status: "skipped",
      executedCount: 0,
      skippedCount: 1,
      failedCount: 0,
      errors: [],
      reason: "database_unavailable",
    };
  }
  if (maintenanceActive) {
    return {
      worker: "cooling_off_reviews",
      status: "skipped",
      executedCount: 0,
      skippedCount: 1,
      failedCount: 0,
      errors: [],
      reason: "maintenance_mode_active",
    };
  }

  let executedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let inspectedReviews = 0;
  let pagesProcessed = 0;
  const errors: string[] = [];
  const nowIso = new Date(nowMs).toISOString();

  try {
    let cursorDocId = await readCronCursor(db, "cooling_off_reviews");
    let hasMore = false;

    for (let page = 0; page < maxPagesPerRun; page++) {
      if (isFenced?.()) {
        hasMore = true;
        break;
      }

      const baseQuery = db.collection("reviews").where("status", "==", "cooling_off");
      const { docs, paginationSupported } = await fetchPaginatedQueryPage(baseQuery, limit, cursorDocId);
      pagesProcessed++;

      if (docs.length === 0) {
        cursorDocId = null;
        hasMore = false;
        break;
      }

      for (const reviewDoc of docs) {
        if (isFenced?.()) {
          hasMore = true;
          break;
        }
        inspectedReviews++;
        const review = (typeof reviewDoc.data === "function" ? reviewDoc.data() : reviewDoc.data) || {};
        const publishAtMs = parseTimestampMs(review.publishAt);
        if (review.isHidden === true || !publishAtMs || publishAtMs > nowMs) {
          skippedCount++;
          cursorDocId = reviewDoc.id;
          continue;
        }

        const initialRevieweeId = String(
          review.revieweeId || review.targetId || review.tradespersonId || ""
        ).trim();

        try {
          const txOutcome: "published" | "skipped" = await db.runTransaction(
            async (tx: any): Promise<"published" | "skipped"> => {
              const rRef = db.collection("reviews").doc(reviewDoc.id);
              const freshReviewSnap = await tx.get(rRef);

              const freshExists =
                typeof freshReviewSnap?.exists === "function"
                  ? freshReviewSnap.exists()
                  : Boolean(freshReviewSnap?.exists);
              if (!freshExists) return "skipped";

              const freshReview =
                (typeof freshReviewSnap.data === "function"
                  ? freshReviewSnap.data()
                  : freshReviewSnap.data) || {};

              const freshPublishAtMs = parseTimestampMs(freshReview.publishAt);
              if (
                freshReview.status !== "cooling_off" ||
                freshReview.isHidden === true ||
                !freshPublishAtMs ||
                freshPublishAtMs > nowMs
              ) {
                return "skipped";
              }

              const revieweeId = String(
                freshReview.revieweeId ||
                  freshReview.targetId ||
                  freshReview.tradespersonId ||
                  initialRevieweeId ||
                  ""
              ).trim();
              const reviewType =
                freshReview.type === "homeowner_review" ? "homeowner_review" : "tradesperson_review";
              const numRating = Number(freshReview.rating);

              const uRef = revieweeId ? db.collection("users").doc(revieweeId) : null;
              const pRef = revieweeId ? db.collection("public_profiles").doc(revieweeId) : null;

              const [userSnap, pubSnap] = await Promise.all([
                uRef ? tx.get(uRef) : Promise.resolve(null),
                pRef ? tx.get(pRef) : Promise.resolve(null),
              ]);

              tx.update(rRef, {
                status: "published",
                publishedAt: nowIso,
                updatedAt: nowIso,
              });

              if (revieweeId && Number.isFinite(numRating) && numRating >= 1 && numRating <= 5) {
                const userExists = userSnap
                  ? typeof userSnap.exists === "function"
                    ? userSnap.exists()
                    : Boolean(userSnap.exists)
                  : false;
                const pubExists = pubSnap
                  ? typeof pubSnap.exists === "function"
                    ? pubSnap.exists()
                    : Boolean(pubSnap.exists)
                  : false;
                const userData = userExists
                  ? (typeof userSnap.data === "function" ? userSnap.data() : userSnap.data) || {}
                  : {};

                if (reviewType === "tradesperson_review") {
                  const currRating = Number(userData.rating) || 0;
                  const currTotal = Number(userData.totalReviews) || 0;
                  const currRecs = Number(userData.totalRecommendations) || 0;
                  const nextTotal = currTotal + 1;
                  const nextRating = Number((((currRating * currTotal) + numRating) / nextTotal).toFixed(2));
                  const nextRecs = freshReview.recommended === true ? currRecs + 1 : currRecs;
                  const patch = {
                    rating: nextRating,
                    totalReviews: nextTotal,
                    totalRecommendations: nextRecs,
                    updatedAt: nowIso,
                  };
                  if (userExists && uRef) tx.update(uRef, patch);
                  if (pubExists && pRef) tx.update(pRef, patch);
                } else {
                  const currRating = Number(userData.homeownerRating) || 0;
                  const currTotal = Number(userData.totalHomeownerReviews) || 0;
                  const nextTotal = currTotal + 1;
                  const nextRating = Number((((currRating * currTotal) + numRating) / nextTotal).toFixed(2));
                  const patch = {
                    homeownerRating: nextRating,
                    totalHomeownerReviews: nextTotal,
                    updatedAt: nowIso,
                  };
                  if (userExists && uRef) tx.update(uRef, patch);
                  if (pubExists && pRef) tx.update(pRef, patch);
                }

                tx.set(
                  db.collection("notifications").doc(`review_pub_${reviewDoc.id}_${revieweeId}`),
                  {
                    userId: revieweeId,
                    title: "Review Published",
                    message: `A ${numRating}-star review from a completed job has finished its 14-day review window and is now published.`,
                    type: "system",
                    read: false,
                    jobId: freshReview.jobId || null,
                    link: freshReview.jobId ? `/job/${freshReview.jobId}` : "/profile",
                    createdAt: nowIso,
                  },
                  { merge: true }
                );
              }

              return "published";
            }
          );

          if (txOutcome === "published") {
            executedCount++;
          } else {
            skippedCount++;
          }
        } catch (itemErr: any) {
          failedCount++;
          errors.push(`review:${reviewDoc.id}: ${itemErr?.message || String(itemErr)}`);
        }

        cursorDocId = reviewDoc.id;
      }

      if (!paginationSupported || docs.length < limit) {
        cursorDocId = null;
        hasMore = false;
        break;
      }
      hasMore = true;
    }

    await writeCronCursor(db, "cooling_off_reviews", hasMore ? cursorDocId : null, nowIso);

    const status: CronWorkerRunSummary["status"] =
      failedCount > 0 && executedCount === 0
        ? "failed"
        : failedCount > 0
          ? "partial"
          : "executed";

    return {
      worker: "cooling_off_reviews",
      status,
      executedCount,
      skippedCount,
      failedCount,
      errors,
      details: {
        inspectedReviews,
        pagesProcessed,
        hasMore,
        nextCursor: hasMore ? cursorDocId : null,
      },
    };
  } catch (err: any) {
    return {
      worker: "cooling_off_reviews",
      status: "failed",
      executedCount,
      skippedCount,
      failedCount: failedCount + 1,
      errors: [...errors, err?.message || String(err)],
      reason: "cooling_off_reviews_worker_error",
    };
  }
}
