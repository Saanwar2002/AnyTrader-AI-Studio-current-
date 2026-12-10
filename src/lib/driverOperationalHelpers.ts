import { sanitizeExternalUrl } from "./safeExternalUrl.ts";

export type DriverInboxCategory = "rides" | "alerts" | "anytrader";
export type DriverInboxActionTab = "documents" | "earnings" | "jobs" | "home" | null;

export interface DerivedComplianceAlert {
  id: string;
  docType: string;
  docLabel: string;
  severity: "expired" | "expiring" | "rejected";
  daysUntilExpiry: number | null;
  title: string;
  summary: string;
  fullText: string;
  ctaLabel: string;
}

const DOC_LABELS: Record<string, string> = {
  dvla_license: "DVLA Driving License",
  phv_license: "Private Hire License",
  insurance: "Hire & Reward Insurance",
  mot: "MOT Certificate",
  logbook: "V5C Logbook",
};

function parseDateMs(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof (raw as any)?.toMillis === "function") {
    const ms = (raw as any).toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof (raw as any)?.seconds === "number") {
    return (raw as any).seconds * 1000;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const endOfDay = Date.parse(`${trimmed}T23:59:59.999Z`);
      return Number.isFinite(endOfDay) ? endOfDay : null;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Derives truthful compliance alerts from a driver's real Firestore profile (`verificationDocs`
 * and top-level expiry dates). Never invents fake MOT/insurance expiry messages.
 */
