import React, { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { MapPin, Zap, Loader2, Briefcase } from "lucide-react";
import { cn } from "@/src/lib/utils";
import { playSound } from "@/src/lib/sound";
import { triggerHaptic, ImpactStyle } from "@/src/lib/capacitor";

interface InstantMatchTraderAlertProps {
  job: any;
  expiresAt: string;
  createdAt?: string | null;
  distanceMiles?: number | null;
  traderPricing?: { callOutFee?: number; hourlyRate?: number; terms?: string } | null;
  submittingAction?: "accept" | "decline" | null;
  onAccept: () => void;
  onDecline: () => void;
  onExpire?: () => void;
}

export const InstantMatchTraderAlert = ({
  job,
  expiresAt,
  createdAt,
  distanceMiles,
  traderPricing,
  submittingAction = null,
  onAccept,
  onDecline,
  onExpire,
}: InstantMatchTraderAlertProps) => {
  const totalWindowSeconds = React.useMemo(() => {
    const expMs = Date.parse(String(expiresAt || ""));
    const createdMs = Date.parse(String(createdAt || ""));
    if (Number.isFinite(expMs) && Number.isFinite(createdMs) && expMs > createdMs) {
      const span = Math.round((expMs - createdMs) / 1000);
      return Math.min(180, Math.max(15, span));
    }
    return 60;
  }, [expiresAt, createdAt]);

  const calcTimeLeft = React.useCallback(() => {
    const expMs = Date.parse(String(expiresAt || ""));
    if (!Number.isFinite(expMs)) return 0;
    const diffSeconds = Math.ceil((expMs - Date.now()) / 1000);
    return Math.max(0, diffSeconds);
  }, [expiresAt]);

  const [timeLeft, setTimeLeft] = useState<number>(() => calcTimeLeft());
  const expiredFiredRef = useRef(false);

  // Trigger urgent sound chime + haptic pulse once when alert appears
  useEffect(() => {
    try {
      playSound("notification");
      void triggerHaptic(ImpactStyle.Heavy);
    } catch {
      // Non-blocking audio/haptic fallback
    }
  }, [expiresAt, job?.id]);

  useEffect(() => {
    expiredFiredRef.current = false;
    setTimeLeft(calcTimeLeft());

    const interval = setInterval(() => {
      setTimeLeft(calcTimeLeft());
    }, 500);

    return () => clearInterval(interval);
  }, [calcTimeLeft]);

  useEffect(() => {
    if (timeLeft <= 0 && !expiredFiredRef.current && !submittingAction) {
      expiredFiredRef.current = true;
      if (onExpire) {
        onExpire();
      } else {
        onDecline();
      }
    }
  }, [timeLeft, onExpire, onDecline, submittingAction]);

  const progressPercentage = Math.min(100, Math.max(0, (timeLeft / totalWindowSeconds) * 100));
  const formattedDistance =
    typeof distanceMiles === "number" && Number.isFinite(distanceMiles)
      ? `${distanceMiles < 0.2 ? "< 0.2" : distanceMiles.toFixed(1)} miles away`
      : "Local Emergency Request";
  const areaLabel =
    job?.location?.address || job?.postcode || job?.postcodeArea || "Local Service Area";
  const displayTitle = job?.title || `Emergency ${job?.category || "Trade"} Request`;
  const hasPresetRates =
    traderPricing &&
    (Number.isFinite(Number(traderPricing.callOutFee)) || Number.isFinite(Number(traderPricing.hourlyRate)));

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
      <motion.div
        initial={{ scale: 0.9, opacity: 0, y: 20 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.9, opacity: 0, y: 20 }}
        className="bg-zinc-900 w-full max-w-sm rounded-[28px] overflow-hidden border border-white/20 shadow-2xl relative"
      >
        {/* Header / Timer Arc Area */}
        <div className="relative pt-8 pb-5 px-6 flex flex-col items-center justify-center text-center">
          {/* Subtle Radar/Pulse background */}
          <div className="absolute inset-0 overflow-hidden flex items-center justify-center pointer-events-none">
            <div className="w-[300px] h-[300px] rounded-full border border-red-500/20 absolute animate-[ping_3s_linear_infinite]" />
            <div className="w-[200px] h-[200px] rounded-full border border-red-500/30 absolute animate-[ping_2s_linear_infinite]" />
            <div className="absolute inset-0 bg-gradient-to-b from-red-500/10 to-transparent" />
          </div>

          <div className="relative z-10 w-24 h-24 mb-4 rounded-full flex items-center justify-center">
            <svg className="absolute inset-0 w-full h-full -rotate-90">
              <circle
                cx="48"
                cy="48"
                r="44"
                className="stroke-zinc-800 fill-none"
                strokeWidth="6"
              />
              <circle
                cx="48"
                cy="48"
                r="44"
                className={cn(
                  "fill-none transition-all duration-500 ease-linear",
                  timeLeft > 15 ? "stroke-red-500" : "stroke-red-600"
                )}
                strokeWidth="6"
                strokeDasharray="276"
                strokeDashoffset={276 - (276 * progressPercentage) / 100}
                strokeLinecap="round"
              />
            </svg>
            <span className="text-3xl font-black text-white tabular-nums tracking-tighter">
              {Math.floor(timeLeft / 60).toString().padStart(2, "0")}:
              {(timeLeft % 60).toString().padStart(2, "0")}
            </span>
          </div>

          <div className="bg-red-500/20 border border-red-500/50 text-red-400 px-3 py-1 rounded-full flex items-center gap-1.5 mb-3 z-10">
            <Zap className="w-3.5 h-3.5 fill-current" />
            <span className="text-[10px] font-black uppercase tracking-widest">
              Instant Match Dispatch
            </span>
          </div>

          {job?.category && (
            <div className="flex items-center gap-1 text-xs font-bold text-zinc-300 uppercase tracking-wider mb-1 z-10">
              <Briefcase className="w-3.5 h-3.5 text-amber-400" />
              <span>{job.category}</span>
            </div>
          )}

          <p className="text-2xl font-black text-white leading-tight shadow-sm z-10 mb-1 line-clamp-2">
            {displayTitle}
          </p>

          {job?.description && (
            <p className="text-xs text-zinc-300 line-clamp-2 mt-1 max-w-full px-2 z-10">
              {job.description}
            </p>
          )}

          <div className="flex items-center gap-1.5 mt-3 text-black font-black bg-yellow-400 px-3 py-1.5 rounded-full z-10 text-xs">
            <MapPin className="w-3.5 h-3.5 shrink-0" />
            <span>{formattedDistance}</span>
          </div>

          <p className="text-sm font-bold text-zinc-200 mt-2.5 z-10 truncate max-w-full px-4">
            Area: {areaLabel}
          </p>

          {hasPresetRates && (
            <div className="mt-2.5 px-3 py-1.5 rounded-xl bg-white/10 border border-white/20 text-[11px] font-bold text-white z-10">
              Your Preset Rates: £{Number(traderPricing?.callOutFee || 0)} Call-Out · £{Number(traderPricing?.hourlyRate || 0)}/hr
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="p-5 pt-2 bg-zinc-900 flex flex-col gap-2.5">
          <div className="flex items-start gap-2 bg-yellow-400 border border-black p-3 rounded-xl mb-0.5">
            <Zap className="w-4 h-4 shrink-0 text-black mt-0.5" />
            <p className="text-[11px] font-black text-black uppercase tracking-wide leading-relaxed">
              Only accept if you are free to travel straight away and can honour your preset IM rates.
            </p>
          </div>
          <button
            type="button"
            disabled={Boolean(submittingAction) || timeLeft <= 0}
            onClick={onAccept}
            className="w-full bg-[#22c55e] hover:bg-[#16a34a] disabled:opacity-60 text-white font-black text-lg py-3.5 rounded-2xl transition-colors shadow-[0_0_20px_rgba(34,197,94,0.3)] flex items-center justify-center gap-2 cursor-pointer"
          >
            {submittingAction === "accept" ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>CONFIRMING...</span>
              </>
            ) : (
              "ACCEPT DISPATCH"
            )}
          </button>
          <button
            type="button"
            disabled={Boolean(submittingAction)}
            onClick={onDecline}
            className="w-full bg-transparent border border-white/30 hover:border-white/60 hover:bg-zinc-800 disabled:opacity-60 text-white font-bold text-base py-3 rounded-2xl transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            {submittingAction === "decline" ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>DECLINING...</span>
              </>
            ) : (
              "DECLINE"
            )}
          </button>
        </div>
      </motion.div>
    </div>,
    document.body
  );
};
