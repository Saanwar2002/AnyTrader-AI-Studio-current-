import { auth, db } from "@/src/firebase";
import { doc, getDoc, setDoc, updateDoc, serverTimestamp, collection, getDocs, query, where, limit, orderBy } from "firebase/firestore";
import { runServerAutonomousAgentTask } from "@/src/services/gemini";
import { auditAndSanitizeOutreachPack } from "@/src/lib/outreachAgentHelpers";

export interface AiAgentSettings {
  sentinelGuardEnabled: boolean;
  selfHealingDiagnosticsEnabled: boolean;
  socialCampaignEngineEnabled: boolean;
  b2bLeadScoutEnabled?: boolean;
  financialIntelligenceEnabled: boolean;
  disputeMediatorEnabled: boolean;
  complianceGuardianEnabled: boolean;
  leadConciergeEnabled: boolean;
  traderOutreachAgentEnabled?: boolean;
  materialsArbitrageEnabled?: boolean;
  traderChurnPredictorEnabled?: boolean;
  demandSurgePredictorEnabled?: boolean;
  profileOptimizationCoachEnabled?: boolean;
  autoExecuteComplianceDispatches?: boolean;
  complianceEmailAlertsEnabled?: boolean;
  autoExecuteDisputeSettlements?: boolean;
  autoPublishSocial: boolean;
  fraudSensitivity: "low" | "medium" | "high" | "strict";
  maxDailyPosts: number;
  perAgentDailyBudgetGbp?: number;
  perAgentDailyMaxRuns?: number;
  targetRegions?: string[];
  activeModel?: string;
  lastRunAt?: string;
  updatedAt?: string;
}

export interface MaterialMerchantQuote {
  merchantName: string;
  price: number;
  inStock: boolean;
  discountPct: number;
  distanceMiles: number;
  skuCode: string;
}

export interface MaterialArbitrageItem {
  id: string;
  materialName: string;
  sku?: string;
  unit?: string;
  category: string;
  retailBenchmarkPrice?: number;
  averageMarketPrice?: number;
  merchants?: MaterialMerchantQuote[];
  merchantsCompared?: Array<{
    merchantName: string;
    price: number;
    stockStatus?: string;
    distanceLabel?: string;
  }>;
  bestPrice: number;
  bestMerchant: string;
  savingsAmount: number;
  savingsPercentage?: number;
  priceSource?: "verified_catalog" | "ai_benchmark";
  arbitrageOpportunityRating?: "high" | "medium" | "low";
  suggestedTraderBroadcast: string;
}

export interface TraderChurnRiskProfile {
  id: string;
  traderName: string;
  tradeCategory: string;
  cityLocation: string;
  daysSinceLastQuote: number;
  quoteWinRatePct: number;
  quotesSubmittedLast30Days: number;
  riskLevel: "critical" | "high" | "medium" | "low";
  churnDrivers: string[];
  prescribedRetentionAction: {
    actionType: string;
    title: string;
    description: string;
    estimatedRetentionProbability: string;
    discountCode: string;
  };
}

export interface DemandSurgeForecast {
  forecastRegion: string;
  activeWeatherAlert: string;
  severity: "info" | "warning" | "emergency";
  temperatureForecast: string;
  impactWindow: string;
  projectedDemandSurges: Array<{
    category: string;
    projectedIncreasePct: number;
    primaryJobTypes: string[];
    activeTraderAvailabilityScore: "high" | "medium" | "low";
    recommendedAction: string;
    automatedSmsBroadcastDraft: string;
  }>;
  recommendedSurgeModeActive: boolean;
  estimatedSurgeCommissionGross: number;
  liveWeather?: {
    region: string;
    source: "open_meteo_live" | "manual_scenario";
    temperatureC: number | null;
    minTemp24hC: number | null;
    maxWindGustKmh: number | null;
    totalPrecip24hMm: number | null;
    derivedAlert: string;
    severity: "info" | "warning" | "emergency";
    fetchedAt: string;
  };
  generatedAt: string;
}

export interface AiAgentAuditLogEntry {
  id: string;
  agentType: string;
  action: string;
  details: string;
  summary?: string;
  payload?: any;
  latencyMs?: number;
  tokensUsed?: number;
  modelUsed?: string;
  timestamp: string;
  status: "success" | "executed" | "pending" | "failed";
  triggerSource: "autonomous_cron" | "admin_portal" | "admin_one_click";
}

export interface SecurityThreatLog {
  id: string;
  type: "duplicate_profile" | "disposable_email" | "rate_limit_abuse" | "fake_review" | "suspicious_ip";
  severity: "low" | "medium" | "high" | "critical";
  userId?: string;
  userEmail?: string;
  details: string;
  status: "detected" | "reviewing" | "resolved" | "blocked";
  detectedAt: string;
}

export interface SocialMediaCampaign {
  id: string;
  platform: "Facebook" | "Instagram" | "Twitter / X" | "LinkedIn" | "Google Ads";
  headline: string;
  bodyText: string;
  callToAction: string;
  targetAudience: "Homeowners" | "Tradespeople" | "Landlords & B2B" | "Social Housing";
  hashtags: string[];
  suggestedImagePrompt: string;
  status: "draft" | "queued" | "approved" | "published";
  createdAt: string;
  publishedAt?: string;
}

