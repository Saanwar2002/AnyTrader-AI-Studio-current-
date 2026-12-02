import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CreditCard,
  ShoppingBag,
  Video,
  ShieldCheck,
  CheckCircle2,
  X,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import BnplFinancingModal from "./BnplFinancingModal";
import { db, doc, onSnapshot } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { useDialogA11y } from "@/src/lib/useDialogA11y";
import { resolveTraderMonetizationConfig } from "@/src/lib/monetizationPerksHelpers";

interface TraderMonetizationBannersProps {
  onOpenVideoVerification?: () => void;
}

export function TraderMonetizationBanners({
  onOpenVideoVerification,
}: TraderMonetizationBannersProps) {
  const { profile } = useAuth();
  const navigate = useNavigate();

  const [showBnplModal, setShowBnplModal] = useState(false);
  const [showMaterialsInfo, setShowMaterialsInfo] = useState(false);
  const [showVideoProInfo, setShowVideoProInfo] = useState(false);
  const [platformConfig, setPlatformConfig] = useState<Record<string, any> | null>(null);

  const materialsDialogRef = useDialogA11y<HTMLDivElement>(showMaterialsInfo, () =>
    setShowMaterialsInfo(false)
  );
  const videoDialogRef = useDialogA11y<HTMLDivElement>(showVideoProInfo, () =>
    setShowVideoProInfo(false)
  );

  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, "platform_config", "global"),
      (snap) => {
        setPlatformConfig(snap.exists() ? (snap.data() as Record<string, any>) : null);
      },
      () => setPlatformConfig(null)
    );
    return () => unsub();
  }, []);

  const config = resolveTraderMonetizationConfig(platformConfig, profile);

  const handleGoToVideoVerification = () => {
    setShowVideoProInfo(false);
    if (onOpenVideoVerification) {
      onOpenVideoVerification();
    } else {
      navigate("/profile#trader-video-verification");
    }
  };

  return (
    <div className="space-y-3 mt-8">
      {/* Advertising & Growth Offer Containers */}
      <div className="space-y-3">
        {/* Section 5.1 BNPL Financing Card (Admin-controlled 3-state switch) */}
        {config.flexiPayMode !== "off" && (
          <button
            type="button"
            id="bnpl-repair-financing-ad-card"
            onClick={() => setShowBnplModal(true)}
            className="w-full text-left p-4 bg-gradient-to-r from-indigo-950 via-slate-900 to-indigo-900 text-white rounded-3xl border border-white/20 shadow-sm flex items-center justify-between cursor-pointer hover:from-slate-900 hover:to-indigo-950 transition group active:scale-[0.99]"
          >
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-extrabold uppercase text-indigo-300">
                  FlexiPay (£1k+)
                </span>
                {config.flexiPayMode === "coming_soon" ? (
                  <span className="bg-amber-400 text-black font-black text-[9px] px-1.5 py-0.5 rounded border border-black uppercase">
                    Coming Soon
                  </span>
                ) : (
                  <span className="bg-emerald-400 text-black font-black text-[9px] px-1.5 py-0.5 rounded border border-black uppercase">
                    Monthly Plans
                  </span>
                )}
              </div>
              <p className="text-xl font-black text-amber-300 mt-1">
                {config.flexiPayMode === "coming_soon"
                  ? "Repair Financing — Coming Soon"
                  : "0% APR Repair Financing"}
              </p>
              <p className="text-xs text-indigo-100 font-medium">
                {config.flexiPayMode === "coming_soon"
                  ? "Flexible homeowner monthly payment plans for £1,000+ jobs are launching soon."
                  : "Help homeowners spread major repair costs (£1,000+) into manageable monthly instalments."}
              </p>
            </div>
            <div className="p-3 bg-indigo-800 text-amber-300 rounded-2xl border border-white/20 group-hover:scale-105 transition shrink-0 ml-2">
              <CreditCard className="w-6 h-6" />
            </div>
          </button>
        )}

        {/* Section 5.2 Materials Sourcing Merchant Affiliate Commission Card */}
        <button
          type="button"
          id="materials-sourcing-ad-card"
          onClick={() => setShowMaterialsInfo(true)}
          className="w-full text-left p-4 bg-gradient-to-r from-amber-950 via-slate-900 to-amber-900 text-white rounded-3xl border border-white/20 shadow-sm flex items-center justify-between cursor-pointer hover:from-slate-900 hover:to-amber-950 transition group active:scale-[0.99]"
        >
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-extrabold uppercase text-amber-300">
                Materials Sourcing & Procurement
              </span>
              <span className="bg-amber-400 text-black font-black text-[9px] px-1.5 py-0.5 rounded border border-black">
                {config.materialsAffiliateMinPct}%–{config.materialsAffiliateMaxPct}% Affiliate Fee
              </span>
            </div>
            <p className="text-xl font-black text-amber-300 mt-1">
              Merchant Referral Commissions
            </p>
            <p className="text-xs text-amber-100 font-medium">
              Earn {config.materialsAffiliateMinPct}%–{config.materialsAffiliateMaxPct}% on fulfilled Screwfix, Travis Perkins & B&Q materials • {config.materialsTradeDiscountPct}% trade discount
            </p>
          </div>
          <div className="p-3 bg-amber-800/80 text-amber-300 rounded-2xl border border-white/20 group-hover:scale-105 transition shrink-0 ml-2">
            <ShoppingBag className="w-6 h-6" />
          </div>
        </button>

        {/* Section 5.3 Verified Trader Credential & Video Badge Subscription */}
        {config.videoProEnabled && (
          <button
            type="button"
            id="verified-video-pro-ad-card"
            onClick={() => setShowVideoProInfo(true)}
            className="w-full text-left p-4 bg-gradient-to-r from-purple-950 via-slate-900 to-indigo-950 text-white rounded-3xl border border-white/20 shadow-sm flex items-center justify-between cursor-pointer hover:from-slate-900 hover:to-purple-950 transition group active:scale-[0.99]"
          >
            <div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10px] font-extrabold uppercase text-amber-300">
                  Trader Video Verification
                </span>
                {config.isVideoVerified ? (
                  <span className="bg-emerald-400 text-black font-black text-[9px] px-1.5 py-0.5 rounded border border-black uppercase">
                    Verified Active
                  </span>
                ) : config.isVideoProActive ? (
                  <span className="bg-amber-400 text-black font-black text-[9px] px-1.5 py-0.5 rounded border border-black uppercase">
                    Pro Subscribed · Record Video
                  </span>
                ) : (
                  <span className="bg-amber-400 text-black font-black text-[9px] px-1.5 py-0.5 rounded border border-black">
                    £{config.videoProMonthlyPrice.toFixed(2)} / month
                  </span>
                )}
              </div>
              <p className="text-xl font-black text-amber-300 mt-1">
                {config.isVideoVerified
                  ? "Verified Video Credential Active"
                  : "Verified Video Pro"}
              </p>
              <p className="text-xs text-indigo-100 font-medium">
                {config.isVideoVerified
                  ? "Your verified video intro is boosting your reputation match score (+25 pts) on homeowner searches."
                  : "Adds +25 reputation match score points once verified • Trust badge on quotes • HD video hosting"}
              </p>
            </div>
            <div className="p-3 bg-purple-800/80 text-amber-300 rounded-2xl border border-white/20 group-hover:scale-105 transition shrink-0 ml-2">
              <Video className="w-6 h-6" />
            </div>
          </button>
        )}
      </div>

      {/* BNPL Financing Modal */}
      {showBnplModal && (
        <BnplFinancingModal
          isOpen={showBnplModal}
          onClose={() => setShowBnplModal(false)}
          initialAmount={2500}
          jobTitle="Major Unexpected Homeowner Repair"
          flexiPayMode={config.flexiPayMode}
        />
      )}

      {/* Materials Sourcing Modal Info */}
      <AnimatePresence>
        {showMaterialsInfo && (
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowMaterialsInfo(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
          >
            <motion.div
              ref={materialsDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="materials-sourcing-modal-title"
              tabIndex={-1}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl border border-black p-6 max-w-md w-full shadow-2xl space-y-4 text-black focus:outline-none"
            >
              <div className="flex items-center justify-between border-b border-black/15 pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-9 h-9 rounded-xl bg-amber-50 border border-black text-amber-800 flex items-center justify-center">
                    <ShoppingBag className="w-5 h-5" />
                  </div>
                  <div>
                    <h3
                      id="materials-sourcing-modal-title"
                      className="font-extrabold text-sm text-black"
                    >
                      Materials Sourcing & Trade Discounts
                    </h3>
                    <p className="text-[11px] text-black/75">
                      Screwfix • Travis Perkins • B&Q
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Close Materials Sourcing modal"
                  onClick={() => setShowMaterialsInfo(false)}
                  className="w-8 h-8 rounded-xl bg-slate-100 border border-black text-black hover:bg-slate-200 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-xs text-black leading-relaxed">
                Order Bill-of-Materials supplies directly from any active job workspace via partnered merchants to unlock{" "}
                <strong>{config.materialsTradeDiscountPct}% Trade Discounts</strong> and earn{" "}
                <strong>
                  {config.materialsAffiliateMinPct}%–{config.materialsAffiliateMaxPct}% referral commissions
                </strong>{" "}
                on fulfilled merchant baskets.
              </p>

              <div className="space-y-2 bg-slate-50 p-3.5 rounded-2xl border border-black text-xs">
                <div className="flex items-center gap-2 text-black font-bold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>Instant trade pricing comparison across local branches</span>
                </div>
                <div className="flex items-center gap-2 text-black font-bold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>Click & Collect or direct-to-site courier dispatch</span>
                </div>
                <div className="flex items-center gap-2 text-black font-bold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>Itemised UK 20% VAT receipts tracked per job</span>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowMaterialsInfo(false);
                    navigate("/trade-jobs");
                  }}
                  className="flex-1 py-3 bg-slate-900 hover:bg-black text-white font-extrabold text-xs rounded-xl border border-black shadow-sm cursor-pointer"
                >
                  Open Active Jobs
                </button>
                <button
                  type="button"
                  onClick={() => setShowMaterialsInfo(false)}
                  className="px-4 py-3 bg-slate-100 hover:bg-slate-200 text-black font-extrabold text-xs rounded-xl border border-black cursor-pointer"
                >
                  Close
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Video Pro SaaS Modal Info */}
      <AnimatePresence>
        {showVideoProInfo && (
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowVideoProInfo(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
          >
            <motion.div
              ref={videoDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="video-pro-modal-title"
              tabIndex={-1}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl border border-black p-6 max-w-md w-full shadow-2xl space-y-4 text-black focus:outline-none"
            >
              <div className="flex items-center justify-between border-b border-black/15 pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-9 h-9 rounded-xl bg-purple-50 border border-black text-purple-800 flex items-center justify-center">
                    <Video className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 id="video-pro-modal-title" className="font-extrabold text-sm text-black">
                      Verified Video Pro Membership
                    </h3>
                    <p className="text-[11px] text-black/75">
                      {config.isVideoProActive
                        ? "Subscription Active • Manage in Billing"
                        : `£${config.videoProMonthlyPrice.toFixed(2)} / month • Cancel anytime`}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Close Verified Video Pro modal"
                  onClick={() => setShowVideoProInfo(false)}
                  className="w-8 h-8 rounded-xl bg-slate-100 border border-black text-black hover:bg-slate-200 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-xs text-black leading-relaxed">
                {config.isVideoVerified
                  ? "Your video credential is verified and displayed on your public profile and quote cards. You can update your intro video or review your Video Pro subscription anytime."
                  : "Record a short 15–30 second credential intro to help homeowners verify who they are inviting into their home before accepting your quote."}
              </p>

              <div className="space-y-2 bg-purple-50/70 p-3.5 rounded-2xl border border-black text-xs">
                <div className="flex items-center gap-2 text-black font-bold">
                  <ShieldCheck className="w-4 h-4 text-purple-800 shrink-0" />
                  <span>+25 reputation match score points once verified</span>
                </div>
                <div className="flex items-center gap-2 text-black font-bold">
                  <ShieldCheck className="w-4 h-4 text-purple-800 shrink-0" />
                  <span>Verified Video badge displayed on your quotes & public profile</span>
                </div>
                <div className="flex items-center gap-2 text-black font-bold">
                  <ShieldCheck className="w-4 h-4 text-purple-800 shrink-0" />
                  <span>Admin-reviewed HD video hosting for homeowner confidence</span>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={handleGoToVideoVerification}
                  className="w-full py-3 bg-purple-700 hover:bg-purple-800 text-white font-extrabold text-xs rounded-xl border border-black shadow-sm cursor-pointer"
                >
                  {config.isVideoVerified
                    ? "Manage Verified Video Profile"
                    : "Record Video Selfie & Get Verified"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowVideoProInfo(false);
                    navigate("/billing");
                  }}
                  className="w-full py-2.5 bg-slate-100 hover:bg-slate-200 text-black font-extrabold text-xs rounded-xl border border-black cursor-pointer"
                >
                  {config.isVideoProActive ? "Manage Video Pro Billing" : "View Billing & Add-ons"}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
