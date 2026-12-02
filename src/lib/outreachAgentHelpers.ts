export type OutreachScheduleStatusType = "disabled" | "scheduled" | "expired" | "active";

export interface OutreachScheduleConfig {
  enabled: boolean;
  postcodes: string[];
  startDate: string;
  endDate: string;
  targetAudience: "all" | "traders_b2b" | "homeowners_b2c";
  campaignName: string;
}

export interface OutreachScopeComplianceAudit {
  isFullyCompliant: boolean;
  violationsDetected: string[];
  verifiedScopeVersion: string;
}

/**
 * Normalizes UK / international phone strings into clean E.164 digits for WhatsApp wa.me links.
 * Converts UK leading `0` (e.g. `07700 900123`) to `447700900123` and strips `00` IDD prefix.
 * Returns null when fewer than 10 digits remain.
 */
export function formatUkWhatsAppNumber(rawPhone: unknown): string | null {
  if (typeof rawPhone !== "string") return null;
  const trimmed = rawPhone.trim();
  if (!trimmed) return null;

  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;

  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.startsWith("0") && digits.length >= 10 && digits.length <= 11) {
    digits = `44${digits.slice(1)}`;
  }

  if (digits.length < 10 || digits.length > 15) {
    return null;
  }
  return digits;
}

export function buildWhatsAppOutreachUrl(rawPhone: unknown, message: string): string | null {
  const e164 = formatUkWhatsAppNumber(rawPhone);
  if (!e164) return null;
  const cleanMsg = String(message || "").trim();
  return `https://wa.me/${e164}${cleanMsg ? `?text=${encodeURIComponent(cleanMsg)}` : ""}`;
}

export function isValidOutreachEmail(rawEmail: unknown): boolean {
  if (typeof rawEmail !== "string") return false;
  const trimmed = rawEmail.trim();
  if (!trimmed || trimmed.length > 160) return false;
  if (/[\r\n\u0000-\u001F\u007F]/.test(trimmed)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function buildMailtoOutreachUrl(
  rawEmail: unknown,
  subject: string,
  body: string
): string | null {
  if (!isValidOutreachEmail(rawEmail)) return null;
  const cleanEmail = String(rawEmail).trim();
  const cleanSubject = String(subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  const cleanBody = String(body || "").trim().slice(0, 4000);
  return `mailto:${encodeURIComponent(cleanEmail)}?subject=${encodeURIComponent(cleanSubject)}&body=${encodeURIComponent(cleanBody)}`;
}

export function buildOutreachQueueIdempotencyKey(
  leadId: string,
  channel: string,
  nowMs: number = Date.now()
): string {
  const safeLead = String(leadId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 80);
  const safeChannel = String(channel || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 20);
  const utcDay = new Date(Number.isFinite(nowMs) ? nowMs : Date.now())
    .toISOString()
    .slice(0, 10);
  return `${safeLead}__${safeChannel}__${utcDay}`;
}

interface ScopeRule {
  id: string;
  label: string;
  pattern: RegExp;
  replacement: string;
}

const OUT_OF_SCOPE_RULES: ScopeRule[] = [
  {
    id: "guaranteed_jobs_or_income",
    label: "Unauthorized job volume or fixed income guarantee",
    pattern: /\bguarante(?:e|ed|ing)\s+(?:\d+\s+)?(?:jobs?|work|leads?|income|earnings)\b/gi,
    replacement: "access to local homeowner job requests",
  },
  {
    id: "unauthorized_zero_commission_promo",
    label: "Unauthorized 0% commission waiver promise",
    pattern: /\b0%\s+(?:commission|platform\s+fees?)\s+(?:forever|for\s+life|on\s+your\s+first\s+\d+\s+jobs?)\b/gi,
    replacement: "£0 upfront lead fees with transparent completed-job platform fees",
  },
  {
    id: "stale_video_match_boost_35",
    label: "Outdated +35% video match boost figure (actual boost is +25 reputation points)",
    pattern: /\+35%?\s*(?:match\s*(?:score\s*)?(?:points?|boost))/gi,
    replacement: "+25 reputation match score points",
  },
  {
    id: "skip_statutory_verification",
    label: "Claim suggesting statutory verification can be bypassed",
    pattern: /\bskip(?:ping)?\s+(?:gas\s+safe|eicr|pli|insurance|statutory|identity)\s*(?:checks?|verification)?\b/gi,
    replacement: "fast online verification of credentials",
  },
  {
    id: "free_tools_or_cash_bonus",
    label: "Unauthorized physical giveaway or cash sign-up bonus",
    pattern: /\b(?:free\s+(?:physical\s+)?tools?|cash\s+sign[\s-]?up\s+bonus)\b/gi,
    replacement: "free trader profile listing",
  },
];

function sanitizeTextForScope(text: string, violations: Set<string>): string {
  let result = text;
  for (const rule of OUT_OF_SCOPE_RULES) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(result)) {
      violations.add(rule.label);
      rule.pattern.lastIndex = 0;
      result = result.replace(rule.pattern, rule.replacement);
    }
  }
  return result;
}

function deepSanitizeValue(value: any, violations: Set<string>): any {
  if (typeof value === "string") {
    return sanitizeTextForScope(value, violations);
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepSanitizeValue(item, violations));
  }
  if (value && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepSanitizeValue(v, violations);
    }
    return out;
  }
  return value;
}

