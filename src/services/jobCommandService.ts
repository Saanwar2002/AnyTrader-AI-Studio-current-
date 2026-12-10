/**
 * Client-Side Job Command Service for AnyTrader V2 (Task 2 & Task 5)
 *
 * Directs all client job creation and job lifecycle workflows through server-authoritative
 * `/api/jobs/*` endpoints. Neutralizes direct Firestore client writes.
 */

import { User } from "firebase/auth";
import { getApiUrl } from "../lib/apiUrl.ts";

export interface CreateJobCommandResult {
  success: boolean;
  jobId: string;
  status: string;
  job?: Record<string, any>;
  wasReplayed?: boolean;
}

export interface CreateJobOptions {
  user: User;
  payload: Record<string, any>;
  idempotencyKey?: string;
}

export interface JobLifecycleResult {
  success: boolean;
  jobId: string;
  status: string;
  job?: Record<string, any>;
  wasReplayed?: boolean;
}

export interface StartJobOptions {
  user: User;
  jobId: string;
  verificationPin?: string;
  idempotencyKey?: string;
}

export interface CompleteJobOptions {
  user: User;
  jobId: string;
  completionNotes?: string;
  idempotencyKey?: string;
}

export interface CancelJobOptions {
  user: User;
  jobId: string;
  reason?: string;
  idempotencyKey?: string;
}

export interface DisputeJobOptions {
  user: User;
  jobId: string;
  reason: string;
  idempotencyKey?: string;
}

/**
 * Executes authoritative job creation via the backend canonical command.
 * Strictly requires an authenticated Firebase User.
 */
export async function createJobViaCommand(options: CreateJobOptions): Promise<CreateJobCommandResult> {
  const { user, payload, idempotencyKey } = options;

  if (!user || !user.uid) {
    throw new Error("Authentication required: you must be signed in to create a job.");
  }

  const token = await user.getIdToken();
  const idempotency = idempotencyKey || (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    "X-Idempotency-Key": idempotency,
    "Idempotency-Key": idempotency,
  };

  const response = await fetch(getApiUrl("/api/jobs/create"), {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  const data = await response.json();

  if (!response.ok) {
    const errorMsg = data?.error || data?.message || `Job creation failed with status ${response.status}`;
    throw new Error(errorMsg);
  }

  return {
    success: true,
    jobId: data.jobId,
    status: data.status || data.job?.status || "open",
    job: data.job,
    wasReplayed: data.wasReplayed,
  };
}

/**
 * Common helper for dispatching job lifecycle commands to /api/jobs/:jobId/:action
 */
async function dispatchJobLifecycleCommand(
  user: User,
  jobId: string,
  action: "start" | "complete" | "cancel" | "dispute",
  payload: Record<string, any>,
  customIdempotencyKey?: string
): Promise<JobLifecycleResult> {
  if (!user || !user.uid) {
    throw new Error(`Authentication required: you must be signed in to perform '${action}' on a job.`);
  }
  if (!jobId) {
    throw new Error("Job ID is required.");
  }

  const token = await user.getIdToken();
  const effectiveIdempotencyKey = customIdempotencyKey || `job_${action}_${jobId}`;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    "x-idempotency-key": effectiveIdempotencyKey,
    "X-Idempotency-Key": effectiveIdempotencyKey,
    "Idempotency-Key": effectiveIdempotencyKey,
  };

  const response = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/${action}`), {
    method: "POST",
    headers,
    body: JSON.stringify({ ...payload, jobId, idempotencyKey: effectiveIdempotencyKey }),
  });

  const data = await response.json();

  if (!response.ok) {
    const errorMsg = data?.error || data?.message || `Failed to ${action} job with status ${response.status}`;
    throw new Error(errorMsg);
  }

  return {
    success: true,
    jobId: data.jobId || jobId,
    status: data.status,
    job: data.job,
    wasReplayed: data.wasReplayed,
  };
}

/**
 * Authoritative StartJob Command Client Adapter (Task 5)
 */
export async function startJobViaCommand(options: StartJobOptions): Promise<JobLifecycleResult> {
  const { user, jobId, verificationPin, idempotencyKey } = options;
  return dispatchJobLifecycleCommand(
    user,
    jobId,
    "start",
    { verificationPin },
    idempotencyKey
  );
}

/**
 * Authoritative CompleteJob Command Client Adapter (Task 5)
 */
export async function completeJobViaCommand(options: CompleteJobOptions): Promise<JobLifecycleResult> {
  const { user, jobId, completionNotes, idempotencyKey } = options;
  return dispatchJobLifecycleCommand(
    user,
    jobId,
    "complete",
    { completionNotes },
    idempotencyKey
  );
}

/**
 * Authoritative CancelJob Command Client Adapter (Task 5)
 */
export async function cancelJobViaCommand(options: CancelJobOptions): Promise<JobLifecycleResult> {
  const { user, jobId, reason, idempotencyKey } = options;
  return dispatchJobLifecycleCommand(
    user,
    jobId,
    "cancel",
    { reason },
    idempotencyKey
  );
}

/**
 * Authoritative DisputeJob Command Client Adapter (Task 5)
 */
export async function disputeJobViaCommand(options: DisputeJobOptions): Promise<JobLifecycleResult> {
  const { user, jobId, reason, idempotencyKey } = options;
  return dispatchJobLifecycleCommand(
    user,
    jobId,
    "dispute",
    { reason },
    idempotencyKey
  );
}

/**
 * Authoritative Job Edit Adapter (AT-CJ-JOB-07)
 * Updates the job and synchronizes public_job_cards atomically on the server.
 */
export async function updateJobViaCommand(options: {
  user: User;
  jobId: string;
  payload: Record<string, any>;
}): Promise<{ success: boolean; jobId: string; job: Record<string, any>; publicCardSynced: boolean }> {
  const { user, jobId, payload } = options;
  if (!user || !user.uid) {
    throw new Error("Authentication required: you must be signed in to update a job.");
  }
  if (!jobId) {
    throw new Error("Job ID is required.");
  }
  const token = await user.getIdToken();
  const response = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/update`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error || data?.message || `Job update failed with status ${response.status}`);
  }
  return data;
}

