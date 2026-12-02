import { sendNotification } from "@/src/firebase";
import { polishBio } from "@/src/services/gemini";
import { TRADE_CATEGORIES } from "@/src/constants";
import { fetchCoachDemandGaps } from "./searchOptimizationService";
import { isTradeProviderAccount } from "@/src/lib/accountRoles";
import { summarizeTraderDocumentHealth } from "@/src/lib/verificationComplianceHelpers";
import { hasConfiguredStandardRates, sanitizeFaqsList } from "@/src/lib/ratesAndFaqsHelpers";
import {
  buildTruthfulDefaultBio,
  filterRelevantDemandGaps,
  getCoachPayoutStatus,
  getCoachVideoStatus,
  type ProfileCoachState,
} from "@/src/lib/profileCoachHelpers";

export type { ProfileCoachState };

function toTitleCase(str: string): string {
  return str.replace(/\w\S*/g, (txt) => txt.charAt(0).toUpperCase() + txt.substring(1).toLowerCase());
}

export type ProfileAuditActionType =
  | "apply_bio"
  | "add_skill"
  | "upload_video"
  | "upload_portfolio"
  | "verify_credentials"
  | "configure_rates"
  | "configure_faqs"
  | "setup_payment"
  | "update_setting"
  | "upgrade_subscription"
  | "explore_ads"
  | "activate_priority_alerts";

export interface ProfileAuditSuggestion {
  id: string;
  category: "bio" | "skills" | "credentials" | "payments" | "settings" | "subscriptions" | "pricing";
  title: string;
  impact: "high" | "medium" | "low";
  description: string;
  currentValue?: string | string[];
  suggestedValue?: string | string[];
  actionType: ProfileAuditActionType;
  actionLabel: string;
  isApplied?: boolean;
}

export interface ProfileAuditResult {
  lastAuditedAt: string;
  healthScore: number; // 0 to 100
  status: "optimized" | "needs_attention" | "critical_gaps";
  totalSuggestions: number;
  unreadSuggestionsCount: number;
  summary: string;
  suggestions: ProfileAuditSuggestion[];
  professionalBioDraft?: string;
  recommendedSkillsToAdd?: string[];
  auditType: "initial_signup" | "periodic_audit" | "manual_request";
}

/**
 * Executes the AI Profile Optimization & Readiness Coach Agent audit.
 * Audits trader or homeowner profile completeness, truthful wording,
 * category skill parity, demand gaps, credentials, rates/FAQs, and payment/settings readiness.
 */
