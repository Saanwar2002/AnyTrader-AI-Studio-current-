import React, { useState, useEffect } from "react";
import { db, query, collection, orderBy, limit, onSnapshot } from "@/src/firebase";
import { 
  Car, MapPin, Clock, Activity, CheckCircle2, Calendar, Users, X,
  Navigation, Send, Tag, Zap, QrCode, Trash2
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { cn } from "@/src/lib/utils";
import { toast } from "sonner";
import { 
  assignDriverToRide, 
  pickupRider, 
  completeRideWithHandshake, 
  cancelRide 
} from "@/src/services/taxiIntegrationService";
import { useAdminCapabilities } from "@/src/lib/adminCapabilities";

interface RidesCommandCenterProps {
  onNavigateTab?: (tabId: string) => void;
}

const isDriverOnline = (d: any): boolean =>
  d?.status === "online" || d?.status === "busy" || d?.online === true || d?.isOnline === true;

const isDriverBusy = (d: any): boolean =>
  d?.status === "busy" || d?.onBreak === true || d?.isBusy === true;

export default function RidesCommandCenter({ onNavigateTab }: RidesCommandCenterProps) {
  const { canMutate, isReadOnly } = useAdminCapabilities();
  const [activeTab, setActiveTab] = useState<"monitor" | "drivers">("monitor");
  const [rideRequests, setRideRequests] = useState<any[]>([]);
  const [drivers, setDrivers] = useState<any[]>([]);
  const [pendingCancelRide, setPendingCancelRide] = useState<{ rideId: string; driverId?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dispatchingRide, setDispatchingRide] = useState<any | null>(null);
  const [isDispatchModalOpen, setIsDispatchModalOpen] = useState(false);

  useEffect(() => {
    // 1. Listen for rides
    const q = query(collection(db, "ride_requests"), orderBy("createdAt", "desc"), limit(100));
    const unsubRides = onSnapshot(q, (snapshot) => {
      setRideRequests(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      setLoading(false);
    });

    // 2. Listen for drivers (bounded)
    const unsubDrivers = onSnapshot(query(collection(db, "driver_status"), limit(100)), (snapshot) => {
      setDrivers(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    });

    return () => {
      unsubRides();
      unsubDrivers();
    };
  }, []);

  // Filtered Job Lists (aligned to canonical src/server/stateMachine.ts statuses)
  const filters = {
    pending: rideRequests.filter(
      (r) => ["pending", "searching", "offered"].includes(r.status) && !r.scheduledAt
    ),
    live: rideRequests.filter((r) =>
      [
        "accepted",
        "arriving",
        "arrived",
        "driver_arrived",
        "in_progress",
        "awaiting_payment",
        "payment_pending",
        "awaiting_cash_confirm",
      ].includes(r.status)
    ),
    scheduled: rideRequests.filter(
      (r) => ["pending", "searching"].includes(r.status) && Boolean(r.scheduledAt)
    ),
    completed: rideRequests
      .filter((r) => ["completed", "rider_abandoned"].includes(r.status))
      .slice(0, 10),
    cancelled: rideRequests.filter((r) => r.status === "cancelled").slice(0, 10),
  };

  const handleDispatch = async (driverId: string) => {
    if (!canMutate) {
      toast.error("Read-only admin cannot dispatch rides.");
      return;
    }
    if (!dispatchingRide) return;
    try {
      setSaving(true);
      await assignDriverToRide(dispatchingRide.id, driverId);
      toast.success("Ride dispatched successfully");
      setIsDispatchModalOpen(false);
      setDispatchingRide(null);
    } catch (error) {
      toast.error("Failed to dispatch ride");
    } finally {
      setSaving(false);
    }
  };

  const handlePickup = async (rideId: string) => {
    if (!canMutate) {
      toast.error("Read-only admin cannot modify ride state.");
      return;
    }
    try {
      await pickupRider(rideId);
      toast.success("Rider picked up");
    } catch (error) {
      toast.error("Failed to update status");
    }
  };

  const handleComplete = async (rideId: string, driverId: string) => {
    if (!canMutate) {
      toast.error("Read-only admin cannot complete rides.");
      return;
    }
    try {
      toast.info("Completing ride via server verification...");
      await completeRideWithHandshake(rideId, driverId);
      toast.success("Ride completed & verified");
    } catch (error: any) {
      toast.error(error?.message || "Verification failed");
    }
  };

  const handleCancelClick = (rideId: string, driverId?: string) => {
    if (!canMutate) {
      toast.error("Read-only admin cannot cancel rides.");
      return;
    }
    setPendingCancelRide({ rideId, driverId });
  };

  const confirmCancelRide = async () => {
    if (!canMutate) return;
    if (!pendingCancelRide) return;
    const { rideId, driverId } = pendingCancelRide;
    setPendingCancelRide(null);
    try {
      await cancelRide(rideId, driverId);
      toast.success("Ride cancelled");
    } catch (error: any) {
      toast.error(error?.message || "Failed to cancel ride");
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-24">
      {/* Header & Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <Car className="w-8 h-8 text-emerald-500" />
            Taxi Control Center
          </h2>
          <p className="text-slate-500 font-medium">Live fleet monitor &amp; active dispatch control.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex bg-slate-100 p-1 rounded-2xl overflow-x-auto no-scrollbar max-w-full">
            {[
              { id: "monitor", label: "Fleet Monitor", icon: Activity },
              { id: "drivers", label: "Drivers", icon: Users },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={cn(
                  "flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap shrink-0",
                  activeTab === tab.id 
                    ? "bg-white text-slate-900 shadow-sm" 
                    : "text-slate-500 hover:text-slate-700"
                )}
              >
                <tab.icon className="w-4 h-4" />
                {tab.label}
              </button>
            ))}
          </div>

          {onNavigateTab && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigateTab("pricing")}
                className="flex items-center gap-1.5 px-3 py-2 bg-white border border-black rounded-xl text-xs font-bold text-black hover:bg-slate-50 transition-colors"
              >
                <Tag className="w-3.5 h-3.5 text-indigo-600" />
                Pricing &amp; Fares
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab("zones")}
                className="flex items-center gap-1.5 px-3 py-2 bg-white border border-black rounded-xl text-xs font-bold text-black hover:bg-slate-50 transition-colors"
              >
                <Zap className="w-3.5 h-3.5 text-amber-600" />
                Surge &amp; Zones
              </button>
            </div>
          )}
        </div>
      </div>

      <AnimatePresence mode="wait">
        {activeTab === "monitor" && (
          <motion.div
            key="monitor"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-12"
          >
            {/* Quick Stats */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {[
                { label: "Live Trips", value: filters.live.length, icon: Activity, color: "text-emerald-600", bg: "bg-emerald-50" },
                { label: "Pending", value: filters.pending.length, icon: Clock, color: "text-amber-600", bg: "bg-amber-50" },
                { label: "Scheduled", value: filters.scheduled.length, icon: Calendar, color: "text-blue-600", bg: "bg-blue-50" },
                { label: "Today", value: filters.completed.length, icon: CheckCircle2, color: "text-slate-600", bg: "bg-slate-50" },
              ].map((stat, i) => (
                <div key={stat.label} className={cn("p-4 rounded-3xl border border-black shadow-sm flex flex-col items-center justify-center text-center bg-white", stat.bg)}>
                  <stat.icon className={cn("w-6 h-6 mb-2", stat.color)} />
                  <p className="text-2xl font-black text-slate-900">{stat.value}</p>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">{stat.label}</p>
                </div>
              ))}
            </div>

            {/* List Sections */}
            {[
              { title: "Live Rides", data: filters.live, status: "live" },
              { title: "Pending Dispatch", data: filters.pending, status: "pending" },
              { title: "Scheduled Bookings", data: filters.scheduled, status: "scheduled" },
              { title: "Recent Completions", data: filters.completed, status: "completed" },
            ].map((section) => (
              <div key={section.status} className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
                    <div className={cn("w-2 h-2 rounded-full", 
                      section.status === "live" ? "bg-emerald-500 animate-pulse" : 
                      section.status === "pending" ? "bg-amber-500" :
                      section.status === "scheduled" ? "bg-blue-500" : "bg-slate-300"
                    )} />
                    {section.title}
                    <span className="text-xs font-bold text-slate-400">({section.data.length})</span>
                  </h3>
                </div>

                <div className="bg-white rounded-[32px] border border-black shadow-sm overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse min-w-[700px]">
                      <thead>
                        <tr className="bg-slate-50 border-b border-black text-[10px] font-black text-slate-400 uppercase tracking-widest">
                          <th className="px-6 py-4">Rider</th>
                          <th className="px-6 py-4">Pickup / Dropoff</th>
                          <th className="px-6 py-4">Fare</th>
                          <th className="px-6 py-4">Status</th>
                          <th className="px-6 py-4">Driver</th>
                          <th className="px-6 py-4">Time</th>
                          <th className="px-6 py-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-50">
                        {section.data.map((ride) => (
                          <tr key={`${section.status}-${ride.id}`} className="hover:bg-slate-50/50 transition-colors group">
                            <td className="px-6 py-4">
                              <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-[10px] font-bold text-slate-500 overflow-hidden relative">
                                  {ride.status === "in_progress" && (
                                    <div className="absolute inset-0 bg-emerald-500/20 animate-pulse" />
                                  )}
                                  {ride.riderId?.slice(0, 2).toUpperCase()}
                                </div>
                                <div>
                                  <div className="text-xs font-bold text-slate-900">{ride.riderId?.slice(0, 8)}</div>
                                  {ride.urgency === 'emergency' && (
                                    <span className="text-[8px] font-black uppercase text-rose-500 tracking-tighter">Emergency</span>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="px-6 py-4">
                              <div className="space-y-1">
                                <div className="flex items-center gap-2 text-[10px] font-bold text-slate-700">
                                  <MapPin className="w-2.5 h-2.5 text-emerald-500" />
                                  <span className="truncate max-w-[150px]">{ride.pickup}</span>
                                </div>
                                <div className="flex items-center gap-2 text-[10px] font-medium text-slate-500">
                                  <Navigation className="w-2.5 h-2.5 text-slate-300" />
                                  <span className="truncate max-w-[150px]">{ride.dropoff}</span>
                                </div>
                              </div>
                            </td>
                            <td className="px-6 py-4">
                              <span className="text-sm font-black text-slate-900">
                                £{Number(ride.totalFare ?? ride.finalFare ?? ride.fareEstimate ?? 0).toFixed(2)}
                              </span>
                            </td>
                            <td className="px-6 py-4">
                              <span className={cn(
                                "px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest",
                                ride.status === "in_progress" ? "bg-emerald-100 text-emerald-700" :
                                ["accepted", "arriving", "arrived", "driver_arrived"].includes(ride.status) ? "bg-blue-100 text-blue-700" :
                                ["pending", "searching", "offered"].includes(ride.status) ? "bg-amber-100 text-amber-700" :
                                ["awaiting_payment", "payment_pending", "awaiting_cash_confirm"].includes(ride.status) ? "bg-purple-100 text-purple-700" :
                                "bg-slate-100 text-slate-700"
                              )}>
                                {ride.status?.replace(/_/g, " ")}
                              </span>
                            </td>
                            <td className="px-6 py-4">
                              {ride.driverId ? (
                                <div className="flex items-center gap-2">
                                  <div className="w-6 h-6 rounded-full bg-blue-50 flex items-center justify-center text-[8px] font-black text-blue-600 border border-blue-100">
                                    {drivers.find(d => d.id === ride.driverId)?.name?.slice(0, 1) || "D"}
                                  </div>
                                  <span className="text-xs font-medium text-slate-500">
                                    {drivers.find(d => d.id === ride.driverId)?.name || ride.driverId.slice(0, 8)}
                                  </span>
                                </div>
                              ) : (
                                <span className="text-xs font-medium text-slate-400">—</span>
                              )}
                            </td>
                            <td className="px-6 py-4 text-[10px] font-bold text-slate-400">
                              {ride.scheduledAt ? new Date(ride.scheduledAt.toDate?.() || ride.scheduledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 
                               (ride.createdAt?.toDate?.() || new Date(ride.createdAt)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </td>
                            <td className="px-6 py-4 text-right">
                              <div className="flex items-center justify-end gap-2 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                                {["pending", "searching", "offered"].includes(ride.status) && (
                                  <button 
                                    disabled={!canMutate}
                                    onClick={() => { setDispatchingRide(ride); setIsDispatchModalOpen(true); }}
                                    className="p-1.5 rounded-lg bg-emerald-50 text-emerald-600 hover:bg-emerald-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                    title={isReadOnly ? "Read-only admin" : "Dispatch Driver"}
                                  >
                                    <Send className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {["accepted", "arriving", "arrived", "driver_arrived"].includes(ride.status) && (
                                  <button 
                                    disabled={!canMutate}
                                    onClick={() => handlePickup(ride.id)}
                                    className="p-1.5 rounded-lg bg-blue-50 text-blue-600 hover:bg-blue-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                    title={isReadOnly ? "Read-only admin" : "Mark Picked Up"}
                                  >
                                    <Clock className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {ride.status === "in_progress" && (
                                  <button 
                                    disabled={!canMutate}
                                    onClick={() => handleComplete(ride.id, ride.driverId)}
                                    className="p-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition-colors shadow-lg shadow-emerald-200 disabled:opacity-40 disabled:cursor-not-allowed"
                                    title={isReadOnly ? "Read-only admin" : "Verify QR Handshake"}
                                  >
                                    <QrCode className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {[
                                  "pending",
                                  "searching",
                                  "offered",
                                  "accepted",
                                  "arriving",
                                  "arrived",
                                  "driver_arrived",
                                  "in_progress",
                                  "awaiting_payment",
                                  "payment_pending",
                                  "awaiting_cash_confirm",
                                ].includes(ride.status) && (
                                  <button 
                                    disabled={!canMutate}
                                    onClick={() => handleCancelClick(ride.id, ride.driverId)}
                                    className="p-1.5 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                    title={isReadOnly ? "Read-only admin" : "Cancel Ride"}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {section.data.length === 0 && (
                      <div className="p-8 text-center text-slate-400 text-sm">No {section.status} jobs found.</div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </motion.div>
        )}

        {activeTab === "drivers" && (
          <motion.div
            key="drivers"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-6"
          >
            <div className="bg-white rounded-[32px] border border-black shadow-sm overflow-hidden">
              <div className="p-6 border-b border-slate-50 flex items-center justify-between">
                <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
                   <Users className="w-5 h-5 text-emerald-500" />
                   Active Fleet
                </h3>
                <div className="flex items-center gap-4">
                   <div className="flex items-center gap-2">
                     <div className="w-2 h-2 rounded-full bg-emerald-500" />
                     <span className="text-xs font-bold text-black">{drivers.filter((d) => isDriverOnline(d)).length} Online</span>
                   </div>
                   <div className="flex items-center gap-2">
                     <div className="w-2 h-2 rounded-full bg-slate-300" />
                     <span className="text-xs font-bold text-black/70">{drivers.filter((d) => !isDriverOnline(d)).length} Offline</span>
                   </div>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-black text-[10px] font-black text-black uppercase tracking-widest">
                      <th className="px-6 py-4">Driver</th>
                      <th className="px-6 py-4">Status</th>
                      <th className="px-6 py-4">Vehicle</th>
                      <th className="px-6 py-4">Last Active</th>
                      <th className="px-6 py-4">Dispatch State</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {drivers.map((driver) => {
                      const onlineNow = isDriverOnline(driver);
                      const busyNow = isDriverBusy(driver);
                      const stateLabel = onlineNow ? (busyNow ? "On Ride / Break" : "Online") : "Offline";
                      return (
                      <tr key={driver.id} className="hover:bg-slate-50/50 transition-colors">
                        <td className="px-6 py-4 font-bold text-black capitalize">
                          {driver.name || driver.id.slice(0, 8)}
                        </td>
                        <td className="px-6 py-4">
                          <span className={cn(
                            "px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest",
                            onlineNow
                              ? busyNow
                                ? "bg-amber-100 text-amber-800"
                                : "bg-emerald-100 text-emerald-700"
                              : "bg-slate-100 text-slate-600"
                          )}>
                            {stateLabel}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-xs font-medium text-black/80">
                          {driver.vehicle || driver.vehicleType || "Standard"}
                        </td>
                        <td className="px-6 py-4 text-xs font-bold text-black/60">
                          {driver.lastActiveAt ? new Date(driver.lastActiveAt.toDate?.() || driver.lastActiveAt).toLocaleString() : "Never"}
                        </td>
                        <td className="px-6 py-4">
                          <span className="text-xs font-bold text-black">
                            {driver.activeRideId
                              ? `Ride #${String(driver.activeRideId).slice(0, 6)}`
                              : driver.pendingRideId
                                ? `Offer #${String(driver.pendingRideId).slice(0, 6)}`
                                : onlineNow
                                  ? busyNow
                                    ? "Paused / Busy"
                                    : "Ready for Dispatch"
                                  : "Off Duty"}
                          </span>
                        </td>
                      </tr>
                    );
                    })}
                    {drivers.length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-8 text-center text-slate-400 text-sm">No drivers found in the system.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </motion.div>
        )}

        {/* Pricing & Surge configuration consolidated into Pricing & Fares and Zones & Geofences */}

        {/* Dispatch Modal */}
        <AnimatePresence>
          {isDispatchModalOpen && (
            <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsDispatchModalOpen(false)}
                className="absolute inset-0 bg-slate-900/60 backdrop-blur-md"
              />
              <motion.div 
                initial={{ scale: 0.9, opacity: 0, y: 20 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.9, opacity: 0, y: 20 }}
                className="relative w-full max-w-md bg-white rounded-[40px] shadow-2xl overflow-hidden"
              >
                <div className="p-8 space-y-6">
                  <div className="flex items-center justify-between">
                    <div className="space-y-1">
                      <h2 className="text-2xl font-black text-slate-900 tracking-tighter">Dispatch Driver</h2>
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none">Assign available fleet capacity</p>
                    </div>
                    <button 
                      onClick={() => setIsDispatchModalOpen(false)}
                      className="p-2 hover:bg-slate-100 rounded-full transition-colors"
                    >
                      <X className="w-6 h-6 text-slate-400" />
                    </button>
                  </div>

                  <div className="bg-slate-50 p-4 rounded-3xl border border-black flex items-center gap-4">
                    <div className="w-12 h-12 rounded-2xl bg-white border border-black flex items-center justify-center shadow-sm">
                      <Navigation className="w-6 h-6 text-emerald-500" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Active Request</p>
                      <p className="text-sm font-bold text-slate-900 truncate">{dispatchingRide?.pickup}</p>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest px-2">Online Drivers ({drivers.filter((d) => isDriverOnline(d) && !isDriverBusy(d)).length})</h3>
                    <div className="max-h-[300px] overflow-y-auto space-y-2 pr-2 custom-scrollbar">
                      {drivers.filter((d) => isDriverOnline(d) && !isDriverBusy(d)).map(driver => (
                        <button
                          key={driver.id}
                          disabled={!canMutate || saving}
                          onClick={() => handleDispatch(driver.id)}
                          className="w-full flex items-center gap-4 p-4 rounded-[24px] border border-slate-50 hover:border-emerald-200 hover:bg-emerald-50/30 transition-all group text-left disabled:opacity-50"
                        >
                          <div className="w-10 h-10 rounded-xl bg-white border border-black flex items-center justify-center text-xs font-black text-slate-400 group-hover:text-emerald-500 shadow-sm transition-colors uppercase">
                            {driver.name?.slice(0, 2).toUpperCase() || "DR"}
                          </div>
                          <div className="flex-1">
                            <p className="text-xs font-black text-slate-900">{driver.name || driver.id.slice(0, 8)}</p>
                            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">{driver.vehicleType || "Standard"}</p>
                          </div>
                          <Send className="w-4 h-4 text-emerald-500 opacity-0 group-hover:opacity-100 transition-opacity" />
                        </button>
                      ))}
                      {drivers.filter((d) => isDriverOnline(d) && !isDriverBusy(d)).length === 0 && (
                        <div className="p-8 text-center text-slate-400 border border-dashed border-black rounded-[24px]">
                          <Users className="w-8 h-8 mx-auto mb-2 opacity-20" />
                          <p className="text-[10px] font-black uppercase tracking-widest">No available drivers found</p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>
      </AnimatePresence>
      {pendingCancelRide && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-black rounded-xl p-5 max-w-sm w-full space-y-4 shadow-xl">
            <h3 className="text-sm font-black text-black uppercase tracking-wider">Cancel Ride</h3>
            <p className="text-xs text-black leading-relaxed">
              Are you sure you want to cancel this ride? The passenger and assigned driver will be notified immediately.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setPendingCancelRide(null)}
                className="px-3 py-1.5 border border-black rounded-lg text-xs font-bold text-black hover:bg-slate-100"
              >
                Keep Ride
              </button>
              <button
                onClick={confirmCancelRide}
                className="px-3 py-1.5 bg-red-600 text-white rounded-lg text-xs font-bold hover:bg-red-700"
              >
                Confirm Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

