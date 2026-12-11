import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Sparkles, ArrowRight, X } from "lucide-react";
import { auth } from "@/src/firebase";
import { getApiUrl } from "@/src/lib/apiUrl";
import { isServiceProviderProfile } from "@/src/lib/accountRoles";
import {
  auditProfileTagsAndKeywords,
  getCoachPayoutStatus,
  normalizeCoachStateResponse,
} from "@/src/lib/profileCoachHelpers";
import { auditProfileAndAccountReadiness } from "@/src/services/aiProfileOptimizationService";
import { extractTraderServices } from "@/src/lib/unifiedJobMatching";

interface ProfileCoachNudgeBannerProps {
  profile: any;
}

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

export default function ProfileCoachNudgeBanner({ profile }: ProfileCoachNudgeBannerProps) {
  const [dismissed, setDismissed] = useState(false);
  const [coachEnabled, setCoachEnabled] = useState<boolean>(true);
  const periodicCheckRanRef = useRef<string | null>(null);

  const isProvider = useMemo(() => isServiceProviderProfile(profile), [profile]);

  const gapSummary = useMemo(() => {
    if (!profile || !isProvider) return null;
    const rawBio = String(profile.bio || profile.description || "").trim();
    const needsBio = rawBio.length < 30;
    const tagAudit = auditProfileTagsAndKeywords(profile);
    const needsTags = tagAudit.needsEnhancement;
    const servicesCount = extractTraderServices(profile).length;
    const needsServices = servicesCount === 0;
    const payoutReady = getCoachPayoutStatus(profile).isReady;

    const missingReasons: string[] = [];
    if (needsTags) {
      missingReasons.push(
        tagAudit.genericTagsFound.length > 0
          ? "replace generic tags with job-matching keywords"
          : "add specific search tags & keywords"
      );
    }
    if (needsBio) missingReasons.push("add a clear professional bio");
    if (needsServices) missingReasons.push("list your core sub-services");
    if (!payoutReady) missingReasons.push("connect Stripe payouts");

    if (missingReasons.length === 0) return null;

    return {
      missingCount: missingReasons.length,
      headline:
        needsTags
          ? "Boost Your Job Matching with Profile Keywords & Tags"
          : "Boost Your Profile Readiness for More Local Jobs",
      detail: `AI Profile Coach recommends you ${missingReasons.slice(0, 2).join(" and ")} so your profile ranks higher in Job Feed and Instant Match.`,
      sampleTags: tagAudit.recommendedTags.slice(0, 3),
    };
  }, [profile, isProvider]);

  // Run one non-blocking periodic 14-day coach check per session & verify Admin kill switch
  useEffect(() => {
    const uid = String(profile?.uid || "");
    if (!uid || !isProvider || periodicCheckRanRef.current === uid) return;
    periodicCheckRanRef.current = uid;

    let active = true;
    (async () => {
      try {
        const token = await auth.currentUser?.getIdToken().catch(() => null);
        if (!token || !active) return;

        const stateRes = await fetch(getApiUrl("/api/profile/coach/state"), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!stateRes.ok || !active) return;

        const rawPayload = await stateRes.json().catch(() => ({}));
        const loadedState = normalizeCoachStateResponse(rawPayload);
        if (!active) return;

        if (loadedState.coachEnabled === false) {
          setCoachEnabled(false);
          return;
        }
        setCoachEnabled(true);

        const lastTouchIso = loadedState.lastNotifiedAt || loadedState.lastAuditedAt || null;
        const lastTouchMs = lastTouchIso ? new Date(lastTouchIso).getTime() : 0;
        const dueForPeriodicCheck =
          !lastTouchMs || !Number.isFinite(lastTouchMs) || Date.now() - lastTouchMs >= FOURTEEN_DAYS_MS;

        if (dueForPeriodicCheck) {
          const auditRes = await auditProfileAndAccountReadiness(profile, false, loadedState);
          if (!active || auditRes.coachDisabled) return;

          await fetch(getApiUrl("/api/profile/coach/acknowledge"), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              action: "record_audit",
              healthScore: auditRes.healthScore,
              auditSummary: auditRes.summary,
              notified: Boolean(auditRes.notificationDispatched),
            }),
          }).catch(() => {});
        }
      } catch {
        // Non-blocking background check
      }
    })();

    return () => {
      active = false;
    };
  }, [profile?.uid, isProvider]);

  if (!isProvider || !coachEnabled || dismissed || !gapSummary) {
    return null;
  }

  return (
    <div className="bg-amber-50 border border-black rounded-xl p-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="flex items-start gap-2.5 min-w-0">
        <div className="w-8 h-8 rounded-lg bg-slate-900 border border-black text-amber-300 flex items-center justify-center shrink-0 mt-0.5">
          <Sparkles className="w-4 h-4" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-xs font-black text-black">{gapSummary.headline}</h3>
            <span className="px-1.5 py-0.5 rounded-md bg-white border border-black text-[10px] font-black text-black">
              {gapSummary.missingCount} Quick Win{gapSummary.missingCount > 1 ? "s" : ""}
            </span>
          </div>
          <p className="text-[11px] font-medium text-black mt-0.5 leading-snug">
            {gapSummary.detail}
          </p>
          {gapSummary.sampleTags.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {gapSummary.sampleTags.map((tag) => (
                <span
                  key={tag}
                  className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-white border border-black text-black"
                >
                  + {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
        <Link
          to="/profile#ai-profile-optimizer"
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-black text-white text-xs font-black border border-black transition whitespace-nowrap"
        >
          <span>Open Profile Coach</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss profile readiness tip"
          className="p-2 rounded-xl bg-white hover:bg-slate-100 border border-black text-black transition"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
