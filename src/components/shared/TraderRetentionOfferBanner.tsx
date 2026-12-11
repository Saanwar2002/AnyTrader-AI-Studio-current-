import React, { useState } from "react";
import { Sparkles, CheckCircle2, X, Gift, Loader2, Calendar } from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/src/firebase";
import { getApiUrl } from "@/src/lib/apiUrl";

interface TraderRetentionOfferBannerProps {
  profile: any;
  onOfferUpdated?: () => void;
}

export default function TraderRetentionOfferBanner({
  profile,
  onOfferUpdated,
}: TraderRetentionOfferBannerProps) {
  const [busy, setBusy] = useState(false);
  const [localStatus, setLocalStatus] = useState<string | null>(null);
  const [redeemedMessage, setRedeemedMessage] = useState<string | null>(null);

  const offer = profile?.activeRetentionOffer;
  if (!offer || typeof offer !== "object") return null;

  const status = localStatus || String(offer.status || "active").toLowerCase();
  if (status === "dismissed") return null;

  const expiresAtMs = offer.expiresAt ? Date.parse(String(offer.expiresAt)) : null;
  if (expiresAtMs && Number.isFinite(expiresAtMs) && expiresAtMs < Date.now() && status !== "redeemed") {
    return null;
  }

  const handleRedeem = async () => {
    if (!auth.currentUser) {
      toast.error("Please sign in to claim your reward.");
      return;
    }
    setBusy(true);
    try {
      const token = await auth.currentUser.getIdToken();
      const res = await fetch(getApiUrl("/api/trader/retention-offer/redeem"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ offerCode: offer.code || undefined }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Could not redeem your retention perk.");
      }
      setLocalStatus("redeemed");
      setRedeemedMessage(data.message || "Your retention reward is now active on your account!");
      toast.success(data.message || "Retention perk activated!");
      onOfferUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || "Failed to activate perk. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleDismiss = async () => {
    if (!auth.currentUser) {
      setLocalStatus("dismissed");
      return;
    }
    setBusy(true);
    try {
      const token = await auth.currentUser.getIdToken();
      await fetch(getApiUrl("/api/trader/retention-offer/dismiss"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      setLocalStatus("dismissed");
      onOfferUpdated?.();
    } catch {
      setLocalStatus("dismissed");
    } finally {
      setBusy(false);
    }
  };

  if (status === "redeemed") {
    if (!redeemedMessage) return null;
    return (
      <div
        id="trader-retention-offer-redeemed"
        className="bg-emerald-50 border border-black rounded-2xl p-4 flex items-center justify-between gap-3 text-black shadow-sm"
      >
        <div className="flex items-center gap-3">
          <div className="p-2 bg-emerald-600 text-white rounded-xl shrink-0">
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <div>
            <p className="text-xs font-black text-black">Retention Reward Activated</p>
            <p className="text-xs text-black/80 font-medium">{redeemedMessage}</p>
          </div>
        </div>
        <button
          onClick={() => setLocalStatus("dismissed")}
          className="p-1.5 rounded-lg hover:bg-emerald-100 text-black"
          aria-label="Close reward confirmation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <div
      id="trader-retention-offer-banner"
      className="bg-white border border-black rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-black"
    >
      <div className="flex items-start gap-3">
        <div className="p-2.5 bg-amber-100 border border-black rounded-xl text-black shrink-0">
          <Gift className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs sm:text-sm font-black text-black">
              {offer.title || "Exclusive AnyTrader Comeback Perk"}
            </span>
            {offer.code && (
              <span className="text-[10px] font-black uppercase tracking-wide px-2 py-0.5 rounded-full bg-amber-100 border border-black text-black">
                Code: {offer.code}
              </span>
            )}
          </div>
          <p className="text-xs text-black/80 font-medium leading-relaxed">
            {offer.description ||
              "Activate your personalised loyalty perk to boost local job visibility and quote momentum."}
          </p>
          {offer.expiresAt && (
            <p className="text-[11px] font-semibold text-black/70 flex items-center gap-1">
              <Calendar className="w-3 h-3" />
              Valid until {new Date(offer.expiresAt).toLocaleDateString("en-GB")}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          id="claim-retention-perk-btn"
          onClick={handleRedeem}
          disabled={busy}
          className="px-4 py-2 bg-black text-white rounded-xl text-xs font-black hover:bg-slate-800 transition-all flex items-center gap-1.5 disabled:opacity-50"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          {busy ? "Activating..." : "Claim Perk Now"}
        </button>
        <button
          onClick={handleDismiss}
          disabled={busy}
          className="p-2 bg-slate-100 hover:bg-slate-200 border border-black rounded-xl text-black transition-all"
          title="Dismiss offer"
          aria-label="Dismiss retention offer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
