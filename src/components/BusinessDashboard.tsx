import React, { useEffect, useState } from "react";
import { useAuth } from "./AuthProvider";
import { 
  collection, collectionGroup, doc, getDoc, getDocs, onSnapshot, query, where, orderBy, limit,
  addDoc, serverTimestamp, db, handleFirestoreError, OperationType
} from "@/src/firebase";
import { motion } from "motion/react";
import { 
  Briefcase, Clock, ChevronRight, Plus, Loader2, 
  Search, BarChart3, Zap, Bot,
  MapPin, ShieldCheck, Building2, LayoutGrid,
  TrendingUp, Users2, FileText, Activity,
  CreditCard, ArrowUpCircle, Users, Calculator, X, Send
} from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { cn } from "@/src/lib/utils";
import { SEO } from "./SEO";
import { PropertyManager } from "./PropertyManager";
import { FieldServicesManager } from "./FieldServicesManager";
import { ConsultancyManager } from "./ConsultancyManager";
import { useBusinessTab } from "@/src/store/businessTabStore";
import { canAccessGothamHousingPortal, getAllowedBusinessLayers, getDefaultBusinessTab, isTradeProviderAccount } from "@/src/lib/accountRoles";
import { evaluateBookkeepingAccess } from "@/src/lib/bookkeepingCore";
import { toast } from "sonner";
import ProfileCoachNudgeBanner from "./shared/ProfileCoachNudgeBanner";
import TraderRetentionOfferBanner from "./shared/TraderRetentionOfferBanner";

