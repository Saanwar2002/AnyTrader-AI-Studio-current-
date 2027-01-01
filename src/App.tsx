/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, Suspense } from "react";
import { BrowserRouter, Routes, Route, useNavigate, useLocation, Navigate, Link } from "react-router-dom";
import { consumePendingLoginRedirect, extractRedirectFromSearch, peekPendingLoginRedirect } from "./lib/authRedirect";
import { CategoryProvider } from "./lib/CategoryProvider";
import { useAuth } from "./components/AuthProvider";
import { Toaster, toast } from "sonner";
import { ReviewReminder } from "./components/ReviewReminder";
import { PlusCircle, Briefcase, MessageSquare, User as UserIcon, Bell, ChevronRight, PoundSterling, Search, Lock, Loader2, ShieldAlert, LogOut } from "lucide-react";
import { db, collection, query, where, onSnapshot, collectionGroup, doc, getDoc, setDoc, serverTimestamp, logout } from "@/src/firebase";

import { PortalProvider, usePortal } from "./lib/PortalContext";
import {
  canAccessGothamHousingPortal,
  isAccountSuspended,
  isAdminAccount,
  isAnyRollerDriverAccount,
  isConsultancyAccount,
  isEcosystemManagerAccount,
  isPropertyBusinessAccount,
  isTradeProviderAccount,
  resolveAnyRollerPortalMode,
  shouldRenderDriverEarningsOnBilling,
} from "./lib/accountRoles";
import { resolveBookkeepingRoleGroup } from "./lib/bookkeepingCore";
import { isIncompleteBusinessTeamStubProfile } from "./lib/invitationOnboarding";
import PlatformSwitcher from "./components/shared/PlatformSwitcher";
import { TaxiComingSoonModal } from "./components/shared/TaxiComingSoonModal";
import { AppUpdateModal } from "./components/common/AppUpdateModal";
import { ShareViewModal } from "./components/ShareViewModal";
import { ShareType } from "./utils/shareUtils";
import { isValidShareType } from "./lib/publicProfileHelpers";
import { getApiUrl } from "./lib/apiUrl";
import ReferralTracker, { RefRedirect } from "./components/shared/ReferralTracker";
import { RecurringJobManager } from "./components/RecurringJobManager";
import { registerForPushNotifications, subscribeForegroundWebPush } from "./lib/pushNotifications";
import { playSound } from "./lib/sound";

// Lazy loading helper with exponential backoff retries so transient 429s never cause reload storms
function lazyWithRetry<T extends React.ComponentType<any>>(componentImport: () => Promise<{ default: T } | any>) {
  return React.lazy(async () => {
    const delays = [800, 2000, 4500];
    let lastError: unknown;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        return await componentImport();
      } catch (error) {
        lastError = error;
        if (attempt < delays.length) {
          const jitter = Math.floor(Math.random() * 400);
          await new Promise((r) => setTimeout(r, delays[attempt] + jitter));
        }
      }
    }
    const errMsg = String((lastError as any)?.message || lastError || "");
    const isRateLimited = errMsg.includes("429") || errMsg.toLowerCase().includes("rate");
    if (!isRateLimited) {
      try {
        const key = "vite_lazy_reload";
        const lastReload = sessionStorage.getItem(key);
        if (!lastReload || Date.now() - parseInt(lastReload, 10) > 120000) {
          sessionStorage.setItem(key, Date.now().toString());
          window.location.reload();
          return new Promise<{ default: T }>(() => {});
        }
      } catch {
        // Ignore sessionStorage restrictions
      }
    }
    console.error("Dynamic module load failed after retries:", lastError);
    throw lastError;
  });
}

import Login from "./components/Login";

// Lazy-load authenticated route views so initial landing only downloads what is needed
const Layout = lazyWithRetry(() => import("./components/Layout"));
const Onboarding = lazyWithRetry(() => import("./components/Onboarding"));
const Dashboard = lazyWithRetry(() => import("./components/Dashboard"));
const TradesDashboard = lazyWithRetry(() => import("./components/TradesDashboard"));
const BusinessDashboard = lazyWithRetry(() => import("./components/BusinessDashboard"));

