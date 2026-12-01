import { auth, db, collection, query, where, or, and, getDocs } from "@/src/firebase";
import { getApiUrl } from "@/src/lib/apiUrl";
import { isRecurringScheduleDue } from "@/src/lib/recurringContractsHelpers";

const inFlightByUid = new Map<string, Promise<void>>();

async function fetchActiveParticipantSchedules(userId: string) {
  try {
    const compoundQuery = query(
      collection(db, "recurring_schedules"),
      and(
        where("status", "==", "active"),
        or(
          where("participants", "array-contains", userId),
          where("homeownerId", "==", userId),
          where("tradespersonId", "==", userId)
        )
      )
    );
    const snapshot = await getDocs(compoundQuery);
    return snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() as Record<string, any>) }));
  } catch (compoundErr) {
    console.warn("Recurring schedules compound query fallback triggered:", compoundErr);
    // Fallback to simple single-field queries merged client-side (zero composite index risk)
    const [asParticipant, asHomeowner, asTrader] = await Promise.allSettled([
      getDocs(
        query(
          collection(db, "recurring_schedules"),
          where("participants", "array-contains", userId)
        )
      ),
      getDocs(
        query(
          collection(db, "recurring_schedules"),
          where("homeownerId", "==", userId)
        )
      ),
      getDocs(
        query(
          collection(db, "recurring_schedules"),
          where("tradespersonId", "==", userId)
        )
      ),
    ]);

    const byId = new Map<string, Record<string, any>>();
    for (const res of [asParticipant, asHomeowner, asTrader]) {
      if (res.status !== "fulfilled") continue;
      for (const docSnap of res.value.docs) {
        const data = docSnap.data() as Record<string, any>;
        if (String(data?.status || "").toLowerCase() === "active") {
          byId.set(docSnap.id, { id: docSnap.id, ...data });
        }
      }
    }
    return Array.from(byId.values());
  }
}

export async function processRecurringSchedules(userId: string): Promise<void> {
  if (!userId || !auth.currentUser) return;

  // Prevent overlapping background polls for the same user (e.g. React strict mode / remounts)
  const existingRun = inFlightByUid.get(userId);
  if (existingRun) {
    return existingRun;
  }

  const runPromise = (async () => {
    try {
      const activeSchedules = await fetchActiveParticipantSchedules(userId);
      if (activeSchedules.length === 0) return;

      const now = new Date();
      let cachedToken: string | null = null;

      for (const schedule of activeSchedules) {
        const { due } = isRecurringScheduleDue(schedule, now, 3);
        if (!due || !auth.currentUser) continue;

        if (!cachedToken) {
          cachedToken = await auth.currentUser.getIdToken();
        }

        const res = await fetch(
          getApiUrl(`/api/recurring-schedules/${encodeURIComponent(schedule.id)}/generate-job`),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${cachedToken}`,
            },
          }
        );

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          console.warn(
            `Recurring schedule ${schedule.id} generation returned ${res.status}:`,
            errData?.error || "Unknown error"
          );
        }
      }
    } catch (err) {
      // Background scheduler must never throw fatal UI errors on transient network / offline failures
      console.warn("Background recurring schedule check skipped:", err);
    } finally {
      inFlightByUid.delete(userId);
    }
  })();

  inFlightByUid.set(userId, runPromise);
  return runPromise;
}
