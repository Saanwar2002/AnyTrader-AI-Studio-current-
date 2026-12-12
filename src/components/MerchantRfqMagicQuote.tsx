import React, { useEffect, useState, useCallback } from "react";
import { useParams } from "react-router-dom";
import {
  Store,
  ShieldCheck,
  AlertTriangle,
  Loader2,
  RefreshCw,
  Clock,
  CheckCircle2,
  Send,
  BellRing,
} from "lucide-react";
import { toast } from "sonner";
import {
  fetchRfqMagicLinkContext,
  submitRfqMagicLinkQuote,
} from "@/src/services/bomMerchantService";

function formatRemaining(iso?: string | null): string {
  if (!iso) return "Open";
  const diffMs = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(diffMs)) return "Open";
  if (diffMs <= 0) return "Window elapsed (still accepting refresh quotes)";
  const mins = Math.ceil(diffMs / 60000);
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return hrs > 0 ? `${hrs}h ${rem}m remaining` : `${mins}m remaining`;
}

export default function MerchantRfqMagicQuote() {
  const { token } = useParams<{ token: string }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [merchantName, setMerchantName] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [rfq, setRfq] = useState<Record<string, any> | null>(null);
  const [existingQuote, setExistingQuote] = useState<Record<string, any> | null>(null);

  const [confirmedBasketTotal, setConfirmedBasketTotal] = useState("");
  const [stockStatus, setStockStatus] = useState<
    "all_in_stock" | "partial_stock" | "substitutes_proposed"
  >("all_in_stock");
  const [prepEtaMinutes, setPrepEtaMinutes] = useState("150");
  const [priceValidMinutes, setPriceValidMinutes] = useState("240");
  const [substituteNotes, setSubstituteNotes] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const loadRfq = useCallback(async () => {
    if (!token) {
      setError("Missing RFQ quote token.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const ctx = await fetchRfqMagicLinkContext(token);
      setMerchantName(ctx.merchantName);
      setExpiresAt(ctx.expiresAt);
      setRfq(ctx.rfq);
      setExistingQuote(ctx.existingQuote || null);

      const defaultTotal =
        ctx.existingQuote?.confirmedBasketTotalGbp ?? ctx.rfq?.estimatedSubtotalGbp ?? 0;
      setConfirmedBasketTotal(Number(defaultTotal || 0).toFixed(2));
      if (ctx.existingQuote?.stockStatus) {
        setStockStatus(ctx.existingQuote.stockStatus);
      }
      setPrepEtaMinutes(
        String(
          ctx.existingQuote?.prepEtaMinutes ??
            (ctx.rfq?.prepUrgency === "urgent" ? 45 : 150)
        )
      );
      if (ctx.existingQuote?.substituteNotes) {
        setSubstituteNotes(String(ctx.existingQuote.substituteNotes));
      }
      if (ctx.existingQuote?.notes) {
        setNotes(String(ctx.existingQuote.notes));
      }
    } catch (err: any) {
      setError(err?.message || "This RFQ quote link is invalid or has expired.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadRfq();
  }, [loadRfq]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    const totalNum = parseFloat(confirmedBasketTotal);
    if (!Number.isFinite(totalNum) || totalNum <= 0) {
      toast.error("Enter a valid confirmed basket total ex-VAT (£).");
      return;
    }
    setSubmitting(true);
    try {
      await submitRfqMagicLinkQuote(token, {
        confirmedBasketTotalGbp: totalNum,
        stockStatus,
        prepEtaMinutes: Math.max(15, Math.min(720, Number(prepEtaMinutes) || 150)),
        priceValidMinutes: Math.max(30, Math.min(1440, Number(priceValidMinutes) || 240)),
        substituteNotes: substituteNotes.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      toast.success("Confirmed live quote sent to buyer!");
      await loadRfq();
    } catch (err: any) {
      toast.error(err?.message || "Failed to submit live quote.");
    } finally {
      setSubmitting(false);
    }
  };

  const items: any[] = Array.isArray(rfq?.items) ? rfq.items : [];
  const isUrgent = rfq?.prepUrgency === "urgent";
  const isAwarded = rfq?.status === "awarded";

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* Top Merchant Header */}
        <div className="rounded-xl border border-black bg-white p-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl border border-black bg-slate-50 flex items-center justify-center">
              <Store className="w-5 h-5 text-black" />
            </div>
            <div>
              <h1 className="text-lg font-black text-black">
                {merchantName || "AnyTrader Live BOM Quote"}
              </h1>
              <p className="text-xs text-black/75 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                Zero-Login Local Auto-RFQ Link · Single-Quote Scoped
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadRfq()}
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
        ) : error || !rfq ? (
          <div className="rounded-xl border border-black bg-white p-6 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs text-black">
              <p className="font-black text-sm">Quote Link Unavailable</p>
              <p>{error || "RFQ request not found."}</p>
            </div>
          </div>
        ) : (
          <>
            {/* RFQ Summary & BOM Line Items */}
            <div
              className={`rounded-xl border border-black p-5 space-y-4 ${
                isUrgent ? "bg-red-50/70" : "bg-white"
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {isUrgent && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-600 text-white text-[11px] font-black uppercase tracking-wider">
                        <BellRing className="w-3 h-3" />
                        URGENT PRIORITY RFQ
                      </span>
                    )}
                    <span className="text-xs font-black uppercase tracking-wider text-black">
                      {rfq.category || "Materials BOM"}
                    </span>
                    <span className="text-xs font-bold text-black/70">
                      · Postcode {rfq.postcode || "Local"}
                    </span>
                  </div>
                  <h2 className="text-base font-black text-black">
                    {rfq.jobTitle || "Local Trade Bill of Materials"}
                  </h2>
                  {rfq.notes && (
                    <p className="text-xs text-black/80">Buyer note: {rfq.notes}</p>
                  )}
                </div>

                <div className="text-right tabular-nums">
                  <p className="text-[11px] font-bold text-black/70 uppercase">
                    Guide Subtotal (Ex-VAT)
                  </p>
                  <p className="text-lg font-black text-black">
                    £{Number(rfq.estimatedSubtotalGbp || 0).toFixed(2)}
                  </p>
                  <p className="text-xs font-bold text-black flex items-center justify-end gap-1 mt-0.5">
                    <Clock className="w-3.5 h-3.5" />
                    {formatRemaining(rfq.quoteDeadlineAt)}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-black bg-white overflow-hidden">
                <div className="px-3 py-2 bg-slate-50 border-b border-black flex items-center justify-between">
                  <span className="text-xs font-black text-black uppercase tracking-wider">
                    Requested Materials ({items.length} {items.length === 1 ? "line" : "lines"})
                  </span>
                  <span className="text-xs font-bold text-black/75">
                    Fulfillment: {String(rfq.fulfillmentType || "trader_collect").replace(/_/g, " ")}
                  </span>
                </div>
                <div className="divide-y divide-black/15">
                  {items.map((item, idx) => (
                    <div
                      key={item.id || idx}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-xs text-black"
                    >
                      <div className="min-w-0">
                        <p className="font-bold truncate">{item.name}</p>
                        <p className="text-black/70">
                          SKU: {item.sku || "Standard Trade"} · {item.category || "Materials"}
                        </p>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <p className="font-black">
                          {item.quantity} × {item.unit || "unit"}
                        </p>
                        <p className="text-black/70">
                          Est. £{Number(item.unitCost || 0).toFixed(2)} ea
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Existing Quote Confirmation Banner */}
            {existingQuote && (
              <div className="rounded-xl border border-black bg-emerald-50 p-4 flex items-start gap-3 text-xs text-black">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <div className="space-y-0.5 tabular-nums">
                  <p className="font-black text-sm">
                    Live Quote Submitted — £
                    {Number(existingQuote.confirmedBasketTotalGbp || 0).toFixed(2)} ex-VAT (£
                    {Number(existingQuote.totalIncVatGbp || 0).toFixed(2)} inc. VAT)
                  </p>
                  <p>
                    Stock: <strong>{String(existingQuote.stockStatus || "").replace(/_/g, " ")}</strong> ·
                    Prep ETA: <strong>{existingQuote.prepEtaMinutes} mins</strong> · Price valid until{" "}
                    <strong>
                      {existingQuote.priceValidUntil
                        ? new Date(existingQuote.priceValidUntil).toLocaleString("en-GB")
                        : "4h"}
                    </strong>
                  </p>
                  {!isAwarded && (
                    <p className="text-black/75">
                      You can revise or refresh your confirmed price below until the buyer awards this RFQ.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Submit / Update Live Quote Form */}
            {isAwarded ? (
              <div className="rounded-xl border border-black bg-white p-5 text-xs text-black font-bold">
                This RFQ has already been awarded to a winning supplier. Thank you for quoting!
              </div>
            ) : (
              <form
                onSubmit={handleSubmit}
                className="rounded-xl border border-black bg-white p-5 space-y-4"
              >
                <div>
                  <h3 className="text-sm font-black text-black uppercase tracking-wider">
                    {existingQuote ? "Update / Refresh Confirmed Live Quote" : "Submit Confirmed Live Quote"}
                  </h3>
                  <p className="text-xs text-black/75 mt-0.5">
                    Enter your confirmed trade counter basket price (ex-VAT), live stock status, and realistic packing time.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-black text-black mb-1">
                      Confirmed Basket Total (Ex-VAT £)
                    </label>
                    <input
                      type="number"
                      required
                      min="0.50"
                      step="0.01"
                      value={confirmedBasketTotal}
                      onChange={(e) => setConfirmedBasketTotal(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm font-black text-black tabular-nums"
                    />
                    <p className="text-[11px] text-black/65 mt-0.5 tabular-nums">
                      Inc. 20% VAT: £
                      {((parseFloat(confirmedBasketTotal) || 0) * 1.2).toFixed(2)}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-black text-black mb-1">
                      Live Branch Stock Status
                    </label>
                    <select
                      value={stockStatus}
                      onChange={(e) => setStockStatus(e.target.value as any)}
                      className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm font-bold text-black"
                    >
                      <option value="all_in_stock">All Items In Stock Now</option>
                      <option value="partial_stock">Partial Stock (Backorder Note)</option>
                      <option value="substitutes_proposed">Equivalent Substitutes Available</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-black text-black mb-1">
                      Estimated Counter Prep ETA (Minutes)
                    </label>
                    <input
                      type="number"
                      required
                      min="15"
                      max="720"
                      value={prepEtaMinutes}
                      onChange={(e) => setPrepEtaMinutes(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm font-bold text-black tabular-nums"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-black text-black mb-1">
                      Price Valid Window (Minutes)
                    </label>
                    <select
                      value={priceValidMinutes}
                      onChange={(e) => setPriceValidMinutes(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm font-bold text-black"
                    >
                      <option value="60">1 Hour</option>
                      <option value="120">2 Hours</option>
                      <option value="240">4 Hours (Standard)</option>
                      <option value="480">8 Hours (Same Working Day)</option>
                      <option value="1440">24 Hours</option>
                    </select>
                  </div>
                </div>

                {stockStatus !== "all_in_stock" && (
                  <div>
                    <label className="block text-xs font-black text-black mb-1">
                      Substitute / Backorder Details
                    </label>
                    <input
                      type="text"
                      value={substituteNotes}
                      onChange={(e) => setSubstituteNotes(e.target.value)}
                      placeholder="e.g. Swapped Brand A elbow for identical WRAS-approved Brand B in stock"
                      className="w-full px-3 py-2 rounded-lg border border-black bg-white text-xs text-black"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-black text-black mb-1">
                    Counter / Collection Notes (Optional)
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g. Ready at Trade Yard Gate 2 — forklift offload available"
                    className="w-full px-3 py-2 rounded-lg border border-black bg-white text-xs text-black"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded-lg border border-black bg-black text-white text-sm font-black hover:bg-slate-800 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                  {existingQuote ? "Update Confirmed Live Quote" : "Send Confirmed Live Quote to Buyer"}
                </button>
              </form>
            )}

            {expiresAt && (
              <p className="text-[11px] text-center font-bold text-black/60 tabular-nums">
                Secure link expires {new Date(expiresAt).toLocaleString("en-GB")}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
