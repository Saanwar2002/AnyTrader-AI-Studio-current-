import React, { useEffect, useState } from "react";
import { db, collection, collectionGroup, query, where, orderBy, onSnapshot, handleFirestoreError, OperationType, doc, getDoc } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { withdrawQuoteViaCommand, deleteQuoteViaCommand } from "../services/quoteCommandService.ts";
import { motion, AnimatePresence } from "motion/react";
import { PoundSterling, Clock, ChevronRight, AlertCircle, CheckCircle2, XCircle, Trash2, Sparkles, Calendar, FileSpreadsheet, RotateCcw } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/src/lib/utils";
import { formatQuoteScopeLabel } from "@/src/lib/marketplaceContracts";
import { parseTimestampToMs } from "@/src/lib/unifiedJobMatching";
import {
  formatQuoteIsoDate,
  formatQuoteTimestampGb,
  getQuoteStatusDisplay,
  matchesQuoteFilterTab,
  normalizeQuoteRecord,
  sortQuotesByNewest,
} from "@/src/lib/quotesAndJobsHelpers";
import { exportInvoicesToSheets } from "@/src/services/googleSheetsService";
import {
  formatRecurringFrequencyLabel,
  formatRecurringStatusLabel,
  getDisplayNextVisitDate,
  sortRecurringSchedules,
} from "@/src/lib/recurringContractsHelpers";
import { toast } from "sonner";

