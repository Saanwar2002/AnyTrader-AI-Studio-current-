import React, { useState, useEffect, useMemo } from "react";
import { useAuth } from "./AuthProvider";
import { db, collection, query, where, limit, onSnapshot, doc, getDoc } from "@/src/firebase";
import {
  format,
  addDays,
  isSameDay,
  startOfWeek,
  startOfMonth,
  endOfMonth,
  addMonths,
  getDaysInMonth,
} from "date-fns";
import {
  Calendar as CalendarIcon,
  Clock,
  MapPin,
  Sparkles,
  BrainCircuit,
  ArrowRight,
  Zap,
  X,
  CalendarClock,
  CalendarDays,
  Check,
  XCircle,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  CalendarCheck,
  RefreshCw,
  Download,
  ExternalLink,
  SlidersHorizontal,
} from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { cn } from "@/src/lib/utils";
import {
  isGoogleCalendarConnected,
  requestCalendarAccessToken,
  disconnectGoogleCalendar,
  syncJobToGoogleCalendar,
  openOrCopyGoogleCalendarUrl,
} from "@/src/services/googleCalendarService";
import { toast } from "sonner";
import {
  DEFAULT_WEEKLY_AVAILABILITY,
  WeeklyAvailabilityMap,
  OverrideStatus,
  normalizeWeeklyAvailability,
  mergeCalendarTradeJobs,
  extractJobScheduledDateKey,
  extractJobDisplayTimeRange,
  toLocalDateKey,
  formatCalendarDateSafe,
  filterAppointmentsForDateRange,
  sortAppointmentsForTrader,
  computeRealScheduleInsights,
  buildIcsCalendarExport,
  IcsExportItem,
} from "@/src/lib/availabilityCalendarHelpers";

