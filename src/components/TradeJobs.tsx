import React, { useEffect, useState } from "react";
import { db, collection, query, where, orderBy, onSnapshot, handleFirestoreError, OperationType } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { Briefcase, Clock, MapPin, Loader2, AlertCircle, Zap, Calendar, CheckCircle2, ShieldAlert, PoundSterling } from "lucide-react";
import { Link } from "react-router-dom";
import { cn, formatJobLocation } from "@/src/lib/utils";
import { parseTimestampToMs } from "@/src/lib/unifiedJobMatching";
import {
  formatRelativeTimeSafe,
  getTradeJobHeaderBanner,
  matchesTradeJobFilterTab,
  mergeAndSortAssignedTradeJobs,
  type TradeJobFilterTab,
} from "@/src/lib/quotesAndJobsHelpers";

export default function TradeJobs() {
  const { user } = useAuth();
  const [jobs, setJobs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<TradeJobFilterTab>("active");

  useEffect(() => {
    if (!user) {
      setJobs([]);
      setLoading(false);
      return;
    }

    let acceptedList: any[] = [];
    let assignedList: any[] = [];

    const syncMerged = () => {
      setJobs(mergeAndSortAssignedTradeJobs([acceptedList, assignedList]));
      setLoading(false);
    };

    const orderedAcceptedQuery = query(
      collection(db, "jobs"),
      where("acceptedTradespersonId", "==", user.uid),
      orderBy("createdAt", "desc")
    );
    const fallbackAcceptedQuery = query(
      collection(db, "jobs"),
      where("acceptedTradespersonId", "==", user.uid)
    );
    const assignedTraderQuery = query(
      collection(db, "jobs"),
      where("assignedTraderId", "==", user.uid)
    );

    let unsubAccepted = onSnapshot(
      orderedAcceptedQuery,
      (snapshot) => {
        acceptedList = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
        syncMerged();
      },
      (error) => {
        console.warn("Ordered TradeJobs query failed, falling back to unordered listener:", error);
        unsubAccepted = onSnapshot(
          fallbackAcceptedQuery,
          (fallbackSnap) => {
            acceptedList = fallbackSnap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
            syncMerged();
          },
          (fallbackErr) => {
            console.error("Error fetching assigned jobs:", fallbackErr);
            handleFirestoreError(fallbackErr, OperationType.LIST, "jobs");
            setLoading(false);
          }
        );
      }
    );

    const unsubAssigned = onSnapshot(
      assignedTraderQuery,
      (snapshot) => {
        assignedList = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
        syncMerged();
      },
      (error) => {
        // Non-fatal secondary query for legacy/direct assignedTraderId records
        console.warn("Secondary assignedTraderId listener skipped:", error);
      }
    );

    return () => {
      unsubAccepted();
      unsubAssigned();
    };
  }, [user?.uid]);

  const displayJobs = jobs.filter((job) => matchesTradeJobFilterTab(job, filter));

  const tabs: Array<{ id: TradeJobFilterTab; label: string; count: number }> = [
    { id: "active", label: "Active", count: jobs.filter((j) => matchesTradeJobFilterTab(j, "active")).length },
    { id: "completed", label: "Completed", count: jobs.filter((j) => matchesTradeJobFilterTab(j, "completed")).length },
    { id: "disputed", label: "Disputed / Cancelled", count: jobs.filter((j) => matchesTradeJobFilterTab(j, "disputed")).length },
    { id: "all", label: "All", count: jobs.length },
  ];

  if (loading) {
    return (
      <div className="py-12 flex justify-center">
        <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-24">
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-black text-black">
          My Trade Jobs
        </h1>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-2">
        {tabs.map((tab) => {
          const isActive = filter === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setFilter(tab.id)}
              className={cn(
                "px-5 py-2.5 rounded-2xl text-sm font-bold transition-all shrink-0 border flex items-center gap-2 cursor-pointer",
                isActive
                  ? "bg-slate-900 text-white border-slate-900 shadow-lg shadow-slate-200"
                  : "bg-white text-black border-black hover:bg-slate-50"
              )}
            >
              <span>{tab.label}</span>
              <span
                className={cn(
                  "px-2 py-0.5 rounded-full text-[11px] font-extrabold",
                  isActive
                    ? "bg-white/20 text-white"
                    : tab.id === "disputed" && tab.count > 0
                    ? "bg-red-100 text-red-700"
                    : "bg-slate-100 text-black"
                )}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {displayJobs.length === 0 ? (
        <div className="bg-white p-12 rounded-3xl border border-black text-center space-y-6 shadow-sm">
          <div className="w-20 h-20 bg-slate-50 rounded-full flex items-center justify-center mx-auto text-slate-400">
            <Briefcase className="w-10 h-10" />
          </div>
          <div className="space-y-2">
            <h3 className="text-xl font-bold text-black">
              {filter === "completed"
                ? "No completed jobs"
                : filter === "disputed"
                ? "No disputed or cancelled jobs"
                : filter === "active"
                ? "No active jobs"
                : "No jobs found"}
            </h3>
            <p className="text-slate-600 max-w-xs mx-auto">
              {filter === "completed"
                ? "Your completed work will appear here."
                : filter === "disputed"
                ? "You have no open disputes or cancelled assignments."
                : "Jobs you win or accept will appear here."}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/my-quotes"
              className="inline-block bg-[#1e3a5f] text-white px-6 py-3 rounded-2xl font-bold hover:bg-blue-900 transition-all active:scale-95 shadow-lg shadow-blue-100"
            >
              View My Quotes
            </Link>
            <Link
              to="/job-feed"
              className="inline-block bg-white text-black border border-black px-6 py-3 rounded-2xl font-bold hover:bg-slate-50 transition-all active:scale-95"
            >
              Browse Job Feed
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6">
          {displayJobs.map((job) => {
            const banner = getTradeJobHeaderBanner(job);
            const scheduledMs = parseTimestampToMs(job.scheduledDate || job.jobDate);
            const agreedAmount = Number(
              job.acceptedAmount ??
                job.agreedPrice ??
                job.finalAmount ??
                job.claimedDeal?.targetRate ??
                job.claimedDeal?.discountedPrice ??
                0
            );
            const isDisputedOrEmergency = banner.variant === "disputed" || banner.variant === "emergency";
            const isAmberHighlight = banner.variant === "needs_confirmation" || banner.variant === "instant_match";

            return (
              <Link
                key={job.id}
                to={`/job/${job.id}`}
                className={cn(
                  "block bg-white rounded-[2rem] shadow-sm hover:shadow-md transition-all overflow-hidden relative group",
                  isDisputedOrEmergency
                    ? "border-2 border-red-500 shadow-red-500/10"
                    : isAmberHighlight
                    ? "border-2 border-amber-400"
                    : "border border-black"
                )}
              >
                {banner.variant === "disputed" ? (
                  <div className="bg-gradient-to-r from-red-700 via-rose-700 to-red-800 text-white font-black text-xs tracking-wider uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-red-800">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      <span className="truncate">{banner.title}</span>
                    </div>
                    <span className="bg-white/20 text-white text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase shrink-0">
                      {banner.badge}
                    </span>
                  </div>
                ) : banner.variant === "needs_confirmation" ? (
                  <div className="bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 text-slate-950 font-black text-xs tracking-wider uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-amber-600">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span className="truncate">{banner.title}</span>
                    </div>
                    <span className="bg-slate-950 text-amber-300 text-[10px] font-black px-2.5 py-0.5 rounded-full uppercase shrink-0">
                      {banner.badge}
                    </span>
                  </div>
                ) : banner.variant === "instant_match" ? (
                  <div className="bg-[#E6A020] text-slate-950 font-black text-xs uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-[#D4921E]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Zap className="w-3.5 h-3.5 fill-current shrink-0" />
                      <span className="truncate">{banner.title}</span>
                    </div>
                    <span className="bg-slate-950 text-amber-300 text-[10px] font-black px-2.5 py-0.5 rounded-full uppercase shrink-0">
                      {banner.badge}
                    </span>
                  </div>
                ) : banner.variant === "emergency" ? (
                  <div className="bg-gradient-to-r from-red-600 via-rose-600 to-red-700 text-white font-black text-xs tracking-wider uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-red-700">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span className="truncate">{banner.title}</span>
                    </div>
                    <span className="bg-white/20 text-white text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase shrink-0">
                      {banner.badge}
                    </span>
                  </div>
                ) : banner.variant === "completed" ? (
                  <div className="bg-emerald-700 text-white font-black text-[11px] tracking-wider uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-emerald-800">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span className="truncate">{banner.title}</span>
                    </div>
                    <span className="bg-white/20 text-white text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase shrink-0">
                      {banner.badge}
                    </span>
                  </div>
                ) : banner.variant === "in_progress" ? (
                  <div className="bg-blue-700 text-white font-black text-[11px] tracking-wider uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-blue-800">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Briefcase className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{banner.title}</span>
                    </div>
                    <span className="bg-white/20 text-white text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase shrink-0">
                      {banner.badge}
                    </span>
                  </div>
                ) : banner.variant === "cancelled" ? (
                  <div className="bg-slate-600 text-white font-black text-[11px] tracking-wider uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-slate-700">
                    <span className="truncate">{banner.title}</span>
                    <span className="bg-white/20 text-white text-[10px] font-black px-2.5 py-0.5 rounded-md uppercase shrink-0">
                      {banner.badge}
                    </span>
                  </div>
                ) : (
                  <div className="bg-slate-900 text-white font-black text-[11px] tracking-wider uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-slate-800">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Calendar className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      <span className="truncate">{banner.title}</span>
                    </div>
                    <span className="text-slate-300 text-[10px] uppercase shrink-0">{banner.badge}</span>
                  </div>
                )}

                <div className={cn("p-5 sm:p-6 space-y-3", banner.variant === "disputed" ? "bg-red-50/15" : "")}>
                  <div className="space-y-2">
                    {/* Category & Subcategory */}
                    <div className="flex items-center gap-2 min-w-0 w-full overflow-hidden">
                      <div className={cn(
                        "w-5 h-5 rounded-lg flex items-center justify-center shrink-0",
                        isDisputedOrEmergency ? "bg-red-100" : "bg-orange-50"
                      )}>
                        <Briefcase className={cn(
                          "w-3 h-3",
                          isDisputedOrEmergency ? "text-red-500" : "text-orange-500"
                        )} />
                      </div>
                      <p className={cn(
                        "text-[10px] font-black uppercase tracking-widest truncate whitespace-nowrap min-w-0 flex-1",
                        isDisputedOrEmergency ? "text-red-600" : "text-orange-600"
                      )}>
                        {job.category || "Trade Service"} {job.subcategory ? `• ${job.subcategory}` : ""}
                      </p>
                    </div>

                    {/* Badges Row */}
                    <div className="flex flex-wrap items-center gap-2">
                      {job.jobNo && (
                        <span className="bg-slate-900 text-white px-2.5 py-0.5 rounded-full text-[10px] font-black shadow-sm uppercase tracking-widest">
                          #{job.jobNo}
                        </span>
                      )}
                      <span className={cn(
                        "px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider",
                        job.status === "in_progress" ? "bg-blue-100 text-blue-800" :
                        job.status === "accepted" ? "bg-indigo-100 text-indigo-800" :
                        job.status === "completed" ? "bg-emerald-100 text-emerald-800" :
                        job.status === "disputed" ? "bg-red-100 text-red-800" :
                        "bg-slate-100 text-slate-700"
                      )}>
                        {String(job.status || "assigned").replace(/_/g, " ")}
                      </span>
                      {agreedAmount > 0 && (
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-50 text-emerald-800 border border-emerald-300 flex items-center gap-1">
                          <PoundSterling className="w-3 h-3" />
                          <span>£{agreedAmount.toLocaleString("en-GB")}</span>
                        </span>
                      )}
                      {job.escrowStatus && job.escrowStatus !== "none" && job.escrowStatus !== "unfunded" && (
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-blue-50 text-blue-800 border border-blue-200 uppercase">
                          Escrow: {String(job.escrowStatus).replace(/_/g, " ")}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <h3 className="text-xl sm:text-2xl font-black text-black leading-tight group-hover:text-blue-600 transition-colors">
                      {job.title || "Assigned Trade Job"}
                    </h3>
                    <p className="text-slate-600 font-medium line-clamp-2 text-sm leading-relaxed">
                      {job.description}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-100">
                    <div className="flex items-center gap-1.5 text-slate-700">
                      <MapPin className="w-4 h-4 text-slate-500" />
                      <span className="text-xs font-bold uppercase tracking-wide">
                        {formatJobLocation(job)}
                      </span>
                    </div>
                    {scheduledMs && (
                      <div className="flex items-center gap-1.5 text-blue-700">
                        <Calendar className="w-4 h-4" />
                        <span className="text-xs font-bold">
                          Scheduled: {new Date(scheduledMs).toLocaleDateString("en-GB")}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center gap-1.5 text-slate-500">
                      <Clock className="w-4 h-4" />
                      <span className="text-xs font-bold uppercase tracking-wide">
                        {formatRelativeTimeSafe(job.acceptedAt || job.createdAt || job.postedDate)}
                      </span>
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