export default function BusinessDashboard() {
  const { user, profile, setIsTradeBotOpen } = useAuth();
  const [activeJobs, setActiveJobs] = useState<any[]>([]);
  const [allJobs, setAllJobs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [recentQuotes, setRecentQuotes] = useState<any[]>([]);
  const [showContactManagerModal, setShowContactManagerModal] = useState(false);
  const [managerSubject, setManagerSubject] = useState("Portfolio Account Support");
  const [managerMessage, setManagerMessage] = useState("");
  const [submittingManagerTicket, setSubmittingManagerTicket] = useState(false);

  const { activeTab, setActiveTab } = useBusinessTab();
  const location = useLocation();
  const allowedLayers = getAllowedBusinessLayers(profile);
  const defaultLayer = getDefaultBusinessTab(profile);
  const effectiveTab = allowedLayers.includes(activeTab) ? activeTab : defaultLayer;

  useEffect(() => {
    if (location.pathname.startsWith("/consultancy") && allowedLayers.includes("consultancy")) {
      setActiveTab("consultancy");
    } else if (!allowedLayers.includes(activeTab)) {
      setActiveTab(defaultLayer);
    }
  }, [location.pathname, activeTab, defaultLayer, allowedLayers.join(","), setActiveTab]);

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

    // Fetch recent quotes across business jobs: only query by tradespersonId for actual trade providers
    const isTraderUser = isTradeProviderAccount(profile);
    const quotesQuery = query(
      collectionGroup(db, "quotes"),
      where(isTraderUser ? "tradespersonId" : "homeownerId", "==", user.uid),
      orderBy("createdAt", "desc"),
      limit(5)
    );

    const unsubscribeQuotes = onSnapshot(quotesQuery, (snapshot) => {
      const quotesData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setRecentQuotes(quotesData);
    }, (error) => {
      console.error("Error fetching recent quotes:", error);
    });

    // Fetch all jobs for business stats (bounded for predictable client read cost)
    const allJobsQuery = query(
      collection(db, "jobs"),
      where("homeownerId", "==", user.uid),
      orderBy("postedDate", "desc"),
      limit(100)
    );

    const unsubscribeAllJobs = onSnapshot(allJobsQuery, (snapshot) => {
      const jobsData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as any));
      setAllJobs(jobsData);
      setActiveJobs(jobsData.filter(j => ["posted", "quoting", "accepted", "in_progress"].includes(j.status)));
      setLoading(false);
    }, (error) => {
      console.error("Error fetching business jobs:", error);
      handleFirestoreError(error, OperationType.LIST, "jobs");
      setLoading(false);
    });

    return () => {
      unsubscribeAllJobs();
      unsubscribeQuotes();
    };
  }, [user]);

  const handleSubmitManagerContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !managerMessage.trim() || submittingManagerTicket) return;
    setSubmittingManagerTicket(true);
    try {
      await addDoc(collection(db, "support_tickets"), {
        userId: user.uid,
        userEmail: user.email || profile?.email || "",
        userName: profile?.businessName || profile?.name || user.displayName || "Business Client",
        role: profile?.role || "business",
        subject: managerSubject.trim() || "Portfolio Account Support",
        message: managerMessage.trim(),
        priority: "high",
        source: "business_priority_manager",
        status: "open",
        createdAt: serverTimestamp(),
      });
      toast.success("Priority request sent to your Dedicated Account Manager.");
      setManagerMessage("");
      setShowContactManagerModal(false);
    } catch (err: any) {
      console.error("Failed to submit priority manager ticket:", err);
      toast.error(err?.message || "Failed to send message. Please try again.");
    } finally {
      setSubmittingManagerTicket(false);
    }
  };

  const stats = {
    total: allJobs.length,
    active: activeJobs.length,
    completed: allJobs.filter(j => j.status === "completed").length,
    spend: allJobs.reduce((acc, j) => {
      const status = String(j.status || "").toLowerCase();
      if (status === "cancelled" || status === "draft") return acc;
      const amount = Number(
        j.finalPrice ??
          j.agreedAmount ??
          j.acceptedQuote?.amount ??
          (status === "completed" || j.paymentStatus === "paid" ? j.amount : 0) ??
          0
      );
      return acc + (Number.isFinite(amount) && amount > 0 ? amount : 0);
    }, 0)
  };

  const subStatus = String(profile?.subscriptionStatus || "").toLowerCase();
  const gothamStatus = String((profile as any)?.gothamSubscription?.status || "").toLowerCase();
  const landlordProStatus = String((profile as any)?.landlordProStatus || "").toLowerCase();
  const paidTierKey = String((profile as any)?.businessTier || profile?.tier || "").toLowerCase();
  const isSubscribed = Boolean(
    (profile?.subscriptionId && (subStatus === "active" || subStatus === "trialing")) ||
      gothamStatus === "active" ||
      gothamStatus === "trialing" ||
      landlordProStatus === "active" ||
      landlordProStatus === "trialing" ||
      ["pro", "silver", "gold", "growth", "enterprise", "agency", "landlord_pro"].includes(paidTierKey)
  );
  const jobLimit = isSubscribed ? (profile?.jobLimit || 50) : 10; // Default limits if not in profile
  const usagePercent = Math.min(100, (stats.total / jobLimit) * 100);
  const propertyBookkeepingAccess = evaluateBookkeepingAccess(profile);
  const canOpenGothamPortal = canAccessGothamHousingPortal(profile);
  const showPropertyBookkeepingCard =
    propertyBookkeepingAccess.phaseLive &&
    (propertyBookkeepingAccess.roleGroup === "agency_property" ||
      propertyBookkeepingAccess.roleGroup === "landlord");

  return (
    <div className="pb-24">
      <SEO 
        title="Business Dashboard" 
        description="Manage your property portfolio and professional trade services on AnyTrader."
      />
      
      {/* Conditional Content Output Block */}
      {effectiveTab === "properties" && (
        <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
          
          {/* Plan Status Banner (Only visible if not subscribed) */}
          {!isSubscribed && (
            <div className="bg-gradient-to-r from-orange-400 to-amber-500 p-3 rounded-xl text-white flex flex-col shadow-sm">
              <div className="flex items-start gap-3 mb-3">
                <Zap className="w-6 h-6 text-white shrink-0 mt-0.5 fill-white" />
                <p className="text-[13px] leading-snug">
                  <span className="font-bold">Business Trial Active</span> - You have {Math.max(0, 10 - stats.total)} free posts remaining. Upgrade to a professional plan for unlimited access.
                </p>
              </div>
              <Link 
                to="/billing" 
                className="bg-white text-orange-600 w-full py-2 rounded-lg font-bold text-[14px] hover:bg-orange-50 transition-colors shadow-sm text-center"
              >
                Upgrade Now
              </Link>
            </div>
          )}

          {/* Stats Grid */}
          <div className="grid grid-cols-4 gap-2">
            {[
              { label: "Active Projects", value: stats.active, icon: Activity, color: "text-blue-500" },
              { label: "Total Sites", value: stats.total, icon: MapPin, color: "text-purple-500" },
              { label: "Completed", value: stats.completed, icon: ShieldCheck, color: "text-green-500" },
              { label: "Total Spend", value: `£${stats.spend.toLocaleString()}`, icon: TrendingUp, color: "text-orange-500" }
            ].map((stat, i) => (
              <div key={i} className="bg-white rounded-xl border border-black p-2 text-center flex flex-col justify-center items-center shadow-sm">
                 <stat.icon className={cn("w-5 h-5 mb-1", stat.color)} />
                 <div className="text-lg font-bold text-slate-900 leading-none mb-1">{stat.value}</div>
                 <div className="text-[9px] uppercase font-bold text-slate-500 leading-[1.1] whitespace-pre-line">
                   {stat.label.split(' ').join('\n')}
                 </div>
              </div>
            ))}
          </div>

          {/* Action Grid */}
          <div className="grid grid-cols-2 gap-2">
            <Link to="/post-job" className="bg-blue-600 rounded-xl border border-black p-3 flex flex-col items-center justify-center text-center shadow-sm text-white row-span-2 hover:bg-blue-700 transition">
              <div className="w-10 h-10 bg-white/20 rounded-full flex items-center justify-center mb-2">
                <Plus className="w-6 h-6" />
              </div>
              <h3 className="font-bold text-[15px] mb-1 leading-tight">Post New Project</h3>
              <p className="text-blue-100 text-[11px] leading-tight">Add a job to your portfolio.</p>
            </Link>

            <Link
              to={canOpenGothamPortal ? "/gotham-portal" : "/billing"}
              className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white rounded-xl border border-white/20 p-3 flex items-center gap-2 shadow-sm hover:from-slate-800 hover:to-indigo-900 transition col-span-1"
            >
              <div className="w-8 h-8 rounded-lg bg-amber-400 text-slate-950 flex items-center justify-center shrink-0 font-bold">
                <Building2 className="w-4 h-4 text-slate-950" />
              </div>
              <div>
                <h4 className="font-extrabold text-[12px] text-white leading-tight mb-0.5">
                  {canOpenGothamPortal ? "Gotham Housing B2B" : "Unlock Gotham B2B"}
                </h4>
                <p className="text-[10px] text-indigo-200 leading-tight">
                  {canOpenGothamPortal ? "Social housing & per-door SaaS." : "Upgrade for social housing SaaS."}
                </p>
              </div>
            </Link>
            
            <Link to="/analytics" className="bg-white rounded-xl border border-black p-3 flex items-center gap-2 shadow-sm hover:bg-slate-50 transition">
              <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center shrink-0">
                <BarChart3 className="w-4 h-4 text-slate-600" />
              </div>
              <div>
                <h4 className="font-bold text-[12px] text-slate-900 leading-tight mb-0.5">Business Analytics</h4>
                <p className="text-[10px] text-slate-500 leading-tight">Track spend and performance.</p>
              </div>
            </Link>
          </div>

          {showPropertyBookkeepingCard && (
            <div className="bg-white rounded-xl border border-black p-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-slate-900 text-white border border-black flex items-center justify-center shrink-0">
                  <Calculator className="w-4 h-4" />
                </div>
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-black text-[13px] text-black leading-tight">
                      {propertyBookkeepingAccess.roleGroup === "agency_property"
                        ? "Agency & Property Management Bookkeeping"
                        : "Landlord Bookkeeping & SA105 Tax Pack"}
                    </h4>
                    <span className="text-[10px] font-black text-black bg-slate-100 border border-black px-1.5 py-0.5 rounded-md">
                      {propertyBookkeepingAccess.isTopTierUnlimited
                        ? "Included Free Forever"
                        : propertyBookkeepingAccess.hasPaidAddonSubscription
                        ? "Add-On Active"
                        : propertyBookkeepingAccess.isTrial
                        ? `${propertyBookkeepingAccess.trialDaysRemaining}d Trial`
                        : propertyBookkeepingAccess.canStartTrial
                        ? "1-Month Free Trial"
                        : `£${propertyBookkeepingAccess.monthlyAddonPriceGbp.toFixed(2)}/mo`}
                    </span>
                  </div>
                  <p className="text-[11px] font-medium text-black leading-snug">
                    {propertyBookkeepingAccess.roleGroup === "agency_property"
                      ? "Separate Agency Operating P&L from Landlord / Client Recharges (Section C), auto-sync Gotham SaaS charges, and export VAT-ready Accountant Packs."
                      : "Track rental income per property, separate Section 24 mortgage interest, and export HMRC SA105 Accountant Packs."}
                  </p>
                </div>
              </div>
              <Link
                to="/bookkeeping"
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center justify-center gap-1.5 shrink-0 transition"
              >
                <Calculator className="w-4 h-4" /> Open Bookkeeping
              </Link>
            </div>
          )}

          {/* Active Portfolio Section (Removed) */}
          <div className="space-y-4">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            Active Projects
          </h2>
          <Link to="/my-jobs" className="text-[12px] font-bold text-blue-600 hover:underline">View All Projects</Link>
        </div>

        {activeJobs.length === 0 ? (
          <div className="bg-white border border-black shadow-sm rounded-xl p-8 text-center space-y-3">
            <div className="w-12 h-12 bg-slate-50 rounded-xl flex items-center justify-center mx-auto">
              <Briefcase className="w-6 h-6 text-slate-400" />
            </div>
            <div className="space-y-1">
              <h3 className="text-[16px] font-bold text-slate-900">No active projects</h3>
              <p className="text-slate-500 text-[12px] max-w-xs mx-auto">Your portfolio is currently quiet. Post a new job to find professional tradespeople.</p>
            </div>
            <Link to="/post-job" className="inline-flex items-center gap-2 bg-blue-600 text-white px-4 py-2 rounded-lg text-[13px] font-bold hover:bg-blue-700 transition-all shadow-sm">
              <Plus className="w-4 h-4" /> Post First Business Job
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {activeJobs.slice(0, 5).map((job) => (
              <Link 
                key={job.id} 
                to={`/job/${job.id}`}
                className="bg-white p-4 rounded-xl border border-black shadow-sm hover:border-blue-600 transition-all group relative overflow-hidden flex flex-col justify-between"
              >
                <div className="flex items-start justify-between mb-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 bg-blue-50 text-blue-600 rounded-md text-[9px] font-black uppercase tracking-tighter">
                        {job.category}
                      </span>
                      <span className="text-[10px] font-bold text-slate-500">• {job.city || "Pending"}</span>
                    </div>
                    <h3 className="font-bold text-[14px] text-slate-900 leading-tight group-hover:text-blue-600 transition-colors">{job.title}</h3>
                  </div>
                  <div className={cn(
                    "px-2 py-1 rounded-md text-[9px] font-black uppercase tracking-wider shrink-0",
                    job.status === "posted" ? "bg-green-100 text-green-700" :
                    job.status === "quoting" ? "bg-blue-100 text-blue-700" :
                    "bg-orange-100 text-orange-700"
                  )}>
                    {job.status.replace("_", " ")}
                  </div>
                </div>
                
                <div className="flex items-center justify-between pt-3 border-t border-black mt-auto">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 bg-slate-50 rounded-md flex items-center justify-center">
                      <FileText className="w-3.5 h-3.5 text-slate-400" />
                    </div>
                    <div>
                      <p className="text-[9px] font-bold text-slate-400 uppercase">Quotes</p>
                      <p className="text-[11px] font-black text-slate-900 leading-none mt-0.5">{job.quoteCount || 0}</p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-blue-600 group-hover:translate-x-1 transition-all" />
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      {/* Business Support Banner */}
      <div className="bg-slate-900 rounded-xl p-3 border border-white/20 shadow-sm text-white flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
            <Users2 className="w-4 h-4 text-blue-400" />
          </div>
          <div>
            <h2 className="font-bold text-[12px] leading-tight">Priority Support</h2>
            <p className="text-[10px] text-slate-400 leading-tight block">Dedicated Acc. Manager</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowContactManagerModal(true)}
          className="bg-white text-slate-900 px-3 py-1.5 rounded-lg font-bold hover:bg-slate-100 transition-all active:scale-95 text-[11px] whitespace-nowrap shadow-sm"
        >
          Contact Manager
        </button>
      </div>
     </div>
    )}

      {/* Priority Account Manager Contact Modal */}
      {showContactManagerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-2xl border border-black shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-slate-900 text-white p-4 flex items-center justify-between border-b border-black">
              <div className="flex items-center gap-2">
                <Users2 className="w-5 h-5 text-blue-400" />
                <div>
                  <h3 className="text-sm font-black text-white">Priority Account Manager</h3>
                  <p className="text-[11px] text-slate-300">Direct B2B support desk</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowContactManagerModal(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitManagerContact} className="p-5 space-y-4">
              <div>
                <label className="block text-[11px] font-black uppercase text-black mb-1">Topic</label>
                <input
                  type="text"
                  required
                  value={managerSubject}
                  onChange={(e) => setManagerSubject(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-medium text-black outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-black uppercase text-black mb-1">How can we help?</label>
                <textarea
                  required
                  rows={4}
                  value={managerMessage}
                  onChange={(e) => setManagerMessage(e.target.value)}
                  placeholder="Describe your portfolio, SLA, or billing enquiry..."
                  className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-medium text-black outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowContactManagerModal(false)}
                  className="px-4 py-2 rounded-xl border border-black bg-slate-100 text-black text-xs font-bold hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingManagerTicket || !managerMessage.trim()}
                  className="px-4 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black hover:bg-black flex items-center gap-1.5 disabled:opacity-50"
                >
                  {submittingManagerTicket ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  {submittingManagerTicket ? "Sending..." : "Send Priority Request"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Field Services Content */}
      {effectiveTab === "field_services" && (
        <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <ProfileCoachNudgeBanner profile={profile} />
          <TraderRetentionOfferBanner profile={profile} />
          <FieldServicesManager />
        </div>
      )}

      {/* Consultancy Content */}
      {effectiveTab === "consultancy" && (
        <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <ProfileCoachNudgeBanner profile={profile} />
          <TraderRetentionOfferBanner profile={profile} />
          <ConsultancyManager />
        </div>
      )}
    </div>
  );
}