export interface DiagnosticInsight {
  id: string;
  category: "database" | "performance" | "trader_shortage" | "lead_flow";
  title: string;
  description: string;
  recommendedFix: string;
  autoFixable: boolean;
  detectedAt: string;
}

export interface BreakdownItem {
  label?: string;
  source?: string;
  category?: string;
  amount: number;
  percentage: number;
  color?: string;
  isVariable?: boolean;
}

export interface FinancialRecommendation {
  category: string;
  impact: "high" | "medium" | "low";
  suggestion: string;
  potentialMonthlySavings?: string;
}

export interface PlatformFinancialIntelligence {
  timeframe: "daily" | "weekly" | "monthly" | "yearly";
  totalRevenue: number;
  totalOutgoings: number;
  netProfit: number;
  profitMarginPct: number;
  grossEscrowVolume?: number;
  revenueBreakdown: BreakdownItem[];
  outgoingsBreakdown?: BreakdownItem[];
  outgoingBreakdown?: BreakdownItem[];
  projection30Days?: {
    projectedRevenue: number;
    projectedCosts: number;
    projectedNetProfit: number;
  };
  aiOptimizationRecommendations?: FinancialRecommendation[];
  optimizationSuggestions?: FinancialRecommendation[];
  dataScope?: {
    usersScanned: number;
    jobsScanned: number;
    propertiesScanned: number;
    ledgerEntriesScanned: number;
    totalUsersCount?: number;
    totalJobsCount?: number;
    totalPropertiesCount?: number;
    totalLedgerCount?: number;
    isSampled?: boolean;
    pricingSource: string;
  };
  generatedAt: string;
}

export interface DisputeResolutionCase {
  id: string;
  jobId: string;
  customerName: string;
  traderName: string;
  category: string;
  disputeReason: string;
  amountInDispute: number;
  evidenceSummary: string;
  proposedSettlement: {
    traderPayout: number;
    customerRefund: number;
    actionRequired: string;
    rationale: string;
  };
  status: "open" | "proposed" | "accepted" | "escalated";
  createdAt: string;
}

export interface ComplianceAuditAlert {
  id: string;
  targetUserId?: string | null;
  propertyId?: string | null;
  jobId?: string | null;
  entityType: "trader_credential" | "gotham_cp12" | "gotham_eicr" | "awaabs_law_damp";
  entityName: string;
  issueType: "expiring_soon" | "expired" | "damp_mould_sla_warning" | "unverified_registration";
  daysRemaining: number;
  details: string;
  recommendedAction: string;
  autoActionTaken: boolean;
  status: "flagged" | "reminder_sent" | "renewal_dispatched" | "resolved";
  auditDate: string;
}

export interface PrequalifiedLeadSpec {
  id: string;
  jobId: string;
  customerName: string;
  rawJobTitle: string;
  category: string;
  qualityScore: number; // 0-100 score
  alreadyAttached?: boolean;
  structuredPassportSpec: {
    applianceBrandModel?: string;
    diagnosticQuestionsAnswered: string[];
    photoVideoAttached: boolean;
    urgencyLevel: "emergency" | "same_day" | "standard";
    estimatedLaborHours: number;
  };
  conciergeSummary: string;
  status: "raw_post" | "prequalified" | "dispatched_to_traders";
  processedAt: string;
}

export const DEFAULT_AI_AGENT_SETTINGS: AiAgentSettings = {
  sentinelGuardEnabled: false,
  selfHealingDiagnosticsEnabled: false,
  socialCampaignEngineEnabled: false,
  b2bLeadScoutEnabled: false,
  financialIntelligenceEnabled: false,
  disputeMediatorEnabled: false,
  complianceGuardianEnabled: false,
  leadConciergeEnabled: false,
  traderOutreachAgentEnabled: false,
  materialsArbitrageEnabled: false,
  traderChurnPredictorEnabled: false,
  demandSurgePredictorEnabled: false,
  profileOptimizationCoachEnabled: true,
  autoExecuteComplianceDispatches: false,
  autoExecuteDisputeSettlements: false,
  autoPublishSocial: false,
  fraudSensitivity: "medium",
  maxDailyPosts: 3,
  targetRegions: ["Greater Manchester", "London", "West Midlands", "Yorkshire"],
};

/**
 * Fetches the persistent AI Agent Ecosystem configuration from the authoritative server endpoint
 * (falling back to direct Firestore read if needed).
 */
