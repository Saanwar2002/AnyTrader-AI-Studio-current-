import React, { useCallback, useEffect, useState } from "react";
import {
  Sparkles,
  RefreshCw,
  Save,
  Loader2,
  Clock,
  Sliders,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/src/components/AuthProvider";
import type { QuickJobPrompt } from "@/src/lib/voiceDictation";

interface QuickFillPillsAdminConfig {
  mode: "auto" | "manual";
  autoNormal: QuickJobPrompt[];
  autoEmergency: QuickJobPrompt[];
  manualNormal: QuickJobPrompt[];
  manualEmergency: QuickJobPrompt[];
  sourceWindowDays: number;
  analyzedSearches: number;
  analyzedJobs: number;
  lastAutoRefreshedAt: string | null;
  updatedAt: string;
}

interface AdminQuickFillPillsCardProps {
  canMutate: boolean;
}

export function AdminQuickFillPillsCard({ canMutate }: AdminQuickFillPillsCardProps) {
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<QuickFillPillsAdminConfig | null>(null);
  const [editBucket, setEditBucket] = useState<"normal" | "emergency">("normal");

  const loadConfig = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/quick-fill-pills", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed to load quick-fill pills config");
      const data = await res.json();
      setConfig(data.config || null);
    } catch (err: any) {
      toast.error(err?.message || "Could not load Quick-Fill Pills configuration.");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleRefreshNow = async () => {
    if (!user || !canMutate) return;
    setRefreshing(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/quick-fill-pills/refresh", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ windowDays: config?.sourceWindowDays || 30 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Refresh failed");
      setConfig(data.config);
      toast.success(
        `Top 6 Quick-Fill Pills refreshed from ${data.config?.analyzedSearches || 0} searches & ${data.config?.analyzedJobs || 0} jobs (£0 AI cost).`
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to refresh Quick-Fill Pills.");
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveConfig = async () => {
    if (!user || !canMutate || !config) return;
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/quick-fill-pills", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          mode: config.mode,
          sourceWindowDays: config.sourceWindowDays,
          manualNormal: config.manualNormal,
          manualEmergency: config.manualEmergency,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Save failed");
      setConfig(data.config);
      toast.success(
        `Quick-Fill Pills saved (${data.config.mode === "auto" ? "Daily Auto Top-6" : "Manual Seasonal Override"}).`
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to save Quick-Fill Pills.");
    } finally {
      setSaving(false);
    }
  };

  const updateManualPill = (
    bucket: "normal" | "emergency",
    index: number,
    field: "icon" | "label" | "category",
    value: string
  ) => {
    setConfig((prev) => {
      if (!prev) return prev;
      const key = bucket === "emergency" ? "manualEmergency" : "manualNormal";
      const list = [...prev[key]];
      const current = list[index];
      if (!current) return prev;
      list[index] = { ...current, [field]: value };
      return { ...prev, [key]: list };
    });
  };

  const activeNormal = config
    ? config.mode === "manual"
      ? config.manualNormal
      : config.autoNormal
    : [];
  const activeEmergency = config
    ? config.mode === "manual"
      ? config.manualEmergency
      : config.autoEmergency
    : [];

  return (
    <div
      id="quick-fill-pills-control"
      className="bg-white p-6 rounded-2xl border border-black shadow-sm space-y-5 text-black scroll-mt-20"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-xs font-black text-black uppercase tracking-wider flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-blue-700" />
            Daily Auto-Updating Top-6 Quick-Fill Job Pills
          </h4>
          <p className="text-xs text-black/75 mt-1">
            Automatically computes the Top 6 Normal &amp; Top 6 Emergency quick-fill pills daily at 04:15 UTC from real platform searches &amp; posted jobs (£0 LLM cost). Targeted 1-to-1 trader quotes remain scoped to that trader&apos;s own trades.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing || loading || !canMutate}
            onClick={() => void handleRefreshNow()}
            className="px-3 py-2 rounded-xl border border-black bg-slate-50 hover:bg-slate-200 text-xs font-black text-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50 min-h-0"
          >
            {refreshing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Refresh Top 6 Now
          </button>
          <button
            type="button"
            disabled={saving || loading || !canMutate || !config}
            onClick={() => void handleSaveConfig()}
            className="px-3.5 py-2 rounded-xl border border-black bg-black hover:bg-slate-800 text-xs font-black text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50 min-h-0"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Save Pills Config
          </button>
        </div>
      </div>

      {loading || !config ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-black/75">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading Quick-Fill Pills configuration...
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <button
              type="button"
              disabled={!canMutate}
              onClick={() => setConfig({ ...config, mode: "auto" })}
              className={`p-3 rounded-xl border border-black text-left cursor-pointer ${
                config.mode === "auto" ? "bg-slate-900 text-white" : "bg-slate-50 text-black hover:bg-slate-100"
              }`}
            >
              <p className="text-xs font-black uppercase">Auto Daily Top-6 (Recommended)</p>
              <p className={`text-[11px] mt-0.5 ${config.mode === "auto" ? "text-white/80" : "text-black/75"}`}>
                Auto-refreshed daily from real search logs &amp; jobs.
              </p>
            </button>

            <button
              type="button"
              disabled={!canMutate}
              onClick={() => setConfig({ ...config, mode: "manual" })}
              className={`p-3 rounded-xl border border-black text-left cursor-pointer ${
                config.mode === "manual" ? "bg-slate-900 text-white" : "bg-slate-50 text-black hover:bg-slate-100"
              }`}
            >
              <p className="text-xs font-black uppercase flex items-center gap-1">
                <Sliders className="w-3.5 h-3.5" />
                Manual Seasonal Override
              </p>
              <p className={`text-[11px] mt-0.5 ${config.mode === "manual" ? "text-white/80" : "text-black/75"}`}>
                Pin custom winter/summer pills for Post Job &amp; Emergency.
              </p>
            </button>

            <div className="p-3 rounded-xl border border-black bg-slate-50 space-y-1.5">
              <label className="text-[10px] font-black uppercase text-black block">
                Trending Window (Days)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={90}
                  disabled={!canMutate}
                  value={config.sourceWindowDays}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      sourceWindowDays: Math.max(1, Math.min(90, Number(e.target.value) || 30)),
                    })
                  }
                  className="w-20 px-2.5 py-1.5 rounded-lg border border-black bg-white text-xs font-black text-black tabular-nums"
                />
                <span className="text-[11px] text-black/75">
                  Analyzed: {config.analyzedSearches} searches · {config.analyzedJobs} jobs
                </span>
              </div>
              <p className="text-[10px] text-black/65 flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Last auto-refresh:{" "}
                {config.lastAutoRefreshedAt
                  ? new Date(config.lastAutoRefreshedAt).toLocaleString()
                  : "Not run yet (using defaults)"}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-black bg-slate-50 p-3.5 space-y-2">
              <p className="text-[11px] font-black uppercase text-black">
                Live Normal Job Pills ({config.mode === "auto" ? "Auto Top-6" : "Manual Override"})
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {activeNormal.slice(0, 6).map((p) => (
                  <div
                    key={p.id}
                    className="h-8 px-2 rounded-lg border border-black bg-white flex items-center gap-1.5 text-[11px] font-extrabold text-black truncate"
                  >
                    <span>{p.icon}</span>
                    <span className="truncate">{p.label}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-black bg-slate-50 p-3.5 space-y-2">
              <p className="text-[11px] font-black uppercase text-black flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 text-red-700" />
                Live Emergency Pills ({config.mode === "auto" ? "Auto Top-6" : "Manual Override"})
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {activeEmergency.slice(0, 6).map((p) => (
                  <div
                    key={p.id}
                    className="h-8 px-2 rounded-lg border border-black bg-white flex items-center gap-1.5 text-[11px] font-extrabold text-black truncate"
                  >
                    <span>{p.icon}</span>
                    <span className="truncate">{p.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {config.mode === "manual" && (
            <div className="rounded-xl border border-black bg-slate-50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-black uppercase text-black">
                  Edit Manual Seasonal Override Pills (Max 15 chars per label)
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setEditBucket("normal")}
                    className={`px-2.5 py-1 rounded-lg border border-black text-[11px] font-black cursor-pointer min-h-0 ${
                      editBucket === "normal" ? "bg-black text-white" : "bg-white text-black"
                    }`}
                  >
                    Normal (6)
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditBucket("emergency")}
                    className={`px-2.5 py-1 rounded-lg border border-black text-[11px] font-black cursor-pointer min-h-0 ${
                      editBucket === "emergency" ? "bg-black text-white" : "bg-white text-black"
                    }`}
                  >
                    Emergency (6)
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {(editBucket === "emergency" ? config.manualEmergency : config.manualNormal)
                  .slice(0, 6)
                  .map((pill, idx) => (
                    <div
                      key={`${editBucket}-${idx}`}
                      className="rounded-lg border border-black bg-white p-2.5 grid grid-cols-[44px_1fr_1fr] gap-2 items-center"
                    >
                      <input
                        type="text"
                        maxLength={4}
                        disabled={!canMutate}
                        value={pill.icon}
                        onChange={(e) => updateManualPill(editBucket, idx, "icon", e.target.value)}
                        className="px-1.5 py-1.5 rounded border border-black text-center text-xs font-bold text-black"
                        aria-label={`Pill ${idx + 1} icon`}
                      />
                      <input
                        type="text"
                        maxLength={15}
                        disabled={!canMutate}
                        value={pill.label}
                        onChange={(e) => updateManualPill(editBucket, idx, "label", e.target.value)}
                        placeholder="Label (<=15 chars)"
                        className="px-2 py-1.5 rounded border border-black text-xs font-bold text-black"
                      />
                      <input
                        type="text"
                        disabled={!canMutate}
                        value={pill.category}
                        onChange={(e) => updateManualPill(editBucket, idx, "category", e.target.value)}
                        placeholder="Category"
                        className="px-2 py-1.5 rounded border border-black text-xs text-black"
                      />
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
