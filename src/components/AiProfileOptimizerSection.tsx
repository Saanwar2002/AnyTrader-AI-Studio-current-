import React, { useState, useEffect } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { motion, AnimatePresence } from "motion/react";
import {
  Sparkles,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  RotateCw,
  ShieldCheck,
  Zap,
  CreditCard,
  Settings,
  FileText,
  PlusCircle,
  Crown,
  PoundSterling,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import {
  auditProfileAndAccountReadiness,
  ProfileAuditResult,
  ProfileAuditSuggestion,
  ProfileCoachState,
} from "@/src/services/aiProfileOptimizationService";
import { auth, updateDoc, setDoc, doc, db } from "@/src/firebase";
import { getApiUrl } from "@/src/lib/apiUrl";
import { isServiceProviderProfile } from "@/src/lib/accountRoles";
import { sanitizePublicProfilePayload } from "@/src/lib/publicProfileProjection";
import {
  getCoachPayoutStatus,
  getCoachVideoStatus,
  normalizeCoachSkillsToSave,
  normalizeCoachTagsToSave,
  normalizeCoachStateResponse,
  type CoachActionType,
} from "@/src/lib/profileCoachHelpers";
import { extractTraderServices, extractTraderTags } from "@/src/lib/unifiedJobMatching";

interface AiProfileOptimizerSectionProps {
  profile: any;
  onUpdateProfile: (updates: any) => void;
  onOpenVerification?: () => void;
  onOpenPayments?: () => void;
  onOpenEditProfile?: () => void;
}

export function AiProfileOptimizerSection({
  profile,
  onUpdateProfile,
  onOpenVerification,
  onOpenPayments,
  onOpenEditProfile,
}: AiProfileOptimizerSectionProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [isExpanded, setIsExpanded] = useState<boolean>(
    () => location.hash === "#ai-profile-optimizer"
  );
  const [isAuditing, setIsAuditing] = useState<boolean>(false);
  const [isSavingAction, setIsSavingAction] = useState<boolean>(false);
  const [auditResult, setAuditResult] = useState<ProfileAuditResult | null>(
    profile?.aiProfileAudit || null
  );
  const [appliedSuggestionIds, setAppliedSuggestionIds] = useState<string[]>([]);
  const [dismissedSuggestionIds, setDismissedSuggestionIds] = useState<string[]>([]);
  const [coachState, setCoachState] = useState<ProfileCoachState>({});
  const [pendingSkillConfirmSug, setPendingSkillConfirmSug] =
    useState<ProfileAuditSuggestion | null>(null);
  const [selectedSkillsToConfirm, setSelectedSkillsToConfirm] = useState<string[]>([]);
  const [capabilityConfirmed, setCapabilityConfirmed] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showBanner = (msg: string, ms = 3000) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? null : curr));
    }, ms);
  };

  // Auto-expand when navigated via /profile#ai-profile-optimizer
  useEffect(() => {
    if (location.hash === "#ai-profile-optimizer") {
      setIsExpanded(true);
    }
  }, [location.hash]);

  const persistCoachAction = async (payload: {
    action: CoachActionType;
    suggestionId?: string;
    healthScore?: number;
    auditSummary?: string;
    notified?: boolean;
  }): Promise<ProfileCoachState | null> => {
    try {
      const token = await auth.currentUser?.getIdToken().catch(() => null);
      if (!token) return null;
      const res = await fetch(getApiUrl("/api/profile/coach/acknowledge"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const raw = await res.json().catch(() => ({}));
        const normalized = normalizeCoachStateResponse(raw);
        setCoachState((prev) => ({
          ...normalized,
          coachEnabled: prev.coachEnabled ?? normalized.coachEnabled,
        }));
        setAppliedSuggestionIds(normalized.acknowledgedSuggestionIds || []);
        setDismissedSuggestionIds(normalized.dismissedSuggestionIds || []);
        return normalized;
      }
    } catch {
      // Best-effort persistence
    }
    return null;
  };

  // Load persisted server-authoritative coach state & run initial / periodic readiness audit
  useEffect(() => {
    let isMounted = true;
    async function initAudit() {
      if (!profile?.uid) return;
      let loadedState: ProfileCoachState = {};
      try {
        const token = await auth.currentUser?.getIdToken().catch(() => null);
        if (token) {
          const stateRes = await fetch(getApiUrl("/api/profile/coach/state"), {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (stateRes.ok) {
            const payload = await stateRes.json().catch(() => ({}));
            loadedState = normalizeCoachStateResponse(payload);
            if (isMounted) {
              setCoachState(loadedState);
              setAppliedSuggestionIds(loadedState.acknowledgedSuggestionIds || []);
              setDismissedSuggestionIds(loadedState.dismissedSuggestionIds || []);
            }
          }
        }
      } catch {
        // Fallback to empty coach state
      }

      if (loadedState.coachEnabled === false) {
        return;
      }

      const lastAuditIso = loadedState.lastAuditedAt || profile?.aiProfileAudit?.lastAuditedAt || null;
      const lastAuditMs = lastAuditIso ? new Date(lastAuditIso).getTime() : 0;
      const isStaleAudit =
        !lastAuditMs ||
        !Number.isFinite(lastAuditMs) ||
        Date.now() - lastAuditMs >= 14 * 24 * 60 * 60 * 1000;

      if (!profile?.aiProfileAudit || isStaleAudit) {
        if (isMounted) setIsAuditing(true);
        try {
          const res = await auditProfileAndAccountReadiness(profile, false, loadedState);
          if (isMounted) {
            setAuditResult(res);
          }
          if (!res.coachDisabled) {
            await persistCoachAction({
              action: "record_audit",
              healthScore: res.healthScore,
              auditSummary: res.summary,
              notified: Boolean(res.notificationDispatched),
            });
          }
        } catch (e) {
          console.warn("Auto-audit failed:", e);
        } finally {
          if (isMounted) setIsAuditing(false);
        }
      }
    }
    initAudit();
    return () => {
      isMounted = false;
    };
  }, [profile?.uid]);

  const handleRunFreshAudit = async () => {
    setIsAuditing(true);
    try {
      const freshRes = await auditProfileAndAccountReadiness(profile, true, coachState);
      setAuditResult(freshRes);
      await persistCoachAction({
        action: "record_audit",
        healthScore: freshRes.healthScore,
        auditSummary: freshRes.summary,
      });
      showBanner("Fresh AI Profile Audit completed!");
    } catch (e) {
      console.error("Fresh audit failed:", e);
      toast.error("Unable to run fresh profile audit right now.");
    } finally {
      setIsAuditing(false);
    }
  };

  const handleDismissSuggestion = async (sugId: string) => {
    setDismissedSuggestionIds((prev) => Array.from(new Set([...prev, sugId])));
    await persistCoachAction({ action: "dismiss", suggestionId: sugId });
    showBanner("Suggestion dismissed and saved.", 2500);
  };

  const handleRestoreDismissed = async () => {
    setIsAuditing(true);
    try {
      const nextState =
        (await persistCoachAction({ action: "reset_dismissed" })) || {
          ...coachState,
          dismissedSuggestionIds: [],
        };
      const refreshed = await auditProfileAndAccountReadiness(profile, false, nextState);
      setAuditResult(refreshed);
      showBanner("Dismissed suggestions restored.", 2500);
    } catch {
      toast.error("Failed to restore dismissed suggestions.");
    } finally {
      setIsAuditing(false);
    }
  };

  const scrollToAnchor = (anchorId: string, fallbackMessage?: string) => {
    const target = document.getElementById(anchorId);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      return true;
    }
    if (fallbackMessage) {
      toast.info(fallbackMessage);
    }
    return false;
  };

  const commitVerifiedSkills = async () => {
    if (
      !profile?.uid ||
      !pendingSkillConfirmSug ||
      selectedSkillsToConfirm.length === 0 ||
      !capabilityConfirmed
    ) {
      return;
    }
    setIsSavingAction(true);
    try {
      const isTagsAction = pendingSkillConfirmSug.actionType === "add_tags";
      let updates: Record<string, any> = {};

      if (isTagsAction) {
        const existingTags = extractTraderTags(profile);
        const mergedTags = normalizeCoachTagsToSave(existingTags, selectedSkillsToConfirm);
        updates = {
          tags: mergedTags,
          specialistTags: mergedTags,
          specialisms: mergedTags,
        };
      } else {
        const existingServices = extractTraderServices(profile);
        const mergedServices = normalizeCoachSkillsToSave(
          existingServices,
          selectedSkillsToConfirm
        );
        updates = {
          services: mergedServices,
          skills: mergedServices,
          subcategories: mergedServices,
          productsAndServices: mergedServices,
        };
      }

      // Persist to Firestore FIRST before updating local state
      await updateDoc(doc(db, "users", profile.uid), updates);

      if (isServiceProviderProfile(profile) || profile?.isBusinessProfile) {
        const sanitizedPublic = sanitizePublicProfilePayload(updates);
        if (Object.keys(sanitizedPublic).length > 0) {
          await setDoc(doc(db, "public_profiles", profile.uid), sanitizedPublic, {
            merge: true,
          }).catch(() => {});
        }
      }

      onUpdateProfile(updates);
      const sugId = pendingSkillConfirmSug.id;
      const nextAck = Array.from(new Set([...appliedSuggestionIds, sugId]));
      setAppliedSuggestionIds(nextAck);
      await persistCoachAction({ action: "acknowledge", suggestionId: sugId });

      showBanner(
        isTagsAction
          ? `Added ${selectedSkillsToConfirm.length} high-match search tag(s) to your profile.`
          : `Added ${selectedSkillsToConfirm.length} confirmed service(s) to your profile.`
      );
      setPendingSkillConfirmSug(null);
      setSelectedSkillsToConfirm([]);
      setCapabilityConfirmed(false);

      const updatedAudit = await auditProfileAndAccountReadiness(
        { ...profile, ...updates },
        false,
        { ...coachState, acknowledgedSuggestionIds: nextAck }
      );
      setAuditResult(updatedAudit);
    } catch (err) {
      console.error("Failed to save confirmed skills/tags:", err);
      toast.error("Could not save confirmed updates. Please try again.");
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleApplySuggestion = async (sug: ProfileAuditSuggestion) => {
    if (!profile?.uid || isSavingAction) return;

    // AT-PROFILE-01: Never blindly auto-claim trade skills or tags without explicit confirmation
    if ((sug.actionType === "add_skill" || sug.actionType === "add_tags") && sug.suggestedValue) {
      const itemsList = Array.isArray(sug.suggestedValue)
        ? sug.suggestedValue
        : [sug.suggestedValue];
      setPendingSkillConfirmSug(sug);
      setSelectedSkillsToConfirm(
        sug.actionType === "add_tags"
          ? itemsList.slice(0, 3)
          : itemsList.length === 1
            ? [itemsList[0]]
            : []
      );
      setCapabilityConfirmed(false);
      return;
    }

    // Navigation / section scroll actions (do not prematurely mark permanent profile tasks as applied)
    if (sug.actionType === "upgrade_subscription") {
      navigate("/billing");
      return;
    }
    if (sug.actionType === "explore_ads") {
      navigate("/ad-studio");
      return;
    }
    if (sug.actionType === "upload_video") {
      scrollToAnchor("trader-video-verification", "Scroll to Video Credential Verification below.");
      return;
    }
    if (sug.actionType === "upload_portfolio") {
      scrollToAnchor("portfolio", "Scroll to Work Portfolio Gallery in your profile below.");
      return;
    }
    if (sug.actionType === "verify_credentials") {
      if (onOpenVerification) {
        onOpenVerification();
      } else {
        scrollToAnchor("verification", "Open Verification Center below.");
      }
      return;
    }
    if (sug.actionType === "configure_rates") {
      scrollToAnchor("rates", "Scroll to Standard Rates & Pricing Guide below.");
      return;
    }
    if (sug.actionType === "configure_faqs") {
      scrollToAnchor("faqs", "Scroll to Customer FAQs below.");
      return;
    }
    if (sug.actionType === "setup_payment") {
      if (onOpenPayments) {
        onOpenPayments();
      } else if (!scrollToAnchor("payments")) {
        navigate("/billing");
      }
      return;
    }
    if (sug.actionType === "update_setting") {
      if (onOpenEditProfile) {
        onOpenEditProfile();
      } else {
        scrollToAnchor("notifications", "Use Edit Profile at the top to update phone & postcode.");
      }
      return;
    }

    // Direct profile mutation actions (apply_bio, activate_priority_alerts)
    setIsSavingAction(true);
    try {
      const updates: any = {};

      if (sug.actionType === "apply_bio" && sug.suggestedValue) {
        const newBio =
          typeof sug.suggestedValue === "string"
            ? sug.suggestedValue
            : sug.suggestedValue[0];
        const cleanBio = String(newBio || "").trim().slice(0, 600);
        if (!cleanBio) return;
        updates.bio = cleanBio;
      } else if (sug.actionType === "activate_priority_alerts") {
        updates.priorityAlertsEnabled = true;
        updates.notificationSettings = {
          ...(profile.notificationSettings || {}),
          priorityAlerts: true,
        };
      }

      if (Object.keys(updates).length > 0) {
        await updateDoc(doc(db, "users", profile.uid), updates);

        if (isServiceProviderProfile(profile) || profile?.isBusinessProfile) {
          const sanitizedPublic = sanitizePublicProfilePayload(updates);
          if (Object.keys(sanitizedPublic).length > 0) {
            await setDoc(doc(db, "public_profiles", profile.uid), sanitizedPublic, {
              merge: true,
            }).catch(() => {});
          }
        }

        onUpdateProfile(updates);
        const nextAck = Array.from(new Set([...appliedSuggestionIds, sug.id]));
        setAppliedSuggestionIds(nextAck);
        await persistCoachAction({ action: "acknowledge", suggestionId: sug.id });
        showBanner(`Applied: ${sug.title}`);

        const updatedAudit = await auditProfileAndAccountReadiness(
          { ...profile, ...updates },
          false,
          { ...coachState, acknowledgedSuggestionIds: nextAck }
        );
        setAuditResult(updatedAudit);
      }
    } catch (err) {
      console.error("Failed to apply suggestion:", err);
      toast.error("Could not save that profile update. Please try again.");
    } finally {
      setIsSavingAction(false);
    }
  };

  const healthScore = auditResult?.healthScore ?? coachState.lastHealthScore ?? 75;
  const suggestions = (auditResult?.suggestions ?? []).filter(
    (s) => !dismissedSuggestionIds.includes(s.id)
  );
  const unappliedSuggestions = suggestions.filter(
    (s) => !appliedSuggestionIds.includes(s.id) && !s.isApplied
  );
  const hasUnread = unappliedSuggestions.length > 0;
  const videoStatus = getCoachVideoStatus(profile);
  const payoutStatus = getCoachPayoutStatus(profile);

  const healthBadgeBg =
    healthScore >= 85
      ? "bg-emerald-100 text-black border-white/20"
      : healthScore >= 60
        ? "bg-amber-100 text-black border-white/20"
        : "bg-red-100 text-black border-white/20";

  if (coachState.coachEnabled === false || auditResult?.coachDisabled) {
    return null;
  }

  return (
    <div
      id="ai-profile-optimizer"
      className="rounded-[2rem] border border-white/20 shadow-[0_8px_30px_rgb(0,0,0,0.12)] bg-gradient-to-b from-slate-900 via-slate-900 to-black text-white overflow-hidden mb-8 transition-all scroll-mt-24"
    >
      {/* Toast Banner */}
      {toastMessage && (
        <div className="bg-emerald-400 text-black px-4 py-2 font-black text-xs text-center flex items-center justify-center gap-2">
          <Sparkles className="w-4 h-4 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Main Header Bar (Collapsible Toggle) */}
      <div
        className="p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4 cursor-pointer hover:bg-white/5 transition-colors"
        onClick={() => setIsExpanded(!isExpanded)}
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="relative shrink-0">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-amber-400 via-emerald-400 to-blue-500 p-0.5 shadow-lg">
              <div className="w-full h-full bg-slate-950 rounded-[14px] flex items-center justify-center text-amber-300">
                <Sparkles className="w-6 h-6 animate-pulse" />
              </div>
            </div>
            {hasUnread && (
              <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-500 border-2 border-slate-900"></span>
              </span>
            )}
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base sm:text-lg font-black text-white tracking-tight">
                AI Profile Optimization &amp; Readiness Coach
              </h2>
              <span
                className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full border ${healthBadgeBg}`}
              >
                {healthScore}% Health Score
              </span>
            </div>
            <p className="text-xs text-slate-300 truncate mt-0.5">
              {auditResult?.summary ||
                "Auto-auditing profile completeness & category match parity..."}
            </p>
          </div>
        </div>

        <div
          className="flex items-center gap-2 shrink-0 ml-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={handleRunFreshAudit}
            disabled={isAuditing}
            className="flex items-center gap-1.5 bg-white/10 hover:bg-white/20 text-white text-xs font-bold px-3 py-1.5 rounded-xl border border-white/20 transition-all active:scale-95 disabled:opacity-50"
            title="Run Fresh AI Profile Audit"
          >
            <RotateCw
              className={`w-3.5 h-3.5 ${isAuditing ? "animate-spin text-amber-400" : ""}`}
            />
            <span className="hidden sm:inline">
              {isAuditing ? "Auditing..." : "Re-Audit"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setIsExpanded(!isExpanded)}
            className="flex items-center gap-1.5 bg-emerald-400 text-black font-black text-xs px-3.5 py-1.5 rounded-xl hover:bg-emerald-300 transition-all shadow-md active:scale-95"
          >
            <span>
              {isExpanded
                ? "Collapse"
                : unappliedSuggestions.length > 0
                  ? `Suggestions (${unappliedSuggestions.length})`
                  : "View Readiness"}
            </span>
            {isExpanded ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>

      {/* Collapsed Compact Readiness Indicator Bar */}
      {!isExpanded && (
        <div className="px-6 pb-4 pt-3 flex flex-wrap items-center justify-between gap-3 border-t border-white/20 text-xs text-slate-300">
          <div className="flex items-center gap-4 flex-wrap">
            <span className="flex items-center gap-1.5 font-medium">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>
                Bio &amp; Intro:{" "}
                <strong className="text-white">
                  {String(profile?.bio || "").trim().length >= 30 ? "Configured" : "Needs Intro"}
                </strong>
              </span>
            </span>
            <span className="flex items-center gap-1.5 font-medium">
              <Zap className="w-4 h-4 text-amber-400" />
              <span>
                Video Credential:{" "}
                <strong className="text-white">{videoStatus.label}</strong>
              </span>
            </span>
            <span className="flex items-center gap-1.5 font-medium">
              <CreditCard className="w-4 h-4 text-blue-400" />
              <span>
                Stripe Payouts:{" "}
                <strong className="text-white">{payoutStatus.label}</strong>
              </span>
            </span>
          </div>

          <button
            type="button"
            onClick={() => setIsExpanded(true)}
            className="text-amber-300 hover:underline font-bold text-xs"
          >
            Expand Coach Suggestions &rarr;
          </button>
        </div>
      )}

      {/* Expanded Drawer Details */}
      <AnimatePresence>
        {isExpanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.3 }}
            className="border-t border-white/20 p-5 sm:p-6 bg-slate-950/80 space-y-6"
          >
            {/* Overview Banner */}
            <div className="bg-gradient-to-r from-blue-900/40 via-purple-900/40 to-slate-900 p-4 rounded-2xl border border-white/20 flex items-start gap-3">
              <Sparkles className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
              <div className="text-xs text-slate-200 leading-relaxed">
                <p className="font-bold text-white text-sm">
                  Illustrative Platform Benchmarks
                </p>
                <p className="mt-1 text-slate-300">
                  Complete profiles with clear bios, accurate trade keywords, transparent guide rates, and verified credentials help homeowners evaluate quotes faster. Benchmarks shown here are illustrative platform guidance — individual enquiry and conversion rates vary by trade, region, and availability.
                </p>
              </div>
            </div>

            {/* Suggestions Feed */}
            {suggestions.length === 0 ? (
              <div className="text-center py-8 bg-white/5 rounded-2xl border border-white/20">
                <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto mb-2" />
                <h3 className="text-base font-bold text-white">
                  Profile &amp; Account Readiness Looking Great
                </h3>
                <p className="text-xs text-slate-300 mt-1 max-w-md mx-auto">
                  Your profile wording, trade keywords, credentials, guide rates, and payout readiness are configured for local job matching.
                </p>
                {dismissedSuggestionIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleRestoreDismissed}
                    disabled={isAuditing}
                    className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold border border-white/20 transition"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Restore {dismissedSuggestionIds.length} Dismissed Suggestion(s)
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="text-xs font-black uppercase tracking-wider text-slate-300 flex flex-wrap items-center justify-between gap-2">
                  <span>AI Suggestions ({suggestions.length})</span>
                  <div className="flex items-center gap-3">
                    {dismissedSuggestionIds.length > 0 && (
                      <button
                        type="button"
                        onClick={handleRestoreDismissed}
                        disabled={isAuditing}
                        className="inline-flex items-center gap-1 text-[11px] font-bold normal-case text-amber-300 hover:underline"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Restore Dismissed ({dismissedSuggestionIds.length})
                      </button>
                    )}
                    <span className="text-slate-400">Review &amp; apply</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4">
                  {suggestions.map((sug) => {
                    const isApplied = appliedSuggestionIds.includes(sug.id);

                    return (
                      <div
                        key={sug.id}
                        className={`p-4 rounded-2xl border transition-all ${
                          isApplied
                            ? "bg-emerald-950/20 border-emerald-500/40 opacity-75"
                            : "bg-white/5 hover:bg-white/[0.08] border-white/20"
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0 flex-1">
                            <div className="mt-0.5 shrink-0">
                              {sug.category === "bio" && (
                                <FileText className="w-5 h-5 text-amber-400" />
                              )}
                              {sug.category === "skills" && (
                                <PlusCircle className="w-5 h-5 text-emerald-400" />
                              )}
                              {sug.category === "credentials" && (
                                <ShieldCheck className="w-5 h-5 text-purple-400" />
                              )}
                              {sug.category === "pricing" && (
                                <PoundSterling className="w-5 h-5 text-cyan-400" />
                              )}
                              {sug.category === "payments" && (
                                <CreditCard className="w-5 h-5 text-blue-400" />
                              )}
                              {sug.category === "settings" && (
                                <Settings className="w-5 h-5 text-slate-300" />
                              )}
                              {sug.category === "subscriptions" && (
                                <Crown className="w-5 h-5 text-amber-300" />
                              )}
                            </div>

                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <h4 className="text-sm font-bold text-white">
                                  {sug.title}
                                </h4>
                                <span
                                  className={`text-[9px] font-black uppercase px-2 py-0.5 rounded ${
                                    sug.impact === "high"
                                      ? "bg-red-500/20 text-red-200 border border-red-400/40"
                                      : sug.impact === "medium"
                                        ? "bg-amber-500/20 text-amber-200 border border-amber-400/40"
                                        : "bg-slate-500/20 text-slate-200 border border-white/20"
                                  }`}
                                >
                                  {sug.impact} impact
                                </span>
                              </div>
                              <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                                {sug.description}
                              </p>

                              {/* Preview suggested values if bio or skills */}
                              {sug.category === "bio" &&
                                sug.suggestedValue &&
                                !isApplied && (
                                  <div className="mt-3 p-3 bg-black/50 rounded-xl border border-white/20 text-xs text-slate-200">
                                    <span className="text-[10px] uppercase font-black text-amber-300 block mb-1">
                                      Suggested Professional Bio Draft:
                                    </span>
                                    <p className="italic text-slate-200">
                                      &ldquo;{sug.suggestedValue}&rdquo;
                                    </p>
                                  </div>
                                )}

                              {sug.category === "skills" &&
                                Array.isArray(sug.suggestedValue) &&
                                !isApplied && (
                                  <div className="mt-3 flex flex-wrap gap-1.5">
                                    {sug.suggestedValue.map((sk, idx) => (
                                      <span
                                        key={idx}
                                        className="text-[11px] font-bold bg-emerald-500/20 text-emerald-200 border border-emerald-400/40 px-2 py-0.5 rounded-lg"
                                      >
                                        + {sk}
                                      </span>
                                    ))}
                                  </div>
                                )}
                            </div>
                          </div>

                          <div className="shrink-0 self-center flex items-center gap-2">
                            {isApplied ? (
                              <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-300 bg-emerald-500/20 px-3 py-1.5 rounded-xl border border-emerald-400/40">
                                <CheckCircle2 className="w-4 h-4" />
                                Applied
                              </span>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={isSavingAction}
                                  onClick={() => handleApplySuggestion(sug)}
                                  className="bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 text-black text-xs font-black px-4 py-2 rounded-xl transition-all shadow-md active:scale-95 flex items-center gap-1.5"
                                >
                                  <span>
                                    {sug.actionType === "add_skill"
                                      ? "Review & Confirm Skills"
                                      : sug.actionType === "add_tags"
                                        ? "Review & Add Tags"
                                        : sug.actionLabel}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isSavingAction}
                                  onClick={() => handleDismissSuggestion(sug.id)}
                                  className="bg-white/10 hover:bg-white/20 text-slate-200 text-xs font-bold px-3 py-2 rounded-xl border border-white/20 transition"
                                >
                                  Dismiss
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {/* AT-PROFILE-01: Explicit Capability Confirmation Drawer for Skill & Tag Additions */}
                        {pendingSkillConfirmSug?.id === sug.id &&
                          Array.isArray(sug.suggestedValue) && (
                            <div className="mt-4 p-4 rounded-xl bg-slate-900 border border-white/20 space-y-3">
                              <p className="text-xs font-black text-amber-300">
                                {sug.actionType === "add_tags"
                                  ? "Confirm Your Job-Matching Search Tags"
                                  : "Confirm Your Qualifications & Scope of Work"}
                              </p>
                              <p className="text-[11px] text-slate-300">
                                {sug.actionType === "add_tags"
                                  ? "Select only the specific search keywords that accurately describe jobs you quote on:"
                                  : "Select only the specific sub-services you are qualified, experienced, and insured to carry out:"}
                              </p>
                              <div className="flex flex-wrap gap-2">
                                {sug.suggestedValue.map((skill) => {
                                  const checked =
                                    selectedSkillsToConfirm.includes(skill);
                                  return (
                                    <label
                                      key={skill}
                                      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-bold cursor-pointer ${
                                        checked
                                          ? "bg-emerald-500/20 border-emerald-400 text-emerald-200"
                                          : "bg-white/5 border-white/20 text-slate-300"
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={(e) => {
                                          if (e.target.checked) {
                                            setSelectedSkillsToConfirm((prev) =>
                                              Array.from(new Set([...prev, skill]))
                                            );
                                          } else {
                                            setSelectedSkillsToConfirm((prev) =>
                                              prev.filter((s) => s !== skill)
                                            );
                                          }
                                        }}
                                      />
                                      <span>{skill}</span>
                                    </label>
                                  );
                                })}
                              </div>
                              <label className="flex items-start gap-2 text-[11px] text-slate-200 cursor-pointer pt-1">
                                <input
                                  type="checkbox"
                                  checked={capabilityConfirmed}
                                  onChange={(e) =>
                                    setCapabilityConfirmed(e.target.checked)
                                  }
                                  className="mt-0.5"
                                />
                                <span>
                                  {sug.actionType === "add_tags"
                                    ? "I confirm these search tags accurately reflect the services I offer and am qualified to undertake."
                                    : "I confirm I hold the required competence and insurance to perform the selected services."}
                                </span>
                              </label>
                              <div className="flex items-center gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={
                                    isSavingAction ||
                                    !capabilityConfirmed ||
                                    selectedSkillsToConfirm.length === 0
                                  }
                                  onClick={commitVerifiedSkills}
                                  className="px-4 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 text-black text-xs font-black transition"
                                >
                                  {isSavingAction
                                    ? "Saving..."
                                    : sug.actionType === "add_tags"
                                      ? `Save Search Tags (${selectedSkillsToConfirm.length})`
                                      : `Save Confirmed Skills (${selectedSkillsToConfirm.length})`}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPendingSkillConfirmSug(null);
                                    setSelectedSkillsToConfirm([]);
                                    setCapabilityConfirmed(false);
                                  }}
                                  className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold border border-white/20 transition"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