// Lazy loaded secondary & route components
const Profile = lazyWithRetry(() => import("./components/Profile"));
const FindTrades = lazyWithRetry(() => import("./components/FindTrades"));
const PostJobWizard = lazyWithRetry(() => import("./components/PostJobWizard"));
const EmergencyJobWizard = lazyWithRetry(() => import("./components/EmergencyJobWizard"));
const MyJobs = lazyWithRetry(() => import("./components/MyJobs"));
const TradeJobs = lazyWithRetry(() => import("./components/TradeJobs"));
const MyQuotes = lazyWithRetry(() => import("./components/MyQuotes"));
const Conversations = lazyWithRetry(() => import("./components/Conversations"));
const Notifications = lazyWithRetry(() => import("./components/Notifications"));
const JobFeed = lazyWithRetry(() => import("./components/JobFeed"));
const JobDetails = lazyWithRetry(() => import("./components/JobDetails"));
const TraderCalendar = lazyWithRetry(() => import("./components/TraderCalendar"));
const Chat = lazyWithRetry(() => import("./components/Chat"));
const DriverTerminal = lazyWithRetry(() => import("./components/driver/DriverTerminal"));
const PassengerBooking = lazyWithRetry(() => import("./components/passenger/PassengerBooking"));

// Lazy loaded secondary components
const PassengerRideHistory = lazyWithRetry(() => import("./components/passenger/PassengerRideHistory"));
const RidePaymentResult = lazyWithRetry(() => import("./components/passenger/RidePaymentResult"));
const DriverEarnings = lazyWithRetry(() => import("./components/driver/DriverEarnings"));
const DriverInbox = lazyWithRetry(() => import("./components/driver/DriverInbox"));
const PlatformFeeSuccess = lazyWithRetry(() => import("./components/driver/PlatformFeeSuccess"));
const CorporatePortal = lazyWithRetry(() => import("./components/anyroller/CorporatePortal"));
const GothamHousingPortal = lazyWithRetry(() => import("./components/anytrader/GothamHousingPortal"));
const EcosystemAdmin = lazyWithRetry(() => import("./components/EcosystemAdmin"));
const MasterAdminLayout = lazyWithRetry(() => import("./components/MasterAdminLayout"));
const JobTimeline = lazyWithRetry(() => import("./components/JobTimeline"));
const PublicProfile = lazyWithRetry(() => import("./components/PublicProfile"));
const Analytics = lazyWithRetry(() => import("./components/Analytics"));
const Availability = lazyWithRetry(() => import("./components/Availability"));
const Portfolio = lazyWithRetry(() => import("./components/Portfolio"));
const TradesBannerAdStudio = lazyWithRetry(() => import("./components/TradesBannerAdStudio"));
const BusinessTeamManagement = lazyWithRetry(() => import("./components/BusinessTeamManagement"));
const InviteAcceptPage = lazyWithRetry(() => import("./components/InviteAcceptPage"));
const BillingManager = lazyWithRetry(() => import("./components/BillingManager"));
const SavedJourneys = lazyWithRetry(() => import("./components/SavedJourneys"));
const AdReport = lazyWithRetry(() => import("./components/AdReport"));
const TraderAdStudio = lazyWithRetry(() => import("./components/TraderAdStudio"));
const TraderOutreachAgent = lazyWithRetry(() => import("./components/TraderOutreachAgent"));
const TenantReportPortal = lazyWithRetry(() => import("./components/TenantReportPortal").then(m => ({ default: m.TenantReportPortal })));
const PublicPropertyPassportView = lazyWithRetry(() => import("./components/property/PublicPropertyPassportView"));
const MoveInLanding = lazyWithRetry(() => import("./components/property/MoveInLanding"));
const ClaimPassportPage = lazyWithRetry(() => import("./components/property/ClaimPassportPage"));
const SiteVisitWorkspace = lazyWithRetry(() => import("./components/SiteVisitWorkspace"));
const PublicSiteVisitInvoicePage = lazyWithRetry(() => import("./components/PublicSiteVisitInvoicePage"));
const BookkeepingWorkspace = lazyWithRetry(() => import("./components/BookkeepingWorkspace"));
const MerchantPortal = lazyWithRetry(() => import("./components/MerchantPortal"));
const MerchantMagicFulfill = lazyWithRetry(() => import("./components/MerchantMagicFulfill"));
const MerchantRfqMagicQuote = lazyWithRetry(() => import("./components/MerchantRfqMagicQuote"));

