import React, { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import { Store, ShieldCheck, AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  fetchMagicLinkOrderContext,
  submitMagicLinkFulfillmentAction,
  type MerchantFulfillmentActionInput,
} from "@/src/services/bomMerchantService";
import { MerchantOrderActionCard } from "./MerchantPortal";

export default function MerchantMagicFulfill() {
  const { token } = useParams<{ token: string }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [merchantName, setMerchantName] = useState<string>("");
  const [expiresAt, setExpiresAt] = useState<string>("");
  const [order, setOrder] = useState<Record<string, any> | null>(null);

  const loadOrder = useCallback(async () => {
    if (!token) {
      setError("Missing merchant fulfillment token.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const ctx = await fetchMagicLinkOrderContext(token);
      setMerchantName(ctx.merchantName);
      setExpiresAt(ctx.expiresAt);
      setOrder(ctx.order);
    } catch (err: any) {
      setError(err?.message || "This fulfillment link is invalid or has expired.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadOrder();
  }, [loadOrder]);

  const handleAction = async (_orderId: string, payload: MerchantFulfillmentActionInput) => {
    if (!token) return;
    try {
      const res = await submitMagicLinkFulfillmentAction(token, payload);
      if (res.courierJobPublished) {
        toast.success("Packed & Ready — Category 84 Courier dispatched automatically!");
      } else {
        toast.success("Order status updated and buyer notified.");
      }
      await loadOrder();
    } catch (err: any) {
      toast.error(err?.message || "Unable to complete action.");
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8">
      <div className="max-w-3xl mx-auto space-y-5">
        <div className="rounded-xl border border-black bg-white p-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl border border-black bg-slate-50 flex items-center justify-center">
              <Store className="w-5 h-5 text-black" />
            </div>
            <div>
              <h1 className="text-lg font-black text-black">
                {merchantName || "AnyTrader Merchant Fulfillment"}
              </h1>
              <p className="text-xs text-black/75 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                Zero-Login Secure Order Link · Single-Order Scoped
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadOrder()}
            className="px-3 py-1.5 rounded-lg border border-black bg-white text-black text-xs font-black hover:bg-slate-100 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="rounded-xl border border-black bg-white p-10 flex items-center justify-center">
            <Loader2 className="w-7 h-7 animate-spin text-black" />
          </div>
        ) : error || !order ? (
          <div className="rounded-xl border border-black bg-white p-6 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs text-black">
              <p className="font-black text-sm">Fulfillment Link Unavailable</p>
              <p>{error || "Order not found."}</p>
            </div>
          </div>
        ) : (
          <>
            <MerchantOrderActionCard
              order={order}
              isUrgent={order.prepUrgency === "urgent"}
              onExecuteAction={handleAction}
            />
            {expiresAt && (
              <p className="text-[11px] text-center font-bold text-black/60 tabular-nums">
                Link valid until {new Date(expiresAt).toLocaleString("en-GB")}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
