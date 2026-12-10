import React, { useState, useEffect, useMemo } from "react";
import { motion } from "motion/react";
import {
  BarChart3,
  X,
  Star,
  Activity,
  CheckCircle2,
  XCircle,
  TrendingUp,
  Award,
  Zap,
  Loader2,
  Sparkles,
  Clock,
  Flame,
} from "lucide-react";
import { useAuth } from "../AuthProvider";
import {
  db,
  doc,
  collection,
  query,
  where,
  limit,
  onSnapshot,
  getDocs,
} from "@/src/firebase";
import { fetchLiveDemandZones, type SurgeZone } from "@/src/services/surgeHeatmapService";
import { resolveDriverAnalyticsSnapshot } from "@/src/lib/driverOperationalHelpers";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

export default function DriverAnalytics({ onClose }: { onClose?: () => void }) {
  const { user, profile } = useAuth();
  const [metricsDoc, setMetricsDoc] = useState<Record<string, any> | null>(null);
  const [completedRides, setCompletedRides] = useState<Array<Record<string, any>>>([]);
  const [liveDemandZones, setLiveDemandZones] = useState<SurgeZone[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [pulseTip, setPulseTip] = useState<string | null>(null);
  const [loadingPulse, setLoadingPulse] = useState(false);

  // 1. Live subscription to server-authoritative driver_metrics/{uid}
  useEffect(() => {
    if (!user?.uid) {
      setMetricsDoc(null);
      setCompletedRides([]);
      setLoadingData(false);
      return;
    }

    let isMounted = true;
    const unsubMetrics = onSnapshot(
      doc(db, "driver_metrics", user.uid),
      (snap) => {
        if (!isMounted) return;
        setMetricsDoc(snap.exists() ? (snap.data() as Record<string, any>) : null);
      },
      (err) => {
        console.warn("[DriverAnalytics] driver_metrics listener error:", err);
      }
    );

    const loadRidesAndDemand = async () => {
      try {
        const [ridesSnap, zones] = await Promise.all([
          getDocs(
            query(
              collection(db, "ride_requests"),
              where("driverId", "==", user.uid),
              limit(100)
            )
          ),
          fetchLiveDemandZones(),
        ]);

        if (!isMounted) return;
        const done = ridesSnap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter(
            (r: any) => r.status === "completed" || r.status === "rider_abandoned"
          );
        setCompletedRides(done);
        setLiveDemandZones(zones);
      } catch (err) {
        console.warn("[DriverAnalytics] Failed loading completed rides/demand zones:", err);
      } finally {
        if (isMounted) setLoadingData(false);
      }
    };

    loadRidesAndDemand();

    return () => {
      isMounted = false;
      unsubMetrics();
    };
  }, [user?.uid]);

  const snapshot = useMemo(
    () =>
      resolveDriverAnalyticsSnapshot({
        metricsDoc,
        profile: profile as Record<string, any> | null,
        completedRides,
        liveDemandZones,
      }),
    [metricsDoc, profile, completedRides, liveDemandZones]
  );

  // 2. Authenticated AI Smart Pulse driven by real numeric metrics
  useEffect(() => {
    if (!user || loadingData) return;
    let cancelled = false;

    const fetchPulse = async () => {
      setLoadingPulse(true);
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/driver/analytics-pulse", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            driverStats: {
              todayEarnings: snapshot.todayEarningsGbp,
              tripsCompleted: snapshot.completedTrips,
              rating: snapshot.ratingValue ?? 5,
              acceptanceRate: snapshot.acceptancePct ?? 100,
              cancellationRate: snapshot.cancellationPct ?? 0,
              onlineHours: snapshot.onlineHoursToday,
            },
          }),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const d = await res.json().catch(() => null);
        if (!cancelled && d?.insight) {
          setPulseTip(String(d.insight));
        }
      } catch {
        if (!cancelled) {
          setPulseTip(
            snapshot.hasCompletedTrips
              ? "Stay online during commuter peaks to boost earnings per hour."
              : "Complete your first trips to unlock personalized AI Smart Pulse insights."
          );
        }
      } finally {
        if (!cancelled) setLoadingPulse(false);
      }
    };

    fetchPulse();
    return () => {
      cancelled = true;
    };
  }, [
    user,
    loadingData,
    snapshot.completedTrips,
    snapshot.ratingValue,
    snapshot.acceptancePct,
    snapshot.cancellationPct,
    snapshot.onlineHoursToday,
    snapshot.todayEarningsGbp,
    snapshot.hasCompletedTrips,
  ]);

  const hasChartActivity = snapshot.hourlyBuckets.some((b) => b.trips > 0);

  return (
    <motion.div
      initial={{ y: "100%" }}
      animate={{ y: 0 }}
      exit={{ y: "100%" }}
      transition={{ type: "spring", damping: 25, stiffness: 200 }}
      className="fixed inset-0 z-[150] bg-[#0D0D0F] overflow-y-auto pb-32"
    >
      {/* Header */}
      <div className="sticky top-0 z-50 bg-[#0D0D0F]/90 backdrop-blur-md pt-12 pb-4 px-6 border-b border-white/20 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-white flex items-center gap-2">
            <BarChart3 className="w-6 h-6 text-[#00D26A]" />
            Analytics Hub
          </h1>
          <p className="text-[#A1A1AA] text-xs font-bold uppercase tracking-widest mt-1">
            Live Account Telemetry
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close analytics"
            className="w-10 h-10 flex items-center justify-center bg-[#1A1A1E] rounded-xl border border-white/20 text-[#A1A1AA] hover:text-white transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      <div className="p-6">
        {/* Honest Status Banner */}
        <div
          className={
            snapshot.isTopPerformer
              ? "bg-gradient-to-r from-[#00D26A]/20 to-transparent border border-white/20 p-4 rounded-2xl mb-6 flex items-center gap-4"
              : "bg-[#1A1A1E] border border-white/20 p-4 rounded-2xl mb-6 flex items-center gap-4"
          }
        >
          <div
            className={
              snapshot.isTopPerformer
                ? "w-12 h-12 rounded-xl bg-[#00D26A]/20 flex items-center justify-center flex-shrink-0"
                : "w-12 h-12 rounded-xl bg-[#252529] flex items-center justify-center flex-shrink-0"
            }
          >
            {snapshot.isTopPerformer ? (
              <Award className="w-6 h-6 text-[#00D26A]" />
            ) : (
              <Clock className="w-6 h-6 text-[#A1A1AA]" />
            )}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-black text-white">{snapshot.tierHeadline}</h3>
            <p className="text-xs text-[#E4E4E7] font-medium mt-0.5 leading-relaxed">
              {snapshot.tierSubtext}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[11px] font-black text-white uppercase tracking-[0.25em] flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#A1A1AA]" /> Operational Stats
          </h2>
          <span className="text-[10px] font-bold uppercase tracking-widest text-[#A1A1AA]">
            {snapshot.onlineHoursToday.toFixed(1)}h Online Today
          </span>
        </div>

        {/* 2x2 Grid of Real KPIs */}
        <div className="grid grid-cols-2 gap-4 mb-8">
          <div className="bg-[#1A1A1E] border border-white/20 p-5 rounded-2xl flex flex-col justify-center">
            <div className="flex items-center gap-2 mb-2">
              <CheckCircle2 className="w-4 h-4 text-[#00D26A]" />
              <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-widest">
                Acceptance
              </p>
            </div>
            <p className="text-3xl font-black text-white">{snapshot.acceptanceLabel}</p>
          </div>

          <div className="bg-[#1A1A1E] border border-white/20 p-5 rounded-2xl flex flex-col justify-center">
            <div className="flex items-center gap-2 mb-2">
              <XCircle className="w-4 h-4 text-[#FF3B30]" />
              <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-widest">
                Cancellations
              </p>
            </div>
            <p className="text-3xl font-black text-white">{snapshot.cancellationLabel}</p>
          </div>

          <div className="bg-[#1A1A1E] border border-white/20 p-5 rounded-2xl flex flex-col justify-center">
            <div className="flex items-center gap-2 mb-2">
              <Star className="w-4 h-4 text-[#FF9500]" />
              <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-widest">
                Rating
              </p>
            </div>
            <p className="text-3xl font-black text-white">{snapshot.ratingLabel}</p>
          </div>

          <div className="bg-[#1A1A1E] border border-white/20 p-5 rounded-2xl flex flex-col justify-center">
            <div className="flex items-center gap-2 mb-2">
              <Zap className="w-4 h-4 text-[#007AFF]" />
              <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-widest">
                Avg Response
              </p>
            </div>
            <p className="text-3xl font-black text-white">{snapshot.responseTimeLabel}</p>
          </div>
        </div>

        {/* Real Hourly Trip Distribution */}
        <h2 className="text-[11px] font-black text-white uppercase tracking-[0.25em] mb-4 flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-[#A1A1AA]" /> Your Trip Activity by Time of Day
        </h2>

        <div className="bg-[#1A1A1E] border border-white/20 p-5 rounded-2xl h-64 mb-6 relative flex flex-col justify-center">
          {loadingData ? (
            <div className="flex flex-col items-center justify-center text-[#A1A1AA]">
              <Loader2 className="w-6 h-6 animate-spin text-[#00D26A] mb-2" />
              <p className="text-xs font-bold uppercase tracking-widest">Loading trip history...</p>
            </div>
          ) : hasChartActivity ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={snapshot.hourlyBuckets}>
                <XAxis
                  dataKey="name"
                  stroke="#A1A1AA"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis hide allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#1A1A1E",
                    borderColor: "rgba(255,255,255,0.2)",
                    borderRadius: "0.75rem",
                    color: "#fff",
                    fontSize: "12px",
                    fontWeight: "bold",
                  }}
                  itemStyle={{ color: "#00D26A" }}
                />
                <Bar dataKey="trips" name="Completed Trips" fill="#00D26A" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="text-center px-4">
              <BarChart3 className="w-10 h-10 text-[#A1A1AA] opacity-30 mx-auto mb-3" />
              <p className="text-sm font-bold text-white">No completed trips recorded yet</p>
              <p className="text-xs text-[#A1A1AA] mt-1">
                Once you finish rides, your real hourly trip breakdown will chart here automatically.
              </p>
            </div>
          )}
        </div>

        {/* Live Demand Zones Summary (from /api/rides/demand-zones) */}
        <div className="bg-[#1A1A1E] border border-white/20 rounded-2xl p-4 mb-6">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-[11px] font-black uppercase tracking-widest text-white flex items-center gap-2">
              <Flame className="w-4 h-4 text-[#FF9500]" /> Live Demand Zones
            </h3>
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#A1A1AA]">
              {liveDemandZones.length} active
            </span>
          </div>
          {liveDemandZones.length > 0 ? (
            <div className="space-y-2">
              {liveDemandZones.slice(0, 4).map((zone, idx) => (
                <div
                  key={`${zone.label}_${idx}`}
                  className="flex items-center justify-between bg-[#0D0D0F] border border-white/15 rounded-xl px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">{zone.label}</p>
                    <p className="text-[10px] uppercase tracking-wider text-[#A1A1AA] font-bold">
                      {zone.intensity} demand
                    </p>
                  </div>
                  <span className="text-xs font-black text-[#00D26A] shrink-0 ml-2">
                    {zone.isFixedModel && Number(zone.extraFee || 0) > 0
                      ? `+£${Number(zone.extraFee).toFixed(2)}`
                      : `${Number(zone.surgeMultiplier || 1).toFixed(2).replace(/\.00$/, "")}x`}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[#A1A1AA]">
              Demand is currently balanced across your region — no active surge hotspots right now.
            </p>
          )}
        </div>

        {/* AI Insight Pulse */}
        <div className="w-full bg-[#AF52DE]/10 border border-white/20 rounded-2xl p-4 flex gap-3 mt-4 items-start relative overflow-hidden">
          <div className="absolute top-0 right-0 w-24 h-24 bg-[#AF52DE]/10 blur-3xl rounded-full" />
          <div className="bg-[#AF52DE]/20 p-2 rounded-xl shrink-0">
            <Sparkles className="w-4 h-4 text-[#AF52DE]" />
          </div>
          <div>
            <h4 className="text-[10px] font-black uppercase tracking-widest text-[#AF52DE] mb-1">
              AI Smart Pulse
            </h4>
            {loadingPulse ? (
              <div className="flex items-center gap-2">
                <Loader2 className="w-3 h-3 text-[#E4E4E7] animate-spin" />
                <p className="text-xs text-[#E4E4E7] font-medium leading-relaxed">
                  Analyzing your live metrics...
                </p>
              </div>
            ) : (
              <p className="text-sm text-white font-medium leading-relaxed">
                {pulseTip ||
                  "Complete your first trips to receive tailored shift and earnings tips."}
              </p>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