export async function getAiAgentSettings(): Promise<AiAgentSettings> {
  try {
    const res = await fetch("/api/admin/agents/settings", {
      method: "GET",
      headers: await getAdminAuthHeaders(),
    });
    if (res.ok) {
      const payload = await res.json().catch(() => ({} as any));
      if (payload?.settings) {
        return {
          ...DEFAULT_AI_AGENT_SETTINGS,
          ...payload.settings,
          ...(payload.activeModel ? { activeModel: payload.activeModel } : {}),
        } as AiAgentSettings;
      }
    }
  } catch (err) {
    console.warn("Could not fetch AI agent settings from server API, trying Firestore fallback:", err);
  }

  try {
    const configRef = doc(db, "platform_settings", "ai_agent_ecosystem");
    const snap = await getDoc(configRef);
    if (snap.exists()) {
      return { ...DEFAULT_AI_AGENT_SETTINGS, ...snap.data() } as AiAgentSettings;
    }
  } catch (err) {
    console.warn("Could not fetch AI agent settings from Firestore, returning defaults:", err);
  }
  return DEFAULT_AI_AGENT_SETTINGS;
}

/**
 * Fetches strictly non-secret public platform flags from `platform_settings/public_flags`.
 * Secret/admin webhook URLs and API keys are never stored or exposed on this document.
 */
export async function getPublicPlatformFlags(): Promise<Record<string, boolean | string | number>> {
  try {
    const flagsSnap = await getDoc(doc(db, "platform_settings", "public_flags"));
    if (flagsSnap.exists()) {
      const data = flagsSnap.data() || {};
      const safeFlags: Record<string, boolean | string | number> = {};
      for (const [k, v] of Object.entries(data)) {
        if (/webhook|apikey|api_key|secret|token|password/i.test(k)) continue;
        if (typeof v === "boolean" || typeof v === "string" || typeof v === "number") {
          safeFlags[k] = v;
        }
      }
      return safeFlags;
    }
  } catch (err) {
    console.warn("Could not fetch public platform flags:", err);
  }
  return {};
}

/**
 * Updates the persistent AI Agent Ecosystem settings via the RBAC-protected server endpoint,
 * which mirrors `profileOptimizationCoachEnabled` to `platform_settings/public_flags` and writes
 * a governance audit log entry.
 */
export async function updateAiAgentSettings(newSettings: Partial<AiAgentSettings>): Promise<boolean> {
  try {
    const res = await fetch("/api/admin/agents/settings", {
      method: "POST",
      headers: await getAdminAuthHeaders(),
      body: JSON.stringify(newSettings),
    });
    if (res.ok) {
      return true;
    }
    const errBody = await res.json().catch(() => ({} as any));
    console.error("Failed to update AI Agent settings via server:", res.status, errBody?.error);
    return false;
  } catch (err) {
    console.error("Failed to update AI Agent settings:", err);
    return false;
  }
}

async function invokeServerAgentScan<T>(agentType: string, payload: Record<string, any> = {}): Promise<T> {
  const response = await fetch("/api/admin/agents/scan", {
    method: "POST",
    headers: await getAdminAuthHeaders(),
    body: JSON.stringify({ agentType, payload }),
  });
  const body = await response.json().catch(() => ({} as any));
  if (!response.ok || body?.data === undefined) {
    throw new Error(body?.error || `Agent scan '${agentType}' unavailable (${response.status})`);
  }
  return body.data as T;
}

/**
 * Runs the Autonomous Sentinel Guard Agent scan server-side across full bounded Firestore collections.
 */
export async function runSentinelGuardScan(
  _users?: any[],
  _logs?: any[],
  settings?: AiAgentSettings
): Promise<SecurityThreatLog[]> {
  const data = await invokeServerAgentScan<any>("sentinel_guard", {
    fraudSensitivity: settings?.fraudSensitivity || "medium",
  });
  return Array.isArray(data) ? data : Array.isArray(data?.threats) ? data.threats : [];
}

/**
 * Runs the Social Growth & AI Campaign Engine server-side using live Firestore categories and verified reviews.
 */
export async function generateSocialCampaigns(
  _jobs?: any[],
  _reviews?: any[],
  settings?: AiAgentSettings
): Promise<SocialMediaCampaign[]> {
  const data = await invokeServerAgentScan<any>("social_campaigns", {
    targetRegions: settings?.targetRegions || ["Greater Manchester", "London"],
    maxDailyPosts: settings?.maxDailyPosts || 3,
  });
  return Array.isArray(data) ? data : Array.isArray(data?.campaigns) ? data.campaigns : [];
}

/**
 * Runs Platform Self-Healing Diagnostics server-side with real measured Firestore round-trip latency
 * and live supply-vs-demand category gaps.
 */
export async function runPlatformDiagnostics(
  _users?: any[],
  _jobs?: any[]
): Promise<DiagnosticInsight[]> {
  const data = await invokeServerAgentScan<any>("platform_diagnostics", {});
  return Array.isArray(data) ? data : Array.isArray(data?.insights) ? data.insights : [];
}

/**
 * Runs Financial Intelligence Analysis server-side using live Pricing Catalog tiers, Gotham B2B SaaS
 * licensing, payment_ledger / completed jobs commissions, real Stripe rail fees, and live Gemini spend.
 */
export async function runFinancialIntelligenceAnalysis(
  _users?: any[],
  _jobs?: any[],
  timeframe: "daily" | "weekly" | "monthly" | "yearly" = "monthly"
): Promise<PlatformFinancialIntelligence> {
  return invokeServerAgentScan<PlatformFinancialIntelligence>("financial_intelligence", { timeframe });
}

