import React, { useState, useEffect, useMemo } from "react";
import {
  db,
  doc,
  getDoc,
  setDoc,
  handleFirestoreError,
  OperationType,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
} from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Save,
  Check,
  AlertCircle,
  Settings,
  CheckCircle2,
  Clock,
  CalendarDays,
  HelpCircle,
  X,
  Zap,
  CalendarClock,
  Plus,
  Trash2,
  Calendar as CalendarIcon,
  XCircle,
} from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { cn } from "@/src/lib/utils";
import { toast } from "sonner";
import {
  format,
  addMonths,
  subMonths,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  isSameMonth,
  isSameDay,
  startOfWeek,
  endOfWeek,
  isBefore,
  startOfDay,
} from "date-fns";
import { isProfileAcceptingNewWork } from "@/src/lib/marketplaceContracts";
import { sanitizePublicProfilePayload } from "@/src/lib/publicProfileProjection";
import {
  DEFAULT_WEEKLY_AVAILABILITY,
  WEEKDAY_KEYS,
  WeeklyAvailabilityMap,
  OverrideStatus,
  normalizeWeeklyAvailability,
  validateWeeklyAvailabilityHours,
  resolveCalendarDayStatus,
  buildNextDateOverrides,
  mergeCalendarTradeJobs,
  sortAppointmentsForTrader,
  formatCalendarDateSafe,
  isAppointmentsAddonActive,
} from "@/src/lib/availabilityCalendarHelpers";

const timeOptions: string[] = [];
for (let i = 0; i < 24; i++) {
  const hour = i.toString().padStart(2, "0");
  timeOptions.push(`${hour}:00`);
  timeOptions.push(`${hour}:30`);
}

interface BookableServiceDraft {
  id: string;
  name: string;
  price: string;
  durationMinutes: string;
}