/**
 * Scans and sanitizes generated outreach pack copy against AnyTrader platform scope guardrails.
 */
export function auditAndSanitizeOutreachPack<T>(pack: T): {
  sanitizedPack: T;
  complianceAudit: OutreachScopeComplianceAudit;
} {
  const violations = new Set<string>();
  const sanitizedPack = deepSanitizeValue(pack, violations) as T;
  const violationsDetected = Array.from(violations);

  return {
    sanitizedPack,
    complianceAudit: {
      isFullyCompliant: violationsDetected.length === 0,
      violationsDetected,
      verifiedScopeVersion: "TradeOS Scope v2.5",
    },
  };
}

export function evaluateOutreachScheduleStatus(
  schedule: OutreachScheduleConfig,
  nowMs: number = Date.now()
): { status: OutreachScheduleStatusType; label: string; color: string } {
  if (!schedule.enabled) {
    return {
      status: "disabled",
      label: "Schedule Inactive (All Open)",
      color: "text-slate-200 bg-slate-800 border-white/20",
    };
  }

  const now = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
  const todayUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  const startMs = Date.parse(`${schedule.startDate}T00:00:00.000Z`);
  const endMs = Date.parse(`${schedule.endDate}T23:59:59.999Z`);

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return {
      status: "expired",
      label: "Invalid Campaign Dates",
      color: "text-rose-200 bg-rose-500/20 border-rose-400/50",
    };
  }

  if (todayUtcMs < startMs) {
    const daysUntil = Math.max(1, Math.ceil((startMs - todayUtcMs) / (1000 * 60 * 60 * 24)));
    return {
      status: "scheduled",
      label: `Scheduled (Starts in ${daysUntil}d)`,
      color: "text-amber-200 bg-amber-500/20 border-amber-400/50",
    };
  }

  if (todayUtcMs > endMs) {
    return {
      status: "expired",
      label: "Expired Campaign Window",
      color: "text-rose-200 bg-rose-500/20 border-rose-400/50",
    };
  }

  const remainingDays = Math.max(1, Math.ceil((endMs - todayUtcMs) / (1000 * 60 * 60 * 24)));
  return {
    status: "active",
    label: `Active (${remainingDays}d remaining)`,
    color: "text-emerald-200 bg-emerald-500/20 border-emerald-400/50",
  };
}

export function buildAdminTestCampaignPayload(params: {
  testType: "trader" | "homeowner" | "both";
  campaignName: string;
  postcodes: string[];
}): { emailSubject: string; emailBody: string; whatsappText: string } {
  const safeCampaign = params.campaignName.trim() || "AnyTrader Outreach";
  const areaLabel = params.postcodes.length > 0 ? params.postcodes.join(", ") : "UK";
  const primaryArea = params.postcodes[0] || "UK";

  const traderEmailBlock =
    `=== TRADER B2B ONBOARDING PITCH ===\n` +
    `Subject: AnyTrader UK Partnership — £0 upfront lead fees for tradespeople in ${primaryArea}\n` +
    `Body: Hi there! Connect directly with verified homeowners in ${areaLabel}. Enjoy £0 monthly listing fees, £0 upfront lead fees, optional Verified Video badge (+25 reputation match score points once verified), and direct Stripe payouts.\n\n`;

  const homeownerEmailBlock =
    `=== HOMEOWNER B2C CAMPAIGN ===\n` +
    `Headline: Claim your free Property Digital Twin Passport in ${primaryArea}\n` +
    `Referral Link: https://anytrader.app/invite?ref=ADMIN20\n\n`;

  const emailSections: string[] = [];
  if (params.testType === "trader" || params.testType === "both") {
    emailSections.push(traderEmailBlock);
  }
  if (params.testType === "homeowner" || params.testType === "both") {
    emailSections.push(homeownerEmailBlock);
  }

  const waSections: string[] = [
    `*AnyTrader UK Test Outreach Campaign*`,
    `*Campaign:* ${safeCampaign}`,
    `*Target Postcodes:* ${areaLabel}`,
    "",
  ];
  if (params.testType === "trader" || params.testType === "both") {
    waSections.push(
      `*Trader B2B Pitch:* Join AnyTrader with £0 upfront lead fees, £0 monthly listing fees, and optional Verified Video credentials (+25 reputation match score points once verified).`
    );
  }
  if (params.testType === "homeowner" || params.testType === "both") {
    waSections.push(
      `*Homeowner B2C Offer:* Claim your free Property Digital Twin Passport & compare verified local trades: https://anytrader.app/invite?ref=ADMIN20`
    );
  }

  return {
    emailSubject: `[AnyTrader Test Campaign] ${safeCampaign}`,
    emailBody:
      `Hi Admin,\n\nHere is your scope-compliant test outreach payload for ${safeCampaign}:\n\n` +
      emailSections.join("") +
      `AnyTrader Growth Engine — Platform Scope Compliant`,
    whatsappText: waSections.join("\n"),
  };
}
