import { db, collection, query, where, limit, getDocs, doc, updateDoc, sendNotification } from "../firebase";
import {
  isOpenJobStatus,
  isProfileAcceptingNewWork,
  PUBLIC_OPEN_JOB_STATUSES,
} from "../lib/marketplaceContracts";
import { isTradeProviderAccount } from "../lib/accountRoles";
import {
  evaluateCategoryAlignment,
  evaluateCertificationEligibility,
  evaluateGeographicFit,
  extractJobPostcode,
  extractTraderCategories,
  hasExclusiveLeadAccess,
  isTraderInQuietHours,
  isWithinExclusiveWindow,
  parseTimestampToMs,
} from "../lib/unifiedJobMatching";
import { getCategoryMetadata } from "../lib/fuzzyMatch";
import { categoryRegistry } from "./categoryRegistrySync";

export type MatchNotificationSchedule = "every_5_hours" | "morning_8am" | "afternoon_2pm" | "silent_in_app_only";

export interface TraderMatchNotificationSettings {
  schedule: MatchNotificationSchedule;
  radiusMiles: number; // e.g. 5, 10, 15, 25, 50
  bypassEmergency: boolean; // default true
  soundEnabled: boolean; // default true unless silent
  lastCheckedAt?: number;
  lastNotifiedAt?: number;
  notifiedEmergencyJobIds?: string[];
}

export const DEFAULT_NOTIFICATION_SETTINGS: TraderMatchNotificationSettings = {
  schedule: "every_5_hours",
  radiusMiles: 25,
  bypassEmergency: true,
  soundEnabled: true,
};

const MAX_QUOTES_PER_OPEN_JOB = 5;
const MAX_TRACKED_EMERGENCY_IDS = 40;
const MIN_CHECK_COOLDOWN_MS = 60_000;

// In-memory concurrency lock & session dedup to prevent focus/visibilitychange/mount duplicate bursts
const inFlightChecksByUid = new Map<string, Promise<{ matchedCount: number; notified: boolean; topJobs: any[] }>>();
const lastClientCheckAtByUid = new Map<string, number>();
const sessionNotifiedEmergencyByUid = new Map<string, Set<string>>();

export function resetTraderMatchNotificationRuntimeState(): void {
  inFlightChecksByUid.clear();
  lastClientCheckAtByUid.clear();
  sessionNotifiedEmergencyByUid.clear();
}

export function isExclusiveGatingEnabled(sysConfig?: any): boolean {
  if (!sysConfig) return true;
  if (sysConfig.paywallEnabled === false) return false;
  if (sysConfig.paidAddons?.exclusiveLeads?.enabled === false) return false;
  return true;
}

/**
 * Checks if the current time window aligns with the trader's schedule preferences.
 */
export function isScheduleWindowActive(
  schedule: MatchNotificationSchedule,
  lastNotifiedAt?: number,
  nowDate: Date = new Date()
): boolean {
  if (schedule === "silent_in_app_only") {
    return false; // Does not trigger OS system/sound banner
  }

  const currentHour = nowDate.getHours();
  const nowMs = nowDate.getTime();
  const lastTime = lastNotifiedAt || 0;
  const hoursSinceLast = (nowMs - lastTime) / (1000 * 60 * 60);

  if (schedule === "every_5_hours") {
    return hoursSinceLast >= 5;
  }

  if (schedule === "morning_8am") {
    const isMorning = currentHour >= 8 && currentHour < 12;
    return isMorning && hoursSinceLast >= 12;
  }

  if (schedule === "afternoon_2pm") {
    const isAfternoon = currentHour >= 14 && currentHour < 18;
    return isAfternoon && hoursSinceLast >= 12;
  }

  return false;
}

export interface JobStrictMatchOptions {
  quotedJobIds?: Set<string> | string[];
  sysConfig?: any;
  nowMs?: number;
}

/**
 * Evaluates whether a job strictly matches a trader's trade, services, certifications,
 * Priority Offers exclusive window, quote capacity, and true geodesic/postcode-centroid radius.
 * Works identically on private `/jobs` AND sanitized `/public_job_cards`.
 */
