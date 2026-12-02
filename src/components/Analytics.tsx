import React, { useEffect, useMemo, useState } from "react";
import { useAuth } from "./AuthProvider";
import {
  db,
  collection,
  query,
  where,
  onSnapshot,
  collectionGroup,
} from "@/src/firebase";
import {
  Briefcase,
  ChevronLeft,
  Receipt,
  Lightbulb,
  Plus,
  Search,
  Zap,
  TrendingUp,
  CheckCircle2,
  FileText,
  PoundSterling,
  Layers,
} from "lucide-react";
import { useNavigate, Link } from "react-router-dom";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { cn } from "@/src/lib/utils";
import { isTradeProviderAccount } from "@/src/lib/accountRoles";
import {
  computeHomeownerAnalytics,
  computeSafePercentage,
  computeTraderAnalytics,
  formatCurrencyGbp,
} from "@/src/lib/jobAnalyticsHelpers";

type AnalyticsTab = "primary" | "quotes" | "categories";

export default function Analytics() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const isTrader = isTradeProviderAccount(profile);

  const [jobs, setJobs] = useState<any[]>([]);
  const [quotes, setQuotes] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<AnalyticsTab>("primary");

  useEffect(() => {
    if (!user?.uid) {
      setJobs([]);
      setQuotes([]);
      setInvoices([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    let active = true;

    if (isTrader) {
      const acceptedMap = new Map<string, any>();
      const assignedMap = new Map<string, any>();

      const settled = {
        accepted: false,
        assigned: false,
        quotes: false,
        invoices: false,
      };

      const checkDone = () => {
        if (!active) return;
        if (settled.accepted && settled.assigned && settled.quotes && settled.invoices) {
          setLoading(false);
        }
      };

      const syncMergedJobs = () => {
        if (!active) return;
        const merged = new Map<string, any>();
        acceptedMap.forEach((docData, id) => merged.set(id, docData));
        assignedMap.forEach((docData, id) => {
          if (!merged.has(id)) merged.set(id, docData);
        });
        setJobs(Array.from(merged.values()));
      };

      const acceptedJobsQuery = query(
        collection(db, "jobs"),
        where("acceptedTradespersonId", "==", user.uid)
      );
      const assignedJobsQuery = query(
        collection(db, "jobs"),
        where("assignedTraderId", "==", user.uid)
      );
      const quotesQuery = query(
        collectionGroup(db, "quotes"),
        where("tradespersonId", "==", user.uid)
      );
      const invoicesQuery = query(
        collection(db, "invoices"),
        where("traderId", "==", user.uid)
      );

      const unsubAccepted = onSnapshot(
        acceptedJobsQuery,
        (snapshot) => {
          acceptedMap.clear();
          snapshot.docs.forEach((doc) => {
            acceptedMap.set(doc.id, { id: doc.id, ...doc.data() });
          });
          syncMergedJobs();
          settled.accepted = true;
          checkDone();
        },
        (err) => {
          console.warn("Analytics: unable to read accepted trader jobs:", err);
          settled.accepted = true;
          checkDone();
        }
      );

      const unsubAssigned = onSnapshot(
        assignedJobsQuery,
        (snapshot) => {
          assignedMap.clear();
          snapshot.docs.forEach((doc) => {
            assignedMap.set(doc.id, { id: doc.id, ...doc.data() });
          });
          syncMergedJobs();
          settled.assigned = true;
          checkDone();
        },
        (err) => {
          console.warn("Analytics: unable to read assigned trader jobs:", err);
          settled.assigned = true;
          checkDone();
        }
      );

      const unsubQuotes = onSnapshot(
        quotesQuery,
        (snapshot) => {
          if (!active) return;
          setQuotes(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
          settled.quotes = true;
          checkDone();
        },
        (err) => {
          console.warn("Analytics: unable to read trader quotes:", err);
          settled.quotes = true;
          checkDone();
        }
      );

      const unsubInvoices = onSnapshot(
        invoicesQuery,
        (snapshot) => {
          if (!active) return;
          setInvoices(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
          settled.invoices = true;
          checkDone();
        },
        (err) => {
          console.warn("Analytics: unable to read trader invoices:", err);
          settled.invoices = true;
          checkDone();
        }
      );

      return () => {
        active = false;
        unsubAccepted();
        unsubAssigned();
        unsubQuotes();
        unsubInvoices();
      };
    } else {
      setQuotes([]);
      setInvoices([]);

      const jobsQuery = query(
        collection(db, "jobs"),
        where("homeownerId", "==", user.uid)
      );

      const unsubJobs = onSnapshot(
        jobsQuery,
        (snapshot) => {
          if (!active) return;
          setJobs(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
          setLoading(false);
        },
        (err) => {
          console.warn("Analytics: unable to read homeowner jobs:", err);
          if (active) setLoading(false);
        }
      );

      return () => {
        active = false;
        unsubJobs();
      };
    }
  }, [user?.uid, isTrader]);

  const traderAnalytics = useMemo(
    () =>
      isTrader
        ? computeTraderAnalytics({ jobs, quotes, invoices })
        : null,
    [isTrader, jobs, quotes, invoices]
  );

  const homeownerAnalytics = useMemo(
    () =>
      !isTrader
        ? computeHomeownerAnalytics({ jobs })
        : null,
    [isTrader, jobs]
  );

  const handleBack = () => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      navigate(-1);
      return;
    }
    navigate(isTrader ? "/trades-dashboard" : "/dashboard");
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-black" />
      </div>
    );
  }

  const maxTraderEarnings = traderAnalytics
    ? Math.max(...traderAnalytics.monthlySeries.map((m) => m.earnings), 0)
    : 0;
  const maxHomeownerSpend = homeownerAnalytics
    ? Math.max(...homeownerAnalytics.monthlySeries.map((m) => m.spend), 0)
    : 0;

  return (
    <div className="min-h-screen bg-slate-900 text-white pb-24">
      {/* Header */}
      <div className="p-6 space-y-4 max-w-3xl mx-auto">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleBack}
            aria-label="Go back"
            className="w-10 h-10 bg-white/10 border border-white/20 rounded-xl flex items-center justify-center hover:bg-white/20 transition-all group"
          >
            <ChevronLeft className="w-6 h-6 text-white group-hover:-translate-x-0.5 transition-transform" />
          </button>
          <div className="flex-1 text-center">
            <h1 className="text-2xl font-bold text-white">Job Analytics</h1>
            <p className="text-white/80 text-sm">
              {isTrader
                ? "Your earnings, quotes & job performance"
                : "Your job spend & quote insights"}
            </p>
          </div>
          <div className="bg-emerald-500/20 text-emerald-300 px-3 py-1 rounded-xl text-xs font-bold flex items-center gap-1 border border-white/20">
            <Zap className="w-3 h-3 fill-emerald-300" />
            Live
          </div>
        </div>
      </div>

      <div className="bg-white rounded-t-3xl border-t border-black p-6 space-y-6 min-h-screen text-black max-w-3xl mx-auto">
        {/* KPI Overview Grid */}
        {isTrader && traderAnalytics ? (
          <div className="grid grid-cols-2 gap-4">
            <div className="bg-slate-50 p-4 rounded-2xl border border-black space-y-1.5">
              <div className="w-8 h-8 bg-emerald-100 border border-black rounded-lg flex items-center justify-center text-black">
                <PoundSterling className="w-4 h-4" />
              </div>
              <p className="text-xs font-bold text-black/75 uppercase">Total Earned</p>
              <p className="text-2xl font-bold text-black">
                {formatCurrencyGbp(traderAnalytics.totalEarned)}
              </p>
              <p className="text-xs text-black/75">
                {formatCurrencyGbp(traderAnalytics.paidInvoicesTotal)} paid invoices
              </p>
            </div>

            <div className="bg-slate-50 p-4 rounded-2xl border border-black space-y-1.5">
              <div className="w-8 h-8 bg-blue-100 border border-black rounded-lg flex items-center justify-center text-black">
                <TrendingUp className="w-4 h-4" />
              </div>
              <p className="text-xs font-bold text-black/75 uppercase">Quote Win Rate</p>
              <p className="text-2xl font-bold text-black">
                {traderAnalytics.winRatePercent}%
              </p>
              <p className="text-xs text-black/75">
                {traderAnalytics.acceptedQuotes} won of {traderAnalytics.totalQuotes} quotes
              </p>
            </div>

            <div className="bg-slate-50 p-4 rounded-2xl border border-black space-y-1.5">
              <div className="w-8 h-8 bg-amber-100 border border-black rounded-lg flex items-center justify-center text-black">
                <Briefcase className="w-4 h-4" />
              </div>
              <p className="text-xs font-bold text-black/75 uppercase">Active & Completed</p>
              <p className="text-2xl font-bold text-black">
                {traderAnalytics.jobStatusCounts.completed +
                  traderAnalytics.jobStatusCounts.inProgress}
              </p>
              <p className="text-xs text-black/75">
                {traderAnalytics.jobStatusCounts.completed} completed ·{" "}
                {traderAnalytics.jobStatusCounts.inProgress} active
              </p>
            </div>

            <div className="bg-slate-50 p-4 rounded-2xl border border-black space-y-1.5">
              <div className="w-8 h-8 bg-purple-100 border border-black rounded-lg flex items-center justify-center text-black">
                <FileText className="w-4 h-4" />
              </div>
              <p className="text-xs font-bold text-black/75 uppercase">Avg Quote Value</p>
              <p className="text-2xl font-bold text-black">
                {formatCurrencyGbp(traderAnalytics.avgQuoteValue)}
              </p>
              <p className="text-xs text-black/75">
                {traderAnalytics.pendingQuotes} pending{" "}
                {traderAnalytics.pendingQuotes === 1 ? "quote" : "quotes"}
              </p>
            </div>
          </div>
        ) : homeownerAnalytics ? (
          <div className="grid grid-cols-2 gap-4">
            <div className="bg-slate-50 p-4 rounded-2xl border border-black space-y-1.5">
              <div className="w-8 h-8 bg-blue-100 border border-black rounded-lg flex items-center justify-center text-black">
                <Receipt className="w-4 h-4" />
              </div>
              <p className="text-xs font-bold text-black/75 uppercase">Total Spent</p>
              <p className="text-2xl font-bold text-black">
                {formatCurrencyGbp(homeownerAnalytics.totalSpent)}
              </p>
              <p className="text-xs text-black/75">Completed & paid jobs</p>
            </div>

            <div className="bg-slate-50 p-4 rounded-2xl border border-black space-y-1.5">
              <div className="w-8 h-8 bg-emerald-100 border border-black rounded-lg flex items-center justify-center text-black">
                <Briefcase className="w-4 h-4" />
              </div>
              <p className="text-xs font-bold text-black/75 uppercase">Jobs Posted</p>
              <p className="text-2xl font-bold text-black">
                {homeownerAnalytics.totalJobs}
              </p>
              <p className="text-xs text-black/75">
                {homeownerAnalytics.statusCounts.completed} completed
              </p>
            </div>

            <div className="bg-slate-50 p-4 rounded-2xl border border-black space-y-1.5">
              <div className="w-8 h-8 bg-amber-100 border border-black rounded-lg flex items-center justify-center text-black">
                <PoundSterling className="w-4 h-4" />
              </div>
              <p className="text-xs font-bold text-black/75 uppercase">Avg Job Cost</p>
              <p className="text-2xl font-bold text-black">
                {formatCurrencyGbp(homeownerAnalytics.avgJobCost)}
              </p>
              <p className="text-xs text-black/75">
                {homeownerAnalytics.committedSpend > 0
                  ? `${formatCurrencyGbp(homeownerAnalytics.committedSpend)} in progress`
                  : "Across completed jobs"}
              </p>
            </div>

            <div className="bg-slate-50 p-4 rounded-2xl border border-black space-y-1.5">
              <div className="w-8 h-8 bg-purple-100 border border-black rounded-lg flex items-center justify-center text-black">
                <CheckCircle2 className="w-4 h-4" />
              </div>
              <p className="text-xs font-bold text-black/75 uppercase">Quotes Received</p>
              <p className="text-2xl font-bold text-black">
                {homeownerAnalytics.totalQuotesReceived}
              </p>
              <p className="text-xs text-black/75">
                Avg {homeownerAnalytics.avgQuotesPerJob} per job
              </p>
            </div>
          </div>
        ) : null}

        {/* Job Status Breakdown */}
        {isTrader && traderAnalytics ? (
          <div className="bg-slate-50 p-5 rounded-2xl border border-black space-y-4">
            <h2 className="font-bold text-black">Job & Quote Status Breakdown</h2>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div>
                <div className="flex items-center justify-center gap-1.5 mb-1">
                  <div className="w-2.5 h-2.5 bg-emerald-600 rounded-full" />
                  <span className="text-xl font-bold text-black">
                    {traderAnalytics.jobStatusCounts.completed}
                  </span>
                </div>
                <p className="text-[11px] font-bold text-black/75 uppercase">Completed</p>
              </div>
              <div>
                <div className="flex items-center justify-center gap-1.5 mb-1">
                  <div className="w-2.5 h-2.5 bg-blue-600 rounded-full" />
                  <span className="text-xl font-bold text-black">
                    {traderAnalytics.jobStatusCounts.inProgress}
                  </span>
                </div>
                <p className="text-[11px] font-bold text-black/75 uppercase">In Progress</p>
              </div>
              <div>
                <div className="flex items-center justify-center gap-1.5 mb-1">
                  <div className="w-2.5 h-2.5 bg-amber-500 rounded-full" />
                  <span className="text-xl font-bold text-black">
                    {traderAnalytics.pendingQuotes}
                  </span>
                </div>
                <p className="text-[11px] font-bold text-black/75 uppercase">
                  Pending Quotes
                </p>
              </div>
            </div>
            {(() => {
              const barTotal =
                traderAnalytics.jobStatusCounts.completed +
                traderAnalytics.jobStatusCounts.inProgress +
                traderAnalytics.pendingQuotes;
              const completedPct = computeSafePercentage(
                traderAnalytics.jobStatusCounts.completed,
                barTotal
              );
              const inProgressPct = computeSafePercentage(
                traderAnalytics.jobStatusCounts.inProgress,
                barTotal
              );
              const pendingPct = computeSafePercentage(
                traderAnalytics.pendingQuotes,
                barTotal
              );
              return (
                <div className="h-2.5 w-full bg-slate-200 border border-black/20 rounded-full overflow-hidden flex">
                  <div
                    className="h-full bg-emerald-600 transition-all"
                    style={{ width: `${completedPct}%` }}
                  />
                  <div
                    className="h-full bg-blue-600 transition-all"
                    style={{ width: `${inProgressPct}%` }}
                  />
                  <div
                    className="h-full bg-amber-500 transition-all"
                    style={{ width: `${pendingPct}%` }}
                  />
                </div>
              );
            })()}
          </div>
        ) : homeownerAnalytics ? (
          <div className="bg-slate-50 p-5 rounded-2xl border border-black space-y-4">
            <h2 className="font-bold text-black">Job Status Breakdown</h2>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div>
                <div className="flex items-center justify-center gap-1.5 mb-1">
                  <div className="w-2.5 h-2.5 bg-emerald-600 rounded-full" />
                  <span className="text-xl font-bold text-black">
                    {homeownerAnalytics.statusCounts.completed}
                  </span>
                </div>
                <p className="text-[11px] font-bold text-black/75 uppercase">Completed</p>
              </div>
              <div>
                <div className="flex items-center justify-center gap-1.5 mb-1">
                  <div className="w-2.5 h-2.5 bg-blue-600 rounded-full" />
                  <span className="text-xl font-bold text-black">
                    {homeownerAnalytics.statusCounts.inProgress}
                  </span>
                </div>
                <p className="text-[11px] font-bold text-black/75 uppercase">In Progress</p>
              </div>
              <div>
                <div className="flex items-center justify-center gap-1.5 mb-1">
                  <div className="w-2.5 h-2.5 bg-amber-500 rounded-full" />
                  <span className="text-xl font-bold text-black">
                    {homeownerAnalytics.statusCounts.pending}
                  </span>
                </div>
                <p className="text-[11px] font-bold text-black/75 uppercase">Open</p>
              </div>
            </div>
            {(() => {
              const barTotal =
                homeownerAnalytics.statusCounts.completed +
                homeownerAnalytics.statusCounts.inProgress +
                homeownerAnalytics.statusCounts.pending;
              const completedPct = computeSafePercentage(
                homeownerAnalytics.statusCounts.completed,
                barTotal
              );
              const inProgressPct = computeSafePercentage(
                homeownerAnalytics.statusCounts.inProgress,
                barTotal
              );
              const pendingPct = computeSafePercentage(
                homeownerAnalytics.statusCounts.pending,
                barTotal
              );
              return (
                <div className="h-2.5 w-full bg-slate-200 border border-black/20 rounded-full overflow-hidden flex">
                  <div
                    className="h-full bg-emerald-600 transition-all"
                    style={{ width: `${completedPct}%` }}
                  />
                  <div
                    className="h-full bg-blue-600 transition-all"
                    style={{ width: `${inProgressPct}%` }}
                  />
                  <div
                    className="h-full bg-amber-500 transition-all"
                    style={{ width: `${pendingPct}%` }}
                  />
                </div>
              );
            })()}
          </div>
        ) : null}

        {/* Interactive View Switcher Tabs */}
        <div
          role="tablist"
          aria-label="Analytics breakdown views"
          className="bg-slate-100 p-1 rounded-2xl border border-black flex gap-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "primary"}
            onClick={() => setActiveTab("primary")}
            className={cn(
              "flex-1 py-2.5 px-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all",
              activeTab === "primary"
                ? "bg-white text-black border border-black shadow-sm"
                : "text-black/75 hover:text-black"
            )}
          >
            <PoundSterling className="w-3.5 h-3.5" />
            {isTrader ? "Earnings" : "Spend"}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "quotes"}
            onClick={() => setActiveTab("quotes")}
            className={cn(
              "flex-1 py-2.5 px-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all",
              activeTab === "quotes"
                ? "bg-white text-black border border-black shadow-sm"
                : "text-black/75 hover:text-black"
            )}
          >
            <FileText className="w-3.5 h-3.5" />
            Quotes
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "categories"}
            onClick={() => setActiveTab("categories")}
            className={cn(
              "flex-1 py-2.5 px-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all",
              activeTab === "categories"
                ? "bg-white text-black border border-black shadow-sm"
                : "text-black/75 hover:text-black"
            )}
          >
            <Layers className="w-3.5 h-3.5" />
            Categories
          </button>
        </div>

        {/* Active Tab Content */}
        {isTrader && traderAnalytics ? (
          <div className="bg-white p-5 rounded-2xl border border-black space-y-4">
            {activeTab === "primary" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-bold text-black">
                    Monthly Earnings (£)
                  </h3>
                  <span className="text-xs font-bold text-black/75">Last 6 months</span>
                </div>
                {traderAnalytics.periodEarningsTotal > 0 ? (
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={traderAnalytics.monthlySeries}
                        margin={{ top: 12, right: 8, left: -12, bottom: 0 }}
                      >
                        <XAxis
                          dataKey="name"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 12, fill: "#000000", fontWeight: 600 }}
                        />
                        <YAxis
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 11, fill: "#000000" }}
                          tickFormatter={(v) => `£${v}`}
                        />
                        <Tooltip
                          cursor={{ fill: "rgba(15, 23, 42, 0.06)" }}
                          formatter={(value: any) => [
                            formatCurrencyGbp(Number(value)),
                            "Earnings",
                          ]}
                          contentStyle={{
                            borderRadius: "12px",
                            border: "1px solid #000000",
                            color: "#000000",
                          }}
                        />
                        <Bar dataKey="earnings" radius={[6, 6, 0, 0]}>
                          {traderAnalytics.monthlySeries.map((entry) => (
                            <Cell
                              key={entry.key}
                              fill={
                                entry.earnings === maxTraderEarnings && maxTraderEarnings > 0
                                  ? "#0f172a"
                                  : "#334155"
                              }
                            />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="py-10 text-center bg-slate-50 rounded-2xl border border-black/20 px-4">
                    <p className="font-bold text-black">No recorded earnings in the last 6 months</p>
                    <p className="text-sm text-black/75 mt-1">
                      Completed jobs and paid invoices will appear here automatically.
                    </p>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3 pt-3 border-t border-black">
                  <div>
                    <p className="text-xs font-bold text-black/75 uppercase">
                      6-Month Total
                    </p>
                    <p className="text-xl font-bold text-black">
                      {formatCurrencyGbp(traderAnalytics.periodEarningsTotal)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-bold text-black/75 uppercase">
                      Unpaid Invoices / Pipeline
                    </p>
                    <p className="text-sm font-bold text-black">
                      {formatCurrencyGbp(traderAnalytics.outstandingInvoicesTotal)} unpaid ·{" "}
                      {formatCurrencyGbp(traderAnalytics.activePipelineValue)} active
                    </p>
                  </div>
                </div>
              </>
            )}

            {activeTab === "quotes" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-bold text-black">
                    Monthly Quote Activity
                  </h3>
                  <span className="text-xs font-bold text-black/75">Sent vs Won</span>
                </div>
                {traderAnalytics.periodQuotesSentTotal > 0 ? (
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={traderAnalytics.monthlySeries}
                        margin={{ top: 12, right: 8, left: -16, bottom: 0 }}
                      >
                        <XAxis
                          dataKey="name"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 12, fill: "#000000", fontWeight: 600 }}
                        />
                        <YAxis
                          allowDecimals={false}
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 11, fill: "#000000" }}
                        />
                        <Tooltip
                          cursor={{ fill: "rgba(15, 23, 42, 0.06)" }}
                          contentStyle={{
                            borderRadius: "12px",
                            border: "1px solid #000000",
                            color: "#000000",
                          }}
                        />
                        <Bar
                          dataKey="quotesSent"
                          name="Quotes Sent"
                          fill="#2563eb"
                          radius={[6, 6, 0, 0]}
                        />
                        <Bar
                          dataKey="quotesWon"
                          name="Quotes Won"
                          fill="#059669"
                          radius={[6, 6, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="py-10 text-center bg-slate-50 rounded-2xl border border-black/20 px-4">
                    <p className="font-bold text-black">No quotes sent in the last 6 months</p>
                    <p className="text-sm text-black/75 mt-1">
                      Submit quotes in the Job Feed to track conversion rates over time.
                    </p>
                  </div>
                )}
                <div className="grid grid-cols-3 gap-2 pt-3 border-t border-black text-center">
                  <div className="bg-slate-50 p-2.5 rounded-xl border border-black">
                    <p className="text-[11px] font-bold text-black/75 uppercase">Accepted</p>
                    <p className="text-lg font-bold text-black">
                      {traderAnalytics.acceptedQuotes}
                    </p>
                  </div>
                  <div className="bg-slate-50 p-2.5 rounded-xl border border-black">
                    <p className="text-[11px] font-bold text-black/75 uppercase">Pending</p>
                    <p className="text-lg font-bold text-black">
                      {traderAnalytics.pendingQuotes}
                    </p>
                  </div>
                  <div className="bg-slate-50 p-2.5 rounded-xl border border-black">
                    <p className="text-[11px] font-bold text-black/75 uppercase">Declined</p>
                    <p className="text-lg font-bold text-black">
                      {traderAnalytics.rejectedQuotes}
                    </p>
                  </div>
                </div>
              </>
            )}

            {activeTab === "categories" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-bold text-black">
                    Earnings by Trade Category
                  </h3>
                  <span className="text-xs font-bold text-black/75">
                    {traderAnalytics.categoryBreakdown.length} active
                  </span>
                </div>
                {traderAnalytics.categoryBreakdown.length > 0 ? (
                  <div className="space-y-4">
                    {traderAnalytics.categoryBreakdown.map((cat) => (
                      <div key={cat.name} className="space-y-1.5">
                        <div className="flex justify-between items-end gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <div className={cn("w-2.5 h-2.5 rounded-full", cat.color)} />
                              <span className="font-bold text-black">{cat.name}</span>
                            </div>
                            <p className="text-xs text-black/75 mt-0.5">
                              {cat.count} {cat.count === 1 ? "job / invoice" : "jobs & invoices"}
                            </p>
                          </div>
                          <span className="font-bold text-black">
                            {formatCurrencyGbp(cat.amount)}
                          </span>
                        </div>
                        <div className="h-2.5 w-full bg-slate-100 border border-black/20 rounded-full overflow-hidden">
                          <div
                            className={cn("h-full rounded-full", cat.color)}
                            style={{ width: `${cat.sharePercent}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-10 text-center bg-slate-50 rounded-2xl border border-black/20 px-4">
                    <p className="font-bold text-black">No category data yet</p>
                    <p className="text-sm text-black/75 mt-1">
                      Once you win jobs or issue paid invoices, your breakdown by trade category appears here.
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
        ) : homeownerAnalytics ? (
          <div className="bg-white p-5 rounded-2xl border border-black space-y-4">
            {activeTab === "primary" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-bold text-black">Monthly Spend (£)</h3>
                  <span className="text-xs font-bold text-black/75">Last 6 months</span>
                </div>
                {homeownerAnalytics.periodSpendTotal > 0 ? (
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={homeownerAnalytics.monthlySeries}
                        margin={{ top: 12, right: 8, left: -12, bottom: 0 }}
                      >
                        <XAxis
                          dataKey="name"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 12, fill: "#000000", fontWeight: 600 }}
                        />
                        <YAxis
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 11, fill: "#000000" }}
                          tickFormatter={(v) => `£${v}`}
                        />
                        <Tooltip
                          cursor={{ fill: "rgba(15, 23, 42, 0.06)" }}
                          formatter={(value: any) => [
                            formatCurrencyGbp(Number(value)),
                            "Spend",
                          ]}
                          contentStyle={{
                            borderRadius: "12px",
                            border: "1px solid #000000",
                            color: "#000000",
                          }}
                        />
                        <Bar dataKey="spend" radius={[6, 6, 0, 0]}>
                          {homeownerAnalytics.monthlySeries.map((entry) => (
                            <Cell
                              key={entry.key}
                              fill={
                                entry.spend === maxHomeownerSpend && maxHomeownerSpend > 0
                                  ? "#0f172a"
                                  : "#334155"
                              }
                            />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="py-10 text-center bg-slate-50 rounded-2xl border border-black/20 px-4">
                    <p className="font-bold text-black">No completed spend in the last 6 months</p>
                    <p className="text-sm text-black/75 mt-1">
                      Completed and paid jobs will be charted here automatically.
                    </p>
                  </div>
                )}
                <div className="flex justify-between items-center pt-3 border-t border-black">
                  <span className="text-black font-bold">Total this 6-month period</span>
                  <span className="text-xl font-bold text-black">
                    {formatCurrencyGbp(homeownerAnalytics.periodSpendTotal)}
                  </span>
                </div>
              </>
            )}

            {activeTab === "quotes" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-bold text-black">
                    Monthly Quotes Received
                  </h3>
                  <span className="text-xs font-bold text-black/75">Last 6 months</span>
                </div>
                {homeownerAnalytics.periodQuotesTotal > 0 ? (
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={homeownerAnalytics.monthlySeries}
                        margin={{ top: 12, right: 8, left: -16, bottom: 0 }}
                      >
                        <XAxis
                          dataKey="name"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 12, fill: "#000000", fontWeight: 600 }}
                        />
                        <YAxis
                          allowDecimals={false}
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 11, fill: "#000000" }}
                        />
                        <Tooltip
                          cursor={{ fill: "rgba(15, 23, 42, 0.06)" }}
                          contentStyle={{
                            borderRadius: "12px",
                            border: "1px solid #000000",
                            color: "#000000",
                          }}
                        />
                        <Bar
                          dataKey="quotesReceived"
                          name="Quotes Received"
                          fill="#2563eb"
                          radius={[6, 6, 0, 0]}
                        />
                        <Bar
                          dataKey="jobsPosted"
                          name="Jobs Posted"
                          fill="#0f172a"
                          radius={[6, 6, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="py-10 text-center bg-slate-50 rounded-2xl border border-black/20 px-4">
                    <p className="font-bold text-black">No quotes received in the last 6 months</p>
                    <p className="text-sm text-black/75 mt-1">
                      When local tradespeople quote on your posted jobs, quote volume appears here.
                    </p>
                  </div>
                )}
                <div className="flex justify-between items-center pt-3 border-t border-black">
                  <span className="text-black font-bold">
                    6-month quotes ({homeownerAnalytics.periodJobsPostedTotal} jobs posted)
                  </span>
                  <span className="text-xl font-bold text-black">
                    {homeownerAnalytics.periodQuotesTotal}
                  </span>
                </div>
              </>
            )}

            {activeTab === "categories" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-bold text-black">Spend by Category</h3>
                  <span className="text-xs font-bold text-black/75">
                    {homeownerAnalytics.categoryBreakdown.length} categories
                  </span>
                </div>
                {homeownerAnalytics.categoryBreakdown.length > 0 ? (
                  <div className="space-y-4">
                    {homeownerAnalytics.categoryBreakdown.map((cat) => (
                      <div key={cat.name} className="space-y-1.5">
                        <div className="flex justify-between items-end gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <div className={cn("w-2.5 h-2.5 rounded-full", cat.color)} />
                              <span className="font-bold text-black">{cat.name}</span>
                            </div>
                            <p className="text-xs text-black/75 mt-0.5">
                              {cat.count} {cat.count === 1 ? "job" : "jobs"}
                            </p>
                          </div>
                          <span className="font-bold text-black">
                            {formatCurrencyGbp(cat.amount)}
                          </span>
                        </div>
                        <div className="h-2.5 w-full bg-slate-100 border border-black/20 rounded-full overflow-hidden">
                          <div
                            className={cn("h-full rounded-full", cat.color)}
                            style={{ width: `${cat.sharePercent}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-10 text-center bg-slate-50 rounded-2xl border border-black/20 px-4">
                    <p className="font-bold text-black">No category spend recorded yet</p>
                    <p className="text-sm text-black/75 mt-1">
                      Post a job to see how your home maintenance spend breaks down by trade.
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
        ) : null}

        {/* Data-Driven Insight Banner */}
        {(isTrader ? traderAnalytics?.insight : homeownerAnalytics?.insight) && (
          <div className="bg-amber-50 p-5 rounded-2xl border border-black flex gap-4">
            <div className="w-10 h-10 bg-white border border-black rounded-xl flex items-center justify-center shrink-0">
              <Lightbulb className="w-5 h-5 text-amber-600" />
            </div>
            <div className="space-y-1">
              <h4 className="font-bold text-black">
                {isTrader
                  ? traderAnalytics!.insight.title
                  : homeownerAnalytics!.insight.title}
              </h4>
              <p className="text-sm text-black leading-relaxed">
                {isTrader
                  ? traderAnalytics!.insight.body
                  : homeownerAnalytics!.insight.body}
              </p>
            </div>
          </div>
        )}

        {/* Role-Aware Working Action Buttons */}
        {isTrader ? (
          <div className="grid grid-cols-2 gap-4">
            <Link
              to="/job-feed"
              className="bg-white border border-black p-4 rounded-2xl flex flex-col items-center justify-center gap-2 hover:bg-slate-50 transition-colors"
            >
              <div className="w-9 h-9 bg-slate-100 border border-black rounded-xl flex items-center justify-center">
                <Search className="w-4 h-4 text-black" />
              </div>
              <span className="font-bold text-black text-sm">Browse Job Feed</span>
            </Link>
            <Link
              to="/my-quotes"
              className="bg-white border border-black p-4 rounded-2xl flex flex-col items-center justify-center gap-2 hover:bg-slate-50 transition-colors"
            >
              <div className="w-9 h-9 bg-amber-50 border border-black rounded-xl flex items-center justify-center">
                <FileText className="w-4 h-4 text-black" />
              </div>
              <span className="font-bold text-black text-sm">Manage My Quotes</span>
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4">
            <Link
              to="/post-job"
              className="bg-white border border-black p-4 rounded-2xl flex flex-col items-center justify-center gap-2 hover:bg-slate-50 transition-colors"
            >
              <div className="w-9 h-9 bg-slate-100 border border-black rounded-xl flex items-center justify-center">
                <Plus className="w-4 h-4 text-black" />
              </div>
              <span className="font-bold text-black text-sm">Post New Job</span>
            </Link>
            <Link
              to="/find-trades"
              className="bg-white border border-black p-4 rounded-2xl flex flex-col items-center justify-center gap-2 hover:bg-slate-50 transition-colors"
            >
              <div className="w-9 h-9 bg-amber-50 border border-black rounded-xl flex items-center justify-center">
                <Search className="w-4 h-4 text-black" />
              </div>
              <span className="font-bold text-black text-sm">Find Local Trades</span>
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
