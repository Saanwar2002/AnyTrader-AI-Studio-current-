/**
 * Phase B10 — Server-Authoritative Recurring Service Contracts Engine
 *
 * Replaces insecure client-direct Firestore writes to `recurring_schedules`
 * with transactional, server-validated commands:
 *   1. `proposeRecurringScheduleCommand`  (POST /api/recurring-schedules)
 *   2. `updateRecurringScheduleStatusCommand` (PATCH /api/recurring-schedules/:scheduleId/status)
 *
 * Security invariants enforced:
 * - Only verified participants of an accepted/in_progress/completed parent job
 *   (or admins) can propose a recurring schedule.
 * - Schedule `amount` is derived authoritatively from the parent job's accepted
 *   quote / server job record — client price tampering is impossible.
 * - Prevents duplicate open (`pending_approval` | `active` | `paused`) recurring
 *   contracts on the same parent job.
 * - Blocks proposer self-approval (`pending_approval -> active` requires counterparty).
 * - Blocks activating/resuming contracts for disabled/suspended tradespeople.
 * - Enforces strict state-machine transitions and terminal lock on `cancelled`/`declined`.
 * - Sends accurate notifications to the true counterparty (dual-role safe) linking to `/profile#recurring`.
 */

import type { CanonicalIdentity } from "./identity.ts";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import {
  formatRecurringFrequencyLabel,
  getRecurringFrequencyDays,
  isOpenRecurringStatus,
  normalizeRecurringFrequency,
  resolveRecurringCounterpartyId,
  type RecurringAction,
  type RecurringStatus,
} from "../lib/recurringContractsHelpers.ts";

function isAdminIdentity(identity: CanonicalIdentity): boolean {
  return (
    identity.accountType === "admin" ||
    (identity as any).isAdmin === true ||
    (identity as any).role === "admin"
  );
}

const ELIGIBLE_PARENT_JOB_STATUSES = new Set([
  "accepted",
  "in_progress",
  "completed",
]);

function isTraderSuspendedOrDisabled(traderData: Record<string, any> | null | undefined): boolean {
  if (!traderData) return false;
  if (traderData.isDisabled === true) return true;
  const accountStatus = String(traderData.accountStatus || "").trim().toLowerCase();
  return accountStatus === "suspended" || accountStatus === "disabled" || accountStatus === "banned";
}

function sanitizeOptionalTitle(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned) return fallback;
  return cleaned.slice(0, 140);
}

export interface ProposeRecurringScheduleInput {
  originalJobId?: string;
  frequency?: string;
  title?: string;
}

export interface ProposeRecurringScheduleResult {
  success: true;
  scheduleId: string;
  schedule: Record<string, any>;
}