export function isJobStrictMatch(
  job: any,
  traderProfile: any,
  radiusMiles: number = 25,
  options?: JobStrictMatchOptions
): { isMatch: boolean; distance: number; reason: string } {
  if (!job || !traderProfile) {
    return { isMatch: false, distance: 0, reason: "Missing job or trader data" };
  }

  const nowMs = options?.nowMs ?? Date.now();

  // 1. Status Check: Must be open for quotes
  if (!isOpenJobStatus(job.status)) {
    return { isMatch: false, distance: 0, reason: "Job is not open" };
  }

  // 1a. Quote Cap Check: Exclude full jobs that can no longer be quoted
  const quoteCount = Number(job.quoteCount ?? job.quotesCount ?? 0);
  if (Number.isFinite(quoteCount) && quoteCount >= MAX_QUOTES_PER_OPEN_JOB) {
    return { isMatch: false, distance: 0, reason: "Job has reached maximum quotes" };
  }

  // 1b. Direct 1-to-1 private job exclusion unless targeted at this trader
  const targetTrader = job.targetTradespersonId || job.targetTraderId || job.directTraderId;
  if (targetTrader && traderProfile.uid && targetTrader !== traderProfile.uid) {
    return { isMatch: false, distance: 0, reason: "Direct request for another tradesperson" };
  }

  // 1c. Already quoted exclusion
  if (options?.quotedJobIds && job.id) {
    const alreadyQuoted = Array.isArray(options.quotedJobIds)
      ? options.quotedJobIds.includes(job.id)
      : options.quotedJobIds.has(job.id);
    if (alreadyQuoted) {
      return { isMatch: false, distance: 0, reason: "Already quoted by trader" };
    }
  }

  // 1d. Respect Priority Offers exclusive early-access window (when enabled by platform config)
  if (
    isExclusiveGatingEnabled(options?.sysConfig) &&
    isWithinExclusiveWindow(job, nowMs) &&
    !hasExclusiveLeadAccess(traderProfile, nowMs)
  ) {
    return { isMatch: false, distance: 0, reason: "In Priority Offers exclusive window" };
  }

  // 2. Prevent matching or notifying self-posted jobs
  const ownerId = job.homeownerId || job.userId || job.ownerId;
  if (ownerId && traderProfile.uid && ownerId === traderProfile.uid) {
    return { isMatch: false, distance: 0, reason: "Self-posted job" };
  }

  // 3. Strict Trade Category & Subcategory Matching via Unified Engine
  const meta = getCategoryMetadata(job.category || "");
  const reg = categoryRegistry.getCategoryByName(job.category || "");
  const categorySynonyms = Array.from(new Set([...(meta?.synonyms || []), ...(reg?.synonyms || [])]));

  const catAlign = evaluateCategoryAlignment(traderProfile, job, {
    mode: "strict",
    categorySynonyms,
  });

  if (!catAlign.matched) {
    return { isMatch: false, distance: 0, reason: "Category mismatch" };
  }

  // 3b. Regulated Certification Gate
  const certCheck = evaluateCertificationEligibility(traderProfile, job);
  if (!certCheck.eligible) {
    return {
      isMatch: false,
      distance: 0,
      reason: certCheck.reason || "Regulated certification required",
    };
  }

  // 4. Unified Geodesic + UK Postcode-Centroid Distance Radius Check (works on public_job_cards.postcodeArea!)
  const geo = evaluateGeographicFit(traderProfile, job, {
    overrideRadiusMiles: radiusMiles,
  });

  if (!geo.withinRadius) {
    const distDisplay = geo.distanceMiles !== null ? `${geo.distanceMiles.toFixed(1)}mi` : "unverified";
    return {
      isMatch: false,
      distance: geo.distanceMiles ?? 0,
      reason: `Outside ${radiusMiles}mi radius (${distDisplay})`,
    };
  }

  return {
    isMatch: true,
    distance: geo.distanceMiles ?? 0,
    reason: "Exact trade and area match",
  };
}

