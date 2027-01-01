import { Zap, ShieldCheck, Star, CheckCircle2, Clock, BellRing, MapPin } from "lucide-react";
import {
  DEFAULT_EMERGENCY_BOOST_DURATION_HOURS,
  DEFAULT_EMERGENCY_BOOST_EXTRA_RADIUS_MILES,
  DEFAULT_EMERGENCY_BOOST_MAX_RECIPIENTS,
  DEFAULT_EMERGENCY_BOOST_PRICE_GBP,
  DEFAULT_INSTANT_MATCH_PRICE_GBP,
  formatGbpPrice,
} from "@/src/lib/paidAddonPricing";

export interface InstantMatchCopyOptions {
  priceGbp?: number;
  maxAttempts?: number;
  attemptIntervalSeconds?: number;
}

export interface EmergencyBoostCopyOptions {
  priceGbp?: number;
  durationHours?: number;
  maxRecipients?: number;
  extraRadiusMiles?: number;
}

export const getInstantMatchCopy = (
  category: string,
  options?: InstantMatchCopyOptions
) => {
  const highUrgency = [
    "plumbing",
    "heating",
    "boiler",
    "locksmith",
    "electrician",
    "electrical",
    "gas",
    "drainage",
    "roofing",
    "appliance",
    "glazing",
    "plumber",
    "leak",
    "fault",
    "security",
  ];
  const highValue = [
    "building",
    "kitchen",
    "bathroom",
    "extension",
    "carpentry",
    "renewable",
    "builder",
    "conversion",
    "refit",
    "loft",
  ];

  const safeCategory = String(category || "").toLowerCase();
  const price =
    typeof options?.priceGbp === "number" && Number.isFinite(options.priceGbp) && options.priceGbp > 0
      ? options.priceGbp
      : DEFAULT_INSTANT_MATCH_PRICE_GBP;
  const maxAttempts =
    typeof options?.maxAttempts === "number" && options.maxAttempts > 0
      ? Math.floor(options.maxAttempts)
      : 10;
  const intervalSec =
    typeof options?.attemptIntervalSeconds === "number" && options.attemptIntervalSeconds > 0
      ? Math.floor(options.attemptIntervalSeconds)
      : 60;

  const formattedPrice = formatGbpPrice(price);
  const shortSummary = `Live 1-to-1 specialist dispatch in ${intervalSec}s rounds (up to ${maxAttempts} pros) • Preset call-out & hourly rate • 4-digit Arrival PIN • 100% auto-refund if no pro accepts.`;

  if (highUrgency.some((c) => safeCategory.includes(c))) {
    return {
      price,
      formattedPrice,
      title: "Immediate Rescue Dispatch",
      shortSummary,
      desc: `We sequentially ring up to ${maxAttempts} opted-in, verified local specialists (${intervalSec}s each) via live full-screen takeover alert, Push, and instant SMS. The first pro to accept is booked immediately at their preset call-out and hourly rate with a 4-digit Arrival PIN. If no specialist accepts, your ${formattedPrice} fee is automatically refunded 100% and your job is broadcast to local pros for quotes.`,
      bullets: [
        { text: `Live 1-to-1 ringing dispatch (up to ${maxAttempts} verified pros, ${intervalSec}s each)`, icon: Zap, color: "text-amber-600" },
        { text: "Instant booking at preset Call-Out & Hourly Rate + 4-digit Arrival PIN", icon: CheckCircle2, color: "text-amber-600" },
        { text: `100% automatic ${formattedPrice} refund + local quote fallback if unmatched`, icon: ShieldCheck, color: "text-amber-600" },
      ],
    };
  }

  if (highValue.some((c) => safeCategory.includes(c))) {
    return {
      price,
      formattedPrice,
      title: "Instant Specialist Dispatch",
      shortSummary,
      desc: `Skip waiting for quotes. We sequentially alert up to ${maxAttempts} verified local specialists (${intervalSec}s each) via live takeover modal, Push, and instant SMS until one accepts at their published rates with a 4-digit Arrival PIN—backed by a 100% automatic ${formattedPrice} refund if nobody accepts.`,
      bullets: [
        { text: `Sequential live dispatch to up to ${maxAttempts} vetted local specialists`, icon: Star, color: "text-amber-600" },
        { text: "Transparent preset Call-Out & Hourly Rate + 4-digit Arrival PIN", icon: CheckCircle2, color: "text-amber-600" },
        { text: `100% automatic ${formattedPrice} refund if no specialist accepts`, icon: ShieldCheck, color: "text-amber-600" },
      ],
    };
  }

  return {
    price,
    formattedPrice,
    title: "Instant Pro Dispatch",
    shortSummary,
    desc: `Skip quote-waiting. We sequentially alert up to ${maxAttempts} opted-in, verified local pros (${intervalSec}s each) with live full-screen alerts, Push, and instant SMS. First pro to accept books immediately at their published rates with a 4-digit Arrival PIN—or your ${formattedPrice} fee is automatically refunded 100%.`,
    bullets: [
      { text: `Live 1-to-1 dispatch to up to ${maxAttempts} available local pros (${intervalSec}s each)`, icon: Clock, color: "text-amber-600" },
      { text: "Preset Call-Out & Hourly Rate + 4-digit Arrival PIN on acceptance", icon: CheckCircle2, color: "text-amber-600" },
      { text: `100% automatic ${formattedPrice} refund + quote broadcast if unmatched`, icon: ShieldCheck, color: "text-amber-600" },
    ],
  };
};

