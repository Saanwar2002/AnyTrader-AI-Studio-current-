import React, { useState, useEffect, useRef, useCallback } from "react";
import { ChevronLeft, ChevronRight, X, Maximize2, Camera } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/src/lib/utils";
import type { PortfolioMediaItem } from "@/src/lib/profileOfferingsAndBadges";

interface PortfolioLightboxModalProps {
  isOpen: boolean;
  items: PortfolioMediaItem[];
  initialIndex?: number;
  traderName?: string;
  onClose: () => void;
}

export function PortfolioLightboxModal({
  isOpen,
  items,
  initialIndex = 0,
  traderName,
  onClose,
}: PortfolioLightboxModalProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const touchStartXRef = useRef<number | null>(null);
  const thumbRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!isOpen) return;
    const clamped = Math.max(0, Math.min(initialIndex, Math.max(0, items.length - 1)));
    setActiveIndex(clamped);
  }, [isOpen, initialIndex, items.length]);

  // Keep index valid if items update live while lightbox is open
  useEffect(() => {
    if (items.length === 0) return;
    if (activeIndex >= items.length) {
      setActiveIndex(items.length - 1);
    }
  }, [items.length, activeIndex]);

  const goPrev = useCallback(() => {
    if (items.length <= 1) return;
    setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
  }, [items.length]);

  const goNext = useCallback(() => {
    if (items.length <= 1) return;
    setActiveIndex((prev) => (prev + 1) % items.length);
  }, [items.length]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") goPrev();
      else if (e.key === "ArrowRight") goNext();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose, goPrev, goNext]);

  useEffect(() => {
    const activeThumb = thumbRefs.current[activeIndex];
    if (activeThumb) {
      activeThumb.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  }, [activeIndex, isOpen]);

  const currentItem = items[activeIndex];

  return (
    <AnimatePresence>
      {isOpen && items.length > 0 && currentItem && (
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center p-2.5 sm:p-4 bg-black/85 backdrop-blur-sm"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label={`${traderName || "Trader"} Work Portfolio Viewer`}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.16 }}
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-3xl w-full bg-white rounded-2xl sm:rounded-3xl border border-black overflow-hidden shadow-2xl flex flex-col max-h-[92vh]"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-black bg-white shrink-0">
              <div className="min-w-0 flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-orange-50 border border-black flex items-center justify-center shrink-0">
                  <Camera className="w-3.5 h-3.5 text-black" />
                </span>
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-black text-black truncate leading-tight">
                    {traderName ? `${traderName} — Work Gallery` : currentItem.title || "Work Gallery"}
                  </p>
                  <p className="text-[10px] font-bold text-black/75 leading-tight">
                    Photo {activeIndex + 1} of {items.length}
                    {currentItem.isCover ? " · Cover" : ""}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close gallery viewer"
                className="min-h-0 min-w-0 w-8 h-8 rounded-lg border border-black bg-white hover:bg-slate-100 text-black flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Swipeable Stage */}
            <div
              className="relative bg-slate-950 flex items-center justify-center flex-1 min-h-[240px] max-h-[62vh] overflow-hidden select-none"
              onTouchStart={(e) => {
                touchStartXRef.current = e.touches[0]?.clientX ?? null;
              }}
              onTouchEnd={(e) => {
                if (touchStartXRef.current === null) return;
                const delta = (e.changedTouches[0]?.clientX ?? 0) - touchStartXRef.current;
                touchStartXRef.current = null;
                if (Math.abs(delta) > 40) {
                  if (delta < 0) goNext();
                  else goPrev();
                }
              }}
            >
              <img
                key={currentItem.url}
                src={currentItem.url}
                alt={currentItem.title || `Portfolio photo ${activeIndex + 1}`}
                className="max-h-[62vh] w-full object-contain"
                referrerPolicy="no-referrer"
              />

              {items.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={goPrev}
                    aria-label="Previous photo"
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 min-h-0 min-w-0 w-9 h-9 rounded-full bg-white/95 hover:bg-white border border-black text-black flex items-center justify-center shadow-md cursor-pointer active:scale-95 transition-transform"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={goNext}
                    aria-label="Next photo"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 min-h-0 min-w-0 w-9 h-9 rounded-full bg-white/95 hover:bg-white border border-black text-black flex items-center justify-center shadow-md cursor-pointer active:scale-95 transition-transform"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </>
              )}

              <div className="absolute bottom-2.5 right-2.5 px-2.5 py-0.5 rounded-lg bg-black/80 border border-white/25 text-white text-[11px] font-black">
                {activeIndex + 1} / {items.length}
              </div>
            </div>

            {/* Optional Description */}
            {currentItem.description && (
              <div className="px-4 py-2.5 border-t border-black bg-white shrink-0">
                <p className="text-xs font-semibold text-black leading-snug">
                  {currentItem.description}
                </p>
              </div>
            )}

            {/* Slim Thumbnail Jump Strip */}
            {items.length > 1 && (
              <div className="px-3 py-2.5 border-t border-black bg-slate-50 shrink-0">
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  {items.map((item, idx) => (
                    <button
                      key={item.id}
                      ref={(el) => {
                        thumbRefs.current[idx] = el;
                      }}
                      type="button"
                      onClick={() => setActiveIndex(idx)}
                      aria-label={`View photo ${idx + 1}`}
                      className={cn(
                        "min-h-0 min-w-0 w-12 h-12 rounded-lg overflow-hidden border shrink-0 transition-all cursor-pointer p-0",
                        idx === activeIndex
                          ? "border-black ring-2 ring-blue-600 opacity-100"
                          : "border-black/40 opacity-65 hover:opacity-100"
                      )}
                    >
                      <img
                        src={item.url}
                        alt={item.title || `Thumbnail ${idx + 1}`}
                        className="w-full h-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

interface PortfolioShowcaseCarouselProps {
  items: PortfolioMediaItem[];
  traderName?: string;
  variant?: "main" | "midi";
  className?: string;
}

/**
 * Option A Clutter-Free Portfolio Showcase Carousel:
 * - Single fixed-height swipeable showcase + slim thumbnail strip underneath
 * - Keeps Main Profile & Midi Preview Cards tidy whether the trader has 1 or 20 photos
 * - Tapping any slide opens the shared fullscreen swipeable PortfolioLightboxModal
 */
export default function PortfolioShowcaseCarousel({
  items,
  traderName,
  variant = "main",
  className,
}: PortfolioShowcaseCarouselProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const touchStartXRef = useRef<number | null>(null);
  const thumbRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Keep activeIndex in bounds whenever live updates add/remove/replace photos
  useEffect(() => {
    if (items.length === 0) {
      setActiveIndex(0);
      setLightboxOpen(false);
      return;
    }
    if (activeIndex >= items.length) {
      setActiveIndex(items.length - 1);
    }
  }, [items.length, activeIndex]);

  useEffect(() => {
    const el = thumbRefs.current[activeIndex];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  }, [activeIndex]);

  if (!items || items.length === 0) return null;

  const safeIndex = Math.min(activeIndex, items.length - 1);
  const activeItem = items[safeIndex];
  const isMidi = variant === "midi";

  const goPrev = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (items.length <= 1) return;
    setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
  };

  const goNext = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (items.length <= 1) return;
    setActiveIndex((prev) => (prev + 1) % items.length);
  };

  return (
    <div className={cn("w-full min-w-0 space-y-2", className)}>
      {/* Fixed-Height Swipeable Showcase Stage */}
      <div
        className={cn(
          "relative w-full rounded-2xl overflow-hidden border border-black bg-slate-950 select-none group",
          isMidi ? "h-40 sm:h-44" : "h-56 sm:h-72"
        )}
        onTouchStart={(e) => {
          touchStartXRef.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          if (touchStartXRef.current === null) return;
          const delta = (e.changedTouches[0]?.clientX ?? 0) - touchStartXRef.current;
          touchStartXRef.current = null;
          if (Math.abs(delta) > 36) {
            if (delta < 0) goNext();
            else goPrev();
          }
        }}
      >
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          aria-label={`Inspect photo ${safeIndex + 1} of ${items.length} full size`}
          className="w-full h-full min-h-0 min-w-0 p-0 block cursor-pointer focus:outline-none"
        >
          <img
            src={activeItem.url}
            alt={activeItem.title || `Work photo ${safeIndex + 1}`}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
            referrerPolicy="no-referrer"
          />
        </button>

        {/* Top-left Cover / Caption pill */}
        <div className="absolute top-2 left-2 flex items-center gap-1.5 pointer-events-none">
          {safeIndex === 0 && (
            <span className="px-2 py-0.5 rounded-md bg-white/95 border border-black text-[10px] font-black text-black uppercase tracking-wide shadow-xs">
              Cover
            </span>
          )}
        </div>

        {/* Top-right Counter & Fullscreen cue */}
        <button
          type="button"
          onClick={() => setLightboxOpen(true)}
          className="absolute top-2 right-2 min-h-0 min-w-0 px-2 py-1 rounded-lg bg-black/80 hover:bg-black border border-white/25 text-white text-[10px] font-black flex items-center gap-1 shadow-xs cursor-pointer"
          aria-label="Open fullscreen gallery"
        >
          <span>
            {safeIndex + 1} / {items.length}
          </span>
          <Maximize2 className="w-3 h-3 shrink-0" />
        </button>

        {/* Prev / Next Controls */}
        {items.length > 1 && (
          <>
            <button
              type="button"
              onClick={goPrev}
              aria-label="Previous work photo"
              className="absolute left-2 top-1/2 -translate-y-1/2 min-h-0 min-w-0 w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-white/95 hover:bg-white border border-black text-black flex items-center justify-center shadow-sm cursor-pointer active:scale-95 transition-transform"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={goNext}
              aria-label="Next work photo"
              className="absolute right-2 top-1/2 -translate-y-1/2 min-h-0 min-w-0 w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-white/95 hover:bg-white border border-black text-black flex items-center justify-center shadow-sm cursor-pointer active:scale-95 transition-transform"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </>
        )}

        {/* Subtle bottom caption bar when a structured item has description */}
        {activeItem.description && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-3 pt-5 pb-2 pointer-events-none">
            <p className="text-white text-[11px] font-bold line-clamp-1">{activeItem.title}</p>
            <p className="text-white/85 text-[10px] line-clamp-1">{activeItem.description}</p>
          </div>
        )}
      </div>

      {/* Slim Thumbnail Strip Underneath (Option A) */}
      {items.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {items.map((item, idx) => (
            <button
              key={item.id}
              ref={(el) => {
                thumbRefs.current[idx] = el;
              }}
              type="button"
              onClick={() => setActiveIndex(idx)}
              aria-label={`Select work photo ${idx + 1}`}
              className={cn(
                "min-h-0 min-w-0 rounded-lg overflow-hidden border shrink-0 transition-all cursor-pointer p-0 relative",
                isMidi ? "w-11 h-11" : "w-13 h-13 sm:w-14 sm:h-14",
                idx === safeIndex
                  ? "border-black ring-2 ring-blue-600 opacity-100"
                  : "border-black/40 opacity-70 hover:opacity-100"
              )}
            >
              <img
                src={item.url}
                alt={item.title || `Work thumbnail ${idx + 1}`}
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            </button>
          ))}
        </div>
      )}

      {/* Shared Fullscreen Swipeable Lightbox */}
      <PortfolioLightboxModal
        isOpen={lightboxOpen}
        items={items}
        initialIndex={safeIndex}
        traderName={traderName}
        onClose={() => setLightboxOpen(false)}
      />
    </div>
  );
}
