import React, { useState, useEffect, useMemo } from "react";
import { useAuth } from "./AuthProvider";
import {
  auth,
  db,
  doc,
  onSnapshot,
  collectionGroup,
  query,
  where,
} from "@/src/firebase";
import { motion } from "motion/react";
import {
  Check, CreditCard, ShieldCheck, Zap, Award,
  ArrowRight, Loader2, Sparkles,
  PoundSterling, Package, Wallet, Video, BellRing, Clock,
  Calendar, AlertTriangle, RefreshCw, ExternalLink, Car, BarChart3, X
} from "lucide-react";
import { cn } from "@/src/lib/utils";
import { useNavigate, useLocation } from "react-router-dom";
import {
  getStripeOnboardingLink,
  getStripeAccountStatus,
  getStripeLoginLink,
} from "@/src/services/stripeIntegrationService";
import {
  isPropertyOnlyBusinessAccount,
  isAnyRollerDriverAccount,
  isPayoutEligibleAccount,
} from "@/src/lib/accountRoles";
import { getApiUrl } from "@/src/lib/apiUrl";
import { useDialogA11y } from "@/src/lib/useDialogA11y";
import { useEntitlements } from "@/src/lib/useEntitlements";
import {
  getPromoCountdownInfo,
  resolveEffectiveMonetizationPolicy,
} from "@/src/lib/monetizationMode";
import { formatPhantomFeesSaved } from "@/src/lib/profileUtilitiesHelpers";
import { SiteVisitBillingCard } from "./SiteVisitBillingCard";
import { resolveSiteVisitAdminConfig } from "@/src/lib/siteVisitEntitlements";
import { evaluateBookkeepingAccess } from "@/src/lib/bookkeepingCore";
import {
  evaluateDriverBookkeepingAccess,
  resolveLiveDriverPricingConfig,
} from "@/src/lib/driverPricingAndBookkeeping";
import {
  type SubscriptionPlanCardModel,
  VIDEO_PRO_MATCH_SCORE_POINTS,
  countPeriodQuotesSafely,
  formatBillingPeriodDate,
  formatQuotaDisplay,
  isTrustedStripeOrAppRedirectUrl,
  normalizeCanonicalTraderTier,
  resolveAddonSubscriptionState,
  resolveCommissionCapGbp,
  resolveEffectiveTraderTier,
  resolveTierQuotaConfig,
  resolveTraderSubscriptionTiers,
} from "@/src/lib/billingSubscriptionHelpers";
import SavedPaymentCardsPanel from "./shared/SavedPaymentCardsPanel";
import { toast } from "sonner";

type PendingCancelRequest = {
  subscriptionType: string;
  label: string;
  periodEnd?: string;
};

