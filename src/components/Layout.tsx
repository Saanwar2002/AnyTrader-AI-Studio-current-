import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Home, Briefcase, MessageSquare, User as UserIcon, PlusCircle, Plus, Bell, LogOut, AlertCircle, PoundSterling, Search, Bot, Shield, Users, AlertTriangle, Calendar, X, BarChart3, LayoutGrid, Zap, ShoppingCart, Loader2, ChevronRight, Wrench, Hammer, HardHat, Droplets, Paintbrush, Truck, Scissors, Wind, Thermometer, PenTool, Box, ChevronDown, CreditCard, Menu, Star, MapPin, Repeat, Car, Heart, ShieldAlert, Phone, Download, Ban, Info, Bookmark, Clock, ClipboardList, Receipt, RefreshCw, Wifi, WifiOff, Calculator } from "lucide-react";
import { cn } from "@/src/lib/utils";
import { logout, db, collection, query, where, onSnapshot, handleFirestoreError, OperationType, doc, updateDoc, arrayRemove, orderBy, limit, arrayUnion } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { useSyncStatus } from "@/src/lib/syncTracker";
import { toast } from "sonner";
import React, { useEffect, useState, useRef } from "react";
import { TradeBot } from "./TradeBot";
import { Logo } from "./Logo";
import { AnimatePresence, motion } from "motion/react";
import { setNativeStatusBar, triggerHaptic } from "@/src/lib/capacitor";
import { playSound } from "@/src/lib/sound";
import { usePortal } from "../lib/PortalContext";
import CrossPortalBanner from "./shared/CrossPortalBanner";
import { getShopRecommendations } from "@/src/services/gemini";

import RoleTabBar from "./shared/RoleTabBar";
import { useBusinessTab } from "@/src/store/businessTabStore";
import { TermsAcceptancePrompt } from "./TermsAcceptancePrompt";
import { ScrollToTopButton } from "./shared/ScrollToTopButton";
import { HeaderAccountSearch } from "./HeaderAccountSearch";
import { TaxiComingSoonModal } from "./shared/TaxiComingSoonModal";
import { EmailVerificationBanner } from "./shared/EmailVerificationBanner";
import { GlobalInstantMatchOverlay } from "./GlobalInstantMatchOverlay";
import { AmberOptInCampaignModal } from "./shared/AmberOptInCampaignModal";
import {
  getAllowedBusinessLayers,
  getDefaultBusinessTab,
  isAdminAccount,
  isEcosystemManagerAccount,
  isTradeProviderAccount,
} from "@/src/lib/accountRoles";
import { resolveBookkeepingRoleGroup } from "@/src/lib/bookkeepingCore";
import { sanitizeNotificationTargetRoute } from "@/src/lib/notificationPreferencesHelpers";
import { useAdminCapabilities } from "@/src/lib/adminCapabilities";

const getIconComponent = (iconName: string) => {
  const icons: any = { Wrench, Hammer, HardHat, Shield, Zap, Droplets, Paintbrush, Truck, Scissors, Wind, Thermometer, Briefcase, PenTool, Box };
  return icons[iconName] || Box;
};