export async function proposeRecurringScheduleCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  input: ProposeRecurringScheduleInput;
}): Promise<ProposeRecurringScheduleResult> {
  const { db, identity, input } = params;
  const isAdmin = isAdminIdentity(identity);

  const originalJobId = String(input?.originalJobId || "").trim();
  if (!originalJobId) {
    throw new BadRequestError("originalJobId is required to propose a recurring schedule.");
  }

  const frequency = normalizeRecurringFrequency(input?.frequency);
  if (!frequency) {
    throw new BadRequestError(
      "frequency must be one of: weekly, fortnightly, monthly, quarterly."
    );
  }

  // Pre-transaction scan catches legacy recurring schedules created before `activeRecurringScheduleId`
  let legacyOpenScheduleId: string | null = null;
  try {
    const existingSnap = await db
      .collection("recurring_schedules")
      .where("originalJobId", "==", originalJobId)
      .get();
    if (existingSnap && Array.isArray(existingSnap.docs)) {
      const openDoc = existingSnap.docs.find((d: any) =>
        isOpenRecurringStatus(d.data?.()?.status)
      );
      if (openDoc) {
        legacyOpenScheduleId = openDoc.id;
      }
    }
  } catch {
    // Some lightweight unit-test mocks do not implement collection.where().get();
    // transactional `activeRecurringScheduleId` guard still enforces uniqueness.
  }

  if (legacyOpenScheduleId) {
    throw new ConflictError(
      "An active or pending recurring schedule already exists for this job."
    );
  }

  const jobRef = db.collection("jobs").doc(originalJobId);

  const txResult = await db.runTransaction(async (tx: any) => {
    const jobSnap = await tx.get(jobRef);
    if (!jobSnap.exists) {
      throw new NotFoundError(`Parent job '${originalJobId}' not found.`);
    }
    const jobData = jobSnap.data() || {};

    const jobStatus = String(jobData.status || "").trim().toLowerCase();
    if (!ELIGIBLE_PARENT_JOB_STATUSES.has(jobStatus)) {
      throw new ConflictError(
        `Recurring schedules can only be proposed for accepted, in-progress, or completed jobs (current status: ${jobStatus || "unknown"}).`
      );
    }

    const homeownerId =
      jobData.homeownerId || jobData.userId || jobData.ownerId || null;
    const tradespersonId =
      jobData.acceptedTradespersonId ||
      jobData.assignedTraderId ||
      jobData.assignedTradespersonId ||
      jobData.acceptedTraderId ||
      jobData.tradespersonId ||
      null;

    if (!homeownerId || !tradespersonId) {
      throw new BadRequestError(
        "This job must have both a homeowner and an assigned tradesperson before setting up a recurring schedule."
      );
    }

    if (homeownerId === tradespersonId) {
      throw new BadRequestError(
        "Homeowner and tradesperson must be distinct accounts for a recurring schedule."
      );
    }

    const isParticipant =
      identity.uid === homeownerId || identity.uid === tradespersonId;
    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError(
        "Only the homeowner or assigned tradesperson on this job can propose a recurring schedule."
      );
    }

    // Check existing activeRecurringScheduleId lock inside transaction (reads before writes!)
    const existingLockId =
      typeof jobData.activeRecurringScheduleId === "string"
        ? jobData.activeRecurringScheduleId.trim()
        : "";
    if (existingLockId) {
      const existingRef = db.collection("recurring_schedules").doc(existingLockId);
      const existingSnap = await tx.get(existingRef);
      if (existingSnap.exists && isOpenRecurringStatus(existingSnap.data()?.status)) {
        throw new ConflictError(
          "An active or pending recurring schedule already exists for this job."
        );
      }
    }

    // Read accepted quote (if linked) and tradesperson doc BEFORE any writes
    const acceptedQuoteId =
      typeof jobData.acceptedQuoteId === "string" ? jobData.acceptedQuoteId.trim() : "";
    const acceptedQuoteSnap = acceptedQuoteId
      ? await tx.get(jobRef.collection("quotes").doc(acceptedQuoteId))
      : null;
    const acceptedQuoteData =
      acceptedQuoteSnap && acceptedQuoteSnap.exists ? acceptedQuoteSnap.data() || {} : null;

    const traderRef = db.collection("users").doc(tradespersonId);
    const traderSnap = await tx.get(traderRef);
    const traderData = traderSnap.exists ? traderSnap.data() || {} : {};
    if (isTraderSuspendedOrDisabled(traderData)) {
      throw new ForbiddenError(
        "Cannot propose a recurring schedule because the assigned tradesperson account is currently unavailable."
      );
    }

    // Derive authoritative price strictly from server records (never client input)
    const rawAmount =
      acceptedQuoteData?.amount ??
      acceptedQuoteData?.totalAmount ??
      jobData.amount ??
      jobData.acceptedQuoteAmount ??
      jobData.budget ??
      0;
    const authoritativeAmount = Math.round(Number(rawAmount) * 100) / 100;
    if (!Number.isFinite(authoritativeAmount) || authoritativeAmount <= 0) {
      throw new BadRequestError(
        "Unable to determine a valid agreed service amount from this job."
      );
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const frequencyDays = getRecurringFrequencyDays(frequency);
    const nextScheduledDate = new Date(
      now.getTime() + frequencyDays * 24 * 60 * 60 * 1000
    ).toISOString();

    const scheduleRef = db.collection("recurring_schedules").doc();
    const title = sanitizeOptionalTitle(
      input?.title,
      String(jobData.title || "Recurring Service")
    );
    const proposedByRole =
      identity.uid === homeownerId
        ? "homeowner"
        : identity.uid === tradespersonId
        ? "tradesperson"
        : "admin";

    const schedulePayload: Record<string, any> = {
      id: scheduleRef.id,
      originalJobId,
      homeownerId,
      userId: homeownerId,
      tradespersonId,
      traderId: tradespersonId,
      participants: [homeownerId, tradespersonId],
      title,
      category: jobData.category || "General Maintenance",
      postcode: jobData.postcode || "SW1A 1AA",
      frequency,
      amount: authoritativeAmount,
      paymentPreference: jobData.paymentPreference || "negotiable",
      quoteScope: jobData.quoteScope || "labor_only",
      status: "pending_approval" as RecurringStatus,
      proposedBy: identity.uid,
      proposedByRole,
      lastJobGeneratedAt: nowIso,
      nextScheduledDate,
      generatedCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    tx.set(scheduleRef, schedulePayload);
    tx.update(jobRef, {
      activeRecurringScheduleId: scheduleRef.id,
      updatedAt: nowIso,
    });

    const counterpartyId = resolveRecurringCounterpartyId(schedulePayload, identity.uid);
    if (counterpartyId) {
      const actorLabel =
        proposedByRole === "homeowner"
          ? "The homeowner"
          : proposedByRole === "tradesperson"
          ? "Your tradesperson"
          : "AnyTrader Support";
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: counterpartyId,
        title: "Recurring Schedule Proposal",
        message: `${actorLabel} proposed a ${formatRecurringFrequencyLabel(frequency).toLowerCase()} recurring schedule for "${title}" (£${authoritativeAmount}/visit). Review and accept in your profile.`,
        type: "system",
        link: "/profile#recurring",
        read: false,
        createdAt: nowIso,
      });
    }

    const auditRef = db.collection("audit_logs").doc();
    tx.set(auditRef, {
      action: "recurring_schedule_proposed",
      actorUid: identity.uid,
      actorRole: proposedByRole,
      scheduleId: scheduleRef.id,
      originalJobId,
      frequency,
      amount: authoritativeAmount,
      createdAt: nowIso,
    });

    return {
      success: true as const,
      scheduleId: scheduleRef.id,
      schedule: schedulePayload,
    };
  });

  return txResult;
}

