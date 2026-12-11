import React, { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { Bot, Gift, ShieldCheck, Lock, X, Loader2, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/src/components/AuthProvider";
import { getApiUrl } from "@/src/lib/apiUrl";

interface AmberPerk {
  id: string;
  audience: "homeowner" | "trader";
  title: string;
  badgeText: string;
  description: string;
  valueLabel: string;
}

interface EligibilityPayload {
  shouldPrompt: boolean;
  reason: string;
  roleAudience: "homeowner" | "trader";
  declineCount: number;
  maxDeclines: number;
  promptIntervalDays: number;
  perkAlreadyClaimed: boolean;
  perk: AmberPerk;
  headline: string;
  subtext: string;
}

const EXCLUDED_PATH_PREFIXES = [
  "/book-ride",
  "/my-rides",
  "/saved-journeys",
  "/driver-terminal",
  "/driver",
  "/rides",
  "/onboarding",
  "/login",
  "/chat",
  "/admin",
  "/post-job",
  "/emergency-job",
  "/tenant-report",
];

export const AmberOptInCampaignModal: React.FC = () => {
  const { user, profile, isAnonymous } = useAuth();
  const location = useLocation();
  const [eligibility, setEligibility] = useState<EligibilityPayload | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [submitting, setSubmitting] = useState<"accept" | "decline" | "never_ask" | null>(null);

  useEffect(() => {
    if (!user || isAnonymous || !profile) return;
    if (profile.isAdmin || profile.role === "admin" || profile.role === "taxi_driver" || profile.role === "driver") {
      return;
    }

    const path = location.pathname || "/";
    if (EXCLUDED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      return;
    }

    const sessionKey = `anytrader_amber_prompt_checked_${user.uid}`;
    try {
      if (sessionStorage.getItem(sessionKey) === "1") return;
    } catch {
      // Ignore storage access restrictions
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        try {
          sessionStorage.setItem(sessionKey, "1");
        } catch {
          // Ignore storage error
        }
        const token = await user.getIdToken();
        if (!token || cancelled) return;

        const res = await fetch(getApiUrl("/api/intelligence/amber-opt-in/eligibility"), {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok && data?.eligibility?.shouldPrompt) {
          setEligibility(data.eligibility);
          setIsOpen(true);
        }
      } catch {
        // Non-intrusive background check; fail silently
      }
    }, 4500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [user?.uid, isAnonymous, profile?.role, location.pathname]);

  const handleRespond = async (action: "accept" | "decline" | "never_ask") => {
    if (!user || submitting) return;
    setSubmitting(action);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl("/api/intelligence/amber-opt-in/respond"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Could not save your preference.");
      }

      setIsOpen(false);
      if (action === "accept") {
        if (data.perkGranted) {
          toast.success(`Opted in! Your reward "${data.perkGranted.title}" is now active on your account.`);
        } else {
          toast.success("Thank you! Your anonymized AI data preference has been saved.");
        }
      } else if (action === "never_ask" || data.permanentlySuppressed) {
        toast.info("Preference saved — we won’t ask you about external AI training again.");
      } else {
        toast.info("No problem — your account remains private and unchanged.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Unable to update preference right now.");
    } finally {
      setSubmitting(null);
    }
  };

  if (!isOpen || !eligibility) return null;

  const remainingChances = Math.max(0, eligibility.maxDeclines - eligibility.declineCount);

  return (
    <div
      className="fixed inset-0 z-[120] bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="amber-opt-in-title"
    >
      <div className="bg-white rounded-2xl border border-black max-w-md w-full p-5 shadow-2xl space-y-4 text-black">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 bg-blue-50 border border-black rounded-xl flex items-center justify-center shrink-0">
              <Bot className="w-5 h-5 text-blue-700" />
            </div>
            <div>
              <p className="text-[10px] font-black uppercase tracking-wider text-blue-800">
                Optional AI Data Perk
              </p>
              <h3 id="amber-opt-in-title" className="text-base font-black text-black leading-tight">
                {eligibility.headline}
              </h3>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting !== null}
            onClick={() => void handleRespond("decline")}
            aria-label="Decline for now"
            className="p-1.5 rounded-xl border border-black hover:bg-slate-100 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4 text-black" />
          </button>
        </div>

        {/* Highlighted Real-Time Role Perk Box */}
        <div className="p-3.5 bg-emerald-50 border border-black rounded-xl space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-black text-black flex items-center gap-1.5">
              <Gift className="w-4 h-4 text-emerald-700" />
              {eligibility.perk.title}
            </span>
            <span className="px-2 py-0.5 bg-white border border-black rounded-lg text-[10px] font-black text-black shrink-0">
              {eligibility.perk.badgeText}
            </span>
          </div>
          <p className="text-[11px] font-medium text-black leading-snug">
            {eligibility.perk.description}
          </p>
          {eligibility.perkAlreadyClaimed && (
            <p className="text-[10px] font-bold text-black">
              (Note: One-time opt-in reward was previously credited to your account.)
            </p>
          )}
        </div>

        {/* Clear Privacy Explanation */}
        <div className="p-3 bg-slate-50 border border-black rounded-xl space-y-1.5 text-[11px] text-black">
          <p className="leading-relaxed">{eligibility.subtext}</p>
          <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 font-bold text-[10px]">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" /> Outward postcode only
            </span>
            <span className="inline-flex items-center gap-1">
              <Lock className="w-3.5 h-3.5 text-emerald-700" /> Zero personal/KYC/photo sharing
            </span>
          </div>
        </div>

        {/* Balanced Action Buttons (No dark patterns) */}
        <div className="space-y-2 pt-1">
          <button
            type="button"
            disabled={submitting !== null}
            onClick={() => void handleRespond("accept")}
            className="w-full py-2.5 px-4 bg-slate-900 text-white text-xs font-black rounded-xl border border-black hover:bg-slate-800 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {submitting === "accept" ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            Opt In &amp; Activate My Reward Now
          </button>

          <button
            type="button"
            disabled={submitting !== null}
            onClick={() => void handleRespond("decline")}
            className="w-full py-2.5 px-4 bg-white text-black text-xs font-black rounded-xl border border-black hover:bg-slate-100 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {submitting === "decline" && <Loader2 className="w-4 h-4 animate-spin" />}
            Decline for Now
          </button>

          <div className="flex items-center justify-between gap-2 pt-1 text-[10px] text-black">
            <span className="font-medium">
              Prompt {eligibility.declineCount + 1} of {eligibility.maxDeclines} max (every {eligibility.promptIntervalDays}d)
              {remainingChances === 1 ? " • Final ask" : ""}
            </span>
            <button
              type="button"
              disabled={submitting !== null}
              onClick={() => void handleRespond("never_ask")}
              className="font-black underline hover:text-slate-700 cursor-pointer disabled:opacity-40"
            >
              Don’t ask me again
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
