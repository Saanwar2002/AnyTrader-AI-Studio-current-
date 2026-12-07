import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  collection,
  db,
  getDocs,
  limit,
  query,
  where,
} from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { getApiUrl } from "@/src/lib/apiUrl";
import { isTrustedStripeOrAppRedirectUrl } from "@/src/lib/billingSubscriptionHelpers";
import {
  calculateHmrcMileageDeduction,
  getBookkeepingCategoriesForRole,
  getBookkeepingCategoryLabel,
  getCurrentUkTaxYearKey,
  HMRC_CAR_VAN_FIRST_BAND_MILES,
  type BookkeepingAccessEvaluation,
  type BookkeepingAccountingTreatment,
  type BookkeepingEntry,
  type BookkeepingPaymentMethod,
  type BookkeepingPeriodPreset,
  type BookkeepingPeriodSummary,
  type BookkeepingRechargeStatus,
  type BookkeepingSuggestedExpense,
  type BookkeepingVehicleType,
} from "@/src/lib/bookkeepingCore";
import {
  prepareReceiptForUploadAndScan,
  uploadBookkeepingReceiptToStorage,
  type PreparedReceiptFile,
} from "@/src/lib/bookkeepingMedia";
import { downloadBookkeepingAccountantPdf } from "@/src/services/bookkeepingPdfService";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Calculator,
  Camera,
  Car,
  CheckCircle2,
  Clock,
  Crown,
  Download,
  FileSpreadsheet,
  FileText,
  Info,
  Loader2,
  Lock,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Wrench,
} from "lucide-react";

type WorkspaceTab = "ledger" | "add_expense" | "add_income" | "mileage" | "accountant_pack";
type LedgerFilter =
  | "all"
  | "income"
  | "expenses"
  | "platform_fees"
  | "mileage"
  | "client_recharges";

interface LedgerResponsePayload {
  access: BookkeepingAccessEvaluation;
  businessName: string;
  isVatRegistered: boolean;
  vatNumber: string | null;
  period: {
    preset: BookkeepingPeriodPreset;
    startDate: string;
    endDate: string;
    label: string;
    taxYearKey: string;
  };
  cumulativeTaxYearCarVanMiles: number;
  includeLegacyProjectExpenses?: boolean;
  legacyProjectExpenseCount?: number;
  selectedPropertyId?: string | null;
  suggestedMaintenanceExpenses?: BookkeepingSuggestedExpense[];
  entries: BookkeepingEntry[];
  summary: BookkeepingPeriodSummary;
}

interface LinkableJobOption {
  id: string;
  label: string;
  linkType: "platform_job" | "site_visit" | "consultancy_project" | "property";
}

function fmtGbp(val: number): string {
  const n = Number.isFinite(Number(val)) ? Number(val) : 0;
  return `£${n.toLocaleString("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function currentYearMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function buildRecentTaxYearOptions(): string[] {
  const current = getCurrentUkTaxYearKey();
  const startYear = Number(current.slice(0, 4));
  return [0, -1, -2].map((offset) => {
    const y = startYear + offset;
    return `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
  });
}