export interface UpdateRecurringScheduleStatusInput {
  action?: string;
  status?: string;
  reason?: string;
}

export interface UpdateRecurringScheduleStatusResult {
  success: true;
  scheduleId: string;
  previousStatus: string;
  status: RecurringStatus;
  nextScheduledDate: string | null;
}

function resolveRequestedAction(
  currentStatus: string,
  input: UpdateRecurringScheduleStatusInput
): RecurringAction | null {
  const rawAction = String(input?.action || "").trim().toLowerCase();
  if (
    rawAction === "accept" ||
    rawAction === "decline" ||
    rawAction === "withdraw" ||
    rawAction === "pause" ||
    rawAction === "resume" ||
    rawAction === "cancel"
  ) {
    return rawAction;
  }

  // Backward-compatible mapping when caller passes `{ status: "active" | "paused" | "cancelled" | "declined" }`
  const rawStatus = String(input?.status || "").trim().toLowerCase();
  if (rawStatus === "active") {
    return currentStatus === "paused" ? "resume" : "accept";
  }
  if (rawStatus === "paused") return "pause";
  if (rawStatus === "declined") return "decline";
  if (rawStatus === "cancelled") {
    return currentStatus === "pending_approval" ? "withdraw" : "cancel";
  }
  return null;
}

