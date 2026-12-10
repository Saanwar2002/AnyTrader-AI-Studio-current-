import React, { useState, useEffect, useCallback } from "react";
import { collection, onSnapshot, query, limit } from "firebase/firestore";
import { auth, db } from "../../firebase";
import {
  Search,
  Car,
  Shield,
  CheckCircle,
  Clock,
  UserCheck,
  Star,
  Activity,
  Trash,
  RefreshCw,
  Ban,
  Unlock,
  X,
} from "lucide-react";
import { motion } from "framer-motion";
import { toast } from "sonner";
import { useAdminCapabilities } from "../../lib/adminCapabilities";

export default function DriversList() {
  const { canMutate, canSuperAdmin, isReadOnly } = useAdminCapabilities();
  const [users, setUsers] = useState<any[]>([]);
  const [driverStatuses, setDriverStatuses] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [pendingDeleteDriverId, setPendingDeleteDriverId] = useState<string | null>(null);

  // Inline suspension confirmation modal state
  const [suspensionModal, setSuspensionModal] = useState<{
    driverId: string;
    name: string;
    currentlySuspended: boolean;
  } | null>(null);
  const [suspensionReason, setSuspensionReason] = useState("");
  const [isUpdatingSuspension, setIsUpdatingSuspension] = useState(false);

  // Blocked passengers visibility & admin unblock modal state
  const [blocklistModalDriver, setBlocklistModalDriver] = useState<any | null>(null);
  const [unblockingUid, setUnblockingUid] = useState<string | null>(null);

  const loadDrivers = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    else setRefreshing(true);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin session required.");

      const res = await fetch("/api/admin/anyroller/users?role=driver&limit=300", {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to load driver roster.");
      }
      setUsers(Array.isArray(data.users) ? data.users : []);
    } catch (err: any) {
      console.error("[DriversList] load error:", err);
      toast.error(err?.message || "Failed to load AnyRoller drivers.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadDrivers(true);

    // Live driver online/busy overlay
    const unsubStatus = onSnapshot(query(collection(db, "driver_status"), limit(250)), (snapshot) => {
      const statuses: Record<string, any> = {};
      snapshot.docs.forEach((d) => {
        statuses[d.id] = d.data();
      });
      setDriverStatuses(statuses);
    });

    return () => {
      unsubStatus();
    };
  }, [loadDrivers]);

  const confirmSuspensionAction = async () => {
    if (!suspensionModal) return;
    setIsUpdatingSuspension(true);
    const suspend = !suspensionModal.currentlySuspended;
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin session required.");

      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(suspensionModal.driverId)}/suspension`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            suspend,
            reason: suspensionReason.trim() || undefined,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to update driver suspension.");
      }

      if (suspend) {
        const reassignedCount = Array.isArray(data.reassignedRideIds) ? data.reassignedRideIds.length : 0;
        const inProgCount = Array.isArray(data.inProgressRideIds) ? data.inProgressRideIds.length : 0;
        const summaryParts: string[] = [];
        if (reassignedCount > 0) summaryParts.push(`${reassignedCount} pre-pickup ride(s) re-queued`);
        if (inProgCount > 0) {
          summaryParts.push(`${inProgCount} active trip(s) completing safely before offline lock`);
        } else {
          summaryParts.push("Driver forced offline immediately");
        }
        toast.success(`${suspensionModal.name || "Driver"} suspended.`, {
          description: summaryParts.join(" • "),
        });
      } else {
        toast.success(`${suspensionModal.name || "Driver"} reactivated.`);
      }

      setSuspensionModal(null);
      setSuspensionReason("");
      await loadDrivers(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update suspension status.");
    } finally {
      setIsUpdatingSuspension(false);
    }
  };

  const handleAdminUnblockPassenger = async (driverUid: string, passengerUid: string) => {
    setUnblockingUid(passengerUid);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin session required.");

      const res = await fetch("/api/rides/block-user", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ownerUid: driverUid,
          targetUid: passengerUid,
          direction: "driver_blocks_passenger",
          action: "unblock",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to remove block.");
      }

      const nextList: string[] = Array.isArray(data.blocklist) ? data.blocklist : [];
      setUsers((prev) =>
        prev.map((u) => (u.id === driverUid ? { ...u, blockedPassengers: nextList } : u))
      );
      setBlocklistModalDriver((prev: any) =>
        prev && prev.id === driverUid ? { ...prev, blockedPassengers: nextList } : prev
      );
      toast.success("Passenger unblocked for this driver.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to unblock passenger.");
    } finally {
      setUnblockingUid(null);
    }
  };

  const confirmDeleteDriver = async () => {
    if (!canSuperAdmin) {
      toast.error("Super Admin privileges are required to delete accounts.");
      setPendingDeleteDriverId(null);
      return;
    }
    if (!pendingDeleteDriverId) return;
    const targetId = pendingDeleteDriverId;
    setPendingDeleteDriverId(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin session required.");

      const res = await fetch(
        `/api/admin/anyroller/users/${encodeURIComponent(targetId)}/delete`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ reason: "AnyRoller Admin driver deletion" }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete driver account.");
      }

      setUsers((prev) => prev.filter((u) => u.id !== targetId));
      toast.success("Driver account permanently deleted and presence purged.");
    } catch (err: any) {
      console.error("Failed to delete driver", err);
      toast.error(err?.message || "Failed to delete driver account.");
    }
  };

  const filteredDrivers = users.filter((driver) => {
    const searchLower = searchTerm.toLowerCase();
    return (
      driver.name?.toLowerCase().includes(searchLower) ||
      driver.email?.toLowerCase().includes(searchLower) ||
      driver.memberId?.toLowerCase().includes(searchLower) ||
      driver.vehicle?.toLowerCase().includes(searchLower) ||
      driver.vehicleRegistration?.toLowerCase().includes(searchLower) ||
      driver.id?.toLowerCase().includes(searchLower)
    );
  });

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6 pb-32">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl lg:text-3xl font-black text-black tracking-tight flex items-center gap-3">
            <Car className="w-8 h-8 text-black" />
            Driver Management
          </h1>
          <p className="text-slate-600 text-sm mt-1">
            Role-filtered AnyRoller driver fleet ({users.length} drivers loaded).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search drivers, plates, vehicles..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10 pr-4 py-2 bg-white border border-black rounded-xl text-sm text-black focus:outline-none w-full sm:w-64 shadow-sm"
            />
          </div>
          <button
            onClick={() => loadDrivers(false)}
            disabled={refreshing}
            className="p-2.5 bg-white border border-black rounded-xl text-black hover:bg-slate-100 transition-colors"
            title="Refresh driver roster"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="p-12 flex justify-center">
          <Activity className="w-8 h-8 text-black animate-spin" />
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-black shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-black">
                  <th className="px-6 py-4 text-[10px] font-black uppercase text-black tracking-widest">Driver</th>
                  <th className="px-6 py-4 text-[10px] font-black uppercase text-black tracking-widest">Live Status</th>
                  <th className="px-6 py-4 text-[10px] font-black uppercase text-black tracking-widest">Vehicle</th>
                  <th className="px-6 py-4 text-[10px] font-black uppercase text-black tracking-widest">Performance & Blocks</th>
                  <th className="px-6 py-4 text-[10px] font-black uppercase text-black tracking-widest text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredDrivers.map((driver) => {
                  const statusDoc = driverStatuses[driver.id] || {};
                  const isBusy =
                    statusDoc.status === "busy" ||
                    statusDoc.onBreak === true ||
                    statusDoc.isBusy === true;
                  const isOnline =
                    statusDoc.online === true ||
                    statusDoc.isOnline === true ||
                    statusDoc.status === "online" ||
                    statusDoc.status === "busy";
                  const isSuspended = Boolean(driver.isDisabled || driver.isSuspended);
                  const blockedPassengers: string[] = Array.isArray(driver.blockedPassengers)
                    ? driver.blockedPassengers
                    : [];

                  return (
                    <motion.tr
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      key={driver.id}
                      className={`hover:bg-slate-50/80 transition-colors ${isSuspended ? "bg-red-50/40" : ""}`}
                    >
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          {driver.avatarUrl ? (
                            <img
                              src={driver.avatarUrl}
                              alt="Avatar"
                              className="w-10 h-10 rounded-full object-cover border border-black"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-full bg-slate-100 border border-black flex items-center justify-center text-black">
                              <UserCheck className="w-5 h-5" />
                            </div>
                          )}
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-bold text-black">{driver.name || "Driver"}</p>
                              {driver.stripeOnboardingComplete && (
                                <CheckCircle className="w-3.5 h-3.5 text-blue-600" />
                              )}
                              {driver.isGoldDriver && (
                                <span className="px-1.5 py-0.5 text-[10px] font-black uppercase bg-amber-100 text-black border border-black rounded">
                                  Gold
                                </span>
                              )}
                              {isSuspended && (
                                <span className="px-1.5 py-0.5 text-[10px] font-black uppercase bg-red-100 text-red-800 border border-red-400 rounded">
                                  {driver.pendingLockAfterActiveRide ? "Grace Lock" : "Suspended"}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-600">{driver.email}</p>
                            <p className="text-[10px] uppercase font-bold text-slate-500 tracking-wider">
                              {driver.memberId || `D-${driver.id.slice(0, 6).toUpperCase()}`}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="px-6 py-4">
                        <div className="flex items-center gap-2">
                          <div
                            className={`w-2 h-2 rounded-full ${
                              isOnline
                                ? isBusy
                                  ? "bg-amber-500"
                                  : "bg-emerald-500 animate-pulse"
                                : "bg-slate-300"
                            }`}
                          />
                          <span
                            className={`text-xs font-bold ${
                              isOnline
                                ? isBusy
                                  ? "text-amber-700"
                                  : "text-emerald-700"
                                : "text-slate-600"
                            }`}
                          >
                            {isOnline ? (isBusy ? "ON RIDE / BREAK" : "ONLINE") : "OFFLINE"}
                          </span>
                        </div>
                        {statusDoc.lastActiveAt && (
                          <p className="text-[10px] text-slate-500 mt-0.5 flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {new Date(statusDoc.lastActiveAt?.toDate?.() || statusDoc.lastActiveAt).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </p>
                        )}
                      </td>

                      <td className="px-6 py-4">
                        <p className="text-sm font-semibold text-black">{driver.vehicle || "Not specified"}</p>
                        <p className="text-xs text-slate-600">
                          {driver.vehicleRegistration ? `${driver.vehicleRegistration} • ` : ""}
                          {driver.vehicleType || "Standard"}
                        </p>
                      </td>

                      <td className="px-6 py-4">
                        <div className="flex items-center gap-4">
                          <div>
                            <p className="text-xs font-bold text-black flex items-center gap-1">
                              <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
                              {typeof driver.rating === "number" ? driver.rating.toFixed(1) : "N/A"}
                            </p>
                            <p className="text-[10px] text-slate-500">{driver.totalReviews || 0} reviews</p>
                          </div>
                          <div>
                            <p className="text-xs font-bold text-black">
                              {driver.jobsCompleted || driver.totalRides || 0}
                            </p>
                            <p className="text-[10px] text-slate-500">Rides</p>
                          </div>
                        </div>
                        {blockedPassengers.length > 0 && (
                          <button
                            onClick={() => setBlocklistModalDriver(driver)}
                            className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-black uppercase bg-amber-50 text-black border border-black rounded hover:bg-amber-100 transition-colors"
                          >
                            <Ban className="w-3 h-3 text-red-600" />
                            Blocked Passengers ({blockedPassengers.length})
                          </button>
                        )}
                      </td>

                      <td className="px-6 py-4 text-right">
                        <div className="flex justify-end gap-2">
                          <button
                            disabled={!canMutate}
                            onClick={() => {
                              setSuspensionReason("");
                              setSuspensionModal({
                                driverId: driver.id,
                                name: driver.name || driver.email || "Driver",
                                currentlySuspended: isSuspended,
                              });
                            }}
                            title={isReadOnly ? "Read-only admin" : undefined}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border border-black disabled:opacity-40 disabled:cursor-not-allowed ${
                              isSuspended
                                ? "bg-amber-100 text-black hover:bg-amber-200"
                                : "bg-white text-red-700 hover:bg-red-50"
                            }`}
                          >
                            {isSuspended ? "Reactivate" : "Suspend"}
                          </button>
                          <button
                            disabled={!canSuperAdmin}
                            onClick={() => setPendingDeleteDriverId(driver.id)}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold transition-all border border-black bg-slate-50 text-black hover:bg-red-50 hover:text-red-700 disabled:opacity-40 disabled:cursor-not-allowed"
                            title={canSuperAdmin ? "Delete Driver (Super Admin)" : "Super Admin required to delete accounts"}
                          >
                            <Trash className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </motion.tr>
                  );
                })}

                {filteredDrivers.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-slate-500">
                      <Shield className="w-8 h-8 mx-auto mb-3 opacity-50" />
                      <p className="text-sm font-medium text-black">No drivers found matching criteria.</p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Inline Suspension Confirmation Modal */}
      {suspensionModal && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-black rounded-xl p-5 max-w-md w-full space-y-4 shadow-xl">
            <h3 className="text-sm font-black text-black uppercase tracking-wider">
              {suspensionModal.currentlySuspended ? "Reactivate Driver Account" : "Suspend Driver Account"}
            </h3>
            <p className="text-xs text-black leading-relaxed">
              {suspensionModal.currentlySuspended
                ? `Restore online dispatch access for ${suspensionModal.name}?`
                : `Suspend ${suspensionModal.name}? Any pre-pickup ride will be re-queued for another driver immediately. If the driver has a passenger on board (in-progress), they can safely finish that drop-off before being forced offline.`}
            </p>
            <div>
              <label className="block text-[10px] font-black uppercase text-black mb-1">
                Reason / Audit Note (optional)
              </label>
              <input
                type="text"
                value={suspensionReason}
                onChange={(e) => setSuspensionReason(e.target.value)}
                placeholder={suspensionModal.currentlySuspended ? "e.g., Documents verified" : "e.g., Expired insurance / compliance hold"}
                className="w-full px-3 py-2 border border-black rounded-lg text-xs text-black bg-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setSuspensionModal(null)}
                disabled={isUpdatingSuspension}
                className="px-3 py-1.5 border border-black rounded-lg text-xs font-bold text-black hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                onClick={confirmSuspensionAction}
                disabled={isUpdatingSuspension}
                className={`px-4 py-1.5 rounded-lg text-xs font-bold text-white ${
                  suspensionModal.currentlySuspended
                    ? "bg-emerald-700 hover:bg-emerald-800"
                    : "bg-red-600 hover:bg-red-700"
                }`}
              >
                {isUpdatingSuspension
                  ? "Updating..."
                  : suspensionModal.currentlySuspended
                    ? "Confirm Reactivate"
                    : "Confirm Suspend"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Blocked Passengers Admin Visibility & Unblock Modal */}
      {blocklistModalDriver && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-black rounded-xl p-5 max-w-md w-full space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-black pb-2">
              <div>
                <h3 className="text-sm font-black text-black uppercase tracking-wider">Blocked Passengers</h3>
                <p className="text-xs text-slate-600">{blocklistModalDriver.name || blocklistModalDriver.email}</p>
              </div>
              <button
                onClick={() => setBlocklistModalDriver(null)}
                className="p-1 rounded-lg border border-black text-black hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {(blocklistModalDriver.blockedPassengers || []).length === 0 ? (
              <p className="text-xs text-slate-600 py-4 text-center">No blocked passengers remaining.</p>
            ) : (
              <div className="max-h-64 overflow-y-auto space-y-2">
                {(blocklistModalDriver.blockedPassengers as string[]).map((passengerUid) => (
                  <div
                    key={passengerUid}
                    className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 border border-black rounded-lg"
                  >
                    <span className="text-xs font-mono font-bold text-black truncate">{passengerUid}</span>
                    <button
                      onClick={() => handleAdminUnblockPassenger(blocklistModalDriver.id, passengerUid)}
                      disabled={!canMutate || unblockingUid === passengerUid}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold bg-white border border-black rounded-md text-black hover:bg-emerald-50 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Unlock className="w-3 h-3" />
                      {unblockingUid === passengerUid ? "Removing..." : "Unblock"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Delete Driver Modal */}
      {pendingDeleteDriverId && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-black rounded-xl p-5 max-w-sm w-full space-y-4 shadow-xl">
            <h3 className="text-sm font-black text-black uppercase tracking-wider">Delete Driver Account</h3>
            <p className="text-xs text-black leading-relaxed">
              Are you sure you want to permanently delete this driver account? This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setPendingDeleteDriverId(null)}
                className="px-3 py-1.5 border border-black rounded-lg text-xs font-bold text-black hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                onClick={confirmDeleteDriver}
                className="px-3 py-1.5 bg-red-600 text-white rounded-lg text-xs font-bold hover:bg-red-700"
              >
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
