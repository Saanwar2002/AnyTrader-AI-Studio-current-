import React, { useState, useEffect, useMemo } from "react";
import { db, collection, query, where, onSnapshot, handleFirestoreError, OperationType } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { shareToWhatsApp } from "@/src/utils/shareUtils";
import { evaluateVatEligibility } from "@/src/lib/vatValidation";
import { estimateUkSoleTraderTaxReserve } from "@/src/lib/ukTaxEstimator";
import { downloadInvoicePDF, InvoiceData } from "@/src/services/invoiceService";
import { Link } from "react-router-dom";
import {
  isSiteVisitEligibleAccount,
  hasActiveSiteVisitSubscription,
} from "@/src/lib/siteVisitEntitlements";
import { getApiUrl } from "@/src/lib/apiUrl";
import { resolveBookkeepingRoleGroup } from "@/src/lib/bookkeepingCore";
import {
  PoundSterling,
  FileText,
  Plus,
  Share2,
  Clock,
  Calculator,
  AlertCircle,
  SlidersHorizontal,
  CheckCircle2,
  Download,
  Ban,
  Trash2,
  RotateCcw,
  Lock,
  ClipboardCheck,
  Receipt,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { toast } from "sonner";

type InvoiceFilter = "all" | "unpaid" | "paid" | "void";
type PaymentMethodOption = "bank_transfer" | "cash" | "card" | "cheque" | "other";

function defaultDueDateIso(daysAhead = 14): string {
  return new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
}

function parseInvoiceTimestampMs(raw: any): number {
  if (!raw) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (typeof raw?.toMillis === "function") return raw.toMillis();
  if (typeof raw?.toDate === "function") return raw.toDate().getTime();
  if (typeof raw === "object" && typeof raw.seconds === "number") return raw.seconds * 1000;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatGbDate(raw: any): string {
  if (!raw) return "14 Days";
  const ms = parseInvoiceTimestampMs(raw);
  if (!ms) return String(raw);
  return new Date(ms).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatGbp(value: number): string {
  const num = Number.isFinite(Number(value)) ? Number(value) : 0;
  return num.toLocaleString("en-GB", {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function isInvoiceOverdue(inv: any): boolean {
  const st = String(inv?.status || "unpaid").toLowerCase();
  if (!["unpaid", "pending", "sent", "draft"].includes(st)) return false;
  if (!inv?.dueDate) return false;
  const dueMs = parseInvoiceTimestampMs(inv.dueDate);
  if (!dueMs) return false;
  // Overdue once the due calendar day has passed (end of due day UTC)
  const endOfDueDayMs = dueMs + 24 * 60 * 60 * 1000 - 1;
  return Date.now() > endOfDueDayMs;
}

function isJobLinked(inv: any): boolean {
  return Boolean(
    (typeof inv?.jobId === "string" && inv.jobId.trim().length > 0) ||
      String(inv?.id || "").startsWith("INV_")
  );
}

export function FinancialDashboardWidget() {
  const { user, profile } = useAuth();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateInvoice, setShowCreateInvoice] = useState(false);
  const [statusFilter, setStatusFilter] = useState<InvoiceFilter>("all");

  // Row-level lifecycle UI state
  const [busyInvoiceId, setBusyInvoiceId] = useState<string | null>(null);
  const [markPaidInvoiceId, setMarkPaidInvoiceId] = useState<string | null>(null);
  const [selectedPayMethod, setSelectedPayMethod] = useState<PaymentMethodOption>("bank_transfer");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Create form state
  const [clientName, setClientName] = useState("");
  const [clientAddress, setClientAddress] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [dueDate, setDueDate] = useState<string>(() => defaultDueDateIso(14));
  const [invoiceNotes, setInvoiceNotes] = useState("");
  const [items, setItems] = useState<{ description: string; amount: number }[]>([
    { description: "Labour & Trade Services", amount: 250 },
    { description: "Materials & Supplies", amount: 75 },
  ]);
  const [vatRate] = useState<number>(20);
  const [isVatRegistered, setIsVatRegistered] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [expenseRatioPct, setExpenseRatioPct] = useState<number>(25);
  const [showTaxConfig, setShowTaxConfig] = useState<boolean>(false);
  const [taxExpenseMode, setTaxExpenseMode] = useState<"actual" | "estimated">("estimated");
  const [liveBookkeepingSummary, setLiveBookkeepingSummary] = useState<{
    eligible: boolean;
    hasActualExpenses: boolean;
    taxYearKey: string;
    taxYearLabel: string;
    totalIncomeGbp: number;
    totalAllowableExpensesGbp: number;
    autoPlatformExpensesGbp: number;
    mileageDeductionGbp: number;
    mileageMiles: number;
    manualIncomeGbp: number;
    entryCount: number;
  } | null>(null);

  const isBookkeepingPhase1Eligible = resolveBookkeepingRoleGroup(profile as any) === "trades";

  useEffect(() => {
    if (!user) return;
    const q = query(collection(db, "invoices"), where("traderId", "==", user.uid));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const invs = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
        setInvoices(invs);
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, "invoices");
        setLoading(false);
      }
    );
    return unsubscribe;
  }, [user]);

  useEffect(() => {
    if (!user || !isBookkeepingPhase1Eligible) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await user.getIdToken();
        const resp = await fetch(getApiUrl("/api/bookkeeping/live-tax-summary"), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok) return;
        const data = await resp.json();
        if (cancelled) return;
        setLiveBookkeepingSummary(data);
        if (data?.hasActualExpenses) {
          setTaxExpenseMode("actual");
        }
      } catch {
        /* non-fatal bookkeeping summary fetch */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, isBookkeepingPhase1Eligible]);

  const handleAddItem = () => {
    setItems([...items, { description: "", amount: 0 }]);
  };

  const handleItemChange = (index: number, field: "description" | "amount", value: any) => {
    const updated = [...items];
    if (field === "amount") {
      updated[index].amount = Math.max(0, parseFloat(value) || 0);
    } else {
      updated[index].description = value;
    }
    setItems(updated);
  };

  const handleRemoveItem = (index: number) => {
    setItems(items.filter((_, i) => i !== index));
  };

  // VAT eligibility validation (AT-CJ-INVOICE-06)
  const vatEligibility = evaluateVatEligibility(profile as any);
  const canChargeVat = vatEligibility.eligible;

  useEffect(() => {
    if (!canChargeVat && isVatRegistered) {
      setIsVatRegistered(false);
    }
  }, [canChargeVat, isVatRegistered]);

  // Subtotal & VAT Calculations
  const subtotal = Math.round(items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0) * 100) / 100;
  const effectiveVatRegistered = canChargeVat && isVatRegistered;
  const vatAmount = effectiveVatRegistered ? Math.round(subtotal * (vatRate / 100) * 100) / 100 : 0;
  const totalAmount = Math.round((subtotal + vatAmount) * 100) / 100;

  const resetCreateForm = () => {
    setClientName("");
    setClientAddress("");
    setJobTitle("");
    setDueDate(defaultDueDateIso(14));
    setInvoiceNotes("");
    setItems([
      { description: "Labour & Trade Services", amount: 250 },
      { description: "Materials & Supplies", amount: 75 },
    ]);
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (!clientName.trim() || !jobTitle.trim() || totalAmount <= 0) {
      toast.error("Please fill in client details and a positive invoice amount.");
      return;
    }
    if (isVatRegistered && !canChargeVat) {
      toast.error(
        vatEligibility.reason || "Verified UK VAT registration is required to issue VAT-itemized invoices."
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/invoices/create", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          clientName: clientName.trim(),
          clientAddress: clientAddress.trim(),
          title: jobTitle.trim(),
          dueDate,
          notes: invoiceNotes.trim(),
          items: items.map((item) => ({
            description: item.description.trim() || "Trade Service",
            amount: Number(item.amount) || 0,
          })),
          includeVat: effectiveVatRegistered,
          vatRate: effectiveVatRegistered ? vatRate : 0,
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error || "Failed to create invoice");
      }

      const createdInv = payload?.invoice || {};
      const createdId = createdInv.id || payload?.id || "";
      toast.success(`Invoice ${createdInv.invoiceNumber || ""} created!`);
      setShowCreateInvoice(false);
      resetCreateForm();

      // Copy tokenized privacy WhatsApp message safely
      shareToWhatsApp({
        type: "invoice",
        id: createdId,
        title: createdInv.title || jobTitle.trim(),
        amount: createdInv.amount ?? totalAmount,
        token: createdInv.shareToken,
        invoiceNumber: createdInv.invoiceNumber,
      });
    } catch (err: any) {
      toast.error(err?.message || "Failed to create invoice");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateInvoiceStatus = async (
    inv: any,
    nextStatus: "paid" | "unpaid" | "void",
    paymentMethod?: PaymentMethodOption
  ) => {
    if (!user || !inv?.id) return;
    setBusyInvoiceId(inv.id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/invoices/${encodeURIComponent(inv.id)}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          status: nextStatus,
          ...(nextStatus === "paid" && paymentMethod ? { paymentMethod } : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload?.error || "Failed to update invoice status.");
      }
      setMarkPaidInvoiceId(null);
      if (nextStatus === "paid") toast.success("Invoice marked as Paid — Cash Flow & Tax Reserve updated.");
      else if (nextStatus === "unpaid") toast.success("Invoice reverted to Unpaid.");
      else toast.success("Invoice voided.");
    } catch (err: any) {
      toast.error(err?.message || "Could not update invoice status.");
    } finally {
      setBusyInvoiceId(null);
    }
  };

  const handleDeleteInvoice = async (inv: any) => {
    if (!user || !inv?.id) return;
    setBusyInvoiceId(inv.id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/invoices/${encodeURIComponent(inv.id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload?.error || "Failed to delete invoice.");
      }
      setConfirmDeleteId(null);
      toast.success("Invoice deleted.");
    } catch (err: any) {
      toast.error(err?.message || "Could not delete invoice.");
    } finally {
      setBusyInvoiceId(null);
    }
  };

  const handleDownloadPdf = async (inv: any) => {
    try {
      const total = Math.round(Number(inv.totalAmount ?? inv.amount ?? 0) * 100) / 100;
      const vat = Math.round(Number(inv.vatAmount || 0) * 100) / 100;
      const sub = Math.round(Number(inv.subtotal ?? Math.max(0, total - vat)) * 100) / 100;
      const pdfModel: InvoiceData = {
        id: inv.id,
        invoiceNumber: inv.invoiceNumber || `INV-${String(inv.id || "").slice(0, 6).toUpperCase()}`,
        jobId: inv.jobId || "",
        jobTitle: inv.title || inv.jobTitle || "Trade Service",
        category: inv.category || "Trade Services",
        postcode: inv.postcode || inv.clientAddress || "UK",
        homeownerId: inv.homeownerId || "",
        homeownerName: inv.clientName || inv.homeownerName || "Client",
        homeownerEmail: inv.homeownerEmail || "",
        homeownerAddress: inv.clientAddress || inv.homeownerAddress || "",
        tradespersonId: inv.tradespersonId || inv.traderId || user?.uid || "",
        tradespersonName:
          inv.tradespersonName || profile?.name || profile?.businessName || inv.traderName || "Tradesperson",
        tradespersonBusinessName:
          inv.tradespersonBusinessName || inv.traderName || profile?.businessName || profile?.name || "Tradesperson",
        tradespersonVatNumber: inv.tradespersonVatNumber || "",
        tradespersonPhone: inv.tradespersonPhone || profile?.phone || "",
        tradespersonBankDetails: inv.tradespersonBankDetails,
        tier: inv.tier === "pro" || inv.isBrandedPro ? "pro" : "free",
        status: (inv.status as InvoiceData["status"]) || "unpaid",
        createdAt: inv.createdAt,
        dueDate: inv.dueDate || "",
        laborAmount: Number(inv.laborAmount ?? sub),
        materialsAmount: Number(inv.materialsAmount || 0),
        platformFee: Number(inv.platformFee || 0),
        subtotal: sub,
        vatAmount: vat,
        totalAmount: total,
        isBrandedPro: Boolean(inv.isBrandedPro),
        notes: inv.notes || "Thank you for your business.",
        source: inv.source === "site_visit" ? "site_visit" : isJobLinked(inv) ? "job" : "manual",
        items: Array.isArray(inv.items) && inv.items.length > 0 ? inv.items : undefined,
        lines: Array.isArray(inv.lines) && inv.lines.length > 0 ? inv.lines : undefined,
        serviceRecord: inv.serviceRecord || undefined,
      };
      await downloadInvoicePDF(pdfModel);
      toast.success(`Downloaded ${pdfModel.invoiceNumber}.pdf`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to generate invoice PDF.");
    }
  };

  // Sort invoices newest-first
  const sortedInvoices = useMemo(() => {
    return [...invoices].sort(
      (a, b) => parseInvoiceTimestampMs(b.createdAt) - parseInvoiceTimestampMs(a.createdAt)
    );
  }, [invoices]);

  // Filter invoices
  const filteredInvoices = useMemo(() => {
    return sortedInvoices.filter((inv) => {
      const st = String(inv.status || "unpaid").toLowerCase();
      if (statusFilter === "all") return true;
      if (statusFilter === "paid") return st === "paid";
      if (statusFilter === "void") return st === "void" || st === "cancelled";
      return ["unpaid", "pending", "sent", "draft"].includes(st);
    });
  }, [sortedInvoices, statusFilter]);

  // Cashflow Analytics (strictly excluding void/cancelled invoices)
  const { totalEarnedGross, totalEarnedExVat, vatCollectedGbp, pendingInvoices, overdueCount } = useMemo(() => {
    let earnedGross = 0;
    let earnedExVat = 0;
    let vatCollected = 0;
    let pending = 0;
    let overdue = 0;

    for (const inv of invoices) {
      const st = String(inv.status || "unpaid").toLowerCase();
      if (st === "void" || st === "cancelled") continue;

      const gross = Math.max(0, Number(inv.totalAmount ?? inv.amount ?? 0) || 0);
      const vat = Math.max(0, Number(inv.vatAmount || 0) || 0);
      const net =
        inv.subtotal !== undefined && inv.subtotal !== null && Number.isFinite(Number(inv.subtotal))
          ? Math.max(0, Number(inv.subtotal))
          : Math.max(0, gross - vat);

      if (st === "paid") {
        earnedGross += gross;
        earnedExVat += net;
        vatCollected += vat;
      } else if (["unpaid", "pending", "sent", "draft"].includes(st)) {
        pending += gross;
        if (isInvoiceOverdue(inv)) overdue += 1;
      }
    }

    return {
      totalEarnedGross: Math.round(earnedGross * 100) / 100,
      totalEarnedExVat: Math.round(earnedExVat * 100) / 100,
      vatCollectedGbp: Math.round(vatCollected * 100) / 100,
      pendingInvoices: Math.round(pending * 100) / 100,
      overdueCount: overdue,
    };
  }, [invoices]);

  // Banded UK Self-Assessment Tax & Class 4 NI Estimation on ex-VAT net turnover (AT-CJ-FIN-01)
  // Automatically syncs actual UK Tax-Year logged expenses + AnyTrader fees + HMRC mileage when active.
  const usingActualBookkeeping =
    taxExpenseMode === "actual" && Boolean(liveBookkeepingSummary?.eligible);
  const effectiveGrossTurnoverForTax = usingActualBookkeeping
    ? Math.max(totalEarnedExVat, Number(liveBookkeepingSummary?.totalIncomeGbp || 0))
    : totalEarnedExVat;
  const taxEstimate = estimateUkSoleTraderTaxReserve({
    grossPaidGbp: effectiveGrossTurnoverForTax,
    expenseRatioPct,
    ...(usingActualBookkeeping
      ? { actualExpensesGbp: Number(liveBookkeepingSummary?.totalAllowableExpensesGbp || 0) }
      : {}),
  });

  const filterCounts = useMemo(() => {
    let unpaid = 0;
    let paid = 0;
    let voidCount = 0;
    for (const inv of invoices) {
      const st = String(inv.status || "unpaid").toLowerCase();
      if (st === "paid") paid += 1;
      else if (st === "void" || st === "cancelled") voidCount += 1;
      else unpaid += 1;
    }
    return { all: invoices.length, unpaid, paid, void: voidCount };
  }, [invoices]);

  return (
    <div className="space-y-4">
      {/* Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="p-4 bg-slate-900 text-white rounded-3xl border border-white/20 shadow-md flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black uppercase text-slate-300">Paid Invoices (Earned)</p>
            <p className="text-2xl font-black text-emerald-400 mt-1">£{formatGbp(totalEarnedGross)}</p>
            {vatCollectedGbp > 0 && (
              <p className="text-[10px] font-bold text-slate-300 mt-0.5">
                Net £{formatGbp(totalEarnedExVat)} + £{formatGbp(vatCollectedGbp)} VAT
              </p>
            )}
          </div>
          <div className="p-3 bg-emerald-500/20 text-emerald-400 rounded-2xl border border-white/20">
            <PoundSterling className="w-6 h-6" />
          </div>
        </div>

        <div className="p-4 bg-white text-black rounded-3xl border border-black shadow-sm flex items-center justify-between">
          <div>
            <p className="text-[10px] font-extrabold uppercase text-black">Outstanding Invoices</p>
            <p className="text-2xl font-black text-amber-600 mt-1">£{formatGbp(pendingInvoices)}</p>
            {overdueCount > 0 && (
              <p className="text-[10px] font-extrabold text-red-600 mt-0.5">
                {overdueCount} overdue {overdueCount === 1 ? "invoice" : "invoices"}
              </p>
            )}
          </div>
          <div className="p-3 bg-amber-50 text-amber-600 rounded-2xl border border-black">
            <Clock className="w-6 h-6" />
          </div>
        </div>

        <div className="p-4 bg-purple-50 text-black rounded-3xl border border-black shadow-sm flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[10px] font-extrabold uppercase text-black">Est. Tax & NI Reserve (Guide)</p>
              <p className="text-2xl font-black text-black mt-1">
                £{taxEstimate.totalEstimatedReserveGbp.toLocaleString("en-GB")}
              </p>
            </div>
            <div className="p-3 bg-purple-200/60 text-black rounded-2xl border border-black">
              <Calculator className="w-6 h-6" />
            </div>
          </div>
          <div className="flex items-center justify-between text-[10px] font-bold text-black pt-1 border-t border-black/15">
            <span>
              IT: £{taxEstimate.incomeTaxGbp.toLocaleString("en-GB")} • NI4: £
              {taxEstimate.class4NiGbp.toLocaleString("en-GB")}
            </span>
            <button
              type="button"
              onClick={() => setShowTaxConfig((v) => !v)}
              className="inline-flex items-center gap-1 underline font-extrabold text-black cursor-pointer"
            >
              <SlidersHorizontal className="w-3 h-3" />
              {showTaxConfig
                ? "Hide"
                : usingActualBookkeeping
                ? "Actual logged"
                : `${taxEstimate.expenseRatioPct}% exp`}
            </button>
          </div>
        </div>
      </div>

      {/* Configurable UK Sole-Trader Tax Estimator & Disclaimer */}
      {showTaxConfig && (
        <div className="p-4 bg-purple-50 text-black rounded-3xl border border-black shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-black uppercase text-black">
                UK Sole-Trader Tax & Class 4 NI Estimate (Ex-VAT Turnover)
              </h4>
              <p className="text-[11px] font-bold text-black mt-0.5">
                {taxEstimate.taxBandLabel} • Effective reserve: {taxEstimate.effectiveReserveRatePct}% of net paid
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {liveBookkeepingSummary?.eligible && (
                <div className="inline-flex rounded-xl border border-black bg-white p-0.5">
                  <button
                    type="button"
                    onClick={() => setTaxExpenseMode("actual")}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition cursor-pointer ${
                      taxExpenseMode === "actual"
                        ? "bg-slate-900 text-white"
                        : "text-black hover:bg-slate-100"
                    }`}
                  >
                    Actual ({liveBookkeepingSummary.taxYearKey})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTaxExpenseMode("estimated")}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition cursor-pointer ${
                      taxExpenseMode === "estimated"
                        ? "bg-slate-900 text-white"
                        : "text-black hover:bg-slate-100"
                    }`}
                  >
                    Estimated %
                  </button>
                </div>
              )}
              {!usingActualBookkeeping && (
                <label className="flex items-center gap-2 text-xs font-extrabold text-black">
                  <span>Est. Trade Expenses (%):</span>
                  <input
                    type="number"
                    min={0}
                    max={85}
                    step={1}
                    value={expenseRatioPct}
                    onChange={(e) => {
                      const val = Math.max(0, Math.min(85, Number(e.target.value) || 0));
                      setExpenseRatioPct(val);
                    }}
                    className="w-16 p-1.5 rounded-xl border border-black bg-white text-black text-xs font-black text-right tabular-nums"
                  />
                </label>
              )}
            </div>
          </div>

          {usingActualBookkeeping && liveBookkeepingSummary && (
            <div className="p-2.5 bg-white rounded-2xl border border-black flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-black">
              <span>
                Live Bookkeeping Sync ({liveBookkeepingSummary.taxYearKey}): £
                {formatGbp(liveBookkeepingSummary.totalAllowableExpensesGbp)} allowable expenses
                {liveBookkeepingSummary.autoPlatformExpensesGbp > 0
                  ? ` (incl. £${formatGbp(liveBookkeepingSummary.autoPlatformExpensesGbp)} AnyTrader fees/subs)`
                  : ""}
                {liveBookkeepingSummary.mileageDeductionGbp > 0
                  ? ` + £${formatGbp(liveBookkeepingSummary.mileageDeductionGbp)} HMRC mileage (${liveBookkeepingSummary.mileageMiles} mi)`
                  : ""}
              </span>
              <Link
                to="/bookkeeping"
                className="underline font-black text-black hover:text-blue-700"
              >
                Open Bookkeeping →
              </Link>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="p-2.5 bg-white rounded-2xl border border-black">
              <p className="text-[10px] font-bold uppercase text-black">
                {usingActualBookkeeping ? "Logged Expenses" : "Est. Expenses"}
              </p>
              <p className="font-black text-black tabular-nums">
                £{taxEstimate.estimatedExpensesGbp.toLocaleString("en-GB")}
              </p>
            </div>
            <div className="p-2.5 bg-white rounded-2xl border border-black">
              <p className="text-[10px] font-bold uppercase text-black">Est. Taxable Profit</p>
              <p className="font-black text-black tabular-nums">
                £{taxEstimate.estimatedTaxableProfitGbp.toLocaleString("en-GB")}
              </p>
            </div>
            <div className="p-2.5 bg-white rounded-2xl border border-black">
              <p className="text-[10px] font-bold uppercase text-black">Income Tax (20–45%)</p>
              <p className="font-black text-black tabular-nums">
                £{taxEstimate.incomeTaxGbp.toLocaleString("en-GB")}
              </p>
            </div>
            <div className="p-2.5 bg-white rounded-2xl border border-black">
              <p className="text-[10px] font-bold uppercase text-black">Class 4 NI (6% / 2%)</p>
              <p className="font-black text-black tabular-nums">
                £{taxEstimate.class4NiGbp.toLocaleString("en-GB")}
              </p>
            </div>
          </div>

          <p className="text-[11px] font-medium text-black leading-relaxed">{taxEstimate.disclaimer}</p>
        </div>
      )}

      {/* Invoice Management Header & Action */}
      <div className="p-5 bg-white rounded-3xl border border-black shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="font-extrabold text-black text-base">TradeOS Invoicing & Cash Flow Engine</h4>
            <p className="text-xs font-medium text-black/70">
              Create instant invoices with PDF export, payment tracking & Strategy 1 WhatsApp links
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isBookkeepingPhase1Eligible && (
              <Link
                to="/bookkeeping"
                className="py-2.5 px-3.5 bg-emerald-50 hover:bg-emerald-100 text-black font-extrabold text-xs rounded-xl border border-black flex items-center gap-1.5 transition"
              >
                <Receipt className="w-4 h-4 text-emerald-700" />
                Bookkeeping & Expenses
              </Link>
            )}
            {isSiteVisitEligibleAccount(profile) && (
              <>
                <Link
                  to="/site-visits?mode=private&new=1"
                  className="py-2.5 px-3.5 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs rounded-xl border border-black flex items-center gap-1.5 transition"
                >
                  <ClipboardCheck className="w-4 h-4 text-emerald-400" />
                  New Private Job Visit
                </Link>
                <Link
                  to={hasActiveSiteVisitSubscription(profile) ? "/site-visits" : "/billing#site-visit-pro"}
                  className="py-2.5 px-3.5 bg-slate-50 hover:bg-slate-100 text-black font-extrabold text-xs rounded-xl border border-black flex items-center gap-1.5 transition"
                >
                  {hasActiveSiteVisitSubscription(profile) ? "Site Visit Workspace" : "Site Visit Pro (28d Free)"}
                </Link>
              </>
            )}
            <button
              type="button"
              onClick={() => setShowCreateInvoice(true)}
              className="py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs rounded-xl border border-black shadow-md flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Create Invoice
            </button>
          </div>
        </div>

        {/* Status Filter Tabs */}
        {invoices.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(["all", "unpaid", "paid", "void"] as InvoiceFilter[]).map((tab) => {
              const active = statusFilter === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStatusFilter(tab)}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold uppercase border border-black transition cursor-pointer ${
                    active ? "bg-slate-900 text-white" : "bg-slate-50 text-black hover:bg-slate-100"
                  }`}
                >
                  {tab} ({filterCounts[tab]})
                </button>
              );
            })}
          </div>
        )}

        {/* Invoice List */}
        {loading ? (
          <p className="text-xs text-black/60 font-bold py-4 text-center">Loading invoices...</p>
        ) : filteredInvoices.length === 0 ? (
          <div className="p-6 text-center text-black text-xs font-medium bg-slate-50 rounded-2xl border border-black">
            {invoices.length === 0
              ? 'No invoices created yet. Click "Create Invoice" above to generate your first trade invoice.'
              : `No ${statusFilter} invoices found.`}
          </div>
        ) : (
          <div className="space-y-2.5 max-h-96 overflow-y-auto pr-0.5">
            {filteredInvoices.map((inv) => {
              const jobLinked = isJobLinked(inv);
              const invTitle = inv.title || inv.jobTitle || "Trade Invoice";
              const invClient = inv.clientName || inv.homeownerName || "Client";
              const invAmount = Number(inv.totalAmount ?? inv.amount ?? 0);
              const invStatus = String(inv.status || "unpaid").toLowerCase();
              const overdue = isInvoiceOverdue(inv);
              const isBusy = busyInvoiceId === inv.id;

              return (
                <div
                  key={inv.id}
                  className="p-3.5 bg-slate-50 rounded-2xl border border-black space-y-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="font-extrabold text-black truncate">{invTitle}</p>
                        {inv.invoiceNumber && (
                          <span className="px-1.5 py-0.5 rounded-md bg-white border border-black text-[10px] font-black text-black">
                            {inv.invoiceNumber}
                          </span>
                        )}
                        <span
                          className={`px-1.5 py-0.5 rounded-md border border-black text-[9px] font-black uppercase ${
                            jobLinked
                              ? "bg-blue-100 text-black"
                              : inv.source === "site_visit"
                              ? "bg-emerald-100 text-black"
                              : "bg-white text-black"
                          }`}
                        >
                          {jobLinked ? "Job Escrow" : inv.source === "site_visit" ? "Site Visit" : "Manual"}
                        </span>
                      </div>
                      <p className="text-[11px] font-medium text-black/80 mt-0.5">
                        Client: <span className="font-bold text-black">{invClient}</span> • Due:{" "}
                        <span className={overdue ? "font-black text-red-600" : "font-bold text-black"}>
                          {formatGbDate(inv.dueDate)}
                        </span>
                        {inv.vatRate > 0 && ` • VAT ${inv.vatRate}%`}
                        {invStatus === "paid" && inv.paymentMethod
                          ? ` • Paid via ${String(inv.paymentMethod).replace("_", " ")}`
                          : ""}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-black text-black text-sm">£{formatGbp(invAmount)}</span>
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold uppercase border border-black ${
                          invStatus === "paid"
                            ? "bg-emerald-100 text-black"
                            : invStatus === "void" || invStatus === "cancelled"
                            ? "bg-slate-200 text-black"
                            : overdue
                            ? "bg-red-100 text-black"
                            : "bg-amber-100 text-black"
                        }`}
                      >
                        {overdue ? "Overdue" : invStatus}
                      </span>
                    </div>
                  </div>

                  {/* Action Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-black/15">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDownloadPdf(inv)}
                        className="px-2.5 py-1 bg-white hover:bg-slate-100 text-black font-extrabold text-[11px] rounded-lg border border-black inline-flex items-center gap-1 transition cursor-pointer"
                        title="Download PDF Invoice"
                      >
                        <Download className="w-3 h-3" />
                        PDF
                      </button>

                      {invStatus !== "void" && (
                        <button
                          type="button"
                          onClick={() =>
                            shareToWhatsApp({
                              type: "invoice",
                              id: inv.id,
                              title: invTitle,
                              amount: invAmount,
                              token: inv.shareToken,
                              invoiceNumber: inv.invoiceNumber,
                            })
                          }
                          className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-[11px] rounded-lg border border-black inline-flex items-center gap-1 transition cursor-pointer"
                          title="Copy WhatsApp Share Link"
                        >
                          <Share2 className="w-3 h-3" />
                          Share
                        </button>
                      )}
                    </div>

                    {/* Lifecycle Controls: Manual Invoices Only (Job Invoices are Escrow-Locked) */}
                    {jobLinked ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-black/70">
                        <Lock className="w-3 h-3" />
                        Escrow-managed
                      </span>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {["unpaid", "pending", "sent", "draft"].includes(invStatus) && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setMarkPaidInvoiceId(markPaidInvoiceId === inv.id ? null : inv.id);
                              }}
                              className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-[11px] rounded-lg border border-black inline-flex items-center gap-1 transition disabled:opacity-50 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Mark Paid
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUpdateInvoiceStatus(inv, "void")}
                              className="px-2 py-1 bg-white hover:bg-slate-100 text-black font-bold text-[11px] rounded-lg border border-black inline-flex items-center gap-1 transition disabled:opacity-50 cursor-pointer"
                              title="Void invoice"
                            >
                              <Ban className="w-3 h-3" />
                              Void
                            </button>
                          </>
                        )}

                        {invStatus === "paid" && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleUpdateInvoiceStatus(inv, "unpaid")}
                            className="px-2 py-1 bg-white hover:bg-slate-100 text-black font-bold text-[11px] rounded-lg border border-black inline-flex items-center gap-1 transition disabled:opacity-50 cursor-pointer"
                            title="Revert manual payment mark"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Mark Unpaid
                          </button>
                        )}

                        {invStatus !== "paid" && (
                          confirmDeleteId === inv.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDeleteInvoice(inv)}
                                className="px-2 py-1 bg-red-600 hover:bg-red-700 text-white font-extrabold text-[10px] rounded-lg border border-black cursor-pointer"
                              >
                                {isBusy ? "Deleting..." : "Confirm Delete"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 bg-white text-black font-bold text-[10px] rounded-lg border border-black cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setMarkPaidInvoiceId(null);
                                setConfirmDeleteId(inv.id);
                              }}
                              className="p-1.5 bg-red-50 hover:bg-red-100 text-red-700 rounded-lg border border-black transition disabled:opacity-50 cursor-pointer"
                              title="Delete unpaid/void invoice"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )
                        )}
                      </div>
                    )}
                  </div>

                  {/* Inline Payment Method Confirmation Bar */}
                  {markPaidInvoiceId === inv.id && !jobLinked && (
                    <div className="p-2.5 bg-white rounded-xl border border-black flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-black uppercase text-black">Paid via:</span>
                        {(
                          [
                            { id: "bank_transfer", label: "Bank Transfer" },
                            { id: "cash", label: "Cash" },
                            { id: "card", label: "Card" },
                          ] as const
                        ).map((pm) => (
                          <button
                            key={pm.id}
                            type="button"
                            onClick={() => setSelectedPayMethod(pm.id)}
                            className={`px-2 py-1 rounded-lg text-[10px] font-extrabold border border-black cursor-pointer ${
                              selectedPayMethod === pm.id
                                ? "bg-slate-900 text-white"
                                : "bg-slate-50 text-black"
                            }`}
                          >
                            {pm.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleUpdateInvoiceStatus(inv, "paid", selectedPayMethod)}
                          className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-[11px] rounded-lg border border-black disabled:opacity-50 cursor-pointer"
                        >
                          {isBusy ? "Saving..." : "Confirm Paid"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setMarkPaidInvoiceId(null)}
                          className="px-2 py-1 bg-white text-black font-bold text-[11px] rounded-lg border border-black cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Invoice Modal */}
      <AnimatePresence>
        {showCreateInvoice && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-black/70 backdrop-blur-sm overflow-y-auto">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              className="w-full max-w-lg bg-white rounded-3xl border border-black shadow-2xl overflow-hidden flex flex-col max-h-[90vh] my-auto"
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between p-4 sm:p-5 border-b border-white/20 bg-slate-900 text-white shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-blue-600/30 border border-white/20 flex items-center justify-center text-blue-400 shrink-0">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-black text-sm sm:text-base text-white truncate">
                      Create Instant Trade Invoice
                    </h3>
                    <p className="text-[10px] text-slate-300 truncate">
                      Professional PDF invoice & Strategy 1 WhatsApp link
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreateInvoice(false)}
                  className="w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white flex items-center justify-center transition shrink-0 ml-2 cursor-pointer"
                  title="Close modal"
                >
                  ✕
                </button>
              </div>

              {/* Modal Body & Form */}
              <form onSubmit={handleCreateInvoice} className="flex flex-col flex-1 min-h-0 overflow-hidden">
                <div className="p-4 sm:p-6 overflow-y-auto space-y-4 flex-1">
                  <div>
                    <label className="text-[10px] font-extrabold uppercase text-black block mb-1">
                      Job / Service Title <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Boiler Servicing & Powerflush"
                      value={jobTitle}
                      onChange={(e) => setJobTitle(e.target.value)}
                      className="w-full p-2.5 sm:p-3 rounded-xl border border-black text-xs font-bold bg-white focus:ring-2 focus:ring-blue-500 outline-none text-black placeholder:text-slate-400"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="min-w-0">
                      <label className="text-[10px] font-extrabold uppercase text-black block mb-1">
                        Client Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="John Smith"
                        value={clientName}
                        onChange={(e) => setClientName(e.target.value)}
                        className="w-full p-2.5 sm:p-3 rounded-xl border border-black text-xs font-bold bg-white focus:ring-2 focus:ring-blue-500 outline-none text-black placeholder:text-slate-400"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="text-[10px] font-extrabold uppercase text-black block mb-1">
                        Client Address / Postcode
                      </label>
                      <input
                        type="text"
                        placeholder="SW1A 1AA / 12 High St"
                        value={clientAddress}
                        onChange={(e) => setClientAddress(e.target.value)}
                        className="w-full p-2.5 sm:p-3 rounded-xl border border-black text-xs font-medium bg-white focus:ring-2 focus:ring-blue-500 outline-none text-black placeholder:text-slate-400"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="min-w-0">
                      <label className="text-[10px] font-extrabold uppercase text-black block mb-1">
                        Payment Due Date
                      </label>
                      <input
                        type="date"
                        value={dueDate}
                        onChange={(e) => setDueDate(e.target.value)}
                        className="w-full p-2.5 sm:p-3 rounded-xl border border-black text-xs font-bold bg-white focus:ring-2 focus:ring-blue-500 outline-none text-black"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="text-[10px] font-extrabold uppercase text-black block mb-1">
                        Payment Notes / Reference
                      </label>
                      <input
                        type="text"
                        maxLength={1000}
                        placeholder="e.g. Payment due within 14 days"
                        value={invoiceNotes}
                        onChange={(e) => setInvoiceNotes(e.target.value)}
                        className="w-full p-2.5 sm:p-3 rounded-xl border border-black text-xs font-medium bg-white focus:ring-2 focus:ring-blue-500 outline-none text-black placeholder:text-slate-400"
                      />
                    </div>
                  </div>

                  {/* Line Items */}
                  <div className="space-y-2.5 pt-1">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-extrabold uppercase text-black">
                        Line Items & Labour
                      </label>
                      <button
                        type="button"
                        onClick={handleAddItem}
                        className="text-xs text-blue-600 hover:text-blue-700 font-extrabold flex items-center gap-1 hover:underline active:scale-95 transition cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add Item
                      </button>
                    </div>

                    <div className="space-y-2">
                      {items.map((item, idx) => (
                        <div key={idx} className="flex items-center gap-2 min-w-0">
                          <input
                            type="text"
                            placeholder="Description"
                            value={item.description}
                            onChange={(e) => handleItemChange(idx, "description", e.target.value)}
                            className="flex-1 min-w-0 p-2.5 rounded-xl border border-black text-xs font-medium bg-white focus:ring-2 focus:ring-blue-500 outline-none text-black"
                          />
                          <div className="relative w-24 sm:w-28 shrink-0">
                            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-extrabold text-black">
                              £
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="0.00"
                              value={item.amount === 0 && !item.description ? "" : item.amount}
                              onChange={(e) => handleItemChange(idx, "amount", e.target.value)}
                              className="w-full pl-6 pr-2.5 py-2.5 rounded-xl border border-black text-xs font-bold bg-white text-right focus:ring-2 focus:ring-blue-500 outline-none text-black"
                            />
                          </div>
                          {items.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveItem(idx)}
                              className="w-8 h-8 rounded-xl bg-red-50 text-red-600 hover:bg-red-100 flex items-center justify-center shrink-0 border border-black transition active:scale-95 cursor-pointer"
                              title="Remove item"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* VAT Toggle (Locked unless verified UK VAT registration is on profile) */}
                  <div className="p-3 bg-slate-50 border border-black rounded-2xl space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <label
                        className={`text-xs font-extrabold text-black flex items-center gap-2 select-none ${
                          canChargeVat ? "cursor-pointer" : "opacity-60 cursor-not-allowed"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={effectiveVatRegistered}
                          disabled={!canChargeVat}
                          onChange={(e) => {
                            if (!canChargeVat) {
                              toast.error(
                                vatEligibility.reason || "Verified UK VAT registration is required."
                              );
                              return;
                            }
                            setIsVatRegistered(e.target.checked);
                          }}
                          className="w-4 h-4 text-blue-600 rounded border-black focus:ring-blue-500 disabled:opacity-50"
                        />
                        <span>Include UK VAT (20%)</span>
                      </label>
                      {effectiveVatRegistered && (
                        <span className="text-xs font-black text-blue-700 whitespace-nowrap">
                          +£{vatAmount.toFixed(2)} VAT ({vatEligibility.vatNumber})
                        </span>
                      )}
                    </div>
                    {!canChargeVat && (
                      <div className="p-2 bg-amber-50 border border-black rounded-xl flex items-start gap-2 text-[11px] font-bold text-black">
                        <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        <span>
                          {vatEligibility.reason ||
                            "Add a verified UK VAT number in Profile settings before issuing VAT-itemized invoices."}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Total Amount Summary */}
                  <div className="p-3.5 bg-blue-50/80 border border-black rounded-2xl flex items-center justify-between">
                    <div className="min-w-0">
                      <span className="text-xs font-black text-black block">Total Invoice Amount</span>
                      <span className="text-[10px] text-black font-bold">
                        Subtotal: £{subtotal.toFixed(2)}{" "}
                        {effectiveVatRegistered ? `+ £${vatAmount.toFixed(2)} VAT` : "(No VAT)"}
                      </span>
                    </div>
                    <span className="text-xl sm:text-2xl font-black text-black shrink-0 ml-2">
                      £{totalAmount.toFixed(2)}
                    </span>
                  </div>
                </div>

                {/* Sticky Action Footer */}
                <div className="p-4 sm:p-5 bg-slate-50 border-t border-black/15 shrink-0">
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full py-3.5 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-extrabold text-xs sm:text-sm rounded-xl border border-black shadow-md transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    <Share2 className="w-4 h-4" />
                    <span>{isSubmitting ? "Generating..." : "Generate & Copy WhatsApp Share Link"}</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
