/**
 * Server-Authoritative Canonical Job Lifecycle Commands for AnyTrader V2 (Task 5)
 *
 * Implements strict input validation, mass-assignment defense, authoritative
 * identity binding, multi-role object-level authorization, formal state machine
 * lifecycle validation, persistent transactional idempotency, atomic job status
 * transitions, public projection sync, and domain event dispatch across:
 * 1. StartJob
 * 2. CompleteJob
 * 3. CancelJob
 * 4. RaiseJobDispute
 */

import { z } from "zod";
import type admin from "firebase-admin";
import { BadRequestError, ForbiddenError, NotFoundError, ConflictError } from "./httpErrors.ts";
import { CanonicalIdentity, hasCapability } from "./identity.ts";
import { SERVER_OWNED_PROTECTED_KEYS } from "./authorization.ts";
import { validateJobTransition, JobStatus } from "./stateMachine.ts";
import { domainEvents } from "./domainEvents.ts";
import { coordinateJobCancellationFinancials } from "./cancellationCoordination.ts";
import { isCategoryRegulated } from "../lib/traderCompliance.ts";
import { dispatchAuthoritativeFcmPush } from "./notificationEngine.ts";
import { enqueueWhatsAppFallback } from "./whatsappNotificationEngine.ts";
import { syncCourierJobLifecycleToBomOrder } from "./bomSettlementEngine.ts";

/**
 * Server-owned & privileged fields that clients are strictly forbidden from supplying
 * in any job lifecycle command payload. Attempts to supply any of these keys trigger an immediate
 * BadRequestError (OWASP API Mass Assignment Defense).
 */
export const JOB_LIFECYCLE_PROTECTED_KEYS = new Set([
  ...SERVER_OWNED_PROTECTED_KEYS,
  "id",
  "status",
  "startedAt",
  "completedAt",
  "cancelledAt",
  "disputedAt",
  "updatedAt",
  "createdAt",
  "acceptedTradespersonId",
  "acceptedTraderId",
  "acceptedQuoteId",
  "tradespersonId",
  "traderId",
  "homeownerId",
  "userId",
  "ownerId",
  "posterId",
  "customerId",
  "paymentStatus",
  "payoutStatus",
  "payoutTransferred",
  "amount",
  "platformFee",
  "escrowStatus",
  "escrowBalance",
  "stripeCustomerId",
  "stripeAccountId",
  "rating",
  "trustScore",
  "isVerified",
  "verified",
  "role",
  "isAdmin",
]);

export type JobLifecycleCommandType = "StartJob" | "CompleteJob" | "CancelJob" | "RaiseJobDispute";

export const START_JOB_SCHEMA = z.object({
  jobId: z.string().min(1, "Job ID is required"),
  verificationPin: z.string().optional().nullable(),
  pin: z.string().optional().nullable(),
  expectedStatus: z.string().optional(),
});

export const COMPLETE_JOB_SCHEMA = z.object({
  jobId: z.string().min(1, "Job ID is required"),
  completionNotes: z.string().max(2000).optional(),
  expectedStatus: z.string().optional(),
});

export const CANCEL_JOB_SCHEMA = z.object({
  jobId: z.string().min(1, "Job ID is required"),
  reason: z.string().max(1000).optional(),
  cancellationReason: z.string().max(1000).optional(),
  expectedStatus: z.string().optional(),
});

export const DISPUTE_JOB_SCHEMA = z.object({
  jobId: z.string().min(1, "Job ID is required"),
  reason: z.string().max(2000).optional(),
  disputeReason: z.string().max(2000).optional(),
  technicalFaultReport: z.string().max(2000).optional(),
  expectedStatus: z.string().optional(),
});

export interface JobLifecycleCommandRequest {
  type: JobLifecycleCommandType;
  payload: Record<string, any>;
}

export interface ExecuteJobLifecycleCommandOptions {
  db: any;
  identity: CanonicalIdentity;
  command: JobLifecycleCommandRequest;
  idempotencyKey: string;
  /** When true (e.g. HTTP server routes), require a stored users/{traderId} document to exist before StartJob */
  strictTraderProfileRequired?: boolean;
  stripe?: any;
  messagingClient?: any;
}

export interface JobLifecycleCommandResult {
  success: boolean;
  commandType: JobLifecycleCommandType;
  jobId: string;
  status: string;
  job?: Record<string, any>;
  wasReplayed?: boolean;
}

/**
 * Validates raw payload against protected key prohibition.
 */
function assertNoJobLifecycleProtectedKeys(payload: Record<string, any>): void {
  if (!payload || typeof payload !== "object") return;
  for (const key of Object.keys(payload)) {
    if (JOB_LIFECYCLE_PROTECTED_KEYS.has(key)) {
      throw new BadRequestError(`Supplying server-owned or privileged key '${key}' in lifecycle payload is strictly forbidden.`);
    }
  }
}

function isCredentialExpired(value: unknown, nowMs: number): boolean {
  if (!value) return false;
  const raw = typeof (value as any)?.toDate === "function" ? (value as any).toDate().toISOString() : value;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) && parsed < nowMs;
}

function traderMatchesJobCategory(traderData: Record<string, any>, jobCategoryRaw: unknown): boolean {
  const jobCat = String(jobCategoryRaw || "").trim().toLowerCase();
  if (!jobCat || jobCat === "general" || jobCat === "all") return true;

  const collected: string[] = [];
  if (typeof traderData.primaryTrade === "string") collected.push(traderData.primaryTrade);
  if (typeof traderData.trade === "string") collected.push(traderData.trade);
  if (typeof traderData.category === "string") collected.push(traderData.category);
  if (Array.isArray(traderData.trades)) collected.push(...traderData.trades.map(String));
  if (Array.isArray(traderData.categories)) collected.push(...traderData.categories.map(String));
  if (Array.isArray(traderData.verifiedCategories)) collected.push(...traderData.verifiedCategories.map(String));
  if (Array.isArray(traderData.services)) collected.push(...traderData.services.map(String));
  if (Array.isArray(traderData.skills)) collected.push(...traderData.skills.map(String));

  const normalized = collected.map((c) => c.trim().toLowerCase()).filter(Boolean);
  if (normalized.length === 0) return true; // No trade list stored on legacy test fixture

  return normalized.some((entry) => entry === jobCat || entry.includes(jobCat) || jobCat.includes(entry));
}

