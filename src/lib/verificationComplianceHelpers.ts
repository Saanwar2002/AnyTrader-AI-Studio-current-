/**
 * Phase C12 — Verification Center & Document Compliance Lifecycle Helpers
 *
 * Pure, unit-tested utilities shared across client UI and Express server:
 * - End-of-day UTC expiry evaluation (prevents premature mid-day expiration)
 * - Deduplicated checklist resolution (Base + Trade + Subcategory certifications)
 * - Client & server file/URL/expiry validation
 * - Authoritative credential flag derivation from active approved documents
 */

import { TRADE_CATEGORIES } from "../constants.ts";
import { getRequiredCertificationsForTrades } from "./traderCompliance.ts";

export const BASE_VERIFICATION_REQUIREMENTS = [
  "Identity Verification (Passport/Driving License)",
  "Public Liability Insurance",
] as const;

export const MAX_VERIFICATION_FILE_BYTES = 15 * 1024 * 1024; // 15 MB

export const ALLOWED_VERIFICATION_MIME_TYPES = new Set<string>([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/avif",
]);

export const EXPIRING_SOON_WINDOW_DAYS = 30;
export const MAX_EXPIRY_YEARS_AHEAD = 15;

export type EffectiveDocStatus =
  | "approved"
  | "pending"
  | "rejected"
  | "expired"
  | "missing";

export interface VerificationChecklistItem {
  certType: string;
  isBaseRequirement: boolean;
  subtitle: string;
}

export interface DerivedCredentialFlags {
  idVerified: boolean;
  publicLiabilityVerified: boolean;
  insuranceVerified: boolean;
  isGasSafeRegistered: boolean;
  isNiceicApproved: boolean;
}

export interface DocumentHealthSummary {
  expiredDocs: any[];
  expiringSoonDocs: any[];
  rejectedDocs: any[];
  pendingDocs: any[];
  approvedActiveDocs: any[];
}

/**
 * Parses a YYYY-MM-DD (or ISO) expiry string into an end-of-day UTC millisecond timestamp
 * so certificates remain valid through the end of their printed expiry date.
 */
export function parseExpiryEndOfDayMs(expiryDate?: unknown): number | null {
  if (typeof expiryDate !== "string") return null;
  const trimmed = expiryDate.trim();
  if (!trimmed) return null;

  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const ms = Date.UTC(year, month - 1, day, 23, 59, 59, 999);
    const check = new Date(ms);
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return null;
    }
    return ms;
  }

  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function getTodayUtcDateString(now: Date = new Date()): string {
  return now.toISOString().split("T")[0];
}

export function isValidVerificationExpiryDate(
  expiryDate?: unknown,
  now: Date = new Date()
): boolean {
  if (typeof expiryDate !== "string") return false;
  const trimmed = expiryDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;

  const endMs = parseExpiryEndOfDayMs(trimmed);
  if (endMs === null) return false;

  // Must not be strictly before today (UTC)
  const todayStartMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    0,
    0,
    0,
    0
  );
  if (endMs < todayStartMs) return false;

  const maxFutureMs = Date.UTC(
    now.getUTCFullYear() + MAX_EXPIRY_YEARS_AHEAD,
    now.getUTCMonth(),
    now.getUTCDate(),
    23,
    59,
    59,
    999
  );
  return endMs <= maxFutureMs;
}

export function isDocumentExpired(
  docItem: Record<string, any> | null | undefined,
  now: Date = new Date()
): boolean {
  if (!docItem) return false;
  if (String(docItem.status || "").trim().toLowerCase() === "expired") {
    return true;
  }
  const endMs = parseExpiryEndOfDayMs(docItem.expiryDate);
  if (endMs === null) return false;
  return now.getTime() > endMs;
}

export function getDaysUntilExpiry(
  expiryDate?: unknown,
  now: Date = new Date()
): number | null {
  const endMs = parseExpiryEndOfDayMs(expiryDate);
  if (endMs === null) return null;
  const diffMs = endMs - now.getTime();
  return Math.floor(diffMs / (1000 * 60 * 60 * 24));
}

export function isDocumentExpiringSoon(
  docItem: Record<string, any> | null | undefined,
  now: Date = new Date(),
  withinDays: number = EXPIRING_SOON_WINDOW_DAYS
): boolean {
  if (!docItem) return false;
  const rawStatus = String(docItem.status || "").trim().toLowerCase();
  if (rawStatus === "rejected" || rawStatus === "expired") return false;
  if (isDocumentExpired(docItem, now)) return false;
  const endMs = parseExpiryEndOfDayMs(docItem.expiryDate);
  if (endMs === null) return false;
  const windowMs = now.getTime() + withinDays * 24 * 60 * 60 * 1000;
  return endMs <= windowMs;
}

export function getEffectiveDocumentStatus(
  docItem: Record<string, any> | null | undefined,
  now: Date = new Date()
): EffectiveDocStatus {
  if (!docItem) return "missing";
  const rawStatus = String(docItem.status || "").trim().toLowerCase();
  if (rawStatus === "rejected") return "rejected";
  if (isDocumentExpired(docItem, now)) return "expired";
  if (rawStatus === "approved") return "approved";
  if (rawStatus === "pending") return "pending";
  return "missing";
}

export function canDocumentBeUploadedOrRenewed(
  docItem: Record<string, any> | null | undefined,
  now: Date = new Date()
): boolean {
  const effective = getEffectiveDocumentStatus(docItem, now);
  if (effective !== "approved") return true;
  return isDocumentExpiringSoon(docItem, now, EXPIRING_SOON_WINDOW_DAYS);
}

