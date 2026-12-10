import React, { useEffect, useState } from "react";
import { db, collection, query, where, limit, getDocs, collectionGroup, doc, getDoc, sendNotification } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";

export function ReviewReminder() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [lastChecked, setLastChecked] = useState<number>(0);

  useEffect(() => {
    if (!user || !profile) return;

    // Throttle checks to once per session or every hour
    const now = Date.now();
    if (now - lastChecked < 3600000) return; // 1 hour
    setLastChecked(now);

    const checkPendingReviews = async () => {
      try {
        const fourteenDaysAgo = new Date(now - 14 * 24 * 60 * 60 * 1000);
        const roleLower = String(profile.role || "").toLowerCase();

        if (roleLower === "customer" || roleLower === "homeowner" || roleLower === "landlord") {
          // Query completed homeowner/landlord jobs (bounded for Enterprise Firestore quota hygiene)
          const q = query(
            collection(db, "jobs"),
            where("homeownerId", "==", user.uid),
            where("status", "==", "completed"),
            limit(50)
          );

          const snapshot = await getDocs(q);
          for (const jobDoc of snapshot.docs) {
            const jobData = jobDoc.data();
            const hasAlreadyReviewed = jobData.hasHomeownerReview === true || jobData.hasReview === true;
            if (hasAlreadyReviewed) continue;
            const completedAt = jobData.completedAt?.toDate?.() || (jobData.completedAt ? new Date(jobData.completedAt) : null);

            if (completedAt && !isNaN(completedAt.getTime()) && completedAt < fourteenDaysAgo) {
              await triggerReminder(jobDoc.id, jobData.title || "Completed Job", "homeowner");
            }
          }
        } else if (roleLower === "tradesperson" || roleLower === "business") {
          // Check jobs where tradesperson/business hasn't reviewed homeowner (bounded)
          const quotesQ = query(
            collectionGroup(db, "quotes"),
            where("tradespersonId", "==", user.uid),
            where("status", "==", "accepted"),
            limit(50)
          );

          const quotesSnapshot = await getDocs(quotesQ);
          for (const quoteDoc of quotesSnapshot.docs) {
            const quoteData = quoteDoc.data();
            const targetJobId = quoteData.jobId || quoteDoc.ref?.parent?.parent?.id;
            if (!targetJobId) continue;
            const jobRef = doc(db, "jobs", targetJobId);
            const jobSnap = await getDoc(jobRef);

            if (jobSnap.exists()) {
              const jobData = jobSnap.data();
              if (jobData.status === "completed" && !jobData.hasTradespersonReview) {
                const completedAt = jobData.completedAt?.toDate?.() || (jobData.completedAt ? new Date(jobData.completedAt) : null);
                if (completedAt && !isNaN(completedAt.getTime()) && completedAt < fourteenDaysAgo) {
                  await triggerReminder(jobSnap.id, jobData.title || "Completed Job", "tradesperson");
                }
              }
            }
          }
        }
      } catch (err) {
        console.warn("[ReviewReminder] Pending review check skipped:", err);
      }
    };

    const triggerReminder = async (jobId: string, jobTitle: string, _role: string) => {
      // 1. Show Toast
      toast.info(`Pending Review: ${jobTitle}`, {
        description: "It's been over 14 days since this job was completed. Please leave a review!",
        action: {
          label: "Review Now",
          onClick: () => navigate(`/job/${jobId}`)
        },
        duration: 10000,
      });

      // 2. Send Notification (if not sent today)
      const todayStr = new Date().toISOString().split('T')[0];
      const reminderKey = `reminder_${jobId}_${user.uid}_${todayStr}`;

      let hasRemindedToday = false;
      try {
        hasRemindedToday = Boolean(localStorage.getItem(reminderKey));
      } catch {
        // Ignore storage restrictions
      }
      if (!hasRemindedToday) {
        await sendNotification(
          user.uid,
          "Review Reminder",
          `Please leave a review for "${jobTitle}". It's been over 14 days since completion.`,
          "status",
          `/job/${jobId}`,
          { jobId }
        );
        try {
          localStorage.setItem(reminderKey, "true");
        } catch {
          // Ignore storage restrictions
        }
      }
    };

    void checkPendingReviews();
  }, [user, profile, lastChecked]);

  return null;
}
