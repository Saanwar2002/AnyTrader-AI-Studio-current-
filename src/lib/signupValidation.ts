/**
 * Canonical shared signup validation helpers used by both client UX
 * (Login / Onboarding) and server-authoritative bootstrap (`accountBootstrap.ts`).
 *
 * Covers audit findings:
 * - AF-010 / AF-205: Production kill-switch for client-side onboarding profile fallback
 * - AF-011: UK mobile / E.164 phone validation & canonical normalization
 * - AF-012: Server-enforced disposable / blocked email domain denylist
 */

export const BLOCKED_SIGNUP_EMAIL_DOMAINS: readonly string[] = [
  "temp-mail.org",
  "guerrillamail.com",
  "sharklasers.com",
  "mailinator.com",
  "dispostable.com",
  "10minutemail.com",
  "tempmail.net",
  "yopmail.com",
  "getnada.com",
  "maildrop.cc",
  "trashmail.com",
  "protonmail.com",
] as const;

const BLOCKED_DOMAIN_SET = new Set<string>(BLOCKED_SIGNUP_EMAIL_DOMAINS);

export function extractEmailDomain(email?: string | null): string {
  const raw = String(email || "").trim().toLowerCase();
  const atIndex = raw.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === raw.length - 1) return "";
  return raw.slice(atIndex + 1);
}

export function isBlockedSignupEmail(email?: string | null): boolean {
  const domain = extractEmailDomain(email);
  if (!domain) return false;
  if (BLOCKED_DOMAIN_SET.has(domain)) return true;
  for (const blocked of BLOCKED_SIGNUP_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

const UK_MOBILE_REGEX = /^(\+44|0)7\d{9}$/;
const STRICT_E164_REGEX = /^\+[1-9]\d{7,14}$/;

/**
 * Validates and normalizes UK mobile numbers (07xxxxxxxxx or +447xxxxxxxxx)
 * or strict E.164 international phone numbers (+<country><number>).
 * Returns canonical E.164 string (e.g. "+447123456789") or null if invalid.
 */
export function normalizeUkOrE164Phone(raw?: string | null): string | null {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[\s\-().]+/g, "");
  if (!cleaned) return null;

  if (UK_MOBILE_REGEX.test(cleaned)) {
    return cleaned.startsWith("0") ? `+44${cleaned.slice(1)}` : cleaned;
  }
  if (STRICT_E164_REGEX.test(cleaned)) {
    return cleaned;
  }
  return null;
}

/**
 * Production kill-switch (AF-010 / AF-205):
 * Client-side Firestore profile fallback is strictly forbidden in production builds/runtime.
 */
export function isClientProfileFallbackAllowed(nodeEnv?: string): boolean {
  return String(nodeEnv || "").trim().toLowerCase() !== "production";
}
