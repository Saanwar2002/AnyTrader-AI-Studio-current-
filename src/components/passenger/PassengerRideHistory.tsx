import React, { useEffect, useState } from "react";
import { db, collection, query, where, orderBy, limit, onSnapshot, updateDoc, doc, arrayUnion, addDoc, serverTimestamp } from "@/src/firebase";
import { useAuth } from "../AuthProvider";
import { motion, AnimatePresence } from "motion/react";
import { Car, Clock, MapPin, ChevronRight, ChevronDown, ChevronUp, CheckCircle2, XCircle, Loader2, Edit2, Bookmark, Trash2, AlertCircle, Info, Calendar, User, FileText, X, ArrowDownToLine, HelpCircle } from "lucide-react";
import { cn } from "@/src/lib/utils";
import { useNavigate, useLocation } from "react-router-dom";
import { toast } from "sonner";
import { downloadRideReceipt } from "@/src/lib/rideReceiptExport";

export default function PassengerRideHistory() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [rides, setRides] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [dateFilter, setDateFilter] = useState<"all" | "today" | "week" | "month">("all");
  const [activeTab, setActiveTab] = useState<"active" | "cancelled" | "completed">(
    location.state?.tab || "active"
  );

  useEffect(() => {
    if (location.state?.tab) {
      setActiveTab(location.state.tab);
    }
  }, [location.state]);

  // Clear expanded cards when tab changes
  useEffect(() => {
    setExpandedCards({});
    setSelectedRideDetails(null);
  }, [activeTab]);
  const [selectedRideDetails, setSelectedRideDetails] = useState<any | null>(null);
  const [reportingIssueRide, setReportingIssueRide] = useState<any | null>(null);
  const [issueReason, setIssueReason] = useState("");
  const [submittingIssue, setSubmittingIssue] = useState(false);
  const [showLostFoundModal, setShowLostFoundModal] = useState(false);
  const [lostFoundRideId, setLostFoundRideId] = useState<string>("");
  const [lostFoundItemSummary, setLostFoundItemSummary] = useState("");
  const [lostFoundDetails, setLostFoundDetails] = useState("");
  const [submittingLostFound, setSubmittingLostFound] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("report") === "lost_found") {
      const requestedRideId = params.get("rideId");
      if (requestedRideId) setLostFoundRideId(requestedRideId);
      setShowLostFoundModal(true);
    }
  }, [location.search]);

  const closeLostFoundModal = () => {
    setShowLostFoundModal(false);
    const params = new URLSearchParams(location.search);
    if (params.get("report") === "lost_found") {
      params.delete("report");
      const nextSearch = params.toString();
      navigate(nextSearch ? `/my-rides?${nextSearch}` : "/my-rides", { replace: true });
    }
  };

  const handleSubmitLostFound = async () => {
    if (!user || !lostFoundItemSummary.trim() || !lostFoundDetails.trim()) return;
    setSubmittingLostFound(true);
    try {
      const matchedRide = rides.find((r) => r.id === lostFoundRideId) || null;
      await addDoc(collection(db, "support_tickets"), {
        userId: user.uid,
        rideId: matchedRide?.id || null,
        driverId: matchedRide?.driverId || matchedRide?.assignedDriverId || null,
        category: "lost_and_found",
        subject: `Lost & Found: ${lostFoundItemSummary.trim().slice(0, 80)}`,
        description: lostFoundDetails.trim().slice(0, 1000),
        status: "open",
        createdAt: serverTimestamp(),
      });
      toast.success("Lost & Found report submitted. Our team will coordinate with your driver.");
      setLostFoundRideId("");
      setLostFoundItemSummary("");
      setLostFoundDetails("");
      closeLostFoundModal();
    } catch (err) {
      console.error("Failed to submit Lost & Found ticket:", err);
      toast.error("Could not submit Lost & Found report. Please try again.");
    } finally {
      setSubmittingLostFound(false);
    }
  };
  const [liveRidePricing, setLiveRidePricing] = useState({
    priorityFee: 3.0,
    petFee: 3.0,
    waitRatePerMinute: 0.25,
  });

  useEffect(() => {
    const unsub = onSnapshot(doc(db, "platform_config", "rides"), (snap) => {
      if (!snap.exists()) return;
      const d = snap.data() || {};
      setLiveRidePricing({
        priorityFee: Number(d.priorityFee) >= 0 && d.priorityFee !== undefined ? Number(d.priorityFee) : 3.0,
        petFee: Number(d.petFee) >= 0 && d.petFee !== undefined ? Number(d.petFee) : 3.0,
        waitRatePerMinute: Number(d.waitRatePerMinute) >= 0 && d.waitRatePerMinute !== undefined ? Number(d.waitRatePerMinute) : 0.25,
      });
    }, () => {});
    return () => unsub();
  }, []);

  const handleSubmitRideIssue = async () => {
    if (!user || !reportingIssueRide || !issueReason.trim()) return;
    setSubmittingIssue(true);
    try {
      await addDoc(collection(db, "support_tickets"), {
        userId: user.uid,
        rideId: reportingIssueRide.id,
        driverId: reportingIssueRide.driverId || reportingIssueRide.assignedDriverId || null,
        category: "ride_issue",
        subject: `Ride Issue (${reportingIssueRide.id.slice(0, 8)})`,
        description: issueReason.trim().slice(0, 1000),
        status: "open",
        createdAt: serverTimestamp(),
      });
      toast.success("Support ticket submitted. Our team will review your ride shortly.");
      setReportingIssueRide(null);
      setIssueReason("");
    } catch (err) {
      console.error("Failed to submit ride issue:", err);
      toast.error("Could not submit support ticket. Please try again.");
    } finally {
      setSubmittingIssue(false);
    }
  };

  const handleSaveJourney = async (ride: any) => {
    if (!user) return;
    
    // Explicitly check for duplicate journeys in local profile snapshot first
    const isAlreadySaved = profile?.regularJourneys?.some(
      (j: any) => j.from === ride.pickup && j.to === ride.dropoff
    );
    if (isAlreadySaved) {
      toast.warning("Journey is already saved to your regulars!");
      return;
    }

    try {
      await updateDoc(doc(db, "users", user.uid), {
        regularJourneys: arrayUnion({
          from: ride.pickup,
          to: ride.dropoff
        })
      });
      toast.success("Journey saved to regulars!");
    } catch (err) {
      console.error(err);
      toast.error("Failed to save journey");
    }
  };

  const handleCancelRide = async (rideId: string) => {
    if (!user) return;
    setCancellingId(rideId);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/rides/cancel", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          rideId,
          cancelledBy: "passenger",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || "Failed to cancel ride.");
      }
      toast.success(
        Number(data?.cancellationFee || 0) > 0
          ? `Ride cancelled (£${Number(data.cancellationFee).toFixed(2)} fee applied).`
          : "Ride cancelled successfully"
      );
      setActiveTab("cancelled");
    } catch (error: any) {
      console.error("Error cancelling ride:", error);
      toast.error(error?.message || "Failed to cancel ride. Please try again.");
    } finally {
      setCancellingId(null);
      setConfirmCancelId(null);
    }
  };

  const handleDeleteRide = async (rideId: string) => {
    setDeletingId(rideId);
    try {
      await updateDoc(doc(db, "ride_requests", rideId), { passengerDeleted: true });
      toast.success("Ride deleted successfully");
    } catch (error) {
      console.error("Error deleting ride:", error);
      toast.error("Failed to delete ride. Please try again.");
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  useEffect(() => {
    if (!user) return;

    const byRiderMap = new Map<string, any>();
    const byPassengerMap = new Map<string, any>();
    let riderLoaded = false;
    let passengerLoaded = false;

    const toTimestampMs = (val: any): number => {
      if (!val) return 0;
      if (typeof val?.toMillis === "function") return val.toMillis();
      if (typeof val?.toDate === "function") return val.toDate().getTime();
      if (typeof val?.seconds === "number") return val.seconds * 1000;
      const parsed = new Date(val).getTime();
      return Number.isNaN(parsed) ? 0 : parsed;
    };

    const emitMerged = () => {
      const merged = new Map<string, any>();
      byPassengerMap.forEach((ride, id) => merged.set(id, ride));
      byRiderMap.forEach((ride, id) => merged.set(id, ride));
      const sorted = Array.from(merged.values())
        .filter((ride: any) => !ride.passengerDeleted)
        .sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));
      setRides(sorted);
      if (riderLoaded || passengerLoaded) {
        setLoading(false);
      }
    };

    const qRider = query(
      collection(db, "ride_requests"),
      where("riderId", "==", user.uid),
      orderBy("createdAt", "desc"),
      limit(100)
    );

    const qPassenger = query(
      collection(db, "ride_requests"),
      where("passengerId", "==", user.uid),
      orderBy("createdAt", "desc"),
      limit(100)
    );

    const unsubRider = onSnapshot(
      qRider,
      (snapshot) => {
        byRiderMap.clear();
        snapshot.docs.forEach((d) => byRiderMap.set(d.id, { id: d.id, ...d.data() }));
        riderLoaded = true;
        emitMerged();
      },
      (error) => {
        console.error("Error fetching rides (riderId):", error);
        riderLoaded = true;
        emitMerged();
      }
    );

    const unsubPassenger = onSnapshot(
      qPassenger,
      (snapshot) => {
        byPassengerMap.clear();
        snapshot.docs.forEach((d) => byPassengerMap.set(d.id, { id: d.id, ...d.data() }));
        passengerLoaded = true;
        emitMerged();
      },
      (error) => {
        console.warn("Secondary passengerId rides query error:", error);
        passengerLoaded = true;
        emitMerged();
      }
    );

    return () => {
      unsubRider();
      unsubPassenger();
    };
  }, [user]);

  if (loading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center min-h-[50vh] p-4">
        <Loader2 className="w-8 h-8 text-blue-500 animate-spin mb-4" />
        <p className="text-slate-500 font-medium">Loading your rides...</p>
      </div>
    );
  }

  const filteredRides = rides.filter(ride => {
    // 1. Filter by Status Tab
    let statusMatch = false;
    if (activeTab === "active") {
      statusMatch = ride.status !== "completed" && ride.status !== "cancelled" && ride.status !== "draft";
    } else if (activeTab === "cancelled") {
      statusMatch = ride.status === "cancelled" || ride.status === "draft";
    } else {
      statusMatch = ride.status === activeTab;
    }
    if (!statusMatch) return false;

    // 2. Filter by Date
    if (dateFilter === "all" || !ride.createdAt?.toDate) return true;
    
    const rideDate = ride.createdAt.toDate();
    const now = new Date();
    
    if (dateFilter === "today") {
      return rideDate.toDateString() === now.toDateString();
    } else if (dateFilter === "week") {
      const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      return rideDate >= oneWeekAgo;
    } else if (dateFilter === "month") {
      const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      return rideDate >= oneMonthAgo;
    }
    
    return true;
  });

  const handleScroll = () => {
    if (Object.values(expandedCards).some(isExpanded => isExpanded)) {
      setExpandedCards({});
    }
    if (selectedRideDetails) {
      setSelectedRideDetails(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 pb-24" onScroll={handleScroll}>
      {/* Header */}
      <div className="bg-white px-4 py-6 border-b border-black sticky top-0 z-10">
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h1 className="text-2xl font-black tracking-tight text-slate-900 leading-tight">My Rides</h1>
              <p className="text-slate-500 font-medium text-sm mt-1">View your ride history and receipts</p>
            </div>
            <div className="w-12 h-12 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center">
              <Car className="w-6 h-6" />
            </div>
          </div>
          
          <div className="flex bg-slate-100 p-1 rounded-2xl">
            <button
              onClick={() => setActiveTab("active")}
              className={cn(
                "flex-1 py-2.5 text-sm font-bold rounded-xl transition-all border",
                activeTab === "active" ? "bg-white text-slate-900 shadow-sm border-black" : "text-slate-500 hover:text-slate-700 hover:bg-slate-200/50 border-transparent"
              )}
            >
              Active
            </button>
            <button
              onClick={() => setActiveTab("cancelled")}
              className={cn(
                "flex-1 py-2.5 text-sm font-bold rounded-xl transition-all border",
                activeTab === "cancelled" ? "bg-white text-slate-900 shadow-sm border-black" : "text-slate-500 hover:text-slate-700 hover:bg-slate-200/50 border-transparent"
              )}
            >
              Cancelled
            </button>
            <button
              onClick={() => setActiveTab("completed")}
              className={cn(
                "flex-1 py-2.5 text-sm font-bold rounded-xl transition-all border",
                activeTab === "completed" ? "bg-white text-slate-900 shadow-sm border-black" : "text-slate-500 hover:text-slate-700 hover:bg-slate-200/50 border-transparent"
              )}
            >
              Completed
            </button>
          </div>

          <div className="flex justify-center mt-3">
             <button onClick={() => {
                const options: ("all" | "today" | "week" | "month")[] = ["all", "today", "week", "month"];
                const currentIndex = options.indexOf(dateFilter);
                setDateFilter(options[(currentIndex + 1) % options.length]);
             }} className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-blue-600 rounded-full text-xs font-bold transition-colors hover:bg-blue-100">
               <Calendar className="w-3.5 h-3.5" />
               Filter: {dateFilter === "all" ? "All Time" : dateFilter === "today" ? "Today" : dateFilter === "week" ? "Last 7 Days" : "Last 30 Days"}
             </button>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-2xl mx-auto p-4 space-y-4">
        {filteredRides.length === 0 ? (
          <div className="text-center py-12 bg-white rounded-3xl border border-black shadow-sm">
            <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-4">
              <Car className="w-8 h-8 text-slate-300" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">No {activeTab} rides yet</h3>
            <p className="text-sm text-slate-500 mt-1 mb-6 max-w-[250px] mx-auto">
              When you have {activeTab} rides, they will appear here.
            </p>
          </div>
        ) : (
            filteredRides.map((ride, idx) => {
              const isSaved = profile?.regularJourneys?.some((j: any) => j.from === ride.pickup && j.to === ride.dropoff);
              const isCompleted = ride.status === "completed";
              const isExpanded = isCompleted ? !!expandedCards[ride.id] : true;
              
              const toggleExpanded = (e?: React.MouseEvent) => {
                if (e) e.stopPropagation();
                if (isCompleted) {
                  setExpandedCards(prev => ({ ...prev, [ride.id]: !prev[ride.id] }));
                }
              };

              return (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: idx * 0.05 }}
                key={ride.id}
                onClick={isCompleted ? toggleExpanded : undefined}
                className={cn("bg-white rounded-3xl border shadow-sm p-4 transition-colors", isCompleted ? "border-black cursor-pointer hover:bg-slate-50" : "border-black")}
              >
                {/* Header (Always Visible or Compact Mode for Completed) */}
                {isCompleted && !isExpanded ? (
                  <div className="flex items-center gap-3">
                    <div className="flex-shrink-0 text-[11px] font-bold text-slate-700/80 leading-tight">
                      {ride.createdAt?.toDate ? (
                        <>
                          <span className="block">{new Date(ride.createdAt.toDate()).toLocaleDateString()}</span>
                          <span className="block text-[10px] text-slate-500">{new Date(ride.createdAt.toDate()).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</span>
                        </>
                      ) : 'N/A'}
                    </div>
                    <div className="flex-shrink-0">
                      <span className="bg-emerald-100 text-emerald-700 text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-full">
                        COMPLETED
                      </span>
                    </div>
                    <div className="flex-1 text-xs font-bold text-slate-600 line-clamp-2 leading-tight">
                      {ride.pickup?.split(',')[0]} &gt; {ride.dropoff?.split(',')[0]}
                    </div>
                    <div className="flex-shrink-0 text-slate-400">
                       <ChevronDown className="w-5 h-5 pointer-events-none" />
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between mb-4 pb-4 border-b border-black">
                    <div className="flex items-center gap-2">
                      <span className={cn(
                        "text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-full",
                        ride.status === "completed" ? "bg-emerald-100 text-emerald-700" :
                        ride.status === "cancelled" ? "bg-red-100 text-red-700" :
                        "bg-blue-100 text-blue-700"
                      )}>
                        {ride.status}
                      </span>
                      <span className="text-xs font-bold text-slate-400">
                        {ride.createdAt?.toDate ? new Date(ride.createdAt.toDate()).toLocaleDateString() : 'Pending'}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      {(() => {
                        const displayAmount =
                          ride.totalFarePaid ??
                          (ride.finalFare !== undefined && ride.finalFare !== null
                            ? ride.fareContractVersion === "v2_excl_tip"
                              ? Number(ride.finalFare) + Number(ride.tipAmount || 0)
                              : Number(ride.finalFare)
                            : ride.fareEstimate ?? ride.price);
                        return displayAmount !== undefined && displayAmount !== null && !Number.isNaN(Number(displayAmount)) ? (
                          <span className="font-extrabold text-slate-900">£{Number(displayAmount).toFixed(2)}</span>
                        ) : null;
                      })()}
                      {(ride.status === "cancelled" || ride.status === "draft" || ride.status === "completed") && (
                        <div className="relative flex items-center justify-center">
                          {confirmDeleteId === ride.id && (
                            <div className="absolute bottom-full mb-2 right-0 whitespace-nowrap bg-amber-400 text-slate-900 text-[11px] font-black tracking-tight py-1.5 px-3 rounded-xl shadow-lg z-10 pointer-events-none origin-bottom-right flex items-center gap-1.5 border border-amber-500/30">
                              <span className="text-[10px]">⚠️</span> Double tap to delete
                              <div className="absolute -bottom-1 right-3 w-2 h-2 bg-amber-400 rotate-45 border-r border-b border-amber-500/30" />
                            </div>
                          )}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (confirmDeleteId === ride.id) {
                                handleDeleteRide(ride.id);
                              } else {
                                setConfirmDeleteId(ride.id);
                                setTimeout(() => setConfirmDeleteId(null), 2500);
                              }
                            }}
                            disabled={deletingId === ride.id}
                            className={cn(
                              "p-1.5 rounded-full transition-colors flex items-center justify-center",
                              confirmDeleteId === ride.id ? "bg-red-100 text-red-600 shadow-sm" : "text-slate-400 hover:text-red-500 hover:bg-red-50"
                            )}
                          >
                            {deletingId === ride.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                          </button>
                        </div>
                      )}
                      {isCompleted && (
                        <div className="flex-shrink-0 text-slate-400 ml-1">
                          <ChevronUp className="w-5 h-5 pointer-events-none" />
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <AnimatePresence>
                {isExpanded && (
                  <motion.div
                    initial={isCompleted ? { opacity: 0, height: 0 } : false}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.2 }}
                    className="overflow-hidden"
                  >
                  <div className="space-y-4 mb-4 mt-2">
                    <div className="flex items-start gap-3">
                      <div className="w-8 h-8 rounded-full bg-slate-50 border border-black flex items-center justify-center shrink-0 mt-0.5">
                        <div className="w-2.5 h-2.5 rounded-full bg-blue-500" />
                      </div>
                      <div>
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Pickup</p>
                        <p className="text-sm font-bold text-slate-700 line-clamp-1">{ride.pickup}</p>
                      </div>
                    </div>

                    <div className="w-0.5 h-4 bg-slate-200 ml-[15px] -my-2" />

                    <div className="flex items-start gap-3">
                      <div className="w-8 h-8 rounded-full bg-slate-50 border border-black flex items-center justify-center shrink-0 mt-0.5">
                        <MapPin className="w-4 h-4 text-emerald-500" />
                      </div>
                      <div>
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Dropoff</p>
                        <p className="text-sm font-bold text-slate-700 line-clamp-1">
                          {ride.rideType === "hourly" ? `${ride.duration}h Hourly Ride` : ride.dropoff}
                        </p>
                      </div>
                    </div>
                  </div>
                  
                  {ride.driverName && (
                    <div className="bg-slate-50 rounded-2xl p-3 flex items-center gap-3">
                       <img src={`https://ui-avatars.com/api/?name=${encodeURIComponent(ride.driverName)}`} alt={ride.driverName} className="w-8 h-8 rounded-full border-2 border-black shadow-sm" />
                       <div>
                         <p className="text-[10px] uppercase font-black tracking-widest text-slate-400">Driver</p>
                         <p className="text-xs font-bold text-slate-700">{ride.driverName}</p>
                       </div>
                    </div>
                  )}
                  
                  <div className="flex items-center gap-2 mt-4 pt-4 border-t border-black">
                    <button
                      onClick={(e) => { e.stopPropagation(); handleSaveJourney(ride); }}
                      disabled={isSaved}
                      className={cn(
                        "flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl font-bold text-sm transition-colors",
                        isSaved ? "bg-slate-100 text-slate-400 cursor-not-allowed" : "bg-indigo-50 text-indigo-600 hover:bg-indigo-100"
                      )}
                    >
                      <Bookmark className="w-4 h-4" />
                      {isSaved ? "Saved to Regulars" : "Save as Regular"}
                    </button>
                    {ride.status === "completed" && (
                       <button
                         onClick={(e) => { e.stopPropagation(); setSelectedRideDetails(ride); }}
                         className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl font-bold text-sm transition-colors bg-blue-50 text-blue-600 hover:bg-blue-100"
                       >
                         <FileText className="w-4 h-4" />
                         Show job detail
                       </button>
                    )}
                    {ride.status === "cancelled" && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          const params = new URLSearchParams();
                          if (ride.pickup) params.set("pickup", ride.pickup);
                          if (ride.dropoff) params.set("dropoff", ride.dropoff);
                          if (Number.isFinite(Number(ride.pickupLat)) && Number.isFinite(Number(ride.pickupLng))) {
                            params.set("pickupLat", String(ride.pickupLat));
                            params.set("pickupLng", String(ride.pickupLng));
                          }
                          if (Number.isFinite(Number(ride.dropoffLat)) && Number.isFinite(Number(ride.dropoffLng))) {
                            params.set("dropoffLat", String(ride.dropoffLat));
                            params.set("dropoffLng", String(ride.dropoffLng));
                          }
                          if (ride.comments) params.set("comments", ride.comments);
                          navigate(`/book-ride?${params.toString()}`);
                        }}
                        className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl font-bold text-sm transition-colors bg-emerald-50 text-emerald-600 hover:bg-emerald-100 border border-emerald-200"
                      >
                        <Car className="w-4 h-4" />
                        Rebook Ride
                      </button>
                    )}
                  </div>
                  
                  {["pending", "offered"].includes(ride.status) && (
                    <div className="flex items-center gap-2 mt-2">
                      <button
                        onClick={(e) => { e.stopPropagation(); navigate(`/book-ride?edit=${ride.id}`); }}
                        className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-blue-50 text-blue-600 rounded-xl font-bold text-sm hover:bg-blue-100 transition-colors"
                      >
                        <Edit2 className="w-4 h-4" />
                        Edit
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (confirmCancelId === ride.id) {
                            handleCancelRide(ride.id);
                          } else {
                            setConfirmCancelId(ride.id);
                            setTimeout(() => setConfirmCancelId(null), 3000);
                          }
                        }}
                        disabled={cancellingId === ride.id}
                        className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-red-50 text-red-600 rounded-xl font-bold text-sm hover:bg-red-100 transition-colors disabled:opacity-50"
                      >
                        {cancellingId === ride.id ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : confirmCancelId === ride.id ? (
                          <AlertCircle className="w-4 h-4" />
                        ) : (
                          <XCircle className="w-4 h-4" />
                        )}
                        {confirmCancelId === ride.id ? "Confirm Cancel" : "Cancel"}
                      </button>
                    </div>
                  )}

                  {["accepted", "arrived", "in_progress"].includes(ride.status) && (
                    <div className="flex items-center gap-2 mt-2">
                      <button
                        onClick={(e) => { e.stopPropagation(); navigate(`/book-ride`); }}
                        className="flex-[2] flex items-center justify-center gap-2 py-2.5 bg-[#0a1930] text-white rounded-xl font-bold text-sm hover:opacity-90 transition-opacity"
                      >
                        <MapPin className="w-4 h-4" />
                        Track Live Map
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (confirmCancelId === ride.id) {
                            handleCancelRide(ride.id);
                          } else {
                            setConfirmCancelId(ride.id);
                            setTimeout(() => setConfirmCancelId(null), 3000);
                          }
                        }}
                        disabled={cancellingId === ride.id}
                        className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-red-50 text-red-600 rounded-xl font-bold text-sm hover:bg-red-100 transition-colors disabled:opacity-50"
                      >
                        {cancellingId === ride.id ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : confirmCancelId === ride.id ? (
                          <AlertCircle className="w-4 h-4" />
                        ) : (
                          <XCircle className="w-4 h-4" />
                        )}
                        {confirmCancelId === ride.id ? "Confirm" : "Cancel"}
                      </button>
                    </div>
                  )}
                  </motion.div>
                )}
                </AnimatePresence>
              </motion.div>
              )
            })
          )}
      </div>
      
      {/* Job Details Modal */}
      <AnimatePresence>
        {selectedRideDetails && (
          <motion.div 
            initial={{ opacity: 0 }} 
            animate={{ opacity: 1 }} 
            exit={{ opacity: 0 }} 
            onClick={() => setSelectedRideDetails(null)}
            className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-slate-900/40 backdrop-blur-sm px-4 pb-[100px] pt-4 sm:p-0"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              onClick={(e) => e.stopPropagation()}
              drag="y"
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={0.2}
              onDragEnd={(e, info) => {
                if (info.offset.y > 100) {
                  setSelectedRideDetails(null);
                }
              }}
              className="w-full max-w-md bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[80vh] sm:max-h-[85vh] relative"
            >
             <div className="w-full flex justify-center pt-3 pb-1 absolute top-0 left-0 right-0 z-10 bg-slate-50/80 backdrop-blur-sm pointer-events-none">
               <div className="w-12 h-1.5 bg-slate-300 rounded-full" />
             </div>
             <div className="flex items-center justify-between p-5 pt-8 border-b border-black bg-slate-50 shrink-0">
                <div>
                   <h2 className="text-xl font-black text-slate-900">Job Details</h2>
                   <p className="text-xs font-bold text-slate-500 mt-1">{selectedRideDetails.createdAt?.toDate ? new Date(selectedRideDetails.createdAt.toDate()).toLocaleString() : 'N/A'}</p>
                </div>
                <button onClick={() => setSelectedRideDetails(null)} className="p-2 bg-slate-200/50 hover:bg-slate-200 text-slate-500 rounded-full transition-colors active:scale-95">
                  <X className="w-5 h-5" />
                </button>
             </div>
             
             <div className="p-5 overflow-y-auto w-full max-h-[70vh]">
                {/* Route */}
                <div className="space-y-4 mb-6 bg-slate-50 p-4 rounded-2xl border border-black">
                  <div className="flex items-start gap-3">
                    <div className="w-8 h-8 rounded-full bg-slate-100 border border-black flex items-center justify-center shrink-0 mt-0.5">
                      <div className="w-2.5 h-2.5 rounded-full bg-blue-500" />
                    </div>
                    <div>
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Pickup</p>
                      <p className="text-sm font-bold text-slate-700">{selectedRideDetails.pickup}</p>
                    </div>
                  </div>

                  {selectedRideDetails.stops && selectedRideDetails.stops.length > 0 && selectedRideDetails.stops.map((stop: any, index: number) => (
                    <div key={index} className="relative">
                      <div className="absolute -top-4 left-4 w-0.5 h-4 bg-slate-200" />
                      <div className="flex items-start gap-3">
                        <div className="w-8 h-8 rounded-full bg-slate-100 border border-black flex items-center justify-center shrink-0 mt-0.5">
                          <MapPin className="w-4 h-4 text-amber-500" />
                        </div>
                        <div>
                          <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Stop {index + 1}</p>
                          <p className="text-sm font-bold text-slate-700">{stop.address || stop.name}</p>
                        </div>
                      </div>
                    </div>
                  ))}

                  <div className="relative">
                     <div className="absolute -top-4 left-4 w-0.5 h-4 bg-slate-200" />
                     <div className="flex items-start gap-3">
                       <div className="w-8 h-8 rounded-full bg-slate-100 border border-black flex items-center justify-center shrink-0 mt-0.5">
                         <MapPin className="w-4 h-4 text-emerald-500" />
                       </div>
                       <div>
                         <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Dropoff</p>
                         <p className="text-sm font-bold text-slate-700">{selectedRideDetails.dropoff}</p>
                       </div>
                     </div>
                  </div>
                </div>
                
                {/* Driver & Vehicle */}
                <div className="mb-6 grid gap-3">
                  <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest ml-1">Driver & Vehicle</h3>
                  <div className="bg-slate-50 rounded-2xl p-4 flex items-center justify-between border border-black">
                     <div className="flex items-center gap-3">
                       <img src={`https://ui-avatars.com/api/?name=${encodeURIComponent(selectedRideDetails.driverName || 'Driver')}`} alt={selectedRideDetails.driverName} className="w-10 h-10 rounded-full border-2 border-black shadow-sm" />
                       <div>
                         <p className="text-sm font-bold text-slate-900">{selectedRideDetails.driverName || 'Unknown Driver'}</p>
                         <p className="text-xs font-semibold text-slate-500">{selectedRideDetails.vehicleInfo || 'Vehicle Unknown'}</p>
                       </div>
                     </div>
                     <div className="text-right">
                       <div className="bg-yellow-100 text-yellow-800 font-mono text-xs font-bold px-2 py-1 rounded-md border border-yellow-200 shadow-sm uppercase tracking-wider">
                         {selectedRideDetails.vehiclePlate || 'UNKNOWN'}
                       </div>
                     </div>
                  </div>
                </div>
                
                {/* Trip Stats & Receipt */}
                <div className="bg-slate-50 p-5 rounded-3xl border border-black flex flex-col items-center mb-6">
                  <p className="text-[10px] font-black tracking-widest uppercase text-slate-400 mb-2">Total Paid</p>
                  <h2 className="text-4xl font-black text-slate-900 tracking-tighter">
                    £{(() => {
                      if (selectedRideDetails.totalFarePaid !== undefined && selectedRideDetails.totalFarePaid !== null) {
                        return Number(selectedRideDetails.totalFarePaid).toFixed(2);
                      }
                      if (selectedRideDetails.finalFare !== undefined && selectedRideDetails.finalFare !== null) {
                        const base = parseFloat(selectedRideDetails.finalFare);
                        return (
                          selectedRideDetails.fareContractVersion === "v2_excl_tip"
                            ? base + (selectedRideDetails.tipAmount || 0)
                            : base
                        ).toFixed(2);
                      }
                      return (parseFloat(selectedRideDetails.fareEstimate || selectedRideDetails.price || 0) + (selectedRideDetails.tipAmount || 0) + (selectedRideDetails.cancellationFee || 0)).toFixed(2);
                    })()}
                  </h2>
                  <div className="flex gap-2 mt-2 items-center justify-center">
                    <p className="text-xs font-bold text-emerald-600 bg-emerald-50 px-3 py-1.5 rounded-lg border border-emerald-100 flex items-center">
                       <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                       Successful
                    </p>
                    {selectedRideDetails.paymentMethod === 'stripe_auto' || (!selectedRideDetails.paymentMethod && selectedRideDetails.hasCardOnFile) ? (
                      <div className="inline-block bg-white border-2 border-emerald-600 px-2 py-1 rounded-md shadow-sm">
                        <span className="text-emerald-700 text-[10px] font-black uppercase tracking-wider block leading-none">Auto Payment</span>
                      </div>
                    ) : selectedRideDetails.paymentMethod === 'stripe_qr' || (!selectedRideDetails.paymentMethod && !selectedRideDetails.hasCardOnFile) ? (
                      <div className="inline-block bg-white border-2 border-orange-600 px-2 py-1 rounded-md shadow-sm">
                        <span className="text-orange-600 text-[10px] font-black uppercase tracking-wider block leading-none">QR Code</span>
                      </div>
                    ) : selectedRideDetails.paymentMethod === 'cash' ? (
                      <div className="inline-block bg-white border-2 border-slate-600 px-2 py-1 rounded-md shadow-sm">
                        <span className="text-slate-700 text-[10px] font-black uppercase tracking-wider block leading-none">Cash</span>
                      </div>
                    ) : (
                      <div className="inline-block bg-white border-2 border-emerald-600 px-2 py-1 rounded-md shadow-sm">
                        <span className="text-emerald-700 text-[10px] font-black uppercase tracking-wider block leading-none">Auto Payment</span>
                      </div>
                    )}
                  </div>
                </div>

                <p className="text-[10px] font-black uppercase text-slate-400 tracking-widest mb-3 border-b border-black pb-2">Receipt Breakdown</p>
                {(() => {
                  const pFee = Number(selectedRideDetails.priorityFee ?? liveRidePricing.priorityFee ?? 3);
                  const petFeeAmt = Number(selectedRideDetails.petFee ?? liveRidePricing.petFee ?? 3);
                  const waitRate = Number(selectedRideDetails.waitRatePerMinute ?? liveRidePricing.waitRatePerMinute ?? 0.25);
                  const waitCharge = ((selectedRideDetails.paidWaitSeconds || 0) / 60) * waitRate;
                  const isV2 = selectedRideDetails.fareContractVersion === "v2_excl_tip" || selectedRideDetails.totalFarePaid !== undefined;
                  const base = selectedRideDetails.finalFare !== undefined && selectedRideDetails.finalFare !== null
                    ? (isV2
                        ? parseFloat(selectedRideDetails.finalFare) - (selectedRideDetails.unpaidCancellationFeesOwed || selectedRideDetails.cancellationFee || 0) - (selectedRideDetails.isPriority ? pFee : 0) - (selectedRideDetails.isPetFriendly ? petFeeAmt : 0) - waitCharge
                        : parseFloat(selectedRideDetails.finalFare) - (selectedRideDetails.tipAmount || 0) - (selectedRideDetails.unpaidCancellationFeesOwed || selectedRideDetails.cancellationFee || 0) - (selectedRideDetails.isPriority ? pFee : 0) - (selectedRideDetails.isPetFriendly ? petFeeAmt : 0) - waitCharge)
                    : (parseFloat(selectedRideDetails.fareEstimate || selectedRideDetails.price || 5) - (selectedRideDetails.isPriority ? pFee : 0) - (selectedRideDetails.isPetFriendly ? petFeeAmt : 0) - waitCharge);

                  return (
                <div className="space-y-3 mb-6">
                  <div className="flex justify-between text-sm font-bold text-slate-500">
                    <span>Base Fare & Distance</span>
                    <span className="text-slate-900">£{Math.max(0, base).toFixed(2)}</span>
                  </div>
                  {selectedRideDetails.isPriority && (
                    <div className="flex justify-between text-sm font-bold text-blue-600">
                      <span>Priority Boost</span>
                      <span>+£{pFee.toFixed(2)}</span>
                    </div>
                  )}
                  {selectedRideDetails.isPetFriendly && (
                    <div className="flex justify-between text-sm font-bold text-orange-600">
                      <span>Pet Friendly</span>
                      <span>+£{petFeeAmt.toFixed(2)}</span>
                    </div>
                  )}
                  {((selectedRideDetails.paidWaitSeconds || 0) > 0) && (
                    <div className="flex justify-between text-sm font-bold text-[#FF9500]">
                      <span>Paid Wait ({Math.floor((selectedRideDetails.paidWaitSeconds || 0) / 60)}m)</span>
                      <span>+£{waitCharge.toFixed(2)}</span>
                    </div>
                  )}
                  {((selectedRideDetails.unpaidCancellationFeesOwed || selectedRideDetails.cancellationFee || 0) > 0) && (
                    <div className="flex justify-between text-sm font-bold text-red-500">
                      <span>Unpaid Cancellation Fee</span>
                      <span>+£{(selectedRideDetails.unpaidCancellationFeesOwed || selectedRideDetails.cancellationFee).toFixed(2)}</span>
                    </div>
                  )}
                  {(selectedRideDetails.tipAmount || 0) > 0 && (
                    <div className="flex justify-between text-sm font-bold text-emerald-600">
                      <span>Driver Tip</span>
                      <span>+£{selectedRideDetails.tipAmount.toFixed(2)}</span>
                    </div>
                  )}
                </div>
                  );
                })()}

                {/* Support Actions */}
                <div className="grid grid-cols-2 gap-3 mb-2">
                  <button
                    onClick={() => {
                      const ok = downloadRideReceipt(selectedRideDetails, liveRidePricing);
                      if (ok) toast.success("Receipt downloaded.");
                      else toast.error("Could not generate receipt.");
                    }}
                    className="flex flex-col items-center justify-center p-3 rounded-2xl bg-slate-50 border border-black text-slate-600 hover:bg-slate-100 transition-colors"
                  >
                    <ArrowDownToLine className="w-5 h-5 mb-1.5 text-slate-400" />
                    <span className="text-xs font-bold">Get Receipt</span>
                  </button>
                  <button
                    onClick={() => {
                      setReportingIssueRide(selectedRideDetails);
                      setIssueReason("");
                    }}
                    className="flex flex-col items-center justify-center p-3 rounded-2xl bg-slate-50 border border-black text-slate-600 hover:bg-slate-100 transition-colors"
                  >
                    <HelpCircle className="w-5 h-5 mb-1.5 text-blue-400" />
                    <span className="text-xs font-bold">Report Issue</span>
                  </button>
                </div>
             </div>
             
             <div className="p-4 border-t border-black bg-white shrink-0">
                <button onClick={() => setSelectedRideDetails(null)} className="w-full py-3.5 bg-slate-900 text-white rounded-xl font-bold active:scale-95 transition-transform">Close</button>
             </div>
          </motion.div>
        </motion.div>
        )}
      </AnimatePresence>

      {/* Report Ride Issue Modal */}
      <AnimatePresence>
        {reportingIssueRide && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setReportingIssueRide(null)}
            className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white rounded-3xl border border-black p-5 shadow-2xl space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-black text-slate-900">Report a Ride Issue</h3>
                <button onClick={() => setReportingIssueRide(null)} className="p-1.5 rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs font-medium text-slate-600">
                Describe what happened on your trip from {reportingIssueRide.pickup?.split(",")[0]} to {reportingIssueRide.dropoff?.split(",")[0]}.
              </p>
              <textarea
                rows={4}
                value={issueReason}
                onChange={(e) => setIssueReason(e.target.value)}
                maxLength={1000}
                placeholder="e.g. Lost item in vehicle, fare query, route issue..."
                className="w-full rounded-xl border border-black p-3 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <div className="flex gap-2">
                <button
                  onClick={() => setReportingIssueRide(null)}
                  className="flex-1 py-2.5 rounded-xl border border-black bg-white text-slate-800 font-bold text-sm"
                >
                  Cancel
                </button>
                <button
                  disabled={!issueReason.trim() || submittingIssue}
                  onClick={handleSubmitRideIssue}
                  className="flex-1 py-2.5 rounded-xl bg-slate-900 text-white font-bold text-sm disabled:opacity-50"
                >
                  {submittingIssue ? "Submitting..." : "Submit Ticket"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Lost & Found Support Modal (triggered via ?report=lost_found) */}
      <AnimatePresence>
        {showLostFoundModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={closeLostFoundModal}
            className="fixed inset-0 z-[125] flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white rounded-3xl border border-black p-5 shadow-2xl space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-black text-black">Report a Lost Item</h3>
                <button
                  type="button"
                  onClick={closeLostFoundModal}
                  className="p-1.5 rounded-full bg-slate-100 text-black border border-black hover:bg-slate-200 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs font-medium text-black">
                Tell us what you left behind and we will contact your driver and log a priority Lost &amp; Found case.
              </p>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-black text-black mb-1">Related Trip (Optional)</label>
                  <select
                    value={lostFoundRideId}
                    onChange={(e) => setLostFoundRideId(e.target.value)}
                    className="w-full rounded-xl border border-black bg-white p-2.5 text-xs font-bold text-black focus:outline-none"
                  >
                    <option value="">General / Trip not listed</option>
                    {rides.slice(0, 15).map((r) => (
                      <option key={r.id} value={r.id}>
                        {(r.pickup || "Pickup").split(",")[0]} → {(r.dropoff || "Dropoff").split(",")[0]} ({r.status || "trip"})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-black text-black mb-1">Item Lost</label>
                  <input
                    type="text"
                    maxLength={80}
                    value={lostFoundItemSummary}
                    onChange={(e) => setLostFoundItemSummary(e.target.value)}
                    placeholder="e.g. Black wallet, iPhone 15, house keys..."
                    className="w-full rounded-xl border border-black p-2.5 text-sm font-medium text-black focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-black text-black mb-1">Details &amp; Best Contact Info</label>
                  <textarea
                    rows={3}
                    maxLength={1000}
                    value={lostFoundDetails}
                    onChange={(e) => setLostFoundDetails(e.target.value)}
                    placeholder="Describe the item, where in the vehicle it may be, and how our team can best reach you..."
                    className="w-full rounded-xl border border-black p-2.5 text-sm font-medium text-black focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={closeLostFoundModal}
                  className="flex-1 py-2.5 rounded-xl border border-black bg-white text-black font-bold text-sm cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!lostFoundItemSummary.trim() || !lostFoundDetails.trim() || submittingLostFound}
                  onClick={handleSubmitLostFound}
                  className="flex-1 py-2.5 rounded-xl bg-black text-white font-bold text-sm border border-black disabled:opacity-50 cursor-pointer"
                >
                  {submittingLostFound ? "Submitting..." : "Submit Report"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
