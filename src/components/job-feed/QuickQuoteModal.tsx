import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  Calendar,
  Clock,
  Sparkles,
  Send,
  AlertCircle,
  Loader2,
  FileText,
} from "lucide-react";
import { db, doc, getDoc, collection } from "@/src/firebase";
import { generateQuoteDraft } from "@/src/services/gemini";
import { calculatePayoutBreakdown, resolveClientCommissionConfig } from "@/src/services/stripeIntegrationService";
import { toast } from "sonner";
import { cn, formatJobLocation } from "@/src/lib/utils";
import { normalizeQuoteScope } from "@/src/lib/marketplaceContracts";
import { buildQuoteMilestonesForDepositTerm, isActiveTraderQuote } from "@/src/lib/jobFeedHelpers";
import { isTraderInvitedToJob } from "@/src/lib/directRequests";
import {
  createQuoteViaCommand,
  updateQuoteViaCommand,
  respondToRequoteViaCommand,
} from "../../services/quoteCommandService.ts";

interface QuickQuoteModalProps {
  isOpen: boolean;
  onClose: () => void;
  job: any;
  user: any;
  profile: any;
  onQuoteSubmitted?: (jobId: string, quoteData: any) => void;
}

export const QuickQuoteModal: React.FC<QuickQuoteModalProps> = ({
  isOpen,
  onClose,
  job,
  user,
  profile,
  onQuoteSubmitted,
}) => {
  const minEstimate = Number(job?.estimateMin || 0);
  const maxEstimate = Number(job?.estimateMax || 0);
  const avgEstimate =
    minEstimate && maxEstimate
      ? Math.round((minEstimate + maxEstimate) / 2)
      : minEstimate || maxEstimate || 150;

  // All hooks MUST stay strictly above any early return to uphold React Rules of Hooks
  const [quoteAmount, setQuoteAmount] = useState<string>("");
  const [pricingType, setPricingType] = useState<"fixed" | "hourly" | "daily">("fixed");
  const [quoteMessage, setQuoteMessage] = useState<string>("");
  const [startDateType, setStartDateType] = useState<"immediate" | "tomorrow" | "3_days" | "next_week" | "custom">("immediate");
  const [customStartDate, setCustomStartDate] = useState<string>("");
  const [estimatedDuration, setEstimatedDuration] = useState<string>("1_day");
  const [quoteScope, setQuoteScope] = useState<string>("full_project");
  const [depositTerm, setDepositTerm] = useState<string>("0_percent_completion");
  const [guaranteeTerm, setGuaranteeTerm] = useState<string>("1_year_workmanship");
  const [existingQuoteId, setExistingQuoteId] = useState<string | null>(null);
  const [existingQuoteStatus, setExistingQuoteStatus] = useState<string | null>(null);
  const [isGeneratingAiDraft, setIsGeneratingAiDraft] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [livePricingConfig, setLivePricingConfig] = useState<{ globalTiers: any; globalConfig: any }>({
    globalTiers: null,
    globalConfig: null,
  });

  // Load dynamic commission config when opened
  useEffect(() => {
    if (!isOpen) return;
    let mounted = true;
    Promise.all([
      getDoc(doc(db, "platform_config", "global_tiers")).catch(() => null),
      getDoc(doc(db, "platform_config", "global")).catch(() => null),
    ]).then(([tiersSnap, globalSnap]) => {
      if (!mounted) return;
      setLivePricingConfig({
        globalTiers: tiersSnap?.exists() ? tiersSnap.data() : null,
        globalConfig: globalSnap?.exists() ? globalSnap.data() : null,
      });
    });
    return () => {
      mounted = false;
    };
  }, [isOpen]);

  // Reset form cleanly on job switch and prefill from any active (non-withdrawn/non-rejected) quote
  useEffect(() => {
    if (!isOpen || !job?.id || !user?.uid) return;
    let isMounted = true;

    const defaultMsg = `Hello, I'm available to assist with your ${job.title || "job"}. I have extensive experience in ${job.category || "this trade"} and can ensure high-quality workmanship.`;
    setExistingQuoteId(null);
    setExistingQuoteStatus(null);
    setQuoteAmount(avgEstimate ? String(avgEstimate) : "");
    setPricingType("fixed");
    setQuoteScope("full_project");
    setDepositTerm("0_percent_completion");
    setGuaranteeTerm("1_year_workmanship");
    setStartDateType("immediate");
    setCustomStartDate("");
    setEstimatedDuration("1_day");
    setQuoteMessage(defaultMsg);

    const checkExistingQuote = async () => {
      try {
        const { getDocs, query, where } = await import("firebase/firestore");
        const q = query(collection(db, "jobs", job.id, "quotes"), where("tradespersonId", "==", user.uid));
        const snap = await getDocs(q);
        if (!isMounted || snap.empty) return;

        // Only prefill an active quote; ignore withdrawn/rejected quotes so trader can re-quote cleanly
        const activeDoc = snap.docs.find((d) => isActiveTraderQuote(d.data()));
        if (!activeDoc) return;

        const existing = activeDoc.data();
        setExistingQuoteId(activeDoc.id);
        setExistingQuoteStatus(String(existing.status || "pending"));
        setQuoteAmount(existing.amount != null ? String(existing.amount) : String(avgEstimate));
        if (existing.message) setQuoteMessage(existing.message);
        if (existing.quoteScope) setQuoteScope(normalizeQuoteScope(existing.quoteScope));
        if (existing.depositTerm) setDepositTerm(existing.depositTerm);
        if (existing.guaranteeTerm) setGuaranteeTerm(existing.guaranteeTerm);
        if (existing.paymentPreference === "hourly") setPricingType("hourly");
        else if (existing.paymentPreference === "daily") setPricingType("daily");
        else setPricingType("fixed");
        if (existing.estimatedDuration || existing.estimatedTimeline) {
          setEstimatedDuration(
            String(existing.estimatedDuration || existing.estimatedTimeline).replace(/ /g, "_")
          );
        }
      } catch (err) {
        console.error("Error checking existing quote in modal:", err);
      }
    };
    checkExistingQuote();
    return () => {
      isMounted = false;
    };
  }, [isOpen, job?.id, user?.uid, avgEstimate]);

  if (!isOpen || !job) return null;

  const verifStatus = String(profile?.verificationStatus || "").trim().toLowerCase();
  const isVerificationBlocked = Boolean(
    profile?.isSuspended === true ||
    profile?.isDisabled === true ||
    ["rejected", "revoked", "expired", "suspended", "unverified"].includes(verifStatus) ||
    (verifStatus === "pending" && profile?.requiresAdminVerification === true) ||
    verifStatus === "pending"
  );
  const isOwnJob = Boolean(
    user?.uid &&
      (job.homeownerId === user.uid || job.userId === user.uid || job.ownerId === user.uid)
  );
  const parsedAmount = parseFloat(quoteAmount);
  const numAmount = Number.isFinite(parsedAmount) && parsedAmount > 0 ? Math.round(parsedAmount * 100) / 100 : 0;
  const traderTier = profile?.tierId || profile?.tier || "payg";
  const resolvedCommission = resolveClientCommissionConfig(
    traderTier,
    livePricingConfig.globalTiers,
    livePricingConfig.globalConfig
  );
  const payout = calculatePayoutBreakdown(
    numAmount,
    traderTier,
    resolvedCommission.commissionRate,
    resolvedCommission.commissionCapGbp
  );

  const handleGenerateAiDraft = async () => {
    setIsGeneratingAiDraft(true);
    try {
      const traderName = profile?.businessName || profile?.name || "Local Trader";
      const draft = await generateQuoteDraft(
        job.title || "Trade Job",
        job.description || "",
        traderName,
        String(numAmount || avgEstimate),
        quoteScope
      );
      if (draft) {
        setQuoteMessage(draft);
        toast.success("AI Quote draft generated!");
      }
    } catch (err) {
      console.error("Error generating quote draft:", err);
      toast.error("Failed to generate AI draft. Please write your message manually.");
    } finally {
      setIsGeneratingAiDraft(false);
    }
  };

  const calculateActualStartDate = () => {
    const today = new Date();
    if (startDateType === "immediate") return today.toISOString().split("T")[0];
    if (startDateType === "tomorrow") {
      const tomorrow = new Date(today);
      tomorrow.setDate(today.getDate() + 1);
      return tomorrow.toISOString().split("T")[0];
    }
    if (startDateType === "3_days") {
      const threeDays = new Date(today);
      threeDays.setDate(today.getDate() + 3);
      return threeDays.toISOString().split("T")[0];
    }
    if (startDateType === "next_week") {
      const nextWeek = new Date(today);
      nextWeek.setDate(today.getDate() + 7);
      return nextWeek.toISOString().split("T")[0];
    }
    return customStartDate || today.toISOString().split("T")[0];
  };

  const handleSubmitQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !job) return;

    if (isVerificationBlocked) {
      toast.error("Active trade verification is required before you can submit quotes.");
      return;
    }

    if (isOwnJob) {
      toast.error("You cannot submit a quote on your own job.");
      return;
    }

    if (!quoteAmount || numAmount <= 0) {
      toast.error("Please enter a valid quote amount greater than £0.");
      return;
    }

    if (startDateType === "custom" && !customStartDate) {
      toast.error("Please choose a custom start date.");
      return;
    }

    const isDirectlyRequested = isTraderInvitedToJob(job, user?.uid);
    if (!existingQuoteId && (job.quoteCount || 0) >= 5 && !isDirectlyRequested) {
      toast.error("This job has reached the maximum limit of 5 quotes.");
      return;
    }

    setIsSubmitting(true);
    try {
      // Pre-flight check for Priority Offers exclusive window, daily quota, and monthly tier limit on new quotes
      if (!existingQuoteId) {
        const token = await user.getIdToken();
        const limitResp = await fetch("/api/check-quote-limit", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ jobId: job.id }),
        });
        if (limitResp.ok) {
          const limitData = await limitResp.json().catch(() => ({ allowed: true }));
          if (limitData.allowed === false) {
            toast.error(limitData.error || "Unable to submit quote right now due to tier or Priority Offers limits.");
            setIsSubmitting(false);
            return;
          }
        }
      }

      const isQuickTrack = numAmount < 400;
      const milestones = buildQuoteMilestonesForDepositTerm(numAmount, depositTerm);
      const resolvedStartDate = calculateActualStartDate();
      const mappedStartDateType: "immediate" | "flexible" | "specific" =
        startDateType === "immediate" ? "immediate" : startDateType === "custom" ? "specific" : "flexible";
      const mappedPaymentPreference: "fixed_price" | "hourly" | "daily" =
        pricingType === "hourly" ? "hourly" : pricingType === "daily" ? "daily" : "fixed_price";

      const quotePayload = {
        amount: numAmount,
        coverNote: (quoteMessage || "").trim(),
        message: (quoteMessage || "").trim(),
        estimatedDuration: (estimatedDuration || "").replace(/_/g, " "),
        startDate: resolvedStartDate,
        startDateType: mappedStartDateType,
        isImmediateStart: startDateType === "immediate",
        paymentPreference: mappedPaymentPreference,
        paymentTrack: isQuickTrack ? ("quick" as const) : ("project" as const),
        quoteScope: normalizeQuoteScope(quoteScope),
        depositTerm,
        guaranteeTerm,
        partsWarranty: "standard_parts",
        milestones,
      };

      let commandResult;
      if (existingQuoteId && existingQuoteStatus === "requote_requested") {
        commandResult = await respondToRequoteViaCommand({
          user: user as any,
          jobId: job.id,
          quoteId: existingQuoteId,
          payload: quotePayload,
        });
      } else if (existingQuoteId) {
        commandResult = await updateQuoteViaCommand({
          user: user as any,
          jobId: job.id,
          quoteId: existingQuoteId,
          payload: quotePayload,
        });
      } else {
        commandResult = await createQuoteViaCommand({
          user: user as any,
          jobId: job.id,
          payload: quotePayload,
        });
      }

      toast.success(
        existingQuoteStatus === "requote_requested"
          ? `Revised quote of £${numAmount} submitted!`
          : existingQuoteId
          ? `Quote updated to £${numAmount}!`
          : `Quote of £${numAmount} submitted successfully!`
      );
      if (onQuoteSubmitted) {
        onQuoteSubmitted(job.id, commandResult.quote || { id: commandResult.quoteId, status: "pending", ...quotePayload });
      }
      onClose();
    } catch (err: any) {
      console.error("Error submitting quick quote:", err);
      toast.error(err.message || "Failed to submit quote. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs overflow-y-auto">
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 20 }}
          className="bg-white rounded-3xl border border-black shadow-2xl max-w-lg w-full overflow-hidden my-6"
        >
          {/* Header */}
          <div className="bg-slate-900 text-white p-5 flex items-start justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded-md bg-orange-500 text-white text-[10px] font-black uppercase tracking-wider">
                  {existingQuoteId ? "Update Quick Quote" : "Quick Quote"}
                </span>
                {job.jobNo && (
                  <span className="text-xs font-mono text-slate-400">#{job.jobNo}</span>
                )}
                <span className="text-xs text-blue-400 font-bold">• {job.category}</span>
              </div>
              <h2 className="text-lg font-black text-white leading-snug line-clamp-1">
                {job.title}
              </h2>
              <p className="text-xs text-slate-300 flex items-center gap-1">
                <span>Location: {formatJobLocation(job)}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-full bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700 transition-colors cursor-pointer"
              aria-label="Close quick quote"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <form onSubmit={handleSubmitQuote} className="p-5 space-y-4">
            {/* Hard Blocking Readiness Warnings */}
            {(isVerificationBlocked || isOwnJob) && (
              <div className="bg-red-50 border border-black rounded-2xl p-3 flex items-start gap-2 text-xs text-black">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <p className="font-bold">
                  {isVerificationBlocked
                    ? "Your trade account verification is pending, expired, or inactive. Please verify your credentials before submitting quotes."
                    : "You cannot submit a quote on a job you posted yourself."}
                </p>
              </div>
            )}

            {/* Upfront Trader Readiness Hints */}
            {!isVerificationBlocked && (profile?.verificationStatus === "provisional" || !profile?.stripeAccountId) && (
              <div className="bg-amber-50 border border-black rounded-2xl p-3 space-y-1 text-xs text-black">
                {profile?.verificationStatus === "provisional" && (
                  <p className="font-bold">
                    Provisional Access: {Math.max(0, 5 - Number(profile?.provisionalQuotesUsed || 0))} of 5 provisional quotes remaining before document verification is required.
                  </p>
                )}
                {!profile?.stripeAccountId && (
                  <p className="font-medium text-black/80">
                    Tip: Connect your Stripe payout account in Billing before this job completes so payouts release smoothly.
                  </p>
                )}
              </div>
            )}

            {/* AI Benchmark Budget Helper */}
            {(minEstimate > 0 || maxEstimate > 0) && (
              <div className="bg-blue-50 border border-black rounded-2xl p-3.5 flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-blue-800 block">
                    AI Price Transparency Guide
                  </span>
                  <span className="text-sm font-black text-black">
                    {minEstimate > 0 && maxEstimate > 0
                      ? `£${minEstimate} – £${maxEstimate}`
                      : `£${avgEstimate}`}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {minEstimate > 0 && (
                    <button
                      type="button"
                      onClick={() => setQuoteAmount(String(minEstimate))}
                      className="px-2.5 py-1 bg-white border border-black rounded-lg text-xs font-bold text-black hover:bg-blue-100 transition-colors cursor-pointer"
                    >
                      Low £{minEstimate}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setQuoteAmount(String(avgEstimate))}
                    className="px-2.5 py-1 bg-blue-600 rounded-lg text-xs font-bold text-white hover:bg-blue-700 transition-colors shadow-xs cursor-pointer"
                  >
                    Target £{avgEstimate}
                  </button>
                  {maxEstimate > 0 && maxEstimate !== minEstimate && (
                    <button
                      type="button"
                      onClick={() => setQuoteAmount(String(maxEstimate))}
                      className="px-2.5 py-1 bg-white border border-black rounded-lg text-xs font-bold text-black hover:bg-blue-100 transition-colors cursor-pointer"
                    >
                      High £{maxEstimate}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Quote Amount & Pricing Structure */}
            <div className="space-y-2">
              <label className="text-xs font-black uppercase text-black flex items-center justify-between">
                <span>Quote Amount (£ GBP) *</span>
                <span className="text-black/70 font-semibold">0% Lead Fee on AnyTrader</span>
              </label>
              <div className="relative">
                <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-black/60 font-black text-lg">
                  £
                </div>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  placeholder="e.g. 250"
                  value={quoteAmount}
                  onChange={(e) => setQuoteAmount(e.target.value)}
                  className="w-full pl-9 pr-4 py-3 rounded-2xl border border-black text-lg font-black text-black focus:outline-none focus:ring-4 focus:ring-orange-500/10 focus:border-orange-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <select
                  value={pricingType}
                  onChange={(e) => setPricingType(e.target.value as any)}
                  aria-label="Pricing Type"
                  className="px-3 py-2 rounded-xl border border-black text-xs font-bold text-black bg-white"
                >
                  <option value="fixed">Fixed Price</option>
                  <option value="hourly">Hourly Rate</option>
                  <option value="daily">Day Rate</option>
                </select>
                <select
                  value={quoteScope}
                  onChange={(e) => setQuoteScope(e.target.value)}
                  aria-label="Quote Scope"
                  className="px-3 py-2 rounded-xl border border-black text-xs font-bold text-black bg-white"
                >
                  <option value="full_project">Full Project (All-Inclusive)</option>
                  <option value="materials_included">Materials Included</option>
                  <option value="labor_only">Labour Only</option>
                  <option value="materials_only">Materials Only</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={depositTerm}
                  onChange={(e) => setDepositTerm(e.target.value)}
                  aria-label="Deposit Structure"
                  className="px-3 py-2 rounded-xl border border-black text-xs font-bold text-black bg-white"
                >
                  <option value="0_percent_completion">0% Deposit (On Completion)</option>
                  <option value="25_percent_upfront">25% Upfront / 75% Final</option>
                  <option value="50_percent_milestone">50% Stage / 50% Final</option>
                </select>
                <select
                  value={guaranteeTerm}
                  onChange={(e) => setGuaranteeTerm(e.target.value)}
                  aria-label="Workmanship Guarantee"
                  className="px-3 py-2 rounded-xl border border-black text-xs font-bold text-black bg-white"
                >
                  <option value="1_year_workmanship">1 Year Guarantee</option>
                  <option value="2_years_workmanship">2 Years Guarantee</option>
                  <option value="5_years_workmanship">5 Years Guarantee</option>
                  <option value="no_guarantee">No Written Guarantee</option>
                </select>
              </div>

              {/* Net Payout Calculator Info */}
              {numAmount > 0 && (
                <div className="bg-slate-50 px-3.5 py-2 rounded-xl border border-black space-y-1">
                  <div className="flex items-center justify-between text-xs font-bold text-black">
                    <span>Estimated Net Take-Home:</span>
                    <span className="text-emerald-700 font-black text-sm">£{payout.netPayout.toFixed(2)}</span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-semibold text-black">
                    {resolvedCommission.isCommissionWaived ? (
                      <span className="flex items-center gap-1.5 flex-wrap">
                        <span>Platform Fee:</span>
                        <span className="line-through text-slate-500">
                          {Number(
                            (
                              resolvedCommission.standardCommissionRate <= 1
                                ? resolvedCommission.standardCommissionRate * 100
                                : resolvedCommission.standardCommissionRate
                            ).toFixed(2)
                          )}
                          %
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 border border-black text-[9px] font-black text-black uppercase">
                          0% Launch Offer
                        </span>
                      </span>
                    ) : (
                      <span>
                        Platform Fee (
                        {Number(
                          (
                            resolvedCommission.commissionRate <= 1
                              ? resolvedCommission.commissionRate * 100
                              : resolvedCommission.commissionRate
                          ).toFixed(2)
                        )}
                        %):
                      </span>
                    )}
                    <span className={resolvedCommission.isCommissionWaived ? "font-black text-emerald-700" : "font-bold text-black"}>
                      {resolvedCommission.isCommissionWaived ? "£0.00" : `-£${payout.platformCommission.toFixed(2)}`}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Earliest Start Date */}
            <div className="space-y-2">
              <label className="text-xs font-black uppercase text-black flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-blue-600" />
                <span>When can you start?</span>
              </label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: "immediate", label: "⚡ Immediate / Today" },
                  { id: "tomorrow", label: "Tomorrow" },
                  { id: "3_days", label: "In 2-3 Days" },
                  { id: "next_week", label: "Next Week" },
                  { id: "custom", label: "Custom Date" },
                ].map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setStartDateType(option.id as any)}
                    className={cn(
                      "py-2 px-2.5 rounded-xl text-xs font-bold border transition-all text-center cursor-pointer",
                      startDateType === option.id
                        ? "bg-slate-900 text-white border-black shadow-xs"
                        : "bg-white text-black border-black hover:bg-slate-50"
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {startDateType === "custom" && (
                <input
                  type="date"
                  required
                  min={new Date().toISOString().split("T")[0]}
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="w-full mt-2 px-4 py-2.5 rounded-xl border border-black text-xs font-bold text-black"
                />
              )}
            </div>

            {/* Estimated Duration */}
            <div className="space-y-2">
              <label className="text-xs font-black uppercase text-black flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-blue-600" />
                <span>Estimated Job Duration</span>
              </label>
              <select
                value={estimatedDuration}
                onChange={(e) => setEstimatedDuration(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border border-black text-xs font-bold text-black bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="1_2_hours">1 - 2 Hours</option>
                <option value="half_day">Half Day (3 - 4 Hours)</option>
                <option value="1_day">1 Full Day</option>
                <option value="2_3_days">2 - 3 Days</option>
                <option value="1_week">1 Week</option>
                <option value="2_plus_weeks">2+ Weeks</option>
              </select>
            </div>

            {/* Quote Message with AI Assistant */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-black uppercase text-black flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-blue-600" />
                  <span>Message / Scope of Work</span>
                </label>
                <button
                  type="button"
                  onClick={handleGenerateAiDraft}
                  disabled={isGeneratingAiDraft}
                  className="inline-flex items-center gap-1 text-[11px] font-black text-blue-600 hover:text-blue-800 disabled:opacity-50 cursor-pointer"
                >
                  {isGeneratingAiDraft ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Sparkles className="w-3 h-3 text-amber-500 fill-amber-400" />
                  )}
                  <span>AI Polish Message</span>
                </button>
              </div>
              <textarea
                rows={3}
                required
                value={quoteMessage}
                onChange={(e) => setQuoteMessage(e.target.value)}
                placeholder="Introduce yourself, mention your availability and relevant qualifications..."
                className="w-full p-3.5 rounded-2xl border border-black text-xs text-black leading-relaxed focus:outline-none focus:ring-4 focus:ring-orange-500/10 focus:border-orange-500 resize-none"
              />
            </div>

            {/* Action Buttons */}
            <div className="pt-2 flex items-center gap-3">
              <button
                type="button"
                onClick={onClose}
                className="w-1/3 py-3 rounded-2xl border border-black font-extrabold text-xs text-black hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || !quoteAmount || numAmount <= 0 || isVerificationBlocked || isOwnJob}
                className="w-2/3 py-3 bg-orange-500 hover:bg-orange-600 text-white rounded-2xl font-black text-sm flex items-center justify-center gap-2 transition-all shadow-lg shadow-orange-500/20 disabled:opacity-50 active:scale-95 cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>
                      {existingQuoteStatus === "requote_requested"
                        ? "Sending Revision..."
                        : existingQuoteId
                        ? "Updating Quote..."
                        : "Submitting Quote..."}
                    </span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>
                      {existingQuoteStatus === "requote_requested"
                        ? `Submit Revision (£${numAmount || 0})`
                        : existingQuoteId
                        ? `Update Quote (£${numAmount || 0})`
                        : `Send Quote (£${numAmount || 0})`}
                    </span>
                  </>
                )}
              </button>
            </div>
          </form>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