/**
 * Runs the AI Dispute Mediator & Guarantee Arbitrator Agent scan server-side across ALL open disputed jobs.
 */
export async function runDisputeMediatorScan(
  _jobs?: any[],
  _settings?: AiAgentSettings
): Promise<DisputeResolutionCase[]> {
  const data = await invokeServerAgentScan<any>("dispute_mediator", {});
  return Array.isArray(data) ? data : Array.isArray(data?.cases) ? data.cases : [];
}

/**
 * Runs the Compliance & Certification Guardian Agent scan server-side across traders, properties, and open jobs.
 */
export async function runComplianceGuardianScan(
  _users?: any[],
  _jobs?: any[],
  _settings?: AiAgentSettings
): Promise<ComplianceAuditAlert[]> {
  const data = await invokeServerAgentScan<any>("compliance_guardian", {});
  return Array.isArray(data) ? data : Array.isArray(data?.alerts) ? data.alerts : [];
}

/**
 * Runs the AI Customer Concierge & Pre-Qualification Agent scan server-side across open homeowner job posts.
 */
export async function runCustomerConciergeScan(
  _jobs?: any[],
  _settings?: AiAgentSettings
): Promise<PrequalifiedLeadSpec[]> {
  const data = await invokeServerAgentScan<any>("lead_concierge", {});
  return Array.isArray(data) ? data : Array.isArray(data?.specs) ? data.specs : [];
}

/* ============================================================================
   TRADER OUTREACH & PROSPECTING AI AGENT (Directory / Yellow Pages Onboarding)
============================================================================ */