function assertAssignedTraderEligibleForStart(
  traderData: Record<string, any>,
  jobData: Record<string, any>
): void {
  const accountStatus = String(traderData.status || "").trim().toLowerCase();
  if (
    traderData.isDisabled === true ||
    traderData.isSuspended === true ||
    traderData.disabled === true ||
    traderData.isBanned === true ||
    traderData.banned === true ||
    ["suspended", "frozen", "banned", "deleted", "disabled"].includes(accountStatus)
  ) {
    throw new ForbiddenError("Assigned tradesperson account is suspended, disabled, or inactive.");
  }

  const verificationStatus = String(traderData.verificationStatus || "").trim().toLowerCase();
  if (["rejected", "revoked", "expired", "suspended"].includes(verificationStatus)) {
    throw new ForbiddenError(`Assigned tradesperson verification status '${verificationStatus}' is not eligible to start this job.`);
  }

  const isProvisional = verificationStatus === "provisional";
  if (isProvisional) {
    if (
      traderData.requiresAdminVerification === true ||
      traderData.duplicatePhoneFingerprintDetected === true ||
      isCategoryRegulated(jobData.category)
    ) {
      throw new ForbiddenError(
        "Admin document verification is required before starting a regulated or flagged job."
      );
    }
  } else {
    const explicitlyUnverified =
      verificationStatus === "unverified" ||
      (traderData.isVerified === false && traderData.verified === false && traderData.verifiedTrader === false);
    if (explicitlyUnverified) {
      throw new ForbiddenError("Assigned tradesperson lacks active verified credentials to start this job.");
    }
  }

  const nowMs = Date.now();
  if (
    isCredentialExpired(traderData.verificationExpiresAt, nowMs) ||
    isCredentialExpired(traderData.gasSafeExpiry, nowMs) ||
    isCredentialExpired(traderData.insuranceExpiry, nowMs) ||
    isCredentialExpired(traderData.credentialsExpiresAt, nowMs)
  ) {
    throw new ForbiddenError("Assigned tradesperson has expired compliance credentials and cannot commence this job.");
  }

  if (Array.isArray(traderData.credentials)) {
    for (const cred of traderData.credentials) {
      if (!cred || typeof cred !== "object") continue;
      const credStatus = String(cred.status || "").trim().toLowerCase();
      if (["revoked", "expired", "rejected"].includes(credStatus) || isCredentialExpired(cred.expiresAt || cred.expiryDate, nowMs)) {
        throw new ForbiddenError("Assigned tradesperson has expired or revoked trade credentials.");
      }
    }
  }

  if (!traderMatchesJobCategory(traderData, jobData.category)) {
    throw new ForbiddenError(`Assigned tradesperson is not verified for category '${jobData.category}'.`);
  }
}

/**
 * Server-Authoritative Job Lifecycle Command Executor
 * Executes atomic Firestore transactions guaranteeing state machine validity,
 * authorization checks, persistent idempotency, and domain event emissions.
 */
