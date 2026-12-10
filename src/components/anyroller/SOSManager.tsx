import React, { useState, useEffect, useMemo } from "react";
import { collection, onSnapshot, query, orderBy, limit } from "firebase/firestore";
import { auth, db } from "../../firebase";
import {
  ShieldAlert,
  Phone,
  MapPin,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Car,
  User,
  ExternalLink,
  Activity,
} from "lucide-react";
import { toast } from "sonner";
import { useAdminCapabilities } from "../../lib/adminCapabilities";

type SosFilter = "all" | "active" | "acknowledged" | "resolved";

function formatAlertTime(val: any): string {
  if (!val) return "Just now";
  try {
    const date =
      typeof val?.toDate === "function"
        ? val.toDate()
        : typeof val?._seconds === "number"
          ? new Date(val._seconds * 1000)
          : new Date(val);
    if (Number.isNaN(date.getTime())) return "Just now";
    return date.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "Just now";
  }
}

export default function SOSManager() {
  const { canMutate, isReadOnly } = useAdminCapabilities();
  const [alerts, setAlerts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<SosFilter>("all");
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  useEffect(() => {
    const q = query(collection(db, "sos_alerts"), orderBy("createdAt", "desc"), limit(50));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
        setAlerts(list);
        setLoading(false);
      },
      (err) => {
        console.error("[SOSManager] listener error:", err);
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  const activeCount = useMemo(
    () => alerts.filter((a) => a.status === "active").length,
    [alerts]
  );

  const filteredAlerts = useMemo(() => {
    if (filter === "all") return alerts;
    return alerts.filter((a) => a.status === filter);
  }, [alerts, filter]);

  const handleUpdateStatus = async (alertId: string, nextStatus: "active" | "acknowledged" | "resolved") => {
    if (!canMutate) {
      toast.error("Read-only admin cannot update SOS alert status.");
      return;
    }
    setUpdatingId(alertId);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin session required.");

      const res = await fetch(`/api/admin/sos/${encodeURIComponent(alertId)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          status: nextStatus,
          adminNotes: notesDraft[alertId] !== undefined ? notesDraft[alertId] : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to update SOS alert.");
      }

      toast.success(`SOS alert marked as ${nextStatus}.`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update SOS alert.");
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6 pb-32">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl lg:text-3xl font-black text-black tracking-tight flex items-center gap-3">
            <ShieldAlert className="w-8 h-8 text-red-600" />
            SOS & Safety Command
          </h1>
          <p className="text-slate-600 text-sm mt-1">
            Real-time emergency alerts triggered from Passenger & Driver terminals.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {(["all", "active", "acknowledged", "resolved"] as SosFilter[]).map((tab) => {
            const count =
              tab === "all"
                ? alerts.length
                : alerts.filter((a) => a.status === tab).length;
            return (
              <button
                key={tab}
                onClick={() => setFilter(tab)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase border border-black transition-colors ${
                  filter === tab
                    ? "bg-black text-white"
                    : "bg-white text-black hover:bg-slate-100"
                }`}
              >
                {tab} ({count})
              </button>
            );
          })}
        </div>
      </div>

      {/* Urgent Active Alert Banner */}
      {activeCount > 0 && (
        <div className="bg-red-600 text-white border border-black rounded-xl p-4 flex items-center justify-between gap-4 shadow-md">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-6 h-6 shrink-0 animate-pulse" />
            <div>
              <p className="text-sm font-black uppercase tracking-wider">
                {activeCount} Active Emergency SOS Alert{activeCount > 1 ? "s" : ""} Requiring Attention
              </p>
              <p className="text-xs text-red-100">
                Contact the reporter immediately and coordinate emergency services if needed.
              </p>
            </div>
          </div>
          <button
            onClick={() => setFilter("active")}
            className="px-3 py-1.5 bg-white text-black border border-black rounded-lg text-xs font-black uppercase shrink-0"
          >
            Focus Active
          </button>
        </div>
      )}

      {loading ? (
        <div className="p-12 flex justify-center">
          <Activity className="w-8 h-8 text-black animate-spin" />
        </div>
      ) : filteredAlerts.length === 0 ? (
        <div className="bg-white border border-black rounded-xl p-12 text-center space-y-2">
          <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
          <p className="text-base font-bold text-black">No SOS alerts in this view</p>
          <p className="text-xs text-slate-600">
            Live safety telemetry is active. Any Passenger or Driver SOS trigger appears here instantly.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {filteredAlerts.map((alert) => {
            const isActive = alert.status === "active";
            const isAck = alert.status === "acknowledged";
            const hasCoords = typeof alert.lat === "number" && typeof alert.lng === "number";
            const noteVal =
              notesDraft[alert.id] !== undefined ? notesDraft[alert.id] : alert.adminNotes || "";

            return (
              <div
                key={alert.id}
                className={`bg-white border border-black rounded-xl p-5 space-y-4 shadow-sm ${
                  isActive ? "ring-2 ring-red-600" : ""
                }`}
              >
                {/* Top Row */}
                <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-2 py-0.5 text-[10px] font-black uppercase rounded border border-black ${
                          isActive
                            ? "bg-red-600 text-white"
                            : isAck
                              ? "bg-amber-200 text-black"
                              : "bg-emerald-100 text-black"
                        }`}
                      >
                        {alert.status || "active"}
                      </span>
                      <span className="px-2 py-0.5 text-[10px] font-black uppercase rounded border border-black bg-slate-100 text-black inline-flex items-center gap-1">
                        {alert.reporterRole === "driver" ? (
                          <Car className="w-3 h-3" />
                        ) : (
                          <User className="w-3 h-3" />
                        )}
                        {alert.reporterRole === "driver" ? "Driver" : "Passenger"}
                      </span>
                    </div>
                    <h3 className="text-base font-black text-black">
                      {alert.reporterName || "AnyRoller User"}
                    </h3>
                    <p className="text-[11px] text-slate-600 flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {formatAlertTime(alert.createdAt)}
                      {alert.rideId ? ` • Ride #${String(alert.rideId).slice(0, 8)}` : ""}
                    </p>
                  </div>

                  {alert.reporterPhone && (
                    <a
                      href={`tel:${alert.reporterPhone}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 text-white border border-black rounded-lg text-xs font-bold hover:bg-emerald-700 shrink-0"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      Call
                    </a>
                  )}
                </div>

                {/* Details */}
                <div className="space-y-2 text-xs text-black">
                  {alert.note && (
                    <div className="p-2.5 bg-red-50 border border-black rounded-lg font-semibold text-black">
                      "{alert.note}"
                    </div>
                  )}

                  {alert.counterpartyName && (
                    <p>
                      <span className="font-bold">Counterparty:</span> {alert.counterpartyName}
                    </p>
                  )}
                  {(alert.vehicleInfo || alert.vehiclePlate) && (
                    <p>
                      <span className="font-bold">Vehicle:</span>{" "}
                      {[alert.vehicleInfo, alert.vehiclePlate].filter(Boolean).join(" • ")}
                    </p>
                  )}
                  {alert.pickupAddress && (
                    <p>
                      <span className="font-bold">Pickup:</span> {alert.pickupAddress}
                    </p>
                  )}
                  {alert.dropoffAddress && (
                    <p>
                      <span className="font-bold">Drop-off:</span> {alert.dropoffAddress}
                    </p>
                  )}

                  {hasCoords && (
                    <div className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 border border-black rounded-lg">
                      <span className="flex items-center gap-1.5 font-mono text-[11px] text-black">
                        <MapPin className="w-3.5 h-3.5 text-red-600" />
                        {Number(alert.lat).toFixed(5)}, {Number(alert.lng).toFixed(5)}
                      </span>
                      <a
                        href={`https://maps.google.com/?q=${alert.lat},${alert.lng}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-bold text-blue-700 hover:underline"
                      >
                        Open Map <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}
                </div>

                {/* Admin Notes + Actions */}
                <div className="space-y-2 pt-2 border-t border-slate-200">
                  <textarea
                    rows={2}
                    disabled={!canMutate}
                    value={noteVal}
                    onChange={(e) =>
                      setNotesDraft((prev) => ({ ...prev, [alert.id]: e.target.value }))
                    }
                    placeholder={isReadOnly ? "Read-only admin: notes locked" : "Add dispatch response / resolution notes..."}
                    className="w-full px-3 py-2 text-xs text-black bg-white border border-black rounded-lg focus:outline-none disabled:bg-slate-100"
                  />
                  <div className="flex items-center justify-end gap-2 flex-wrap">
                    {alert.status !== "acknowledged" && alert.status !== "resolved" && (
                      <button
                        onClick={() => handleUpdateStatus(alert.id, "acknowledged")}
                        disabled={!canMutate || updatingId === alert.id}
                        className="px-3 py-1.5 bg-amber-200 text-black border border-black rounded-lg text-xs font-bold hover:bg-amber-300 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {updatingId === alert.id ? "Saving..." : "Acknowledge"}
                      </button>
                    )}
                    {alert.status !== "resolved" ? (
                      <button
                        onClick={() => handleUpdateStatus(alert.id, "resolved")}
                        disabled={!canMutate || updatingId === alert.id}
                        className="px-3 py-1.5 bg-black text-white border border-black rounded-lg text-xs font-bold hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {updatingId === alert.id ? "Saving..." : "Mark Resolved"}
                      </button>
                    ) : (
                      <button
                        onClick={() => handleUpdateStatus(alert.id, "active")}
                        disabled={!canMutate || updatingId === alert.id}
                        className="px-3 py-1.5 bg-white text-black border border-black rounded-lg text-xs font-bold hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Reopen Alert
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
