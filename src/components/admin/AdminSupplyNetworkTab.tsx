import React, { useCallback, useEffect, useState } from "react";
import {
  Store,
  Scale,
  AlertTriangle,
  Banknote,
  Radio,
  RefreshCw,
  Loader2,
  CheckCircle2,
  XCircle,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/src/components/AuthProvider";
import { AdminBomSettlementPolicyCard } from "./AdminBomSettlementPolicyCard";
import { AdminPartnerMerchantsTab } from "./AdminPartnerMerchantsTab";
import {
  resolveBomLineDispute,
  type TradeMerchantClientRecord,
} from "@/src/services/bomMerchantService";

interface AdminSupplyNetworkTabProps {
  canMutate: boolean;
  onBadgeCountChange?: (count: number) => void;
}

type SupplySubTab = "merchants" | "policy" | "disputes" | "payouts" | "rfqs";

export function AdminSupplyNetworkTab({
  canMutate,
  onBadgeCountChange,
}: AdminSupplyNetworkTabProps) {
  const { user } = useAuth();
  const [subTab, setSubTab] = useState<SupplySubTab>("merchants");
  const [loadingOps, setLoadingOps] = useState(true);
  const [disputes, setDisputes] = useState<any[]>([]);
  const [payouts, setPayouts] = useState<any[]>([]);
  const [rfqs, setRfqs] = useState<any[]>([]);
  const [pendingMerchantsCount, setPendingMerchantsCount] = useState(0);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const loadOperations = useCallback(async () => {
    if (!user) return;
    setLoadingOps(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/bom/operations", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || "Failed to load Supply Network operations");
      }
      const data = await res.json();
      setDisputes(Array.isArray(data.disputes) ? data.disputes : []);
      setPayouts(Array.isArray(data.payouts) ? data.payouts : []);
      setRfqs(Array.isArray(data.rfqs) ? data.rfqs : []);
    } catch (err: any) {
      toast.error(err?.message || "Failed to load Supply Network feed");
    } finally {
      setLoadingOps(false);
    }
  }, [user]);

  useEffect(() => {
    void loadOperations();
  }, [loadOperations]);

  const openDisputesCount = disputes.filter((d) => d.status === "open").length;
  const openRfqsCount = rfqs.filter((r) => r.status === "open").length;

  useEffect(() => {
    onBadgeCountChange?.(pendingMerchantsCount + openDisputesCount);
  }, [pendingMerchantsCount, openDisputesCount, onBadgeCountChange]);

  const handleMerchantsLoaded = useCallback((list: TradeMerchantClientRecord[]) => {
    setPendingMerchantsCount(
      list.filter((m) => m.status === "pending_verification").length
    );
  }, []);

  const handleResolveLineDispute = async (
    dispute: any,
    resolution: "refund_without_return" | "free_replacement" | "dismiss_and_release"
  ) => {
    if (!canMutate) {
      toast.error("Mutating admin permissions required to resolve BOM line disputes.");
      return;
    }
    setResolvingId(dispute.id);
    try {
      await resolveBomLineDispute(dispute.id, {
        resolution,
        note: `Resolved via Supply Network Admin (${resolution.replace(/_/g, " ")})`,
      });
      toast.success("BOM line dispute resolved.");
      await loadOperations();
    } catch (err: any) {
      toast.error(err?.message || "Failed to resolve BOM line dispute.");
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="p-5 sm:p-6 space-y-5 text-black">
      <div className="bg-white rounded-2xl border border-black p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl border border-black bg-slate-50 flex items-center justify-center">
            <Store className="w-5 h-5 text-black" />
          </div>
          <div>
            <h2 className="text-lg font-black text-black">
              AnyTrader Supply Network Command Center
            </h2>
            <p className="text-xs text-black/75">
              Manage local partner merchants, settlement policy &amp; supplier commissions, BOM line disputes, Connect payouts, and live 15-minute RFQs.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadOperations()}
          disabled={loadingOps}
          className="px-3.5 py-2 rounded-xl border border-black bg-white hover:bg-slate-100 text-xs font-black text-black flex items-center gap-1.5 cursor-pointer min-h-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingOps ? "animate-spin" : ""}`} />
          Refresh Operations
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-black p-3.5">
          <p className="text-[10px] font-black uppercase text-black/70">Pending Merchants</p>
          <p className="text-xl font-black text-black mt-1 tabular-nums">{pendingMerchantsCount}</p>
        </div>
        <div className="bg-white rounded-xl border border-black p-3.5">
          <p className="text-[10px] font-black uppercase text-black/70">Open BOM Disputes</p>
          <p className="text-xl font-black text-black mt-1 tabular-nums">{openDisputesCount}</p>
        </div>
        <div className="bg-white rounded-xl border border-black p-3.5">
          <p className="text-[10px] font-black uppercase text-black/70">Live 15m RFQs</p>
          <p className="text-xl font-black text-black mt-1 tabular-nums">{openRfqsCount}</p>
        </div>
        <div className="bg-white rounded-xl border border-black p-3.5">
          <p className="text-[10px] font-black uppercase text-black/70">Recorded Payouts</p>
          <p className="text-xl font-black text-black mt-1 tabular-nums">{payouts.length}</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {(
          [
            {
              id: "merchants" as SupplySubTab,
              label: "Partner Merchants",
              icon: <Store className="w-3.5 h-3.5" />,
              badge: pendingMerchantsCount,
            },
            {
              id: "policy" as SupplySubTab,
              label: "Settlement Policy & Comm",
              icon: <Scale className="w-3.5 h-3.5" />,
              badge: 0,
            },
            {
              id: "disputes" as SupplySubTab,
              label: "BOM Line Disputes",
              icon: <AlertTriangle className="w-3.5 h-3.5" />,
              badge: openDisputesCount,
            },
            {
              id: "payouts" as SupplySubTab,
              label: "Merchant Payouts",
              icon: <Banknote className="w-3.5 h-3.5" />,
              badge: 0,
            },
            {
              id: "rfqs" as SupplySubTab,
              label: "Live 15m RFQs",
              icon: <Radio className="w-3.5 h-3.5" />,
              badge: openRfqsCount,
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`px-3.5 py-2 rounded-xl border border-black text-xs font-black flex items-center gap-1.5 cursor-pointer min-h-0 ${
              subTab === tab.id
                ? "bg-black text-white"
                : "bg-white text-black hover:bg-slate-100"
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-black tabular-nums">
                {tab.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {subTab === "merchants" && (
        <AdminPartnerMerchantsTab
          canMutate={canMutate}
          onMerchantsLoaded={handleMerchantsLoaded}
        />
      )}

      {subTab === "policy" && <AdminBomSettlementPolicyCard canMutate={canMutate} />}

      {subTab === "disputes" && (
        <div className="bg-white rounded-2xl border border-black p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-black uppercase text-black">
              BOM Line-Item Disputes ({disputes.length})
            </h3>
            <span className="text-xs font-bold text-black/70">
              {openDisputesCount} open · fair line-only escrow hold
            </span>
          </div>
          {loadingOps ? (
            <div className="py-6 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-black" />
            </div>
          ) : disputes.length === 0 ? (
            <div className="rounded-xl border border-black bg-slate-50 p-5 text-xs font-bold text-black/75">
              No Supply Network BOM line disputes recorded.
            </div>
          ) : (
            <div className="space-y-2.5">
              {disputes.map((d) => (
                <div
                  key={d.id}
                  className="rounded-xl border border-black bg-slate-50 p-4 flex flex-wrap items-start justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-black text-black">
                        {d.itemName || d.itemId || "BOM Line Item"}
                      </span>
                      <span className="px-2 py-0.5 rounded border border-black bg-white text-[10px] font-black uppercase text-black">
                        {String(d.status || "open").replace(/_/g, " ")}
                      </span>
                      <span className="text-xs font-black text-black tabular-nums">
                        Held: £{Number(d.disputedAmountGbp || 0).toFixed(2)}
                      </span>
                    </div>
                    <p className="text-xs text-black/80">
                      Reason: <span className="font-bold">{String(d.reason || "issue").replace(/_/g, " ")}</span> — {d.description || "No details"}
                    </p>
                    <p className="text-[11px] text-black/65">
                      Order: {d.orderId || "N/A"} · Merchant: {d.merchantName || d.merchantId || "Unknown"}
                    </p>
                  </div>

                  {d.status === "open" && canMutate && (
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={resolvingId === d.id}
                        onClick={() => void handleResolveLineDispute(d, "refund_without_return")}
                        className="px-2.5 py-1.5 rounded-lg border border-black bg-emerald-600 text-white text-[11px] font-black hover:bg-emerald-700 flex items-center gap-1 cursor-pointer disabled:opacity-50 min-h-0"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Refund Line
                      </button>
                      <button
                        type="button"
                        disabled={resolvingId === d.id}
                        onClick={() => void handleResolveLineDispute(d, "free_replacement")}
                        className="px-2.5 py-1.5 rounded-lg border border-black bg-blue-600 text-white text-[11px] font-black hover:bg-blue-700 flex items-center gap-1 cursor-pointer disabled:opacity-50 min-h-0"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        Free Replace
                      </button>
                      <button
                        type="button"
                        disabled={resolvingId === d.id}
                        onClick={() => void handleResolveLineDispute(d, "dismiss_and_release")}
                        className="px-2.5 py-1.5 rounded-lg border border-black bg-white text-black text-[11px] font-black hover:bg-slate-200 flex items-center gap-1 cursor-pointer disabled:opacity-50 min-h-0"
                      >
                        <XCircle className="w-3 h-3" />
                        Dismiss &amp; Release
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "payouts" && (
        <div className="bg-white rounded-2xl border border-black p-5 space-y-3">
          <h3 className="text-sm font-black uppercase text-black">
            Merchant Payouts Ledger ({payouts.length})
          </h3>
          {loadingOps ? (
            <div className="py-6 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-black" />
            </div>
          ) : payouts.length === 0 ? (
            <div className="rounded-xl border border-black bg-slate-50 p-5 text-xs font-bold text-black/75">
              No partner merchant payouts recorded yet.
            </div>
          ) : (
            <div className="space-y-2">
              {payouts.map((p) => (
                <div
                  key={p.id}
                  className="rounded-xl border border-black bg-slate-50 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <p className="font-black text-black">
                      {p.merchantName || p.merchantId || "Partner Merchant"} · Order {p.orderId || p.id}
                    </p>
                    <p className="text-black/75 tabular-nums">
                      Gross £{Number(p.grossAmountGbp || 0).toFixed(2)} · Comm £
                      {Number(p.platformCommissionGbp || 0).toFixed(2)} · Net £
                      {Number(p.netPayoutGbp || 0).toFixed(2)}
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg border border-black bg-white font-black uppercase text-[10px] text-black">
                    {String(p.payoutStatus || "pending").replace(/_/g, " ")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "rfqs" && (
        <div className="bg-white rounded-2xl border border-black p-5 space-y-3">
          <h3 className="text-sm font-black uppercase text-black">
            Live 15-Minute Auto-RFQs ({rfqs.length})
          </h3>
          {loadingOps ? (
            <div className="py-6 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-black" />
            </div>
          ) : rfqs.length === 0 ? (
            <div className="rounded-xl border border-black bg-slate-50 p-5 text-xs font-bold text-black/75">
              No local BOM RFQs broadcast yet.
            </div>
          ) : (
            <div className="space-y-2">
              {rfqs.map((r) => (
                <div
                  key={r.id}
                  className="rounded-xl border border-black bg-slate-50 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <p className="font-black text-black">
                      RFQ {r.id.slice(0, 8)} · Job {r.jobId || "N/A"} ({r.postcode || "UK"})
                    </p>
                    <p className="text-black/75">
                      Invited: {Array.isArray(r.invitedMerchantIds) ? r.invitedMerchantIds.length : 0} branch(es) · Quotes received: {Array.isArray(r.quotes) ? r.quotes.length : 0} · Urgency: {r.prepUrgency || "standard"}
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg border border-black bg-white font-black uppercase text-[10px] text-black">
                    {String(r.status || "open").replace(/_/g, " ")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