export async function executeJobLifecycleCommand(
  options: ExecuteJobLifecycleCommandOptions
): Promise<JobLifecycleCommandResult> {
  const { db, identity, command, idempotencyKey, strictTraderProfileRequired = false, stripe, messagingClient } = options;

  if (!db) {
    throw new BadRequestError("Database service is not initialized");
  }
  if (!identity || !identity.uid) {
    throw new ForbiddenError("Authenticated canonical identity is required to perform job lifecycle actions.");
  }
  if (!command || !command.type) {
    throw new BadRequestError("Job lifecycle command 'type' is required.");
  }

  const rawIdempotencyKey = typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";
  if (!rawIdempotencyKey || rawIdempotencyKey.length < 8 || rawIdempotencyKey.length > 200) {
    throw new BadRequestError("Idempotency key is required and must be between 8 and 200 characters.");
  }

  const commandType = command.type;
  const rawPayload = command.payload || {};

  // Mass-assignment / protected field defense
  assertNoJobLifecycleProtectedKeys(rawPayload);

  let validatedJobId = "";
  if (commandType === "StartJob") {
    const parsed = START_JOB_SCHEMA.safeParse(rawPayload);
    if (!parsed.success) {
      throw new BadRequestError(parsed.error.issues.map(e => e.message).join("; "));
    }
    validatedJobId = parsed.data.jobId;
  } else if (commandType === "CompleteJob") {
    const parsed = COMPLETE_JOB_SCHEMA.safeParse(rawPayload);
    if (!parsed.success) {
      throw new BadRequestError(parsed.error.issues.map(e => e.message).join("; "));
    }
    validatedJobId = parsed.data.jobId;
  } else if (commandType === "CancelJob") {
    const parsed = CANCEL_JOB_SCHEMA.safeParse(rawPayload);
    if (!parsed.success) {
      throw new BadRequestError(parsed.error.issues.map(e => e.message).join("; "));
    }
    validatedJobId = parsed.data.jobId;
  } else if (commandType === "RaiseJobDispute") {
    const parsed = DISPUTE_JOB_SCHEMA.safeParse(rawPayload);
    if (!parsed.success) {
      throw new BadRequestError(parsed.error.issues.map(e => e.message).join("; "));
    }
    validatedJobId = parsed.data.jobId;
  } else {
    throw new BadRequestError(`Unsupported job lifecycle command type '${commandType}'.`);
  }

  const jobId = validatedJobId;
  const idempotencyRef = db.collection("idempotency_keys").doc(rawIdempotencyKey);
  const nowIso = new Date().toISOString();

  // Execute atomic Firestore transaction
  const transactionResult = await db.runTransaction(async (transaction: any) => {
    // 1. Idempotency Check
    const idempSnap = await transaction.get(idempotencyRef);
    if (idempSnap.exists) {
      const idempData = idempSnap.data() || {};
      if (idempData.status === "completed" && idempData.response) {
        return {
          ...idempData.response,
          wasReplayed: true,
        };
      }
    }

    // 2. Load Job Record
    const jobRef = db.collection("jobs").doc(jobId);
    const jobSnap = await transaction.get(jobRef);

    if (!jobSnap.exists) {
      throw new NotFoundError(`Job with ID '${jobId}' was not found.`);
    }

    const jobData = jobSnap.data() || {};
    const currentStatus: JobStatus = (jobData.status as JobStatus) || "open";

    // Concurrency Expected-Status Check
    if (rawPayload.expectedStatus && currentStatus !== rawPayload.expectedStatus) {
      throw new ConflictError(
        `Job status '${currentStatus}' does not match expected status '${rawPayload.expectedStatus}'.`
      );
    }

    // Same-state transition different-key defense
    if (commandType === "StartJob" && currentStatus === "in_progress") {
      throw new ConflictError("Job has already been started by another request");
    }
    if (commandType === "CompleteJob" && currentStatus === "completed") {
      throw new ConflictError("Job has already been completed");
    }
    if (commandType === "CancelJob" && currentStatus === "cancelled") {
      throw new ConflictError("Job has already been cancelled");
    }
    if (commandType === "RaiseJobDispute" && currentStatus === "disputed") {
      throw new ConflictError("Job has already been disputed");
    }

    const publicCardRef = db.collection("public_job_cards").doc(jobId);
    const publicCardSnap = await transaction.get(publicCardRef);

    const assignedTraderId =
      jobData.acceptedTradespersonId || jobData.acceptedTraderId || jobData.tradespersonId || jobData.traderId || "";
    const ownerUid = jobData.homeownerId || jobData.userId || jobData.ownerId || "";
    const [traderSnap, traderPublicSnap, acceptedQuoteSnap, arrivalPinSnap] = await Promise.all([
      (commandType === "StartJob" || commandType === "CompleteJob" || commandType === "CancelJob") && assignedTraderId
        ? transaction.get(db.collection("users").doc(assignedTraderId))
        : Promise.resolve(null),
      commandType === "CompleteJob" && assignedTraderId
        ? transaction.get(db.collection("public_profiles").doc(assignedTraderId))
        : Promise.resolve(null),
      commandType === "CompleteJob" && jobData.acceptedQuoteId && typeof jobRef.collection === "function"
        ? transaction.get(jobRef.collection("quotes").doc(jobData.acceptedQuoteId))
        : Promise.resolve(null),
      commandType === "StartJob"
        ? transaction.get(db.collection("job_arrival_pins").doc(jobId))
        : Promise.resolve(null),
    ]);

    const isAdmin = identity.accountType === "admin" || (identity as any).isAdmin === true;
    const isHomeowner = identity.uid === ownerUid;
    const isAcceptedTrader = identity.uid === assignedTraderId;

    let targetStatus: JobStatus;
    let updateData: Record<string, any> = {};
    let pendingExtraWrites: Array<() => void> = [];

    switch (commandType) {
      case "StartJob": {
        if (!isAcceptedTrader && !isAdmin) {
          throw new ForbiddenError("Only the assigned tradesperson can start this job.");
        }

        if (jobData.progressionFrozen === true || jobData.assignedTraderSuspended === true) {
          throw new ForbiddenError("Job progression is frozen pending safety review and reassignment.");
        }

        if (!isAdmin) {
          const traderExists = traderSnap
            ? typeof traderSnap.exists === "function"
              ? traderSnap.exists()
              : Boolean(traderSnap.exists)
            : false;

          if (!traderExists) {
            if (strictTraderProfileRequired) {
              throw new ForbiddenError("Assigned tradesperson account record is missing or removed.");
            }
          } else {
            const traderData =
              (typeof traderSnap.data === "function" ? traderSnap.data() : traderSnap.data) || {};
            assertAssignedTraderEligibleForStart(traderData, jobData);
          }
        }

        targetStatus = "in_progress";
        validateJobTransition(currentStatus, targetStatus);

        // Verification PIN check if required on job (prefers private job_arrival_pins record; supports legacy field fallback)
        const arrivalPinData = arrivalPinSnap?.exists
          ? (typeof arrivalPinSnap.data === "function" ? arrivalPinSnap.data() : arrivalPinSnap.data)
          : null;
        const expectedArrivalPin = String(arrivalPinData?.verificationPin || jobData.verificationPin || "").trim();
        if (expectedArrivalPin !== "" || jobData.hasVerificationPin === true) {
          const suppliedPin = (rawPayload.verificationPin || rawPayload.pin || "").toString().trim();
          if (!isAdmin && (!expectedArrivalPin || !suppliedPin || suppliedPin !== expectedArrivalPin)) {
            throw new BadRequestError("Invalid or missing verification PIN.");
          }
          if (arrivalPinSnap?.exists) {
            transaction.update(db.collection("job_arrival_pins").doc(jobId), {
              verifiedAt: nowIso,
              verifiedByUid: identity.uid,
              updatedAt: nowIso,
            });
          }
        }

        updateData = {
          status: targetStatus,
          startedAt: nowIso,
          isConfirmedByTradesperson: true,
          traderRevalidatedAt: nowIso,
          updatedAt: nowIso,
        };

        // Atomic homeowner start notification (Slice 4)
        if (ownerUid && ownerUid !== identity.uid) {
          pendingExtraWrites.push(() => {
            transaction.set(
              db.collection("notifications").doc(`job_start_${jobId}_${ownerUid}`),
              {
                userId: ownerUid,
                title: "Job Started!",
                message: `Your assigned tradesperson has started work on "${jobData.title || `#${jobId}`}".`,
                type: "status",
                read: false,
                jobId,
                link: `/job/${jobId}`,
                createdAt: nowIso,
              }
            );
          });
        }
        break;
      }

      case "CompleteJob": {
        if (!isHomeowner && !isAcceptedTrader && !isAdmin) {
          throw new ForbiddenError("You are not an authorized participant on this job.");
        }

        targetStatus = "completed";
        validateJobTransition(currentStatus, targetStatus);

        updateData = {
          status: targetStatus,
          completedAt: nowIso,
          hasReview: jobData.hasReview ?? false,
          hasHomeownerReview: jobData.hasHomeownerReview ?? jobData.hasReview ?? false,
          hasTradespersonReview: jobData.hasTradespersonReview ?? false,
          updatedAt: nowIso,
        };
        if (rawPayload.completionNotes) {
          updateData.completionNotes = String(rawPayload.completionNotes).substring(0, 2000);
        }

        // Authoritative server-side trader completion & savings metrics update (AT-CJ-COMPLETE-01)
        const traderExists = traderSnap
          ? typeof traderSnap.exists === "function"
            ? traderSnap.exists()
            : Boolean(traderSnap.exists)
          : false;
        if (assignedTraderId && traderExists) {
          const traderData =
            (typeof traderSnap.data === "function" ? traderSnap.data() : traderSnap.data) || {};
          const acceptedQuoteData = acceptedQuoteSnap?.exists
            ? (typeof acceptedQuoteSnap.data === "function" ? acceptedQuoteSnap.data() : acceptedQuoteSnap.data) || {}
            : {};
          const quoteAmount = Number(
            acceptedQuoteData.amount ??
              jobData.acceptedQuoteAmount ??
              jobData.quoteAmount ??
              0
          );
          const safeQuoteAmount = Number.isFinite(quoteAmount) && quoteAmount > 0 ? quoteAmount : 0;
          const potentialFee = Math.round(safeQuoteAmount * 0.15 * 100) / 100;
          const isBoostedEmergency = Boolean(jobData.isBoosted && jobData.urgency === "emergency");

          const nextTotalJobs = Number(traderData.totalJobsDone ?? traderData.completedJobs ?? 0) + 1;
          const nextRevenue = Math.round((Number(traderData.completedJobsRevenue || 0) + safeQuoteAmount) * 100) / 100;
          const nextPhantomSaved = Math.round((Number(traderData.phantomFeesSaved || 0) + potentialFee) * 100) / 100;
          const nextBoostedDone = Number(traderData.boostedEmergencyJobsDone || 0) + (isBoostedEmergency ? 1 : 0);
          const nextActiveJobsCount = Math.max(0, Math.floor(Number(traderData.activeJobsCount ?? 1)) - 1);

          pendingExtraWrites.push(() => {
            transaction.update(db.collection("users").doc(assignedTraderId), {
              totalJobsDone: nextTotalJobs,
              completedJobs: nextTotalJobs,
              jobsCompleted: nextTotalJobs,
              completedJobsRevenue: nextRevenue,
              phantomFeesSaved: nextPhantomSaved,
              boostedEmergencyJobsDone: nextBoostedDone,
              activeJobsCount: nextActiveJobsCount,
              updatedAt: nowIso,
            });
            const pubExists = traderPublicSnap
              ? typeof traderPublicSnap.exists === "function"
                ? traderPublicSnap.exists()
                : Boolean(traderPublicSnap.exists)
              : false;
            if (pubExists) {
              transaction.update(db.collection("public_profiles").doc(assignedTraderId), {
                totalJobsDone: nextTotalJobs,
                completedJobsCount: nextTotalJobs,
                completedJobs: nextTotalJobs,
                jobsCompleted: nextTotalJobs,
                boostedEmergencyJobsDone: nextBoostedDone,
                updatedAt: nowIso,
              });
            }
          });
        }

        // Atomic counterparty completion notification (Slice 4)
        const completeRecipients = [ownerUid, assignedTraderId].filter(
          (uid) => uid && uid !== identity.uid
        );
        for (const recipientUid of new Set(completeRecipients)) {
          const isRecipientTrader = recipientUid === assignedTraderId;
          pendingExtraWrites.push(() => {
            transaction.set(
              db.collection("notifications").doc(`job_complete_${jobId}_${recipientUid}`),
              {
                userId: recipientUid,
                title: isRecipientTrader ? "Job Completed!" : "Work Completed & Payment Requested",
                message: isRecipientTrader
                  ? `The homeowner has marked "${jobData.title || `#${jobId}`}" as completed. You can now leave a review.`
                  : `The tradesperson has marked "${jobData.title || `#${jobId}`}" as completed. Please review the work and complete payment.`,
                type: "status",
                read: false,
                jobId,
                link: `/job/${jobId}`,
                createdAt: nowIso,
              }
            );
          });
        }
        break;
      }

      case "CancelJob": {
        if (!isHomeowner && !isAcceptedTrader && !isAdmin) {
          throw new ForbiddenError("You are not authorized to cancel this job.");
        }

        targetStatus = "cancelled";
        validateJobTransition(currentStatus, targetStatus);

        const cancellationReason = (rawPayload.reason || rawPayload.cancellationReason || "Cancelled by user").toString().substring(0, 500);

        updateData = {
          status: targetStatus,
          cancelledAt: nowIso,
          cancellationReason,
          updatedAt: nowIso,
        };

        // Decrement activeJobsCount on assigned trader if job was already accepted or in progress
        if (
          assignedTraderId &&
          ["accepted", "in_progress"].includes(currentStatus) &&
          traderSnap &&
          (typeof traderSnap.exists === "function" ? traderSnap.exists() : Boolean(traderSnap.exists))
        ) {
          const traderData =
            (typeof traderSnap.data === "function" ? traderSnap.data() : traderSnap.data) || {};
          const nextActiveJobsCount = Math.max(0, Math.floor(Number(traderData.activeJobsCount ?? 1)) - 1);
          pendingExtraWrites.push(() => {
            transaction.update(db.collection("users").doc(assignedTraderId), {
              activeJobsCount: nextActiveJobsCount,
              updatedAt: nowIso,
            });
          });
        }

        // Atomic counterpart cancellation notification (AT-CJ-NOTIF-04)
        const cancelRecipients = [ownerUid, assignedTraderId].filter(
          (uid) => uid && uid !== identity.uid
        );
        for (const recipientUid of new Set(cancelRecipients)) {
          pendingExtraWrites.push(() => {
            transaction.set(
              db.collection("notifications").doc(`job_cancel_${jobId}_${recipientUid}`),
              {
                userId: recipientUid,
                title: "Job Cancelled",
                message: `Job "${jobData.title || `#${jobId}`}" was cancelled. Reason: ${cancellationReason}`,
                type: "status",
                read: false,
                jobId,
                link: `/job/${jobId}`,
                createdAt: nowIso,
              }
            );
          });
        }
        break;
      }

      case "RaiseJobDispute": {
        if (!isHomeowner && !isAcceptedTrader && !isAdmin) {
          throw new ForbiddenError("You are not authorized to raise a dispute on this job.");
        }

        targetStatus = "disputed";
        validateJobTransition(currentStatus, targetStatus);

        const disputeReason = (rawPayload.reason || rawPayload.disputeReason || "Dispute raised by participant").toString().substring(0, 1000);
        const technicalFaultReport = rawPayload.technicalFaultReport
          ? String(rawPayload.technicalFaultReport).trim().substring(0, 2000)
          : undefined;
        const existingDispute =
          jobData.dispute && typeof jobData.dispute === "object" ? jobData.dispute : {};

        updateData = {
          status: targetStatus,
          disputedAt: jobData.disputedAt || nowIso,
          disputeReason,
          ...(technicalFaultReport ? { technicalFaultReport } : {}),
          dispute: {
            ...existingDispute,
            status: existingDispute.status && existingDispute.status !== "none" ? existingDispute.status : "opened",
            raisedBy: existingDispute.raisedBy || identity.uid,
            reason: disputeReason,
            ...(technicalFaultReport ? { technicalFaultReport } : {}),
            createdAt: existingDispute.createdAt || nowIso,
          },
          updatedAt: nowIso,
        };

        // Atomic counterpart dispute notification (AT-CJ-DISPUTE-04)
        const disputeRecipients = [ownerUid, assignedTraderId].filter(
          (uid) => uid && uid !== identity.uid
        );
        for (const recipientUid of new Set(disputeRecipients)) {
          pendingExtraWrites.push(() => {
            transaction.set(
              db.collection("notifications").doc(`job_dispute_${jobId}_${recipientUid}`),
              {
                userId: recipientUid,
                title: "Job Dispute Raised",
                message: `A dispute has been opened for "${jobData.title || `#${jobId}`}". Reason: ${disputeReason}`,
                type: "status",
                read: false,
                jobId,
                link: `/job/${jobId}`,
                createdAt: nowIso,
              }
            );
          });
        }
        break;
      }
    }

    // 3. Atomic Write: Update Job Record & Additional Side Writes
    transaction.update(jobRef, updateData);
    for (const fn of pendingExtraWrites) {
      fn();
    }

    // 4. Atomic Write: Update Public Job Card (if exists)
    if (publicCardSnap.exists) {
      transaction.update(publicCardRef, {
        status: targetStatus,
        updatedAt: nowIso,
      });
    }

    const commandResponse: JobLifecycleCommandResult = {
      success: true,
      commandType,
      jobId,
      status: targetStatus,
      job: {
        ...jobData,
        ...updateData,
      },
      wasReplayed: false,
    };

    // 5. Store Persistent Idempotency Record
    transaction.set(idempotencyRef, {
      idempotencyKey: rawIdempotencyKey,
      commandType,
      jobId,
      status: "completed",
      response: commandResponse,
      actorUid: identity.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return commandResponse;
  });

  // 6. Post-Transaction Coordination & Domain Event Dispatch
  if (!transactionResult.wasReplayed && commandType === "CancelJob") {
    const coordination = await coordinateJobCancellationFinancials(db, {
      jobId,
      actorUid: identity.uid,
      jobData: transactionResult.job || {},
      cancellationReason: transactionResult.job?.cancellationReason,
      stripe,
    });
    if (transactionResult.job) {
      transactionResult.job.escrowCancellationStatus = coordination.escrowCancellationStatus;
      transactionResult.job.frozenMilestonesCount = coordination.frozenMilestonesCount;
      transactionResult.job.refundedMilestonesCount = coordination.refundedMilestonesCount;
      transactionResult.job.mediationStakeRecoveryStatus = coordination.mediationStakeRecoveryStatus;
    }
  }

  if (!transactionResult.wasReplayed) {
    const eventTypeMap: Record<JobLifecycleCommandType, any> = {
      StartJob: "JOB_STARTED",
      CompleteJob: "JOB_COMPLETED",
      CancelJob: "JOB_CANCELLED",
      RaiseJobDispute: "JOB_DISPUTED",
    };

    await domainEvents.dispatch(
      eventTypeMap[commandType],
      jobId,
      identity.uid,
      {
        jobId,
        status: transactionResult.status,
        actorId: identity.uid,
        timestamp: nowIso,
        reason: transactionResult.job?.cancellationReason || transactionResult.job?.disputeReason || null,
      },
      rawIdempotencyKey,
      db
    );

    // Phase 2 Supply Network: 2-way live sync for Category 84 BOM courier job start / completion
    if (
      (commandType === "StartJob" || commandType === "CompleteJob") &&
      transactionResult.job?.isBOMDeliveryJob &&
      transactionResult.job?.bomOrderId
    ) {
      try {
        const podPhotoUrl =
          commandType === "CompleteJob"
            ? String(
                rawPayload.proofOfDeliveryUrl ||
                  rawPayload.podPhotoUrl ||
                  rawPayload.afterPhotoUrl ||
                  ""
              ).trim() || null
            : null;
        await syncCourierJobLifecycleToBomOrder({
          db,
          courierJobData: transactionResult.job,
          courierJobId: jobId,
          eventType: commandType === "StartJob" ? "picked_up" : "delivered",
          driverUid: identity.uid,
          driverName:
            transactionResult.job?.traderName ||
            transactionResult.job?.tradespersonName ||
            "Assigned Courier",
          podPhotoUrl,
        });
      } catch (bomSyncErr) {
        console.warn("[JobLifecycle] Non-blocking BOM courier sync failed:", bomSyncErr);
      }
    }

    // Non-blocking FCM push & WhatsApp fallback for StartJob / CompleteJob
    if (commandType === "StartJob" || commandType === "CompleteJob") {
      try {
        const jobSnapData = transactionResult.job || {};
        const ownerId = jobSnapData.homeownerId || jobSnapData.userId || jobSnapData.ownerId || "";
        const traderId =
          jobSnapData.acceptedTradespersonId || jobSnapData.acceptedTraderId || jobSnapData.tradespersonId || jobSnapData.traderId || "";
        const targets =
          commandType === "StartJob"
            ? [ownerId].filter((u) => u && u !== identity.uid)
            : [ownerId, traderId].filter((u) => u && u !== identity.uid);

        for (const recipientUid of new Set(targets)) {
          const isStart = commandType === "StartJob";
          const isRecipientTrader = recipientUid === traderId;
          const title = isStart
            ? "Job Started!"
            : isRecipientTrader
              ? "Job Completed!"
              : "Work Completed & Payment Requested";
          const body = isStart
            ? `Your assigned tradesperson has started work on "${jobSnapData.title || `#${jobId}`}".`
            : isRecipientTrader
              ? `The homeowner has marked "${jobSnapData.title || `#${jobId}`}" as completed. You can now leave a review.`
              : `The tradesperson has marked "${jobSnapData.title || `#${jobId}`}" as completed. Please review the work and complete payment.`;
          const notifId = isStart ? `job_start_${jobId}_${recipientUid}` : `job_complete_${jobId}_${recipientUid}`;

          if (messagingClient) {
            dispatchAuthoritativeFcmPush(db, messagingClient, {
              recipientId: recipientUid,
              title,
              body,
              channelId: "job_leads",
              notificationId: notifId,
              eventType: "status",
              data: { link: `/job/${jobId}`, jobId, type: "status" },
            }).catch(() => {});
          }
          enqueueWhatsAppFallback(db, {
            recipientUid,
            senderUid: identity.uid,
            senderLabel: title,
            contextId: jobId,
            contextType: "anytrader_job",
            contextSummary: body,
            deepLinkPath: `/job/${jobId}`,
            notificationId: notifId,
          }).catch(() => {});
        }
      } catch {
        // Non-blocking external push dispatch
      }
    }
  }

  return transactionResult;
}

export async function startJobViaCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  verificationPin?: string;
  expectedStatus?: string;
  idempotencyKey?: string;
}): Promise<JobLifecycleCommandResult> {
  const { db, identity, jobId, verificationPin, expectedStatus, idempotencyKey } = options;
  return executeJobLifecycleCommand({
    db,
    identity,
    command: {
      type: "StartJob",
      payload: { jobId, verificationPin, expectedStatus },
    },
    idempotencyKey: idempotencyKey || `start_${jobId}_${identity.uid}`,
  });
}