export const getEmergencyBoostCopy = (options?: EmergencyBoostCopyOptions) => {
  const price =
    typeof options?.priceGbp === "number" && Number.isFinite(options.priceGbp) && options.priceGbp > 0
      ? options.priceGbp
      : DEFAULT_EMERGENCY_BOOST_PRICE_GBP;
  const durationHours =
    typeof options?.durationHours === "number" && options.durationHours > 0
      ? Math.floor(options.durationHours)
      : DEFAULT_EMERGENCY_BOOST_DURATION_HOURS;
  const maxRecipients =
    typeof options?.maxRecipients === "number" && options.maxRecipients > 0
      ? Math.floor(options.maxRecipients)
      : DEFAULT_EMERGENCY_BOOST_MAX_RECIPIENTS;
  const extraRadiusMiles =
    typeof options?.extraRadiusMiles === "number" && options.extraRadiusMiles >= 0
      ? Math.floor(options.extraRadiusMiles)
      : DEFAULT_EMERGENCY_BOOST_EXTRA_RADIUS_MILES;

  const formattedPrice = formatGbpPrice(price);

  return {
    price,
    formattedPrice,
    durationHours,
    maxRecipients,
    extraRadiusMiles,
    title: "Emergency Priority Broadcast",
    shortSummary: `Pinned top of local feeds for ${durationHours}h • Alerts up to ${maxRecipients} local pros (+${extraRadiusMiles} mi wider radius) via instant Push & SMS • Zero quote-delay.`,
    desc: `Your job is pinned at the top of nearby tradespeople's feeds with an Urgent Priority Boost banner for ${durationHours} hours. We bypass standard quote-access delays and immediately alert up to ${maxRecipients} verified local pros (expanding your area by +${extraRadiusMiles} miles) via high-priority Push and immediate SMS.`,
    bullets: [
      { text: `Pinned at the top of local feeds with Priority Boost badge for ${durationHours} hours`, icon: Zap, color: "text-red-600" },
      { text: `Expanded reach: alerts up to ${maxRecipients} local pros (+${extraRadiusMiles} mi wider radius) immediately`, icon: MapPin, color: "text-red-600" },
      { text: "Immediate high-priority Push & SMS alerts to all emergency-available local pros", icon: BellRing, color: "text-red-600" },
    ],
  };
};
