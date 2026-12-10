import React, { useCallback, useEffect, useState } from "react";
import { auth } from "@/src/firebase";
import { getApiUrl } from "@/src/lib/apiUrl";
import { sanitizeExternalUrl } from "@/src/lib/safeExternalUrl";
import { toast } from "sonner";
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Link2,
  Loader2,
  RefreshCw,
  Unlink,
  AlertTriangle,
} from "lucide-react";

interface SiteVisitAccountingPanelProps {
  businessId: string;
  invoices: any[];
  onRefreshParent: () => Promise<void>;
}

interface XeroStatus {
  configured: boolean;
  connected: boolean;
  tenantName: string | null;
  tenantId: string | null;
  connectedAt: string | null;
  lastSyncedAt: string | null;
  callbackUrl: string;
  recentEvents: any[];
}

function formatGbp(val: unknown): string {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return "0.00";
  return num.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const SiteVisitAccountingPanel: React.FC<SiteVisitAccountingPanelProps> = ({
  businessId,
  invoices,
  onRefreshParent,
}) => {
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [exportingCsv, setExportingCsv] = useState(false);
  const [vatSummary, setVatSummary] = useState<{
    invoiceCount: number;
    netSalesGbp: number;
    outputVatGbp: number;
    grossSalesGbp: number;
    paidTotalGbp: number;
    outstandingTotalGbp: number;
  } | null>(null);

  const [xeroStatus, setXeroStatus] = useState<XeroStatus | null>(null);
  const [loadingXero, setLoadingXero] = useState(true);
  const [connectingXero, setConnectingXero] = useState(false);
  const [syncingInvoiceId, setSyncingInvoiceId] = useState<string | null>(null);
  const [blockedXeroAuthUrl, setBlockedXeroAuthUrl] = useState<string | null>(null);
  const [copiedXeroLink, setCopiedXeroLink] = useState(false);

  const authedFetch = useCallback(async (path: string, init?: RequestInit) => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error("Please sign in again.");
    const res = await fetch(getApiUrl(path), {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(init?.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
    return data;
  }, []);

  const loadXeroStatus = useCallback(async () => {
    setLoadingXero(true);
    try {
      const qs = businessId ? `?businessId=${encodeURIComponent(businessId)}` : "";
      const data = await authedFetch(`/api/site-visit/integrations/xero/status${qs}`);
      setXeroStatus(data);
      if (data?.connected) {
        setBlockedXeroAuthUrl(null);
      }
    } catch (err: any) {
      toast.error(err?.message || "Could not load Xero integration status.");
    } finally {
      setLoadingXero(false);
    }
  }, [authedFetch, businessId]);

  useEffect(() => {
    loadXeroStatus();
  }, [loadXeroStatus]);

  // Listen for Xero OAuth popup postMessage completion
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const origin = event.origin || "";
      let configuredApiOrigin = "";
      try {
        configuredApiOrigin = new URL(getApiUrl("/api/site-visit/integrations/xero/callback"), window.location.origin).origin;
      } catch {
        configuredApiOrigin = "";
      }
      const trusted =
        origin === window.location.origin ||
        (configuredApiOrigin !== "" && origin === configuredApiOrigin);
      if (!trusted) return;
      if (event.data?.type === "XERO_OAUTH_SUCCESS") {
        setBlockedXeroAuthUrl(null);
        toast.success(`Connected Xero organisation: ${event.data.tenantName || "Xero"}`);
        loadXeroStatus();
      } else if (event.data?.type === "XERO_OAUTH_ERROR") {
        toast.error(event.data.error || "Xero connection did not complete.");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [loadXeroStatus]);

  const handleExportCsv = async () => {
    setExportingCsv(true);
    try {
      const params = new URLSearchParams();
      if (businessId) params.set("businessId", businessId);
      if (fromDate) params.set("fromDate", fromDate);
      if (toDate) params.set("toDate", toDate);
      const res = await authedFetch(`/api/site-visit/accounting/export-csv?${params.toString()}`);
      setVatSummary(res.summary || null);

      const blob = new Blob([res.csv || ""], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = res.filename || "anytrader-vat-accounting.csv";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success(`Exported ${res.summary?.invoiceCount ?? 0} invoices to CSV.`);
    } catch (err: any) {
      toast.error(err?.message || "Could not generate VAT & accounting CSV.");
    } finally {
      setExportingCsv(false);
    }
  };

  const handleConnectXero = async () => {
    setConnectingXero(true);
    setBlockedXeroAuthUrl(null);
    setCopiedXeroLink(false);
    try {
      const qs = businessId ? `?businessId=${encodeURIComponent(businessId)}` : "";
      const { url } = await authedFetch(`/api/site-visit/integrations/xero/auth-url${qs}`);
      const safeUrl = sanitizeExternalUrl(url, { allowLocalhostHttp: false, allowBlob: false });
      const isTrustedXeroHost = safeUrl ? new URL(safeUrl).hostname === "login.xero.com" : false;
      if (!safeUrl || !isTrustedXeroHost) {
        toast.error("Invalid Xero authorization URL returned by server.");
        return;
      }
      const popup = window.open(safeUrl, "xero_oauth_popup", "width=620,height=720");
      if (!popup || popup.closed) {
        setBlockedXeroAuthUrl(safeUrl);
        toast.info("Popup blocked — use the direct Xero sign-in link below to finish connecting.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Could not start Xero OAuth flow.");
    } finally {
      setConnectingXero(false);
    }
  };

  const handleCopyBlockedXeroUrl = async () => {
    if (!blockedXeroAuthUrl) return;
    try {
      await navigator.clipboard.writeText(blockedXeroAuthUrl);
      setCopiedXeroLink(true);
      toast.success("Xero authorization link copied! Open it in a new browser tab to connect.");
      setTimeout(() => setCopiedXeroLink(false), 3000);
    } catch {
      toast.error("Could not copy link automatically. Please click Open Xero Sign-In instead.");
    }
  };

  const handleDisconnectXero = async () => {
    try {
      await authedFetch("/api/site-visit/integrations/xero/disconnect", {
        method: "POST",
        body: JSON.stringify({ businessId }),
      });
      toast.success("Xero organisation disconnected.");
      loadXeroStatus();
    } catch (err: any) {
      toast.error(err?.message || "Could not disconnect Xero.");
    }
  };

  const handleSyncInvoiceToXero = async (invoiceId: string) => {
    setSyncingInvoiceId(invoiceId);
    try {
      const res = await authedFetch(
        `/api/site-visit/integrations/xero/sync-invoice/${encodeURIComponent(invoiceId)}`,
        {
          method: "POST",
          body: JSON.stringify({ businessId }),
        }
      );
      if (res.status === "synced" || res.status === "already_synced") {
        toast.success(res.message || "Invoice synced to Xero.");
      } else {
        toast.warning(res.message || "Sync queued for retry.");
      }
      await Promise.all([loadXeroStatus(), onRefreshParent()]);
    } catch (err: any) {
      toast.error(err?.message || "Could not sync invoice to Xero.");
    } finally {
      setSyncingInvoiceId(null);
    }
  };

  const syncableInvoices = invoices.filter(
    (inv) =>
      String(inv.status || "").toLowerCase() !== "void" &&
      inv.approvalStatus !== "pending_approval" &&
      inv.approvalStatus !== "rejected"
  );

  return (
    <div className="space-y-5">
      {/* 1. Accountant UK VAT & CSV Export */}
      <div className="bg-white rounded-2xl border border-black p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-black text-black flex items-center gap-2">
              <FileSpreadsheet className="w-5 h-5 text-emerald-700" />
              UK VAT & Accounting CSV Export
            </h2>
            <p className="text-xs text-black/70 mt-0.5">
              Export your unified invoice ledger (Site Visit, Manual TradeOS &amp; Escrow) with HMRC Output VAT totals for your accountant.
            </p>
          </div>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exportingCsv}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-black text-white text-xs font-bold flex items-center justify-center gap-2 hover:bg-slate-800 disabled:opacity-60"
          >
            {exportingCsv ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            Download VAT CSV
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-[11px] font-bold text-black uppercase tracking-wider">From Date (Optional)</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full mt-1 px-3 py-2.5 rounded-xl border border-black bg-slate-50 text-xs font-bold text-black"
            />
          </div>
          <div>
            <label className="text-[11px] font-bold text-black uppercase tracking-wider">To Date (Optional)</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full mt-1 px-3 py-2.5 rounded-xl border border-black bg-slate-50 text-xs font-bold text-black"
            />
          </div>
        </div>

        {vatSummary && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-2">
            <div className="p-3 rounded-xl border border-black bg-slate-50">
              <p className="text-[10px] font-bold uppercase text-black/70">Invoices</p>
              <p className="text-base font-black text-black tabular-nums">{vatSummary.invoiceCount}</p>
            </div>
            <div className="p-3 rounded-xl border border-black bg-slate-50">
              <p className="text-[10px] font-bold uppercase text-black/70">Net Sales</p>
              <p className="text-base font-black text-black tabular-nums">£{formatGbp(vatSummary.netSalesGbp)}</p>
            </div>
            <div className="p-3 rounded-xl border border-black bg-slate-50">
              <p className="text-[10px] font-bold uppercase text-black/70">Output VAT</p>
              <p className="text-base font-black text-black tabular-nums">£{formatGbp(vatSummary.outputVatGbp)}</p>
            </div>
            <div className="p-3 rounded-xl border border-black bg-emerald-50">
              <p className="text-[10px] font-bold uppercase text-black/70">Paid</p>
              <p className="text-base font-black text-black tabular-nums">£{formatGbp(vatSummary.paidTotalGbp)}</p>
            </div>
            <div className="p-3 rounded-xl border border-black bg-amber-50">
              <p className="text-[10px] font-bold uppercase text-black/70">Outstanding</p>
              <p className="text-base font-black text-black tabular-nums">£{formatGbp(vatSummary.outstandingTotalGbp)}</p>
            </div>
          </div>
        )}
      </div>

      {/* 2. Xero OAuth 2.0 Integration */}
      <div className="bg-white rounded-2xl border border-black p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-black text-black flex items-center gap-2">
              <Link2 className="w-5 h-5 text-blue-700" />
              Xero Accounting Sync (OAuth 2.0)
            </h2>
            <p className="text-xs text-black/70 mt-0.5">
              Connect your Xero organisation with AES-256-GCM encrypted server tokens and push approved Site Visit invoices idempotently.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadXeroStatus}
              disabled={loadingXero}
              className="min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-xs font-bold text-black hover:bg-slate-50 flex items-center gap-1.5"
            >
              <RefreshCw className={`w-4 h-4 ${loadingXero ? "animate-spin" : ""}`} />
              Refresh
            </button>
            {xeroStatus?.connected ? (
              <button
                type="button"
                onClick={handleDisconnectXero}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-rose-50 text-xs font-bold text-black hover:bg-rose-100 flex items-center gap-1.5"
              >
                <Unlink className="w-4 h-4 text-rose-700" />
                Disconnect
              </button>
            ) : (
              <button
                type="button"
                onClick={handleConnectXero}
                disabled={connectingXero || loadingXero}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-700 text-white text-xs font-bold hover:bg-blue-800 disabled:opacity-60 flex items-center gap-1.5"
              >
                {connectingXero ? <Loader2 className="w-4 h-4 animate-spin" /> : <ExternalLink className="w-4 h-4" />}
                Connect Xero
              </button>
            )}
          </div>
        </div>

        {loadingXero ? (
          <div className="py-6 flex items-center justify-center text-xs font-bold text-black/70 gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Checking Xero connection...
          </div>
        ) : (
          <>
            <div className="p-3.5 rounded-xl border border-black bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-black">
                {xeroStatus?.connected ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>Connected: {xeroStatus.tenantName || "Xero Organisation"}</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                    <span>
                      {xeroStatus?.configured
                        ? "Not connected yet — click Connect Xero to authorise."
                        : "Xero OAuth credentials not set in server secrets yet (XERO_CLIENT_ID / XERO_CLIENT_SECRET)."}
                    </span>
                  </>
                )}
              </div>
              {xeroStatus?.lastSyncedAt && (
                <span className="text-[11px] font-semibold text-black/70 tabular-nums">
                  Last synced: {new Date(xeroStatus.lastSyncedAt).toLocaleString("en-GB")}
                </span>
              )}
            </div>

            {blockedXeroAuthUrl && !xeroStatus?.connected && (
              <div className="p-4 rounded-xl border border-black bg-amber-50 space-y-2.5">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-800 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-xs font-black text-black">
                      Browser Blocked the Xero Sign-In Popup
                    </p>
                    <p className="text-[11px] font-medium text-black/80">
                      Open the secure Xero login directly in a new tab or copy the link, then click Refresh once authorised.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={blockedXeroAuthUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-black inline-flex items-center gap-1.5 border border-black"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Xero Sign-In
                  </a>
                  <button
                    type="button"
                    onClick={handleCopyBlockedXeroUrl}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-black text-xs font-black inline-flex items-center gap-1.5 border border-black cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {copiedXeroLink ? "Link Copied" : "Copy Xero Link"}
                  </button>
                  <button
                    type="button"
                    onClick={loadXeroStatus}
                    className="min-h-[40px] px-3 py-2 rounded-xl bg-white hover:bg-slate-100 text-black text-xs font-bold inline-flex items-center gap-1.5 border border-black cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    I&apos;ve Connected — Check Status
                  </button>
                </div>
              </div>
            )}

            {xeroStatus?.connected && (
              <div className="space-y-2">
                <h3 className="text-xs font-black text-black uppercase tracking-wider">
                  Approved Invoices Ready for Xero Sync ({syncableInvoices.length})
                </h3>
                {syncableInvoices.length === 0 ? (
                  <p className="text-xs text-black/70">No approved Site Visit invoices to sync yet.</p>
                ) : (
                  <div className="divide-y divide-slate-200 border border-black rounded-xl overflow-hidden">
                    {syncableInvoices.slice(0, 12).map((inv) => {
                      const synced = inv.xeroSyncStatus === "synced";
                      return (
                        <div
                          key={inv.id}
                          className="p-3 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                        >
                          <div className="text-xs">
                            <p className="font-bold text-black tabular-nums">
                              {inv.invoiceNumber || inv.id} · {inv.clientName || "Client"} · £{formatGbp(inv.totalAmount ?? inv.amount)}
                            </p>
                            <p className="text-[11px] text-black/70">
                              Status: {inv.paid ? "Paid" : inv.status} · Xero: {inv.xeroSyncStatus || "not synced"}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSyncInvoiceToXero(inv.id)}
                            disabled={synced || syncingInvoiceId === inv.id}
                            className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-bold border border-black flex items-center gap-1.5 ${
                              synced
                                ? "bg-emerald-50 text-black cursor-default"
                                : "bg-white text-black hover:bg-slate-100"
                            }`}
                          >
                            {syncingInvoiceId === inv.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : synced ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                            ) : (
                              <RefreshCw className="w-3.5 h-3.5" />
                            )}
                            {synced ? "Synced to Xero" : "Push to Xero"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {Array.isArray(xeroStatus?.recentEvents) && xeroStatus.recentEvents.length > 0 && (
              <div className="space-y-1.5 pt-2">
                <h3 className="text-xs font-black text-black uppercase tracking-wider">
                  Recent Xero Sync &amp; Retry Queue Log
                </h3>
                <div className="space-y-1.5">
                  {xeroStatus.recentEvents.slice(0, 6).map((evt) => (
                    <div
                      key={evt.id}
                      className="p-2.5 rounded-xl border border-black bg-slate-50 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-bold text-black tabular-nums">
                        {evt.invoiceNumber || evt.entityId} — {evt.status}
                        {evt.lastError ? ` (${evt.lastError})` : ""}
                      </span>
                      <span className="text-[11px] text-black/70 tabular-nums">
                        Attempts: {evt.attempts || 1}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
