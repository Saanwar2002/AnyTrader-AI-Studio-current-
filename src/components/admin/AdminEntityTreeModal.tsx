import React, { useEffect, useState } from "react";
import {
  X,
  Search,
  GitBranch,
  User,
  Briefcase,
  Car,
  ArrowLeft,
  ChevronRight,
  Loader2,
  ShieldCheck,
  AlertTriangle,
  FileText,
  CreditCard,
  Clock,
  Home,
  MessageSquare,
  Award,
  CheckCircle2,
  ExternalLink,
} from "lucide-react";
import { useAuth } from "../AuthProvider";

export type AdminTreeTarget = {
  entityType: "profile" | "job" | "ride";
  entityId: string;
  label?: string;
};

interface AdminEntityTreeModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTarget?: AdminTreeTarget | null;
  onNavigate?: (path: string) => void;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatGbp(val: any): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return "—";
  return `£${n.toFixed(2)}`;
}

export const AdminEntityTreeModal: React.FC<AdminEntityTreeModalProps> = ({
  isOpen,
  onClose,
  initialTarget = null,
  onNavigate,
}) => {
  const { user } = useAuth();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [lookupResults, setLookupResults] = useState<{
    query: string;
    profiles: any[];
    jobs: any[];
    rides: any[];
  } | null>(null);

  const [history, setHistory] = useState<AdminTreeTarget[]>([]);
  const [activeTarget, setActiveTarget] = useState<AdminTreeTarget | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeData, setTreeData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTree = async (target: AdminTreeTarget, pushHistory = true) => {
    if (!user) return;
    setError(null);
    setTreeLoading(true);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(
        `/api/admin/entity-tree/${encodeURIComponent(target.entityType)}/${encodeURIComponent(target.entityId)}`,
        {
          headers: { Authorization: `Bearer ${idToken}` },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Failed to load entity tree (${res.status})`);
      }
      if (pushHistory && activeTarget) {
        setHistory((prev) => [...prev.slice(-10), activeTarget]);
      }
      setActiveTarget(target);
      setTreeData(data);
    } catch (err: any) {
      setError(err?.message || "Could not load entity tree.");
    } finally {
      setTreeLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    if (initialTarget) {
      setHistory([]);
      setLookupResults(null);
      setQuery(initialTarget.label || initialTarget.entityId);
      void loadTree(initialTarget, false);
    } else {
      setActiveTarget(null);
      setTreeData(null);
      setError(null);
    }
  }, [isOpen, initialTarget?.entityType, initialTarget?.entityId]);

  const handleLookup = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed || !user) return;
    setError(null);
    setSearching(true);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/admin/entity-lookup?q=${encodeURIComponent(trimmed)}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Lookup failed (${res.status})`);
      }
      setLookupResults(data);

      const totalMatches =
        (data.profiles?.length || 0) + (data.jobs?.length || 0) + (data.rides?.length || 0);
      if (totalMatches === 1) {
        if (data.profiles?.length === 1) {
          void loadTree({ entityType: "profile", entityId: data.profiles[0].uid, label: data.profiles[0].memberId || data.profiles[0].uid }, false);
        } else if (data.jobs?.length === 1) {
          void loadTree({ entityType: "job", entityId: data.jobs[0].id, label: data.jobs[0].jobNo || data.jobs[0].id }, false);
        } else if (data.rides?.length === 1) {
          void loadTree({ entityType: "ride", entityId: data.rides[0].id, label: data.rides[0].rideNo || data.rides[0].id }, false);
        }
      }
    } catch (err: any) {
      setError(err?.message || "Lookup request failed.");
    } finally {
      setSearching(false);
    }
  };

  const handleBack = () => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    void loadTree(prev, false);
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[200] bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] bg-white border border-black rounded-2xl shadow-2xl flex flex-col overflow-hidden text-black"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-black bg-slate-50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white border border-black flex items-center justify-center shrink-0">
              <GitBranch className="w-5 h-5 text-black" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black text-black">
                Unified ID & Relationship Tree Explorer
              </h2>
              <p className="text-xs text-black/70 font-medium">
                Search Profile IDs (T-, B-, H-, D-, A-, T-001), AnyTrader Jobs (AT-), AnyRoller Rides (AR-), Email, or UID
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-white border border-black text-black hover:bg-slate-100 transition-colors"
            aria-label="Close Entity Tree Explorer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search Bar */}
        <form onSubmit={handleLookup} className="p-4 border-b border-black bg-white flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-black/60 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. T-10001, H-10042, AT-100001, AR-100002, email@domain.com, or UID..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-black text-sm font-bold text-black placeholder:text-black/40 focus:outline-none focus:bg-white"
            />
          </div>
          <div className="flex items-center gap-2">
            {history.length > 0 && (
              <button
                type="button"
                onClick={handleBack}
                className="px-3 py-2.5 rounded-xl bg-slate-50 border border-black text-xs font-black text-black hover:bg-slate-100 inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back ({history.length})
              </button>
            )}
            <button
              type="submit"
              disabled={searching || !query.trim()}
              className="px-5 py-2.5 rounded-xl bg-black text-white border border-black text-xs font-black hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-2"
            >
              {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
              Resolve ID
            </button>
          </div>
        </form>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-slate-50/50">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-black text-xs font-bold text-black flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Lookup Results Picker */}
          {lookupResults && (
            <div className="p-4 rounded-xl bg-white border border-black space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-black uppercase tracking-wider text-black">
                  Matches for "{lookupResults.query}"
                </p>
                <span className="text-[11px] font-bold text-black/70">
                  {lookupResults.profiles.length} profiles · {lookupResults.jobs.length} jobs · {lookupResults.rides.length} rides
                </span>
              </div>

              {lookupResults.profiles.length === 0 &&
              lookupResults.jobs.length === 0 &&
              lookupResults.rides.length === 0 ? (
                <p className="text-xs font-medium text-black/70">
                  No matching profile, AnyTrader job, or AnyRoller ride found for that identifier.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {lookupResults.profiles.map((p) => (
                    <button
                      key={`res-prof-${p.uid}`}
                      type="button"
                      onClick={() => void loadTree({ entityType: "profile", entityId: p.uid, label: p.memberId || p.uid })}
                      className="p-3 rounded-xl bg-slate-50 border border-black text-left hover:bg-slate-100 transition-colors flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <User className="w-3.5 h-3.5 text-black shrink-0" />
                          <span className="text-xs font-black text-black truncate">{p.memberId || "NO ID"}</span>
                        </div>
                        <p className="text-xs font-bold text-black truncate mt-0.5">{p.name}</p>
                        <p className="text-[11px] text-black/70 truncate">{p.role} · {p.email || p.uid}</p>
                      </div>
                      <ChevronRight className="w-4 h-4 text-black shrink-0" />
                    </button>
                  ))}

                  {lookupResults.jobs.map((j) => (
                    <button
                      key={`res-job-${j.id}`}
                      type="button"
                      onClick={() => void loadTree({ entityType: "job", entityId: j.id, label: j.jobNo || j.id })}
                      className="p-3 rounded-xl bg-slate-50 border border-black text-left hover:bg-slate-100 transition-colors flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Briefcase className="w-3.5 h-3.5 text-black shrink-0" />
                          <span className="text-xs font-black text-black truncate">{j.jobNo || j.id}</span>
                        </div>
                        <p className="text-xs font-bold text-black truncate mt-0.5">{j.title}</p>
                        <p className="text-[11px] text-black/70 truncate">{j.status} · {j.category || "Trade"}</p>
                      </div>
                      <ChevronRight className="w-4 h-4 text-black shrink-0" />
                    </button>
                  ))}

                  {lookupResults.rides.map((r) => (
                    <button
                      key={`res-ride-${r.id}`}
                      type="button"
                      onClick={() => void loadTree({ entityType: "ride", entityId: r.id, label: r.rideNo || r.id })}
                      className="p-3 rounded-xl bg-slate-50 border border-black text-left hover:bg-slate-100 transition-colors flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Car className="w-3.5 h-3.5 text-black shrink-0" />
                          <span className="text-xs font-black text-black truncate">{r.rideNo || r.id}</span>
                        </div>
                        <p className="text-xs font-bold text-black truncate mt-0.5">
                          {r.pickup || "Pickup"} → {r.dropoff || "Dropoff"}
                        </p>
                        <p className="text-[11px] text-black/70 truncate">{r.status} · {formatGbp(r.finalFare)}</p>
                      </div>
                      <ChevronRight className="w-4 h-4 text-black shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {treeLoading && (
            <div className="p-10 rounded-xl bg-white border border-black flex flex-col items-center justify-center gap-2">
              <Loader2 className="w-6 h-6 animate-spin text-black" />
              <p className="text-xs font-bold text-black">Loading complete interlinked tree...</p>
            </div>
          )}

          {/* PROFILE TREE */}
          {!treeLoading && treeData?.entityType === "profile" && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-white border border-black space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-1 rounded-lg bg-slate-100 border border-black text-xs font-black text-black">
                        {treeData.root.memberId || "UNASSIGNED"}
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-slate-50 border border-black text-[11px] font-bold uppercase text-black">
                        {treeData.root.role}
                      </span>
                      {treeData.root.isFoundingMember && (
                        <span className="px-2 py-1 rounded-lg bg-amber-50 border border-black text-[11px] font-black text-black inline-flex items-center gap-1">
                          <Award className="w-3 h-3" /> Founding Trader
                        </span>
                      )}
                      {treeData.root.isVerified && (
                        <span className="px-2 py-1 rounded-lg bg-emerald-50 border border-black text-[11px] font-black text-black inline-flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3" /> Verified
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg font-black text-black mt-2">{treeData.root.name}</h3>
                    <p className="text-xs text-black/80 font-medium">
                      UID: <span className="font-mono font-bold">{treeData.root.uid}</span>
                      {treeData.root.email ? ` · ${treeData.root.email}` : ""}
                      {treeData.root.phone ? ` · ${treeData.root.phone}` : ""}
                    </p>
                    {(treeData.root.originalMemberId || (treeData.root.previousMemberIds?.length ?? 0) > 0) && (
                      <p className="text-[11px] text-black mt-1 font-medium">
                        ID Lineage: Original <span className="font-mono font-bold">{treeData.root.originalMemberId || "—"}</span>
                        {treeData.root.memberSequence ? (
                          <> · Unified # <span className="font-mono font-bold">{treeData.root.memberSequence}</span></>
                        ) : null}
                        {treeData.root.previousMemberIds?.length > 0 && (
                          <> · Prior IDs: <span className="font-mono font-bold">{treeData.root.previousMemberIds.join(", ")}</span></>
                        )}
                      </p>
                    )}
                    {treeData.root.roleMemberIds && Object.keys(treeData.root.roleMemberIds).length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 mt-2">
                        <span className="text-[10px] font-black uppercase text-black">Active Role IDs:</span>
                        {Object.entries(treeData.root.roleMemberIds).map(([roleKey, roleId]) => (
                          <span
                            key={roleKey}
                            className="px-2 py-0.5 rounded-lg bg-slate-50 border border-black text-[11px] font-mono font-bold text-black"
                          >
                            {roleKey}: {String(roleId)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="px-3 py-1.5 rounded-xl bg-slate-50 border border-black text-[11px] font-bold text-black">
                      Public Projection:{" "}
                      {treeData.publicProfile?.exists
                        ? treeData.publicProfile.inSyncWithUser
                          ? `Synced (${treeData.publicProfile.memberId || "OK"})`
                          : `Drift (${treeData.publicProfile.memberId || "missing"})`
                        : "Not Published"}
                    </div>
                    {onNavigate && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onNavigate(`/profile/${treeData.root.uid}`);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-white border border-black text-[11px] font-black text-black hover:bg-slate-100 inline-flex items-center gap-1"
                      >
                        Open Profile <ExternalLink className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-black/15">
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-black">
                    <p className="text-[10px] font-black uppercase text-black/70">AT Jobs (Homeowner)</p>
                    <p className="text-lg font-black text-black">{treeData.summary?.anyTraderJobsAsHomeowner ?? 0}</p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-black">
                    <p className="text-[10px] font-black uppercase text-black/70">AT Jobs (Trader)</p>
                    <p className="text-lg font-black text-black">{treeData.summary?.anyTraderJobsAsTrader ?? 0}</p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-black">
                    <p className="text-[10px] font-black uppercase text-black/70">AR Rides (Passenger)</p>
                    <p className="text-lg font-black text-black">{treeData.summary?.anyRollerRidesAsPassenger ?? 0}</p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-black">
                    <p className="text-[10px] font-black uppercase text-black/70">AR Rides (Driver)</p>
                    <p className="text-lg font-black text-black">{treeData.summary?.anyRollerRidesAsDriver ?? 0}</p>
                  </div>
                </div>
              </div>

              {/* Linked AnyTrader Jobs */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-4 rounded-xl bg-white border border-black space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-black flex items-center gap-1.5">
                    <Briefcase className="w-3.5 h-3.5" /> AnyTrader Jobs (Posted & Awarded)
                  </h4>
                  {[
                    ...(treeData.branches?.anyTraderJobsAsHomeowner || []).map((j: any) => ({ ...j, _rel: "Homeowner" })),
                    ...(treeData.branches?.anyTraderJobsAsTrader || []).map((j: any) => ({ ...j, _rel: "Trader" })),
                  ].length === 0 ? (
                    <p className="text-xs text-black/60">No linked AnyTrader jobs.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-60 overflow-y-auto">
                      {[
                        ...(treeData.branches?.anyTraderJobsAsHomeowner || []).map((j: any) => ({ ...j, _rel: "Homeowner" })),
                        ...(treeData.branches?.anyTraderJobsAsTrader || []).map((j: any) => ({ ...j, _rel: "Trader" })),
                      ].map((j: any) => (
                        <button
                          key={`prof-job-${j._rel}-${j.id}`}
                          type="button"
                          onClick={() => void loadTree({ entityType: "job", entityId: j.id, label: j.jobNo || j.id })}
                          className="w-full p-2.5 rounded-xl bg-slate-50 border border-black text-left hover:bg-slate-100 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] font-mono font-black text-black">{j.jobNo || j.id}</span>
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white border border-black text-black">
                                {j._rel}
                              </span>
                            </div>
                            <p className="text-xs font-bold text-black truncate mt-0.5">{j.title}</p>
                            <p className="text-[11px] text-black/70">
                              {j.status} · {j.homeownerMemberId || "—"} → {j.acceptedTraderMemberId || "Unassigned"}
                            </p>
                          </div>
                          <ChevronRight className="w-4 h-4 text-black shrink-0" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Linked AnyRoller Rides */}
                <div className="p-4 rounded-xl bg-white border border-black space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-black flex items-center gap-1.5">
                    <Car className="w-3.5 h-3.5" /> AnyRoller Rides (Passenger & Driver)
                  </h4>
                  {[
                    ...(treeData.branches?.anyRollerRidesAsPassenger || []).map((r: any) => ({ ...r, _rel: "Passenger" })),
                    ...(treeData.branches?.anyRollerRidesAsDriver || []).map((r: any) => ({ ...r, _rel: "Driver" })),
                  ].length === 0 ? (
                    <p className="text-xs text-black/60">No linked AnyRoller rides.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-60 overflow-y-auto">
                      {[
                        ...(treeData.branches?.anyRollerRidesAsPassenger || []).map((r: any) => ({ ...r, _rel: "Passenger" })),
                        ...(treeData.branches?.anyRollerRidesAsDriver || []).map((r: any) => ({ ...r, _rel: "Driver" })),
                      ].map((r: any) => (
                        <button
                          key={`prof-ride-${r._rel}-${r.id}`}
                          type="button"
                          onClick={() => void loadTree({ entityType: "ride", entityId: r.id, label: r.rideNo || r.id })}
                          className="w-full p-2.5 rounded-xl bg-slate-50 border border-black text-left hover:bg-slate-100 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] font-mono font-black text-black">{r.rideNo || r.id}</span>
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white border border-black text-black">
                                {r._rel}
                              </span>
                            </div>
                            <p className="text-xs font-bold text-black truncate mt-0.5">
                              {r.pickup || "Pickup"} → {r.dropoff || "Dropoff"}
                            </p>
                            <p className="text-[11px] text-black/70">
                              {r.status} · {formatGbp(r.finalFare)} · {r.passengerMemberId || "—"} → {r.driverMemberId || "Unassigned"}
                            </p>
                          </div>
                          <ChevronRight className="w-4 h-4 text-black shrink-0" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Quotes, Properties, Invoices, Audit Logs */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-4 rounded-xl bg-white border border-black space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-black flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5" /> Submitted Quotes ({treeData.branches?.submittedQuotes?.length || 0}) & Invoices ({treeData.branches?.invoices?.length || 0})
                  </h4>
                  {(treeData.branches?.submittedQuotes?.length || 0) === 0 &&
                  (treeData.branches?.invoices?.length || 0) === 0 ? (
                    <p className="text-xs text-black/60">No quotes or invoices found.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {(treeData.branches?.submittedQuotes || []).map((q: any) => (
                        <button
                          key={`q-${q.id}`}
                          type="button"
                          onClick={() => q.jobId && void loadTree({ entityType: "job", entityId: q.jobId, label: q.jobNo || q.jobId })}
                          className="w-full p-2 rounded-xl bg-slate-50 border border-black text-left hover:bg-slate-100 flex items-center justify-between text-xs"
                        >
                          <span className="font-bold text-black truncate">
                            Quote on {q.jobNo || q.jobId} · {formatGbp(q.amount)}
                          </span>
                          <span className="text-[10px] font-black uppercase text-black">{q.status}</span>
                        </button>
                      ))}
                      {(treeData.branches?.invoices || []).map((inv: any) => (
                        <div key={`inv-${inv.id}`} className="p-2 rounded-xl bg-slate-50 border border-black flex items-center justify-between text-xs">
                          <span className="font-bold text-black truncate">{inv.invoiceNumber} · {formatGbp(inv.totalGbp)}</span>
                          <span className="text-[10px] font-black uppercase text-black">{inv.status}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-xl bg-white border border-black space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-black flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" /> Admin Audit Trail ({treeData.branches?.auditLogs?.length || 0})
                  </h4>
                  {(treeData.branches?.auditLogs?.length || 0) === 0 ? (
                    <p className="text-xs text-black/60">No admin audit logs recorded for this profile.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {(treeData.branches?.auditLogs || []).map((a: any) => (
                        <div key={`audit-${a.id}`} className="p-2 rounded-xl bg-slate-50 border border-black text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-black text-black uppercase">{a.action}</span>
                            <span className="text-black/60">{formatDateTime(a.timestamp)}</span>
                          </div>
                          <p className="text-black/80 mt-0.5 break-words">{a.details}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ANYTRADER JOB TREE */}
          {!treeLoading && treeData?.entityType === "job" && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-white border border-black space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-1 rounded-lg bg-slate-100 border border-black text-xs font-mono font-black text-black">
                        {treeData.root.jobNo || treeData.root.id}
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-slate-50 border border-black text-[11px] font-black uppercase text-black">
                        AnyTrader · {treeData.root.status}
                      </span>
                      {treeData.root.isDirectJob && (
                        <span className="px-2 py-1 rounded-lg bg-amber-50 border border-black text-[11px] font-black text-black">
                          Direct 1-to-1
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg font-black text-black mt-2">{treeData.root.title}</h3>
                    <p className="text-xs text-black/80 font-medium">
                      Doc ID: <span className="font-mono font-bold">{treeData.root.id}</span> · {treeData.root.category || "General"} · {treeData.root.postcodeArea || treeData.root.city || "UK"}
                    </p>
                  </div>
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onNavigate(`/job/${treeData.root.id}`);
                      }}
                      className="px-3 py-1.5 rounded-xl bg-white border border-black text-[11px] font-black text-black hover:bg-slate-100 inline-flex items-center gap-1"
                    >
                      Open Job <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* Linked Profiles */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-black/15">
                  {[
                    { label: "Homeowner", profile: treeData.profiles?.homeowner, fallbackId: treeData.root.homeownerId, fallbackMemberId: treeData.root.homeownerMemberId },
                    { label: "Accepted Trader", profile: treeData.profiles?.acceptedTrader, fallbackId: treeData.root.acceptedTraderId, fallbackMemberId: treeData.root.acceptedTraderMemberId },
                    { label: "Target Trader", profile: treeData.profiles?.targetTrader, fallbackId: treeData.root.targetTraderId, fallbackMemberId: treeData.root.targetTraderMemberId },
                  ].map((slot) => (
                    <div key={slot.label} className="p-3 rounded-xl bg-slate-50 border border-black">
                      <p className="text-[10px] font-black uppercase text-black/70">{slot.label}</p>
                      {slot.profile ? (
                        <button
                          type="button"
                          onClick={() => void loadTree({ entityType: "profile", entityId: slot.profile.uid, label: slot.profile.memberId || slot.profile.uid })}
                          className="mt-1 w-full text-left flex items-center justify-between gap-2 hover:underline"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-mono font-black text-black">{slot.profile.memberId || slot.profile.uid}</p>
                            <p className="text-xs font-bold text-black truncate">{slot.profile.name}</p>
                          </div>
                          <ChevronRight className="w-4 h-4 text-black shrink-0" />
                        </button>
                      ) : slot.fallbackId ? (
                        <p className="text-xs font-mono font-bold text-black mt-1">
                          {slot.fallbackMemberId || slot.fallbackId}
                        </p>
                      ) : (
                        <p className="text-xs text-black/50 mt-1">Not assigned</p>
                      )}
                    </div>
                  ))}
                </div>

                {/* Lifecycle Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                  <div className="p-2 rounded-xl bg-slate-50 border border-black">
                    <p className="font-black uppercase text-[10px] text-black/70">Created</p>
                    <p className="font-bold text-black">{formatDateTime(treeData.lifecycle?.createdAt)}</p>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-50 border border-black">
                    <p className="font-black uppercase text-[10px] text-black/70">Accepted</p>
                    <p className="font-bold text-black">{formatDateTime(treeData.lifecycle?.acceptedAt)}</p>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-50 border border-black">
                    <p className="font-black uppercase text-[10px] text-black/70">Started</p>
                    <p className="font-bold text-black">{formatDateTime(treeData.lifecycle?.startedAt)}</p>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-50 border border-black">
                    <p className="font-black uppercase text-[10px] text-black/70">Completed</p>
                    <p className="font-bold text-black">{formatDateTime(treeData.lifecycle?.completedAt)}</p>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-50 border border-black">
                    <p className="font-black uppercase text-[10px] text-black/70">Public Card / PIN</p>
                    <p className="font-bold text-black">
                      {treeData.lifecycle?.publicCardActive ? "Public" : "Private"} · PIN {treeData.lifecycle?.arrivalPinIssued ? (treeData.lifecycle?.arrivalPinVerified ? "Verified" : "Issued") : "None"}
                    </p>
                  </div>
                </div>
              </div>

              {/* Quotes + Milestones + Ledger */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-4 rounded-xl bg-white border border-black space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-black flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5" /> Quotes ({treeData.branches?.quotes?.length || 0})
                  </h4>
                  {(treeData.branches?.quotes?.length || 0) === 0 ? (
                    <p className="text-xs text-black/60">No quotes submitted yet.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-52 overflow-y-auto">
                      {(treeData.branches?.quotes || []).map((q: any) => (
                        <button
                          key={`jq-${q.id}`}
                          type="button"
                          onClick={() => q.tradespersonId && void loadTree({ entityType: "profile", entityId: q.tradespersonId, label: q.traderMemberId || q.tradespersonId })}
                          className="w-full p-2.5 rounded-xl bg-slate-50 border border-black text-left hover:bg-slate-100 flex items-center justify-between text-xs"
                        >
                          <div>
                            <p className="font-mono font-black text-black">{q.traderMemberId || q.tradespersonId || "Trader"}</p>
                            <p className="text-[11px] text-black/70">{formatGbp(q.amount)} · {formatDateTime(q.createdAt)}</p>
                          </div>
                          <span className="text-[10px] font-black uppercase text-black">{q.status}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-xl bg-white border border-black space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-black flex items-center gap-1.5">
                    <CreditCard className="w-3.5 h-3.5" /> Milestones ({treeData.branches?.milestones?.length || 0}) & Escrow Ledger ({treeData.branches?.paymentLedger?.length || 0})
                  </h4>
                  {(treeData.branches?.milestones?.length || 0) === 0 &&
                  (treeData.branches?.paymentLedger?.length || 0) === 0 ? (
                    <p className="text-xs text-black/60">No milestones or ledger entries recorded.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-52 overflow-y-auto">
                      {(treeData.branches?.milestones || []).map((m: any, idx: number) => (
                        <div key={`ms-${m.id || idx}`} className="p-2 rounded-xl bg-slate-50 border border-black flex items-center justify-between text-xs">
                          <span className="font-bold text-black truncate">{m.title} · {formatGbp(m.amount)}</span>
                          <span className="text-[10px] font-black uppercase text-black">{m.status}</span>
                        </div>
                      ))}
                      {(treeData.branches?.paymentLedger || []).map((l: any) => (
                        <div key={`led-${l.id}`} className="p-2 rounded-xl bg-slate-50 border border-black flex items-center justify-between text-[11px]">
                          <span className="font-bold text-black">{l.type} · {formatGbp(l.amount)} (Fee {formatGbp(l.platformFee)})</span>
                          <span className="font-black uppercase text-black">{l.status || "recorded"}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Conversations / Disputes / Reviews */}
              <div className="p-4 rounded-xl bg-white border border-black flex flex-wrap gap-3 text-xs font-bold text-black">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-black">
                  <MessageSquare className="w-3.5 h-3.5" /> Conversations: {treeData.branches?.conversations?.length || 0}
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-black">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Reviews: {treeData.branches?.reviews?.length || 0}
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-black">
                  <AlertTriangle className="w-3.5 h-3.5" /> Disputes: {treeData.branches?.disputes?.length || 0}
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-black">
                  <Home className="w-3.5 h-3.5" /> Invoices: {treeData.branches?.invoices?.length || 0}
                </span>
              </div>
            </div>
          )}

          {/* ANYROLLER RIDE TREE */}
          {!treeLoading && treeData?.entityType === "ride" && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-white border border-black space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-lg bg-slate-100 border border-black text-xs font-mono font-black text-black">
                    {treeData.root.rideNo || treeData.root.jobNo || treeData.root.id}
                  </span>
                  <span className="px-2 py-1 rounded-lg bg-slate-50 border border-black text-[11px] font-black uppercase text-black">
                    AnyRoller · {treeData.root.status}
                  </span>
                  <span className="px-2 py-1 rounded-lg bg-slate-50 border border-black text-[11px] font-bold text-black">
                    {formatGbp(treeData.root.finalFare)} · Payment: {treeData.root.paymentStatus} · Payout: {treeData.root.payoutStatus}
                  </span>
                </div>
                <h3 className="text-base font-black text-black">
                  {treeData.root.pickup || "Pickup"} → {treeData.root.dropoff || "Dropoff"}
                </h3>
                <p className="text-xs text-black/80 font-medium">
                  Ride Doc ID: <span className="font-mono font-bold">{treeData.root.id}</span> · Vehicle: {treeData.root.carCategory}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-black/15">
                  {[
                    { label: "Passenger Profile", profile: treeData.profiles?.passenger, fallbackId: treeData.root.passengerId, fallbackMemberId: treeData.root.passengerMemberId },
                    { label: "Driver Profile", profile: treeData.profiles?.driver, fallbackId: treeData.root.driverId, fallbackMemberId: treeData.root.driverMemberId },
                  ].map((slot) => (
                    <div key={slot.label} className="p-3 rounded-xl bg-slate-50 border border-black">
                      <p className="text-[10px] font-black uppercase text-black/70">{slot.label}</p>
                      {slot.profile ? (
                        <button
                          type="button"
                          onClick={() => void loadTree({ entityType: "profile", entityId: slot.profile.uid, label: slot.profile.memberId || slot.profile.uid })}
                          className="mt-1 w-full text-left flex items-center justify-between gap-2 hover:underline"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-mono font-black text-black">{slot.profile.memberId || slot.profile.uid}</p>
                            <p className="text-xs font-bold text-black truncate">{slot.profile.name}</p>
                          </div>
                          <ChevronRight className="w-4 h-4 text-black shrink-0" />
                        </button>
                      ) : slot.fallbackId ? (
                        <p className="text-xs font-mono font-bold text-black mt-1">
                          {slot.fallbackMemberId || slot.fallbackId}
                        </p>
                      ) : (
                        <p className="text-xs text-black/50 mt-1">Unassigned</p>
                      )}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="p-2 rounded-xl bg-slate-50 border border-black">
                    <p className="font-black uppercase text-[10px] text-black/70">Booked</p>
                    <p className="font-bold text-black">{formatDateTime(treeData.lifecycle?.createdAt)}</p>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-50 border border-black">
                    <p className="font-black uppercase text-[10px] text-black/70">Accepted</p>
                    <p className="font-bold text-black">{formatDateTime(treeData.lifecycle?.acceptedAt)}</p>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-50 border border-black">
                    <p className="font-black uppercase text-[10px] text-black/70">Started</p>
                    <p className="font-bold text-black">{formatDateTime(treeData.lifecycle?.startedAt)}</p>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-50 border border-black">
                    <p className="font-black uppercase text-[10px] text-black/70">Completed</p>
                    <p className="font-bold text-black">{formatDateTime(treeData.lifecycle?.completedAt)}</p>
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-white border border-black space-y-2">
                <h4 className="text-xs font-black uppercase tracking-wider text-black flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5" /> Driver Payouts ({treeData.branches?.payouts?.length || 0}) · Disputes ({treeData.branches?.disputes?.length || 0}) · Ride Messages ({treeData.branches?.messagesCount || 0})
                </h4>
                {(treeData.branches?.payouts?.length || 0) === 0 ? (
                  <p className="text-xs text-black/60">No driver payout records linked yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {(treeData.branches?.payouts || []).map((p: any) => (
                      <div key={`pay-${p.id}`} className="p-2 rounded-xl bg-slate-50 border border-black flex items-center justify-between text-xs">
                        <span className="font-bold text-black">{p.stripeTransferId || p.id} · {formatGbp(p.amount)}</span>
                        <span className="text-[10px] font-black uppercase text-black">{p.status || "pending"}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {!treeLoading && !treeData && !lookupResults && (
            <div className="p-8 rounded-xl bg-white border border-black text-center space-y-2">
              <GitBranch className="w-8 h-8 text-black mx-auto" />
              <p className="text-sm font-black text-black">Enter any Unified ID to trace the full lifecycle tree</p>
              <p className="text-xs text-black/70 max-w-md mx-auto">
                Trace profiles (<span className="font-mono font-bold">T-10001</span>, <span className="font-mono font-bold">H-10002</span>, <span className="font-mono font-bold">B-10003</span>, <span className="font-mono font-bold">D-10004</span>, <span className="font-mono font-bold">T-001</span>), AnyTrader jobs (<span className="font-mono font-bold">AT-100001</span>), and AnyRoller rides (<span className="font-mono font-bold">AR-100002</span>) with one-click cross-entity navigation.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AdminEntityTreeModal;