export default function Layout() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, profile, isAnonymous, isTradeBotOpen, setIsTradeBotOpen } = useAuth();
  const adminCaps = useAdminCapabilities();
  const { activeTab, activeSubTab } = useBusinessTab();
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadTypes, setUnreadTypes] = useState<Set<string>>(new Set());
  const [showTaxiComingSoonModal, setShowTaxiComingSoonModal] = useState(false);
  
  // Local Database Sync Status
  const { pendingCount, hasPendingChanges, forceClearPendingSyncs } = useSyncStatus();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [favorites, setFavorites] = useState<any[]>([]);
  const [journeys, setJourneys] = useState<any[]>([]);
  const [preferredDrivers, setPreferredDrivers] = useState<any[]>([]);
  const [emergencyContacts, setEmergencyContacts] = useState<any[]>([]);
  const [recentRides, setRecentRides] = useState<any[]>([]);
  const [blockedDrivers, setBlockedDrivers] = useState<string[]>([]);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const initialNotificationsLoaded = useRef(false);

  useEffect(() => {
    if (!user) {
      setFavorites([]);
      setJourneys([]);
      setPreferredDrivers([]);
      setEmergencyContacts([]);
      setBlockedDrivers([]);
      setRecentRides([]);
      setUnreadCount(0);
      setUnreadTypes(new Set());
      setShopRecommendations([]);
      initialNotificationsLoaded.current = false;
      return;
    }
    setFavorites([]);
    setJourneys([]);
    setPreferredDrivers([]);
    setEmergencyContacts([]);
    setBlockedDrivers([]);
    return onSnapshot(doc(db, "users", user.uid), (snapshot) => {
      if (snapshot.exists()) {
        const data = snapshot.data();
        setFavorites(data.favoriteAddresses || []);
        setJourneys(data.regularJourneys || []);
        setPreferredDrivers(data.preferredDrivers || []);
        setEmergencyContacts(data.emergencyContacts || []);
        setBlockedDrivers(data.blockedDrivers || []);
      }
    }, (error) => {
      console.error("Layout Snapshot Error (users):", error);
    });
  }, [user?.uid]);

  useEffect(() => {
    if (!user) {
      setRecentRides([]);
      return;
    }
    setRecentRides([]);
    const q = query(
      collection(db, "ride_requests"),
      where("riderId", "==", user.uid),
      orderBy("createdAt", "desc"),
      limit(5)
    );
    const unsubscribe = onSnapshot(q, (snapshot) => {
      setRecentRides(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => {
      console.error("Error fetching recent rides:", error);
    });
    return () => unsubscribe();
  }, [user?.uid]);
  useEffect(() => {
    setNativeStatusBar(false); // Light mode status bar for the light-themed app
  }, []);

  const [platformConfig, setPlatformConfig] = useState<any>(null);
  const [showMaintenanceBanner, setShowMaintenanceBanner] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [blockDriverTarget, setBlockDriverTarget] = useState<{ driverId: string; driverName: string } | null>(null);
  
  // AI Shop States
  const [showShopPopover, setShowShopPopover] = useState(false);
  const [shopRecommendations, setShopRecommendations] = useState<any[]>([]);
  const [isLoadingShop, setIsLoadingShop] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  
  const [showQuickActions, setShowQuickActions] = useState(false);
  const quickActionsRef = useRef<HTMLDivElement>(null);
  
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        setShowShopPopover(false);
      }
      if (quickActionsRef.current && !quickActionsRef.current.contains(event.target as Node)) {
        setShowQuickActions(false);
      }
    };
    if (showShopPopover || showQuickActions) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [showShopPopover, showQuickActions]);

  const loadShopRecommendations = async () => {
    setShowShopPopover(true);
    if (shopRecommendations.length > 0) return; // already loaded

    setIsLoadingShop(true);
    try {
      const recommendations = await getShopRecommendations(
        profile?.role || "general",
        profile?.category || profile?.businessCategory || "general"
      );
      setShopRecommendations(recommendations);
    } catch (err) {
      console.error("Failed to load shop recommendations:", err);
    } finally {
      setIsLoadingShop(false);
    }
  };

  const enterShop = async (category?: string) => {
    try {
      setIsLoadingShop(true);
      if (!user) {
        toast.error("Please sign in to launch TradeShop.");
        return;
      }
      const idToken = await user.getIdToken();
      if (!idToken) {
        toast.error("Unable to authenticate your TradeShop session. Please sign in again.");
        return;
      }

      // AT-SSO-02: Server derives identity, role, category, and entitlement discount strictly from Bearer token
      const res = await fetch("/api/sso-token", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));

      const signedToken = typeof data?.token === "string" ? data.token.trim() : "";
      if (!res.ok || signedToken.split(".").length !== 3 || signedToken.length < 32) {
        throw new Error(data?.error || "TradeShop SSO token could not be issued.");
      }

      let shopUrl = `https://shop.tradequote.uk/?token=${encodeURIComponent(signedToken)}`;
      if (category) shopUrl += `&category=${encodeURIComponent(category)}`;

      const link = document.createElement("a");
      link.href = shopUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setShowShopPopover(false);
    } catch (err: any) {
      console.error("Failed to generate verified SSO token:", err);
      toast.error(err?.message || "Could not launch TradeShop securely. Please try again shortly.");
    } finally {
      setIsLoadingShop(false);
    }
  };

  useEffect(() => {
    const unsub = onSnapshot(doc(db, "platform_config", "global"), (doc) => {
      if (doc.exists()) {
        const data = doc.data();
        setPlatformConfig(data);
        
        // Check if banner should be shown
        if (data.scheduledMaintenance?.enabled) {
          const dismissalKey = `maintenance_dismissed_${data.scheduledMaintenance.time}`;
          const isDismissed = localStorage.getItem(dismissalKey);
          if (!isDismissed) {
            setShowMaintenanceBanner(true);
          }
        } else {
          setShowMaintenanceBanner(false);
        }
      }
    }, (error) => console.error("Global config error:", error));
    return () => unsub();
  }, []);

  const dismissMaintenanceBanner = () => {
    if (platformConfig?.scheduledMaintenance?.time) {
      const dismissalKey = `maintenance_dismissed_${platformConfig.scheduledMaintenance.time}`;
      localStorage.setItem(dismissalKey, "true");
    }
    setShowMaintenanceBanner(false);
  };

  useEffect(() => {
    if (!user) {
      setUnreadCount(0);
      setUnreadTypes(new Set());
      initialNotificationsLoaded.current = false;
      return;
    }

    setUnreadCount(0);
    setUnreadTypes(new Set());
    initialNotificationsLoaded.current = false;

    const q = query(
      collection(db, "notifications"),
      where("userId", "==", user.uid),
      where("read", "==", false),
      limit(100)
    );

    let visibilityTimer: number | null = null;
    const recomputeVisibleUnread = (docs: any[]) => {
      const now = new Date();
      const types = new Set<string>();
      let earliestFutureMs: number | null = null;

      const visibleUnread = docs.filter((d) => {
        const data = d.data();
        if (!data.visibleAt) {
          if (data.type) types.add(data.type);
          return true;
        }
        const visibleAt = data.visibleAt.toDate ? data.visibleAt.toDate() : new Date(data.visibleAt);
        const visibleMs = visibleAt.getTime();
        if (Number.isNaN(visibleMs) || visibleMs <= now.getTime()) {
          if (data.type) types.add(data.type);
          return true;
        }
        if (earliestFutureMs === null || visibleMs < earliestFutureMs) {
          earliestFutureMs = visibleMs;
        }
        return false;
      });

      setUnreadCount(visibleUnread.length);
      setUnreadTypes(types);

      if (visibilityTimer !== null) {
        window.clearTimeout(visibilityTimer);
        visibilityTimer = null;
      }
      if (earliestFutureMs !== null) {
        const delayMs = Math.min(Math.max(500, earliestFutureMs - Date.now() + 250), 2147483000);
        visibilityTimer = window.setTimeout(() => {
          recomputeVisibleUnread(docs);
        }, delayMs);
      }
    };

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const now = new Date();
      recomputeVisibleUnread(snapshot.docs);

      if (initialNotificationsLoaded.current) {
        snapshot.docChanges().forEach(change => {
          if (change.type === 'added') {
            const data = change.doc.data();
            // Skip legacy Gemini API Error notifications only (never suppress legitimate user payment/booking errors)
            if (typeof data.title === "string" && data.title.includes("Gemini API Error")) {
              if (change.doc.ref) {
                 import("firebase/firestore").then(({ updateDoc }) => {
                    updateDoc(change.doc.ref, { read: true });
                 }).catch(() => {});
              }
              return;
            }

            const visibleAt = data.visibleAt ? (data.visibleAt.toDate ? data.visibleAt.toDate() : new Date(data.visibleAt)) : now;
            if (visibleAt <= now) {
              playSound('notification');
              const rawDest =
                data.actionPath ||
                data.link ||
                data.actionUrl ||
                data.url ||
                (data.jobId ? `/job/${data.jobId}` : data.conversationId ? `/chat/${data.conversationId}` : data.chatId ? `/chat/${data.chatId}` : "/notifications");
              const normalizedRawDest =
                typeof rawDest === "string"
                  ? rawDest.trim().replace(/^\/jobs\//i, "/job/")
                  : "/notifications";
              const resolvedDest = sanitizeNotificationTargetRoute(
                normalizedRawDest,
                "/notifications"
              );
              toast.info(data.title || "New Notification", {
                description: data.message || "You have a new alert.",
                duration: 5000,
                action: {
                  label: "View",
                  onClick: () => {
                    if (change.doc.ref) {
                      updateDoc(change.doc.ref, { read: true }).catch(() => {});
                    }
                    navigate(resolvedDest || "/notifications");
                  }
                }
              });
            }
          }
        });
      } else {
        initialNotificationsLoaded.current = true;
      }
    }, (error) => {
      console.error("Error fetching unread notifications:", error);
      handleFirestoreError(error, OperationType.LIST, "notifications");
    });

    return () => {
      if (visibilityTimer !== null) {
        window.clearTimeout(visibilityTimer);
        visibilityTimer = null;
      }
      unsubscribe();
    };
  }, [user?.uid]);

  const handleLogout = async () => {
    try {
      await logout();
      window.location.href = "/";
    } catch (error) {
      console.error("Error logging out:", error);
    }
  };

  const { activePortal, switchPortal, activeRole, setActiveRole, availableRoles } = usePortal();

  // Keep routing somewhat hardened to portal, only trigger on location change to avoid fighting manual switches
  useEffect(() => {
    // List of exclusive AnyRoller paths
    if (location.pathname === "/book-ride" || location.pathname === "/driver-terminal") {
      switchPortal("anyroller");
    } 
    // Example of exclusive AnyTrader paths
    else if (location.pathname === "/job-feed" || location.pathname === "/post-job") {
      switchPortal("anytrader");
    }
    
    // Role specific paths matching
    if (location.pathname === "/my-jobs" && activeRole === "trader" && availableRoles.includes("customer")) {
      setActiveRole("customer");
    } else if (location.pathname === "/trade-jobs" && activeRole === "customer" && availableRoles.includes("trader")) {
      setActiveRole("trader");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  const bookkeepingRoleGroup = resolveBookkeepingRoleGroup(profile);
  const isLandlordBookkeepingAccount = bookkeepingRoleGroup === "landlord";
  const isPropertyBookkeepingAccount =
    bookkeepingRoleGroup === "landlord" || bookkeepingRoleGroup === "agency_property";

  const homeownerNav = [
    { name: "Home", path: "/", icon: Home, isCta: false },
    { name: "Find Trades", path: "/find-trades", icon: Search, isCta: false },
    { name: "Post Job", path: "/post-job", icon: PlusCircle, isCta: true },
    { name: "Hiring Jobs", path: "/my-jobs", icon: Briefcase, isCta: false },
    ...(isLandlordBookkeepingAccount
      ? [{ name: "Bookkeeping", path: "/bookkeeping", icon: Calculator, isCta: false }]
      : []),
    { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
  ];

  const tradespersonNav = [
    { name: "Home", path: "/", icon: Home, isCta: false },
    { name: "Find Work", path: "/job-feed", icon: Search, isCta: false },
    { name: "Calendar", path: "/trader/calendar", icon: Calendar, isCta: false },
    { name: "Hire Trades", path: "/find-trades", icon: HardHat, isCta: false },
    { name: "Quotes", path: "/my-quotes", icon: PoundSterling, isCta: false },
    { name: "Trade Jobs", path: "/trade-jobs", icon: Briefcase, isCta: false },
    { name: "Site Visits", path: "/site-visits", icon: ClipboardList, isCta: false },
    { name: "Bookkeeping", path: "/bookkeeping", icon: Receipt, isCta: false },
    { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
  ];

  const adminNav = [
    { name: "Dashboard", path: "/admin", icon: Shield, isCta: false },
    ...(adminCaps.canAccessPortal("anytrader") && adminCaps.canViewAnyTraderTab("users")
      ? [{ name: "Users", path: "/admin?tab=users", icon: Users, isCta: false }]
      : []),
    ...(adminCaps.canAccessPortal("anytrader") && adminCaps.canViewAnyTraderTab("jobs")
      ? [{ name: "Jobs", path: "/admin?tab=jobs", icon: Briefcase, isCta: false }]
      : []),
    ...(adminCaps.canAccessPortal("anytrader") && adminCaps.canViewAnyTraderTab("disputes")
      ? [{ name: "Disputes", path: "/admin?tab=disputes", icon: AlertTriangle, isCta: false }]
      : []),
    ...(adminCaps.canAccessPortal("anyroller") && !adminCaps.canAccessPortal("anytrader")
      ? [{ name: "AnyRoller", path: "/admin", icon: Car, isCta: false }]
      : []),
    ...(adminCaps.canAccessPortal("ecosystem")
      ? [{ name: "Ecosystem", path: "/ecosystem", icon: Zap, isCta: false }]
      : []),
  ];

  const ecosystemNav = [
    { name: "Ecosystem", path: "/ecosystem", icon: Zap, isCta: false },
    { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
  ];

  const businessNav = [
    { name: "HQ", path: "/", icon: Home, isCta: false },
    { name: "Portfolio", path: "/portfolio", icon: LayoutGrid, isCta: false },
    { name: "Projects", path: "/my-jobs", icon: Briefcase, isCta: false },
    ...(isPropertyBookkeepingAccount
      ? [{ name: "Bookkeeping", path: "/bookkeeping", icon: Calculator, isCta: false }]
      : []),
    { name: "Post Project", path: "/post-job", icon: PlusCircle, isCta: true },
    { name: "Team", path: "/team", icon: Users, isCta: false },
    { name: "Analytics", path: "/analytics", icon: BarChart3, isCta: false },
    { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
  ];

  const hireB2bNav = [
    { name: "MHQ", path: "/", icon: Home, isCta: false },
    { name: "Portfolio", path: "/portfolio", icon: LayoutGrid, isCta: false },
    { name: "Projects", path: "/my-jobs", icon: Briefcase, isCta: false },
    ...(isPropertyBookkeepingAccount
      ? [{ name: "Bookkeeping", path: "/bookkeeping", icon: Calculator, isCta: false }]
      : []),
    { name: "Hire Trades", path: "/find-trades", icon: Search, isCta: true, state: { isB2B: true } },
    { name: "Analytics", path: "/analytics", icon: BarChart3, isCta: false },
    { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
  ];

  const driverNav = [
    { name: "Terminal", path: "/driver-terminal", icon: Zap, isCta: false },
    { name: "Earnings", path: "/driver-terminal?tab=earnings", icon: PoundSterling, isCta: false },
    { name: "Messages", path: "/driver-terminal?tab=inbox", icon: MessageSquare, isCta: false },
    { name: "My Jobs", path: "/driver-terminal?tab=jobs", icon: Clock, isCta: false },
  ];

  const passengerNav = [
    { name: "Book Taxi", path: "/book-ride", icon: Car, isCta: false },
    { name: "My Rides", path: "/my-rides", icon: MapPin, isCta: false },
    { name: "Saved", path: "/saved-journeys", icon: (props: any) => <Bookmark {...props} className={cn(props.className, "text-amber-500 fill-amber-400")} />, isCta: false },
    { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
    { name: "Menu", path: "/profile", icon: Menu, isCta: false },
  ];

  const businessWorkHubNav = [
    { name: "Home", path: "/", icon: Home, isCta: false },
    { name: "Find Work", path: "/job-feed", icon: Search, isCta: false },
    { name: "Calendar", path: "/trader/calendar", icon: Calendar, isCta: false },
    { name: "Quotes", path: "/my-quotes", icon: PoundSterling, isCta: false },
    { name: "Trade Jobs", path: "/trade-jobs", icon: Briefcase, isCta: false },
    { name: "Site Visits", path: "/site-visits", icon: ClipboardList, isCta: false },
    { name: "Bookkeeping", path: "/bookkeeping", icon: Receipt, isCta: false },
    { name: "Team", path: "/team", icon: Users, isCta: false },
    { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
  ];

  let consultancyDepth = "MEDIUM";
  // The global CONSULTANCY_CATEGORIES mapping is used if possible
  // For simplicity since Layout is large, we can derive depth heuristically if needed, 
  // but better to import CONSULTANCY_CATEGORIES dynamically or heuristically matching
  const catName = profile?.businessCategory || "";
  if (catName === "Education & Coaching" || catName === "Health & Wellness") {
    consultancyDepth = "SIMPLE";
  } else if (catName === "Event & Production") {
    consultancyDepth = "COMPLEX";
  } else {
    consultancyDepth = "MEDIUM";
  }

  let consultancyNav: any[] = [];
  if (consultancyDepth === "SIMPLE") {
    consultancyNav = [
      { name: "HQ", path: "/", icon: Home, isCta: false },
      { name: "Sessions", path: "/consultancy/calendar", icon: Calendar, isCta: false },
      { name: "Clients", path: "/consultancy/clients", icon: Users, isCta: false },
      { name: "Bookkeeping", path: "/bookkeeping", icon: Calculator, isCta: false },
      { name: "Schedule", path: "/consultancy/new", icon: PlusCircle, isCta: true },
      { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
    ];
  } else if (consultancyDepth === "MEDIUM") {
    consultancyNav = [
      { name: "HQ", path: "/", icon: Home, isCta: false },
      { name: "Clients", path: "/consultancy/clients", icon: Users, isCta: false },
      { name: "Projects", path: "/consultancy/projects", icon: Briefcase, isCta: false },
      { name: "Bookkeeping", path: "/bookkeeping", icon: Calculator, isCta: false },
      { name: "Schedule", path: "/consultancy/new", icon: PlusCircle, isCta: true },
      { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
    ];
  } else { // COMPLEX
    consultancyNav = [
      { name: "HQ", path: "/", icon: Home, isCta: false },
      { name: "Projects", path: "/consultancy/projects", icon: Briefcase, isCta: false },
      { name: "Proposals", path: "/consultancy/proposals", icon: Clock, isCta: false },
      { name: "Bookkeeping", path: "/bookkeeping", icon: Calculator, isCta: false },
      { name: "Calendar", path: "/consultancy/calendar", icon: Calendar, isCta: false },
      { name: "Schedule", path: "/consultancy/new", icon: PlusCircle, isCta: true },
      { name: "Messages", path: "/messages", icon: MessageSquare, isCta: false },
    ];
  }

  const allowedBusinessLayers = getAllowedBusinessLayers(profile);
  const effectiveBusinessTab = allowedBusinessLayers.includes(activeTab)
    ? activeTab
    : getDefaultBusinessTab(profile);
  const canUseTraderQuickActions =
    isTradeProviderAccount(profile) || isAdminAccount(profile) || isEcosystemManagerAccount(profile);

  let navItems: any[] = homeownerNav;
  if (activeRole === "admin") {
    navItems = adminNav;
  } else if (activeRole === "ecosystem_manager") {
    navItems = ecosystemNav;
  } else if (activePortal === "anyroller") {
    navItems = activeRole === "driver" ? driverNav : passengerNav;
  } else {
    if (activeRole === "business") {
      if (effectiveBusinessTab === "field_services") {
        if (activeSubTab === "work_hub") {
          navItems = businessWorkHubNav;
        } else {
          navItems = hireB2bNav;
        }
      } else if (effectiveBusinessTab === "consultancy") {
        navItems = consultancyNav;
      } else {
        navItems = businessNav;
      }
    } else if (activeRole === "trader") {
      navItems = tradespersonNav;
    } else {
      navItems = homeownerNav;
    }
  }

  // Hide the sidebars if on map
  const isMapUX = (activePortal === "anyroller" && activeRole === "customer");
  
  const isDriverTerminal = activeRole === "driver" && activePortal === "anyroller";
  const isFullScreenPage = location.pathname.includes('/post-job') || location.pathname.includes('/post-emergency-job');
  
  // Taxi / Rides portal check: Strictly hide AI TradeBot on taxi / driver screens
  const isTaxiSide =
    activePortal === "anyroller" ||
    activeRole === "driver" ||
    location.pathname.startsWith("/book-ride") ||
    location.pathname.startsWith("/driver-terminal") ||
    location.pathname.startsWith("/my-rides") ||
    location.pathname.startsWith("/saved-journeys") ||
    location.pathname.startsWith("/platform-fee-success");

  const topHeaderContainerRef = useRef<HTMLDivElement>(null);
  const [headerHeight, setHeaderHeight] = useState<number>(104);

  useEffect(() => {
    if (!topHeaderContainerRef.current) return;
    const updateHeight = () => {
      if (topHeaderContainerRef.current) {
        setHeaderHeight(topHeaderContainerRef.current.offsetHeight);
      }
    };
    updateHeight();

    const resizeObserver = new ResizeObserver(updateHeight);
    resizeObserver.observe(topHeaderContainerRef.current);

    window.addEventListener("resize", updateHeight);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", updateHeight);
    };
  }, [isOnline, hasPendingChanges, showMaintenanceBanner, isAnonymous, activePortal, activeRole, location.pathname]);

  return (
    <div className={cn("min-h-screen flex flex-col w-full relative", isDriverTerminal ? "bg-[#0D0D0F] text-white" : "bg-surface")}>
      {/* Fixed Top Header & Navigation Bar Container */}
      {!isDriverTerminal && !isTaxiSide && (
        <>
          <div 
            ref={topHeaderContainerRef}
            className="fixed top-0 left-0 right-0 z-[60] w-full bg-slate-50 border-b border-black shadow-xs"
          >
            {/* Network & Local Sync Status Banner */}
          {!isOnline ? (
            <div className={cn("px-4 py-1.5 flex items-center justify-center gap-2 text-xs font-medium shadow-sm transition-all bg-slate-100 text-slate-600 border-b border-black", (!showMaintenanceBanner && !isOnline) && "pt-[calc(0.375rem+env(safe-area-inset-top,0px))]")}>
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-500 animate-pulse" />
              <span>You're offline. App will sync data once reconnected.</span>
            </div>
          ) : hasPendingChanges ? (
            <div className={cn("px-4 py-1.5 flex items-center justify-between gap-2 text-xs font-bold shadow-sm transition-all bg-blue-50 text-blue-700 border-b border-blue-200", (!showMaintenanceBanner) && "pt-[calc(0.375rem+env(safe-area-inset-top,0px))]")}>
              <div className="flex items-center gap-2 mx-auto">
                <RefreshCw className="w-3.5 h-3.5 shrink-0 text-blue-600 animate-spin" />
                <span>Syncing {pendingCount} local update{pendingCount > 1 ? "s" : ""} to Cloud storage...</span>
              </div>
              <button
                onClick={() => forceClearPendingSyncs()}
                title="Dismiss sync indicator"
                className="p-0.5 text-blue-500 hover:text-blue-800 rounded transition-colors"
                aria-label="Dismiss sync banner"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : null}

          {/* Scheduled Maintenance Banner */}
          {showMaintenanceBanner && platformConfig?.scheduledMaintenance && (
            <div className="bg-primary text-white px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] flex items-center justify-between gap-4 shadow-lg">
              <div className="flex items-center gap-3 max-w-4xl mx-auto">
                <div className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
                  <Calendar className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-sm font-bold leading-tight">Scheduled Maintenance</p>
                  <p className="text-xs opacity-90">{platformConfig.scheduledMaintenance.message}</p>
                </div>
              </div>
              <button 
                onClick={dismissMaintenanceBanner}
                className="p-2 hover:bg-white/10 rounded-lg transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          )}

          {/* Guest Banner */}
          {isAnonymous && (
            <div className={cn("bg-amber-50 border-b border-amber-100 px-4 py-2 flex items-center justify-center gap-2 text-amber-800 text-xs font-medium", !showMaintenanceBanner && "pt-[calc(0.5rem+env(safe-area-inset-top,0px))]")}>
              <AlertCircle className="w-4 h-4 text-amber-600" />
              <span>You are using a guest account. Sign up to save your data permanently.</span>
              <Link to="/profile" className="underline font-bold hover:text-amber-900 ml-1">
                Go to Profile
              </Link>
            </div>
          )}

          {/* Email Verification Banner (Non-blocking, email/password accounts only) */}
          <EmailVerificationBanner hasTopOffset={!isAnonymous && !showMaintenanceBanner} />

          {/* Cross-Portal Activity Banner */}
          <CrossPortalBanner />

          {/* Header */}
          <header className={cn("bg-slate-50/95 backdrop-blur-md relative z-50", !isAnonymous && !showMaintenanceBanner && "pt-[env(safe-area-inset-top,0px)]")}>
          <div className="max-w-7xl mx-auto px-1.5 sm:px-4 h-16 flex items-center justify-between gap-1 sm:gap-2">
            <div className="flex items-center gap-1.5 sm:gap-4 shrink-0">
              {(activePortal as string) === "anyroller" && (
                <button 
                  onClick={() => {
                    triggerHaptic();
                    setIsMenuOpen(true);
                  }}
                  className="p-1.5 sm:p-2 -ml-1 sm:-ml-2 text-slate-500 hover:text-slate-900 transition-colors"
                >
                  <Menu className="w-5 h-5 sm:w-6 sm:h-6" />
                </button>
              )}
              {/* Book Taxi / Portal Switcher button */}
              {(() => {
                const isTaxiHidden = platformConfig?.taxiPortalMode === "hidden" || platformConfig?.showBookTaxiButton === false;
                const isTaxiComingSoon = platformConfig?.taxiPortalMode === "coming_soon" || 
                                         platformConfig?.taxiComingSoon === true || 
                                         platformConfig?.taxiDisabled === true || 
                                         platformConfig?.showBookTaxiButton === "coming_soon";

                if (isTaxiHidden && activePortal === "anytrader") {
                  return (
                    <div className="flex items-center gap-2.5 sm:gap-3 text-left">
                      <Logo size={42} className="sm:w-12 sm:h-12" />
                      <div className="hidden sm:block">
                        <span className="text-xl font-display font-black tracking-tight leading-none block">
                          <span className="text-[#0F294A]">Any</span>
                          <span className="text-[#2563EB]">Trader</span>
                        </span>
                        <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mt-0.5">UK's #1 Platform</p>
                      </div>
                    </div>
                  );
                }

                if (isTaxiComingSoon && activePortal === "anytrader") {
                  return (
                    <button 
                      onClick={() => {
                        triggerHaptic();
                        setShowTaxiComingSoonModal(true);
                      }}
                      className="flex items-center gap-2 sm:gap-3 group text-left shrink-0 cursor-pointer"
                      title="AnyRoller Taxi & Courier - Launching Soon in Phase 2"
                    >
                      <div className="w-10 h-10 sm:w-14 sm:h-14 bg-slate-100 border-[2px] sm:border-[3px] border-slate-400 rounded-[14px] sm:rounded-[16px] flex flex-col items-center justify-center shadow-sm group-hover:scale-105 group-hover:border-slate-600 transition-all duration-300 relative overflow-hidden shrink-0">
                        <div className="absolute top-0 right-0 bg-amber-500 text-black text-[5.5px] sm:text-[7px] font-black px-1 sm:px-1.5 py-0.2 sm:py-0.5 rounded-bl-md uppercase tracking-tight shadow-sm z-20">
                          SOON
                        </div>
                        <Car className="w-4 h-4 sm:w-5 sm:h-5 text-slate-600 relative z-10 mb-0.5 group-hover:text-slate-900 transition-colors" />
                        <span className="text-[6.5px] sm:text-[8px] font-black text-slate-700 leading-tight text-center mt-[-2px] relative z-10 uppercase tracking-tight group-hover:text-black">
                          Book<br/>Taxi
                        </span>
                        <div className="absolute inset-0 bg-slate-200/50 pointer-events-none"></div>
                      </div>
                      <div className="hidden sm:block">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xl font-display font-black text-slate-800 tracking-tight leading-none block">AnyRoller</span>
                          <span className="px-1.5 py-0.5 bg-amber-100 border border-amber-300 text-amber-900 text-[9px] font-black uppercase rounded-md leading-none">
                            Soon
                          </span>
                        </div>
                        <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mt-0.5 flex items-center gap-1">
                          <Clock className="w-3 h-3 text-amber-600" /> Coming Soon
                        </p>
                      </div>
                    </button>
                  );
                }

                return (
                  <button 
                    onClick={() => {
                      triggerHaptic();
                      if (activePortal === "anytrader") {
                        switchPortal("anyroller");
                        setTimeout(() => {
                          if (profile?.role === "driver" || profile?.role === "fleet_driver") {
                            navigate("/driver-terminal");
                          } else {
                            navigate("/book-ride");
                          }
                        }, 50);
                      } else {
                        switchPortal("anytrader");
                        setTimeout(() => navigate("/"), 50);
                      }
                    }}
                    className="flex items-center gap-2 sm:gap-3 group text-left shrink-0 cursor-pointer"
                  >
                    {activePortal === "anytrader" ? (
                      <>
                        <div className="w-10 h-10 sm:w-14 sm:h-14 bg-yellow-300 border-[2px] sm:border-[3px] border-black rounded-[14px] sm:rounded-[16px] flex flex-col items-center justify-center shadow-lg shadow-yellow-300/20 group-hover:scale-105 transition-transform duration-500 relative overflow-hidden shrink-0">
                          <Car className="w-4 h-4 sm:w-5 sm:h-5 text-black relative z-10 mb-0.5" />
                          <span className="text-[6.5px] sm:text-[8px] font-black text-black leading-tight text-center mt-[-2px] relative z-10 uppercase tracking-tight">Book<br/>Taxi</span>
                          <div className="absolute inset-0 bg-gradient-to-br from-white/20 to-transparent pointer-events-none"></div>
                        </div>
                        <div className="hidden sm:block">
                          <span className="text-xl font-display font-black text-slate-900 tracking-tight leading-none block">AnyRoller</span>
                          <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mt-0.5 flex items-center gap-1"><Repeat className="w-3 h-3" /> Switch</p>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="w-10 h-10 sm:w-12 sm:h-12 bg-blue-600 rounded-[14px] sm:rounded-[16px] flex flex-col items-center justify-center shadow-lg shadow-blue-600/20 group-hover:scale-110 transition-transform duration-500 shrink-0">
                          <Hammer className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
                          <span className="text-[7.5px] sm:text-[10px] font-black text-white leading-none mt-0.5">TRADES</span>
                        </div>
                        <div className="hidden sm:block">
                          <span className="text-xl font-display font-black text-slate-900 tracking-tight leading-none block">AnyTrader</span>
                          <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mt-0.5 flex items-center gap-1"><Repeat className="w-3 h-3" /> Switch</p>
                        </div>
                      </>
                    )}
                  </button>
                );
              })()}

              {/* Desktop Navigation */}
              {(activePortal as string) !== 'anyroller' && (
                <nav className="hidden md:flex items-center gap-1 ml-2">
                  {(navItems || []).map((item) => {
                    const Icon = item.icon;
                    const isActive = location.pathname + location.search === item.path || (item.path === "/admin" && location.pathname === "/admin" && (!location.search || location.search === "?tab=users"));
                    
                    let hasUnread = false;
                    if (item.path === "/job-feed" && (unreadTypes.has("system") || unreadTypes.has("job_lead") || unreadTypes.has("emergency_alert"))) hasUnread = true;
                    if (item.path === "/messages" && unreadTypes.has("message")) hasUnread = true;
                    if (item.path.startsWith("/my-quotes") && unreadTypes.has("quote")) hasUnread = true;
                    if (item.path === "/my-jobs" && (unreadTypes.has("quote") || unreadTypes.has("status"))) hasUnread = true;
                    if (item.path === "/trade-jobs" && (unreadTypes.has("quote") || unreadTypes.has("status"))) hasUnread = true;
                    if (item.path === "/driver-terminal?tab=inbox" && (unreadCount > 0)) hasUnread = true;

                    return (
                      <Link
                        key={item.path}
                        to={item.path}
                        className={cn(
                          "flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-all relative",
                          isActive 
                            ? "bg-slate-100 text-slate-900" 
                            : "text-slate-900 hover:bg-slate-100",
                          item.isCta && "bg-primary text-white hover:bg-primary-hover hover:text-white ml-2 shadow-lg shadow-primary/20"
                        )}
                      >
                        <div className="relative">
                          <Icon className={cn("w-4 h-4", item.isCta && "w-5 h-5")} />
                          {hasUnread && (
                            <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-500 border border-black"></span>
                            </span>
                          )}
                        </div>
                        {item.name}
                      </Link>
                    );
                  })}
                </nav>
              )}
            </div>

            {/* Middle Section: Universal Account & Dashboard Search Bar */}
            {activePortal === "anytrader" && (
              <div className="flex items-center justify-center min-w-0 mx-auto px-0.5 sm:px-2">
                <HeaderAccountSearch />
              </div>
            )}

            <div className="flex items-center justify-end gap-1 sm:gap-2 shrink-0">
              {/* AI Smart Shop Button & Popover */}
            {(profile?.role === "tradesperson" || profile?.subscriptionType === "business") && (
              <div className="relative hidden sm:flex" ref={popoverRef}>
                <button 
                  onClick={loadShopRecommendations}
                  id="header-shop-btn"
                  className={cn(
                    "w-9 h-9 sm:w-11 sm:h-11 rounded-[14px] bg-white border border-black shadow-sm flex flex-col items-center justify-center text-blue-600 hover:bg-blue-50 transition-all relative active:scale-95 shrink-0",
                    showShopPopover && "bg-blue-50 border-blue-600"
                  )}
                  title="Trade Equipment Shop"
                >
                  <div className="relative">
                    <ShoppingCart className="w-4 h-4 text-blue-600" />
                    <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-500 rounded-full border border-black animate-pulse" />
                  </div>
                  <span className="text-[7.5px] font-black uppercase text-black tracking-tight leading-none mt-0.5">Shop</span>
                </button>

                <AnimatePresence>
                  {showShopPopover && (
                    <>
                      <motion.div
                        key="shop-backdrop"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => setShowShopPopover(false)}
                        className="fixed inset-0 z-[60] bg-slate-900/40 backdrop-blur-sm"
                      />
                      <motion.div
                        key="shop-popover"
                        initial={{ opacity: 0, y: "-100%" }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: "-100%" }}
                        transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
                        className="fixed top-0 left-0 right-0 max-h-[75vh] bg-white z-[70] shadow-2xl rounded-b-[32px] flex flex-col overflow-hidden sm:max-w-2xl sm:mx-auto sm:top-2 sm:rounded-[32px] border border-black"
                      >
                        <div className="p-4 sm:p-6 bg-slate-50 border-b border-black flex items-center justify-between sticky top-0 z-10 shrink-0">
                          <div>
                            <h3 className="text-lg sm:text-xl font-black text-slate-900 flex items-center gap-3">
                              <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center">
                                <ShoppingCart className="w-5 h-5 text-blue-600" />
                              </div>
                              AI Smart Shop
                            </h3>
                            <p className="text-[10px] sm:text-xs uppercase font-bold text-slate-500 mt-1 tracking-wider">Curated for your trade</p>
                          </div>
                          <button onClick={() => setShowShopPopover(false)} className="w-10 h-10 bg-slate-200 hover:bg-slate-300 rounded-full flex items-center justify-center transition-colors text-slate-500 hover:text-slate-900">
                            <X className="w-5 h-5" />
                          </button>
                        </div>

                        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3 relative">
                          {isLoadingShop ? (
                            <div className="py-12 flex flex-col items-center justify-center text-slate-400">
                              <Loader2 className="w-10 h-10 animate-spin text-blue-500 mb-4" />
                              <p className="text-sm font-bold uppercase tracking-wider text-slate-900">Analyzing your profile...</p>
                              <p className="text-xs mt-1 text-slate-500">Scanning deals for {profile?.category || "your trade"}</p>
                            </div>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-8">
                              {shopRecommendations.map((rec, idx) => {
                                const RecommendationIcon = getIconComponent(rec.icon);
                                return (
                                  <button 
                                    key={`rec-${idx}-${rec.name}`}
                                    onClick={() => {
                                      setShowShopPopover(false);
                                      enterShop(rec.name);
                                    }}
                                    className="flex flex-col sm:flex-row items-start sm:items-center gap-4 p-4 rounded-2xl hover:bg-blue-50 transition-colors group cursor-pointer w-full text-left border border-black shadow-sm"
                                  >
                                    <div className="w-12 h-12 rounded-xl bg-white border border-black shadow-sm flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform group-hover:border-blue-300 group-hover:shadow-blue-200">
                                      <RecommendationIcon className="w-6 h-6 text-slate-600 group-hover:text-blue-600" />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                      <p className="text-sm font-bold text-slate-900 truncate group-hover:text-blue-700">{rec.name}</p>
                                      <p className="text-xs text-slate-500 mt-1 leading-relaxed line-clamp-2">{rec.reason}</p>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        <div className="p-4 bg-white border-t border-black shrink-0 relative">
                          <div className="absolute -top-6 left-1/2 -translate-x-1/2 w-10 h-10 bg-white rounded-full flex items-center justify-center shadow-sm border border-black cursor-pointer hover:bg-slate-50 transition-colors z-20"
                               onClick={(e) => {
                                 const scroller = e.currentTarget.parentElement?.previousElementSibling;
                                 if (scroller) {
                                   scroller.scrollBy({ top: 150, behavior: 'smooth' });
                                 }
                               }}>
                            <ChevronDown className="w-5 h-5 text-slate-400 animate-bounce" />
                          </div>
                          
                          <button 
                            onClick={() => {
                              setShowShopPopover(false);
                              enterShop();
                            }}
                            className="w-full py-4 mt-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold uppercase tracking-wide rounded-2xl transition-all shadow-lg hover:shadow-xl active:scale-[0.98] flex items-center justify-center gap-2"
                          >
                            Browse Full Store <ChevronRight className="w-5 h-5" />
                          </button>
                        </div>
                      </motion.div>
                    </>
                  )}
                </AnimatePresence>
              </div>
            )}

              {/* Quick Actions (Plus & Schedule) */}
              {(profile?.role === "tradesperson" || profile?.role === "business" || profile?.subscriptionType === "business" || profile?.role === "admin" || profile?.role === "ecosystem_manager") && (activePortal as string) !== "anyroller" && (
                <>
                  <div className="relative" ref={quickActionsRef}>
                     <button 
                       onClick={() => setShowQuickActions(!showQuickActions)}
                       id="header-quick-actions-btn"
                       className="w-9 h-9 sm:w-11 sm:h-11 rounded-[14px] bg-blue-600 border border-black shadow-sm flex flex-col items-center justify-center text-white hover:bg-blue-700 transition-all active:scale-95 shrink-0"
                     >
                       <Plus className={cn("w-4 h-4 sm:w-5 sm:h-5 transition-transform", showQuickActions && "rotate-45")} />
                       <span className="text-[7px] sm:text-[7.5px] font-black uppercase text-white tracking-tight leading-none mt-0.5">Add</span>
                     </button>
                     
                     <AnimatePresence>
                       {showQuickActions && (
                         <motion.div 
                           initial={{ opacity: 0, y: 10, scale: 0.95 }}
                           animate={{ opacity: 1, y: 0, scale: 1 }}
                           exit={{ opacity: 0, y: 10, scale: 0.95 }}
                           className="absolute top-14 left-0 sm:left-auto sm:right-0 w-56 bg-white max-h-[80vh] overflow-y-auto rounded-2xl shadow-xl border border-black py-2 z-[60] origin-top-left sm:origin-top-right"
                         >
                           <Link onClick={() => setShowQuickActions(false)} to="/post-job" className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 transition-colors">
                             <div className="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-blue-600 shrink-0"><Briefcase className="w-4 h-4"/></div>
                             <span className="text-sm font-bold text-slate-800">Post a Job</span>
                           </Link>
                           {canUseTraderQuickActions && (
                             <Link onClick={() => setShowQuickActions(false)} to="/job-feed" className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 transition-colors">
                               <div className="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 shrink-0"><Search className="w-4 h-4"/></div>
                               <span className="text-sm font-bold text-slate-800">Find Work</span>
                             </Link>
                           )}
                           <button onClick={() => { setShowQuickActions(false); loadShopRecommendations(); }} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 transition-colors w-full text-left">
                             <div className="w-8 h-8 rounded-full bg-purple-100 flex items-center justify-center text-purple-600 shrink-0"><ShoppingCart className="w-4 h-4"/></div>
                             <span className="text-sm font-bold text-slate-800">AI Equipment Shop</span>
                           </button>
                           {canUseTraderQuickActions && (
                             <>
                               <Link onClick={() => setShowQuickActions(false)} to="/availability" className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 transition-colors">
                                 <div className="w-8 h-8 rounded-full bg-orange-100 flex items-center justify-center text-orange-600 shrink-0"><Calendar className="w-4 h-4"/></div>
                                 <span className="text-sm font-bold text-slate-800">Set Availability</span>
                               </Link>
                               <Link onClick={() => setShowQuickActions(false)} to="/trader/banner-ads" className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 transition-colors">
                                 <div className="w-8 h-8 rounded-full bg-amber-100 flex items-center justify-center text-amber-600 shrink-0"><Star className="w-4 h-4"/></div>
                                 <span className="text-sm font-bold text-slate-800">Banner Ads (£2/day)</span>
                               </Link>
                               <Link onClick={() => setShowQuickActions(false)} to="/ad-studio" className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 transition-colors">
                                 <div className="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-blue-600 shrink-0"><Search className="w-4 h-4"/></div>
                                 <span className="text-sm font-bold text-slate-800">Promote in Search Feed</span>
                               </Link>
                             </>
                           )}
                         </motion.div>
                       )}
                     </AnimatePresence>
                  </div>
                  
                  {canUseTraderQuickActions && (
                    <Link 
                      to="/availability" 
                      id="header-calendar-btn"
                      className="hidden md:flex w-10 h-10 sm:w-11 sm:h-11 rounded-[14px] bg-white border border-black shadow-sm flex flex-col items-center justify-center text-black hover:bg-slate-50 hover:text-blue-600 transition-all active:scale-95 shrink-0"
                      title="Schedule & Availability"
                    >
                      <Calendar className="w-4 h-4 sm:w-5 sm:h-5 text-black" />
                      <span className="text-[7.5px] font-black uppercase text-black tracking-tight leading-none mt-0.5">Cal</span>
                    </Link>
                  )}
                </>
              )}

            {isOnline && hasPendingChanges && (
              <div 
                className="flex items-center gap-1 px-2 py-1 rounded-[12px] bg-blue-50 border border-black text-blue-600 shadow-sm animate-pulse shrink-0 cursor-help"
                title={`${pendingCount} database modifications pending server synchronization`}
              >
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600" />
                <span className="text-[9px] font-black tracking-wider uppercase hidden xs:inline">{pendingCount}</span>
              </div>
            )}


            <Link 
              to="/notifications" 
              id="header-notifications-btn"
              className="w-9 h-9 sm:w-11 sm:h-11 rounded-[14px] bg-white border border-black shadow-sm flex flex-col items-center justify-center text-black hover:bg-slate-50 transition-all relative active:scale-95 shrink-0"
              title="Notifications & Profile Alerts"
            >
              <div className="relative">
                <Bell className="w-3.5 h-3.5 sm:w-5 sm:h-5 text-black" />
                {unreadCount > 0 && (
                  <>
                    <span className="absolute -top-2.5 -right-2.5 sm:-top-3 sm:-right-3 flex h-3.5 w-3.5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                      <span className="relative inline-flex items-center justify-center rounded-full h-3.5 w-3.5 bg-emerald-500 text-black text-[8px] font-black border border-black shadow-xs">
                        {unreadCount > 9 ? "9+" : unreadCount}
                      </span>
                    </span>
                  </>
                )}
              </div>
              <span className="text-[7px] sm:text-[8px] font-black uppercase text-black tracking-tight leading-none mt-0.5">Alerts</span>
            </Link>
            <Link 
              to="/profile" 
              id="header-profile-btn"
              className="h-9 sm:h-11 px-1.5 sm:px-2.5 rounded-[14px] bg-white border border-black shadow-sm flex items-center gap-1.5 hover:bg-slate-50 transition-all relative active:scale-95 shrink-0"
              title="My Profile"
            >
              <div className="w-5 h-5 sm:w-7 sm:h-7 rounded-[9px] sm:rounded-[10px] overflow-hidden border border-black flex items-center justify-center text-black relative bg-slate-100 shrink-0">
                {user?.photoURL ? (
                  <img 
                    src={user.photoURL} 
                    alt="User" 
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <UserIcon className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-black" />
                )}
              </div>
              <div className="flex flex-col text-left">
                <span className="text-[6.5px] sm:text-[8px] font-black uppercase text-blue-600 tracking-tight leading-none">
                  {profile?.role === 'tradesperson' ? 'Trader' : profile?.role === 'business' ? 'Business' : 'Home'}
                </span>
                <span className="text-[8.5px] sm:text-[10px] font-black text-black leading-tight max-w-[42px] sm:max-w-[70px] truncate">
                  {profile?.displayName?.split(' ')[0] || (profile?.role === 'tradesperson' ? 'Pro' : 'Account')}
                </span>
              </div>
            </Link>
            <div className="relative group shrink-0">
              {/* Soft Pulsing Bright Orange/Amber Ambient Glow Ring */}
              <div className="absolute -inset-0.5 bg-gradient-to-tr from-orange-400 via-orange-500 to-amber-400 rounded-[15px] blur-[2px] opacity-80 group-hover:opacity-100 animate-pulse transition-opacity pointer-events-none" />

              <button 
                onClick={() => {
                  triggerHaptic();
                  setIsTradeBotOpen(true);
                }}
                id="header-ai-bot-btn"
                className="relative w-9 h-9 sm:w-11 sm:h-11 rounded-[14px] bg-slate-950 text-white border-2 border-orange-500 shadow-[0_0_10px_rgba(249,115,22,0.4)] hover:border-orange-400 flex flex-col items-center justify-center transition-all active:scale-95 shrink-0 cursor-pointer"
                title="Ask AnyTrader AI Assistant (24/7)"
              >
                <div className="relative flex items-center justify-center">
                  <div className="w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center border border-blue-300/40 shadow-inner">
                    <Bot className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-white" />
                  </div>
                  <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 bg-emerald-400 rounded-full ring-1 ring-slate-950 animate-pulse" />
                </div>
                <div className="flex items-center gap-0.5 leading-none mt-0.5">
                  <span className="text-[6.5px] sm:text-[7.5px] font-black uppercase tracking-tight text-white">Ask</span>
                  <span className="text-[6.5px] sm:text-[7.5px] font-black uppercase tracking-tight text-blue-400">AI</span>
                </div>
              </button>
            </div>
          </div>
        </div>
      </header>

          <RoleTabBar />
          </div>
          {/* Top Header Height Spacer */}
          <div style={{ height: `${headerHeight || 104}px` }} className="shrink-0 w-full pointer-events-none" />
        </>
      )}

      {/* Logout Confirmation Modal */}
      {showLogoutConfirm && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl">
            <div className="flex flex-col items-center text-center space-y-4">
              <div className="w-16 h-16 bg-red-50 rounded-full flex items-center justify-center">
                <LogOut className="w-8 h-8 text-red-500" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-slate-900">Sign Out</h3>
                <p className="text-slate-500 mt-2">Are you sure you want to sign out of your account?</p>
              </div>
              <div className="flex gap-3 w-full pt-4">
                <button
                  onClick={() => setShowLogoutConfirm(false)}
                  className="flex-1 p-3 rounded-xl border-2 border-black text-slate-600 font-bold hover:bg-slate-50 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleLogout}
                  className="flex-1 p-3 rounded-xl bg-red-500 text-white font-bold hover:bg-red-600 transition-colors shadow-lg shadow-red-500/20"
                >
                  Sign Out
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className={cn(
        "flex-1 w-full relative min-h-0",
        isDriverTerminal || activePortal === "anyroller" 
          ? "p-0 flex flex-col overflow-hidden" 
          : (isFullScreenPage || location.pathname.startsWith('/chat/') ? "p-0 sm:px-4 sm:pt-4 sm:pb-6 flex flex-col min-h-[calc(100dvh-104px)] h-full" : "max-w-7xl mx-auto px-4 pt-4 pb-20 sm:pb-6")
      )}>
        <Outlet />
      </main>

      {/* Sandwich Menu Sidebar */}
      <AnimatePresence>
        {isMenuOpen && (
          <motion.div 
            key="drawer-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setIsMenuOpen(false)}
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px] z-[60]"
          />
        )}
        {isMenuOpen && (
          <motion.div 
            key="drawer-content"
            initial={{ x: "-100%" }}
            animate={{ x: 0 }}
            exit={{ x: "-100%" }}
            transition={{ type: "spring", damping: 25, stiffness: 200 }}
            className="fixed inset-y-0 left-0 w-52 bg-white shadow-2xl z-[70] overflow-y-auto overflow-x-hidden"
          >
            <div className="p-3 space-y-5">
                <div className="flex items-center justify-between">
                  <Logo size={28} showWordmark wordmarkClassName="text-base" />
                  <button onClick={() => setIsMenuOpen(false)} className="p-2 hover:bg-slate-50 rounded-xl transition-colors">
                    <X className="w-5 h-5 text-slate-400" />
                  </button>
                </div>

                <div className="space-y-6">
                  {/* Account Health Section */}
                  <div className="bg-slate-900 rounded-[16px] p-3 mx-1 w-[140px] text-white shadow-lg shadow-slate-200">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[8px] font-black uppercase tracking-[0.1em] opacity-60">Passenger Rating</span>
                      <ShieldAlert className="w-3 h-3 text-emerald-400" />
                    </div>
                    <div className="flex items-end gap-1.5">
                       <span className="text-2xl font-black leading-none">⭐ {profile?.homeownerRating || "5.0"}</span>
                       <span className="text-[10px] font-bold opacity-60 pb-0.5">/ 5.0</span>
                    </div>
                    <p className="text-[8px] font-bold text-emerald-400 mt-1 uppercase tracking-widest">
                       Elite Helper
                    </p>
                  </div>

                  {/* Favorites Section */}
                  <div className="space-y-2">
                    <button 
                       onClick={() => setOpenSection(openSection === "places" ? null : "places")}
                       className="w-full flex items-center justify-between px-2 py-2 hover:bg-slate-50 rounded-xl transition-colors group"
                    >
                      <div className="flex items-center gap-2 text-slate-400 group-hover:text-slate-600">
                        <Star className="w-4 h-4 fill-amber-400 text-amber-400" />
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-500">Saved Places</span>
                      </div>
                      <ChevronDown className={cn("w-4 h-4 text-slate-400 transition-transform duration-200", openSection === "places" && "rotate-180")} />
                    </button>
                    
                    <AnimatePresence initial={false}>
                      {openSection === "places" && (
                        <motion.div 
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: "auto", opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.2 }}
                          className="overflow-hidden space-y-2 px-1"
                        >
                          {favorites.length === 0 && journeys.length === 0 && (
                            <p className="text-xs text-slate-400 font-medium p-2 italic">Nothing saved yet.</p>
                          )}
                          
                          {favorites.slice(0, 3).map((fav, idx) => (
                            <button 
                              key={`fav-${idx}`}
                              onClick={() => { navigate(`/book-ride?pickup=${encodeURIComponent(fav.address)}`); setIsMenuOpen(false); }}
                              className="w-full p-2.5 bg-slate-50 border border-black rounded-2xl flex items-center gap-3 hover:bg-slate-100 transition-all group"
                            >
                              <div className="w-8 h-8 rounded-lg bg-white flex items-center justify-center shadow-sm">
                                <MapPin className="w-4 h-4 text-indigo-500" />
                              </div>
                              <div className="text-left flex-1 min-w-0">
                                <p className="font-bold text-slate-900 text-xs truncate">{fav.name}</p>
                              </div>
                            </button>
                          ))}

                          {journeys.slice(0, 2).map((j, idx) => (
                            <button 
                              key={`journey-${idx}`}
                              onClick={() => { navigate(`/book-ride?pickup=${encodeURIComponent(j.from)}&dropoff=${encodeURIComponent(j.to)}&comments=${encodeURIComponent(j.comments || "")}`); setIsMenuOpen(false); }}
                              className="w-full p-2.5 bg-indigo-50 border border-indigo-100 rounded-2xl flex items-center gap-3 hover:bg-indigo-100 transition-all group"
                            >
                              <div className="w-8 h-8 rounded-lg bg-white flex items-center justify-center shadow-sm text-indigo-500">
                                <Repeat className="w-4 h-4" />
                              </div>
                              <div className="text-left flex-1 min-w-0">
                                <p className="font-bold text-slate-900 text-xs truncate whitespace-pre-wrap leading-tight">{j.name}</p>
                              </div>
                            </button>
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  {/* Preferred Drivers Section */}
                  <div className="space-y-2 pt-2">
                    <button 
                       onClick={() => setOpenSection(openSection === "drivers" ? null : "drivers")}
                       className="w-full flex items-center justify-between px-2 py-2 hover:bg-slate-50 rounded-xl transition-colors group"
                    >
                      <div className="flex items-center gap-2 text-slate-400 group-hover:text-slate-600">
                        <Heart className="w-4 h-4 fill-red-400 text-red-400" />
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-500">Favorite Drivers</span>
                      </div>
                      <ChevronDown className={cn("w-4 h-4 text-slate-400 transition-transform duration-200", openSection === "drivers" && "rotate-180")} />
                    </button>
                    
                    <AnimatePresence initial={false}>
                      {openSection === "drivers" && (
                        <motion.div 
                           initial={{ height: 0, opacity: 0 }}
                           animate={{ height: "auto", opacity: 1 }}
                           exit={{ height: 0, opacity: 0 }}
                           transition={{ duration: 0.2 }}
                           className="overflow-hidden"
                        >
                          {preferredDrivers.length === 0 ? (
                            <p className="text-xs text-slate-400 font-medium p-2 italic">Add drivers after 5-star rides.</p>
                          ) : (
                            <div className="flex gap-2 overflow-x-auto no-scrollbar px-1 pb-1 pt-1">
                              {preferredDrivers.map((driver, idx) => (
                                <button 
                                  key={`driver-${idx}`}
                                  onClick={() => navigate(`/profile/${driver.uid}`)}
                                  className="shrink-0 flex flex-col items-center gap-1.5 p-2 bg-slate-50 border border-black rounded-2xl min-w-[70px] hover:bg-slate-100 transition-colors"
                                >
                                  <img src={driver.avatarUrl || `https://ui-avatars.com/api/?name=${driver.name}`} className="w-10 h-10 rounded-full border-2 border-black shadow-sm" alt={driver.name} referrerPolicy="no-referrer" />
                                  <span className="text-[10px] font-bold text-slate-700 truncate w-full text-center">{driver.name.split(' ')[0]}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  {/* Blocked Drivers Section (with 1-tap Unblock) */}
                  <div className="space-y-2 pt-2">
                    <button
                      onClick={() => setOpenSection(openSection === "blocked_drivers" ? null : "blocked_drivers")}
                      className="w-full flex items-center justify-between px-2 py-2 hover:bg-slate-50 rounded-xl transition-colors group"
                    >
                      <div className="flex items-center gap-2 text-slate-400 group-hover:text-slate-600">
                        <Ban className="w-4 h-4 text-red-500" />
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                          Blocked Drivers ({blockedDrivers.length})
                        </span>
                      </div>
                      <ChevronDown className={cn("w-4 h-4 text-slate-400 transition-transform duration-200", openSection === "blocked_drivers" && "rotate-180")} />
                    </button>

                    <AnimatePresence initial={false}>
                      {openSection === "blocked_drivers" && (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: "auto", opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.2 }}
                          className="overflow-hidden"
                        >
                          {blockedDrivers.length === 0 ? (
                            <p className="text-xs text-slate-500 font-medium p-2 italic">No blocked drivers.</p>
                          ) : (
                            <div className="space-y-1.5 px-1 pb-1 pt-1">
                              {blockedDrivers.map((driverUid) => {
                                const matchedRide = recentRides.find((r) => r.driverId === driverUid);
                                const label = matchedRide?.driverName || `Driver ${driverUid.slice(0, 6)}`;
                                return (
                                  <div
                                    key={`blocked-driver-${driverUid}`}
                                    className="flex items-center justify-between gap-2 p-2 bg-slate-50 border border-black rounded-xl"
                                  >
                                    <div className="min-w-0">
                                      <p className="text-xs font-bold text-black truncate">{label}</p>
                                      <p className="text-[10px] font-mono text-slate-500 truncate">{driverUid.slice(0, 12)}</p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        if (!user) return;
                                        try {
                                          const token = await user.getIdToken();
                                          const res = await fetch("/api/rides/block-user", {
                                            method: "POST",
                                            headers: {
                                              "Content-Type": "application/json",
                                              Authorization: `Bearer ${token}`,
                                            },
                                            body: JSON.stringify({
                                              targetUid: driverUid,
                                              direction: "passenger_blocks_driver",
                                              action: "unblock",
                                            }),
                                          });
                                          if (!res.ok) {
                                            const err = await res.json().catch(() => ({}));
                                            throw new Error(err?.error || "Failed to unblock driver");
                                          }
                                          toast.success("Driver unblocked.");
                                        } catch (err: any) {
                                          toast.error(err?.message || "Could not unblock driver.");
                                        }
                                      }}
                                      className="px-2.5 py-1 rounded-lg bg-white border border-black text-[10px] font-black text-black hover:bg-slate-100 shrink-0 cursor-pointer"
                                    >
                                      Unblock
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  {/* Recent Trips Section */}
                  <div className="space-y-2 pt-2">
                    <button 
                       onClick={() => setOpenSection(openSection === "activity" ? null : "activity")}
                       className="w-full flex items-center justify-between px-2 py-2 hover:bg-slate-50 rounded-xl transition-colors group"
                    >
                       <div className="flex items-center gap-2 text-slate-400 group-hover:text-slate-600">
                         <Car className="w-4 h-4 text-blue-500" />
                         <span className="text-[10px] font-black uppercase tracking-widest text-slate-500">Recent Activity</span>
                       </div>
                       <ChevronDown className={cn("w-4 h-4 text-slate-400 transition-transform duration-200", openSection === "activity" && "rotate-180")} />
                    </button>
                    
                    <AnimatePresence initial={false}>
                      {openSection === "activity" && (
                        <motion.div 
                           initial={{ height: 0, opacity: 0 }}
                           animate={{ height: "auto", opacity: 1 }}
                           exit={{ height: 0, opacity: 0 }}
                           transition={{ duration: 0.2 }}
                           className="overflow-hidden space-y-2 px-1"
                        >
                       {recentRides.map((ride, idx) => (
                         <div key={`ride-${idx}`} className="p-3 bg-white border border-black rounded-2xl space-y-2 group relative">
                            <div className="flex items-center justify-between">
                               <span className={cn(
                                 "text-[8px] font-black uppercase px-2 py-0.5 rounded-full",
                                 ride.status === "completed" ? "bg-emerald-100 text-emerald-700" : (ride.status === "cancelled" ? "bg-red-100 text-red-700" : "bg-blue-100 text-blue-700")
                               )}>
                                 {ride.status}
                               </span>
                               <span className="text-[9px] font-bold text-slate-400">{ride.createdAt?.toDate ? new Date(ride.createdAt.toDate()).toLocaleDateString() : 'Pending'}</span>
                            </div>
                            <div className="flex items-center gap-2">
                               <div className="w-6 h-6 bg-slate-50 rounded flex items-center justify-center text-[10px] font-black text-slate-400">#</div>
                               <p className="text-[10px] font-bold text-slate-600 truncate flex-1">{ride.rideType === "hourly" ? `${ride.duration}h Hourly Ride` : ride.dropoff}</p>
                            </div>
                            <div className="flex items-center gap-1 pt-1 opacity-0 group-hover:opacity-100 transition-opacity absolute right-2 bottom-2">
                               <button onClick={() => toast.success("Receipt downloaded!")} className="p-1.5 bg-slate-50 rounded-lg text-slate-400 hover:text-blue-500 transition-colors" title="Download Receipt">
                                  <Download className="w-3 h-3" />
                               </button>
                               <button onClick={() => navigate(`/profile/${ride.driverId}`)} className="p-1.5 bg-slate-50 rounded-lg text-slate-400 hover:text-indigo-500 transition-colors" title="View Driver">
                                  <Users className="w-3 h-3" />
                               </button>
                               <button 
                                 onClick={async () => {
                                   if (!user || !ride.driverId) return;
                                   const isFav = preferredDrivers.some(d => d.uid === ride.driverId);
                                   if (isFav) {
                                      // Remove favorite
                                      const newFavs = preferredDrivers.filter(d => d.uid !== ride.driverId);
                                      await updateDoc(doc(db, "users", user.uid), { preferredDrivers: newFavs });
                                      toast.success("Removed from Favorite Drivers");
                                   } else {
                                      // Add favorite
                                      await updateDoc(doc(db, "users", user.uid), { 
                                        preferredDrivers: arrayUnion({
                                          uid: ride.driverId,
                                          name: ride.driverName || "Driver",
                                          avatarUrl: `https://ui-avatars.com/api/?name=${encodeURIComponent(ride.driverName || "Driver")}`
                                        }) 
                                      });
                                      toast.success("Driver added to Favorites");
                                   }
                                 }} 
                                 className={cn("p-1.5 bg-slate-50 rounded-lg transition-colors", preferredDrivers.some(d => d.uid === ride.driverId) ? "text-red-500 hover:text-red-600" : "text-slate-400 hover:text-red-500")} 
                                 title={preferredDrivers.some(d => d.uid === ride.driverId) ? "Remove Favorite" : "Favorite Driver"}
                               >
                                  <Heart className="w-3 h-3" fill={preferredDrivers.some(d => d.uid === ride.driverId) ? "currentColor" : "none"} />
                               </button>
                               <button 
                                 onClick={() => {
                                   if (!user || !ride.driverId) return;
                                   setBlockDriverTarget({
                                     driverId: ride.driverId,
                                     driverName: ride.driverName || "this driver",
                                   });
                                 }} 
                                 className="p-1.5 bg-slate-50 rounded-lg text-slate-400 hover:text-red-500 transition-colors" 
                                 title="Block Driver"
                               >
                                  <Ban className="w-3 h-3" />
                               </button>
                            </div>
                         </div>
                       ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  {/* Safety Section */}
                  <div className="space-y-2 pt-2">
                    <button 
                       onClick={() => setOpenSection(openSection === "safety" ? null : "safety")}
                       className="w-full flex items-center justify-between px-2 py-2 hover:bg-slate-50 rounded-xl transition-colors group"
                    >
                      <div className="flex items-center gap-2 text-slate-400 group-hover:text-slate-600">
                        <ShieldAlert className="w-4 h-4 text-orange-500" />
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-500">Safety & Emergency</span>
                      </div>
                      <ChevronDown className={cn("w-4 h-4 text-slate-400 transition-transform duration-200", openSection === "safety" && "rotate-180")} />
                    </button>
                    
                    <AnimatePresence initial={false}>
                      {openSection === "safety" && (
                        <motion.div 
                           initial={{ height: 0, opacity: 0 }}
                           animate={{ height: "auto", opacity: 1 }}
                           exit={{ height: 0, opacity: 0 }}
                           transition={{ duration: 0.2 }}
                           className="overflow-hidden space-y-2 px-1"
                        >
                    {emergencyContacts.length === 0 ? (
                      <button 
                        onClick={() => navigate("/profile")}
                        className="w-full p-3 bg-orange-50 border border-orange-100 rounded-2xl flex items-center gap-3 text-orange-700"
                      >
                         <div className="w-8 h-8 rounded-lg bg-white flex items-center justify-center shadow-sm">
                            <Phone className="w-4 h-4" />
                         </div>
                         <div className="text-left">
                            <p className="font-bold text-xs">Add Emergency Contacts</p>
                            <p className="text-[9px] opacity-70 uppercase tracking-widest font-black">Safety First</p>
                         </div>
                      </button>
                    ) : (
                      <div className="space-y-2">
                        {emergencyContacts.map((contact, i) => (
                           <div key={`contact-${i}`} className="p-3 bg-slate-50 border border-black rounded-2xl flex items-center justify-between">
                              <p className="font-bold text-slate-900 text-xs">{contact.name}</p>
                              <a href={`tel:${contact.phone}`} className="p-2 bg-white rounded-xl shadow-sm text-blue-600">
                                 <Phone className="w-3 h-3" />
                              </a>
                           </div>
                        ))}
                      </div>
                    )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  <div className="pt-2 border-t border-black">
                     <button 
                       onClick={() => {
                         setIsMenuOpen(false);
                         navigate("/my-rides?report=lost_found");
                       }}
                       className="w-full p-3 flex items-center gap-3 text-black hover:bg-slate-50 rounded-xl transition-colors cursor-pointer"
                     >
                        <Info className="w-4 h-4 text-black" />
                        <span className="text-xs font-bold">Lost &amp; Found</span>
                     </button>
                  </div>
                </div>

                <div className="pt-6 border-t border-black">
                  <button
                    onClick={() => {
                      setIsMenuOpen(false);
                      setShowLogoutConfirm(true);
                    }}
                    className="w-full p-4 flex items-center gap-3 text-red-500 font-bold hover:bg-red-50 rounded-2xl transition-colors"
                  >
                    <LogOut className="w-5 h-5" />
                    <span>Log Out</span>
                  </button>
                </div>
              </div>
            </motion.div>
        )}
      </AnimatePresence>

      {!isTaxiSide && (
        <>
          <TradeBot isOpen={isTradeBotOpen} onClose={() => setIsTradeBotOpen(false)} />
          <ScrollToTopButton />
        </>
      )}
      <TermsAcceptancePrompt />

      {/* Bottom Navigation (Mobile) */}
      {navItems && navItems.length > 0 && !location.pathname.startsWith('/post-job') && !location.pathname.startsWith('/post-emergency-job') && !location.pathname.startsWith('/profile') && !location.pathname.startsWith('/chat/') && (
        <nav id="mobile-bottom-nav" className={cn(
          "sm:hidden fixed bottom-0 left-0 right-0 w-full backdrop-blur-xl shadow-[0_-8px_30px_rgba(0,0,0,0.08)] border-t pb-[env(safe-area-inset-bottom,0px)] h-[calc(4.5rem+env(safe-area-inset-bottom,0px))] flex items-center justify-between z-[100] transition-all duration-300",
          isDriverTerminal ? "bg-[#1A1A1E] border-[#2C2C30]" : 
            (activePortal === "anytrader" && activeRole === 'business' && activeTab === 'properties') ? "bg-slate-100/95 border-black" :
            (activePortal === "anytrader" && activeRole === 'business' && activeTab === 'field_services') ? (activeSubTab === "hire_b2b" ? "bg-sky-50/95 border-sky-200" : "bg-blue-50/95 border-blue-200") :
            (activePortal === "anytrader" && activeRole === 'business' && activeTab === 'consultancy') ? "bg-purple-50/95 border-purple-200" :
            "bg-white/95 border-black",
          (activePortal !== "anytrader" && !isDriverTerminal) ? "pl-[3.5rem] pr-2" : "px-2"
        )}>
          {navItems.map((item, idx) => {
            const Icon = item.icon;
            const isActive = location.pathname + location.search === item.path || (item.path === "/admin" && location.pathname === "/admin" && (!location.search || location.search === "?tab=users"));
            
            let hasUnread = false;
            // Removed other types for brevity if not strictly needed or keep original
            if (item.path === "/job-feed" && (unreadTypes.has("system") || unreadTypes.has("job_lead") || unreadTypes.has("emergency_alert"))) hasUnread = true;
            if (item.path === "/messages" && unreadTypes.has("message")) hasUnread = true;
            if (item.path.startsWith("/my-quotes") && unreadTypes.has("quote")) hasUnread = true;
            if (item.path === "/my-jobs" && (unreadTypes.has("quote") || unreadTypes.has("status"))) hasUnread = true;
            if (item.path === "/trade-jobs" && (unreadTypes.has("quote") || unreadTypes.has("status"))) hasUnread = true;
            if (item.path === "/driver-terminal?tab=inbox" && (unreadCount > 0)) hasUnread = true;

            return (
              <Link
                key={`nav-${idx}-${item.path}`}
                to={item.path}
                state={(item as any).state}
                className={cn(
                  "flex flex-col items-center justify-center gap-0.5 transition-colors relative flex-1 min-w-0 mx-0.5 h-[58px] rounded-[16px] z-10 px-0.5",
                  isActive 
                    ? "text-white font-black"
                    : (isDriverTerminal ? "text-[#E4E4E7] hover:text-white font-bold" : "text-slate-900 font-bold"),
                  item.isCta && !isActive && "text-blue-600"
                )}
              >
                <div className="relative flex-shrink-0 mt-0.5">
                  <Icon className={cn(isActive ? "w-5.5 h-5.5" : "w-5 h-5", item.isCta && "w-6 h-6")} />
                  {hasUnread && (
                    <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-500 border border-black"></span>
                    </span>
                  )}
                </div>
                <span className="text-[9px] min-[360px]:text-[10px] min-[400px]:text-[11px] tracking-tighter text-center leading-tight truncate w-full px-0.5">{item.name}</span>
                {isActive && (
                   <motion.div 
                     layoutId="navActiveBg"
                     className={cn("absolute inset-0 rounded-[16px] -z-10 shadow-sm", 
                        isDriverTerminal ? "bg-white/10" : 
                        activePortal === "anyroller" ? "bg-[#0055DD]" :
                        activeRole === "business" ? (
                          activeTab === "properties" ? "bg-black" :
                          activeTab === "field_services" ? (activeSubTab === "hire_b2b" ? "bg-sky-600" : "bg-[#0055DD]") :
                          activeTab === "consultancy" ? "bg-purple-700" :
                          "bg-[#0055DD]"
                        ) : "bg-[#0055DD]"
                     )}
                     transition={{ duration: 0.15, ease: "easeOut" }}
                   />
                )}
              </Link>
            );
          })}
        </nav>
      )}

      {/* AnyRoller Taxi Coming Soon Modal */}
      <TaxiComingSoonModal
        isOpen={showTaxiComingSoonModal}
        onClose={() => setShowTaxiComingSoonModal(false)}
        onExploreTrades={() => {
          setShowTaxiComingSoonModal(false);
          navigate("/find-trades");
        }}
        customTitle={platformConfig?.taxiComingSoonTitle}
        customMessage={platformConfig?.taxiComingSoonMessage}
      />

      {/* Block Driver Confirmation Modal */}
      {blockDriverTarget && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[120] flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-black space-y-4">
            <div className="text-center space-y-2">
              <div className="w-12 h-12 bg-red-50 rounded-2xl border border-black flex items-center justify-center mx-auto">
                <Ban className="w-6 h-6 text-red-600" />
              </div>
              <h3 className="text-base font-black text-black">Block Driver?</h3>
              <p className="text-xs text-black leading-relaxed">
                Are you sure you want to block <strong>{blockDriverTarget.driverName}</strong> from future rides?
              </p>
            </div>
            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={() => setBlockDriverTarget(null)}
                className="flex-1 p-2.5 rounded-xl border border-black text-black text-xs font-bold hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!user || !blockDriverTarget) return;
                  try {
                    const token = await user.getIdToken();
                    const res = await fetch("/api/rides/block-user", {
                      method: "POST",
                      headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${token}`,
                      },
                      body: JSON.stringify({
                        targetUid: blockDriverTarget.driverId,
                        direction: "passenger_blocks_driver",
                        action: "block",
                      }),
                    });
                    if (!res.ok) {
                      const err = await res.json().catch(() => ({}));
                      throw new Error(err?.error || "Unable to block driver right now.");
                    }
                    toast.success("Driver blocked from future rides.");
                  } catch (err: any) {
                    toast.error(err?.message || "Unable to block driver right now.");
                  } finally {
                    setBlockDriverTarget(null);
                  }
                }}
                className="flex-1 p-2.5 rounded-xl bg-red-600 text-white text-xs font-black border border-black hover:bg-red-700 cursor-pointer"
              >
                Block Driver
              </button>
            </div>
          </div>
        </div>
      )}

      {/* App-Wide AnyTrader Instant Match Emergency Dispatch Alert */}
      <GlobalInstantMatchOverlay />
      {/* Periodic Amber Zone AI Opt-In & Real-Time Perk Dialog (AnyTrader only, 90d cadence, max 3 declines) */}
      <AmberOptInCampaignModal />
    </div>
  );
}
