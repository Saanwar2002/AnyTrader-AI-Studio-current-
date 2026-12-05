import React, { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { getApiUrl } from "@/src/lib/apiUrl";
import { isTrustedStripeOrAppRedirectUrl } from "@/src/lib/billingSubscriptionHelpers";
import { downloadInvoicePDF, type InvoiceData } from "@/src/services/invoiceService";
import { toast } from "sonner";
import {
  AlertTriangle,
  Building2,
  Camera,
  CheckCircle2,
  CreditCard,
  Download,
  FileCheck2,
  Loader2,
  ShieldCheck,
} from "lucide-react";

function formatGbp(val: unknown): string {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return "0.00";
  return num.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PublicSiteVisitInvoicePage() {
  const { invoiceId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const token = (searchParams.get("token") || "").trim();
  const paidFlag = searchParams.get("paid") === "1";
  const cancelledFlag = searchParams.get("cancelled") === "1";
  const mockSessionId = (searchParams.get("mockSessionId") || "").trim();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<any | null>(null);
  const [paying, setPaying] = useState(false);

  const loadInvoice = useCallback(async () => {
    if (!invoiceId || !token) {
      setError("This invoice link is missing its secure verification token.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        getApiUrl(`/api/public/site-visit-invoice/${encodeURIComponent(invoiceId)}?token=${encodeURIComponent(token)}`)
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Unable to load invoice.");
      }
      setInvoice(data);
    } catch (err: any) {
      setError(err?.message || "Invoice could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [invoiceId, token]);

  useEffect(() => {
    loadInvoice();
  }, [loadInvoice]);

  useEffect(() => {
    if (paidFlag) {
      toast.success("Payment received! Thank you for settling your invoice.");
    } else if (cancelledFlag) {
      toast.info("Card checkout was cancelled. You can retry payment anytime below.");
    }
  }, [paidFlag, cancelledFlag]);

  const handlePayNow = async () => {
    if (!invoiceId || !token) return;
    setPaying(true);
    try {
      const res = await fetch(
        getApiUrl(`/api/public/site-visit-invoice/${encodeURIComponent(invoiceId)}/checkout`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Unable to start secure checkout.");
      }
      if (data.mode === "dev_mock" && data.sessionId) {
        const confirmRes = await fetch(
          getApiUrl(`/api/public/site-visit-invoice/${encodeURIComponent(invoiceId)}/mock-confirm`),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token, sessionId: data.sessionId }),
          }
        );
        const confirmData = await confirmRes.json().catch(() => ({}));
        if (!confirmRes.ok) {
          throw new Error(confirmData.error || "Mock payment confirmation failed.");
        }
        toast.success("Test payment confirmed!");
        setSearchParams({ token, paid: "1" });
        await loadInvoice();
        return;
      }
      if (!data.url || !isTrustedStripeOrAppRedirectUrl(data.url)) {
        throw new Error("Blocked untrusted payment redirect URL.");
      }
      window.location.assign(data.url);
    } catch (err: any) {
      toast.error(err?.message || "Could not launch card payment.");
    } finally {
      setPaying(false);
    }
  };

  const handleConfirmMockFromUrl = async () => {
    if (!mockSessionId || !invoiceId || !token) return;
    setPaying(true);
    try {
      const res = await fetch(
        getApiUrl(`/api/public/site-visit-invoice/${encodeURIComponent(invoiceId)}/mock-confirm`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, sessionId: mockSessionId }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not confirm payment.");
      toast.success("Invoice marked as Paid.");
      setSearchParams({ token, paid: "1" });
      await loadInvoice();
    } catch (err: any) {
      toast.error(err?.message || "Confirmation failed.");
    } finally {
      setPaying(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!invoice) return;
    try {
      const pdfModel: InvoiceData = {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        jobId: "",
        jobTitle: invoice.title,
        category: "Site Visit Pro",
        postcode: invoice.clientArea || "UK",
        homeownerId: "",
        homeownerName: invoice.clientName,
        tradespersonId: "",
        tradespersonName: invoice.traderBusinessName,
        tradespersonBusinessName: invoice.traderBusinessName,
        tradespersonVatNumber: invoice.traderVatNumber || "",
        tradespersonPhone: invoice.traderPhone || "",
        tradespersonBankDetails: invoice.tradespersonBankDetails || undefined,
        tier: "pro",
        status: invoice.paid ? "paid" : (invoice.status as InvoiceData["status"]) || "unpaid",
        createdAt: invoice.createdAt,
        dueDate: invoice.dueDate || "",
        laborAmount: invoice.subtotal,
        materialsAmount: 0,
        platformFee: 0,
        subtotal: invoice.subtotal,
        vatAmount: invoice.vatAmount,
        totalAmount: invoice.totalAmount,
        isBrandedPro: true,
        notes: invoice.notes || "",
        source: "site_visit",
        lines: invoice.lines,
        serviceRecord: invoice.serviceRecord || undefined,
      };
      await downloadInvoicePDF(pdfModel);
      toast.success(`Downloaded ${invoice.invoiceNumber}.pdf`);
    } catch (err: any) {
      toast.error(err?.message || "PDF download failed.");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <Loader2 className="w-8 h-8 animate-spin text-black" />
      </div>
    );
  }

  if (error || !invoice) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-black p-6 space-y-3 text-center">
          <AlertTriangle className="w-8 h-8 text-black mx-auto" />
          <h1 className="text-lg font-black text-black">Invoice Unavailable</h1>
          <p className="text-xs font-medium text-black">{error || "This invoice link is no longer valid."}</p>
        </div>
      </div>
    );
  }

  const bank = invoice.tradespersonBankDetails;
  const hasBank = Boolean(bank?.bankName && bank?.sortCode && bank?.accountNumber);

  return (
    <div className="min-h-screen bg-slate-50 py-6 px-3 sm:px-6">
      <div className="max-w-3xl mx-auto space-y-4">
        {/* Dark Branded Header */}
        <header className="bg-slate-900 text-white rounded-2xl border border-white/20 p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>Verified AnyTrader Invoice & Service Record</span>
            </div>
            <h1 className="text-xl sm:text-2xl font-black text-white">
              {invoice.traderBusinessName}
            </h1>
            {invoice.vatRegistered && invoice.traderVatNumber && (
              <p className="text-xs font-bold text-slate-300 tabular-nums">
                UK VAT No: {invoice.traderVatNumber}
              </p>
            )}
          </div>
          <div className="text-left sm:text-right space-y-1 tabular-nums">
            <div className="text-xs font-bold uppercase text-slate-300">{invoice.invoiceNumber}</div>
            <div className="text-2xl font-black text-white">£{formatGbp(invoice.totalAmount)}</div>
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-black uppercase border ${
                invoice.paid
                  ? "bg-emerald-500/20 text-emerald-200 border-emerald-400/40"
                  : "bg-amber-500/20 text-amber-200 border-amber-400/40"
              }`}
            >
              {invoice.paid ? <CheckCircle2 className="w-3.5 h-3.5" /> : null}
              {invoice.paid ? "PAID IN FULL" : `BALANCE DUE: £${formatGbp(invoice.remainingAmount)}`}
            </span>
          </div>
        </header>

        {/* Primary Payment & PDF Action Card */}
        <div className="bg-white rounded-2xl border border-black p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs text-black">
            <p className="font-black text-sm text-black">{invoice.title}</p>
            <p className="font-medium text-black">
              Billed to: <strong>{invoice.clientName}</strong>
              {invoice.clientArea ? ` (${invoice.clientArea})` : ""}
              {invoice.dueDate ? ` • Due ${String(invoice.dueDate).slice(0, 10)}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-white hover:bg-slate-100 text-black text-xs font-black flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              Download PDF
            </button>
            {!invoice.paid && invoice.canPayOnline && (
              <button
                type="button"
                disabled={paying}
                onClick={mockSessionId ? handleConfirmMockFromUrl : handlePayNow}
                className="min-h-[44px] px-5 py-2 rounded-xl border border-black bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {paying ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
                {paying
                  ? "Redirecting..."
                  : `Pay £${formatGbp(invoice.remainingAmount)} Online`}
              </button>
            )}
          </div>
        </div>

        {/* Itemized Line Items */}
        <div className="bg-white rounded-2xl border border-black overflow-hidden">
          <div className="bg-slate-900 text-white px-4 py-2.5 grid grid-cols-12 text-[11px] font-black uppercase">
            <div className="col-span-6">Description</div>
            <div className="col-span-2 text-right">Qty</div>
            <div className="col-span-2 text-right">VAT</div>
            <div className="col-span-2 text-right">Amount</div>
          </div>
          <div className="divide-y divide-black/15">
            {(invoice.lines && invoice.lines.length > 0 ? invoice.lines : invoice.items || []).map(
              (line: any, idx: number) => (
                <div
                  key={idx}
                  className="px-4 py-3 grid grid-cols-12 items-center text-xs font-medium text-black tabular-nums"
                >
                  <div className="col-span-6 font-bold text-black">{line.description}</div>
                  <div className="col-span-2 text-right">
                    {line.quantity ? `${line.quantity} ${line.unit || ""}` : "1"}
                  </div>
                  <div className="col-span-2 text-right">{Number(line.vatRate || 0)}%</div>
                  <div className="col-span-2 text-right font-black">
                    £{formatGbp(line.lineSubtotal ?? line.amount ?? 0)}
                  </div>
                </div>
              )
            )}
          </div>
          <div className="bg-slate-50 border-t border-black p-4 space-y-1 text-xs tabular-nums">
            <div className="flex justify-between font-bold text-black">
              <span>Subtotal</span>
              <span>£{formatGbp(invoice.subtotal)}</span>
            </div>
            {invoice.vatAmount > 0 && (
              <div className="flex justify-between font-bold text-black">
                <span>UK VAT</span>
                <span>£{formatGbp(invoice.vatAmount)}</span>
              </div>
            )}
            {invoice.amountPaid > 0 && (
              <div className="flex justify-between font-bold text-emerald-800">
                <span>Paid to Date</span>
                <span>-£{formatGbp(invoice.amountPaid)}</span>
              </div>
            )}
            <div className="flex justify-between text-base font-black text-black pt-1 border-t border-black/20">
              <span>{invoice.paid ? "Total Paid" : "Balance Due"}</span>
              <span>£{formatGbp(invoice.paid ? invoice.totalAmount : invoice.remainingAmount)}</span>
            </div>
          </div>
        </div>

        {/* Verified Service Record & Customer Sign-Off */}
        {invoice.serviceRecord && (
          <div className="bg-white rounded-2xl border border-black p-5 space-y-3">
            <div className="flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-black" />
              <h2 className="text-sm font-black text-black">Verified Site Visit Service Record</h2>
            </div>
            <p className="text-xs font-medium text-black leading-relaxed whitespace-pre-wrap">
              {invoice.serviceRecord.workSummary}
            </p>
            {Array.isArray(invoice.serviceRecord.photos) && invoice.serviceRecord.photos.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-black text-black">
                  <Camera className="w-3.5 h-3.5" />
                  Evidence Photos ({invoice.serviceRecord.photos.length})
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {invoice.serviceRecord.photos.map((p: any, idx: number) =>
                    p.downloadUrl ? (
                      <div key={idx} className="rounded-xl border border-black overflow-hidden bg-slate-50">
                        <img
                          src={p.downloadUrl}
                          alt={p.caption || p.kind}
                          className="w-full h-28 object-cover border-b border-black"
                        />
                        <div className="p-2 text-[11px] font-bold text-black truncate">
                          {p.kind?.toUpperCase()} {p.caption ? `• ${p.caption}` : ""}
                        </div>
                      </div>
                    ) : null
                  )}
                </div>
              </div>
            )}
            {invoice.serviceRecord.signature?.signerName && (
              <div className="bg-slate-50 rounded-xl border border-black p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-black space-y-0.5">
                  <p className="font-black">Customer Sign-Off: {invoice.serviceRecord.signature.signerName}</p>
                  {invoice.serviceRecord.signature.signedAt && (
                    <p className="font-medium tabular-nums">
                      Signed {new Date(invoice.serviceRecord.signature.signedAt).toLocaleString("en-GB")}
                    </p>
                  )}
                </div>
                {invoice.serviceRecord.signature.downloadUrl && (
                  <img
                    src={invoice.serviceRecord.signature.downloadUrl}
                    alt="Customer signature"
                    className="h-14 max-w-[200px] bg-white rounded-lg border border-black p-1 object-contain"
                  />
                )}
              </div>
            )}
          </div>
        )}

        {/* Direct Bank Transfer Details (if configured) */}
        {hasBank && !invoice.paid && (
          <div className="bg-white rounded-2xl border border-black p-5 space-y-2">
            <div className="flex items-center gap-2 text-sm font-black text-black">
              <Building2 className="w-4 h-4" />
              Pay via Direct Bank Transfer (BACS / Faster Payments)
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-black tabular-nums">
              <div><span className="font-bold">Bank:</span> {bank.bankName}</div>
              <div><span className="font-bold">Sort Code:</span> {bank.sortCode}</div>
              <div><span className="font-bold">Account No:</span> {bank.accountNumber}</div>
              <div><span className="font-bold">Reference:</span> {invoice.invoiceNumber}</div>
            </div>
          </div>
        )}

        {invoice.notes && (
          <p className="text-xs font-medium text-black text-center px-2">{invoice.notes}</p>
        )}
      </div>
    </div>
  );
}