/**
 * Shared eligibility filter used by AI Recommended Jobs (including cache re-validation)
 * so self-posted, already-quoted, uncertified, full, or exclusive-locked jobs never appear.
 */
export function filterEligibleRecommendedJobs(
  jobs: any[],
  traderProfile: any,
  options?: {
    quotedJobIds?: Set<string> | string[];
    sysConfig?: any;
    radiusMiles?: number;
    nowMs?: number;
  }
): any[] {
  if (!Array.isArray(jobs) || !traderProfile) return [];
  const effectiveRadius =
    options?.radiusMiles ??
    Number(traderProfile.matchNotificationSettings?.radiusMiles) ??
    Number(traderProfile.serviceRadius) ??
    25;
  const safeRadius = Number.isFinite(effectiveRadius) && effectiveRadius > 0 ? effectiveRadius : 25;

  return jobs.filter((job) => {
    const res = isJobStrictMatch(job, traderProfile, safeRadius, {
      quotedJobIds: options?.quotedJobIds,
      sysConfig: options?.sysConfig,
      nowMs: options?.nowMs,
    });
    return res.isMatch;
  });
}

/**
 * Resolves which newly matched emergency jobs have NOT yet triggered an emergency bypass alert.
 */
export function selectUnnotifiedEmergencyJobs(
  matchedJobs: any[],
  persistedEmergencyIds?: string[],
  sessionEmergencyIds?: Set<string>
): any[] {
  const seen = new Set<string>([
    ...(Array.isArray(persistedEmergencyIds) ? persistedEmergencyIds : []),
    ...(sessionEmergencyIds ? Array.from(sessionEmergencyIds) : []),
  ]);
  return matchedJobs.filter(
    (job) => Boolean(job?.id) && (job.urgency === "emergency" || job.isEmergency === true) && !seen.has(job.id)
  );
}

/**
 * Triggers a native system / Web Push / Local notification if supported
 */
export async function triggerDeviceNotification(params: {
  title: string;
  body: string;
  icon?: string;
  tag?: string;
  data?: any;
  silent?: boolean;
}): Promise<boolean> {
  const { title, body, icon = "/icon.png", tag = "trader-match", data = {}, silent = false } = params;

  if (typeof window !== "undefined" && "Notification" in window) {
    if (Notification.permission === "granted") {
      try {
        if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
          const registration = await navigator.serviceWorker.ready;
          await registration.showNotification(title, {
            body,
            icon,
            badge: "/icon.png",
            tag,
            data: {
              url: "/job-feed",
              openSettings: false,
              ...data,
            },
            silent,
            vibrate: silent ? [] : [100, 50, 100],
            requireInteraction: false,
          } as any);
          return true;
        } else {
          new Notification(title, {
            body,
            icon,
            tag,
            data: { url: "/job-feed", ...data },
            silent,
          });
          return true;
        }
      } catch (e) {
        console.warn("[TraderNotification] Web Notification failed:", e);
      }
    }
  }

  return false;
}

/**
 * Checks for newly matched jobs and delivers either a deduplicated Emergency bypass alert
 * or a periodic batch digest respecting schedule, quiet hours, sound preference, and radius.
 */
