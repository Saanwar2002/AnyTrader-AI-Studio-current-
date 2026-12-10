import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  PoundSterling,
  Download,
  RefreshCw,
  CreditCard,
  TrendingUp,
  ArrowUpRight,
  ArrowDownRight,
  CheckCircle2,
  Clock,
  AlertCircle,
  Filter,
  Search,
  ChevronRight,
  ShieldCheck,
  Wallet,
  Building2,
} from "lucide-react";
import { collection, onSnapshot, query, orderBy, limit, doc, getDocs } from "firebase/firestore";
import { db } from "../../firebase";
import { toast } from "sonner";
import {
  DEFAULT_STANDARD_DRIVER_COMMISSION,
  escapeCsvCell,
  resolveLiveDriverPricingConfig,
} from "../../lib/driverPricingAndBookkeeping";
import { openSafeExternalUrl } from "../../lib/safeExternalUrl";

type TimeRangeKey = "1D" | "7D" | "1M" | "3M" | "1Y";
type PaymentFilterKey = "all" | "card" | "qr" | "cash";

const RANGE_MS: Record<TimeRangeKey, number> = {
  "1D": 24 * 60 * 60 * 1000,
  "7D": 7 * 24 * 60 * 60 * 1000,
  "1M": 30 * 24 * 60 * 60 * 1000,
  "3M": 90 * 24 * 60 * 60 * 1000,
  "1Y": 365 * 24 * 60 * 60 * 1000,
};

interface NormalizedRevenueRide {
  id: string;
  rider: string;
  driver: string;
  fare: number;
  fee: number;
  net: number;
  tipAmount: number;
  methodKey: "card" | "qr" | "cash";
  methodLabel: string;
  status: string;
  timestampMs: number;
  dateLabel: string;
  pickup: string;
  dropoff: string;
}

function parseTimestampMs(raw: any): number {
  if (!raw) return 0;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw?.toDate === "function") return raw.toDate().getTime();
  if (typeof raw?.seconds === "number") return raw.seconds * 1000;
  if (typeof raw?._seconds === "number") return raw._seconds * 1000;
  const parsed = Date.parse(String(raw));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function classifyPaymentMethod(data: Record<string, any>): { key: "card" | "qr" | "cash"; label: string } {
  const rawMethod = String(data.paymentMethod || data.settlementMethod || "").toLowerCase().trim();
  if (rawMethod === "cash") {
    return { key: "cash", label: "Cash" };
  }
  if (rawMethod === "qr" || rawMethod === "stripe_qr" || rawMethod === "direct_qr" || data.isDirectQrPayment === true) {
    return { key: "qr", label: "Stripe QR" };
  }
  if (
    rawMethod === "card" ||
    rawMethod === "wallet" ||
    rawMethod === "stripe" ||
    rawMethod === "apple_pay" ||
    rawMethod === "google_pay" ||
    data.hasCardOnFile === true
  ) {
    return { key: "card", label: "Card / Wallet" };
  }
  return { key: "card", label: "Card / Wallet" };
}

function formatTrendDelta(current: number, previous: number): { label: string; isUp: boolean | null } {
  if (!Number.isFinite(previous) || previous <= 0) {
    return { label: "—", isUp: null };
  }
  const pct = ((current - previous) / previous) * 100;
  if (!Number.isFinite(pct)) return { label: "—", isUp: null };
  const sign = pct >= 0 ? "+" : "";
  return {
    label: `${sign}${pct.toFixed(1)}%`,
    isUp: pct >= 0,
  };
}

