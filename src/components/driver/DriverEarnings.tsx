import React, { useState, useEffect, useMemo, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  PoundSterling,
  TrendingUp,
  Calendar,
  ChevronRight,
  Activity,
  ArrowUpRight,
  Zap,
  Target,
  Star,
  History,
  CreditCard,
  ShieldCheck,
  Loader2,
  Car,
  X,
  Edit2,
  Check,
  Search,
  Download,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
} from "lucide-react";
import { exportRideReceiptsToSheets } from "@/src/services/googleSheetsService";
import {
  db,
  doc,
  setDoc,
  onSnapshot,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
} from "@/src/firebase";
import { useAuth } from "../AuthProvider";
import { cn } from "@/src/lib/utils";
import { toast } from "sonner";
import DriverExpenses from "./DriverExpenses";
import DriverFullTripHistory from "./DriverFullTripHistory";
import { resolveRideFinancialSummary } from "@/src/lib/rideEarningsDisplay";
import { useDialogA11y } from "@/src/lib/useDialogA11y";
import {
  escapeCsvCell,
  evaluateDriverBookkeepingAccess,
  getUkTaxYearStartYearForDate,
  resolveEffectiveDriverRate,
  resolveLiveDriverPricingConfig,
} from "@/src/lib/driverPricingAndBookkeeping";
import { isTrustedStripeOrAppRedirectUrl } from "@/src/lib/billingSubscriptionHelpers";

