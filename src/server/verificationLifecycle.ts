/**
 * Phase C12 — Server-Authoritative Verification Document Submission Engine
 *
 * Replaces direct client writes to `users/{uid}.verificationDocs` with a validated,
 * transactional endpoint (`POST /api/account/verification-docs`) that:
 * - Enforces authenticated non-anonymous ownership
 * - Validates Firebase Storage URL + owner-scoped storagePath (blocks path traversal & spoofed URLs)
 * - Validates future expiry date & UK GDPR processing consent
 * - Forces status = "pending" (prevents self-approval) and attaches Admin Queue summary
 * - Preserves active verified/provisional status during pre-expiry renewals while promoting
 *   unverified/rejected/expired accounts to "pending" and syncing public_profiles
 * - Writes an immutable audit log entry
 */

import { z } from "zod";
import type { CanonicalIdentity } from "./identity.ts";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import {
  ALLOWED_VERIFICATION_MIME_TYPES,
  isTrustedFirebaseStorageUrl,
  isValidVerificationExpiryDate,
  isValidVerificationStoragePath,
} from "../lib/verificationComplianceHelpers.ts";
import { getDocumentReviewSummary } from "../services/verificationService.ts";

export const submitVerificationDocumentSchema = z
  .object({
    certType: z.string().trim().min(1, "Certificate type is required.").max(140),
    fileUrl: z
      .string()
      .trim()
      .url("A valid document URL is required.")
      .max(2048)
      .refine(
        (url) => isTrustedFirebaseStorageUrl(url),
        "Verification documents must be uploaded to Firebase Storage."
      ),
    storagePath: z.string().trim().min(1, "Storage path is required.").max(512),
    fileName: z.string().trim().min(1, "File name is required.").max(200),
    contentType: z
      .string()
      .trim()
      .max(100)
      .optional()
      .refine(
        (val) => !val || ALLOWED_VERIFICATION_MIME_TYPES.has(val.toLowerCase()),
        "Unsupported document file format. Upload a PDF, JPG, PNG, or WEBP."
      ),
    expiryDate: z.string().trim().min(1, "Expiry date is required.").max(32),
    gdprConsent: z.literal(true, {
      errorMap: () => ({
        message: "UK GDPR processing consent is required before submitting a verification document.",
      }),
    }),
    policyOrRegNumber: z.string().trim().max(64).optional(),
  })
  .strict();

export type SubmitVerificationDocumentInput = z.infer<
  typeof submitVerificationDocumentSchema
>;

export interface SubmitVerificationDocumentResult {
  success: true;
  uid: string;
  certType: string;
  verificationStatus: string;
  verificationDocs: Record<string, any>[];
  publicProfileSynced: boolean;
}

export async function executeSubmitVerificationDocumentCommand(params: {
  db: any;
  identity: CanonicalIdentity & { isAnonymous?: boolean };
  rawInput: unknown;
  now?: Date;
}): Promise<SubmitVerificationDocumentResult> {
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
      "Guest accounts cannot submit verification documents. Please sign in with a registered account."
    );
  }

  const parsed = submitVerificationDocumentSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new BadRequestError(
      firstIssue?.message || "Invalid verification document submission."
    );
  }

  const input = parsed.data;

  if (!isValidVerificationStoragePath(input.storagePath, identity.uid)) {
    throw new ForbiddenError(
      "Verification document storage path must belong to the authenticated user."
    );
  }

  if (!isValidVerificationExpiryDate(input.expiryDate, now)) {
    throw new BadRequestError(
      "Expiry date must be a valid YYYY-MM-DD date today or in the future (within 15 years)."
    );
  }

  const userRef = db.collection("users").doc(identity.uid);
  const publicRef = db.collection("public_profiles").doc(identity.uid);

  let updatedDocs: Record<string, any>[] = [];
  let finalVerificationStatus = "pending";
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
    const existingDocs: Record<string, any>[] = Array.isArray(
      userData.verificationDocs
    )
      ? userData.verificationDocs
      : [];

    const newDocEntry: Record<string, any> = {
      type: input.certType,
      status: "pending", // Server-forced: clients can NEVER self-approve
      fileUrl: input.fileUrl,
      storagePath: input.storagePath,
      fileName: input.fileName,
      ...(input.contentType ? { contentType: input.contentType.toLowerCase() } : {}),
      expiryDate: input.expiryDate,
      ...(input.policyOrRegNumber
        ? { policyOrRegNumber: input.policyOrRegNumber }
        : {}),
      gdprConsent: true,
      gdprConsentAt: nowIso,
      autoCheck: getDocumentReviewSummary(input.certType),
      uploadedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    updatedDocs = [
      ...existingDocs.filter((d) => String(d?.type || "") !== input.certType),
      newDocEntry,
    ];

    const currentStatus = String(userData.verificationStatus || "")
      .trim()
      .toLowerCase();
    const preserveActiveStatus = [
      "provisional",
      "verified",
      "vetted",
      "auditioned",
    ].includes(currentStatus);

    finalVerificationStatus = preserveActiveStatus ? currentStatus : "pending";

    const userUpdate: Record<string, any> = {
      verificationDocs: updatedDocs,
      updatedAt: nowIso,
    };
    if (!preserveActiveStatus) {
      userUpdate.verificationStatus = "pending";
    }

    tx.update(userRef, userUpdate);

    const publicExists =
      typeof publicSnap?.exists === "function"
        ? publicSnap.exists()
        : Boolean(publicSnap?.exists);

    if (!preserveActiveStatus && publicExists) {
      tx.set(
        publicRef,
        {
          verificationStatus: "pending",
          updatedAt: nowIso,
        },
        { merge: true }
      );
      publicProfileSynced = true;
    }

    const auditRef = db.collection("audit_logs").doc();
    tx.set(auditRef, {
      action: "verification_document_submitted",
      actorUid: identity.uid,
      certType: input.certType,
      expiryDate: input.expiryDate,
      storagePath: input.storagePath,
      verificationStatus: finalVerificationStatus,
      createdAt: nowIso,
    });
  });

  return {
    success: true,
    uid: identity.uid,
    certType: input.certType,
    verificationStatus: finalVerificationStatus,
    verificationDocs: updatedDocs,
    publicProfileSynced,
  };
}