export default function BillingManager() {
  const { user, profile } = useAuth();
  const { entitlements } = useEntitlements();
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [platformConfig, setPlatformConfig] = useState<any>(null);
  const [globalTiers, setGlobalTiers] = useState<any>(null);
  const [ridesConfig, setRidesConfig] = useState<any>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [pendingCancelModal, setPendingCancelModal] = useState<PendingCancelRequest | null>(null);
  const [isAddingCard, setIsAddingCard] = useState(false);
  const [savedCards, setSavedCards] = useState<any[]>([]);
  const [busyCardId, setBusyCardId] = useState<string | null>(null);
  const [busyCardAction, setBusyCardAction] = useState<"default" | "delete" | null>(null);
  const [monthlyUsage, setMonthlyUsage] = useState<{ quotes: number; acceptedQuotes: number }>({
    quotes: 0,
    acceptedQuotes: 0,
  });
  const [loadingUsage, setLoadingUsage] = useState(false);
  const [stripeConnectStatus, setStripeConnectStatus] = useState<{
    loading: boolean;
    connected: boolean;
    stripeAccountId?: string;
    payoutsEnabled: boolean;
    chargesEnabled: boolean;
    detailsSubmitted: boolean;
    error?: string;
  }>({
    loading: false,
    connected: Boolean(profile?.stripeAccountId),
    stripeAccountId: profile?.stripeAccountId,
    payoutsEnabled: Boolean(profile?.payoutsEnabled),
    chargesEnabled: Boolean(profile?.chargesEnabled),
    detailsSubmitted: Boolean(profile?.stripeOnboardingComplete),
  });
  const [isLaunchingConnect, setIsLaunchingConnect] = useState(false);
  const [isOpeningStripeDashboard, setIsOpeningStripeDashboard] = useState(false);

  const isDriverAccount = isAnyRollerDriverAccount(profile);
  const isPayoutEligible = isPayoutEligibleAccount(profile) || Boolean(profile?.stripeAccountId);
  const isHomeownerOrPropertyBilling =
    (profile?.role as string) === "homeowner" ||
    (profile?.role as string) === "customer" ||
    isPropertyOnlyBusinessAccount(profile);

  const cancelDialogRef = useDialogA11y<HTMLDivElement>(
    Boolean(pendingCancelModal),
    () => setPendingCancelModal(null),
    isProcessing
  );

  const redirectSafely = (url: unknown, fallbackMessage: string): boolean => {
    if (!isTrustedStripeOrAppRedirectUrl(url, window.location.origin)) {
      toast.error(fallbackMessage);
      return false;
    }
    window.location.href = String(url);
    return true;
  };

  useEffect(() => {
    if (loading || !location.hash) return;
    const targetId = location.hash.substring(1);
    if (!targetId) return;
    const timer = setTimeout(() => {
      const el = document.getElementById(targetId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [location.hash, loading]);

  const fetchStripeConnectStatus = async (showFeedback?: "return" | "refresh") => {
    if (!user?.uid || !isPayoutEligible) return;
    setStripeConnectStatus((prev) => ({ ...prev, loading: true, error: undefined }));
    try {
      const status = await getStripeAccountStatus();
      setStripeConnectStatus({
        loading: false,
        connected: Boolean(status.connected || profile?.stripeAccountId),
        stripeAccountId: status.stripeAccountId || profile?.stripeAccountId,
        payoutsEnabled: Boolean(status.payoutsEnabled),
        chargesEnabled: Boolean(status.chargesEnabled),
        detailsSubmitted: Boolean(status.detailsSubmitted),
        error: status.error,
      });

      if (showFeedback === "return") {
        if (status.payoutsEnabled) {
          toast.success("Stripe Connect payouts are active and ready.");
        } else if (status.detailsSubmitted) {
          toast.info("Stripe has received your details and is verifying your payout account.");
        } else {
          toast.info("Your Stripe Connect setup is not yet complete. Tap Continue Verification to finish.");
        }
      } else if (showFeedback === "refresh") {
        toast.info("Your Stripe onboarding link expired. Tap Continue Verification to resume.");
      }
    } catch (err: any) {
      console.error("Failed to fetch Stripe Connect status:", err);
      setStripeConnectStatus((prev) => ({
        ...prev,
        loading: false,
        error: err?.message || "Unable to verify Stripe Connect status right now.",
      }));
    }
  };

  const handleStartStripeConnect = async () => {
    if (!user?.uid) return;
    setIsLaunchingConnect(true);
    try {
      const onboardingUrl = await getStripeOnboardingLink(user.uid, "billing");
      if (!redirectSafely(onboardingUrl, "Stripe Connect onboarding link was invalid.")) {
        setIsLaunchingConnect(false);
      }
    } catch (err: any) {
      console.error("Stripe Connect onboarding error:", err);
      toast.error(err?.message || "Unable to start Stripe Connect onboarding right now.");
      setIsLaunchingConnect(false);
    }
  };

  const handleOpenStripeDashboard = async () => {
    if (!user?.uid) return;
    setIsOpeningStripeDashboard(true);
    try {
      const dashboardUrl = await getStripeLoginLink();
      if (!dashboardUrl) {
        toast.error("Unable to open the Stripe Express Dashboard right now. Ensure Stripe onboarding is completed.");
        return;
      }
      redirectSafely(dashboardUrl, "Stripe Express Dashboard link was invalid.");
    } catch (err: any) {
      console.error("Stripe Express Dashboard error:", err);
      toast.error(err?.message || "Failed to open Stripe Express Dashboard.");
    } finally {
      setIsOpeningStripeDashboard(false);
    }
  };

  useEffect(() => {
    const unsubGlobal = onSnapshot(
      doc(db, "platform_config", "global"),
      (snap) => {
        if (snap.exists()) {
          setPlatformConfig(snap.data());
        }
      },
      (err) => {
        console.error("Failed to sync platform_config/global:", err);
      }
    );
    const unsubTiers = onSnapshot(
      doc(db, "platform_config", "global_tiers"),
      (snap) => {
        if (snap.exists()) {
          setGlobalTiers(snap.data());
        }
        setLoading(false);
      },
      (err) => {
        console.error("Failed to sync platform_config/global_tiers:", err);
        setLoading(false);
      }
    );

    const unsubRides = onSnapshot(
      doc(db, "platform_config", "rides"),
      (snap) => {
        if (snap.exists()) {
          setRidesConfig(snap.data());
        }
      },
      (err) => {
        console.error("Failed to sync platform_config/rides:", err);
      }
    );

    return () => {
      unsubGlobal();
      unsubTiers();
      unsubRides();
    };
  }, []);

  const liveDriverPricingConfig = useMemo(
    () => resolveLiveDriverPricingConfig(ridesConfig, globalTiers),
    [ridesConfig, globalTiers]
  );
  const driverBookkeepingAccess = useMemo(
    () => evaluateDriverBookkeepingAccess(profile, liveDriverPricingConfig),
    [profile, liveDriverPricingConfig]
  );

  const quotaConfig = useMemo(
    () => resolveTierQuotaConfig(profile, globalTiers, platformConfig),
    [profile, globalTiers, platformConfig]
  );

  useEffect(() => {
    if (!user?.uid || isHomeownerOrPropertyBilling) {
      setMonthlyUsage({ quotes: 0, acceptedQuotes: 0 });
      setLoadingUsage(false);
      return;
    }

    setLoadingUsage(true);
    const q = query(
      collectionGroup(db, "quotes"),
      where("tradespersonId", "==", user.uid)
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const docs = snapshot.docs.map((d) => d.data());
        setMonthlyUsage(
          countPeriodQuotesSafely(docs, {
            isLifetime: quotaConfig.limitPeriod === "lifetime",
          })
        );
        setLoadingUsage(false);
      },
      (err) => {
        console.error("Error fetching monthly quote usage:", err);
        setLoadingUsage(false);
      }
    );

    return () => unsubscribe();
  }, [user?.uid, isHomeownerOrPropertyBilling, quotaConfig.limitPeriod]);

  useEffect(() => {
    if (!user?.uid) return;
    fetchPaymentMethods(user.uid);
    const params = new URLSearchParams(location.search);
    const setupParam = params.get("setup");
    const subParam = params.get("subscription");
    const exclusiveParam = params.get("exclusive");
    const videoProParam = params.get("video_pro");
    const appointmentsParam = params.get("appointments");
    const siteVisitParam = params.get("site_visit");
    const bookkeepingParam = params.get("bookkeeping");
    const driverGoldParam = params.get("driver_gold");
    const driverBookkeepingParam = params.get("driver_bookkeeping");
    let shouldCleanQuery = false;

    if (setupParam === "success") {
      toast.success("Payment card saved securely via Stripe.");
      shouldCleanQuery = true;
    }
    if (subParam === "success") {
      toast.success("Subscription updated! Your active plan benefits are syncing now.");
      shouldCleanQuery = true;
    }
    if (exclusiveParam === "success") {
      toast.success("Priority Exclusive Leads checkout completed.");
      shouldCleanQuery = true;
    }
    if (videoProParam === "success") {
      toast.success("Verified Video Pro checkout completed.");
      shouldCleanQuery = true;
    }
    if (appointmentsParam === "success") {
      toast.success("Automated Appointments checkout completed.");
      shouldCleanQuery = true;
    }
    if (siteVisitParam === "success") {
      toast.success("Site Visit to Invoice checkout completed! Your plan benefits are syncing now.");
      shouldCleanQuery = true;
    }
    if (bookkeepingParam === "success") {
      toast.success("AnyTrader Bookkeeping Add-On checkout completed! Unlimited bookkeeping is now active.");
      shouldCleanQuery = true;
    }
    if (driverGoldParam === "success") {
      toast.success("Gold Driver subscription checkout completed — Driver Bookkeeping is now included FREE!");
      shouldCleanQuery = true;
    }
    if (driverBookkeepingParam === "success") {
      toast.success("AnyRoller Driver Bookkeeping Pro checkout completed!");
      shouldCleanQuery = true;
    }

    if (isPayoutEligible) {
      const connectParam = params.get("stripe_connect");
      if (connectParam === "success" || connectParam === "return") {
        fetchStripeConnectStatus("return");
        shouldCleanQuery = true;
      } else if (connectParam === "refresh") {
        fetchStripeConnectStatus("refresh");
        shouldCleanQuery = true;
      } else {
        fetchStripeConnectStatus();
      }
    }

    if (shouldCleanQuery) {
      navigate("/billing", { replace: true });
    }
  }, [user?.uid, profile?.role, profile?.businessLayer, profile?.stripeAccountId, isPayoutEligible, location.search]);

  const fetchPaymentMethods = async (userId: string) => {
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch(getApiUrl(`/api/payment-methods/${encodeURIComponent(userId)}`), {
        headers: {
           ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        }
      });
      if (!res.ok) {
        console.warn(`Fetch payment methods failed with status ${res.status}`);
        return;
      }
      const contentType = res.headers.get("content-type");
      if (!contentType || !contentType.includes("application/json")) {
        console.warn("Fetch payment methods response was not JSON:", await res.text());
        return;
      }
      const data = await res.json();
      if (data && Array.isArray(data.paymentMethods)) {
        const defaultId = typeof data.defaultPaymentMethodId === "string" ? data.defaultPaymentMethodId : null;
        setSavedCards(
          data.paymentMethods.map((pm: any) => ({
            ...pm,
            isDefault: Boolean(pm.isDefault || (defaultId && pm.id === defaultId)),
          }))
        );
      }
    } catch (err) {
      console.error("Error fetching payment methods:", err);
    }
  };

  const handleSelectPlan = async (tier: SubscriptionPlanCardModel) => {
    if (!user) return;
    setIsProcessing(true);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage your subscription.");
        return;
      }

      const canonicalTier = normalizeCanonicalTraderTier(tier.rawKey || tier.name);
      const isFreeTier = Number(tier.price || 0) <= 0 || canonicalTier === "payg" || tier.id === "price_payg";

      if (isFreeTier) {
        const response = await fetch(getApiUrl("/api/select-free-tier"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ tierName: canonicalTier || "payg" })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) {
          toast.error(data.error || "Unable to switch to the free plan right now.");
          return;
        }
        toast.success(`Switched to ${tier.name}!`);
        return;
      }

      const response = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID()
        },
        body: JSON.stringify({
          userId: user.uid,
          tierName: tier.name,
          mode: "subscription",
          priceId: `price_${canonicalTier}`,
          successUrl: `${window.location.origin}/billing?subscription=success`,
          cancelUrl: `${window.location.origin}/billing`,
          metadata: {
            tierName: tier.name,
            userId: user.uid
          }
        })
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) {
        redirectSafely(data.url, "Stripe Checkout URL was invalid. Your plan was not changed.");
      } else if (response.ok && data.upgraded) {
        toast.success(data.message || `Successfully switched to ${tier.name}!`);
      } else if (response.ok && data.mock) {
        toast.success(`Successfully activated ${tier.name}!`);
        navigate("/dashboard");
      } else {
        toast.error(data.error || "Unable to start Stripe Checkout. Your plan was not changed.");
      }
    } catch (err) {
      console.error("Billing Error:", err);
      toast.error("Failed to start checkout session.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleAddPaymentMethod = async () => {
    if (!user) return;
    setIsAddingCard(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to add a payment method.");
        return;
      }
      const response = await fetch(getApiUrl("/api/create-setup-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          userId: user.uid,
          successUrl: `${window.location.origin}/billing?setup=success`,
          cancelUrl: `${window.location.origin}/billing`
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        toast.error(data.error || "Unable to open card setup right now.");
        return;
      }
      if (data.url) {
        redirectSafely(data.url, "Card setup URL returned by Stripe was invalid.");
      } else {
        toast.error("Card setup URL was not returned by payment provider.");
      }
    } catch (err) {
      console.error("Setup Error:", err);
      toast.error("Failed to start payment method setup.");
    } finally {
      setIsAddingCard(false);
    }
  };

  const handleSetDefaultPaymentMethod = async (paymentMethodId: string) => {
    if (!user) return;
    setBusyCardId(paymentMethodId);
    setBusyCardAction("default");
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to update your default card.");
        return;
      }
      const res = await fetch(
        getApiUrl(`/api/payment-methods/${encodeURIComponent(user.uid)}/${encodeURIComponent(paymentMethodId)}/default`),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Unable to set default payment card right now.");
        return;
      }
      const nextDefaultId = data.defaultPaymentMethodId || paymentMethodId;
      setSavedCards((cards) =>
        cards
          .map((c) => ({ ...c, isDefault: c.id === nextDefaultId }))
          .sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)))
      );
      toast.success("Default payment card updated.");
    } catch (err) {
      console.error("Set Default Card Error:", err);
      toast.error("Failed to update default payment card.");
    } finally {
      setBusyCardId(null);
      setBusyCardAction(null);
    }
  };

  const handleDeletePaymentMethod = async (paymentMethodId: string) => {
    if (!user) return;
    setBusyCardId(paymentMethodId);
    setBusyCardAction("delete");
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to remove a payment card.");
        return;
      }
      const res = await fetch(
        getApiUrl(`/api/payment-methods/${encodeURIComponent(user.uid)}/${encodeURIComponent(paymentMethodId)}`),
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Unable to remove payment card right now.");
        return;
      }
      const nextDefaultId = data.defaultPaymentMethodId ?? null;
      setSavedCards((cards) =>
        cards
          .filter((c) => c.id !== paymentMethodId)
          .map((c) => ({
            ...c,
            isDefault: nextDefaultId !== null ? c.id === nextDefaultId : Boolean(c.isDefault),
          }))
          .sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)))
      );
      toast.success("Payment card removed.");
    } catch (err) {
      console.error("Delete Error:", err);
      toast.error("Failed to remove payment card.");
    } finally {
      setBusyCardId(null);
      setBusyCardAction(null);
    }
  };

  const formatPeriodDate = formatBillingPeriodDate;

  const handleOpenCustomerPortal = async () => {
    if (!user) return;
    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to open the Stripe billing portal.");
        return;
      }
      const response = await fetch(getApiUrl("/api/create-customer-portal-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          returnUrl: `${window.location.origin}/billing`
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        toast.error(data.error || "Failed to open billing portal.");
        return;
      }
      if (data.url) {
        redirectSafely(data.url, "Stripe Billing Portal URL was invalid.");
      } else {
        toast.error(data.error || "Billing portal URL was not returned.");
      }
    } catch (e) {
      console.error(e);
      toast.error("Failed to open billing portal");
    } finally {
      setIsProcessing(false);
    }
  };

  const requestCancelSubscription = (
    subscriptionType: 'tier' | 'exclusive_leads' | 'video_pro' | 'driver_gold' | 'landlord' | 'appointments' | string,
    label: string,
    periodEnd?: string
  ) => {
    setPendingCancelModal({ subscriptionType, label, periodEnd });
  };

  const executeCancelSubscription = async () => {
    if (!user || !pendingCancelModal) return;
    const { subscriptionType, label } = pendingCancelModal;
    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to cancel your subscription.");
        return;
      }
      const response = await fetch(getApiUrl("/api/cancel-subscription"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ subscriptionType })
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        const formattedDate = formatPeriodDate(data.currentPeriodEnd || pendingCancelModal.periodEnd);
        toast.success(`${label} scheduled to cancel`, {
          description: `Your subscription will cancel on ${formattedDate}. You will keep all benefits until then with no further charges.`
        });
        setPendingCancelModal(null);
      } else {
        toast.error(data.error || "Unable to cancel subscription right now.");
      }
    } catch (e) {
      console.error(e);
      toast.error("Failed to cancel subscription");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleReactivateSubscription = async (subscriptionType: 'tier' | 'exclusive_leads' | 'video_pro' | 'driver_gold' | 'landlord' | 'appointments' | string) => {
    if (!user) return;
    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to resume auto-renewal.");
        return;
      }
      const response = await fetch(getApiUrl("/api/reactivate-subscription"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ subscriptionType })
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        toast.success("Subscription reactivated!", {
          description: "Your subscription has been renewed and will continue auto-renewing normally."
        });
      } else {
        toast.error(data.error || "Unable to reactivate subscription right now.");
      }
    } catch (e) {
      console.error(e);
      toast.error("Failed to reactivate subscription");
    } finally {
      setIsProcessing(false);
    }
  };

  const renderCancelConfirmModal = () => {
    if (!pendingCancelModal) return null;
    const cancelDateLabel = formatPeriodDate(pendingCancelModal.periodEnd);
    return (
      <div
        className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
        onClick={() => !isProcessing && setPendingCancelModal(null)}
      >
        <div
          ref={cancelDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="billing-cancel-dialog-title"
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          className="bg-white rounded-2xl border border-black shadow-2xl max-w-md w-full p-6 space-y-4 outline-none"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-amber-50 border border-black flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-amber-700" />
              </div>
              <div>
                <h3 id="billing-cancel-dialog-title" className="text-base font-black text-black">
                  Cancel {pendingCancelModal.label}?
                </h3>
                <p className="text-xs font-bold text-black">
                  Scheduled cancellation at period end
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => setPendingCancelModal(null)}
              aria-label="Close cancellation dialog"
              className="p-1.5 rounded-lg border border-black hover:bg-slate-100 text-black cursor-pointer disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <p className="text-xs text-black font-medium leading-relaxed">
            Your <strong>{pendingCancelModal.label}</strong> subscription will stay active until{" "}
            <strong>{cancelDateLabel}</strong>, and you will not be charged again. You can resume auto-renewal at any time before that date.
          </p>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => setPendingCancelModal(null)}
              className="flex-1 py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 text-black text-xs font-black border border-black transition cursor-pointer disabled:opacity-50"
            >
              Keep Subscription
            </button>
            <button
              type="button"
              disabled={isProcessing}
              onClick={executeCancelSubscription}
              className="flex-1 py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black border border-black transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {isProcessing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Confirm Cancellation</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  );

  const addonStates = resolveAddonSubscriptionState(profile);

  // -------------------------------------------------------------
  // CUSTOMER / LANDLORD / PROPERTY BUSINESS BILLING UI
  // -------------------------------------------------------------
  if (isHomeownerOrPropertyBilling) {
    const landlordPrice = Number(globalTiers?.providerModels?.homeowners?.tiers?.landlord?.price ?? platformConfig?.landlordProPrice ?? 19);
    const isLandlordPro = addonStates.isLandlordProActive;
    const isCanceling = addonStates.isLandlordCanceling;
    const rawLandlordPeriodEnd = profile?.homeownerCurrentPeriodEnd || (profile?.subscriptionType === "landlord" ? profile?.currentPeriodEnd : undefined);
    const renewalDate = formatPeriodDate(rawLandlordPeriodEnd);

    return (
      <div className="min-h-screen bg-slate-50 pb-20">
        <div className="max-w-3xl mx-auto px-6 pt-8 space-y-8">
          <div>
            <h1 className="text-3xl font-black text-black tracking-tight mb-2">Billing & Subscriptions</h1>
            <p className="text-black font-medium text-sm">Manage your membership plan, payment methods, and invoice history.</p>
          </div>

          {/* Landlord Pro Subscription Card */}
          <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl border border-white/20 shadow-2xl p-6 sm:p-8 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
            
            <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6 mb-6 pb-6 border-b border-white/20">
              <div>
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-400/10 text-amber-300 border border-amber-400/30 text-xs font-bold uppercase tracking-wider mb-3">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" /> Landlord Portfolio Plan
                </div>
                <h2 className="text-2xl font-black tracking-tight text-white flex items-center gap-2">
                  Premium Landlord Membership
                </h2>
                <p className="text-xs text-slate-200 font-medium mt-1 max-w-lg leading-relaxed">
                  Full multi-property automated passport management, CP12 & EICR compliance expiration alerts, tenant repair bridge, and 1-tap bulk trade dispatch.
                </p>
              </div>

              <div className="text-right shrink-0">
                <span className="text-3xl font-black text-white">£{landlordPrice.toFixed(2)}</span>
                <span className="text-xs text-slate-300 font-bold"> / month</span>
              </div>
            </div>

            {/* Current Status Badge & Action Controls */}
            {isLandlordPro ? (
              <div className="bg-white/10 rounded-2xl p-5 border border-white/20 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-extrabold uppercase tracking-wider border border-emerald-500/30 flex items-center gap-1.5">
                        <Check className="w-3.5 h-3.5" /> Active Subscription
                      </span>
                      {isCanceling && (
                        <span className="px-2.5 py-1 rounded-full bg-rose-500/20 text-rose-300 text-xs font-extrabold uppercase tracking-wider border border-rose-500/30">
                          Cancels {renewalDate}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-200 font-semibold mt-2">
                      {isCanceling 
                        ? `Your subscription will remain fully active until ${renewalDate}. You won't be charged again.`
                        : `Your subscription auto-renews on ${renewalDate} for £${landlordPrice.toFixed(2)}/mo.`}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {isCanceling ? (
                      <button
                        type="button"
                        onClick={() => handleReactivateSubscription('landlord')}
                        disabled={isProcessing}
                        className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition shadow-sm cursor-pointer"
                      >
                        {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                        Resume Auto-Renewal
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => requestCancelSubscription('landlord', 'Landlord Pro Membership', rawLandlordPeriodEnd)}
                        disabled={isProcessing}
                        className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-rose-500/30 text-rose-200 border border-white/20 font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition cursor-pointer"
                      >
                        {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                        Cancel at Renewal
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleOpenCustomerPortal}
                      disabled={isProcessing}
                      className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white border border-white/20 font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-blue-200" />
                      Stripe Portal
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    "Unlimited Property Passports & Digital Twins",
                    "Automated CP12 Gas & EICR Compliance Expiration Alerts",
                    "Tenant Repair Portal & In-App WhatsApp Sharing Bridge",
                    "1-Tap Bulk Compliance & Emergency Trade Dispatch",
                    "Dedicated Portfolio Analytics & Insurance Risk Reports"
                  ].map((feature, idx) => (
                    <div key={idx} className="flex items-center gap-2.5 text-xs font-semibold text-slate-200">
                      <div className="w-5 h-5 rounded-full bg-emerald-500/20 flex items-center justify-center shrink-0">
                        <Check className="w-3 h-3 text-emerald-400" />
                      </div>
                      <span>{feature}</span>
                    </div>
                  ))}
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
                  <p className="text-[11px] text-slate-300 font-medium">Cancel anytime in 1-click. Instant activation.</p>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!user) return;
                      setIsProcessing(true);
                      try {
                        const token = await auth.currentUser?.getIdToken();
                        if (!token) {
                          toast.error("Please sign in again to upgrade your plan.");
                          return;
                        }
                        const response = await fetch(getApiUrl("/api/create-checkout-session"), {
                          method: "POST",
                          headers: {
                            "Content-Type": "application/json",
                            "Authorization": `Bearer ${token}`,
                            "Idempotency-Key": crypto.randomUUID()
                          },
                          body: JSON.stringify({
                            userId: user.uid,
                            priceId: "price_landlord",
                            tierName: "Premium Landlord",
                            mode: 'subscription',
                            metadata: {
                              tier: 'landlord',
                              tierName: 'Premium Landlord',
                              subscriptionType: 'landlord'
                            },
                            successUrl: `${window.location.origin}/portfolio?subscription_success=true`,
                            cancelUrl: `${window.location.origin}/billing`
                          })
                        });
                        const data = await response.json().catch(() => ({}));
                        if (response.ok && data.url) {
                          redirectSafely(data.url, "Stripe Checkout URL was invalid. Landlord Pro was not activated.");
                        } else if (response.ok && data.mock) {
                          toast.success("Landlord Pro membership activated!");
                          navigate("/portfolio");
                        } else {
                          toast.error(data.error || "Failed to start checkout session");
                        }
                      } catch (e: any) {
                        console.error(e);
                        toast.error("Failed to initiate Landlord Pro upgrade");
                      } finally {
                        setIsProcessing(false);
                      }
                    }}
                    disabled={isProcessing}
                    className="px-6 py-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 border border-white/20 shadow-lg transition cursor-pointer"
                  >
                    {isProcessing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4 text-amber-300" />}
                    Upgrade to Landlord Pro (£{landlordPrice.toFixed(2)}/mo)
                  </button>
                </div>
              </div>
            )}
          </div>

          <SavedPaymentCardsPanel
            savedCards={savedCards}
            isAddingCard={isAddingCard}
            busyCardId={busyCardId}
            busyAction={busyCardAction}
            onAddCard={handleAddPaymentMethod}
            onSetDefault={handleSetDefaultPaymentMethod}
            onDeleteCard={handleDeletePaymentMethod}
            title="Saved Payment Cards (Spending)"
            subtitle="Used for hiring tradespeople, Landlord Pro plans, and AnyRoller rides."
            emptyDescription="No payment methods saved yet. Link a card inside Stripe's PCI-DSS Level 1 Vault to pay for home repairs, property management subscriptions, or rides."
          />
        </div>
        {renderCancelConfirmModal()}
      </div>
    );
  }

  const effectiveTier = resolveEffectiveTraderTier(profile);
  const isTraderSubTerminal = effectiveTier.isTerminal;
  const effectiveTraderTierCanonical = effectiveTier.canonicalTier;

  const isCurrentPlan = (tier: SubscriptionPlanCardModel) => {
    const tierCanonical = normalizeCanonicalTraderTier(tier.rawKey || tier.name);
    return effectiveTraderTierCanonical === tierCanonical;
  };

  const isFounding = Boolean(profile?.isFoundingMember);
  const activeTiers = resolveTraderSubscriptionTiers(globalTiers, platformConfig, isFounding);
  const activeCommissionCapGbp = resolveCommissionCapGbp(globalTiers, platformConfig);
  const currentTierModel = activeTiers.find((t) => isCurrentPlan(t)) || activeTiers[0];

  const exclusivePrice = Number(platformConfig?.paidAddons?.exclusiveLeads?.price ?? 29.00);
  const exclusiveEarlyMinutes = Number(platformConfig?.paidAddons?.exclusiveLeads?.earlyAccessMinutes ?? 30) || 30;
  const videoProMonthly = Number(platformConfig?.paidAddons?.verifiedVideoPro?.monthlyPrice ?? 15.00);
  const appointmentsPrice = Number(platformConfig?.paidAddons?.appointments?.price ?? 9.99);
  const siteVisitAdminConfig = resolveSiteVisitAdminConfig(platformConfig);
  const siteVisitTeamPriceLabel = Number.isInteger(siteVisitAdminConfig.teamPriceGbp)
    ? `£${siteVisitAdminConfig.teamPriceGbp}/mo`
    : `£${siteVisitAdminConfig.teamPriceGbp.toFixed(2)}/mo`;

  const isExclusiveActive = addonStates.isExclusiveActive;
  const isVideoProActive = addonStates.isVideoProActive;
  const isAppointmentsActive = addonStates.isAppointmentsActive;
  const isGoldDriverActive = addonStates.isGoldDriverActive;
  const showGoldDriverCard = isDriverAccount || isGoldDriverActive;

  const quotesQuotaDisplay = formatQuotaDisplay(monthlyUsage.quotes, quotaConfig.maxQuotes);
  const acceptedQuotaDisplay = formatQuotaDisplay(monthlyUsage.acceptedQuotes, quotaConfig.maxAcceptedQuotes);

  const handleToggleExclusiveLeads = async () => {
    if (!user || !profile) return;
    if (isExclusiveActive && addonStates.isExclusiveCanceling) {
      await handleReactivateSubscription('exclusive_leads');
      return;
    }
    if (isExclusiveActive) {
      requestCancelSubscription('exclusive_leads', 'Priority Exclusive Leads', profile?.exclusiveCurrentPeriodEnd);
      return;
    }

    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage add-ons.");
        return;
      }
      const response = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID()
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: "price_exclusive_leads",
          tierName: "Exclusive Leads Add-on",
          mode: "subscription",
          successUrl: `${window.location.origin}/billing?exclusive=success`,
          cancelUrl: `${window.location.origin}/billing`,
          metadata: {
            isExclusiveAddon: "true",
            type: "exclusive_leads",
            userId: user.uid
          }
        })
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) {
        redirectSafely(data.url, "Stripe Checkout URL was invalid. Exclusive Leads was not activated.");
      } else if (response.ok && data.mock) {
        toast.success(`Priority Exclusive Leads activated! (£${exclusivePrice.toFixed(2)}/mo)`);
      } else {
        toast.error(data.error || "Unable to start Stripe Checkout. Exclusive Leads was not activated.");
      }
    } catch (e) {
      console.error(e);
      toast.error("Failed to start checkout for Exclusive Leads add-on");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleToggleVideoPro = async () => {
    if (!user || !profile) return;
    if (isVideoProActive && addonStates.isVideoProCanceling) {
      await handleReactivateSubscription('video_pro');
      return;
    }
    if (isVideoProActive) {
      requestCancelSubscription('video_pro', 'Verified Video Pro', profile?.videoProCurrentPeriodEnd);
      return;
    }

    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage add-ons.");
        return;
      }
      const response = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID()
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: "price_video_pro",
          tierName: "Verified Video Pro",
          mode: "subscription",
          successUrl: `${window.location.origin}/billing?video_pro=success`,
          cancelUrl: `${window.location.origin}/billing`,
          metadata: {
            isVideoPro: "true",
            type: "video_pro_subscription",
            userId: user.uid
          }
        })
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) {
        redirectSafely(data.url, "Stripe Checkout URL was invalid. Verified Video Pro was not activated.");
      } else if (response.ok && data.mock) {
        toast.success(`Verified Video Pro activated! (£${videoProMonthly.toFixed(2)}/mo)`);
      } else {
        toast.error(data.error || "Unable to start Stripe Checkout. Verified Video Pro was not activated.");
      }
    } catch (e) {
      console.error(e);
      toast.error("Failed to start checkout for Verified Video Pro subscription");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleToggleAppointments = async () => {
    if (!user || !profile) return;
    if (isAppointmentsActive && addonStates.isAppointmentsCanceling) {
      await handleReactivateSubscription('appointments');
      return;
    }
    if (isAppointmentsActive) {
      requestCancelSubscription('appointments', 'Automated Appointments', profile?.appointmentsCurrentPeriodEnd);
      return;
    }

    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage add-ons.");
        return;
      }
      const response = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID()
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: "price_appointments",
          tierName: "Appointment System Add-on",
          mode: "subscription",
          successUrl: `${window.location.origin}/billing?appointments=success`,
          cancelUrl: `${window.location.origin}/billing`,
          metadata: {
            type: "appointments",
            subscriptionType: "appointments",
            userId: user.uid
          }
        })
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) {
        redirectSafely(data.url, "Stripe Checkout URL was invalid. Appointment System was not activated.");
      } else if (response.ok && data.mock) {
        toast.success(`Appointment System activated! (£${appointmentsPrice.toFixed(2)}/mo)`);
      } else {
        toast.error(data.error || "Unable to start Stripe Checkout. Appointment System was not activated.");
      }
    } catch (e) {
      console.error(e);
      toast.error("Failed to start checkout for Appointment System add-on");
    } finally {
      setIsProcessing(false);
    }
  };

  const bookkeepingAccess = evaluateBookkeepingAccess(profile, platformConfig);
  const handleToggleBookkeepingAddon = async () => {
    if (!user || !profile) return;
    if (bookkeepingAccess.hasPaidAddonSubscription && bookkeepingAccess.addonCancelAtPeriodEnd) {
      await handleReactivateSubscription("bookkeeping");
      return;
    }
    if (bookkeepingAccess.hasPaidAddonSubscription) {
      requestCancelSubscription(
        "bookkeeping",
        "AnyTrader Bookkeeping Add-On",
        profile?.bookkeepingCurrentPeriodEnd
      );
      return;
    }
    if (bookkeepingAccess.isTopTierUnlimited) {
      toast.info(`Bookkeeping is already included free with your ${bookkeepingAccess.tierLabel} plan!`);
      return;
    }

    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage add-ons.");
        return;
      }
      const response = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: "price_bookkeeping_addon",
          tierName: "AnyTrader Bookkeeping & Accountant Pack",
          mode: "subscription",
          successUrl: `${window.location.origin}/billing?bookkeeping=success`,
          cancelUrl: `${window.location.origin}/billing`,
          metadata: {
            type: "bookkeeping_subscription",
            subscriptionType: "bookkeeping",
            userId: user.uid,
          },
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) {
        redirectSafely(data.url, "Stripe Checkout URL was invalid. Bookkeeping Add-On was not activated.");
      } else if (response.ok && data.mock) {
        toast.success(`AnyTrader Bookkeeping Add-On activated (£${bookkeepingAccess.monthlyAddonPriceGbp.toFixed(2)}/mo)!`);
      } else {
        toast.error(data.error || "Unable to start Stripe Checkout for Bookkeeping Add-On.");
      }
    } catch (e) {
      console.error(e);
      toast.error("Failed to start checkout for AnyTrader Bookkeeping Add-On.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleToggleGoldDriver = async () => {
    if (!user || !profile) return;
    if (!isDriverAccount && !isGoldDriverActive) {
      toast.error("Gold Driver Tier is only available for registered driver accounts.");
      return;
    }
    if (isGoldDriverActive && addonStates.isGoldDriverCanceling) {
      await handleReactivateSubscription('driver_gold');
      return;
    }
    if (isGoldDriverActive) {
      requestCancelSubscription('driver_gold', 'Gold Driver Tier', profile?.driverCurrentPeriodEnd);
      return;
    }

    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage subscriptions.");
        return;
      }
      const response = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID()
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: "price_driver_gold",
          tierName: "Gold Driver Subscription",
          mode: "subscription",
          successUrl: `${window.location.origin}/billing?driver_gold=success`,
          cancelUrl: `${window.location.origin}/billing`,
          metadata: {
            subscriptionType: "driver_gold",
            type: "driver_gold",
            userId: user.uid
          }
        })
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) {
        redirectSafely(data.url, "Stripe Checkout URL was invalid. Gold Driver has not been activated.");
      } else if (response.ok && data.mock) {
        toast.success(`Gold Driver subscription activated (£${liveDriverPricingConfig.goldMonthlyPriceGbp.toFixed(2)}/mo)!`);
      } else {
        toast.error(data.error || "Checkout did not return a payment URL. Gold Driver has not been activated.");
      }
    } catch (e) {
      console.error(e);
      toast.error("Failed to start checkout for Gold Driver subscription");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleToggleDriverBookkeeping = async () => {
    if (!user || !profile) return;
    if (driverBookkeepingAccess.isGoldIncluded) {
      toast.info("Driver Bookkeeping & HMRC reports are already included FREE with your active Gold Driver tier!");
      return;
    }
    if (driverBookkeepingAccess.hasPaidBookkeepingAddon && driverBookkeepingAccess.addonCancelAtPeriodEnd) {
      await handleReactivateSubscription("driver_bookkeeping");
      return;
    }
    if (driverBookkeepingAccess.hasPaidBookkeepingAddon) {
      requestCancelSubscription(
        "driver_bookkeeping",
        "AnyRoller Driver Bookkeeping Pro",
        profile?.driverBookkeepingCurrentPeriodEnd
      );
      return;
    }

    setIsProcessing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage subscriptions.");
        return;
      }
      const response = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: "price_driver_bookkeeping",
          tierName: "AnyRoller Driver Bookkeeping Pro",
          mode: "subscription",
          successUrl: `${window.location.origin}/billing?driver_bookkeeping=success`,
          cancelUrl: `${window.location.origin}/billing`,
          metadata: {
            subscriptionType: "driver_bookkeeping",
            type: "driver_bookkeeping",
            userId: user.uid,
          },
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) {
        redirectSafely(data.url, "Stripe Checkout URL was invalid. Driver Bookkeeping was not activated.");
      } else if (response.ok && data.mock) {
        toast.success(`Driver Bookkeeping Pro activated (£${liveDriverPricingConfig.driverBookkeepingAnnualPriceGbp.toFixed(2)}/yr)!`);
      } else {
        toast.error(data.error || "Unable to start checkout for Driver Bookkeeping Pro.");
      }
    } catch (e) {
      console.error(e);
      toast.error("Failed to start checkout for Driver Bookkeeping Pro.");
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 pb-20">
      <div className="max-w-6xl mx-auto px-6 pt-12">
        {/* Header */}
        <div className="text-center space-y-4 mb-16">
          <motion.div 
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            className="flex items-center justify-center gap-2 mb-2"
          >
            <span className="bg-blue-600 text-white text-[10px] font-black uppercase tracking-widest px-3 py-1 rounded-full shadow-lg shadow-blue-200">
              Subscription Management
            </span>
            {isFounding && (
                <span className="bg-orange-500 text-white text-[10px] font-black uppercase tracking-widest px-3 py-1 rounded-full shadow-lg shadow-orange-200 flex items-center gap-1">
                    <Award className="w-3 h-3" />
                    Founding Reward Active
                </span>
            )}
          </motion.div>
          <motion.h1 
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="text-4xl md:text-5xl font-black text-slate-900 tracking-tight"
          >
            Scale your <span className="text-blue-600">business</span> today.
          </motion.h1>
          <motion.p 
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="text-slate-500 font-medium max-w-xl mx-auto"
          >
            Choose the plan that fits your volume. All plans include 24/7 support and our AI-powered toolkit.
          </motion.p>
        </div>

        {/* Current Plan Overview */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          className="bg-[#1e3a5f] p-8 rounded-2xl border border-white/20 text-white mb-6 shadow-xl shadow-blue-900/10 flex flex-col md:flex-row items-start md:items-center justify-between gap-8 relative overflow-hidden"
        >
          <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full blur-3xl -mr-32 -mt-32" />
          
          <div className="relative z-10 flex items-center gap-6">
            <div className="w-16 h-16 rounded-2xl bg-white/10 backdrop-blur-md flex items-center justify-center border border-white/20 shrink-0">
              <Package className="w-8 h-8 text-blue-300" />
            </div>
            <div>
              <p className="text-[10px] font-black text-blue-200 uppercase tracking-widest">Your Current Plan</p>
              <h2 className="text-3xl font-black">{effectiveTier.displayName}</h2>
              <div className="flex flex-wrap items-center gap-3 mt-1.5">
                <span className="flex items-center gap-1.5 text-xs font-bold text-emerald-400">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  {effectiveTier.isPaidActive ? "Active Subscription" : "Pay-As-You-Go"}
                </span>

                {profile?.cancelAtPeriodEnd && !isTraderSubTerminal ? (
                  <span className="flex items-center gap-1 text-xs font-bold text-amber-300 bg-amber-500/20 px-2.5 py-0.5 rounded-full border border-amber-400/30">
                    <AlertTriangle className="w-3 h-3 text-amber-300" />
                    Cancels on {formatPeriodDate(profile?.currentPeriodEnd)} (Benefits Active)
                  </span>
                ) : profile?.currentPeriodEnd && effectiveTier.isPaidActive ? (
                  <span className="flex items-center gap-1 text-xs text-blue-200 font-medium">
                    <Calendar className="w-3 h-3 text-blue-300" />
                    Renews on {formatPeriodDate(profile?.currentPeriodEnd)}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="relative z-10 flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full md:w-auto">
            {profile?.subscriptionStatus === "active" && effectiveTraderTierCanonical !== "payg" && (
              <>
                {profile?.cancelAtPeriodEnd ? (
                  <button
                    type="button"
                    onClick={() => handleReactivateSubscription('tier')}
                    disabled={isProcessing}
                    className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition shadow-sm cursor-pointer"
                  >
                    {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    Resume Auto-Renewal
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => requestCancelSubscription('tier', effectiveTier.displayName, profile?.currentPeriodEnd)}
                    disabled={isProcessing}
                    className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-rose-500/30 text-rose-200 border border-white/20 font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition cursor-pointer"
                  >
                    {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                    Cancel at Renewal
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleOpenCustomerPortal}
                  disabled={isProcessing}
                  className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white border border-white/20 font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-blue-200" />
                  Stripe Portal
                </button>
              </>
            )}

            <div className="bg-white/5 p-3 px-4 rounded-2xl border border-white/20 text-right">
              <p className="text-[9px] font-black text-blue-200 uppercase tracking-widest mb-0.5">Credits Saved</p>
              <p className="text-lg font-black">{formatPhantomFeesSaved(profile?.phantomFeesSaved).formatted}</p>
            </div>
          </div>
        </motion.div>

        {/* Live Monthly Usage & Active Plan Quotas */}
        <div className="bg-white rounded-2xl border border-black p-5 sm:p-6 mb-10 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 mb-4 border-b border-black">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-50 border border-black flex items-center justify-center shrink-0">
                <BarChart3 className="w-4 h-4 text-blue-700" />
              </div>
              <div>
                <h3 className="text-base font-black text-black leading-tight">
                  Usage Quotas &amp; Plan Entitlements
                </h3>
                <p className="text-xs font-medium text-black">
                  Live {quotaConfig.limitPeriod === "lifetime" ? "lifetime" : "monthly"} allowances for your {effectiveTier.displayName} plan.
                </p>
              </div>
            </div>
            {(() => {
              const launchPolicy = resolveEffectiveMonetizationPolicy(platformConfig);
              if (!launchPolicy.isPaused) return null;
              const countdown = getPromoCountdownInfo(launchPolicy.promoEndDate);
              return (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-100 border border-black text-[10px] font-black uppercase tracking-wider text-black">
                    <Sparkles className="w-3 h-3" />{" "}
                    {launchPolicy.mode === "launch_growth"
                      ? "Launch Offer: 0% Commission & £0 Subs"
                      : "Beta Mode: Fees & Limits Waived"}
                  </span>
                  {countdown && !countdown.isExpired && (
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-black text-[10px] font-black text-black",
                        countdown.isEndingSoon ? "bg-amber-200" : "bg-slate-100"
                      )}
                    >
                      <Clock className="w-3 h-3" />
                      {countdown.isEndingSoon
                        ? `14-Day Notice: Standard rates resume ${countdown.formattedEndDate} (${countdown.daysRemaining}d)`
                        : `Ends ${countdown.formattedEndDate}`}
                    </span>
                  )}
                </div>
              );
            })()}
          </div>
          {(() => {
            const launchPolicy = resolveEffectiveMonetizationPolicy(platformConfig);
            if (!launchPolicy.isPaused) return null;
            return (
              <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-black text-xs font-bold text-black flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span>{launchPolicy.promoBannerText}</span>
                {launchPolicy.fairUseMonthlyQuoteLimit > 0 && (
                  <span className="text-[11px] font-black text-black shrink-0">
                    Fair-use: {launchPolicy.fairUseMonthlyQuoteLimit} quotes/mo · {launchPolicy.fairUseDailyAiCallsPerUser || "∞"} AI assists/day
                  </span>
                )}
              </div>
            );
          })()}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Quotes Sent Quota */}
            <div className="bg-slate-50 rounded-xl border border-black p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-black text-black">
                <span>Quotes Sent ({quotaConfig.limitPeriod === "lifetime" ? "Lifetime" : "This Month"})</span>
                <span className={cn(quotesQuotaDisplay.isAtLimit ? "text-red-700" : "text-blue-700")}>
                  {loadingUsage ? "Syncing..." : quotesQuotaDisplay.text}
                </span>
              </div>
              <div className="h-2 bg-white border border-black rounded-full overflow-hidden">
                <div
                  className={cn(
                    "h-full transition-all",
                    quotesQuotaDisplay.isAtLimit ? "bg-red-600" : "bg-blue-600"
                  )}
                  style={{ width: `${quotesQuotaDisplay.isUnlimited ? 100 : quotesQuotaDisplay.percent}%` }}
                />
              </div>
              <p className="text-[11px] font-medium text-black">
                {quotesQuotaDisplay.isUnlimited
                  ? "Unlimited quotes included on your active tier."
                  : quotesQuotaDisplay.isAtLimit
                  ? "Monthly quote limit reached — upgrade to unlock more quotes."
                  : "Resets automatically on the 1st of each month."}
              </p>
            </div>

            {/* Accepted Quotes Quota */}
            <div className="bg-slate-50 rounded-xl border border-black p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-black text-black">
                <span>Accepted Quotes</span>
                <span className={cn(acceptedQuotaDisplay.isAtLimit ? "text-red-700" : "text-emerald-700")}>
                  {loadingUsage ? "Syncing..." : acceptedQuotaDisplay.text}
                </span>
              </div>
              <div className="h-2 bg-white border border-black rounded-full overflow-hidden">
                <div
                  className={cn(
                    "h-full transition-all",
                    acceptedQuotaDisplay.isAtLimit ? "bg-red-600" : "bg-emerald-600"
                  )}
                  style={{ width: `${acceptedQuotaDisplay.isUnlimited ? 100 : acceptedQuotaDisplay.percent}%` }}
                />
              </div>
              <p className="text-[11px] font-medium text-black">
                {acceptedQuotaDisplay.isUnlimited
                  ? "No cap on accepted bookings this period."
                  : "Tracks homeowner-accepted quotes in the current period."}
              </p>
            </div>

            {/* Commission & Team Entitlements */}
            <div className="bg-slate-50 rounded-xl border border-black p-4 flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between text-xs font-black text-black">
                <span>Active Platform Fee</span>
                {resolveEffectiveMonetizationPolicy(platformConfig).waivePlatformCommissions ? (
                  <span className="flex items-center gap-1.5">
                    <span className="line-through text-black/50">{currentTierModel?.commission ?? 5}%</span>
                    <span className="text-emerald-700 font-black">0% Launch Offer</span>
                  </span>
                ) : (
                  <span className="text-blue-700">{currentTierModel?.commission ?? 5}%</span>
                )}
              </div>
              <div className="text-[11px] font-medium text-black space-y-1">
                <p>
                  Cap:{" "}
                  <strong>
                    {activeCommissionCapGbp > 0
                      ? `£${activeCommissionCapGbp.toFixed(0)} max per job`
                      : "No per-job cap"}
                  </strong>
                </p>
                <p>
                  Portfolio photos:{" "}
                  <strong>
                    {entitlements.portfolioPhotoLimit === "unlimited"
                      ? "Unlimited"
                      : `${entitlements.portfolioPhotoLimit} photos`}
                  </strong>{" "}
                  · Team seats: <strong>{entitlements.teamSeats}</strong>
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Tier Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 max-w-7xl mx-auto">
          {activeTiers.map((tier, idx) => {
            const currentPlan = isCurrentPlan(tier);
            return (
              <motion.div
                key={tier.name}
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: 0.3 + (idx * 0.1) }}
                className={cn(
                  "relative bg-white p-6 rounded-2xl border transition-all duration-300 flex flex-col justify-between",
                  tier.isPopular 
                    ? "border-blue-600 shadow-xl shadow-blue-600/10 ring-2 ring-blue-600/20" 
                    : "border-black shadow-md hover:shadow-lg"
                )}
              >
                {tier.isPopular && (
                  <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-blue-600 text-white text-[9px] font-black uppercase tracking-widest px-3 py-1 rounded-full shadow-md">
                    Most Popular
                  </div>
                )}

                <div className="space-y-5">
                  <div>
                    <h3 className="text-xl font-black text-black leading-tight">{tier.name}</h3>
                    <p className="text-xs text-black mt-1 font-medium min-h-[32px]">{tier.description}</p>
                  </div>

                  {(() => {
                    const launchPolicy = resolveEffectiveMonetizationPolicy(platformConfig);
                    const subWaived = launchPolicy.waiveSubscriptions && tier.price > 0;
                    const commWaived = launchPolicy.waivePlatformCommissions;
                    return (
                      <>
                        <div className="flex items-baseline gap-2">
                          {subWaived ? (
                            <>
                              <span className="text-base font-bold text-black/50 line-through">£{tier.price}</span>
                              <span className="text-3xl font-black text-emerald-700 tracking-tight">£0</span>
                              <span className="text-black font-black text-[10px] uppercase bg-emerald-100 border border-black px-1.5 py-0.5 rounded-md">
                                Launch Offer
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="text-3xl font-black text-black tracking-tight">
                                {tier.price === 0 ? "Free" : `£${tier.price}`}
                              </span>
                              {tier.price > 0 && <span className="text-black font-bold text-xs">/mo</span>}
                            </>
                          )}
                        </div>

                        <div className="bg-slate-50 p-3 rounded-xl border border-black">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-black text-black uppercase tracking-widest">Platform Fee</span>
                            {commWaived ? (
                              <span className="flex items-center gap-1.5 text-sm font-black">
                                <span className="line-through text-black/50 text-xs">{tier.commission}%</span>
                                <span className="text-emerald-700">0%</span>
                              </span>
                            ) : (
                              <span className="text-sm font-black text-blue-700">{tier.commission}%</span>
                            )}
                          </div>
                          <div className="w-full h-1.5 bg-slate-200 rounded-full mt-2 overflow-hidden">
                            <div className="h-full bg-blue-600 rounded-full" style={{ width: `${Math.max(5, 100 - ((commWaived ? 0 : tier.commission) * 5))}%` }} />
                          </div>
                          <p className="text-[10px] font-bold text-black mt-1.5">
                            {commWaived
                              ? `0% during Launch Offer (standard ${tier.commission}% capped at £${activeCommissionCapGbp.toFixed(0)} later)`
                              : activeCommissionCapGbp > 0
                                ? `Capped at £${activeCommissionCapGbp.toFixed(0)} max per job`
                                : "No maximum commission cap"}
                          </p>
                          <p className="text-[10px] font-bold text-black mt-1">
                            Quota:{" "}
                            {tier.maxQuotes === null
                              ? "Unlimited quotes"
                              : `${tier.maxQuotes} quotes / ${tier.limitPeriod === "lifetime" ? "lifetime" : "mo"}`}
                          </p>
                        </div>
                      </>
                    );
                  })()}

                  <div className="space-y-3 pt-3 border-t border-black/15">
                    <p className="text-[9px] font-black text-black uppercase tracking-widest">Included Features</p>
                    <ul className="space-y-2">
                      {tier.features.map(feature => (
                        <li key={feature} className="flex items-start gap-2 text-xs text-black font-medium">
                          <div className="w-4 h-4 rounded-full bg-emerald-50 border border-black flex items-center justify-center flex-shrink-0 mt-0.5">
                            <Check className="w-2.5 h-2.5 text-emerald-700 stroke-[3]" />
                          </div>
                          <span>{feature}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                {(() => {
                  const launchPolicy = resolveEffectiveMonetizationPolicy(platformConfig);
                  const isSubscriptionWaived = launchPolicy.waiveSubscriptions && tier.price > 0;
                  return (
                    <button
                      type="button"
                      onClick={() => handleSelectPlan(tier)}
                      disabled={isProcessing || currentPlan || isSubscriptionWaived}
                      className={cn(
                        "w-full py-3.5 rounded-xl font-black text-xs uppercase tracking-wider transition-all duration-300 flex items-center justify-center gap-2 mt-6 border border-black shadow-md",
                        currentPlan || isSubscriptionWaived
                          ? "bg-slate-100 text-black cursor-not-allowed shadow-none"
                          : tier.isPopular
                            ? "bg-blue-600 text-white hover:bg-blue-700 shadow-blue-200 active:scale-[0.98] cursor-pointer"
                            : "bg-slate-900 text-white hover:bg-slate-800 active:scale-[0.98] cursor-pointer"
                      )}
                    >
                      {isProcessing ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : currentPlan ? (
                        "Current Plan"
                      ) : isSubscriptionWaived ? (
                        "Included Free in Launch"
                      ) : (
                        <>Select {tier.name} <ArrowRight className="w-3.5 h-3.5" /></>
                      )}
                    </button>
                  );
                })()}
              </motion.div>
            );
          })}
        </div>

        {/* Paid Add-on Features & Performance Boosts */}
        <div className="mt-16 max-w-7xl mx-auto space-y-6">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-4 border-b border-black">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <Sparkles className="w-5 h-5 text-amber-500" />
                <h3 className="text-xl font-black text-slate-900 tracking-tight">Paid Add-on Features & Performance Boosts</h3>
              </div>
              <p className="text-xs text-slate-500">Live platform add-ons and monetization controls synchronized with admin control settings.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {resolveEffectiveMonetizationPolicy(platformConfig).mode === "launch_growth" &&
                resolveEffectiveMonetizationPolicy(platformConfig).keepCostRecoveryAddonsPaid && (
                  <span className="text-[11px] font-black uppercase tracking-wider px-3 py-1 rounded-full bg-amber-100 text-black border border-black">
                    Cost-Recovery Add-ons Active
                  </span>
                )}
              <span className="text-[11px] font-black uppercase tracking-wider px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                Admin Synced
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {/* Exclusive Leads Add-on */}
            <div className="bg-white p-6 rounded-2xl border border-black shadow-sm flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center">
                    <Zap className="w-5 h-5 text-amber-600" />
                  </div>
                  <span className={cn(
                    "text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full",
                    profile?.exclusiveCancelAtPeriodEnd 
                      ? "bg-amber-100 text-amber-900 border border-amber-300"
                      : isExclusiveActive 
                      ? "bg-emerald-100 text-emerald-800" 
                      : "bg-slate-100 text-slate-600"
                  )}>
                    {profile?.exclusiveCancelAtPeriodEnd 
                      ? "Canceling" 
                      : isExclusiveActive 
                      ? "Active" 
                      : "Optional Add-On"}
                  </span>
                </div>
                <div>
                  <h4 className="text-base font-black text-slate-900">Priority Exclusive Leads</h4>
                  <div className="flex items-baseline gap-1 mt-1">
                    <span className="text-2xl font-black text-slate-900">£{exclusivePrice.toFixed(2)}</span>
                    <span className="text-xs text-slate-400 font-bold">/mo</span>
                  </div>
                  {isExclusiveActive && (
                    <div className="mt-1">
                      {profile?.exclusiveCancelAtPeriodEnd ? (
                        <p className="text-[11px] text-amber-700 font-bold flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                          Cancels on {formatPeriodDate(profile?.exclusiveCurrentPeriodEnd)} (Benefits active until then)
                        </p>
                      ) : profile?.exclusiveCurrentPeriodEnd ? (
                        <p className="text-[11px] text-slate-500 font-medium flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
                          Renews on {formatPeriodDate(profile?.exclusiveCurrentPeriodEnd)}
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Get {exclusiveEarlyMinutes}-minute advance notifications on newly posted leads before they enter the open public feed. Maximum 3 exclusive leads matched daily.
                </p>
                <div className="text-[11px] font-bold text-slate-700 space-y-1 pt-2">
                  <div className="flex items-center gap-1.5 text-emerald-700">
                    <Check className="w-3.5 h-3.5" /> {exclusiveEarlyMinutes}-Minute Head Start on Quotes
                  </div>
                  <div className="flex items-center gap-1.5 text-emerald-700">
                    <Check className="w-3.5 h-3.5" /> 4x Higher Win Probability
                  </div>
                </div>
              </div>

              <button
                onClick={handleToggleExclusiveLeads}
                disabled={isProcessing}
                className={cn(
                  "w-full mt-6 py-3 rounded-xl font-black text-xs uppercase tracking-wider transition-all duration-200 flex items-center justify-center gap-2",
                  profile?.exclusiveCancelAtPeriodEnd
                    ? "bg-emerald-600 text-white hover:bg-emerald-700"
                    : isExclusiveActive 
                    ? "bg-amber-50 text-amber-900 border border-amber-300 hover:bg-rose-50 hover:text-rose-900 hover:border-rose-300" 
                    : "bg-slate-900 text-white hover:bg-slate-800"
                )}
              >
                {isProcessing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : profile?.exclusiveCancelAtPeriodEnd ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5" />
                    Resume Auto-Renewal
                  </>
                ) : isExclusiveActive ? (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    Cancel at Renewal
                  </>
                ) : (
                  `Subscribe (£${exclusivePrice.toFixed(2)}/mo)`
                )}
              </button>
            </div>

            {/* Verified Video Pro */}
            <div className="bg-white p-6 rounded-2xl border border-black shadow-sm flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-purple-50 border border-purple-200 flex items-center justify-center">
                    <Video className="w-5 h-5 text-purple-600" />
                  </div>
                  <span className={cn(
                    "text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full",
                    profile?.videoProCancelAtPeriodEnd
                      ? "bg-purple-100 text-purple-900 border border-purple-300"
                      : isVideoProActive 
                      ? "bg-emerald-100 text-emerald-800" 
                      : "bg-slate-100 text-slate-600"
                  )}>
                    {profile?.videoProCancelAtPeriodEnd
                      ? "Canceling"
                      : isVideoProActive 
                      ? "Active" 
                      : "Optional Add-On"}
                  </span>
                </div>
                <div>
                  <h4 className="text-base font-black text-slate-900">Verified Video Pro</h4>
                  <div className="flex items-baseline gap-1 mt-1">
                    <span className="text-2xl font-black text-slate-900">£{videoProMonthly.toFixed(2)}</span>
                    <span className="text-xs text-slate-400 font-bold">/mo</span>
                  </div>
                  {isVideoProActive && (
                    <div className="mt-1">
                      {profile?.videoProCancelAtPeriodEnd ? (
                        <p className="text-[11px] text-purple-700 font-bold flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3 text-purple-600 shrink-0" />
                          Cancels on {formatPeriodDate(profile?.videoProCurrentPeriodEnd)} (Benefits active until then)
                        </p>
                      ) : profile?.videoProCurrentPeriodEnd ? (
                        <p className="text-[11px] text-slate-500 font-medium flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
                          Renews on {formatPeriodDate(profile?.videoProCurrentPeriodEnd)}
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>
                <p className="text-xs text-black leading-relaxed">
                  Host an authentic 15-30s video intro showcasing your skills, vehicle, and credentials. Includes our gold verification shield.
                </p>
                <div className="text-[11px] font-bold text-black space-y-1 pt-2">
                  <div className="flex items-center gap-1.5 text-purple-800">
                    <Award className="w-3.5 h-3.5" /> +{VIDEO_PRO_MATCH_SCORE_POINTS} Reputation Match Score Points
                  </div>
                  <div className="flex items-center gap-1.5 text-purple-800">
                    <Check className="w-3.5 h-3.5" /> Priority Quote Box Placement
                  </div>
                </div>
              </div>

              <button
                onClick={handleToggleVideoPro}
                disabled={isProcessing}
                className={cn(
                  "w-full mt-6 py-3 rounded-xl font-black text-xs uppercase tracking-wider transition-all duration-200 flex items-center justify-center gap-2",
                  profile?.videoProCancelAtPeriodEnd
                    ? "bg-emerald-600 text-white hover:bg-emerald-700"
                    : isVideoProActive 
                    ? "bg-purple-50 text-purple-900 border border-purple-300 hover:bg-rose-50 hover:text-rose-900 hover:border-rose-300" 
                    : "bg-purple-600 text-white hover:bg-purple-700"
                )}
              >
                {isProcessing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : profile?.videoProCancelAtPeriodEnd ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5" />
                    Resume Auto-Renewal
                  </>
                ) : isVideoProActive ? (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-purple-600" />
                    Cancel at Renewal
                  </>
                ) : (
                  `Subscribe (£${videoProMonthly.toFixed(2)}/mo)`
                )}
              </button>
            </div>

            {/* Gold Driver Subscription Tier (Driver Accounts Only) */}
            {showGoldDriverCard && (
            <div className="bg-white p-6 rounded-2xl border border-black shadow-sm flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center">
                    <Car className="w-5 h-5 text-amber-600" />
                  </div>
                  <span className={cn(
                    "text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full",
                    profile?.driverCancelAtPeriodEnd
                      ? "bg-amber-100 text-amber-900 border border-amber-300"
                      : isGoldDriverActive 
                      ? "bg-emerald-100 text-emerald-800" 
                      : "bg-slate-100 text-slate-600"
                  )}>
                    {profile?.driverCancelAtPeriodEnd
                      ? "Canceling"
                      : isGoldDriverActive 
                      ? "Active Gold" 
                      : "Driver Tier"}
                  </span>
                </div>
                <div>
                  <h4 className="text-base font-black text-black">Gold Driver Tier</h4>
                  <div className="flex items-baseline gap-1 mt-1">
                    <span className="text-2xl font-black text-black">
                      £{liveDriverPricingConfig.goldMonthlyPriceGbp.toFixed(2)}
                    </span>
                    <span className="text-xs text-slate-600 font-bold">/mo</span>
                  </div>
                  {isGoldDriverActive && (
                    <div className="mt-1">
                      {profile?.driverCancelAtPeriodEnd ? (
                        <p className="text-[11px] text-amber-700 font-bold flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                          Cancels on {formatPeriodDate(profile?.driverCurrentPeriodEnd)} (Gold benefits active until then)
                        </p>
                      ) : (profile?.driverCurrentPeriodEnd) ? (
                        <p className="text-[11px] text-slate-600 font-medium flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-slate-500 shrink-0" />
                          Renews on {formatPeriodDate(profile?.driverCurrentPeriodEnd)}
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>
                <p className="text-xs text-black leading-relaxed">
                  Top tier driver subscription with reduced {driverBookkeepingAccess.goldCommissionPct}% commission rate (vs {driverBookkeepingAccess.standardCommissionPct}% Standard), FREE Driver Bookkeeping &amp; HMRC reports, 4 daily destination filters, and priority ride dispatch (+50 score).
                </p>
                <div className="text-[11px] font-bold text-black space-y-1 pt-2">
                  <div className="flex items-center gap-1.5 text-amber-800">
                    <Check className="w-3.5 h-3.5" /> Low {driverBookkeepingAccess.goldCommissionPct}% Platform Commission
                  </div>
                  <div className="flex items-center gap-1.5 text-emerald-700">
                    <Check className="w-3.5 h-3.5" /> Driver Bookkeeping &amp; HMRC Reports FREE (worth £{liveDriverPricingConfig.driverBookkeepingAnnualPriceGbp.toFixed(2)}/yr)
                  </div>
                  <div className="flex items-center gap-1.5 text-amber-800">
                    <Check className="w-3.5 h-3.5" /> 4 Daily Destination Filters &amp; Priority Dispatch
                  </div>
                </div>
              </div>

              <button
                onClick={handleToggleGoldDriver}
                disabled={isProcessing}
                className={cn(
                  "w-full mt-6 py-3 rounded-xl font-black text-xs uppercase tracking-wider transition-all duration-200 flex items-center justify-center gap-2 border border-black",
                  profile?.driverCancelAtPeriodEnd
                    ? "bg-emerald-600 text-white hover:bg-emerald-700"
                    : isGoldDriverActive 
                    ? "bg-amber-50 text-black hover:bg-rose-50 hover:text-rose-900" 
                    : "bg-amber-400 text-black hover:bg-amber-300"
                )}
              >
                {isProcessing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : profile?.driverCancelAtPeriodEnd ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5" />
                    Resume Auto-Renewal
                  </>
                ) : isGoldDriverActive ? (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                    Cancel at Renewal
                  </>
                ) : (
                  `Subscribe (£${liveDriverPricingConfig.goldMonthlyPriceGbp.toFixed(2)}/mo)`
                )}
              </button>
            </div>
            )}

            {/* AnyRoller Driver Bookkeeping Pro Add-On (Driver Accounts Only) */}
            {showGoldDriverCard && (
            <div className="bg-white p-6 rounded-2xl border border-black shadow-sm flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-black flex items-center justify-center">
                    <BarChart3 className="w-5 h-5 text-emerald-700" />
                  </div>
                  <span className={cn(
                    "text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full",
                    driverBookkeepingAccess.isGoldIncluded
                      ? "bg-emerald-100 text-emerald-800"
                      : driverBookkeepingAccess.addonCancelAtPeriodEnd
                      ? "bg-amber-100 text-amber-900 border border-amber-300"
                      : driverBookkeepingAccess.hasPaidBookkeepingAddon
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-slate-100 text-black"
                  )}>
                    {driverBookkeepingAccess.isGoldIncluded
                      ? "Included Free"
                      : driverBookkeepingAccess.addonCancelAtPeriodEnd
                      ? "Canceling"
                      : driverBookkeepingAccess.hasPaidBookkeepingAddon
                      ? "Active Annual"
                      : "Driver Add-On"}
                  </span>
                </div>
                <div>
                  <h4 className="text-base font-black text-black">Driver Bookkeeping Pro</h4>
                  <div className="flex items-baseline gap-1 mt-1">
                    {driverBookkeepingAccess.isGoldIncluded ? (
                      <>
                        <span className="text-2xl font-black text-emerald-700">£0.00</span>
                        <span className="text-xs text-black font-bold">Included with Gold</span>
                      </>
                    ) : (
                      <>
                        <span className="text-2xl font-black text-black">
                          £{liveDriverPricingConfig.driverBookkeepingAnnualPriceGbp.toFixed(2)}
                        </span>
                        <span className="text-xs text-slate-600 font-bold">/year</span>
                      </>
                    )}
                  </div>
                  {driverBookkeepingAccess.hasPaidBookkeepingAddon && !driverBookkeepingAccess.isGoldIncluded && (
                    <div className="mt-1">
                      {driverBookkeepingAccess.addonCancelAtPeriodEnd ? (
                        <p className="text-[11px] text-amber-700 font-bold flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                          Cancels on {formatPeriodDate(profile?.driverBookkeepingCurrentPeriodEnd)}
                        </p>
                      ) : profile?.driverBookkeepingCurrentPeriodEnd ? (
                        <p className="text-[11px] text-slate-600 font-medium flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-slate-500 shrink-0" />
                          Renews on {formatPeriodDate(profile?.driverBookkeepingCurrentPeriodEnd)}
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>
                <p className="text-xs text-black leading-relaxed">
                  UK HMRC Tax Year (6 Apr – 5 Apr) P&amp;L CSV &amp; PDF downloads, 45p/25p auto-tracked mileage, cloud receipt storage, and Google Sheets export.
                </p>
                <div className="text-[11px] font-bold text-black space-y-1 pt-2">
                  <div className="flex items-center gap-1.5 text-emerald-700">
                    <Check className="w-3.5 h-3.5" /> HMRC Tax-Year P&amp;L CSV &amp; Printable PDF
                  </div>
                  <div className="flex items-center gap-1.5 text-emerald-700">
                    <Check className="w-3.5 h-3.5" /> Auto-Tracked Mileage (45p / 25p HMRC)
                  </div>
                  <div className="flex items-center gap-1.5 text-emerald-700">
                    <Check className="w-3.5 h-3.5" /> Free while subscribed to Gold Driver
                  </div>
                </div>
              </div>

              <button
                onClick={handleToggleDriverBookkeeping}
                disabled={isProcessing || driverBookkeepingAccess.isGoldIncluded}
                className={cn(
                  "w-full mt-6 py-3 rounded-xl font-black text-xs uppercase tracking-wider transition-all duration-200 flex items-center justify-center gap-2 border border-black",
                  driverBookkeepingAccess.isGoldIncluded
                    ? "bg-emerald-50 text-emerald-800 cursor-default"
                    : driverBookkeepingAccess.addonCancelAtPeriodEnd
                    ? "bg-emerald-600 text-white hover:bg-emerald-700"
                    : driverBookkeepingAccess.hasPaidBookkeepingAddon
                    ? "bg-slate-50 text-black hover:bg-rose-50 hover:text-rose-900"
                    : "bg-black text-white hover:bg-slate-800"
                )}
              >
                {isProcessing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : driverBookkeepingAccess.isGoldIncluded ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Included FREE with Gold
                  </>
                ) : driverBookkeepingAccess.addonCancelAtPeriodEnd ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5" />
                    Resume Auto-Renewal
                  </>
                ) : driverBookkeepingAccess.hasPaidBookkeepingAddon ? (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    Cancel at Renewal
                  </>
                ) : (
                  `Subscribe (£${liveDriverPricingConfig.driverBookkeepingAnnualPriceGbp.toFixed(2)}/year)`
                )}
              </button>
            </div>
            )}

            {/* Automated Appointments Add-on */}
            <div className="bg-white p-6 rounded-2xl border border-black shadow-sm flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 border border-black/15 flex items-center justify-center">
                    <Calendar className="w-5 h-5 text-blue-600" />
                  </div>
                  <span className={cn(
                    "text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full",
                    profile?.appointmentsCancelAtPeriodEnd
                      ? "bg-amber-100 text-black border border-amber-300"
                      : isAppointmentsActive
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-slate-100 text-black"
                  )}>
                    {profile?.appointmentsCancelAtPeriodEnd
                      ? "Canceling"
                      : isAppointmentsActive
                      ? "Active"
                      : "Optional Add-On"}
                  </span>
                </div>
                <div>
                  <h4 className="text-base font-black text-black">Automated Appointments</h4>
                  <div className="flex items-baseline gap-1 mt-1">
                    <span className="text-2xl font-black text-black">£{appointmentsPrice.toFixed(2)}</span>
                    <span className="text-xs text-slate-500 font-bold">/mo</span>
                  </div>
                  {isAppointmentsActive && (
                    <div className="mt-1">
                      {profile?.appointmentsCancelAtPeriodEnd ? (
                        <p className="text-[11px] text-amber-800 font-bold flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                          Cancels on {formatPeriodDate(profile?.appointmentsCurrentPeriodEnd)} (Active until then)
                        </p>
                      ) : profile?.appointmentsCurrentPeriodEnd ? (
                        <p className="text-[11px] text-black font-medium flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-slate-500 shrink-0" />
                          Renews on {formatPeriodDate(profile?.appointmentsCurrentPeriodEnd)}
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>
                <p className="text-xs text-black leading-relaxed">
                  Let customers view your live availability and request booked appointment slots directly from your public trader profile.
                </p>
                <div className="text-[11px] font-bold text-black space-y-1 pt-2">
                  <div className="flex items-center gap-1.5 text-emerald-700">
                    <Check className="w-3.5 h-3.5" /> Live Availability Calendar Booking
                  </div>
                  <div className="flex items-center gap-1.5 text-emerald-700">
                    <Check className="w-3.5 h-3.5" /> Automated Slot Confirmations
                  </div>
                </div>
              </div>

              <button
                onClick={handleToggleAppointments}
                disabled={isProcessing}
                className={cn(
                  "w-full mt-6 py-3 rounded-xl font-black text-xs uppercase tracking-wider transition-all duration-200 flex items-center justify-center gap-2",
                  profile?.appointmentsCancelAtPeriodEnd
                    ? "bg-emerald-600 text-white hover:bg-emerald-700"
                    : isAppointmentsActive
                    ? "bg-blue-50 text-black border border-black hover:bg-rose-50 hover:text-rose-900"
                    : "bg-slate-900 text-white hover:bg-slate-800"
                )}
              >
                {isProcessing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : profile?.appointmentsCancelAtPeriodEnd ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5" />
                    Resume Auto-Renewal
                  </>
                ) : isAppointmentsActive ? (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    Cancel at Renewal
                  </>
                ) : (
                  `Subscribe (£${appointmentsPrice.toFixed(2)}/mo)`
                )}
              </button>
            </div>

            {/* Instant Match & Emergency Dispatch SLA */}
            <div className="bg-white p-6 rounded-2xl border border-black shadow-sm flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-200 flex items-center justify-center">
                    <BellRing className="w-5 h-5 text-red-600" />
                  </div>
                  <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full bg-blue-50 text-blue-800">
                    Platform SLA
                  </span>
                </div>
                <div>
                  <h4 className="text-base font-black text-slate-900">Emergency & Instant SLA</h4>
                  <div className="flex items-baseline gap-1 mt-1">
                    <span className="text-2xl font-black text-slate-900">{platformConfig?.paidAddons?.instantMatch?.slaMinutes ?? 15}m</span>
                    <span className="text-xs text-slate-400 font-bold">Guaranteed Response</span>
                  </div>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Emergency jobs trigger direct SMS alerts to top-ranked nearby tradespeople with a £{platformConfig?.paidAddons?.emergencyBoost?.price ?? 5.00} urgency stipend paid by homeowners.
                </p>
                <div className="text-[11px] font-bold text-slate-700 space-y-1 pt-2">
                  <div className="flex items-center gap-1.5 text-slate-800">
                    <Clock className="w-3.5 h-3.5 text-blue-600" /> {platformConfig?.paidAddons?.instantMatch?.slaMinutes ?? 15}-Min Match Threshold
                  </div>
                  <div className="flex items-center gap-1.5 text-slate-800">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" /> £{platformConfig?.paidAddons?.milestoneEscrow?.homeownerMediationStake ?? 25.00} Protected Stake
                  </div>
                </div>
              </div>

              <div className="mt-6 p-3 bg-slate-50 rounded-xl border border-black/10 text-center">
                <p className="text-[11px] font-semibold text-slate-600">Auto-enabled for all verified responders</p>
              </div>
            </div>
          </div>

          {/* Site Visit to Invoice Pro Add-On (Strictly AnyTrader Tradespeople & Businesses Only) */}
          {!isHomeownerOrPropertyBilling && !isDriverAccount && (
            <div id="site-visit-pro" className="mt-8 space-y-6 scroll-mt-24">
              <SiteVisitBillingCard
                user={user}
                profile={profile}
                platformConfig={platformConfig}
                isProcessing={isProcessing}
                setIsProcessing={setIsProcessing}
                redirectSafely={redirectSafely}
                requestCancelSubscription={requestCancelSubscription}
                handleReactivateSubscription={handleReactivateSubscription}
                formatPeriodDate={formatPeriodDate}
              />

              {bookkeepingAccess.eligible && bookkeepingAccess.phaseLive && (
                <div className="bg-white p-6 rounded-2xl border border-black shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-5">
                  <div className="space-y-2 max-w-2xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-lg font-black text-black">
                        AnyTrader Bookkeeping &amp; Accountant Pack
                      </h4>
                      <span className="px-2.5 py-0.5 rounded-md border border-black bg-amber-50 text-black text-[10px] font-black uppercase">
                        {bookkeepingAccess.isTopTierUnlimited
                          ? `Included Free (${bookkeepingAccess.includedVia === "site_visit_team" ? "Site Visit Team" : bookkeepingAccess.tierLabel})`
                          : bookkeepingAccess.hasPaidAddonSubscription
                          ? bookkeepingAccess.addonCancelAtPeriodEnd
                            ? "Cancels at Period End"
                            : `Active (£${bookkeepingAccess.monthlyAddonPriceGbp.toFixed(2)}/mo)`
                          : bookkeepingAccess.isTrial
                          ? `1-Month Trial (${bookkeepingAccess.trialDaysRemaining}d left)`
                          : `£${bookkeepingAccess.monthlyAddonPriceGbp.toFixed(2)}/mo Standalone`}
                      </span>
                    </div>
                    <p className="text-xs font-medium text-black leading-relaxed">
                      Auto-records paid AnyTrader jobs, Site Visits, commissions, subscriptions &amp; add-ons, tracks off-platform income with notes, AI receipt scanning, HMRC mileage, and Monthly / Quarterly (MTD) / UK Tax Year PDF &amp; CSV Accountant Packs.
                    </p>
                    <p className="text-[11px] font-bold text-black">
                      Free forever on <strong>Platinum Enterprise</strong> and <strong>Site Visit Team ({siteVisitTeamPriceLabel})</strong> •{" "}
                      <strong>£{bookkeepingAccess.monthlyAddonPriceGbp.toFixed(2)}/mo</strong> on Free Explorer, Silver, Gold, Site Visit Solo &amp; Site Visit Pro (1-month free trial on lower paid tiers).
                    </p>
                    {bookkeepingAccess.hasPaidAddonSubscription && bookkeepingAccess.addonCurrentPeriodEnd && (
                      <p className="text-[11px] font-bold text-black">
                        {bookkeepingAccess.addonCancelAtPeriodEnd
                          ? `Cancels on ${formatPeriodDate(bookkeepingAccess.addonCurrentPeriodEnd)} (Active until then)`
                          : `Renews on ${formatPeriodDate(bookkeepingAccess.addonCurrentPeriodEnd)}`}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => navigate("/bookkeeping")}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl border border-black bg-slate-50 hover:bg-slate-100 text-black font-black text-xs transition cursor-pointer"
                    >
                      Open Bookkeeping
                    </button>
                    {!bookkeepingAccess.isTopTierUnlimited && (
                      <button
                        type="button"
                        onClick={handleToggleBookkeepingAddon}
                        disabled={isProcessing}
                        className="min-h-[44px] px-5 py-2.5 rounded-xl border border-black bg-slate-900 hover:bg-slate-800 text-white font-black text-xs transition cursor-pointer disabled:opacity-50"
                      >
                        {bookkeepingAccess.hasPaidAddonSubscription
                          ? bookkeepingAccess.addonCancelAtPeriodEnd
                            ? "Resume Auto-Renewal"
                            : "Cancel Add-On"
                          : `Subscribe (£${bookkeepingAccess.monthlyAddonPriceGbp.toFixed(2)}/mo)`}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Dual-Role Payment Methods: Receiving Payouts (Stripe Connect) + Saved Cards (Spending) */}
        <div className="mt-16 max-w-7xl mx-auto space-y-6">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-4 border-b border-black">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <Wallet className="w-5 h-5 text-blue-700" />
                <h3 className="text-xl font-black text-black tracking-tight">Payment Methods & Payouts</h3>
              </div>
              <p className="text-xs text-black font-medium">
                Manage both how you receive job payouts (Stripe Connect) and how you pay for subscriptions, hired trades, or rides (Saved Cards).
              </p>
            </div>
          </div>

          <div className={cn("grid grid-cols-1 gap-6", isPayoutEligible ? "lg:grid-cols-2" : "lg:grid-cols-1")}>
            {isPayoutEligible && (
              <div className="bg-white rounded-2xl border border-black p-5 sm:p-6 shadow-sm flex flex-col justify-between space-y-5">
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-black flex items-center justify-center shrink-0">
                        <PoundSterling className="w-5 h-5 text-emerald-700" />
                      </div>
                      <div>
                        <h4 className="text-base font-black text-black leading-tight">Receiving Payouts (Stripe Connect)</h4>
                        <p className="text-xs font-medium text-black mt-0.5">
                          Single payout account for completed AnyTrader milestones and AnyRoller earnings.
                        </p>
                      </div>
                    </div>
                    {stripeConnectStatus.loading ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase px-2.5 py-1 rounded-lg bg-slate-100 border border-black text-black shrink-0">
                        <Loader2 className="w-3 h-3 animate-spin" /> Checking
                      </span>
                    ) : stripeConnectStatus.payoutsEnabled ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase px-2.5 py-1 rounded-lg bg-emerald-100 border border-black text-emerald-900 shrink-0">
                        <Check className="w-3 h-3" /> Active
                      </span>
                    ) : stripeConnectStatus.connected ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase px-2.5 py-1 rounded-lg bg-amber-100 border border-black text-black shrink-0">
                        Verification Needed
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase px-2.5 py-1 rounded-lg bg-slate-100 border border-black text-black shrink-0">
                        Not Connected
                      </span>
                    )}
                  </div>

                  {stripeConnectStatus.error && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-black text-xs font-medium text-black">
                      {stripeConnectStatus.error}
                    </div>
                  )}

                  {stripeConnectStatus.payoutsEnabled ? (
                    <div className="p-4 rounded-xl bg-emerald-50 border border-black space-y-1.5">
                      <p className="text-xs font-black text-black">Your bank account is verified and ready for payouts.</p>
                      <p className="text-xs text-black font-medium leading-relaxed">
                        Open your Stripe Express Dashboard to review bank details, transfer history, and tax documents.
                      </p>
                    </div>
                  ) : stripeConnectStatus.connected ? (
                    <div className="p-4 rounded-xl bg-amber-50 border border-black space-y-1.5">
                      <p className="text-xs font-black text-black">
                        {stripeConnectStatus.detailsSubmitted
                          ? "Stripe is reviewing your verification details."
                          : "Finish Stripe verification to enable bank payouts."}
                      </p>
                      <p className="text-xs text-black font-medium leading-relaxed">
                        Continue onboarding with Stripe to submit any remaining ID or bank account checks.
                      </p>
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-slate-50 border border-black space-y-1.5">
                      <p className="text-xs font-black text-black">Connect your bank account via Stripe Express</p>
                      <p className="text-xs text-black font-medium leading-relaxed">
                        Required to receive direct payouts from escrow-protected jobs and completed work without holding funds on-platform.
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-2">
                  {stripeConnectStatus.payoutsEnabled ? (
                    <button
                      type="button"
                      onClick={handleOpenStripeDashboard}
                      disabled={isOpeningStripeDashboard}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black border border-black transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {isOpeningStripeDashboard ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ExternalLink className="w-3.5 h-3.5" />
                      )}
                      <span>Open Stripe Express Dashboard</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleStartStripeConnect}
                      disabled={isLaunchingConnect}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black border border-black transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {isLaunchingConnect ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <PoundSterling className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {stripeConnectStatus.connected ? "Continue Stripe Verification" : "Set Up Payouts with Stripe"}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => fetchStripeConnectStatus()}
                    disabled={stripeConnectStatus.loading}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white hover:bg-slate-50 text-black text-xs font-bold border border-black transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={cn("w-3.5 h-3.5", stripeConnectStatus.loading && "animate-spin")} />
                    <span>Refresh Status</span>
                  </button>
                </div>
              </div>
            )}

            <SavedPaymentCardsPanel
              savedCards={savedCards}
              isAddingCard={isAddingCard}
              busyCardId={busyCardId}
              busyAction={busyCardAction}
              onAddCard={handleAddPaymentMethod}
              onSetDefault={handleSetDefaultPaymentMethod}
              onDeleteCard={handleDeletePaymentMethod}
              title="Saved Payment Cards (Spending)"
              subtitle="Used for platform subscriptions, add-ons, hiring other tradespeople, or AnyRoller rides."
              emptyDescription="Link a card inside Stripe's PCI-DSS Level 1 Vault to pay for subscriptions, hire other tradespeople, or pay for AnyRoller journeys."
            />
          </div>
        </div>

        {/* Footer info */}
        <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.6 }}
            className="mt-16 text-center"
        >
            <div className="inline-flex items-center gap-2 text-black text-xs bg-white px-6 py-3 rounded-2xl border border-black shadow-sm">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                Payments secured by <span className="font-black text-black">Stripe</span>. Cancel anytime.
            </div>
            <p className="text-[11px] text-black mt-6 max-w-md mx-auto italic">
              * Success fees are automatically deducted from job payouts or calculated at job completion. 
              Founding rewards are valid as long as the subscription remains active.
            </p>
        </motion.div>
      </div>
      {renderCancelConfirmModal()}
    </div>
  );
}