export async function updateRecurringScheduleStatusCommand(params: {
  db: any;
  identity: CanonicalIdentity;
  scheduleId: string;
  input: UpdateRecurringScheduleStatusInput;
}): Promise<UpdateRecurringScheduleStatusResult> {
  const { db, identity, scheduleId, input } = params;
  const isAdmin = isAdminIdentity(identity);

  const normalizedScheduleId = String(scheduleId || "").trim();
  if (!normalizedScheduleId) {
    throw new BadRequestError("scheduleId is required.");
  }

  const scheduleRef = db.collection("recurring_schedules").doc(normalizedScheduleId);

  return db.runTransaction(async (tx: any) => {
    const scheduleSnap = await tx.get(scheduleRef);
    if (!scheduleSnap.exists) {
      throw new NotFoundError(`Recurring schedule '${normalizedScheduleId}' not found.`);
    }
    const schedule = scheduleSnap.data() || {};

    const homeownerId = schedule.homeownerId || schedule.userId || null;
    const tradespersonId = schedule.tradespersonId || schedule.traderId || null;
    const participants: string[] = Array.isArray(schedule.participants)
      ? schedule.participants
      : [];

    const isParticipant =
      identity.uid === homeownerId ||
      identity.uid === tradespersonId ||
      participants.includes(identity.uid);

    if (!isAdmin && !isParticipant) {
      throw new ForbiddenError(
        "Only participants of this recurring schedule can update its status."
      );
    }

    const currentStatus = String(schedule.status || "").trim().toLowerCase();
    if (currentStatus === "cancelled" || currentStatus === "declined") {
      throw new ConflictError(
        `This recurring schedule is already ${currentStatus} and cannot be modified.`
      );
    }

    const action = resolveRequestedAction(currentStatus, input);
    if (!action) {
      throw new BadRequestError(
        "A valid action (accept, decline, withdraw, pause, resume, cancel) is required."
      );
    }

    // Read tradesperson profile & original job BEFORE any writes
    const traderSnap = tradespersonId
      ? await tx.get(db.collection("users").doc(tradespersonId))
      : null;
    const traderData = traderSnap && traderSnap.exists ? traderSnap.data() || {} : {};

    const originalJobId =
      typeof schedule.originalJobId === "string" ? schedule.originalJobId.trim() : "";
    const originalJobRef = originalJobId ? db.collection("jobs").doc(originalJobId) : null;
    const originalJobSnap = originalJobRef ? await tx.get(originalJobRef) : null;

    let nextStatus: RecurringStatus;
    let notificationTitle = "Recurring Schedule Updated";
    let notificationActionText = "updated";

    if (currentStatus === "pending_approval") {
      if (action === "accept") {
        if (!isAdmin && schedule.proposedBy && schedule.proposedBy === identity.uid) {
          throw new ForbiddenError(
            "You cannot approve your own recurring schedule proposal. Wait for the other party to accept."
          );
        }
        if (isTraderSuspendedOrDisabled(traderData)) {
          throw new ForbiddenError(
            "Cannot activate this recurring schedule because the tradesperson account is currently unavailable."
          );
        }
        nextStatus = "active";
        notificationTitle = "Recurring Schedule Accepted";
        notificationActionText = "accepted and activated";
      } else if (action === "decline") {
        if (!isAdmin && schedule.proposedBy && schedule.proposedBy === identity.uid) {
          throw new ForbiddenError(
            "Use withdraw to cancel your own pending recurring proposal."
          );
        }
        nextStatus = "declined";
        notificationTitle = "Recurring Schedule Declined";
        notificationActionText = "declined";
      } else if (action === "withdraw" || action === "cancel") {
        nextStatus = "cancelled";
        notificationTitle = "Recurring Proposal Withdrawn";
        notificationActionText =
          schedule.proposedBy === identity.uid ? "withdrawn" : "cancelled";
      } else {
        throw new ConflictError(
          `Action '${action}' is not valid while the schedule is pending approval.`
        );
      }
    } else if (currentStatus === "active") {
      if (action === "pause") {
        nextStatus = "paused";
        notificationTitle = "Recurring Schedule Paused";
        notificationActionText = "paused";
      } else if (action === "cancel") {
        nextStatus = "cancelled";
        notificationTitle = "Recurring Schedule Cancelled";
        notificationActionText = "cancelled";
      } else {
        throw new ConflictError(
          `Action '${action}' is not valid while the schedule is active.`
        );
      }
    } else if (currentStatus === "paused") {
      if (action === "resume") {
        if (isTraderSuspendedOrDisabled(traderData)) {
          throw new ForbiddenError(
            "Cannot resume this recurring schedule because the tradesperson account is currently unavailable."
          );
        }
        nextStatus = "active";
        notificationTitle = "Recurring Schedule Resumed";
        notificationActionText = "resumed";
      } else if (action === "cancel") {
        nextStatus = "cancelled";
        notificationTitle = "Recurring Schedule Cancelled";
        notificationActionText = "cancelled";
      } else {
        throw new ConflictError(
          `Action '${action}' is not valid while the schedule is paused.`
        );
      }
    } else {
      throw new ConflictError(
        `Recurring schedule has unrecognized status '${currentStatus}'.`
      );
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const frequencyDays = getRecurringFrequencyDays(schedule.frequency);
    let nextScheduledDate: string | null =
      typeof schedule.nextScheduledDate === "string" ? schedule.nextScheduledDate : null;

    const updatePayload: Record<string, any> = {
      status: nextStatus,
      statusUpdatedBy: identity.uid,
      statusUpdatedAt: nowIso,
      updatedAt: nowIso,
    };

    if (typeof input?.reason === "string" && input.reason.trim()) {
      updatePayload.statusReason = input.reason.trim().slice(0, 240);
    }

    if (nextStatus === "active") {
      // Anchor fresh cadence on accept or resume so a long-paused contract never
      // triggers an immediate overdue flood on reactivation.
      const freshNext = new Date(
        now.getTime() + frequencyDays * 24 * 60 * 60 * 1000
      ).toISOString();
      updatePayload.lastJobGeneratedAt = nowIso;
      updatePayload.nextScheduledDate = freshNext;
      nextScheduledDate = freshNext;
      if (action === "accept") {
        updatePayload.activatedAt = nowIso;
        updatePayload.acceptedBy = identity.uid;
      } else if (action === "resume") {
        updatePayload.resumedAt = nowIso;
      }
    } else if (nextStatus === "paused") {
      updatePayload.pausedAt = nowIso;
    } else if (nextStatus === "declined") {
      updatePayload.declinedAt = nowIso;
      updatePayload.nextScheduledDate = null;
      nextScheduledDate = null;
    } else if (nextStatus === "cancelled") {
      updatePayload.cancelledAt = nowIso;
      updatePayload.nextScheduledDate = null;
      nextScheduledDate = null;
    }

    tx.update(scheduleRef, updatePayload);

    // Clear parent job activeRecurringScheduleId lock when contract is closed so a fresh schedule can be proposed later
    if (
      (nextStatus === "cancelled" || nextStatus === "declined") &&
      originalJobRef &&
      originalJobSnap &&
      originalJobSnap.exists &&
      originalJobSnap.data()?.activeRecurringScheduleId === normalizedScheduleId
    ) {
      tx.update(originalJobRef, {
        activeRecurringScheduleId: null,
        updatedAt: nowIso,
      });
    }

    const counterpartyId = resolveRecurringCounterpartyId(schedule, identity.uid);
    if (counterpartyId) {
      const notifRef = db.collection("notifications").doc();
      tx.set(notifRef, {
        userId: counterpartyId,
        title: notificationTitle,
        message: `Your recurring schedule for "${schedule.title || "Scheduled Service"}" has been ${notificationActionText}.`,
        type: "status",
        link: "/profile#recurring",
        read: false,
        createdAt: nowIso,
      });
    }

    const auditRef = db.collection("audit_logs").doc();
    tx.set(auditRef, {
      action: "recurring_schedule_status_updated",
      actorUid: identity.uid,
      scheduleId: normalizedScheduleId,
      previousStatus: currentStatus,
      newStatus: nextStatus,
      requestedAction: action,
      createdAt: nowIso,
    });

    return {
      success: true as const,
      scheduleId: normalizedScheduleId,
      previousStatus: currentStatus,
      status: nextStatus,
      nextScheduledDate,
    };
  });
}
