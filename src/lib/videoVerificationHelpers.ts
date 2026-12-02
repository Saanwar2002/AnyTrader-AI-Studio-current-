/**
 * Phase C13 — Trader Video Credential Verification Helpers
 *
 * Pure, unit-tested utilities shared across client UI, matching engine,
 * trust badges, and Express server endpoints:
 * - Video file validation (<= 50 MB matching storage.rules, safe video MIME/extensions)
 * - Accurate MIME normalization & extension resolution (fixes WebM-as-MP4 Safari failure)
 * - Owner-scoped Firebase Storage path validation
 * - Canonical video verification status evaluation across badges, matching & public profiles
 * - Verified Video Pro subscription health check
 */

import { isTrustedFirebaseStorageUrl } from "./verificationComplianceHelpers.ts";

export const MAX_VERIFICATION_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB (matches storage.rules isValidVideo)
export const MAX_RECORDING_SECONDS = 30;
export const MAX_UPLOAD_VIDEO_DURATION_SECONDS = 60;

export const ALLOWED_VERIFICATION_VIDEO_MIME_TYPES = new Set<string>([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/ogg",
  "video/x-m4v",
]);

const ALLOWED_VIDEO_EXTENSIONS = new Set<string>(["mp4", "webm", "mov", "ogv", "m4v"]);

export type EffectiveVideoVerificationStatus =
  | "verified"
  | "pending"
  | "rejected"
  | "none";

/**
 * Strips codec parameters (e.g. "video/webm;codecs=vp9,opus" -> "video/webm")
 * so Storage metadata and server validation receive a canonical MIME type.
 */
export function normalizeVideoMimeType(rawType?: unknown): string {
  if (typeof rawType !== "string") return "";
  return rawType.split(";")[0].trim().toLowerCase();
}

/**
 * Resolves a matching file extension from the normalized video MIME type or original filename.
 */
export function resolveVideoFileExtension(
  rawMimeType?: unknown,
  fileName?: unknown
): string {
  const mime = normalizeVideoMimeType(rawMimeType);
  if (mime === "video/webm") return "webm";
  if (mime === "video/quicktime") return "mov";
  if (mime === "video/ogg") return "ogv";
  if (mime === "video/x-m4v") return "m4v";
  if (mime === "video/mp4") return "mp4";

  if (typeof fileName === "string") {
    const ext = fileName.split(".").pop()?.trim().toLowerCase() || "";
    if (ALLOWED_VIDEO_EXTENSIONS.has(ext)) return ext;
  }
  return "mp4";
}

export function validateVerificationVideoFile(
  file: { name?: string; size?: number; type?: string } | null | undefined
): { valid: boolean; error?: string; normalizedMimeType?: string; extension?: string } {
  if (!file) {
    return { valid: false, error: "Please record or select a video file first." };
  }
  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) {
    return { valid: false, error: "Selected video file appears to be empty." };
  }
  if (size > MAX_VERIFICATION_VIDEO_BYTES) {
    return {
      valid: false,
      error: "Video is too large. Please keep your video intro under 50 MB.",
    };
  }

  const normalizedMime = normalizeVideoMimeType(file.type);
  const ext = String(file.name || "").split(".").pop()?.trim().toLowerCase() || "";

  if (normalizedMime) {
    if (!ALLOWED_VERIFICATION_VIDEO_MIME_TYPES.has(normalizedMime)) {
      return {
        valid: false,
        error: "Unsupported video format. Please upload an MP4, MOV, or WebM video.",
      };
    }
    return {
      valid: true,
      normalizedMimeType: normalizedMime,
      extension: resolveVideoFileExtension(normalizedMime, file.name),
    };
  }

  if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: "Unsupported video format. Please upload an MP4, MOV, or WebM video.",
    };
  }

  const inferredMime =
    ext === "webm"
      ? "video/webm"
      : ext === "mov"
      ? "video/quicktime"
      : ext === "ogv"
      ? "video/ogg"
      : "video/mp4";

  return {
    valid: true,
    normalizedMimeType: inferredMime,
    extension: ext,
  };
}

export function isValidVideoStoragePath(storagePath: unknown, uid: string): boolean {
  if (typeof storagePath !== "string" || !uid) return false;
  const trimmed = storagePath.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (trimmed.includes("..") || trimmed.includes("\\")) return false;
  return trimmed.startsWith(`users/${uid}/video_verification/`);
}

export function isValidVerificationVideoUrl(url: unknown): boolean {
  return isTrustedFirebaseStorageUrl(url);
}

/**
 * Canonical evaluation of a tradesperson's video verification status.
 * Explicit terminal/review statuses ("rejected", "pending", "none") always win
 * over stale boolean flags so rejected or replaced videos never masquerade as verified.
 */
export function getEffectiveVideoVerificationStatus(
  trader: Record<string, any> | null | undefined
): EffectiveVideoVerificationStatus {
  if (!trader || typeof trader !== "object") return "none";

  const rawStatus = String(trader.videoVerificationStatus || "")
    .trim()
    .toLowerCase();

  if (rawStatus === "rejected") return "rejected";
  if (rawStatus === "pending") return "pending";
  if (rawStatus === "none") return "none";

  if (
    rawStatus === "verified" ||
    rawStatus === "approved" ||
    trader.isVideoVerified === true ||
    trader.videoVerified === true
  ) {
    return "verified";
  }

  return "none";
}

export function isCanonicalTraderVideoVerified(
  trader: Record<string, any> | null | undefined
): boolean {
  return getEffectiveVideoVerificationStatus(trader) === "verified";
}

/**
 * Checks whether a trader's Verified Video Pro subscription is actively entitled
 * (blocks canceled, unpaid, incomplete_expired, paused, or past-period-end states).
 */
export function hasActiveVideoProSubscription(
  trader: Record<string, any> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!trader || typeof trader !== "object") return false;
  if (trader.hasVerifiedVideoProSubscription !== true) return false;

  const status = String(trader.videoProSubscriptionStatus || "")
    .trim()
    .toLowerCase();
  if (
    status &&
    ["canceled", "cancelled", "unpaid", "incomplete_expired", "paused", "past_due"].includes(
      status
    )
  ) {
    return false;
  }

  if (typeof trader.videoProCurrentPeriodEnd === "string" && trader.videoProCurrentPeriodEnd.trim()) {
    const endMs = Date.parse(trader.videoProCurrentPeriodEnd);
    if (Number.isFinite(endMs) && endMs < nowMs) {
      return false;
    }
  }

  return true;
}

/**
 * Returns true only when a trader's credential video is genuinely verified
 * and carries a safe HTTPS playback URL for public showcase on PublicProfile.
 */
export function isPublicVideoShowcaseVisible(
  trader: Record<string, any> | null | undefined
): boolean {
  if (!isCanonicalTraderVideoVerified(trader)) return false;
  const rawUrl = typeof trader?.videoVerificationUrl === "string" ? trader.videoVerificationUrl.trim() : "";
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}
