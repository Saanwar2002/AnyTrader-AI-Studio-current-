import React, { useEffect, useState, useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence } from "motion/react";
import { toast } from "sonner";
import { db, collection, query, where, limit, onSnapshot, doc, getDoc, handleFirestoreError, OperationType } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { isTradeProviderAccount } from "@/src/lib/accountRoles";
import { InstantMatchTraderAlert } from "./InstantMatchTraderAlert";

/**
 * App-wide AnyTrader Instant Match Emergency Alert overlay.
 * Mounted inside Layout.tsx so active tradespeople receive 60-second emergency
 * dispatches on ANY AnyTrader screen (Job Feed, Quotes, Chat, Profile, Dashboard)
 * rather than only when sitting on /trades-dashboard.
 * Explicitly disabled on AnyRoller (/rides/*) routes.
 */
export const GlobalInstantMatchOverlay: React.FC = () => {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [activeAttempt, setActiveAttempt] = useState<any>(null);
  const [activeJob, setActiveJob] = useState<any>(null);
  const [dismissedAttemptIds, setDismissedAttemptIds] = useState<Set<string>>(() => new Set());
  const [submittingAction, setSubmittingAction] = useState<"accept" | "decline" | null>(null);

  const isAnyRollerRoute =
    location.pathname.startsWith("/rides") ||
    location.pathname.startsWith("/driver") ||
    location.pathname.startsWith("/book-ride") ||
    location.pathname.startsWith("/my-rides") ||
    location.pathname.startsWith("/saved-journeys");
  const canReceiveInstantMatch = Boolean(
    user?.uid && profile && isTradeProviderAccount(profile) && !isAnyRollerRoute
  );

  useEffect(() => {
    if (!canReceiveInstantMatch || !user?.uid) {
      setActiveAttempt(null);
      setActiveJob(null);
      return;
    }

    const q = query(
      collection(db, "instant_match_attempts"),
      where("traderId", "==", user.uid),
      where("status", "in", ["pending", "notified"]),
      limit(10)
    );

    const unsub = onSnapshot(
      q,
      async (snap) => {
        if (snap.empty) {
          setActiveAttempt(null);
          setActiveJob(null);
          setSubmittingAction(null);
          return;
        }

        const nowMs = Date.now();
        const validAttempts = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as any))
          .filter((a) => {
            if (dismissedAttemptIds.has(a.id)) return false;
            const expMs = Date.parse(String(a.expiresAt || ""));
            return !Number.isFinite(expMs) || expMs > nowMs;
          })
          .sort((a, b) => Number(b.attemptNumber || 0) - Number(a.attemptNumber || 0));

        const attempt = validAttempts[0];
        if (!attempt) {
          setActiveAttempt(null);
          setActiveJob(null);
          return;
        }

        try {
          let resolvedJobId = attempt.jobId || null;
          if (!resolvedJobId && attempt.instantMatchId) {
            const matchDoc = await getDoc(doc(db, "instant_matches", attempt.instantMatchId)).catch(() => null);
            if (matchDoc && matchDoc.exists()) {
              resolvedJobId = matchDoc.data()?.jobId || null;
            }
          }

          if (attempt.jobTitle || attempt.jobCategory) {
            setActiveJob({
              id: resolvedJobId || attempt.id,
              title: attempt.jobTitle || `Emergency ${attempt.jobCategory || "Trade"} Request`,
              category: attempt.jobCategory || "Emergency",
              description: attempt.jobDescription || "",
              postcode: attempt.jobPostcodeArea || "",
              urgency: attempt.jobUrgency || "emergency",
              location: { address: attempt.jobPostcodeArea || "Local Service Area" },
            });
            setActiveAttempt(attempt);
          } else if (resolvedJobId) {
            const cardDoc = await getDoc(doc(db, "public_job_cards", resolvedJobId)).catch(() => null);
            if (cardDoc && cardDoc.exists()) {
              const cardData = cardDoc.data();
              setActiveJob({
                id: cardDoc.id,
                ...cardData,
                location: { address: cardData?.postcodeArea || cardData?.city || "Local Service Area" },
              });
              setActiveAttempt(attempt);
            } else {
              setActiveJob({
                id: resolvedJobId,
                title: "Urgent Instant Match Job",
                category: "Emergency",
                location: { address: "Local Service Area" },
              });
              setActiveAttempt(attempt);
            }
          }
        } catch (err) {
          console.error("Failed to hydrate Instant Match alert job details:", err);
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, "instant_match_attempts");
      }
    );

    return () => unsub();
  }, [canReceiveInstantMatch, user?.uid, dismissedAttemptIds]);

  const handleAccept = useCallback(async () => {
    if (!activeAttempt || !activeJob || !user || submittingAction) return;
    setSubmittingAction("accept");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/instant-match/respond", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          attemptId: activeAttempt.id,
          action: "accept",
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error || "Failed to accept instant match");
      }
      setDismissedAttemptIds((prev) => new Set(prev).add(activeAttempt.id));
      setActiveAttempt(null);
      setActiveJob(null);
      toast.success("Instant Match confirmed! Contact the homeowner immediately.");
      navigate(`/job/${payload?.jobId || activeJob.id}`);
    } catch (e: any) {
      console.error(e);
      toast.error(e?.message || "Failed to accept. The offer may have expired.");
      setDismissedAttemptIds((prev) => new Set(prev).add(activeAttempt.id));
      setActiveAttempt(null);
      setActiveJob(null);
    } finally {
      setSubmittingAction(null);
    }
  }, [activeAttempt, activeJob, user, submittingAction, navigate]);

  const handleDecline = useCallback(async () => {
    if (!activeAttempt || !user || submittingAction) return;
    setSubmittingAction("decline");
    const targetId = activeAttempt.id;
    try {
      const token = await user.getIdToken();
      await fetch("/api/instant-match/respond", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          attemptId: targetId,
          action: "decline",
        }),
      });
      toast.info("Offer declined — dispatched to the next nearby pro.");
    } catch (e) {
      console.error("Failed to decline Instant Match:", e);
    } finally {
      setDismissedAttemptIds((prev) => new Set(prev).add(targetId));
      setActiveAttempt(null);
      setActiveJob(null);
      setSubmittingAction(null);
    }
  }, [activeAttempt, user, submittingAction]);

  const handleExpire = useCallback(() => {
    if (!activeAttempt) return;
    const targetId = activeAttempt.id;
    setDismissedAttemptIds((prev) => new Set(prev).add(targetId));
    setActiveAttempt(null);
    setActiveJob(null);
    toast.info("Instant Match offer timed out and moved to the next available trader.");
  }, [activeAttempt]);

  return (
    <AnimatePresence>
      {activeAttempt && activeJob && (
        <InstantMatchTraderAlert
          key={activeAttempt.id}
          job={activeJob}
          expiresAt={activeAttempt.expiresAt}
          createdAt={activeAttempt.createdAt}
          distanceMiles={activeAttempt.distanceMiles}
          traderPricing={profile?.instantMatchPricing || (profile as any)?.instantMatchSettings || null}
          submittingAction={submittingAction}
          onAccept={handleAccept}
          onDecline={handleDecline}
          onExpire={handleExpire}
        />
      )}
    </AnimatePresence>
  );
};