export default function MyQuotes() {
  const { user, profile } = useAuth();
  const [quotes, setQuotes] = useState<any[]>([]);
  const [recurringSchedules, setRecurringSchedules] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingRecurring, setLoadingRecurring] = useState(false);
  const [jobs, setJobs] = useState<Record<string, any>>({});

  const [filter, setFilter] = useState<string>("all");
  const [withdrawingQuote, setWithdrawingQuote] = useState<any | null>(null);
  const [withdrawReason, setWithdrawReason] = useState("");
  const [isWithdrawing, setIsWithdrawing] = useState(false);
  const [deletingQuote, setDeletingQuote] = useState<any | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isExportingSheets, setIsExportingSheets] = useState(false);
  const [sheetsUrl, setSheetsUrl] = useState<string | null>(null);

  const handleExportQuotesToSheets = async () => {
    if (quotes.length === 0) return;
    setIsExportingSheets(true);
    try {
      const isVatRegistered = Boolean(profile?.vatRegistered || profile?.vatNumber);

      const formatted = quotes.map(q => {
        const subtotal = parseFloat(q.amount) || 0;
        const vat = isVatRegistered ? Math.round(subtotal * 0.2 * 100) / 100 : 0;
        const total = Math.round((subtotal + vat) * 100) / 100;
        return {
          dateCreated: formatQuoteIsoDate(q.createdAt),
          ref: q.id || "QUOTE-REF",
          clientName: jobs[q.jobId]?.clientName || jobs[q.jobId]?.homeownerName || "Client",
          serviceDescription: jobs[q.jobId]?.title || q.jobTitle || formatQuoteScopeLabel(q.quoteScope) || "Trade Service",
          subtotal,
          vat,
          total,
          status: getQuoteStatusDisplay(q.status).label,
        };
      });

      const res = await exportInvoicesToSheets(formatted);
      if (res.success && res.spreadsheetUrl) {
        setSheetsUrl(res.spreadsheetUrl);
        toast.success("Quotes exported to Google Sheets.");
      } else {
        toast.error(res.error || "Failed to export quotes to Google Sheets.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to export quotes to Google Sheets.");
    } finally {
      setIsExportingSheets(false);
    }
  };

  const handleDeleteQuote = async () => {
    if (!deletingQuote || !user) return;
    setIsDeleting(true);

    try {
      await deleteQuoteViaCommand({
        user: user as any,
        jobId: deletingQuote.jobId,
        quoteId: deletingQuote.id,
        reason: "Deleted by tradesperson",
      });
      setQuotes(prev => prev.filter(q => q.id !== deletingQuote.id));
      toast.success("Quote permanently deleted.");
    } catch (error: any) {
      console.error("Error deleting quote:", error);
      toast.error(error?.message || "Failed to delete quote. Please try again.");
    } finally {
      setIsDeleting(false);
      setDeletingQuote(null);
    }
  };

  const handleWithdrawQuote = async () => {
    if (!withdrawingQuote || !withdrawReason.trim() || !user) return;
    setIsWithdrawing(true);

    try {
      await withdrawQuoteViaCommand({
        user: user as any,
        jobId: withdrawingQuote.jobId,
        quoteId: withdrawingQuote.id,
        reason: withdrawReason.trim(),
      });

      setQuotes(prev =>
        prev.map(q =>
          q.id === withdrawingQuote.id
            ? { ...q, status: "withdrawn", withdrawReason: withdrawReason.trim() }
            : q
        )
      );
      toast.success("Quote withdrawn.");
    } catch (error: any) {
      console.error("Error withdrawing quote:", error);
      toast.error(error?.message || "Failed to withdraw quote. Please try again.");
    } finally {
      setWithdrawingQuote(null);
      setWithdrawReason("");
      setIsWithdrawing(false);
    }
  };

  useEffect(() => {
    if (!user) {
      setQuotes([]);
      setRecurringSchedules([]);
      setLoading(false);
      return;
    }

    // Fetch recurring schedules
    setLoadingRecurring(true);
    const recurringQuery = query(
      collection(db, "recurring_schedules"),
      where("tradespersonId", "==", user.uid)
    );

    const unsubscribeRecurring = onSnapshot(recurringQuery, (snapshot) => {
      const schedules = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
      setRecurringSchedules(sortRecurringSchedules(schedules, user.uid));
      setLoadingRecurring(false);
    }, (error) => {
      console.error("Error fetching recurring schedules:", error);
      setLoadingRecurring(false);
    });

    const handleQuotesSnapshot = (snapshot: any) => {
      const normalized = snapshot.docs.map((docSnap: any) =>
        normalizeQuoteRecord(docSnap.id, docSnap.data(), docSnap.ref?.parent?.parent?.id)
      );
      setQuotes(sortQuotesByNewest(normalized));
      setLoading(false);
    };

    // Fetch all quotes submitted by this tradesperson (with resilient unordered fallback)
    const orderedQuotesQuery = query(
      collectionGroup(db, "quotes"),
      where("tradespersonId", "==", user.uid),
      orderBy("createdAt", "desc")
    );
    const fallbackQuotesQuery = query(
      collectionGroup(db, "quotes"),
      where("tradespersonId", "==", user.uid)
    );

    let unsubscribeQuotes = onSnapshot(
      orderedQuotesQuery,
      handleQuotesSnapshot,
      (error) => {
        console.warn("Ordered quotes query failed, falling back to client-sorted listener:", error);
        unsubscribeQuotes = onSnapshot(
          fallbackQuotesQuery,
          handleQuotesSnapshot,
          (fallbackErr) => {
            console.error("Error fetching quotes:", fallbackErr);
            handleFirestoreError(fallbackErr, OperationType.LIST, "quotes");
            setLoading(false);
          }
        );
      }
    );

    return () => {
      unsubscribeQuotes();
      unsubscribeRecurring();
    };
  }, [user?.uid]);

  // Subscribe live to up to 30 recent/active parent job documents so job status updates stay current (AT-CJ-QUOTE-UI-05)
  const jobIdsKey = [...new Set(quotes.map((q) => q.jobId as string).filter(Boolean))].slice(0, 30).sort().join(",");
  useEffect(() => {
    const jobIds = jobIdsKey ? jobIdsKey.split(",") : [];
    if (jobIds.length === 0) return;

    const unsubscribers = jobIds.map((jobId) =>
      onSnapshot(
        doc(db, "jobs", jobId),
        (jobDoc) => {
          if (jobDoc.exists()) {
            setJobs((prev) => ({
              ...prev,
              [jobId]: { id: jobDoc.id, ...jobDoc.data() },
            }));
          }
        },
        async () => {
          // Non-assigned traders cannot read private jobs/{jobId}; fall back cleanly to public_job_cards/{jobId}
          try {
            const cardSnap = await getDoc(doc(db, "public_job_cards", jobId));
            if (cardSnap.exists()) {
              setJobs((prev) => ({
                ...prev,
                [jobId]: { id: cardSnap.id, ...cardSnap.data() },
              }));
            }
          } catch {
            // Card may no longer be public (e.g. awarded to another trader)
          }
        }
      )
    );

    return () => {
      unsubscribers.forEach((unsub) => {
        try { unsub(); } catch {}
      });
    };
  }, [jobIdsKey]);

  const filteredQuotes = quotes.filter((q) => matchesQuoteFilterTab(q, filter));

  if (loading) {
    return (
      <div className="py-12 flex justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  const statusFilters = [
    { id: "all", label: "All" },
    { id: "pending", label: "Pending" },
    { id: "accepted", label: "Accepted" },
    { id: "requote_requested", label: "Requote" },
    { id: "rejected", label: "Rejected" },
    { id: "recurring", label: "Recurring" },
    { id: "withdrawn", label: "Withdrawn" },
  ];

  const getFilterCount = (id: string) => {
    if (id === "all") return quotes.length;
    if (id === "recurring") return recurringSchedules.length;
    return quotes.filter((q) => matchesQuoteFilterTab(q, id)).length;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h1 className="text-2xl font-bold text-slate-900">
            My Trade Quotes
          </h1>
          <button
            onClick={handleExportQuotesToSheets}
            disabled={isExportingSheets || quotes.length === 0}
            className="self-start sm:self-auto px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex items-center gap-2 border border-black shadow-sm transition-all disabled:opacity-50 shrink-0"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-200" />
            <span>{isExportingSheets ? "Exporting..." : "Export Quotes to Google Sheets"}</span>
          </button>
        </div>

        {sheetsUrl && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-2 text-xs font-bold text-emerald-800">
            <span>Quotes exported to Google Sheets ledger!</span>
            <a href={sheetsUrl} target="_blank" rel="noopener noreferrer" className="px-2.5 py-1 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700">
              Open Sheet
            </a>
          </div>
        )}
        
        <div className="flex items-center gap-2 overflow-x-auto pb-2 no-scrollbar mt-2 w-full max-w-full">
          {statusFilters.map((f) => {
            const count = getFilterCount(f.id);
            const isActive = filter === f.id;
            return (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                className={cn(
                  "px-4 py-2.5 rounded-2xl text-xs font-bold whitespace-nowrap shrink-0 transition-all border flex items-center gap-2 cursor-pointer",
                  isActive 
                    ? "bg-slate-900 text-white border-slate-900 shadow-md shadow-slate-200" 
                    : "bg-white text-slate-700 border-black hover:bg-slate-50 hover:border-slate-800"
                )}
              >
                <span>{f.label}</span>
                <span
                  className={cn(
                    "px-2 py-0.5 rounded-full text-[10px] font-extrabold tracking-tight",
                    isActive
                      ? "bg-white/20 text-white"
                      : "bg-slate-100 text-slate-700 border border-slate-200"
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {filter === "recurring" ? (
        loadingRecurring ? (
          <div className="py-12 flex justify-center">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
          </div>
        ) : recurringSchedules.length === 0 ? (
          <div className="bg-white p-12 rounded-2xl border border-black text-center space-y-4">
            <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center mx-auto text-slate-400">
              <Calendar className="w-8 h-8" />
            </div>
            <div className="space-y-1">
              <h3 className="text-lg font-bold text-slate-900">No recurring services</h3>
              <p className="text-slate-500">You don't have any recurring scheduled jobs yet.</p>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {recurringSchedules.map((schedule) => {
              const nextVisit = getDisplayNextVisitDate(schedule);
              const linkedJobId = schedule.lastGeneratedJobId || schedule.originalJobId;
              const status = String(schedule.status || "").toLowerCase();

              return (
                <div key={schedule.id} className="bg-white p-5 rounded-xl border border-black shadow-sm flex flex-col sm:flex-row sm:items-center gap-4 group relative">
                  <div className={cn(
                    "w-14 h-14 rounded-xl flex items-center justify-center shrink-0 border border-black",
                    status === "active" ? "bg-green-50 text-green-700" :
                    status === "pending_approval" ? "bg-amber-50 text-amber-700" :
                    status === "paused" ? "bg-slate-50 text-black" : "bg-red-50 text-red-700"
                  )}>
                    <Calendar className="w-7 h-7" />
                  </div>
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-bold text-black truncate pr-2">
                        {schedule.title || "Recurring Service"}
                      </h3>
                      <span className={cn(
                        "text-[10px] font-bold px-2 py-0.5 rounded-full uppercase shrink-0 border border-black",
                        status === "active" ? "bg-green-100 text-black" :
                        status === "pending_approval" ? "bg-amber-100 text-black" :
                        status === "paused" ? "bg-slate-200 text-black" : "bg-red-100 text-black"
                      )}>
                        {formatRecurringStatusLabel(status)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-black">
                      <span className="flex items-center gap-1 font-medium">
                        <Clock className="w-3.5 h-3.5" />
                        {formatRecurringFrequencyLabel(schedule.frequency)}
                      </span>
                      <span className="flex items-center gap-1 font-bold">
                        <PoundSterling className="w-3.5 h-3.5" />
                        {Number(schedule.amount || 0).toLocaleString("en-GB")}/visit
                      </span>
                      {nextVisit && (
                        <span className="flex items-center gap-1 text-black/80">
                          <Calendar className="w-3.5 h-3.5" />
                          Next: {nextVisit.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 w-full sm:w-auto mt-2 sm:mt-0">
                    {linkedJobId && (
                      <Link
                        to={`/job/${linkedJobId}`}
                        className="flex-1 sm:flex-none text-center bg-slate-50 border border-black text-black px-3 py-2 rounded-lg text-sm font-bold hover:bg-slate-100 transition-colors"
                      >
                        View Job
                      </Link>
                    )}
                    <Link
                      to="/profile#recurring"
                      className="flex-1 sm:flex-none text-center bg-white border border-black text-black px-4 py-2 rounded-lg text-sm font-bold hover:bg-slate-50 transition-colors"
                    >
                      Manage in Profile
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : filteredQuotes.length === 0 ? (
        <div className="bg-white p-12 rounded-2xl border border-black text-center space-y-4">
          <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center mx-auto text-slate-400">
            <PoundSterling className="w-8 h-8" />
          </div>
          <div className="space-y-1">
            <h3 className="text-lg font-bold text-slate-900">
              {filter === "all" ? "No active quotes" : `No ${filter} quotes found`}
            </h3>
            <p className="text-slate-500">
              {filter === "all" 
                  ? "Browse the job feed to find opportunities and submit your first quote."
                  : "Try changing your filter to see more quotes."}
            </p>
          </div>
          {filter === "all" && (
            <Link
              to="/job-feed"
              className="inline-block bg-blue-600 text-white px-6 py-2 rounded-lg font-semibold hover:bg-blue-700 transition-colors"
            >
              Browse Job Feed
            </Link>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {filteredQuotes.map((quote) => {
            const statusDisplay = getQuoteStatusDisplay(quote.status);
            const startDateMs = parseTimestampToMs(quote.startDate);
            const canWithdraw = ["pending", "requoted", "requote_requested", "submitted"].includes(quote.status);
            const canDelete = quote.status === "withdrawn" || quote.status === "rejected";
            const rejectionReasonText = quote.rejectionReason || quote.rejectReason;
            const requotePrompt = quote.requoteMessage || quote.requoteRequest?.message;
            const suggestedBudget = quote.requoteRequest?.suggestedBudget;

            return (
            <Link
              key={quote.id}
              to={quote.jobId ? `/job/${quote.jobId}` : "/job-feed"}
              className="bg-white p-5 rounded-xl border border-black shadow-sm hover:border-blue-600 transition-all flex flex-col sm:flex-row items-start sm:items-center gap-4 group relative"
            >
              {quote.status !== "withdrawn" && (
                <div className={cn(
                  "w-14 h-14 rounded-xl flex items-center justify-center shrink-0",
                  statusDisplay.tone === "green" ? "bg-green-50 text-green-600" :
                  statusDisplay.tone === "red" ? "bg-red-50 text-red-600" :
                  statusDisplay.tone === "blue" ? "bg-blue-50 text-blue-600" :
                  "bg-amber-50 text-amber-600"
                )}>
                  {quote.status === "accepted" ? <CheckCircle2 className="w-7 h-7" /> :
                   quote.status === "rejected" ? <XCircle className="w-7 h-7" /> :
                   <Clock className="w-7 h-7" />}
                </div>
              )}
              <div className="flex-1 min-w-0 space-y-1.5 w-full sm:w-auto">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={cn(
                      "text-[10px] font-bold uppercase px-2 py-0.5 rounded-full",
                      statusDisplay.tone === "green" ? "bg-green-100 text-green-700" :
                      statusDisplay.tone === "red" ? "bg-red-100 text-red-700" :
                      statusDisplay.tone === "blue" ? "bg-blue-100 text-blue-700" :
                      statusDisplay.tone === "slate" ? "bg-slate-100 text-slate-600" :
                      "bg-amber-100 text-amber-700"
                    )}>
                      {statusDisplay.label}
                    </span>
                    {jobs[quote.jobId]?.status && (
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-black border border-black/20">
                        Job: {String(jobs[quote.jobId].status).replace(/_/g, " ")}
                      </span>
                    )}
                  </div>
                  <span className="text-xs font-semibold text-slate-500">
                    {formatQuoteTimestampGb(quote.createdAt)}
                  </span>
                </div>
                <h4 className="font-bold text-lg text-black truncate">
                  {jobs[quote.jobId]?.title || quote.jobTitle || `Quote for Job #${(quote.jobId || quote.id || "0000").slice(-4)}`}
                </h4>
                {(jobs[quote.jobId]?.jobNo || quote.jobNo) && (
                  <p className="text-[10px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded w-fit uppercase tracking-wider">
                    {jobs[quote.jobId]?.jobNo || quote.jobNo}
                  </p>
                )}
                <p className="text-sm text-slate-600 line-clamp-1">{quote.message || quote.coverNote || "No message provided."}</p>
                <div className="flex flex-wrap items-center gap-4 pt-1">
                  <div className="flex items-center gap-1 text-sm font-black text-black">
                    <span>£{Number(quote.amount || 0).toLocaleString("en-GB", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}</span>
                  </div>
                  {(quote.isImmediateStart || startDateMs) && (
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
                      <Calendar className="w-3.5 h-3.5 text-blue-600" />
                      <span>
                        {quote.isImmediateStart
                          ? "Immediate start"
                          : `Starts: ${new Date(startDateMs!).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`}
                      </span>
                    </div>
                  )}
                  {quote.estimatedTimeline && (
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
                      <Clock className="w-3.5 h-3.5 text-indigo-600" />
                      <span>{quote.estimatedTimeline}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-2 flex-wrap">
                    {quote.paymentPreference && (
                      <span className="text-[9px] font-bold text-purple-700 bg-purple-50 px-2 py-0.5 rounded-full uppercase tracking-tight border border-purple-200">
                        {String(quote.paymentPreference).replace(/_/g, " ")}
                      </span>
                    )}
                    {quote.quoteScope && (
                      <span className="text-[9px] font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-full uppercase tracking-tight border border-indigo-200">
                        {formatQuoteScopeLabel(quote.quoteScope)}
                      </span>
                    )}
                  </div>
                </div>

                {quote.status === "requote_requested" && (
                  <div className="mt-3 p-3.5 bg-amber-50 rounded-xl border border-black/30 space-y-1">
                    <p className="text-[11px] font-black text-amber-900 uppercase tracking-wider">
                      Action Needed • Homeowner Requested Revised Quote
                    </p>
                    {requotePrompt && (
                      <p className="text-xs text-black font-medium leading-relaxed">{requotePrompt}</p>
                    )}
                    {suggestedBudget ? (
                      <p className="text-xs font-bold text-amber-900">
                        Suggested budget: £{Number(suggestedBudget).toLocaleString("en-GB")}
                      </p>
                    ) : null}
                  </div>
                )}

                {quote.status === "rejected" && !quote.rejectionFeedback && rejectionReasonText && (
                  <div className="mt-3 p-3 bg-red-50/70 rounded-xl border border-red-200">
                    <p className="text-xs text-red-900 font-medium">
                      <span className="font-bold">Reason:</span> {rejectionReasonText}
                    </p>
                  </div>
                )}

                {quote.status === "rejected" && quote.rejectionFeedback && (
                  <div className="mt-3 p-4 bg-red-50/50 rounded-2xl border border-red-200 space-y-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-red-600" />
                      <p className="text-[10px] font-black text-red-600 uppercase tracking-widest">AI Rejection Feedback</p>
                    </div>
                    <p className="text-xs text-red-800 font-medium leading-relaxed">
                      <span className="font-bold">Reason:</span> {quote.rejectionFeedback.reason}
                    </p>
                    {quote.rejectionFeedback.improvementTip && (
                      <div className="pt-2 border-t border-red-200/60">
                        <p className="text-xs text-red-700 italic">
                          <span className="font-bold not-italic">Pro Tip:</span> {quote.rejectionFeedback.improvementTip}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto justify-end shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                {canWithdraw && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setWithdrawingQuote(quote);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition-colors cursor-pointer"
                    title="Withdraw Quote"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Withdraw</span>
                  </button>
                )}
                {canDelete && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDeletingQuote(quote);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-red-50 hover:text-red-700 border border-black/20 rounded-lg transition-colors cursor-pointer"
                    title="Delete Quote"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                )}
                <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-blue-600 transition-colors hidden sm:block" />
              </div>
            </Link>
            );
          })}
        </div>
      )}

      {/* Delete Quote Modal */}
      <AnimatePresence>
        {deletingQuote && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-black"
            >
              <div className="p-6">
                <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mb-4">
                  <AlertCircle className="w-6 h-6 text-red-600" />
                </div>
                <h3 className="text-xl font-bold text-slate-900 mb-2">Delete Quote</h3>
                <p className="text-slate-600 mb-6">
                  Are you sure you want to permanently delete this quote? This action cannot be undone.
                </p>
                <div className="flex gap-3">
                  <button
                    onClick={() => setDeletingQuote(null)}
                    className="flex-1 px-4 py-3 rounded-xl font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 transition-colors"
                    disabled={isDeleting}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleDeleteQuote}
                    disabled={isDeleting}
                    className="flex-1 px-4 py-3 rounded-xl font-bold text-white bg-red-600 hover:bg-red-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {isDeleting ? (
                      <>
                        <div className="w-5 h-5 border-2 border-black/30 border-t-white rounded-full animate-spin" />
                        Deleting...
                      </>
                    ) : (
                      "Delete Quote"
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Withdraw Quote Modal */}
      <AnimatePresence>
        {withdrawingQuote && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl shadow-xl max-w-md w-full overflow-hidden border border-black"
            >
              <div className="p-6 space-y-6">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 bg-red-50 rounded-2xl flex items-center justify-center text-red-600 shrink-0">
                    <AlertCircle className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-xl font-bold text-slate-900">Withdraw Quote</h3>
                    <p className="text-sm text-slate-500">Are you sure you want to withdraw this quote?</p>
                  </div>
                </div>

                <div className="space-y-3">
                  <label className="block text-sm font-bold text-slate-700">
                    Reason for withdrawal <span className="text-red-500">*</span>
                  </label>
                  <textarea
                    value={withdrawReason}
                    onChange={(e) => setWithdrawReason(e.target.value)}
                    placeholder="e.g., No longer available, fully booked..."
                    className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 text-sm resize-none h-24"
                  />
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    onClick={() => {
                      setWithdrawingQuote(null);
                      setWithdrawReason("");
                    }}
                    className="flex-1 px-4 py-3 border border-black text-slate-600 rounded-xl font-bold hover:bg-slate-50 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleWithdrawQuote}
                    disabled={isWithdrawing || !withdrawReason.trim()}
                    className="flex-1 px-4 py-3 bg-red-600 text-white rounded-xl font-bold hover:bg-red-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {isWithdrawing ? (
                      <>
                        <div className="w-4 h-4 border-2 border-black/30 border-t-white rounded-full animate-spin" />
                        Withdrawing...
                      </>
                    ) : (
                      "Withdraw Quote"
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