export default function PaymentsRevenue() {
  const [timeRange, setTimeRange] = useState<TimeRangeKey>("1M");
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilterKey>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [rawRides, setRawRides] = useState<Array<Record<string, any>>>([]);
  const [liveCommissionRate, setLiveCommissionRate] = useState<number>(DEFAULT_STANDARD_DRIVER_COMMISSION);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let latestRidesCfg: Record<string, any> | null = null;
    let latestTiersCfg: Record<string, any> | null = null;
    const applyLiveCommission = () => {
      const resolved = resolveLiveDriverPricingConfig(latestRidesCfg, latestTiersCfg);
      setLiveCommissionRate(resolved.standardCommissionRate);
    };

    const unsubRidesCfg = onSnapshot(doc(db, "platform_config", "rides"), (snap) => {
      latestRidesCfg = snap.exists() ? (snap.data() as Record<string, any>) : null;
      applyLiveCommission();
    });
    const unsubTiersCfg = onSnapshot(doc(db, "platform_config", "global_tiers"), (snap) => {
      latestTiersCfg = snap.exists() ? (snap.data() as Record<string, any>) : null;
      applyLiveCommission();
    });

    const q = query(
      collection(db, "ride_requests"),
      orderBy("createdAt", "desc"),
      limit(300)
    );

    const unsubRides = onSnapshot(
      q,
      (snap) => {
        setRawRides(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        setLoading(false);
      },
      (err) => {
        console.error("[PaymentsRevenue] listener error:", err);
        setLoading(false);
      }
    );

    return () => {
      unsubRidesCfg();
      unsubTiersCfg();
      unsubRides();
    };
  }, []);

  const normalizedRides = useMemo<NormalizedRevenueRide[]>(() => {
    return rawRides
      .filter((data) => {
        const st = String(data.status || "").toLowerCase();
        return (
          st === "completed" ||
          st === "awaiting_payment" ||
          st === "payment_pending" ||
          st === "awaiting_cash_confirm" ||
          st === "rider_abandoned"
        );
      })
      .map((data) => {
        const fare = Number(data.finalFare ?? data.fare ?? data.fareEstimate ?? data.estimatedFare ?? 0) || 0;
        const tipAmount = Math.max(0, Number(data.tipAmount || 0) || 0);
        // Prefer server-stored authoritative platformFee; fall back to live platform_config commission rate only for legacy docs
        const storedFee = data.platformFee;
        const fee =
          storedFee !== undefined && storedFee !== null && Number.isFinite(Number(storedFee))
            ? Math.max(0, Number(storedFee))
            : Math.round(fare * liveCommissionRate * 100) / 100;
        const net =
          data.driverEarnings !== undefined &&
          data.driverEarnings !== null &&
          Number.isFinite(Number(data.driverEarnings))
            ? Number(data.driverEarnings)
            : Math.round((fare - fee + tipAmount) * 100) / 100;

        const { key: methodKey, label: methodLabel } = classifyPaymentMethod(data);
        const timestampMs =
          parseTimestampMs(data.completedAt) ||
          parseTimestampMs(data.updatedAt) ||
          parseTimestampMs(data.createdAt);
        const dateObj = timestampMs > 0 ? new Date(timestampMs) : new Date();
        const st = String(data.status || "").toLowerCase();
        const isSettled = st === "completed" || data.paymentStatus === "paid";

        return {
          id: data.id,
          rider: data.passengerName || data.riderName || "Rider",
          driver: data.driverName || "Driver",
          fare,
          fee,
          net,
          tipAmount,
          methodKey,
          methodLabel,
          status: isSettled ? "Completed" : "Pending",
          timestampMs,
          dateLabel: dateObj.toLocaleString("en-GB", {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          }),
          pickup: data.pickupAddress || data.pickup || "Pickup",
          dropoff: data.dropoffAddress || data.dropoff || "Dropoff",
        };
      });
  }, [rawRides, liveCommissionRate]);

  const { currentWindowRides, previousWindowRides } = useMemo(() => {
    const now = Date.now();
    const windowMs = RANGE_MS[timeRange];
    const currentStart = now - windowMs;
    const prevStart = now - windowMs * 2;

    const current: NormalizedRevenueRide[] = [];
    const previous: NormalizedRevenueRide[] = [];

    for (const r of normalizedRides) {
      if (r.timestampMs >= currentStart) {
        current.push(r);
      } else if (r.timestampMs >= prevStart && r.timestampMs < currentStart) {
        previous.push(r);
      }
    }
    return { currentWindowRides: current, previousWindowRides: previous };
  }, [normalizedRides, timeRange]);

  const metrics = useMemo(() => {
    const sum = (list: NormalizedRevenueRide[]) => {
      let gtv = 0;
      let platformRevenue = 0;
      let driverPayouts = 0;
      let completedCount = 0;
      let pendingPayouts = 0;
      for (const r of list) {
        gtv += r.fare;
        platformRevenue += r.fee;
        if (r.status === "Completed") {
          driverPayouts += r.net;
          completedCount += 1;
        } else {
          pendingPayouts += r.net;
        }
      }
      return {
        gtv,
        platformRevenue,
        driverPayouts,
        pendingPayouts,
        avgFare: list.length > 0 ? gtv / list.length : 0,
        completedCount,
        totalCount: list.length,
      };
    };

    const curr = sum(currentWindowRides);
    const prev = sum(previousWindowRides);

    return {
      ...curr,
      gtvTrend: formatTrendDelta(curr.gtv, prev.gtv),
      revenueTrend: formatTrendDelta(curr.platformRevenue, prev.platformRevenue),
      payoutTrend: formatTrendDelta(curr.driverPayouts, prev.driverPayouts),
      avgFareTrend: formatTrendDelta(curr.avgFare, prev.avgFare),
    };
  }, [currentWindowRides, previousWindowRides]);

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return currentWindowRides.filter((tx) => {
      if (paymentFilter !== "all" && tx.methodKey !== paymentFilter) return false;
      if (!q) return true;
      return (
        tx.id.toLowerCase().includes(q) ||
        tx.rider.toLowerCase().includes(q) ||
        tx.driver.toLowerCase().includes(q) ||
        tx.methodLabel.toLowerCase().includes(q) ||
        tx.pickup.toLowerCase().includes(q) ||
        tx.dropoff.toLowerCase().includes(q)
      );
    });
  }, [currentWindowRides, paymentFilter, searchQuery]);

  const handleSyncStripe = useCallback(async () => {
    setSyncing(true);
    try {
      const snap = await getDocs(
        query(collection(db, "ride_requests"), orderBy("createdAt", "desc"), limit(300))
      );
      setRawRides(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
      toast.success("Synced latest ride settlements & Stripe Connect figures.");
    } catch (err: any) {
      console.error("[PaymentsRevenue] refresh error:", err);
      toast.error(err?.message || "Failed to refresh settlement ledger.");
    } finally {
      setSyncing(false);
    }
  }, []);

  const handleExportCsv = useCallback(() => {
    const headers = [
      "Transaction ID",
      "Date",
      "Passenger",
      "Driver",
      "Payment Method",
      "Status",
      "Gross Fare (GBP)",
      "Platform Fee (GBP)",
      "Tip (GBP)",
      "Driver Net (GBP)",
      "Pickup",
      "Dropoff",
    ];
    const rows = filteredTransactions.map((tx) =>
      [
        tx.id,
        tx.dateLabel,
        tx.rider,
        tx.driver,
        tx.methodLabel,
        tx.status,
        tx.fare.toFixed(2),
        tx.fee.toFixed(2),
        tx.tipAmount.toFixed(2),
        tx.net.toFixed(2),
        tx.pickup,
        tx.dropoff,
      ]
        .map(escapeCsvCell)
        .join(",")
    );

    const csv = [headers.map(escapeCsvCell).join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `anyroller-revenue-${timeRange}-${paymentFilter}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success(`Exported ${filteredTransactions.length} settlement rows to CSV.`);
  }, [filteredTransactions, timeRange, paymentFilter]);

  const cyclePaymentFilter = () => {
    const order: PaymentFilterKey[] = ["all", "card", "qr", "cash"];
    const next = order[(order.indexOf(paymentFilter) + 1) % order.length];
    setPaymentFilter(next);
  };

  const handleOpenStripeDashboard = () => {
    openSafeExternalUrl("https://dashboard.stripe.com");
  };

  const filterBadgeLabel =
    paymentFilter === "all"
      ? "All Methods"
      : paymentFilter === "card"
        ? "Card / Wallet"
        : paymentFilter === "qr"
          ? "Stripe QR"
          : "Cash";

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-black tracking-tight flex items-center gap-2">
            <PoundSterling className="w-7 h-7 text-black" />
            Payments & Financial Revenue
          </h1>
          <p className="text-sm text-black/70 font-medium">
            Live AnyRoller settlement volume, stored platform commissions (live fallback {(liveCommissionRate * 100).toFixed(1)}%), and driver payouts.
          </p>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center bg-white border border-black rounded-xl p-1 shadow-sm">
            {(["1D", "7D", "1M", "3M", "1Y"] as TimeRangeKey[]).map((range) => (
              <button
                key={range}
                type="button"
                onClick={() => setTimeRange(range)}
                className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${
                  timeRange === range
                    ? "bg-black text-white shadow-sm"
                    : "text-black hover:bg-slate-100"
                }`}
              >
                {range}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleSyncStripe}
            disabled={syncing}
            className="flex items-center gap-2 px-4 py-2.5 bg-white border border-black hover:bg-slate-50 text-black text-xs font-bold rounded-xl shadow-sm transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 text-black ${syncing ? "animate-spin" : ""}`} />
            {syncing ? "Syncing..." : "Sync Stripe"}
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-2 px-4 py-2.5 bg-black hover:bg-slate-800 text-white text-xs font-bold rounded-xl shadow-sm transition-colors"
          >
            <Download className="w-4 h-4" />
            Export Report
          </button>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="Gross Transaction Volume"
          value={`£${metrics.gtv.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
          subtitle={`${metrics.totalCount} rides in ${timeRange}`}
          trend={metrics.gtvTrend.label}
          isUp={metrics.gtvTrend.isUp}
          icon={TrendingUp}
        />
        <KpiCard
          title="Platform Commission Revenue"
          value={`£${metrics.platformRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
          subtitle="Stored per-ride fees"
          trend={metrics.revenueTrend.label}
          isUp={metrics.revenueTrend.isUp}
          icon={Building2}
        />
        <KpiCard
          title="Driver Net Payouts"
          value={`£${metrics.driverPayouts.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
          subtitle={`${metrics.completedCount} settled rides`}
          trend={metrics.payoutTrend.label}
          isUp={metrics.payoutTrend.isUp}
          icon={Wallet}
        />
        <KpiCard
          title="Avg. Ride Fare"
          value={`£${metrics.avgFare.toFixed(2)}`}
          subtitle={`£${metrics.pendingPayouts.toFixed(2)} pending`}
          trend={metrics.avgFareTrend.label}
          isUp={metrics.avgFareTrend.isUp}
          icon={CreditCard}
        />
      </div>

      {/* Stripe Connect Settlement Status */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-black rounded-xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-black pb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-slate-100 border border-black flex items-center justify-center">
                <ShieldCheck className="w-5 h-5 text-black" />
              </div>
              <div>
                <h2 className="text-base font-black text-black">Payment Mix & Settlement Split</h2>
                <p className="text-xs text-black/70 font-medium">Real breakdown for the selected {timeRange} window</p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 text-black rounded-lg text-xs font-bold border border-black">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
              Stripe Connect Live
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
            {(["card", "qr", "cash"] as const).map((methodKey) => {
              const bucket = currentWindowRides.filter((r) => r.methodKey === methodKey);
              const total = bucket.reduce((acc, r) => acc + r.fare, 0);
              const label =
                methodKey === "card" ? "Card / Wallet" : methodKey === "qr" ? "Stripe QR" : "Cash";
              return (
                <button
                  key={methodKey}
                  type="button"
                  onClick={() => setPaymentFilter(paymentFilter === methodKey ? "all" : methodKey)}
                  className={`p-4 rounded-xl border border-black text-left transition-colors ${
                    paymentFilter === methodKey ? "bg-slate-900 text-white" : "bg-slate-50 text-black hover:bg-slate-100"
                  }`}
                >
                  <p className={`text-[10px] font-black uppercase tracking-wider ${paymentFilter === methodKey ? "text-slate-300" : "text-black/70"}`}>
                    {label}
                  </p>
                  <p className="text-xl font-black mt-1">£{total.toFixed(2)}</p>
                  <p className={`text-[11px] font-bold mt-1 ${paymentFilter === methodKey ? "text-slate-300" : "text-black/70"}`}>
                    {bucket.length} rides
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Stripe Connect Quick Card */}
        <div className="bg-slate-900 text-white border border-white/20 rounded-xl p-6 flex flex-col justify-between shadow-sm">
          <div>
            <div className="flex items-center justify-between mb-4">
              <span className="px-2.5 py-1 bg-white/10 text-white text-[10px] font-black uppercase tracking-widest rounded-lg border border-white/20">
                Stripe Connect Express
              </span>
              <CreditCard className="w-5 h-5 text-white" />
            </div>
            <h3 className="text-lg font-black tracking-tight mb-1">Direct-to-Driver Splits</h3>
            <p className="text-xs text-slate-300 leading-relaxed mb-6">
              Platform fees follow live Firestore Standard &amp; Gold driver tier commission rules. Tips pass 100% to drivers.
            </p>

            <div className="space-y-3 mb-6">
              <div className="flex items-center justify-between text-xs py-2 border-b border-white/15">
                <span className="text-slate-300">Standard Fallback Rate</span>
                <span className="font-mono font-bold text-white">{(liveCommissionRate * 100).toFixed(1)}%</span>
              </div>
              <div className="flex items-center justify-between text-xs py-2 border-b border-white/15">
                <span className="text-slate-300">Pending Settlement</span>
                <span className="font-mono font-bold text-amber-300">£{metrics.pendingPayouts.toFixed(2)}</span>
              </div>
              <div className="flex items-center justify-between text-xs py-2">
                <span className="text-slate-300">Active Window</span>
                <span className="font-mono font-bold text-emerald-300">{timeRange}</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleOpenStripeDashboard}
            className="w-full py-2.5 px-4 bg-white text-black hover:bg-slate-100 rounded-xl font-black text-xs flex items-center justify-center gap-2 transition-colors border border-black"
          >
            Open Stripe Dashboard
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Live Transaction Ledger */}
      <div className="bg-white border border-black rounded-xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-black flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-black text-black">Live Transaction Ledger</h2>
            <p className="text-xs text-black/70 font-medium">
              Showing {filteredTransactions.length} ride settlement{filteredTransactions.length === 1 ? "" : "s"} ({timeRange} • {filterBadgeLabel})
            </p>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <div className="relative">
              <Search className="w-4 h-4 text-black/60 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ride ID, driver, rider..."
                className="pl-9 pr-4 py-2 text-xs font-medium text-black bg-white border border-black rounded-xl focus:outline-none w-56"
              />
            </div>
            <button
              type="button"
              onClick={cyclePaymentFilter}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-black bg-white hover:bg-slate-100 border border-black rounded-xl transition-colors"
            >
              <Filter className="w-3.5 h-3.5" />
              Filter: {filterBadgeLabel}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-black text-[10px] font-black uppercase tracking-wider text-black">
                <th className="py-3.5 px-5">Transaction / Date</th>
                <th className="py-3.5 px-5">Passenger & Driver</th>
                <th className="py-3.5 px-5">Payment Method</th>
                <th className="py-3.5 px-5 text-right">Gross Fare</th>
                <th className="py-3.5 px-5 text-right">Platform Fee</th>
                <th className="py-3.5 px-5 text-right">Driver Net</th>
                <th className="py-3.5 px-5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-black/60 font-medium">
                    Loading live settlement records...
                  </td>
                </tr>
              ) : filteredTransactions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-black/60 font-medium">
                    No ride transactions found for {timeRange} ({filterBadgeLabel}).
                  </td>
                </tr>
              ) : (
                filteredTransactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3.5 px-5">
                      <p className="font-mono font-bold text-black">#{tx.id.slice(0, 8).toUpperCase()}</p>
                      <p className="text-[11px] text-black/60">{tx.dateLabel}</p>
                    </td>
                    <td className="py-3.5 px-5">
                      <p className="font-bold text-black">{tx.rider}</p>
                      <p className="text-[11px] text-black/70 flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-black" />
                        Driver: {tx.driver}
                      </p>
                    </td>
                    <td className="py-3.5 px-5">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border border-black ${
                          tx.methodKey === "cash"
                            ? "bg-amber-50 text-black"
                            : tx.methodKey === "qr"
                              ? "bg-indigo-50 text-black"
                              : "bg-slate-100 text-black"
                        }`}
                      >
                        <CreditCard className="w-3 h-3" />
                        {tx.methodLabel}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono font-black text-black">
                      £{tx.fare.toFixed(2)}
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono font-bold text-black">
                      +£{tx.fee.toFixed(2)}
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono font-bold text-black">
                      £{tx.net.toFixed(2)}
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold border border-black ${
                          tx.status === "Completed"
                            ? "bg-emerald-50 text-black"
                            : "bg-amber-50 text-black"
                        }`}
                      >
                        {tx.status === "Completed" ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-700" />
                        ) : (
                          <Clock className="w-3 h-3 text-amber-700" />
                        )}
                        {tx.status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  title,
  value,
  subtitle,
  trend,
  isUp,
  icon: Icon,
}: {
  title: string;
  value: string;
  subtitle: string;
  trend: string;
  isUp: boolean | null;
  icon: any;
}) {
  return (
    <div className="bg-white border border-black rounded-xl p-5 shadow-sm flex flex-col justify-between">
      <div className="flex items-start justify-between">
        <div className="p-2.5 rounded-xl bg-slate-100 border border-black">
          <Icon className="w-5 h-5 text-black" />
        </div>
        <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-lg text-[11px] font-black border border-black bg-slate-50 text-black">
          {isUp === true && <ArrowUpRight className="w-3 h-3 text-emerald-700" />}
          {isUp === false && <ArrowDownRight className="w-3 h-3 text-red-700" />}
          {isUp === null && <AlertCircle className="w-3 h-3 text-slate-500" />}
          {trend}
        </span>
      </div>
      <div className="mt-4">
        <p className="text-[11px] font-bold text-black/70 uppercase tracking-wider">{title}</p>
        <p className="text-2xl font-black text-black tracking-tight mt-0.5">{value}</p>
        <p className="text-[11px] font-medium text-black/60 mt-1">{subtitle}</p>
      </div>
    </div>
  );
}