export default function Availability() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialTab = (() => {
    const param = String(searchParams.get("tab") || "").toLowerCase();
    if (param === "standard" || param === "appointments" || param === "calendar") {
      return param;
    }
    return "calendar";
  })();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingOverrides, setSavingOverrides] = useState(false);
  const [updatingAptId, setUpdatingAptId] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  const [activeTab, setActiveTab] = useState<"calendar" | "standard" | "appointments">(initialTab);
  const [jobsByAccepted, setJobsByAccepted] = useState<any[]>([]);
  const [jobsByAssigned, setJobsByAssigned] = useState<any[]>([]);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [isAcceptingRequests, setIsAcceptingRequests] = useState(true);
  const [showHowItWorks, setShowHowItWorks] = useState(false);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [selectedDates, setSelectedDates] = useState<Date[]>([]);
  const [dateOverrides, setDateOverrides] = useState<Record<string, OverrideStatus>>({});
  const [availability, setAvailability] = useState<WeeklyAvailabilityMap>(DEFAULT_WEEKLY_AVAILABILITY);

  // Bookable Services Editor state (for Appointments Add-on subscribers)
  const [userDocSnapshot, setUserDocSnapshot] = useState<Record<string, any> | null>(null);
  const [serviceDrafts, setServiceDrafts] = useState<BookableServiceDraft[]>([]);
  const [savingServices, setSavingServices] = useState(false);
  const [newSvcName, setNewSvcName] = useState("");
  const [newSvcPrice, setNewSvcPrice] = useState("45");
  const [newSvcDuration, setNewSvcDuration] = useState("60");

  // Sync URL ?tab=... parameter
  useEffect(() => {
    const param = String(searchParams.get("tab") || "").toLowerCase();
    if (param === "standard" || param === "appointments" || param === "calendar") {
      setActiveTab(param);
    }
  }, [searchParams]);

  const handleTabChange = (nextTab: "calendar" | "standard" | "appointments") => {
    setActiveTab(nextTab);
    setSearchParams({ tab: nextTab }, { replace: true });
  };

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsavedChanges) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasUnsavedChanges]);

  const weekDays: Array<{ key: keyof WeeklyAvailabilityMap; label: string }> = [
    { key: "monday", label: "Monday" },
    { key: "tuesday", label: "Tuesday" },
    { key: "wednesday", label: "Wednesday" },
    { key: "thursday", label: "Thursday" },
    { key: "friday", label: "Friday" },
    { key: "saturday", label: "Saturday" },
    { key: "sunday", label: "Sunday" },
  ];

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    const fetchAvailability = async () => {
      try {
        const docRef = doc(db, "users", user.uid);
        const docSnap = await getDoc(docRef);
        if (!cancelled && docSnap.exists()) {
          const data = docSnap.data();
          setUserDocSnapshot(data);
          if (data.availability) {
            setAvailability(normalizeWeeklyAvailability(data.availability));
          }
          if (data.dateOverrides && typeof data.dateOverrides === "object") {
            setDateOverrides(data.dateOverrides);
          }
          setIsAcceptingRequests(isProfileAcceptingNewWork(data));

          const existingServices: any[] = Array.isArray(data.appointmentSettings?.services)
            ? data.appointmentSettings.services
            : [];
          setServiceDrafts(
            existingServices.map((s) => ({
              id: String(s.id || `svc_${Math.random().toString(36).slice(2, 8)}`),
              name: String(s.name || ""),
              price: String(s.price ?? 0),
              durationMinutes: String(s.durationMinutes ?? 60),
            }))
          );
        }
      } catch (err) {
        console.error("Error fetching availability:", err);
        handleFirestoreError(err, OperationType.GET, `users/${user.uid}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchAvailability();

    // Appointments listener with resilient fallback if composite index is building
    let unsubAptFallback: (() => void) | null = null;
    const qAptOrdered = query(
      collection(db, "appointments"),
      where("traderId", "==", user.uid),
      orderBy("date", "desc"),
      limit(100)
    );
    const unsubApt = onSnapshot(
      qAptOrdered,
      (snapshot) => {
        const rows = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) }));
        setAppointments(sortAppointmentsForTrader(rows));
      },
      (err) => {
        console.warn("Ordered appointments query fell back to unordered:", err?.message || err);
        const qFallback = query(
          collection(db, "appointments"),
          where("traderId", "==", user.uid),
          limit(100)
        );
        unsubAptFallback = onSnapshot(
          qFallback,
          (snap) => {
            const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) }));
            setAppointments(sortAppointmentsForTrader(rows));
          },
          (fallbackErr) => {
            console.error("Error fetching appointments:", fallbackErr);
          }
        );
      }
    );

    // Dual-field canonical job listeners (acceptedTradespersonId + assignedTraderId)
    const qJobsAccepted = query(
      collection(db, "jobs"),
      where("acceptedTradespersonId", "==", user.uid),
      limit(100)
    );
    const unsubJobsAccepted = onSnapshot(
      qJobsAccepted,
      (snapshot) => {
        setJobsByAccepted(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) })));
      },
      (err) => {
        console.error("Error fetching accepted jobs:", err);
      }
    );

    const qJobsAssigned = query(
      collection(db, "jobs"),
      where("assignedTraderId", "==", user.uid),
      limit(100)
    );
    const unsubJobsAssigned = onSnapshot(
      qJobsAssigned,
      (snapshot) => {
        setJobsByAssigned(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) })));
      },
      (err) => {
        console.error("Error fetching assigned jobs:", err);
      }
    );

    return () => {
      cancelled = true;
      unsubApt();
      if (unsubAptFallback) unsubAptFallback();
      unsubJobsAccepted();
      unsubJobsAssigned();
    };
  }, [user]);

  const jobs = useMemo(
    () => mergeCalendarTradeJobs([jobsByAccepted, jobsByAssigned]),
    [jobsByAccepted, jobsByAssigned]
  );

  const hasAppointmentsSubscription = useMemo(
    () => isAppointmentsAddonActive(userDocSnapshot || profile),
    [userDocSnapshot, profile]
  );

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
      if (action === "confirmed" && data.date) {
        setDateOverrides((prev) => ({ ...prev, [data.date]: "booked" }));
      }
      toast.success(
        action === "confirmed"
          ? "Appointment confirmed — customer notified & calendar updated."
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

  const handleAddServiceDraft = () => {
    const cleanName = newSvcName.trim();
    const numericPrice = Number(newSvcPrice);
    const numericDuration = Math.round(Number(newSvcDuration));

    if (cleanName.length < 2 || cleanName.length > 80) {
      toast.error("Service name must be between 2 and 80 characters.");
      return;
    }
    if (!Number.isFinite(numericPrice) || numericPrice < 0 || numericPrice > 10000) {
      toast.error("Enter a valid price between £0 and £10,000.");
      return;
    }
    if (!Number.isFinite(numericDuration) || numericDuration < 15 || numericDuration > 480) {
      toast.error("Duration must be between 15 and 480 minutes.");
      return;
    }
    if (serviceDrafts.length >= 12) {
      toast.error("Maximum 12 bookable services allowed.");
      return;
    }

    setServiceDrafts((prev) => [
      ...prev,
      {
        id: `svc_${Date.now().toString(36)}`,
        name: cleanName,
        price: String(Math.round(numericPrice * 100) / 100),
        durationMinutes: String(numericDuration),
      },
    ]);
    setNewSvcName("");
    setNewSvcPrice("45");
    setNewSvcDuration("60");
  };

  const handleSaveBookableServices = async () => {
    if (!user || savingServices) return;
    setSavingServices(true);
    try {
      const token = await user.getIdToken();
      const payloadServices = serviceDrafts.map((s) => ({
        id: s.id,
        name: s.name.trim(),
        price: Number(s.price),
        durationMinutes: Math.round(Number(s.durationMinutes)),
      }));
      const res = await fetch("/api/appointments/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ services: payloadServices }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to save bookable services.");
      }
      toast.success("Bookable services updated and synced to your public profile.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to save bookable services.");
    } finally {
      setSavingServices(false);
    }
  };

  const handleSaveStandard = async () => {
    if (!user) return;
    const validation = validateWeeklyAvailabilityHours(availability);
    if (!validation.valid) {
      setError(validation.message || "Please ensure every active day has an end time after its start time.");
      toast.error(validation.message || "Invalid working hours.");
      return;
    }

    setSaving(true);
    setError(null);
    setSuccess(false);

    try {
      await setDoc(
        doc(db, "users", user.uid),
        {
          availability,
          isAcceptingRequests,
          acceptingNewWork: isAcceptingRequests,
        },
        { merge: true }
      );
      await setDoc(
        doc(db, "public_profiles", user.uid),
        sanitizePublicProfilePayload({
          availability,
          isAcceptingRequests,
          acceptingNewWork: isAcceptingRequests,
        }),
        { merge: true }
      ).catch((pubErr) => console.warn("Public profile availability sync skipped:", pubErr));
      setSuccess(true);
      setHasUnsavedChanges(false);
      toast.success("Standard working hours saved.");
      setTimeout(() => setSuccess(false), 3000);
    } catch (err: any) {
      console.error("Error saving availability:", err);
      setError(err.message || "Failed to save availability");
      handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSetOverride = async (status: OverrideStatus) => {
    if (!user || selectedDates.length === 0 || savingOverrides) return;

    const systemBookedCount = selectedDates.filter(
      (d) =>
        resolveCalendarDayStatus(d, { dateOverrides, availability, jobs, appointments }).bookedBySystem
    ).length;

    const previousOverrides = dateOverrides;
    const newOverrides = buildNextDateOverrides(dateOverrides, selectedDates, status, availability);

    setDateOverrides(newOverrides);
    setSelectedDates([]);
    setSavingOverrides(true);

    try {
      await setDoc(
        doc(db, "users", user.uid),
        {
          dateOverrides: newOverrides,
        },
        { merge: true }
      );
      await setDoc(
        doc(db, "public_profiles", user.uid),
        sanitizePublicProfilePayload({
          dateOverrides: newOverrides,
        }),
        { merge: true }
      ).catch((pubErr) => console.warn("Public profile dateOverrides sync skipped:", pubErr));

      if (status === "available" && systemBookedCount > 0) {
        toast.info(
          "Manual override cleared. Dates with active booked jobs or confirmed appointments stay marked Booked until rescheduled."
        );
      } else {
        toast.success(
          status === "available"
            ? "Selected dates marked Available."
            : status === "busy"
            ? "Selected dates marked Busy."
            : "Selected dates marked Booked."
        );
      }
    } catch (err) {
      console.error("Error saving date override:", err);
      setDateOverrides(previousOverrides);
      handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
      toast.error("Could not save calendar update. Please try again.");
    } finally {
      setSavingOverrides(false);
    }
  };

  const toggleDateSelection = (day: Date) => {
    setSelectedDates((prev) => {
      const isSelected = prev.some((d) => isSameDay(d, day));
      if (isSelected) {
        return prev.filter((d) => !isSameDay(d, day));
      }
      return [...prev, day];
    });
  };

  const toggleDay = (dayKey: keyof WeeklyAvailabilityMap) => {
    setHasUnsavedChanges(true);
    setError(null);
    setAvailability((prev) => ({
      ...prev,
      [dayKey]: { ...prev[dayKey], active: !prev[dayKey].active },
    }));
  };

  const toggleAcceptingRequests = async () => {
    const previousValue = isAcceptingRequests;
    const newValue = !isAcceptingRequests;
    setIsAcceptingRequests(newValue);

    if (!user) return;

    try {
      await setDoc(
        doc(db, "users", user.uid),
        {
          isAcceptingRequests: newValue,
          acceptingNewWork: newValue,
        },
        { merge: true }
      );
      await setDoc(
        doc(db, "public_profiles", user.uid),
        sanitizePublicProfilePayload({
          isAcceptingRequests: newValue,
          acceptingNewWork: newValue,
        }),
        { merge: true }
      ).catch((pubErr) => console.warn("Public profile availability toggle sync skipped:", pubErr));
      toast.success(
        newValue
          ? "You are now accepting new work and visible in search."
          : "New work paused — you won't receive new leads or quote requests."
      );
    } catch (err) {
      console.error("Error saving availability toggle:", err);
      setIsAcceptingRequests(previousValue);
      handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
      toast.error("Failed to update availability status.");
    }
  };

  const updateTime = (dayKey: keyof WeeklyAvailabilityMap, field: "start" | "end", value: string) => {
    setHasUnsavedChanges(true);
    setError(null);
    setAvailability((prev) => ({
      ...prev,
      [dayKey]: { ...prev[dayKey], [field]: value },
    }));
  };

  const nextMonth = () => setCurrentMonth(addMonths(currentMonth, 1));
  const prevMonth = () => setCurrentMonth(subMonths(currentMonth, 1));

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="w-12 h-12 animate-spin text-blue-600" />
      </div>
    );
  }

  const monthStart = startOfMonth(currentMonth);
  const monthEnd = endOfMonth(monthStart);
  const startDate = startOfWeek(monthStart, { weekStartsOn: 1 });
  const endDate = endOfWeek(monthEnd, { weekStartsOn: 1 });
  const calendarDays = eachDayOfInterval({ start: startDate, end: endDate });

  let availableCount = 0;
  let offCount = 0;
  let busyCount = 0;
  let bookedCount = 0;

  eachDayOfInterval({ start: monthStart, end: monthEnd }).forEach((day) => {
    const { status } = resolveCalendarDayStatus(day, {
      dateOverrides,
      availability,
      jobs,
      appointments,
    });
    if (status === "busy") busyCount++;
    else if (status === "booked") bookedCount++;
    else if (status === "off") offCount++;
    else availableCount++;
  });

  const pendingAppointmentsCount = appointments.filter(
    (a) => String(a.status || "").toLowerCase() === "pending"
  ).length;

  return (
    <div className="max-w-2xl mx-auto pb-24">
      <div className="flex items-center gap-3 mb-6 flex-wrap">
        <button
          onClick={() => navigate(-1)}
          className="p-2.5 bg-white border border-black rounded-xl shadow-sm hover:bg-slate-50 hover:shadow-md transition-all group"
          aria-label="Go back"
        >
          <ChevronLeft className="w-6 h-6 text-black group-hover:-translate-x-0.5 transition-transform" />
        </button>
        <h1 className="text-2xl font-bold text-black flex items-center gap-2">
          My Availability
        </h1>
        <div className="ml-auto flex items-center gap-2">
          <Link
            to="/trader/calendar"
            className="text-xs font-bold text-black hover:bg-slate-100 bg-white border border-black px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition-colors"
          >
            <CalendarIcon className="w-3.5 h-3.5 text-blue-600" />
            Smart Schedule
          </Link>
          <button
            onClick={() => setShowHowItWorks(true)}
            className="text-xs font-bold text-blue-700 hover:bg-blue-100 bg-blue-50 border border-black px-3 py-1.5 rounded-xl flex items-center gap-1 transition-colors"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            How it works
          </button>
        </div>
      </div>

      {/* Global Toggle */}
      <div className="bg-white rounded-2xl border border-black shadow-sm p-6 mb-6">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="font-bold text-black">Accepting New Work</h3>
            <p className="text-xs text-black/70">Toggle off to pause all quote requests, bookings, and search visibility.</p>
          </div>
          <button
            onClick={toggleAcceptingRequests}
            aria-label="Toggle accepting new work"
            className={cn(
              "w-14 h-7 rounded-full transition-colors relative shrink-0",
              isAcceptingRequests ? "bg-green-600" : "bg-slate-300"
            )}
          >
            <span
              className={cn(
                "absolute top-1 left-1 w-5 h-5 bg-white rounded-full transition-transform",
                isAcceptingRequests ? "translate-x-7" : "translate-x-0"
              )}
            />
          </button>
        </div>
        {!isAcceptingRequests && (
          <div className="mt-4 p-3 bg-amber-50 border border-black rounded-xl flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <p className="text-xs text-black leading-relaxed">
              <strong>Requests Paused:</strong> You won't receive new quote requests or appointment bookings while this is off. Existing jobs and conversations remain active.
            </p>
          </div>
        )}
      </div>

      {/* Pro Tip Section */}
      <div className="bg-blue-50 border border-black rounded-2xl p-6 mb-8">
        <div className="flex items-center gap-3 mb-3">
          <div className="w-8 h-8 rounded-xl bg-blue-600 flex items-center justify-center">
            <Zap className="w-4 h-4 text-white" />
          </div>
          <h3 className="font-bold text-black">Pro Tip: Don't Miss Future Work</h3>
        </div>
        <div className="space-y-3">
          <p className="text-sm text-black leading-relaxed">
            Even when you're busy on a job, we recommend keeping <strong>"Accepting New Work"</strong> toggled <strong>ON</strong> and marking specific dates Busy on your calendar.
          </p>
          <ul className="space-y-2">
            <li className="flex items-start gap-2 text-xs text-black">
              <Check className="w-3.5 h-3.5 mt-0.5 shrink-0 text-blue-700" />
              <span>Homeowners can still book dates when you are free.</span>
            </li>
            <li className="flex items-start gap-2 text-xs text-black">
              <Check className="w-3.5 h-3.5 mt-0.5 shrink-0 text-blue-700" />
              <span>Your "Busy Today" badge automatically syncs to your public profile.</span>
            </li>
            <li className="flex items-start gap-2 text-xs text-black">
              <Check className="w-3.5 h-3.5 mt-0.5 shrink-0 text-blue-700" />
              <span>Only toggle OFF if you are on holiday or fully booked for several weeks.</span>
            </li>
          </ul>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex bg-slate-100 border border-black p-1 rounded-2xl mb-6">
        <button
          onClick={() => handleTabChange("calendar")}
          className={cn(
            "flex-1 py-2.5 text-sm font-bold rounded-xl transition-all",
            activeTab === "calendar" ? "bg-white text-black border border-black shadow-sm" : "text-black/60 hover:text-black"
          )}
        >
          Calendar
        </button>
        <button
          onClick={() => handleTabChange("standard")}
          className={cn(
            "flex-1 py-2.5 text-sm font-bold rounded-xl transition-all",
            activeTab === "standard" ? "bg-white text-black border border-black shadow-sm" : "text-black/60 hover:text-black"
          )}
        >
          Standard Hours
        </button>
        <button
          onClick={() => handleTabChange("appointments")}
          className={cn(
            "flex-1 py-2.5 text-sm font-bold rounded-xl transition-all flex items-center justify-center",
            activeTab === "appointments" ? "bg-white text-black border border-black shadow-sm" : "text-black/60 hover:text-black"
          )}
        >
          Appointments
          {pendingAppointmentsCount > 0 && (
            <span className="ml-2 inline-flex items-center justify-center bg-red-600 text-white text-[10px] min-w-[18px] h-[18px] px-1 rounded-full">
              {pendingAppointmentsCount}
            </span>
          )}
        </button>
      </div>

      {activeTab === "calendar" ? (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-black shadow-sm p-6">
            {/* Calendar Header */}
            <div className="flex items-center justify-between mb-6">
              <button onClick={prevMonth} className="p-2 hover:bg-slate-100 rounded-xl border border-black/10 transition-colors" aria-label="Previous month">
                <ChevronLeft className="w-5 h-5 text-black" />
              </button>
              <h2 className="text-xl font-bold text-black">
                {format(currentMonth, "MMMM yyyy")}
              </h2>
              <button onClick={nextMonth} className="p-2 hover:bg-slate-100 rounded-xl border border-black/10 transition-colors" aria-label="Next month">
                <ChevronRight className="w-5 h-5 text-black" />
              </button>
            </div>

            {/* Stats Summary */}
            <div className="grid grid-cols-4 gap-2 sm:gap-4 mb-6 p-4 bg-slate-50 rounded-2xl border border-black">
              <div className="text-center">
                <div className="w-2.5 h-2.5 bg-green-500 rounded-full mx-auto mb-1" />
                <p className="text-xl font-bold text-black">{availableCount}</p>
                <p className="text-xs text-black/70 font-medium">Available</p>
              </div>
              <div className="text-center">
                <div className="w-2.5 h-2.5 bg-slate-400 rounded-full mx-auto mb-1" />
                <p className="text-xl font-bold text-black">{offCount}</p>
                <p className="text-xs text-black/70 font-medium">Day Off</p>
              </div>
              <div className="text-center">
                <div className="w-2.5 h-2.5 bg-orange-500 rounded-full mx-auto mb-1" />
                <p className="text-xl font-bold text-black">{busyCount}</p>
                <p className="text-xs text-black/70 font-medium">Busy</p>
              </div>
              <div className="text-center">
                <div className="w-2.5 h-2.5 bg-slate-900 rounded-full mx-auto mb-1" />
                <p className="text-xl font-bold text-black">{bookedCount}</p>
                <p className="text-xs text-black/70 font-medium">Booked</p>
              </div>
            </div>

            {/* Calendar Grid */}
            <div className="grid grid-cols-7 gap-1 mb-2">
              {["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"].map((day) => (
                <div key={day} className="text-center text-xs font-bold text-black/60 py-2">
                  {day}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {calendarDays.map((day) => {
                const { status, bookedBySystem } = resolveCalendarDayStatus(day, {
                  dateOverrides,
                  availability,
                  jobs,
                  appointments,
                });
                const isSelected = selectedDates.some((d) => isSameDay(d, day));
                const isPast = isBefore(day, startOfDay(new Date()));
                const isCurrentMonth = isSameMonth(day, currentMonth);

                return (
                  <button
                    key={format(day, "yyyy-MM-dd")}
                    onClick={() => !isPast && toggleDateSelection(day)}
                    disabled={isPast}
                    title={
                      bookedBySystem
                        ? "Booked via confirmed job or appointment"
                        : status === "off"
                        ? "Standard day off (tap to override as Available)"
                        : undefined
                    }
                    className={cn(
                      "aspect-square flex flex-col items-center justify-center rounded-xl text-sm font-bold transition-all relative border",
                      !isCurrentMonth && "opacity-35",
                      isPast && "text-slate-300 border-transparent cursor-not-allowed",
                      !isPast && status === "available" && "bg-green-50 text-green-900 border-green-300 hover:bg-green-100",
                      !isPast && status === "off" && "bg-slate-100 text-slate-600 border-slate-300 hover:bg-slate-200",
                      !isPast && status === "busy" && "bg-orange-50 text-orange-900 border-orange-300 hover:bg-orange-100",
                      !isPast && status === "booked" && "bg-slate-900 text-white border-black hover:bg-slate-800",
                      isSelected && "ring-2 ring-blue-600 ring-offset-2"
                    )}
                  >
                    {format(day, "d")}
                    {!isPast && (
                      <div
                        className={cn(
                          "absolute bottom-1.5 w-1.5 h-1.5 rounded-full",
                          status === "available" && "bg-green-600",
                          status === "off" && "bg-slate-400",
                          status === "busy" && "bg-orange-500",
                          status === "booked" && "bg-white"
                        )}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selection Hint */}
          {selectedDates.length === 0 && (
            <div className="bg-blue-50 border border-black rounded-2xl p-4 flex items-center justify-center gap-2">
              <HelpCircle className="w-4 h-4 text-blue-700" />
              <p className="text-sm font-bold text-black">
                Tap any upcoming date to mark it Available, Busy, or Booked
              </p>
            </div>
          )}

          {/* Selected Date Actions */}
          {selectedDates.length > 0 && (
            <div className="bg-white rounded-2xl border border-black shadow-sm p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold text-black">
                  {selectedDates.length} {selectedDates.length === 1 ? "day" : "days"} selected
                </h3>
                <button
                  onClick={() => setSelectedDates([])}
                  className="text-sm font-bold text-blue-600 hover:underline"
                >
                  Clear Selection
                </button>
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => handleSetOverride("available")}
                  disabled={savingOverrides}
                  className="flex-1 py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 border bg-white border-black text-black hover:bg-green-50 transition-all disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4 text-green-600" />
                  Available
                </button>
                <button
                  onClick={() => handleSetOverride("busy")}
                  disabled={savingOverrides}
                  className="flex-1 py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 border bg-white border-black text-black hover:bg-orange-50 transition-all disabled:opacity-50"
                >
                  <Clock className="w-4 h-4 text-orange-600" />
                  Busy
                </button>
                <button
                  onClick={() => handleSetOverride("booked")}
                  disabled={savingOverrides}
                  className="flex-1 py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 border bg-white border-black text-black hover:bg-slate-100 transition-all disabled:opacity-50"
                >
                  <CalendarDays className="w-4 h-4 text-black" />
                  Booked
                </button>
              </div>
              <p className="text-xs text-black/70 mt-4 text-center flex items-center justify-center gap-1">
                <Settings className="w-3 h-3" />
                Changes sync immediately to your public profile. Tap 'Available' to open a standard day off or clear a Busy day.
              </p>
            </div>
          )}
        </div>
      ) : activeTab === "standard" ? (
        <div className="space-y-6">
          {error && (
            <div className="p-4 bg-red-50 border border-black rounded-xl flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <p className="text-sm text-black font-medium">{error}</p>
            </div>
          )}

          {success && (
            <div className="p-4 bg-green-50 border border-black rounded-xl flex items-start gap-3">
              <Check className="w-5 h-5 text-green-600 shrink-0 mt-0.5" />
              <p className="text-sm text-black font-medium">Standard hours saved successfully!</p>
            </div>
          )}

          <div className="bg-white rounded-2xl border border-black shadow-sm overflow-hidden">
            <div className="p-6 border-b border-black">
              <h2 className="text-lg font-bold text-black">Standard Working Hours</h2>
              <p className="text-sm text-black/70 mt-1">
                Set your regular weekly working hours. Off days automatically filter matching job dates unless overridden on the calendar.
              </p>
            </div>

            <div className="divide-y divide-slate-200">
              {weekDays.map(({ key, label }) => {
                const dayData = availability[key];
                const isInvalidRange = dayData.active && dayData.end <= dayData.start;
                return (
                  <div key={key} className="p-5 flex flex-col sm:flex-row sm:items-center gap-4">
                    <div className="w-36 flex items-center gap-3">
                      <button
                        onClick={() => toggleDay(key)}
                        aria-label={`Toggle ${label}`}
                        className={cn(
                          "w-12 h-6 rounded-full transition-colors relative shrink-0",
                          dayData.active ? "bg-blue-600" : "bg-slate-300"
                        )}
                      >
                        <span
                          className={cn(
                            "absolute top-1 left-1 w-4 h-4 bg-white rounded-full transition-transform",
                            dayData.active ? "translate-x-6" : "translate-x-0"
                          )}
                        />
                      </button>
                      <span
                        className={cn(
                          "font-bold text-sm",
                          dayData.active ? "text-black" : "text-black/45"
                        )}
                      >
                        {label}
                      </span>
                    </div>

                    {dayData.active ? (
                      <div className="flex-1 space-y-1">
                        <div className="flex items-center gap-3">
                          <select
                            value={dayData.start}
                            onChange={(e) => updateTime(key, "start", e.target.value)}
                            className="w-full p-2.5 rounded-xl border border-black outline-none text-sm font-semibold text-black bg-white"
                          >
                            {timeOptions.map((time) => (
                              <option key={`start-${time}`} value={time}>
                                {time}
                              </option>
                            ))}
                          </select>
                          <span className="text-black/60 font-medium text-sm">to</span>
                          <select
                            value={dayData.end}
                            onChange={(e) => updateTime(key, "end", e.target.value)}
                            className={cn(
                              "w-full p-2.5 rounded-xl border outline-none text-sm font-semibold text-black bg-white",
                              isInvalidRange ? "border-red-600 bg-red-50" : "border-black"
                            )}
                          >
                            {timeOptions.map((time) => (
                              <option key={`end-${time}`} value={time}>
                                {time}
                              </option>
                            ))}
                          </select>
                        </div>
                        {isInvalidRange && (
                          <p className="text-xs font-semibold text-red-600">
                            End time must be after start time.
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="flex-1 text-black/50 text-sm font-medium italic py-2">
                        Day off (not working)
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <button
            onClick={handleSaveStandard}
            disabled={saving}
            className="w-full bg-blue-600 text-white p-4 rounded-2xl font-bold hover:bg-blue-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 border border-black shadow-sm"
          >
            {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <Save className="w-5 h-5" />}
            Save Standard Hours
          </button>
        </div>
      ) : activeTab === "appointments" ? (
        <div className="space-y-6">
          {/* Incoming Appointment Requests */}
          <div className="bg-white rounded-2xl border border-black shadow-sm p-6">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-10 h-10 rounded-xl bg-blue-100 border border-black flex items-center justify-center text-blue-700">
                <CalendarClock className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-black">Appointment Requests</h2>
                <p className="text-sm text-black/70">Confirming an appointment notifies the customer and blocks that date on your calendar.</p>
              </div>
            </div>

            {appointments.length === 0 ? (
              <div className="text-center py-10 px-4 bg-slate-50 rounded-2xl border border-black">
                <CalendarDays className="w-10 h-10 text-blue-600 mx-auto mb-3" />
                <p className="text-sm font-bold text-black">No appointments yet</p>
                <p className="text-xs text-black/70 mt-1 max-w-sm mx-auto">
                  When customers request an appointment from your public profile, it will appear here for you to confirm or decline.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {appointments.map((apt) => {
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
                                ? "bg-green-100 text-black"
                                : "bg-slate-100 text-black"
                            )}
                          >
                            {status}
                          </span>
                          <p className="text-xs text-black font-semibold">
                            {formatCalendarDateSafe(apt.date, "EEE, MMM d, yyyy")} at {apt.startTime || "TBC"}
                          </p>
                        </div>
                        <h4 className="font-bold text-black">{apt.serviceName || "General Consultation"}</h4>
                        <p className="text-sm text-black/80">
                          {apt.customerName ? `${apt.customerName} • ` : ""}
                          {apt.durationMinutes || 60} mins • £{Number(apt.price || 0).toFixed(2)}
                        </p>
                        {apt.notes && (
                          <p className="text-xs text-black bg-slate-50 p-2 rounded-lg mt-2 border border-black italic">
                            "{apt.notes}"
                          </p>
                        )}
                      </div>

                      {status === "pending" && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            onClick={() => handleAppointmentAction(apt.id, "declined")}
                            disabled={isBusy}
                            className="px-4 py-2 text-sm font-bold text-red-700 bg-red-50 border border-black hover:bg-red-100 rounded-xl transition-colors disabled:opacity-50"
                          >
                            Decline
                          </button>
                          <button
                            onClick={() => handleAppointmentAction(apt.id, "confirmed")}
                            disabled={isBusy}
                            className="px-4 py-2 text-sm font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-xl transition-colors disabled:opacity-50 flex items-center gap-1.5"
                          >
                            {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                            Confirm
                          </button>
                        </div>
                      )}

                      {status === "confirmed" && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            onClick={() => handleAppointmentAction(apt.id, "cancelled")}
                            disabled={isBusy}
                            className="px-3 py-2 text-xs font-bold text-red-700 bg-white border border-black hover:bg-red-50 rounded-xl transition-colors disabled:opacity-50 flex items-center gap-1"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Bookable Services Catalog Manager (Paid Appointments Add-on) */}
          <div className="bg-white rounded-2xl border border-black shadow-sm p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-lg font-bold text-black">Bookable Appointment Services</h3>
                <p className="text-xs text-black/70">
                  Customers can pick these services when booking from your public profile.
                </p>
              </div>
              {hasAppointmentsSubscription ? (
                <span className="text-[10px] font-black uppercase px-2.5 py-1 rounded-lg bg-green-100 text-black border border-black">
                  Booking Active
                </span>
              ) : (
                <Link
                  to="/profile#appointments"
                  className="text-xs font-bold text-white bg-slate-900 px-3 py-1.5 rounded-xl hover:bg-slate-800"
                >
                  Enable Add-on
                </Link>
              )}
            </div>

            {hasAppointmentsSubscription ? (
              <>
                {serviceDrafts.length > 0 ? (
                  <div className="space-y-2">
                    {serviceDrafts.map((svc) => (
                      <div
                        key={svc.id}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl border border-black bg-slate-50"
                      >
                        <div className="min-w-0">
                          <p className="font-bold text-sm text-black truncate">{svc.name}</p>
                          <p className="text-xs text-black/70">
                            {svc.durationMinutes} mins • £{Number(svc.price || 0).toFixed(2)}
                          </p>
                        </div>
                        <button
                          onClick={() => setServiceDrafts((prev) => prev.filter((item) => item.id !== svc.id))}
                          className="p-2 text-red-700 hover:bg-red-50 rounded-lg border border-black/20"
                          aria-label={`Remove ${svc.name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-black/70 bg-slate-50 border border-black rounded-xl p-3">
                    No custom services added yet. Customers can still request a free 60-minute General Consultation, or add fixed-price services below.
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-2 border-t border-black/15">
                  <input
                    type="text"
                    value={newSvcName}
                    onChange={(e) => setNewSvcName(e.target.value)}
                    placeholder="Service name (e.g. Boiler Service)"
                    maxLength={80}
                    className="sm:col-span-5 px-3 py-2 rounded-xl border border-black text-sm text-black bg-white"
                  />
                  <input
                    type="number"
                    min="0"
                    max="10000"
                    step="1"
                    value={newSvcPrice}
                    onChange={(e) => setNewSvcPrice(e.target.value)}
                    placeholder="£ Price"
                    className="sm:col-span-3 px-3 py-2 rounded-xl border border-black text-sm text-black bg-white"
                  />
                  <input
                    type="number"
                    min="15"
                    max="480"
                    step="15"
                    value={newSvcDuration}
                    onChange={(e) => setNewSvcDuration(e.target.value)}
                    placeholder="Mins"
                    className="sm:col-span-2 px-3 py-2 rounded-xl border border-black text-sm text-black bg-white"
                  />
                  <button
                    type="button"
                    onClick={handleAddServiceDraft}
                    className="sm:col-span-2 px-3 py-2 rounded-xl bg-slate-900 text-white font-bold text-sm hover:bg-slate-800 flex items-center justify-center gap-1"
                  >
                    <Plus className="w-4 h-4" /> Add
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleSaveBookableServices}
                  disabled={savingServices}
                  className="w-full py-3 rounded-xl bg-blue-600 text-white font-bold text-sm hover:bg-blue-700 border border-black flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {savingServices ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  Save Bookable Services to Public Profile
                </button>
              </>
            ) : (
              <p className="text-xs text-black/75">
                Activate the Appointment Booking Add-on from your Profile settings to let customers book fixed-price appointments directly on your public profile.
              </p>
            )}
          </div>
        </div>
      ) : null}

      {/* Unsaved Changes Sticky Banner */}
      {hasUnsavedChanges && activeTab === "standard" && (
        <div className="fixed bottom-20 left-4 right-4 md:left-auto md:right-8 md:bottom-8 md:w-96 bg-slate-900 text-white border border-white/20 p-4 rounded-2xl shadow-2xl flex items-center justify-between z-50">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-5 h-5 text-orange-400" />
            <span className="text-sm font-medium">You have unsaved hours</span>
          </div>
          <button
            onClick={handleSaveStandard}
            disabled={saving}
            className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 rounded-xl text-sm font-bold transition-colors flex items-center gap-2"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            Save
          </button>
        </div>
      )}

      {/* How it works modal */}
      {showHowItWorks && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="bg-white rounded-2xl border border-black p-6 max-w-md w-full shadow-2xl">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-bold text-black flex items-center gap-2">
                <HelpCircle className="w-6 h-6 text-blue-600" />
                How it works
              </h3>
              <button
                onClick={() => setShowHowItWorks(false)}
                className="p-2 hover:bg-slate-100 rounded-full transition-colors"
                aria-label="Close modal"
              >
                <X className="w-5 h-5 text-black" />
              </button>
            </div>

            <div className="space-y-6">
              <div className="flex gap-4">
                <div className="w-10 h-10 rounded-xl bg-blue-50 border border-black flex items-center justify-center shrink-0">
                  <CalendarDays className="w-5 h-5 text-blue-600" />
                </div>
                <div>
                  <h4 className="font-bold text-black mb-1">Calendar View</h4>
                  <p className="text-sm text-black/80 leading-relaxed">
                    Tap any date to override your standard hours. Mark days "Busy" for time off, or "Available" to work on a day you're normally off.
                  </p>
                </div>
              </div>

              <div className="flex gap-4">
                <div className="w-10 h-10 rounded-xl bg-orange-50 border border-black flex items-center justify-center shrink-0">
                  <Clock className="w-5 h-5 text-orange-600" />
                </div>
                <div>
                  <h4 className="font-bold text-black mb-1">Standard Hours</h4>
                  <p className="text-sm text-black/80 leading-relaxed">
                    Set your regular working hours for each weekday. Off days automatically filter matching job dates unless overridden on the calendar.
                  </p>
                </div>
              </div>

              <div className="flex gap-4">
                <div className="w-10 h-10 rounded-xl bg-green-50 border border-black flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-5 h-5 text-green-600" />
                </div>
                <div>
                  <h4 className="font-bold text-black mb-1">Booked Jobs & Appointments</h4>
                  <p className="text-sm text-black/80 leading-relaxed">
                    Confirmed jobs and accepted appointments automatically mark those dates as "Booked" and sync to your public profile.
                  </p>
                </div>
              </div>
            </div>

            <button
              onClick={() => setShowHowItWorks(false)}
              className="w-full mt-8 bg-slate-900 text-white p-4 rounded-xl font-bold hover:bg-slate-800 transition-colors"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