export default function TraderCalendar() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialTab = String(searchParams.get("tab") || "").toLowerCase() === "appointments"
    ? "appointments"
    : "schedule";

  const [selectedDate, setSelectedDate] = useState(new Date());
  const [jobsByAccepted, setJobsByAccepted] = useState<any[]>([]);
  const [jobsByAssigned, setJobsByAssigned] = useState<any[]>([]);
  const [openPublicJobs, setOpenPublicJobs] = useState<any[]>([]);
  const [availability, setAvailability] = useState<WeeklyAvailabilityMap>(DEFAULT_WEEKLY_AVAILABILITY);
  const [dateOverrides, setDateOverrides] = useState<Record<string, OverrideStatus>>({});

  const [insightsOpen, setInsightsOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [googleConnected, setGoogleConnected] = useState(false);
  const [syncingJobId, setSyncingJobId] = useState<string | null>(null);
  const [syncedJobIds, setSyncedJobIds] = useState<string[]>([]);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [updatingAptId, setUpdatingAptId] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<"schedule" | "appointments">(initialTab);
  const [appointments, setAppointments] = useState<any[]>([]);

  const [viewFilter, setViewFilter] = useState<"today" | "week" | "month">("week");
  const [timeOffset, setTimeOffset] = useState(0);
  const [showViewMenu, setShowViewMenu] = useState(false);
  const scrollContainerRef = React.useRef<HTMLDivElement>(null);
  const [isInitialized, setIsInitialized] = useState(false);

  useEffect(() => {
    const param = String(searchParams.get("tab") || "").toLowerCase();
    if (param === "appointments" || param === "schedule") {
      setActiveTab(param);
    }
  }, [searchParams]);

  const handleTabChange = (nextTab: "schedule" | "appointments") => {
    setActiveTab(nextTab);
    setSearchParams({ tab: nextTab }, { replace: true });
  };

  useEffect(() => {
    setGoogleConnected(isGoogleCalendarConnected());
  }, []);

  const handleConnectGoogleCalendar = async () => {
    setSyncError(null);
    try {
      await requestCalendarAccessToken();
      setGoogleConnected(true);
      toast.success("Google Calendar connected for direct event syncing.");
    } catch (err: any) {
      setSyncError(err?.message || "Failed to connect Google Calendar.");
    }
  };

  const handleDisconnectGoogleCalendar = () => {
    disconnectGoogleCalendar();
    setGoogleConnected(false);
    toast.success("Google Calendar disconnected.");
  };

  const handleSyncItemToGoogle = async (item: any, type: "appointment" | "job") => {
    setSyncingJobId(item.id);
    setSyncError(null);

    try {
      const title =
        type === "appointment"
          ? item.serviceName || "Client Appointment"
          : item.title || "Scheduled Trade Job";
      const dateKey =
        type === "appointment"
          ? toLocalDateKey(item.date)
          : extractJobScheduledDateKey(item);
      const startTime =
        type === "appointment"
          ? item.startTime || "09:00"
          : typeof item.startTime === "string" && /^\d{2}:\d{2}$/.test(item.startTime)
          ? item.startTime
          : "09:00";
      const startDate = dateKey ? `${dateKey}T${startTime}:00` : new Date().toISOString();

      const res = await syncJobToGoogleCalendar({
        title,
        category: type === "appointment" ? "Appointment" : item.category || "Trade Job",
        address: item.location || item.postcodeArea || item.city || "Client location",
        startDate,
        description: item.notes || item.description || "Scheduled via AnyTrader",
      });

      if (res && res.url) {
        if (res.method === "api") {
          toast.success("Synced directly to your Google Calendar.");
        } else {
          const outcome = await openOrCopyGoogleCalendarUrl(res.url);
          if (outcome.opened) {
            toast.success("Opened Google Calendar event template.");
          } else if (outcome.copied) {
            toast.info("Popup blocked — Google Calendar link copied to your clipboard. Paste it into a browser tab to save.");
          } else {
            toast.info("Popup blocked by your browser. Please allow popups or use Download .ics to add this event.");
          }
        }
        setSyncedJobIds((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
      } else {
        const msg = res?.error || "Could not sync event to Google Calendar.";
        setSyncError(msg);
        toast.error(msg);
      }
    } catch (err: any) {
      const msg = err?.message || "Could not sync event to Google Calendar.";
      setSyncError(msg);
      toast.error(msg);
    } finally {
      setSyncingJobId(null);
    }
  };

  useEffect(() => {
    if (user) {
      try {
        const saved = localStorage.getItem(`calendar_viewFilter_${user.uid}`);
        if (saved === "today" || saved === "week" || saved === "month") {
          setViewFilter(saved);
        }
      } catch {
        // Ignore storage errors
      }
      setIsInitialized(true);
    }
  }, [user]);

  useEffect(() => {
    if (user && isInitialized) {
      try {
        localStorage.setItem(`calendar_viewFilter_${user.uid}`, viewFilter);
      } catch {
        // Ignore storage errors
      }
    }
  }, [viewFilter, user, isInitialized]);

  useEffect(() => {
    if (scrollContainerRef.current) {
      const selectedBtn = document.getElementById(`day-btn-${format(selectedDate, "yyyy-MM-dd")}`);
      if (selectedBtn) {
        const container = scrollContainerRef.current;
        const scrollTo = selectedBtn.offsetLeft - container.offsetWidth / 2 + selectedBtn.offsetWidth / 2;
        container.scrollTo({ left: scrollTo, behavior: "smooth" });
      }
    }
  }, [selectedDate, timeOffset, viewFilter]);

  useEffect(() => {
    if (!user) return;

    // Fetch trader availability settings for real schedule gap insights
    getDoc(doc(db, "users", user.uid))
      .then((snap) => {
        if (snap.exists()) {
          const data = snap.data() || {};
          if (data.availability) setAvailability(normalizeWeeklyAvailability(data.availability));
          if (data.dateOverrides && typeof data.dateOverrides === "object") {
            setDateOverrides(data.dateOverrides);
          }
        }
      })
      .catch((err) => console.warn("Could not load availability for calendar insights:", err));

    // Fetch trader appointments
    const aptQuery = query(
      collection(db, "appointments"),
      where("traderId", "==", user.uid),
      limit(100)
    );
    const unsubApt = onSnapshot(
      aptQuery,
      (snapshot) => {
        const rows = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) }));
        setAppointments(sortAppointmentsForTrader(rows));
      },
      (err) => {
        console.error("Error fetching calendar appointments:", err);
      }
    );

    // Query canonical `jobs` collection using BOTH `acceptedTradespersonId` and `assignedTraderId`
    const qAccepted = query(
      collection(db, "jobs"),
      where("acceptedTradespersonId", "==", user.uid),
      limit(100)
    );
    const unsubAccepted = onSnapshot(
      qAccepted,
      (snapshot) => {
        setJobsByAccepted(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) })));
      },
      (err) => {
        console.error("Error fetching accepted trade jobs:", err);
      }
    );

    const qAssigned = query(
      collection(db, "jobs"),
      where("assignedTraderId", "==", user.uid),
      limit(100)
    );
    const unsubAssigned = onSnapshot(
      qAssigned,
      (snapshot) => {
        setJobsByAssigned(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) })));
      },
      (err) => {
        console.error("Error fetching assigned trade jobs:", err);
      }
    );

    // Live public job cards for real schedule gap recommendations
    const qOpenLeads = query(
      collection(db, "public_job_cards"),
      where("status", "in", ["open", "posted", "quoting", "quoted"]),
      limit(25)
    );
    const unsubOpenLeads = onSnapshot(
      qOpenLeads,
      (snapshot) => {
        setOpenPublicJobs(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) })));
      },
      () => {
        // Non-fatal if public_job_cards listener is unavailable
      }
    );

    return () => {
      unsubApt();
      unsubAccepted();
      unsubAssigned();
      unsubOpenLeads();
    };
  }, [user]);

  const events = useMemo(
    () => mergeCalendarTradeJobs([jobsByAccepted, jobsByAssigned]),
    [jobsByAccepted, jobsByAssigned]
  );

  // Generate days based on filter
  const { displayTitle, viewRangeStart, viewRangeEnd, days } = useMemo(() => {
    if (viewFilter === "today") {
      const base = addDays(new Date(), timeOffset);
      return {
        days: [base],
        viewRangeStart: base,
        viewRangeEnd: base,
        displayTitle: format(base, "MMMM yyyy"),
      };
    }
    if (viewFilter === "month") {
      const baseDate = addMonths(new Date(), timeOffset);
      const mStart = startOfMonth(baseDate);
      const daysInM = getDaysInMonth(mStart);
      return {
        days: Array.from({ length: daysInM }).map((_, i) => addDays(mStart, i)),
        viewRangeStart: mStart,
        viewRangeEnd: endOfMonth(mStart),
        displayTitle: format(mStart, "MMMM yyyy"),
      };
    }
    const baseDate = addDays(new Date(), timeOffset * 7);
    const currentWeekStart = startOfWeek(baseDate, { weekStartsOn: 1 });
    return {
      days: Array.from({ length: 7 }).map((_, i) => addDays(currentWeekStart, i)),
      viewRangeStart: currentWeekStart,
      viewRangeEnd: addDays(currentWeekStart, 6),
      displayTitle: format(currentWeekStart, "MMMM yyyy"),
    };
  }, [viewFilter, timeOffset]);

  // Keep selectedDate synced inside the active view range when shifting timeOffset
  const handleShiftOffset = (delta: number) => {
    const nextOffset = timeOffset + delta;
    setTimeOffset(nextOffset);
    if (viewFilter === "today") {
      setSelectedDate(addDays(new Date(), nextOffset));
    } else if (viewFilter === "month") {
      setSelectedDate(startOfMonth(addMonths(new Date(), nextOffset)));
    } else {
      setSelectedDate(startOfWeek(addDays(new Date(), nextOffset * 7), { weekStartsOn: 1 }));
    }
  };

  const selectedDateKey = toLocalDateKey(selectedDate);

  const selectedDayConfirmedAppointments = useMemo(
    () =>
      appointments
        .filter(
          (a) =>
            String(a.status || "").toLowerCase() === "confirmed" &&
            toLocalDateKey(a.date) === selectedDateKey
        )
        .sort((a, b) => String(a.startTime || "00:00").localeCompare(String(b.startTime || "00:00"))),
    [appointments, selectedDateKey]
  );

  const selectedDayJobs = useMemo(
    () => events.filter((e) => extractJobScheduledDateKey(e) === selectedDateKey),
    [events, selectedDateKey]
  );

  const unscheduledActiveJobs = useMemo(
    () =>
      events.filter(
        (e) =>
          ["accepted", "in_progress"].includes(String(e.status || "").toLowerCase()) &&
          !extractJobScheduledDateKey(e)
      ),
    [events]
  );

  const displayAppointments = useMemo(
    () => filterAppointmentsForDateRange(appointments, viewRangeStart, viewRangeEnd),
    [appointments, viewRangeStart, viewRangeEnd]
  );

  const insights = useMemo(
    () =>
      computeRealScheduleInsights({
        selectedDate,
        availability,
        dateOverrides,
        jobs: events,
        appointments,
        openPublicJobs,
      }),
    [selectedDate, availability, dateOverrides, events, appointments, openPublicJobs]
  );

  const handleDownloadIcs = () => {
    const exportItems: IcsExportItem[] = [];
    for (const apt of appointments) {
      if (String(apt.status || "").toLowerCase() !== "confirmed") continue;
      const dateKey = toLocalDateKey(apt.date);
      if (!dateKey) continue;
      exportItems.push({
        id: `apt_${apt.id}`,
        title: `[Appointment] ${apt.serviceName || "Client Appointment"}`,
        dateKey,
        startTime: apt.startTime || "09:00",
        durationMinutes: Number(apt.durationMinutes || 60),
        location: apt.location || "Customer Location",
        description: apt.notes || "Confirmed via AnyTrader",
      });
    }
    for (const evt of events) {
      const dateKey = extractJobScheduledDateKey(evt);
      if (!dateKey) continue;
      exportItems.push({
        id: `job_${evt.id}`,
        title: `[Trade Job] ${evt.title || "Scheduled Trade Job"}`,
        dateKey,
        startTime: typeof evt.startTime === "string" && /^\d{2}:\d{2}$/.test(evt.startTime) ? evt.startTime : "09:00",
        durationMinutes: 120,
        location: evt.location || evt.postcodeArea || evt.city || "Client address",
        description: evt.description || "Assigned trade job via AnyTrader",
      });
    }

    if (exportItems.length === 0) {
      toast.info("No scheduled jobs or confirmed appointments to export yet.");
      return;
    }

    const icsContent = buildIcsCalendarExport(exportItems, "AnyTrader Smart Schedule");
    const blob = new Blob([icsContent], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `anytrader-schedule-${format(new Date(), "yyyy-MM-dd")}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(`Exported ${exportItems.length} scheduled item${exportItems.length === 1 ? "" : "s"} as .ics for Apple Calendar & Outlook.`);
  };

  const handleAppointmentAction = async (
    appointmentId: string,
    action: "confirmed" | "declined" | "cancelled"
  ) => {
    if (!user || updatingAptId) return;
    setUpdatingAptId(appointmentId);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/appointments/${encodeURIComponent(appointmentId)}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to update appointment status.");
      }
      toast.success(
        action === "confirmed"
          ? "Appointment confirmed — customer notified & date marked booked."
          : action === "declined"
          ? "Appointment declined and customer notified."
          : "Appointment cancelled and customer notified."
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to update appointment status.");
    } finally {
      setUpdatingAptId(null);
    }
  };

  const pendingCount = appointments.filter(
    (a) => String(a.status || "").toLowerCase() === "pending"
  ).length;

  return (
    <div className="w-full max-w-5xl mx-auto px-4 py-4 sm:py-8 flex flex-col md:flex-row gap-6 pb-24">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-3 mb-6 flex-wrap">
          <div className="w-12 h-12 bg-blue-100 border border-black rounded-xl flex items-center justify-center flex-shrink-0">
            <CalendarIcon className="w-6 h-6 text-blue-700" />
          </div>
          <div className="flex-1 min-w-[180px]">
            <h1 className="text-2xl font-bold text-black">Smart Schedule</h1>
            <p className="text-sm text-black/70">Manage your assigned jobs, confirmed appointments, and calendar exports</p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/availability"
              className="flex items-center gap-1.5 bg-white border border-black text-black px-3 py-2 rounded-xl text-xs font-bold hover:bg-slate-50 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Hours & Days Off
            </Link>
            <button
              onClick={() => setInsightsOpen((prev) => !prev)}
              className="flex items-center gap-2 bg-slate-900 text-white px-4 py-2 rounded-xl text-xs font-bold hover:bg-slate-800 transition-all"
            >
              <Sparkles className="w-4 h-4 text-amber-300" />
              {insightsOpen ? "Hide Planner" : "Schedule Gaps"}
            </button>
          </div>
        </div>

        {/* Unified Tabs */}
        <div className="flex items-center bg-slate-100 border border-black p-1.5 rounded-2xl mb-6">
          <button
            onClick={() => handleTabChange("schedule")}
            className={cn(
              "flex-1 py-2.5 text-sm font-bold rounded-xl transition-all",
              activeTab === "schedule"
                ? "bg-white text-black border border-black shadow-sm"
                : "text-black/60 hover:text-black"
            )}
          >
            Agenda
          </button>
          <button
            onClick={() => handleTabChange("appointments")}
            className={cn(
              "flex-1 py-2.5 text-sm font-bold rounded-xl transition-all flex items-center justify-center",
              activeTab === "appointments"
                ? "bg-white text-black border border-black shadow-sm"
                : "text-black/60 hover:text-black"
            )}
          >
            Appointments
            {pendingCount > 0 && (
              <span className="ml-2 inline-flex items-center justify-center bg-red-600 text-white text-[10px] min-w-[18px] h-[18px] px-1 rounded-full">
                {pendingCount}
              </span>
            )}
          </button>
        </div>

        {activeTab === "schedule" ? (
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-black overflow-hidden shadow-sm">
              <div className="p-4 border-b border-black">
                <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
                  <h3 className="font-bold text-lg text-black capitalize flex-shrink-0">{displayTitle}</h3>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={() => handleShiftOffset(-1)}
                      aria-label="Previous period"
                      className="w-8 h-8 rounded-full border border-black flex items-center justify-center hover:bg-slate-50 transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4 text-black" />
                    </button>

                    <div className="relative">
                      <button
                        onClick={() => setShowViewMenu(!showViewMenu)}
                        className="flex items-center gap-1 px-4 py-1.5 text-xs font-bold bg-slate-100 border border-black text-black rounded-full hover:bg-slate-200 transition-colors capitalize"
                      >
                        {viewFilter === "today" ? "Today" : viewFilter === "week" ? "This Week" : "This Month"}
                        <ChevronDown className="w-3 h-3 ml-1" />
                      </button>

                      {showViewMenu && (
                        <div className="absolute top-full right-0 mt-1 w-36 bg-white rounded-xl shadow-lg border border-black overflow-hidden z-20">
                          <button
                            onClick={() => {
                              setViewFilter("today");
                              setShowViewMenu(false);
                              setTimeOffset(0);
                              setSelectedDate(new Date());
                            }}
                            className="w-full text-left px-4 py-2.5 text-sm font-semibold text-black hover:bg-slate-50 transition-colors"
                          >
                            Today
                          </button>
                          <button
                            onClick={() => {
                              setViewFilter("week");
                              setShowViewMenu(false);
                              setTimeOffset(0);
                              setSelectedDate(new Date());
                            }}
                            className="w-full text-left px-4 py-2.5 text-sm font-semibold text-black hover:bg-slate-50 transition-colors"
                          >
                            This Week
                          </button>
                          <button
                            onClick={() => {
                              setViewFilter("month");
                              setShowViewMenu(false);
                              setTimeOffset(0);
                              setSelectedDate(new Date());
                            }}
                            className="w-full text-left px-4 py-2.5 text-sm font-semibold text-black hover:bg-slate-50 transition-colors"
                          >
                            This Month
                          </button>
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => handleShiftOffset(1)}
                      aria-label="Next period"
                      className="w-8 h-8 rounded-full border border-black flex items-center justify-center hover:bg-slate-50 transition-colors"
                    >
                      <ChevronRight className="w-4 h-4 text-black" />
                    </button>
                  </div>
                </div>

                <div
                  ref={scrollContainerRef}
                  className="flex gap-2 w-full justify-start sm:justify-between overflow-x-auto pb-2 scrollbar-hide scroll-smooth px-1"
                >
                  {days.map((date) => {
                    const key = format(date, "yyyy-MM-dd");
                    const isSelected = isSameDay(date, selectedDate);
                    const dayItemCount =
                      events.filter((e) => extractJobScheduledDateKey(e) === key).length +
                      appointments.filter(
                        (a) =>
                          String(a.status || "").toLowerCase() === "confirmed" &&
                          toLocalDateKey(a.date) === key
                      ).length;

                    return (
                      <button
                        key={key}
                        id={`day-btn-${key}`}
                        onClick={() => setSelectedDate(date)}
                        className={cn(
                          "flex flex-col items-center justify-center w-16 h-20 rounded-2xl transition-all flex-shrink-0 border relative",
                          isSelected
                            ? "bg-blue-600 text-white border-black shadow-sm"
                            : "bg-slate-50 text-black border-black/20 hover:bg-slate-100"
                        )}
                      >
                        <span className="text-xs font-semibold uppercase">{format(date, "EEE")}</span>
                        <span className="text-xl font-bold">{format(date, "d")}</span>
                        {dayItemCount > 0 && (
                          <span
                            className={cn(
                              "w-1.5 h-1.5 rounded-full absolute bottom-1.5",
                              isSelected ? "bg-white" : "bg-blue-600"
                            )}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="p-6">
                <div className="flex justify-between items-center mb-4 flex-wrap gap-2">
                  <h3 className="font-bold text-lg text-black">
                    {format(selectedDate, "EEEE, MMMM do")}
                  </h3>
                  <button
                    onClick={() => setSyncModalOpen(true)}
                    className="text-xs font-bold text-black bg-slate-50 border border-black px-3 py-1.5 rounded-xl hover:bg-slate-100 whitespace-nowrap flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5 text-blue-600" />
                    Sync / Export Calendar
                  </button>
                </div>

                <div className="space-y-4">
                  {selectedDayJobs.length === 0 && selectedDayConfirmedAppointments.length === 0 ? (
                    <div className="py-10 flex flex-col items-center justify-center text-center">
                      <div className="w-14 h-14 bg-slate-50 border border-black rounded-2xl flex items-center justify-center mb-4">
                        <Clock className="w-7 h-7 text-black/60" />
                      </div>
                      <p className="text-black font-bold">
                        No jobs or confirmed appointments on {format(selectedDate, "MMM do")}.
                      </p>
                      <p className="text-black/70 text-sm mt-1">
                        Browse matching local jobs or check your Schedule Gaps planner to fill open slots.
                      </p>
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                        <button
                          onClick={() => navigate("/job-feed")}
                          className="flex items-center gap-2 bg-slate-900 text-white px-5 py-2.5 rounded-xl font-bold text-sm hover:bg-slate-800 transition-colors"
                        >
                          <BrainCircuit className="w-4 h-4" />
                          Browse Matching Jobs
                        </button>
                        <button
                          onClick={() => setInsightsOpen(true)}
                          className="flex items-center gap-2 bg-white border border-black text-black px-4 py-2.5 rounded-xl font-bold text-sm hover:bg-slate-50 transition-colors"
                        >
                          <Sparkles className="w-4 h-4 text-blue-600" />
                          View Open Gaps
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {selectedDayConfirmedAppointments.map((apt) => (
                        <div
                          key={apt.id}
                          className="p-4 rounded-2xl border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white relative"
                        >
                          <div className="flex gap-4 items-center min-w-0">
                            <div className="w-14 h-14 bg-blue-50 border border-black rounded-xl flex-shrink-0 flex items-center justify-center text-blue-700">
                              <CalendarClock className="w-7 h-7" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap mb-0.5">
                                <span className="bg-green-100 text-black border border-black text-[10px] font-black uppercase px-2 py-0.5 rounded">
                                  Confirmed Appointment
                                </span>
                              </div>
                              <h4 className="font-bold text-black truncate">
                                {apt.serviceName || "Client Appointment"}
                              </h4>
                              <div className="flex flex-wrap items-center gap-3 text-xs text-black/80 mt-1">
                                <span className="flex items-center gap-1 font-semibold">
                                  <Clock className="w-3.5 h-3.5" /> {apt.startTime || "TBC"} ({apt.durationMinutes || 60}m)
                                </span>
                                {apt.customerName && <span className="font-semibold">{apt.customerName}</span>}
                                <span className="flex items-center gap-1">
                                  <MapPin className="w-3.5 h-3.5" /> {apt.location || "Customer Location"}
                                </span>
                              </div>
                              {apt.notes && (
                                <p className="text-xs mt-1.5 italic text-black/75">"{apt.notes}"</p>
                              )}
                            </div>
                          </div>
                          <button
                            onClick={() => handleSyncItemToGoogle(apt, "appointment")}
                            disabled={syncingJobId === apt.id || syncedJobIds.includes(apt.id)}
                            className={cn(
                              "self-start sm:self-center px-3 py-1.5 text-xs font-bold rounded-xl border flex items-center gap-1.5 transition-all shrink-0",
                              syncedJobIds.includes(apt.id)
                                ? "bg-emerald-50 text-black border-black"
                                : "bg-slate-900 text-white border-black hover:bg-blue-600"
                            )}
                          >
                            {syncingJobId === apt.id ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : syncedJobIds.includes(apt.id) ? (
                              <CalendarCheck className="w-3.5 h-3.5 text-emerald-700" />
                            ) : (
                              <CalendarIcon className="w-3.5 h-3.5 text-blue-300" />
                            )}
                            <span>{syncedJobIds.includes(apt.id) ? "In Google Cal" : "Sync to Google"}</span>
                          </button>
                        </div>
                      ))}

                      {selectedDayJobs.map((evt) => (
                        <div
                          key={evt.id}
                          className="p-4 rounded-2xl border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50"
                        >
                          <div className="flex gap-4 items-center min-w-0">
                            <div className="w-14 h-14 bg-blue-100 border border-black rounded-xl flex-shrink-0 flex items-center justify-center text-blue-700">
                              <CalendarDays className="w-7 h-7" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap mb-0.5">
                                <span className="bg-white text-black border border-black text-[10px] font-black uppercase px-2 py-0.5 rounded">
                                  {String(evt.status || "accepted").replace(/_/g, " ")}
                                </span>
                                {evt.isConfirmedByTradesperson === false && (
                                  <span className="bg-amber-100 text-black border border-black text-[10px] font-black uppercase px-2 py-0.5 rounded">
                                    Needs Start Confirmation
                                  </span>
                                )}
                              </div>
                              <Link
                                to={`/job/${evt.id}`}
                                className="font-bold text-black hover:underline flex items-center gap-1 truncate"
                              >
                                <span className="truncate">{evt.title || "Scheduled Trade Job"}</span>
                                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                              </Link>
                              <div className="flex flex-wrap items-center gap-3 text-xs text-black/80 mt-1">
                                <span className="flex items-center gap-1 font-semibold">
                                  <Clock className="w-3.5 h-3.5" /> {extractJobDisplayTimeRange(evt)}
                                </span>
                                <span className="flex items-center gap-1">
                                  <MapPin className="w-3.5 h-3.5" /> {evt.location || evt.postcodeArea || evt.city || "Client address"}
                                </span>
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Link
                              to={`/job/${evt.id}`}
                              className="px-3 py-1.5 text-xs font-bold rounded-xl border border-black bg-white text-black hover:bg-slate-100"
                            >
                              Open Job
                            </Link>
                            <button
                              onClick={() => handleSyncItemToGoogle(evt, "job")}
                              disabled={syncingJobId === evt.id || syncedJobIds.includes(evt.id)}
                              className={cn(
                                "px-3 py-1.5 text-xs font-bold rounded-xl border flex items-center gap-1.5 transition-all shrink-0",
                                syncedJobIds.includes(evt.id)
                                  ? "bg-emerald-50 text-black border-black"
                                  : "bg-slate-900 text-white border-black hover:bg-blue-600"
                              )}
                            >
                              {syncingJobId === evt.id ? (
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              ) : syncedJobIds.includes(evt.id) ? (
                                <CalendarCheck className="w-3.5 h-3.5 text-emerald-700" />
                              ) : (
                                <CalendarIcon className="w-3.5 h-3.5 text-blue-300" />
                              )}
                              <span>{syncedJobIds.includes(evt.id) ? "In Google Cal" : "Sync to Google"}</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Unscheduled Active Assigned Jobs (never faked onto Today!) */}
            {unscheduledActiveJobs.length > 0 && (
              <div className="bg-amber-50 rounded-2xl border border-black p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-black text-base">
                      Unscheduled Active Jobs ({unscheduledActiveJobs.length})
                    </h3>
                    <p className="text-xs text-black/75">
                      These assigned jobs do not have a confirmed calendar date yet. Open each job to confirm or propose a start date.
                    </p>
                  </div>
                </div>
                <div className="space-y-2">
                  {unscheduledActiveJobs.map((job) => (
                    <Link
                      key={job.id}
                      to={`/job/${job.id}`}
                      className="flex items-center justify-between gap-3 p-3 bg-white border border-black rounded-xl hover:bg-slate-50 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-sm text-black truncate">{job.title || "Assigned Trade Job"}</p>
                        <p className="text-xs text-black/70">
                          {job.postcodeArea || job.city || "Location on job details"} • Status:{" "}
                          {String(job.status || "accepted").replace(/_/g, " ")}
                        </p>
                      </div>
                      <span className="text-xs font-bold text-blue-700 shrink-0 flex items-center gap-1">
                        Set Date <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-black shadow-sm p-6">
              <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-100 border border-black flex items-center justify-center text-blue-700">
                    <CalendarClock className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-black">Appointment Requests</h2>
                    <p className="text-sm text-black/70">
                      Showing bookings for{" "}
                      {viewFilter === "today"
                        ? format(viewRangeStart, "MMM d, yyyy")
                        : viewFilter === "week"
                        ? `week of ${format(viewRangeStart, "MMM d")}`
                        : format(viewRangeStart, "MMMM yyyy")}
                      .
                    </p>
                  </div>
                </div>

                <div className="relative">
                  <button
                    onClick={() => setShowViewMenu(!showViewMenu)}
                    className="flex items-center gap-1 px-4 py-1.5 text-xs font-bold bg-slate-100 border border-black text-black rounded-full hover:bg-slate-200 transition-colors capitalize"
                  >
                    {viewFilter === "today" ? "Today" : viewFilter === "week" ? "This Week" : "This Month"}
                    <ChevronDown className="w-3 h-3 ml-1" />
                  </button>

                  {showViewMenu && (
                    <div className="absolute top-full right-0 mt-1 w-36 bg-white rounded-xl shadow-lg border border-black overflow-hidden z-20">
                      <button
                        onClick={() => {
                          setViewFilter("today");
                          setShowViewMenu(false);
                          setTimeOffset(0);
                          setSelectedDate(new Date());
                        }}
                        className="w-full text-left px-4 py-2.5 text-sm font-semibold text-black hover:bg-slate-50 transition-colors"
                      >
                        Today
                      </button>
                      <button
                        onClick={() => {
                          setViewFilter("week");
                          setShowViewMenu(false);
                          setTimeOffset(0);
                          setSelectedDate(new Date());
                        }}
                        className="w-full text-left px-4 py-2.5 text-sm font-semibold text-black hover:bg-slate-50 transition-colors"
                      >
                        This Week
                      </button>
                      <button
                        onClick={() => {
                          setViewFilter("month");
                          setShowViewMenu(false);
                          setTimeOffset(0);
                          setSelectedDate(new Date());
                        }}
                        className="w-full text-left px-4 py-2.5 text-sm font-semibold text-black hover:bg-slate-50 transition-colors"
                      >
                        This Month
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {displayAppointments.length === 0 ? (
                <div className="text-center py-10 px-4 bg-slate-50 rounded-2xl border border-black">
                  <CalendarDays className="w-10 h-10 text-blue-600 mx-auto mb-3" />
                  <p className="text-sm font-bold text-black">No appointments in this range</p>
                  <p className="text-xs text-black/70 mt-1 max-w-sm mx-auto">
                    Switch to This Month or open{" "}
                    <Link to="/availability?tab=appointments" className="font-bold underline text-blue-700">
                      All Appointment Requests
                    </Link>{" "}
                    to see every booking.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {displayAppointments.map((apt) => {
                    const status = String(apt.status || "pending").toLowerCase();
                    const isBusy = updatingAptId === apt.id;
                    return (
                      <div
                        key={apt.id}
                        className="p-5 border border-black rounded-2xl bg-white shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center flex-wrap gap-2 mb-1">
                            <span
                              className={cn(
                                "text-[10px] uppercase font-black tracking-wider px-2 py-0.5 rounded border border-black",
                                status === "pending"
                                  ? "bg-amber-100 text-black"
                                  : status === "confirmed"
                                  ? "bg-emerald-100 text-black"
                                  : "bg-red-100 text-black"
                              )}
                            >
                              {status === "pending" ? "Awaiting Reply" : status}
                            </span>
                            <span className="text-xs font-semibold text-black/80">
                              {formatCalendarDateSafe(apt.date, "EEE, MMM do yyyy")}
                            </span>
                          </div>
                          <h3 className="font-bold text-black">{apt.serviceName || "Client Appointment"}</h3>
                          <div className="text-sm text-black/80 flex flex-wrap items-center gap-3 mt-1">
                            <span className="flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5" /> {apt.startTime || "TBC"} ({apt.durationMinutes || 60}m)
                            </span>
                            {apt.customerName && <span>{apt.customerName}</span>}
                            <span className="font-bold text-black">£{Number(apt.price || 0).toFixed(2)}</span>
                          </div>
                          {apt.notes && (
                            <p className="text-xs text-black mt-2 bg-slate-50 p-2 rounded-lg border border-black italic">
                              "{apt.notes}"
                            </p>
                          )}
                        </div>

                        {status === "pending" && (
                          <div className="flex sm:flex-col gap-2 w-full sm:w-auto shrink-0">
                            <button
                              onClick={() => handleAppointmentAction(apt.id, "confirmed")}
                              disabled={isBusy}
                              className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-emerald-600 text-white border border-black px-4 py-2 rounded-xl font-bold hover:bg-emerald-700 transition-colors text-sm disabled:opacity-50"
                            >
                              <Check className="w-4 h-4" /> Confirm
                            </button>
                            <button
                              onClick={() => handleAppointmentAction(apt.id, "declined")}
                              disabled={isBusy}
                              className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-white border border-black text-red-700 px-4 py-2 rounded-xl font-bold hover:bg-red-50 transition-colors text-sm disabled:opacity-50"
                            >
                              <XCircle className="w-4 h-4" /> Decline
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Real Schedule Gap & Local Opportunities Sidebar (Zero Mock Data) */}
      {insightsOpen && (
        <div className="w-full md:w-80 bg-white rounded-2xl border border-black shadow-lg flex flex-col overflow-hidden self-start">
          <div className="bg-slate-900 p-5 text-white border-b border-black flex items-start justify-between gap-2">
            <div>
              <div className="w-9 h-9 bg-white/15 rounded-xl flex items-center justify-center mb-3">
                <Sparkles className="w-5 h-5 text-amber-300" />
              </div>
              <h3 className="text-lg font-bold">Schedule Gap Planner</h3>
              <p className="text-white/80 text-xs mt-1">
                Live insights calculated from your real availability, booked jobs, and open local leads.
              </p>
            </div>
            <button
              onClick={() => setInsightsOpen(false)}
              className="p-1.5 rounded-lg hover:bg-white/10"
              aria-label="Close planner"
            >
              <X className="w-4 h-4 text-white" />
            </button>
          </div>

          <div className="p-4 space-y-4">
            <div className="bg-slate-50 border border-black rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-blue-700">
                  Next 7 Days Capacity
                </span>
                <span className="text-xs font-bold text-black">
                  {insights.openDayCountNext7} open day{insights.openDayCountNext7 === 1 ? "" : "s"}
                </span>
              </div>
              <p className="text-xs text-black/80 leading-relaxed">
                {insights.nextOpenDateKey
                  ? `Next open working day: ${formatCalendarDateSafe(insights.nextOpenDateKey, "EEE, MMM d")}.`
                  : "All working days in the next 7 days are currently booked, busy, or off."}
              </p>
              {insights.unscheduledActiveJobsCount > 0 && (
                <p className="text-xs font-bold text-amber-800">
                  {insights.unscheduledActiveJobsCount} active job{insights.unscheduledActiveJobsCount === 1 ? "" : "s"} still need a start date.
                </p>
              )}
              <button
                onClick={() => navigate("/availability")}
                className="w-full py-2 bg-white border border-black text-black rounded-xl font-bold text-xs hover:bg-slate-100 transition-colors"
              >
                Adjust Working Days
              </button>
            </div>

            {insights.openEmergencyLeadsCount > 0 && (
              <div className="bg-orange-50 border border-black rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-orange-800">
                    Live Emergency Leads
                  </span>
                  <span className="text-xs font-black text-black">{insights.openEmergencyLeadsCount} active</span>
                </div>
                <p className="text-xs text-black/80">
                  {insights.openEmergencyLeadsCount} live emergency job{insights.openEmergencyLeadsCount === 1 ? "" : "s"} currently open for quotes in the feed.
                </p>
                <button
                  onClick={() => navigate("/job-feed")}
                  className="w-full py-2 bg-slate-900 text-white rounded-xl font-bold text-xs hover:bg-slate-800 transition-colors flex items-center justify-center gap-1.5"
                >
                  <Zap className="w-3.5 h-3.5 text-amber-300" /> View Live Job Feed
                </button>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-black">
                Live Open Leads ({insights.topOpenLeads.length})
              </p>
              {insights.topOpenLeads.length === 0 ? (
                <p className="text-xs text-black/70 bg-slate-50 border border-black rounded-xl p-3">
                  No open public leads loaded right now. Open the full Job Feed to search by category and distance.
                </p>
              ) : (
                insights.topOpenLeads.map((lead) => (
                  <div
                    key={lead.id}
                    className="bg-white border border-black rounded-xl p-3 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-xs text-black line-clamp-1">{lead.title}</span>
                      {lead.estimateMax && (
                        <span className="font-bold text-emerald-700 text-xs shrink-0">
                          Up to £{lead.estimateMax}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-black/70 flex items-center gap-1">
                      <MapPin className="w-3 h-3 shrink-0" /> {lead.postcodeArea} • {lead.category}
                    </p>
                    <button
                      onClick={() => navigate(`/job/${lead.id}`)}
                      className="w-full py-1.5 bg-blue-600 text-white rounded-lg font-bold text-xs hover:bg-blue-700 transition-colors flex items-center justify-center gap-1"
                    >
                      Review & Quote <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                ))
              )}
              <button
                onClick={() => navigate("/job-feed")}
                className="w-full py-2 bg-slate-100 border border-black text-black rounded-xl font-bold text-xs hover:bg-slate-200 transition-colors"
              >
                Open Full Job Feed
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sync / Export Calendar Modal */}
      {syncModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <div className="bg-white rounded-2xl border border-black w-full max-w-md overflow-hidden shadow-2xl flex flex-col">
            <div className="p-6 border-b border-black flex items-center justify-between">
              <h2 className="text-xl font-bold text-black">Sync & Export Calendar</h2>
              <button
                onClick={() => setSyncModalOpen(false)}
                className="p-2 hover:bg-slate-100 rounded-full transition-colors"
                aria-label="Close modal"
              >
                <X className="w-5 h-5 text-black" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-black/75 text-sm">
                Push scheduled jobs directly to Google Calendar or download a universal <code>.ics</code> schedule file for Apple Calendar and Microsoft Outlook.
              </p>

              {syncError && (
                <div className="p-3 bg-red-50 text-black text-xs rounded-xl border border-black">
                  {syncError}
                </div>
              )}

              <div className="space-y-3">
                <div className="flex items-center justify-between p-4 rounded-2xl border border-black bg-slate-50 gap-3">
                  <div>
                    <span className="font-bold text-black block text-sm">Google Calendar</span>
                    <span className="text-xs text-black/70 block">
                      {googleConnected
                        ? "Connected — 1-tap API event sync enabled"
                        : "Connect Google OAuth or use 1-tap web templates"}
                    </span>
                  </div>
                  {googleConnected ? (
                    <button
                      onClick={handleDisconnectGoogleCalendar}
                      className="text-xs font-bold text-red-700 bg-red-50 border border-black px-3 py-1.5 rounded-xl hover:bg-red-100 shrink-0"
                    >
                      Disconnect
                    </button>
                  ) : (
                    <button
                      onClick={handleConnectGoogleCalendar}
                      className="text-xs font-bold text-white bg-blue-600 border border-black px-3 py-1.5 rounded-xl hover:bg-blue-700 shrink-0"
                    >
                      Connect
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between p-4 rounded-2xl border border-black bg-slate-50 gap-3">
                  <div>
                    <span className="font-bold text-black block text-sm">Apple Calendar & Outlook (.ics)</span>
                    <span className="text-xs text-black/70 block">
                      Download all confirmed appointments & scheduled jobs as a standard calendar file
                    </span>
                  </div>
                  <button
                    onClick={handleDownloadIcs}
                    className="text-xs font-bold text-white bg-slate-900 border border-black px-3 py-1.5 rounded-xl hover:bg-slate-800 shrink-0 flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export .ics
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
