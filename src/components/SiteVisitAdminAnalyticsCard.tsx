import React, { useCallback, useEffect, useState } from "react";
import { auth } from "@/src/firebase";
import { getApiUrl } from "@/src/lib/apiUrl";
import { toast } from "sonner";
import { BarChart3, BellRing, Loader2, RefreshCw } from "lucide-react";

interface SiteVisitAdminAnalytics {
  trialsActive: number;
  trialsExpired: number;
  trialsConvertedToPaid: number;
  trialConversionRatePct: number;
  paidSubscribers: { solo: number; pro: number; team: number; total: number };
  platinumIncludedSolo: number;
  activeTeamSeats: number;
  totalSiteVisits: number;
  totalSiteVisitInvoices: number;
  paidSiteVisitVolumeGbp: number;
  xeroConnectedBusinesses: number;
  estimatedMrrGbp: number;
  generatedAt: string;
}

function formatGbp(val: unknown): string {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return "0.00";
  return num.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const SiteVisitAdminAnalyticsCard: React.FC = () => {
  const [data, setData] = useState<SiteVisitAdminAnalytics | null>(null);
  const [loading, setLoading] = useState(false);
  const [runningCron, setRunningCron] = useState(false);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      const res = await fetch(getApiUrl("/api/admin/site-visit/analytics"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Failed to load Site Visit analytics");
      setData(json);
    } catch (err: any) {
      toast.error(err?.message || "Could not load Site Visit Pro analytics.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  const handleRunOverdueReminders = async () => {
    setRunningCron(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin sign-in required.");
      const res = await fetch(getApiUrl("/api/cron/site-visit-overdue-reminders"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Overdue reminder job failed.");
      toast.success(
        `Overdue reminder sweep complete: ${json.executedCount ?? 0} reminded, ${json.skippedCount ?? 0} skipped.`
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not run overdue reminders cron.");
    } finally {
      setRunningCron(false);
    }
  };

  return (
    <div className="bg-white p-5 rounded-2xl border border-black shadow-sm space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-black text-white flex items-center justify-center">
            <BarChart3 className="w-4 h-4" />
          </div>
          <div>
            <h5 className="font-bold text-sm text-black">Site Visit Pro — Conversion &amp; Usage Analytics</h5>
            <p className="text-[11px] text-black/70">
              Live trial-to-paid funnel, active seats, Xero adoption &amp; automated overdue reminders
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRunOverdueReminders}
            disabled={runningCron}
            className="px-3 py-1.5 rounded-xl border border-black bg-amber-50 text-xs font-bold text-black hover:bg-amber-100 flex items-center gap-1.5 disabled:opacity-60"
          >
            {runningCron ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BellRing className="w-3.5 h-3.5" />}
            Run Overdue Reminders
          </button>
          <button
            type="button"
            onClick={loadAnalytics}
            disabled={loading}
            className="px-3 py-1.5 rounded-xl border border-black bg-white text-xs font-bold text-black hover:bg-slate-50 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {loading && !data ? (
        <div className="py-4 text-xs font-bold text-black/70 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading live metrics...
        </div>
      ) : data ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="p-3 rounded-xl border border-black bg-slate-50">
            <p className="text-[10px] font-bold uppercase text-black/70">Est. Add-On MRR</p>
            <p className="text-base font-black text-black tabular-nums">£{formatGbp(data.estimatedMrrGbp)}</p>
          </div>
          <div className="p-3 rounded-xl border border-black bg-slate-50">
            <p className="text-[10px] font-bold uppercase text-black/70">Trial Conversion</p>
            <p className="text-base font-black text-black tabular-nums">
              {data.trialConversionRatePct.toFixed(1)}% ({data.trialsConvertedToPaid})
            </p>
          </div>
          <div className="p-3 rounded-xl border border-black bg-slate-50">
            <p className="text-[10px] font-bold uppercase text-black/70">Active / Expired Trials</p>
            <p className="text-base font-black text-black tabular-nums">
              {data.trialsActive} / {data.trialsExpired}
            </p>
          </div>
          <div className="p-3 rounded-xl border border-black bg-slate-50">
            <p className="text-[10px] font-bold uppercase text-black/70">Paid (S / P / T)</p>
            <p className="text-base font-black text-black tabular-nums">
              {data.paidSubscribers.solo} / {data.paidSubscribers.pro} / {data.paidSubscribers.team}
            </p>
          </div>
          <div className="p-3 rounded-xl border border-black bg-slate-50">
            <p className="text-[10px] font-bold uppercase text-black/70">Platinum Solo Incl.</p>
            <p className="text-base font-black text-black tabular-nums">{data.platinumIncludedSolo}</p>
          </div>
          <div className="p-3 rounded-xl border border-black bg-slate-50">
            <p className="text-[10px] font-bold uppercase text-black/70">Visits / Invoices</p>
            <p className="text-base font-black text-black tabular-nums">
              {data.totalSiteVisits} / {data.totalSiteVisitInvoices}
            </p>
          </div>
          <div className="p-3 rounded-xl border border-black bg-emerald-50">
            <p className="text-[10px] font-bold uppercase text-black/70">Paid Invoice Volume</p>
            <p className="text-base font-black text-black tabular-nums">£{formatGbp(data.paidSiteVisitVolumeGbp)}</p>
          </div>
          <div className="p-3 rounded-xl border border-black bg-slate-50">
            <p className="text-[10px] font-bold uppercase text-black/70">Seats / Xero Orgs</p>
            <p className="text-base font-black text-black tabular-nums">
              {data.activeTeamSeats} / {data.xeroConnectedBusinesses}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
};