export default function DriverEarnings({ onClose }: { onClose?: () => void }) {
  const { user, profile } = useAuth();
  const [mainTab, setMainTab] = useState<"earnings" | "expenses">("earnings");
  const [ridesConfigDoc, setRidesConfigDoc] = useState<Record<string, any> | null>(null);
  const [globalTiersDoc, setGlobalTiersDoc] = useState<Record<string, any> | null>(null);
  const [baseFareRates, setBaseFareRates] = useState<{
    baseFare: number;
    distanceRate: number;
    minFare: number;
  }>({ baseFare: 3.5, distanceRate: 1.3, minFare: 5.0 });
  const [historicalTrips, setHistoricalTrips] = useState<any[]>([]);
  const [checkoutPlanBusy, setCheckoutPlanBusy] = useState<"driver_bookkeeping" | "driver_gold" | null>(null);

  const liveDriverPricingConfig = useMemo(
    () => resolveLiveDriverPricingConfig(ridesConfigDoc, globalTiersDoc),
    [ridesConfigDoc, globalTiersDoc]
  );
  const effectiveDriverRate = useMemo(
    () => resolveEffectiveDriverRate(profile, liveDriverPricingConfig),
    [profile, liveDriverPricingConfig]
  );
  const bookkeepingAccess = useMemo(
    () => evaluateDriverBookkeepingAccess(profile, liveDriverPricingConfig),
    [profile, liveDriverPricingConfig]
  );
  const fareConfig = useMemo(
    () => ({
      baseFare: baseFareRates.baseFare,
      distanceRate: baseFareRates.distanceRate,
      minFare: baseFareRates.minFare,
      commissionRate: effectiveDriverRate.commissionRate,
      fixedTripFee: effectiveDriverRate.fixedTripFeeGbp,
    }),
    [baseFareRates, effectiveDriverRate]
  );
  const fareConfigRef = useRef(fareConfig);
  fareConfigRef.current = fareConfig;
  const [period, setPeriod] = useState<"today" | "week" | "month">("today");
  const [metrics, setMetrics] = useState({
    today: { earnings: 0, gross: 0, jobs: 0, goal: 200 },
    week: { earnings: 0, gross: 0, jobs: 0, goal: 1000 },
    month: { earnings: 0, gross: 0, jobs: 0, goal: 4000 },
  });
  const [stripeBalance, setStripeBalance] = useState({
    available: 0,
    pending: 0,
    loading: true,
  });
  const [connectStatus, setConnectStatus] = useState<{
    connected: boolean;
    payoutsEnabled: boolean;
    chargesEnabled: boolean;
    detailsSubmitted: boolean;
    loading: boolean;
  }>({
    connected: false,
    payoutsEnabled: false,
    chargesEnabled: false,
    detailsSubmitted: false,
    loading: true,
  });
  const [isLaunchingConnect, setIsLaunchingConnect] = useState(false);
  const [recentTrips, setRecentTrips] = useState<any[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isEditingGoal, setIsEditingGoal] = useState(false);
  const [editingGoalValue, setEditingGoalValue] = useState("");
  const [showEarningStatements, setShowEarningStatements] = useState(false);
  const [statementPeriod, setStatementPeriod] = useState<"daily" | "weekly" | "monthly" | "yearly">("daily");
  const [showFullTripHistory, setShowFullTripHistory] = useState(false);
  const [fullTrips, setFullTrips] = useState<any[]>([]);
  const [loadingFullTrips, setLoadingFullTrips] = useState(false);
  const [isWithdrawing, setIsWithdrawing] = useState(false);
  const [statementData, setStatementData] = useState({
    daily: [] as { range: string; total: number; jobs: number; rank: number }[],
    weekly: [] as { range: string; total: number; jobs: number; rank: number }[],
    monthly: [] as { range: string; total: number; jobs: number; rank: number }[],
    yearly: [] as { range: string; total: number; jobs: number; rank: number }[],
  });

  const [reportStartDate, setReportStartDate] = useState({ day: '--', month: '--', year: '----' });
  const [reportEndDate, setReportEndDate] = useState({ day: '--', month: '--', year: '----' });
  const [customReportJobs, setCustomReportJobs] = useState<any[]>([]);
  const [isGeneratingReport, setIsGeneratingReport] = useState(false);
  const [showReportJobs, setShowReportJobs] = useState(false);
  const [showReportSubPrompt, setShowReportSubPrompt] = useState(false);
  const [isReportListExpanded, setIsReportListExpanded] = useState(false);
  const [showPaymentPortal, setShowPaymentPortal] = useState(false);
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [isExportingSheets, setIsExportingSheets] = useState(false);
  const [sheetsUrl, setSheetsUrl] = useState<string | null>(null);

  const statementsDialogRef = useDialogA11y(
    showEarningStatements && !showPaymentPortal && !showFullTripHistory,
    () => setShowEarningStatements(false),
  );
  const paymentPortalDialogRef = useDialogA11y(
    showPaymentPortal,
    () => setShowPaymentPortal(false),
    isProcessingPayment,
  );

  const withdrawalAttemptKeyRef = useRef<string | null>(null);

  useEffect(() => {
    withdrawalAttemptKeyRef.current = null;
  }, [user?.uid, stripeBalance.available]);

  const resolveRideNetEarnings = (job: any) => {
    return resolveRideFinancialSummary(job, fareConfig).driverEarnings;
  };

  const handleExportGoogleSheets = async () => {
    if (!bookkeepingAccess.isEntitled) {
      setShowReportSubPrompt(true);
      return;
    }

    const listToExport = customReportJobs.length > 0 ? customReportJobs : recentTrips;
    if (listToExport.length === 0) {
      toast.error("No trip data available to export.");
      return;
    }

    setIsExportingSheets(true);
    const formatted = listToExport.map(job => {
      const summary = resolveRideFinancialSummary(job, fareConfig);
      const pickupStr = typeof job.pickupAddress === 'string' ? job.pickupAddress : (job.pickup?.address || job.pickup || 'Unknown');
      const dropoffStr = typeof job.dropoffAddress === 'string' ? job.dropoffAddress : (job.dropoff?.address || job.dropoff || 'Unknown');

      return {
        dateTime: job.completedAt?.seconds ? new Date(job.completedAt.seconds * 1000).toISOString() : new Date().toISOString(),
        rideRef: job.id || 'RIDE-REF',
        pickup: pickupStr,
        dropoff: dropoffStr,
        fare: summary.driverBaseShare,
        tip: summary.tipAmount,
        total: summary.driverEarnings,
        driverOrPassenger: "Driver Earnings",
      };
    });

    const res = await exportRideReceiptsToSheets(formatted);
    setIsExportingSheets(false);

    if (res.success && res.spreadsheetUrl) {
      setSheetsUrl(res.spreadsheetUrl);
      toast.success("Successfully exported trips to Google Sheets!");
    } else {
      toast.error(res.error || "Failed to export to Google Sheets.");
    }
  };

  const currentYear = new Date().getFullYear();
  const yearsList = ["----", ...Array.from({length: 5}, (_, i) => (currentYear - i).toString())];
  const monthsList = ["--", "01","02","03","04","05","06","07","08","09","10","11","12"];
  const daysList = ["--", ...Array.from({length: 31}, (_, i) => (i + 1).toString().padStart(2, '0'))];



  const handleEditGoal = () => {
    setEditingGoalValue(metrics[period].goal.toString());
    setIsEditingGoal(true);
  };

  const handleGenerateReport = async () => {
    if (!user) return;
    if (reportStartDate.year === '----' || reportEndDate.year === '----' || reportStartDate.month === '--' || reportEndDate.month === '--' || reportStartDate.day === '--' || reportEndDate.day === '--') {
       toast.error("Please select both start and end dates.");
       return;
    }
    
    setIsGeneratingReport(true);
    setCustomReportJobs([]);
    setShowReportJobs(true);
    setIsReportListExpanded(false);

    try {
       const start = new Date(parseInt(reportStartDate.year), parseInt(reportStartDate.month) - 1, parseInt(reportStartDate.day), 0, 0, 0);
       const end = new Date(parseInt(reportEndDate.year), parseInt(reportEndDate.month) - 1, parseInt(reportEndDate.day), 23, 59, 59);

       const q = query(
          collection(db, "ride_requests"),
          where("driverId", "==", user.uid),
          where("status", "==", "completed"),
          orderBy("completedAt", "desc"),
          limit(250)
       );
       
       const snap = await getDocs(q);
       const allCompleted = snap.docs.map(doc => ({ ...doc.data(), id: doc.id }));
       
       const filtered = allCompleted.filter((job: any) => {
          if (!job.completedAt?.seconds) return false;
          const dt = new Date(job.completedAt.seconds * 1000);
          return dt >= start && dt <= end;
       });

       setCustomReportJobs(filtered);
    } catch (e) {
       console.error("Failed to generate report:", e);
       toast.error("Failed to generate report");
    } finally {
       setIsGeneratingReport(false);
    }
  };

  const handleDownloadCSV = () => {
     if (!bookkeepingAccess.isEntitled) {
        setShowReportSubPrompt(true);
        return;
     }
     
     if (customReportJobs.length === 0) {
        toast.error("No jobs to export. Select a date range and tap Generate Report first.");
        return;
     }

      const csvRows: string[] = [];
      // Header
      csvRows.push(["Date", "Time", "Customer", "Pickup", "Dropoff", "Distance (mi)", "Earned (£)", "Gross (£)"].join(','));

      for (const job of customReportJobs) {
        const dt = job.completedAt?.seconds ? new Date(job.completedAt.seconds * 1000) : new Date();
        const dateStr = dt.toLocaleDateString();
        const timeStr = dt.toLocaleTimeString();

        const summary = resolveRideFinancialSummary(job, fareConfig);
        const earnings = summary.driverEarnings.toFixed(2);
        const gross = summary.totalFarePaid.toFixed(2);
        const distance = job.distanceMiles?.toFixed(1) || (job.distanceInfo?.value ? (job.distanceInfo.value / 1609.34).toFixed(1) : "0.0");

        const pickupStr = job.pickupAddress || job.pickup || '';
        const dropoffStr = job.dropoffAddress || job.dropoff || '';
        const pickup = escapeCsvCell(typeof pickupStr === 'string' ? pickupStr : pickupStr.address || '');
        const dropoff = escapeCsvCell(typeof dropoffStr === 'string' ? dropoffStr : dropoffStr.address || '');
        const customer = escapeCsvCell(job.riderName || 'Unknown');

        csvRows.push([dateStr, timeStr, customer, pickup, dropoff, distance, earnings, gross].join(','));
      }

      const csvString = csvRows.join('\n');
      const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.setAttribute('href', url);
      a.setAttribute('download', `Earnings_Report_${reportStartDate.year}${reportStartDate.month}${reportStartDate.day}_to_${reportEndDate.year}${reportEndDate.month}${reportEndDate.day}.csv`);
      a.click();
      setTimeout(() => window.URL.revokeObjectURL(url), 1000);
  };

  const handleOpenFullHistory = async () => {
    setShowFullTripHistory(true);
    setLoadingFullTrips(true);
    if (!user) return;
    try {
      const q = query(
        collection(db, "ride_requests"),
        where("driverId", "==", user.uid),
        where("status", "==", "completed"),
        orderBy("completedAt", "desc"),
        limit(50)
      );
      const snap = await getDocs(q);
      setFullTrips(snap.docs.map(doc => ({ ...doc.data(), id: doc.id })));
    } catch (e) {
      console.error("Error fetching full history:", e);
    } finally {
      setLoadingFullTrips(false);
    }
  };

  const handleSaveGoal = async () => {
    const newGoal = parseInt(editingGoalValue, 10);
    if (!isNaN(newGoal) && newGoal > 0) {
      setMetrics((prev) => ({
        ...prev,
        [period]: {
          ...prev[period as keyof typeof prev],
          goal: newGoal
        }
      }));
      setIsEditingGoal(false);

      if (user) {
        try {
          await setDoc(doc(db, "users", user.uid), {
            earningsGoals: {
              [period]: newGoal
            }
          }, { merge: true });
          toast.success("Goal updated");
        } catch (e) {
          console.error("Failed to save goal", e);
        }
      }
    } else {
       toast.error("Please enter a valid amount");
    }
  };

  useEffect(() => {
    if (profile?.earningsGoals) {
      setMetrics((prev) => ({
        ...prev,
        today: { ...prev.today, goal: profile.earningsGoals.today || prev.today.goal },
        week: { ...prev.week, goal: profile.earningsGoals.week || prev.week.goal },
        month: { ...prev.month, goal: profile.earningsGoals.month || prev.month.goal },
      }));
    }
  }, [profile?.earningsGoals]);

  useEffect(() => {
    if (!user) return;

    // Listen to Global Tiers for live Standard/Gold pricing & commissions
    const unsubGlobalTiers = onSnapshot(
      doc(db, "platform_config", "global_tiers"),
      (docSnap) => {
        if (docSnap.exists()) {
          setGlobalTiersDoc(docSnap.data());
        }
      }
    );

    // Listen to Taxi Command Settings for live fares, commissions, and limits
    const unsubConfig = onSnapshot(
      doc(db, "platform_config", "rides"),
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          setRidesConfigDoc(data);
          setBaseFareRates({
            baseFare: Number(data.baseFare) || 3.5,
            distanceRate: Number(data.distanceRate) || 1.3,
            minFare: Number(data.minFare) || 5.0,
          });
        }
      },
    );

    // Fetch historical trips to calculate today, week and month earnings manually
    const fetchHistoricalMetrics = async () => {
      try {
        const now = new Date();
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        const monthStart = new Date();
        monthStart.setDate(1);
        monthStart.setHours(0, 0, 0, 0);

        const weekStart = new Date();
        weekStart.setDate(
          weekStart.getDate() -
            weekStart.getDay() +
            (weekStart.getDay() === 0 ? -6 : 1),
        ); // Start of week (Monday)
        weekStart.setHours(0, 0, 0, 0);

        // Fetch bounded completed rides for this driver (quota-safe cap)
        const hq = query(
          collection(db, "ride_requests"),
          where("driverId", "==", user.uid),
          where("status", "in", ["completed", "rider_abandoned"]),
          limit(500),
        );
        const snapshot = await getDocs(hq);

        let todayEarnings = 0;
        let todayGross = 0;
        let todayJobs = 0;
        let monthEarnings = 0;
        let monthGross = 0;
        let monthJobs = 0;
        let weekEarnings = 0;
        let weekGross = 0;
        let weekJobs = 0;

        const yearGroups: Record<string, { total: number; jobs: number; rank: number }> = {};
        const monthGroups: Record<string, { total: number; jobs: number; rank: number }> = {};
        const weekGroups: Record<string, { total: number; jobs: number; rank: number }> = {};
        const dailyGroups: Record<string, { total: number; jobs: number; rank: number }> = {};

        const collectedTrips: any[] = [];
        const cyFiscalYearId = getUkTaxYearStartYearForDate(new Date());

        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          collectedTrips.push({ id: docSnap.id, ...data });
          const createdAt =
            data.completedAt?.toDate() || data.createdAt?.toDate();
          if (!createdAt) return;

          // Compute canonical Net Earnings & Gross Paid from server summary
          const summary = resolveRideFinancialSummary(data, fareConfigRef.current);
          const netFare = summary.driverEarnings;
          const grossFare = summary.totalFarePaid;

          if (createdAt >= todayStart) {
            todayEarnings += netFare;
            todayGross += grossFare;
            todayJobs++;
          }
          if (createdAt >= monthStart) {
            monthEarnings += netFare;
            monthGross += grossFare;
            monthJobs++;
          }
          if (createdAt >= weekStart) {
            weekEarnings += netFare;
            weekGross += grossFare;
            weekJobs++;
          }

          // 0. Daily Grouping
          const dLabel = createdAt.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
          const dRank = new Date(createdAt.getFullYear(), createdAt.getMonth(), createdAt.getDate()).getTime();
          if (!dailyGroups[dLabel]) dailyGroups[dLabel] = { total: 0, jobs: 0, rank: dRank };
          dailyGroups[dLabel].total += netFare;
          dailyGroups[dLabel].jobs++;

          // 1. Weekly Grouping
          const wD = new Date(createdAt);
          wD.setHours(0, 0, 0, 0);
          const wDay = wD.getDay();
          const wStart = new Date(wD.setDate(wD.getDate() - wDay + (wDay === 0 ? -6 : 1)));
          const wEnd = new Date(wStart);
          wEnd.setDate(wStart.getDate() + 6);
          const formatOptions: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
          const wLabel = `${wStart.toLocaleDateString('en-GB', formatOptions)} - ${wEnd.toLocaleDateString('en-GB', formatOptions)}`;
          const wRank = wStart.getTime();

          if (!weekGroups[wLabel]) weekGroups[wLabel] = { total: 0, jobs: 0, rank: wRank };
          weekGroups[wLabel].total += netFare;
          weekGroups[wLabel].jobs++;

          // 2. Monthly Grouping
          const mLabel = createdAt.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
          const mRank = createdAt.getFullYear() * 100 + createdAt.getMonth();
          if (!monthGroups[mLabel]) monthGroups[mLabel] = { total: 0, jobs: 0, rank: mRank };
          monthGroups[mLabel].total += netFare;
          monthGroups[mLabel].jobs++;

          // 3. Yearly Grouping (Official UK HMRC Tax Year: 6 April – 5 April)
          const yFiscalYearId = getUkTaxYearStartYearForDate(createdAt);
          const yLabel =
            yFiscalYearId === cyFiscalYearId
              ? `6 Apr ${yFiscalYearId} – Present`
              : `6 Apr ${yFiscalYearId} – 5 Apr ${yFiscalYearId + 1}`;

          if (!yearGroups[yLabel]) yearGroups[yLabel] = { total: 0, jobs: 0, rank: yFiscalYearId };
          yearGroups[yLabel].total += netFare;
          yearGroups[yLabel].jobs++;
        });

        setHistoricalTrips(collectedTrips);

        const dailyStatements = Object.entries(dailyGroups)
           .map(([range, d]) => ({ range, total: d.total, jobs: d.jobs, rank: d.rank }))
           .sort((a,b) => b.rank - a.rank).slice(0, 14);

        const weeklyStatements = Object.entries(weekGroups)
           .map(([range, d]) => ({ range, total: d.total, jobs: d.jobs, rank: d.rank }))
           .sort((a,b) => b.rank - a.rank).slice(0, 10);
           
        const monthlyStatements = Object.entries(monthGroups)
           .map(([range, d]) => ({ range, total: d.total, jobs: d.jobs, rank: d.rank }))
           .sort((a,b) => b.rank - a.rank).slice(0, 12);
           
        const yearlyStatements = Object.entries(yearGroups)
           .map(([range, d]) => ({ range, total: d.total, jobs: d.jobs, rank: d.rank }))
           .sort((a,b) => b.rank - a.rank);

        setStatementData({
           daily: dailyStatements,
           weekly: weeklyStatements,
           monthly: monthlyStatements,
           yearly: yearlyStatements
        });

        setMetrics((prev) => ({
          ...prev,
          today: { ...prev.today, earnings: todayEarnings, gross: todayGross, jobs: todayJobs },
          month: { ...prev.month, earnings: monthEarnings, gross: monthGross, jobs: monthJobs },
          week: { ...prev.week, earnings: weekEarnings, gross: weekGross, jobs: weekJobs },
        }));
      } catch (err) {
        console.error("Failed to fetch historical metrics:", err);
      }
    };

    // 2. Fetch Recent Trips via onSnapshot for real-time updates
    const q = query(
      collection(db, "ride_requests"),
      where("driverId", "==", user.uid),
      where("status", "in", ["completed", "rider_abandoned"]),
      orderBy("completedAt", "desc"),
      limit(3),
    );
    const unsubTrips = onSnapshot(
      q,
      (snap) => {
        setRecentTrips(snap.docs.map((doc) => ({ ...doc.data(), id: doc.id })));
        // Refresh historical metrics on new trip completion
        fetchHistoricalMetrics();
      },
      (err) => {
        console.error("Error fetching trips:", err);
      },
    );

    // 3. Fetch Stripe Balance & Connect Verification Status
    const fetchStripeOverview = async () => {
      try {
        const token = await user.getIdToken();
        const [balRes, statusRes] = await Promise.all([
          fetch(`/api/driver/stripe-balance/${user.uid}`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
          fetch("/api/stripe/account-status", {
            headers: { Authorization: `Bearer ${token}` },
          }),
        ]);
        if (balRes.ok) {
          const data = await balRes.json();
          setStripeBalance({ ...data, loading: false });
        } else {
          setStripeBalance((prev) => ({ ...prev, loading: false }));
        }
        if (statusRes.ok) {
          const st = await statusRes.json();
          setConnectStatus({
            connected: st.connected === true,
            payoutsEnabled: st.payoutsEnabled === true,
            chargesEnabled: st.chargesEnabled === true,
            detailsSubmitted: st.detailsSubmitted === true,
            loading: false,
          });
        } else {
          setConnectStatus((prev) => ({ ...prev, loading: false }));
        }
      } catch (err) {
        console.error("Error fetching Stripe overview:", err);
        setStripeBalance((prev) => ({ ...prev, loading: false }));
        setConnectStatus((prev) => ({ ...prev, loading: false }));
      }
    };
    fetchStripeOverview();

    const params = new URLSearchParams(window.location.search);
    const connectParam = params.get("stripe_connect");
    if (connectParam === "success" || connectParam === "refresh") {
      if (connectParam === "success") {
        toast.success("Stripe Connect updated! Verifying payout status...");
      } else {
        toast.info("Please complete any remaining Stripe Connect details to enable payouts.");
      }
      params.delete("stripe_connect");
      params.delete("account_id");
      const cleanQuery = params.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ""}`);
    }

    return () => {
      unsubGlobalTiers();
      unsubConfig();
      unsubTrips();
    };
  }, [user]);

  const handleStartStripeConnect = async () => {
    if (!user || isLaunchingConnect) return;
    setIsLaunchingConnect(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/stripe/create-connect-account", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ returnTarget: "billing" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.url && isTrustedStripeOrAppRedirectUrl(data.url, window.location.origin)) {
        window.location.href = data.url;
        return;
      }
      toast.error(data.error || "Unable to open Stripe Connect setup.");
    } catch {
      toast.error("Failed to connect to Stripe onboarding.");
    } finally {
      setIsLaunchingConnect(false);
    }
  };

  const handleOpenExpressDashboard = async () => {
    if (!user || isLaunchingConnect) return;
    setIsLaunchingConnect(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/stripe/create-login-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.url && isTrustedStripeOrAppRedirectUrl(data.url, window.location.origin)) {
        window.location.href = data.url;
        return;
      }
      toast.error(data.error || "Unable to open Stripe Express Dashboard.");
    } catch {
      toast.error("Failed to open Stripe Express Dashboard.");
    } finally {
      setIsLaunchingConnect(false);
    }
  };

  const handleRefresh = async () => {
    if (isRefreshing || !user) return;
    setIsRefreshing(true);

    try {
      const token = await user.getIdToken();
      const [res, statusRes] = await Promise.all([
        fetch(`/api/driver/stripe-balance/${user.uid}`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch("/api/stripe/account-status", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      ]);
      if (res.ok) {
        const data = await res.json();
        setStripeBalance({ ...data, loading: false });
        toast.success("Balance updated");
      }
      if (statusRes.ok) {
        const st = await statusRes.json();
        setConnectStatus({
          connected: st.connected === true,
          payoutsEnabled: st.payoutsEnabled === true,
          chargesEnabled: st.chargesEnabled === true,
          detailsSubmitted: st.detailsSubmitted === true,
          loading: false,
        });
      }
    } catch (e) {}

    setTimeout(() => setIsRefreshing(false), 800);
  };

  const handleWithdrawal = async () => {
    if (isWithdrawing || !user) return;
    if (stripeBalance.available <= 0) {
      toast.error("No available funds to withdraw.");
      return;
    }

    if (!withdrawalAttemptKeyRef.current) {
      const randomSuffix =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      withdrawalAttemptKeyRef.current = `drv-payout-${user.uid}-${randomSuffix}`;
    }
    const idempotencyKey = withdrawalAttemptKeyRef.current;

    setIsWithdrawing(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/driver/stripe-payout/${user.uid}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ idempotencyKey }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        withdrawalAttemptKeyRef.current = null;
        toast.success(`Withdrawal of £${stripeBalance.available.toFixed(2)} initiated.`);
        handleRefresh();
      } else {
        if (res.status >= 400 && res.status < 500 && res.status !== 409 && res.status !== 429) {
          withdrawalAttemptKeyRef.current = null;
        }
        toast.error(data.error || "Withdrawal failed.");
      }
    } catch (e: any) {
      toast.error(e.message || "An error occurred.");
    } finally {
      setIsWithdrawing(false);
    }
  };

  // Display logic
  const displayEarnings = metrics[period].earnings || 0;
  const displayGoal = metrics[period].goal;
  const displayJobs = metrics[period].jobs || 0;
  const progress = Math.min(
    100,
    displayGoal > 0 ? Math.round((displayEarnings / displayGoal) * 100) : 0,
  );

  return (
    <div className="flex-1 bg-[#0D0D0F] text-white overflow-y-auto px-4 py-6 font-sans pb-24 min-h-0">
      {/* Header Tabs */}
      <div className="flex justify-between items-center mb-6">
        <div className="flex gap-4">
          <button
            onClick={() => setMainTab("earnings")}
            className={cn(
              "text-2xl font-black tracking-tight transition-colors",
              mainTab === "earnings" ? "text-white" : "text-white/30 hover:text-white/60"
            )}
          >
            Earnings
          </button>
          <button
            onClick={() => setMainTab("expenses")}
            className={cn(
              "text-2xl font-black tracking-tight transition-colors flex items-center gap-2",
              mainTab === "expenses" ? "text-white" : "text-white/30 hover:text-white/60"
            )}
          >
            Expenses
          </button>
        </div>
        
        {onClose && (
          <button
            type="button"
            aria-label="Close driver earnings"
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center bg-[#1A1A1E] rounded-full border border-[#2C2C30] text-[#A1A1AA] hover:text-white transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {mainTab === "earnings" ? (
        <>
        {/* Stripe Connect Payout Onboarding / Status Banner */}
        {!connectStatus.loading && (
          !connectStatus.connected || !connectStatus.chargesEnabled || !connectStatus.payoutsEnabled ? (
            <div className="bg-[#1A1A1E] border border-white/20 rounded-2xl p-4 mb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#AF52DE]/20 border border-white/20 flex items-center justify-center shrink-0">
                  <CreditCard className="w-5 h-5 text-[#AF52DE]" />
                </div>
                <div>
                  <p className="text-xs font-black uppercase tracking-wider text-white">
                    {connectStatus.connected ? "Complete Stripe Verification" : "Stripe Payouts Not Connected"}
                  </p>
                  <p className="text-[11px] text-[#E4E4E7] font-medium mt-0.5">
                    {connectStatus.connected
                      ? "Finish ID & bank verification in Stripe to receive instant card & QR ride payouts."
                      : "Connect your Stripe Express account to accept card & QR ride payments and withdraw earnings."}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isLaunchingConnect}
                onClick={handleStartStripeConnect}
                className="px-4 py-2.5 rounded-xl bg-[#AF52DE] text-white text-[10px] font-black uppercase tracking-widest border border-white/20 active:scale-95 transition-transform shrink-0 disabled:opacity-50"
              >
                {isLaunchingConnect
                  ? "Opening Stripe..."
                  : connectStatus.connected
                    ? "Finish Verification"
                    : "Connect Stripe"}
              </button>
            </div>
          ) : (
            <div className="bg-[#1A1A1E] border border-white/20 rounded-2xl px-4 py-3 mb-5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-4 h-4 text-[#00D26A] shrink-0" />
                <span className="text-xs font-black text-white tracking-tight">
                  Stripe Direct Payouts Active
                </span>
              </div>
              <button
                type="button"
                disabled={isLaunchingConnect}
                onClick={handleOpenExpressDashboard}
                className="px-3 py-1.5 rounded-lg bg-[#252529] text-[10px] font-black uppercase tracking-widest text-white border border-white/20 hover:bg-[#2C2C30] active:scale-95 transition-all disabled:opacity-50"
              >
                {isLaunchingConnect ? "Opening..." : "Express Dashboard"}
              </button>
            </div>
          )
        )}

        <div className="flex items-center gap-2 mb-4">
          <div className="bg-[#1A1A1E] rounded-full p-1 flex w-fit">
            {(["today", "week", "month"] as const).map((p) => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest leading-none ${period === p ? "bg-[#252529] text-[#00D26A] shadow-sm" : "text-[#A1A1AA]"}`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>

      <div className="grid grid-cols-2 gap-3 mb-6">
        {/* Stripe Balance Card */}
        <div className="bg-gradient-to-br from-[#AF52DE] to-[#5856D6] rounded-2xl p-4 shadow-xl relative overflow-hidden flex flex-col justify-between">
          <div className="absolute -right-4 -top-4 w-24 h-24 bg-white/20 rounded-full blur-2xl"></div>
          <div>
            <div className="flex justify-between items-start mb-1">
              <p className="text-[9px] font-black uppercase text-white/70 tracking-widest">
                Stripe Balance
              </p>
              <button
                type="button"
                aria-label="Refresh Stripe balance"
                onClick={handleRefresh}
                className={cn(
                  "opacity-70 hover:opacity-100 transition-opacity",
                  isRefreshing && "animate-spin"
                )}
              >
                <Activity className="w-3.5 h-3.5 text-white" />
              </button>
            </div>
            <h2 className="text-2xl font-black text-white tracking-tighter">
              {stripeBalance.loading
                ? "..."
                : `£${stripeBalance.available.toFixed(2)}`}
            </h2>
            <p className="text-[8px] font-bold text-white/60 uppercase mt-0.5 tracking-wider">
              Ready for withdrawal
            </p>
          </div>
          <div className="mt-4 bg-white/10 p-2 rounded-xl flex items-center justify-between border border-white/5">
            <div>
              <p className="text-[8px] font-black text-white/70 uppercase">
                Pending
              </p>
              <p className="text-xs font-black text-white">
                £{stripeBalance.pending.toFixed(2)}
              </p>
            </div>
            <button
               onClick={handleWithdrawal}
               disabled={isWithdrawing || stripeBalance.available <= 0}
               className={cn(
                 "bg-white text-black px-2 py-1 rounded-[0.5rem] text-[8px] font-black uppercase tracking-wider active:scale-95 transition-all",
                 (isWithdrawing || stripeBalance.available <= 0) && "opacity-50 cursor-not-allowed"
               )}
            >
               {isWithdrawing ? "Processing..." : "Withdraw"}
            </button>
          </div>
        </div>

        {/* Main Stat Card - Performance Hub */}
        <motion.div
          key={period}
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="bg-[#1A1A1E] rounded-2xl p-4 border border-[#2C2C30] shadow-xl relative overflow-hidden flex flex-col justify-between"
        >
          <div className="absolute top-0 right-0 w-24 h-24 bg-[#00D26A]/5 rounded-full blur-2xl -mr-10 -mt-10 pointer-events-none"></div>

          <div>
            <div className="flex justify-between items-start mb-1">
              <p className="text-[8px] font-black uppercase text-[#E4E4E7] tracking-[0.1em]">
                {period === 'today' ? "Today's Net" : period === 'week' ? "Week's Net" : "Month's Net"}
              </p>
              <div className="bg-[#00D26A]/10 border border-[#00D26A]/20 px-1.5 py-0.5 rounded flex items-center">
                <span className="text-[8px] font-black text-[#00D26A] tracking-tighter uppercase">
                  {Math.round(effectiveDriverRate.commissionRate * 100)}% fee
                </span>
              </div>
            </div>
            <h1 className="text-2xl font-black tracking-tighter text-white">
              £
              {displayEarnings.toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </h1>
          </div>

          <div className="mt-4 space-y-1.5">
            <div className="flex justify-between items-end px-0.5">
              <div className="flex items-center gap-1">
                <p className="text-[8px] font-black text-[#A1A1AA] uppercase tracking-wider">
                  Goal
                </p>
                {!isEditingGoal && (
                  <button type="button" aria-label="Edit earnings goal" onClick={handleEditGoal} className="text-[#A1A1AA] hover:text-[#00D26A] transition-colors p-0.5">
                    <Edit2 className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
              <span className="text-[10px] font-black text-[#00D26A] tracking-tighter">
                {progress}%
              </span>
            </div>
            <div className="h-1.5 w-full bg-[#0D0D0F] rounded-full p-[1px] border border-[#2C2C30]">
              <motion.div
                className="h-full bg-gradient-to-r from-emerald-600 to-[#00D26A] rounded-full shadow-[0_0_8px_rgba(0,210,106,0.3)]"
                initial={{ width: 0 }}
                animate={{ width: `${progress}%` }}
                transition={{ duration: 1, ease: "circOut" }}
              />
            </div>
            {isEditingGoal ? (
              <div className="flex items-center pt-0.5">
                <span className="text-[10px] font-black text-white mr-0.5">£</span>
                <input 
                  type="number"
                  aria-label="Earnings goal amount in GBP"
                  value={editingGoalValue}
                  onChange={(e) => setEditingGoalValue(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSaveGoal(); }}
                  className="w-12 bg-transparent border-b border-[#00D26A] text-[10px] font-black text-white outline-none px-0.5 mr-1"
                  autoFocus
                />
                <button type="button" aria-label="Save earnings goal" onClick={handleSaveGoal} className="text-[#00D26A] hover:bg-[#00D26A]/20 rounded p-0.5 mr-1"><Check className="w-3 h-3" /></button>
                <button type="button" aria-label="Cancel editing earnings goal" onClick={() => setIsEditingGoal(false)} className="text-[#FF3B30] hover:bg-[#FF3B30]/20 rounded p-0.5"><X className="w-3 h-3" /></button>
              </div>
            ) : (
              <p className="text-[9px] font-black text-white px-0.5 leading-none">
                £{displayGoal}
              </p>
            )}
          </div>
        </motion.div>
      </div>

      {/* Real-Time Breakdown Grid */}
      <h2 className="text-[11px] font-black text-white uppercase tracking-[0.25em] mb-4 px-2 flex items-center gap-2">
        <Activity className="w-4 h-4 text-[#00D26A]" /> Session Dynamics
      </h2>

      <div className="grid grid-cols-2 gap-3 mb-8">
        <div className="bg-[#1A1A1E] border border-[#2C2C30] rounded-3xl p-5">
          <Zap className="w-5 h-5 text-[#00D26A] mb-3" />
          <p className="text-2xl font-black text-[#00D26A] -mt-1 leading-none">
            {displayJobs}
          </p>
          <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-wider mt-2">
            Trips Done
          </p>
        </div>
        <div className="bg-[#1A1A1E] border border-[#2C2C30] rounded-3xl p-5">
          <Star className="w-5 h-5 text-[#FF9500] mb-3" />
          <p className="text-2xl font-black text-[#FF9500] -mt-1 leading-none">
            {Number(profile?.rating || 0) > 0 ? Number(profile.rating).toFixed(1) : "New"}
          </p>
          <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-wider mt-2">
            Driver Rating
          </p>
        </div>
        <div className="bg-[#1A1A1E] border border-[#2C2C30] rounded-3xl p-5">
          <ArrowUpRight className="w-5 h-5 text-[#E4E4E7] mb-3" />
          <p className="text-2xl font-black text-white -mt-1 leading-none">
            £{(metrics[period]?.gross || 0).toFixed(2)}
          </p>
          <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-wider mt-2">
            Gross Fares
          </p>
        </div>
        <div className="bg-[#FF3B30]/5 border border-[#FF3B30]/10 rounded-3xl p-5 relative overflow-hidden group">
          <div className="absolute inset-0 bg-gradient-to-br from-[#FF3B30]/0 to-[#FF3B30]/[0.05] pointer-events-none group-active:opacity-50 transition-opacity"></div>
          <CreditCard className="w-5 h-5 text-[#FF3B30] mb-3 relative z-10" />
          <p className="text-2xl font-black text-[#FF3B30] -mt-1 leading-none relative z-10 flex items-baseline gap-1">
            £{(profile?.pendingPlatformFees || 0).toFixed(2)}
          </p>
          <p className="text-[10px] font-bold text-[#FF3B30]/80 uppercase tracking-wider mt-2 relative z-10">
            Fees Owed
          </p>
          {(profile?.pendingPlatformFees || 0) >= liveDriverPricingConfig.maxPendingPlatformFeesGbp ? (
            <p className="text-[9px] font-black text-[#FF3B30] mt-1 relative z-10">
              Dispatch paused (£{liveDriverPricingConfig.maxPendingPlatformFeesGbp} cap) — settle to go online
            </p>
          ) : (profile?.pendingPlatformFees || 0) > 0 ? (
            <p className="text-[9px] font-semibold text-[#A1A1AA] mt-1 relative z-10">
              Auto-deducted from future card trips
            </p>
          ) : null}
          {profile?.pendingPlatformFees > 0 && (
            <button
              onClick={async () => {
                if (!user) return;
                const toastId = toast.loading("Preparing settlement...");
                try {
                  const token = await user.getIdToken();
                  const res = await fetch("/api/driver/settle-fees", {
                    method: "POST",
                    headers: {
                      "Content-Type": "application/json",
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({}),
                  });
                  const data = await res.json();
                  toast.dismiss(toastId);
                  if (res.ok && data.url && isTrustedStripeOrAppRedirectUrl(data.url, window.location.origin)) {
                    window.location.href = data.url;
                  } else {
                    toast.error(data.error || "Failed to initiate settlement");
                  }
                } catch (e) {
                  toast.dismiss(toastId);
                  toast.error("An error occurred");
                }
              }}
              className="absolute top-4 right-4 text-[9px] font-black uppercase text-white bg-[#FF3B30] px-2 py-1 rounded shadow-lg active:scale-95 transition-transform z-20"
            >
              Settle
            </button>
          )}
        </div>
      </div>

      {/* Recent Activity Feed */}
      <h2 className="text-[11px] font-black text-white uppercase tracking-[0.25em] mb-4 px-2 flex items-center gap-2">
        <History className="w-4 h-4 text-[#E4E4E7]" /> Recent Trip Log
      </h2>
      <div className="space-y-3 mb-8">
        {recentTrips.length > 0 ? (
          recentTrips.map((trip, idx) => (
            <div
              key={`recent-trip-${trip.id}-${idx}`}
              className="bg-[#1A1A1E] border border-[#2C2C30] p-4 rounded-3xl flex items-center justify-between"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-[#252529] flex items-center justify-center">
                  <Car className="w-5 h-5 text-[#E4E4E7]" />
                </div>
                <div className="max-w-[140px]">
                  <p className="text-sm font-bold text-white truncate">
                    {trip.dropoffAddress?.split(",")[0] || "Unknown"}
                  </p>
                  <p className="text-[10px] text-[#A1A1AA] font-bold uppercase mt-0.5">
                    {trip.rideType || "Standard"} •{" "}
                    {new Date(
                      trip.createdAt?.seconds * 1000,
                    ).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </p>
                </div>
              </div>
              <div className="text-right">
                <p className="text-sm font-black text-[#00D26A]">
                  £{resolveRideNetEarnings(trip).toFixed(2)}
                </p>
                <div className="flex items-center gap-1 justify-end mt-0.5">
                  <ShieldCheck className="w-2.5 h-2.5 text-[#00D26A]" />
                  <span className="text-[9px] font-black text-[#00D26A] uppercase">
                    Earned
                  </span>
                </div>
              </div>
            </div>
          ))
        ) : (
          <div className="text-center py-8 bg-[#1A1A1E]/50 rounded-3xl border border-dashed border-[#2C2C30]">
            <Activity className="w-8 h-8 text-[#2C2C30] mx-auto mb-2" />
            <p className="text-xs text-[#A1A1AA] font-bold">
              No trips recorded {period === 'today' ? 'today' : `this ${period}`} yet.
            </p>
          </div>
        )}
      </div>

      {/* Advanced Insights */}
      <h2 className="text-[11px] font-black text-white uppercase tracking-[0.25em] mb-4 px-2">
        History & Payouts
      </h2>
      <div className="space-y-2">
        <button onClick={() => setShowEarningStatements(true)} className="w-full bg-[#1A1A1E] border border-[#2C2C30] p-5 rounded-3xl flex items-center justify-between active:scale-[0.98] transition-all">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-[#252529] flex items-center justify-center">
              <Calendar className="w-6 h-6 text-[#00D26A]" />
            </div>
            <div className="text-left">
              <p className="text-sm font-black text-white">Earning Analytics Hub</p>
              <p className="text-[10px] text-[#E4E4E7] font-bold uppercase tracking-wider mt-0.5">
                Daily, Weekly, Monthly, Yearly Overview
              </p>
            </div>
          </div>
          <ChevronRight className="w-5 h-5 text-[#333338]" />
        </button>
        <button onClick={handleOpenFullHistory} className="w-full bg-[#1A1A1E] border border-[#2C2C30] p-5 rounded-3xl flex items-center justify-between active:scale-[0.98] transition-all">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-[#252529] flex items-center justify-center">
              <TrendingUp className="w-6 h-6 text-[#E4E4E7]" />
            </div>
            <div className="text-left">
              <p className="text-sm font-black text-white">Full Trip History</p>
              <p className="text-[10px] text-[#E4E4E7] font-bold uppercase tracking-wider mt-0.5">
                View all completed jobs
              </p>
            </div>
          </div>
          <ChevronRight className="w-5 h-5 text-[#333338]" />
        </button>
      </div>

      <AnimatePresence>
        {showEarningStatements && (
          <motion.div
            ref={statementsDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="driver-earnings-analytics-title"
            tabIndex={-1}
            initial={{ opacity: 0, y: "100%" }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: "100%" }}
            transition={{ type: "spring", bounce: 0, duration: 0.4 }}
            className="fixed inset-0 z-50 bg-[#0A0A0B] flex flex-col pt-16 outline-none"
          >
            <div className="flex-1 overflow-y-auto px-4 pb-24">
              <div className="flex items-center justify-between mb-8">
                <div>
                  <h2 id="driver-earnings-analytics-title" className="text-2xl font-black text-white tracking-tight">Earning Analytics Hub</h2>
                  <p className="text-[#A1A1AA] text-xs font-bold uppercase tracking-wider mt-1">Daily, Weekly, Monthly, Yearly Overview</p>
                </div>
                <button
                  type="button"
                  aria-label="Close earning analytics hub"
                  onClick={() => setShowEarningStatements(false)}
                  className="w-10 h-10 bg-[#1A1A1E] rounded-full flex items-center justify-center border border-[#2C2C30] active:scale-95 transition-all text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="bg-[#1A1A1E] p-1 rounded-2xl flex gap-1 mb-6 border border-[#2C2C30]">
                {['daily', 'weekly', 'monthly', 'yearly'].map((p) => (
                  <button
                    key={p}
                    onClick={() => setStatementPeriod(p as any)}
                    className={`flex-1 py-2 text-[11px] font-black uppercase tracking-wider rounded-xl transition-all ${
                      statementPeriod === p 
                        ? 'bg-[#2C2C30] text-white shadow-sm' 
                        : 'text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
              
              {/* Date Filter & Report Generator */}
              <div className="bg-[#1A1A1E] p-4 rounded-2xl border border-[#2C2C30] mb-6 space-y-3">
                 <div className="flex items-center gap-2 mb-2"><Search className="w-4 h-4 text-[#A1A1AA]"/> <h3 className="text-xs font-black uppercase tracking-wider text-[#E4E4E7]">Search By Date</h3></div>
                 <div className="flex items-center gap-2 text-xs flex-wrap">
                    <select aria-label="Report start day" className="bg-[#0D0D0F] border border-[#2C2C30] rounded-xl px-2 py-1.5 text-[#A1A1AA] focus:outline-none focus:border-[#00D26A]" value={reportStartDate.day} onChange={e => setReportStartDate(p => ({...p, day: e.target.value}))}>
                       {daysList.map(d => <option key={`start-day-${d}`}>{d === '--' ? 'Day' : d}</option>)}
                    </select>
                    <select aria-label="Report start month" className="bg-[#0D0D0F] border border-[#2C2C30] rounded-xl px-2 py-1.5 text-[#A1A1AA] focus:outline-none focus:border-[#00D26A]" value={reportStartDate.month} onChange={e => setReportStartDate(p => ({...p, month: e.target.value}))}>
                       {monthsList.map(m => <option key={`start-month-${m}`}>{m === '--' ? 'Month' : m}</option>)}
                    </select>
                    <select aria-label="Report start year" className="bg-[#0D0D0F] border border-[#2C2C30] rounded-xl px-2 py-1.5 text-[#A1A1AA] focus:outline-none focus:border-[#00D26A]" value={reportStartDate.year} onChange={e => setReportStartDate(p => ({...p, year: e.target.value}))}>
                       {yearsList.map(y => <option key={`start-year-${y}`}>{y === '----' ? 'Year' : y}</option>)}
                    </select>
                    <span className="text-[#A1A1AA] font-black uppercase text-xs mx-1">To</span>
                    <select aria-label="Report end day" className="bg-[#0D0D0F] border border-[#2C2C30] rounded-xl px-2 py-1.5 text-[#A1A1AA] focus:outline-none focus:border-[#00D26A]" value={reportEndDate.day} onChange={e => setReportEndDate(p => ({...p, day: e.target.value}))}>
                       {daysList.map(d => <option key={`end-day-${d}`}>{d === '--' ? 'Day' : d}</option>)}
                    </select>
                    <select aria-label="Report end month" className="bg-[#0D0D0F] border border-[#2C2C30] rounded-xl px-2 py-1.5 text-[#A1A1AA] focus:outline-none focus:border-[#00D26A]" value={reportEndDate.month} onChange={e => setReportEndDate(p => ({...p, month: e.target.value}))}>
                       {monthsList.map(m => <option key={`end-month-${m}`}>{m === '--' ? 'Month' : m}</option>)}
                    </select>
                    <select aria-label="Report end year" className="bg-[#0D0D0F] border border-[#2C2C30] rounded-xl px-2 py-1.5 text-[#A1A1AA] focus:outline-none focus:border-[#00D26A]" value={reportEndDate.year} onChange={e => setReportEndDate(p => ({...p, year: e.target.value}))}>
                       {yearsList.map(y => <option key={`end-year-${y}`}>{y === '----' ? 'Year' : y}</option>)}
                    </select>
                 </div>
                 <div className="flex gap-2">
                    <button onClick={handleGenerateReport} disabled={isGeneratingReport} className="flex-1 bg-[#2C2C30] hover:bg-[#333338] active:scale-95 text-white text-[10px] font-black uppercase tracking-widest py-2.5 rounded-xl transition-all">
                       {isGeneratingReport ? 'Generating...' : 'Generate Report'}
                    </button>
                    <button onClick={handleExportGoogleSheets} disabled={isExportingSheets} className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-[10px] font-black uppercase tracking-widest py-2.5 px-3.5 rounded-xl transition-all">
                       <FileSpreadsheet className="w-4 h-4"/> {isExportingSheets ? 'Syncing...' : 'Google Sheets'}
                    </button>
                    <button onClick={handleDownloadCSV} className="flex items-center gap-2 bg-[#00D26A]/20 hover:bg-[#00D26A] active:scale-95 hover:text-black text-[#00D26A] text-[10px] font-black uppercase tracking-widest py-2.5 px-3.5 rounded-xl transition-all">
                       <Download className="w-4 h-4"/> CSV
                    </button>
                 </div>
                 {sheetsUrl && (
                    <div className="mt-2 p-3 bg-emerald-950/60 border border-emerald-500/30 rounded-xl flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-emerald-300">Exported to Google Sheets!</span>
                      <a href={sheetsUrl} target="_blank" rel="noopener noreferrer" className="px-2.5 py-1 bg-emerald-500 text-black font-black text-[10px] uppercase tracking-wider rounded-lg hover:bg-emerald-400">
                        Open Sheet
                      </a>
                    </div>
                 )}
                 {showReportSubPrompt && (
                    <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3.5 flex items-start gap-3 mt-2">
                       <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                       <div className="flex-1">
                          <p className="text-xs font-black text-amber-400 mb-1">Unlock Driver Bookkeeping &amp; Exports</p>
                          <p className="text-[12px] text-white leading-relaxed mb-3">
                            CSV exports, Google Sheets sync, HMRC tax-year P&amp;L reports, and auto-mileage tracking are{" "}
                            <span className="font-black text-amber-300">£{bookkeepingAccess.annualPriceGbp.toFixed(2)}/year</span> for Standard Drivers — or{" "}
                            <span className="font-black text-[#00D26A]">included FREE with Gold Driver</span> (£{bookkeepingAccess.goldMonthlyPriceGbp.toFixed(2)}/mo • {bookkeepingAccess.goldCommissionPct}% commission).
                          </p>
                          <button
                            type="button"
                            onClick={() => { setShowReportSubPrompt(false); setShowPaymentPortal(true); }}
                            className="w-full bg-amber-500 hover:bg-amber-400 active:scale-95 text-black text-[11px] uppercase font-black tracking-widest py-2.5 rounded-lg transition-transform"
                          >
                            View Unlock Options
                          </button>
                       </div>
                    </div>
                 )}
                 {showReportJobs && customReportJobs.length > 0 && (
                    <div className="mt-4 border-t border-[#2C2C30] pt-4">
                        <div className="flex items-center justify-between mb-3 px-1">
                           <p className="text-[10px] font-black text-[#00D26A] uppercase">{customReportJobs.length} Jobs Found</p>
                           <button onClick={() => { setShowReportJobs(false); setIsReportListExpanded(false); }} className="text-[10px] font-bold text-[#A1A1AA] hover:text-white uppercase px-2">Close</button>
                        </div>
                        <div className="max-h-64 overflow-y-auto pr-1 space-y-2">
                           {(isReportListExpanded ? customReportJobs : customReportJobs.slice(0, 5)).map((job, idx) => {
                              const driverEarned = resolveRideNetEarnings(job);
                              const pickupStr = job.pickupAddress || job.pickup || 'Unknown';
                              const dropoffStr = job.dropoffAddress || job.dropoff || 'Unknown';
                              return (
                              <div key={`custom-job-${job.id}-${idx}`} className="bg-[#252529] border border-[#2C2C30] rounded-xl p-3 flex justify-between items-center">
                                  <div className="flex-1 min-w-0 pr-3">
                                     <p className="text-xs font-black text-white mb-0.5">{job.completedAt?.seconds ? new Date(job.completedAt.seconds * 1000).toLocaleString(undefined, {dateStyle: 'short', timeStyle: 'short'}) : 'N/A'}</p>
                                     <p className="text-[10px] text-[#A1A1AA] truncate font-medium">{(typeof pickupStr === 'string' ? pickupStr : pickupStr.address || 'Unknown')} → <br className="sm:hidden"/>{(typeof dropoffStr === 'string' ? dropoffStr : dropoffStr.address || 'Unknown')}</p>
                                  </div>
                                  <p className="text-sm font-black text-[#00D26A] shrink-0">£{driverEarned.toFixed(2)}</p>
                              </div>
                           )})}

                           {!isReportListExpanded && customReportJobs.length > 5 && (
                             <button
                               onClick={() => setIsReportListExpanded(true)}
                               className="w-full text-center text-[10px] font-bold text-[#A1A1AA] hover:text-white uppercase tracking-wider py-3 bg-[#252529] hover:bg-[#333338] transition-colors rounded-xl flex items-center justify-center gap-1"
                             >
                               Show all {customReportJobs.length} jobs <ChevronDown className="w-4 h-4 ml-1" />
                             </button>
                           )}

                           {isReportListExpanded && customReportJobs.length > 5 && (
                             <button
                               onClick={() => setIsReportListExpanded(false)}
                               className="w-full text-center text-[10px] font-bold text-[#A1A1AA] hover:text-white uppercase tracking-wider py-3 bg-[#252529] hover:bg-[#333338] transition-colors rounded-xl flex items-center justify-center gap-1 mt-4"
                             >
                               Collapse List <ChevronUp className="w-4 h-4 ml-1" />
                             </button>
                           )}
                        </div>
                    </div>
                 )}
                 {showReportJobs && customReportJobs.length === 0 && !isGeneratingReport && (
                    <div className="mt-2 text-center text-[#A1A1AA] text-[10px] font-bold uppercase tracking-wider py-6 bg-[#252529] rounded-xl border border-[#2C2C30]">No jobs found in this date range.</div>
                 )}
              </div>
              
              {/* Overview Cards */}
              <div className="mb-6">
                <div className="flex items-end gap-3 mb-2">
                  <h1 className="text-4xl font-black text-[#00D26A]">
                    £{(statementData[statementPeriod]?.[0]?.total || 0).toFixed(2)}
                  </h1>
                </div>
                <p className="text-xs text-[#A1A1AA] font-bold uppercase tracking-wider mb-6">
                  {statementPeriod === 'daily' ? "Today's Earnings" : `Current ${statementPeriod.charAt(0).toUpperCase() + statementPeriod.slice(1)} Earnings`}
                </p>

                <div className="grid grid-cols-2 gap-3 mb-6">
                  <div className="bg-[#1A1A1E] border border-[#2C2C30] p-4 rounded-3xl">
                    <div className="flex items-center gap-2 mb-2">
                       <Car className="w-4 h-4 text-[#E4E4E7]" />
                       <p className="text-[#A1A1AA] text-[10px] font-bold uppercase">Total Trips</p>
                    </div>
                    <p className="text-2xl font-black text-white">{statementData[statementPeriod]?.[0]?.jobs || 0}</p>
                  </div>
                  <div className="bg-[#1A1A1E] border border-[#2C2C30] p-4 rounded-3xl">
                    <div className="flex items-center gap-2 mb-2">
                       <TrendingUp className="w-4 h-4 text-[#00D26A]" />
                       <p className="text-[#A1A1AA] text-[10px] font-bold uppercase">Avg/Trip</p>
                    </div>
                    <p className="text-2xl font-black text-white">
                      £{statementData[statementPeriod]?.[0]?.jobs ? (statementData[statementPeriod][0].total / statementData[statementPeriod][0].jobs).toFixed(2) : "0.00"}
                    </p>
                  </div>
                </div>
              </div>
              
              {/* Chart */}
              {statementData[statementPeriod]?.length > 0 && (
                <div className="bg-[#1A1A1E] border border-[#2C2C30] p-4 rounded-3xl mb-6">
                  <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-wider mb-4 px-2">Earnings Trend</p>
                  <div className="h-48 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      {statementPeriod === 'weekly' || statementPeriod === 'daily' ? (
                        <BarChart data={[...statementData[statementPeriod]].slice(0, 7).reverse().map(d => ({ name: statementPeriod === 'daily' ? d.range.split(',')[0] : d.range.split('-')[0].trim().substring(0, 6), value: d.total }))}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#2C2C30" vertical={false} />
                          <XAxis dataKey="name" stroke="#A1A1AA" fontSize={10} tickLine={false} axisLine={false} />
                          <Tooltip 
                            cursor={{ fill: '#252529' }}
                            contentStyle={{ backgroundColor: '#1A1A1E', borderColor: '#2C2C30', borderRadius: '12px' }}
                            itemStyle={{ color: '#00D26A', fontWeight: 'bold' }}
                            formatter={(value: any) => [`£${(value || 0).toFixed(2)}`, 'Earnings']}
                          />
                          <Bar dataKey="value" fill="#3B82F6" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      ) : (
                        <AreaChart data={[...statementData[statementPeriod]].slice(0, 6).reverse().map(d => ({ name: statementPeriod === 'monthly' ? d.range.split(' ')[0] : d.range.match(/\d{4}/)?.[0] || d.range, value: d.total }))}>
                          <defs>
                            <linearGradient id="colorEarnings" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#00D26A" stopOpacity={0.3}/>
                              <stop offset="95%" stopColor="#00D26A" stopOpacity={0}/>
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="#2C2C30" vertical={false} />
                          <XAxis dataKey="name" stroke="#A1A1AA" fontSize={10} tickLine={false} axisLine={false} />
                          <Tooltip 
                            contentStyle={{ backgroundColor: '#1A1A1E', borderColor: '#2C2C30', borderRadius: '12px' }}
                            itemStyle={{ color: '#00D26A', fontWeight: 'bold' }}
                            formatter={(value: any) => [`£${(value || 0).toFixed(2)}`, 'Earnings']}
                          />
                          <Area type="monotone" dataKey="value" stroke="#00D26A" strokeWidth={3} fillOpacity={1} fill="url(#colorEarnings)" />
                        </AreaChart>
                      )}
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              <div className="space-y-4">
                <p className="text-[11px] font-black text-white uppercase tracking-[0.25em] mb-2 px-2">History List</p>
                {statementData[statementPeriod]?.length === 0 && (
                   <p className="text-center text-[#A1A1AA] text-sm py-4">No data available for this period.</p>
                )}
                {statementData[statementPeriod]?.map((item, idx) => (
                  <button key={`stmt-${idx}`} className="w-full text-left bg-[#1A1A1E] border border-[#2C2C30] p-5 rounded-3xl active:scale-[0.98] transition-all flex items-center justify-between">
                    <div>
                      <p className="text-sm font-black text-white">{item.range}</p>
                      <p className="text-[10px] text-[#A1A1AA] font-bold uppercase tracking-wider mt-1">{item.jobs} Trips</p>
                    </div>
                    <div className="text-right flex items-center gap-3">
                      <p className="text-lg font-black text-[#00D26A]">£{item.total.toFixed(2)}</p>
                      <ChevronRight className="w-5 h-5 text-[#333338]" />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </motion.div>
        )}

        {showFullTripHistory && (
          <DriverFullTripHistory 
             trips={fullTrips} 
             onClose={() => setShowFullTripHistory(false)} 
             loading={loadingFullTrips} 
          />
        )}
        {showPaymentPortal && (
          <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center p-4">
              <div className="absolute inset-0 bg-black/60 backdrop-blur-md" onClick={() => !isProcessingPayment && setShowPaymentPortal(false)}></div>
              <div
                ref={paymentPortalDialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="driver-gold-payment-modal-title"
                tabIndex={-1}
                className="relative bg-[#1A1A1E] border border-white/20 rounded-3xl w-full max-w-sm overflow-hidden z-10 p-6 flex flex-col pt-10 text-center animate-in fade-in zoom-in-95 duration-200 outline-none max-h-[90vh] overflow-y-auto"
              >
                  <button type="button" aria-label="Close subscription dialog" onClick={() => !isProcessingPayment && setShowPaymentPortal(false)} className="absolute top-4 right-4 text-[#A1A1AA] hover:text-white bg-[#252529] p-2 rounded-full border border-white/20"><X className="w-4 h-4"/></button>
                  <CreditCard className="w-10 h-10 text-[#00D26A] mx-auto mb-3" />
                  <h3 id="driver-gold-payment-modal-title" className="text-xl font-black text-white mb-1.5">Unlock Driver Bookkeeping</h3>
                  <p className="text-xs font-medium text-[#A1A1AA] mb-4">Choose the annual Bookkeeping add-on or upgrade to Gold Driver to get Bookkeeping included free.</p>

                  {/* Option 1: Driver Bookkeeping Pro (£10/yr default) */}
                  <div className="bg-[#252529] rounded-2xl p-4 border border-white/20 mb-3 text-left">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-black uppercase tracking-wider text-amber-400">Driver Bookkeeping Pro</span>
                      <span className="text-base font-black text-white">£{bookkeepingAccess.annualPriceGbp.toFixed(2)}<span className="text-[10px] text-[#A1A1AA]">/yr</span></span>
                    </div>
                    <ul className="space-y-1.5 mb-3">
                      <li className="flex items-center gap-2 text-[11px] text-[#E4E4E7]"><Check className="w-3.5 h-3.5 text-amber-400 shrink-0"/> HMRC Tax-Year CSV, PDF &amp; Google Sheets</li>
                      <li className="flex items-center gap-2 text-[11px] text-[#E4E4E7]"><Check className="w-3.5 h-3.5 text-amber-400 shrink-0"/> Auto-Tracked Mileage (45p/25p HMRC)</li>
                      <li className="flex items-center gap-2 text-[11px] text-[#E4E4E7]"><Check className="w-3.5 h-3.5 text-amber-400 shrink-0"/> Cloud Receipt Storage &amp; P&amp;L Summary</li>
                    </ul>
                    <button
                      type="button"
                      disabled={isProcessingPayment}
                      onClick={async () => {
                        if (!user) return;
                        setIsProcessingPayment(true);
                        setCheckoutPlanBusy("driver_bookkeeping");
                        try {
                          const token = await user.getIdToken();
                          const response = await fetch("/api/create-checkout-session", {
                            method: "POST",
                            headers: {
                              "Content-Type": "application/json",
                              Authorization: `Bearer ${token}`,
                              "Idempotency-Key":
                                typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                                  ? crypto.randomUUID()
                                  : `drv-bk-chk-${user.uid}-${Date.now()}`,
                            },
                            body: JSON.stringify({
                              userId: user.uid,
                              priceId: "price_driver_bookkeeping",
                              tierName: "AnyRoller Driver Bookkeeping Pro",
                              mode: "subscription",
                              successUrl: `${window.location.origin}/billing?driver_bookkeeping=success`,
                              cancelUrl: `${window.location.origin}/billing`,
                              metadata: {
                                subscriptionType: "driver_bookkeeping",
                                type: "driver_bookkeeping",
                                userId: user.uid,
                              },
                            }),
                          });
                          const data = await response.json().catch(() => ({}));
                          if (response.ok && data.url && isTrustedStripeOrAppRedirectUrl(data.url, window.location.origin)) {
                            window.location.href = data.url;
                          } else {
                            toast.error(data.error || "Unable to open Stripe Checkout. Subscription was not activated.");
                          }
                        } catch {
                          toast.error("Failed to start Stripe Checkout. Please try again.");
                        } finally {
                          setIsProcessingPayment(false);
                          setCheckoutPlanBusy(null);
                        }
                      }}
                      className="w-full bg-amber-500 hover:bg-amber-400 active:scale-95 text-black font-black uppercase tracking-widest text-xs py-3 rounded-xl transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {checkoutPlanBusy === "driver_bookkeeping" ? <Loader2 className="w-4 h-4 animate-spin" /> : `Subscribe £${bookkeepingAccess.annualPriceGbp.toFixed(2)} / Year`}
                    </button>
                  </div>

                  {/* Option 2: Gold Driver (£49/mo default — includes Bookkeeping FREE) */}
                  <div className="bg-[#252529] rounded-2xl p-4 border border-[#00D26A]/50 text-left">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-black uppercase tracking-wider text-[#00D26A]">Gold Driver Tier</span>
                      <span className="text-base font-black text-white">£{bookkeepingAccess.goldMonthlyPriceGbp.toFixed(2)}<span className="text-[10px] text-[#A1A1AA]">/mo</span></span>
                    </div>
                    <ul className="space-y-1.5 mb-3">
                      <li className="flex items-center gap-2 text-[11px] text-[#E4E4E7]"><Check className="w-3.5 h-3.5 text-[#00D26A] shrink-0"/> Driver Bookkeeping Included FREE</li>
                      <li className="flex items-center gap-2 text-[11px] text-[#E4E4E7]"><Check className="w-3.5 h-3.5 text-[#00D26A] shrink-0"/> Reduced {bookkeepingAccess.goldCommissionPct}% Commission (vs {bookkeepingAccess.standardCommissionPct}%)</li>
                      <li className="flex items-center gap-2 text-[11px] text-[#E4E4E7]"><Check className="w-3.5 h-3.5 text-[#00D26A] shrink-0"/> Priority Dispatch &amp; 4 Daily Destination Filters</li>
                    </ul>
                    <button
                      type="button"
                      disabled={isProcessingPayment}
                      onClick={async () => {
                        if (!user) return;
                        setIsProcessingPayment(true);
                        setCheckoutPlanBusy("driver_gold");
                        try {
                          const token = await user.getIdToken();
                          const response = await fetch("/api/create-checkout-session", {
                            method: "POST",
                            headers: {
                              "Content-Type": "application/json",
                              Authorization: `Bearer ${token}`,
                              "Idempotency-Key":
                                typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                                  ? crypto.randomUUID()
                                  : `gold-chk-${user.uid}-${Date.now()}`,
                            },
                            body: JSON.stringify({
                              userId: user.uid,
                              priceId: "price_driver_gold",
                              tierName: "Gold Driver Subscription",
                              mode: "subscription",
                              successUrl: `${window.location.origin}/billing?driver_gold=success`,
                              cancelUrl: `${window.location.origin}/billing`,
                              metadata: {
                                subscriptionType: "driver_gold",
                                type: "driver_gold",
                                userId: user.uid,
                              },
                            }),
                          });
                          const data = await response.json().catch(() => ({}));
                          if (response.ok && data.url && isTrustedStripeOrAppRedirectUrl(data.url, window.location.origin)) {
                            window.location.href = data.url;
                          } else {
                            toast.error(data.error || "Unable to open Stripe Checkout. Subscription was not activated.");
                          }
                        } catch {
                          toast.error("Failed to start Stripe Checkout. Please try again.");
                        } finally {
                          setIsProcessingPayment(false);
                          setCheckoutPlanBusy(null);
                        }
                      }}
                      className="w-full bg-[#00D26A] hover:bg-[#00E575] active:scale-95 text-black font-black uppercase tracking-widest text-xs py-3 rounded-xl transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {checkoutPlanBusy === "driver_gold" ? <Loader2 className="w-4 h-4 animate-spin" /> : `Upgrade to Gold (£${bookkeepingAccess.goldMonthlyPriceGbp.toFixed(2)}/mo)`}
                    </button>
                  </div>
              </div>
          </div>
        )}

      </AnimatePresence>
        </>
      ) : (
        <DriverExpenses
          onClose={onClose}
          livePricingConfig={liveDriverPricingConfig}
          bookkeepingAccess={bookkeepingAccess}
          completedRides={historicalTrips}
          fareConfig={fareConfig}
        />
      )}
    </div>
  );
}
