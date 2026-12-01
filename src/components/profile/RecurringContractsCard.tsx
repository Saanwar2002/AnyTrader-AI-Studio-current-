import React, { useEffect } from "react";
import {
  RefreshCw,
  Loader2,
  CheckCircle,
  XCircle,
  Pause,
  Play,
  Trash2,
  Calendar,
  ExternalLink,
  Clock,
} from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/src/lib/utils";
import {
  formatRecurringFrequencyLabel,
  formatRecurringStatusLabel,
  getAllowedRecurringActions,
  getDisplayNextVisitDate,
  getRecurringScheduleRoleForUser,
  sortRecurringSchedules,
  type RecurringAction,
} from "@/src/lib/recurringContractsHelpers";

export interface RecurringContractsCardProps {
  loadingRecurring: boolean;
  recurringSchedules: any[];
  currentUserId?: string;
  updatingScheduleId?: string | null;
  onAction: (scheduleId: string, action: RecurringAction, title: string) => void;
  embedded?: boolean;
}

export const RecurringContractsCard: React.FC<RecurringContractsCardProps> = ({
  loadingRecurring,
  recurringSchedules,
  currentUserId,
  updatingScheduleId,
  onAction,
  embedded = false,
}) => {
  const sortedSchedules = React.useMemo(
    () => sortRecurringSchedules(recurringSchedules || [], currentUserId),
    [recurringSchedules, currentUserId]
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.hash === "#recurring") {
      const el = document.getElementById("recurring");
      if (el) {
        setTimeout(() => {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 150);
      }
    }
  }, [loadingRecurring]);

  const content = (
    <div id="recurring" className={embedded ? "pt-5 border-t border-black scroll-mt-24" : "scroll-mt-24"}>
      <div className="flex items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center border border-black shrink-0">
            <RefreshCw className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-black text-black leading-tight">
              Recurring Service Contracts
            </h3>
            <p className="text-[11px] text-black font-medium">
              Review proposals, pause, resume, or manage scheduled repeat visits
            </p>
          </div>
        </div>
        {sortedSchedules.length > 0 && (
          <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-indigo-50 text-black border border-black shrink-0">
            {sortedSchedules.filter((s) => s.status === "active").length} active
          </span>
        )}
      </div>

      {loadingRecurring ? (
        <div className="flex justify-center py-6">
          <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
        </div>
      ) : sortedSchedules.length > 0 ? (
        <div className="space-y-3">
          {sortedSchedules.map((schedule) => {
            const actions = getAllowedRecurringActions(schedule, currentUserId);
            const isProposer = Boolean(currentUserId && schedule.proposedBy === currentUserId);
            const roleInContract = getRecurringScheduleRoleForUser(schedule, currentUserId);
            const nextVisit = getDisplayNextVisitDate(schedule);
            const isUpdating = updatingScheduleId === schedule.id;
            const linkedJobId = schedule.lastGeneratedJobId || schedule.originalJobId;
            const status = String(schedule.status || "").toLowerCase();

            return (
              <div
                key={schedule.id}
                className="p-3.5 rounded-2xl border border-black bg-slate-50/80 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h4 className="font-black text-black text-xs truncate">
                        {schedule.title || "Recurring Service"}
                      </h4>
                      {roleInContract && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-white border border-black text-black uppercase">
                          {roleInContract === "homeowner" ? "Client" : "Provider"}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-black font-bold mt-0.5">
                      {formatRecurringFrequencyLabel(schedule.frequency)} • £
                      {Number(schedule.amount || 0).toLocaleString("en-GB")}/visit
                    </p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-[10px] text-black font-medium">
                      {nextVisit && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-indigo-600" />
                          {status === "paused" ? "Next visit (paused):" : "Next visit:"}{" "}
                          {nextVisit.toLocaleDateString("en-GB", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </span>
                      )}
                      {status === "pending_approval" && isProposer && (
                        <span className="inline-flex items-center gap-1 text-amber-800 font-bold">
                          <Clock className="w-3 h-3" />
                          Waiting for other party to accept
                        </span>
                      )}
                      {linkedJobId && (
                        <Link
                          to={`/job/${linkedJobId}`}
                          className="inline-flex items-center gap-1 text-indigo-700 font-bold hover:underline"
                        >
                          <ExternalLink className="w-3 h-3" />
                          {schedule.lastGeneratedJobId ? "Latest Job" : "Original Job"}
                        </Link>
                      )}
                    </div>
                  </div>
                  <span
                    className={cn(
                      "text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider border border-black shrink-0",
                      status === "active"
                        ? "bg-green-100 text-black"
                        : status === "pending_approval"
                        ? "bg-amber-100 text-black"
                        : status === "paused"
                        ? "bg-slate-200 text-black"
                        : "bg-red-100 text-black"
                    )}
                  >
                    {formatRecurringStatusLabel(status)}
                  </span>
                </div>

                {actions.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {actions.includes("accept") && (
                      <button
                        type="button"
                        disabled={isUpdating}
                        onClick={() =>
                          onAction(schedule.id, "accept", schedule.title || "Recurring Service")
                        }
                        className="flex-1 bg-green-600 text-white py-1.5 px-3 rounded-xl text-xs font-black hover:bg-green-700 transition-colors flex items-center justify-center gap-1 cursor-pointer border border-black disabled:opacity-50"
                      >
                        {isUpdating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CheckCircle className="w-3.5 h-3.5" />
                        )}
                        Accept
                      </button>
                    )}

                    {actions.includes("decline") && (
                      <button
                        type="button"
                        disabled={isUpdating}
                        onClick={() =>
                          onAction(schedule.id, "decline", schedule.title || "Recurring Service")
                        }
                        className="flex-1 bg-white border border-black text-red-600 py-1.5 px-3 rounded-xl text-xs font-black hover:bg-red-50 transition-colors flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Decline
                      </button>
                    )}

                    {actions.includes("withdraw") && (
                      <button
                        type="button"
                        disabled={isUpdating}
                        onClick={() =>
                          onAction(schedule.id, "withdraw", schedule.title || "Recurring Service")
                        }
                        className="flex-1 bg-white border border-black text-red-600 py-1.5 px-3 rounded-xl text-xs font-black hover:bg-red-50 transition-colors flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        {isUpdating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5" />
                        )}
                        Withdraw Proposal
                      </button>
                    )}

                    {actions.includes("pause") && (
                      <button
                        type="button"
                        disabled={isUpdating}
                        onClick={() =>
                          onAction(schedule.id, "pause", schedule.title || "Recurring Service")
                        }
                        className="flex-1 bg-white border border-black text-black py-1.5 px-3 rounded-xl text-xs font-black hover:bg-slate-100 transition-colors flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        {isUpdating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Pause className="w-3.5 h-3.5" />
                        )}
                        Pause
                      </button>
                    )}

                    {actions.includes("resume") && (
                      <button
                        type="button"
                        disabled={isUpdating}
                        onClick={() =>
                          onAction(schedule.id, "resume", schedule.title || "Recurring Service")
                        }
                        className="flex-1 bg-indigo-600 text-white py-1.5 px-3 rounded-xl text-xs font-black hover:bg-indigo-700 transition-colors flex items-center justify-center gap-1 cursor-pointer border border-black disabled:opacity-50"
                      >
                        {isUpdating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className="w-3.5 h-3.5" />
                        )}
                        Resume
                      </button>
                    )}

                    {actions.includes("cancel") && (
                      <button
                        type="button"
                        disabled={isUpdating}
                        onClick={() =>
                          onAction(schedule.id, "cancel", schedule.title || "Recurring Service")
                        }
                        className="flex-1 bg-white border border-black text-red-600 py-1.5 px-3 rounded-xl text-xs font-black hover:bg-red-50 transition-colors flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-6 bg-slate-50 rounded-2xl border border-dashed border-black">
          <RefreshCw className="w-7 h-7 text-slate-400 mx-auto mb-1.5" />
          <p className="text-xs text-black font-medium">
            No recurring services scheduled yet.
          </p>
        </div>
      )}
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <div className="bg-white p-5 rounded-3xl border border-black shadow-md break-inside-avoid mb-4">
      {content}
    </div>
  );
};
