import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Calendar,
  Camera,
  Check,
  ClipboardCheck,
  Lock,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  Loader2,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/src/firebase";
import { getApiUrl } from "@/src/lib/apiUrl";
import { cn } from "@/src/lib/utils";
import {
  evaluateSiteVisitAccess,
  isSiteVisitEligibleAccount,
  resolveAllSiteVisitPlanOffers,
  resolveSiteVisitAdminConfig,
  type SiteVisitPaidPlanKey,
} from "@/src/lib/siteVisitEntitlements";
import { evaluateVatEligibility } from "@/src/lib/vatValidation";

interface SiteVisitBillingCardProps {
  user: any;
  profile: any;
  platformConfig: any;
  isProcessing: boolean;
  setIsProcessing: (value: boolean) => void;
  redirectSafely: (url: string, errorMessage: string) => void;
  requestCancelSubscription: (
    subscriptionType: string,
    label: string,
    periodEnd?: string | null
  ) => void;
  handleReactivateSubscription: (subscriptionType: string) => Promise<void>;
  formatPeriodDate: (dateValue?: any) => string;
}

export function SiteVisitBillingCard({
  user,
  profile,
  platformConfig,
  isProcessing,
  setIsProcessing,
  redirectSafely,
  requestCancelSubscription,
  handleReactivateSubscription,
  formatPeriodDate,
}: SiteVisitBillingCardProps) {
  const eligible = useMemo(() => isSiteVisitEligibleAccount(profile), [profile]);
  const adminConfig = useMemo(() => resolveSiteVisitAdminConfig(platformConfig), [platformConfig]);
  const access = useMemo(
    () => evaluateSiteVisitAccess(profile, platformConfig),
    [profile, platformConfig]
  );
  const offers = useMemo(
    () => resolveAllSiteVisitPlanOffers(profile, platformConfig),
    [profile, platformConfig]
  );
  const vatCheck = useMemo(() => evaluateVatEligibility(profile || {}), [profile]);

  const [localBusy, setLocalBusy] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [invoicePrefix, setInvoicePrefix] = useState(access.companySettings.invoicePrefix);
  const [paymentTermsDays, setPaymentTermsDays] = useState(
    String(access.companySettings.paymentTermsDays)
  );
  const [invoiceFooter, setInvoiceFooter] = useState(access.companySettings.invoiceFooter);
  const [defaultVatScheme, setDefaultVatScheme] = useState<"standard" | "flat_rate" | "exempt">(
    access.companySettings.defaultVatScheme
  );
  const [overageEnabled, setOverageEnabled] = useState(access.overageEnabled);

  // Strictly hidden from Homeowners, Landlords, Property-Only Business accounts, and AnyRoller
  if (!eligible || !adminConfig.enabled) {
    return null;
  }

  const busy = isProcessing || localBusy;

  const handleStartTrial = async () => {
    if (!user) return;
    setLocalBusy(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to start your free trial.");
        return;
      }
      const res = await fetch(getApiUrl("/api/site-visit/start-trial"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Could not start 28-day free trial.");
        return;
      }
      toast.success(
        `28-day free trial active! Up to ${data.invoiceLimit ?? adminConfig.trialInvoiceCap} Site Visit invoices, no card required.`
      );
    } catch (err) {
      console.error("Start Site Visit trial error:", err);
      toast.error("Failed to activate 28-day free trial.");
    } finally {
      setLocalBusy(false);
    }
  };

  const handleActivateIncludedSolo = async () => {
    if (!user) return;
    setLocalBusy(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to activate your included plan.");
        return;
      }
      const res = await fetch(getApiUrl("/api/site-visit/activate-included-solo"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Unable to activate Platinum included Solo plan.");
        return;
      }
      toast.success("Site Visit Solo (£0/mo included with Platinum Enterprise) is now active!");
    } catch (err) {
      console.error("Activate Platinum Solo error:", err);
      toast.error("Failed to activate included Site Visit Solo.");
    } finally {
      setLocalBusy(false);
    }
  };

  const handleSubscribePlan = async (planKey: SiteVisitPaidPlanKey) => {
    if (!user) return;
    const offer = offers.find((o) => o.planKey === planKey);
    if (!offer) return;

    if (offer.includedViaPlatinum) {
      await handleActivateIncludedSolo();
      return;
    }

    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage subscriptions.");
        return;
      }
      const res = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: offer.priceId,
          tierName: offer.name,
          mode: "subscription",
          successUrl: `${window.location.origin}/billing?site_visit=success`,
          cancelUrl: `${window.location.origin}/billing`,
          metadata: {
            type: "site_visit_subscription",
            subscriptionType: "site_visit",
            siteVisitPlan: offer.planKey,
            userId: user.uid,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.url) {
        redirectSafely(
          data.url,
          "Stripe Checkout URL was invalid. Site Visit to Invoice was not activated."
        );
      } else if (res.ok && data.mock) {
        toast.success(`${offer.name} activated (£${offer.effectiveMonthlyPriceGbp.toFixed(2)}/mo)!`);
      } else {
        toast.error(data.error || "Unable to start checkout for Site Visit to Invoice.");
      }
    } catch (err) {
      console.error("Site Visit checkout error:", err);
      toast.error("Failed to start Site Visit checkout.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSaveCompanySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setLocalBusy(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to save settings.");
        return;
      }
      const res = await fetch(getApiUrl("/api/site-visit/company-settings"), {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          invoicePrefix: invoicePrefix.trim().toUpperCase(),
          paymentTermsDays: Number(paymentTermsDays),
          invoiceFooter: invoiceFooter.trim(),
          defaultVatScheme,
          siteVisitOverageEnabled: overageEnabled,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Could not save invoice defaults.");
        return;
      }
      toast.success("Site Visit invoice defaults saved.");
    } catch (err) {
      console.error("Save Site Visit settings error:", err);
      toast.error("Failed to save invoice defaults.");
    } finally {
      setLocalBusy(false);
    }
  };

  const statusText = access.isTrial
    ? access.isReadOnlyLocked
      ? "Trial Ended (Read-Only)"
      : `28-Day Free Trial · ${access.trialDaysRemaining}d left`
    : access.isIncludedViaPlatinum
    ? "Active · Included with Platinum"
    : access.activePlan !== "none" && access.isEntitled
    ? access.cancelAtPeriodEnd
      ? `${access.activePlan.toUpperCase()} · Canceling`
      : `Active · ${access.activePlan.toUpperCase()}`
    : access.trialConsumed
    ? "Read-Only · Upgrade Required"
    : "Available for Traders & Businesses";

  return (
    <section
      id="site-visit-pro"
      className="bg-white rounded-2xl border border-black shadow-sm overflow-hidden"
    >
      {/* Header Strip */}
      <div className="bg-slate-900 text-white p-5 sm:p-6 border-b border-black flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
            <ClipboardCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>AnyTrader Field-to-Invoice Add-On</span>
          </div>
          <h3 className="text-lg sm:text-xl font-black text-white">
            Site Visit to Invoice Pro
          </h3>
          <p className="text-xs sm:text-sm text-slate-200 max-w-2xl leading-relaxed">
            Turn both <strong className="text-white">AnyTrader platform jobs</strong> and{" "}
            <strong className="text-white">private off-platform visits</strong> into photo-backed
            service records, office-approved invoices, and 1-tap Stripe Connect payment links.
          </p>
        </div>

        <div className="flex flex-col items-start sm:items-end gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg border border-white/25 bg-white/10 text-white tabular-nums">
            {access.isEntitled && !access.isReadOnlyLocked ? (
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
            ) : access.isReadOnlyLocked && access.canReadHistoricalRecords ? (
              <Lock className="w-4 h-4 text-amber-400" />
            ) : (
              <Camera className="w-4 h-4 text-sky-400" />
            )}
            {statusText}
          </span>
          {access.traderTier === "premium" && (
            <span className="text-[11px] font-bold text-amber-300">
              Gold Elite perk: {adminConfig.goldDiscountPct}% off all Site Visit plans
            </span>
          )}
          {access.traderTier === "platinum" && (
            <span className="text-[11px] font-bold text-emerald-300">
              Platinum perk: Solo included (£0/mo) + {adminConfig.platinumDiscountPct}% off Pro & Team
            </span>
          )}
          {(access.isEntitled || access.canReadHistoricalRecords) && (
            <Link
              to="/site-visits"
              className="mt-1 inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-white text-black border border-white font-black text-xs hover:bg-slate-100 transition"
            >
              <ClipboardCheck className="w-4 h-4" />
              Open Site Visit Workspace
            </Link>
          )}
        </div>
      </div>

      <div className="p-5 sm:p-6 space-y-6">
        {/* Read-Only Lock / Quota Warning Banner */}
        {access.isReadOnlyLocked && access.canReadHistoricalRecords && (
          <div className="p-4 rounded-xl border border-black bg-amber-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <Lock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="text-xs text-black space-y-1">
                <p className="font-black text-sm text-black">
                  {access.lockReason === "trial_expired"
                    ? "Your 28-day free trial has ended — Read-Only Mode active"
                    : access.lockReason === "trial_cap_reached"
                    ? `Trial cap reached (${access.invoicesUsed}/${access.invoiceLimit} Site Visit invoices)`
                    : access.lockReason === "period_cap_reached"
                    ? `Monthly invoice cap reached (${access.invoicesUsed}/${access.invoiceLimit})`
                    : "Site Visit add-on inactive — Read-Only Mode active"}
                </p>
                <p className="text-black">
                  All past site visits, photos, and PDFs remain safely stored and downloadable.
                  Your free Manual TradeOS invoicing and AnyTrader escrow invoicing remain fully active.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Active Usage & Trial Progress Bar */}
        {(access.isEntitled || access.canReadHistoricalRecords) && access.invoiceLimit > 0 && (
          <div className="p-4 rounded-xl border border-black bg-slate-50 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-black text-black">
                Site Visit Invoice Quota ({access.isTrial ? "28-Day Trial" : "Current Billing Period"})
              </span>
              <span className="font-black text-black tabular-nums">
                {access.invoicesUsed} / {access.invoiceLimit} invoices ({access.usagePercent}%)
              </span>
            </div>
            <div className="w-full h-2.5 bg-white rounded-lg border border-black overflow-hidden">
              <div
                className={cn(
                  "h-full transition-all duration-300",
                  access.reachedCap100
                    ? "bg-red-600"
                    : access.approachingCap80
                    ? "bg-amber-500"
                    : "bg-emerald-600"
                )}
                style={{ width: `${Math.min(100, access.usagePercent)}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-black">
              <span className="inline-flex items-center gap-1">
                <Users className="w-3.5 h-3.5" />
                Up to {access.seatLimit} team seat{access.seatLimit > 1 ? "s" : ""}
              </span>
              {access.isTrial && access.trialEndsAt ? (
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Calendar className="w-3.5 h-3.5" />
                  Trial ends {formatPeriodDate(access.trialEndsAt)} (no auto-charge)
                </span>
              ) : access.currentPeriodEnd ? (
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Calendar className="w-3.5 h-3.5" />
                  {access.cancelAtPeriodEnd
                    ? `Cancels on ${formatPeriodDate(access.currentPeriodEnd)}`
                    : `Renews on ${formatPeriodDate(access.currentPeriodEnd)}`}
                </span>
              ) : null}
            </div>
          </div>
        )}

        {/* Primary No-Card Trial OR Platinum Included Solo CTA */}
        {(access.canStartTrial || access.canActivateIncludedSolo) && (
          <div className="p-4 sm:p-5 rounded-xl border border-black bg-emerald-50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-sm font-black text-black flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-emerald-700" />
                {access.canActivateIncludedSolo
                  ? "Site Visit Solo (£19/mo value) is included with your Platinum Enterprise tier"
                  : `Try Site Visit to Invoice free for ${adminConfig.trialDays} days — no card required`}
              </p>
              <p className="text-xs text-black">
                {access.canActivateIncludedSolo
                  ? "Activate immediately at £0/mo (20 Site Visit invoices/month), or upgrade to Pro/Team at 40% off."
                  : `Includes up to ${adminConfig.trialSeatLimit} team seats and ${adminConfig.trialInvoiceCap} Site Visit invoices. Never auto-charges when the trial ends.`}
              </p>
            </div>
            <button
              type="button"
              onClick={
                access.canActivateIncludedSolo ? handleActivateIncludedSolo : handleStartTrial
              }
              disabled={busy}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-900 text-white font-black text-xs uppercase tracking-wider hover:bg-slate-800 transition-colors shrink-0 inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : access.canActivateIncludedSolo ? (
                "Activate Included Solo (£0/mo)"
              ) : (
                `Start ${adminConfig.trialDays}-Day Free Trial`
              )}
            </button>
          </div>
        )}

        {/* Solo / Pro / Team Plan Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {offers.map((offer) => {
            const isCurrentActivePlan =
              access.activePlan === offer.planKey && access.isEntitled && !access.isTrial;
            const hasPaidStripeSub = Boolean(profile?.siteVisitSubscriptionId);
            const showDiscountStrike =
              offer.discountPct > 0 && offer.effectiveMonthlyPriceGbp < offer.standardMonthlyPriceGbp;

            return (
              <div
                key={offer.planKey}
                className={cn(
                  "p-5 rounded-xl border border-black flex flex-col justify-between gap-4",
                  isCurrentActivePlan ? "bg-slate-50 ring-2 ring-black" : "bg-white"
                )}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-base font-black text-black">{offer.name}</h4>
                      <p className="text-[11px] font-medium text-black mt-0.5">{offer.tagline}</p>
                    </div>
                    {isCurrentActivePlan && (
                      <span className="text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-md border border-black bg-emerald-100 text-black shrink-0">
                        Active
                      </span>
                    )}
                  </div>

                  <div>
                    <div className="flex items-baseline gap-2 tabular-nums">
                      <span className="text-2xl font-black text-black">
                        £{offer.effectiveMonthlyPriceGbp.toFixed(2)}
                      </span>
                      <span className="text-xs font-bold text-black">/mo</span>
                      {showDiscountStrike && (
                        <span className="text-xs font-bold text-slate-500 line-through">
                          £{offer.standardMonthlyPriceGbp.toFixed(2)}
                        </span>
                      )}
                    </div>
                    {offer.discountBadge && (
                      <p className="text-[11px] font-black text-emerald-800 mt-1">
                        {offer.discountBadge}
                      </p>
                    )}
                    <p className="text-[11px] font-semibold text-black mt-1 tabular-nums">
                      {offer.seatLimit} seat{offer.seatLimit > 1 ? "s" : ""} ·{" "}
                      {offer.monthlyInvoiceLimit} invoices/mo · £{offer.overagePerInvoiceGbp.toFixed(2)} overage
                    </p>
                  </div>

                  <ul className="space-y-1.5 pt-1 text-[11px] font-medium text-black">
                    {offer.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-1.5">
                        <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="pt-2">
                  {isCurrentActivePlan && hasPaidStripeSub ? (
                    access.cancelAtPeriodEnd ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReactivateSubscription("site_visit")}
                        className="w-full min-h-[44px] py-2.5 rounded-xl bg-emerald-600 text-white font-black text-xs uppercase tracking-wider hover:bg-emerald-700 transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Resume Auto-Renewal
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          requestCancelSubscription(
                            "site_visit",
                            offer.name,
                            access.currentPeriodEnd
                          )
                        }
                        className="w-full min-h-[44px] py-2.5 rounded-xl bg-white text-black border border-black font-black text-xs uppercase tracking-wider hover:bg-rose-50 transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                        Cancel at Renewal
                      </button>
                    )
                  ) : isCurrentActivePlan && access.isIncludedViaPlatinum ? (
                    <div className="w-full min-h-[44px] py-2.5 px-3 rounded-xl bg-emerald-100 border border-black text-black font-black text-xs text-center flex items-center justify-center">
                      Included Active Plan
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleSubscribePlan(offer.planKey)}
                      className="w-full min-h-[44px] py-2.5 rounded-xl bg-slate-900 text-white font-black text-xs uppercase tracking-wider hover:bg-slate-800 transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
                    >
                      {busy ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : offer.includedViaPlatinum ? (
                        "Activate (£0/mo)"
                      ) : (
                        `Choose ${offer.planKey.toUpperCase()} (£${offer.effectiveMonthlyPriceGbp.toFixed(2)}/mo)`
                      )}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Coexistence & Unified Ledger Note */}
        <div className="p-3.5 rounded-xl border border-black bg-slate-50 text-xs text-black flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <strong className="font-black text-black">Works alongside your existing invoicing:</strong>{" "}
            Free Manual TradeOS invoices and AnyTrader Escrow job invoices remain unchanged and do
            not use your monthly Site Visit quota. Active Site Visit subscribers also unlock Pro
            Branded Invoices automatically.
          </div>
          <button
            type="button"
            onClick={() => setShowSettings((prev) => !prev)}
            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white border border-black text-black font-black text-xs shrink-0 inline-flex items-center justify-center gap-1.5 hover:bg-slate-100"
          >
            <Settings className="w-3.5 h-3.5" />
            Invoice Defaults
            {showSettings ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Collapsible Company Invoice Defaults & Opt-In Overage */}
        {showSettings && (
          <form
            onSubmit={handleSaveCompanySettings}
            className="p-4 sm:p-5 rounded-xl border border-black bg-white space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label
                  htmlFor="sv-invoice-prefix"
                  className="block text-[11px] font-black uppercase tracking-wider text-black mb-1"
                >
                  Invoice Prefix
                </label>
                <input
                  id="sv-invoice-prefix"
                  type="text"
                  maxLength={12}
                  value={invoicePrefix}
                  onChange={(e) => setInvoicePrefix(e.target.value.toUpperCase())}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black tabular-nums"
                  placeholder="INV-"
                />
                <p className="text-[11px] text-black mt-1 tabular-nums">
                  Next sequential number: {invoicePrefix || "INV-"}
                  {String(access.companySettings.nextInvoiceNumber).padStart(4, "0")}
                </p>
              </div>

              <div>
                <label
                  htmlFor="sv-payment-terms"
                  className="block text-[11px] font-black uppercase tracking-wider text-black mb-1"
                >
                  Payment Terms (Days)
                </label>
                <input
                  id="sv-payment-terms"
                  type="number"
                  min={0}
                  max={90}
                  value={paymentTermsDays}
                  onChange={(e) => setPaymentTermsDays(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black tabular-nums"
                />
              </div>

              <div>
                <label
                  htmlFor="sv-vat-scheme"
                  className="block text-[11px] font-black uppercase tracking-wider text-black mb-1"
                >
                  Default UK VAT Scheme
                </label>
                <select
                  id="sv-vat-scheme"
                  value={defaultVatScheme}
                  onChange={(e) =>
                    setDefaultVatScheme(e.target.value as "standard" | "flat_rate" | "exempt")
                  }
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black"
                >
                  <option value="exempt">Non-VAT / Exempt (0%)</option>
                  <option value="standard" disabled={!vatCheck.eligible}>
                    Standard UK VAT (20%){!vatCheck.eligible ? " — Verify HMRC VAT first" : ""}
                  </option>
                  <option value="flat_rate" disabled={!vatCheck.eligible}>
                    Flat Rate Scheme{!vatCheck.eligible ? " — Verify HMRC VAT first" : ""}
                  </option>
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="sv-invoice-footer"
                className="block text-[11px] font-black uppercase tracking-wider text-black mb-1"
              >
                Invoice Footer Note (max 400 chars)
              </label>
              <textarea
                id="sv-invoice-footer"
                rows={2}
                maxLength={400}
                value={invoiceFooter}
                onChange={(e) => setInvoiceFooter(e.target.value)}
                placeholder="Thank you for your business. Please quote your invoice number when paying by bank transfer."
                className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-xs font-medium text-black"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-black/15">
              <label className="flex items-start gap-2.5 cursor-pointer text-xs text-black">
                <input
                  type="checkbox"
                  checked={overageEnabled}
                  disabled={access.isTrial || !profile?.siteVisitSubscriptionId}
                  onChange={(e) => setOverageEnabled(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-black"
                />
                <span>
                  <strong className="font-black text-black">Enable opt-in metered overage billing</strong>{" "}
                  (only billed if you exceed your monthly invoice limit on a paid Stripe plan; never
                  active during the 28-day trial).
                </span>
              </label>

              <button
                type="submit"
                disabled={busy}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-slate-900 text-white font-black text-xs uppercase tracking-wider hover:bg-slate-800 shrink-0 disabled:opacity-60"
              >
                {busy ? "Saving..." : "Save Defaults"}
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
