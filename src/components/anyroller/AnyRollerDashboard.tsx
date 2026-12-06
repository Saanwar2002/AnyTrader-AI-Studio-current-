import React, { useState, useEffect, useMemo } from "react";
import { motion } from "framer-motion";
import { collection, onSnapshot, query, orderBy, where, limit } from "firebase/firestore";
import { db } from "../../firebase";
import {
  Car,
  Activity,
  Clock,
  ArrowRight,
  ShieldAlert,
  CheckCircle2,
  Banknote,
  Navigation,
  Ticket,
} from "lucide-react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

interface AnyRollerDashboardProps {
  onNavigateTab?: (tabId: string) => void;
}

function toMillis(val: any): number {
  if (!val) return 0;
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val?.toMillis === "function") return val.toMillis();
  if (typeof val?._seconds === "number") return val._seconds * 1000;
  if (typeof val?.seconds === "number") return val.seconds * 1000;
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

function relativeTimeLabel(ms: number): string {
  if (!ms) return "Just now";
  const diffSecs = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSecs < 60) return `${diffSecs}s ago`;
  const diffMins = Math.floor(diffSecs / 60);
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${Math.floor(diffHours / 24)}d ago`;
}

const StatCard = ({
  title,
  value,
  subtext,
  icon: Icon,
  colorClass,
  onClick,
}: {
  title: string;
  value: string | number;
  subtext: string;
  icon: any;
  colorClass: string;
  onClick?: () => void;
}) => (
  <motion.div
    initial={{ opacity: 0, y: 12 }}
    animate={{ opacity: 1, y: 0 }}
    onClick={onClick}
    className={`bg-white p-5 border border-black rounded-xl shadow-sm flex flex-col justify-between ${
      onClick ? "cursor-pointer hover:bg-slate-50 transition-colors" : ""
    }`}
  >
    <div className="flex justify-between items-start mb-3">
      <div>
        <p className="text-slate-600 text-xs font-bold uppercase tracking-wider mb-1">{title}</p>
        <h3 className="text-3xl font-black text-black">{value}</h3>
      </div>
      <div className={`p-2.5 rounded-lg border border-black ${colorClass}`}>
        <Icon size={20} />
      </div>
    </div>
    <p className="text-xs font-semibold text-slate-600">{subtext}</p>
  </motion.div>
);

const LIVE_RIDE_STATUSES = new Set([
  "pending",
  "searching",
  "offered",
  "accepted",
  "arrived",
  "driver_arrived",
  "in_progress",
  "awaiting_payment",
]);

const AnyRollerDashboard: React.FC<AnyRollerDashboardProps> = ({ onNavigateTab }) => {
  const [rides, setRides] = useState<any[]>([]);
  const [onlineDriverCount, setOnlineDriverCount] = useState(0);
  const [activeSosAlerts, setActiveSosAlerts] = useState<any[]>([]);
  const [openTicketCount, setOpenTicketCount] = useState(0);
  const [rangeDays, setRangeDays] = useState<7 | 30>(7);

  useEffect(() => {
    const unsubRides = onSnapshot(
      query(collection(db, "ride_requests"), orderBy("createdAt", "desc"), limit(250)),
      (snap) => {
        setRides(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
      }
    );

    const unsubOnlineDrivers = onSnapshot(
      query(collection(db, "live_tracking"), where("isOnline", "==", true), limit(250)),
      (snap) => {
        setOnlineDriverCount(snap.size);
      }
    );

    const unsubSos = onSnapshot(
      query(collection(db, "sos_alerts"), where("status", "==", "active"), limit(25)),
      (snap) => {
        setActiveSosAlerts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
      }
    );

    const unsubTickets = onSnapshot(
      query(collection(db, "support_tickets"), where("status", "in", ["open", "investigating"]), limit(50)),
      (snap) => {
        setOpenTicketCount(snap.size);
      }
    );

    return () => {
      unsubRides();
      unsubOnlineDrivers();
      unsubSos();
      unsubTickets();
    };
  }, []);

  const kpis = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();
    const sevenDaysAgoMs = Date.now() - 7 * 24 * 60 * 60 * 1000;

    let todayRevenue = 0;
    let todayCommission = 0;
    let liveRides = 0;
    let completed7d = 0;

    for (const r of rides) {
      const status = String(r.status || "").toLowerCase();
      const ts = toMillis(r.completedAt) || toMillis(r.createdAt);
      const fare = Number(r.finalFare ?? r.actualFare ?? r.fareEstimate ?? r.estimatedFare ?? 0) || 0;
      const commission = Number(r.platformFee ?? r.commissionAmount ?? 0) || 0;

      if (LIVE_RIDE_STATUSES.has(status)) {
        liveRides += 1;
      }
      if (status === "completed") {
        if (ts >= todayMs) {
          todayRevenue += fare;
          todayCommission += commission;
        }
        if (ts >= sevenDaysAgoMs) {
          completed7d += 1;
        }
      }
    }

    return {
      todayRevenue,
      todayCommission,
      liveRides,
      completed7d,
    };
  }, [rides]);

  const chartData = useMemo(() => {
    const buckets: Array<{ key: string; name: string; revenue: number; rides: number }> = [];
    const bucketMap = new Map<string, { key: string; name: string; revenue: number; rides: number }>();

    for (let i = rangeDays - 1; i >= 0; i--) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const label =
        rangeDays === 7
          ? d.toLocaleDateString([], { weekday: "short" })
          : d.toLocaleDateString([], { month: "short", day: "numeric" });
      const entry = { key, name: label, revenue: 0, rides: 0 };
      buckets.push(entry);
      bucketMap.set(key, entry);
    }

    for (const r of rides) {
      const ts = toMillis(r.completedAt) || toMillis(r.createdAt);
      if (!ts) continue;
      const d = new Date(ts);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const bucket = bucketMap.get(key);
      if (!bucket) continue;
      bucket.rides += 1;
      if (String(r.status || "").toLowerCase() === "completed") {
        const fare = Number(r.finalFare ?? r.actualFare ?? r.fareEstimate ?? r.estimatedFare ?? 0) || 0;
        bucket.revenue = Number((bucket.revenue + fare).toFixed(2));
      }
    }

    return buckets;
  }, [rides, rangeDays]);

  const liveActivity = useMemo(() => {
    const items: Array<{
      id: string;
      type: "sos_alert" | "ride_completed" | "new_booking" | "ride_cancelled";
      title: string;
      detail: string;
      ms: number;
    }> = [];

    for (const alert of activeSosAlerts.slice(0, 5)) {
      items.push({
        id: `sos-${alert.id}`,
        type: "sos_alert",
        title: `Active SOS (${alert.reporterRole === "driver" ? "Driver" : "Passenger"})`,
        detail: `${alert.reporterName || "User"}${alert.pickupAddress ? ` • ${alert.pickupAddress}` : ""}`,
        ms: toMillis(alert.createdAt),
      });
    }

    for (const r of rides.slice(0, 12)) {
      const status = String(r.status || "").toLowerCase();
      const fare = Number(r.finalFare ?? r.fareEstimate ?? r.estimatedFare ?? 0);
      const fareText = Number.isFinite(fare) && fare > 0 ? ` (£${fare.toFixed(2)})` : "";
      const routeText = `${r.pickup || r.pickupAddress || "Pickup"} → ${r.dropoff || r.dropoffAddress || "Drop-off"}`;
      if (status === "completed") {
        items.push({
          id: `ride-${r.id}`,
          type: "ride_completed",
          title: `Ride Completed${fareText}`,
          detail: routeText,
          ms: toMillis(r.completedAt) || toMillis(r.updatedAt) || toMillis(r.createdAt),
        });
      } else if (status === "cancelled") {
        items.push({
          id: `ride-${r.id}`,
          type: "ride_cancelled",
          title: `Ride Cancelled (${r.cancelledBy || "system"})`,
          detail: routeText,
          ms: toMillis(r.cancelledAt) || toMillis(r.updatedAt) || toMillis(r.createdAt),
        });
      } else {
        items.push({
          id: `ride-${r.id}`,
          type: "new_booking",
          title: `Ride ${status.replace("_", " ").toUpperCase()}${fareText}`,
          detail: routeText,
          ms: toMillis(r.updatedAt) || toMillis(r.createdAt),
        });
      }
    }

    items.sort((a, b) => b.ms - a.ms);
    return items.slice(0, 10);
  }, [rides, activeSosAlerts]);

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6 pb-32">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-black flex items-center">
            <Activity className="mr-2 text-blue-600" />
            Platform Overview
          </h1>
          <p className="text-slate-600 text-sm mt-1">
            Live telemetry across Passenger, Driver, and Dispatch terminals.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {activeSosAlerts.length > 0 && (
            <button
              onClick={() => onNavigateTab?.("sos")}
              className="flex items-center gap-2 px-3 py-2 bg-red-600 text-white border border-black rounded-lg text-xs font-black uppercase animate-pulse"
            >
              <ShieldAlert className="w-4 h-4" />
              {activeSosAlerts.length} Active SOS
            </button>
          )}
          {openTicketCount > 0 && (
            <button
              onClick={() => onNavigateTab?.("tickets")}
              className="flex items-center gap-2 px-3 py-2 bg-amber-100 text-black border border-black rounded-lg text-xs font-bold"
            >
              <Ticket className="w-4 h-4" />
              {openTicketCount} Open Ticket{openTicketCount > 1 ? "s" : ""}
            </button>
          )}
        </div>
      </div>

      {/* Top Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
        <StatCard
          title="Today's Gross Fare"
          value={`£${kpis.todayRevenue.toFixed(2)}`}
          subtext={`£${kpis.todayCommission.toFixed(2)} platform commission today`}
          icon={Banknote}
          colorClass="bg-emerald-100 text-black"
          onClick={() => onNavigateTab?.("payments")}
        />
        <StatCard
          title="Online Drivers"
          value={onlineDriverCount}
          subtext="Live GPS heartbeats active"
          icon={Car}
          colorClass="bg-blue-100 text-black"
          onClick={() => onNavigateTab?.("drivers")}
        />
        <StatCard
          title="Live Rides"
          value={kpis.liveRides}
          subtext="Pending, offered, en route & in progress"
          icon={Navigation}
          colorClass="bg-purple-100 text-black"
          onClick={() => onNavigateTab?.("active_rides")}
        />
        <StatCard
          title="Completed (7d)"
          value={kpis.completed7d}
          subtext={`${activeSosAlerts.length} active SOS • ${openTicketCount} open tickets`}
          icon={CheckCircle2}
          colorClass="bg-amber-100 text-black"
          onClick={() => onNavigateTab?.("dispatch")}
        />
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left Column: Live Revenue & Ride Volume Chart */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="xl:col-span-2 bg-white border border-black rounded-xl shadow-sm p-6 flex flex-col min-h-[380px]"
        >
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-lg font-black text-black border-b-2 border-black pb-1">
              Live Revenue & Ride Volume
            </h2>
            <select
              value={rangeDays}
              onChange={(e) => setRangeDays(Number(e.target.value) === 30 ? 30 : 7)}
              className="text-xs border border-black rounded-lg px-3 py-1.5 bg-white text-black font-bold focus:outline-none"
            >
              <option value={7}>Last 7 Days</option>
              <option value={30}>Last 30 Days</option>
            </select>
          </div>

          <div className="flex-1 w-full min-h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorRevenueLive" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#2563EB" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#2563EB" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis
                  dataKey="name"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "#000000", fontSize: 11, fontWeight: 600 }}
                  dy={8}
                />
                <YAxis
                  yAxisId="left"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "#000000", fontSize: 11, fontWeight: 600 }}
                  tickFormatter={(val) => `£${val}`}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "#000000", fontSize: 11, fontWeight: 600 }}
                  allowDecimals={false}
                />
                <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#E5E7EB" />
                <Tooltip
                  contentStyle={{
                    borderRadius: "8px",
                    border: "1px solid black",
                    padding: "10px",
                    color: "#000000",
                  }}
                  formatter={(value: any, name: any) =>
                    [
                      name === "revenue" ? `£${Number(value).toFixed(2)}` : value,
                      name === "revenue" ? "Completed Revenue" : "Total Rides",
                    ] as [string | number, string]
                  }
                />
                <Area
                  yAxisId="left"
                  type="monotone"
                  dataKey="revenue"
                  stroke="#2563EB"
                  strokeWidth={2.5}
                  fillOpacity={1}
                  fill="url(#colorRevenueLive)"
                />
                <Area
                  yAxisId="right"
                  type="monotone"
                  dataKey="rides"
                  stroke="#10B981"
                  strokeWidth={2.5}
                  fill="none"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </motion.div>

        {/* Right Column: Live Activity Feed */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white border border-black rounded-xl shadow-sm p-6 flex flex-col min-h-[380px]"
        >
          <div className="flex justify-between items-center mb-4 border-b border-black pb-3">
            <h2 className="text-lg font-black text-black">Live Activity Feed</h2>
            <button
              onClick={() => onNavigateTab?.("active_rides")}
              className="text-xs text-blue-700 font-bold hover:underline flex items-center"
            >
              Active Rides <ArrowRight size={13} className="ml-1" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto pr-1 space-y-3">
            {liveActivity.length === 0 ? (
              <p className="text-xs text-slate-600 text-center py-10">
                No recent ride or SOS activity recorded yet.
              </p>
            ) : (
              liveActivity.map((activity) => (
                <div
                  key={activity.id}
                  className="flex gap-3 p-2.5 bg-slate-50 border border-black rounded-lg"
                >
                  <div
                    className={`mt-0.5 h-7 w-7 rounded-full flex items-center justify-center border border-black shrink-0 bg-white ${
                      activity.type === "sos_alert"
                        ? "text-red-600"
                        : activity.type === "ride_completed"
                          ? "text-emerald-700"
                          : "text-blue-700"
                    }`}
                  >
                    {activity.type === "sos_alert" ? (
                      <ShieldAlert size={14} />
                    ) : activity.type === "ride_completed" ? (
                      <CheckCircle2 size={14} />
                    ) : (
                      <Car size={14} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between items-baseline gap-2">
                      <p
                        className={`text-xs font-black truncate ${
                          activity.type === "sos_alert" ? "text-red-700" : "text-black"
                        }`}
                      >
                        {activity.title}
                      </p>
                      <span className="text-[10px] text-slate-600 font-semibold whitespace-nowrap flex items-center">
                        <Clock size={10} className="mr-0.5" />
                        {relativeTimeLabel(activity.ms)}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-700 truncate mt-0.5">{activity.detail}</p>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="mt-4 pt-3 border-t border-slate-200 grid grid-cols-2 gap-2">
            <button
              onClick={() => onNavigateTab?.("dispatch")}
              className="py-2.5 px-3 bg-black text-white text-xs font-bold rounded-lg hover:bg-slate-800 flex justify-center items-center gap-1"
            >
              Dispatch Center <ArrowRight size={14} />
            </button>
            <button
              onClick={() => onNavigateTab?.("sos")}
              className="py-2.5 px-3 bg-white text-black border border-black text-xs font-bold rounded-lg hover:bg-slate-100 flex justify-center items-center gap-1"
            >
              <ShieldAlert size={14} className="text-red-600" />
              SOS Safety
            </button>
          </div>
        </motion.div>
      </div>
    </div>
  );
};

export default AnyRollerDashboard;
