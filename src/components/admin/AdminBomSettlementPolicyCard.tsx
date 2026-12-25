import React, { useEffect, useState } from "react";
import { ShieldCheck, Loader2, Save, Scale, Clock, BellRing, Percent } from "lucide-react";
import { toast } from "sonner";
import {
  BomSettlementConfigClient,
  fetchBomSettlementConfig,
  saveBomSettlementConfig,
} from "@/src/services/bomMerchantService";

interface AdminBomSettlementPolicyCardProps {
  canMutate: boolean;
}

export function AdminBomSettlementPolicyCard({
  canMutate,
}: AdminBomSettlementPolicyCardProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<BomSettlementConfigClient>({
    microDisputeThresholdGbp: 25,
    inspectionWindowHours: 24,
    preStartReadinessHours: 24,
    autoReleaseEnabled: true,
    defaultSupplierCommissionRate: 0.04,
  });

  useEffect(() => {
    let active = true;
    fetchBomSettlementConfig()
      .then((loaded) => {
        if (active) setConfig(loaded);
      })
      .catch(() => {
        // Fallback defaults already populated
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      toast.error("Admin edit permissions required to save settlement policy.");
      return;
    }
    setSaving(true);
    try {
      const saved = await saveBomSettlementConfig({
        microDisputeThresholdGbp: Number(config.microDisputeThresholdGbp),
        inspectionWindowHours: Math.round(Number(config.inspectionWindowHours)),
        preStartReadinessHours: Math.round(Number(config.preStartReadinessHours)),
        autoReleaseEnabled: Boolean(config.autoReleaseEnabled),
        defaultSupplierCommissionRate: Math.max(
          0.01,
          Math.min(0.15, Number(config.defaultSupplierCommissionRate || 0.04))
        ),
      });
      setConfig(saved);
      toast.success(
        `Supply Network settlement policy saved (Micro-dispute cap: £${saved.microDisputeThresholdGbp.toFixed(2)}, Default comm: ${(saved.defaultSupplierCommissionRate * 100).toFixed(1)}%).`
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to save Supply Network settlement policy.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSave}
      className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-5 text-black"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-xs font-black text-black uppercase tracking-wider flex items-center gap-1.5">
            <Scale className="w-4 h-4 text-blue-700" />
            Supply Network BOM Settlement Policy
          </h4>
          <p className="text-xs text-black/75 mt-1">
            Controls fair line-item partial holds, micro-dispute auto-credit threshold, 24h inspection countdown, and pre-start site readiness checks.
          </p>
        </div>
        <button
          type="submit"
          disabled={saving || loading || !canMutate}
          title={!canMutate ? "Mutating admin permissions required" : undefined}
          className="px-3.5 py-2 bg-slate-900 hover:bg-black text-white text-xs font-bold rounded-xl border border-black transition flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          Save Policy
        </button>
      </div>

      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-black/70">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading settlement rules...
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <label className="text-[10px] font-black text-black uppercase flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                Micro-Dispute Cap (£)
              </label>
              <input
                type="number"
                min={5}
                max={150}
                step={1}
                disabled={!canMutate}
                value={config.microDisputeThresholdGbp}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    microDisputeThresholdGbp: Number(e.target.value),
                  }))
                }
                className="w-full px-3 py-2.5 rounded-xl border border-black bg-slate-50 focus:bg-white font-bold font-mono text-sm text-black tabular-nums"
              />
              <p className="text-[10px] text-black/70">
                Lines ≤ £{Number(config.microDisputeThresholdGbp || 25).toFixed(0)} allow 1-tap Refund Without Return.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black text-black uppercase flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-blue-700" />
                Inspection Window (hrs)
              </label>
              <input
                type="number"
                min={6}
                max={72}
                step={1}
                disabled={!canMutate}
                value={config.inspectionWindowHours}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    inspectionWindowHours: Number(e.target.value),
                  }))
                }
                className="w-full px-3 py-2.5 rounded-xl border border-black bg-slate-50 focus:bg-white font-bold font-mono text-sm text-black tabular-nums"
              />
              <p className="text-[10px] text-black/70">
                Post-handover window before undisputed funds release.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black text-black uppercase flex items-center gap-1">
                <BellRing className="w-3.5 h-3.5 text-amber-700" />
                Pre-Start Alert (hrs)
              </label>
              <input
                type="number"
                min={6}
                max={72}
                step={1}
                disabled={!canMutate}
                value={config.preStartReadinessHours}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    preStartReadinessHours: Number(e.target.value),
                  }))
                }
                className="w-full px-3 py-2.5 rounded-xl border border-black bg-slate-50 focus:bg-white font-bold font-mono text-sm text-black tabular-nums"
              />
              <p className="text-[10px] text-black/70">
                Alerts both parties if materials are not on site ahead of start.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black text-black uppercase flex items-center gap-1">
                <Percent className="w-3.5 h-3.5 text-purple-700" />
                Default Supplier Comm (%)
              </label>
              <input
                type="number"
                min={1}
                max={15}
                step={0.5}
                disabled={!canMutate}
                value={Number(((config.defaultSupplierCommissionRate || 0.04) * 100).toFixed(2))}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    defaultSupplierCommissionRate: Math.max(
                      0.01,
                      Math.min(0.15, (Number(e.target.value) || 4) / 100)
                    ),
                  }))
                }
                className="w-full px-3 py-2.5 rounded-xl border border-black bg-slate-50 focus:bg-white font-bold font-mono text-sm text-black tabular-nums"
              />
              <p className="text-[10px] text-black/70">
                Default commission applied to newly onboarded partner merchants (1%–15%).
              </p>
            </div>
          </div>

          <div className="p-3 bg-slate-50 rounded-2xl border border-black flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-black text-black">
                Auto-Release Undisputed Funds After Inspection Window
              </p>
              <p className="text-[11px] text-black/75">
                Releases all undisputed line items automatically at hour {config.inspectionWindowHours} while keeping only disputed lines held.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-bold text-black cursor-pointer shrink-0">
              <input
                type="checkbox"
                disabled={!canMutate}
                checked={config.autoReleaseEnabled}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, autoReleaseEnabled: e.target.checked }))
                }
                className="w-4 h-4 rounded border-black"
              />
              <span>{config.autoReleaseEnabled ? "Enabled" : "Manual Only"}</span>
            </label>
          </div>
        </div>
      )}
    </form>
  );
}
