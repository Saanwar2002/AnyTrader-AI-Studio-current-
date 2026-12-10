import React, { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { collection, query, where, onSnapshot, doc } from "firebase/firestore";
import { db, auth } from "../firebase";
import { useAuth } from "./AuthProvider";
import { useCategories } from "../lib/CategoryProvider";
import { resolveCpcRateForTier } from "../lib/adPricing";
import { toast } from "sonner";
import {
  Zap,
  Plus,
  ArrowLeft,
  Loader2,
  CreditCard,
  LayoutGrid,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Target,
  Flame,
  HelpCircle,
  Trash2,
  Search,
  Wallet,
  Eye,
} from "lucide-react";

export default function TraderAdStudio() {
  const { user, profile } = useAuth();
  const { categories } = useCategories();

  // Extract trader's registered trade categories to prevent cross-trade category mismatch/hijacking
  const traderRegisteredCategories = useMemo(() => {
    const raw: string[] = [];
    const scalars = [
      (profile as any)?.primaryTrade,
      (profile as any)?.trade,
      (profile as any)?.category,
      (profile as any)?.businessCategory,
    ];
    for (const s of scalars) {
      if (typeof s === "string" && s.trim()) raw.push(s.trim());
    }
    const arrays = [
      profile?.trades,
      (profile as any)?.categories,
      (profile as any)?.subcategories,
    ];
    for (const arr of arrays) {
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (typeof item === "string" && item.trim()) raw.push(item.trim());
        }
      }
    }
    const unique = Array.from(new Set(raw)).sort((a, b) => a.localeCompare(b));
    if (unique.length > 0) return unique;
    // Fallback only if trader has not completed trade onboarding yet
    return Array.from(new Set((categories || []).map((c) => c.name).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b)
    );
  }, [profile, categories]);

  const [adverts, setAdverts] = useState<any[]>([]);
  const [liveWalletBalance, setLiveWalletBalance] = useState<number>(profile?.adWalletBalance || 0);
  const [isLoading, setIsLoading] = useState(true);
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [showWalletTopupModal, setShowWalletTopupModal] = useState(false);
  const [walletTopupAmount, setWalletTopupAmount] = useState("50");
  const [isWalletSubmitting, setIsWalletSubmitting] = useState(false);
  const [selectedBudget, setSelectedBudget] = useState<number>(50);
  const [fundFromWallet, setFundFromWallet] = useState<boolean>(true);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [openModalInfo, setOpenModalInfo] = useState<string | null>("autotopup");
  const [isBannerAdsEnabled, setIsBannerAdsEnabled] = useState<boolean>(true);

  // Subscribe to global Admin banner advertising kill-switch
  useEffect(() => {
    const unsubConfig = onSnapshot(
      doc(db, "platform_config", "advertising"),
      (snap) => {
        if (snap.exists()) {
          setIsBannerAdsEnabled(snap.data()?.isBannerAdsEnabled !== false);
        } else {
          setIsBannerAdsEnabled(true);
        }
      },
      () => {
        setIsBannerAdsEnabled(true);
      }
    );
    return () => unsubConfig();
  }, []);

  // Authoritative CPC rate for display (server recalculates authoritatively on creation & click)
  const tierCost = resolveCpcRateForTier(profile?.subscriptionType);
  const hasSavedOffSessionCard = Boolean(profile?.stripeCustomerId && profile?.defaultPaymentMethodId);
  const canFundSelectedBudget = liveWalletBalance >= selectedBudget;

  // Live Ad Wallet subscription
  useEffect(() => {
    if (!user) return;
    const unsubUser = onSnapshot(doc(db, "users", user.uid), (snap) => {
      if (snap.exists()) {
        const data = snap.data() as any;
        setLiveWalletBalance(Number(data.adWalletBalance ?? 0));
      }
    });
    return unsubUser;
  }, [user]);

  useEffect(() => {
    if (!user) {
      setIsLoading(false);
      return;
    }
    const q = query(collection(db, "advertisements"), where("advertiserUid", "==", user.uid));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const items = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a: any, b: any) => {
            const da = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
            const dbTime = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
            return dbTime - da;
          });
        setAdverts(items);
        setIsLoading(false);
      },
      () => {
        setIsLoading(false);
      }
    );
    return unsub;
  }, [user]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("topup") === "success") {
      toast.success("Ad Wallet top-up completed! Your funds are ready to allocate to campaigns.");
    }
  }, []);

  if (isLoading) {
    return (
      <div className="min-h-[50vh] flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-lg mx-auto my-12 bg-white border border-black rounded-2xl p-8 text-center space-y-3">
        <AlertCircle className="w-8 h-8 text-black mx-auto" />
        <h2 className="text-lg font-black text-black">Sign In Required</h2>
        <p className="text-sm text-black/70">
          Please sign in with a tradesperson or business account to manage Search Feed promotion campaigns.
        </p>
      </div>
    );
  }

  const handleStripeWalletTopup = async (amountToAdd?: number) => {
    if (!user) return;
    const val = Number(amountToAdd ?? walletTopupAmount);
    if (!Number.isFinite(val) || val < 10) {
      toast.error("Minimum Ad Wallet top-up is £10.00.");
      return;
    }
    setIsWalletSubmitting(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      const response = await fetch("/api/create-checkout-session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: "price_ad_wallet_topup",
          tierName: `Ad Wallet Topup (£${val.toFixed(2)})`,
          mode: "payment",
          successUrl: `${window.location.origin}/ad-studio?topup=success`,
          cancelUrl: `${window.location.origin}/ad-studio`,
          metadata: {
            type: "ad_wallet_topup",
            topupAmount: val,
            userId: user.uid,
          },
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) {
        window.location.href = data.url;
      } else {
        toast.error(data.error || "Unable to start Stripe Checkout. Your wallet was not charged.");
      }
    } catch (err) {
      console.error(err);
      toast.error("Wallet top-up failed. Please try again.");
    } finally {
      setIsWalletSubmitting(false);
    }
  };

  const handleRequestAd = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!user) return;
    const formData = new FormData(e.currentTarget);
    const totalBudget = Number(formData.get("totalBudget") || selectedBudget || 50);
    const placement = String(formData.get("placement") || "search_feed");
    const selectedCat = String(formData.get("targetCategory") || "all");
    const promotionRadius = String(formData.get("promotionRadius") || "20");
    const wantsAutoTopUp = formData.get("autoTopUpEnabled") === "on";
    const shouldFundNow = fundFromWallet && liveWalletBalance >= totalBudget;

    if (!isBannerAdsEnabled && (placement === "banner_ad" || placement === "both")) {
      toast.error("Banner placements are currently paused by Admin. Please select Search Feed placement.");
      return;
    }

    if (wantsAutoTopUp && !hasSavedOffSessionCard) {
      toast.error("Smart Auto Top-Up requires a saved off-session payment method in Billing settings.");
      return;
    }

    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/ads/create-cpc", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: String(formData.get("title") || ""),
          description: String(formData.get("description") || ""),
          placement,
          promotionRadius,
          targetRole: String(formData.get("targetRole") || "homeowner"),
          targetCategories: selectedCat === "all" ? [] : [selectedCat],
          totalBudget,
          fundFromWallet: shouldFundNow,
          autoTopUpEnabled: wantsAutoTopUp && hasSavedOffSessionCard,
          autoTopUpThreshold: 10,
          autoTopUpAmount: 50,
          autoTopUpMaxMonthlyCapGbp: 250,
          lowBalanceAlertsEnabled: formData.get("lowBalanceAlertsEnabled") === "on",
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || "Failed to submit campaign request.");
      }
      setShowRequestModal(false);
      toast.success(
        shouldFundNow
          ? `Campaign funded (£${totalBudget.toFixed(2)}) and submitted — it will go live automatically upon approval!`
          : "Campaign submitted for review. Top up its prepaid balance from your Ad Wallet to activate once approved."
      );
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || "Error requesting ad campaign.");
    }
  };

  const handleTopup = async (adId: string, amount: number, resumeAfterTopup: boolean) => {
    if (!user) return;
    if (liveWalletBalance < amount) {
      toast.error(`Insufficient Ad Wallet balance (£${liveWalletBalance.toFixed(2)}). Add funds to your wallet first.`);
      setWalletTopupAmount(String(Math.max(25, Math.ceil(amount - liveWalletBalance))));
      setShowWalletTopupModal(true);
      return;
    }
    try {
      const token = await user.getIdToken();
      const response = await fetch(`/api/ads/${encodeURIComponent(adId)}/topup`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ amount, resumeAfterTopup }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Failed to top up ad balance");
      }
      toast.success(
        data.isActive
          ? `Added £${amount} and activated your promoted profile!`
          : `Added £${amount} to campaign balance.`
      );
    } catch (err: any) {
      console.error(err);
      toast.error(err.message || "Failed to top up ad balance");
    }
  };

  const executeDeleteCampaign = async () => {
    if (!pendingDeleteId || !user) return;
    setIsDeleting(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/ads/${encodeURIComponent(pendingDeleteId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to delete campaign");
      toast.success("Campaign deleted and removed from search results.");
      setPendingDeleteId(null);
    } catch (err: any) {
      toast.error(err?.message || "Failed to delete campaign.");
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 py-8 space-y-6">
      {/* Header + Studio Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Link
            to="/profile"
            className="w-10 h-10 rounded-xl bg-white border border-black flex items-center justify-center text-black hover:bg-slate-100 transition-colors shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div>
            <h1 className="text-2xl font-black text-black flex items-center gap-2">
              <Search className="w-6 h-6 text-blue-600" />
              Search Feed Profile Promotion Studio
            </h1>
            <p className="text-sm text-black/70">
              Appear in the Top 3 Promoted slots when local homeowners search Find a Trader (Pay-Per-Click)
            </p>
          </div>
        </div>
        <Link
          to="/trader/banner-ads"
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-black text-black text-xs font-black hover:bg-slate-100 transition shrink-0"
        >
          <Sparkles className="w-4 h-4 text-amber-500" />
          {isBannerAdsEnabled ? "£2/day Banner Studio →" : "Banner Studio (Paused)"}
        </Link>
      </div>

      {!isBannerAdsEnabled && (
        <div className="bg-amber-50 border border-black rounded-2xl p-4 flex items-start gap-2.5">
          <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="text-xs font-black text-black">
              Dashboard Banner Placements Currently Paused by Admin
            </p>
            <p className="text-xs text-black/80 mt-0.5">
              Top-3 Search Feed CPC campaigns remain active as normal, while carousel banner placements are temporarily disabled.
            </p>
          </div>
        </div>
      )}

      {/* Live Ad Wallet Bar */}
      <div className="bg-white border border-black rounded-2xl p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-blue-50 border border-black flex items-center justify-center text-blue-700 shrink-0">
            <Wallet className="w-6 h-6" />
          </div>
          <div>
            <p className="text-[11px] font-black uppercase tracking-wider text-black/60">
              Shared AnyTrader Ad Wallet Balance
            </p>
            <div className="flex items-baseline gap-2.5">
              <span className="text-3xl font-black text-black">£{liveWalletBalance.toFixed(2)}</span>
              <span className="text-xs font-bold text-black/60">
                Your CPC rate: £{tierCost.toFixed(2)} / click ({profile?.subscriptionType || "Free"} tier)
              </span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setShowWalletTopupModal(true)}
            className="flex-1 sm:flex-none bg-emerald-600 hover:bg-emerald-700 text-white border border-black px-4 py-2.5 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 transition cursor-pointer"
          >
            <CreditCard className="w-4 h-4" /> Add Funds via Stripe
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedBudget(50);
              setFundFromWallet(liveWalletBalance >= 50);
              setShowRequestModal(true);
            }}
            className="flex-1 sm:flex-none bg-blue-600 hover:bg-blue-700 text-white border border-black px-4 py-2.5 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 transition cursor-pointer"
          >
            <Plus className="w-4 h-4" /> New CPC Campaign
          </button>
        </div>
      </div>

      {/* Interactive Collapsible Feature Benefits & Fairness Guide */}
      <div className="bg-slate-900 text-white rounded-2xl p-6 border border-white/20 shadow-xl space-y-4">
        <div
          className="flex items-center justify-between cursor-pointer select-none"
          onClick={() => setShowGuide(!showGuide)}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600/30 border border-white/20 flex items-center justify-center text-blue-300 shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-base text-white flex flex-wrap items-center gap-2">
                How Top-3 Search Placement & Fair Rotation Work
                <span className="text-[10px] bg-blue-500/20 text-blue-300 border border-white/20 px-2.5 py-0.5 rounded-full uppercase tracking-wider font-bold">
                  100% Fair Pacing
                </span>
              </h3>
              <p className="text-xs text-slate-300">
                15-minute fair rotation, 1 slot per trader, strict local radius matching, and 15-minute click-fraud protection.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="flex items-center gap-1.5 text-xs font-bold bg-white/10 hover:bg-white/20 text-white px-3 py-1.5 rounded-xl border border-white/20 transition shrink-0"
          >
            {showGuide ? "Hide Guide" : "How It Works"}
            {showGuide ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>

        {showGuide && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-white/10">
            <div className="bg-white/5 border border-white/20 rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-2 text-amber-400 font-bold text-xs">
                <Zap className="w-4 h-4 shrink-0" />
                <span>Fair 15-Minute Rotation</span>
              </div>
              <p className="text-xs text-slate-200 font-semibold">No Monopoly — Equal Opportunity</p>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                Eligible paying traders rotate fairly across the Top 3 search slots every 15 minutes, capped at 1 slot per trader, with a gentle boost for closer proximity and newer under-served campaigns.
              </p>
            </div>

            <div className="bg-white/5 border border-white/20 rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-2 text-blue-400 font-bold text-xs">
                <Target className="w-4 h-4 shrink-0" />
                <span>Verified Local & Trade Matching</span>
              </div>
              <p className="text-xs text-slate-200 font-semibold">Zero Wasted Out-of-Area Clicks</p>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                Your promoted profile only appears for trades registered on your profile and within your chosen mile radius — plus homeowners filtering by postcode always see genuinely local pros.
              </p>
            </div>

            <div className="bg-white/5 border border-white/20 rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs">
                <Flame className="w-4 h-4 shrink-0" />
                <span>Click-Fraud & Budget Safeguards</span>
              </div>
              <p className="text-xs text-slate-200 font-semibold">Pay Only for Real Interested Views</p>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                Self-clicks are ignored, repeat clicks from the same user or device within 15 minutes are never double-billed, and rejected upfront-funded campaigns automatically refund to your Ad Wallet.
              </p>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="col-span-1 md:col-span-2 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-black text-black">Your Promoted Profile Campaigns</h2>
          </div>

          {adverts.length === 0 ? (
            <div className="bg-white border border-black rounded-2xl p-10 text-center space-y-3">
              <Search className="w-10 h-10 text-black/30 mx-auto" />
              <h3 className="text-lg font-black text-black">No campaigns yet</h3>
              <p className="text-sm text-black/70 max-w-md mx-auto">
                Promote your profile in the Top 3 Find a Trader search results and pay only when interested local homeowners click.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSelectedBudget(50);
                  setFundFromWallet(liveWalletBalance >= 50);
                  setShowRequestModal(true);
                }}
                className="inline-flex items-center gap-2 bg-blue-600 text-white border border-black px-5 py-2.5 rounded-xl text-sm font-black hover:bg-blue-700 transition cursor-pointer"
              >
                <Plus className="w-4 h-4" /> Create Your First Campaign
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {adverts.map((ad) => {
                const isPrepaid = ad.billingCycle === "prepaid";
                const cpcRate = Number(ad.costPerDisplay || tierCost);
                const balance = Number(ad.prepaidBalance || 0);
                const budget = Number(ad.totalBudget || 0);
                const balancePct = budget > 0 ? Math.max(0, Math.min(100, (balance / budget) * 100)) : 0;
                const impressions = Number(ad.impressions || 0);
                const totalClicks = Number(ad.clicks || (ad.searchFeedClicks || 0) + (ad.bannerClicks || 0));
                const ctrPct = impressions > 0 ? ((totalClicks / impressions) * 100).toFixed(1) : "0.0";
                const needsFunding =
                  isPrepaid &&
                  ad.approvalStatus === "approved" &&
                  !ad.isActive &&
                  (balance < cpcRate || ad.pauseReason === "awaiting_payment" || ad.pauseReason === "insufficient_balance");

                return (
                  <div key={ad.id} className="bg-white border border-black rounded-2xl p-5 shadow-sm">
                    <div className="flex justify-between items-start gap-3 mb-4">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                          <span className="bg-blue-50 text-black border border-black text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider">
                            {ad.placement === "search_feed"
                              ? "🔍 Search Feed"
                              : ad.placement === "banner_ad"
                              ? "🖼️ Banner Ad"
                              : "⚡ Dual Boost"}
                          </span>
                          {ad.targetCategories?.length > 0 ? (
                            <span className="bg-slate-100 text-black border border-black text-[10px] font-bold px-2 py-0.5 rounded-md">
                              {ad.targetCategories[0]}
                            </span>
                          ) : (
                            <span className="bg-slate-100 text-black border border-black text-[10px] font-bold px-2 py-0.5 rounded-md">
                              All My Trades
                            </span>
                          )}
                          <span className="bg-emerald-50 text-black border border-black text-[10px] font-bold px-2 py-0.5 rounded-md">
                            {ad.promotionRadius === "nationwide"
                              ? "🌍 Nationwide"
                              : `📍 ${ad.promotionRadius || 20} Miles`}
                          </span>
                        </div>
                        <h3 className="font-black text-base text-black leading-tight">{ad.title}</h3>
                        <p className="text-xs text-black/70 mt-0.5">{ad.description}</p>
                      </div>

                      <div className="shrink-0">
                        {ad.approvalStatus === "pending" || ad.approvalStatus === "pending_review" ? (
                          <span className="bg-amber-100 text-black border border-black text-xs font-bold px-2.5 py-1 rounded-lg flex items-center gap-1">
                            <Loader2 className="w-3 h-3 animate-spin" /> Pending Review
                          </span>
                        ) : ad.approvalStatus === "rejected" ? (
                          <span className="bg-red-100 text-black border border-black text-xs font-bold px-2.5 py-1 rounded-lg">
                            Rejected
                          </span>
                        ) : ad.isActive ? (
                          <span className="bg-emerald-100 text-black border border-black text-xs font-bold px-2.5 py-1 rounded-lg flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" /> Live
                          </span>
                        ) : needsFunding ? (
                          <span className="bg-amber-200 text-black border border-black text-xs font-black px-2.5 py-1 rounded-lg">
                            Awaiting Funding
                          </span>
                        ) : (
                          <span className="bg-slate-100 text-black border border-black text-xs font-bold px-2.5 py-1 rounded-lg">
                            Paused
                          </span>
                        )}
                      </div>
                    </div>

                    {needsFunding && (
                      <div className="mb-4 p-3 rounded-xl bg-amber-50 border border-black text-xs text-black flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <span className="font-bold">
                          Approved and ready! Fund this campaign from your Ad Wallet to appear in the Top 3 search results immediately.
                        </span>
                        <button
                          type="button"
                          onClick={() => handleTopup(ad.id, Math.min(50, Math.max(10, budget || 50)), true)}
                          className="bg-amber-400 hover:bg-amber-300 text-black border border-black px-3 py-1.5 rounded-lg text-xs font-black shrink-0 cursor-pointer"
                        >
                          Fund &amp; Go Live
                        </button>
                      </div>
                    )}

                    {/* 5-Column Performance Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 mb-4">
                      <div className="bg-slate-50 rounded-xl p-2.5 border border-black">
                        <p className="text-[10px] uppercase font-bold text-black/60 tracking-wider leading-none mb-1 flex items-center gap-1">
                          <Eye className="w-3 h-3" /> Views
                        </p>
                        <p className="text-base font-black text-black">{impressions}</p>
                      </div>
                      <div className="bg-slate-50 rounded-xl p-2.5 border border-black">
                        <p className="text-[10px] uppercase font-bold text-black/60 tracking-wider leading-none mb-1">
                          Search Clicks
                        </p>
                        <p className="text-base font-black text-black">{ad.searchFeedClicks || 0}</p>
                      </div>
                      <div className="bg-slate-50 rounded-xl p-2.5 border border-black">
                        <p className="text-[10px] uppercase font-bold text-black/60 tracking-wider leading-none mb-1">
                          Banner Clicks
                        </p>
                        <p className="text-base font-black text-black">{ad.bannerClicks || 0}</p>
                      </div>
                      <div className="bg-slate-50 rounded-xl p-2.5 border border-black">
                        <p className="text-[10px] uppercase font-bold text-black/60 tracking-wider leading-none mb-1">
                          CTR %
                        </p>
                        <p className="text-base font-black text-black">{ctrPct}%</p>
                      </div>
                      <div className="bg-slate-50 rounded-xl p-2.5 border border-black col-span-2 sm:col-span-1">
                        <div className="flex justify-between items-end mb-1">
                          <p className="text-[10px] uppercase font-bold text-black/60 tracking-wider leading-none">
                            {isPrepaid ? "Balance" : "Paid"}
                          </p>
                          <p className="text-sm font-black text-blue-700 leading-none">
                            £{(isPrepaid ? balance : Number(ad.paidAmountGbp ?? ad.totalCost ?? 0)).toFixed(2)}
                          </p>
                        </div>
                        {isPrepaid && (
                          <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden w-full mt-2">
                            <div
                              className={`h-full rounded-full ${balancePct > 20 ? "bg-blue-600" : "bg-red-500"}`}
                              style={{ width: `${balancePct}%` }}
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Low Balance & Auto Top-Up Status Bar (Prepaid CPC only) */}
                    {isPrepaid && (
                      <div
                        className={`p-3 rounded-xl border border-black mb-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs font-medium ${
                          balance <= 10 ? "bg-amber-50 text-black" : "bg-slate-50 text-black"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          {balance <= 10 ? (
                            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                          ) : (
                            <Zap className="w-4 h-4 text-blue-600 shrink-0" />
                          )}
                          <div>
                            {balance <= 10 && (
                              <span className="font-black">Low Balance (£{balance.toFixed(2)} left). </span>
                            )}
                            <span>
                              {ad.autoTopUpEnabled
                                ? `Auto Top-Up Active: Reloads £${ad.autoTopUpAmount || 50} below £${ad.autoTopUpThreshold || 10} (cap £${ad.autoTopUpMaxMonthlyCapGbp || 250}/mo).`
                                : hasSavedOffSessionCard
                                ? "Auto Top-Up Off: Campaign pauses automatically when remaining funds drop below 1 click."
                                : "Save a card in Billing to enable Smart Auto Top-Up."}
                            </span>
                          </div>
                        </div>
                        <label
                          className={`flex items-center gap-1.5 text-[11px] font-black text-black shrink-0 ${
                            !hasSavedOffSessionCard && !ad.autoTopUpEnabled
                              ? "opacity-60 cursor-not-allowed"
                              : "cursor-pointer"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={ad.autoTopUpEnabled || false}
                            disabled={!hasSavedOffSessionCard && !ad.autoTopUpEnabled}
                            onChange={async (e) => {
                              if (!user) return;
                              try {
                                const token = await user.getIdToken();
                                const res = await fetch(
                                  `/api/ads/${encodeURIComponent(ad.id)}/auto-topup-settings`,
                                  {
                                    method: "POST",
                                    headers: {
                                      "Content-Type": "application/json",
                                      Authorization: `Bearer ${token}`,
                                    },
                                    body: JSON.stringify({
                                      autoTopUpEnabled: e.target.checked,
                                      autoTopUpThreshold: ad.autoTopUpThreshold || 10,
                                      autoTopUpAmount: ad.autoTopUpAmount || 50,
                                      autoTopUpMaxMonthlyCapGbp: ad.autoTopUpMaxMonthlyCapGbp || 250,
                                      lowBalanceAlertsEnabled: ad.lowBalanceAlertsEnabled !== false,
                                    }),
                                  }
                                );
                                const result = await res.json().catch(() => ({}));
                                if (!res.ok) throw new Error(result.error || "Failed to update Auto Top-Up.");
                                toast.success(
                                  e.target.checked ? "Smart Auto Top-Up enabled." : "Smart Auto Top-Up disabled."
                                );
                              } catch (err: any) {
                                toast.error(err?.message || "Could not update Auto Top-Up settings.");
                              }
                            }}
                            className="rounded border-black text-blue-600 focus:ring-blue-500 w-4 h-4"
                          />
                          Auto-Reload
                        </label>
                      </div>
                    )}

                    {/* Action Row */}
                    <div className="flex flex-wrap justify-between items-center pt-3 border-t border-black/15 gap-2">
                      <div className="flex flex-wrap gap-2">
                        {isPrepaid && (
                          <button
                            type="button"
                            onClick={() => handleTopup(ad.id, 50, needsFunding)}
                            className="border border-black bg-white text-black hover:bg-slate-100 px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition cursor-pointer"
                          >
                            <CreditCard className="w-3.5 h-3.5" />
                            {needsFunding ? "Fund £50 & Resume" : "Top up £50"}
                          </button>
                        )}
                        <Link
                          to={`/ad-report/${ad.id}`}
                          className="border border-black bg-white text-black hover:bg-slate-100 px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition"
                        >
                          <LayoutGrid className="w-3.5 h-3.5" /> View Report
                        </Link>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteId(ad.id)}
                          className="border border-black bg-red-50 text-black hover:bg-red-100 px-3 py-2 rounded-xl text-xs font-black flex items-center gap-1 transition cursor-pointer"
                          title="Delete Campaign"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-red-700" />
                        </button>
                      </div>

                      {ad.approvalStatus === "approved" && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (!user) return;
                            try {
                              const token = await user.getIdToken();
                              const response = await fetch(`/api/ads/${encodeURIComponent(ad.id)}/toggle-active`, {
                                method: "POST",
                                headers: { Authorization: `Bearer ${token}` },
                              });
                              const data = await response.json();
                              if (!response.ok) {
                                throw new Error(data.error || "Failed to update status");
                              }
                              toast.success(data.isActive ? "Campaign resumed." : "Campaign paused.");
                            } catch (err: any) {
                              console.error(err);
                              toast.error(err.message || "Failed to update campaign status");
                            }
                          }}
                          className={`px-4 py-2 rounded-xl text-xs font-black border border-black cursor-pointer ${
                            ad.isActive
                              ? "bg-slate-100 text-black hover:bg-slate-200"
                              : "bg-emerald-200 text-black hover:bg-emerald-300"
                          }`}
                        >
                          {ad.isActive ? "Pause Campaign" : "Resume"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Pricing Tier Sidebar */}
        <div className="col-span-1">
          <div className="bg-white rounded-2xl p-5 border border-black shadow-sm">
            <h3 className="font-black text-lg text-black mb-1">CPC Tier Pricing</h3>
            <p className="text-xs text-black/70 mb-5">
              Your cost-per-click is discounted automatically based on your AnyTrader membership tier.
            </p>

            <div className="space-y-3 mb-5">
              <div
                className={`p-4 rounded-xl border ${
                  profile?.subscriptionType === "premium"
                    ? "bg-slate-900 text-white border-white/20 shadow-md"
                    : "bg-slate-50 border-black text-black"
                }`}
              >
                <div className="flex justify-between items-center mb-1">
                  <span className="text-[11px] font-black uppercase tracking-wider">Premium Tier</span>
                  {profile?.subscriptionType === "premium" && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                </div>
                <div className="flex items-baseline gap-1">
                  <span className="text-2xl font-black">50p</span>
                  <span className="text-xs opacity-80">/ verified click</span>
                </div>
              </div>

              <div
                className={`p-4 rounded-xl border ${
                  profile?.subscriptionType === "pro"
                    ? "bg-slate-900 text-white border-white/20 shadow-md"
                    : "bg-slate-50 border-black text-black"
                }`}
              >
                <div className="flex justify-between items-center mb-1">
                  <span className="text-[11px] font-black uppercase tracking-wider">Pro Tier</span>
                  {profile?.subscriptionType === "pro" && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                </div>
                <div className="flex items-baseline gap-1">
                  <span className="text-2xl font-black">70p</span>
                  <span className="text-xs opacity-80">/ verified click</span>
                </div>
              </div>

              <div
                className={`p-4 rounded-xl border ${
                  profile?.subscriptionType === "free" || !profile?.subscriptionType
                    ? "bg-slate-900 text-white border-white/20 shadow-md"
                    : "bg-slate-50 border-black text-black"
                }`}
              >
                <div className="flex justify-between items-center mb-1">
                  <span className="text-[11px] font-black uppercase tracking-wider">Free Tier</span>
                  {(profile?.subscriptionType === "free" || !profile?.subscriptionType) && (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  )}
                </div>
                <div className="flex items-baseline gap-1">
                  <span className="text-2xl font-black">£1.00</span>
                  <span className="text-xs opacity-80">/ verified click</span>
                </div>
              </div>
            </div>

            <p className="text-[11px] text-black/70 text-center">
              Impressions are free. You are only charged once per unique homeowner click (15-min anti-fraud window).
            </p>
          </div>
        </div>
      </div>

      {/* Create CPC Campaign Modal */}
      {showRequestModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleRequestAd}
            className="bg-white rounded-2xl border border-black w-full max-w-lg overflow-hidden shadow-2xl my-auto"
          >
            <div className="p-5 border-b border-black flex justify-between items-center bg-slate-50">
              <div>
                <h3 className="text-lg font-black text-black">Create Search Feed Campaign</h3>
                <p className="text-xs text-black/70">
                  Target homeowners searching your registered trades within your local radius.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRequestModal(false)}
                className="w-8 h-8 rounded-lg bg-white flex items-center justify-center text-black font-black border border-black hover:bg-slate-100 shrink-0 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
              <div>
                <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5">
                  Display Title *
                </label>
                <input
                  name="title"
                  required
                  type="text"
                  className="w-full bg-slate-50 border border-black rounded-xl px-4 h-11 outline-none font-bold text-black"
                  placeholder="E.g. Gas Safe Boiler & Heating Engineer"
                  defaultValue={`${profile?.businessName || profile?.name || ""} - Professional Services`.trim()}
                />
              </div>

              <div>
                <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5">
                  Short Description (Matched Against Search Words) *
                </label>
                <input
                  name="description"
                  required
                  type="text"
                  className="w-full bg-slate-50 border border-black rounded-xl px-4 h-11 outline-none font-medium text-black"
                  placeholder="E.g. 24/7 emergency boiler repairs, CP12 certificates & leak fixes."
                />
              </div>

              <div>
                <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5">
                  Campaign Placement *
                </label>
                <select
                  name="placement"
                  defaultValue="search_feed"
                  className="w-full bg-slate-50 border border-black rounded-xl px-4 h-11 outline-none font-bold text-black"
                >
                  <option value="search_feed">🔍 Search Feed Promoted Profile (Top 3 Category Slots)</option>
                  <option value="both" disabled={!isBannerAdsEnabled}>
                    {isBannerAdsEnabled
                      ? "⚡ Dual Promotion (Search Feed + Dashboard Carousel)"
                      : "⚡ Dual Promotion (Banner Carousel Paused by Admin)"}
                  </option>
                  <option value="banner_ad" disabled={!isBannerAdsEnabled}>
                    {isBannerAdsEnabled
                      ? "🖼️ Dashboard Carousel Banner Only"
                      : "🖼️ Dashboard Carousel Banner (Paused by Admin)"}
                  </option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5">
                  Target Trade Category (Your Registered Trades)
                </label>
                <select
                  name="targetCategory"
                  className="w-full bg-slate-50 border border-black rounded-xl px-4 h-11 outline-none font-bold text-black"
                >
                  <option value="all">All My Registered Trades</option>
                  {traderRegisteredCategories.map((catName) => (
                    <option key={catName} value={catName}>
                      {catName}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-black/65 mt-1">
                  Only trade categories registered on your profile can be targeted so homeowners always get genuine specialists.
                </p>
              </div>

              <div>
                <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5">
                  Targeting Radius (Around {profile?.postcode || "Registered Postcode"})
                </label>
                <select
                  name="promotionRadius"
                  defaultValue="20"
                  className="w-full bg-slate-50 border border-black rounded-xl px-4 h-11 outline-none font-bold text-black"
                >
                  <option value="5">📍 Within 5 Miles</option>
                  <option value="10">📍 Within 10 Miles</option>
                  <option value="15">📍 Within 15 Miles</option>
                  <option value="20">📍 Within 20 Miles</option>
                  <option value="50">📍 Within 50 Miles</option>
                  <option value="nationwide">🌍 Nationwide (No Radius Limit)</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5">Show To</label>
                  <select
                    name="targetRole"
                    defaultValue="homeowner"
                    className="w-full bg-slate-50 border border-black rounded-xl px-4 h-11 outline-none font-bold text-black"
                  >
                    <option value="homeowner">Homeowners Only</option>
                    <option value="all">Everyone</option>
                    <option value="tradesperson">Tradespeople Only</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5">
                    Campaign Budget (£)
                  </label>
                  <select
                    name="totalBudget"
                    value={selectedBudget}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setSelectedBudget(next);
                      setFundFromWallet(liveWalletBalance >= next);
                    }}
                    className="w-full bg-slate-50 border border-black rounded-xl px-4 h-11 outline-none font-black text-black"
                  >
                    <option value={25}>£25</option>
                    <option value={50}>£50</option>
                    <option value={100}>£100</option>
                    <option value={250}>£250</option>
                    <option value={500}>£500</option>
                  </select>
                </div>
              </div>

              {/* Transparent Wallet Funding Selector */}
              <div className="bg-emerald-50 border border-black rounded-xl p-3.5 space-y-2">
                <label
                  className={`flex items-start gap-2.5 ${
                    canFundSelectedBudget ? "cursor-pointer" : "opacity-70 cursor-not-allowed"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={fundFromWallet && canFundSelectedBudget}
                    disabled={!canFundSelectedBudget}
                    onChange={(e) => setFundFromWallet(e.target.checked)}
                    className="mt-0.5 rounded border-black w-4 h-4"
                  />
                  <div className="text-xs text-black">
                    <span className="font-black block">
                      Fund £{selectedBudget.toFixed(2)} from Ad Wallet now (Balance: £{liveWalletBalance.toFixed(2)})
                    </span>
                    <span className="text-[11px] text-black/75 block mt-0.5">
                      {canFundSelectedBudget
                        ? "Goes live automatically the moment admin approves. Automatically refunded to your wallet if rejected."
                        : `Add £${(selectedBudget - liveWalletBalance).toFixed(2)} to your Ad Wallet first, or submit now and fund after approval.`}
                    </span>
                  </div>
                </label>
              </div>

              <div className="bg-slate-50 border border-black rounded-xl p-3.5 space-y-3">
                <label
                  className={`flex items-center gap-3 ${
                    hasSavedOffSessionCard ? "cursor-pointer" : "opacity-60 cursor-not-allowed"
                  }`}
                >
                  <input
                    type="checkbox"
                    name="autoTopUpEnabled"
                    defaultChecked={hasSavedOffSessionCard}
                    disabled={!hasSavedOffSessionCard}
                    className="rounded border-black w-4 h-4"
                  />
                  <div>
                    <span className="text-xs font-black text-black block">⚡ Enable Smart Auto Top-Up</span>
                    <span className="text-[11px] text-black/70 block">
                      {hasSavedOffSessionCard
                        ? "Reloads £50 when balance falls below £10 (capped at £250/month) via saved Stripe card."
                        : "Add a default card in Billing settings to enable off-session Auto Top-Up."}
                    </span>
                  </div>
                </label>
                <label className="flex items-center gap-3 cursor-pointer pt-2 border-t border-black/10">
                  <input
                    type="checkbox"
                    name="lowBalanceAlertsEnabled"
                    defaultChecked
                    className="rounded border-black w-4 h-4"
                  />
                  <div>
                    <span className="text-xs font-black text-black block">🔔 Low Balance Alerts</span>
                    <span className="text-[11px] text-black/70 block">
                      Notify me immediately when remaining balance drops below £10.00.
                    </span>
                  </div>
                </label>

                <div className="pt-2 border-t border-black/10">
                  <button
                    type="button"
                    onClick={() => setOpenModalInfo(openModalInfo === "autotopup" ? null : "autotopup")}
                    className="flex items-center gap-1 text-[11px] font-black text-black cursor-pointer"
                  >
                    <HelpCircle className="w-3.5 h-3.5 text-amber-600" />
                    <span>Estimated clicks from £{selectedBudget}</span>
                    {openModalInfo === "autotopup" ? (
                      <ChevronUp className="w-3 h-3" />
                    ) : (
                      <ChevronDown className="w-3 h-3" />
                    )}
                  </button>
                  {openModalInfo === "autotopup" && (
                    <p className="mt-1.5 text-[11px] text-black/75 leading-relaxed">
                      At your £{tierCost.toFixed(2)}/click rate, £{selectedBudget.toFixed(2)} funds up to{" "}
                      <strong>{Math.floor(selectedBudget / tierCost)} verified homeowner clicks</strong> (impressions are free).
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-black flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowRequestModal(false)}
                className="px-5 py-2.5 font-bold text-black bg-white border border-black rounded-xl hover:bg-slate-100 cursor-pointer text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="bg-blue-600 text-white border border-black px-5 py-2.5 rounded-xl font-black text-xs hover:bg-blue-700 transition cursor-pointer"
              >
                {fundFromWallet && canFundSelectedBudget
                  ? `Fund £${selectedBudget} & Submit`
                  : "Submit Campaign"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Stripe Ad Wallet Top-Up Modal */}
      {showWalletTopupModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-black w-full max-w-sm p-6 space-y-4 shadow-2xl">
            <div className="flex justify-between items-center">
              <h3 className="text-lg font-black text-black">Top Up Ad Wallet</h3>
              <button
                type="button"
                onClick={() => setShowWalletTopupModal(false)}
                className="w-8 h-8 rounded-lg border border-black text-black font-black flex items-center justify-center cursor-pointer"
              >
                ✕
              </button>
            </div>
            <p className="text-xs text-black/70">
              Funds added via Stripe Checkout are credited instantly to your shared Ad Wallet for both Search Feed CPC and Dashboard Banner campaigns.
            </p>
            <div className="grid grid-cols-3 gap-2">
              {[25, 50, 100].map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setWalletTopupAmount(String(amt))}
                  className={`py-2.5 rounded-xl border border-black text-sm font-black cursor-pointer ${
                    Number(walletTopupAmount) === amt ? "bg-slate-900 text-white" : "bg-slate-50 text-black"
                  }`}
                >
                  £{amt}
                </button>
              ))}
            </div>
            <div>
              <label className="block text-[11px] font-black uppercase text-black mb-1">Custom Amount (£)</label>
              <input
                type="number"
                min={10}
                max={5000}
                value={walletTopupAmount}
                onChange={(e) => setWalletTopupAmount(e.target.value)}
                className="w-full bg-slate-50 border border-black rounded-xl px-4 h-11 font-black text-black"
              />
            </div>
            <button
              type="button"
              disabled={isWalletSubmitting}
              onClick={() => handleStripeWalletTopup()}
              className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white border border-black py-3 rounded-xl font-black text-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              {isWalletSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
              Continue to Stripe (£{Number(walletTopupAmount || 0).toFixed(2)})
            </button>
          </div>
        </div>
      )}

      {/* Delete Campaign Confirmation Modal */}
      {pendingDeleteId && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-black w-full max-w-sm p-6 space-y-4 shadow-2xl">
            <h3 className="text-lg font-black text-black">Delete Campaign?</h3>
            <p className="text-xs text-black/75">
              This immediately removes the campaign from your dashboard and retracts it from Find a Trader search results.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDeleteId(null)}
                className="px-4 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={executeDeleteCampaign}
                className="px-4 py-2 rounded-xl border border-black bg-red-600 text-white text-xs font-black cursor-pointer disabled:opacity-60"
              >
                {isDeleting ? "Deleting..." : "Delete Campaign"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