export default function BookkeepingWorkspace() {
  const { user, profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialTab = (searchParams.get("tab") as WorkspaceTab) || "ledger";
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(
    ["ledger", "add_expense", "add_income", "mileage", "accountant_pack"].includes(initialTab)
      ? initialTab
      : "ledger"
  );

  // Period controls
  const [preset, setPreset] = useState<BookkeepingPeriodPreset>("tax_year");
  const [taxYear, setTaxYear] = useState<string>(() => getCurrentUkTaxYearKey());
  const [quarter, setQuarter] = useState<1 | 2 | 3 | 4>(1);
  const [yearMonth, setYearMonth] = useState<string>(() => currentYearMonth());
  const [customStart, setCustomStart] = useState<string>(() => `${new Date().getUTCFullYear()}-04-06`);
  const [customEnd, setCustomEnd] = useState<string>(() => todayIso());

  // Ledger state
  const [loading, setLoading] = useState(true);
  const [payload, setPayload] = useState<LedgerResponsePayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [includeLegacyProjectExpenses, setIncludeLegacyProjectExpenses] = useState(true);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>(() => searchParams.get("propertyId") || "");
  const [propertyOptions, setPropertyOptions] = useState<Array<{ id: string; label: string }>>([]);
  const [confirmingSuggestionId, setConfirmingSuggestionId] = useState<string | null>(null);
  const [expSourceRefId, setExpSourceRefId] = useState<string | null>(null);
  const [startingTrial, setStartingTrial] = useState(false);
  const [subscribingAddon, setSubscribingAddon] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Linkable platform jobs, site visits, consultancy projects & properties
  const [linkableJobs, setLinkableJobs] = useState<LinkableJobOption[]>([]);

  // Expense form state
  const [expDate, setExpDate] = useState<string>(() => todayIso());
  const [expSupplier, setExpSupplier] = useState("");
  const [expDescription, setExpDescription] = useState("");
  const [expCategory, setExpCategory] = useState("materials_stock");
  const [expGross, setExpGross] = useState("");
  const [expVat, setExpVat] = useState("0");
  const [expPaymentMethod, setExpPaymentMethod] = useState<BookkeepingPaymentMethod>("card");
  const [expNotes, setExpNotes] = useState("");
  const [expLinkedKey, setExpLinkedKey] = useState("general");
  const [expAccountingTreatment, setExpAccountingTreatment] =
    useState<BookkeepingAccountingTreatment>("agency_operating");
  const [expRechargeStatus, setExpRechargeStatus] =
    useState<BookkeepingRechargeStatus>("pending");
  const [updatingEntryId, setUpdatingEntryId] = useState<string | null>(null);
  const [preparedReceipt, setPreparedReceipt] = useState<PreparedReceiptFile | null>(null);
  const [aiScanning, setAiScanning] = useState(false);
  const [aiExtractionUsed, setAiExtractionUsed] = useState(false);
  const [aiConfidence, setAiConfidence] = useState<"high" | "medium" | "low" | null>(null);
  const [savingExpense, setSavingExpense] = useState(false);

  // Income form state
  const [incDate, setIncDate] = useState<string>(() => todayIso());
  const [incPayer, setIncPayer] = useState("");
  const [incDescription, setIncDescription] = useState("");
  const [incCategory, setIncCategory] = useState("private_job_cash_bank");
  const [incGross, setIncGross] = useState("");
  const [incVat, setIncVat] = useState("0");
  const [incPaymentMethod, setIncPaymentMethod] = useState<BookkeepingPaymentMethod>("bank_transfer");
  const [incNotes, setIncNotes] = useState("");
  const [incLinkedKey, setIncLinkedKey] = useState("general");
  const [savingIncome, setSavingIncome] = useState(false);

  // Mileage form state
  const [milDate, setMilDate] = useState<string>(() => todayIso());
  const [milOrigin, setMilOrigin] = useState("");
  const [milDestination, setMilDestination] = useState("");
  const [milVehicle, setMilVehicle] = useState<BookkeepingVehicleType>("car_van");
  const [milSingleMiles, setMilSingleMiles] = useState("");
  const [milRoundTrip, setMilRoundTrip] = useState(true);
  const [milNotes, setMilNotes] = useState("");
  const [milLinkedKey, setMilLinkedKey] = useState("general");
  const [savingMileage, setSavingMileage] = useState(false);

  // Pre-fill query params if jumped from Job / Materials / Consultancy Project / Property Passport
  useEffect(() => {
    const qTab = searchParams.get("tab") as WorkspaceTab | null;
    if (qTab && ["ledger", "add_expense", "add_income", "mileage", "accountant_pack"].includes(qTab)) {
      setActiveTab(qTab);
    }
    const qJobId = searchParams.get("jobId");
    const qProjectId = searchParams.get("projectId");
    const qProjectLabel = searchParams.get("projectLabel");
    const qPropertyId = searchParams.get("propertyId");
    const qPropertyLabel = searchParams.get("propertyLabel");
    const qDesc = searchParams.get("desc");
    const qAmount = searchParams.get("amount");
    const qSupplier = searchParams.get("supplier");
    if (qPropertyId) {
      setSelectedPropertyId(qPropertyId);
      setExpLinkedKey(`property:${qPropertyId}`);
      setIncLinkedKey(`property:${qPropertyId}`);
      setMilLinkedKey(`property:${qPropertyId}`);
      if (qPropertyLabel) {
        setPropertyOptions((prev) =>
          prev.some((p) => p.id === qPropertyId)
            ? prev
            : [{ id: qPropertyId, label: qPropertyLabel }, ...prev]
        );
        setLinkableJobs((prev) =>
          prev.some((o) => o.linkType === "property" && o.id === qPropertyId)
            ? prev
            : [
                {
                  id: qPropertyId,
                  linkType: "property",
                  label: `Property: ${qPropertyLabel}`,
                },
                ...prev,
              ]
        );
      }
    } else if (qProjectId) {
      setExpLinkedKey(`consultancy_project:${qProjectId}`);
      if (qProjectLabel) {
        setLinkableJobs((prev) =>
          prev.some((o) => o.linkType === "consultancy_project" && o.id === qProjectId)
            ? prev
            : [
                {
                  id: qProjectId,
                  linkType: "consultancy_project",
                  label: `Project: ${qProjectLabel}`,
                },
                ...prev,
              ]
        );
      }
    } else if (qJobId) {
      setExpLinkedKey(`platform_job:${qJobId}`);
    }
    if (qDesc) setExpDescription(qDesc);
    if (qAmount) setExpGross(qAmount);
    if (qSupplier) setExpSupplier(qSupplier);
  }, [searchParams]);

  const buildPeriodQueryString = useCallback(() => {
    const qs = new URLSearchParams();
    qs.set("preset", preset);
    if (preset === "monthly") qs.set("yearMonth", yearMonth);
    if (preset === "quarterly") {
      qs.set("taxYear", taxYear);
      qs.set("quarter", String(quarter));
    }
    if (preset === "tax_year") qs.set("taxYear", taxYear);
    if (preset === "custom") {
      qs.set("startDate", customStart);
      qs.set("endDate", customEnd);
    }
    qs.set("includeLegacyProjectExpenses", includeLegacyProjectExpenses ? "true" : "false");
    if (selectedPropertyId) {
      qs.set("propertyId", selectedPropertyId);
    }
    return qs.toString();
  }, [
    preset,
    yearMonth,
    taxYear,
    quarter,
    customStart,
    customEnd,
    includeLegacyProjectExpenses,
    selectedPropertyId,
  ]);

  const fetchLedger = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setLoadError(null);
    try {
      const token = await user.getIdToken();
      const resp = await fetch(
        getApiUrl(`/api/bookkeeping/ledger?${buildPeriodQueryString()}`),
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data?.error || "Unable to load bookkeeping workspace.");
      }
      setPayload(data as LedgerResponsePayload);
    } catch (err: any) {
      setLoadError(err?.message || "Unable to load bookkeeping data.");
    } finally {
      setLoading(false);
    }
  }, [user, buildPeriodQueryString]);

  useEffect(() => {
    void fetchLedger();
  }, [fetchLedger]);

  // Load recent platform jobs, site visits, consultancy projects & owned properties for 1-tap linking
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const [jobsSnap, visitsSnap, projectsSnap, propertiesSnap] = await Promise.all([
          getDocs(
            query(
              collection(db, "jobs"),
              where("acceptedTradespersonId", "==", user.uid),
              limit(25)
            )
          ).catch(() => null),
          getDocs(
            query(
              collection(db, "site_visits"),
              where("businessId", "==", user.uid),
              limit(25)
            )
          ).catch(() => null),
          getDocs(
            query(
              collection(db, "projects"),
              where("managerId", "==", user.uid),
              limit(25)
            )
          ).catch(() => null),
          getDocs(
            query(
              collection(db, "properties"),
              where("ownerId", "==", user.uid),
              limit(40)
            )
          ).catch(() => null),
        ]);
        if (cancelled) return;
        const opts: LinkableJobOption[] = [];
        const props: Array<{ id: string; label: string }> = [];
        propertiesSnap?.docs.forEach((d) => {
          const prop = d.data() as any;
          const label = String(
            prop.name || prop.address?.line1 || (typeof prop.address === "string" ? prop.address : "") || d.id.slice(0, 8)
          ).trim();
          props.push({ id: d.id, label });
          opts.push({
            id: d.id,
            linkType: "property",
            label: `Property: ${label}`,
          });
        });
        projectsSnap?.docs.forEach((d) => {
          const p = d.data() as any;
          opts.push({
            id: d.id,
            linkType: "consultancy_project",
            label: `Project: ${p.title || d.id.slice(0, 8)}`,
          });
        });
        jobsSnap?.docs.forEach((d) => {
          const j = d.data() as any;
          opts.push({
            id: d.id,
            linkType: "platform_job",
            label: `Platform Job: ${j.title || d.id.slice(0, 8)}`,
          });
        });
        visitsSnap?.docs.forEach((d) => {
          const v = d.data() as any;
          opts.push({
            id: d.id,
            linkType: "site_visit",
            label: `Site Visit: ${v.title || v.customerName || d.id.slice(0, 8)}`,
          });
        });
        setPropertyOptions((prev) => {
          const merged = [...props];
          for (const existing of prev) {
            if (!merged.some((m) => m.id === existing.id)) merged.push(existing);
          }
          return merged;
        });
        setLinkableJobs((prev) => {
          const merged = [...opts];
          for (const existing of prev) {
            if (!merged.some((m) => m.linkType === existing.linkType && m.id === existing.id)) {
              merged.push(existing);
            }
          }
          return merged;
        });
      } catch {
        /* optional linking list */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  const access = payload?.access;
  const summary = payload?.summary;
  const entries = payload?.entries || [];
  const isVatRegistered = Boolean(payload?.isVatRegistered);
  const roleGroup = access?.roleGroup || "trades";

  const expenseCategories = useMemo(
    () =>
      getBookkeepingCategoriesForRole(roleGroup, "expense").filter(
        (c) => c.code !== "hmrc_mileage"
      ),
    [roleGroup]
  );
  const incomeCategories = useMemo(
    () =>
      getBookkeepingCategoriesForRole(roleGroup, "income").filter(
        (c) =>
          c.code !== "platform_job_income" &&
          c.code !== "site_visit_income" &&
          c.code !== "consultancy_project_income"
      ),
    [roleGroup]
  );

  // Keep selected expense/income category valid whenever roleGroup switches (e.g. Trades -> Consultancy)
  useEffect(() => {
    if (expenseCategories.length > 0 && !expenseCategories.some((c) => c.code === expCategory)) {
      setExpCategory(expenseCategories[0].code);
    }
    if (incomeCategories.length > 0 && !incomeCategories.some((c) => c.code === incCategory)) {
      setIncCategory(incomeCategories[0].code);
    }
  }, [expenseCategories, incomeCategories, expCategory, incCategory]);

  // Smart duplicate income warning against Auto-Synced AnyTrader invoices
  const duplicateIncomeMatch = useMemo(() => {
    const grossNum = Number(incGross);
    if (!Number.isFinite(grossNum) || grossNum <= 0 || !incDate) return null;
    return (
      entries.find(
        (e) =>
          e.entryType === "income" &&
          e.isAutoSynced &&
          e.entryDate === incDate &&
          Math.abs(e.grossAmountGbp - grossNum) < 0.02
      ) || null
    );
  }, [entries, incDate, incGross]);

  // Live HMRC mileage preview
  const mileagePreview = useMemo(() => {
    const miles = Number(milSingleMiles) || 0;
    return calculateHmrcMileageDeduction({
      vehicleType: milVehicle,
      singleWayMiles: miles,
      isRoundTrip: milRoundTrip,
      cumulativeTaxYearMilesBefore: payload?.cumulativeTaxYearCarVanMiles || 0,
    });
  }, [milVehicle, milSingleMiles, milRoundTrip, payload?.cumulativeTaxYearCarVanMiles]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((e) => {
      if (ledgerFilter === "income" && e.entryType !== "income") return false;
      if (ledgerFilter === "expenses" && e.entryType !== "expense") return false;
      if (
        ledgerFilter === "platform_fees" &&
        !(
          e.source === "auto_platform_commission" ||
          e.source === "auto_platform_subscription" ||
          e.source === "auto_platform_addon"
        )
      ) {
        return false;
      }
      if (ledgerFilter === "mileage" && e.entryType !== "mileage") return false;
      if (
        ledgerFilter === "client_recharges" &&
        e.accountingTreatment !== "client_disbursement"
      ) {
        return false;
      }
      if (!q) return true;
      return (
        e.counterpartyName.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        String(e.notes || "").toLowerCase().includes(q) ||
        String(e.categoryLabel || "").toLowerCase().includes(q) ||
        String(e.linkedLabel || "").toLowerCase().includes(q)
      );
    });
  }, [entries, ledgerFilter, searchQuery]);

  const parseLinkedSelection = (key: string) => {
    if (!key || key === "general") {
      return {
        linkType: "general" as const,
        linkedJobId: null,
        linkedSiteVisitId: null,
        linkedProjectId: null,
        linkedPropertyId: null,
        linkedLabel: null,
      };
    }
    const [kind, id] = key.split(":");
    const found = linkableJobs.find((j) => j.linkType === kind && j.id === id);
    if (kind === "property") {
      const propLabel =
        propertyOptions.find((p) => p.id === id)?.label ||
        found?.label.replace(/^Property:\s*/i, "") ||
        `Property ${id}`;
      return {
        linkType: "property" as const,
        linkedJobId: null,
        linkedSiteVisitId: null,
        linkedProjectId: null,
        linkedPropertyId: id,
        linkedLabel: propLabel,
      };
    }
    if (kind === "consultancy_project") {
      return {
        linkType: "consultancy_project" as const,
        linkedJobId: null,
        linkedSiteVisitId: null,
        linkedProjectId: id,
        linkedPropertyId: null,
        linkedLabel: found?.label || `Project ${id}`,
      };
    }
    if (kind === "site_visit") {
      return {
        linkType: "site_visit" as const,
        linkedJobId: null,
        linkedSiteVisitId: id,
        linkedProjectId: null,
        linkedPropertyId: null,
        linkedLabel: found?.label || `Site Visit ${id}`,
      };
    }
    return {
      linkType: "platform_job" as const,
      linkedJobId: id,
      linkedSiteVisitId: null,
      linkedProjectId: null,
      linkedPropertyId: null,
      linkedLabel: found?.label || `Job ${id}`,
    };
  };

  const handleConfirmSuggestedMaintenance = async (
    item: BookkeepingSuggestedExpense,
    treatment: BookkeepingAccountingTreatment = "agency_operating"
  ) => {
    if (!user) return;
    setConfirmingSuggestionId(item.suggestionId);
    try {
      const token = await user.getIdToken();
      const isDisbursement =
        roleGroup === "agency_property" && treatment === "client_disbursement";
      const resp = await fetch(getApiUrl("/api/bookkeeping/entries"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          entryType: "expense",
          entryDate: item.entryDate,
          counterpartyName: item.contractorName,
          description: item.description,
          notes: `Confirmed from completed AnyTrader contractor job (${item.jobId}).`,
          categoryCode: item.suggestedCategoryCode,
          grossAmountGbp: item.grossAmountGbp,
          vatAmountGbp: 0,
          paymentMethod: "stripe_platform",
          isAllowableForTax: true,
          accountingTreatment: isDisbursement ? "client_disbursement" : "agency_operating",
          rechargeStatus: isDisbursement ? "pending" : "na",
          linkType: item.linkedPropertyId ? "property" : "platform_job",
          linkedJobId: item.jobId,
          linkedPropertyId: item.linkedPropertyId,
          linkedLabel: item.linkedPropertyLabel,
          sourceRefId: item.suggestionId,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || "Could not confirm maintenance expense.");
      toast.success(
        isDisbursement
          ? `Added "${item.description}" (${fmtGbp(item.grossAmountGbp)}) to Client Recharges (Pending) — excluded from Agency P&L.`
          : `Added "${item.description}" (${fmtGbp(item.grossAmountGbp)}) to your ledger.`
      );
      await fetchLedger();
    } catch (err: any) {
      toast.error(err?.message || "Failed to confirm maintenance expense.");
    } finally {
      setConfirmingSuggestionId(null);
    }
  };

  const handleReviewSuggestedMaintenance = (
    item: BookkeepingSuggestedExpense,
    treatment: BookkeepingAccountingTreatment = "agency_operating"
  ) => {
    setExpDate(item.entryDate);
    setExpSupplier(item.contractorName);
    setExpDescription(item.description);
    setExpCategory(item.suggestedCategoryCode);
    setExpGross(String(item.grossAmountGbp));
    setExpVat("0");
    setExpPaymentMethod("stripe_platform");
    setExpNotes(`Completed AnyTrader contractor job (${item.jobId}).`);
    setExpSourceRefId(item.suggestionId);
    setExpAccountingTreatment(treatment);
    setExpRechargeStatus(treatment === "client_disbursement" ? "pending" : "na");
    if (item.linkedPropertyId) {
      setExpLinkedKey(`property:${item.linkedPropertyId}`);
    }
    setActiveTab("add_expense");
  };

  const handleUpdateEntryAccounting = async (
    entryId: string,
    patch: {
      accountingTreatment?: BookkeepingAccountingTreatment;
      rechargeStatus?: BookkeepingRechargeStatus;
    }
  ) => {
    if (!user) return;
    setUpdatingEntryId(entryId);
    try {
      const token = await user.getIdToken();
      const resp = await fetch(
        getApiUrl(`/api/bookkeeping/entries/${encodeURIComponent(entryId)}`),
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(patch),
        }
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || "Could not update entry treatment.");
      if (patch.rechargeStatus === "settled") {
        toast.success("Marked client recharge as Settled / Reimbursed.");
      } else if (patch.rechargeStatus === "pending") {
        toast.success("Marked client recharge as Pending.");
      } else if (patch.accountingTreatment === "client_disbursement") {
        toast.success("Moved to Client Recharges (excluded from Agency P&L & Input VAT).");
      } else if (patch.accountingTreatment === "agency_operating") {
        toast.success("Moved to Agency Operating Expense (included in Agency P&L & Input VAT).");
      }
      await fetchLedger();
    } catch (err: any) {
      toast.error(err?.message || "Failed to update entry.");
    } finally {
      setUpdatingEntryId(null);
    }
  };

  const handleActivateTrial = async () => {
    if (!user) return;
    setStartingTrial(true);
    try {
      const token = await user.getIdToken();
      const resp = await fetch(getApiUrl("/api/bookkeeping/start-trial"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data?.error || "Could not activate trial.");
      }
      toast.success(
        data.alreadyUnlimited
          ? "Your top-tier subscription already includes unlimited Bookkeeping free forever."
          : "Your 1-month free Bookkeeping trial is now active!"
      );
      await fetchLedger();
    } catch (err: any) {
      toast.error(err?.message || "Failed to activate trial.");
    } finally {
      setStartingTrial(false);
    }
  };

  const handleSubscribeBookkeepingAddon = async () => {
    if (!user) return;
    setSubscribingAddon(true);
    try {
      const token = await user.getIdToken();
      const addonPrice = access?.monthlyAddonPriceGbp ?? 9.99;
      const resp = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: "price_bookkeeping_addon",
          tierName: "AnyTrader Bookkeeping & Accountant Pack",
          mode: "subscription",
          successUrl: `${window.location.origin}/bookkeeping?bookkeeping=success`,
          cancelUrl: `${window.location.origin}/bookkeeping`,
          metadata: {
            type: "bookkeeping_subscription",
            subscriptionType: "bookkeeping",
            userId: user.uid,
          },
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.url) {
        if (!isTrustedStripeOrAppRedirectUrl(data.url, window.location.origin)) {
          throw new Error("Stripe Checkout URL failed verification.");
        }
        window.location.href = data.url;
        return;
      }
      if (resp.ok && data.mock) {
        toast.success(`AnyTrader Bookkeeping Add-On activated (£${addonPrice.toFixed(2)}/mo)!`);
        await fetchLedger();
        return;
      }
      throw new Error(data?.error || "Could not start Bookkeeping subscription checkout.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to start Bookkeeping checkout.");
    } finally {
      setSubscribingAddon(false);
    }
  };

  useEffect(() => {
    if (searchParams.get("bookkeeping") === "success") {
      toast.success("AnyTrader Bookkeeping Add-On checkout completed! Your unlimited ledger is active.");
      const next = new URLSearchParams(searchParams);
      next.delete("bookkeeping");
      setSearchParams(next, { replace: true });
      void fetchLedger();
    }
  }, [searchParams]);

  const handleReceiptSelected = async (file: File | null) => {
    if (!file) return;
    try {
      const prepared = await prepareReceiptForUploadAndScan(file);
      setPreparedReceipt(prepared);
      toast.success(`Receipt ready (${prepared.fileName}). Click "AI Auto-Fill" or enter manually.`);
    } catch (err: any) {
      toast.error(err?.message || "Invalid receipt file.");
    }
  };

  const handleAiScanReceipt = async () => {
    if (!user || !preparedReceipt) return;
    setAiScanning(true);
    try {
      const token = await user.getIdToken();
      const resp = await fetch(getApiUrl("/api/bookkeeping/ai/scan-receipt"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          fileBase64: preparedReceipt.base64Data,
          mimeType: preparedReceipt.mimeType,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data?.error || "AI receipt extraction failed.");
      }
      if (data.supplierName) setExpSupplier(data.supplierName);
      if (data.entryDate) setExpDate(data.entryDate);
      if (data.grossAmountGbp > 0) setExpGross(String(data.grossAmountGbp));
      setExpVat(String(isVatRegistered ? data.vatAmountGbp || 0 : 0));
      if (data.description) setExpDescription(data.description);
      if (data.suggestedCategoryCode) setExpCategory(data.suggestedCategoryCode);
      if (data.receiptReference) {
        setExpNotes((prev) =>
          prev ? prev : `Receipt Ref: ${data.receiptReference}`
        );
      }
      setAiExtractionUsed(true);
      setAiConfidence(data.confidence || "medium");
      toast.success("Receipt scanned! Please review and confirm all fields before saving.");
    } catch (err: any) {
      toast.error(err?.message || "AI receipt scan unavailable. You can still save manually.");
    } finally {
      setAiScanning(false);
    }
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const grossNum = Number(expGross);
    if (!expSupplier.trim() || !Number.isFinite(grossNum) || grossNum <= 0) {
      toast.error("Enter a supplier name and amount greater than £0.00.");
      return;
    }

    setSavingExpense(true);
    try {
      let uploadedReceipt: { storagePath: string; mimeType: string; originalName: string } | null = null;
      if (preparedReceipt) {
        uploadedReceipt = await uploadBookkeepingReceiptToStorage({
          ownerUid: user.uid,
          draftKey: `exp_${Date.now()}`,
          prepared: preparedReceipt,
        });
      }

      const linked = parseLinkedSelection(expLinkedKey);
      const token = await user.getIdToken();
      const resp = await fetch(getApiUrl("/api/bookkeeping/entries"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          entryType: "expense",
          entryDate: expDate,
          counterpartyName: expSupplier.trim(),
          description: expDescription.trim() || expSupplier.trim(),
          notes: expNotes.trim(),
          categoryCode: expCategory,
          grossAmountGbp: grossNum,
          vatAmountGbp: isVatRegistered ? Math.max(0, Number(expVat) || 0) : 0,
          paymentMethod: expPaymentMethod,
          isAllowableForTax: true,
          accountingTreatment:
            roleGroup === "agency_property" ? expAccountingTreatment : "agency_operating",
          rechargeStatus:
            roleGroup === "agency_property" && expAccountingTreatment === "client_disbursement"
              ? expRechargeStatus === "settled"
                ? "settled"
                : "pending"
              : "na",
          ...linked,
          ...(expSourceRefId ? { sourceRefId: expSourceRefId } : {}),
          receiptStoragePath: uploadedReceipt?.storagePath || null,
          receiptMimeType: uploadedReceipt?.mimeType || null,
          receiptOriginalName: uploadedReceipt?.originalName || null,
          aiExtractionUsed,
          aiConfidence,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || "Failed to save expense.");

      toast.success(
        roleGroup === "agency_property" && expAccountingTreatment === "client_disbursement"
          ? "Saved to Client Recharges & Disbursements (excluded from Agency P&L)."
          : "Business expense saved to your bookkeeping ledger."
      );
      setExpSupplier("");
      setExpDescription("");
      setExpGross("");
      setExpVat("0");
      setExpNotes("");
      setExpSourceRefId(null);
      setExpAccountingTreatment("agency_operating");
      setExpRechargeStatus("pending");
      setPreparedReceipt(null);
      setAiExtractionUsed(false);
      setAiConfidence(null);
      setActiveTab("ledger");
      setSearchParams(selectedPropertyId ? { propertyId: selectedPropertyId } : {});
      await fetchLedger();
    } catch (err: any) {
      toast.error(err?.message || "Failed to save expense.");
    } finally {
      setSavingExpense(false);
    }
  };

  const handleSaveIncome = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const grossNum = Number(incGross);
    if (!incPayer.trim() || !Number.isFinite(grossNum) || grossNum <= 0) {
      toast.error("Enter the client / payer name and an income amount greater than £0.00.");
      return;
    }

    setSavingIncome(true);
    try {
      const linked = parseLinkedSelection(incLinkedKey);
      const token = await user.getIdToken();
      const resp = await fetch(getApiUrl("/api/bookkeeping/entries"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          entryType: "income",
          entryDate: incDate,
          counterpartyName: incPayer.trim(),
          description: incDescription.trim() || getBookkeepingCategoryLabel(incCategory, "income"),
          notes: incNotes.trim(),
          categoryCode: incCategory,
          grossAmountGbp: grossNum,
          vatAmountGbp: isVatRegistered ? Math.max(0, Number(incVat) || 0) : 0,
          paymentMethod: incPaymentMethod,
          ...linked,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || "Failed to record income.");

      toast.success("Manual income & notes saved to your ledger.");
      setIncPayer("");
      setIncDescription("");
      setIncGross("");
      setIncVat("0");
      setIncNotes("");
      setActiveTab("ledger");
      await fetchLedger();
    } catch (err: any) {
      toast.error(err?.message || "Failed to save income.");
    } finally {
      setSavingIncome(false);
    }
  };

  const handleSaveMileage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const milesNum = Number(milSingleMiles);
    if (!milOrigin.trim() || !milDestination.trim() || !Number.isFinite(milesNum) || milesNum <= 0) {
      toast.error("Enter start location, destination, and trip distance in miles.");
      return;
    }

    setSavingMileage(true);
    try {
      const linked = parseLinkedSelection(milLinkedKey);
      const token = await user.getIdToken();
      const resp = await fetch(getApiUrl("/api/bookkeeping/entries"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          entryType: "mileage",
          entryDate: milDate,
          originLabel: milOrigin.trim(),
          destinationLabel: milDestination.trim(),
          vehicleType: milVehicle,
          singleWayMiles: milesNum,
          isRoundTrip: milRoundTrip,
          notes: milNotes.trim(),
          ...linked,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || "Failed to log mileage trip.");

      toast.success(
        `Logged ${data.entry?.miles} miles (${fmtGbp(data.entry?.grossAmountGbp)} HMRC allowance).`
      );
      setMilOrigin("");
      setMilDestination("");
      setMilSingleMiles("");
      setMilNotes("");
      setActiveTab("ledger");
      await fetchLedger();
    } catch (err: any) {
      toast.error(err?.message || "Failed to log mileage.");
    } finally {
      setSavingMileage(false);
    }
  };

  const handleDeleteEntry = async (entryId: string) => {
    if (!user) return;
    setDeletingId(entryId);
    try {
      const token = await user.getIdToken();
      const resp = await fetch(
        getApiUrl(`/api/bookkeeping/entries/${encodeURIComponent(entryId)}`),
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || "Failed to delete entry.");
      toast.success("Entry archived from bookkeeping ledger.");
      setConfirmDeleteId(null);
      await fetchLedger();
    } catch (err: any) {
      toast.error(err?.message || "Could not delete entry.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleDownloadCsv = async () => {
    if (!user) return;
    setExportingCsv(true);
    try {
      const token = await user.getIdToken();
      const resp = await fetch(
        getApiUrl(`/api/bookkeeping/export/csv?${buildPeriodQueryString()}`),
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || "CSV export failed.");

      const blob = new Blob([data.csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = data.filename || "AnyTrader_Accountant_Pack.csv";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success("Formula-safe Accountant CSV downloaded.");
    } catch (err: any) {
      toast.error(err?.message || "Could not download CSV.");
    } finally {
      setExportingCsv(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!payload) return;
    try {
      const selectedPropLabel = selectedPropertyId
        ? propertyOptions.find((p) => p.id === selectedPropertyId)?.label ||
          payload.summary.propertyBreakdown[0]?.propertyLabel ||
          selectedPropertyId
        : null;
      await downloadBookkeepingAccountantPdf({
        businessName: payload.businessName,
        roleGroup: payload.access.roleGroup,
        roleGroupLabel: payload.access.roleGroupLabel,
        periodLabel: payload.period.label,
        propertyFilterLabel: selectedPropLabel,
        startDate: payload.period.startDate,
        endDate: payload.period.endDate,
        isVatRegistered: payload.isVatRegistered,
        vatNumber: payload.vatNumber,
        entries: payload.entries,
        summary: payload.summary,
      });
      toast.success("Branded Accountant Pack PDF downloaded.");
    } catch (err: any) {
      toast.error(err?.message || "Could not generate PDF pack.");
    }
  };

  if (!user) {
    return (
      <div className="max-w-2xl mx-auto py-12 px-4">
        <div className="bg-white rounded-2xl border border-black p-6 text-center space-y-3">
          <Lock className="w-8 h-8 mx-auto text-black" />
          <h1 className="text-lg font-black text-black">Sign in Required</h1>
          <p className="text-xs font-medium text-black">
            Sign in to your AnyTrader account to access Bookkeeping & Accountant Packs.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-6 py-6 pb-24 space-y-5">
      {/* Executive Dark Header */}
      <div className="bg-slate-900 text-white rounded-2xl border border-white/20 p-5 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-300 uppercase tracking-wide">
              <span>AnyTrader Bookkeeping</span>
              <span>•</span>
              <span>{payload?.access.roleGroupLabel || "Trades & Field Services"}</span>
              {payload?.isVatRegistered && (
                <>
                  <span>•</span>
                  <span className="text-emerald-300">VAT Registered ({payload.vatNumber})</span>
                </>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
              {payload?.businessName || profile?.businessName || profile?.name || "Trade Bookkeeping"}
            </h1>
            <p className="text-xs text-slate-300 font-medium max-w-2xl">
              Auto-synced AnyTrader income & platform fees, manual off-platform income with notes, AI receipt capture, HMRC mileage, and accountant-ready Monthly, Quarterly & UK Tax Year packs.
            </p>
          </div>

          {/* Tier & Trial Status Chip */}
          <div className="flex flex-col sm:items-end gap-2 shrink-0">
            {access?.isTopTierUnlimited && (
              <div className="px-3.5 py-2 rounded-xl bg-emerald-500/20 border border-white/20 text-xs font-extrabold text-emerald-200 flex items-center gap-2">
                <Crown className="w-4 h-4 text-amber-300" />
                <span>
                  {access.includedVia === "site_visit_team"
                    ? "Site Visit Team"
                    : access.tierLabel}{" "}
                  — Included Free Forever
                </span>
              </div>
            )}
            {access?.hasPaidAddonSubscription && !access?.isTopTierUnlimited && (
              <div className="px-3.5 py-2 rounded-xl bg-emerald-500/20 border border-white/20 text-xs font-extrabold text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-300" />
                <span>
                  Bookkeeping Add-On Active (£{access.monthlyAddonPriceGbp.toFixed(2)}/mo)
                </span>
              </div>
            )}
            {access?.isTrial && (
              <div className="px-3.5 py-2 rounded-xl bg-amber-400/20 border border-white/20 text-xs font-extrabold text-amber-200 flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-300" />
                <span>
                  1-Month Trial Active • {access.trialDaysRemaining}{" "}
                  {access.trialDaysRemaining === 1 ? "day" : "days"} left
                </span>
              </div>
            )}
            {access?.canExport && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  disabled={loading || !payload}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-white text-black font-black text-xs border border-black hover:bg-slate-100 flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <FileText className="w-4 h-4" />
                  PDF Accountant Pack
                </button>
                <button
                  type="button"
                  onClick={handleDownloadCsv}
                  disabled={loading || exportingCsv || !payload}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 text-black font-black text-xs border border-black hover:bg-emerald-400 flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  {exportingCsv ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FileSpreadsheet className="w-4 h-4" />
                  )}
                  Export CSV
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Error State */}
      {loadError && (
        <div className="bg-red-50 rounded-2xl border border-black p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-black text-xs font-bold">
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={fetchLedger}
            className="min-h-[40px] px-3 py-1.5 rounded-xl bg-white border border-black text-xs font-black text-black hover:bg-slate-100 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Entitlement Gate Banners (1-Month Trial Activation / Read-Only Archive / £9.99/mo Add-On / Top-Tier Upgrade) */}
      {access && !access.isTopTierUnlimited && !access.hasPaidAddonSubscription && access.canStartTrial && (
        <div className="bg-white rounded-2xl border border-black p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-black text-black">
              Activate Your Included 1-Month Bookkeeping Trial ({access.tierLabel})
            </h2>
            <p className="text-xs font-medium text-black leading-relaxed max-w-2xl">
              Your {access.tierLabel} plan includes 30 days of full AnyTrader Bookkeeping free of charge. After 30 days, continue for{" "}
              <strong>£{access.monthlyAddonPriceGbp.toFixed(2)}/mo</strong> or upgrade to{" "}
              <strong>{access.topTierLabel}</strong> where Bookkeeping is included free forever.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleActivateTrial}
              disabled={startingTrial}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {startingTrial ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4 text-emerald-400" />}
              Start 30-Day Free Trial
            </button>
            <button
              type="button"
              onClick={handleSubscribeBookkeepingAddon}
              disabled={subscribingAddon}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-black font-black text-xs border border-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {subscribingAddon ? <Loader2 className="w-4 h-4 animate-spin" /> : <Receipt className="w-4 h-4" />}
              Subscribe £{access.monthlyAddonPriceGbp.toFixed(2)}/mo
            </button>
          </div>
        </div>
      )}

      {access && access.isReadOnlyArchive && (
        <div className="bg-amber-50 rounded-2xl border border-black p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Lock className="w-5 h-5 text-black shrink-0 mt-0.5" />
            <div className="text-xs text-black space-y-0.5">
              <p className="font-black">
                {access.lockReason === "trial_expired"
                  ? "1-Month Trial Ended — Read-Only HMRC Archive Active"
                  : "Subscription Inactive — Read-Only HMRC Archive Active"}
              </p>
              <p className="font-medium">
                You can still view all past entries and download Monthly, Quarterly, and UK Tax Year PDF & CSV Accountant Packs. Subscribe for{" "}
                <strong>£{access.monthlyAddonPriceGbp.toFixed(2)}/mo</strong> or upgrade to{" "}
                <strong>{access.topTierLabel}</strong> (included free forever).
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSubscribeBookkeepingAddon}
              disabled={subscribingAddon}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {subscribingAddon ? <Loader2 className="w-4 h-4 animate-spin" /> : <Receipt className="w-4 h-4 text-emerald-400" />}
              Subscribe £{access.monthlyAddonPriceGbp.toFixed(2)}/mo
            </button>
            <Link
              to={access.upgradeRoute}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-black font-black text-xs border border-black flex items-center justify-center gap-1.5"
            >
              <Crown className="w-4 h-4 text-amber-600" />
              Get Free on Top Tier
            </Link>
          </div>
        </div>
      )}

      {access && access.lockReason === "upgrade_required" && (
        <div className="bg-white rounded-2xl border border-black p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-lg font-black text-black">
                Unlock AnyTrader Bookkeeping & Accountant Packs
              </h2>
              <p className="text-xs font-medium text-black max-w-2xl leading-relaxed">
                Subscribe standalone for <strong>£{access.monthlyAddonPriceGbp.toFixed(2)}/month</strong> on any lower tier (including Free Explorer, Silver, Gold, Site Visit Solo & Site Visit Pro), or get it{" "}
                <strong>included free forever</strong> on{" "}
                <strong>{access.topTierLabel}</strong>.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleSubscribeBookkeepingAddon}
                disabled={subscribingAddon}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {subscribingAddon ? <Loader2 className="w-4 h-4 animate-spin" /> : <Receipt className="w-4 h-4 text-emerald-400" />}
                Subscribe £{access.monthlyAddonPriceGbp.toFixed(2)}/mo
              </button>
              <Link
                to={access.upgradeRoute}
                className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 text-black font-black text-xs border border-black flex items-center justify-center gap-1.5"
              >
                <Crown className="w-4 h-4 text-amber-600" />
                Included Free on Top Tier
              </Link>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            {[
              {
                title: "Auto-Synced Income & Fees",
                desc: "Paid AnyTrader jobs, Site Visits, commissions, subscriptions & add-ons sync automatically.",
              },
              {
                title: "Manual Income with Notes",
                desc: "Log off-platform cash/bank work with rich memo notes & smart duplicate invoice protection.",
              },
              {
                title: "AI Receipt Auto-Fill",
                desc: "Snap receipts on site—GPS metadata is stripped and Gemini pre-fills supplier, VAT & SA103 bucket.",
              },
              {
                title: "PDF & CSV Accountant Packs",
                desc: "Generate Monthly, Quarterly (MTD) & UK Tax Year packs for Xero, FreeAgent or your accountant.",
              },
            ].map((item) => (
              <div key={item.title} className="p-3.5 rounded-xl bg-slate-50 border border-black space-y-1">
                <p className="font-black text-black">{item.title}</p>
                <p className="text-[11px] font-medium text-black leading-snug">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main Active / Archive Workspace */}
      {access && (access.isEntitled || access.canReadHistorical) && (
        <>
          {/* Period Filter Bar */}
          <div className="bg-white rounded-2xl border border-black p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "tax_year", label: "UK Tax Year" },
                  { id: "quarterly", label: "Quarterly (MTD)" },
                  { id: "monthly", label: "Monthly" },
                  { id: "custom", label: "Custom" },
                ] as Array<{ id: BookkeepingPeriodPreset; label: string }>
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPreset(p.id)}
                  className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-black border border-black transition cursor-pointer ${
                    preset === p.id
                      ? "bg-slate-900 text-white"
                      : "bg-white text-black hover:bg-slate-100"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(preset === "tax_year" || preset === "quarterly") && (
                <select
                  aria-label="UK Tax Year"
                  value={taxYear}
                  onChange={(e) => setTaxYear(e.target.value)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-white text-black text-xs font-extrabold tabular-nums"
                >
                  {buildRecentTaxYearOptions().map((ty) => (
                    <option key={ty} value={ty}>
                      Tax Year {ty} (6 Apr – 5 Apr)
                    </option>
                  ))}
                </select>
              )}
              {preset === "quarterly" && (
                <select
                  aria-label="MTD Quarter"
                  value={quarter}
                  onChange={(e) => setQuarter(Number(e.target.value) as 1 | 2 | 3 | 4)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-white text-black text-xs font-extrabold"
                >
                  <option value={1}>Q1 (6 Apr – 5 Jul)</option>
                  <option value={2}>Q2 (6 Jul – 5 Oct)</option>
                  <option value={3}>Q3 (6 Oct – 5 Jan)</option>
                  <option value={4}>Q4 (6 Jan – 5 Apr)</option>
                </select>
              )}
              {preset === "monthly" && (
                <input
                  type="month"
                  aria-label="Reporting Month"
                  value={yearMonth}
                  onChange={(e) => setYearMonth(e.target.value)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-white text-black text-xs font-extrabold tabular-nums"
                />
              )}
              {preset === "custom" && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    aria-label="Start date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                    className="min-h-[40px] px-2.5 py-1.5 rounded-xl border border-black bg-white text-black text-xs font-extrabold tabular-nums"
                  />
                  <span className="text-xs font-black text-black">to</span>
                  <input
                    type="date"
                    aria-label="End date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    className="min-h-[40px] px-2.5 py-1.5 rounded-xl border border-black bg-white text-black text-xs font-extrabold tabular-nums"
                  />
                </div>
              )}
              {(roleGroup === "landlord" || roleGroup === "agency_property") && (
                <select
                  aria-label="Filter by Property or Estate"
                  value={selectedPropertyId}
                  onChange={(e) => setSelectedPropertyId(e.target.value)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-white text-black text-xs font-extrabold max-w-[220px] truncate"
                >
                  <option value="">
                    {roleGroup === "agency_property"
                      ? "All Estates / Managed Properties"
                      : "All Properties (Portfolio)"}
                  </option>
                  {propertyOptions.map((prop) => (
                    <option key={prop.id} value={prop.id}>
                      {prop.label}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={fetchLedger}
                disabled={loading}
                aria-label="Refresh ledger"
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-slate-50 hover:bg-slate-100 text-black text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                Refresh
              </button>
            </div>
          </div>

          {/* 4-Card KPI Strip (Tabular Numerals, Single Elevation, Crisp Black Borders) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-2xl border border-black p-4 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black uppercase text-black">
                  {roleGroup === "landlord"
                    ? "Rental & Property Income"
                    : roleGroup === "agency_property"
                    ? "Agency Income"
                    : "Total Income"}
                </span>
                <ArrowDownLeft className="w-4 h-4 text-emerald-700" />
              </div>
              <p className="text-2xl font-black text-black tabular-nums">
                {fmtGbp(summary?.totalIncomeGrossGbp || 0)}
              </p>
              <p className="text-[11px] font-bold text-black tabular-nums">
                {roleGroup === "landlord"
                  ? `SA105 Box 20 • ${summary?.propertyBreakdown?.length || 0} property group(s)`
                  : roleGroup === "agency_property"
                  ? `Fees, commissions & mgmt • ${summary?.propertyBreakdown?.length || 0} cost centre(s)`
                  : `Auto: ${fmtGbp(summary?.autoPlatformIncomeGrossGbp || 0)} • Manual: ${fmtGbp(summary?.manualIncomeGrossGbp || 0)}`}
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-black p-4 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black uppercase text-black">
                  {roleGroup === "landlord"
                    ? "Allowable SA105 Expenses"
                    : roleGroup === "agency_property"
                    ? "Agency Operating Exp."
                    : "Allowable Expenses"}
                </span>
                <ArrowUpRight className="w-4 h-4 text-red-700" />
              </div>
              <p className="text-2xl font-black text-black tabular-nums">
                {fmtGbp(summary?.totalAllowableExpensesGrossGbp || 0)}
              </p>
              <p className="text-[11px] font-bold text-black tabular-nums">
                AnyTrader: {fmtGbp(summary?.autoPlatformExpensesGrossGbp || 0)} • Mileage:{" "}
                {fmtGbp(summary?.mileageTotalDeductionGbp || 0)}
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-black p-4 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black uppercase text-black">
                  {roleGroup === "landlord"
                    ? "Net Property Profit"
                    : roleGroup === "agency_property"
                    ? "Agency Net Operating Profit"
                    : "Net Operating Profit"}
                </span>
                <Receipt className="w-4 h-4 text-black" />
              </div>
              <p className="text-2xl font-black text-black tabular-nums">
                {fmtGbp(summary?.netOperatingProfitGbp || 0)}
              </p>
              <p className="text-[11px] font-bold text-black tabular-nums">
                {isVatRegistered
                  ? `Net VAT: ${fmtGbp(summary?.vatSummary.netVatPayableGbp || 0)}`
                  : `${payload?.period.label || ""}`}
              </p>
            </div>

            {roleGroup === "landlord" ? (
              <div className="bg-slate-50 rounded-2xl border border-black p-4 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-black uppercase text-black">
                    Section 24 Finance (Box 44)
                  </span>
                  <Building2 className="w-4 h-4 text-black" />
                </div>
                <p className="text-2xl font-black text-black tabular-nums">
                  {fmtGbp(summary?.section24FinanceCostsGbp || 0)}
                </p>
                <p className="text-[11px] font-bold text-black tabular-nums">
                  20% Tax Credit: {fmtGbp(summary?.section24BasicRateCreditGbp || 0)} (Excluded from P&L)
                </p>
              </div>
            ) : roleGroup === "agency_property" ? (
              <div className="bg-slate-50 rounded-2xl border border-black p-4 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-black uppercase text-black">
                    Client Recharges (Sec. C)
                  </span>
                  <Building2 className="w-4 h-4 text-black" />
                </div>
                <p className="text-2xl font-black text-black tabular-nums">
                  {fmtGbp(summary?.clientDisbursementsTotalGbp || 0)}
                </p>
                <p className="text-[11px] font-bold text-black tabular-nums">
                  Pending: {fmtGbp(summary?.clientDisbursementsPendingGbp || 0)} • Settled:{" "}
                  {fmtGbp(summary?.clientDisbursementsSettledGbp || 0)}
                </p>
              </div>
            ) : (
              <div className="bg-slate-50 rounded-2xl border border-black p-4 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-black uppercase text-black">UK Tax Reserve Guide</span>
                  <Calculator className="w-4 h-4 text-black" />
                </div>
                <p className="text-2xl font-black text-black tabular-nums">
                  {fmtGbp(summary?.taxReserveEstimate.totalEstimatedReserveGbp || 0)}
                </p>
                <p className="text-[11px] font-bold text-black tabular-nums">
                  IT: {fmtGbp(summary?.taxReserveEstimate.incomeTaxGbp || 0)} • NI4:{" "}
                  {fmtGbp(summary?.taxReserveEstimate.class4NiGbp || 0)}
                </p>
              </div>
            )}
          </div>

          {/* Workspace Navigation Tabs */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: "ledger", label: `Ledger (${entries.length})`, icon: Receipt, writeOnly: false },
                { id: "add_expense", label: "+ Record Expense", icon: Camera, writeOnly: true },
                { id: "add_income", label: "+ Record Income", icon: Plus, writeOnly: true },
                { id: "mileage", label: "+ Log Mileage", icon: Car, writeOnly: true },
                { id: "accountant_pack", label: "Accountant Pack", icon: FileText, writeOnly: false },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const disabled = tab.writeOnly && !access.canWrite;
              return (
                <button
                  key={tab.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[44px] px-4 py-2 rounded-xl text-xs font-black border border-black flex items-center gap-1.5 transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    activeTab === tab.id
                      ? "bg-slate-900 text-white"
                      : "bg-white text-black hover:bg-slate-100"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* LANDLORD & AGENCY: Auto-Suggested Contractor Maintenance Queue */}
          {(roleGroup === "landlord" || roleGroup === "agency_property") &&
            (payload?.suggestedMaintenanceExpenses?.length || 0) > 0 && (
              <div className="bg-amber-50/70 rounded-2xl border border-black p-4 sm:p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wrench className="w-4 h-4 text-black shrink-0" />
                    <h2 className="text-sm font-black text-black">
                      Suggested AnyTrader Contractor Repairs ({payload?.suggestedMaintenanceExpenses?.length})
                    </h2>
                  </div>
                  <span className="text-[11px] font-bold text-black">
                    {roleGroup === "agency_property"
                      ? "Choose Agency Operating Cost or Recharged to Landlord (excluded from Agency P&L)"
                      : "Completed contractor jobs detected — confirm in 1 tap to add to SA105 expenses"}
                  </span>
                </div>
                <div className="space-y-2">
                  {(payload?.suggestedMaintenanceExpenses || []).slice(0, 6).map((item) => (
                    <div
                      key={item.suggestionId}
                      className="bg-white rounded-xl border border-black p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-black text-black truncate">
                            {item.description}
                          </span>
                          <span className="text-[11px] font-bold text-black bg-slate-100 border border-black px-2 py-0.5 rounded-lg">
                            {item.linkedPropertyLabel}
                          </span>
                        </div>
                        <p className="text-[11px] font-medium text-black tabular-nums">
                          {item.entryDate} • Contractor: <strong>{item.contractorName}</strong> • Category:{" "}
                          <strong>{item.suggestedCategoryLabel}</strong>
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <span className="text-sm font-black text-black tabular-nums mr-1">
                          {fmtGbp(item.grossAmountGbp)}
                        </span>
                        {access.canWrite && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleReviewSuggestedMaintenance(item)}
                              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-black font-black text-xs border border-black cursor-pointer"
                            >
                              Review
                            </button>
                            {roleGroup === "agency_property" ? (
                              <>
                                <button
                                  type="button"
                                  disabled={confirmingSuggestionId === item.suggestionId}
                                  onClick={() =>
                                    handleConfirmSuggestedMaintenance(item, "agency_operating")
                                  }
                                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                >
                                  {confirmingSuggestionId === item.suggestionId ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                                  )}
                                  Agency Cost
                                </button>
                                <button
                                  type="button"
                                  disabled={confirmingSuggestionId === item.suggestionId}
                                  onClick={() =>
                                    handleConfirmSuggestedMaintenance(item, "client_disbursement")
                                  }
                                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-black font-black text-xs border border-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                >
                                  Recharge Client
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={confirmingSuggestionId === item.suggestionId}
                                onClick={() =>
                                  handleConfirmSuggestedMaintenance(item, "agency_operating")
                                }
                                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                              >
                                {confirmingSuggestionId === item.suggestionId ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                                )}
                                Confirm & Add
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

          {/* LANDLORD & AGENCY: Per-Property SA105 / Estate Cost-Centre Breakdown */}
          {(roleGroup === "landlord" || roleGroup === "agency_property") &&
            summary &&
            summary.propertyBreakdown.length > 0 &&
            activeTab === "ledger" && (
              <div className="bg-white rounded-2xl border border-black p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-black" />
                    <h2 className="text-xs font-black uppercase text-black">
                      {roleGroup === "agency_property"
                        ? "Estate & Managed Property Cost-Centre Summary"
                        : "Per-Property Profit & Loss (SA105)"}
                    </h2>
                  </div>
                  {selectedPropertyId && (
                    <button
                      type="button"
                      onClick={() => setSelectedPropertyId("")}
                      className="text-xs font-black text-black underline cursor-pointer"
                    >
                      {roleGroup === "agency_property"
                        ? "Show All Estates"
                        : "Show All Properties"}
                    </button>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b-2 border-black text-[11px] font-black uppercase text-black">
                        <th className="py-2 pr-3">
                          {roleGroup === "agency_property" ? "Estate / Property" : "Property"}
                        </th>
                        <th className="py-2 pr-3 text-right">
                          {roleGroup === "agency_property" ? "Agency Income" : "Rent / Income"}
                        </th>
                        <th className="py-2 pr-3 text-right">
                          {roleGroup === "agency_property" ? "Agency Op. Exp." : "Allowable Exp."}
                        </th>
                        <th className="py-2 pr-3 text-right">
                          {roleGroup === "agency_property" ? "Client Recharges" : "Section 24"}
                        </th>
                        <th className="py-2 text-right">
                          {roleGroup === "agency_property" ? "Net Agency Profit" : "Net Property Profit"}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/15">
                      {summary.propertyBreakdown.map((row) => (
                        <tr key={row.propertyId}>
                          <td className="py-2.5 pr-3 font-black text-black">
                            {row.propertyId !== "unassigned" ? (
                              <button
                                type="button"
                                onClick={() => setSelectedPropertyId(row.propertyId)}
                                className="text-left hover:underline cursor-pointer"
                              >
                                {row.propertyLabel}
                              </button>
                            ) : (
                              row.propertyLabel
                            )}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-bold text-black tabular-nums">
                            {fmtGbp(row.grossIncomeGbp)}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-bold text-black tabular-nums">
                            {fmtGbp(row.allowableExpensesGbp)}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-bold text-black tabular-nums">
                            {fmtGbp(
                              roleGroup === "agency_property"
                                ? row.clientDisbursementsGbp
                                : row.section24FinanceCostsGbp
                            )}
                          </td>
                          <td className="py-2.5 text-right font-black text-black tabular-nums">
                            {fmtGbp(row.netPropertyProfitGbp)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

          {/* TAB 1: UNIFIED LEDGER */}
          {activeTab === "ledger" && (
            <div className="bg-white rounded-2xl border border-black p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: "all", label: "All Entries" },
                      { id: "income", label: "Income" },
                      { id: "expenses", label: "All Expenses" },
                      ...(roleGroup === "agency_property"
                        ? [{ id: "client_recharges" as LedgerFilter, label: "Client Recharges" }]
                        : []),
                      { id: "platform_fees", label: "AnyTrader Fees & Subs" },
                      { id: "mileage", label: "HMRC Mileage" },
                    ] as Array<{ id: LedgerFilter; label: string }>
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setLedgerFilter(f.id)}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-black border border-black transition cursor-pointer ${
                        ledgerFilter === f.id
                          ? "bg-slate-900 text-white"
                          : "bg-slate-50 text-black hover:bg-slate-100"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="w-4 h-4 text-black absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search supplier, payer, notes..."
                    className="w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-xl border border-black bg-white text-black text-xs font-bold placeholder:text-black/45"
                  />
                </div>
              </div>

              {roleGroup === "consultancy" && (
                <div className="p-3 rounded-xl bg-slate-50 border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="space-y-0.5">
                    <p className="font-black text-black">
                      Consultancy Projects Expense Bridge
                      {typeof payload?.legacyProjectExpenseCount === "number"
                        ? ` (${payload.legacyProjectExpenseCount} in period)`
                        : ""}
                    </p>
                    <p className="text-[11px] font-medium text-black">
                      Read-only bridge from your Consultancy Projects expense logs. Your existing project records stay completely untouched; toggle off if you prefer logging only receipt-backed Bookkeeping entries in statements.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={includeLegacyProjectExpenses}
                    onClick={() => setIncludeLegacyProjectExpenses((prev) => !prev)}
                    className={`min-h-[40px] px-3.5 py-1.5 rounded-xl border border-black text-xs font-black whitespace-nowrap shrink-0 cursor-pointer transition ${
                      includeLegacyProjectExpenses
                        ? "bg-slate-900 text-white"
                        : "bg-white text-black hover:bg-slate-100"
                    }`}
                  >
                    {includeLegacyProjectExpenses ? "Bridge: Included" : "Bridge: Excluded"}
                  </button>
                </div>
              )}

              {loading ? (
                <div className="space-y-2 py-6">
                  {[1, 2, 3, 4].map((row) => (
                    <div
                      key={row}
                      className="h-12 rounded-xl bg-slate-100 border border-black/20 animate-pulse"
                    />
                  ))}
                </div>
              ) : filteredEntries.length === 0 ? (
                <div className="p-8 rounded-2xl bg-slate-50 border border-black text-center space-y-3">
                  <Receipt className="w-8 h-8 mx-auto text-black" />
                  <h3 className="text-sm font-black text-black">
                    No bookkeeping entries in {payload?.period.label}
                  </h3>
                  <p className="text-xs font-medium text-black max-w-md mx-auto">
                    Paid AnyTrader invoices, commissions, and platform subscriptions appear automatically here. You can also record expenses, manual off-platform income with notes, or HMRC mileage trips.
                  </p>
                  {access.canWrite && (
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setActiveTab("add_expense")}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-black border border-black cursor-pointer"
                      >
                        + Record First Expense
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab("add_income")}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-white text-black text-xs font-black border border-black cursor-pointer"
                      >
                        + Record Manual Income
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b-2 border-black text-[11px] font-black uppercase text-black">
                        <th className="py-2.5 pr-3">Date</th>
                        <th className="py-2.5 pr-3">Counterparty & Details</th>
                        <th className="py-2.5 pr-3">Category</th>
                        <th className="py-2.5 pr-3">Source</th>
                        <th className="py-2.5 pr-3 text-right">Amount (£)</th>
                        <th className="py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/15">
                      {filteredEntries.map((item) => {
                        const isIncome = item.entryType === "income";
                        return (
                          <tr key={item.id} className="hover:bg-slate-50 align-top">
                            <td className="py-3 pr-3 font-bold text-black tabular-nums whitespace-nowrap">
                              {item.entryDate}
                            </td>
                            <td className="py-3 pr-3 text-black">
                              <p className="font-black text-black">{item.counterpartyName}</p>
                              <p className="text-[11px] font-medium text-black">
                                {item.description}
                                {item.entryType === "mileage" && item.miles
                                  ? ` • ${item.miles} mi (${item.appliedRateSummary})`
                                  : ""}
                              </p>
                              {item.notes && (
                                <p className="text-[11px] font-medium text-black/80 mt-0.5 italic">
                                  Note: {item.notes}
                                </p>
                              )}
                                {item.linkedLabel && (
                                  <p className="text-[10px] font-extrabold text-black mt-0.5">
                                    Linked: {item.linkedLabel}
                                  </p>
                                )}
                                {roleGroup === "agency_property" && item.entryType === "expense" && (
                                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                    {item.accountingTreatment === "client_disbursement" ? (
                                      <>
                                        <span className="text-[10px] font-black text-black bg-amber-100 border border-black px-2 py-0.5 rounded-md">
                                          Client Recharge •{" "}
                                          {item.rechargeStatus === "settled" ? "Settled" : "Pending"} (Excl. P&L)
                                        </span>
                                        {access.canWrite && !item.isAutoSynced && (
                                          <>
                                            <button
                                              type="button"
                                              disabled={updatingEntryId === item.id}
                                              onClick={() =>
                                                handleUpdateEntryAccounting(item.id, {
                                                  rechargeStatus:
                                                    item.rechargeStatus === "settled"
                                                      ? "pending"
                                                      : "settled",
                                                })
                                              }
                                              className="text-[10px] font-black text-black bg-white hover:bg-slate-100 border border-black px-2 py-0.5 rounded-md cursor-pointer disabled:opacity-50"
                                            >
                                              {item.rechargeStatus === "settled"
                                                ? "Mark Pending"
                                                : "Mark Settled"}
                                            </button>
                                            <button
                                              type="button"
                                              disabled={updatingEntryId === item.id}
                                              onClick={() =>
                                                handleUpdateEntryAccounting(item.id, {
                                                  accountingTreatment: "agency_operating",
                                                })
                                              }
                                              className="text-[10px] font-bold text-black underline cursor-pointer disabled:opacity-50"
                                            >
                                              Switch to Agency Cost
                                            </button>
                                          </>
                                        )}
                                      </>
                                    ) : (
                                      <>
                                        <span className="text-[10px] font-black text-black bg-slate-100 border border-black px-2 py-0.5 rounded-md">
                                          Agency Operating Cost
                                        </span>
                                        {access.canWrite && !item.isAutoSynced && (
                                          <button
                                            type="button"
                                            disabled={updatingEntryId === item.id}
                                            onClick={() =>
                                              handleUpdateEntryAccounting(item.id, {
                                                accountingTreatment: "client_disbursement",
                                                rechargeStatus: "pending",
                                              })
                                            }
                                            className="text-[10px] font-bold text-black underline cursor-pointer disabled:opacity-50"
                                          >
                                            Recharge to Landlord
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="py-3 pr-3 text-[11px] font-bold text-black">
                                {item.categoryLabel ||
                                  getBookkeepingCategoryLabel(item.categoryCode, item.entryType)}
                              </td>
                              <td className="py-3 pr-3 text-[11px] font-extrabold text-black whitespace-nowrap">
                                {item.isAutoSynced
                                  ? item.source === "auto_platform_commission"
                                    ? "Auto • Commission"
                                    : item.source === "auto_platform_subscription" ||
                                      item.source === "auto_platform_addon"
                                    ? "Auto • AnyTrader Fee"
                                    : item.source === "auto_consultancy_invoice"
                                    ? "Auto • Consultancy Invoice"
                                    : item.source === "auto_consultancy_project_expense"
                                    ? "Bridge • Project Expense"
                                    : "Auto • Platform Invoice"
                                  : item.receiptStoragePath
                                  ? "Manual • Receipt"
                                  : "Manual"}
                              </td>
                              <td
                                className={`py-3 pr-3 text-right font-black tabular-nums whitespace-nowrap ${
                                  isIncome ? "text-emerald-700" : "text-black"
                                }`}
                              >
                                {isIncome ? "+" : "−"}
                                {fmtGbp(item.grossAmountGbp)}
                                {isVatRegistered && item.vatAmountGbp > 0 && (
                                  <span className="block text-[10px] font-bold text-black/70">
                                    VAT {fmtGbp(item.vatAmountGbp)}
                                    {item.accountingTreatment === "client_disbursement"
                                      ? " (Excl.)"
                                      : ""}
                                  </span>
                                )}
                              </td>
                              <td className="py-3 text-right whitespace-nowrap">
                                {item.isAutoSynced ? (
                                  <span className="text-[10px] font-extrabold text-black/60">
                                    Locked
                                  </span>
                                ) : !access.canWrite ? (
                                  <span className="text-[10px] font-extrabold text-black/60">
                                    Archive
                                  </span>
                                ) : confirmDeleteId === item.id ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={deletingId === item.id}
                                      onClick={() => handleDeleteEntry(item.id)}
                                      className="px-2 py-1 rounded-lg bg-red-600 text-white text-[10px] font-black border border-black cursor-pointer"
                                    >
                                      {deletingId === item.id ? "..." : "Confirm"}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="px-2 py-1 rounded-lg bg-white text-black text-[10px] font-black border border-black cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(item.id)}
                                    aria-label="Delete entry"
                                    className="p-1.5 rounded-lg border border-black hover:bg-red-50 text-black cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </td>
                            </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: RECORD EXPENSE + RECEIPT AI SCAN */}
          {activeTab === "add_expense" && (
            <form
              onSubmit={handleSaveExpense}
              className="bg-white rounded-2xl border border-black p-5 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-black/15">
                <div>
                  <h2 className="text-base font-black text-black">Record Business Expense</h2>
                  <p className="text-xs font-medium text-black">
                    Snap a receipt photo for AI auto-fill or enter expense details manually. GPS EXIF metadata is stripped before upload.
                  </p>
                </div>
              </div>

              {/* Receipt Upload + AI Auto-Fill Box */}
              <div className="p-4 rounded-xl bg-slate-50 border border-black space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <p className="text-xs font-black text-black flex items-center gap-1.5">
                      <Camera className="w-4 h-4" />
                      Receipt Photo or PDF (Optional)
                    </p>
                    <p className="text-[11px] font-medium text-black">
                      {preparedReceipt
                        ? `Attached: ${preparedReceipt.fileName}`
                        : "Upload a merchant receipt (Screwfix, Toolstation, fuel, insurance, etc.) up to 10MB."}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="min-h-[44px] px-4 py-2 rounded-xl bg-white hover:bg-slate-100 text-black font-black text-xs border border-black flex items-center gap-1.5 cursor-pointer">
                      <Upload className="w-4 h-4" />
                      <span>{preparedReceipt ? "Replace Receipt" : "Upload / Snap Receipt"}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,application/pdf"
                        capture="environment"
                        className="hidden"
                        onChange={(e) => handleReceiptSelected(e.target.files?.[0] || null)}
                      />
                    </label>
                    {preparedReceipt && (
                      <button
                        type="button"
                        onClick={handleAiScanReceipt}
                        disabled={aiScanning}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {aiScanning ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Sparkles className="w-4 h-4 text-emerald-400" />
                        )}
                        <span>{aiScanning ? "Scanning Receipt..." : "AI Auto-Fill"}</span>
                      </button>
                    )}
                  </div>
                </div>
                {aiExtractionUsed && (
                  <div className="p-2.5 rounded-xl bg-emerald-50 border border-black text-[11px] font-bold text-black flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>
                      AI draft populated (confidence: {aiConfidence}). Please verify every field before clicking Save Expense.
                    </span>
                  </div>
                )}
              </div>

              {/* PHASE 4 AGENCY ACCOUNTING TREATMENT TOGGLE */}
              {roleGroup === "agency_property" && (
                <div className="p-4 rounded-xl bg-slate-50 border border-black space-y-3">
                  <div className="space-y-0.5">
                    <p className="text-xs font-black text-black">
                      Accounting Treatment (Quarterly & Yearly Statements) *
                    </p>
                    <p className="text-[11px] font-medium text-black">
                      Choose whether this expense is an Agency Operating Cost or a pass-through Client Disbursement recharged to a landlord or client.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setExpAccountingTreatment("agency_operating");
                        setExpRechargeStatus("na");
                      }}
                      className={`min-h-[48px] p-3 rounded-xl border border-black text-left transition cursor-pointer ${
                        expAccountingTreatment === "agency_operating"
                          ? "bg-slate-900 text-white"
                          : "bg-white text-black hover:bg-slate-100"
                      }`}
                    >
                      <p className="text-xs font-black">1. Agency Operating Expense</p>
                      <p
                        className={`text-[11px] font-medium mt-0.5 ${
                          expAccountingTreatment === "agency_operating"
                            ? "text-slate-200"
                            : "text-black"
                        }`}
                      >
                        Included in Agency P&L & Agency Input VAT (Section B).
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setExpAccountingTreatment("client_disbursement");
                        if (expRechargeStatus === "na") setExpRechargeStatus("pending");
                      }}
                      className={`min-h-[48px] p-3 rounded-xl border border-black text-left transition cursor-pointer ${
                        expAccountingTreatment === "client_disbursement"
                          ? "bg-amber-100 text-black"
                          : "bg-white text-black hover:bg-slate-100"
                      }`}
                    >
                      <p className="text-xs font-black">
                        2. Recharged to Landlord / Client Disbursement
                      </p>
                      <p className="text-[11px] font-medium mt-0.5 text-black">
                        Strictly excluded from Agency P&L & Agency Input VAT — reported in Section C.
                      </p>
                    </button>
                  </div>
                  {expAccountingTreatment === "client_disbursement" && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-xs font-black text-black">Recharge Settlement Status:</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setExpRechargeStatus("pending")}
                          className={`min-h-[38px] px-3 py-1.5 rounded-xl border border-black text-xs font-black cursor-pointer ${
                            expRechargeStatus !== "settled"
                              ? "bg-slate-900 text-white"
                              : "bg-white text-black"
                          }`}
                        >
                          Pending Recharge
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpRechargeStatus("settled")}
                          className={`min-h-[38px] px-3 py-1.5 rounded-xl border border-black text-xs font-black cursor-pointer ${
                            expRechargeStatus === "settled"
                              ? "bg-emerald-600 text-white"
                              : "bg-white text-black"
                          }`}
                        >
                          Recharged / Settled
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Expense Date *</span>
                  <input
                    type="date"
                    required
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold tabular-nums"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Supplier / Merchant *</span>
                  <input
                    type="text"
                    required
                    placeholder="e.g., Screwfix, Shell, Toolstation"
                    value={expSupplier}
                    onChange={(e) => setExpSupplier(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">HMRC SA103 Category *</span>
                  <select
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  >
                    {expenseCategories.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Gross Amount (£) *</span>
                  <input
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    placeholder="0.00"
                    value={expGross}
                    onChange={(e) => setExpGross(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-black tabular-nums"
                  />
                </label>

                {isVatRegistered && (
                  <label className="block space-y-1">
                    <span className="text-xs font-black text-black">Input VAT (£)</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={expVat}
                      onChange={(e) => setExpVat(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-black tabular-nums"
                    />
                  </label>
                )}

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Payment Method</span>
                  <select
                    value={expPaymentMethod}
                    onChange={(e) =>
                      setExpPaymentMethod(e.target.value as BookkeepingPaymentMethod)
                    }
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  >
                    <option value="card">Business Debit / Credit Card</option>
                    <option value="bank_transfer">Bank Transfer</option>
                    <option value="cash">Cash</option>
                    <option value="trade_account">Trade Merchant Account</option>
                    <option value="other">Other</option>
                  </select>
                </label>

                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs font-black text-black">Description *</span>
                  <input
                    type="text"
                    required
                    placeholder="e.g., Copper pipe & compression fittings for kitchen leak"
                    value={expDescription}
                    onChange={(e) => setExpDescription(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Link to Job / Site Visit</span>
                  <select
                    value={expLinkedKey}
                    onChange={(e) => setExpLinkedKey(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  >
                    <option value="general">General Business Overhead</option>
                    {linkableJobs.map((j) => (
                      <option key={`${j.linkType}:${j.id}`} value={`${j.linkType}:${j.id}`}>
                        {j.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-black text-black">Notes / Memo (Optional)</span>
                <textarea
                  rows={2}
                  maxLength={1000}
                  placeholder="Receipt reference, warranty note, or accountant reminder..."
                  value={expNotes}
                  onChange={(e) => setExpNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-medium"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveTab("ledger")}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-white hover:bg-slate-100 text-black font-black text-xs border border-black cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingExpense}
                  className="min-h-[44px] px-6 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {savingExpense && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Save Expense</span>
                </button>
              </div>
            </form>
          )}

          {/* TAB 3: RECORD MANUAL OFF-PLATFORM INCOME WITH NOTES */}
          {activeTab === "add_income" && (
            <form
              onSubmit={handleSaveIncome}
              className="bg-white rounded-2xl border border-black p-5 space-y-5"
            >
              <div className="pb-3 border-b border-black/15">
                <h2 className="text-base font-black text-black">
                  Record Manual / Off-Platform Income
                </h2>
                <p className="text-xs font-medium text-black">
                  Paid AnyTrader jobs and Site Visit Pro invoices sync automatically. Use this form for private bank-transfer, cash, or card jobs outside the platform—with notes so you always remember where the income came from.
                </p>
              </div>

              {duplicateIncomeMatch && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-black flex items-start gap-2.5 text-xs text-black">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-black">Possible Duplicate Detected</p>
                    <p className="font-medium">
                      An auto-synced AnyTrader invoice ({duplicateIncomeMatch.counterpartyName} —{" "}
                      {fmtGbp(duplicateIncomeMatch.grossAmountGbp)} on {duplicateIncomeMatch.entryDate})
                      is already in your ledger. Only save this manual entry if it is a separate off-platform payment.
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Payment Date *</span>
                  <input
                    type="date"
                    required
                    value={incDate}
                    onChange={(e) => setIncDate(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold tabular-nums"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Client / Payer Name *</span>
                  <input
                    type="text"
                    required
                    placeholder="e.g., Mrs Patel — 14 High Street"
                    value={incPayer}
                    onChange={(e) => setIncPayer(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Income Category *</span>
                  <select
                    value={incCategory}
                    onChange={(e) => setIncCategory(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  >
                    {incomeCategories.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Gross Received (£) *</span>
                  <input
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    placeholder="0.00"
                    value={incGross}
                    onChange={(e) => setIncGross(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-black tabular-nums"
                  />
                </label>

                {isVatRegistered && (
                  <label className="block space-y-1">
                    <span className="text-xs font-black text-black">Output VAT Included (£)</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={incVat}
                      onChange={(e) => setIncVat(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-black tabular-nums"
                    />
                  </label>
                )}

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Payment Method</span>
                  <select
                    value={incPaymentMethod}
                    onChange={(e) =>
                      setIncPaymentMethod(e.target.value as BookkeepingPaymentMethod)
                    }
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  >
                    <option value="bank_transfer">Bank Transfer (BACS / Faster Payments)</option>
                    <option value="cash">Cash</option>
                    <option value="card">Card Reader (SumUp / Zettle / Terminal)</option>
                    <option value="other">Other</option>
                  </select>
                </label>

                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs font-black text-black">Work Summary / Description *</span>
                  <input
                    type="text"
                    required
                    placeholder="e.g., Boiler annual service & radiator bleed"
                    value={incDescription}
                    onChange={(e) => setIncDescription(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Link to Job / Visit (Optional)</span>
                  <select
                    value={incLinkedKey}
                    onChange={(e) => setIncLinkedKey(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  >
                    <option value="general">Off-Platform / General</option>
                    {linkableJobs.map((j) => (
                      <option key={`${j.linkType}:${j.id}`} value={`${j.linkType}:${j.id}`}>
                        {j.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-black text-black">
                  Income Notes / Source Reminder (Included on Accountant Packs)
                </span>
                <textarea
                  rows={3}
                  maxLength={1000}
                  placeholder="Add a clear note to remind yourself & your accountant where this income came from (e.g., 'Referral from John Smith, paid into Starling business account ref #4421')."
                  value={incNotes}
                  onChange={(e) => setIncNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-medium"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveTab("ledger")}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-white hover:bg-slate-100 text-black font-black text-xs border border-black cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingIncome}
                  className="min-h-[44px] px-6 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs border border-black flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {savingIncome && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Save Income</span>
                </button>
              </div>
            </form>
          )}

          {/* TAB 4: HMRC MILEAGE TRACKER */}
          {activeTab === "mileage" && (
            <form
              onSubmit={handleSaveMileage}
              className="bg-white rounded-2xl border border-black p-5 space-y-5"
            >
              <div className="pb-3 border-b border-black/15 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-black text-black">HMRC Business Mileage Logger</h2>
                  <p className="text-xs font-medium text-black">
                    Car/Van: 45p/mile for first 10,000 UK tax-year miles, 25p/mile thereafter. Motorcycle: 24p/mile.
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-black text-right">
                  <p className="text-[10px] font-black uppercase text-black">
                    Current Tax Year Car/Van Miles
                  </p>
                  <p className="text-sm font-black text-black tabular-nums">
                    {(payload?.cumulativeTaxYearCarVanMiles || 0).toLocaleString("en-GB")} /{" "}
                    {HMRC_CAR_VAN_FIRST_BAND_MILES.toLocaleString("en-GB")} mi @ 45p
                  </p>
                </div>
              </div>

              {/* 10,000-Mile Progress Bar */}
              <div className="space-y-1">
                <div className="h-2.5 w-full rounded-full bg-slate-100 border border-black overflow-hidden">
                  <div
                    className="h-full bg-slate-900 transition-all"
                    style={{
                      width: `${Math.min(
                        100,
                        ((payload?.cumulativeTaxYearCarVanMiles || 0) /
                          HMRC_CAR_VAN_FIRST_BAND_MILES) *
                          100
                      )}%`,
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Trip Date *</span>
                  <input
                    type="date"
                    required
                    value={milDate}
                    onChange={(e) => setMilDate(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold tabular-nums"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">From (Origin) *</span>
                  <input
                    type="text"
                    required
                    placeholder="e.g., Base / Yard SW11"
                    value={milOrigin}
                    onChange={(e) => setMilOrigin(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">To (Destination) *</span>
                  <input
                    type="text"
                    required
                    placeholder="e.g., Client Site KT2 6AB"
                    value={milDestination}
                    onChange={(e) => setMilDestination(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Vehicle Type</span>
                  <select
                    value={milVehicle}
                    onChange={(e) =>
                      setMilVehicle(e.target.value as BookkeepingVehicleType)
                    }
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  >
                    <option value="car_van">Car / Van (45p / 25p)</option>
                    <option value="motorcycle">Motorcycle (24p)</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">One-Way Miles *</span>
                  <input
                    type="number"
                    required
                    min="0.1"
                    max="2000"
                    step="0.1"
                    placeholder="e.g., 14.5"
                    value={milSingleMiles}
                    onChange={(e) => setMilSingleMiles(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-black tabular-nums"
                  />
                </label>

                <div className="flex items-end">
                  <label className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-slate-50 flex items-center justify-between cursor-pointer">
                    <span className="text-xs font-black text-black">Round Trip (×2)</span>
                    <input
                      type="checkbox"
                      checked={milRoundTrip}
                      onChange={(e) => setMilRoundTrip(e.target.checked)}
                      className="w-4 h-4 accent-slate-900"
                    />
                  </label>
                </div>

                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs font-black text-black">Trip Purpose / Notes</span>
                  <input
                    type="text"
                    placeholder="e.g., Materials pickup + emergency boiler repair"
                    value={milNotes}
                    onChange={(e) => setMilNotes(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-black text-black">Link to Job / Visit</span>
                  <select
                    value={milLinkedKey}
                    onChange={(e) => setMilLinkedKey(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  >
                    <option value="general">General Business Travel</option>
                    {linkableJobs.map((j) => (
                      <option key={`${j.linkType}:${j.id}`} value={`${j.linkType}:${j.id}`}>
                        {j.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Real-Time Deduction Preview */}
              <div className="p-4 rounded-xl bg-slate-50 border border-black flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-black">
                  <p className="font-black">
                    Calculated HMRC Claim: {mileagePreview.effectiveMiles} miles ({mileagePreview.appliedRateSummary})
                  </p>
                  <p className="text-[11px] font-medium">
                    Automatically added to your allowable expenses and UK Tax Reserve.
                  </p>
                </div>
                <p className="text-xl font-black text-black tabular-nums">
                  {fmtGbp(mileagePreview.deductionGbp)}
                </p>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab("ledger")}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-white hover:bg-slate-100 text-black font-black text-xs border border-black cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingMileage}
                  className="min-h-[44px] px-6 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {savingMileage && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Log HMRC Mileage</span>
                </button>
              </div>
            </form>
          )}

          {/* TAB 5: ACCOUNTANT PACK PREVIEW & DOWNLOAD */}
          {activeTab === "accountant_pack" && summary && (
            <div className="bg-white rounded-2xl border border-black p-5 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-black/15">
                <div>
                  <h2 className="text-base font-black text-black">
                    Accountant Pack — {payload?.period.label}
                  </h2>
                  <p className="text-xs font-medium text-black">
                    Ready to hand directly to your UK accountant or import into Xero, FreeAgent, QuickBooks, or Sage.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadPdf}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    Download Branded PDF
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadCsv}
                    disabled={exportingCsv}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-black font-black text-xs border border-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {exportingCsv ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FileSpreadsheet className="w-4 h-4" />
                    )}
                    Download Formula-Safe CSV
                  </button>
                </div>
              </div>

              {/* Per-Property SA105 / Estate Cost-Centre Breakdown in Accountant Pack */}
              {(roleGroup === "landlord" || roleGroup === "agency_property") &&
                summary.propertyBreakdown.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-black uppercase text-black">
                      {roleGroup === "agency_property"
                        ? "Estate & Managed Property Cost-Centre Summary"
                        : "Per-Property SA105 Profit & Loss Summary"}
                    </h3>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b-2 border-black text-[11px] font-black uppercase text-black">
                            <th className="py-2 pr-3">
                              {roleGroup === "agency_property" ? "Estate / Property" : "Property"}
                            </th>
                            <th className="py-2 pr-3 text-right">
                              {roleGroup === "agency_property" ? "Agency Income" : "Rent / Income"}
                            </th>
                            <th className="py-2 pr-3 text-right">
                              {roleGroup === "agency_property" ? "Agency Op. Exp." : "Allowable Exp."}
                            </th>
                            <th className="py-2 pr-3 text-right">
                              {roleGroup === "agency_property" ? "Client Recharges" : "Section 24"}
                            </th>
                            <th className="py-2 text-right">Net Profit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-black/15">
                          {summary.propertyBreakdown.map((row) => (
                            <tr key={row.propertyId}>
                              <td className="py-2.5 pr-3 font-black text-black">{row.propertyLabel}</td>
                              <td className="py-2.5 pr-3 text-right font-bold text-black tabular-nums">
                                {fmtGbp(row.grossIncomeGbp)}
                              </td>
                              <td className="py-2.5 pr-3 text-right font-bold text-black tabular-nums">
                                {fmtGbp(row.allowableExpensesGbp)}
                              </td>
                              <td className="py-2.5 pr-3 text-right font-bold text-black tabular-nums">
                                {fmtGbp(
                                  roleGroup === "agency_property"
                                    ? row.clientDisbursementsGbp
                                    : row.section24FinanceCostsGbp
                                )}
                              </td>
                              <td className="py-2.5 text-right font-black text-black tabular-nums">
                                {fmtGbp(row.netPropertyProfitGbp)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

              {/* Section C: Client Recharges & Disbursements Schedule in Accountant Pack */}
              {roleGroup === "agency_property" && summary.clientDisbursementsTotalGbp > 0 && (
                <div className="space-y-2 p-4 rounded-xl bg-amber-50/60 border border-black">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-black uppercase text-black">
                      Section C: Client Recharges & Disbursements (Strictly Excluded from Agency P&L & VAT)
                    </h3>
                    <span className="text-xs font-black text-black tabular-nums">
                      Total: {fmtGbp(summary.clientDisbursementsTotalGbp)} (Pending:{" "}
                      {fmtGbp(summary.clientDisbursementsPendingGbp)} • Settled:{" "}
                      {fmtGbp(summary.clientDisbursementsSettledGbp)})
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b-2 border-black text-[11px] font-black uppercase text-black">
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Property / Landlord</th>
                          <th className="py-2 pr-3">Contractor & Description</th>
                          <th className="py-2 pr-3">Status</th>
                          <th className="py-2 text-right">Amount (£)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-black/15">
                        {entries
                          .filter((e) => e.accountingTreatment === "client_disbursement")
                          .map((item) => (
                            <tr key={item.id}>
                              <td className="py-2 pr-3 font-bold text-black tabular-nums whitespace-nowrap">
                                {item.entryDate}
                              </td>
                              <td className="py-2 pr-3 font-black text-black">
                                {item.linkedLabel || "Client Property"}
                              </td>
                              <td className="py-2 pr-3 font-medium text-black">
                                {item.counterpartyName} — {item.description}
                              </td>
                              <td className="py-2 pr-3 font-black text-black uppercase">
                                {item.rechargeStatus === "settled" ? "Settled" : "Pending"}
                              </td>
                              <td className="py-2 text-right font-black text-black tabular-nums">
                                {fmtGbp(item.grossAmountGbp)}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Category Breakdown Table */}
              <div className="space-y-2">
                <h3 className="text-xs font-black uppercase text-black">
                  {roleGroup === "landlord"
                    ? "HMRC SA105 Property Expense Category Breakdown"
                    : roleGroup === "agency_property"
                    ? "Section B: Agency Operating Expenses by Category (Excl. Client Disbursements)"
                    : "HMRC SA103 Expense Category Breakdown"}
                </h3>
                {summary.expenseCategoryBreakdown.length === 0 ? (
                  <p className="text-xs font-medium text-black p-4 bg-slate-50 rounded-xl border border-black">
                    No allowable expenses recorded in this period.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b-2 border-black text-[11px] font-black uppercase text-black">
                          <th className="py-2 pr-3">Category</th>
                          <th className="py-2 pr-3">HMRC Reference</th>
                          <th className="py-2 pr-3 text-right">Entries</th>
                          <th className="py-2 text-right">Total (£)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-black/15">
                        {summary.expenseCategoryBreakdown.map((row) => (
                          <tr key={row.categoryCode}>
                            <td className="py-2.5 pr-3 font-black text-black">
                              {row.categoryLabel}
                            </td>
                            <td className="py-2.5 pr-3 font-medium text-black">{row.hmrcBox}</td>
                            <td className="py-2.5 pr-3 text-right font-bold text-black tabular-nums">
                              {row.entryCount}
                            </td>
                            <td className="py-2.5 text-right font-black text-black tabular-nums">
                              {fmtGbp(row.grossGbp)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Honest HMRC Disclaimer */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-black flex items-start gap-2.5 text-[11px] font-medium text-black">
                <Info className="w-4 h-4 text-black shrink-0 mt-0.5" />
                <p>{summary.taxReserveEstimate.disclaimer}</p>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