export interface TraderProspectLead {
  id: string;
  businessName: string;
  contactName?: string;
  tradeCategory: string; // e.g., "Plumbing & Heating", "Electrical", "Roofing"
  cityLocation: string; // e.g., "Manchester", "Birmingham", "London SE1"
  phone: string;
  email?: string;
  source: "Yellow Pages" | "Yell.com" | "Google Maps" | "Checkatrade" | "Manual Direct" | "Other Directory";
  rating?: string; // e.g., "4.9★ (42 reviews)"
  notes?: string;
  isSample?: boolean;
  status: "new" | "campaign_drafted" | "contacted_whatsapp" | "contacted_email" | "followed_up" | "onboarded" | "declined";
  aiOutreachPack?: {
    emailSubject: string;
    emailBody: string;
    whatsappMessage: string;
    callScript: {
      opening: string;
      valuePitch: string;
      objectionHandlers: { objection: string; response: string }[];
      closingCallToAction: string;
    };
    valueHighlights: string[];
    onboardingStrategyBlueprint?: {
      primaryTargetAngle: string;
      estimatedConversionProbability: string;
      recommendedSequence: string[];
      psychologicalTriggers: string[];
      competitorDifferentiator: string;
    };
    complianceAudit?: {
      isFullyCompliant: boolean;
      violationsDetected: string[];
      verifiedScopeVersion: string;
    };
    strategy1OnboardingUrl: string;
    generatedAt: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface HomeownerOutreachCampaign {
  targetCityOrPostcode: string;
  focusCategory: string; // e.g. "Boiler Servicing", "Roofing Repairs", "Property Passport Digital Twin", "Emergency Trades"
  nextdoorCommunityPost: {
    title: string;
    body: string;
    callToAction: string;
  };
  propertyPassportInvite: {
    headline: string;
    emailOrLetterBody: string;
    valuePoints: string[];
  };
  voucherReferralCampaign: {
    headline: string;
    shareableWhatsAppText: string;
    voucherAmount: string; // e.g. "£20"
  };
  localPrintFlyerCopy: {
    frontHeadline: string;
    backDetails: string[];
    footerDisclaimer: string;
  };
  gdprComplianceNotice: string;
  generatedAt: string;
}

/**
 * Sanitizes and validates platform scope compliance for generated trader outreach packs.
 */
export function sanitizeAndValidatePlatformScope<T>(pack: T) {
  return auditAndSanitizeOutreachPack(pack);
}

/**
 * Uses the server AI model to generate a bespoke, scope-compliant outreach pack
 * for a trader lead imported from Yellow Pages / Yell / Google Maps.
 */
export async function generateTraderOutreachPack(lead: TraderProspectLead): Promise<TraderProspectLead["aiOutreachPack"]> {
  const referralTag = `OUTREACH_${lead.id.substring(0, 8)}`;
  const onboardingUrl = `https://anytrader.app/trader/register?ref=${referralTag}`;
  const now = new Date().toISOString();

  // Standard fallback pack in case Gemini API is offline
  const fallbackPack: TraderProspectLead["aiOutreachPack"] = {
    emailSubject: `Exclusive Partnership for ${lead.businessName} - Zero Upfront Lead Fees on AnyTrader`,
    emailBody: `Hi ${lead.contactName || "Team at " + lead.businessName},

We noticed ${lead.businessName}'s outstanding reputation in ${lead.cityLocation} for ${lead.tradeCategory}.

We would love to invite you to join AnyTrader — the UK's premier trade platform built for established local professionals.

Unlike traditional directory and lead sites that charge £500+ annual fees or £25-£50 per lead whether you win the job or not:
- ⚡ £0 Monthly Listing Fee & £0 to Receive Job Specs or Submit Quotes
- ⚡ 0 Upfront Lead Fees — Pay only a success fee (15% PAYG, down to 3-10% on Pro tiers) when you complete a job and get paid
- ⚡ Instant payouts directly to your bank account via Stripe
- ⚡ Complete Property Passport specs (appliance brand, error codes, photos) attached before you quote
- ⚡ Strategy 1 In-App WhatsApp Privacy Bridge (no personal phone exposure)

You can claim your free verified trader account in under 2 minutes here:
${onboardingUrl}

Best regards,
Outreach & Partnerships Team
AnyTrader UK`,
    whatsappMessage: `Hi ${lead.contactName || lead.businessName}! We saw your great ${lead.rating || "reviews"} for ${lead.tradeCategory} in ${lead.cityLocation}. AnyTrader connects local verified trades with homeowners with £0 upfront lead fees & £0 monthly cost. Claim your profile in 2 mins: ${onboardingUrl}`,
    callScript: {
      opening: `Hello, is this ${lead.contactName || lead.businessName}? My name is [Your Name] from AnyTrader UK in ${lead.cityLocation}.`,
      valuePitch: `We're short of top-rated ${lead.tradeCategory} specialists in ${lead.cityLocation} for verified homeowner jobs. Unlike lead gen sites that charge upfront fees per lead win or lose, AnyTrader is completely free to list and quote — you only pay a success fee (15% PAYG default, down to 3% for high volume) when a job is completed and you get paid via Stripe.`,
      objectionHandlers: [
        {
          objection: "We already use Checkatrade or Rated People.",
          response: "We completely understand! The key difference is AnyTrader charges zero subscription and zero upfront lead fees. You never pay for unverified leads — you only pay a success fee when you actually win and complete a job, making it a zero-risk extra channel."
        },
        {
          objection: "How much does it cost?",
          response: "It is 100% free to list, receive job specs, and submit quotes. There are no upfront fees. You only pay a success fee (15% on PAYG, down to 10%, 5%, or 3% on Pro tiers) when a job is successfully completed and funds are released to your bank via Stripe."
        }
      ],
      closingCallToAction: "Can I send you a 1-tap WhatsApp link right now so you can take a 2-minute look when you're off the tools?"
    },
    valueHighlights: [
      "£0 Monthly Subscription & 0 Upfront Lead Fees (vs £500+ on traditional sites)",
      "Success-based fee ONLY on completed jobs (15% PAYG, down to 3% on Pro)",
      `High homeowner demand for ${lead.tradeCategory} in ${lead.cityLocation}`,
      "Property Passport specs (brand, model, error codes) pre-loaded before quoting"
    ],
    onboardingStrategyBlueprint: {
      primaryTargetAngle: `Zero-Risk Supplementary Lead Channel & Pre-Inspected Specs for ${lead.tradeCategory}`,
      estimatedConversionProbability: "86%",
      recommendedSequence: [
        "Step 1: 1-Tap WhatsApp Intro with Pre-Inspected Spec Demo",
        "Step 2: Follow-Up Email with Annual Fee vs AnyTrader Comparison",
        "Step 3: 60s Cold Call using Tailored Rebuttals",
        "Step 4: Final WhatsApp Reminder before Onboarding Expiry"
      ],
      psychologicalTriggers: [
        "Zero Upfront Lead Risk (Pay ONLY on completed work)",
        "No £500+ Annual Listing Sunk Cost",
        "Pre-Priced & Pre-Inspected Property Passport Specs"
      ],
      competitorDifferentiator: `Unlike directories (e.g. Checkatrade/Yell) charging £500+ fixed fees or £25-£50 per unverified lead win or lose, AnyTrader is £0 to list and charges £0 upfront lead fees.`
    },
    strategy1OnboardingUrl: onboardingUrl,
    generatedAt: now
  };

  try {
    const parsed = await runServerAutonomousAgentTask("trader_outreach_pack", { lead, onboardingUrl });
    if (parsed) {
      const rawPack = {
        emailSubject: parsed.emailSubject || fallbackPack.emailSubject,
        emailBody: parsed.emailBody || fallbackPack.emailBody,
        whatsappMessage: parsed.whatsappMessage || fallbackPack.whatsappMessage,
        callScript: parsed.callScript || fallbackPack.callScript,
        valueHighlights: parsed.valueHighlights || fallbackPack.valueHighlights,
        onboardingStrategyBlueprint: parsed.onboardingStrategyBlueprint || fallbackPack.onboardingStrategyBlueprint,
        strategy1OnboardingUrl: onboardingUrl,
        generatedAt: now
      };

      const complianceCheck = sanitizeAndValidatePlatformScope(rawPack);
      return {
        ...complianceCheck.sanitizedPack,
        complianceAudit: complianceCheck.complianceAudit,
        strategy1OnboardingUrl: onboardingUrl,
        generatedAt: now
      };
    }
  } catch (err) {
    console.warn("Failed to generate AI outreach pack with server proxy, returning fallback:", err);
  }

  const fallbackCheck = sanitizeAndValidatePlatformScope(fallbackPack);
  return {
    ...fallbackCheck.sanitizedPack,
    complianceAudit: fallbackCheck.complianceAudit,
    strategy1OnboardingUrl: onboardingUrl,
    generatedAt: now
  };
}

/**
 * Parses raw copied text from Yellow Pages / Yell.com / Google Maps / Directory pages
 * into structured TraderProspectLead objects via the authenticated server AI proxy.
 */
export async function parseUnstructuredTraderText(rawText: string, defaultSource: TraderProspectLead["source"] = "Yellow Pages"): Promise<Partial<TraderProspectLead>[]> {
  if (!rawText || !rawText.trim()) return [];

  const now = new Date().toISOString();

  try {
    const parsed = await runServerAutonomousAgentTask("parse_raw_leads", { rawText });
    if (parsed && Array.isArray(parsed.leads)) {
      return parsed.leads.map((item: any, idx: number) => ({
        id: `LEAD_${Date.now()}_${idx}`,
        businessName: item.businessName || "Directory Prospect",
        contactName: item.contactName || "",
        tradeCategory: item.tradeCategory || "General Trade",
        cityLocation: item.cityLocation || "UK",
        phone: typeof item.phone === "string" ? item.phone.trim() : "",
        email: typeof item.email === "string" ? item.email.trim() : "",
        source: defaultSource,
        rating: item.rating || "",
        notes: item.notes || "",
        status: "new" as const,
        createdAt: now,
        updatedAt: now
      }));
    }
  } catch (err) {
    console.warn("Failed to parse unstructured directory text via server:", err);
    // Basic regex parser fallback
    const phoneRegex = /(?:0|\+44)[0-9\s-]{9,13}/g;
    const phones = rawText.match(phoneRegex) || [];
    return [{
      businessName: rawText.split("\n")[0]?.substring(0, 40) || "Imported Trader",
      tradeCategory: "General Trade",
      cityLocation: "UK",
      phone: phones[0]?.trim() || "",
      source: defaultSource,
      status: "new",
      createdAt: now,
      updatedAt: now
    }];
  }

  return [];
}

/**
 * Generates a tailored, GDPR-compliant Homeowner & Public Onboarding Outreach Campaign
 * for a specific city or postcode district via the authenticated server AI proxy.
 */
export async function generateHomeownerOutreachPack(
  targetCityOrPostcode: string = "Manchester / M1",
  focusCategory: string = "Multi-Service Ecosystem (Trades, Pet Care, Tutoring, Babysitting, Car Detailing)"
): Promise<HomeownerOutreachCampaign> {
  const now = new Date().toISOString();

  const fallbackCampaign: HomeownerOutreachCampaign = {
    targetCityOrPostcode,
    focusCategory,
    nextdoorCommunityPost: {
      title: `🏡 Trusted local services in ${targetCityOrPostcode}: From verified trades to pet sitting, tutoring, babysitting & car detailing`,
      body: `Hi neighbors! If you're looking for trustworthy local pros in ${targetCityOrPostcode}, AnyTrader connects you directly with verified local experts across ALL essential services. Whether you need an emergency plumber, a vetted dog walker, a private GCSE maths tutor, an experienced babysitter, a mobile car valeter, or bulky appliance delivery, you get instant upfront pricing, video-verified profiles, and £0 booking fees.`,
      callToAction: "Post any request for free or claim your Property & Family Service Hub at https://anytrader.app"
    },
    propertyPassportInvite: {
      headline: `Claim your Free Property & Home Digital Twin Passport in ${targetCityOrPostcode}`,
      emailOrLetterBody: `Dear Resident / Homeowner,\n\nKeep all your property boiler specs, EPC certificates, pet care preferences, and trusted local service history in one secure digital vault. Next time you need a trade repair, pet sitting, tutoring, or mobile car detailing, local verified professionals receive your exact requirements before quoting—giving you 100% price transparency and zero hidden fees.\n\nClaim your free Property Passport today: https://anytrader.app/passport`,
      valuePoints: [
        "Free lifetime digital storage for CP12 gas, EICR electrical, and pet care instructions",
        "1-Tap dispatch for Trades, Pet Sitting, Tutoring, Babysitting & Mobile Car Detailing",
        "Automated maintenance reminders & 100% Stripe Escrow payment protection"
      ]
    },
    voucherReferralCampaign: {
      headline: "Give £20 to a Neighbor, Get £20 off Any Service (Trades, Pet Care, Tutoring, Babysitting)",
      shareableWhatsAppText: `Hey! I use AnyTrader to get verified local pros for home repairs, pet sitting, tutoring, babysitting, and car detailing. Use my link to get £20 credit towards your first service: https://anytrader.app/invite?ref=MCR20`,
      voucherAmount: "£20"
    },
    localPrintFlyerCopy: {
      frontHeadline: `Verified Local Pros in ${targetCityOrPostcode}: Trades, Pet Sitting, Tutoring, Babysitting & Mobile Car Detailing`,
      backDetails: [
        "🐶 Pet Care & Dog Walking: DBS-checked & video-verified local animal lovers",
        "📚 Academic Tutoring & Babysitting: Qualified tutors & vetted local childcare pros",
        "🛠️ Trusted Trades & Car Detailing: Upfront price guides with 100% Stripe Escrow protection"
      ],
      footerDisclaimer: "AnyTrader is 100% free for homeowners & residents to post requests and store property records."
    },
    gdprComplianceNotice: "Strict PECR & GDPR Compliant: B2C outreach uses inbound community posts, voluntary Property Passport invites, and opt-in neighbor referral links. No unsolicited personal SMS/email spam.",
    generatedAt: now
  };

  try {
    const parsed = await runServerAutonomousAgentTask("community_campaign_pack", { targetCityOrPostcode, focusCategory });
    if (parsed) {
      return {
        targetCityOrPostcode,
        focusCategory,
        nextdoorCommunityPost: parsed.nextdoorCommunityPost || fallbackCampaign.nextdoorCommunityPost,
        propertyPassportInvite: parsed.propertyPassportInvite || fallbackCampaign.propertyPassportInvite,
        voucherReferralCampaign: parsed.voucherReferralCampaign || fallbackCampaign.voucherReferralCampaign,
        localPrintFlyerCopy: parsed.localPrintFlyerCopy || fallbackCampaign.localPrintFlyerCopy,
        gdprComplianceNotice: parsed.gdprComplianceNotice || fallbackCampaign.gdprComplianceNotice,
        generatedAt: now
      };
    }
  } catch (err) {
    console.warn("Failed to generate Homeowner outreach pack with server proxy:", err);
  }

  return fallbackCampaign;
}

async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : "";
    if (idToken) {
      headers.Authorization = `Bearer ${idToken}`;
    }
  } catch {
    // Ignore token lookup error; server will enforce 401
  }
  return headers;
}