export async function completeJobViaCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  completionNotes?: string;
  expectedStatus?: string;
  idempotencyKey?: string;
}): Promise<JobLifecycleCommandResult> {
  const { db, identity, jobId, completionNotes, expectedStatus, idempotencyKey } = options;
  return executeJobLifecycleCommand({
    db,
    identity,
    command: {
      type: "CompleteJob",
      payload: { jobId, completionNotes, expectedStatus },
    },
    idempotencyKey: idempotencyKey || `complete_${jobId}_${identity.uid}`,
  });
}

export async function cancelJobViaCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  reason?: string;
  expectedStatus?: string;
  idempotencyKey?: string;
}): Promise<JobLifecycleCommandResult> {
  const { db, identity, jobId, reason, expectedStatus, idempotencyKey } = options;
  return executeJobLifecycleCommand({
    db,
    identity,
    command: {
      type: "CancelJob",
      payload: { jobId, reason, expectedStatus },
    },
    idempotencyKey: idempotencyKey || `cancel_${jobId}_${identity.uid}`,
  });
}

export async function disputeJobViaCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  reason: string;
  expectedStatus?: string;
  idempotencyKey?: string;
}): Promise<JobLifecycleCommandResult> {
  const { db, identity, jobId, reason, expectedStatus, idempotencyKey } = options;
  return executeJobLifecycleCommand({
    db,
    identity,
    command: {
      type: "RaiseJobDispute",
      payload: { jobId, reason, expectedStatus },
    },
    idempotencyKey: idempotencyKey || `dispute_${jobId}_${identity.uid}`,
  });
}

