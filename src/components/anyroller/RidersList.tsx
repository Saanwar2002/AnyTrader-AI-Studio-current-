import React, { useState, useEffect, useCallback } from "react";
import { auth } from "../../firebase";
import {
  Search,
  UserCircle,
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

function formatDateSafe(val: any): string {
  if (!val) return "";
  try {
    if (typeof val?.toDate === "function") return val.toDate().toLocaleDateString();
    if (typeof val?._seconds === "number") return new Date(val._seconds * 1000).toLocaleDateString();
    if (typeof val?.seconds === "number") return new Date(val.seconds * 1000).toLocaleDateString();
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
  } catch {
    return "";
  }
}

export default function RidersList() {
  const { canMutate, canSuperAdmin, isReadOnly } = useAdminCapabilities();
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [pendingDeleteRiderId, setPendingDeleteRiderId] = useState<string | null>(null);

  // Inline suspension confirmation modal state
  const [suspensionModal, setSuspensionModal] = useState<{
    userId: string;
    name: string;
    currentlySuspended: boolean;
  } | null>(null);
  const [suspensionReason, setSuspensionReason] = useState("");
  const [isUpdatingSuspension, setIsUpdatingSuspension] = useState(false);

  // Blocked drivers visibility & admin unblock modal state
  const [blocklistModalUser, setBlocklistModalUser] = useState<any | null>(null);
  const [unblockingUid, setUnblockingUid] = useState<string | null>(null);

  const loadRiders = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    else setRefreshing(true);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin session required.");

      const res = await fetch("/api/admin/anyroller/users?role=rider&limit=300", {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to load rider roster.");
      }
      setUsers(Array.isArray(data.users) ? data.users : []);
    } catch (err: any) {
      console.error("[RidersList] load error:", err);
      toast.error(err?.message || "Failed to load AnyRoller riders.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadRiders(true);
  }, [loadRiders]);

  const confirmSuspensionAction = async () => {
    if (!suspensionModal) return;
    setIsUpdatingSuspension(true);
    const suspend = !suspensionModal.currentlySuspended;
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin session required.");

      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(suspensionModal.userId)}/suspension`,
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
        throw new Error(data.error || "Failed to update rider suspension.");
      }

      if (suspend) {
        const cancelledCount = Array.isArray(data.cancelledRideIds) ? data.cancelledRideIds.length : 0;
        const inProgCount = Array.isArray(data.inProgressRideIds) ? data.inProgressRideIds.length : 0;
        const summaryParts: string[] = [];
        if (cancelledCount > 0) summaryParts.push(`${cancelledCount} pre-pickup ride(s) cancelled`);
        if (inProgCount > 0) summaryParts.push(`${inProgCount} active trip(s) allowed to finish before full lock`);
        toast.success(`${suspensionModal.name || "Rider"} suspended.`, {
          description: summaryParts.length > 0 ? summaryParts.join(" • ") : "Account locked immediately.",
        });
      } else {
        toast.success(`${suspensionModal.name || "Rider"} reactivated.`);
      }

      setSuspensionModal(null);
      setSuspensionReason("");
      await loadRiders(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update suspension status.");
    } finally {
      setIsUpdatingSuspension(false);
    }
  };

  const handleAdminUnblockDriver = async (ownerUid: string, driverUid: string) => {
    setUnblockingUid(driverUid);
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
          ownerUid,
          targetUid: driverUid,
          direction: "passenger_blocks_driver",
          action: "unblock",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to remove block.");
      }

      const nextList: string[] = Array.isArray(data.blocklist) ? data.blocklist : [];
      setUsers((prev) =>
        prev.map((u) => (u.id === ownerUid ? { ...u, blockedDrivers: nextList } : u))
      );
      setBlocklistModalUser((prev: any) =>
        prev && prev.id === ownerUid ? { ...prev, blockedDrivers: nextList } : prev
      );
      toast.success("Driver unblocked for this passenger.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to unblock driver.");
    } finally {
      setUnblockingUid(null);
    }
  };

  const confirmDeleteRider = async () => {
    if (!canSuperAdmin) {
      toast.error("Super Admin privileges are required to delete accounts.");
      setPendingDeleteRiderId(null);
      return;
    }
    if (!pendingDeleteRiderId) return;
    const targetId = pendingDeleteRiderId;
    setPendingDeleteRiderId(null);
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
          body: JSON.stringify({ reason: "AnyRoller Admin rider deletion" }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete rider account.");
      }

      setUsers((prev) => prev.filter((u) => u.id !== targetId));
      toast.success("Rider account permanently deleted and audited.");
    } catch (err: any) {
      console.error("Failed to delete rider", err);
      toast.error(err?.message || "Failed to delete rider account.");
    }
  };

  const filteredRiders = users.filter((rider) => {
    const searchLower = searchTerm.toLowerCase();
    return (
      rider.name?.toLowerCase().includes(searchLower) ||
      rider.email?.toLowerCase().includes(searchLower) ||
      rider.memberId?.toLowerCase().includes(searchLower) ||
      rider.phone?.toLowerCase().includes(searchLower) ||
      rider.id?.toLowerCase().includes(searchLower)
    );
  });

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6 pb-32">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl lg:text-3xl font-black text-black tracking-tight flex items-center gap-3">
            <UserCircle className="w-8 h-8 text-black" />
            Rider Management
          </h1>
          <p className="text-slate-600 text-sm mt-1">
            Role-filtered AnyRoller passenger roster ({users.length} accounts loaded).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search riders, emails, IDs..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10 pr-4 py-2 bg-white border border-black rounded-xl text-sm text-black focus:outline-none w-full sm:w-64 shadow-sm"
            />
          </div>
          <button
            onClick={() => loadRiders(false)}
            disabled={refreshing}
            className="p-2.5 bg-white border border-black rounded-xl text-black hover:bg-slate-100 transition-colors"
            title="Refresh rider roster"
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
                  <th className="px-6 py-4 text-[10px] font-black uppercase text-black tracking-widest">Rider</th>
                  <th className="px-6 py-4 text-[10px] font-black uppercase text-black tracking-widest">Activity & Blocks</th>
                  <th className="px-6 py-4 text-[10px] font-black uppercase text-black tracking-widest">Ratings</th>
                  <th className="px-6 py-4 text-[10px] font-black uppercase text-black tracking-widest text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredRiders.map((rider) => {
                  const blockedDrivers: string[] = Array.isArray(rider.blockedDrivers) ? rider.blockedDrivers : [];
                  const isSuspended = Boolean(rider.isDisabled || rider.isSuspended);
                  const lastActiveStr = formatDateSafe(rider.lastActive);

                  return (
                    <motion.tr
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      key={rider.id}
                      className={`hover:bg-slate-50/80 transition-colors ${isSuspended ? "bg-red-50/40" : ""}`}
                    >
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          {rider.avatarUrl ? (
                            <img
                              src={rider.avatarUrl}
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
                              <p className="text-sm font-bold text-black">{rider.name || "Anonymous User"}</p>
                              {rider.emailVerified && <CheckCircle className="w-3.5 h-3.5 text-blue-600" />}
                              {isSuspended && (
                                <span className="px-1.5 py-0.5 text-[10px] font-black uppercase bg-red-100 text-red-800 border border-red-400 rounded">
                                  {rider.pendingLockAfterActiveRide ? "Grace Lock" : "Suspended"}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-600 mt-0.5">{rider.email}</p>
                            <p className="text-[10px] uppercase font-bold text-slate-500 tracking-wider mt-0.5">
                              {rider.memberId || `R-${rider.id.slice(0, 6).toUpperCase()}`}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="px-6 py-4">
                        <p className="text-xs font-bold text-black">{rider.totalRides || 0} Total Rides</p>
                        {rider.cancellationCount > 0 && (
                          <p className="text-[10px] text-amber-700 font-bold mt-0.5">
                            {rider.cancellationCount} cancellations
                          </p>
                        )}
                        {lastActiveStr && (
                          <p className="text-[10px] text-slate-500 mt-0.5 flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            Last active: {lastActiveStr}
                          </p>
                        )}
                        {blockedDrivers.length > 0 && (
                          <button
                            onClick={() => setBlocklistModalUser(rider)}
                            className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-black uppercase bg-amber-50 text-black border border-black rounded hover:bg-amber-100 transition-colors"
                          >
                            <Ban className="w-3 h-3 text-red-600" />
                            Blocked Drivers ({blockedDrivers.length})
                          </button>
                        )}
                      </td>

                      <td className="px-6 py-4">
                        <div className="flex items-center gap-1 text-xs font-bold text-black">
                          <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
                          {typeof rider.passengerRating === "number"
                            ? rider.passengerRating.toFixed(1)
                            : typeof rider.rating === "number"
                              ? rider.rating.toFixed(1)
                              : "N/A"}
                        </div>
                        <p className="text-[10px] text-slate-500">{rider.totalReviews || 0} reviews</p>
                      </td>

                      <td className="px-6 py-4 text-right">
                        <div className="flex justify-end gap-2">
                          <button
                            disabled={!canMutate}
                            onClick={() => {
                              setSuspensionReason("");
                              setSuspensionModal({
                                userId: rider.id,
                                name: rider.name || rider.email || "Rider",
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
                            onClick={() => setPendingDeleteRiderId(rider.id)}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold transition-all border border-black bg-slate-50 text-black hover:bg-red-50 hover:text-red-700 disabled:opacity-40 disabled:cursor-not-allowed"
                            title={canSuperAdmin ? "Delete Rider (Super Admin)" : "Super Admin required to delete accounts"}
                          >
                            <Trash className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </motion.tr>
                  );
                })}

                {filteredRiders.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-12 text-center text-slate-500">
                      <Shield className="w-8 h-8 mx-auto mb-3 opacity-50" />
                      <p className="text-sm font-medium text-black">No riders found matching criteria.</p>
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
              {suspensionModal.currentlySuspended ? "Reactivate Rider Account" : "Suspend Rider Account"}
            </h3>
            <p className="text-xs text-black leading-relaxed">
              {suspensionModal.currentlySuspended
                ? `Restore booking access for ${suspensionModal.name}?`
                : `Suspend ${suspensionModal.name}? Any pre-pickup ride will be cancelled immediately and the assigned driver freed. Any in-progress trip will finish safely before the account locks.`}
            </p>
            <div>
              <label className="block text-[10px] font-black uppercase text-black mb-1">
                Reason / Audit Note (optional)
              </label>
              <input
                type="text"
                value={suspensionReason}
                onChange={(e) => setSuspensionReason(e.target.value)}
                placeholder={suspensionModal.currentlySuspended ? "e.g., Appeal approved" : "e.g., Safety policy violation"}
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

      {/* Blocked Drivers Admin Visibility & Unblock Modal */}
      {blocklistModalUser && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-black rounded-xl p-5 max-w-md w-full space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-black pb-2">
              <div>
                <h3 className="text-sm font-black text-black uppercase tracking-wider">Blocked Drivers</h3>
                <p className="text-xs text-slate-600">{blocklistModalUser.name || blocklistModalUser.email}</p>
              </div>
              <button
                onClick={() => setBlocklistModalUser(null)}
                className="p-1 rounded-lg border border-black text-black hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {(blocklistModalUser.blockedDrivers || []).length === 0 ? (
              <p className="text-xs text-slate-600 py-4 text-center">No blocked drivers remaining.</p>
            ) : (
              <div className="max-h-64 overflow-y-auto space-y-2">
                {(blocklistModalUser.blockedDrivers as string[]).map((driverUid) => (
                  <div
                    key={driverUid}
                    className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 border border-black rounded-lg"
                  >
                    <span className="text-xs font-mono font-bold text-black truncate">{driverUid}</span>
                    <button
                      onClick={() => handleAdminUnblockDriver(blocklistModalUser.id, driverUid)}
                      disabled={!canMutate || unblockingUid === driverUid}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold bg-white border border-black rounded-md text-black hover:bg-emerald-50 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Unlock className="w-3 h-3" />
                      {unblockingUid === driverUid ? "Removing..." : "Unblock"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Delete Rider Modal */}
      {pendingDeleteRiderId && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center z-50 p-4">
          <div className="bg-white border border-black rounded-xl p-5 max-w-sm w-full space-y-4 shadow-xl">
            <h3 className="text-sm font-black text-black uppercase tracking-wider">Delete Rider Account</h3>
            <p className="text-xs text-black leading-relaxed">
              Are you sure you want to permanently delete this rider account? This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setPendingDeleteRiderId(null)}
                className="px-3 py-1.5 border border-black rounded-lg text-xs font-bold text-black hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                onClick={confirmDeleteRider}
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