/**
 * Executes an on-demand AI scan for Material Arbitrage via authenticated backend endpoint.
 * Fails honestly when backend/AI is unavailable rather than fabricating demo items.
 */
export async function runMaterialsArbitrageScan(region: string = "Greater Manchester"): Promise<{
  items: MaterialArbitrageItem[];
  executiveSummary: string;
  topSavingsCategory: string;
  generatedAt: string;
}> {
  const response = await fetch("/api/admin/agents/scan", {
    method: "POST",
    headers: await getAdminAuthHeaders(),
    body: JSON.stringify({
      agentType: "materials_arbitrage",
      payload: { region }
    })
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok || !data?.data) {
    throw new Error(data?.error || `Materials arbitrage scan unavailable (${response.status})`);
  }
  return data.data;
}

/**
 * Executes an on-demand AI scan for Trader Churn & Retention via authenticated backend endpoint.
 */
export async function runTraderChurnPredictorScan(sampleTraders: any[] = []): Promise<{
  profiles: TraderChurnRiskProfile[];
  overallRetentionHealthScore: number | null;
  highRiskCount: number;
  recommendedInterventionSummary: string;
  generatedAt: string;
}> {
  const response = await fetch("/api/admin/agents/scan", {
    method: "POST",
    headers: await getAdminAuthHeaders(),
    body: JSON.stringify({
      agentType: "trader_churn",
      payload: { sampleTraders }
    })
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok || !data?.data) {
    throw new Error(data?.error || `Trader churn scan unavailable (${response.status})`);
  }
  return data.data;
}

/**
 * Executes an on-demand AI scan for Dynamic Weather & Demand Surge via authenticated backend endpoint.
 * Defaults to LIVE_UK_WEATHER (real Open-Meteo regional feed) unless an explicit what-if scenario is selected.
 */
export async function runDemandSurgePredictorScan(
  region: string = "UK Wide",
  weatherCondition: string = "LIVE_UK_WEATHER"
): Promise<DemandSurgeForecast & { liveWeather?: any }> {
  const response = await fetch("/api/admin/agents/scan", {
    method: "POST",
    headers: await getAdminAuthHeaders(),
    body: JSON.stringify({
      agentType: "demand_surge",
      payload: { region, weatherCondition }
    })
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok || !data?.data) {
    throw new Error(data?.error || `Demand surge scan unavailable (${response.status})`);
  }
  return data.data;
}

/**
 * 1-Click Closed-Loop Action Executor
 */
export async function executeAgentAction(
  actionType: string,
  payload: any,
  agentName: string = "AI_ECOSYSTEM_AGENT"
): Promise<{
  success: boolean;
  executed?: boolean;
  outcomeMessage: string;
  redirectTab?: string;
  details?: Record<string, any>;
  executedAt: string;
}> {
  const response = await fetch("/api/admin/agents/execute-action", {
    method: "POST",
    headers: await getAdminAuthHeaders(),
    body: JSON.stringify({ actionType, payload, agentName })
  });
  const data = await response.json().catch(() => ({} as any));
  if (!response.ok) {
    throw new Error(data?.error || `Failed to execute agent action ${actionType} (${response.status})`);
  }
  return data;
}

/**
 * Fetches persistent audit logs from backend or Firestore (returns [] when empty — never synthetic seeds).
 */
export async function getAiAgentAuditLogs(): Promise<AiAgentAuditLogEntry[]> {
  try {
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : "";
    if (idToken) {
      const response = await fetch("/api/admin/agents/audit-logs", {
        headers: { Authorization: `Bearer ${idToken}` }
      });
      if (response.ok) {
        const data = await response.json();
        if (data.logs && Array.isArray(data.logs)) {
          return data.logs;
        }
      }
    }
  } catch (err) {
    console.warn("Could not fetch audit logs from API, trying direct Firestore:", err);
  }

  try {
    const logsCol = collection(db, "ai_agent_audit_logs");
    const q = query(logsCol, orderBy("timestamp", "desc"), limit(50));
    const snap = await getDocs(q);
    if (!snap.empty) {
      return snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as AiAgentAuditLogEntry));
    }
  } catch (err) {
    console.warn("Direct Firestore audit logs query notice:", err);
  }

  return [];
}

/**
 * Records an entry into the persistent AI Agent Audit Logs
 */
export async function logAiAgentAuditAction(entry: Partial<AiAgentAuditLogEntry>): Promise<boolean> {
  const fullEntry = {
    agentType: entry.agentType || "AI_AGENT",
    action: entry.action || "SYSTEM_ACTION",
    details: entry.details || "Action recorded",
    summary: entry.summary || entry.details || "",
    payload: entry.payload || {},
    timestamp: entry.timestamp || new Date().toISOString(),
    status: entry.status || "success",
    triggerSource: entry.triggerSource || "admin_portal"
  };

  try {
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : "";
    const res = await fetch("/api/admin/agents/audit-logs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify(fullEntry)
    });
    if (!res.ok) {
      throw new Error(`Audit log endpoint rejected (${res.status})`);
    }
    return true;
  } catch (err) {
    console.warn("Failed to write agent audit log via server:", err);
    return false;
  }
}