export function deriveDriverComplianceAlerts(
  profile: Record<string, any> | null | undefined,
  nowMs: number = Date.now()
): DerivedComplianceAlert[] {
  if (!profile || typeof profile !== "object") return [];

  const alerts: DerivedComplianceAlert[] = [];
  const seenKeys = new Set<string>();

  const pushAlert = (alert: DerivedComplianceAlert) => {
    const key = `${alert.docType.toLowerCase()}::${alert.severity}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    alerts.push(alert);
  };

  const docs = Array.isArray(profile.verificationDocs) ? profile.verificationDocs : [];
  for (const docItem of docs) {
    if (!docItem || typeof docItem !== "object") continue;
    const rawType = String(docItem.type || docItem.id || "document").trim();
    const docLabel = DOC_LABELS[rawType] || String(docItem.name || rawType || "Driver Document");
    const status = String(docItem.status || "").trim().toLowerCase();
    const expiryMs = parseDateMs(docItem.expiryDate ?? docItem.expiresAt);
    const daysLeft =
      expiryMs !== null ? Math.ceil((expiryMs - nowMs) / (1000 * 60 * 60 * 24)) : null;

    if (status === "rejected") {
      const reason = String(docItem.rejectionReason || "Please upload a clearer copy.").trim();
      pushAlert({
        id: `compliance_rejected_${rawType}`,
        docType: rawType,
        docLabel,
        severity: "rejected",
        daysUntilExpiry: daysLeft,
        title: `${docLabel} Rejected`,
        summary: reason,
        fullText: `Your ${docLabel} could not be verified: ${reason} Upload a clear, valid replacement in Vehicle & Docs so your account stays active.`,
        ctaLabel: "Re-Upload Document",
      });
      continue;
    }

    if (status === "expired" || (daysLeft !== null && daysLeft <= 0)) {
      pushAlert({
        id: `compliance_expired_${rawType}`,
        docType: rawType,
        docLabel,
        severity: "expired",
        daysUntilExpiry: daysLeft ?? 0,
        title: `${docLabel} Expired`,
        summary: "Dispatch is paused until a renewed certificate is uploaded and verified.",
        fullText: `Your ${docLabel} has expired. AnyRoller requires valid compliance documents to remain online and receive trip offers. Please upload your renewed document in Vehicle & Docs.`,
        ctaLabel: "Upload Renewal",
      });
    } else if (daysLeft !== null && daysLeft <= 30) {
      pushAlert({
        id: `compliance_expiring_${rawType}`,
        docType: rawType,
        docLabel,
        severity: "expiring",
        daysUntilExpiry: daysLeft,
        title: `${docLabel} Expires in ${daysLeft} ${daysLeft === 1 ? "Day" : "Days"}`,
        summary: "Upload your renewed document before expiry to avoid dispatch interruption.",
        fullText: `Your ${docLabel} is due to expire in ${daysLeft} ${daysLeft === 1 ? "day" : "days"}. Upload your renewed certificate in Vehicle & Docs ahead of expiry so your driver account is not paused.`,
        ctaLabel: `Renew ${docLabel}`,
      });
    }
  }

  // Also check top-level expiry dates if not already covered by verificationDocs
  const directChecks: Array<{ type: string; label: string; raw: unknown }> = [
    {
      type: "insurance",
      label: "Hire & Reward Insurance",
      raw: profile.insurance?.expiryDate ?? profile.insuranceExpiry,
    },
    { type: "mot", label: "MOT Certificate", raw: profile.motExpiry ?? profile.motExpiryDate },
    {
      type: "phv_license",
      label: "Private Hire License",
      raw: profile.phvLicenseExpiry ?? profile.phvBadgeExpiry ?? profile.pcoLicenseExpiry,
    },
    {
      type: "dvla_license",
      label: "DVLA Driving License",
      raw: profile.dvlaLicenseExpiry ?? profile.drivingLicenseExpiry,
    },
  ];

  for (const check of directChecks) {
    const expiryMs = parseDateMs(check.raw);
    if (expiryMs === null) continue;
    const daysLeft = Math.ceil((expiryMs - nowMs) / (1000 * 60 * 60 * 24));
    if (daysLeft <= 0) {
      pushAlert({
        id: `compliance_expired_${check.type}`,
        docType: check.type,
        docLabel: check.label,
        severity: "expired",
        daysUntilExpiry: daysLeft,
        title: `${check.label} Expired`,
        summary: "Dispatch is paused until a renewed certificate is uploaded and verified.",
        fullText: `Your ${check.label} has expired. Upload your renewed document in Vehicle & Docs to restore full dispatch eligibility.`,
        ctaLabel: "Upload Renewal",
      });
    } else if (daysLeft <= 30) {
      pushAlert({
        id: `compliance_expiring_${check.type}`,
        docType: check.type,
        docLabel: check.label,
        severity: "expiring",
        daysUntilExpiry: daysLeft,
        title: `${check.label} Expires in ${daysLeft} ${daysLeft === 1 ? "Day" : "Days"}`,
        summary: "Upload your renewed document before expiry to avoid dispatch interruption.",
        fullText: `Your ${check.label} expires in ${daysLeft} ${daysLeft === 1 ? "day" : "days"}. Upload your replacement certificate in Vehicle & Docs before expiry.`,
        ctaLabel: `Renew ${check.label}`,
      });
    }
  }

  const order = { expired: 0, rejected: 1, expiring: 2 };
  return alerts.sort((a, b) => order[a.severity] - order[b.severity]);
}

export function categorizeDriverNotification(notif: Record<string, any>): {
  category: DriverInboxCategory;
  actionTab: DriverInboxActionTab;
  actionLabel: string | null;
} {
  const rawType = String(notif?.type || notif?.category || "").toLowerCase();
  const title = String(notif?.title || "").toLowerCase();
  const body = String(notif?.body || notif?.message || notif?.desc || "").toLowerCase();
  const combined = `${rawType} ${title} ${body}`;

  if (
    rawType.includes("doc") ||
    rawType.includes("compliance") ||
    rawType.includes("insurance") ||
    combined.includes("document") ||
    combined.includes("mot ") ||
    combined.includes("licence") ||
    combined.includes("license")
  ) {
    return { category: "alerts", actionTab: "documents", actionLabel: "Open Vehicle & Docs" };
  }

  if (
    rawType.includes("payout") ||
    rawType.includes("earning") ||
    rawType.includes("settlement") ||
    rawType.includes("stripe") ||
    rawType.includes("tip") ||
    combined.includes("payout") ||
    combined.includes("platform fee")
  ) {
    return { category: "alerts", actionTab: "earnings", actionLabel: "View Earnings" };
  }

  if (
    rawType.includes("job") ||
    rawType.includes("quote") ||
    rawType.includes("trade") ||
    rawType.includes("anytrader") ||
    rawType.includes("milestone")
  ) {
    return { category: "anytrader", actionTab: null, actionLabel: null };
  }

  if (
    rawType.includes("ride") ||
    rawType.includes("trip") ||
    rawType.includes("chat") ||
    rawType.includes("passenger") ||
    rawType.includes("driver") ||
    notif?.rideId
  ) {
    return { category: "rides", actionTab: "home", actionLabel: "Open Driver Terminal" };
  }

  return { category: "alerts", actionTab: null, actionLabel: null };
}

export interface HourlyActivityBucket {
  name: string;
  trips: number;
  demandScore: number;
}

export interface DriverAnalyticsSnapshot {
  hasCompletedTrips: boolean;
  hasAnyMetricData: boolean;
  completedTrips: number;
  ratingValue: number | null;
  ratingLabel: string;
  acceptancePct: number | null;
  acceptanceLabel: string;
  cancellationPct: number | null;
  cancellationLabel: string;
  avgResponseSeconds: number | null;
  responseTimeLabel: string;
  onlineHoursToday: number;
  todayEarningsGbp: number;
  hourlyBuckets: HourlyActivityBucket[];
  tierHeadline: string;
  tierSubtext: string;
  isTopPerformer: boolean;
}

const HOUR_SLOTS: Array<{ label: string; startHour: number; endHour: number }> = [
  { label: "6am", startHour: 5, endHour: 8 },
  { label: "9am", startHour: 8, endHour: 11 },
  { label: "12pm", startHour: 11, endHour: 14 },
  { label: "3pm", startHour: 14, endHour: 17 },
  { label: "6pm", startHour: 17, endHour: 20 },
  { label: "9pm", startHour: 20, endHour: 23 },
  { label: "12am", startHour: 23, endHour: 29 }, // wraps 23:00-04:59
];

function parsePercentNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    // Convert decimal 0..1 ratios only when explicitly fractional < 1 and > 0? Wait: server stores 0-100 percentages.
    return Math.min(100, Math.max(0, Math.round(raw)));
  }
  if (typeof raw === "string") {
    const cleaned = raw.replace(/%/g, "").trim();
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      return Math.min(100, Math.max(0, Math.round(parsed)));
    }
  }
  return null;
}

/**
 * Resolves truthful operational analytics exclusively from `driver_metrics/{uid}`,
 * `users/{uid}`, and real completed `ride_requests` — never fabricating fake KPIs
 * (`4.92`, `94%`, `2%`, `8s`) or unearned `"Top 15% Earner"` callouts.
 */
export function resolveDriverAnalyticsSnapshot(params: {
  metricsDoc: Record<string, any> | null | undefined;
  profile: Record<string, any> | null | undefined;
  completedRides: Array<Record<string, any>>;
  liveDemandZones?: Array<{ intensity?: string; surgeMultiplier?: number }>;
  todayIsoDate?: string;
}): DriverAnalyticsSnapshot {
  const { metricsDoc, profile, completedRides, liveDemandZones = [] } = params;
  const today = params.todayIsoDate || new Date().toISOString().split("T")[0];

  const metricsTrips = Number(metricsDoc?.completedTrips ?? metricsDoc?.totalTrips ?? 0);
  const profileTrips = Number(profile?.totalRides ?? profile?.completedRides ?? 0);
  const completedTrips = Math.max(
    Array.isArray(completedRides) ? completedRides.length : 0,
    Number.isFinite(metricsTrips) ? metricsTrips : 0,
    Number.isFinite(profileTrips) ? profileTrips : 0
  );

  const hasCompletedTrips = completedTrips > 0;

  // Rating: only show when driver actually has ratings or completed trips with a numeric rating
  const ratingCount = Number(profile?.ratingCount ?? profile?.driverReviewCount ?? metricsDoc?.ratingCount ?? 0);
  const rawRating = Number(metricsDoc?.rating ?? profile?.driverRating ?? profile?.rating);
  const ratingValue =
    Number.isFinite(rawRating) && rawRating >= 1 && rawRating <= 5 && (hasCompletedTrips || ratingCount > 0)
      ? Math.round(rawRating * 100) / 100
      : null;

  // Acceptance rate: compute from offersAccepted / offersReceived if present, else explicit numeric field
  let acceptancePct: number | null = null;
  const offersReceived = Number(metricsDoc?.offersReceived ?? 0);
  const offersAccepted = Number(metricsDoc?.offersAccepted ?? 0);
  if (Number.isFinite(offersReceived) && offersReceived > 0 && Number.isFinite(offersAccepted)) {
    acceptancePct = Math.min(100, Math.max(0, Math.round((offersAccepted / offersReceived) * 100)));
  } else {
    acceptancePct =
      parsePercentNumber(metricsDoc?.acceptanceRate) ??
      (hasCompletedTrips ? parsePercentNumber(profile?.acceptanceRate) : null);
  }

  // Cancellation rate: compute from driverCancellations / (completedTrips + driverCancellations) if present
  let cancellationPct: number | null = null;
  const driverCancels = Number(metricsDoc?.driverCancellations ?? metricsDoc?.cancellations ?? NaN);
  if (Number.isFinite(driverCancels) && (completedTrips + driverCancels) > 0) {
    cancellationPct = Math.min(
      100,
      Math.max(0, Math.round((driverCancels / (completedTrips + driverCancels)) * 100))
    );
  } else {
    cancellationPct =
      parsePercentNumber(metricsDoc?.cancellationRate) ??
      (hasCompletedTrips ? parsePercentNumber(profile?.cancellationRate) : null);
  }

  // Avg response time
  const rawResp = Number(metricsDoc?.avgResponseTimeSeconds ?? metricsDoc?.avgResponseTime);
  const avgResponseSeconds =
    Number.isFinite(rawResp) && rawResp > 0 ? Math.round(rawResp) : null;

  const isSameDay = metricsDoc?.date === today;
  const onlineSecondsToday =
    isSameDay && Number.isFinite(Number(metricsDoc?.onlineSecondsToday))
      ? Math.max(0, Number(metricsDoc?.onlineSecondsToday))
      : 0;
  const onlineHoursToday = Math.round((onlineSecondsToday / 3600) * 10) / 10;
  const todayEarningsGbp =
    isSameDay && Number.isFinite(Number(metricsDoc?.dailyEarnings))
      ? Math.max(0, Number(metricsDoc?.dailyEarnings))
      : 0;

  // Hourly distribution strictly from real completed rides
  const tripCountsBySlot = HOUR_SLOTS.map(() => 0);
  for (const ride of completedRides || []) {
    const ms = parseDateMs(ride?.completedAt ?? ride?.createdAt);
    if (ms === null) continue;
    const hr = new Date(ms).getHours();
    const normalizedHr = hr < 5 ? hr + 24 : hr;
    const slotIdx = HOUR_SLOTS.findIndex(
      (s) => normalizedHr >= s.startHour && normalizedHr < s.endHour
    );
    if (slotIdx >= 0) {
      tripCountsBySlot[slotIdx] += 1;
    }
  }

  const maxLiveDemandScore = liveDemandZones.reduce((acc, z) => {
    const intensityScore =
      z.intensity === "high" ? 90 : z.intensity === "medium" ? 60 : 30;
    return Math.max(acc, intensityScore);
  }, 0);

  const hourlyBuckets: HourlyActivityBucket[] = HOUR_SLOTS.map((slot, idx) => ({
    name: slot.label,
    trips: tripCountsBySlot[idx],
    demandScore: tripCountsBySlot[idx] > 0 ? tripCountsBySlot[idx] : 0,
  }));

  const hasAnyMetricData =
    hasCompletedTrips ||
    ratingValue !== null ||
    acceptancePct !== null ||
    cancellationPct !== null ||
    avgResponseSeconds !== null ||
    onlineSecondsToday > 0;

  const isTopPerformer =
    completedTrips >= 10 &&
    (ratingValue === null || ratingValue >= 4.8) &&
    (acceptancePct === null || acceptancePct >= 85) &&
    (cancellationPct === null || cancellationPct <= 5);

  let tierHeadline = "No completed trips yet";
  let tierSubtext =
    "Go online and complete your first trips to unlock live acceptance, response, and peak-hour insights.";

  if (isTopPerformer) {
    tierHeadline = "High-Reliability Driver";
    tierSubtext = `${completedTrips} completed trips with strong reliability metrics in your live account.`;
  } else if (hasCompletedTrips) {
    tierHeadline = `${completedTrips} Completed ${completedTrips === 1 ? "Trip" : "Trips"} Tracked`;
    tierSubtext =
      maxLiveDemandScore > 0
        ? "Live demand zones are active nearby — check peak hours below."
        : "Your operational metrics update automatically after every trip and online session.";
  }

  return {
    hasCompletedTrips,
    hasAnyMetricData,
    completedTrips,
    ratingValue,
    ratingLabel: ratingValue !== null ? ratingValue.toFixed(2) : "—",
    acceptancePct,
    acceptanceLabel: acceptancePct !== null ? `${acceptancePct}%` : "—",
    cancellationPct,
    cancellationLabel: cancellationPct !== null ? `${cancellationPct}%` : "—",
    avgResponseSeconds,
    responseTimeLabel: avgResponseSeconds !== null ? `${avgResponseSeconds}s` : "—",
    onlineHoursToday,
    todayEarningsGbp,
    hourlyBuckets,
    tierHeadline,
    tierSubtext,
    isTopPerformer,
  };
}

export function buildExternalNavigationUrl(params: {
  navApp?: string | null;
  rideState: string;
  activeRide: Record<string, any> | null | undefined;
  currentLegIndex?: number;
}): { navApp: string; url: string } | null {
  const { activeRide, rideState } = params;
  if (!activeRide) return null;

  const navApp = String(params.navApp || "Google Maps").trim() || "Google Maps";
  const destLat = Number(rideState === "en_route_pickup" ? activeRide.pickupLat : activeRide.dropoffLat);
  const destLng = Number(rideState === "en_route_pickup" ? activeRide.pickupLng : activeRide.dropoffLng);

  if (!Number.isFinite(destLat) || !Number.isFinite(destLng) || (destLat === 0 && destLng === 0)) {
    return null;
  }

  let rawUrl = "";
  if (navApp === "Waze") {
    rawUrl = `https://waze.com/ul?ll=${destLat},${destLng}&navigate=yes`;
  } else if (navApp === "Apple Maps") {
    rawUrl = `https://maps.apple.com/?daddr=${destLat},${destLng}&dirflg=d`;
  } else {
    rawUrl = "https://www.google.com/maps/dir/?api=1";
    if (rideState === "en_route_pickup") {
      rawUrl += `&destination=${destLat},${destLng}`;
    } else if (rideState === "in_progress") {
      rawUrl += `&destination=${destLat},${destLng}`;
      const legIndex = Number(params.currentLegIndex ?? 0);
      if (Array.isArray(activeRide.stops) && activeRide.stops.length > 0 && legIndex < activeRide.stops.length) {
        const remainingStops = activeRide.stops.slice(legIndex);
        const waypoints = remainingStops
          .map((stop: any) =>
            stop?.coords && Number.isFinite(Number(stop.coords.lat)) && Number.isFinite(Number(stop.coords.lng))
              ? `${Number(stop.coords.lat)},${Number(stop.coords.lng)}`
              : ""
          )
          .filter(Boolean)
          .join("|");
        if (waypoints) {
          rawUrl += `&waypoints=${encodeURIComponent(waypoints)}`;
        }
      }
    } else {
      return null;
    }
    rawUrl += "&travelmode=driving";
  }

  const safeUrl = sanitizeExternalUrl(rawUrl);
  if (!safeUrl) return null;
  return { navApp, url: safeUrl };
}