const PageSkeleton = () => (
  <div className="flex h-[50vh] items-center justify-center">
    <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
  </div>
);

function PostLoginRedirect() {
  const location = useLocation();
  const queryTarget = extractRedirectFromSearch(location.search);
  const pendingTarget = consumePendingLoginRedirect();
  const destination = queryTarget || pendingTarget || "/";
  return <Navigate to={destination} replace />;
}

function IndexRoute() {
  const { activePortal, activeRole } = usePortal();
  const pendingRedirect = consumePendingLoginRedirect();

  if (pendingRedirect && pendingRedirect !== "/") {
    return <Navigate to={pendingRedirect} replace />;
  }

  if (activeRole === "admin") {
    return <Navigate to="/admin" replace />;
  }

  if (activeRole === "ecosystem_manager") {
    return <Navigate to="/ecosystem" replace />;
  }

  if (activePortal === "anyroller") {
    return activeRole === "driver" ? <Navigate to="/driver-terminal" replace /> : <Navigate to="/book-ride" replace />;
  }

  // AnyTrader context
  if (activeRole === "business") {
    return <BusinessDashboard />;
  }

  if (activeRole === "trader") {
    return <TradesDashboard />;
  }

  return <Dashboard />;
}

function ShareGlobalContainer() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [shared, setShared] = useState<{ type: ShareType; id: string } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shareType = params.get("shareType");
    const shareId = params.get("shareId");

    if (isValidShareType(shareType) && shareId && shareId.trim()) {
      setShared({ type: shareType, id: shareId.trim() });
    }
  }, []);

  const handleClose = () => {
    setShared(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("shareType");
    url.searchParams.delete("shareId");
    url.searchParams.delete("token");
    url.searchParams.delete("jobId");
    window.history.replaceState({}, "", url.pathname + url.search);
  };

  const handleOpenChat = async (recipientId?: string, jobTitle?: string) => {
    if (!user) {
      navigate("/messages");
      return;
    }
    if (recipientId && recipientId !== user.uid) {
      try {
        const token = await user.getIdToken();
        const blockRes = await fetch(getApiUrl("/api/chat/blocks"), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (blockRes.ok) {
          const blockData = await blockRes.json().catch(() => ({}));
          const blocked = Array.isArray(blockData.blockedUserIds) ? blockData.blockedUserIds : [];
          const blockedBy = Array.isArray(blockData.blockedByUserIds) ? blockData.blockedByUserIds : [];
          if (blocked.includes(recipientId) || blockedBy.includes(recipientId)) {
            toast.error("Messaging is unavailable because one of the accounts has blocked the other.");
            handleClose();
            return;
          }
        }

        const sortedIds = [user.uid, recipientId].sort();
        const convId = `direct_${sortedIds[0]}_${sortedIds[1]}`;
        const convRef = doc(db, "conversations", convId);
        const existing = await getDoc(convRef);
        if (!existing.exists()) {
          await setDoc(convRef, {
            participants: sortedIds,
            participantNames: {
              [user.uid]: user.displayName || "Member",
            },
            unreadCounts: {
              [user.uid]: 0,
              [recipientId]: 0,
            },
            jobTitle: jobTitle || "Shared Trade",
            lastMessage: "",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        handleClose();
        navigate(`/chat/${convId}`, {
          state: { jobTitle: jobTitle || "Shared Trade" },
        });
        return;
      } catch (err) {
        console.error("Error opening shared chat:", err);
      }
    }
    handleClose();
    navigate("/messages");
  };

  if (!shared) return null;

  return (
    <ShareViewModal
      shareType={shared.type}
      shareId={shared.id}
      onClose={handleClose}
      onOpenChat={handleOpenChat}
    />
  );
}

function WebPushRuntimeBridge() {
  const { user } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    let unsubscribeFn: (() => void) | null = null;

    void registerForPushNotifications(user.uid);
    void subscribeForegroundWebPush((payload) => {
      playSound("notification");
      toast(payload.title, {
        description: payload.body || undefined,
        action: payload.link
          ? {
              label: "Open",
              onClick: () => navigate(payload.link!),
            }
          : undefined,
      });
    }).then((unsub) => {
      if (typeof unsub !== "function") return;
      if (cancelled) {
        unsub();
      } else {
        unsubscribeFn = unsub;
      }
    }).catch(() => {});

    return () => {
      cancelled = true;
      if (typeof unsubscribeFn === "function") {
        unsubscribeFn();
      }
    };
  }, [user?.uid, navigate]);

  return null;
}

type RoleGroup = "admin" | "ecosystem" | "trader" | "consultancy" | "bookkeeping" | "business" | "driver" | "corporate";

function hasRoleAccess(profile: any, allowed: RoleGroup): boolean {
  if (!profile) return false;
  const role = String(profile.role || "").toLowerCase();
  const caps: string[] = Array.isArray(profile.capabilities) ? profile.capabilities : [];
  const isAdminUser = isAdminAccount(profile);
  const isEcosystemUser = isAdminUser || isEcosystemManagerAccount(profile);

  switch (allowed) {
    case "admin":
      return isAdminUser;
    case "ecosystem":
      return isEcosystemUser;
    case "trader":
      return isEcosystemUser || isTradeProviderAccount(profile);
    case "consultancy":
      return isEcosystemUser || isConsultancyAccount(profile);
    case "bookkeeping": {
      const bkGroup = resolveBookkeepingRoleGroup(profile);
      return (
        isEcosystemUser ||
        isTradeProviderAccount(profile) ||
        isConsultancyAccount(profile) ||
        bkGroup === "landlord" ||
        bkGroup === "agency_property"
      );
    }
    case "business":
      return (
        isEcosystemUser ||
        role === "business" ||
        profile.subscriptionType === "business" ||
        isTradeProviderAccount(profile) ||
        isConsultancyAccount(profile)
      );
    case "driver":
      return isAdminUser || isAnyRollerDriverAccount(profile);
    case "corporate":
      return canAccessGothamHousingPortal(profile);
    default:
      return false;
  }
}

function RoleRoute({ allowed, children }: { allowed: RoleGroup; children: React.ReactElement }) {
  const { profile } = useAuth();
  if (!hasRoleAccess(profile, allowed)) {
    return <Navigate to="/" replace />;
  }
  return children;
}

function BillingRoute() {
  const { profile } = useAuth();
  const { activePortal, activeRole } = usePortal();
  return shouldRenderDriverEarningsOnBilling(profile, activePortal, activeRole) ? (
    <DriverEarnings />
  ) : (
    <BillingManager />
  );
}

function AnyRollerPortalRoute({
  platformConfig,
  children,
}: {
  platformConfig: any;
  children: React.ReactElement;
}) {
  const { profile } = useAuth();
  const { switchPortal } = usePortal();
  const navigate = useNavigate();

  if (isAdminAccount(profile)) {
    return children;
  }

  const mode = resolveAnyRollerPortalMode(platformConfig);
  if (mode === "hidden") {
    return <Navigate to="/" replace />;
  }

  if (mode === "coming_soon") {
    const handleReturnToAnyTrader = () => {
      switchPortal("anytrader");
      navigate("/", { replace: true });
    };
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4">
        <TaxiComingSoonModal
          isOpen={true}
          onClose={handleReturnToAnyTrader}
          onExploreTrades={handleReturnToAnyTrader}
          customTitle={platformConfig?.taxiComingSoonTitle || undefined}
          customMessage={platformConfig?.taxiComingSoonMessage || undefined}
        />
      </div>
    );
  }

  return children;
}

export default function App() {
  const { user, profile, isAuthReady } = useAuth();
  const [platformConfig, setPlatformConfig] = useState<any>(null);
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);

  useEffect(() => {
    const handleQuotaExceeded = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    };
  }, []);

  useEffect(() => {
    if (!isAuthReady) return;
    const unsub = onSnapshot(doc(db, "platform_config", "global"), (doc) => {
      if (doc.exists()) {
        setPlatformConfig(doc.data());
      }
    }, (error) => {
      console.error("Firestore Platform Config Error:", error);
    });
    
    return () => unsub();
  }, [isAuthReady, user]);

  useEffect(() => {
    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
      ) {
        const type = (target as HTMLInputElement).type;
        if (type !== 'checkbox' && type !== 'radio' && type !== 'file' && type !== 'range') {
          // Wait for virtual keyboard to appear and viewport to resize
          setTimeout(() => {
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, 300);
        }
      }
    };

    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, []);

  if (!isAuthReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-blue-700" />
          <p className="text-xs font-bold text-black">Loading AnyTrader…</p>
        </div>
      </div>
    );
  }

  // Maintenance Mode Check
  const isMaintenanceMode = platformConfig?.maintenanceMode;
  const isAdmin = isAdminAccount(profile) || isEcosystemManagerAccount(profile);

  if (isMaintenanceMode && !isAdmin) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md w-full bg-white p-8 rounded-[32px] border border-black shadow-xl text-center space-y-6">
          <div className="w-20 h-20 bg-red-50 rounded-3xl flex items-center justify-center mx-auto">
            <Lock className="w-10 h-10 text-red-600" />
          </div>
          <div className="space-y-2">
            <h1 className="text-3xl font-black text-black">System Maintenance</h1>
            <p className="text-black/80">
              AnyTrader is currently undergoing scheduled maintenance to improve our services. 
              We'll be back online shortly.
            </p>
          </div>
          <div className="p-4 bg-slate-50 rounded-2xl border border-black">
            <p className="text-xs font-bold text-black/60 uppercase tracking-widest mb-1">Status</p>
            <p className="text-sm font-bold text-black">Offline for Improvements</p>
          </div>
          <p className="text-[10px] text-black/60">Thank you for your patience.</p>
        </div>
      </div>
    );
  }

  // Suspended / Disabled Account Gate (Persona F — clear UX instead of silent API 403s)
  if (user && profile && isAccountSuspended(profile)) {
    const suspensionReason =
      String(profile.suspendedReason || profile.suspensionReason || "").trim() ||
      "Your account has been temporarily suspended by our Trust & Safety team.";
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md w-full bg-white p-8 rounded-2xl border border-black shadow-xl text-center space-y-5">
          <div className="w-16 h-16 bg-red-50 rounded-2xl border border-black flex items-center justify-center mx-auto">
            <ShieldAlert className="w-8 h-8 text-red-600" />
          </div>
          <div className="space-y-2">
            <h1 className="text-2xl font-black text-black">Account Suspended</h1>
            <p className="text-sm font-medium text-black">{suspensionReason}</p>
          </div>
          <div className="p-4 bg-slate-50 rounded-xl border border-black text-left space-y-1">
            <p className="text-[11px] font-black uppercase tracking-wider text-black">Need to appeal or review?</p>
            <p className="text-xs text-black">
              Contact AnyTrader Trust &amp; Safety at{" "}
              <a href="mailto:support@anytrader.co.uk" className="font-bold underline text-blue-700">
                support@anytrader.co.uk
              </a>{" "}
              with your registered email ({user.email || profile.email || "account email"}).
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void logout();
            }}
            className="w-full py-3 px-4 bg-black text-white font-bold text-sm rounded-xl border border-black hover:bg-slate-800 transition-colors flex items-center justify-center gap-2 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  return (
    <CategoryProvider>
      {gmpQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}
      <Toaster 
        position="top-center" 
        richColors 
        style={{ marginTop: 'max(env(safe-area-inset-top), 48px)' }}
      />
      <BrowserRouter>
        <Suspense fallback={<PageSkeleton />}>
          <AppUpdateModal platformConfig={platformConfig} />
          <ShareGlobalContainer />
          <WebPushRuntimeBridge />
          <ReferralTracker />
          <PortalProvider>
            <PlatformSwitcher />
            <RecurringJobManager />
            <ReviewReminder />
            <Routes>
            <Route path="/ref/:code" element={<RefRedirect />} />
            <Route path="/ad-report/:id" element={<AdReport />} />
            <Route path="/tenant-report" element={<TenantReportPortal />} />
            <Route path="/passport/view/:id" element={<PublicPropertyPassportView />} />
            <Route path="/claim-passport" element={<ClaimPassportPage />} />
            <Route path="/move-in" element={<MoveInLanding />} />
            <Route path="/admin-invite" element={<InviteAcceptPage kind="admin" />} />
            <Route path="/team-invite" element={<InviteAcceptPage kind="business_team" />} />
            <Route path="/payment-success" element={<RidePaymentResult mode="success" />} />
            <Route path="/payment-failed" element={<RidePaymentResult mode="failed" />} />
            <Route path="/pay/invoice/:invoiceId" element={<PublicSiteVisitInvoicePage />} />
            <Route path="/merchant-fulfill/:token" element={<MerchantMagicFulfill />} />
            <Route path="/merchant-rfq/:token" element={<MerchantRfqMagicQuote />} />
          {!user ? (
            <>
              <Route path="/profile/:id" element={<PublicProfile />} />
              <Route path="/driver-return" element={<Navigate to="/login?redirect=/driver-terminal" replace />} />
              <Route path="/driver-dashboard" element={<Navigate to="/login?redirect=/billing" replace />} />
              <Route path="*" element={<Login />} />
            </>
          ) : !profile || isIncompleteBusinessTeamStubProfile(profile) ? (
            (() => {
              const pendingInvite = peekPendingLoginRedirect();
              const isPendingInviteRoute = Boolean(
                pendingInvite &&
                  (pendingInvite.startsWith("/admin-invite") ||
                    pendingInvite.startsWith("/team-invite"))
              );
              return (
                <Route
                  path="*"
                  element={
                    isPendingInviteRoute && pendingInvite ? (
                      <Navigate to={pendingInvite} replace />
                    ) : (
                      <Onboarding />
                    )
                  }
                />
              );
            })()
          ) : (
            <>
              <Route path="/" element={<Layout />}>
                <Route index element={<IndexRoute />} />
                <Route path="dashboard" element={
                  profile.role === "tradesperson"
                    ? <TradesDashboard />
                    : (profile.role === "business" || profile.subscriptionType === "business")
                    ? <BusinessDashboard />
                    : <Dashboard />
                } />
                <Route path="trades-dashboard" element={<RoleRoute allowed="trader"><TradesDashboard /></RoleRoute>} />
                <Route path="job-feed" element={<JobFeed />} />
                <Route path="my-jobs" element={<MyJobs />} />
                <Route path="trade-jobs" element={<RoleRoute allowed="trader"><TradeJobs /></RoleRoute>} />
                <Route path="trader/calendar" element={<RoleRoute allowed="trader"><TraderCalendar /></RoleRoute>} />
                <Route path="consultancy/calendar" element={<RoleRoute allowed="consultancy"><BusinessDashboard /></RoleRoute>} />
                <Route path="consultancy/projects" element={<RoleRoute allowed="consultancy"><BusinessDashboard /></RoleRoute>} />
                <Route path="consultancy/clients" element={<RoleRoute allowed="consultancy"><BusinessDashboard /></RoleRoute>} />
                <Route path="consultancy/billing" element={<RoleRoute allowed="consultancy"><BusinessDashboard /></RoleRoute>} />
                <Route path="consultancy/portfolio" element={<RoleRoute allowed="consultancy"><BusinessDashboard /></RoleRoute>} />
                <Route path="consultancy/proposals" element={<RoleRoute allowed="consultancy"><BusinessDashboard /></RoleRoute>} />
                <Route path="consultancy/new" element={<RoleRoute allowed="consultancy"><BusinessDashboard /></RoleRoute>} />
                <Route path="trader/outreach" element={<RoleRoute allowed="admin"><TraderOutreachAgent /></RoleRoute>} />
                <Route path="portfolio" element={<Portfolio />} />
                <Route path="move-in" element={<MoveInLanding />} />
                <Route path="passport/view/:id" element={<PublicPropertyPassportView />} />
                <Route path="trader/banner-ads" element={<RoleRoute allowed="trader"><TradesBannerAdStudio /></RoleRoute>} />
                <Route path="ad-studio" element={<RoleRoute allowed="trader"><TraderAdStudio /></RoleRoute>} />
                <Route path="post-job" element={<PostJobWizard />} />
                <Route path="post-emergency-job" element={<EmergencyJobWizard />} />
                <Route path="my-quotes" element={<RoleRoute allowed="trader"><MyQuotes /></RoleRoute>} />
                <Route path="messages" element={<Conversations />} />
                <Route path="notifications" element={<Notifications />} />
                <Route path="chat/:conversationId" element={<Chat />} />
                <Route path="profile" element={<Profile />} />
                <Route path="profile/:id" element={<PublicProfile />} />
                <Route path="availability" element={<RoleRoute allowed="trader"><Availability /></RoleRoute>} />
                <Route path="analytics" element={<Analytics />} />
                <Route path="billing" element={<BillingRoute />} />
                <Route path="site-visits" element={<SiteVisitWorkspace />} />
                <Route path="bookkeeping" element={<RoleRoute allowed="bookkeeping"><BookkeepingWorkspace /></RoleRoute>} />
                <Route path="consultancy/bookkeeping" element={<RoleRoute allowed="bookkeeping"><BookkeepingWorkspace /></RoleRoute>} />
                <Route path="portfolio/bookkeeping" element={<RoleRoute allowed="bookkeeping"><BookkeepingWorkspace /></RoleRoute>} />
                <Route path="gotham-portal/bookkeeping" element={<RoleRoute allowed="bookkeeping"><BookkeepingWorkspace /></RoleRoute>} />
                <Route path="team" element={<RoleRoute allowed="business"><BusinessTeamManagement /></RoleRoute>} />
                <Route path="find-trades" element={<FindTrades />} />
                <Route path="admin" element={<RoleRoute allowed="admin"><MasterAdminLayout /></RoleRoute>} />
                <Route path="ecosystem" element={<RoleRoute allowed="ecosystem"><EcosystemAdmin /></RoleRoute>} />
                <Route path="corporate" element={<RoleRoute allowed="corporate"><CorporatePortal /></RoleRoute>} />
                <Route path="social-housing" element={<RoleRoute allowed="corporate"><GothamHousingPortal /></RoleRoute>} />
                <Route path="gotham-portal" element={<RoleRoute allowed="corporate"><GothamHousingPortal /></RoleRoute>} />
                <Route path="merchant-portal" element={<MerchantPortal />} />
                <Route path="job/:id" element={<JobDetails />} />
                <Route path="job/:id/timeline" element={<JobTimeline />} />
                
                {/* AnyRoller specific routes inside Layout (guarded by taxiPortalMode) */}
                <Route path="driver-terminal" element={<AnyRollerPortalRoute platformConfig={platformConfig}><RoleRoute allowed="driver"><DriverTerminal /></RoleRoute></AnyRollerPortalRoute>} />
                <Route path="driver-return" element={<Navigate to="/driver-terminal" replace />} />
                <Route path="driver-dashboard" element={<Navigate to="/billing" replace />} />
                <Route path="book-ride" element={<AnyRollerPortalRoute platformConfig={platformConfig}><PassengerBooking /></AnyRollerPortalRoute>} />
                <Route path="my-rides" element={<AnyRollerPortalRoute platformConfig={platformConfig}><PassengerRideHistory /></AnyRollerPortalRoute>} />
                <Route path="saved-journeys" element={<AnyRollerPortalRoute platformConfig={platformConfig}><SavedJourneys /></AnyRollerPortalRoute>} />
                <Route path="platform-fee-success" element={<AnyRollerPortalRoute platformConfig={platformConfig}><PlatformFeeSuccess /></AnyRollerPortalRoute>} />

                <Route path="login" element={<PostLoginRedirect />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </>
          )}
        </Routes>
          </PortalProvider>
        </Suspense>
      </BrowserRouter>
    </CategoryProvider>
  );
}





