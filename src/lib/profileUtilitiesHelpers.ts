/**
 * Canonical Phase D23 Helpers — Minor Profile Utilities & Account Settings
 *
 * Pure TypeScript module (safe for client UI and Vitest unit tests).
 * Covers:
 * - Safe storage read/write guards (for restricted iframes / Safari private mode)
 * - Classic / Mobile Friendly UI mode normalization
 * - Auth provider detection for Biometric / Quick-Sign-In enrollment (Google vs Email/Password)
 * - NaN-safe `phantomFeesSaved` currency formatting
 * - Null-safe `My Hiring Projects` job status formatting
 * - Help & Support ticket payload validation & sanitization (`support_tickets`)
 * - UK GDPR account deletion confirmation validation
 */

export type AppUiMode = "classic" | "mobile";

export type SupportTicketCategory =
  | "account_profile"
  | "jobs_quotes"
  | "payments_billing"
  | "verification"
  | "technical_bug"
  | "safety_dispute"
  | "other";

export const SUPPORT_TICKET_CATEGORIES: ReadonlyArray<{
  id: SupportTicketCategory;
  label: string;
}> = [
  { id: "account_profile", label: "Account & Profile" },
  { id: "jobs_quotes", label: "Jobs & Quotes" },
  { id: "payments_billing", label: "Payments, Payouts & Billing" },
  { id: "verification", label: "ID & Trade Verification" },
  { id: "technical_bug", label: "App Issue / Bug Report" },
  { id: "safety_dispute", label: "Safety or Job Dispute" },
  { id: "other", label: "General Enquiry" },
] as const;

export const ALLOWED_SUPPORT_CATEGORIES: readonly SupportTicketCategory[] =
  SUPPORT_TICKET_CATEGORIES.map((c) => c.id);

export const MAX_SUPPORT_SUBJECT_LENGTH = 120;
export const MIN_SUPPORT_SUBJECT_LENGTH = 4;
export const MAX_SUPPORT_MESSAGE_LENGTH = 2000;
export const MIN_SUPPORT_MESSAGE_LENGTH = 10;
export const MAX_DELETE_REASON_LENGTH = 200;

export function readSafeLocalStorage(key: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSafeLocalStorage(key: string, value: string): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeSafeLocalStorage(key: string): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function normalizeUiMode(raw: unknown, fallback: AppUiMode = "mobile"): AppUiMode {
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (normalized === "classic") return "classic";
  if (normalized === "mobile") return "mobile";
  return fallback;
}

/**
 * Checks whether a Firebase Auth user has an email/password credential attached.
 * Federated users (e.g. Google Sign-In only) return `false` so they are not blocked
 * by an unreachable password re-authentication form when enabling device email quick-fill.
 */
export function hasPasswordAuthProvider(
  providerData?: ReadonlyArray<{ providerId?: string | null }> | null
): boolean {
  if (!Array.isArray(providerData)) return false;
  return providerData.some((p) => p?.providerId === "password");
}

/**
 * Formats `phantomFeesSaved` safely without NaN/TypeError crashes on legacy or missing values.
 */
export function formatPhantomFeesSaved(rawValue: unknown): {
  amount: number;
  formatted: string;
  hasSavings: boolean;
} {
  const parsed = typeof rawValue === "number" ? rawValue : Number(rawValue);
  const amount =
    Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : 0;
  const formatted = `£${amount.toLocaleString("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
  return {
    amount,
    formatted,
    hasSavings: amount > 0,
  };
}

/**
 * Null-safe formatting for `My Hiring Projects` job status labels.
 */
export function formatHiringProjectStatus(rawStatus: unknown): {
  normalized: string;
  label: string;
} {
  const normalized =
    typeof rawStatus === "string" && rawStatus.trim().length > 0
      ? rawStatus.trim().toLowerCase()
      : "open";
  const label = normalized.replace(/_/g, " ");
  return { normalized, label };
}

/**
 * Validates and builds a Firestore-safe `support_tickets` creation payload.
 * Never sets admin-protected fields (`priority`, `adminAssigned`, `internalNotes`).
 */
export function validateAndBuildSupportTicketPayload(
  input: {
    category?: unknown;
    subject?: unknown;
    message?: unknown;
    jobId?: unknown;
  },
  identity: {
    uid: string;
    email?: string | null;
    name?: string | null;
    role?: string | null;
  }
): {
  valid: boolean;
  error?: string;
  payload?: {
    userId: string;
    userEmail: string | null;
    userName: string;
    userRole: string;
    portal: "anytrader";
    category: SupportTicketCategory;
    subject: string;
    message: string;
    jobId: string | null;
    status: "open";
    createdAtIso: string;
  };
} {
  const uid = String(identity?.uid || "").trim();
  if (!uid) {
    return { valid: false, error: "You must be signed in to submit a support ticket." };
  }

  const rawCategory = typeof input.category === "string" ? input.category.trim() : "";
  const category: SupportTicketCategory = (
    ALLOWED_SUPPORT_CATEGORIES as readonly string[]
  ).includes(rawCategory)
    ? (rawCategory as SupportTicketCategory)
    : "other";

  const subject = String(input.subject || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (subject.length < MIN_SUPPORT_SUBJECT_LENGTH) {
    return {
      valid: false,
      error: `Please enter a subject of at least ${MIN_SUPPORT_SUBJECT_LENGTH} characters.`,
    };
  }
  if (subject.length > MAX_SUPPORT_SUBJECT_LENGTH) {
    return {
      valid: false,
      error: `Subject must be ${MAX_SUPPORT_SUBJECT_LENGTH} characters or fewer.`,
    };
  }

  const message = String(input.message || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();

  if (message.length < MIN_SUPPORT_MESSAGE_LENGTH) {
    return {
      valid: false,
      error: `Please describe your issue in at least ${MIN_SUPPORT_MESSAGE_LENGTH} characters.`,
    };
  }
  if (message.length > MAX_SUPPORT_MESSAGE_LENGTH) {
    return {
      valid: false,
      error: `Message must be ${MAX_SUPPORT_MESSAGE_LENGTH} characters or fewer.`,
    };
  }

  const rawJobId = typeof input.jobId === "string" ? input.jobId.trim() : "";
  const jobId = rawJobId
    ? rawJobId.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 80) || null
    : null;

  return {
    valid: true,
    payload: {
      userId: uid,
      userEmail: identity.email ? String(identity.email).trim().slice(0, 160) : null,
      userName: String(identity.name || "AnyTrader User").trim().slice(0, 100),
      userRole: String(identity.role || "user").trim().slice(0, 40),
      portal: "anytrader",
      category,
      subject,
      message,
      jobId,
      status: "open",
      createdAtIso: new Date().toISOString(),
    },
  };
}

/**
 * Validates the UK GDPR permanent account deletion confirmation input.
 */
export function validateGdprDeleteConfirmation(input: {
  confirmationText?: unknown;
  reason?: unknown;
}): { valid: boolean; error?: string; confirmationText: string; reason?: string } {
  const confirmationText = String(input.confirmationText || "").trim();
  if (confirmationText.toUpperCase() !== "DELETE") {
    return {
      valid: false,
      error: 'Please type "DELETE" in the box below to confirm.',
      confirmationText,
    };
  }
  const cleanReason = String(input.reason || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .trim()
    .slice(0, MAX_DELETE_REASON_LENGTH);

  return {
    valid: true,
    confirmationText: "DELETE",
    reason: cleanReason || undefined,
  };
}