export async function checkAndNotifyTraderMatches(
  traderProfile: any,
  options?: {
    forceCheck?: boolean;
    onOpenSettings?: () => void;
    quotedJobIds?: Set<string> | string[];
    sysConfig?: any;
  }
): Promise<{ matchedCount: number; notified: boolean; topJobs: any[] }> {
  if (!traderProfile || !isTradeProviderAccount(traderProfile)) {
    return { matchedCount: 0, notified: false, topJobs: [] };
  }

  if (traderProfile.role === "business" && String(traderProfile.businessLayer || "").toLowerCase() === "properties") {
    return { matchedCount: 0, notified: false, topJobs: [] };
  }

  if (!isProfileAcceptingNewWork(traderProfile)) {
    return { matchedCount: 0, notified: false, topJobs: [] };
  }

  const uid = String(traderProfile.uid || "").trim();
  const force = options?.forceCheck === true;

  // Deduplicate simultaneous calls (e.g. visibilitychange + focus + TradesDashboard mount)
  if (uid && !force) {
    const existingFlight = inFlightChecksByUid.get(uid);
    if (existingFlight) {
      return existingFlight;
    }
    const lastClientCheck = lastClientCheckAtByUid.get(uid) || 0;
    if (Date.now() - lastClientCheck < MIN_CHECK_COOLDOWN_MS) {
      return { matchedCount: 0, notified: false, topJobs: [] };
    }
  }

  const runCheck = async (): Promise<{ matchedCount: number; notified: boolean; topJobs: any[] }> => {
    const nowMs = Date.now();
    if (uid) {
      lastClientCheckAtByUid.set(uid, nowMs);
    }

    const settings: TraderMatchNotificationSettings = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      ...(traderProfile.matchNotificationSettings || {}),
    };

    const lastNotifiedAt = settings.lastNotifiedAt || 0;
    const isPeriodicDue = isScheduleWindowActive(settings.schedule, lastNotifiedAt, new Date(nowMs));

    try {
      const traderCats = extractTraderCategories(traderProfile).slice(0, 10);

      // Scoped bounded query (Firestore allows max 1 `in` clause per query: scope by category when available)
      const q =
        traderCats.length > 0
          ? query(
              collection(db, "public_job_cards"),
              where("category", "in", traderCats),
              limit(100)
            )
          : query(
              collection(db, "public_job_cards"),
              where("status", "in", [...PUBLIC_OPEN_JOB_STATUSES]),
              limit(100)
            );

      const snapshot = await getDocs(q);
      if (snapshot.empty) {
        return { matchedCount: 0, notified: false, topJobs: [] };
      }

      const matchedJobs: any[] = [];
      snapshot.docs.forEach((d) => {
        const job: any = { id: d.id, ...d.data() };
        const evalResult = isJobStrictMatch(job, traderProfile, settings.radiusMiles, {
          quotedJobIds: options?.quotedJobIds,
          sysConfig: options?.sysConfig,
          nowMs,
        });
        if (evalResult.isMatch) {
          matchedJobs.push({ ...job, distanceMiles: evalResult.distance });
        }
      });

      if (matchedJobs.length === 0) {
        return { matchedCount: 0, notified: false, topJobs: [] };
      }

      // Sort by emergency first, then closest distance, then newest (consistent ms timestamps)
      matchedJobs.sort((a, b) => {
        const aEmerg = a.urgency === "emergency" || a.isEmergency === true ? 1 : 0;
        const bEmerg = b.urgency === "emergency" || b.isEmergency === true ? 1 : 0;
        if (aEmerg !== bEmerg) return bEmerg - aEmerg;
        const distA = typeof a.distanceMiles === "number" ? a.distanceMiles : 999;
        const distB = typeof b.distanceMiles === "number" ? b.distanceMiles : 999;
        if (distA !== distB) return distA - distB;
        const timeA = parseTimestampToMs(a.postedDate ?? a.createdAt) || 0;
        const timeB = parseTimestampToMs(b.postedDate ?? b.createdAt) || 0;
        return timeB - timeA;
      });

      const sessionSeen = uid ? sessionNotifiedEmergencyByUid.get(uid) : undefined;
      const newEmergencyJobs = selectUnnotifiedEmergencyJobs(
        matchedJobs,
        settings.notifiedEmergencyJobIds,
        sessionSeen
      );

      const inQuietHours = isTraderInQuietHours(traderProfile);
      const emergencyOptIn = Boolean(
        traderProfile.isAvailableForEmergency === true || traderProfile.isAvailableForInstantMatch === true
      );

      // Only bypass schedule for genuinely NEW (unnotified) emergency jobs — eliminates tab-focus spam!
      const shouldBypass =
        newEmergencyJobs.length > 0 && settings.bypassEmergency && (!inQuietHours || emergencyOptIn);
      const shouldNotify = shouldBypass || (!inQuietHours && isPeriodicDue) || force;

      if (shouldNotify && matchedJobs.length > 0) {
        const topJob = shouldBypass ? newEmergencyJobs[0] : matchedJobs[0];
        const jobSample = matchedJobs
          .slice(0, 2)
          .map(
            (j) =>
              `${j.title || "Trade Job"}${j.estimateMax ? ` (up to £${j.estimateMax})` : j.budget ? ` (£${j.budget})` : ""}`
          )
          .join(" • ");

        const locationSummary =
          extractJobPostcode(topJob) || topJob.city || topJob.area || "your area";
        const count = matchedJobs.length;

        const title = shouldBypass
          ? `⚡ URGENT Emergency Job in ${locationSummary} (${settings.radiusMiles}mi)`
          : `🔔 AnyTrader: ${count} New Matched Job${count > 1 ? "s" : ""} in Your Area (${settings.radiusMiles}mi)`;

        const body = shouldBypass
          ? `${topJob.title || "Emergency Repair"} needs immediate assistance in ${locationSummary}. Tap to view.`
          : `${jobSample}${count > 2 ? ` + ${count - 2} more` : ""} in ${locationSummary}. Tap to quote.`;

        const isSilent =
          settings.schedule === "silent_in_app_only" ||
          settings.soundEnabled === false ||
          inQuietHours;
        const targetLink = count === 1 || shouldBypass ? `/job/${topJob.id}` : "/job-feed";

        // Record emergency dedup in session immediately before async calls to prevent race duplicates
        let updatedEmergencyIds = Array.isArray(settings.notifiedEmergencyJobIds)
          ? [...settings.notifiedEmergencyJobIds]
          : [];
        if (shouldBypass) {
          if (uid) {
            const set = sessionNotifiedEmergencyByUid.get(uid) || new Set<string>();
            newEmergencyJobs.forEach((j) => set.add(j.id));
            sessionNotifiedEmergencyByUid.set(uid, set);
          }
          const mergedSet = new Set<string>([...updatedEmergencyIds, ...newEmergencyJobs.map((j) => j.id)]);
          updatedEmergencyIds = Array.from(mergedSet).slice(-MAX_TRACKED_EMERGENCY_IDS);
        }

        await triggerDeviceNotification({
          title,
          body,
          tag: shouldBypass ? `emergency-${topJob.id}` : `match-digest-${Math.floor(nowMs / 60_000)}`,
          data: {
            jobId: topJob.id,
            url: targetLink,
            count,
          },
          silent: isSilent,
        });

        await sendNotification(
          traderProfile.uid,
          title,
          body,
          shouldBypass ? "emergency_alert" : "job_lead",
          targetLink,
          { jobId: topJob.id }
        );

        if (uid) {
          try {
            await updateDoc(doc(db, "users", uid), {
              "matchNotificationSettings.lastNotifiedAt": nowMs,
              "matchNotificationSettings.lastCheckedAt": nowMs,
              ...(shouldBypass ? { "matchNotificationSettings.notifiedEmergencyJobIds": updatedEmergencyIds } : {}),
            });
          } catch (e) {
            console.warn("Error updating matchNotificationSettings timestamp:", e);
          }
        }

        return { matchedCount: count, notified: true, topJobs: matchedJobs.slice(0, 3) };
      }

      return { matchedCount: matchedJobs.length, notified: false, topJobs: matchedJobs.slice(0, 3) };
    } catch (err) {
      console.error("Error evaluating trader matches:", err);
      return { matchedCount: 0, notified: false, topJobs: [] };
    }
  };

  const promise = runCheck().finally(() => {
    if (uid) {
      inFlightChecksByUid.delete(uid);
    }
  });

  if (uid && !force) {
    inFlightChecksByUid.set(uid, promise);
  }
  return promise;
}
