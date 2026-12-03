import React from "react";

interface LogoProps {
  className?: string;
  size?: number;
  showWordmark?: boolean;
  theme?: "light" | "dark";
  wordmarkClassName?: string;
}

export function AnyTraderWordmark({
  theme = "light",
  className = "text-xl",
}: {
  theme?: "light" | "dark";
  className?: string;
}) {
  return (
    <span
      className={`font-display font-black tracking-tight leading-none select-none inline-flex items-baseline ${className}`}
    >
      <span className={theme === "dark" ? "text-white" : "text-[#0F294A]"}>Any</span>
      <span className={theme === "dark" ? "text-[#7DD3FC]" : "text-[#2563EB]"}>Trader</span>
    </span>
  );
}

export function Logo({
  className = "",
  size = 36,
  showWordmark = false,
  theme = "light",
  wordmarkClassName = "text-xl",
}: LogoProps) {
  const icon = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={showWordmark ? "shrink-0" : `shrink-0 ${className}`.trim()}
      aria-label="AnyTrader"
      role="img"
    >
      {/* Bright Sky Blue Tile (Option B) */}
      <rect
        x="2"
        y="2"
        width="96"
        height="96"
        rx="22"
        fill="#7DD3FC"
        stroke="#38BDF8"
        strokeWidth="2.5"
      />

      {/* Crisp Pure White Symmetrical Pitched Roofline */}
      <path
        d="M21 46 L50 20 L79 46"
        stroke="#FFFFFF"
        strokeWidth="7.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Vivid Cobalt Blue House Body with negative-space clearance above spanner jaw */}
      <path
        d="M31 42 L50 25.5 L69 42 V58.5 C64 59.2 59.8 61.8 57.2 65.5 H33.5 C32.1 65.5 31 64.4 31 63 Z"
        fill="#1D4ED8"
      />

      {/* Optically Centered House Window */}
      <rect x="44.5" y="38.5" width="11" height="10" rx="2.2" fill="#FFFFFF" />

      {/* Warm Amber Horizontal Open-End Trade Spanner */}
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M26 70.5 H59.5 C61.8 65.8 66.8 62.8 72.4 63.4 C76.1 63.8 79.3 65.8 81.2 68.7 C81.6 69.3 81.2 70.1 80.5 70.1 H72.5 L69.5 74.8 L72.5 79.5 H80.5 C81.2 79.5 81.6 80.3 81.2 80.9 C79.3 83.8 76.1 85.8 72.4 86.2 C66.8 86.8 61.8 83.8 59.5 79.1 H26 C23.6 79.1 21.7 77.2 21.7 74.8 C21.7 72.4 23.6 70.5 26 70.5 Z"
        fill="#F59E0B"
      />
    </svg>
  );

  if (!showWordmark) {
    return icon;
  }

  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`.trim()}>
      {icon}
      <AnyTraderWordmark theme={theme} className={wordmarkClassName} />
    </span>
  );
}