export function getRequiredVerificationChecklist(
  profile: Record<string, any> | null | undefined,
  catalog: ReadonlyArray<any> = TRADE_CATEGORIES
): VerificationChecklistItem[] {
  const items: VerificationChecklistItem[] = [];
  const seen = new Set<string>();

  for (const baseCert of BASE_VERIFICATION_REQUIREMENTS) {
    seen.add(baseCert.toLowerCase());
    items.push({
      certType: baseCert,
      isBaseRequirement: true,
      subtitle: "Required for all platform tradespeople",
    });
  }

  const trades = Array.isArray(profile?.trades) ? profile.trades : [];
  const subcategories = Array.isArray(profile?.subcategories) ? profile.subcategories : [];
  const certInfo = getRequiredCertificationsForTrades(trades, subcategories, catalog);

  for (const cert of certInfo.requiredCertifications) {
    const key = cert.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    items.push({
      certType: cert.trim(),
      isBaseRequirement: false,
      subtitle: "Required for your selected trade & specialist services",
    });
  }

  return items;
}

export function isTrustedFirebaseStorageUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url.trim());
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "firebasestorage.googleapis.com" ||
        parsed.hostname.endsWith(".firebasestorage.app") ||
        parsed.hostname === "storage.googleapis.com")
    );
  } catch {
    return false;
  }
}

export function isValidVerificationStoragePath(
  storagePath: unknown,
  uid: string
): boolean {
  if (typeof storagePath !== "string" || !uid) return false;
  const trimmed = storagePath.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (trimmed.includes("..") || trimmed.includes("\\")) return false;
  return (
    trimmed.startsWith(`verifications/${uid}/`) ||
    trimmed.startsWith(`users/${uid}/private/`)
  );
}

export function validateVerificationFile(file: {
  name?: string;
  size?: number;
  type?: string;
} | null | undefined): { valid: boolean; error?: string } {
  if (!file) {
    return { valid: false, error: "Please select a document file to upload." };
  }
  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) {
    return { valid: false, error: "Selected file appears to be empty." };
  }
  if (size > MAX_VERIFICATION_FILE_BYTES) {
    return {
      valid: false,
      error: "File is too large. Please upload a PDF or image under 15 MB.",
    };
  }
  const mime = String(file.type || "").trim().toLowerCase();
  const ext = String(file.name || "").split(".").pop()?.toLowerCase() || "";
  const allowedExts = new Set(["pdf", "jpg", "jpeg", "png", "webp", "heic", "heif", "avif"]);
  if (mime) {
    if (!ALLOWED_VERIFICATION_MIME_TYPES.has(mime)) {
      return {
        valid: false,
        error: "Unsupported file format. Please upload a PDF, JPG, PNG, or WEBP document.",
      };
    }
  } else if (!allowedExts.has(ext)) {
    return {
      valid: false,
      error: "Unsupported file format. Please upload a PDF, JPG, PNG, or WEBP document.",
    };
  }
  return { valid: true };
}

export function deriveVerifiedCredentialFlags(
  docs: ReadonlyArray<Record<string, any>> = [],
  now: Date = new Date()
): DerivedCredentialFlags {
  let idVerified = false;
  let publicLiabilityVerified = false;
  let isGasSafeRegistered = false;
  let isNiceicApproved = false;

  for (const d of Array.isArray(docs) ? docs : []) {
    if (!d) continue;
    if (getEffectiveDocumentStatus(d, now) !== "approved") continue;
    const typeLower = String(d.type || "").toLowerCase();
    const catLower = String(d.category || "").toLowerCase();

    if (
      catLower === "identity" ||
      typeLower.includes("identity") ||
      typeLower.includes("passport") ||
      typeLower.includes("driving license") ||
      typeLower.includes("driving licence") ||
      typeLower.includes("photo id")
    ) {
      idVerified = true;
    }
    if (
      catLower === "insurance" ||
      typeLower.includes("public liability") ||
      typeLower.includes("liability insurance")
    ) {
      publicLiabilityVerified = true;
    }
    if (typeLower.includes("gas safe")) {
      isGasSafeRegistered = true;
    }
    if (typeLower.includes("niceic") || typeLower.includes("napit")) {
      isNiceicApproved = true;
    }
  }

  return {
    idVerified,
    publicLiabilityVerified,
    insuranceVerified: publicLiabilityVerified,
    isGasSafeRegistered,
    isNiceicApproved,
  };
}

export function summarizeTraderDocumentHealth(
  docs: ReadonlyArray<Record<string, any>> = [],
  now: Date = new Date()
): DocumentHealthSummary {
  const expiredDocs: any[] = [];
  const expiringSoonDocs: any[] = [];
  const rejectedDocs: any[] = [];
  const pendingDocs: any[] = [];
  const approvedActiveDocs: any[] = [];

  for (const d of Array.isArray(docs) ? docs : []) {
    if (!d) continue;
    const status = getEffectiveDocumentStatus(d, now);
    if (status === "expired") {
      expiredDocs.push(d);
    } else if (status === "rejected") {
      rejectedDocs.push(d);
    } else if (status === "pending") {
      pendingDocs.push(d);
    } else if (status === "approved") {
      approvedActiveDocs.push(d);
      if (isDocumentExpiringSoon(d, now)) {
        expiringSoonDocs.push(d);
      }
    }
  }

  return {
    expiredDocs,
    expiringSoonDocs,
    rejectedDocs,
    pendingDocs,
    approvedActiveDocs,
  };
}
