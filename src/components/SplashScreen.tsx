import React, { useEffect, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Logo, AnyTraderWordmark } from "./Logo";
import { useAuth } from "./AuthProvider";

const SPLASH_DURATION_MS = 3000;
const MAX_SPLASH_HOLD_MS = 4500;

// In-memory per-page-load flags (immune to StrictMode double-init and stale sessionStorage)
let splashDismissedForLoad = false;
let splashStartedAtMs: number | null = null;

export default function SplashScreen({ onFinish }: { onFinish?: () => void }) {
  const { loading, isAuthReady } = useAuth();
  const [isVisible, setIsVisible] = useState(() => !splashDismissedForLoad);
  const [minDurationElapsed, setMinDurationElapsed] = useState(false);

  const dismiss = () => {
    if (splashDismissedForLoad) return;
    splashDismissedForLoad = true;
    setIsVisible(false);
    if (onFinish) onFinish();
  };

  useEffect(() => {
    if (!isVisible) return;

    if (splashStartedAtMs === null) {
      splashStartedAtMs = Date.now();
    }

    const elapsed = Date.now() - splashStartedAtMs;
    const remainingMinMs = Math.max(0, SPLASH_DURATION_MS - elapsed);
    const remainingMaxMs = Math.max(0, MAX_SPLASH_HOLD_MS - elapsed);

    const minTimer = setTimeout(() => {
      setMinDurationElapsed(true);
    }, remainingMinMs);

    const failsafeTimer = setTimeout(() => {
      dismiss();
    }, remainingMaxMs);

    return () => {
      clearTimeout(minTimer);
      clearTimeout(failsafeTimer);
    };
  }, [isVisible]);

  useEffect(() => {
    if (!isVisible) {
      if (onFinish) onFinish();
      return;
    }

    if (minDurationElapsed && !loading && isAuthReady) {
      dismiss();
    }
  }, [isVisible, minDurationElapsed, loading, isAuthReady, onFinish]);

  return (
    <AnimatePresence>
      {isVisible && (
        <motion.div
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25, ease: "easeOut" }}
          onClick={dismiss}
          role="dialog"
          aria-label="AnyTrader"
          className="fixed inset-0 z-[99999] bg-white flex flex-col items-center justify-center px-6 select-none cursor-pointer"
        >
          {/* Centered Brand Mark, Wordmark & Slogan (matches index.html #app-boot-shell for seamless instant handoff) */}
          <div className="flex flex-col items-center text-center max-w-sm w-full">
            <div className="mb-5 drop-shadow-[0_12px_24px_rgba(37,99,235,0.16)]">
              <Logo size={92} />
            </div>

            <AnyTraderWordmark theme="light" className="text-4xl sm:text-[42px]" />

            {/* Subtle Trade Amber Accent Bar matching the logo spanner */}
            <div className="w-10 h-1 rounded-full bg-[#F59E0B] mt-4 mb-4" />

            <p className="text-base sm:text-lg font-bold tracking-tight leading-snug text-[#0F294A]">
              Home of local verified UK traders,
              <span className="block text-[#2563EB] mt-0.5">
                where skills meet demand.
              </span>
            </p>

            {/* Smooth 3-Second Progress Bar */}
            <div className="w-36 h-1 rounded-full bg-[#DBEAFE] overflow-hidden mt-8">
              <motion.div
                initial={{ scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={{ duration: SPLASH_DURATION_MS / 1000, ease: "linear" }}
                className="h-full w-full origin-left rounded-full bg-gradient-to-r from-[#38BDF8] via-[#2563EB] to-[#F59E0B]"
              />
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
