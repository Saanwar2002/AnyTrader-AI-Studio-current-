import React, { useEffect, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Logo, AnyTraderWordmark } from "./Logo";

const SPLASH_DURATION_MS = 2200;

// In-memory per-page-load flag (immune to StrictMode double-init and stale sessionStorage)
let splashDismissedForLoad = false;

export default function SplashScreen({ onFinish }: { onFinish?: () => void }) {
  const [isVisible, setIsVisible] = useState(() => !splashDismissedForLoad);

  useEffect(() => {
    if (!isVisible) {
      if (onFinish) onFinish();
      return;
    }

    const timer = setTimeout(() => {
      splashDismissedForLoad = true;
      setIsVisible(false);
      if (onFinish) onFinish();
    }, SPLASH_DURATION_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [isVisible, onFinish]);

  const handleDismiss = () => {
    splashDismissedForLoad = true;
    setIsVisible(false);
    if (onFinish) onFinish();
  };

  return (
    <AnimatePresence>
      {isVisible && (
        <motion.div
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.35, ease: "easeOut" }}
          onClick={handleDismiss}
          role="dialog"
          aria-label="AnyTrader"
          className="fixed inset-0 z-[99999] bg-white flex flex-col items-center justify-center px-6 select-none cursor-pointer"
        >
          {/* Centered Brand Mark, Wordmark & Slogan */}
          <motion.div
            initial={{ opacity: 0, scale: 0.92, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            className="flex flex-col items-center text-center max-w-sm w-full"
          >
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

            {/* Minimal Auto-Progress Bar */}
            <div className="w-36 h-1 rounded-full bg-[#DBEAFE] overflow-hidden mt-8">
              <motion.div
                initial={{ width: "0%" }}
                animate={{ width: "100%" }}
                transition={{ duration: SPLASH_DURATION_MS / 1000, ease: "easeInOut" }}
                className="h-full rounded-full bg-gradient-to-r from-[#38BDF8] via-[#2563EB] to-[#F59E0B]"
              />
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