/**
 * Submits milestone deliverables for homeowner review (AT-CJ-MILESTONE-01)
 */
export async function submitMilestoneWorkViaApi(options: {
  user: User;
  jobId: string;
  quoteId: string;
  milestoneId: string;
  deliverableNotes: string;
  deliverablePhotos?: string[];
}): Promise<{ success: boolean; status: string; milestone: any }> {
  const { user, jobId, quoteId, milestoneId, deliverableNotes, deliverablePhotos } = options;
  if (!user || !user.uid) throw new Error("Authentication required.");
  const token = await user.getIdToken();
  const response = await fetch(getApiUrl("/api/milestones/submit-work"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jobId, quoteId, milestoneId, deliverableNotes, deliverablePhotos }),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error || data?.message || "Failed to submit milestone deliverables");
  }
  return data;
}

/**
 * Homeowner review decision for submitted milestone work (AT-CJ-MILESTONE-01)
 */
export async function reviewMilestoneWorkViaApi(options: {
  user: User;
  jobId: string;
  quoteId: string;
  milestoneId: string;
  decision: "approve" | "request_revision";
  revisionReason?: string;
}): Promise<{ success: boolean; status: string; milestone: any }> {
  const { user, jobId, quoteId, milestoneId, decision, revisionReason } = options;
  if (!user || !user.uid) throw new Error("Authentication required.");
  const token = await user.getIdToken();
  const response = await fetch(getApiUrl("/api/milestones/review-work"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jobId, quoteId, milestoneId, decision, revisionReason }),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error || data?.message || "Failed to review milestone deliverables");
  }
  return data;
}

/**
 * Server-Authoritative Job Delete / Archive Adapter (Slice 3)
 * Atomically deletes or soft-archives the job and cleans up public_job_cards.
 */
export async function deleteJobViaCommand(options: {
  user: User;
  jobId: string;
  mode?: "delete" | "archive";
}): Promise<{ success: boolean; jobId: string; mode: "delete" | "archive"; deleted: boolean; publicCardRemoved: boolean }> {
  const { user, jobId, mode = "delete" } = options;
  if (!user || !user.uid) {
    throw new Error("Authentication required: you must be signed in to delete or archive a job.");
  }
  if (!jobId) {
    throw new Error("Job ID is required.");
  }
  const token = await user.getIdToken();
  const response = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/delete`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ mode }),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error || data?.message || `Failed to ${mode} job with status ${response.status}`);
  }
  return data;
}

/**
 * Server-Authoritative Job Scheduling / Reschedule Adapter (Slice 3)
 */
export async function executeJobScheduleActionViaApi(options: {
  user: User;
  jobId: string;
  action: "propose_reschedule" | "accept_reschedule" | "reject_reschedule" | "confirm_booking";
  proposedDate?: string;
  reason?: string;
}): Promise<{
  success: boolean;
  jobId: string;
  action: string;
  scheduledDate?: string | null;
  isConfirmedByTradesperson?: boolean;
  rescheduleProposal?: Record<string, any> | null;
  calendarSynced: boolean;
}> {
  const { user, jobId, action, proposedDate, reason } = options;
  if (!user || !user.uid) {
    throw new Error("Authentication required.");
  }
  if (!jobId) {
    throw new Error("Job ID is required.");
  }
  const token = await user.getIdToken();
  const response = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/schedule-action`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action, proposedDate, reason }),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error || data?.message || `Failed to update job schedule (${response.status})`);
  }
  return data;
}

/**
 * Phase 3: Two-step Completion Sign-Off Request (Assigned Trader -> Homeowner)
 */
export async function requestCompletionSignOffViaCommand(options: {
  user: User;
  jobId: string;
  completionNotes?: string;
}): Promise<{
  success: boolean;
  jobId: string;
  completionRequestedAt: string;
  completionRequestNotes?: string | null;
}> {
  const { user, jobId, completionNotes } = options;
  if (!user || !user.uid) {
    throw new Error("Authentication required.");
  }
  if (!jobId) {
    throw new Error("Job ID is required.");
  }
  const token = await user.getIdToken();
  const response = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/request-completion`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ completionNotes: completionNotes?.trim() || undefined }),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error || data?.message || `Failed to request completion sign-off (${response.status})`);
  }
  return data;
}

