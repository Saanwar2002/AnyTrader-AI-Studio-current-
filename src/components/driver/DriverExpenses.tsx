import React, { useState, useEffect, useMemo } from "react";
import {
  PieChart,
  Pie,
  Cell,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import {
  Plus,
  Car,
  ShieldAlert,
  Wrench,
  Receipt,
  FileText,
  Download,
  Camera,
  X,
  Lock,
  Unlock,
  Check,
  ChevronDown,
  Crown,
  Printer,
  FileSpreadsheet,
  RefreshCw,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { cn } from "@/src/lib/utils";
import {
  db,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  addDoc,
  serverTimestamp,
  doc,
  onSnapshot,
  updateDoc,
  deleteDoc,
  uploadStorageFile,
} from "@/src/firebase";
import { useAuth } from "../AuthProvider";
import { toast } from "sonner";
import { resolveRideFinancialSummary } from "@/src/lib/rideEarningsDisplay";
import {
  calculateHmrcMileageDeduction,
  escapeCsvCell,
  evaluateDriverBookkeepingAccess,
  getUkTaxYearBounds,
  getUkTaxYearStartYearForDate,
  resolveLiveDriverPricingConfig,
  type DriverBookkeepingAccess,
  type LiveDriverPricingConfig,
} from "@/src/lib/driverPricingAndBookkeeping";
import { isTrustedStripeOrAppRedirectUrl } from "@/src/lib/billingSubscriptionHelpers";
import {
  ALLOWED_DRIVER_EXPENSE_CATEGORIES,
  validateDriverExpenseInput,
  validateDriverReceiptFile,
} from "@/src/lib/driverExpenseValidation";

const CATEGORY_COLORS: Record<string, string> = {
  Fuel: "#3B82F6",
  Maintenance: "#F59E0B",
  Insurance: "#10B981",
  Tolls: "#06B6D4",
  Other: "#8B5CF6",
};

const CATEGORY_ICONS: Record<string, React.ReactNode> = {
  Fuel: <span className="text-[#3B82F6]">⛽</span>,
  Maintenance: <Wrench className="w-5 h-5 text-[#F59E0B]" />,
  Insurance: <ShieldAlert className="w-5 h-5 text-[#10B981]" />,
  Tolls: <Car className="w-5 h-5 text-[#06B6D4]" />,
  Other: <Receipt className="w-5 h-5 text-[#8B5CF6]" />,
};

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

type PeriodMode = "tax_year" | "monthly";

export interface DriverExpensesProps {
  onClose?: () => void;
  livePricingConfig?: LiveDriverPricingConfig;
  bookkeepingAccess?: DriverBookkeepingAccess;
  completedRides?: any[];
  fareConfig?: {
    baseFare: number;
    distanceRate: number;
    minFare: number;
    commissionRate: number;
    fixedTripFee: number;
  };
}

function parseExpenseDate(rawDate: unknown): Date | null {
  if (!rawDate) return null;
  if (typeof rawDate === "string") {
    const parts = rawDate.split("-");
    if (parts.length === 3) {
      const y = Number(parts[0]);
      const m = Number(parts[1]) - 1;
      const d = Number(parts[2]);
      if (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) {
        return new Date(y, m, d, 12, 0, 0);
      }
    }
    const parsed = new Date(rawDate);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof (rawDate as any)?.toDate === "function") {
    return (rawDate as any).toDate();
  }
  return null;
}

function parseRideDate(ride: any): Date | null {
  if (typeof ride?.completedAt?.toDate === "function") return ride.completedAt.toDate();
  if (typeof ride?.completedAt?.seconds === "number") return new Date(ride.completedAt.seconds * 1000);
  if (typeof ride?.createdAt?.toDate === "function") return ride.createdAt.toDate();
  if (typeof ride?.createdAt?.seconds === "number") return new Date(ride.createdAt.seconds * 1000);
  return null;
}

function extractRideMiles(ride: any): number {
  const direct = Number(ride?.distanceMiles);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const meters = Number(ride?.distanceInfo?.value);
  if (Number.isFinite(meters) && meters > 0) return meters / 1609.34;
  return 0;
}

function triggerCsvDownload(filename: string, csvLines: string[]) {
  const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function DriverExpenses({
  onClose: _onClose,
  livePricingConfig: propPricingConfig,
  bookkeepingAccess: propBookkeepingAccess,
  completedRides = [],
  fareConfig,
}: DriverExpensesProps) {
  const { user, profile } = useAuth();
  const currentUkTaxYear = getUkTaxYearStartYearForDate(new Date());

  const [periodMode, setPeriodMode] = useState<PeriodMode>("tax_year");
  const [selectedTaxYear, setSelectedTaxYear] = useState<number>(currentUkTaxYear);
  const [filterMonth, setFilterMonth] = useState<number>(new Date().getMonth());
  const [filterYear, setFilterYear] = useState<number>(new Date().getFullYear());

  const [fallbackRidesConfig, setFallbackRidesConfig] = useState<Record<string, any> | null>(null);
  const [fallbackGlobalTiers, setFallbackGlobalTiers] = useState<Record<string, any> | null>(null);

  const [showAllExpenses, setShowAllExpenses] = useState(false);
  const [showAddExpense, setShowAddExpense] = useState(false);
  const [showProModal, setShowProModal] = useState(false);
  const [allExpenses, setAllExpenses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [billingBusy, setBillingBusy] = useState<"bookkeeping" | "gold" | "manage" | null>(null);

  // Add/Edit Expense form state
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("Fuel");
  const [date, setDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  const [existingReceiptUrl, setExistingReceiptUrl] = useState<string | null>(null);
  const [existingReceiptStoragePath, setExistingReceiptStoragePath] = useState<string | null>(null);
  const [pendingReceiptFile, setPendingReceiptFile] = useState<File | null>(null);
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  // Subscribe to live pricing config only when rendered standalone without props
  useEffect(() => {
    if (propPricingConfig && propBookkeepingAccess) return;
    const unsubRides = onSnapshot(doc(db, "platform_config", "rides"), (snap) => {
      if (snap.exists()) setFallbackRidesConfig(snap.data());
    });
    const unsubTiers = onSnapshot(doc(db, "platform_config", "global_tiers"), (snap) => {
      if (snap.exists()) setFallbackGlobalTiers(snap.data());
    });
    return () => {
      unsubRides();
      unsubTiers();
    };
  }, [propPricingConfig, propBookkeepingAccess]);

  const resolvedPricingConfig = useMemo(
    () => propPricingConfig ?? resolveLiveDriverPricingConfig(fallbackRidesConfig, fallbackGlobalTiers),
    [propPricingConfig, fallbackRidesConfig, fallbackGlobalTiers]
  );

  const access = useMemo(
    () => propBookkeepingAccess ?? evaluateDriverBookkeepingAccess(profile, resolvedPricingConfig),
    [propBookkeepingAccess, profile, resolvedPricingConfig]
  );

  const isPro = access.isEntitled;

  const activeBounds = useMemo(() => {
    if (periodMode === "tax_year") {
      return getUkTaxYearBounds(selectedTaxYear);
    }
    const startDate = new Date(filterYear, filterMonth, 1, 0, 0, 0, 0);
    const endDate = new Date(filterYear, filterMonth + 1, 0, 23, 59, 59, 999);
    const label = `${MONTHS[filterMonth]} ${filterYear}`;
    return {
      startYear: filterYear,
      endYear: filterYear,
      startDate,
      endDate,
      shortLabel: label,
      label,
    };
  }, [periodMode, selectedTaxYear, filterMonth, filterYear]);

  const fetchExpenses = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const q = query(
        collection(db, "driver_expenses"),
        where("driverId", "==", user.uid),
        orderBy("date", "desc"),
        limit(250)
      );
      const snapshot = await getDocs(q);
      setAllExpenses(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.error("Failed to fetch expenses:", err);
      toast.error("Unable to load expenses right now.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!user) return;
    fetchExpenses();
  }, [user]);

  const expenses = useMemo(() => {
    return allExpenses.filter((exp) => {
      const d = parseExpenseDate(exp.date);
      if (!d) return false;
      return d >= activeBounds.startDate && d <= activeBounds.endDate;
    });
  }, [allExpenses, activeBounds]);

  const { totalSpend, categoryTotals, chartData } = useMemo(() => {
    let total = 0;
    const cats: Record<string, number> = {
      Fuel: 0,
      Maintenance: 0,
      Insurance: 0,
      Tolls: 0,
      Other: 0,
    };

    expenses.forEach((exp) => {
      const amt = Number(exp.amount) || 0;
      total += amt;
      if (cats[exp.category] !== undefined) {
        cats[exp.category] += amt;
      } else {
        cats.Other += amt;
      }
    });

    const chart = Object.entries(cats)
      .map(([name, value]) => ({ name, value }))
      .filter((d) => d.value > 0);

    return { totalSpend: total, categoryTotals: cats, chartData: chart };
  }, [expenses]);

  const filteredRides = useMemo(() => {
    return completedRides.filter((ride) => {
      const dt = parseRideDate(ride);
      if (!dt) return false;
      return dt >= activeBounds.startDate && dt <= activeBounds.endDate;
    });
  }, [completedRides, activeBounds]);

  const effectiveFareConfig = useMemo(
    () =>
      fareConfig ?? {
        baseFare: 3.5,
        distanceRate: 1.3,
        minFare: 5.0,
        commissionRate: access.isGoldIncluded
          ? resolvedPricingConfig.goldCommissionRate
          : resolvedPricingConfig.standardCommissionRate,
        fixedTripFee: access.isGoldIncluded
          ? resolvedPricingConfig.goldFixedTripFeeGbp
          : resolvedPricingConfig.standardFixedTripFeeGbp,
      },
    [fareConfig, access.isGoldIncluded, resolvedPricingConfig]
  );

  const periodFinancials = useMemo(() => {
    let grossFares = 0;
    let platformFees = 0;
    let passengerTips = 0;
    let netRideIncome = 0;
    let rideMiles = 0;

    for (const ride of filteredRides) {
      const summary = resolveRideFinancialSummary(ride, effectiveFareConfig);
      grossFares += summary.totalFarePaid;
      platformFees += summary.platformFee;
      passengerTips += summary.tipAmount;
      netRideIncome += summary.driverEarnings;
      rideMiles += extractRideMiles(ride);
    }

    const fallbackProfileMiles =
      periodMode === "tax_year" && selectedTaxYear === currentUkTaxYear && rideMiles === 0
        ? Number(profile?.totalBusinessMileage) || 0
        : 0;
    const totalMiles = rideMiles > 0 ? rideMiles : fallbackProfileMiles;
    const mileageCalc = calculateHmrcMileageDeduction(totalMiles);

    return {
      tripCount: filteredRides.length,
      grossFares: Math.round(grossFares * 100) / 100,
      platformFees: Math.round(platformFees * 100) / 100,
      passengerTips: Math.round(passengerTips * 100) / 100,
      netRideIncome: Math.round(netRideIncome * 100) / 100,
      totalMiles: Math.round(totalMiles * 10) / 10,
      mileageCalc,
      netProfitActualExpenses: Math.round((netRideIncome - totalSpend) * 100) / 100,
      netProfitMileageMethod: Math.round((netRideIncome - mileageCalc.deductionGbp) * 100) / 100,
    };
  }, [
    filteredRides,
    effectiveFareConfig,
    periodMode,
    selectedTaxYear,
    currentUkTaxYear,
    profile?.totalBusinessMileage,
    totalSpend,
  ]);

  const openAddExpense = () => {
    setEditingExpenseId(null);
    setShowDeleteConfirm(false);
    setAmount("");
    setCategory("Fuel");
    setDate(new Date().toISOString().split("T")[0]);
    setNotes("");
    setReceiptPreviewUrl(null);
    setExistingReceiptUrl(null);
    setExistingReceiptStoragePath(null);
    setPendingReceiptFile(null);
    setShowAddExpense(true);
  };

  const openEditExpense = (exp: any) => {
    setEditingExpenseId(exp.id);
    setShowDeleteConfirm(false);
    setAmount(String(exp.amount ?? ""));
    setCategory(exp.category || "Fuel");
    setDate(exp.date || new Date().toISOString().split("T")[0]);
    setNotes(exp.notes || "");
    const existingImg = exp.receiptUrl || exp.receiptImage || null;
    setReceiptPreviewUrl(existingImg);
    setExistingReceiptUrl(existingImg);
    setExistingReceiptStoragePath(exp.receiptStoragePath || null);
    setPendingReceiptFile(null);
    setShowAddExpense(true);
  };

  const startStripeCheckout = async (plan: "driver_bookkeeping" | "driver_gold") => {
    if (!user) return;
    setBillingBusy(plan === "driver_bookkeeping" ? "bookkeeping" : "gold");
    try {
      const token = await user.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage your subscription.");
        return;
      }

      const isGold = plan === "driver_gold";
      const res = await fetch("/api/create-checkout-session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key":
            typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `${plan}-${user.uid}-${Date.now()}`,
        },
        body: JSON.stringify({
          userId: user.uid,
          priceId: isGold ? "price_driver_gold" : "price_driver_bookkeeping",
          tierName: isGold ? "Gold Driver Subscription" : "AnyRoller Driver Bookkeeping Pro",
          mode: "subscription",
          metadata: {
            type: plan,
            subscriptionType: plan,
            userId: user.uid,
          },
          successUrl: `${window.location.origin}/billing?${plan}=success`,
          cancelUrl: `${window.location.origin}/billing?upgrade=cancelled`,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Unable to start Stripe Checkout.");
      }
      setShowProModal(false);
      if (data.url && isTrustedStripeOrAppRedirectUrl(data.url, window.location.origin)) {
        window.location.href = data.url;
      } else if (data.url) {
        toast.error("Blocked unexpected checkout redirect URL. Please try again.");
      } else if (data.mock) {
        toast.success(
          isGold
            ? "Gold Driver activated — Bookkeeping is now included FREE!"
            : "Driver Bookkeeping Pro activated!"
        );
      }
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || "Failed to start checkout.");
    } finally {
      setBillingBusy(null);
    }
  };

  const handleManageBookkeepingAddon = async (action: "cancel" | "reactivate") => {
    if (!user) return;
    setBillingBusy("manage");
    try {
      const token = await user.getIdToken();
      if (!token) {
        toast.error("Please sign in again to manage your subscription.");
        return;
      }
      const endpoint = action === "cancel" ? "/api/cancel-subscription" : "/api/reactivate-subscription";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ subscriptionType: "driver_bookkeeping" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Unable to update Driver Bookkeeping subscription right now.");
      }
      toast.success(
        action === "cancel"
          ? data.message || "Driver Bookkeeping will cancel at the end of your annual period."
          : "Driver Bookkeeping auto-renewal resumed!"
      );
      setShowProModal(false);
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || "Failed to update subscription status.");
    } finally {
      setBillingBusy(null);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const validation = validateDriverReceiptFile(file);
    if (!validation.valid) {
      toast.error(validation.error || "Invalid receipt photo.");
      e.target.value = "";
      return;
    }

    setPendingReceiptFile(file);
    const previewReader = new FileReader();
    previewReader.onload = (event) => {
      const result = event.target?.result;
      if (typeof result === "string") {
        setReceiptPreviewUrl(result);
      }
    };
    previewReader.readAsDataURL(file);
  };

  const handleSaveExpense = async () => {
    if (!user) return;

    const preCheck = validateDriverExpenseInput({
      amount,
      category,
      date,
      notes,
      receiptUrl: existingReceiptUrl,
      receiptStoragePath: existingReceiptStoragePath,
    });
    if (!preCheck.valid) {
      toast.error(preCheck.error || "Please check your expense details.");
      return;
    }

    if (pendingReceiptFile) {
      const receiptCheck = validateDriverReceiptFile(pendingReceiptFile);
      if (!receiptCheck.valid) {
        toast.error(receiptCheck.error || "Invalid receipt photo.");
        return;
      }
    }

    setIsSubmitting(true);
    try {
      let receiptUrl = existingReceiptUrl;
      let receiptStoragePath = existingReceiptStoragePath;

      if (pendingReceiptFile) {
        const safeName = pendingReceiptFile.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-60) || "receipt.jpg";
        const storagePath = `users/${user.uid}/private/driver_receipts/${Date.now()}_${safeName}`;
        const uploadedUrl = await uploadStorageFile(pendingReceiptFile, storagePath, {
          contentType: pendingReceiptFile.type || "image/jpeg",
          maxImageWidth: 1000,
          quality: 0.72,
        });
        receiptUrl = uploadedUrl;
        receiptStoragePath = uploadedUrl.startsWith("https://") ? storagePath : null;
      }

      const finalValidation = validateDriverExpenseInput({
        amount,
        category,
        date,
        notes,
        receiptUrl,
        receiptStoragePath,
      });
      if (!finalValidation.valid || !finalValidation.payload) {
        toast.error(finalValidation.error || "Please check your expense details.");
        return;
      }

      const payload: Record<string, any> = {
        ...finalValidation.payload,
      };

      if (editingExpenseId) {
        await updateDoc(doc(db, "driver_expenses", editingExpenseId), {
          ...payload,
          updatedAt: serverTimestamp(),
        });
        toast.success("Expense updated");
      } else {
        await addDoc(collection(db, "driver_expenses"), {
          ...payload,
          driverId: user.uid,
          createdAt: serverTimestamp(),
        });
        toast.success("Expense added");
      }
      setShowAddExpense(false);
      await fetchExpenses();
    } catch (err) {
      console.error("Error saving expense:", err);
      toast.error("Failed to save expense");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteExpense = async () => {
    if (!editingExpenseId) return;

    if (!showDeleteConfirm) {
      setShowDeleteConfirm(true);
      return;
    }

    setIsSubmitting(true);
    try {
      await deleteDoc(doc(db, "driver_expenses", editingExpenseId));
      toast.success("Expense deleted");
      setShowAddExpense(false);
      setShowDeleteConfirm(false);
      await fetchExpenses();
    } catch (err) {
      console.error("Error deleting expense:", err);
      toast.error("Failed to delete expense");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadExpensesCsv = () => {
    if (!isPro) {
      setShowProModal(true);
      return;
    }
    try {
      const rows = [
        ["Date", "Category", "Amount (GBP)", "Notes", "Receipt Link"].map(escapeCsvCell).join(","),
        ...expenses.map((e) =>
          [
            escapeCsvCell(e.date || ""),
            escapeCsvCell(e.category || "Other"),
            escapeCsvCell((Number(e.amount) || 0).toFixed(2)),
            escapeCsvCell(e.notes || ""),
            escapeCsvCell(
              typeof e.receiptUrl === "string" && e.receiptUrl.startsWith("https://")
                ? e.receiptUrl
                : ""
            ),
          ].join(",")
        ),
      ];

      const slug =
        periodMode === "tax_year"
          ? `TaxYear_${selectedTaxYear}_${selectedTaxYear + 1}`
          : `${filterYear}_${String(filterMonth + 1).padStart(2, "0")}`;
      triggerCsvDownload(`AnyRoller_Expenses_${slug}.csv`, rows);
      toast.success("Expenses CSV downloaded");
    } catch {
      toast.error("Failed to generate expenses CSV");
    }
  };

  const handleDownloadHmrcPnlCsv = () => {
    if (!isPro) {
      setShowProModal(true);
      return;
    }
    try {
      const lines: string[] = [];
      lines.push(["AnyRoller UK Driver HMRC Self-Assessment Summary", activeBounds.label].map(escapeCsvCell).join(","));
      lines.push(["Driver", profile?.name || profile?.displayName || user?.email || "Driver"].map(escapeCsvCell).join(","));
      lines.push(["Generated At", new Date().toISOString()].map(escapeCsvCell).join(","));
      lines.push("");

      lines.push(["SECTION 1: INCOME & DEDUCTIONS SUMMARY", "Amount (GBP)"].map(escapeCsvCell).join(","));
      lines.push(["Completed Trips", String(periodFinancials.tripCount)].map(escapeCsvCell).join(","));
      lines.push(["Gross Ride Fares", periodFinancials.grossFares.toFixed(2)].map(escapeCsvCell).join(","));
      lines.push(["Platform Commission & Fixed Fees", periodFinancials.platformFees.toFixed(2)].map(escapeCsvCell).join(","));
      lines.push(["Passenger Tips", periodFinancials.passengerTips.toFixed(2)].map(escapeCsvCell).join(","));
      lines.push(["Net Ride Income (After Platform Fees)", periodFinancials.netRideIncome.toFixed(2)].map(escapeCsvCell).join(","));
      lines.push(["Total Actual Business Expenses", totalSpend.toFixed(2)].map(escapeCsvCell).join(","));
      Object.entries(categoryTotals).forEach(([cat, val]) => {
        lines.push([`  - ${cat}`, val.toFixed(2)].map(escapeCsvCell).join(","));
      });
      lines.push(["Business Mileage Logged (miles)", periodFinancials.totalMiles.toFixed(1)].map(escapeCsvCell).join(","));
      lines.push(["HMRC Simplified Mileage Deduction (45p/25p)", periodFinancials.mileageCalc.deductionGbp.toFixed(2)].map(escapeCsvCell).join(","));
      lines.push(["Estimated Net Taxable Profit (Actual Expenses Method)", periodFinancials.netProfitActualExpenses.toFixed(2)].map(escapeCsvCell).join(","));
      lines.push(["Estimated Net Taxable Profit (HMRC Mileage Method)", periodFinancials.netProfitMileageMethod.toFixed(2)].map(escapeCsvCell).join(","));
      lines.push("");

      lines.push(["SECTION 2: ITEMIZED EXPENSES"].map(escapeCsvCell).join(","));
      lines.push(["Date", "Category", "Amount (GBP)", "Notes"].map(escapeCsvCell).join(","));
      expenses.forEach((e) => {
        lines.push(
          [
            escapeCsvCell(e.date || ""),
            escapeCsvCell(e.category || "Other"),
            escapeCsvCell((Number(e.amount) || 0).toFixed(2)),
            escapeCsvCell(e.notes || ""),
          ].join(",")
        );
      });
      lines.push("");

      lines.push(["SECTION 3: COMPLETED RIDES"].map(escapeCsvCell).join(","));
      lines.push(["Date", "Pickup", "Dropoff", "Miles", "Gross (GBP)", "Platform Fee (GBP)", "Tip (GBP)", "Net Earned (GBP)"].map(escapeCsvCell).join(","));
      filteredRides.forEach((ride) => {
        const dt = parseRideDate(ride);
        const summary = resolveRideFinancialSummary(ride, effectiveFareConfig);
        const pickupStr = typeof ride.pickupAddress === "string" ? ride.pickupAddress : ride.pickup?.address || "";
        const dropoffStr = typeof ride.dropoffAddress === "string" ? ride.dropoffAddress : ride.dropoff?.address || "";
        lines.push(
          [
            escapeCsvCell(dt ? dt.toISOString().split("T")[0] : ""),
            escapeCsvCell(pickupStr),
            escapeCsvCell(dropoffStr),
            escapeCsvCell(extractRideMiles(ride).toFixed(1)),
            escapeCsvCell(summary.totalFarePaid.toFixed(2)),
            escapeCsvCell(summary.platformFee.toFixed(2)),
            escapeCsvCell(summary.tipAmount.toFixed(2)),
            escapeCsvCell(summary.driverEarnings.toFixed(2)),
          ].join(",")
        );
      });

      const slug =
        periodMode === "tax_year"
          ? `TaxYear_${selectedTaxYear}_${selectedTaxYear + 1}`
          : `${filterYear}_${String(filterMonth + 1).padStart(2, "0")}`;
      triggerCsvDownload(`AnyRoller_HMRC_Tax_Pack_${slug}.csv`, lines);
      toast.success("Combined HMRC P&L CSV downloaded");
    } catch {
      toast.error("Failed to generate HMRC P&L CSV");
    }
  };

  const handlePrintHmrcPdf = () => {
    if (!isPro) {
      setShowProModal(true);
      return;
    }

    try {
      const iframe = document.createElement("iframe");
      iframe.style.position = "fixed";
      iframe.style.right = "0";
      iframe.style.bottom = "0";
      iframe.style.width = "0";
      iframe.style.height = "0";
      iframe.style.border = "0";
      document.body.appendChild(iframe);

      const docRef = iframe.contentDocument;
      if (!docRef) {
        document.body.removeChild(iframe);
        toast.error("Unable to open print preview.");
        return;
      }

      const styleEl = docRef.createElement("style");
      styleEl.textContent = `
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #000; padding: 28px; margin: 0; font-size: 12px; }
        h1 { font-size: 20px; margin: 0 0 4px 0; }
        h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; margin: 22px 0 8px 0; border-bottom: 1.5px solid #000; padding-bottom: 4px; }
        p.meta { margin: 2px 0; color: #333; font-size: 11px; }
        table { width: 100%; border-collapse: collapse; margin-top: 6px; }
        th, td { border: 1px solid #000; padding: 6px 8px; text-align: left; }
        th { background: #f3f4f6; font-weight: 700; }
        td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
        .note { margin-top: 18px; font-size: 10px; color: #333; border: 1px solid #000; padding: 8px; }
      `;
      docRef.head.appendChild(styleEl);

      const h1 = docRef.createElement("h1");
      h1.textContent = "AnyRoller Driver — UK HMRC Tax Summary";
      docRef.body.appendChild(h1);

      const metaLines = [
        `Driver: ${profile?.name || profile?.displayName || user?.email || "Driver"}`,
        `Accounting Period: ${activeBounds.label}`,
        `Generated: ${new Date().toLocaleString("en-GB")}`,
      ];
      metaLines.forEach((line) => {
        const p = docRef.createElement("p");
        p.className = "meta";
        p.textContent = line;
        docRef.body.appendChild(p);
      });

      const appendTable = (heading: string, headers: string[], rows: string[][], numericCols: number[] = []) => {
        const h2 = docRef.createElement("h2");
        h2.textContent = heading;
        docRef.body.appendChild(h2);

        const table = docRef.createElement("table");
        const thead = docRef.createElement("thead");
        const trHead = docRef.createElement("tr");
        headers.forEach((h, idx) => {
          const th = docRef.createElement("th");
          if (numericCols.includes(idx)) th.className = "num";
          th.textContent = h;
          trHead.appendChild(th);
        });
        thead.appendChild(trHead);
        table.appendChild(thead);

        const tbody = docRef.createElement("tbody");
        rows.forEach((row) => {
          const tr = docRef.createElement("tr");
          row.forEach((cell, idx) => {
            const td = docRef.createElement("td");
            if (numericCols.includes(idx)) td.className = "num";
            td.textContent = cell;
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        docRef.body.appendChild(table);
      };

      appendTable(
        "1. Profit & Loss Summary",
        ["Line Item", "Amount (GBP)"],
        [
          ["Completed Trips", String(periodFinancials.tripCount)],
          ["Gross Ride Fares", `£${periodFinancials.grossFares.toFixed(2)}`],
          ["Platform Commission & Fixed Fees", `-£${periodFinancials.platformFees.toFixed(2)}`],
          ["Passenger Tips", `£${periodFinancials.passengerTips.toFixed(2)}`],
          ["Net Ride Income", `£${periodFinancials.netRideIncome.toFixed(2)}`],
          ["Actual Logged Business Expenses", `-£${totalSpend.toFixed(2)}`],
          [
            `HMRC Mileage Deduction (${periodFinancials.totalMiles.toFixed(1)} mi @ 45p/25p)`,
            `-£${periodFinancials.mileageCalc.deductionGbp.toFixed(2)}`,
          ],
          ["Est. Net Taxable Profit (Actual Expenses Method)", `£${periodFinancials.netProfitActualExpenses.toFixed(2)}`],
          ["Est. Net Taxable Profit (HMRC Mileage Method)", `£${periodFinancials.netProfitMileageMethod.toFixed(2)}`],
        ],
        [1]
      );

      appendTable(
        "2. Expenses by Category",
        ["Category", "Total (GBP)"],
        Object.entries(categoryTotals).map(([cat, val]) => [cat, `£${val.toFixed(2)}`]),
        [1]
      );

      if (expenses.length > 0) {
        appendTable(
          "3. Itemized Expenses",
          ["Date", "Category", "Notes", "Amount (GBP)"],
          expenses.map((e) => [
            String(e.date || ""),
            String(e.category || "Other"),
            String(e.notes || ""),
            `£${(Number(e.amount) || 0).toFixed(2)}`,
          ]),
          [3]
        );
      }

      const note = docRef.createElement("div");
      note.className = "note";
      note.textContent =
        "HMRC Reminder: Sole-trader drivers in the UK must choose either Actual Vehicle Expenses OR HMRC Simplified Mileage (45p/mile up to 10,000 miles, 25p/mile thereafter) — not both for the same vehicle. Verify all figures with your accountant before filing Self Assessment.";
      docRef.body.appendChild(note);

      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      }, 2000);
    } catch (err) {
      console.error("Failed to print HMRC PDF:", err);
      toast.error("Unable to generate printable HMRC PDF.");
    }
  };

  return (
    <div className="space-y-5 pb-6">
      {/* Bookkeeping Entitlement Status Banner */}
      {access.isGoldIncluded ? (
        <div className="bg-emerald-950/50 border border-white/20 rounded-2xl p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-white/20 flex items-center justify-center shrink-0">
              <Crown className="w-5 h-5 text-amber-400" />
            </div>
            <div>
              <p className="text-xs font-black uppercase tracking-wider text-[#00D26A]">
                Included FREE with Gold Driver
              </p>
              <p className="text-[11px] text-[#E4E4E7] font-medium mt-0.5">
                All HMRC tax-year reports, CSV/PDF downloads, Google Sheets &amp; auto-mileage are unlocked at no extra cost (worth £{access.annualPriceGbp.toFixed(2)}/yr).
              </p>
            </div>
          </div>
        </div>
      ) : access.hasPaidBookkeepingAddon ? (
        <div className="bg-[#1A1A1E] border border-white/20 rounded-2xl p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-white/20 flex items-center justify-center shrink-0">
              <Unlock className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <p className="text-xs font-black uppercase tracking-wider text-white">
                Driver Bookkeeping Pro Active (£{access.annualPriceGbp.toFixed(2)}/yr)
              </p>
              <p className="text-[11px] text-[#A1A1AA] font-medium mt-0.5">
                {access.addonCancelAtPeriodEnd
                  ? "Scheduled to cancel at period end. Benefits remain active until renewal date."
                  : "Auto-mileage, receipt storage & HMRC CSV/PDF reports unlocked."}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={billingBusy !== null}
            onClick={() =>
              handleManageBookkeepingAddon(access.addonCancelAtPeriodEnd ? "reactivate" : "cancel")
            }
            className={cn(
              "px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border border-white/20 shrink-0 transition-colors flex items-center gap-1.5",
              access.addonCancelAtPeriodEnd
                ? "bg-[#00D26A] text-black hover:bg-[#00E575]"
                : "bg-[#252529] text-white hover:bg-rose-500/20 hover:text-rose-300"
            )}
          >
            {billingBusy === "manage" ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : access.addonCancelAtPeriodEnd ? (
              <>
                <RefreshCw className="w-3 h-3" /> Resume
              </>
            ) : (
              <>
                <AlertTriangle className="w-3 h-3 text-amber-400" /> Cancel
              </>
            )}
          </button>
        </div>
      ) : null}

      {/* Period Mode Switcher + Filter Controls */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="bg-[#1A1A1E] border border-white/20 rounded-xl p-1 flex gap-1">
            <button
              type="button"
              onClick={() => setPeriodMode("tax_year")}
              className={cn(
                "px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors",
                periodMode === "tax_year"
                  ? "bg-[#3B82F6] text-white"
                  : "text-[#A1A1AA] hover:text-white"
              )}
            >
              UK Tax Year
            </button>
            <button
              type="button"
              onClick={() => setPeriodMode("monthly")}
              className={cn(
                "px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors",
                periodMode === "monthly"
                  ? "bg-[#3B82F6] text-white"
                  : "text-[#A1A1AA] hover:text-white"
              )}
            >
              Monthly
            </button>
          </div>

          <div className="flex items-center gap-2">
            {periodMode === "tax_year" ? (
              <div className="relative">
                <select
                  aria-label="Select UK Tax Year"
                  value={selectedTaxYear}
                  onChange={(e) => setSelectedTaxYear(Number(e.target.value))}
                  className="appearance-none bg-[#1A1A1E] border border-white/20 rounded-xl pl-3 pr-8 py-1.5 text-xs font-bold text-white focus:outline-none focus:border-[#3B82F6]"
                >
                  {Array.from({ length: 5 }, (_, i) => currentUkTaxYear - i).map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}/{String(yr + 1).slice(-2)} (6 Apr – 5 Apr)
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#A1A1AA] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            ) : (
              <>
                <div className="relative">
                  <select
                    aria-label="Select month"
                    value={filterMonth}
                    onChange={(e) => setFilterMonth(Number(e.target.value))}
                    className="appearance-none bg-[#1A1A1E] border border-white/20 rounded-xl pl-3 pr-8 py-1.5 text-xs font-bold text-white focus:outline-none focus:border-[#3B82F6]"
                  >
                    {MONTHS.map((m, i) => (
                      <option key={i} value={i}>{m}</option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-[#A1A1AA] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                <div className="relative">
                  <select
                    aria-label="Select year"
                    value={filterYear}
                    onChange={(e) => setFilterYear(Number(e.target.value))}
                    className="appearance-none bg-[#1A1A1E] border border-white/20 rounded-xl pl-3 pr-8 py-1.5 text-xs font-bold text-white focus:outline-none focus:border-[#3B82F6]"
                  >
                    {Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - i).map((y) => (
                      <option key={y} value={y}>{y}</option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-[#A1A1AA] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
              </>
            )}
          </div>
        </div>

        {/* HMRC Export Action Bar */}
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={handleDownloadExpensesCsv}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl bg-[#1A1A1E] hover:bg-[#252529] border border-white/20 text-white text-[10px] font-black uppercase tracking-wider transition-colors"
          >
            {!isPro && <Lock className="w-3 h-3 text-amber-400 shrink-0" />}
            <Download className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
            <span className="truncate">Expenses CSV</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadHmrcPnlCsv}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl bg-[#1A1A1E] hover:bg-[#252529] border border-white/20 text-white text-[10px] font-black uppercase tracking-wider transition-colors"
          >
            {!isPro && <Lock className="w-3 h-3 text-amber-400 shrink-0" />}
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#00D26A] shrink-0" />
            <span className="truncate">HMRC P&amp;L CSV</span>
          </button>

          <button
            type="button"
            onClick={handlePrintHmrcPdf}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl bg-[#1A1A1E] hover:bg-[#252529] border border-white/20 text-white text-[10px] font-black uppercase tracking-wider transition-colors"
          >
            {!isPro && <Lock className="w-3 h-3 text-amber-400 shrink-0" />}
            <Printer className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="truncate">HMRC PDF</span>
          </button>
        </div>
      </div>

      {/* Main Expense Stats View */}
      <div className="bg-[#1A1A1E] border border-white/20 rounded-2xl p-5 relative overflow-hidden">
        <div className="absolute -top-10 -right-10 w-32 h-32 bg-[#3B82F6]/10 rounded-full blur-3xl pointer-events-none" />

        <div className="mb-5 flex justify-between items-start">
          <div>
            <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-wider mb-1">
              {activeBounds.label} • Expenses
            </p>
            <h2 className="text-4xl font-black text-white">
              £{totalSpend.toFixed(2)}
            </h2>
          </div>

          <button
            type="button"
            aria-label="Add Expense"
            onClick={openAddExpense}
            className="w-10 h-10 rounded-xl flex items-center justify-center bg-[#3B82F6] hover:bg-[#2563EB] text-white border border-white/20 shadow-[0_0_15px_rgba(59,130,246,0.3)] transition-all"
          >
            <Plus className="w-5 h-5" />
          </button>
        </div>

        {/* Categories Chart */}
        {loading ? (
          <div className="py-10 flex items-center justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-[#3B82F6]" />
          </div>
        ) : totalSpend > 0 ? (
          <div className="flex flex-col items-center mb-2">
            <div className="w-[180px] h-[180px] relative">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Tooltip
                    contentStyle={{ backgroundColor: "#1A1A1E", borderColor: "#2C2C30", borderRadius: "12px" }}
                    itemStyle={{ color: "white", fontWeight: "bold" }}
                    formatter={(value: any) => [`£${(value || 0).toFixed(2)}`, "Spend"]}
                  />
                  <Pie
                    data={chartData}
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={80}
                    paddingAngle={5}
                    dataKey="value"
                    stroke="none"
                  >
                    {chartData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={CATEGORY_COLORS[entry.name] || CATEGORY_COLORS.Other} />
                    ))}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-[10px] text-[#A1A1AA] font-bold uppercase">Total</span>
                <span className="text-sm font-black text-white">£{totalSpend.toFixed(0)}</span>
              </div>
            </div>

            <div className="w-full grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 mt-4">
              {["Fuel", "Maintenance", "Insurance", "Tolls", "Other"].map((cat) => {
                const amnt = categoryTotals[cat] || 0;
                return (
                  <div
                    key={cat}
                    className="flex flex-col p-2.5 bg-[#252529] rounded-xl border border-white/20"
                  >
                    <div className="flex items-center gap-1.5 mb-1 text-[10px] text-[#E4E4E7] font-bold uppercase">
                      {CATEGORY_ICONS[cat]}
                      <span>{cat}</span>
                    </div>
                    <span className="text-sm font-black text-white">£{amnt.toFixed(2)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="py-10 bg-[#252529] rounded-2xl border border-dashed border-white/20 flex flex-col items-center justify-center text-center">
            <Receipt className="w-9 h-9 text-[#52525B] mb-2.5" />
            <p className="text-sm text-[#E4E4E7] font-bold">No expenses in this period</p>
            <p className="text-xs text-[#A1A1AA] font-medium mt-1 mb-4">Log fuel, maintenance, insurance or tolls.</p>
            <button
              type="button"
              onClick={openAddExpense}
              className="px-4 py-2 bg-[#3B82F6] hover:bg-[#2563EB] text-white text-xs font-black uppercase tracking-wider rounded-xl border border-white/20 transition-colors"
            >
              Add Expense
            </button>
          </div>
        )}
      </div>

      {/* Combined Tax-Year P&L Snapshot */}
      <div className="bg-[#1A1A1E] border border-white/20 rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-[#00D26A]" />
            <h3 className="text-sm font-black text-white tracking-tight">HMRC Profit &amp; Loss Snapshot</h3>
          </div>
          <span className="text-[10px] font-bold text-[#A1A1AA] uppercase">
            {periodFinancials.tripCount} Trips
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="bg-[#252529] border border-white/20 rounded-xl p-3">
            <p className="text-[10px] font-bold text-[#A1A1AA] uppercase">Net Ride Income</p>
            <p className="text-base font-black text-[#00D26A] mt-0.5">£{periodFinancials.netRideIncome.toFixed(2)}</p>
          </div>
          <div className="bg-[#252529] border border-white/20 rounded-xl p-3">
            <p className="text-[10px] font-bold text-[#A1A1AA] uppercase">Platform Fees Paid</p>
            <p className="text-base font-black text-white mt-0.5">£{periodFinancials.platformFees.toFixed(2)}</p>
          </div>
          <div className="bg-[#252529] border border-white/20 rounded-xl p-3">
            <p className="text-[10px] font-bold text-[#A1A1AA] uppercase">Taxable Profit (Actual)</p>
            <p className="text-base font-black text-white mt-0.5">£{periodFinancials.netProfitActualExpenses.toFixed(2)}</p>
          </div>
          <div className="bg-[#252529] border border-white/20 rounded-xl p-3">
            <p className="text-[10px] font-bold text-[#A1A1AA] uppercase">Taxable Profit (Mileage)</p>
            <p className="text-base font-black text-white mt-0.5">£{periodFinancials.netProfitMileageMethod.toFixed(2)}</p>
          </div>
        </div>
      </div>

      {/* Auto-Tracked Mileage Card (HMRC 45p / 25p) */}
      <div className="bg-[#1A1A1E] border border-white/20 rounded-2xl p-5 relative overflow-hidden">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Car className="w-5 h-5 text-[#00D26A]" />
            <h3 className="text-base font-black text-white tracking-tight">Auto-Tracked Business Mileage</h3>
          </div>
          {!isPro && (
            <button
              type="button"
              onClick={() => setShowProModal(true)}
              className="flex items-center gap-1 px-2.5 py-1 bg-amber-500/15 text-amber-400 rounded-lg text-[9px] font-black uppercase tracking-widest border border-amber-500/30"
            >
              <Lock className="w-2.5 h-2.5" /> Pro
            </button>
          )}
        </div>

        <div className={cn("transition-opacity", !isPro && "opacity-50 blur-[2px] pointer-events-none select-none")}>
          <div className="flex items-end justify-between border-b border-white/15 pb-3 mb-3">
            <div>
              <p className="text-[#E4E4E7] font-bold">
                Period Miles:{" "}
                <span className="text-xl font-black">
                  {periodFinancials.totalMiles.toLocaleString(undefined, { maximumFractionDigits: 1 })}
                </span>
              </p>
              <p className="text-[10px] text-[#A1A1AA] uppercase mt-0.5">
                45p/mi ({periodFinancials.mileageCalc.first10kMiles.toLocaleString()} mi) • 25p/mi ({periodFinancials.mileageCalc.over10kMiles.toLocaleString()} mi)
              </p>
            </div>
            <div className="text-right">
              <p className="text-[#A1A1AA] font-bold text-xs uppercase mb-1">HMRC Allowance</p>
              <p className="text-xl font-black text-[#00D26A]">
                £{periodFinancials.mileageCalc.deductionGbp.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </p>
            </div>
          </div>
          <p className="text-[10px] text-[#A1A1AA] leading-relaxed">
            Calculated per UK HMRC simplified mileage rules (45p/mile for the first 10,000 miles, 25p/mile thereafter) within the selected accounting period.
          </p>
        </div>
      </div>

      {/* Unlock Bookkeeping Banner (Standard Drivers without Bookkeeping) */}
      {!isPro && (
        <div className="bg-gradient-to-br from-amber-500/20 to-amber-600/5 border border-white/20 rounded-2xl p-5 space-y-3">
          <h3 className="text-base font-black text-amber-400 flex items-center gap-2">
            <Unlock className="w-4 h-4" />
            Unlock Driver Bookkeeping &amp; HMRC Reports
          </h3>
          <p className="text-xs text-[#E4E4E7] font-medium leading-relaxed">
            Unlock auto-mileage HMRC 45p/25p tracking, cloud receipt uploads, Google Sheets export, and downloadable HMRC Tax-Year CSV &amp; PDF packs for{" "}
            <strong className="text-amber-300">£{access.annualPriceGbp.toFixed(2)}/year</strong> — or get it{" "}
            <strong className="text-[#00D26A]">FREE with Gold Driver</strong> (£{access.goldMonthlyPriceGbp.toFixed(2)}/mo • {access.goldCommissionPct}% commission).
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              disabled={billingBusy !== null}
              onClick={() => setShowProModal(true)}
              className="w-full py-3 bg-amber-500 hover:bg-amber-400 text-black font-black uppercase tracking-widest rounded-xl transition-colors text-[11px]"
            >
              Bookkeeping — £{access.annualPriceGbp.toFixed(2)}/Yr
            </button>
            <button
              type="button"
              disabled={billingBusy !== null}
              onClick={() => startStripeCheckout("driver_gold")}
              className="w-full py-3 bg-[#00D26A] hover:bg-[#00E575] text-black font-black uppercase tracking-widest rounded-xl transition-colors text-[11px]"
            >
              Free with Gold (£{access.goldMonthlyPriceGbp.toFixed(2)}/mo)
            </button>
          </div>
        </div>
      )}

      {/* Recent Expenses List */}
      <div>
        <div className="flex items-center justify-between mb-3 px-1">
          <h3 className="text-[11px] font-black text-[#A1A1AA] uppercase tracking-widest">
            Logged Expenses ({expenses.length})
          </h3>
          {expenses.length > 4 && (
            <button
              type="button"
              onClick={() => setShowAllExpenses(!showAllExpenses)}
              className="text-[11px] font-bold text-[#3B82F6] uppercase tracking-widest flex items-center gap-1"
            >
              {showAllExpenses ? "Show Less" : "See All"}
              <ChevronDown className={cn("w-3 h-3 transition-transform", showAllExpenses && "rotate-180")} />
            </button>
          )}
        </div>
        {expenses.length === 0 && (
          <p className="text-xs text-[#A1A1AA] px-1">No expenses added in this period yet.</p>
        )}
        <div className="space-y-2">
          {expenses.slice(0, showAllExpenses ? expenses.length : 4).map((exp) => {
            const thumb = exp.receiptUrl || exp.receiptImage;
            const d = parseExpenseDate(exp.date);
            return (
              <div
                key={exp.id}
                onClick={() => openEditExpense(exp)}
                className="bg-[#1A1A1E] border border-white/20 rounded-2xl p-3 flex items-center gap-3 cursor-pointer hover:bg-[#252529] active:scale-[0.98] transition-all"
              >
                <div
                  className="w-10 h-10 rounded-xl bg-[#252529] flex items-center justify-center shrink-0"
                  style={{ color: CATEGORY_COLORS[exp.category] || CATEGORY_COLORS.Other }}
                >
                  {CATEGORY_ICONS[exp.category] || CATEGORY_ICONS.Other}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-white truncate">{exp.notes || exp.category}</p>
                  <p className="text-[10px] font-bold text-[#A1A1AA] uppercase truncate">
                    {d ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : exp.date} • {exp.category}
                  </p>
                </div>
                <div className="text-right flex flex-col items-end gap-1">
                  <p className="text-sm font-black text-white">£{Number(exp.amount).toFixed(2)}</p>
                  {thumb && (
                    <img
                      src={thumb}
                      alt="Receipt thumbnail"
                      className="w-6 h-6 border border-white/20 rounded object-cover shrink-0"
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* --- ADD / EDIT EXPENSE MODAL --- */}
      <AnimatePresence>
        {showAddExpense && (
          <motion.div
            initial={{ opacity: 0, y: 100 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 100 }}
            className="fixed inset-0 z-[250] bg-[#000000] overflow-y-auto min-h-screen flex flex-col pointer-events-auto"
          >
            <div className="flex items-center justify-between px-4 py-4 bg-[#121212] border-b border-white/10 sticky top-0 z-10 shrink-0">
              <button
                type="button"
                onClick={() => setShowAddExpense(false)}
                className="text-[#0a84ff] text-lg font-normal w-16 text-left"
              >
                Cancel
              </button>
              <h2 className="text-lg font-semibold text-white">
                {editingExpenseId ? "Edit Expense" : "Add Expense"}
              </h2>
              <button
                type="button"
                onClick={handleSaveExpense}
                disabled={isSubmitting || !amount}
                className="text-[#34c759] text-lg font-semibold disabled:opacity-50 w-16 text-right"
              >
                {isSubmitting ? "..." : "Save"}
              </button>
            </div>

            <div className="p-4 space-y-4 pb-12 flex-grow">
              <div className="bg-[#1c1c1e] border border-white/20 rounded-2xl py-10 flex items-center justify-center relative">
                <div className="text-6xl font-normal text-white flex items-center justify-center">
                  £
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9.]/g, "");
                      if (val.split(".").length > 2) return;
                      setAmount(val);
                    }}
                    placeholder="0.00"
                    className="bg-transparent text-white focus:outline-none text-6xl leading-none font-normal tracking-tight placeholder:text-white/50 p-0 m-0 text-left caret-[#0a84ff] border-none"
                    autoFocus
                    style={{ width: `${Math.max(4, amount.length)}ch` }}
                  />
                </div>
              </div>

              <div className="flex overflow-x-auto gap-2 pb-3 pt-1 px-1 no-scrollbar">
                {ALLOWED_DRIVER_EXPENSE_CATEGORIES.map((cat) => {
                  const isActive = category === cat;
                  return (
                    <button
                      type="button"
                      key={cat}
                      onClick={() => setCategory(cat)}
                      className={cn(
                        "px-4 py-1.5 rounded-xl text-sm font-bold border shrink-0 whitespace-nowrap transition-all",
                        isActive
                          ? "bg-[#3B82F6] text-white border-white/40"
                          : "text-[#A1A1AA] border-white/20 bg-[#1c1c1e]"
                      )}
                    >
                      {cat === "Maintenance" ? "Repairs" : cat}
                    </button>
                  );
                })}
              </div>

              <div className="bg-[#1c1c1e] border border-white/20 rounded-xl flex items-center justify-between px-4 py-4 relative">
                <span className="text-base font-bold text-white">Date</span>
                <div className="flex items-center space-x-2 text-[#A1A1AA] relative">
                  <span className="text-base pointer-events-none">
                    {parseExpenseDate(date)?.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) || date}
                  </span>
                  <ChevronDown className="w-5 h-5 opacity-50 -rotate-90 pointer-events-none" />
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-white text-sm font-bold px-1">Description</label>
                <div className="bg-[#1c1c1e] border border-white/20 rounded-xl px-4 py-3.5">
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Add notes (e.g. Shell Diesel, MOT test)..."
                    maxLength={500}
                    className="bg-transparent text-white text-base w-full focus:outline-none placeholder:text-[#8e8e93]/70"
                  />
                </div>
              </div>

              <div className="bg-[#1c1c1e] border border-white/20 rounded-xl p-4 flex items-center justify-between">
                <div className="flex items-center space-x-4">
                  <div className="text-[#0a84ff] shrink-0">
                    <Camera className="h-8 w-8" strokeWidth={1.5} />
                  </div>
                  <div>
                    <p className="text-base font-bold text-white leading-tight">Upload Receipt</p>
                    <p className="text-[#0a84ff] text-sm font-bold relative cursor-pointer active:opacity-80 mt-0.5">
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                        onChange={handleFileUpload}
                        className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                      />
                      Snap or Choose Photo (Private Cloud Storage)
                    </p>
                  </div>
                </div>
                {receiptPreviewUrl && (
                  <div className="w-16 h-16 rounded-lg overflow-hidden border border-white/20 shrink-0">
                    <img src={receiptPreviewUrl} className="w-full h-full object-cover" alt="Receipt Thumbnail" />
                  </div>
                )}
              </div>

              {editingExpenseId && (
                <div className="pt-2">
                  {showDeleteConfirm ? (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setShowDeleteConfirm(false)}
                        disabled={isSubmitting}
                        className="flex-1 py-3.5 bg-[#1c1c1e] border border-white/20 rounded-xl text-white text-sm font-bold"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleDeleteExpense}
                        disabled={isSubmitting}
                        className="flex-1 py-3.5 bg-[#ff453a] rounded-xl text-white text-sm font-bold"
                      >
                        Confirm Delete
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={handleDeleteExpense}
                      disabled={isSubmitting}
                      className="w-full py-3.5 bg-[#1c1c1e] border border-white/20 rounded-xl text-[#ff453a] text-sm font-bold"
                    >
                      Delete Expense
                    </button>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* --- DRIVER BOOKKEEPING / GOLD UPGRADE MODAL --- */}
      <AnimatePresence>
        {showProModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.94, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.94, opacity: 0 }}
              className="bg-[#1A1A1E] border border-white/20 rounded-3xl w-full max-w-sm overflow-hidden max-h-[90vh] overflow-y-auto"
            >
              <div className="bg-gradient-to-br from-amber-500/20 to-transparent p-5 border-b border-white/15 flex items-start justify-between">
                <div>
                  <h2 className="text-xl font-black text-white tracking-tight leading-none mb-1.5">
                    Driver Bookkeeping Pro
                  </h2>
                  <p className="text-[11px] text-[#A1A1AA] font-bold uppercase tracking-wider">
                    £{access.annualPriceGbp.toFixed(2)}/Year • Free for Gold Drivers
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close bookkeeping modal"
                  onClick={() => setShowProModal(false)}
                  className="bg-[#252529] border border-white/20 p-2 rounded-full text-[#A1A1AA] hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div className="space-y-2.5">
                  {[
                    "UK HMRC Tax Year (6 Apr – 5 Apr) P&L CSV & printable PDF",
                    "Auto-tracked business mileage (45p/25p HMRC calculation)",
                    "Private cloud receipt storage & Expense CSV exports",
                    "Google Sheets earnings export sync",
                  ].map((feat, i) => (
                    <div key={i} className="flex gap-2.5 items-start">
                      <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span className="text-xs font-medium text-[#E4E4E7]">{feat}</span>
                    </div>
                  ))}
                </div>

                <div className="pt-3 border-t border-white/15 space-y-2.5">
                  <button
                    type="button"
                    disabled={billingBusy !== null}
                    onClick={() => startStripeCheckout("driver_bookkeeping")}
                    className="w-full py-3.5 bg-amber-500 hover:bg-amber-400 text-black font-black uppercase tracking-widest rounded-xl text-xs transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {billingBusy === "bookkeeping" ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      `Subscribe £${access.annualPriceGbp.toFixed(2)} / Year`
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={billingBusy !== null}
                    onClick={() => startStripeCheckout("driver_gold")}
                    className="w-full py-3.5 bg-[#00D26A] hover:bg-[#00E575] text-black font-black uppercase tracking-widest rounded-xl text-xs transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {billingBusy === "gold" ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      `Or Go Gold (£${access.goldMonthlyPriceGbp.toFixed(2)}/mo • ${access.goldCommissionPct}% Fee • Free Bookkeeping)`
                    )}
                  </button>

                  <p className="text-center text-[10px] text-[#A1A1AA]">
                    Secure recurring billing via Stripe. Cancel anytime.
                  </p>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