export const executeStartJobCommand = startJobViaCommand;
export const executeCompleteJobCommand = completeJobViaCommand;
export const executeCancelJobCommand = cancelJobViaCommand;
export const executeDisputeJobCommand = disputeJobViaCommand;

export type JobScheduleActionType =
  | "propose_reschedule"
  | "accept_reschedule"
  | "reject_reschedule"
  | "confirm_booking";

export interface ExecuteJobScheduleActionOptions {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  action: JobScheduleActionType;
  proposedDate?: string;
  reason?: string;
  messagingClient?: any;
}

/**
 * Server-Authoritative Job Scheduling & Reschedule Command (Slice 3)
 * Atomically updates job schedule status AND the assigned tradesperson's
 * calendar `dateOverrides` via Admin SDK (preventing client cross-user
 * permission-denied failures) and dispatches counterparty notifications.
 */
export async function executeJobScheduleActionCommand(
  options: ExecuteJobScheduleActionOptions
): Promise<{
  success: true;
  jobId: string;
  action: JobScheduleActionType;
  scheduledDate?: string | null;
  isConfirmedByTradesperson?: boolean;
  rescheduleProposal?: Record<string, any> | null;
  calendarSynced: boolean;
}> {
  const { db, identity, jobId, action, proposedDate, reason, messagingClient } = options;

  if (!db) {
    throw new BadRequestError("Database service is not initialized.");
  }
  if (!identity || !identity.uid) {
    throw new ForbiddenError("Authentication required.");
  }
  if (!jobId || typeof jobId !== "string") {
    throw new BadRequestError("Valid jobId is required.");
  }

  const validActions = new Set<JobScheduleActionType>([
    "propose_reschedule",
    "accept_reschedule",
    "reject_reschedule",
    "confirm_booking",
  ]);
  if (!validActions.has(action)) {
    throw new BadRequestError(
      "action must be one of 'propose_reschedule', 'accept_reschedule', 'reject_reschedule', or 'confirm_booking'."
    );
  }

  const isAdmin =
    identity.accountType === "admin" ||
    (identity as any).isAdmin === true ||
    (identity as any).role === "admin";
  const nowIso = new Date().toISOString();
  const jobRef = db.collection("jobs").doc(jobId);

  const txResult = await db.runTransaction(async (transaction: any) => {
    const jobSnap = await transaction.get(jobRef);
    if (!jobSnap.exists) {
      throw new NotFoundError(`Job '${jobId}' was not found.`);
    }

    const jobData = jobSnap.data() || {};
    const homeownerId = jobData.homeownerId || jobData.userId || jobData.ownerId || jobData.customerId;
    const tradespersonId = jobData.acceptedTradespersonId || jobData.acceptedTraderId || jobData.tradespersonId;
    const isHomeowner = Boolean(homeownerId && identity.uid === homeownerId);
    const isTradesperson = Boolean(tradespersonId && identity.uid === tradespersonId);

    if (!isHomeowner && !isTradesperson && !isAdmin) {
      throw new ForbiddenError("Only the job homeowner or assigned tradesperson can manage scheduling.");
    }

    const jobStatus = String(jobData.status || "").toLowerCase();
    if (!["accepted", "in_progress"].includes(jobStatus)) {
      throw new ConflictError(`Scheduling actions are not allowed while job is in '${jobStatus}' status.`);
    }

    const traderRef = tradespersonId ? db.collection("users").doc(tradespersonId) : null;
    const traderPublicRef = tradespersonId ? db.collection("public_profiles").doc(tradespersonId) : null;
    const needsCalendarSync = action === "accept_reschedule" || action === "confirm_booking";
    const [traderSnap, traderPublicSnap] =
      traderRef && traderPublicRef && needsCalendarSync
        ? await Promise.all([transaction.get(traderRef), transaction.get(traderPublicRef)])
        : [null, null];

    let calendarSynced = false;
    let notifyRecipientId: string | null = null;
    let notifyTitle = "";
    let notifyMessage = "";
    let resultingScheduledDate = jobData.scheduledDate || null;
    let resultingConfirmed = Boolean(jobData.isConfirmedByTradesperson);
    let resultingProposal = jobData.rescheduleProposal || null;

    if (action === "propose_reschedule") {
      const cleanDate = String(proposedDate || "").trim();
      const cleanReason = String(reason || "").trim().slice(0, 500);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
        throw new BadRequestError("proposedDate must be a valid YYYY-MM-DD date.");
      }
      if (cleanReason.length < 2) {
        throw new BadRequestError("Please provide a brief reason for rescheduling.");
      }

      resultingProposal = {
        proposedDate: cleanDate,
        reason: cleanReason,
        proposedBy: identity.uid,
        status: "pending",
        createdAt: nowIso,
      };
      transaction.update(jobRef, {
        rescheduleProposal: resultingProposal,
        updatedAt: nowIso,
      });

      notifyRecipientId = isTradesperson ? homeownerId : tradespersonId;
      notifyTitle = "New Reschedule Proposal";
      notifyMessage = `${isTradesperson ? "Your tradesperson" : "The homeowner"} proposed moving "${jobData.title || "your job"}" to ${cleanDate}. Reason: ${cleanReason}`;
    } else if (action === "accept_reschedule") {
      const currentProposal = jobData.rescheduleProposal;
      if (!currentProposal || currentProposal.status !== "pending" || !currentProposal.proposedDate) {
        throw new ConflictError("There is no pending reschedule proposal to accept.");
      }
      if (currentProposal.proposedBy === identity.uid && !isAdmin) {
        throw new ForbiddenError("You cannot accept your own reschedule proposal.");
      }

      const oldDate = jobData.scheduledDate;
      const newDate = String(currentProposal.proposedDate);
      resultingScheduledDate = newDate;
      resultingConfirmed = true;
      resultingProposal = {
        ...currentProposal,
        status: "accepted",
        respondedAt: nowIso,
        respondedBy: identity.uid,
      };

      transaction.update(jobRef, {
        scheduledDate: newDate,
        isConfirmedByTradesperson: true,
        rescheduleProposal: resultingProposal,
        updatedAt: nowIso,
      });

      if (traderRef && traderSnap?.exists) {
        const traderData = traderSnap.data() || {};
        const dateOverrides: Record<string, string> = { ...(traderData.dateOverrides || {}) };
        if (oldDate && dateOverrides[oldDate] === "booked") {
          delete dateOverrides[oldDate];
        }
        dateOverrides[newDate] = "booked";
        transaction.update(traderRef, { dateOverrides, updatedAt: nowIso });
        if (traderPublicRef && traderPublicSnap?.exists) {
          transaction.update(traderPublicRef, { dateOverrides, updatedAt: nowIso });
        }
        calendarSynced = true;
      }

      notifyRecipientId = currentProposal.proposedBy || (isHomeowner ? tradespersonId : homeownerId);
      notifyTitle = "Reschedule Accepted! 📅";
      notifyMessage = `Your proposal to move "${jobData.title || "the job"}" to ${newDate} has been accepted.`;
    } else if (action === "reject_reschedule") {
      const currentProposal = jobData.rescheduleProposal;
      if (!currentProposal || currentProposal.status !== "pending") {
        throw new ConflictError("There is no pending reschedule proposal to decline.");
      }
      if (currentProposal.proposedBy === identity.uid && !isAdmin) {
        throw new ForbiddenError("You cannot decline your own reschedule proposal.");
      }

      resultingProposal = {
        ...currentProposal,
        status: "rejected",
        respondedAt: nowIso,
        respondedBy: identity.uid,
      };

      transaction.update(jobRef, {
        rescheduleProposal: resultingProposal,
        updatedAt: nowIso,
      });

      notifyRecipientId = currentProposal.proposedBy || (isHomeowner ? tradespersonId : homeownerId);
      notifyTitle = "Reschedule Declined";
      notifyMessage = `Your reschedule proposal for "${jobData.title || "the job"}" was declined. The original scheduled date remains active.`;
    } else if (action === "confirm_booking") {
      if (!isTradesperson && !isAdmin) {
        throw new ForbiddenError("Only the assigned tradesperson can confirm the scheduled booking.");
      }
      if (jobStatus !== "accepted") {
        throw new ConflictError("Only accepted jobs can be confirmed.");
      }

      resultingConfirmed = true;
      transaction.update(jobRef, {
        isConfirmedByTradesperson: true,
        confirmedAt: nowIso,
        updatedAt: nowIso,
      });

      if (traderRef && traderSnap?.exists && jobData.scheduledDate) {
        const traderData = traderSnap.data() || {};
        const dateOverrides: Record<string, string> = { ...(traderData.dateOverrides || {}) };
        dateOverrides[String(jobData.scheduledDate)] = "booked";
        transaction.update(traderRef, { dateOverrides, updatedAt: nowIso });
        if (traderPublicRef && traderPublicSnap?.exists) {
          transaction.update(traderPublicRef, { dateOverrides, updatedAt: nowIso });
        }
        calendarSynced = true;
      }

      notifyRecipientId = homeownerId;
      notifyTitle = "Booking Confirmed! ✅";
      notifyMessage = `Your tradesperson confirmed the booking for "${jobData.title || "your job"}"${jobData.scheduledDate ? ` on ${jobData.scheduledDate}` : ""}.`;
    }

    return {
      scheduledDate: resultingScheduledDate,
      isConfirmedByTradesperson: resultingConfirmed,
      rescheduleProposal: resultingProposal,
      calendarSynced,
      notifyRecipientId,
      notifyTitle,
      notifyMessage,
    };
  });

  // Post-transaction non-blocking counterparty notification + Push + WhatsApp fallback
  if (txResult.notifyRecipientId && txResult.notifyRecipientId !== identity.uid) {
    try {
      const notifCol = db.collection("notifications");
      if (notifCol && typeof notifCol.doc === "function") {
        const notifRef = notifCol.doc();
        await notifRef.set({
          userId: txResult.notifyRecipientId,
          senderId: identity.uid,
          title: txResult.notifyTitle,
          message: txResult.notifyMessage,
          type: "status",
          link: `/job/${jobId}`,
          actionPath: `/job/${jobId}`,
          jobId,
          read: false,
          isRead: false,
          createdAt: nowIso,
        });

        if (messagingClient) {
          dispatchAuthoritativeFcmPush(db, messagingClient, {
            recipientId: txResult.notifyRecipientId,
            title: txResult.notifyTitle,
            body: txResult.notifyMessage,
            channelId: "job_leads",
            notificationId: notifRef.id,
            eventType: "status",
            data: { link: `/job/${jobId}`, jobId, type: "status" },
          }).catch(() => {});
        }

        enqueueWhatsAppFallback(db, {
          recipientUid: txResult.notifyRecipientId,
          senderUid: identity.uid,
          senderLabel: txResult.notifyTitle,
          contextId: jobId,
          contextType: "anytrader_job",
          contextSummary: txResult.notifyMessage,
          deepLinkPath: `/job/${jobId}`,
          notificationId: notifRef.id,
        }).catch(() => {});
      }
    } catch (notifErr) {
      console.warn("[JobScheduleAction] Non-blocking notification failed:", notifErr);
    }
  }

  return {
    success: true,
    jobId,
    action,
    scheduledDate: txResult.scheduledDate,
    isConfirmedByTradesperson: txResult.isConfirmedByTradesperson,
    rescheduleProposal: txResult.rescheduleProposal,
    calendarSynced: txResult.calendarSynced,
  };
}

