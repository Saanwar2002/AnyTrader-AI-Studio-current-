/**
 * Phase C13 — Server-Authoritative Video Credential Submission Engine
 *
 * Replaces direct client writes to `users/{uid}.videoVerificationUrl` / `videoVerificationStatus`
 * with a transactional endpoint (`POST /api/account/video-verification`) that:
 * - Blocks unauthenticated and anonymous guest callers
 * - Validates Firebase Storage URL + owner-scoped `users/{uid}/video_verification/...` path
 * - Validates safe video MIME type, file size (<= 50 MB), and duration bounds
 * - Forces `videoVerificationStatus = "pending"`, `videoVerified = false`, `isVideoVerified = false`
 *   (strictly preventing self-verification) and clears any previous rejection reason
 * - Immediately retracts any stale public video on `public_profiles/{uid}` during re-upload
 *   until Admin approves the replacement video (eliminates private/public split-brain)
 * - Writes an immutable `audit_logs` record
 */

import { z } from "zod";
import type { CanonicalIdentity } from "./identity.ts";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import {
  ALLOWED_VERIFICATION_VIDEO_MIME_TYPES,
  MAX_VERIFICATION_VIDEO_BYTES,
  isValidVerificationVideoUrl,
  isValidVideoStoragePath,
  normalizeVideoMimeType,
} from "../lib/videoVerificationHelpers.ts";

export const submitVideoVerificationSchema = z
  .object({
    videoUrl: z
      .string()
      .trim()
      .url("A valid video URL is required.")
      .max(2048)
      .refine(
        (url) => isValidVerificationVideoUrl(url),
        "Verification videos must be uploaded to Firebase Storage."
      ),
    storagePath: z.string().trim().min(1, "Storage path is required.").max(512),
    contentType: z
      .string()
      .trim()
      .max(120)
      .optional()
      .refine((val) => {
        if (!val) return true;
        const normalized = normalizeVideoMimeType(val);
        return ALLOWED_VERIFICATION_VIDEO_MIME_TYPES.has(normalized);
      }, "Unsupported video format. Please upload an MP4, MOV, or WebM video."),
    fileSizeBytes: z
      .number()
      .int()
      .positive()
      .max(MAX_VERIFICATION_VIDEO_BYTES, "Video must be 50 MB or smaller.")
      .optional(),
    durationSeconds: z
      .number()
      .finite()
      .min(1, "Video intro is too short.")
      .max(120, "Video intro must be 60 seconds or shorter.")
      .optional(),
  })
  .strict();

export type SubmitVideoVerificationInput = z.infer<
  typeof submitVideoVerificationSchema
>;

export interface SubmitVideoVerificationResult {
  success: true;
  uid: string;
  videoVerificationUrl: string;
  videoVerificationStatus: "pending";
  videoVerificationTimestamp: string;
  publicProfileSynced: boolean;
}

export async function executeSubmitVideoVerificationCommand(params: {
  db: any;
  identity: CanonicalIdentity & { isAnonymous?: boolean };
  rawInput: unknown;
  now?: Date;
}): Promise<SubmitVideoVerificationResult> {
  const { db, identity, rawInput } = params;
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();

  if (!db) {
    throw new BadRequestError("Database service unavailable.");
  }
  if (!identity?.uid) {
    throw new ForbiddenError("Authentication required.");
  }
  if (identity.isAnonymous === true) {
    throw new ForbiddenError(
      "Guest accounts cannot submit video verification. Please sign in with a registered account."
    );
  }

  const parsed = submitVideoVerificationSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new BadRequestError(
      firstIssue?.message || "Invalid video credential submission."
    );
  }

  const input = parsed.data;
  if (!isValidVideoStoragePath(input.storagePath, identity.uid)) {
    throw new ForbiddenError(
      "Video verification storage path must belong to the authenticated user."
    );
  }

  const normalizedMime = input.contentType
    ? normalizeVideoMimeType(input.contentType)
    : undefined;

  const userRef = db.collection("users").doc(identity.uid);
  const publicRef = db.collection("public_profiles").doc(identity.uid);
  let publicProfileSynced = false;

  await db.runTransaction(async (tx: any) => {
    const [userSnap, publicSnap] = await Promise.all([
      tx.get(userRef),
      tx.get(publicRef),
    ]);

    const userExists =
      typeof userSnap?.exists === "function"
        ? userSnap.exists()
        : Boolean(userSnap?.exists);
    if (!userExists) {
      throw new NotFoundError("User profile not found.");
    }

    const userData =
      (typeof userSnap.data === "function" ? userSnap.data() : userSnap.data) ||
      {};
    if (userData.isDisabled === true || userData.accountStatus === "suspended") {
      throw new ForbiddenError(
        "Disabled or suspended accounts cannot submit video credentials."
      );
    }

    tx.update(userRef, {
      videoVerificationUrl: input.videoUrl,
      videoVerificationStoragePath: input.storagePath,
      ...(normalizedMime ? { videoVerificationContentType: normalizedMime } : {}),
      ...(typeof input.durationSeconds === "number"
        ? { videoVerificationDurationSeconds: Math.round(input.durationSeconds) }
        : {}),
      videoVerificationStatus: "pending", // Server-forced: clients can NEVER self-verify
      videoVerified: false,
      isVideoVerified: false,
      videoVerificationRejectionReason: null,
      videoVerificationTimestamp: nowIso,
      updatedAt: nowIso,
    });

    const publicExists =
      typeof publicSnap?.exists === "function"
        ? publicSnap.exists()
        : Boolean(publicSnap?.exists);
    if (publicExists) {
      tx.set(
        publicRef,
        {
          videoVerificationStatus: "pending",
          videoVerified: false,
          isVideoVerified: false,
          videoVerificationUrl: null, // Hold off public display until Admin approves replacement
          updatedAt: nowIso,
        },
        { merge: true }
      );
      publicProfileSynced = true;
    }

    const auditRef = db.collection("audit_logs").doc();
    tx.set(auditRef, {
      action: "video_verification_submitted",
      actorUid: identity.uid,
      storagePath: input.storagePath,
      ...(normalizedMime ? { contentType: normalizedMime } : {}),
      ...(typeof input.fileSizeBytes === "number"
        ? { fileSizeBytes: input.fileSizeBytes }
        : {}),
      videoVerificationStatus: "pending",
      createdAt: nowIso,
    });
  });

  return {
    success: true,
    uid: identity.uid,
    videoVerificationUrl: input.videoUrl,
    videoVerificationStatus: "pending",
    videoVerificationTimestamp: nowIso,
    publicProfileSynced,
  };
}