export async function auditProfileAndAccountReadiness(
  profile: any,
  forceFresh: boolean = false,
  coachState?: ProfileCoachState
): Promise<ProfileAuditResult> {
  if (!profile || !profile.uid) {
    return {
      lastAuditedAt: new Date().toISOString(),
      healthScore: 50,
      status: "needs_attention",
      totalSuggestions: 1,
      unreadSuggestionsCount: 1,
      summary: "Profile details missing or incomplete.",
      suggestions: [
        {
          id: "missing_profile",
          category: "settings",
          title: "Complete Initial Profile Setup",
          impact: "high",
          description: "Your profile information needs to be set up to start matching with jobs.",
          actionType: "update_setting",
          actionLabel: "Edit Profile",
        },
      ],
      auditType: "initial_signup",
    };
  }

  // Respect cached audit if not forcing fresh and last audit was within 14 days
  const existingAudit: ProfileAuditResult | undefined = profile.aiProfileAudit;
  if (!forceFresh && existingAudit && existingAudit.lastAuditedAt) {
    const daysSinceLastAudit =
      (Date.now() - new Date(existingAudit.lastAuditedAt).getTime()) / (1000 * 60 * 60 * 24);
    if (Number.isFinite(daysSinceLastAudit) && daysSinceLastAudit < 14) {
      return existingAudit;
    }
  }

  const isTrader = isTradeProviderAccount(profile);
  const auditType: "initial_signup" | "periodic_audit" | "manual_request" = forceFresh
    ? "manual_request"
    : !existingAudit
      ? "initial_signup"
      : "periodic_audit";

  const suggestions: ProfileAuditSuggestion[] = [];
  let points = 100;

  // 1. BIO & PROFESSIONAL DESCRIPTION AUDIT
  const rawBio = String(profile.bio || profile.description || "").trim();
  let professionalBioDraft = rawBio;

  if (isTrader) {
    if (!rawBio || rawBio.length < 30) {
      points -= 20;
      const generatedBio = buildTruthfulDefaultBio(profile);
      professionalBioDraft = generatedBio;
      suggestions.push({
        id: "sug_bio_short",
        category: "bio",
        title: "Enhance Professional Bio & Service Intro",
        impact: "high",
        description:
          "Your bio is currently very short or empty. A clear, accurate description helps homeowners understand your trade and builds confidence when comparing quotes.",
        currentValue: rawBio || "(Empty Bio)",
        suggestedValue: generatedBio,
        actionType: "apply_bio",
        actionLabel: "Apply Professional Bio",
      });
    } else if (forceFresh) {
      // Only invoke live Gemini bio refinement on explicit fresh re-audits to avoid silent unnecessary AI calls
      try {
        const tradesStr = (Array.isArray(profile.trades) ? profile.trades : []).join(", ") || "General Trade";
        const tagsStr = (Array.isArray(profile.tags) ? profile.tags : []).join(", ") || "";
        const aiText = await polishBio(rawBio, tradesStr, tagsStr);
        const cleanAiText = String(aiText || "").trim();
        if (cleanAiText.length > 20 && cleanAiText.toLowerCase() !== rawBio.toLowerCase()) {
          professionalBioDraft = cleanAiText;
          suggestions.push({
            id: "sug_bio_refine",
            category: "bio",
            title: "Upgrade to Professional Plain-English Bio",
            impact: "medium",
            description:
              "AI reframed your bio into clear, plain English for homeowners without changing your verified facts or adding unverified claims.",
            currentValue: rawBio,
            suggestedValue: cleanAiText,
            actionType: "apply_bio",
            actionLabel: "Apply Polished Bio",
          });
        }
      } catch (e) {
        console.warn("Gemini bio refinement skipped:", e);
      }
    }
  }

  // 2. CATEGORY SKILL PARITY & LOCAL DEMAND GAP ANALYSIS
  const recommendedSkillsToAdd: string[] = [];
  if (isTrader) {
    const userTrades: string[] = Array.isArray(profile.trades)
      ? profile.trades.filter((t: unknown): t is string => typeof t === "string" && t.trim().length > 0)
      : profile.trade
        ? [String(profile.trade)]
        : [];
    const userServices: string[] = Array.isArray(profile.services)
      ? profile.services
      : Array.isArray(profile.skills)
        ? profile.skills
        : [];

    const seenRecommended = new Set<string>();
    userTrades.forEach((tradeName) => {
      const categoryObj = TRADE_CATEGORIES.find(
        (c) => c.name.toLowerCase() === tradeName.toLowerCase()
      );
      if (categoryObj && Array.isArray(categoryObj.subcategories)) {
        categoryObj.subcategories.forEach((subcat) => {
          const lower = subcat.toLowerCase();
          if (
            !seenRecommended.has(lower) &&
            !userServices.some((s) => String(s || "").toLowerCase() === lower)
          ) {
            seenRecommended.add(lower);
            recommendedSkillsToAdd.push(subcat);
          }
        });
      }
    });

    if (recommendedSkillsToAdd.length > 0) {
      points -= 12;
      const topRecommended = recommendedSkillsToAdd.slice(0, 4);
      suggestions.push({
        id: "sug_skills_gap",
        category: "skills",
        title: "Add Missing Category Search Keywords",
        impact: "high",
        description: `Homeowners frequently search for these sub-services in your main categories: ${topRecommended.join(", ")}. Confirm and add only the services you are qualified to carry out.`,
        currentValue: userServices,
        suggestedValue: topRecommended,
        actionType: "add_skill",
        actionLabel: `Review & Confirm (${topRecommended.length})`,
      });
    }

    // 2b. SERVER-MEDIATED UNMATCHED SEARCH DEMAND GAPS (PII-free aggregated telemetry)
    try {
      const demandGaps = await fetchCoachDemandGaps(25);
      const relevantUnmatched = filterRelevantDemandGaps(demandGaps, userTrades, userServices, 3);

      relevantUnmatched.forEach((item) => {
        const displayTerm = toTitleCase(item.query);
        suggestions.push({
          id: `sug_demand_${item.normalizedQuery}`,
          category: "skills",
          title: `Local Search Demand: "${displayTerm}"`,
          impact: "high",
          description: `Homeowners searched for "${item.query}"${item.searchCount > 1 ? ` (${item.searchCount} times)` : ""}${item.postcodeArea ? ` around ${item.postcodeArea}` : ""} in your trade category with limited matches. Confirm if you offer this service to capture these leads.`,
          currentValue: userServices,
          suggestedValue: [displayTerm],
          actionType: "add_skill",
          actionLabel: `Review "${displayTerm}"`,
        });
      });
    } catch (telemetryErr) {
      console.warn("Demand gap audit skipped:", telemetryErr);
    }
  }

  // 3. CREDENTIALS, VIDEO VERIFICATION & PORTFOLIO MEDIA
  if (isTrader) {
    const videoStatus = getCoachVideoStatus(profile);
    if (!videoStatus.isVerified) {
      points -= videoStatus.status === "pending" ? 5 : 15;
      if (videoStatus.status === "rejected") {
        suggestions.push({
          id: "sug_video_rejected",
          category: "credentials",
          title: "Re-Record Your Video Intro Verification",
          impact: "high",
          description:
            "Your previous video intro was not approved. Record a clear 15–30 second intro to unlock the Video Verified badge (+35 match points).",
          actionType: "upload_video",
          actionLabel: "Re-Record Video",
        });
      } else if (videoStatus.status === "none") {
        suggestions.push({
          id: "sug_video_verified",
          category: "credentials",
          title: "Record 15-Second Video Intro (+35 Match Boost)",
          impact: "high",
          description:
            "Profiles with an admin-verified video intro build instant homeowner trust and earn +35 matching points.",
          actionType: "upload_video",
          actionLabel: "Record Video Intro",
        });
      }
    }

    const portfolioCount = Array.isArray(profile.portfolio)
      ? profile.portfolio.length
      : Array.isArray(profile.galleryImages)
        ? profile.galleryImages.length
        : 0;
    if (portfolioCount < 3) {
      points -= 10;
      suggestions.push({
        id: "sug_portfolio_photos",
        category: "credentials",
        title: "Upload Past Job Work Photos",
        impact: "medium",
        description: `You currently have ${portfolioCount} portfolio photo(s). Adding 3–5 clear photos of completed work helps homeowners evaluate workmanship.`,
        actionType: "upload_portfolio",
        actionLabel: "Add Work Photos",
      });
    }

    const docHealth = summarizeTraderDocumentHealth(
      Array.isArray(profile.verificationDocs) ? profile.verificationDocs : []
    );
    const expiredDocsCount = docHealth.expiredDocs.length;
    if (expiredDocsCount > 0) {
      points -= 15;
      suggestions.push({
        id: "sug_docs_expired",
        category: "credentials",
        title: `Renew ${expiredDocsCount} Expired Verification Document(s)`,
        impact: "high",
        description:
          "One or more of your compliance documents have expired. Upload a renewed certificate in Verification Center to restore full verified badges.",
        actionType: "verify_credentials",
        actionLabel: "Renew Documents",
      });
    } else if (!profile.insuranceVerified && !profile.publicLiabilityVerified) {
      points -= 10;
      suggestions.push({
        id: "sug_insurance_cert",
        category: "credentials",
        title: "Verify Public Liability Insurance",
        impact: "medium",
        description:
          "Homeowners look for verified Public Liability Insurance before accepting quotes. Upload your certificate in Verification Center for review.",
        actionType: "verify_credentials",
        actionLabel: "Verify Insurance",
      });
    }
  }

  // 4. STANDARD RATES & CUSTOMER FAQS READINESS (PHASE C15 ALIGNMENT)
  if (isTrader) {
    if (!hasConfiguredStandardRates(profile)) {
      points -= 8;
      suggestions.push({
        id: "sug_standard_rates",
        category: "pricing",
        title: "Publish Standard Call-Out & Hourly Rates",
        impact: "medium",
        description:
          "Showing clear guide rates (including £0 Free call-out if applicable) reduces back-and-forth messaging and attracts higher-intent quote requests.",
        actionType: "configure_rates",
        actionLabel: "Set Standard Rates",
      });
    }

    if (sanitizeFaqsList(profile.faqs).length === 0) {
      points -= 5;
      suggestions.push({
        id: "sug_customer_faqs",
        category: "pricing",
        title: "Add 2–3 Customer FAQs to Your Public Profile",
        impact: "low",
        description:
          "Answer common homeowner questions (guarantees, materials, emergency cover) upfront on your public profile.",
        actionType: "configure_faqs",
        actionLabel: "Add FAQs",
      });
    }
  }

  // 5. ACCOUNT & PAYMENT READINESS CHECK
  const payoutStatus = getCoachPayoutStatus(profile);
  const hasPaymentSetup = isTrader
    ? payoutStatus.isReady
    : Boolean(profile.stripeCustomerId || profile.paymentMethodAdded || payoutStatus.isReady);

  if (!hasPaymentSetup) {
    points -= 12;
    suggestions.push({
      id: "sug_payment_setup",
      category: "payments",
      title: isTrader
        ? payoutStatus.state === "incomplete"
          ? "Finish Stripe Payout Verification"
          : "Connect Stripe Payout Account"
        : "Add Saved Payment Method",
      impact: "high",
      description: isTrader
        ? payoutStatus.state === "incomplete"
          ? "Your Stripe payout onboarding is still incomplete. Finish verification to receive direct milestone escrow payouts."
          : "Connect your bank account via Stripe Connect so escrow milestone releases pay out directly to you."
        : "Add a default payment method for quick job deposits and bookings.",
      actionType: "setup_payment",
      actionLabel: isTrader
        ? payoutStatus.state === "incomplete"
          ? "Finish Payout Setup"
          : "Setup Stripe Payouts"
        : "Add Payment Method",
    });
  }

  // 6. CONTACT & SERVICE POSTCODE COMPLETENESS
  const hasPhone = Boolean(profile.phone || profile.phoneNumber || profile.mobile);
  const hasPostcode = Boolean(profile.postcode || profile.location?.postcode);

  if (!hasPhone || !hasPostcode) {
    points -= 10;
    suggestions.push({
      id: "sug_settings_contact",
      category: "settings",
      title: "Complete Primary Phone & Service Postcode",
      impact: "high",
      description:
        "Ensure your mobile number and service postcode are saved so local distance calculations and job notifications work accurately.",
      actionType: "update_setting",
      actionLabel: "Update Contact Details",
    });
  }

  // 7. OPTIONAL GROWTH & VISIBILITY TOOLS (TRUTHFUL TO ZERO-LEAD-FEE MODEL)
  if (isTrader) {
    const isProSubscriber =
      profile.subscriptionStatus === "active" ||
      profile.isProSubscriber === true ||
      ["pro", "elite", "business"].includes(String(profile.tierId || "").toLowerCase());

    if (!isProSubscriber) {
      suggestions.push({
        id: "sug_sub_tradeos_pro",
        category: "subscriptions",
        title: "Explore TradeOS PRO & Priority Tools",
        impact: "low",
        description:
          "AnyTrader keeps standard job quoting zero-lead-fee. Optional TradeOS PRO plans unlock higher monthly allowances, priority alerts, and business growth tools.",
        actionType: "upgrade_subscription",
        actionLabel: "View Plans & Billing",
      });
    } else {
      if (!profile.priorityAlertsEnabled && !profile.notificationSettings?.priorityAlerts) {
        suggestions.push({
          id: "sug_sub_priority_alerts",
          category: "subscriptions",
          title: "Activate Priority Urgent Job Alerts",
          impact: "medium",
          description:
            "Receive immediate alerts when urgent or matching jobs are posted within your local postcode coverage.",
          actionType: "activate_priority_alerts",
          actionLabel: "Activate Priority Alerts",
        });
      }

      if (!profile.hasActiveAdCampaign) {
        suggestions.push({
          id: "sug_sub_ad_studio",
          category: "subscriptions",
          title: "Boost Local Visibility via Ad Studio",
          impact: "low",
          description:
            "Promote your profile in local homeowner search results with transparent CPC budgets and live performance reporting.",
          actionType: "explore_ads",
          actionLabel: "Open Ad Studio",
        });
      }
    }
  }

  const acknowledgedSet = new Set(coachState?.acknowledgedSuggestionIds || []);
  const dismissedSet = new Set(coachState?.dismissedSuggestionIds || []);
  const visibleSuggestions = suggestions
    .filter((s) => !dismissedSet.has(s.id))
    .map((s) => ({
      ...s,
      isApplied: acknowledgedSet.has(s.id),
    }));
  const unreadSuggestions = visibleSuggestions.filter((s) => !s.isApplied);

  const healthScore = Math.max(10, Math.min(100, points));
  const status: "optimized" | "needs_attention" | "critical_gaps" =
    healthScore >= 90 ? "optimized" : healthScore >= 60 ? "needs_attention" : "critical_gaps";

  const auditResult: ProfileAuditResult = {
    lastAuditedAt: new Date().toISOString(),
    healthScore,
    status,
    totalSuggestions: visibleSuggestions.length,
    unreadSuggestionsCount: unreadSuggestions.length,
    summary:
      status === "optimized" || unreadSuggestions.length === 0
        ? "Your profile is fully optimized and ready for local job matching!"
        : `AI Coach found ${unreadSuggestions.length} actionable improvement(s) for your profile readiness.`,
    suggestions: visibleSuggestions,
    professionalBioDraft,
    recommendedSkillsToAdd: recommendedSkillsToAdd.slice(0, 6),
    auditType,
  };

  // Dispatch In-App Notification ONLY during automatic/periodic audits (never on manual Re-Audit)
  // and only when >14 days have elapsed since the previous audited timestamp
  const lastAuditedMs = coachState?.lastAuditedAt ? new Date(coachState.lastAuditedAt).getTime() : 0;
  const shouldNotify =
    !forceFresh &&
    unreadSuggestions.length > 0 &&
    Boolean(profile.uid) &&
    (!lastAuditedMs || Date.now() - lastAuditedMs >= 14 * 24 * 60 * 60 * 1000);

  if (shouldNotify) {
    try {
      await sendNotification(
        profile.uid,
        "Profile Optimization Suggestions Available",
        `Your AI Profile Coach found ${unreadSuggestions.length} ways to strengthen your profile readiness for local jobs.`,
        "profile_optimization",
        "/profile#ai-profile-optimizer"
      );
    } catch (notifErr) {
      console.warn("Could not dispatch profile optimization notification:", notifErr);
    }
  }

  return auditResult;
}
