import { getEmergencyRideRequestsQuery } from "@/src/services/taxiIntegrationService";
import React, { useEffect, useState } from "react";
import { useAuth } from "./AuthProvider";
import MediaGalleryModal from "./MediaGalleryModal";
import { 
  collection, collectionGroup, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot, query, where, orderBy, limit, onAuthStateChanged, type FirebaseUser, serverTimestamp, addDoc, runTransaction, writeBatch,
  db, auth, storage, handleFirestoreError, OperationType
} from "@/src/firebase";
import { motion } from "motion/react";
import { 
  Briefcase, Clock, MessageSquare, CheckCircle2, 
  ChevronRight, Plus, Loader2, AlertCircle, Star,
  Search, BarChart3, Zap as EmergencyIcon, Zap, Bot, Bell,
  MapPin, Image as ImageIcon, Video as VideoIcon,
  ShieldCheck, Activity, Calendar as CalendarIcon, Car, KeyRound, Sparkles, Package, X
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { cn, getOutwardPostcode } from "@/src/lib/utils";
import { TRADE_CATEGORIES } from "@/src/constants";
import { EmergencyTimer } from "./EmergencyTimer";
import { toast } from "sonner";
import { SEO } from "./SEO";
import { getMaintenancePredictions } from "@/src/services/gemini";
import HomeownerPerks from "./HomeownerPerks";
import PartnerAdvertisement from "./shared/PartnerAdvertisement";
import HomeHealthWidget from "./HomeHealthWidget";
import { usePortal } from "@/src/lib/PortalContext";
import BecomeTradespersonModal from "./shared/BecomeTradespersonModal";
import { isOpenJobStatus, formatJobUrgencyLabel } from "@/src/lib/marketplaceContracts";

const iconMap: Record<string, any> = {
  Search, BarChart3, Briefcase, Plus, ChevronRight, Clock, ImageIcon, VideoIcon
};

export default function Dashboard() {
  const { user, profile, setIsTradeBotOpen } = useAuth();
  const { setActiveRole } = usePortal();
  const navigate = useNavigate();
  const [showBecomeTraderModal, setShowBecomeTraderModal] = useState(false);
  const canUpgradeToTradesperson =
    profile?.role === "homeowner" || profile?.role === "customer";
  const [activeJobs, setActiveJobs] = useState<any[]>([]);
  const [allJobs, setAllJobs] = useState<any[]>([]);
  const [totalQuotes, setTotalQuotes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selectedJobMedia, setSelectedJobMedia] = useState<any | null>(null);
  const [recentQuotes, setRecentQuotes] = useState<any[]>([]);
  const [maintenancePredictions, setMaintenancePredictions] = useState<any[]>([]);
  const [isGeneratingPredictions, setIsGeneratingPredictions] = useState(false);
  const [emergencyRides, setEmergencyRides] = useState<any[]>([]);
  const [isMoveInDismissed, setIsMoveInDismissed] = useState<boolean>(() => {
    try {
      if (localStorage.getItem("anytrader_move_in_settled") === "true") return true;
      if (sessionStorage.getItem("anytrader_move_in_session_dismissed") === "true") return true;
      return false;
    } catch {
      return false;
    }
  });
  const [showMoveInDismissModal, setShowMoveInDismissModal] = useState(false);

  useEffect(() => {
    if (!user || !profile || profile.role !== 'admin') return;

    const query = getEmergencyRideRequestsQuery();
    const unsubscribe = onSnapshot(query, (snapshot) => {
      const rides = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setEmergencyRides(rides);
    }, (error) => {
      console.error("Error fetching taxi emergency requests:", error);
    });

    return () => unsubscribe();
  }, [user, profile]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setLoading(false);
    }, 300);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }

    // Fetch recent quotes across all jobs
    const quotesQuery = query(
      collectionGroup(db, "quotes"),
      where("homeownerId", "==", user.uid),
      orderBy("createdAt", "desc"),
      limit(20)
    );

    const unsubscribeQuotes = onSnapshot(quotesQuery, (snapshot) => {
      const quotesData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setRecentQuotes(quotesData);
    }, (error) => {
      console.error("Error fetching recent quotes:", error);
      // Don't show error to user as it might be a rules issue for collectionGroup
    });

    // Fetch all jobs for stats (bounded for predictable client read cost)
    const allJobsQuery = query(
      collection(db, "jobs"),
      where("homeownerId", "==", user.uid),
      limit(100)
    );

    const unsubscribeAllJobs = onSnapshot(allJobsQuery, (snapshot) => {
      let jobsData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as any));
      jobsData = jobsData
        .filter(j => j.clientDeleted !== true)
        .sort((a: any, b: any) => {
          const timeA = a.createdAt?.seconds ? a.createdAt.seconds * 1000 : new Date(a.createdAt || 0).getTime();
          const timeB = b.createdAt?.seconds ? b.createdAt.seconds * 1000 : new Date(b.createdAt || 0).getTime();
          return timeB - timeA;
        });
      setAllJobs(jobsData);
      setActiveJobs(jobsData.filter(j => j.status !== "completed" && j.status !== "cancelled"));
      setLoading(false);
    }, (error) => {
      console.error("Error fetching all jobs:", error);
      handleFirestoreError(error, OperationType.LIST, "jobs");
      setLoading(false);
    });

    return () => {
      unsubscribeAllJobs();
      unsubscribeQuotes();
    };
  }, [user]);

  useEffect(() => {
    if (allJobs.length > 0 && maintenancePredictions.length === 0 && !isGeneratingPredictions) {
      const completedJobs = allJobs.filter(j => j.status === "completed");
      if (completedJobs.length > 0) {
        const fetchPredictions = async () => {
          setIsGeneratingPredictions(true);
          try {
            const predictions = await getMaintenancePredictions(completedJobs);
            setMaintenancePredictions(predictions);
          } catch (err) {
            console.error("Error fetching maintenance predictions:", err);
          } finally {
            setIsGeneratingPredictions(false);
          }
        };
        fetchPredictions();
      }
    }
  }, [allJobs]);

  const [quoteCounts, setQuoteCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    if (activeJobs.length === 0) return;

    const unsubscribes = activeJobs.map(job => {
      return onSnapshot(query(collection(db, "jobs", job.id, "quotes"), limit(50)), (snapshot) => {
        const activeCount = snapshot.docs.filter((d) => {
          const st = String(d.data()?.status || "pending").toLowerCase();
          return !["withdrawn", "rejected", "cancelled"].includes(st);
        }).length;
        setQuoteCounts(prev => ({
          ...prev,
          [job.id]: activeCount
        }));
      }, (error) => {
        console.error(`Error fetching quotes for job ${job.id}:`, error);
        handleFirestoreError(error, OperationType.LIST, `jobs/${job.id}/quotes`);
      });
    });

    return () => unsubscribes.forEach(unsub => unsub());
  }, [activeJobs]);

  const formatRelativeTime = (date: any) => {
    if (!date) return "Just now";
    const now = new Date();
    const jobDate = date.seconds ? new Date(date.seconds * 1000) : new Date(date);
    const diffInMs = now.getTime() - jobDate.getTime();
    const diffInMins = Math.floor(diffInMs / (1000 * 60));
    
    if (diffInMins < 1) return "Just now";
    if (diffInMins < 60) return `${diffInMins}m ago`;
    
    const diffInHours = Math.floor(diffInMins / 60);
    if (diffInHours < 24) return `${diffInHours}h ago`;
    
    const diffInDays = Math.floor(diffInHours / 24);
    if (diffInDays < 7) return `${diffInDays}d ago`;
    
    return jobDate.toLocaleDateString('en-GB');
  };

  const stats = {
    total: allJobs.length,
    active: allJobs.filter(j => j.status !== "completed" && j.status !== "cancelled").length,
    done: allJobs.filter(j => j.status === "completed").length
  };

  const displayQuotes = recentQuotes
    .filter((q) => {
      // Surface incoming pending, requoted, and accepted quotes (exclude withdrawn/rejected)
      if (!["pending", "requoted", "requote_requested", "accepted"].includes(String(q.status || "pending"))) {
        return false;
      }
      const job = allJobs.find((j) => j.id === q.jobId);
      if (!job || job.status === "completed" || job.status === "cancelled") return false;
      return true;
    })
    .slice(0, 5);

  return (
    <div className="space-y-8 pb-24">
      <SEO 
        title="Homeowner Dashboard" 
        description="Manage your home improvement projects, view quotes, and hire tradespeople on AnyTrader."
      />

      {/* Stats Bar */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-white rounded-2xl border border-black shadow-sm p-4 sm:p-6 text-center content-center transition-all hover:shadow-md">
          <p className="text-3xl font-display font-black text-slate-900">{stats.total}</p>
          <p className="text-[9px] sm:text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Total Jobs</p>
        </div>
        <div className="bg-white rounded-2xl border border-black shadow-sm p-4 sm:p-6 text-center content-center transition-all hover:shadow-md">
          <p className="text-3xl font-display font-black text-slate-900">{stats.active}</p>
          <p className="text-[9px] sm:text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Active</p>
        </div>
        <div className="bg-white rounded-2xl border border-black shadow-sm p-4 sm:p-6 text-center content-center transition-all hover:shadow-md">
          <p className="text-3xl font-display font-black text-slate-900">{stats.done}</p>
          <p className="text-[9px] sm:text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Done</p>
        </div>
      </div>
      
      {/* Auto-scrolling Advertisement Banner with Contextual Job-Status Targeting */}
      <PartnerAdvertisement 
        role="homeowner" 
        activeCategories={activeJobs.map(j => j.category).filter(Boolean)} 
      />

      {/* TradeBot Banner */}
      <button 
        onClick={() => setIsTradeBotOpen(true)}
        className="w-full bg-primary/5 border border-primary/10 p-4 rounded-[24px] flex items-center gap-4 text-left group hover:bg-primary/10 transition-all shadow-sm"
      >
        <div className="w-10 h-10 bg-white rounded-xl flex items-center justify-center shadow-sm shadow-primary/10 border border-primary/10 shrink-0">
          <Bot className="w-5 h-5 text-primary" />
        </div>
        <div className="flex-1 min-w-0">
          <h3 className="font-display font-bold text-slate-900 text-base leading-tight">Ask AnyTrader AI</h3>
          <p className="text-xs text-slate-600 font-medium mt-0.5 truncate">Get instant UK pricing advice and project planning tips</p>
        </div>
        <div className="w-8 h-8 rounded-full bg-white flex items-center justify-center shadow-sm group-hover:translate-x-1 transition-transform shrink-0">
          <ChevronRight className="w-4 h-4 text-primary" />
        </div>
      </button>

      {/* Move-In Pack Dismissal Confirmation Modal */}
      {showMoveInDismissModal && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
          onClick={() => setShowMoveInDismissModal(false)}
        >
          <div 
            className="bg-white rounded-3xl border-2 border-black p-5 sm:p-6 w-full max-w-md shadow-2xl space-y-4 animate-in zoom-in-95 duration-200 relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setShowMoveInDismissModal(false)}
              className="absolute top-4 right-4 p-1.5 rounded-full hover:bg-slate-100 text-slate-500 hover:text-black border border-slate-200 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-amber-100 border border-amber-300 text-amber-900 flex items-center justify-center shrink-0">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-display font-black text-slate-900 text-lg leading-tight">
                  Move-In Pack Visibility
                </h3>
                <p className="text-xs font-semibold text-slate-500">
                  Select your display preference
                </p>
              </div>
            </div>

            <p className="text-xs sm:text-sm text-slate-700 font-medium leading-relaxed">
              How would you like to handle this Move-In Pack banner on your dashboard?
            </p>

            <div className="space-y-2.5 pt-1">
              {/* Option 1: Appears at the next startup */}
              <button
                type="button"
                onClick={() => {
                  try {
                    sessionStorage.setItem("anytrader_move_in_session_dismissed", "true");
                  } catch (e) {
                    console.error("Session storage error:", e);
                  }
                  setIsMoveInDismissed(true);
                  setShowMoveInDismissModal(false);
                  toast.info("Move-In Pack hidden for now. It will reappear at next app startup.");
                }}
                className="w-full p-3.5 rounded-2xl border-2 border-black bg-slate-50 hover:bg-blue-50/80 text-left transition-all group flex items-start gap-3 cursor-pointer shadow-xs active:scale-[0.99]"
              >
                <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-800 border border-blue-200 flex items-center justify-center shrink-0 mt-0.5 group-hover:scale-105 transition-transform">
                  <Clock className="w-4 h-4 stroke-[2.5]" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-black text-slate-900 text-sm flex items-center justify-between">
                    <span>Appears at the next startup</span>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700 bg-blue-100 px-2 py-0.5 rounded-full">
                      Temporary
                    </span>
                  </div>
                  <p className="text-xs font-semibold text-slate-600 mt-0.5 leading-snug">
                    Dismisses the banner for this session. It will reappear the next time you open the app.
                  </p>
                </div>
              </button>

              {/* Option 2: I am settled */}
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.setItem("anytrader_move_in_settled", "true");
                  } catch (e) {
                    console.error("Local storage error:", e);
                  }
                  setIsMoveInDismissed(true);
                  setShowMoveInDismissModal(false);
                  toast.success("Move-In Pack dismissed permanently. You are all settled!");
                }}
                className="w-full p-3.5 rounded-2xl border-2 border-black bg-slate-50 hover:bg-emerald-50/80 text-left transition-all group flex items-start gap-3 cursor-pointer shadow-xs active:scale-[0.99]"
              >
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center justify-center shrink-0 mt-0.5 group-hover:scale-105 transition-transform">
                  <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-black text-slate-900 text-sm flex items-center justify-between">
                    <span>I am settled</span>
                    <span className="text-[10px] font-black uppercase tracking-wider text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full">
                      Permanent
                    </span>
                  </div>
                  <p className="text-xs font-semibold text-slate-600 mt-0.5 leading-snug">
                    Permanently hides the Move-In Hub from your dashboard.
                  </p>
                </div>
              </button>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setShowMoveInDismissModal(false)}
                className="px-4 py-2 text-xs font-bold text-slate-600 hover:text-black rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Keep Visible / Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Actions */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Link
          to="/find-trades"
          className="h-11 sm:h-12 px-2.5 sm:px-4 bg-white hover:bg-slate-50 border border-black rounded-full flex items-center justify-center gap-1.5 sm:gap-2 font-extrabold text-black transition-all shadow-xs hover:shadow-sm active:scale-[0.98] group min-w-0"
        >
          <span className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-blue-50 text-blue-600 group-hover:bg-blue-600 group-hover:text-white flex items-center justify-center transition-colors shrink-0">
            <Search className="w-3.5 h-3.5 stroke-[2.5]" />
          </span>
          <span className="text-[11px] sm:text-xs font-extrabold text-black leading-tight truncate">
            Find Trades
          </span>
        </Link>
        <Link
          to="/analytics"
          className="h-11 sm:h-12 px-2.5 sm:px-4 bg-white hover:bg-slate-50 border border-black rounded-full flex items-center justify-center gap-1.5 sm:gap-2 font-extrabold text-black transition-all shadow-xs hover:shadow-sm active:scale-[0.98] group min-w-0"
        >
          <span className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-emerald-50 text-emerald-600 group-hover:bg-emerald-600 group-hover:text-white flex items-center justify-center transition-colors shrink-0">
            <BarChart3 className="w-3.5 h-3.5 stroke-[2.5]" />
          </span>
          <span className="text-[11px] sm:text-xs font-extrabold text-black leading-tight truncate">
            Analytics
          </span>
        </Link>
        <Link
          to="/post-emergency-job"
          className="h-11 sm:h-12 px-2.5 sm:px-4 bg-red-50 hover:bg-red-100 border border-black rounded-full flex items-center justify-center gap-1.5 sm:gap-2 font-extrabold text-red-700 transition-all shadow-xs hover:shadow-sm active:scale-[0.98] group min-w-0"
        >
          <span className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-red-600 text-white group-hover:bg-red-700 flex items-center justify-center transition-colors shrink-0">
            <EmergencyIcon className="w-3.5 h-3.5 stroke-[2.5]" />
          </span>
          <span className="text-[10px] sm:text-xs font-extrabold text-red-700 leading-[1.05] text-left truncate">
            <span className="block sm:inline">Emergency</span>
            <span className="block sm:inline sm:ml-1 text-[9px] sm:text-xs font-bold text-red-600">Fast Post</span>
          </span>
        </Link>
      </div>

      {/* Prominent Post New Job Section */}
      <Link 
        to="/post-job" 
        className="w-full bg-yellow-300 hover:bg-yellow-400 border border-black p-4 sm:p-5 rounded-2xl sm:rounded-3xl flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4 shadow-sm hover:shadow-md transition-all group cursor-pointer"
      >
        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
          <div className="w-10 h-10 sm:w-12 sm:h-12 bg-black text-white rounded-xl sm:rounded-2xl flex items-center justify-center shrink-0 shadow-sm border border-black/20 group-hover:bg-slate-900 transition-colors mt-0.5 sm:mt-0">
            <Plus className="w-5 h-5 sm:w-6 sm:h-6 stroke-[2.5]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-display font-black text-black text-base sm:text-lg leading-tight">
                Post a New Job
              </h3>
              <span className="text-[10px] sm:text-xs font-black uppercase tracking-wider bg-black text-yellow-300 px-2.5 py-0.5 rounded-full border border-black whitespace-nowrap">
                Free Quotes
              </span>
            </div>
            <p className="text-xs sm:text-sm text-black font-extrabold mt-1 leading-snug">
              Connect with top-rated local tradespeople in minutes
            </p>
          </div>
        </div>

        <div className="bg-black text-white text-xs sm:text-sm font-black px-4 py-2.5 sm:px-4 sm:py-2.5 rounded-xl sm:rounded-2xl flex items-center justify-center gap-1.5 shrink-0 shadow-sm group-hover:bg-slate-900 transition-all border border-black w-full sm:w-auto">
          <span>Post Job Now</span>
          <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
        </div>
      </Link>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Emergency Taxi Requests Section */}
        {emergencyRides.length > 0 && (
          <div className="space-y-6 lg:col-span-2 bg-red-50 p-8 rounded-[2.5rem] border border-red-100 shadow-sm">
            <h2 className="text-2xl font-bold text-red-900 flex items-center gap-3">
              <div className="w-10 h-10 bg-red-100 rounded-xl flex items-center justify-center">
                <EmergencyIcon className="w-5 h-5 text-red-600 animate-pulse" />
              </div>
              Active Emergency Ride Requests
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {emergencyRides.map(ride => (
                <div key={ride.id} className="bg-white p-6 rounded-3xl border border-red-100 shadow-sm space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="bg-red-500 text-white text-[10px] font-black px-3 py-1 rounded-full uppercase tracking-wider">Emergency Ride</span>
                    <span className="text-[10px] font-bold text-slate-400">£{ride.fare}</span>
                  </div>
                  <div>
                    <h4 className="font-bold text-slate-900 text-sm">Pickup</h4>
                    <p className="text-xs text-slate-600 truncate">{ride.pickupLocation?.address || "Location unavailable"}</p>
                  </div>
                  <div>
                    <h4 className="font-bold text-slate-900 text-sm">Drop off</h4>
                    <p className="text-xs text-slate-600 truncate">{ride.destinationLocation?.address || "Location unavailable"}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        {/* Active Jobs List */}
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-3">
              <div className="w-10 h-10 bg-blue-50 rounded-xl flex items-center justify-center">
                <Briefcase className="w-5 h-5 text-blue-600" />
              </div>
              Your Jobs
            </h2>
          </div>
          <div className="space-y-4">
            {loading ? (
              <div className="bg-slate-50 p-8 rounded-3xl border border-black animate-pulse flex items-center justify-center gap-3">
                <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                <span className="text-sm font-bold text-slate-700">Loading your active jobs...</span>
              </div>
            ) : activeJobs.length === 0 ? (
              <div className="bg-slate-50 p-12 rounded-3xl border border-dashed border-black text-center space-y-3">
                <div className="w-16 h-16 bg-white rounded-2xl flex items-center justify-center mx-auto shadow-sm border border-black">
                  <Briefcase className="w-8 h-8 text-slate-300" />
                </div>
                <div>
                  <p className="text-slate-900 font-bold">No active jobs</p>
                  <p className="text-slate-500 text-sm">Post your first job to get started.</p>
                </div>
                <Link to="/post-job" className="inline-block bg-blue-600 text-white px-6 py-2 rounded-xl font-bold hover:bg-blue-700 transition-colors">
                  Post your first job
                </Link>
              </div>
            ) : (
              activeJobs.map((job) => (
                <div
                  key={job.id}
                  className={cn(
                    "bg-white rounded-[2rem] sm:rounded-[2.5rem] border shadow-xs hover:shadow-md transition-all overflow-hidden relative group",
                    job.urgency === "emergency" ? "border-red-500 bg-red-50/30" : "border-black"
                  )}
                >
                  {/* Top Bar for Flash Deal / Direct Request */}
                  {job.claimedDeal ? (
                    <div className="bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 font-black text-xs uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-amber-600 shadow-2xs">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="bg-slate-950 text-amber-400 p-0.5 rounded shrink-0">
                          <Zap className="w-3 h-3 fill-current" />
                        </span>
                        <span className="truncate">Flash Deal Quote Request</span>
                      </div>
                      <span className="bg-slate-950 text-amber-300 text-[10px] font-black px-2.5 py-0.5 rounded-full uppercase shrink-0">
                        {job.targetTradespersonName || job.claimedDeal.traderName || "Individual Trader"}
                      </span>
                    </div>
                  ) : (job.targetTradespersonName || job.targetTradespersonId) ? (
                    <div className="bg-gradient-to-r from-indigo-900 to-blue-900 text-white font-black text-xs uppercase py-2 px-4 sm:px-5 flex items-center justify-between border-b border-indigo-950 shadow-2xs gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="shrink-0">🎯</span>
                        <span className="truncate">Direct 1-on-1 Quote Request</span>
                      </div>
                      <div className="bg-amber-400 text-slate-950 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full uppercase tracking-wider shadow-xs flex items-center gap-1 shrink-0 border border-amber-300">
                        <span className="text-slate-800 font-bold opacity-90 hidden xs:inline">Sent to:</span>
                        <span className="text-amber-950 font-black tracking-tight underline decoration-amber-600 decoration-1 underline-offset-2">{job.targetTradespersonName || "Individual Trader"}</span>
                      </div>
                    </div>
                  ) : null}

                  <div className="p-4 sm:p-6 space-y-3">
                    {/* Header Row: Category & Badges in in-flow flex layout */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      {/* Category & Subcategory */}
                      <div className="flex items-center gap-2 min-w-0 max-w-full">
                        <div className={cn(
                          "w-5 h-5 rounded-lg flex items-center justify-center shrink-0",
                          job.urgency === "emergency" ? "bg-red-100" : "bg-orange-50"
                        )}>
                          {(() => {
                            const category = TRADE_CATEGORIES.find(c => c.name === job.category);
                            if (category) {
                              const Icon = iconMap[category.icon];
                              return Icon ? <Icon className={cn(
                                "w-3 h-3",
                                job.urgency === "emergency" ? "text-red-500" : "text-orange-500"
                              )} /> : <span className="text-[10px]">{category.icon}</span>;
                            }
                            return <Briefcase className={cn(
                              "w-3 h-3",
                              job.urgency === "emergency" ? "text-red-500" : "text-orange-500"
                            )} />;
                          })()}
                        </div>
                        <p className={cn(
                          "text-[10px] sm:text-xs font-black uppercase tracking-widest truncate min-w-0",
                          job.urgency === "emergency" ? "text-red-500" : "text-orange-500"
                        )}>
                          {job.category} {job.subcategory ? `• ${job.subcategory}` : ''}
                        </p>
                      </div>

                      {/* Status Badges & Quotes Received Tab */}
                      <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                        <span className="bg-slate-900 text-white px-2 py-0.5 rounded-md text-[9px] sm:text-[10px] font-black shadow-2xs uppercase tracking-wider shrink-0">
                          #{job.jobNo || (job.id ? `AT-${job.id.substring(0, 6).toUpperCase()}` : "AT-JOB")}
                        </span>
                        {job.urgency === 'emergency' && (
                          <span className="bg-red-100 text-red-600 px-2.5 py-0.5 rounded-full text-[9px] font-black shadow-2xs uppercase tracking-wider flex items-center gap-1 shrink-0 border border-red-200">
                            <AlertCircle className="w-2.5 h-2.5" />
                            Emergency
                          </span>
                        )}
                        {job.status === 'completed' ? (
                          <span className="text-[10px] font-black tracking-widest uppercase text-emerald-600 border-2 border-emerald-600 px-2.5 py-0.5 rounded-md shadow-2xs bg-white/90">
                            COMPLETED{job.completedAt ? ` ON ${new Date(job.completedAt?.seconds ? job.completedAt.seconds * 1000 : job.completedAt).toLocaleDateString('en-GB')}` : ''}
                          </span>
                        ) : (
                          <>
                            {/* Seeking Quotes Badge */}
                            {(() => {
                              const qCount = quoteCounts[job.id] || job.quoteCount || 0;
                              const isFull = qCount >= 5;
                              const isOpen = isOpenJobStatus(job.status);
                              return (
                                <span className={cn(
                                  "px-2.5 py-0.5 rounded-full text-[9px] font-black shadow-2xs uppercase tracking-wider transition-all shrink-0",
                                  isOpen
                                    ? isFull
                                      ? "border-2 border-red-500 text-red-700 bg-red-50"
                                      : "border-2 border-emerald-500 text-emerald-800 bg-emerald-50 pulse-green-border"
                                    : job.status === "accepted"
                                    ? "bg-emerald-100 text-emerald-800 border border-emerald-200"
                                    : job.status === "in_progress"
                                    ? "bg-blue-100 text-blue-800 border border-blue-200"
                                    : "bg-amber-100 text-amber-800 border border-amber-200"
                                )}>
                                  {isOpen ? (isFull ? 'Max Quotes Reached' : 'Seeking Quotes') : String(job.status || "").replace(/_/g, " ")}
                                </span>
                              );
                            })()}

                            {/* Quotes Received Tab */}
                            <Link 
                              to={`/job/${job.id}#quote-form-section`}
                              onClick={(e) => e.stopPropagation()}
                              className="hover:opacity-90 transition-opacity shrink-0"
                            >
                              <span className={cn(
                                "px-2.5 py-0.5 rounded-full text-[9px] font-black flex items-center gap-1 border transition-all",
                                (quoteCounts[job.id] || job.quoteCount || 0) >= 5
                                  ? "bg-amber-100 text-amber-900 border-amber-300"
                                  : (quoteCounts[job.id] || job.quoteCount || 0) > 0
                                  ? "bg-blue-100 text-blue-800 border-blue-300"
                                  : "bg-slate-100 text-slate-700 border-slate-300"
                              )}>
                                <span>{(quoteCounts[job.id] || job.quoteCount || 0)} Quotes</span>
                                {(quoteCounts[job.id] || job.quoteCount || 0) > 0 && <ChevronRight className="w-2.5 h-2.5" />}
                              </span>
                            </Link>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Title & Description */}
                    <div className="space-y-1 cursor-pointer" onClick={() => navigate(`/job/${job.id}`)}>
                      <h3 className="text-base sm:text-xl font-black text-slate-950 leading-tight group-hover:text-blue-600 transition-colors">
                        {job.title}
                      </h3>
                      <p className="text-slate-900 font-semibold line-clamp-2 text-xs sm:text-sm leading-relaxed">
                        {job.description}
                      </p>
                    </div>

                    {/* Flash Deal Callout box in Dashboard */}
                    {job.claimedDeal ? (
                      <div className="bg-amber-50 border border-amber-300 rounded-xl p-2.5 flex items-center justify-between gap-2 shadow-2xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-6 h-6 rounded-lg bg-amber-500 text-white flex items-center justify-center text-xs shrink-0">
                            <Zap className="w-3.5 h-3.5 fill-current" />
                          </div>
                          <div className="min-w-0">
                            <span className="text-[10px] font-black text-amber-900 uppercase tracking-wider block truncate">
                              Flash Deal • {job.claimedDeal.discountPercentage}% OFF
                            </span>
                            <span className="text-xs font-bold text-slate-800 truncate block">
                              To: <span className="text-amber-950 font-black">{job.targetTradespersonName || job.claimedDeal.traderName || "Individual Specialist"}</span>
                            </span>
                          </div>
                        </div>
                        {(job.claimedDeal.targetRate || job.claimedDeal.discountedPrice) && (
                          <div className="text-right shrink-0">
                            <span className="text-[9px] font-bold text-amber-800 uppercase block">Locked Price</span>
                            <span className="text-sm font-black text-slate-900">£{job.claimedDeal.targetRate || job.claimedDeal.discountedPrice}</span>
                          </div>
                        )}
                      </div>
                    ) : (job.targetTradespersonName || job.targetTradespersonId) ? (
                      <div className="bg-blue-50 border border-blue-200 rounded-xl p-2.5 flex items-center gap-2 shadow-2xs">
                        <div className="w-6 h-6 rounded-lg bg-blue-600 text-white flex items-center justify-center text-[10px] shrink-0">
                          🎯
                        </div>
                        <div className="min-w-0">
                          <span className="text-[10px] font-black text-blue-900 uppercase tracking-wider block truncate">
                            Direct 1-on-1 Request
                          </span>
                          <span className="text-xs font-bold text-slate-800 truncate flex items-center gap-1.5 flex-wrap mt-0.5">
                            <span>Exclusive to:</span>
                            <span className="text-blue-700 bg-blue-100/90 px-2 py-0.5 rounded-md border border-blue-200/90 font-black text-xs shadow-2xs inline-flex items-center gap-1">
                              👤 {job.targetTradespersonName || "Individual Trader"}
                            </span>
                          </span>
                        </div>
                      </div>
                    ) : null}

                    {/* Location & Time */}
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <div className="flex items-center gap-1 text-slate-900 font-bold">
                        <MapPin className="w-3.5 h-3.5 shrink-0 text-slate-800" />
                        <span className="text-[10px] sm:text-[11px] font-black text-slate-900 uppercase tracking-wide">
                          {(() => {
                            const outcode = getOutwardPostcode(job.postcode || job.area);
                            const city = job.city && job.city !== "Area Hidden" && job.city.toLowerCase() !== "home" && job.city.toLowerCase() !== "property" && job.city.toUpperCase() !== outcode ? job.city : "";
                            if (outcode !== "Area Hidden") {
                              return city ? `${outcode} • ${city}` : outcode;
                            }
                            return city || "Area on Request";
                          })()}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 text-slate-900 font-bold">
                        <Clock className="w-3.5 h-3.5 shrink-0 text-slate-800" />
                        <span className="text-[10px] sm:text-[11px] font-black text-slate-900 uppercase tracking-wide">
                          {formatRelativeTime(job.createdAt)}
                        </span>
                      </div>
                    </div>

                    <div className="h-px bg-slate-100 my-2" />

                    {/* Footer: Urgency & Quotes & Media */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {job.urgency === "emergency" ? (
                          <div className="text-[9px]">
                            <EmergencyTimer postedDate={job.createdAt?.seconds ? new Date(job.createdAt.seconds * 1000) : job.createdAt} />
                          </div>
                        ) : (
                          <span className="bg-blue-50 text-blue-600 text-[9px] font-black px-2.5 py-1 rounded-lg uppercase tracking-wider">
                            {formatJobUrgencyLabel(job.urgency, job.urgencyLabel, job.preferredDate || job.jobDate)}
                          </span>
                        )}
                        {job.estimatedCompletionTime && (
                          <span className="bg-green-50 text-green-600 text-[9px] font-black px-2.5 py-1 rounded-lg uppercase tracking-wider flex items-center gap-1">
                            <Clock className="w-2.5 h-2.5" />
                            {job.estimatedCompletionTime} {job.estimatedCompletionTimeUnit}
                          </span>
                        )}
                        {job.paymentPreference && (
                          <span className="bg-purple-50 text-purple-600 text-[9px] font-black px-2.5 py-1 rounded-lg uppercase tracking-wider capitalize">
                            {job.paymentPreference.replace('_', ' ')}
                          </span>
                        )}
                        {job.quoteScope && (
                          <span className="bg-indigo-50 text-indigo-600 text-[9px] font-black px-2.5 py-1 rounded-lg uppercase tracking-wider capitalize">
                            {job.quoteScope.replace('_', ' ')}
                          </span>
                        )}
                        {((job.photos?.length || 0) > 0 || (job.videos?.length || 0) > 0) && (
                          <button
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setSelectedJobMedia(job);
                            }}
                            className="bg-orange-50 text-orange-600 text-[9px] font-black px-2.5 py-1 rounded-lg uppercase tracking-wider flex items-center gap-1 hover:bg-orange-100 transition-colors"
                          >
                            {(job.photos?.length || 0) > 0 ? <ImageIcon className="w-2.5 h-2.5" /> : <VideoIcon className="w-2.5 h-2.5" />}
                            { (job.photos?.length || 0) + (job.videos?.length || 0) } Media
                          </button>
                        )}
                      </div>
                      
                      {job.status === "accepted" && job.acceptedTradespersonId && (
                        <div className="flex items-center gap-3 shrink-0 ml-auto">
                          <Link
                            to={`/chat/${job.id}_${job.acceptedTradespersonId}`}
                            state={{ jobTitle: job.title }}
                            onClick={(e) => e.stopPropagation()}
                            className="p-2 bg-blue-50 text-blue-600 rounded-xl hover:bg-blue-100 transition-colors"
                            title="Chat with Tradesperson"
                          >
                            <MessageSquare className="w-5 h-5" />
                          </Link>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Homeowner-only Self-Service Upgrade to Tradesperson (Property Businesses intentionally excluded) */}
          {canUpgradeToTradesperson && (
            <div className="bg-white rounded-2xl border border-black p-4 sm:p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-400 text-black border border-black flex items-center justify-center shrink-0">
                  <Briefcase className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-black leading-tight">
                    Offer Your Services on AnyTrader
                  </h3>
                  <p className="text-xs font-medium text-black mt-1 leading-relaxed">
                    Start a side hustle or trade business using your existing account. Keep all your homeowner jobs and switch between Homeowner &amp; Tradesperson views anytime.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowBecomeTraderModal(true)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white border border-black text-xs font-black shrink-0 cursor-pointer transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                <span>Become a Tradesperson</span>
              </button>
            </div>
          )}

          {/* New Home Move-In Pack & Day-One Concierge Banner */}
          {!isMoveInDismissed && (
            <div className="relative w-full group">
              <Link
                to="/move-in"
                className="w-full bg-gradient-to-r from-amber-500/10 via-orange-500/10 to-amber-500/15 border border-black p-4 sm:p-5 pr-12 sm:pr-14 rounded-2xl sm:rounded-3xl flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4 shadow-sm hover:shadow-md transition-all block"
              >
                <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                  <div className="w-10 h-10 sm:w-12 sm:h-12 bg-amber-500 text-slate-950 rounded-xl sm:rounded-2xl flex items-center justify-center shrink-0 shadow-sm border border-black group-hover:scale-105 transition-transform mt-0.5 sm:mt-0">
                    <KeyRound className="w-5 h-5 sm:w-6 sm:h-6" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-display font-black text-slate-900 text-base sm:text-lg leading-tight">
                        📦 New Home Move-In Pack & Trade Hub
                      </h3>
                      <span className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider bg-amber-200 text-amber-950 px-2 py-0.5 rounded-full border border-black/20 whitespace-nowrap">
                        Estate Agent Ready
                      </span>
                    </div>
                    <p className="text-xs sm:text-sm text-slate-700 font-bold mt-1 leading-snug">
                      Day-One Checklist: Insurance Locks, Gas Safe Boiler Service, Deep Clean & 1-Click Quotes
                    </p>
                  </div>
                </div>

                <div className="bg-slate-900 text-white text-xs sm:text-sm font-black px-4 py-2.5 rounded-xl sm:rounded-2xl flex items-center justify-center gap-1.5 shrink-0 shadow-sm group-hover:bg-slate-800 transition-all border border-black w-full sm:w-auto">
                  <span>Open Move-In Hub</span>
                  <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </Link>

              {/* Close/Dismiss Button in Top-Right Corner */}
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setShowMoveInDismissModal(true);
                }}
                title="Dismiss Move-In Pack"
                aria-label="Dismiss Move-In Pack"
                className="absolute top-3 right-3 sm:top-4 sm:right-4 w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-white/90 hover:bg-white text-slate-700 hover:text-black border border-black flex items-center justify-center shadow-xs transition-all hover:scale-105 cursor-pointer z-10"
              >
                <X className="w-3.5 h-3.5 sm:w-4 sm:h-4 stroke-[2.5]" />
              </button>
            </div>
          )}

          {/* AI Home Health & Seasonal Preventive Maintenance Forecast */}
          <HomeHealthWidget 
            completedJobs={allJobs.filter(j => j.status === 'completed')} 
            userPostcode={profile?.postcode} 
          />
        </div>

        {/* Recent Quotes Section */}
        {displayQuotes.length > 0 && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-3">
                <div className="w-10 h-10 bg-green-50 rounded-xl flex items-center justify-center">
                  <Star className="w-5 h-5 text-green-500" />
                </div>
                Recent Quotes
              </h2>
            </div>
            <div className="space-y-4">
              {displayQuotes.map((quote) => (
                <Link
                  key={quote.id}
                  to={`/job/${quote.jobId}`}
                  className="bg-white p-5 rounded-3xl border border-black shadow-sm hover:shadow-md transition-all flex items-center justify-between group"
                >
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 bg-slate-50 rounded-2xl flex items-center justify-center text-slate-400 group-hover:bg-blue-50 group-hover:text-blue-600 transition-colors">
                      <Briefcase className="w-6 h-6" />
                    </div>
                    <div>
                      <h4 className="font-bold text-slate-900 group-hover:text-blue-600 transition-colors">
                        {quote.jobTitle || "New Quote"}
                      </h4>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">
                          £{quote.amount} • {formatRelativeTime(quote.createdAt)}
                        </span>
                        <span className="text-[10px] font-black text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full uppercase tracking-tighter">
                          {quote.status}
                        </span>
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-slate-300 group-hover:text-blue-600 transition-colors" />
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <div className="space-y-8">
          {/* Homeowner Perks Section */}
          <HomeownerPerks limit={2} />

          {/* Quick Actions / Tips */}
          <div className="space-y-6">
            <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-3">
              <div className="w-10 h-10 bg-amber-50 rounded-xl flex items-center justify-center">
                <AlertCircle className="w-5 h-5 text-amber-500" />
              </div>
              Next Steps
            </h2>
            <div className="space-y-4">
              <div className="bg-blue-50 p-8 rounded-3xl border border-blue-100 space-y-4 shadow-sm">
                <h4 className="font-bold text-blue-900 text-lg">How it works</h4>
                <ul className="space-y-4">
                  <li className="flex items-center gap-4">
                    <div className="w-8 h-8 bg-blue-200 rounded-xl flex items-center justify-center text-xs font-bold text-blue-700">1</div>
                    <span className="text-blue-800 font-medium">Post your job details</span>
                  </li>
                  <li className="flex items-center gap-4">
                    <div className="w-8 h-8 bg-blue-200 rounded-xl flex items-center justify-center text-xs font-bold text-blue-700">2</div>
                    <span className="text-blue-800 font-medium">Receive and compare quotes</span>
                  </li>
                  <li className="flex items-center gap-4">
                    <div className="w-8 h-8 bg-blue-200 rounded-xl flex items-center justify-center text-xs font-bold text-blue-700">3</div>
                    <span className="text-blue-800 font-medium">Chat and hire the best pro</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>

        {/* Home Health & Maintenance Predictions */}
        {maintenancePredictions.length > 0 && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-3">
                <div className="w-10 h-10 bg-indigo-50 rounded-xl flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5 text-indigo-600" />
                </div>
                Home Health AI
              </h2>
              <div className="bg-indigo-100 px-3 py-1 rounded-full text-[10px] font-black text-indigo-700 uppercase tracking-wider">
                Predictive Maintenance
              </div>
            </div>
            
            <div className="grid grid-cols-1 gap-4">
              {maintenancePredictions.map((prediction, idx) => (
                <div key={idx} className="bg-white p-6 rounded-[32px] border border-black shadow-sm space-y-4 relative overflow-hidden group">
                  <div className="flex items-start justify-between">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className={cn(
                          "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-tighter",
                          prediction.Urgency === "High" ? "bg-red-100 text-red-600" :
                          prediction.Urgency === "Medium" ? "bg-amber-100 text-amber-600" :
                          "bg-blue-100 text-blue-600"
                        )}>
                          {prediction.Urgency} Priority
                        </span>
                        <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">
                          {prediction.Category}
                        </span>
                      </div>
                      <h4 className="text-lg font-black text-slate-900">{prediction.Title}</h4>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-slate-50 flex items-center justify-center text-slate-400 group-hover:text-indigo-600 transition-colors">
                      <CalendarIcon className="w-5 h-5" />
                    </div>
                  </div>
                  
                  <p className="text-xs text-slate-500 leading-relaxed italic">"{prediction.Reason}"</p>
                  
                  <div className="flex items-center justify-between pt-2">
                    <div className="flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-slate-300" />
                      <span className="text-[10px] font-bold text-slate-400 uppercase">
                        Due: {new Date(prediction.EstimatedDueDate).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
                      </span>
                    </div>
                    <button 
                      onClick={() => navigate('/post-job', { state: { initialTitle: prediction.Title, initialCategory: prediction.Category } })}
                      className="bg-indigo-600 text-white px-4 py-2 rounded-xl text-[10px] font-bold hover:bg-indigo-700 transition-all flex items-center gap-1.5"
                    >
                      Get Quotes
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  </div>
                  
                  {/* Decorative background element */}
                  <div className="absolute -right-4 -bottom-4 w-20 h-20 bg-indigo-50 rounded-full blur-2xl opacity-100 md:opacity-50 md:group-hover:opacity-100 transition-opacity" />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <MediaGalleryModal
        isOpen={!!selectedJobMedia}
        onClose={() => setSelectedJobMedia(null)}
        photos={selectedJobMedia?.photos}
        videos={selectedJobMedia?.videos}
        title={selectedJobMedia?.title || "Job Media"}
      />

      {canUpgradeToTradesperson && (
        <BecomeTradespersonModal
          isOpen={showBecomeTraderModal}
          onClose={() => setShowBecomeTraderModal(false)}
          user={user}
          profile={profile}
          onUpgraded={() => {
            setShowBecomeTraderModal(false);
            try {
              localStorage.setItem("anytrader_active_role", "trader");
            } catch {
              // Ignore storage quota errors
            }
            setActiveRole("trader");
            navigate("/");
          }}
        />
      )}
    </div>
  );
}
