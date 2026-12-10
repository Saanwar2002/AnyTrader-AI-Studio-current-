import React, { useState, useEffect } from "react";
import { collection, query, where, limit, onSnapshot } from "firebase/firestore";
import { db } from "@/src/firebase";
import { addDays, format, startOfDay } from "date-fns";
import {
  CalendarIcon,
  ChevronDown,
  ChevronUp,
  MapPin,
  Clock,
  CalendarCheck,
  RefreshCw,
} from "lucide-react";
import { cn } from "@/src/lib/utils";
import { Link } from "react-router-dom";
import { useAuth } from "../AuthProvider";
import {
  syncJobToGoogleCalendar,
  openOrCopyGoogleCalendarUrl,
} from "@/src/services/googleCalendarService";
import {
  parseCalendarDateSafe,
  toLocalDateKey,
  formatCalendarDateSafe,
} from "@/src/lib/availabilityCalendarHelpers";
import { toast } from "sonner";

export function TraderUpcomingAppointments() {
  const [appointments, setAppointments] = useState<any[]>([]);
  const [isExpanded, setIsExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncedIds, setSyncedIds] = useState<string[]>([]);
  const { user } = useAuth();

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }

    const aptQuery = query(
      collection(db, "appointments"),
      where("traderId", "==", user.uid),
      limit(100)
    );

    const unsub = onSnapshot(
      aptQuery,
      (snapshot) => {
        const data = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...(docSnap.data() as Record<string, any>),
        }));

        const todayKey = format(startOfDay(new Date()), "yyyy-MM-dd");
        const confirmedFuture = data.filter((apt: any) => {
          if (String(apt.status || "").toLowerCase() !== "confirmed") return false;
          const dateKey = toLocalDateKey(apt.date);
          if (!dateKey) return false;
          return dateKey >= todayKey;
        });

        confirmedFuture.sort((a: any, b: any) => {
          const keyA = toLocalDateKey(a.date) || "9999-12-31";
          const keyB = toLocalDateKey(b.date) || "9999-12-31";
          if (keyA !== keyB) return keyA.localeCompare(keyB);
          return String(a.startTime || "00:00").localeCompare(String(b.startTime || "00:00"));
        });

        setAppointments(confirmedFuture);
        setLoading(false);
      },
      (err) => {
        console.error("Error loading upcoming appointments:", err);
        setLoading(false);
      }
    );

    return () => unsub();
  }, [user]);

  const handleSyncToGoogle = async (apt: any) => {
    setSyncingId(apt.id);
    try {
      const dateKey = toLocalDateKey(apt.date);
      const startTime =
        typeof apt.startTime === "string" && /^\d{2}:\d{2}$/.test(apt.startTime)
          ? apt.startTime
          : "09:00";
      const res = await syncJobToGoogleCalendar({
        title: apt.serviceName || apt.title || "Client Appointment",
        category: "Appointment",
        address: apt.location || "Client address",
        startDate: dateKey ? `${dateKey}T${startTime}:00` : new Date().toISOString(),
        description: apt.notes || apt.description || "Scheduled via AnyTrader",
      });
      if (res && res.url) {
        if (res.method === "api") {
          toast.success("Synced to Google Calendar.");
        } else {
          const outcome = await openOrCopyGoogleCalendarUrl(res.url);
          if (outcome.opened) {
            toast.success("Opened Google Calendar event template.");
          } else if (outcome.copied) {
            toast.info("Popup blocked — Google Calendar link copied to clipboard.");
          } else {
            toast.info("Popup blocked by your browser. Please allow popups to open Google Calendar.");
          }
        }
        setSyncedIds((prev) => (prev.includes(apt.id) ? prev : [...prev, apt.id]));
      } else {
        toast.error(res?.error || "Could not sync appointment to Google Calendar.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Could not sync appointment to Google Calendar.");
    } finally {
      setSyncingId(null);
    }
  };

  if (loading) return null;

  const displayCount = 10;
  const hasMore = appointments.length > displayCount;
  const displayedAppointments = isExpanded ? appointments : appointments.slice(0, displayCount);

  const todayKey = format(new Date(), "yyyy-MM-dd");
  const tomorrowKey = format(addDays(new Date(), 1), "yyyy-MM-dd");

  return (
    <div className="mt-8 mb-4">
      <div className="flex items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2">
          <CalendarIcon className="w-5 h-5 text-indigo-600" />
          <h2 className="text-xl font-bold text-black">My Appointments</h2>
        </div>
        <Link
          to="/trader/calendar"
          className="text-xs font-bold text-blue-700 hover:underline"
        >
          Open Calendar
        </Link>
      </div>

      <div className="bg-white rounded-2xl border border-black p-4 shadow-sm flex flex-col gap-3">
        {appointments.length === 0 ? (
          <div className="text-center py-6">
            <p className="text-black/70 text-sm font-medium">You have no upcoming confirmed appointments.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {displayedAppointments.map((apt) => {
              const aptKey = toLocalDateKey(apt.date);
              const parsedDate = parseCalendarDateSafe(apt.date);
              let dateStr = formatCalendarDateSafe(parsedDate, "MMM d, yyyy", "Date TBC");
              if (aptKey === todayKey) dateStr = "Today";
              else if (aptKey === tomorrowKey) dateStr = "Tomorrow";

              const primaryTitle = apt.serviceName || apt.title || "Client Appointment";

              return (
                <div
                  key={apt.id}
                  className="relative rounded-xl border border-black p-3.5 bg-white overflow-hidden group hover:shadow-md transition-shadow"
                >
                  <div className="absolute left-0 top-0 bottom-0 w-1.5 bg-indigo-600" />

                  <div className="flex justify-between items-start pl-2 gap-4">
                    <div className="flex-1 min-w-0">
                      <h3 className="font-bold text-black truncate">{primaryTitle}</h3>
                      {apt.customerName && (
                        <p className="text-xs font-semibold text-black/75 truncate">
                          Client: {apt.customerName}
                        </p>
                      )}
                      {(apt.notes || apt.description) && (
                        <p className="text-xs text-black/70 mt-0.5 truncate">
                          {apt.notes || apt.description}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs font-semibold text-black">
                        <div className="flex items-center gap-1 bg-slate-50 px-2 py-0.5 rounded-md border border-black">
                          <CalendarIcon className="w-3 h-3 text-indigo-600" />
                          <span>{dateStr}</span>
                        </div>
                        <div className="flex items-center gap-1 bg-slate-50 px-2 py-0.5 rounded-md border border-black">
                          <Clock className="w-3 h-3 text-emerald-700" />
                          <span>
                            {apt.startTime || "TBC"} {apt.endTime ? `- ${apt.endTime}` : ""}
                          </span>
                        </div>
                        {apt.location && (
                          <div className="flex items-center gap-1 max-w-full">
                            <MapPin className="w-3 h-3 text-rose-600 shrink-0" />
                            <span className="truncate">{apt.location}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => handleSyncToGoogle(apt)}
                        disabled={syncingId === apt.id || syncedIds.includes(apt.id)}
                        title="Sync to Google Calendar"
                        className={cn(
                          "text-[10px] font-bold px-2.5 py-1 rounded-full whitespace-nowrap flex items-center gap-1 border transition-colors",
                          syncedIds.includes(apt.id)
                            ? "bg-emerald-50 text-black border-black"
                            : "bg-slate-900 text-white border-black hover:bg-indigo-600"
                        )}
                      >
                        {syncingId === apt.id ? (
                          <RefreshCw className="w-3 h-3 animate-spin" />
                        ) : syncedIds.includes(apt.id) ? (
                          <CalendarCheck className="w-3 h-3 text-emerald-700" />
                        ) : (
                          <CalendarIcon className="w-3 h-3 text-indigo-300" />
                        )}
                        <span>{syncedIds.includes(apt.id) ? "Synced" : "Sync GCal"}</span>
                      </button>
                      <Link
                        to="/trader/calendar"
                        className="text-[10px] font-bold text-black bg-indigo-50 px-2.5 py-1 rounded-full whitespace-nowrap uppercase tracking-wider border border-black hover:bg-indigo-100 transition-colors"
                      >
                        View
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })}

            {hasMore && (
              <button
                onClick={() => setIsExpanded(!isExpanded)}
                className="flex items-center justify-center gap-2 pt-2 text-sm font-bold text-blue-700 hover:underline transition-colors w-full pb-1"
              >
                {isExpanded ? (
                  <>
                    Show Less <ChevronUp className="w-4 h-4" />
                  </>
                ) : (
                  <>
                    Show {appointments.length - displayCount} More <ChevronDown className="w-4 h-4" />
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