export interface MerchantCatalogRecord {
  id: string;
  materialName: string;
  sku: string;
  category: string;
  merchantName: string;
  unit: string;
  tradePrice: number;
  retailPrice: number;
  region: string;
  updatedAt?: string;
}

export interface AgentRoiSummaryResponse {
  dateKey: string;
  guardrailSettings: {
    perAgentDailyBudgetGbp: number;
    perAgentDailyMaxRuns: number;
  };
  roi: {
    retentionOffersIssued: number;
    retentionOffersRedeemed: number;
    retentionRedemptionRatePct: number;
    conciergeBriefedJobs: number;
    avgQuotesOnBriefedJobs: number;
    complianceRemindersDispatched: number;
    verifiedCatalogSkus: number;
    queuedSocialDrafts: number;
  };
  dailyUsageByAgent: Array<{
    agentType: string;
    runs: number;
    tokensUsed: number;
    estimatedCostGbp: number;
    failureCount: number;
    consecutiveFailures: number;
    lastStatus: string;
    lastError: string | null;
    isAlerting: boolean;
  }>;
  consecutiveFailureAlerts: Array<{
    agentType: string;
    consecutiveFailures: number;
    lastError: string | null;
  }>;
  generatedAt: string;
}

export async function fetchAgentRoiSummary(): Promise<AgentRoiSummaryResponse | null> {
  try {
    const res = await fetch("/api/admin/agents/roi-summary", {
      method: "GET",
      headers: await getAdminAuthHeaders(),
    });
    const data = await res.json().catch(() => ({} as any));
    if (!res.ok || !data?.success) return null;
    return data as AgentRoiSummaryResponse;
  } catch {
    return null;
  }
}

export async function fetchMerchantPriceCatalog(): Promise<MerchantCatalogRecord[]> {
  try {
    const res = await fetch("/api/admin/merchant-catalog", {
      method: "GET",
      headers: await getAdminAuthHeaders(),
    });
    const data = await res.json().catch(() => ({} as any));
    if (!res.ok || !Array.isArray(data?.items)) return [];
    return data.items;
  } catch {
    return [];
  }
}

export async function upsertMerchantPriceCatalog(
  items: Array<Partial<MerchantCatalogRecord>>
): Promise<{ upsertedCount: number; items: MerchantCatalogRecord[] }> {
  const res = await fetch("/api/admin/merchant-catalog", {
    method: "POST",
    headers: await getAdminAuthHeaders(),
    body: JSON.stringify({ items }),
  });
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to save merchant catalog items.");
  }
  return { upsertedCount: Number(data.upsertedCount || 0), items: data.items || [] };
}

export async function deleteMerchantPriceCatalogItem(itemId: string): Promise<boolean> {
  const res = await fetch(`/api/admin/merchant-catalog/${encodeURIComponent(itemId)}`, {
    method: "DELETE",
    headers: await getAdminAuthHeaders(),
  });
  return res.ok;
}