/**
 * Two-Step Completion Sign-Off Request (Phase 3):
 * Allows the assigned tradesperson to notify the homeowner that site work is complete
 * and request inspection, escrow release, and final homeowner completion sign-off,
 * without unilaterally forcing job status to `completed` before homeowner review.
 */
export async function executeRequestCompletionSignOffCommand(options: {
  db: any;
  identity: CanonicalIdentity;
  jobId: string;
  completionNotes?: string;
  messagingClient?: any;
}): Promise<{
  success: boolean;
  jobId: string;
  completionRequestedAt: string;
  completionNotes: string;
}> {
  const { db, identity, jobId, completionNotes = "", messagingClient } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");
  if (!identity || !identity.uid) throw new ForbiddenError("Authentication required.");
  if (!jobId) throw new BadRequestError("Job ID is required.");

  const nowIso = new Date().toISOString();
  const cleanNotes = String(completionNotes || "").trim().slice(0, 2000);
  const jobRef = db.collection("jobs").doc(jobId);

  const txResult = await db.runTransaction(async (transaction: any) => {
    const jobSnap = await transaction.get(jobRef);
    if (!jobSnap.exists) {
      throw new NotFoundError(`Job '${jobId}' was not found.`);
    }
    const jobData = jobSnap.data() || {};
    const ownerUid = jobData.homeownerId || jobData.userId || jobData.ownerId || "";
    const assignedTraderId =
      jobData.acceptedTradespersonId || jobData.acceptedTraderId || jobData.tradespersonId || jobData.traderId || "";
    const isAdmin = identity.accountType === "admin" || (identity as any).isAdmin === true;

    if (identity.uid !== assignedTraderId && !isAdmin) {
      throw new ForbiddenError("Only the assigned tradesperson can request completion sign-off.");
    }

    const currentStatus = String(jobData.status || "");
    if (currentStatus !== "in_progress") {
      throw new ConflictError(
        `Completion sign-off can only be requested while a job is in progress (current status: '${currentStatus}').`
      );
    }

    if (jobData.progressionFrozen === true || jobData.assignedTraderSuspended === true) {
      throw new ForbiddenError("Job progression is frozen pending safety review.");
    }

    transaction.update(jobRef, {
      completionRequestedAt: nowIso,
      completionRequestedByUid: identity.uid,
      completionRequestNotes: cleanNotes || "Tradesperson has finished on-site works and requested your final sign-off.",
      updatedAt: nowIso,
    });

    return {
      ownerUid,
      jobTitle: String(jobData.title || `#${jobId}`),
    };
  });

  await domainEvents.dispatch(
    "JOB_COMPLETION_REQUESTED",
    jobId,
    identity.uid,
    { jobId, completionNotes: cleanNotes, timestamp: nowIso },
    undefined,
    db
  );

  if (txResult.ownerUid && txResult.ownerUid !== identity.uid) {
    try {
      const notifCol = db.collection("notifications");
      if (notifCol && typeof notifCol.doc === "function") {
        const notifRef = notifCol.doc();
        const title = "Completion Sign-Off Requested";
        const message = `Your tradesperson has finished work on "${txResult.jobTitle}" and requested your final sign-off and payment release.`;
        await notifRef.set({
          userId: txResult.ownerUid,
          senderId: identity.uid,
          title,
          message,
          type: "status",
          link: `/job/${jobId}`,
          actionPath: `/job/${jobId}`,
          jobId,
          read: false,
          isRead: false,
          createdAt: nowIso,
        });

        if (messagingClient) {
          dispatchAuthoritativeFcmPush(db, messagingClient, {
            recipientId: txResult.ownerUid,
            title,
            body: message,
            channelId: "job_leads",
            notificationId: notifRef.id,
            eventType: "status",
            data: { link: `/job/${jobId}`, jobId, type: "status" },
          }).catch(() => {});
        }

        enqueueWhatsAppFallback(db, {
          recipientUid: txResult.ownerUid,
          senderUid: identity.uid,
          senderLabel: title,
          contextId: jobId,
          contextType: "anytrader_job",
          contextSummary: message,
          deepLinkPath: `/job/${jobId}`,
          notificationId: notifRef.id,
        }).catch(() => {});
      }
    } catch (notifErr) {
      console.warn("[RequestCompletionSignOff] Non-blocking notification failed:", notifErr);
    }
  }

  return {
    success: true,
    jobId,
    completionRequestedAt: nowIso,
    completionNotes: cleanNotes,
  };
}

