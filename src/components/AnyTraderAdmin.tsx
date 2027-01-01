import React, { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { db, collection, query, where, onSnapshot, doc, updateDoc, deleteDoc, setDoc, serverTimestamp, orderBy, limit, startAfter, sendNotification, getDoc, addDoc, getDocs, handleFirestoreError as handleGlobalFirestoreError, OperationType } from "@/src/firebase";
import { getCountFromServer } from "firebase/firestore";
import { useAuth } from "./AuthProvider";
import { useCategories } from "../lib/CategoryProvider";
import { TRADE_CATEGORIES } from "@/src/constants";
import { motion, AnimatePresence } from "motion/react";
import { 
  Users, Briefcase, AlertTriangle, Shield, Search, Filter, 
  CheckCircle2, XCircle, MoreVertical, Trash2, Eye, 
  TrendingUp, Activity, FileText, ChevronRight, ChevronUp, ChevronDown, Loader2,
  UserCheck, UserX, MessageSquare, Star, UserPlus, Mail,
  Lock, Unlock, CheckSquare, Square, X, Megaphone, Send, Tag, Tags, Gift,
  Settings, Settings2, BarChart3, PieChart, DollarSign, Percent, Clock, MapPin, CreditCard,
  AlertCircle, Zap, Sparkles, ShieldAlert, ShieldCheck, RefreshCw, Medal,
  Plus, Edit2, Calendar, Award, Info, Key, Building2, Globe, Database, Download,
  Command, ChevronRightSquare, MousePointer2, Ghost, ArrowRight, ShoppingBag, Car, Cpu, Link as LinkIcon, Bot,
  Video, Menu, Scale, FileCheck2, Camera, Store, GitBranch
} from "lucide-react";
import { CURRENT_APP_VERSION } from "@/src/lib/version";
import { AppUpdateModal } from "./common/AppUpdateModal";
import { cn } from "@/src/lib/utils";
import AdminTierManager from "./AdminTierManager";
import GuestJobs from "./GuestJobs";
import AdminAdvertsTab from "./AdminAdvertsTab";
import AffiliatesManager from "./AffiliatesManager";
import AdminAiAgentsTab from "./AdminAiAgentsTab";
import AdminFlashDealsAndAiAnalyticsTab from "./AdminFlashDealsAndAiAnalyticsTab";
import AdminFinancialReconciliationTab from "./AdminFinancialReconciliationTab";
import AdminOperationalHealthTab from "./AdminOperationalHealthTab";
import AdminSystemToolsTab from "./admin/AdminSystemToolsTab";
import AdminReviewsModerationTab from "./admin/AdminReviewsModerationTab";
import AdminGdprRequestsTab from "./admin/AdminGdprRequestsTab";
import AdminIntelligenceApiTab from "./admin/AdminIntelligenceApiTab";
import AdminAlertToastContainer from "./AdminAlertToastContainer";
import AdminAlertThresholdsModal from "./AdminAlertThresholdsModal";
import { SiteVisitAdminAnalyticsCard } from "./SiteVisitAdminAnalyticsCard";
import { AdminSupplyNetworkTab } from "./admin/AdminSupplyNetworkTab";
import { AdminQuickFillPillsCard } from "./admin/AdminQuickFillPillsCard";
import { AdminEntityTreeModal, type AdminTreeTarget } from "./admin/AdminEntityTreeModal";
import { RegionalLaunchControlsPanel } from "./admin/RegionalLaunchControlsPanel";
import { extractCanonicalPortfolioMedia } from "@/src/lib/profileOfferingsAndBadges";
import { startAdminThresholdBreachListener, ActiveBreachAlert } from "../services/adminAlertThresholdService";
import {  
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, 
  ResponsiveContainer, AreaChart, Area, BarChart, Bar,
  Cell, PieChart as RePieChart, Pie
} from "recharts";

import { getPlatformHealthInsights, PlatformHealthInsights, generateBroadcastDraft, summarizeDisputeChat, analyzeFraudRisk, RiskAlert, analyzeDocument, suggestNewCategories, CategorySuggestion, getAiModelRecommendations, AiModelRecommendation } from "../services/gemini";
import { normalizeTraderTier } from "../services/stripeIntegrationService";
import {
  DEFAULT_DOCUMENT_GRACE_PERIOD_DAYS,
  DEFAULT_PROVISIONAL_MAX_QUOTES,
  evaluateTraderDocumentCompliance,
} from "@/src/lib/traderCompliance";
import { isServiceProviderProfile } from "@/src/lib/accountRoles";
import { useAdminCapabilities } from "@/src/lib/adminCapabilities";
import {
  ADMIN_PERMISSION_CATALOG,
  ALL_ADMIN_PORTALS,
  STAFF_ROLE_PRESETS,
  type AdminPortalScope,
} from "@/src/lib/adminRbacPolicy";
import {
  DEFAULT_FULL_BETA_CONFIG,
  DEFAULT_LAUNCH_GROWTH_CONFIG,
  getPromoCountdownInfo,
  resolveEffectiveMonetizationPolicy,
  sanitizeLaunchGrowthConfig,
  type MonetizationMode,
} from "@/src/lib/monetizationMode";
import {
  BOM_PROFILE_CONFIGS,
  type BomProfileType,
  resolveCategoryBomProfile,
} from "@/src/lib/bomCategoryProfiles";

const VALID_ADMIN_TABS = [
  "users", "jobs", "disputes", "logs", "team", "broadcast", "analytics",
  "settings", "verifications", "insights", "risk", "trends", "categories",
  "security", "guest_jobs", "monetization", "advertising", "affiliates",
  "ai_agents", "ai_intelligence", "sentinel_analytics", "subscriptions", "reconciliation",
  "ops_health", "reviews", "gdpr", "supply_network"
] as const;

type AdminTabId = (typeof VALID_ADMIN_TABS)[number];

export default function AnyTraderAdmin() {
  const { user, profile } = useAuth();
  const {
    tier: adminTier,
    isReadOnly: isReadOnlyAdmin,
    canMutate: canMutateAdmin,
    canSuperAdmin,
    label: adminTierLabel,
    assignedLocation,
    canAccessPortal,
    canViewAnyTraderTab,
  } = useAdminCapabilities();
  const { categories } = useCategories();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const permittedAdminTabs = VALID_ADMIN_TABS.filter((t) => canViewAnyTraderTab(t));
  const fallbackPermittedTab: AdminTabId = permittedAdminTabs[0] || "users";

  const tabFromUrl = searchParams.get("tab") as AdminTabId | null;
  const initialTab: AdminTabId =
    tabFromUrl &&
    (VALID_ADMIN_TABS as readonly string[]).includes(tabFromUrl) &&
    canViewAnyTraderTab(tabFromUrl)
      ? tabFromUrl
      : fallbackPermittedTab;

  const [activeTab, setActiveTab] = useState<AdminTabId>(initialTab);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    const validTab: AdminTabId =
      tabFromUrl &&
      (VALID_ADMIN_TABS as readonly string[]).includes(tabFromUrl) &&
      canViewAnyTraderTab(tabFromUrl)
        ? tabFromUrl
        : fallbackPermittedTab;
    if (validTab !== activeTab) {
      setActiveTab(validTab);
      setFilter(validTab === "jobs" ? "emergency" : "all");
    }
  }, [tabFromUrl, fallbackPermittedTab, canViewAnyTraderTab]);

  const handleTabChange = (tab: string) => {
    if (!canViewAnyTraderTab(tab)) {
      toast.error("Your staff role does not include access to that section.");
      return;
    }
    setActiveTab(tab as any);
    setSearchParams({ tab });
    setIsUsersExpanded(false);
    setIsJobsExpanded(false);
    setSelectedUserIds([]);
    setFilter(tab === "jobs" ? "emergency" : "all");
  };

  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [disputedJobs, setDisputedJobs] = useState<any[]>([]);
  const [kycPendingUsers, setKycPendingUsers] = useState<any[]>([]);
  const [videoKycUsers, setVideoKycUsers] = useState<any[]>([]);
  const [accurateCounts, setAccurateCounts] = useState<{ totalUsers: number | null; totalJobs: number | null }>({ totalUsers: null, totalJobs: null });
  const [disputeNotes, setDisputeNotes] = useState<Record<string, string>>({});
  const [resolvingDisputeId, setResolvingDisputeId] = useState<string | null>(null);
  const [reviewingVideoUid, setReviewingVideoUid] = useState<string | null>(null);
  const [videoRejectionReasons, setVideoRejectionReasons] = useState<Record<string, string>>({});
  const [overridingProvisionalUid, setOverridingProvisionalUid] = useState<string | null>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [usersPageSize, setUsersPageSize] = useState(50);
  const [jobsPageSize, setJobsPageSize] = useState(50);
  const [logsPageSize, setLogsPageSize] = useState(50);
  const [lastUsersCursor, setLastUsersCursor] = useState<any>(null);
  const [lastJobsCursor, setLastJobsCursor] = useState<any>(null);
  const [hasMoreUsers, setHasMoreUsers] = useState(false);
  const [hasMoreJobs, setHasMoreJobs] = useState(false);
  const [invitations, setInvitations] = useState<any[]>([]);
  const [broadcasts, setBroadcasts] = useState<any[]>([]);
  const [reviews, setReviews] = useState<any[]>([]);
  const [searchLogs, setSearchLogs] = useState<any[]>([]);
  const [platformConfig, setPlatformConfig] = useState<any>(null);
  const [aiRecommendations, setAiRecommendations] = useState<AiModelRecommendation[]>([]);
  const [isGeneratingAiRecs, setIsGeneratingAiRecs] = useState(false);
  const [showAiRecsModal, setShowAiRecsModal] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [filter, setFilter] = useState(initialTab === "jobs" ? "emergency" : "all");
  const [isUsersExpanded, setIsUsersExpanded] = useState(false);
  const [isJobsExpanded, setIsJobsExpanded] = useState(false);
  const [isDisputesExpanded, setIsDisputesExpanded] = useState(false);
  const [isLogsExpanded, setIsLogsExpanded] = useState(false);
  const [isSubscribersExpanded, setIsSubscribersExpanded] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [showGuestDeleteModal, setShowGuestDeleteModal] = useState(false);
  const [showFlushLogsModal, setShowFlushLogsModal] = useState(false);

  // Settings State
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [tempConfig, setTempConfig] = useState<any>(null);
  const [showMaintenanceConfirm, setShowMaintenanceConfirm] = useState(false);
  const [editingTiers, setEditingTiers] = useState<number[]>([]);
  const [deleteTierConfirm, setDeleteTierConfirm] = useState<number | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [showPaywallConfirm, setShowPaywallConfirm] = useState(false);
  const [pendingMonetizationMode, setPendingMonetizationMode] = useState<MonetizationMode | null>(null);
  const [supplyNetworkBadgeCount, setSupplyNetworkBadgeCount] = useState(0);
  const [portfolioModerationUser, setPortfolioModerationUser] = useState<any | null>(null);
  const [removingPortfolioUrl, setRemovingPortfolioUrl] = useState<string | null>(null);
  const [isResettingAiSpend, setIsResettingAiSpend] = useState(false);
  const [showEntityTreeModal, setShowEntityTreeModal] = useState(false);
  const [entityTreeTarget, setEntityTreeTarget] = useState<AdminTreeTarget | null>(null);

  // Broadcast Form State
  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [broadcastTitle, setBroadcastTitle] = useState("");
  const [broadcastContent, setBroadcastContent] = useState("");
  const [broadcastType, setBroadcastType] = useState<"announcement" | "offer" | "greeting" | "update">("announcement");
  const [broadcastSegments, setBroadcastSegments] = useState<string[]>(["homeowners", "tradespeople"]);
  const [broadcastTrades, setBroadcastTrades] = useState<string[]>([]);
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const [isDraftingBroadcast, setIsDraftingBroadcast] = useState(false);

  // Invitation Form & Live Staff Access State
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [invitePermissions, setInvitePermissions] = useState<string[]>(["view_analytics"]);
  const [invitePortals, setInvitePortals] = useState<AdminPortalScope[]>(["anytrader"]);
  const [inviteLocation, setInviteLocation] = useState("");
  const [inviteRole, setInviteRole] = useState<"admin" | "ecosystem_manager">("admin");
  const [isInviting, setIsInviting] = useState(false);
  const [adminDocsById, setAdminDocsById] = useState<Record<string, any>>({});
  const [editingStaffMember, setEditingStaffMember] = useState<any | null>(null);
  const [editStaffPortals, setEditStaffPortals] = useState<AdminPortalScope[]>(["anytrader"]);
  const [editStaffPermissions, setEditStaffPermissions] = useState<string[]>([]);
  const [editStaffLocation, setEditStaffLocation] = useState("");
  const [editStaffRole, setEditStaffRole] = useState<"admin" | "ecosystem_manager">("admin");
  const [isSavingStaffAccess, setIsSavingStaffAccess] = useState(false);
  const [staffToRevoke, setStaffToRevoke] = useState<any | null>(null);
  const [isRevokingStaff, setIsRevokingStaff] = useState(false);
  const [newPostcode, setNewPostcode] = useState("");

  // AI Insights State
  const [platformInsights, setPlatformInsights] = useState<PlatformHealthInsights | null>(null);
  const [isFetchingInsights, setIsFetchingInsights] = useState(false);

  // AI Dispute Summarizer State
  const [disputeSummaries, setDisputeSummaries] = useState<Record<string, { summary: string; timeline: string[]; faultAnalysis: string }>>({});
  const [isSummarizingDispute, setIsSummarizingDispute] = useState<Record<string, boolean>>({});

  // AI Fraud & Risk Monitor State
  const [riskAlerts, setRiskAlerts] = useState<RiskAlert[]>([]);
  const [securityAlerts, setSecurityAlerts] = useState<any[]>([]);
  const [activeBreachToasts, setActiveBreachToasts] = useState<ActiveBreachAlert[]>([]);
  const [showThresholdModal, setShowThresholdModal] = useState(false);
  const [isAnalyzingRisk, setIsAnalyzingRisk] = useState(false);
  const [lastRiskAnalysis, setLastRiskAnalysis] = useState<Date | null>(null);

  // AI Smart KYC State
  const [isAnalyzingDoc, setIsAnalyzingDoc] = useState<Record<string, boolean>>({});

  // AI Category Trends State
  const [categorySuggestions, setCategorySuggestions] = useState<CategorySuggestion[]>([]);
  const [isGeneratingCategories, setIsGeneratingCategories] = useState(false);
  const [lastCategoryAnalysis, setLastCategoryAnalysis] = useState<Date | null>(null);

  // API Key Management State
  const [platformSecrets, setPlatformSecrets] = useState<any>(null);
  const [isSavingSecrets, setIsSavingSecrets] = useState(false);
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [editingKey, setEditingKey] = useState<{ id: string, label: string, value: string } | null>(null);

  // Category Management State
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [editingCategory, setEditingCategory] = useState<any>(null);
  const [catName, setCatName] = useState("");
  const [catIcon, setCatIcon] = useState("");
  const [catSubcategories, setCatSubcategories] = useState<string[]>([]);
  const [catBomProfile, setCatBomProfile] = useState<BomProfileType>("construction_supply");
  const [newSubcategory, setNewSubcategory] = useState("");
  const [isSavingCategory, setIsSavingCategory] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string, name: string } | null>(null);
  const [showSyncConfirm, setShowSyncConfirm] = useState(false);
  const [deleteSubcategoryConfirm, setDeleteSubcategoryConfirm] = useState<number | null>(null);
  const [syncConfirmText, setSyncConfirmText] = useState("");
  const [expandedCategories, setExpandedCategories] = useState<string[]>([]);

  // App Update State
  const [showAdminUpdatePreviewModal, setShowAdminUpdatePreviewModal] = useState(false);

  // Feature Search Logic
  const [featureSearchTerm, setFeatureSearchTerm] = useState("");

  // Export State
  const [exportRole, setExportRole] = useState("homeowner");
  const [exportCategory, setExportCategory] = useState("Plumbing");

  // Verification Queue Document Review State
  const [rejectingDoc, setRejectingDoc] = useState<{ userId: string; docType: string; reason: string } | null>(null);
  const [reviewingDocKey, setReviewingDocKey] = useState<string | null>(null);

  const ADMIN_FEATURES = [
    { title: "App Version & OTA Update Prompt", tab: "settings", elementId: "app-update-control", keywords: ["ota", "version", "update prompt", "release notes", "force update", "store url", "app store", "play store"], icon: <Sparkles className="w-4 h-4" /> },
    { title: "User Management", tab: "users", keywords: ["people", "homeowner", "trader", "delete", "suspend"], icon: <Users className="w-4 h-4" /> },
    { title: "Job Oversight", tab: "jobs", keywords: ["projects", "status", "cancel", "refund"], icon: <Briefcase className="w-4 h-4" /> },
    { title: "Dispute Mediation", tab: "disputes", keywords: ["trouble", "argument", "refund", "court"], icon: <AlertTriangle className="w-4 h-4" /> },
    { title: "Administrative Staff", tab: "team", keywords: ["admin", "invites", "permissions", "team"], icon: <Shield className="w-4 h-4" /> },
    { title: "Verification & KYC", tab: "verifications", keywords: ["docs", "id check", "license", "approve"], icon: <CheckCircle2 className="w-4 h-4" /> },
    { title: "Platform Broadcasts", tab: "broadcast", keywords: ["push", "email", "notify all", "marketing"], icon: <Megaphone className="w-4 h-4" /> },
    { title: "System Configuration", tab: "settings", keywords: ["configs", "setup", "toggle", "maintenance"], icon: <Settings className="w-4 h-4" /> },
    { title: "Category Management", tab: "categories", keywords: ["trades", "specialties", "tags"], icon: <Tags className="w-4 h-4" /> },
    { title: "Audit & Logs", tab: "logs", keywords: ["history", "actions", "security", "who did what"], icon: <FileText className="w-4 h-4" /> },
    { title: "Security & API Keys", tab: "security", keywords: ["gemini", "stripe", "secrets", "env"], icon: <Key className="w-4 h-4" /> },
    { title: "Growth Stats", tab: "analytics", keywords: ["data", "report", "revenue", "charts"], icon: <BarChart3 className="w-4 h-4" /> },
    { title: "Financial Reconciliation (FIN-05)", tab: "reconciliation", keywords: ["reconcile", "ledger", "stripe", "escrow", "payout", "dispute", "audit"], icon: <ShieldCheck className="w-4 h-4" /> },
    { title: "Monetization Mode & Launch Shield", tab: "monetization", elementId: "monetization-control", keywords: ["paywall", "beta", "free", "charging", "launch", "growth", "cost shield", "0%"], icon: <DollarSign className="w-4 h-4" /> },
    { title: "Supply Network & Partner Merchants", tab: "supply_network", keywords: ["bom", "merchants", "suppliers", "rfq", "payouts", "disputes", "commission"], icon: <Store className="w-4 h-4" /> },
    { title: "Daily Top-6 Quick-Fill Job Pills", tab: "settings", elementId: "quick-fill-pills-control", keywords: ["pills", "quick fill", "trending", "voice", "post job", "emergency", "seasonal"], icon: <Sparkles className="w-4 h-4" /> },
    { title: "Maintenance Mode", tab: "settings", elementId: "maintenance-control", keywords: ["offline", "killswitch", "update"], icon: <Lock className="w-4 h-4" /> },
    { title: "Scheduled Maintenance", tab: "settings", elementId: "scheduled-maintenance", keywords: ["banner", "warning", "timer"], icon: <Calendar className="w-4 h-4" /> },
    { title: "Subscription Tiers & Pricing", tab: "monetization", keywords: ["pricing", "fees", "silver", "gold", "tiers"], icon: <CreditCard className="w-4 h-4" /> },
    { title: "AI Monthly Spend & Reset", tab: "settings", elementId: "ai-budget-control", keywords: ["ai budget", "gemini spend", "reset spend", "monthly cap"], icon: <Cpu className="w-4 h-4" /> },
    { title: "Trust & Fairness Engine", tab: "settings", elementId: "fairness-engine", keywords: ["complainer", "newcomer", "boost"], icon: <ShieldCheck className="w-4 h-4" /> },
    { title: "Export All Users", tab: "settings", elementId: "quick-actions", keywords: ["csv", "download", "backup"], icon: <FileText className="w-4 h-4" /> },
    { title: "Flush Audit Logs", tab: "settings", elementId: "quick-actions", keywords: ["delete logs", "purge", "clear history"], icon: <Trash2 className="w-4 h-4" /> },
    { title: "Platform Health (AI)", tab: "insights", keywords: ["gemini", "smart", "advice"], icon: <Sparkles className="w-4 h-4" /> },
    { title: "Risk Monitor (AI)", tab: "risk", keywords: ["fraud", "suspicious", "safety"], icon: <ShieldAlert className="w-4 h-4" /> },
    { title: "Category Trends (AI)", tab: "trends", keywords: ["suggestions", "demand", "new trades", "search logs"], icon: <TrendingUp className="w-4 h-4" /> },
    { title: "Guest Job Control", tab: "guest_jobs", keywords: ["unregistered", "anonymous"], icon: <Ghost className="w-4 h-4" /> },
    { title: "Reviews Moderation", tab: "reviews", keywords: ["ratings", "hide", "delete", "spam", "feedback"], icon: <Star className="w-4 h-4" /> },
    { title: "GDPR & Privacy Requests", tab: "gdpr", keywords: ["erasure", "export", "compliance", "art 17", "data subject"], icon: <FileCheck2 className="w-4 h-4" /> },
    { title: "AI Training & Partner APIs", tab: "ai_intelligence", keywords: ["api keys", "partner", "third party", "auto train", "bot", "dataset", "consent", "revocation", "kill switch"], icon: <Cpu className="w-4 h-4" /> },
    { title: "Production Audit & Projection Sync", tab: "security", keywords: ["preflight", "resync", "config history", "projections", "audit"], icon: <Database className="w-4 h-4" /> },
  ];

  const filteredFeatures = featureSearchTerm.trim() === "" 
    ? [] 
    : ADMIN_FEATURES.filter(f => 
        canViewAnyTraderTab(f.tab) && (
          f.title.toLowerCase().includes(featureSearchTerm.toLowerCase()) || 
          f.keywords.some(k => k.toLowerCase().includes(featureSearchTerm.toLowerCase()))
        )
      ).slice(0, 5);

  const navigateToFeature = (feature: any) => {
    if (!canViewAnyTraderTab(feature.tab)) return;
    handleTabChange(feature.tab);
    setFeatureSearchTerm("");
    
    if (feature.elementId) {
      setTimeout(() => {
        document.getElementById(feature.elementId)?.scrollIntoView({ behavior: 'smooth' });
        // Flash effect
        const el = document.getElementById(feature.elementId);
        if (el) {
          el.classList.add('ring-4', 'ring-blue-500', 'ring-offset-4');
          setTimeout(() => el.classList.remove('ring-4', 'ring-blue-500', 'ring-offset-4'), 2000);
        }
      }, 300);
    }
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        document.getElementById('admin-global-search')?.focus();
      }
      if (e.key === 'Escape') {
        setFeatureSearchTerm("");
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const PERMISSIONS = [
    { id: "manage_users", label: "Manage Users", description: "Verify tradespeople and delete accounts" },
    { id: "manage_jobs", label: "Manage Jobs", description: "Edit job details and statuses" },
    { id: "manage_disputes", label: "Manage Disputes", description: "Mediate and resolve job disputes" },
    { id: "view_logs", label: "View Audit Logs", description: "Access platform activity history" },
    { id: "manage_team", label: "Manage Team", description: "Invite and manage other staff members" }
  ];

  // AT-ADMIN-CTRL-05: Bounded, paginated queries for users, jobs, logs, and invitations (no unbounded full-collection listeners)
  const handleLoadMoreUsers = async () => {
    if (!lastUsersCursor) return;
    try {
      const nextSnap = await getDocs(
        query(collection(db, "users"), startAfter(lastUsersCursor), limit(50))
      );
      if (!nextSnap.empty) {
        const nextRows = nextSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setUsers((prev) => {
          const seen = new Set(prev.map((u) => u.id));
          return [...prev, ...nextRows.filter((u) => !seen.has(u.id))];
        });
        setLastUsersCursor(nextSnap.docs[nextSnap.docs.length - 1]);
        setHasMoreUsers(nextSnap.docs.length === 50);
      } else {
        setHasMoreUsers(false);
      }
    } catch (error) {
      handleGlobalFirestoreError(error, OperationType.GET, "users");
    }
  };

  const handleLoadMoreJobs = async () => {
    if (!lastJobsCursor) return;
    try {
      const nextSnap = await getDocs(
        query(collection(db, "jobs"), startAfter(lastJobsCursor), limit(50))
      );
      if (!nextSnap.empty) {
        const nextRows = nextSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setJobs((prev) => {
          const seen = new Set(prev.map((j) => j.id));
          return [...prev, ...nextRows.filter((j) => !seen.has(j.id))];
        });
        setLastJobsCursor(nextSnap.docs[nextSnap.docs.length - 1]);
        setHasMoreJobs(nextSnap.docs.length === 50);
      } else {
        setHasMoreJobs(false);
      }
    } catch (error) {
      handleGlobalFirestoreError(error, OperationType.GET, "jobs");
    }
  };

  useEffect(() => {
    if (profile?.role !== "admin") return;

    const unsubUsers = onSnapshot(
      query(collection(db, "users"), limit(usersPageSize)),
      (snapshot) => {
        setUsers(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
        setLastUsersCursor(snapshot.docs[snapshot.docs.length - 1] || null);
        setHasMoreUsers(snapshot.docs.length >= usersPageSize);
      },
      (error) => handleGlobalFirestoreError(error, OperationType.GET, "users")
    );

    const unsubJobs = onSnapshot(
      query(collection(db, "jobs"), limit(jobsPageSize)),
      (snapshot) => {
        setJobs(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
        setLastJobsCursor(snapshot.docs[snapshot.docs.length - 1] || null);
        setHasMoreJobs(snapshot.docs.length >= jobsPageSize);
      },
      (error) => handleGlobalFirestoreError(error, OperationType.GET, "jobs")
    );

    // Dedicated unfiltered live listeners so KYC, Video KYC, and Disputes never hide beyond the 50-doc page cap
    const unsubDisputedJobs = onSnapshot(
      query(collection(db, "jobs"), where("status", "==", "disputed"), limit(100)),
      (snapshot) => {
        setDisputedJobs(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
      },
      (error) => handleGlobalFirestoreError(error, OperationType.GET, "jobs(disputed)")
    );

    const unsubKycPending = onSnapshot(
      query(collection(db, "users"), where("verificationStatus", "in", ["pending", "provisional"]), limit(100)),
      (snapshot) => {
        setKycPendingUsers(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
      },
      (error) => handleGlobalFirestoreError(error, OperationType.GET, "users(kyc_pending)")
    );

    const unsubVideoKyc = onSnapshot(
      query(collection(db, "users"), where("videoVerificationStatus", "==", "pending"), limit(100)),
      (snapshot) => {
        setVideoKycUsers(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
      },
      (error) => handleGlobalFirestoreError(error, OperationType.GET, "users(video_kyc)")
    );

    // Exact aggregate counts for top KPI cards (non-blocking fallback to loaded arrays)
    Promise.all([
      getCountFromServer(collection(db, "users")).then((s) => s.data().count).catch(() => null),
      getCountFromServer(collection(db, "jobs")).then((s) => s.data().count).catch(() => null),
    ]).then(([totalUsers, totalJobs]) => {
      setAccurateCounts({ totalUsers, totalJobs });
    }).catch(() => {});

    const unsubLogs = onSnapshot(
      query(collection(db, "audit_logs"), orderBy("createdAt", "desc"), limit(logsPageSize)), 
      (snapshot) => {
        setLogs(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      },
      (error) => handleGlobalFirestoreError(error, OperationType.GET, "audit_logs")
    );

    const unsubInvites = onSnapshot(
      query(collection(db, "invitations"), limit(50)),
      (snapshot) => {
        setInvitations(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      },
      (error) => handleGlobalFirestoreError(error, OperationType.GET, "invitations")
    );

    const unsubAdmins = onSnapshot(
      query(collection(db, "admins"), limit(100)),
      (snapshot) => {
        const mapped: Record<string, any> = {};
        snapshot.docs.forEach((d) => {
          mapped[d.id] = { id: d.id, ...d.data() };
        });
        setAdminDocsById(mapped);
      },
      () => {
        // Non-super-admins may only read their own admins/{uid} doc; ignore list permission errors safely
      }
    );

    const unsubBroadcasts = onSnapshot(
      query(collection(db, "broadcasts"), orderBy("createdAt", "desc"), limit(20)), 
      (snapshot) => {
        setBroadcasts(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      },
      (error) => handleGlobalFirestoreError(error, OperationType.GET, "broadcasts")
    );

    const unsubReviews = onSnapshot(query(collection(db, "reviews"), limit(100)), (snapshot) => {
      setReviews(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => handleGlobalFirestoreError(error, OperationType.GET, "reviews"));

    const unsubSearchLogs = onSnapshot(query(collection(db, "search_logs"), limit(100)), (snapshot) => {
      setSearchLogs(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => handleGlobalFirestoreError(error, OperationType.GET, "search_logs"));

    const unsubSecurityAlerts = onSnapshot(
      query(collection(db, "security_alerts"), limit(100)),
      (snapshot) => {
        setSecurityAlerts(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      },
      (error) => handleGlobalFirestoreError(error, OperationType.GET, "security_alerts")
    );

    // Mount real-time threshold breach listener (triggers Toast & Email notifications on activity spikes)
    const unsubThresholdBreaches = startAdminThresholdBreachListener((breach) => {
      setActiveBreachToasts(prev => [breach, ...prev.filter(b => b.id !== breach.id)]);
    });

    // H-01: API secrets are managed server-side in .env; do not read or write secrets to Firestore
    setPlatformSecrets({
      geminiApiKey: "env_configured",
      stripeSecretKey: "env_configured",
      sendgridApiKey: "env_configured",
      twilioApiKey: "env_configured"
    });

    const unsubConfig = onSnapshot(doc(db, "platform_config", "global"), (doc) => {
      if (doc.exists()) {
        const data = doc.data();
        setPlatformConfig(data);
        setTempConfig(data);
      } else {
        // Initialize default config if it doesn't exist
        const defaultConfig = {
          maintenanceMode: false,
          paywallEnabled: true,
          scheduledMaintenance: {
            enabled: false,
            time: "",
            message: "Scheduled maintenance will occur on [Date] at [Time]. The platform will be temporarily offline."
          },
          feeTiers: [
            { name: "Free Explorer", price: 0, maxQuotes: 5, maxAcceptedQuotes: 2, commission: 5, leadFee: 0, shopDiscount: 0, limitPeriod: "monthly", description: "Start risk-free. 5% Platform Commission. Standard Visibility.", includesRecommendation: false },
            { name: "Silver Professional", price: 19.99, maxQuotes: 30, maxAcceptedQuotes: 10, commission: 3.5, leadFee: 0, shopDiscount: 5, limitPeriod: "monthly", description: "For active tradespeople. 3.5% Platform Commission. Priority Alerts.", includesRecommendation: false },
            { name: "Gold Elite", price: 49.99, maxQuotes: 9999, maxAcceptedQuotes: 9999, commission: 2.5, leadFee: 0, shopDiscount: 10, limitPeriod: "monthly", description: "Top professional tier. 2.5% Commission. Verified placement & AI tools.", includesRecommendation: true },
            { name: "Platinum Enterprise", price: 99.99, maxQuotes: 9999, maxAcceptedQuotes: 9999, commission: 1.5, leadFee: 0, shopDiscount: 15, limitPeriod: "monthly", description: "Enterprise scale. 1.5% Commission. Multi-seat dispatch.", includesRecommendation: true }
          ],
          paidAddons: {
            exclusiveLeads: {
              enabled: true,
              price: 29.00,
              earlyAccessMinutes: 30,
              description: "Exclusive leads add-on with 30-min priority notifications"
            },
            verifiedVideoPro: {
              enabled: true,
              monthlyPrice: 15.00,
              annualPrice: 144.00,
              matchScoreBonus: 35,
              description: "Verified Video Pro credential badge, priority quotes & +35 match score points"
            },
            emergencyBoost: {
              enabled: true,
              price: 4.99,
              durationHours: 4,
              maxRecipients: 40,
              extraRadiusMiles: 10,
              description: "Top-of-feed 4-hour emergency pin, expanded local radius & immediate SMS + push alerts"
            },
            instantMatch: {
              enabled: true,
              price: 9.99,
              slaMinutes: 15,
              description: "Live 60s sequential 1-to-1 SMS & push dispatch to available emergency pros with automatic refund & fallback"
            },
            milestoneEscrow: {
              enabled: true,
              homeownerMediationStake: 25.00,
              traderMediationStake: 25.00,
              description: "Stripe Connect milestone stage payments & dispute mediation staking"
            },
            appointments: {
              enabled: true,
              price: 9.99,
              description: "Real-time customer appointment booking & calendar slots"
            }
          },
          businessTiers: [
            { name: "Standard Homeowner", price: 0, jobPostsLimit: 9999, limitPeriod: "lifetime", description: "Free for individual homeowners" },
            { name: "Premium Landlord", price: 19, jobPostsLimit: 50, limitPeriod: "monthly", description: "Asset tracking, CP12/EICR alerts and priority support" },
            { name: "Business Professional", price: 125, jobPostsLimit: 200, limitPeriod: "monthly", description: "For active management firms & teams" },
            { name: "Enterprise Powerhouse", price: 595, jobPostsLimit: 9999, limitPeriod: "monthly", description: "Unlimited scale for large enterprises" }
          ]
        };
        setPlatformConfig(defaultConfig);
        setTempConfig(defaultConfig);
      }
    }, (error) => handleGlobalFirestoreError(error, OperationType.GET, "platform_config/global"));

    setLoading(false);

    return () => {
      unsubUsers();
      unsubJobs();
      unsubDisputedJobs();
      unsubKycPending();
      unsubVideoKyc();
      unsubLogs();
      unsubInvites();
      unsubAdmins();
      unsubBroadcasts();
      unsubReviews();
      unsubSearchLogs();
      unsubSecurityAlerts();
      unsubThresholdBreaches();
      unsubConfig();
    };
  }, [profile, usersPageSize, jobsPageSize, logsPageSize]);

  useEffect(() => {
    if (activeTab === "insights" && !platformInsights && !isFetchingInsights && users.length > 0) {
      fetchInsights();
    }
  }, [activeTab, users.length]);

  const fetchInsights = async () => {
    setIsFetchingInsights(true);
    try {
      const disputesCount = jobs.filter(j => j.status === "disputed").length;
      const insights = await getPlatformHealthInsights(
        users.length,
        jobs.length,
        disputesCount,
        logs
      );
      setPlatformInsights(insights);
    } catch (err) {
      console.error("Error fetching AI insights:", err);
    } finally {
      setIsFetchingInsights(false);
    }
  };

  const handleApproveDoc = async (userId: string, docType: string) => {
    const key = `${userId}_${docType}`;
    setReviewingDocKey(key);
    try {
      const idToken = await user?.getIdToken();
      if (!idToken) {
        throw new Error("Admin authentication required to review documents.");
      }

      const res = await fetch(`/api/admin/traders/${encodeURIComponent(userId)}/documents/review`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ docType, decision: "approved" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Failed to approve document (${res.status})`);
      }

      if (rejectingDoc?.userId === userId && rejectingDoc?.docType === docType) {
        setRejectingDoc(null);
      }
      showToast(
        data.allApproved ? "Trader Verified" : "Document Approved",
        data.allApproved
          ? `${docType} approved and trader account promoted to Verified.`
          : `${docType} approved. Remaining documents still pending review.`,
        "success"
      );
    } catch (err: any) {
      console.error("Approve document error:", err);
      showToast("Error", err?.message || "Failed to approve document.", "error");
    } finally {
      setReviewingDocKey(null);
    }
  };

  const handleRejectDoc = async (userId: string, docType: string, reason: string) => {
    const cleanReason = reason.trim();
    if (!cleanReason) {
      showToast("Reason Required", "Please enter a clear rejection reason for the trader.", "error");
      return;
    }
    const key = `${userId}_${docType}`;
    setReviewingDocKey(key);
    try {
      const idToken = await user?.getIdToken();
      if (!idToken) {
        throw new Error("Admin authentication required to review documents.");
      }

      const res = await fetch(`/api/admin/traders/${encodeURIComponent(userId)}/documents/review`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ docType, decision: "rejected", reason: cleanReason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Failed to reject document (${res.status})`);
      }

      setRejectingDoc(null);
      showToast("Document Rejected", `${docType} rejected and trader notified.`, "success");
    } catch (err: any) {
      console.error("Reject document error:", err);
      showToast("Error", err?.message || "Failed to reject document.", "error");
    } finally {
      setReviewingDocKey(null);
    }
  };

  useEffect(() => {
    if (platformConfig?.maintenanceMode && platformConfig.maintenanceModeStartedAt) {
      const startedAt = new Date(platformConfig.maintenanceModeStartedAt.seconds * 1000);
      const now = new Date();
      const diffHours = Math.floor((now.getTime() - startedAt.getTime()) / (1000 * 60 * 60));
      
      if (diffHours >= 1) {
        showToast(
          "Maintenance Reminder", 
          `Platform has been offline for ${diffHours} hour${diffHours > 1 ? "s" : ""}. Remember to bring it back online once work is complete.`,
          "error"
        );
      }
    }
  }, [platformConfig?.maintenanceMode, activeTab]);

  const handleToggleMaintenance = () => {
    setShowMaintenanceConfirm(true);
  };

  const confirmToggleMaintenance = async () => {
    const newStatus = !tempConfig.maintenanceMode;
    const updatedConfig = {
      ...tempConfig,
      maintenanceMode: newStatus,
      maintenanceModeStartedAt: newStatus ? serverTimestamp() : null,
      maintenanceModeUpdatedBy: profile?.name || user?.email || "Admin"
    };
    
    setTempConfig(updatedConfig);
    setShowMaintenanceConfirm(false);
    
    try {
      const idToken = user ? await user.getIdToken() : "";
      if (!idToken) {
        throw new Error("Admin authentication required to toggle maintenance mode.");
      }
      const res = await fetch("/api/admin/maintenance", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ maintenanceMode: newStatus }),
      });
      const resData = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(resData?.error || `Failed to update maintenance mode (${res.status})`);
      }
      showToast("System Updated", `Maintenance mode is now ${newStatus ? "ON" : "OFF"}`, newStatus ? "error" : "success");
    } catch (err: any) {
      console.error("Error saving maintenance status:", err);
      setTempConfig((prev: any) => ({ ...prev, maintenanceMode: !newStatus }));
      showToast("Error", err?.message || "Failed to update maintenance status", "error");
    }
  };

  const handleRequestMonetizationMode = (targetMode: MonetizationMode) => {
    if (!canSuperAdmin) {
      showToast("Permission Required", "Super Admin permissions are required to change platform monetization mode.", "error");
      return;
    }
    setPendingMonetizationMode(targetMode);
    setShowPaywallConfirm(true);
  };

  const updateLaunchGrowthField = (field: string, value: any) => {
    const activePolicy = resolveEffectiveMonetizationPolicy(tempConfig);
    setTempConfig((prev: any) => ({
      ...prev,
      launchGrowthConfig: {
        ...activePolicy.launchConfig,
        ...(prev?.launchGrowthConfig || {}),
        [field]: value,
      },
    }));
    setHasUnsavedChanges(true);
  };

  const confirmTogglePaywall = async () => {
    const currentPolicy = resolveEffectiveMonetizationPolicy(tempConfig);
    const targetMode: MonetizationMode =
      pendingMonetizationMode ||
      (currentPolicy.mode === "live" ? "launch_growth" : "live");
    const newPaywallEnabled = targetMode === "live";
    const modeDefaults =
      targetMode === "full_beta" ? DEFAULT_FULL_BETA_CONFIG : DEFAULT_LAUNCH_GROWTH_CONFIG;
    const nextLaunchConfig =
      targetMode === "full_beta"
        ? sanitizeLaunchGrowthConfig(
            {
              ...(tempConfig?.launchGrowthConfig || {}),
              keepCostRecoveryAddonsPaid: false,
            },
            modeDefaults
          )
        : targetMode === "launch_growth"
          ? sanitizeLaunchGrowthConfig(
              {
                ...(tempConfig?.launchGrowthConfig || {}),
                keepCostRecoveryAddonsPaid:
                  tempConfig?.launchGrowthConfig?.keepCostRecoveryAddonsPaid ?? true,
                waivePlatformCommissions:
                  tempConfig?.launchGrowthConfig?.waivePlatformCommissions ?? true,
                waiveSubscriptions:
                  tempConfig?.launchGrowthConfig?.waiveSubscriptions ?? true,
                suppressFreeSmsAlerts:
                  tempConfig?.launchGrowthConfig?.suppressFreeSmsAlerts ?? true,
                fairUseMonthlyJobLimit:
                  tempConfig?.launchGrowthConfig?.fairUseMonthlyJobLimit &&
                  tempConfig.launchGrowthConfig.fairUseMonthlyJobLimit > 0
                    ? tempConfig.launchGrowthConfig.fairUseMonthlyJobLimit
                    : DEFAULT_LAUNCH_GROWTH_CONFIG.fairUseMonthlyJobLimit,
                fairUseMonthlyQuoteLimit:
                  tempConfig?.launchGrowthConfig?.fairUseMonthlyQuoteLimit &&
                  tempConfig.launchGrowthConfig.fairUseMonthlyQuoteLimit > 0
                    ? tempConfig.launchGrowthConfig.fairUseMonthlyQuoteLimit
                    : DEFAULT_LAUNCH_GROWTH_CONFIG.fairUseMonthlyQuoteLimit,
              },
              modeDefaults
            )
          : sanitizeLaunchGrowthConfig(tempConfig?.launchGrowthConfig, DEFAULT_LAUNCH_GROWTH_CONFIG);

    const prevConfigSnapshot = tempConfig;
    const updatedConfig = {
      ...tempConfig,
      monetizationMode: targetMode,
      paywallEnabled: newPaywallEnabled,
      launchGrowthConfig: nextLaunchConfig,
      paywallStatusUpdatedBy: profile?.name || user?.email || "Admin",
    };

    setTempConfig(updatedConfig);
    setShowPaywallConfirm(false);
    setPendingMonetizationMode(null);

    try {
      const idToken = user ? await user.getIdToken() : "";
      const paidAddons = updatedConfig.paidAddons || {
        exclusiveLeads: { enabled: true, price: 29.00, earlyAccessMinutes: 30, description: "Exclusive leads add-on with 30-min priority notifications" },
        verifiedVideoPro: { enabled: true, monthlyPrice: 15.00, annualPrice: 144.00, matchScoreBonus: 35, description: "Verified Video Pro credential badge, priority quotes & +35 match score points" },
        emergencyBoost: { enabled: true, price: 4.99, durationHours: 4, maxRecipients: 40, extraRadiusMiles: 10, description: "Top-of-feed 4-hour emergency pin, expanded local radius & immediate SMS + push alerts" },
        instantMatch: { enabled: true, price: 9.99, slaMinutes: 15, description: "Live 60s sequential 1-to-1 SMS & push dispatch to available emergency pros with automatic refund & fallback" },
        milestoneEscrow: { enabled: true, homeownerMediationStake: 25.00, traderMediationStake: 25.00, description: "Stripe Connect milestone stage payments & dispute mediation staking" },
        appointments: { enabled: true, price: 9.99, description: "Real-time customer appointment booking & calendar slots" },
        siteVisit: { enabled: true, trialDays: 28, trialInvoiceCap: 10, trialSeatLimit: 3, soloPriceGbp: 19.00, proPriceGbp: 39.00, teamPriceGbp: 79.00, soloOverageGbp: 0.75, proOverageGbp: 0.50, teamOverageGbp: 0.40, goldDiscountPct: 25, platinumSoloIncluded: true, platinumDiscountPct: 40 }
      };

      if (!idToken) {
        throw new Error("Admin authentication required to publish monetization status.");
      }
      const res = await fetch("/api/admin/pricing-config/publish", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          tempConfig: updatedConfig,
          feeTiers: updatedConfig.feeTiers || [],
          businessTiers: updatedConfig.businessTiers || [],
          paidAddons,
          commissionCapGbp:
            updatedConfig.commissionCapGbp !== undefined && updatedConfig.commissionCapGbp !== ""
              ? Number(updatedConfig.commissionCapGbp)
              : 250,
        }),
      });
      if (!res.ok) {
        const errPayload = await res.json().catch(() => ({}));
        throw new Error(errPayload?.error || `Failed to publish monetization mode (${res.status})`);
      }

      const modeLabel =
        targetMode === "launch_growth"
          ? "LAUNCH GROWTH MODE (0% core fees + cost shield)"
          : targetMode === "full_beta"
            ? "FULL FREE BETA MODE"
            : "MONETIZATION LIVE";
      await createAuditLog("toggle_paywall", "global", "config", `Switched monetization mode to ${modeLabel}`);
      setHasUnsavedChanges(false);
      showToast(
        targetMode === "launch_growth"
          ? "Launch Growth Mode Active"
          : targetMode === "full_beta"
            ? "Full Free Beta Active"
            : "Monetization Live",
        targetMode === "launch_growth"
          ? "0% platform commission & £0 subscriptions are live with fair-use AI/SMS/job cost shields enabled."
          : targetMode === "full_beta"
            ? "All platform paywalls and paid add-ons are paused for open beta testing."
            : "Standard commission rates, paid tiers, and Stripe Checkout are now live.",
        "success"
      );
    } catch (err: any) {
      console.error("Error saving paywall status:", err);
      setTempConfig(prevConfigSnapshot);
      showToast("Error", err?.message || "Failed to update monetization status", "error");
    }
  };

  const handleSaveSecret = async () => {
    if (!editingKey) return;
    setIsSavingSecrets(true);
    try {
      // H-01: API keys are securely managed server-side via environment variables
      showToast("Security Notice", "API keys are strictly managed server-side via environment variables (.env). Direct browser edits are disabled for H-01 security compliance.", "success");
      setShowKeyModal(false);
      setEditingKey(null);
    } catch (err) {
      console.error(err);
      showToast("Error", "Action not permitted.", "error");
    } finally {
      setIsSavingSecrets(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!canSuperAdmin) {
      showToast("Super Admin Required", "Your admin tier cannot publish global platform configuration.", "error");
      return;
    }
    if (!user || !tempConfig) return;
    
    // Safety check for arrays
    const feeTiers = tempConfig.feeTiers || [];
    const businessTiers = tempConfig.businessTiers || [];

    // Validation
    if (feeTiers.length === 0) {
      showToast("Validation Error", "At least one provider fee tier is required.", "error");
      return;
    }

    for (const tier of feeTiers) {
      if (!tier.name?.trim()) {
        showToast("Validation Error", "All provider tiers must have a name.", "error");
        return;
      }
      const price = parseFloat(String(tier.price));
      if (isNaN(price) || price < 0) {
        showToast("Validation Error", `Invalid price for tier: ${tier.name}`, "error");
        return;
      }
    }

    for (const tier of businessTiers) {
      if (!tier.name?.trim()) {
        showToast("Validation Error", "All business tiers must have a name.", "error");
        return;
      }
      const price = parseFloat(String(tier.price));
      if (isNaN(price) || price < 0) {
        showToast("Validation Error", `Invalid price for business tier: ${tier.name}`, "error");
        return;
      }
    }

    setIsSavingSettings(true);
    try {
      const paidAddons = tempConfig.paidAddons || {
        exclusiveLeads: { enabled: true, price: 29.00, earlyAccessMinutes: 30, description: "Exclusive leads add-on with 30-min priority notifications" },
        verifiedVideoPro: { enabled: true, monthlyPrice: 15.00, annualPrice: 144.00, matchScoreBonus: 35, description: "Verified Video Pro credential badge, priority quotes & +35 match score points" },
        emergencyBoost: { enabled: true, price: 4.99, durationHours: 4, maxRecipients: 40, extraRadiusMiles: 10, description: "Top-of-feed 4-hour emergency pin, expanded local radius & immediate SMS + push alerts" },
        instantMatch: { enabled: true, price: 9.99, slaMinutes: 15, description: "Live 60s sequential 1-to-1 SMS & push dispatch to available emergency pros with automatic refund & fallback" },
        milestoneEscrow: { enabled: true, homeownerMediationStake: 25.00, traderMediationStake: 25.00, description: "Stripe Connect milestone stage payments & dispute mediation staking" },
        appointments: { enabled: true, price: 9.99, description: "Real-time customer appointment booking & calendar slots" },
        siteVisit: { enabled: true, trialDays: 28, trialInvoiceCap: 10, trialSeatLimit: 3, soloPriceGbp: 19.00, proPriceGbp: 39.00, teamPriceGbp: 79.00, soloOverageGbp: 0.75, proOverageGbp: 0.50, teamOverageGbp: 0.40, goldDiscountPct: 25, platinumSoloIncluded: true, platinumDiscountPct: 40 }
      };

      const idToken = await user.getIdToken();
      const res = await fetch("/api/admin/pricing-config/publish", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          tempConfig,
          feeTiers,
          businessTiers,
          paidAddons,
          commissionCapGbp:
            tempConfig.commissionCapGbp !== undefined && tempConfig.commissionCapGbp !== ""
              ? Number(tempConfig.commissionCapGbp)
              : 250,
        }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Atomic config publish failed (${res.status})`);
      }

      setHasUnsavedChanges(false);
      showToast(
        "Success",
        `Settings, tiers, and pricing published atomically (config v${data.configVersion || 1}).`
      );
    } catch (err: any) {
      console.error(err);
      showToast("Error", err?.message || "Failed to publish settings atomically.", "error");
    } finally {
      setIsSavingSettings(false);
    }
  };

  const handleGenerateBroadcastDraft = async () => {
    if (!broadcastTitle) {
      showToast("Title Required", "Please enter a rough idea or topic in the Message Title field first.", "error");
      return;
    }
    setIsDraftingBroadcast(true);
    try {
      const audience = broadcastSegments.join(" and ") + 
        (broadcastTrades.length > 0 ? ` (specifically: ${broadcastTrades.join(", ")})` : "");
      const draft = await generateBroadcastDraft(broadcastTitle, broadcastType, audience);
      setBroadcastContent(draft);
    } catch (err) {
      console.error(err);
      showToast("Draft Failed", "Failed to generate draft. Please try again.", "error");
    } finally {
      setIsDraftingBroadcast(false);
    }
  };

  // AT-ADMIN-CTRL-04: Bounded server-authoritative broadcast fan-out queue with honest delivery receipts
  const handleSendBroadcast = async () => {
    if (!user || !broadcastTitle || !broadcastContent || broadcastSegments.length === 0) return;
    setIsBroadcasting(true);
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("/api/admin/broadcasts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          title: broadcastTitle,
          content: broadcastContent,
          type: broadcastType,
          targetSegments: broadcastSegments,
          targetTrades: broadcastTrades,
          channels: { inApp: true, email: false, sms: false },
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result?.error || "Broadcast dispatch failed");
      }

      setShowBroadcastModal(false);
      setBroadcastTitle("");
      setBroadcastContent("");
      setBroadcastSegments(["homeowners", "tradespeople"]);
      setBroadcastTrades([]);

      const receiptMsg = `Broadcast queued: ${result.sentCount ?? 0} in-app sent, ${result.failedCount ?? 0} failed (matched ${result.totalMatched ?? 0}${result.truncated ? ", batch capped" : ""}).`;
      if ((result.failedCount ?? 0) > 0) {
        toast.warning(receiptMsg);
      } else {
        toast.success(receiptMsg);
      }
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || "Failed to dispatch broadcast");
    } finally {
      setIsBroadcasting(false);
    }
  };

  const handleSendInvite = async () => {
    if (!user || !inviteEmail || invitePermissions.length === 0 || invitePortals.length === 0) return;
    setIsInviting(true);
    try {
      const idToken = await user.getIdToken();
      const effectivePortals: AdminPortalScope[] =
        inviteRole === "ecosystem_manager" ? ["ecosystem"] : invitePortals;
      const res = await fetch("/api/admin/invitations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          email: inviteEmail.trim().toLowerCase(),
          permissions: invitePermissions,
          allowedPortals: effectivePortals,
          assignedLocation: inviteLocation.trim(),
          role: inviteRole,
        }),
      });
      const data = await res.json().catch(() => ({} as any));

      if (!res.ok || !data?.success) {
        showToast(
          "Invitation Delivery Failed",
          data?.error || `Failed to dispatch invitation (${res.status}). Check mail provider settings.`,
          "error"
        );
        return;
      }

      setShowInviteModal(false);
      setInviteEmail("");
      setInvitePermissions(["view_analytics"]);
      setInvitePortals(["anytrader"]);
      setInviteLocation("");
      setInviteRole("admin");
      showToast(
        "Invitation Sent",
        `Secure invitation dispatched to ${data.email} (${effectivePortals.join(", ")}${inviteLocation.trim() ? ` · ${inviteLocation.trim()}` : ""}).`
      );
    } catch (err: any) {
      console.error(err);
      showToast("Invitation Error", err?.message || "Failed to send staff invitation.", "error");
    } finally {
      setIsInviting(false);
    }
  };

  const openEditStaffModal = (staffUser: any) => {
    const adminMeta = adminDocsById[staffUser.id] || {};
    const existingRole: "admin" | "ecosystem_manager" =
      adminMeta.role === "ecosystem_manager" || staffUser.role === "ecosystem_manager"
        ? "ecosystem_manager"
        : "admin";
    const existingPortals: AdminPortalScope[] =
      existingRole === "ecosystem_manager"
        ? ["ecosystem"]
        : Array.isArray(adminMeta.allowedPortals) && adminMeta.allowedPortals.length > 0
          ? adminMeta.allowedPortals
          : Array.isArray(staffUser.allowedPortals) && staffUser.allowedPortals.length > 0
            ? staffUser.allowedPortals
            : ["anytrader"];
    const existingPerms: string[] =
      Array.isArray(adminMeta.permissions) && adminMeta.permissions.length > 0
        ? adminMeta.permissions
        : Array.isArray(staffUser.permissions) && staffUser.permissions.length > 0
          ? staffUser.permissions
          : existingRole === "ecosystem_manager"
            ? ["view_analytics", "manage_ecosystem"]
            : ["view_analytics"];

    setEditingStaffMember(staffUser);
    setEditStaffRole(existingRole);
    setEditStaffPortals(existingPortals);
    setEditStaffPermissions(existingPerms);
    setEditStaffLocation(String(adminMeta.assignedLocation || staffUser.assignedLocation || ""));
  };

  const handleSaveStaffAccess = async () => {
    if (!user || !editingStaffMember) return;
    if (editStaffPortals.length === 0 || editStaffPermissions.length === 0) {
      showToast("Validation Required", "Select at least one portal and one permission.", "error");
      return;
    }
    setIsSavingStaffAccess(true);
    try {
      const idToken = await user.getIdToken();
      const effectivePortals: AdminPortalScope[] =
        editStaffRole === "ecosystem_manager" ? ["ecosystem"] : editStaffPortals;
      const res = await fetch(`/api/admin/staff/${encodeURIComponent(editingStaffMember.id)}/access`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          role: editStaffRole,
          allowedPortals: effectivePortals,
          permissions: editStaffPermissions,
          assignedLocation: editStaffLocation.trim(),
        }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data?.success) {
        showToast("Access Update Failed", data?.error || `Failed to update staff access (${res.status}).`, "error");
        return;
      }
      setEditingStaffMember(null);
      showToast(
        "Staff Access Updated",
        `Updated portal scope & permissions for ${editingStaffMember.name || editingStaffMember.email}. Active sessions were refreshed immediately.`
      );
    } catch (err: any) {
      console.error(err);
      showToast("Access Update Error", err?.message || "Failed to update staff access.", "error");
    } finally {
      setIsSavingStaffAccess(false);
    }
  };

  const handleRevokeStaffAccess = async () => {
    if (!user || !staffToRevoke) return;
    setIsRevokingStaff(true);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/admin/staff/${encodeURIComponent(staffToRevoke.id)}/access`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          reason: "Administrative access revoked by Super Admin via Team Console",
        }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data?.success) {
        showToast("Revocation Failed", data?.error || `Failed to revoke staff access (${res.status}).`, "error");
        return;
      }
      const revokedLabel = staffToRevoke.name || staffToRevoke.email || staffToRevoke.id;
      setStaffToRevoke(null);
      showToast(
        "Staff Access Revoked",
        `Removed admin privileges and revoked active sessions for ${revokedLabel}.`
      );
    } catch (err: any) {
      console.error(err);
      showToast("Revocation Error", err?.message || "Failed to revoke staff access.", "error");
    } finally {
      setIsRevokingStaff(false);
    }
  };

  const handleCancelInvite = async (inviteId: string) => {
    try {
      const idToken = user ? await user.getIdToken() : "";
      if (!idToken) throw new Error("Admin authentication required.");
      const res = await fetch(`/api/admin/invitations/${encodeURIComponent(inviteId)}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Failed to cancel invitation (${res.status})`);
      }
      showToast("Invitation Cancelled", "Staff invitation revoked and audited.");
    } catch (err: any) {
      console.error(err);
      showToast("Error", err?.message || "Failed to cancel invitation", "error");
    }
  };

  const [toastMessage, setToastMessage] = useState<{title: string, message: string, type: "success" | "error"} | null>(null);

  const showToast = (title: string, message: string, type: "success" | "error" = "success") => {
    setToastMessage({ title, message, type });
  };

  useEffect(() => {
    if (toastMessage) {
      const timer = setTimeout(() => setToastMessage(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [toastMessage]);

  const handleToggleStaffStatus = async (userId: string, currentStatus: boolean) => {
    if (!user) return;
    const willSuspend = !currentStatus;
    try {
      const idToken = await user.getIdToken();
      const endpoint = willSuspend
        ? `/api/admin/users/${encodeURIComponent(userId)}/suspend`
        : `/api/admin/users/${encodeURIComponent(userId)}/reinstate`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          reason: willSuspend ? "Suspended via Admin Console" : "Reinstated via Admin Console",
        }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Failed to update user lifecycle (${res.status})`);
      }

      showToast(
        willSuspend ? "User Suspended" : "User Reinstated",
        willSuspend
          ? `Auth tokens revoked, public listing removed, ${data.pausedAdsCount || 0} ad(s) paused, and ${data.frozenJobsCount || 0} active job(s) safety-frozen.`
          : `Account re-enabled (${data.safetyFlaggedJobsNeedingReview || 0} safety-flagged job(s) pending review).`
      );
    } catch (err: any) {
      console.error("Error in handleToggleStaffStatus:", err);
      showToast("Error", err?.message || "Failed to update user status cleanly.", "error");
    }
  };

  const createAuditLog = async (action: string, targetId: string, targetType: string, details: string) => {
    if (!user) return;
    try {
      const idToken = await user.getIdToken();
      const res = await fetch("/api/admin/audit-logs", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action, targetId, targetType, details }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload?.error || `Audit log server rejected (${res.status})`);
      }
    } catch (err) {
      handleFirestoreError(err, "create", `audit_logs`);
      throw err;
    }
  };

  const handleVerifyTradesperson = async (userId: string, status: "verified" | "rejected" | "vetted" | "auditioned") => {
    if (!canMutateAdmin) {
      showToast("Read-Only Access", "Your admin tier is read-only.", "error");
      return;
    }
    try {
      const userRef = doc(db, "users", userId);
      const userSnap = await getDoc(userRef);

      const idToken = await user?.getIdToken();
      if (!idToken) {
        throw new Error("Admin authentication required to update trader verification.");
      }

      const verifyRes = await fetch(`/api/admin/traders/${encodeURIComponent(userId)}/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ status }),
      });
      const verifyPayload = await verifyRes.json().catch(() => ({}));
      if (!verifyRes.ok) {
        throw new Error(verifyPayload?.error || `Verification update failed (${verifyRes.status})`);
      }

      const userData = userSnap.exists() ? userSnap.data() : null;
      const isTradeAccount = Boolean(
        userData &&
        (
          userData.role === "tradesperson" ||
          (userData.role === "business" && (
            userData.businessLayer === "trades" ||
            userData.businessLayer === "field_services" ||
            !userData.businessLayer
          ))
        )
      );

      // Notify the trader about their updated verification status
      if (userData) {
        try {
          const isApprovedStatus = status !== "rejected";
          await sendNotification(
            userId,
            isApprovedStatus ? "Account Verification Approved!" : "Account Verification Update",
            isApprovedStatus
              ? `Your AnyTrader account status is now ${status.toUpperCase()}. You can now quote and appear as a verified professional.`
              : "Your verification could not be approved at this time. Please review and re-upload your documents in your Profile.",
            "system",
            "/profile"
          );
        } catch (notifyErr) {
          console.warn("Could not send verification notification:", notifyErr);
        }
      }

      // Founding Member ID (`T-001`..`T-100`) is now assigned atomically on the server
      // inside POST /api/admin/traders/:uid/verify. Send celebration notice when newly awarded.
      if (status !== "rejected" && verifyPayload?.foundingMemberId) {
        try {
          await sendNotification(
            userId,
            "🎉 Founding Member Status!",
            `Congratulations! You have been verified as one of our first 100 traders. Your new Elite Member ID is ${verifyPayload.foundingMemberId}.`,
            "system",
            "/profile"
          );
        } catch (foundingNotifyErr) {
          console.warn("Could not send founding member notification:", foundingNotifyErr);
        }
      }

      // Referral reward & public_profiles boost sync are now executed atomically
      // inside POST /api/admin/traders/:uid/verify on the server (P6-02).
      if (verifyPayload?.referralRewardGranted && verifyPayload?.referralBoostDays) {
        console.log(`Server granted ${verifyPayload.referralBoostDays}-day referral boost cleanly.`);
      }

      await createAuditLog(`verify_tradesperson_${status}`, userId, "user", `Verification status set to ${status}`);
      showToast(
        "Verification Updated",
        `Account verification set to ${status.toUpperCase()}.`,
        status === "rejected" ? "error" : "success"
      );
    } catch (err: any) {
      console.error(err);
      showToast("Error", err?.message || "Failed to update verification status.", "error");
    }
  };

  const handleResolveDispute = async (jobId: string, resolution: "resolved" | "mediated") => {
    if (!user) return;
    setResolvingDisputeId(jobId);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/admin/disputes/${encodeURIComponent(jobId)}/resolve`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          resolution,
          notes: (disputeNotes[jobId] || "").trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Failed to resolve dispute (${res.status})`);
      }
      setDisputeNotes((prev) => {
        const next = { ...prev };
        delete next[jobId];
        return next;
      });
      showToast(
        "Dispute Resolved",
        resolution === "resolved"
          ? "Dispute marked resolved (job completed) and both parties notified."
          : "Dispute mediated (job force-cancelled) and both parties notified.",
        "success"
      );
    } catch (err: any) {
      console.error("Resolve dispute error:", err);
      showToast("Dispute Resolution Failed", err?.message || "Could not resolve dispute.", "error");
    } finally {
      setResolvingDisputeId(null);
    }
  };

  const handleVideoVerification = async (
    targetUid: string,
    decision: "verified" | "rejected",
    reason?: string
  ) => {
    if (!user) return;
    setReviewingVideoUid(targetUid);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/admin/traders/${encodeURIComponent(targetUid)}/video-verification`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ decision, reason: reason || "" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Video verification review failed (${res.status})`);
      }
      showToast(
        decision === "verified" ? "Video Credential Approved" : "Video Credential Rejected",
        decision === "verified"
          ? "Trader awarded Verified Video Pro badge and notified."
          : "Video verification rejected and trader notified.",
        decision === "verified" ? "success" : "error"
      );
    } catch (err: any) {
      console.error("Video verification review error:", err);
      showToast("Review Failed", err?.message || "Failed to review video verification.", "error");
    } finally {
      setReviewingVideoUid(null);
    }
  };

  const handleProvisionalOverride = async (
    targetUid: string,
    action: "extend_grace" | "clear_duplicate_phone",
    extendDays = 14
  ) => {
    if (!user) return;
    setOverridingProvisionalUid(targetUid);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/admin/traders/${encodeURIComponent(targetUid)}/provisional-override`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action, extendDays }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Provisional override failed (${res.status})`);
      }
      showToast(
        "Provisional Override Applied",
        action === "extend_grace"
          ? `Document grace period extended by ${extendDays} days.`
          : "Duplicate phone flag cleared and account compliance refreshed.",
        "success"
      );
    } catch (err: any) {
      console.error("Provisional override error:", err);
      showToast("Override Blocked", err?.message || "Could not apply provisional override.", "error");
    } finally {
      setOverridingProvisionalUid(null);
    }
  };

  const handleSummarizeDispute = async (job: any) => {
    setIsSummarizingDispute(prev => ({ ...prev, [job.id]: true }));
    try {
      // Find the accepted quote to get the tradesperson ID
      const quotesSnapshot = await getDocs(collection(db, "jobs", job.id, "quotes"));
      const acceptedQuote = quotesSnapshot.docs.map(d => d.data()).find(q => q.status === "accepted");
      
      if (!acceptedQuote) {
        throw new Error("No accepted quote found for this job.");
      }

      const conversationId = `${job.id}_${acceptedQuote.tradespersonId}`;
      const messagesSnapshot = await getDocs(collection(db, "conversations", conversationId, "messages"));
      const messages = messagesSnapshot.docs.map(d => d.data());

      const summary = await summarizeDisputeChat(messages, job.dispute?.reason || "No reason provided");
      setDisputeSummaries(prev => ({ ...prev, [job.id]: summary }));
    } catch (err) {
      console.error("Error summarizing dispute:", err);
      showToast("Summary Failed", "Failed to summarize dispute chat. " + (err instanceof Error ? err.message : ""), "error");
    } finally {
      setIsSummarizingDispute(prev => ({ ...prev, [job.id]: false }));
    }
  };

  const handleAnalyzeRisk = async () => {
    setIsAnalyzingRisk(true);
    try {
      const alerts = await analyzeFraudRisk(users, jobs, logs);
      setRiskAlerts(alerts);
      setLastRiskAnalysis(new Date());
      await createAuditLog("analyze_risk", "platform", "system", "Ran AI Fraud & Risk Monitor");
    } catch (err) {
      console.error("Error analyzing risk:", err);
      showToast("Risk Analysis Failed", "Failed to analyze risk. Please try again.", "error");
    } finally {
      setIsAnalyzingRisk(false);
    }
  };

  const handleSuggestCategories = async () => {
    setIsGeneratingCategories(true);
    try {
      const suggestions = await suggestNewCategories(
        TRADE_CATEGORIES.map(c => c.name),
        searchLogs
      );
      setCategorySuggestions(suggestions);
      setLastCategoryAnalysis(new Date());
      await createAuditLog("analyze_trends", "platform", "system", "Ran AI Category Trends Analysis (Google + Internal)");
    } catch (err) {
      console.error("Error suggesting categories:", err);
      showToast("Trends Analysis Failed", "Failed to generate category suggestions. Please try again.", "error");
    } finally {
      setIsGeneratingCategories(false);
    }
  };

  const handleSaveCategory = async () => {
    if (!catName || !catIcon) {
      showToast("Error", "Category name and icon are required.", "error");
      return;
    }

    setIsSavingCategory(true);
    try {
      const safeName = catName.replace(/\s*\/\s*/g, '-');
      const categoryData = {
        id: editingCategory?.id || Date.now(),
        name: safeName,
        originalName: catName,
        icon: catIcon,
        subcategories: catSubcategories,
        bomProfile: catBomProfile,
        updatedAt: serverTimestamp()
      };

      await setDoc(doc(db, "platform_categories", safeName), categoryData);

      // Immediately sync updated category catalog into the server Gemini registry
      try {
        const idToken = user ? await user.getIdToken() : "";
        if (idToken) {
          const nextCategories = [
            ...categories.filter((c: any) => c.name !== safeName),
            categoryData,
          ];
          await fetch("/api/gemini/sync-categories", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ categories: nextCategories }),
          });
        }
      } catch (syncErr) {
        console.warn("Non-blocking Gemini category sync warning:", syncErr);
      }
      
      await createAuditLog(
        editingCategory ? "edit_category" : "add_category",
        safeName,
        "category",
        `${editingCategory ? "Updated" : "Added"} category: ${catName} (BOM Profile: ${catBomProfile})`
      );

      showToast("Success", `Category ${editingCategory ? "updated" : "added"} successfully!`);
      setShowCategoryModal(false);
      setEditingCategory(null);
      setCatName("");
      setCatIcon("");
      setCatSubcategories([]);
      setCatBomProfile("construction_supply");
    } catch (err) {
      console.error(err);
      showToast("Error", "Failed to save category.", "error");
    } finally {
      setIsSavingCategory(false);
    }
  };

  const handleDeleteCategory = async (catId: string, catName: string) => {
    try {
      await deleteDoc(doc(db, "platform_categories", catId));
      try {
        const idToken = user ? await user.getIdToken() : "";
        if (idToken) {
          const nextCategories = categories.filter((c: any) => c.id !== catId && c.name !== catId);
          await fetch("/api/gemini/sync-categories", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ categories: nextCategories }),
          });
        }
      } catch (syncErr) {
        console.warn("Non-blocking Gemini category sync warning:", syncErr);
      }
      await createAuditLog("delete_category", catId, "category", `Deleted category: ${catName}`);
      showToast("Success", "Category deleted successfully.");
      setDeleteConfirm(null);
    } catch (err) {
      console.error(err);
      showToast("Error", "Failed to delete category.", "error");
    }
  };

  useEffect(() => {
    if (activeTab === "risk" && riskAlerts.length === 0 && !isAnalyzingRisk && users.length > 0) {
      handleAnalyzeRisk();
    }
  }, [activeTab, users.length]);

  useEffect(() => {
    if (activeTab === "trends" && categorySuggestions.length === 0 && !isGeneratingCategories) {
      handleSuggestCategories();
    }
  }, [activeTab]);

  const handleSyncCategories = async () => {
    if (syncConfirmText.toUpperCase() !== "SYNC") return;
    
    setIsGeneratingCategories(true);
    try {
      const { migrateCategories } = await import("../lib/migrateCategories");
      const result = await migrateCategories();
      if (result) {
        showToast("Success", "Migration complete!", "success");
        setShowSyncConfirm(false);
        setSyncConfirmText("");
      } else {
        showToast("Error", "Migration failed.", "error");
      }
    } catch (err) {
      console.error(err);
      showToast("Error", "Migration failed.", "error");
    } finally {
      setIsGeneratingCategories(false);
    }
  };

  const handleAnalyzeDocument = async (userId: string, docType: string, fileUrl: string, userName: string) => {
    if (!canMutateAdmin) {
      showToast("Read-Only Access", "Your admin tier is read-only.", "error");
      return;
    }
    setIsAnalyzingDoc(prev => ({ ...prev, [`${userId}_${docType}`]: true }));
    try {
      const result = await analyzeDocument(fileUrl, docType, userName);
      const idToken = await user?.getIdToken();
      if (!idToken) {
        throw new Error("Admin authentication required to save AI document analysis.");
      }

      const saveRes = await fetch(`/api/admin/traders/${encodeURIComponent(userId)}/documents/ai-analysis`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          docType,
          analysisResult: result,
        }),
      });
      const savePayload = await saveRes.json().catch(() => ({}));
      if (!saveRes.ok || !savePayload?.success) {
        throw new Error(savePayload?.error || `Failed to save AI KYC analysis (${saveRes.status})`);
      }
      showToast("AI KYC Saved", `Saved Smart KYC analysis for ${docType}.`, "success");
    } catch (err) {
      console.error("Error analyzing document:", err);
      showToast("Error", "Failed to analyze document. " + (err instanceof Error ? err.message : ""), "error");
    } finally {
      setIsAnalyzingDoc(prev => ({ ...prev, [`${userId}_${docType}`]: false }));
    }
  };

  const [userToDelete, setUserToDelete] = useState<string | null>(null);
  const [userToRecommend, setUserToRecommend] = useState<any | null>(null);

  const handleToggleRecommendation = async (userId: string, categoryName: string) => {
    const userToUpdate = users.find(u => u.id === userId);
    if (!userToUpdate) return;

    const currentRecs = userToUpdate.recommendedCategories || [];
    const isRecommended = currentRecs.includes(categoryName);
    
    const newRecs = isRecommended 
      ? currentRecs.filter((c: string) => c !== categoryName)
      : [...currentRecs, categoryName];

    try {
      const idToken = user ? await user.getIdToken() : "";
      if (!idToken) throw new Error("Admin authentication required.");
      const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/attributes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ recommendedCategories: newRecs }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Failed to update recommendations (${res.status})`);
      }
      showToast("Success", `Updated recommendations for ${userToUpdate.name}`);
    } catch (err: any) {
      console.error(err);
      showToast("Error", err?.message || "Failed to update recommendations", "error");
    }
  };

  const handleFirestoreError = (error: any, operation: string, path: string) => {
    console.error(`Firestore Error [${operation}] on [${path}]:`, error);
    const message = error?.message || String(error);
    if (message.includes("permission")) {
      showToast("Permission Denied", `You don't have permission to ${operation} at ${path}`, "error");
    } else {
      showToast("Error", `Failed to ${operation}: ${message}`, "error");
    }
  };

  const handleBulkDelete = async () => {
    if (selectedUserIds.length === 0 || !user) return;
    setIsSubmitting(true);
    let deletedCount = 0;
    let failedCount = 0;
    try {
      const idsToDelete = selectedUserIds.filter(id => {
        const u = users.find(userObj => userObj.id === id);
        if (id === user.uid) return false;
        if (u?.role === "admin" || u?.role === "ecosystem_manager") return false;
        return true;
      });

      if (idsToDelete.length === 0) {
        showToast("Action Cancelled", "Protected accounts cannot be deleted.", "error");
        setSelectedUserIds([]);
        setShowBulkDeleteModal(false);
        return;
      }

      const idToken = await user.getIdToken();
      for (const id of idsToDelete) {
        try {
          const res = await fetch(`/api/admin/users/${encodeURIComponent(id)}`, {
            method: "DELETE",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ reason: "Bulk account deletion via Admin Console" }),
          });
          const data = await res.json().catch(() => ({} as any));
          if (!res.ok || !data?.success) {
            failedCount++;
            console.error(`Bulk delete failed for ${id}:`, data?.error || res.status);
          } else {
            deletedCount++;
          }
        } catch (err) {
          failedCount++;
          console.error(`Bulk delete network error for ${id}:`, err);
        }
      }

      if (deletedCount > 0 && failedCount === 0) {
        showToast("Bulk Delete Complete", `Revoked & deleted ${deletedCount} account(s) cleanly via server cascade.`);
      } else if (deletedCount > 0) {
        showToast("Partial Success", `Deleted ${deletedCount} account(s); ${failedCount} failed.`, "error");
      } else {
        showToast("Bulk Delete Failed", "No selected accounts could be deleted.", "error");
      }
      setSelectedUserIds([]);
      setShowBulkDeleteModal(false);
    } catch (err: any) {
      console.error("Bulk delete error:", err);
      showToast("Error", err?.message || "Bulk delete failed.", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteAllGuests = async () => {
    if (!user) return;
    setIsSubmitting(true);
    let count = 0;
    let failed = 0;
    try {
      const idToken = await user.getIdToken();
      for (const u of filteredGuestUsers) {
        if (u.id === user.uid || u.role === "admin" || u.role === "ecosystem_manager") continue;
        try {
          const res = await fetch(`/api/admin/users/${encodeURIComponent(u.id)}`, {
            method: "DELETE",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ reason: "Guest account purge via Admin Console" }),
          });
          const data = await res.json().catch(() => ({} as any));
          if (res.ok && data?.success) {
            count++;
          } else {
            failed++;
          }
        } catch {
          failed++;
        }
      }
      if (failed === 0) {
        showToast("Guest Purge Complete", `Revoked & deleted ${count} guest account(s) cleanly.`);
      } else {
        showToast("Partial Guest Purge", `Deleted ${count} guest account(s); ${failed} failed.`, "error");
      }
      setShowGuestDeleteModal(false);
    } catch (err: any) {
      console.error("Delete all guests error:", err);
      showToast("Error", err?.message || "Failed to purge guest accounts.", "error");
    } finally {
      setIsSubmitting(false);
    }
  };
  const handleFlushAuditLogs = async () => {
    setShowFlushLogsModal(false);
    showToast(
      "Immutable Compliance Log",
      "Audit logs are append-only and cannot be deleted from the client.",
      "error"
    );
  };

  const exportUsersCSV = (roleFilter?: string) => {
    const filteredUsers = roleFilter ? users.filter(u => u.role === roleFilter) : users;
    const headers = ["Member ID", "UID", "Name", "Email", "Role", "Tier", "Status", "Joined"];
    const rows = filteredUsers.map(u => [
      u.memberId || "N/A",
      u.id || "N/A",
      u.name || "N/A",
      u.email || "N/A",
      u.role || "N/A",
      u.tierId || "Basic",
      u.verificationStatus || "unverified",
      u.createdAt ? (u.createdAt.seconds ? new Date(u.createdAt.seconds * 1000).toLocaleDateString() : new Date(u.createdAt).toLocaleDateString()) : "N/A"
    ]);

    const csvContent = [
      headers.join(","),
      ...rows.map(row => row.map(cell => `"${cell}"`).join(","))
    ].join("\n");

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", `${roleFilter ? roleFilter + '_' : ''}users_export_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast("Export Ready", `User data (${roleFilter || 'all'}) has been prepared and downloaded.`, "success");
  };

  const exportUserPerformanceReport = (u: any) => {
    // Collect specific data for this user
    const userJobs = jobs.filter(j => j.homeownerId === u.id || j.assignedTraderId === u.id);
    
    let csvContent = `USER PERFORMANCE REPORT: ${u.name}\n`;
    csvContent += `Email: ${u.email || 'N/A'}\n`;
    csvContent += `Role: ${u.role}\n`;
    csvContent += `Joined: ${u.createdAt ? (u.createdAt.seconds ? new Date(u.createdAt.seconds * 1000).toLocaleDateString() : new Date(u.createdAt).toLocaleDateString()) : 'N/A'}\n\n`;
    
    // Activity Section
    csvContent += `ACTIVITY HISTORY\n`;
    csvContent += `Job ID,Title,Role,Status,Date\n`;
    userJobs.forEach(j => {
      const userRole = j.homeownerId === u.id ? 'Customer' : 'Trader';
      const date = j.createdAt ? (j.createdAt.seconds ? new Date(j.createdAt.seconds * 1000).toLocaleDateString() : new Date(j.createdAt).toLocaleDateString()) : 'N/A';
      csvContent += `"${j.id}","${j.title}","${userRole}","${j.status}","${date}"\n`;
    });
    
    if (userJobs.length === 0) csvContent += "No job activity recorded.\n";

    // Reviews Section
    const userReviews = reviews.filter(r => r.revieweeId === u.id || r.reviewerId === u.id);
    csvContent += `\nREVIEWS & FEEDBACK\n`;
    csvContent += `Reviewer ID,Reviewee ID,Rating,Comment,Date\n`;
    userReviews.forEach(r => {
      const date = r.createdAt ? (r.createdAt.seconds ? new Date(r.createdAt.seconds * 1000).toLocaleDateString() : new Date(r.createdAt).toLocaleDateString()) : 'N/A';
      csvContent += `"${r.reviewerId}","${r.revieweeId}","${r.rating}","${r.comment?.replace(/"/g, '""')}","${date}"\n`;
    });
    
    if (userReviews.length === 0) csvContent += "No reviews documented.\n";

    // Create and trigger download
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.setAttribute("href", URL.createObjectURL(blob));
    link.setAttribute("download", `performance_report_${u.name.replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.csv`);
    link.click();
    showToast("Report Ready", `Individual performance report for ${u.name} downloaded.`, "success");
  };

  const exportJobsCSV = (categoryFilter?: string) => {
    const filteredJobs = categoryFilter ? jobs.filter(j => j.category === categoryFilter) : jobs;
    const headers = ["Job ID", "Title", "Category", "Status", "Budget", "Created At"];
    const rows = filteredJobs.map(j => [
      j.id || "N/A",
      j.title || "N/A",
      j.category || "N/A",
      j.status || "N/A",
      j.budget ? `£${j.budget}` : "N/A",
      j.createdAt ? (j.createdAt.seconds ? new Date(j.createdAt.seconds * 1000).toLocaleDateString() : new Date(j.createdAt).toLocaleDateString()) : "N/A"
    ]);

    const csvContent = [
      headers.join(","),
      ...rows.map(row => row.map(cell => `"${cell}"`).join(","))
    ].join("\n");

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", `${categoryFilter ? categoryFilter.replace(/\s+/g, '_') + '_' : ''}jobs_export_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast("Export Ready", `Job data (${categoryFilter || 'all'}) has been prepared and downloaded.`, "success");
  };

  const exportDisputesCSV = (statusFilter?: string) => {
    const disputedJobs = jobs.filter(j => j.status === "disputed");
    const filtered = statusFilter ? disputedJobs.filter(j => j.disputeStatus === statusFilter) : disputedJobs;
    const headers = ["Job ID", "Title", "Category", "Customer", "Trader", "Dispute Reason", "Created At"];
    const rows = filtered.map(j => [
      j.id || "N/A",
      j.title || "N/A",
      j.category || "N/A",
      j.ownerName || "N/A",
      j.assignedTraderName || "Unassigned",
      j.disputeReason || "N/A",
      j.createdAt ? (j.createdAt.seconds ? new Date(j.createdAt.seconds * 1000).toLocaleDateString() : new Date(j.createdAt).toLocaleDateString()) : "N/A"
    ]);

    const csvContent = [headers.join(","), ...rows.map(row => row.map(cell => `"${cell}"`).join(","))].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.setAttribute("href", URL.createObjectURL(blob));
    link.setAttribute("download", `disputes_export_${new Date().toISOString().split('T')[0]}.csv`);
    link.click();
    showToast("Disputes Exported", "Legal and dispute data has been extracted.", "success");
  };

  const exportEcosystemCSV = () => {
    const headers = ["User", "Email", "Role", "Referral Code", "Referred By", "Verification"];
    const rows = users.map(u => [
      u.name || "N/A",
      u.email || "N/A",
      u.role || "N/A",
      u.referralCode || "N/A",
      u.referredBy || "N/A",
      u.verificationStatus || "N/A"
    ]);

    const csvContent = [headers.join(","), ...rows.map(row => row.map(cell => `"${cell}"`).join(","))].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.setAttribute("href", URL.createObjectURL(blob));
    link.setAttribute("download", `ecosystem_export_${new Date().toISOString().split('T')[0]}.csv`);
    link.click();
    showToast("Ecosystem Stats Ready", "Referral and growth data downloaded.", "success");
  };

  const handleRemoveTraderPortfolioPhoto = async (targetUser: any, imageUrl: string) => {
    if (!user || !canMutateAdmin) {
      toast.error("Mutating admin permissions required to moderate trader photos.");
      return;
    }
    setRemovingPortfolioUrl(imageUrl);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(targetUser.id)}/portfolio/remove`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            imageUrl,
            reason: "Removed during AnyTrader Admin portfolio moderation",
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to remove portfolio image");

      const stripUrl = (arr: any) =>
        Array.isArray(arr)
          ? arr.filter((entry) => {
              if (typeof entry === "string") return entry.trim() !== imageUrl;
              if (entry && typeof entry === "object") {
                return String(entry.url || entry.imageUrl || entry.src || "").trim() !== imageUrl;
              }
              return true;
            })
          : [];

      const applyPatch = (u: any) => ({
        ...u,
        portfolioImages: stripUrl(u.portfolioImages),
        portfolio: stripUrl(u.portfolio),
        gallery: stripUrl(u.gallery),
        workPhotos: stripUrl(u.workPhotos),
        portfolioItems: stripUrl(u.portfolioItems),
      });

      setUsers((prev) => prev.map((u) => (u.id === targetUser.id ? applyPatch(u) : u)));
      setPortfolioModerationUser((prev: any) =>
        prev && prev.id === targetUser.id ? applyPatch(prev) : prev
      );
      toast.success("Portfolio photo removed across profile & search feed.");
    } catch (err: any) {
      toast.error(err?.message || "Could not remove portfolio photo.");
    } finally {
      setRemovingPortfolioUrl(null);
    }
  };

  const handleResetMonthlyAiSpend = async () => {
    if (!user || !canSuperAdmin) {
      toast.error("Super Admin privileges required to reset monthly AI spend.");
      return;
    }
    setIsResettingAiSpend(true);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch("/api/admin/ai-budget/reset-spend", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ reason: "Manual Super-Admin monthly AI spend reset" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to reset monthly AI spend");
      setTempConfig((prev: any) =>
        prev
          ? {
              ...prev,
              aiCurrentSpend: 0,
              aiSpendMonthKey: data.spendMonthKey,
            }
          : prev
      );
      toast.success(
        `Monthly AI spend reset to £0.00 (previous: £${Number(data.previousSpendGbp || 0).toFixed(2)}).`
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to reset monthly AI spend.");
    } finally {
      setIsResettingAiSpend(false);
    }
  };

  const handleDeleteUser = async (userId: string) => {
    const u = users.find(userObj => userObj.id === userId);
    
    if (userId === user?.uid) {
      showToast("Action Denied", "You cannot delete your own account.", "error");
      return;
    }
    
    if (u?.role === "admin" || u?.role === "ecosystem_manager") {
      showToast("Action Denied", "Staff administrator accounts cannot be deleted directly.", "error");
      return;
    }
    
    setUserToDelete(userId);
  };

  const confirmDeleteUser = async () => {
    if (!userToDelete || !user) return;
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/admin/users/${encodeURIComponent(userToDelete)}`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ reason: "Permanent deletion via Admin Console" }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Failed to delete user (${res.status})`);
      }
      showToast(
        "User Deleted",
        `Account revoked & deleted cleanly (${data.pausedAdsCount || 0} ad(s) paused, ${data.frozenJobsCount || 0} active job(s) frozen for reassignment).`
      );
    } catch (err: any) {
      showToast("Delete Failed", err?.message || "Failed to delete user account.", "error");
    } finally {
      setUserToDelete(null);
    }
  };

  const dismissAiBudgetAlert = async () => {
    if (!canMutateAdmin) {
      showToast("Read-Only Access", "Your admin tier is read-only.", "error");
      return;
    }
    if (!platformConfig) return;
    try {
      await updateDoc(doc(db, "platform_config", "global"), {
        aiBudgetAlertDismissedAt: serverTimestamp()
      });
    } catch(err) {
      console.error("Error dismissing AI budget alert:", err);
    }
  };

  const handleGenerateAiRecommendations = async () => {
    setIsGeneratingAiRecs(true);
    setShowAiRecsModal(true);
    try {
      const recs = await getAiModelRecommendations();
      setAiRecommendations(recs);
    } catch (err) {
      console.error(err);
      showToast("AI Model Error", "Failed to generate AI model recommendations.", "error");
    } finally {
      setIsGeneratingAiRecs(false);
    }
  };

  const applyAiModel = async (modelId: string) => {
    setTempConfig({...tempConfig, aiModel: modelId});
    setShowAiRecsModal(false);
    showToast("AI Model Selected", "Remember to click Save Configuration to publish this change.");
  };

  const syncWithUnifiedPricing = () => {
    if (!tempConfig) return;
    const unifiedConfig = {
      ...tempConfig,
      commissionCapGbp: 250,
      feeTiers: [
        { 
          name: "Free Explorer", 
          price: 0, 
          maxQuotes: 5, 
          maxAcceptedQuotes: 2, 
          commission: 5,
          leadFee: 0,
          shopDiscount: 0,
          limitPeriod: "monthly", 
          description: "Start risk-free. 5% Platform Commission. Standard Visibility. Basic AI Insights.", 
          includesRecommendation: false 
        },
        { 
          name: "Silver Professional", 
          price: 19.99, 
          maxQuotes: 30, 
          maxAcceptedQuotes: 10, 
          commission: 3.5,
          leadFee: 0,
          shopDiscount: 5,
          limitPeriod: "monthly", 
          description: "For active tradespeople. 3.5% Platform Commission. Instant Lead Alerts. Priority Support.", 
          includesRecommendation: false 
        },
        { 
          name: "Gold Elite", 
          price: 49.99, 
          maxQuotes: 9999, 
          maxAcceptedQuotes: 9999, 
          commission: 2.5,
          leadFee: 0,
          shopDiscount: 10,
          limitPeriod: "monthly", 
          description: "Top Tier. 2.5% Platform Commission. Gold Trust Badge. Instant Match Priority.", 
          includesRecommendation: true 
        },
        { 
          name: "Platinum Enterprise", 
          price: 99.99, 
          maxQuotes: 9999, 
          maxAcceptedQuotes: 9999, 
          commission: 1.5,
          leadFee: 0,
          shopDiscount: 15,
          limitPeriod: "monthly", 
          description: "Enterprise scale. 1.5% Platform Commission. Multi-seat Crew Dispatch. Custom TradeOS Reports.", 
          includesRecommendation: true 
        }
      ],
      paidAddons: {
        exclusiveLeads: {
          enabled: true,
          price: 29.00,
          earlyAccessMinutes: 30,
          description: "Exclusive leads add-on with 30-min priority notifications"
        },
        verifiedVideoPro: {
          enabled: true,
          monthlyPrice: 15.00,
          annualPrice: 144.00,
          matchScoreBonus: 35,
          description: "Verified Video Pro credential badge, priority quotes & +35 match score points"
        },
        emergencyBoost: {
          enabled: true,
          price: 4.99,
          durationHours: 4,
          maxRecipients: 40,
          extraRadiusMiles: 10,
          description: "Top-of-feed 4-hour emergency pin, expanded local radius & immediate SMS + push alerts"
        },
        instantMatch: {
          enabled: true,
          price: 9.99,
          slaMinutes: 15,
          description: "Live 60s sequential 1-to-1 SMS & push dispatch to available emergency pros with automatic refund & fallback"
        },
        milestoneEscrow: {
          enabled: true,
          homeownerMediationStake: 25.00,
          traderMediationStake: 25.00,
          description: "Stripe Connect milestone stage payments & dispute mediation staking"
        },
        appointments: {
          enabled: true,
          price: 9.99,
          description: "Real-time customer appointment booking & calendar slots"
        }
      },
      businessTiers: [
        { 
          name: "Standard Homeowner", 
          price: 0, 
          jobPostsLimit: 9999, 
          commission: 0, 
          shopDiscount: 0,
          hasTeamManagement: false,
          limitPeriod: "lifetime", 
          description: "Regular homeowners. Post unlimited jobs. Compare quotes. Direct messaging & AI Scope Refiner." 
        },
        { 
          name: "Premium Landlord", 
          price: 19, 
          jobPostsLimit: 50, 
          commission: 1, 
          shopDiscount: 2,
          hasTeamManagement: false,
          limitPeriod: "monthly", 
          description: "Asset management. Multi-property dashboard. CP12 & EICR automated compliance alerts. Tenant repair reporting bridge." 
        },
        { 
          name: "Business Professional", 
          price: 125, 
          jobPostsLimit: 200, 
          commission: 0.5, 
          shopDiscount: 5,
          hasTeamManagement: true,
          limitPeriod: "monthly", 
          description: "Property PM Firms. 200 Job Posts/mo. 0.5% Service Fee. Multi-user accounts. Team coordination dashboard." 
        },
        { 
          name: "Enterprise Powerhouse", 
          price: 595, 
          jobPostsLimit: 9999, 
          commission: 0.1, 
          shopDiscount: 10,
          hasTeamManagement: true,
          limitPeriod: "monthly", 
          description: "Large Scale Operations. 0.1% Service Fee. Custom API Ingestion. Dedicated scale-up manager. White-label reports." 
        }
      ]
    };
    setTempConfig(unifiedConfig);
    setHasUnsavedChanges(true);
    showToast("Sync Successful", "Tiers and paid feature pricing updated to Unified Pricing Model. Click 'Save Changes' to push to database.");
  };

  if (profile?.role !== "admin") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-center space-y-4">
          <Shield className="w-16 h-16 text-red-500 mx-auto" />
          <h1 className="text-2xl font-bold text-slate-900">Access Denied</h1>
          <p className="text-slate-500">You do not have administrative privileges.</p>
        </div>
      </div>
    );
  }

  const filteredUsers = users.filter(u => {
    const q = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !q ||
      u.name?.toLowerCase().includes(q) ||
      u.email?.toLowerCase().includes(q) ||
      u.memberId?.toLowerCase().includes(q) ||
      u.id?.toLowerCase().includes(q) ||
      (Array.isArray(u.previousMemberIds) &&
        u.previousMemberIds.some((prevId: any) => String(prevId || "").toLowerCase().includes(q)));
    return (
      u.role !== "admin" &&
      u.role !== "ecosystem_manager" &&
      matchesSearch &&
      (filter === "all" || u.role === filter || u.verificationStatus === filter)
    );
  });

  const filteredJobs = jobs.filter(j => {
    const searchLower = searchTerm.trim().toLowerCase();
    const normalizedSearch = searchLower.replace(/[^a-z0-9]/g, '');
    const jobNoNormalized = (j.jobNo || j.unifiedJobId || "").toLowerCase().replace(/[^a-z0-9]/g, '');
    
    const matchesTitle = !searchLower || j.title?.toLowerCase().includes(searchLower);
    const matchesJobNo = normalizedSearch !== "" && jobNoNormalized.includes(normalizedSearch);
    const matchesId = searchLower !== "" && (j.id?.toLowerCase().includes(searchLower) || j.homeownerMemberId?.toLowerCase().includes(searchLower) || j.acceptedTraderMemberId?.toLowerCase().includes(searchLower));
    
    if (filter === "emergency") {
      return (matchesTitle || matchesJobNo || matchesId) && j.urgency === "emergency";
    }
    
    return (matchesTitle || matchesJobNo || matchesId) && (filter === "all" || j.status === filter);
  });

  const filteredGuestJobs = jobs.filter(j => {
    const homeowner = users.find(u => u.id === j.homeownerId);
    return !homeowner || homeowner.isAnonymous || !homeowner.email;
  });

  const filteredGuestUsers = users.filter(u => u.isAnonymous || !u.email);

  // Deduplicated live queues merging dedicated Firestore listeners + loaded pages
  const allDisputedJobs = React.useMemo(() => {
    const map = new Map<string, any>();
    for (const j of jobs) {
      if (j.status === "disputed") map.set(j.id, j);
    }
    for (const j of disputedJobs) {
      map.set(j.id, j);
    }
    return Array.from(map.values());
  }, [jobs, disputedJobs]);

  const kycQueueUsers = React.useMemo(() => {
    const map = new Map<string, any>();
    for (const u of users) {
      const hasPendingDocs = Array.isArray(u.verificationDocs) && u.verificationDocs.some((d: any) => d.status === "pending");
      if (u.verificationStatus === "pending" || u.verificationStatus === "provisional" || hasPendingDocs) {
        map.set(u.id, u);
      }
    }
    for (const u of kycPendingUsers) {
      map.set(u.id, u);
    }
    return Array.from(map.values());
  }, [users, kycPendingUsers]);

  const staffCount = users.filter(u => u.role === "admin" || u.role === "ecosystem_manager").length;

  const stats = {
    totalUsers: accurateCounts.totalUsers !== null
      ? Math.max(0, accurateCounts.totalUsers - staffCount)
      : users.filter(u => u.role !== "admin" && u.role !== "ecosystem_manager").length,
    totalJobs: accurateCounts.totalJobs !== null ? accurateCounts.totalJobs : jobs.length,
    activeDisputes: allDisputedJobs.length,
    pendingVerifications: kycQueueUsers.length + videoKycUsers.length,
    staffCount,
  };

  const formatAdminDate = (val: any) => {
    if (!val) return "Date unavailable";
    try {
      if (typeof val?.seconds === "number") return new Date(val.seconds * 1000).toLocaleDateString();
      if (typeof val?.toDate === "function") return val.toDate().toLocaleDateString();
      const d = new Date(val);
      return Number.isNaN(d.getTime()) ? "Date unavailable" : d.toLocaleDateString();
    } catch {
      return "Date unavailable";
    }
  };

  if (!canAccessPortal("anytrader")) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-2xl border border-black p-6 text-center space-y-3">
          <ShieldAlert className="w-10 h-10 text-black mx-auto" />
          <h2 className="text-lg font-black text-black">AnyTrader Console Restricted</h2>
          <p className="text-xs font-medium text-black">
            Your staff account is scoped to another portal. Use the portal switcher above or ask a Super Admin to add AnyTrader access.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50/50 pb-20 sm:pb-8">
      <div className="max-w-7xl mx-auto p-3 sm:p-6 lg:p-8 space-y-6 sm:space-y-8">
        
        {/* Read-Only Support Admin Notice */}
        {isReadOnlyAdmin && (
          <div className="bg-amber-50 border border-black rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Shield className="w-5 h-5 text-black shrink-0" />
              <p className="text-xs font-bold text-black">
                Read-Only Support Mode ({adminTierLabel}) — You can inspect all AnyTrader dashboards, audits, and records, but mutating actions are disabled.
              </p>
            </div>
            <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-1 bg-white border border-black rounded-lg text-black shrink-0 self-start sm:self-auto">
              {adminTier}
            </span>
          </div>
        )}

        {/* AI Budget Alert Banner */}
        {platformConfig?.aiBudgetEnabled && platformConfig?.aiCurrentSpend >= platformConfig?.aiBudgetLimit * 0.9 && !platformConfig?.aiBudgetAlertDismissedAt && (
          <motion.div 
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-red-600 text-white p-4 rounded-[2rem] flex flex-col sm:flex-row items-center justify-between gap-4 shadow-xl shadow-red-200 border-2 border-red-500/50"
          >
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                <AlertCircle className="w-6 h-6 animate-pulse" />
              </div>
              <div className="text-center sm:text-left">
                <p className="font-black text-lg">AI Budget Limit Warning</p>
                <p className="text-xs opacity-90 font-medium">
                  We have reached {((platformConfig?.aiCurrentSpend / platformConfig?.aiBudgetLimit) * 100).toFixed(1)}% of the AI platform monthly budget (£{platformConfig?.aiBudgetLimit}). Service may be degraded if limit is exceeded.
                </p>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
              <button 
                onClick={() => {
                  setActiveTab("settings");
                  setTimeout(() => {
                    document.getElementById('ai-model-control')?.scrollIntoView({ behavior: 'smooth' });
                  }, 100);
                }}
                className="bg-white text-red-600 px-6 py-3 rounded-2xl font-black text-xs hover:bg-red-50 transition-all shadow-md active:scale-95 text-center"
              >
                Manage AI Settings
              </button>
              <button 
                onClick={dismissAiBudgetAlert}
                disabled={!canMutateAdmin}
                className="bg-red-700 text-white px-6 py-3 rounded-2xl font-black text-xs hover:bg-red-800 transition-all shadow-md active:scale-95 text-center disabled:opacity-50"
              >
                Dismiss Notice
              </button>
            </div>
          </motion.div>
        )}

        {/* Marketplace Launch / Beta Mode Banner (Monetization Paused) */}
        {(() => {
          const livePolicy = resolveEffectiveMonetizationPolicy(platformConfig);
          if (!livePolicy.isPaused) return null;
          const promoCountdown = getPromoCountdownInfo(livePolicy.promoEndDate);
          const isLaunchGrowth = livePolicy.mode === "launch_growth";
          return (
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              className={cn(
                "p-4 rounded-2xl border border-black flex flex-col sm:flex-row items-center justify-between gap-4 shadow-sm",
                isLaunchGrowth ? "bg-emerald-50 text-black" : "bg-amber-50 text-black"
              )}
            >
              <div className="flex items-center gap-3">
                <div className={cn(
                  "w-11 h-11 rounded-xl border border-black flex items-center justify-center shrink-0",
                  isLaunchGrowth ? "bg-emerald-500 text-white" : "bg-amber-400 text-black"
                )}>
                  <Sparkles className="w-5 h-5" />
                </div>
                <div className="text-center sm:text-left">
                  <p className="font-black text-base text-black">
                    {isLaunchGrowth ? "Launch Growth Mode Active (0% Fees + Cost Shield)" : "Full Free Beta Mode Active"}
                  </p>
                  <p className="text-xs text-black font-medium">
                    {isLaunchGrowth
                      ? `0% commission & £0 subscriptions active · Fair-use caps (${livePolicy.fairUseMonthlyJobLimit || "∞"} jobs, ${livePolicy.fairUseMonthlyQuoteLimit || "∞"} quotes, ${livePolicy.fairUseDailyAiCallsPerUser || "∞"} AI/day) · Cost-recovery add-ons ${livePolicy.keepCostRecoveryAddonsPaid ? "paid" : "free"}.`
                      : "All platform paywalls are currently paused for beta testing."}
                    {promoCountdown && !promoCountdown.isExpired
                      ? ` Offer ends ${promoCountdown.formattedEndDate} (${promoCountdown.daysRemaining}d left).`
                      : ""}
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  handleTabChange("monetization");
                  setTimeout(() => {
                    const el = document.getElementById("monetization-control");
                    el?.scrollIntoView({ behavior: "smooth" });
                  }, 120);
                }}
                className="px-5 py-2.5 rounded-xl bg-white border border-black text-black font-black text-xs hover:bg-slate-100 transition-colors shrink-0 min-h-0"
              >
                Configure Monetization
              </button>
            </motion.div>
          );
        })()}

        {/* Maintenance Banner */}
        {platformConfig?.maintenanceMode && (
          <motion.div 
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-red-600 text-white p-4 rounded-[2rem] flex flex-col sm:flex-row items-center justify-between gap-4 shadow-xl shadow-red-200"
          >
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                <Lock className="w-6 h-6" />
              </div>
              <div className="text-center sm:text-left">
                <p className="font-black text-lg">Maintenance Mode Active</p>
                <p className="text-xs opacity-90 font-medium">
                  The platform is offline for non-admin users. 
                  Started {platformConfig.maintenanceModeStartedAt ? (platformConfig.maintenanceModeStartedAt.seconds ? new Date(platformConfig.maintenanceModeStartedAt.seconds * 1000).toLocaleString() : new Date(platformConfig.maintenanceModeStartedAt).toLocaleString()) : "recently"}.
                </p>
              </div>
            </div>
            <button 
              onClick={() => handleTabChange("settings")}
              className="bg-white text-red-600 px-6 py-3 rounded-2xl font-black text-xs hover:bg-red-50 transition-all shadow-md active:scale-95 w-full sm:w-auto"
            >
              System Settings
            </button>
          </motion.div>
        )}

        {/* Marketplace Beta Mode Banner (Paywall Off) */}
        {/* Header Section */}
        <div className="flex flex-col gap-6">
          <div className="flex items-center gap-5">
            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-[28px] bg-blue-600 flex items-center justify-center shadow-2xl shadow-blue-200 shrink-0 transform -rotate-3">
              <Shield className="w-8 h-8 sm:w-10 sm:h-10 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap mb-1">
                <span className="px-2 py-0.5 bg-blue-100 text-blue-600 text-[10px] font-black rounded-full uppercase tracking-widest">Control Center</span>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shadow-sm shadow-emerald-200" />
                {assignedLocation && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-white border border-black text-[10px] font-black text-black uppercase tracking-wider">
                    <MapPin className="w-3 h-3" />
                    {assignedLocation}
                  </span>
                )}
              </div>
              <h1 className="text-2xl sm:text-4xl font-black text-slate-900 tracking-tight">
                AnyTrader <span className="text-blue-600">Admin</span>
              </h1>
              <p className="text-sm sm:text-base text-slate-500 font-medium">Platform oversight, security & growth analytics.</p>
            </div>
            <div className="ml-auto">
              <button
                type="button"
                onClick={() => {
                  setEntityTreeTarget(null);
                  setShowEntityTreeModal(true);
                }}
                className="px-4 py-2.5 rounded-xl bg-white border border-black text-black font-black text-xs hover:bg-slate-100 transition-colors inline-flex items-center gap-2 shadow-sm"
              >
                <GitBranch className="w-4 h-4 text-black" />
                ID &amp; Tree Explorer
              </button>
            </div>
          </div>

          {/* Persistent Search Bar Area - Positioned exactly where requested */}
          <div className="relative w-full max-w-4xl z-[100]">
            <div className="relative group">
              <Search className="absolute left-6 top-1/2 -translate-y-1/2 w-6 h-6 text-slate-400 group-focus-within:text-blue-600 transition-colors" />
              <input 
                id="admin-global-search"
                type="text" 
                placeholder="Search features, settings or help (⌘K)..." 
                className="w-full pl-16 pr-20 py-5 rounded-[30px] bg-white border-2 border-black focus:outline-none focus:ring-8 focus:ring-blue-600/5 focus:border-blue-600 transition-all text-lg font-bold text-slate-900 shadow-xl shadow-slate-200/50"
                value={featureSearchTerm}
                onChange={(e) => setFeatureSearchTerm(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filteredFeatures.length > 0) {
                    navigateToFeature(filteredFeatures[0]);
                  }
                }}
              />
              <div className="absolute right-6 top-1/2 -translate-y-1/2 flex items-center gap-2">
                <kbd className="hidden sm:flex px-2 py-1 bg-slate-50 rounded-lg text-[10px] font-black text-slate-400 border border-black">⌘K</kbd>
                {featureSearchTerm && (
                  <button 
                    onClick={() => setFeatureSearchTerm("")}
                    className="p-1 hover:bg-slate-100 rounded-full text-slate-400 transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                )}
              </div>
            </div>

            {/* Results Popover */}
            <AnimatePresence>
              {featureSearchTerm.trim() !== "" && (
                <motion.div 
                  initial={{ opacity: 0, y: 10, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 10, scale: 0.98 }}
                  className="absolute top-full left-0 right-0 mt-4 bg-white rounded-[32px] shadow-[0_32px_64px_-16px_rgba(0,0,0,0.2)] border border-black overflow-hidden"
                >
                  <div className="p-4 max-h-[60vh] overflow-y-auto elegant-scrollbar">
                    <div className="space-y-1">
                      {filteredFeatures.map((f) => (
                        <button 
                          key={`${f.tab}-${f.title}`}
                          onClick={() => navigateToFeature(f)}
                          className="w-full p-4 rounded-2xl flex items-center justify-between hover:bg-blue-50/50 transition-all text-left group"
                        >
                          <div className="flex items-center gap-4">
                            <div className="w-12 h-12 rounded-xl bg-slate-50 border border-black flex items-center justify-center text-slate-400 group-hover:bg-blue-600 group-hover:text-white group-hover:border-blue-600 transition-all shadow-sm">
                              {f.icon}
                            </div>
                            <div>
                              <p className="font-bold text-slate-900 group-hover:text-blue-700 transition-colors">{f.title}</p>
                              <p className="text-xs text-slate-400 font-medium">In {f.tab === 'settings' ? 'Global Configs' : f.tab}</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                            <span className="text-[10px] font-black text-blue-600 uppercase tracking-widest">Jump to</span>
                            <ArrowRight className="w-4 h-4 text-blue-600" />
                          </div>
                        </button>
                      ))}
                      {filteredFeatures.length === 0 && (
                        <div className="p-12 text-center text-slate-500 italic flex flex-col items-center gap-4">
                          <Search className="w-12 h-12 text-slate-100" />
                          <p>No matching features found for "{featureSearchTerm}"</p>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="p-4 bg-slate-50 border-t border-black flex items-center justify-between px-8">
                     <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">Tip: Press ESC to clear search</p>
                     <div className="flex items-center gap-1.5 px-3 py-1 bg-white rounded-lg border border-black text-[10px] font-black text-slate-500 uppercase">
                        Administrative Console
                      </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Compact Top Action Bar (Mobile Nav Drawer Toggle + Alert Thresholds) */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              className="lg:hidden px-4 py-2.5 bg-white text-black font-black rounded-xl border border-black flex items-center gap-2 text-xs active:scale-95"
            >
              <Menu className="w-4 h-4" />
              <span>Admin Sections ({activeTab.replace(/_/g, " ")})</span>
              <ChevronDown className={cn("w-4 h-4 transition-transform", mobileNavOpen && "rotate-180")} />
            </button>

            <div className="hidden lg:flex items-center gap-2 text-xs font-bold text-black">
              <span className="px-2.5 py-1 rounded-lg bg-white border border-black uppercase tracking-wider text-[10px] font-black">
                Active Section: {activeTab.replace(/_/g, " ")}
              </span>
              {stats.activeDisputes > 0 && (
                <button
                  type="button"
                  onClick={() => handleTabChange("disputes")}
                  className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 border border-black text-[10px] font-black uppercase"
                >
                  {stats.activeDisputes} Open Dispute{stats.activeDisputes === 1 ? "" : "s"}
                </button>
              )}
              {stats.pendingVerifications > 0 && (
                <button
                  type="button"
                  onClick={() => handleTabChange("verifications")}
                  className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-black text-[10px] font-black uppercase"
                >
                  {stats.pendingVerifications} Pending KYC / Video
                </button>
              )}
            </div>

            {/* Quick Trigger for Alert Threshold Rules */}
            <button
              type="button"
              onClick={() => setShowThresholdModal(true)}
              className="px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-black font-black rounded-xl border border-black shadow-sm transition-all flex items-center gap-2 text-xs shrink-0 active:scale-95"
              title="Configure Real-Time Security Thresholds & Alert Notifications"
            >
              <Zap className="w-4 h-4 text-black fill-current" />
              <span>Alert Thresholds</span>
            </button>
          </div>
        </div>

        {/* Real-Time Security & Misuse Toast Container */}
        <AdminAlertToastContainer
          alerts={activeBreachToasts}
          onDismiss={(id) => setActiveBreachToasts(prev => prev.filter(a => a.id !== id))}
          onOpenDashboard={() => handleTabChange("sentinel_analytics")}
        />

        {/* Real-Time Alert Thresholds Configuration Modal */}
        <AdminAlertThresholdsModal
          isOpen={showThresholdModal}
          onClose={() => setShowThresholdModal(false)}
          onTestBreachTriggered={(breach) => setActiveBreachToasts(prev => [breach, ...prev])}
        />

        {/* Unified ID & Relationship Tree Explorer Modal */}
        <AdminEntityTreeModal
          isOpen={showEntityTreeModal}
          onClose={() => setShowEntityTreeModal(false)}
          initialTarget={entityTreeTarget}
          onNavigate={(path) => navigate(path)}
        />

        {/* Clickable KPI Stats Grid */}
        <div className="grid grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-5">
          <StatCard label="Total Users" value={stats.totalUsers} icon={<Users className="w-5 h-5 text-blue-600" />} color="blue" onClick={() => handleTabChange("users")} />
          <StatCard label="Live Jobs" value={stats.totalJobs} icon={<Briefcase className="w-5 h-5 text-purple-600" />} color="purple" onClick={() => handleTabChange("jobs")} />
          <StatCard label="Hot Disputes" value={stats.activeDisputes} icon={<AlertTriangle className="w-5 h-5 text-red-600" />} color="red" onClick={() => handleTabChange("disputes")} />
          <StatCard label="Pending KYC & Video" value={stats.pendingVerifications} icon={<ShieldCheck className="w-5 h-5 text-amber-600" />} color="amber" onClick={() => handleTabChange("verifications")} />
          <div className="hidden xl:block">
            <StatCard label="System Staff" value={stats.staffCount} icon={<Lock className="w-5 h-5 text-slate-700" />} color="indigo" onClick={() => handleTabChange("team")} />
          </div>
        </div>

        {/* Grouped Sidebar + Main Workspace Layout */}
        {(() => {
          const navGroups: Array<{
            title: string;
            items: Array<{ id: AdminTabId; label: string; icon: React.ReactNode; badge?: number }>;
          }> = [
            {
              title: "Operations",
              items: [
                { id: "users" as AdminTabId, label: "Users", icon: <Users className="w-4 h-4" /> },
                { id: "jobs" as AdminTabId, label: "Jobs", icon: <Briefcase className="w-4 h-4" /> },
                { id: "guest_jobs" as AdminTabId, label: "Guest Jobs", icon: <Ghost className="w-4 h-4" /> },
                { id: "verifications" as AdminTabId, label: "KYC & Video", icon: <CheckCircle2 className="w-4 h-4" />, badge: stats.pendingVerifications },
                { id: "disputes" as AdminTabId, label: "Disputes", icon: <Scale className="w-4 h-4" />, badge: stats.activeDisputes },
                { id: "reviews" as AdminTabId, label: "Reviews", icon: <Star className="w-4 h-4" /> },
              ],
            },
            {
              title: "Commerce & Growth",
              items: [
                { id: "monetization" as AdminTabId, label: "Tiers & Fees", icon: <DollarSign className="w-4 h-4" /> },
                { id: "supply_network" as AdminTabId, label: "Supply Network", icon: <Store className="w-4 h-4" />, badge: supplyNetworkBadgeCount },
                { id: "subscriptions" as AdminTabId, label: "Subscriptions", icon: <CreditCard className="w-4 h-4" /> },
                { id: "advertising" as AdminTabId, label: "Banner Ads", icon: <Tag className="w-4 h-4" /> },
                { id: "affiliates" as AdminTabId, label: "Affiliates", icon: <LinkIcon className="w-4 h-4" /> },
                { id: "categories" as AdminTabId, label: "Categories", icon: <Tags className="w-4 h-4" /> },
                { id: "broadcast" as AdminTabId, label: "Broadcast", icon: <Megaphone className="w-4 h-4" /> },
              ],
            },
            {
              title: "Finance & Risk",
              items: [
                { id: "reconciliation" as AdminTabId, label: "Reconcile", icon: <ShieldCheck className="w-4 h-4" /> },
                { id: "risk" as AdminTabId, label: "Risk Monitor", icon: <ShieldAlert className="w-4 h-4" /> },
                { id: "sentinel_analytics" as AdminTabId, label: "Deals & Sentinel", icon: <Zap className="w-4 h-4" /> },
              ],
            },
            {
              title: "Analytics & AI",
              items: [
                { id: "analytics" as AdminTabId, label: "Stats", icon: <BarChart3 className="w-4 h-4" /> },
                { id: "insights" as AdminTabId, label: "AI Insights", icon: <Sparkles className="w-4 h-4" /> },
                { id: "trends" as AdminTabId, label: "Category Trends", icon: <TrendingUp className="w-4 h-4" /> },
                { id: "ai_agents" as AdminTabId, label: "AI Agents", icon: <Bot className="w-4 h-4" /> },
                { id: "ai_intelligence" as AdminTabId, label: "AI Training & APIs", icon: <Cpu className="w-4 h-4" /> },
              ],
            },
            {
              title: "System & Governance",
              items: [
                { id: "settings" as AdminTabId, label: "Configs", icon: <Settings className="w-4 h-4" /> },
                { id: "ops_health" as AdminTabId, label: "Ops Health & Flags", icon: <Activity className="w-4 h-4" /> },
                { id: "security" as AdminTabId, label: "System & Security", icon: <Key className="w-4 h-4" /> },
                { id: "gdpr" as AdminTabId, label: "GDPR & Privacy", icon: <FileCheck2 className="w-4 h-4" /> },
                { id: "team" as AdminTabId, label: "Staff", icon: <Shield className="w-4 h-4" /> },
                { id: "logs" as AdminTabId, label: "Audit Logs", icon: <FileText className="w-4 h-4" /> },
              ],
            },
          ]
            .map((group) => ({
              ...group,
              items: group.items.filter((item) => canViewAnyTraderTab(item.id)),
            }))
            .filter((group) => group.items.length > 0);

          return mobileNavOpen ? (
            <div className="lg:hidden bg-white rounded-2xl border border-black p-4 space-y-4">
              {navGroups.map((group) => (
                <div key={group.title} className="space-y-1.5">
                  <p className="text-[10px] font-black uppercase tracking-wider text-slate-600 px-2">{group.title}</p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {group.items.map((item) => {
                      const isActive = activeTab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            handleTabChange(item.id);
                            setMobileNavOpen(false);
                          }}
                          className={cn(
                            "flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold border transition-all text-left",
                            isActive
                              ? "bg-slate-900 text-white border-black"
                              : "bg-slate-50 text-black border-black hover:bg-slate-100"
                          )}
                        >
                          <span className="flex items-center gap-1.5 truncate">
                            {item.icon}
                            <span className="truncate">{item.label}</span>
                          </span>
                          {item.badge && item.badge > 0 ? (
                            <span className={cn("px-1.5 py-0.5 rounded-md text-[10px] font-black", isActive ? "bg-red-500 text-white" : "bg-red-600 text-white")}>
                              {item.badge}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : null;
        })()}

        <div className="flex flex-col lg:flex-row gap-6 items-start">
          {/* Desktop Grouped Sidebar */}
          <aside className="hidden lg:flex w-60 shrink-0 sticky top-6 bg-white rounded-2xl border border-black p-3 flex-col gap-4 max-h-[calc(100vh-3rem)] overflow-y-auto">
            {([
              {
                title: "Operations",
                items: [
                  { id: "users" as AdminTabId, label: "Users", icon: <Users className="w-4 h-4" /> },
                  { id: "jobs" as AdminTabId, label: "Jobs", icon: <Briefcase className="w-4 h-4" /> },
                  { id: "guest_jobs" as AdminTabId, label: "Guest Jobs", icon: <Ghost className="w-4 h-4" /> },
                  { id: "verifications" as AdminTabId, label: "KYC & Video", icon: <CheckCircle2 className="w-4 h-4" />, badge: stats.pendingVerifications },
                  { id: "disputes" as AdminTabId, label: "Disputes", icon: <Scale className="w-4 h-4" />, badge: stats.activeDisputes },
                  { id: "reviews" as AdminTabId, label: "Reviews", icon: <Star className="w-4 h-4" /> },
                ],
              },
              {
                title: "Commerce & Growth",
                items: [
                  { id: "monetization" as AdminTabId, label: "Tiers & Fees", icon: <DollarSign className="w-4 h-4" /> },
                  { id: "supply_network" as AdminTabId, label: "Supply Network", icon: <Store className="w-4 h-4" />, badge: supplyNetworkBadgeCount },
                  { id: "subscriptions" as AdminTabId, label: "Subscriptions", icon: <CreditCard className="w-4 h-4" /> },
                  { id: "advertising" as AdminTabId, label: "Banner Ads", icon: <Tag className="w-4 h-4" /> },
                  { id: "affiliates" as AdminTabId, label: "Affiliates", icon: <LinkIcon className="w-4 h-4" /> },
                  { id: "categories" as AdminTabId, label: "Categories", icon: <Tags className="w-4 h-4" /> },
                  { id: "broadcast" as AdminTabId, label: "Broadcast", icon: <Megaphone className="w-4 h-4" /> },
                ],
              },
              {
                title: "Finance & Risk",
                items: [
                  { id: "reconciliation" as AdminTabId, label: "Reconcile", icon: <ShieldCheck className="w-4 h-4" /> },
                  { id: "risk" as AdminTabId, label: "Risk Monitor", icon: <ShieldAlert className="w-4 h-4" /> },
                  { id: "sentinel_analytics" as AdminTabId, label: "Deals & Sentinel", icon: <Zap className="w-4 h-4" /> },
                ],
              },
              {
                title: "Analytics & AI",
                items: [
                  { id: "analytics" as AdminTabId, label: "Stats", icon: <BarChart3 className="w-4 h-4" /> },
                  { id: "insights" as AdminTabId, label: "AI Insights", icon: <Sparkles className="w-4 h-4" /> },
                  { id: "trends" as AdminTabId, label: "Category Trends", icon: <TrendingUp className="w-4 h-4" /> },
                  { id: "ai_agents" as AdminTabId, label: "AI Agents", icon: <Bot className="w-4 h-4" /> },
                  { id: "ai_intelligence" as AdminTabId, label: "AI Training & APIs", icon: <Cpu className="w-4 h-4" /> },
                ],
              },
              {
                title: "System & Governance",
                items: [
                  { id: "settings" as AdminTabId, label: "Configs", icon: <Settings className="w-4 h-4" /> },
                  { id: "ops_health" as AdminTabId, label: "Ops Health & Flags", icon: <Activity className="w-4 h-4" /> },
                  { id: "security" as AdminTabId, label: "System & Security", icon: <Key className="w-4 h-4" /> },
                  { id: "gdpr" as AdminTabId, label: "GDPR & Privacy", icon: <FileCheck2 className="w-4 h-4" /> },
                  { id: "team" as AdminTabId, label: "Staff", icon: <Shield className="w-4 h-4" /> },
                  { id: "logs" as AdminTabId, label: "Audit Logs", icon: <FileText className="w-4 h-4" /> },
                ],
              },
            ])
              .map((group) => ({
                ...group,
                items: group.items.filter((item) => canViewAnyTraderTab(item.id)),
              }))
              .filter((group) => group.items.length > 0)
              .map((group) => (
              <div key={group.title} className="space-y-1">
                <p className="px-2.5 text-[10px] font-black uppercase tracking-widest text-slate-500">
                  {group.title}
                </p>
                {group.items.map((item) => {
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleTabChange(item.id)}
                      className={cn(
                        "w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold transition-all text-left",
                        isActive
                          ? "bg-slate-900 text-white border border-black shadow-sm"
                          : "text-black hover:bg-slate-100 border border-transparent"
                      )}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span className={cn(isActive ? "text-blue-400" : "text-slate-600")}>{item.icon}</span>
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge && item.badge > 0 ? (
                        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-black bg-red-600 text-white shrink-0">
                          {item.badge}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </aside>

        {/* Dynamic Interface Container */}
        <div className="flex-1 min-w-0 w-full bg-white rounded-3xl border border-black shadow-xl shadow-slate-200/50 overflow-hidden flex flex-col min-h-[700px]">
          {!canViewAnyTraderTab(activeTab) ? (
            <div className="p-12 flex flex-col items-center justify-center text-center space-y-3 my-auto">
              <ShieldAlert className="w-10 h-10 text-black" />
              <h3 className="text-base font-black text-black">Section Restricted</h3>
              <p className="text-xs font-medium text-black max-w-sm">
                Your assigned permissions do not include the "{activeTab.replace(/_/g, " ")}" section.
              </p>
            </div>
          ) : (
            <>
          {/* Contextual Action & Filter Bar (only rendered on list tabs that consume search/filter) */}
          {(activeTab === "users" || activeTab === "jobs" || activeTab === "logs") && (
          <div className="p-5 sm:p-6 border-b border-black flex flex-col md:flex-row gap-4 items-stretch md:items-center bg-slate-50/40">
            <div className="relative flex-1 group">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500 group-focus-within:text-blue-600 transition-colors" />
              <input 
                type="text" 
                placeholder={activeTab === 'jobs' ? "Search title or Job ID..." : activeTab === "logs" ? "Search audit actions or target IDs..." : "Find users by name, email, or role..."}
                className="w-full pl-12 pr-5 py-3 rounded-xl bg-white border border-black focus:outline-none focus:ring-4 focus:ring-blue-600/5 focus:border-blue-600 transition-all text-sm font-bold text-black shadow-sm"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            
            <div className="flex items-center gap-3">
              {activeTab !== "logs" && (
              <div className="flex items-center bg-white p-1 rounded-xl border border-black shadow-sm">
                <div className="flex items-center gap-2 px-3 py-2 bg-slate-50 rounded-lg border border-black">
                  <Filter className="w-4 h-4 text-slate-600" />
                  <select 
                    className="text-xs font-black text-black bg-transparent border-none focus:ring-0 cursor-pointer min-w-[120px]"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  >
                    <option value="all">ALL DATA</option>
                    {activeTab === "users" && (
                      <>
                        <option value="homeowner">HOMEOWNERS</option>
                        <option value="tradesperson">TRADERS</option>
                        <option value="business">BUSINESS</option>
                        <option value="pending">PENDING KYC</option>
                        <option value="verified">VERIFIED</option>
                      </>
                    )}
                    {activeTab === "jobs" && (
                      <>
                        <option value="posted">NEW POSTS</option>
                        <option value="emergency">EMERGENCY</option>
                        <option value="quoting">QUOTING</option>
                        <option value="in_progress">ACTIVE</option>
                        <option value="disputed">DISPUTES</option>
                        <option value="completed">COMPLETED</option>
                      </>
                    )}
                  </select>
                </div>
              </div>
              )}

              {activeTab === "users" && filteredGuestUsers.length > 0 && (
                <button 
                  type="button"
                  onClick={() => setShowGuestDeleteModal(true)}
                  disabled={isSubmitting}
                  className="bg-red-50 text-red-700 px-3.5 py-2.5 rounded-xl hover:bg-red-100 transition-all disabled:opacity-50 border border-black active:scale-95 flex items-center gap-1.5 text-xs font-black"
                  title="Purge Guest Accounts"
                >
                  {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  <span>Purge Guests ({filteredGuestUsers.length})</span>
                </button>
              )}
            </div>
          </div>
          )}

          {/* Table Surface */}
          <div className="flex-1 relative overflow-x-auto elegant-scrollbar">
          {/* Bulk Action Bar */}
          <AnimatePresence>
            {activeTab === "users" && selectedUserIds.length > 0 && (
              <motion.div 
                initial={{ opacity: 0, y: -20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -20 }}
                className="sticky top-0 left-0 right-0 z-[60] bg-blue-600 text-white p-4 flex items-center justify-between shadow-xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center gap-3">
                  <button 
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedUserIds([]);
                    }}
                    className="p-2 hover:bg-white/20 rounded-lg transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                  <div className="flex flex-col">
                    <span className="text-sm font-bold leading-none">{selectedUserIds.length} selected</span>
                    <button 
                      onClick={(e) => {
                        e.stopPropagation();
                        const visibleUsers = isUsersExpanded ? filteredUsers : filteredUsers.slice(0, 3);
                        const allVisibleIds = visibleUsers.map(u => u.id);
                        setSelectedUserIds(Array.from(new Set([...selectedUserIds, ...allVisibleIds])));
                      }}
                      className="text-[10px] text-blue-100 hover:text-white transition-colors font-bold uppercase mt-1 text-left"
                    >
                      Select All Visible
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button 
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowBulkDeleteModal(true);
                    }}
                    disabled={isSubmitting}
                    className="flex items-center gap-2 bg-white text-red-600 px-5 py-2.5 rounded-xl text-xs font-bold hover:bg-red-50 transition-all disabled:opacity-50 shadow-sm active:scale-95"
                  >
                    {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                    Delete Selected
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="overflow-x-auto">
            {activeTab === "guest_jobs" && (
              <GuestJobs jobs={jobs} users={users} showToast={showToast} />
            )}

            {activeTab === "users" && (
              <div className="flex flex-col">
                {/* Desktop View Table */}
                <table className="w-full text-left border-collapse hidden md:table">
                  <thead>
                    <tr className="bg-slate-50/50">
                      <th className="p-4 w-10">
                        <input 
                          type="checkbox" 
                          className="rounded border-black text-blue-600 focus:ring-blue-600"
                          checked={selectedUserIds.length > 0 && (isUsersExpanded ? filteredUsers : filteredUsers.slice(0, 3)).every(u => selectedUserIds.includes(u.id))}
                          onChange={(e) => {
                            const visibleUsers = isUsersExpanded ? filteredUsers : filteredUsers.slice(0, 3);
                            if (e.target.checked) {
                              const newSelected = Array.from(new Set([...selectedUserIds, ...visibleUsers.map(u => u.id)]));
                              setSelectedUserIds(newSelected);
                            } else {
                              const visibleIds = visibleUsers.map(u => u.id);
                              setSelectedUserIds(selectedUserIds.filter(id => !visibleIds.includes(id)));
                            }
                          }}
                        />
                      </th>
                      <th className="p-4 text-xs font-black text-slate-400 uppercase tracking-widest">User Details</th>
                      <th className="p-4 text-xs font-black text-slate-400 uppercase tracking-widest">Platform Role</th>
                      <th className="p-4 text-xs font-black text-slate-400 uppercase tracking-widest">Tier</th>
                      <th className="p-4 text-xs font-black text-slate-400 uppercase tracking-widest">Status</th>
                      <th className="p-4 text-xs font-black text-slate-400 uppercase tracking-widest">Joined</th>
                      <th className="p-4 text-xs font-black text-slate-400 uppercase tracking-widest text-right flex items-center justify-end gap-2">
                        <button 
                          onClick={(e) => { e.stopPropagation(); setIsUsersExpanded(!isUsersExpanded); }}
                          className="hover:text-blue-600 transition-colors p-1"
                          title={isUsersExpanded ? "Show Top 3 Only" : "Show All Users"}
                        >
                          {isUsersExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        </button>
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100/50">
                    {(isUsersExpanded ? filteredUsers : filteredUsers.slice(0, 3)).map(u => (
                  <tr key={`desktop-${u.id}`} className={cn(
                    "hover:bg-slate-50/30 transition-colors cursor-pointer",
                    selectedUserIds.includes(u.id) && "bg-blue-50/50"
                  )} onClick={() => navigate(`/profile/${u.id}`)}>
                    <td className="p-4" onClick={(e) => e.stopPropagation()}>
                      {(() => {
                        const isProtected = u.id === user?.uid || 
                                          u.role === "admin" ||
                                          u.role === "ecosystem_manager";
                        
                        if (isProtected) return (
                          <div className="flex justify-center">
                            <span title={u.role === "admin" ? "Staff Account (Protected from Bulk Delete)" : "Protected Account"}>
                              <Lock className="w-4 h-4 text-slate-300" />
                            </span>
                          </div>
                        );
                        
                        return (
                          <input 
                            type="checkbox" 
                            className="rounded border-black text-blue-600 focus:ring-blue-600"
                            checked={selectedUserIds.includes(u.id)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedUserIds([...selectedUserIds, u.id]);
                              } else {
                                setSelectedUserIds(selectedUserIds.filter(id => id !== u.id));
                              }
                            }}
                          />
                        );
                      })()}
                    </td>
                        <td className="p-4">
                          <div className="flex items-center gap-3">
                            <div className="w-12 h-12 rounded-2xl bg-slate-100 overflow-hidden shadow-sm border border-black">
                              {u.avatarUrl ? (
                                <img src={u.avatarUrl} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center bg-slate-100 text-slate-400 font-black text-lg">
                                  {u.name?.charAt(0)}
                                </div>
                              )}
                            </div>
                            <div>
                              <div className="flex items-center gap-1.5 mb-0.5">
                                <p className="font-black text-slate-900 text-sm group-hover:text-blue-600 transition-colors uppercase tracking-tight">{u.name}</p>
                                {(u.isAnonymous || !u.email) && (
                                  <span className="text-[7px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded-full font-black uppercase tracking-wider">Guest</span>
                                )}
                              </div>
                              <p className="text-xs text-slate-400 font-medium">{u.email || "No email provided"}</p>
                            </div>
                          </div>
                        </td>
                    <td className="p-4">
                      <div className="flex flex-col gap-1">
                        <span className={cn(
                          "text-[10px] font-bold uppercase px-2 py-0.5 rounded-full w-fit",
                          u.role === "admin" ? "bg-red-50 text-red-600" : 
                          u.role === "tradesperson" ? "bg-blue-50 text-blue-600" : 
                          "bg-slate-50 text-slate-600"
                        )}>
                          {u.role}
                        </span>
                        {u.memberId && (
                          <span className="text-[9px] font-black tracking-widest text-[#1e3a5f] bg-[#1e3a5f]/5 px-1.5 py-0.5 rounded border border-[#1e3a5f]/10 w-fit">
                            {u.memberId}
                          </span>
                        )}
                        {u.isFoundingMember && (
                          <span className="text-[9px] font-black uppercase text-orange-600 bg-orange-50 px-1.5 py-0.5 rounded border border-orange-100 flex items-center gap-1 w-fit">
                            <Award className="w-2.5 h-2.5 fill-current" />
                            Founding
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-4">
                      {u.role === "tradesperson" ? (
                        <div className="flex flex-col gap-1.5">
                          <select
                            value={u.tierId || "Basic"}
                            onClick={(e) => e.stopPropagation()}
                            onChange={async (e) => {
                              const newTier = e.target.value;
                              try {
                                const idToken = user ? await user.getIdToken() : "";
                                if (!idToken) throw new Error("Admin authentication required.");
                                const res = await fetch(`/api/admin/users/${encodeURIComponent(u.id)}/attributes`, {
                                  method: "POST",
                                  headers: {
                                    "Content-Type": "application/json",
                                    Authorization: `Bearer ${idToken}`,
                                  },
                                  body: JSON.stringify({ tierId: newTier }),
                                });
                                const data = await res.json().catch(() => ({}));
                                if (!res.ok || !data?.success) {
                                  throw new Error(data?.error || `Failed to update tier (${res.status})`);
                                }
                                showToast("Success", `Updated ${u.name}'s tier to ${newTier}`);
                              } catch (err: any) {
                                console.error(err);
                                showToast("Error", err?.message || "Failed to update tier", "error");
                              }
                            }}
                            className="text-[10px] font-bold text-blue-600 bg-blue-50 border-none rounded-lg focus:ring-0 py-1"
                          >
                            {(platformConfig?.feeTiers || []).map((t: any) => (
                              <option key={t.name} value={t.name}>{t.name}</option>
                            ))}
                            {!(platformConfig?.feeTiers || []).find((t: any) => t.name === (u.tierId || "Basic")) && (
                              <option value={u.tierId || "Basic"}>{u.tierId || "Basic"}</option>
                            )}
                          </select>
                          {u.phantomFeesSaved > 0 && (
                            <span className="text-[9px] font-bold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-100 w-fit">
                              ROI: £{u.phantomFeesSaved.toFixed(2)}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-[10px] text-slate-400">-</span>
                      )}
                    </td>
                    <td className="p-4">
                      {(u.role === "tradesperson" || (u.role === "business" && u.businessLayer !== "properties")) && (
                        <span className={cn(
                          "text-[10px] font-bold uppercase px-2 py-0.5 rounded-full",
                          u.verificationStatus === "auditioned" ? "bg-amber-100 text-amber-700 border border-amber-200" :
                          u.verificationStatus === "vetted" ? "bg-emerald-100 text-emerald-700 border border-emerald-200" :
                          u.verificationStatus === "verified" ? "bg-indigo-50 text-indigo-600 border border-indigo-100" : 
                          u.verificationStatus === "provisional" ? "bg-blue-50 text-blue-700 border border-blue-200" :
                          u.verificationStatus === "pending" ? "bg-orange-50 text-orange-600 border border-orange-100" : 
                          "bg-slate-50 text-slate-400"
                        )}>
                          {u.verificationStatus || "unverified"}
                        </span>
                      )}
                    </td>
                    <td className="p-4 text-xs text-slate-500">
                      {u.createdAt ? (
                        u.createdAt.seconds ? new Date(u.createdAt.seconds * 1000).toLocaleDateString() : 
                        new Date(u.createdAt).toLocaleDateString() === "Invalid Date" ? "N/A" : new Date(u.createdAt).toLocaleDateString()
                      ) : "N/A"}
                    </td>
                        <td className="p-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {(u.role === "tradesperson" || (u.role === "business" && u.businessLayer !== "properties")) && (
                              <div className="flex items-center gap-1 border-r border-black pr-2 mr-2">
                                {(u.verificationStatus === "pending" || u.verificationStatus === "provisional") && (
                                  <>
                                    <button onClick={(e) => { e.stopPropagation(); handleVerifyTradesperson(u.id, "verified"); }} className="p-2 text-emerald-600 bg-emerald-50 hover:bg-emerald-100 rounded-xl transition-all shadow-sm" title="Approve Identity">
                                      <UserCheck className="w-4 h-4" />
                                    </button>
                                    <button onClick={(e) => { e.stopPropagation(); handleVerifyTradesperson(u.id, "rejected"); }} className="p-2 text-red-600 bg-red-50 hover:bg-red-100 rounded-xl transition-all shadow-sm" title="Reject Identity">
                                      <UserX className="w-4 h-4" />
                                    </button>
                                  </>
                                )}
                                {(u.verificationStatus === "verified" || u.verificationStatus === "pending" || u.verificationStatus === "provisional") && (
                                  <button onClick={(e) => { e.stopPropagation(); handleVerifyTradesperson(u.id, "vetted"); }} className="p-2 text-emerald-700 bg-emerald-100 hover:bg-emerald-200 rounded-xl transition-all shadow-sm" title="Mark as Vetted">
                                    <ShieldCheck className="w-4 h-4" />
                                  </button>
                                )}
                                {(u.verificationStatus === "vetted" || u.verificationStatus === "verified" || u.verificationStatus === "pending" || u.verificationStatus === "provisional") && (
                                  <button onClick={(e) => { e.stopPropagation(); handleVerifyTradesperson(u.id, "auditioned"); }} className="p-2 text-amber-700 bg-amber-100 hover:bg-amber-200 rounded-xl transition-all shadow-sm" title="Mark as Auditioned">
                                    <Medal className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            )}
                            
                            <button 
                              onClick={async (e) => { 
                                e.stopPropagation(); 
                                const isCurrentlyFounding = u.isFoundingMember || false;
                                try {
                                  const idToken = user ? await user.getIdToken() : "";
                                  if (!idToken) throw new Error("Admin authentication required.");
                                  const res = await fetch(`/api/admin/users/${encodeURIComponent(u.id)}/attributes`, {
                                    method: "POST",
                                    headers: {
                                      "Content-Type": "application/json",
                                      Authorization: `Bearer ${idToken}`,
                                    },
                                    body: JSON.stringify({ isFoundingMember: !isCurrentlyFounding }),
                                  });
                                  const data = await res.json().catch(() => ({}));
                                  if (!res.ok || !data?.success) {
                                    throw new Error(data?.error || `Failed to update Founding status (${res.status})`);
                                  }
                                  showToast("Success", `${isCurrentlyFounding ? 'Removed' : 'Added'} Founding Member status for ${u.name}`);
                                } catch (err: any) {
                                  console.error(err);
                                  showToast("Error", err?.message || "Failed to update Founding status", "error");
                                }
                              }} 
                              className={cn(
                                "p-2 rounded-xl transition-all shadow-sm",
                                u.isFoundingMember ? "text-orange-600 bg-orange-50 hover:bg-orange-100" : "text-slate-400 bg-slate-50 hover:bg-slate-100"
                              )}
                              title={u.isFoundingMember ? "Remove Founding Status" : "Make Founding Member"}
                            >
                              <Award className="w-4 h-4" />
                            </button>

                            <button 
                              onClick={(e) => { e.stopPropagation(); exportUserPerformanceReport(u); }}
                              className="p-2 text-blue-600 bg-blue-50 hover:bg-blue-100 rounded-xl transition-all shadow-sm"
                              title="Download Activity Report"
                            >
                              <BarChart3 className="w-4 h-4" />
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEntityTreeTarget({
                                  entityType: "profile",
                                  entityId: u.id,
                                  label: u.memberId || u.id,
                                });
                                setShowEntityTreeModal(true);
                              }}
                              className="p-2 text-black bg-white hover:bg-slate-100 border border-black rounded-xl transition-all shadow-sm"
                              title="Inspect Full Profile & Job Tree"
                            >
                              <GitBranch className="w-4 h-4" />
                            </button>

                            {isServiceProviderProfile(u) && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPortfolioModerationUser(u);
                                }}
                                className="px-2 py-1.5 text-black bg-slate-50 hover:bg-slate-200 border border-black rounded-xl transition-all shadow-sm inline-flex items-center gap-1 text-[11px] font-black min-h-0"
                                title="Moderate Trader Portfolio Photos"
                              >
                                <Camera className="w-3.5 h-3.5" />
                                <span className="tabular-nums">
                                  {extractCanonicalPortfolioMedia(u).length}
                                </span>
                              </button>
                            )}

                            <button 
                              onClick={(e) => { e.stopPropagation(); handleToggleStaffStatus(u.id, u.isDisabled || false); }}
                              className={cn(
                                "p-2 rounded-xl transition-all shadow-sm",
                                u.isDisabled ? "text-emerald-600 bg-emerald-50 hover:bg-emerald-100" : "text-amber-600 bg-amber-50 hover:bg-amber-100"
                              )}
                              title={u.isDisabled ? "Resume Access" : "Suspend Access"}
                            >
                              {u.isDisabled ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
                            </button>

                            <button onClick={(e) => { e.stopPropagation(); handleDeleteUser(u.id); }} className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-all shadow-sm">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {/* Mobile View Cards */}
                <div className="md:hidden">
                  <div className="p-4 flex justify-between items-center bg-white border-b border-black">
                    <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest">User Directory</h3>
                    {filteredUsers.length > 3 && (
                      <button 
                        onClick={() => setIsUsersExpanded(!isUsersExpanded)}
                        className="flex items-center gap-2 text-[10px] font-black uppercase text-blue-600 bg-blue-50 px-3 py-1.5 rounded-xl hover:bg-blue-100 transition-all tracking-widest"
                      >
                        {isUsersExpanded ? (
                          <>HIDE <ChevronUp className="w-3 h-3" /></>
                        ) : (
                          <>SHOW ALL ({filteredUsers.length}) <ChevronDown className="w-3 h-3" /></>
                        )}
                      </button>
                    )}
                  </div>
                  <div className="divide-y divide-slate-100">
                    {(isUsersExpanded ? filteredUsers : filteredUsers.slice(0, 3)).map(u => (
                    <div key={`mobile-${u.id}`} className="p-5 space-y-4 hover:bg-slate-50/50 transition-colors active:bg-slate-100">
                      <div className="flex items-start justify-between">
                        <div className="flex items-center gap-4">
                          <div className="w-14 h-14 rounded-2xl bg-white shadow-xl shadow-slate-200 overflow-hidden border border-black">
                            {u.avatarUrl ? (
                              <img src={u.avatarUrl} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center bg-slate-100 text-slate-400 font-black text-xl">
                                {u.name?.charAt(0)}
                              </div>
                            )}
                          </div>
                          <div>
                            <div className="flex items-center gap-2 mb-1">
                              <p className="font-black text-slate-900 text-base leading-none tracking-tight uppercase">{u.name}</p>
                              <span className={cn(
                                "text-[8px] font-black uppercase px-2 py-0.5 rounded-full",
                                u.role === "admin" ? "bg-red-100 text-red-600" : 
                                u.role === "tradesperson" ? "bg-blue-100 text-blue-600" : 
                                "bg-slate-100 text-slate-600"
                              )}>
                                {u.role}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400 font-bold truncate max-w-[180px]">{u.email || "No Email (Guest Account)"}</p>
                          </div>
                        </div>
                        <input 
                          type="checkbox" 
                          className="rounded-[8px] w-6 h-6 border-black text-blue-600 focus:ring-blue-600 shadow-sm"
                          checked={selectedUserIds.includes(u.id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedUserIds([...selectedUserIds, u.id]);
                            } else {
                              setSelectedUserIds(selectedUserIds.filter(id => id !== u.id));
                            }
                          }}
                        />
                      </div>

                      <div className="flex items-center justify-between bg-white p-3 rounded-2xl border border-black shadow-sm">
                        <div>
                          <p className="text-[9px] font-black text-slate-300 uppercase tracking-widest mb-1">Plan Tier</p>
                          {u.role === "tradesperson" ? (
                            <p className="text-[13px] font-black text-blue-600 uppercase">{u.tierId || "Basic"}</p>
                          ) : <p className="text-[13px] font-black text-slate-400">Regular</p>}
                        </div>
                        <div className="text-right">
                          <p className="text-[9px] font-black text-slate-300 uppercase tracking-widest mb-1">KYC STATUS</p>
                          <p className={cn(
                            "text-[13px] font-black uppercase",
                            u.verificationStatus === "auditioned" ? "text-amber-500" :
                            u.verificationStatus === "vetted" ? "text-emerald-500" :
                            u.verificationStatus === "verified" ? "text-indigo-500" : 
                            u.verificationStatus === "provisional" ? "text-blue-600" :
                            u.verificationStatus === "pending" ? "text-orange-500" : "text-slate-400"
                          )}>
                            {u.verificationStatus || "Pending"}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {(u.role === "tradesperson" || (u.role === "business" && u.businessLayer !== "properties")) && (
                          <div className="flex-1 flex gap-2">
                            {(u.verificationStatus === "pending" || u.verificationStatus === "provisional") && (
                              <>
                                <button onClick={() => handleVerifyTradesperson(u.id, "verified")} className="flex-1 bg-indigo-600 text-white font-black py-4 rounded-2xl shadow-lg shadow-indigo-100 active:scale-95 transition-all text-xs uppercase tracking-widest">Verify</button>
                                <button onClick={() => handleVerifyTradesperson(u.id, "rejected")} className="px-4 bg-red-50 text-red-600 font-black py-4 rounded-2xl border border-red-100 active:scale-95 transition-all text-xs uppercase tracking-widest">Deny</button>
                              </>
                            )}
                            {(u.verificationStatus === "verified" || u.verificationStatus === "pending" || u.verificationStatus === "provisional") && (
                              <button onClick={() => handleVerifyTradesperson(u.id, "vetted")} className="flex-1 bg-emerald-600 text-white font-black py-4 rounded-2xl shadow-lg shadow-emerald-100 active:scale-95 transition-all text-[10px] uppercase tracking-widest">Vet Pro</button>
                            )}
                            {(u.verificationStatus === "vetted" || u.verificationStatus === "verified" || u.verificationStatus === "pending" || u.verificationStatus === "provisional") && (
                              <button onClick={() => handleVerifyTradesperson(u.id, "auditioned")} className="flex-1 bg-amber-500 text-white font-black py-4 rounded-2xl shadow-lg shadow-amber-100 active:scale-95 transition-all text-[10px] uppercase tracking-widest">Audition</button>
                            )}
                          </div>
                        )}
                        {u.role !== "tradesperson" && !(u.role === "business" && u.businessLayer !== "properties") && (
                          <>
                            <button 
                              onClick={() => { exportUserPerformanceReport(u); }}
                              className="w-14 h-14 flex items-center justify-center bg-blue-50 text-blue-600 rounded-2xl border border-blue-100 active:scale-90 transition-all shadow-sm"
                            >
                              <BarChart3 className="w-5 h-5" />
                            </button>
                            <button 
                              onClick={() => handleToggleStaffStatus(u.id, u.isDisabled || false)}
                              className={cn(
                                "flex-1 py-4 rounded-2xl font-black text-[10px] uppercase shadow-lg active:scale-95 transition-all tracking-widest",
                                u.isDisabled ? "bg-emerald-600 text-white shadow-emerald-100" : "bg-amber-500 text-white shadow-amber-100"
                              )}
                            >
                              {u.isDisabled ? "Restore Access" : "Revoke Access"}
                            </button>
                            <button 
                              onClick={() => handleDeleteUser(u.id)}
                              className="w-14 h-14 bg-red-50 text-red-600 flex items-center justify-center rounded-2xl border border-red-100 active:scale-95 transition-all shadow-sm"
                            >
                              <Trash2 className="w-5 h-5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                  </div>
                </div>
              </div>
            )}

          {activeTab === "jobs" && (
            <div className="flex flex-col">
              <table className="w-full text-left border-collapse hidden md:table">
              <thead>
                <tr className="bg-slate-50/50">
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider">Job Title</th>
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider">Category</th>
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider">Status</th>
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider">Posted</th>
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider text-right flex items-center justify-end gap-2">
                    <button 
                      onClick={(e) => { e.stopPropagation(); setIsJobsExpanded(!isJobsExpanded); }}
                      className="hover:text-blue-600 transition-colors p-1"
                      title={isJobsExpanded ? "Show Top 3 Only" : "Show All Jobs"}
                    >
                      {isJobsExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                    Actions
                  </th>
                </tr>
              </thead>
                <tbody className="divide-y divide-slate-100/50">
                  {(isJobsExpanded ? filteredJobs : filteredJobs.slice(0, 3)).map(j => (
                    <tr key={`desktop-job-${j.id}`} className="hover:bg-slate-50/50 transition-colors group cursor-pointer" onClick={() => navigate(`/job/${j.id}`)}>
                      <td className="p-4">
                        <div className="flex items-center gap-2 mb-1">
                          <p className="font-black text-slate-900 text-sm group-hover:text-blue-600 transition-colors">{j.title}</p>
                          {(() => {
                            const homeowner = users.find(u => u.id === j.homeownerId);
                            if (!homeowner || homeowner.isAnonymous || !homeowner.email) {
                              return (
                                <span className="text-[7px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded-full font-black uppercase tracking-wider">Guest Post</span>
                              );
                            }
                            return null;
                          })()}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest bg-slate-50 px-1.5 py-0.5 rounded-md border border-black">{j.jobNo || "NO ID"}</span>
                          <span className="text-[9px] font-black text-blue-500 uppercase tracking-widest">{j.postcode}</span>
                        </div>
                      </td>
                      <td className="p-4">
                        <span className="text-xs font-bold text-slate-600">{j.category}</span>
                      </td>
                      <td className="p-4">
                        <span className={cn(
                          "text-[10px] font-black uppercase px-3 py-1 rounded-xl shadow-sm",
                          j.status === "disputed" ? "bg-red-100 text-red-600" : 
                          j.status === "in_progress" ? "bg-blue-100 text-blue-600" : 
                          j.status === "completed" ? "bg-emerald-100 text-emerald-600" : 
                          "bg-slate-100 text-slate-600"
                        )}>
                          {j.status?.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="p-4">
                        <p className="text-[11px] font-bold text-slate-500">
                          {j.createdAt ? (j.createdAt.seconds ? new Date(j.createdAt.seconds * 1000).toLocaleDateString() : new Date(j.createdAt).toLocaleDateString()) : "N/A"}
                        </p>
                      </td>
                      <td className="p-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEntityTreeTarget({
                                entityType: "job",
                                entityId: j.id,
                                label: j.jobNo || j.unifiedJobId || j.id,
                              });
                              setShowEntityTreeModal(true);
                            }}
                            className="p-2 text-black bg-white hover:bg-slate-100 border border-black rounded-xl transition-all shadow-sm"
                            title="Inspect Full Job Tree"
                          >
                            <GitBranch className="w-4 h-4" />
                          </button>
                          <button 
                            className="p-2.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-all shadow-sm active:scale-95"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Mobile View Cards */}
              <div className="md:hidden">
                <div className="p-4 flex justify-between items-center bg-white border-b border-black">
                  <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Jobs Directory</h3>
                  {filteredJobs.length > 3 && (
                    <button 
                      onClick={() => setIsJobsExpanded(!isJobsExpanded)}
                      className="flex items-center gap-2 text-[10px] font-black uppercase text-blue-600 bg-blue-50 px-3 py-1.5 rounded-xl hover:bg-blue-100 transition-all tracking-widest"
                    >
                      {isJobsExpanded ? (
                        <>HIDE <ChevronUp className="w-3 h-3" /></>
                      ) : (
                        <>SHOW ALL ({filteredJobs.length}) <ChevronDown className="w-3 h-3" /></>
                      )}
                    </button>
                  )}
                </div>
                <div className="divide-y divide-slate-100">
                  {(isJobsExpanded ? filteredJobs : filteredJobs.slice(0, 3)).map(j => (
                  <div key={`mobile-job-${j.id}`} className="p-5 space-y-4 hover:bg-slate-50/50 transition-colors active:bg-slate-100 cursor-pointer" onClick={() => navigate(`/job/${j.id}`)}>
                    <div className="flex items-start justify-between">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <p className="font-black text-slate-900 text-sm leading-tight tracking-tight">{j.title}</p>
                          {j.urgency === "emergency" && <Zap className="w-4 h-4 text-orange-500 fill-orange-500" />}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[9px] font-black text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded-md uppercase tracking-widest">{j.jobNo || "NO ID"}</span>
                          <span className="text-[9px] font-black text-blue-500 uppercase tracking-widest">{j.postcode}</span>
                        </div>
                      </div>
                      <span className={cn(
                        "text-[9px] font-black uppercase px-2.5 py-1 rounded-xl shadow-sm",
                        j.status === "disputed" ? "bg-red-100 text-red-600" : 
                        j.status === "in_progress" ? "bg-blue-100 text-blue-600" : 
                        j.status === "completed" ? "bg-emerald-100 text-emerald-600" : 
                        "bg-slate-100 text-slate-600"
                      )}>
                        {j.status?.replace('_', ' ')}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="bg-slate-50/50 p-3 rounded-2xl border border-black/50">
                        <p className="text-[8px] font-black text-slate-300 uppercase tracking-widest mb-1">Category</p>
                        <p className="text-[11px] font-black text-slate-700 truncate">{j.category}</p>
                      </div>
                      <div className="bg-slate-50/50 p-3 rounded-2xl border border-black/50">
                        <p className="text-[8px] font-black text-slate-300 uppercase tracking-widest mb-1">Posted On</p>
                        <p className="text-[11px] font-black text-slate-700">
                           {j.createdAt ? (j.createdAt.seconds ? new Date(j.createdAt.seconds * 1000).toLocaleDateString() : new Date(j.createdAt).toLocaleDateString()) : "N/A"}
                        </p>
                      </div>
                    </div>

                    <button className="w-full py-4 rounded-2xl bg-white border border-black text-blue-600 font-black text-[10px] uppercase tracking-widest shadow-sm flex items-center justify-center gap-2">
                      <Eye className="w-4 h-4" />
                      Review Details
                    </button>
                  </div>
                ))}
                </div>
              </div>
            </div>
          )}

            {activeTab === "disputes" && (
              <div className="p-5 space-y-4">
                <div className="flex items-center justify-between px-1">
                  <div>
                    <h3 className="text-base font-black text-black flex items-center gap-2">
                      <Scale className="w-5 h-5 text-red-600" />
                      Active Disputes ({allDisputedJobs.length})
                    </h3>
                    <p className="text-xs text-slate-600">
                      Live unfiltered dispute queue — resolutions execute atomically via server command and notify both parties.
                    </p>
                  </div>
                  {allDisputedJobs.length > 3 && (
                    <button 
                      type="button"
                      onClick={() => setIsDisputesExpanded(!isDisputesExpanded)}
                      className="flex items-center gap-2 text-[10px] font-black uppercase text-blue-700 bg-blue-50 border border-black px-3 py-1.5 rounded-xl hover:bg-blue-100 transition-all tracking-widest"
                    >
                      {isDisputesExpanded ? (
                        <>HIDE DISPUTES <ChevronUp className="w-3 h-3" /></>
                      ) : (
                        <>SHOW ALL ({allDisputedJobs.length}) <ChevronDown className="w-3 h-3" /></>
                      )}
                    </button>
                  )}
                </div>
                {(isDisputesExpanded ? allDisputedJobs : allDisputedJobs.slice(0, 3)).map(j => (
                  <div key={`dispute-${j.id}`} className="bg-slate-50 rounded-2xl p-5 border border-black space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <AlertTriangle className="w-6 h-6 text-red-600 shrink-0" />
                      <div>
                        <button
                          type="button"
                          onClick={() => navigate(`/job/${j.id}`)}
                          className="font-bold text-black hover:text-blue-700 hover:underline text-left"
                        >
                          {j.title || `Job #${j.id}`}
                        </button>
                        <p className="text-xs text-slate-600">
                          Raised on {formatAdminDate(j.dispute?.createdAt || j.updatedAt || j.createdAt)} • Job ID: {j.jobNo || j.id}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        disabled={resolvingDisputeId === j.id}
                        onClick={() => handleResolveDispute(j.id, "resolved")}
                        className="bg-green-600 text-white px-4 py-2 rounded-xl text-xs font-bold hover:bg-green-700 transition-colors disabled:opacity-50 flex items-center gap-1.5"
                      >
                        {resolvingDisputeId === j.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Mark Resolved (Complete)
                      </button>
                      <button
                        type="button"
                        disabled={resolvingDisputeId === j.id}
                        onClick={() => handleResolveDispute(j.id, "mediated")}
                        className="bg-amber-600 text-white px-4 py-2 rounded-xl text-xs font-bold hover:bg-amber-700 transition-colors disabled:opacity-50 flex items-center gap-1.5"
                      >
                        {resolvingDisputeId === j.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Force Cancel (Mediated)
                      </button>
                    </div>
                  </div>
                  <div className="bg-white p-4 rounded-xl border border-black">
                    <p className="text-sm text-black italic">"{j.dispute?.reason || "No dispute reason provided."}"</p>
                  </div>

                  {/* Admin Resolution Notes Input */}
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-wider text-black block mb-1">
                      Resolution Notes (Recorded in Audit Log & Shared with Parties)
                    </label>
                    <input
                      type="text"
                      value={disputeNotes[j.id] || ""}
                      onChange={(e) => setDisputeNotes((prev) => ({ ...prev, [j.id]: e.target.value }))}
                      placeholder="Optional mediation decision summary or refund instruction..."
                      className="w-full px-3 py-2 rounded-xl bg-white border border-black text-xs text-black font-medium focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  {j.dispute?.photos && j.dispute.photos.length > 0 && (
                    <div className="flex gap-2 flex-wrap">
                      {j.dispute.photos.map((url: string, i: number) => (
                        <img key={i} src={url} className="w-20 h-20 rounded-lg object-cover border border-black" referrerPolicy="no-referrer" />
                      ))}
                    </div>
                  )}
                  
                  {/* AI Dispute Summarizer */}
                  <div className="pt-4 border-t border-black">
                    {!disputeSummaries[j.id] && !isSummarizingDispute[j.id] && (
                      <button 
                        type="button"
                        onClick={() => handleSummarizeDispute(j)}
                        className="text-xs font-bold text-indigo-700 bg-indigo-50 border border-black px-4 py-2 rounded-xl hover:bg-indigo-100 transition-colors flex items-center gap-2"
                      >
                        <Zap className="w-4 h-4" />
                        AI Summarize Chat History
                      </button>
                    )}
                    
                    {isSummarizingDispute[j.id] && (
                      <div className="flex items-center gap-2 text-indigo-600 text-xs font-bold">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Analyzing chat history...
                      </div>
                    )}

                    {disputeSummaries[j.id] && (
                      <div className="bg-indigo-50 border border-black p-4 rounded-xl space-y-4">
                        <div className="flex items-center gap-2 mb-2">
                          <Sparkles className="w-4 h-4 text-indigo-600" />
                          <h5 className="text-xs font-bold text-black uppercase tracking-wider">AI Chat Summary</h5>
                        </div>
                        
                        <div className="space-y-3">
                          <div>
                            <p className="text-xs font-bold text-black mb-1">Core Disagreement</p>
                            <p className="text-sm text-black bg-white p-3 rounded-lg border border-black">{disputeSummaries[j.id].summary}</p>
                          </div>
                          
                          <div>
                            <p className="text-xs font-bold text-black mb-1">Timeline of Events</p>
                            <ul className="space-y-1 bg-white p-3 rounded-lg border border-black">
                              {disputeSummaries[j.id].timeline.map((event, idx) => (
                                <li key={idx} className="text-xs text-black flex items-start gap-2">
                                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 mt-1.5 flex-shrink-0" />
                                  {event}
                                </li>
                              ))}
                            </ul>
                          </div>

                          <div>
                            <p className="text-xs font-bold text-black mb-1">Fault Analysis</p>
                            <p className="text-sm text-black bg-white p-3 rounded-lg border border-black font-medium">{disputeSummaries[j.id].faultAnalysis}</p>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {allDisputedJobs.length === 0 && (
                <div className="py-12 text-center space-y-2">
                  <CheckCircle2 className="w-12 h-12 text-green-600 mx-auto" />
                  <p className="text-black font-bold">No active disputes. Everything is running smoothly!</p>
                </div>
              )}
            </div>
          )}

          {activeTab === "risk" && (
            <div className="p-6 space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                    <ShieldAlert className="w-5 h-5 text-red-600" />
                    AI Fraud & Risk Monitor
                  </h3>
                  <p className="text-sm text-slate-500">
                    Automatically analyze platform data to identify suspicious activities and high-risk accounts.
                  </p>
                </div>
                <button 
                  onClick={handleAnalyzeRisk}
                  disabled={isAnalyzingRisk}
                  className="bg-red-600 text-white px-4 py-2 rounded-xl text-sm font-bold hover:bg-red-700 transition-colors flex items-center gap-2 disabled:opacity-50 shadow-lg shadow-red-100"
                >
                  {isAnalyzingRisk ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
                  {isAnalyzingRisk ? "Analyzing Data..." : "Run Risk Analysis"}
                </button>
              </div>

              {lastRiskAnalysis && (
                <p className="text-xs text-slate-400 font-medium">
                  Last analysis run: {lastRiskAnalysis.toLocaleString()}
                </p>
              )}

              {riskAlerts.length > 0 ? (
                <div className="grid grid-cols-1 gap-4">
                  {riskAlerts.map((alert, idx) => (
                    <div key={`risk-alert-${alert.targetId}-${idx}`} className="bg-white border border-black rounded-2xl p-5 shadow-sm flex flex-col sm:flex-row gap-5">
                      <div className="flex flex-col items-center justify-center p-4 bg-slate-50 rounded-xl min-w-[100px]">
                        <div className={cn(
                          "text-2xl font-black",
                          alert.riskLevel === "High" ? "text-red-600" :
                          alert.riskLevel === "Medium" ? "text-amber-600" : "text-blue-600"
                        )}>
                          {alert.riskScore}
                        </div>
                        <div className={cn(
                          "text-[10px] uppercase font-bold px-2 py-0.5 rounded-full mt-1",
                          alert.riskLevel === "High" ? "bg-red-100 text-red-700" :
                          alert.riskLevel === "Medium" ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"
                        )}>
                          {alert.riskLevel} Risk
                        </div>
                      </div>
                      
                      <div className="flex-1 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 bg-slate-100 px-2 py-0.5 rounded">
                              {alert.type}
                            </span>
                            <h4 className="font-bold text-slate-900">{alert.targetName}</h4>
                            <span className="text-xs text-slate-400 font-mono">({alert.targetId.substring(0, 8)}...)</span>
                          </div>
                        </div>
                        
                        <div className="bg-red-50/50 border border-red-100 p-3 rounded-xl">
                          <p className="text-sm text-slate-700 leading-relaxed">
                            <span className="font-bold text-red-900 mr-2">Flag Reason:</span>
                            {alert.reason}
                          </p>
                        </div>
                        
                        <div className="flex items-center justify-between pt-2">
                          <p className="text-xs font-bold text-slate-600">
                            <span className="text-slate-400 mr-2 uppercase tracking-wider">Recommended Action:</span>
                            {alert.recommendedAction}
                          </p>
                          <div className="flex gap-2">
                            {alert.type === "user" && (
                              <button
                                type="button"
                                disabled={!canMutateAdmin}
                                title={!canMutateAdmin ? "Read-only admin cannot suspend accounts" : "Suspend user account"}
                                onClick={() => {
                                  if (!canMutateAdmin) {
                                    toast.error("Read-only admins cannot suspend users.");
                                    return;
                                  }
                                  handleToggleStaffStatus(alert.targetId, false);
                                }}
                                className="text-[10px] font-bold bg-red-50 text-red-600 px-3 py-1.5 rounded-lg hover:bg-red-100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                Suspend User
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                if (alert.type === "job" && alert.targetId) {
                                  navigate(`/job/${alert.targetId}`);
                                  return;
                                }
                                if (alert.type === "user") {
                                  const matchedUser = users.find(
                                    (u) => u.id === alert.targetId || u.uid === alert.targetId
                                  );
                                  if (matchedUser) {
                                    setSearchTerm(matchedUser.email || matchedUser.name || alert.targetId);
                                    handleTabChange("users");
                                    setIsUsersExpanded(true);
                                    toast.info(`Opened user record for ${matchedUser.name || matchedUser.email || alert.targetName}`);
                                    return;
                                  }
                                }
                                toast.info(`${alert.targetName}: ${alert.reason}`);
                              }}
                              className="text-[10px] font-bold bg-slate-100 text-slate-600 px-3 py-1.5 rounded-lg hover:bg-slate-200 transition-colors"
                            >
                              View Details
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-16 text-center bg-slate-50 rounded-3xl border border-dashed border-black">
                  <ShieldCheck className="w-16 h-16 text-green-500 mx-auto mb-4" />
                  <h3 className="text-lg font-bold text-slate-900">Platform is Secure</h3>
                  <p className="text-slate-500 text-sm max-w-md mx-auto mt-2">
                    Run the AI Risk Analysis to scan the platform for suspicious activity, fake accounts, or potential fraud.
                  </p>
                </div>
              )}
            </div>
          )}

          {activeTab === "logs" && (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/50">
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider">Admin</th>
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider">Action</th>
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider">Target</th>
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider">Details</th>
                  <th className="p-4 text-xs font-bold text-slate-400 uppercase tracking-wider">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {logs.map(log => (
                  <tr key={log.id} className="text-xs">
                    <td className="p-4 font-bold text-slate-700">{log.adminId.substring(0, 8)}...</td>
                    <td className="p-4">
                      <span className="bg-slate-100 text-slate-600 px-2 py-0.5 rounded uppercase font-bold text-[8px]">
                        {log.action}
                      </span>
                    </td>
                    <td className="p-4 text-slate-500">{log.targetType}: {log.targetId.substring(0, 8)}...</td>
                    <td className="p-4 text-slate-600">{log.details}</td>
                    <td className="p-4 text-slate-400">
                      {log.createdAt ? new Date(log.createdAt?.seconds * 1000).toLocaleString() : "N/A"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {activeTab === "security" && (
            <div className="p-6 space-y-8">
              <div className="space-y-4">
                <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-red-600" />
                  Security Alerts
                </h3>
                <div className="grid grid-cols-1 gap-4">
                  {securityAlerts.map(alert => (
                    <div key={alert.id} className={cn(
                      "p-4 rounded-2xl border flex items-center justify-between",
                      alert.resolved ? "bg-slate-50 border-black" : "bg-red-50 border-red-100"
                    )}>
                      <div>
                        <p className="font-bold text-slate-900">{alert.threatType.toUpperCase()}</p>
                        <p className="text-sm text-slate-600">{alert.details}</p>
                        <p className="text-xs text-slate-400">Target: {alert.targetType} ({alert.targetId})</p>
                      </div>
                      {!alert.resolved && (
                        <button 
                          disabled={!canMutateAdmin}
                          onClick={async () => {
                            if (!canMutateAdmin) {
                              showToast("Read-Only Access", "Your admin tier is read-only.", "error");
                              return;
                            }
                            await updateDoc(doc(db, "security_alerts", alert.id), { resolved: true });
                            showToast("Success", "Alert resolved.");
                          }}
                          className="bg-white text-black px-4 py-2 rounded-xl text-xs font-bold border border-black hover:bg-slate-50 disabled:opacity-50"
                        >
                          Resolve
                        </button>
                      )}
                    </div>
                  ))}
                  {securityAlerts.length === 0 && (
                    <p className="text-slate-500 text-sm italic">No security alerts.</p>
                  )}
                </div>
              </div>

              <AdminSystemToolsTab />

              <div className="space-y-4">
                <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <Users className="w-5 h-5 text-amber-600" />
                  Duplicate Account Detector
                </h3>
                <div className="bg-white p-5 rounded-2xl border border-black shadow-sm">
                  {(() => {
                    const duplicates = users.reduce((acc: any, user: any) => {
                      if (user.deviceId) {
                        if (!acc[user.deviceId]) acc[user.deviceId] = [];
                        acc[user.deviceId].push(user);
                      }
                      return acc;
                    }, {});
                    const duplicateGroups = Object.entries(duplicates).filter(([, users]: any) => users.length > 1);
                    
                    return duplicateGroups.length > 0 ? (
                      <div className="space-y-4">
                        {duplicateGroups.map(([deviceId, users]: any) => (
                          <div key={deviceId} className="p-4 bg-amber-50 rounded-xl border border-amber-100">
                            <p className="text-xs font-bold text-amber-800 mb-2">Device ID: {deviceId}</p>
                            <div className="space-y-1">
                              {users.map((u: any) => (
                                <div key={u.id} className="flex justify-between text-sm">
                                  <span className="font-medium text-slate-700">{u.name}</span>
                                  <span className="text-slate-500">{u.email}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-slate-500 text-sm italic">No duplicate accounts detected.</p>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}

          {activeTab === "team" && (
            <div className="p-6 space-y-8">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg font-black text-black">Staff &amp; Portal Access Control</h3>
                  <p className="text-sm text-black">
                    Assign staff strictly to AnyTrader, AnyRoller, or Ecosystem portals with regional hub tags and granular permissions.
                  </p>
                </div>
                {canSuperAdmin && (
                  <button 
                    onClick={() => setShowInviteModal(true)}
                    className="flex items-center gap-2 bg-blue-600 text-white px-4 py-2.5 rounded-xl font-bold text-sm border border-black hover:bg-blue-700 transition-all shadow-sm shrink-0"
                  >
                    <UserPlus className="w-4 h-4" />
                    Invite Staff
                  </button>
                )}
              </div>

              <div className="space-y-6">
                <div className="space-y-3">
                  <h4 className="text-xs font-black text-black uppercase tracking-wider">Active Team</h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {(() => {
                      const usersById = new Map<string, any>(users.map((u) => [u.id, u]));
                      const mergedStaffMap = new Map<string, any>();

                      // 1. Authoritative `admins` collection (ensures staff are NEVER dropped past the 50-user page cap)
                      Object.entries(adminDocsById).forEach(([uid, adminDoc]) => {
                        const userDoc = usersById.get(uid) || {};
                        mergedStaffMap.set(uid, {
                          ...userDoc,
                          ...adminDoc,
                          id: uid,
                          name: userDoc.name || adminDoc.name || "",
                          email: adminDoc.email || userDoc.email || "",
                          memberId: userDoc.memberId || adminDoc.memberId || "",
                          role: adminDoc.role || userDoc.role || "admin",
                          isDisabled: Boolean(userDoc.isDisabled || userDoc.isSuspended || adminDoc.isDisabled || adminDoc.isSuspended),
                        });
                      });

                      // 2. Include any staff present in `users` whose `admins/{uid}` doc hasn't synced yet
                      users
                        .filter((u) => u.role === "admin" || u.role === "ecosystem_manager")
                        .forEach((u) => {
                          if (!mergedStaffMap.has(u.id)) {
                            mergedStaffMap.set(u.id, {
                              ...u,
                              isDisabled: Boolean(u.isDisabled || u.isSuspended),
                            });
                          }
                        });

                      const activeStaffList = Array.from(mergedStaffMap.values()).sort((a, b) =>
                        String(a.name || a.email || a.id).localeCompare(String(b.name || b.email || b.id))
                      );

                      if (activeStaffList.length === 0) {
                        return (
                          <p className="text-sm text-black italic py-4 col-span-full">
                            No active staff members found.
                          </p>
                        );
                      }

                      return activeStaffList.map((u) => {
                        const adminMeta = adminDocsById[u.id] || {};
                        const isSelf = u.id === user?.uid;
                        const staffPortals: string[] =
                          adminMeta.role === "ecosystem_manager" || u.role === "ecosystem_manager"
                            ? ["ecosystem"]
                            : Array.isArray(adminMeta.allowedPortals) && adminMeta.allowedPortals.length > 0
                              ? adminMeta.allowedPortals
                              : Array.isArray(u.allowedPortals) && u.allowedPortals.length > 0
                                ? u.allowedPortals
                                : ["anytrader", "anyroller", "ecosystem"];
                        const staffLocation = String(adminMeta.assignedLocation || u.assignedLocation || "").trim();
                        const staffPerms: string[] =
                          Array.isArray(adminMeta.permissions) && adminMeta.permissions.length > 0
                            ? adminMeta.permissions
                            : Array.isArray(u.permissions)
                              ? u.permissions
                              : [];
                        const staffTier = String(adminMeta.adminTier || u.adminTier || (u.isSuperAdmin ? "super_admin" : "admin"));
                        const staffMemberId = String(u.memberId || adminMeta.memberId || "").trim();

                        return (
                          <div key={u.id} className="bg-slate-50 p-4 rounded-2xl border border-black flex flex-col gap-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="w-10 h-10 rounded-xl bg-white border border-black flex items-center justify-center shrink-0">
                                  <Shield className="w-5 h-5 text-black" />
                                </div>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <p className="font-black text-black text-sm truncate">
                                      {u.name || u.email || "Unnamed Staff"}
                                    </p>
                                    {staffMemberId && (
                                      <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-blue-50 border border-black text-black">
                                        {staffMemberId}
                                      </span>
                                    )}
                                    <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-md bg-white border border-black text-black">
                                      {u.role?.replace("_", " ")}
                                    </span>
                                    {isSelf && (
                                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded-md bg-slate-200 border border-black text-black">
                                        You
                                      </span>
                                    )}
                                    {u.isDisabled && (
                                      <span className="bg-red-100 text-red-700 text-[10px] font-black px-2 py-0.5 rounded-md uppercase border border-black">
                                        Suspended
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-xs text-black truncate">{u.email || u.id}</p>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {canSuperAdmin && !isSelf && (
                                  <button
                                    type="button"
                                    onClick={() => openEditStaffModal(u)}
                                    className="px-2.5 py-1.5 rounded-lg bg-white border border-black text-black hover:bg-slate-100 text-[11px] font-black transition-colors flex items-center gap-1"
                                    title="Edit Portal Scope & Permissions"
                                  >
                                    <Edit2 className="w-3.5 h-3.5" />
                                    Edit Access
                                  </button>
                                )}
                                {!isSelf && (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleStaffStatus(u.id, u.isDisabled || false)}
                                    className={cn(
                                      "p-2 rounded-lg border border-black bg-white transition-colors",
                                      u.isDisabled ? "text-emerald-700 hover:bg-emerald-50" : "text-amber-700 hover:bg-amber-50"
                                    )}
                                    title={u.isDisabled ? "Reinstate Access" : "Suspend Access"}
                                  >
                                    {u.isDisabled ? <UserCheck className="w-4 h-4" /> : <UserX className="w-4 h-4" />}
                                  </button>
                                )}
                                {canSuperAdmin && !isSelf && (
                                  <button
                                    type="button"
                                    onClick={() => setStaffToRevoke(u)}
                                    className="p-2 text-black hover:text-red-700 hover:bg-red-50 bg-white border border-black rounded-lg transition-colors"
                                    title="Revoke Staff Access"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-black/15">
                              {staffPortals.map((portal) => (
                                <span
                                  key={portal}
                                  className="px-2 py-0.5 rounded-md bg-white border border-black text-[10px] font-black uppercase text-black"
                                >
                                  {portal === "anytrader" ? "AnyTrader" : portal === "anyroller" ? "AnyRoller" : "Ecosystem"}
                                </span>
                              ))}
                              {staffLocation && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-black text-[10px] font-black text-black">
                                  <MapPin className="w-3 h-3" />
                                  {staffLocation}
                                </span>
                              )}
                              <span className="ml-auto text-[10px] font-bold text-black">
                                {staffTier.replace(/_/g, " ")} · {staffPerms.length > 0 ? `${staffPerms.length} perms` : "Full access"}
                              </span>
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>

                <div className="space-y-3">
                  <h4 className="text-xs font-black text-black uppercase tracking-wider">Pending Invitations</h4>
                  <div className="space-y-2">
                    {invitations.filter(i => i.status === "pending" || i.status === "delivery_failed").map(invite => {
                      const createdDateLabel = invite.createdAt?.seconds
                        ? new Date(invite.createdAt.seconds * 1000).toLocaleDateString()
                        : invite.createdAtIso
                        ? new Date(invite.createdAtIso).toLocaleDateString()
                        : "Recently";
                      const isExpired = invite.expiresAt ? Date.parse(invite.expiresAt) <= Date.now() : false;
                      const invitePortalsList: string[] = Array.isArray(invite.allowedPortals) && invite.allowedPortals.length > 0
                        ? invite.allowedPortals
                        : ["anytrader"];
                      return (
                        <div key={invite.id} className="bg-white p-4 rounded-2xl border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex items-center gap-3">
                            <div className={cn("w-10 h-10 rounded-xl border border-black flex items-center justify-center shrink-0", invite.status === "delivery_failed" ? "bg-red-50" : "bg-amber-50")}>
                              <Mail className={cn("w-5 h-5", invite.status === "delivery_failed" ? "text-red-700" : "text-black")} />
                            </div>
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="font-bold text-black text-sm">{invite.email}</p>
                                {invite.status === "delivery_failed" && (
                                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-red-100 text-red-700 border border-black">
                                    Delivery Failed
                                  </span>
                                )}
                                {isExpired && (
                                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 text-black border border-black">
                                    Expired
                                  </span>
                                )}
                              </div>
                              <p className="text-[10px] text-black uppercase font-bold">
                                Invited {createdDateLabel}{invite.expiresAt ? ` • Expires ${new Date(invite.expiresAt).toLocaleDateString()}` : ""}
                              </p>
                              <div className="flex items-center gap-1.5 flex-wrap mt-1">
                                {invitePortalsList.map((p) => (
                                  <span key={p} className="px-1.5 py-0.5 rounded bg-slate-50 border border-black text-[10px] font-black uppercase text-black">
                                    {p}
                                  </span>
                                ))}
                                {invite.assignedLocation && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 border border-black text-[10px] font-bold text-black">
                                    <MapPin className="w-2.5 h-2.5" />
                                    {invite.assignedLocation}
                                  </span>
                                )}
                              </div>
                              {invite.status === "delivery_failed" && invite.deliveryError && (
                                <p className="text-[11px] text-red-700 mt-0.5">{invite.deliveryError}</p>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-4">
                            <div className="text-right">
                              <p className="text-[10px] font-black text-black uppercase">Permissions</p>
                              <p className="text-xs text-black">{Array.isArray(invite.permissions) ? invite.permissions.length : 0} granted</p>
                            </div>
                            <button 
                              onClick={() => handleCancelInvite(invite.id)}
                              className="p-2 text-black hover:text-red-700 hover:bg-red-50 border border-black rounded-lg transition-colors"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {invitations.filter(i => i.status === "pending" || i.status === "delivery_failed").length === 0 && (
                      <p className="text-sm text-black italic py-4">No pending invitations.</p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === "broadcast" && (
            <div className="p-6 space-y-8">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Broadcast Center</h3>
                  <p className="text-sm text-slate-500">Send mass messages, offers, and updates to users.</p>
                </div>
                <button 
                  onClick={() => setShowBroadcastModal(true)}
                  className="flex items-center gap-2 bg-green-600 text-white px-4 py-2 rounded-xl font-bold text-sm hover:bg-green-700 transition-all shadow-lg shadow-green-100"
                >
                  <Megaphone className="w-4 h-4" />
                  New Broadcast
                </button>
              </div>

              <div className="space-y-4">
                <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Recent Broadcasts</h4>
                <div className="grid grid-cols-1 gap-4">
                  {broadcasts.map(b => (
                    <div key={b.id} className="bg-white p-6 rounded-2xl border border-black space-y-4 shadow-sm">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className={cn(
                            "w-10 h-10 rounded-xl flex items-center justify-center",
                            b.type === "offer" ? "bg-amber-50 text-amber-600" : 
                            b.type === "announcement" ? "bg-blue-50 text-blue-600" : "bg-slate-50 text-slate-600"
                          )}>
                            {b.type === "offer" ? <Tag className="w-5 h-5" /> : 
                             b.type === "greeting" ? <Gift className="w-5 h-5" /> : <Megaphone className="w-5 h-5" />}
                          </div>
                          <div>
                            <h5 className="font-bold text-slate-900">{b.title}</h5>
                            <p className="text-[10px] text-slate-400 uppercase font-bold">
                              Sent to {b.targetSegments?.join(", ") || b.targetSegment}
                              {b.targetTrades?.length > 0 && ` (${b.targetTrades.join(", ")})`} • {b.recipientCount} Recipients
                            </p>
                          </div>
                        </div>
                        <span className="text-[10px] text-slate-400 font-bold">
                          {b.createdAt ? new Date(b.createdAt?.seconds * 1000).toLocaleDateString() : "N/A"}
                        </span>
                      </div>
                      <p className="text-sm text-slate-600 line-clamp-2">{b.content}</p>
                    </div>
                  ))}
                  {broadcasts.length === 0 && (
                    <div className="text-center py-12 bg-slate-50 rounded-3xl border border-dashed border-black">
                      <Megaphone className="w-12 h-12 text-slate-300 mx-auto mb-4" />
                      <p className="text-slate-500 font-medium">No broadcasts sent yet.</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === "insights" && (
            <div className="p-6 space-y-8">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
                    <Zap className="w-6 h-6 text-blue-600" />
                    AI Platform Insights
                  </h3>
                  <p className="text-sm text-slate-500">Real-time analysis of platform health and performance.</p>
                </div>
                <button 
                  onClick={fetchInsights}
                  disabled={isFetchingInsights}
                  className="bg-blue-50 text-blue-600 px-4 py-2 rounded-xl font-bold text-sm hover:bg-blue-100 transition-colors flex items-center gap-2 disabled:opacity-50"
                >
                  {isFetchingInsights ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
                  Refresh Insights
                </button>
              </div>

              {isFetchingInsights && !platformInsights ? (
                <div className="py-12 flex flex-col items-center justify-center space-y-4 bg-white rounded-3xl border border-black">
                  <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
                  <p className="text-slate-500 font-medium">Analyzing platform data...</p>
                </div>
              ) : platformInsights ? (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div className="col-span-1 md:col-span-2 bg-gradient-to-br from-blue-600 to-indigo-700 rounded-3xl p-8 text-white shadow-lg">
                      <h4 className="text-blue-100 font-bold uppercase tracking-wider text-xs mb-2">Platform Health Summary</h4>
                      <p className="text-xl font-medium leading-relaxed mb-6">{platformInsights.summary}</p>
                      <div className="flex items-center gap-4">
                        <div className="bg-white/20 px-4 py-2 rounded-xl backdrop-blur-sm">
                          <span className="text-3xl font-black">{platformInsights.healthScore}</span>
                          <span className="text-blue-100 text-sm ml-1">/ 100</span>
                        </div>
                        <p className="text-sm text-blue-100">Overall Health Score</p>
                      </div>
                    </div>
                    <div className="col-span-1 bg-white rounded-3xl p-6 border border-black shadow-sm space-y-4">
                      <h4 className="text-slate-400 font-bold uppercase tracking-wider text-xs">Suggested Improvements</h4>
                      <ul className="space-y-3">
                        {platformInsights.improvements.map((imp, idx) => (
                          <li key={idx} className="flex items-start gap-2 text-sm text-slate-700">
                            <CheckCircle2 className="w-4 h-4 text-green-500 flex-shrink-0 mt-0.5" />
                            {imp}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                    {platformInsights.performanceData.map((data, idx) => (
                      <div key={idx} className="bg-white p-6 rounded-2xl border border-black shadow-sm">
                        <div className="flex items-center justify-between mb-2">
                          <h5 className="text-xs font-bold text-slate-400 uppercase tracking-wider">{data.metric}</h5>
                          <div className={cn(
                            "w-2 h-2 rounded-full",
                            data.status === "good" ? "bg-green-500" :
                            data.status === "warning" ? "bg-amber-500" : "bg-red-500"
                          )} />
                        </div>
                        <div className="flex items-end gap-2">
                          <span className="text-2xl font-black text-slate-900">{data.value}</span>
                          {data.trend === "up" ? <TrendingUp className="w-4 h-4 text-green-500 mb-1" /> :
                           data.trend === "down" ? <TrendingUp className="w-4 h-4 text-red-500 mb-1 rotate-180" /> :
                           <span className="text-slate-400 text-xs font-bold mb-1">-</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="pt-8 border-t border-black">
                <h3 className="text-lg font-bold text-slate-900 mb-2">High Demand Trade Categories</h3>
                <p className="text-sm text-slate-500 mb-6">Categories with 10+ searches that don't have a direct match.</p>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {Object.entries(searchLogs.reduce((acc: any, log) => {
                    acc[log.query] = (acc[log.query] || 0) + 1;
                    return acc;
                  }, {})).filter(([_, count]) => (count as number) >= 10).sort((a, b) => (b[1] as number) - (a[1] as number)).map(([query, count]) => (
                    <div key={query} className="bg-white p-4 rounded-2xl border border-black shadow-sm flex items-center justify-between">
                      <span className="font-bold text-slate-900 capitalize">{query}</span>
                      <span className="bg-blue-50 text-blue-600 px-3 py-1 rounded-full font-bold text-xs">{count as number} searches</span>
                    </div>
                  ))}
                  {Object.entries(searchLogs.reduce((acc: any, log) => {
                    acc[log.query] = (acc[log.query] || 0) + 1;
                    return acc;
                  }, {})).filter(([_, count]) => (count as number) >= 10).length === 0 && (
                    <p className="text-sm text-slate-400 italic">No high demand categories found yet.</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === "verifications" && (
            <div className="p-6 space-y-8">
              <div>
                <h3 className="text-lg font-black text-black">Verification, Video KYC & Compliance Queue</h3>
                <p className="text-sm text-slate-600">Live unfiltered queue across all pending documents, provisional accounts, and Video Credential submissions.</p>
              </div>

              {/* Video Credential Verification Queue */}
              {videoKycUsers.length > 0 && (
                <div className="space-y-4">
                  <h4 className="text-sm font-black text-black uppercase tracking-wider flex items-center gap-2">
                    <Video className="w-4 h-4 text-blue-600" />
                    Pending Video Credential Verifications ({videoKycUsers.length})
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {videoKycUsers.map((vu) => {
                      const rawUrl = typeof vu.videoVerificationUrl === "string" ? vu.videoVerificationUrl.trim() : "";
                      const safeVideoUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : "";
                      const isBusy = reviewingVideoUid === vu.id;
                      return (
                        <div key={`video-${vu.id}`} className="bg-white p-5 rounded-2xl border border-black space-y-4">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-black text-sm text-black">{vu.businessName || vu.name || "Trader"}</p>
                              <p className="text-xs text-slate-600">{vu.email} • {vu.trades?.join(", ") || vu.role}</p>
                            </div>
                            <span className="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase bg-blue-50 text-blue-800 border border-black">
                              Video Pending
                            </span>
                          </div>
                          {safeVideoUrl ? (
                            <video
                              src={safeVideoUrl}
                              controls
                              playsInline
                              className="w-full max-h-56 rounded-xl border border-black bg-black"
                            />
                          ) : (
                            <div className="p-3 rounded-xl bg-amber-50 border border-black text-xs font-bold text-black">
                              No valid video URL attached to this submission.
                            </div>
                          )}
                          <div>
                            <label className="block text-[10px] font-black uppercase text-black mb-1">
                              Rejection Note (Optional)
                            </label>
                            <input
                              type="text"
                              value={videoRejectionReasons[vu.id] || ""}
                              onChange={(e) =>
                                setVideoRejectionReasons((prev) => ({
                                  ...prev,
                                  [vu.id]: e.target.value,
                                }))
                              }
                              maxLength={250}
                              placeholder="e.g. Video is blurry or audio unclear..."
                              className="w-full px-3 py-2 text-xs text-black bg-slate-50 border border-black rounded-xl"
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isBusy || !safeVideoUrl}
                              onClick={() => handleVideoVerification(vu.id, "verified")}
                              className="flex-1 px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-black hover:bg-emerald-700 disabled:opacity-50 flex items-center justify-center gap-1.5"
                            >
                              {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                              Approve Video Badge
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handleVideoVerification(
                                  vu.id,
                                  "rejected",
                                  (videoRejectionReasons[vu.id] || "").trim() ||
                                    "Video unclear or does not match trader profile."
                                )
                              }
                              className="flex-1 px-3 py-2 rounded-xl bg-red-600 text-white text-xs font-black hover:bg-red-700 disabled:opacity-50 flex items-center justify-center gap-1.5"
                            >
                              {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <XCircle className="w-3.5 h-3.5" />}
                              Reject Video
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-6">
                {kycQueueUsers.map(u => (
                  <div key={u.id} className="bg-white p-6 rounded-2xl border border-black shadow-sm space-y-6">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex items-center gap-4">
                        <div className="w-12 h-12 rounded-2xl bg-slate-100 border border-black flex items-center justify-center text-xl font-bold text-black">
                          {(u.name || "T").charAt(0)}
                        </div>
                        <div>
                          <h4 className="font-bold text-black">{u.name}</h4>
                          <p className="text-xs text-slate-600">{u.email} • {u.trades?.join(", ") || u.businessCategory || u.role}</p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={cn(
                          "text-[10px] font-bold border border-black px-3 py-1 rounded-lg uppercase tracking-wider",
                          u.verificationStatus === "provisional"
                            ? "bg-blue-50 text-blue-800"
                            : "bg-amber-50 text-amber-800"
                        )}>
                          {u.verificationStatus === "provisional" ? "Provisional (Grace)" : "Pending Review"}
                        </span>
                        {(u.duplicatePhoneFingerprintDetected || u.duplicatePhoneFlagged) && (
                          <span className="text-[10px] font-bold bg-red-50 text-red-700 border border-black px-2.5 py-1 rounded-lg uppercase">
                            Duplicate Phone
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleVerifyTradesperson(u.id, "verified")}
                          className="px-3 py-1.5 rounded-xl bg-green-600 text-white text-xs font-bold hover:bg-green-700 transition-all flex items-center gap-1.5"
                          title="Approve entire trader account"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Verify Account
                        </button>
                        <button
                          type="button"
                          onClick={() => handleVerifyTradesperson(u.id, "rejected")}
                          className="px-3 py-1.5 rounded-xl bg-red-600 text-white text-xs font-bold hover:bg-red-700 transition-all flex items-center gap-1.5"
                          title="Reject account verification"
                        >
                          <XCircle className="w-3.5 h-3.5" /> Reject Account
                        </button>
                        <button
                          type="button"
                          disabled={overridingProvisionalUid === u.id}
                          onClick={() => handleProvisionalOverride(u.id, "extend_grace", 14)}
                          className="px-3 py-1.5 rounded-xl bg-white text-black border border-black text-xs font-bold hover:bg-slate-100 transition-all disabled:opacity-50 flex items-center gap-1.5"
                          title="Extend non-regulated document grace period by 14 days"
                        >
                          {overridingProvisionalUid === u.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Clock className="w-3.5 h-3.5" />}
                          +14d Grace
                        </button>
                        {(u.duplicatePhoneFingerprintDetected || u.duplicatePhoneFlagged) && (
                          <button
                            type="button"
                            disabled={overridingProvisionalUid === u.id}
                            onClick={() => handleProvisionalOverride(u.id, "clear_duplicate_phone")}
                            className="px-3 py-1.5 rounded-xl bg-amber-100 text-black border border-black text-xs font-bold hover:bg-amber-200 transition-all disabled:opacity-50"
                            title="Clear duplicate-phone provisional restriction"
                          >
                            Clear Dup Phone
                          </button>
                        )}
                      </div>
                    </div>

                    {(!u.verificationDocs || u.verificationDocs.length === 0) && (
                      <div className="p-4 rounded-2xl border border-dashed border-black bg-slate-50 text-xs font-medium text-black">
                        No certification files uploaded yet. You can still approve or reject the account directly using the buttons above once checked.
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {u.verificationDocs?.map((doc: any, idx: number) => {
                        const docKey = `${u.id}_${doc.type}`;
                        const isReviewingThis = reviewingDocKey === docKey;
                        const isRejectingThis = rejectingDoc?.userId === u.id && rejectingDoc?.docType === doc.type;
                        const uploadedTimestamp = doc.uploadedAt || doc.createdAt;
                        return (
                        <div key={idx} className="p-4 rounded-2xl border border-black bg-slate-50 space-y-4">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <FileText className="w-4 h-4 text-black shrink-0" />
                                <span className="text-xs font-bold text-black">{doc.type}</span>
                              </div>
                              {(doc.fileName || uploadedTimestamp) && (
                                <p className="text-[10px] text-slate-600 mt-1 truncate">
                                  {doc.fileName ? `${doc.fileName}` : "Uploaded document"}
                                  {uploadedTimestamp ? ` • ${new Date(uploadedTimestamp).toLocaleDateString()}` : ""}
                                </p>
                              )}
                            </div>
                            <span className={cn(
                              "text-[10px] font-bold px-2 py-0.5 rounded-full uppercase shrink-0",
                              doc.status === "approved" ? "bg-green-100 text-green-700" :
                              doc.status === "rejected" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"
                            )}>
                              {doc.status}
                            </span>
                          </div>
                          
                          <div className="flex items-center gap-3">
                            <a 
                              href={doc.fileUrl} 
                              target="_blank" 
                              rel="noopener noreferrer"
                              className="flex-1 flex items-center justify-center gap-2 bg-white border border-black p-2 rounded-xl text-[10px] font-bold text-black hover:bg-slate-100 transition-all"
                            >
                              <Eye className="w-3 h-3" /> View Document
                            </a>
                            {doc.status === "pending" && (
                              <>
                                <button 
                                  type="button"
                                  onClick={() => handleAnalyzeDocument(u.id, doc.type, doc.fileUrl, u.name)}
                                  disabled={isAnalyzingDoc[docKey] || isReviewingThis}
                                  className="p-2 bg-indigo-50 text-indigo-700 border border-black rounded-xl hover:bg-indigo-100 transition-all disabled:opacity-50"
                                  title="Run AI Smart KYC"
                                >
                                  {isAnalyzingDoc[docKey] ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                                </button>
                                <button 
                                  type="button"
                                  onClick={() => handleApproveDoc(u.id, doc.type)}
                                  disabled={isReviewingThis}
                                  className="p-2 bg-green-600 text-white rounded-xl hover:bg-green-700 transition-all disabled:opacity-50"
                                  title="Approve"
                                >
                                  {isReviewingThis ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                                </button>
                                <button 
                                  type="button"
                                  onClick={() => setRejectingDoc({ userId: u.id, docType: doc.type, reason: "" })}
                                  disabled={isReviewingThis}
                                  className="p-2 bg-red-600 text-white rounded-xl hover:bg-red-700 transition-all disabled:opacity-50"
                                  title="Reject"
                                >
                                  <XCircle className="w-4 h-4" />
                                </button>
                              </>
                            )}
                          </div>

                          {isRejectingThis && (
                            <div className="p-3 rounded-xl bg-white border border-black space-y-2.5">
                              <label className="text-[10px] font-black text-black uppercase tracking-wider block">
                                Rejection Reason (shown to trader)
                              </label>
                              <input
                                type="text"
                                value={rejectingDoc.reason}
                                onChange={(e) => setRejectingDoc({ ...rejectingDoc, reason: e.target.value })}
                                placeholder="e.g. Expired certificate or blurry photo..."
                                className="w-full px-3 py-2 rounded-lg border border-black text-xs text-black bg-slate-50 focus:bg-white focus:outline-none"
                              />
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setRejectingDoc(null)}
                                  className="px-3 py-1.5 rounded-lg border border-black bg-white text-xs font-bold text-black hover:bg-slate-100"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={isReviewingThis || !rejectingDoc.reason.trim()}
                                  onClick={() => handleRejectDoc(u.id, doc.type, rejectingDoc.reason)}
                                  className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold hover:bg-red-700 disabled:opacity-50 flex items-center gap-1"
                                >
                                  {isReviewingThis && <Loader2 className="w-3 h-3 animate-spin" />}
                                  Confirm Reject
                                </button>
                              </div>
                            </div>
                          )}

                          {doc.rejectionReason && (
                            <p className="text-[10px] text-red-700 font-medium italic">Reason: {doc.rejectionReason}</p>
                          )}

                          {/* AI Verification Result */}
                          {doc.aiVerification && (
                            <div className={cn(
                              "mt-2 p-3 rounded-xl border flex gap-3 items-start",
                              doc.aiVerification.isValid ? "bg-green-50/50 border-green-100" : "bg-red-50/50 border-red-100"
                            )}>
                              <div className={cn(
                                "mt-0.5 p-1 rounded-lg",
                                doc.aiVerification.isValid ? "bg-green-100 text-green-600" : "bg-red-100 text-red-600"
                              )}>
                                {doc.aiVerification.isValid ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                              </div>
                              <div className="space-y-1.5 flex-1">
                                <div className="flex items-center justify-between">
                                  <p className="text-[10px] font-bold text-slate-700 flex items-center gap-1">
                                    <Sparkles className="w-3 h-3 text-indigo-500" />
                                    AI Smart KYC
                                  </p>
                                  <span className={cn(
                                    "text-[9px] font-bold px-1.5 py-0.5 rounded",
                                    doc.aiVerification.confidence > 80 ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"
                                  )}>
                                    {doc.aiVerification.confidence}% Match
                                  </span>
                                </div>
                                
                                <div className="grid grid-cols-2 gap-2 text-[9px] bg-white p-2 rounded-lg border border-black">
                                  <div>
                                    <span className="text-slate-400 block mb-0.5">Extracted Name</span>
                                    <span className="font-medium text-slate-700">{doc.aiVerification.extractedData?.name || "N/A"}</span>
                                  </div>
                                  <div>
                                    <span className="text-slate-400 block mb-0.5">Expiry Date</span>
                                    <span className="font-medium text-slate-700">{doc.aiVerification.extractedData?.expiryDate || "N/A"}</span>
                                  </div>
                                </div>

                                {doc.aiVerification.flags?.length > 0 && (
                                  <div className="flex flex-wrap gap-1 mt-1">
                                    {doc.aiVerification.flags.map((flag: string, i: number) => (
                                      <span key={i} className="text-[8px] font-bold bg-red-100 text-red-600 px-1.5 py-0.5 rounded uppercase">
                                        {flag}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                
                                <p className="text-[9px] text-slate-500 italic leading-tight">{doc.aiVerification.reasoning}</p>
                              </div>
                            </div>
                          )}

                          {/* Automated Check Result (Legacy) */}
                          {doc.autoCheck && (
                            <div className={cn(
                              "mt-2 p-3 rounded-xl border flex gap-3 items-start",
                              doc.autoCheck.status === "passed" ? "bg-green-50/50 border-green-100" :
                              doc.autoCheck.status === "failed" ? "bg-red-50/50 border-red-100" : "bg-amber-50/50 border-amber-100"
                            )}>
                              <div className={cn(
                                "mt-0.5 p-1 rounded-lg",
                                doc.autoCheck.status === "passed" ? "bg-green-100 text-green-600" :
                                doc.autoCheck.status === "failed" ? "bg-red-100 text-red-600" : "bg-amber-100 text-amber-600"
                              )}>
                                {doc.autoCheck.status === "passed" ? <CheckCircle2 className="w-3 h-3" /> :
                                 doc.autoCheck.status === "failed" ? <XCircle className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                              </div>
                              <div className="space-y-1">
                                <p className="text-[10px] font-bold text-slate-700">Initial Check: {doc.autoCheck.status.toUpperCase().replace("_", " ")}</p>
                                <p className="text-[9px] text-slate-500 leading-tight">{doc.autoCheck.message}</p>
                                <p className="text-[8px] text-slate-400 font-medium">Source: {doc.autoCheck.provider} • {new Date(doc.autoCheck.timestamp).toLocaleString()}</p>
                              </div>
                            </div>
                          )}

                          {!doc.autoCheck && doc.status === "pending" && (
                            <div className="w-full mt-2 py-2 px-3 rounded-xl border border-dashed border-black bg-amber-50/60 text-[10px] font-bold text-black flex items-center justify-center gap-2">
                              <Clock className="w-3 h-3 text-amber-700" /> Awaiting Manual Admin Approval
                            </div>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  </div>
                ))}

                {kycQueueUsers.length === 0 && videoKycUsers.length === 0 && (
                  <div className="text-center py-20 bg-slate-50 rounded-2xl border border-dashed border-black">
                    <CheckCircle2 className="w-16 h-16 text-slate-300 mx-auto mb-4" />
                    <h4 className="text-black font-bold">Queue is Empty</h4>
                    <p className="text-slate-600 text-sm">All pending document and video verifications have been processed.</p>
                  </div>
                )}
              </div>
            </div>
          )}
          {/* Trends Tab */}
        {activeTab === "trends" && (
          <div className="p-6 space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-blue-600" />
                  AI Category & Trade Suggestions
                </h2>
                <p className="text-sm text-slate-500 mt-1">
                  AI analyzes live Google Search trends and platform internal search data to suggest high-demand trade categories.
                </p>
              </div>
              <button
                onClick={handleSuggestCategories}
                disabled={isGeneratingCategories}
                className="px-4 py-2 bg-blue-600 text-white rounded-xl font-bold text-sm hover:bg-blue-700 transition-colors flex items-center gap-2 disabled:opacity-50"
              >
                {isGeneratingCategories ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                {categorySuggestions.length > 0 ? "Refresh Suggestions" : "Generate Suggestions"}
              </button>
            </div>

            {isGeneratingCategories ? (
              <div className="py-12 flex flex-col items-center justify-center text-slate-500 space-y-4">
                <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
                <p className="font-medium animate-pulse">Analyzing Google Trends & Internal Searches...</p>
              </div>
            ) : categorySuggestions.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {categorySuggestions.map((suggestion) => (
                  <div key={`suggestion-${suggestion.category}`} className="bg-white rounded-3xl p-6 border border-black shadow-sm flex flex-col h-full hover:shadow-md transition-shadow">
                    <div className="flex items-start justify-between mb-4">
                      <div>
                        <h3 className="font-bold text-slate-900 text-lg leading-tight">{suggestion.category}</h3>
                        <div className="flex items-center gap-2 mt-1">
                          <span className={cn(
                            "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider",
                            suggestion.trend === "rising" ? "bg-green-100 text-green-700" :
                            suggestion.trend === "falling" ? "bg-red-100 text-red-700" :
                            "bg-blue-100 text-blue-700"
                          )}>
                            {suggestion.trend}
                          </span>
                          <span className={cn(
                            "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider",
                            suggestion.source === "google_trends" ? "bg-orange-100 text-orange-700" :
                            suggestion.source === "internal_search" ? "bg-purple-100 text-purple-700" :
                            "bg-indigo-100 text-indigo-700"
                          )}>
                            {suggestion.source.replace("_", " ")}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-4 flex-1">
                      <div>
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">Reasoning</p>
                        <p className="text-sm text-slate-600 leading-relaxed">{suggestion.reason}</p>
                      </div>

                      <div>
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">Scope of Work</p>
                        <p className="text-xs text-slate-500 italic leading-relaxed">{suggestion.scope}</p>
                      </div>

                      {suggestion.topKeywords && suggestion.topKeywords.length > 0 && (
                        <div>
                          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2">Top Search Terms</p>
                          <div className="flex flex-wrap gap-1.5">
                            {suggestion.topKeywords.map((keyword, kIndex) => (
                              <span key={kIndex} className="px-2 py-1 bg-slate-100 text-slate-600 rounded-lg text-[10px] font-medium border border-black">
                                {keyword}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="mt-6 pt-4 border-t border-black">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Demand Score</span>
                        <span className="text-sm font-black text-slate-900">{suggestion.demandScore}%</span>
                      </div>
                      <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                        <motion.div 
                          initial={{ width: 0 }}
                          animate={{ width: `${suggestion.demandScore}%` }}
                          className={cn(
                            "h-full rounded-full",
                            suggestion.demandScore >= 80 ? "bg-green-500" :
                            suggestion.demandScore >= 50 ? "bg-blue-500" : "bg-amber-500"
                          )}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-12 text-center border-2 border-dashed border-black rounded-3xl">
                <Sparkles className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                <h3 className="text-lg font-bold text-slate-900 mb-1">No Suggestions Yet</h3>
                <p className="text-slate-500 text-sm max-w-md mx-auto mb-4">
                  Generate AI-powered suggestions to discover new trade categories based on what users are searching for on Google and our platform.
                </p>
                <button
                  onClick={handleSuggestCategories}
                  className="px-6 py-2 bg-blue-50 text-blue-600 rounded-xl font-bold text-sm hover:bg-blue-100 transition-colors"
                >
                  Generate Now
                </button>
              </div>
            )}
            
            {lastCategoryAnalysis && (
              <p className="text-xs text-slate-400 text-right">
                Last analyzed: {lastCategoryAnalysis.toLocaleString()}
              </p>
            )}
          </div>
        )}
        
        {activeTab === "sentinel_analytics" && (
          <div className="p-2 sm:p-6">
            <AdminFlashDealsAndAiAnalyticsTab />
          </div>
        )}

        {activeTab === "ai_agents" && (
          <div className="p-6">
            <AdminAiAgentsTab
              users={users}
              jobs={jobs}
              reviews={reviews}
              logs={logs}
              onNavigateTab={(tab) => setActiveTab(tab as any)}
            />
          </div>
        )}

        {activeTab === "advertising" && (
          <div className="p-6">
            <AdminAdvertsTab />
          </div>
        )}

        {activeTab === "affiliates" && (
          <div className="p-6">
            <AffiliatesManager />
          </div>
        )}

        {activeTab === "monetization" && tempConfig && (
          <div className="p-6 space-y-12">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Monetization & Tier Matrix</h3>
                <p className="text-sm text-slate-500">Manage pricing tiers, commissions, and platform monetization status.</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button 
                  onClick={syncWithUnifiedPricing}
                  className="flex items-center gap-2 bg-blue-50 text-blue-600 px-4 py-2.5 rounded-xl font-bold text-xs hover:bg-blue-100 transition-all border border-blue-100 whitespace-nowrap"
                >
                  <RefreshCw className="w-3 h-3" />
                  Sync with Unified Pricing
                </button>
                <button 
                  onClick={handleSaveSettings}
                  disabled={isSavingSettings || !canSuperAdmin}
                  title={!canSuperAdmin ? "Super Admin permissions required" : undefined}
                  className="flex items-center gap-2 bg-slate-900 text-white px-6 py-2.5 rounded-xl font-bold text-sm hover:bg-slate-800 transition-all shadow-lg disabled:opacity-50"
                >
                  {isSavingSettings ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />}
                  Save Changes
                </button>
              </div>
            </div>

            {/* 3-Mode Launch & Monetization Control + Cost Shield */}
            <section id="monetization-control" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 border border-black flex items-center justify-center">
                    <DollarSign className="w-5 h-5 text-blue-700" />
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-black uppercase tracking-widest">
                      Platform Monetization &amp; Launch Cost-Shield Control
                    </h4>
                    <p className="text-xs text-black">
                      Attract early users with 0% core fees while protecting AI, SMS, and hosting costs.
                    </p>
                  </div>
                </div>
                {(() => {
                  const aiBudgetEnabled = tempConfig?.aiBudgetEnabled === true;
                  const aiSpend = Number(tempConfig?.aiCurrentSpend || 0);
                  const aiLimit = Number(tempConfig?.aiBudgetLimit || 0);
                  return (
                    <div className="px-3 py-1.5 rounded-xl border border-black bg-slate-50 text-xs font-bold text-black flex items-center gap-2">
                      <Cpu className="w-3.5 h-3.5 text-blue-700" />
                      <span>
                        AI Spend Guard:{" "}
                        {aiBudgetEnabled
                          ? `£${aiSpend.toFixed(2)} / £${aiLimit.toFixed(2)}`
                          : `Uncapped (£${aiSpend.toFixed(2)} spent)`}
                      </span>
                    </div>
                  );
                })()}
              </div>

              {(() => {
                const policy = resolveEffectiveMonetizationPolicy(tempConfig);
                const promoCountdown = getPromoCountdownInfo(policy.promoEndDate);
                const modeCards: Array<{
                  id: MonetizationMode;
                  title: string;
                  badge: string;
                  desc: string;
                  accent: string;
                }> = [
                  {
                    id: "launch_growth",
                    title: "Launch Growth",
                    badge: "Recommended",
                    desc: "0% commission & £0 subscriptions with fair-use caps, AI/SMS cost shield, and cost-recovery add-ons staying paid.",
                    accent: "bg-emerald-50",
                  },
                  {
                    id: "full_beta",
                    title: "Full Free Beta",
                    badge: "Open Testing",
                    desc: "All subscriptions, commissions, and paid add-ons paused. Best for closed beta testing with trusted early users.",
                    accent: "bg-amber-50",
                  },
                  {
                    id: "live",
                    title: "Monetization Live",
                    badge: "Full Revenue",
                    desc: "Standard commissions, paid trader/landlord tiers, and Stripe Checkout enforced across the platform.",
                    accent: "bg-blue-50",
                  },
                ];

                return (
                  <div className="bg-white p-5 rounded-2xl border border-black shadow-sm space-y-5">
                    {/* 3 Mode Selector Cards */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {modeCards.map((card) => {
                        const isActive = policy.mode === card.id;
                        return (
                          <div
                            key={card.id}
                            className={cn(
                              "p-4 rounded-xl border border-black flex flex-col justify-between gap-3 transition-all",
                              isActive ? `${card.accent} ring-2 ring-black` : "bg-white hover:bg-slate-50"
                            )}
                          >
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-sm font-black text-black">{card.title}</p>
                                <span
                                  className={cn(
                                    "px-2 py-0.5 rounded-md border border-black text-[10px] font-black uppercase",
                                    isActive ? "bg-black text-white" : "bg-white text-black"
                                  )}
                                >
                                  {isActive ? "Active" : card.badge}
                                </span>
                              </div>
                              <p className="text-xs text-black leading-snug">{card.desc}</p>
                            </div>
                            <button
                              type="button"
                              disabled={isActive || !canSuperAdmin}
                              title={!canSuperAdmin ? "Super Admin permissions required" : undefined}
                              onClick={() => handleRequestMonetizationMode(card.id)}
                              className={cn(
                                "w-full py-2 px-3 rounded-xl border border-black text-xs font-black transition-colors min-h-0",
                                isActive
                                  ? "bg-slate-200 text-black cursor-default"
                                  : "bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                              )}
                            >
                              {isActive ? "Currently Active" : `Switch to ${card.title}`}
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {/* Granular Launch Cost-Shield & Fair-Use Guardrails */}
                    {policy.isPaused && (
                      <div className="p-4 rounded-xl border border-black bg-slate-50 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-xs font-black text-black uppercase tracking-wider">
                              Launch Cost-Shield &amp; Fair-Use Guardrails
                            </p>
                            <p className="text-[11px] text-black">
                              Adjust limits below and click <strong>Save Changes</strong> above to publish atomically.
                            </p>
                          </div>
                          {promoCountdown && !promoCountdown.isExpired && (
                            <span className="px-2.5 py-1 rounded-lg border border-black bg-amber-100 text-[11px] font-black text-black">
                              Offer ends {promoCountdown.formattedEndDate} ({promoCountdown.daysRemaining}d left)
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <label className="flex items-start justify-between gap-3 p-3 rounded-xl bg-white border border-black cursor-pointer">
                            <div>
                              <p className="text-xs font-black text-black">0% Core Platform Commissions</p>
                              <p className="text-[11px] text-black">Waives AnyTrader commission on quotes &amp; escrow releases (shows crossed-out standard rate).</p>
                            </div>
                            <input
                              type="checkbox"
                              checked={policy.launchConfig.waivePlatformCommissions}
                              disabled={!canSuperAdmin}
                              onChange={(e) => updateLaunchGrowthField("waivePlatformCommissions", e.target.checked)}
                              className="mt-0.5 h-4 w-4 accent-black"
                            />
                          </label>

                          <label className="flex items-start justify-between gap-3 p-3 rounded-xl bg-white border border-black cursor-pointer">
                            <div>
                              <p className="text-xs font-black text-black">£0 Core Subscriptions (Free Silver Perks)</p>
                              <p className="text-[11px] text-black">Unlocks Silver Professional perks for free and blocks unnecessary paid subscription checkouts.</p>
                            </div>
                            <input
                              type="checkbox"
                              checked={policy.launchConfig.waiveSubscriptions}
                              disabled={!canSuperAdmin}
                              onChange={(e) => updateLaunchGrowthField("waiveSubscriptions", e.target.checked)}
                              className="mt-0.5 h-4 w-4 accent-black"
                            />
                          </label>

                          <label className="flex items-start justify-between gap-3 p-3 rounded-xl bg-white border border-black cursor-pointer">
                            <div>
                              <p className="text-xs font-black text-black">Keep Cost-Recovery Add-ons Paid</p>
                              <p className="text-[11px] text-black">Keeps Emergency Boost (£5 SMS), Mediation Stake (£25), Ads, Video Pro &amp; Gotham B2B paid to cover costs.</p>
                            </div>
                            <input
                              type="checkbox"
                              checked={policy.launchConfig.keepCostRecoveryAddonsPaid}
                              disabled={!canSuperAdmin}
                              onChange={(e) => updateLaunchGrowthField("keepCostRecoveryAddonsPaid", e.target.checked)}
                              className="mt-0.5 h-4 w-4 accent-black"
                            />
                          </label>

                          <label className="flex items-start justify-between gap-3 p-3 rounded-xl bg-white border border-black cursor-pointer">
                            <div>
                              <p className="text-xs font-black text-black">Suppress Free Non-Emergency SMS</p>
                              <p className="text-[11px] text-black">Routes routine alerts to free in-app/push notifications; only paid Emergency Boosts send Twilio SMS.</p>
                            </div>
                            <input
                              type="checkbox"
                              checked={policy.launchConfig.suppressFreeSmsAlerts}
                              disabled={!canSuperAdmin}
                              onChange={(e) => updateLaunchGrowthField("suppressFreeSmsAlerts", e.target.checked)}
                              className="mt-0.5 h-4 w-4 accent-black"
                            />
                          </label>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                          <div className="p-3 rounded-xl bg-white border border-black space-y-1">
                            <label className="block text-[11px] font-black text-black">
                              Monthly Free Jobs / User
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={500}
                              disabled={!canSuperAdmin}
                              value={policy.launchConfig.fairUseMonthlyJobLimit}
                              onChange={(e) => updateLaunchGrowthField("fairUseMonthlyJobLimit", Math.max(0, parseInt(e.target.value || "0", 10) || 0))}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-black bg-slate-50 text-xs font-black text-black"
                            />
                            <p className="text-[10px] text-black">0 = unlimited (recommended: 15)</p>
                          </div>

                          <div className="p-3 rounded-xl bg-white border border-black space-y-1">
                            <label className="block text-[11px] font-black text-black">
                              Monthly Free Quotes / Trader
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={500}
                              disabled={!canSuperAdmin}
                              value={policy.launchConfig.fairUseMonthlyQuoteLimit}
                              onChange={(e) => updateLaunchGrowthField("fairUseMonthlyQuoteLimit", Math.max(0, parseInt(e.target.value || "0", 10) || 0))}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-black bg-slate-50 text-xs font-black text-black"
                            />
                            <p className="text-[10px] text-black">0 = unlimited (recommended: 30)</p>
                          </div>

                          <div className="p-3 rounded-xl bg-white border border-black space-y-1">
                            <label className="block text-[11px] font-black text-black">
                              Daily Free AI Assists / User
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={200}
                              disabled={!canSuperAdmin}
                              value={policy.launchConfig.fairUseDailyAiCallsPerUser}
                              onChange={(e) => updateLaunchGrowthField("fairUseDailyAiCallsPerUser", Math.max(0, parseInt(e.target.value || "0", 10) || 0))}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-black bg-slate-50 text-xs font-black text-black"
                            />
                            <p className="text-[10px] text-black">0 = uncapped (recommended: 5/day)</p>
                          </div>

                          <div className="p-3 rounded-xl bg-white border border-black space-y-1">
                            <label className="block text-[11px] font-black text-black">
                              Launch Offer End Date (Optional)
                            </label>
                            <input
                              type="date"
                              disabled={!canSuperAdmin}
                              value={policy.launchConfig.promoEndDate || ""}
                              onChange={(e) => updateLaunchGrowthField("promoEndDate", e.target.value || null)}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-black bg-slate-50 text-xs font-black text-black"
                            />
                            <p className="text-[10px] text-black">Auto-shows 14-day advance notice</p>
                          </div>
                        </div>

                        <div className="p-3 rounded-xl bg-white border border-black space-y-1">
                          <label className="block text-[11px] font-black text-black">
                            User-Facing Launch Banner Message
                          </label>
                          <input
                            type="text"
                            maxLength={220}
                            disabled={!canSuperAdmin}
                            value={policy.launchConfig.promoBannerText}
                            onChange={(e) => updateLaunchGrowthField("promoBannerText", e.target.value)}
                            className="w-full px-3 py-1.5 rounded-lg border border-black bg-slate-50 text-xs font-bold text-black"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="bg-white p-6 rounded-2xl border border-black shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                <div>
                  <p className="text-base font-bold text-black">AnyTrader Commission Cap per Job / Milestone (£)</p>
                  <p className="text-xs text-slate-600">
                    Maximum platform commission charged on any single AnyTrader quote or milestone (default £250). Set to 0 to disable the cap. Applies instantly to Quotes, Stripe Checkout, and Escrow Releases.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-sm font-black text-black">£</span>
                  <input
                    type="number"
                    min={0}
                    step={10}
                    value={tempConfig.commissionCapGbp ?? 250}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      setTempConfig({
                        ...tempConfig,
                        commissionCapGbp: Number.isFinite(val) && val >= 0 ? val : 0,
                      });
                      setHasUnsavedChanges(true);
                    }}
                    className="w-28 px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black text-right"
                  />
                </div>
              </div>

              <div className="bg-white p-6 rounded-2xl border border-black shadow-sm space-y-5">
                <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                  <div>
                    <p className="text-base font-bold text-black">Premium Emergency Broadcast Policy</p>
                    <p className="text-xs text-black">
                      When enabled (recommended), broadcast emergency jobs require selecting and paying for Emergency Boost or Instant Match before publishing. Standard &amp; ASAP jobs remain 100% free.
                    </p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      disabled={!canSuperAdmin}
                      checked={tempConfig.emergencyRequiresPaidUpgrade ?? true}
                      onChange={(e) => {
                        setTempConfig({
                          ...tempConfig,
                          emergencyRequiresPaidUpgrade: e.target.checked,
                        });
                        setHasUnsavedChanges(true);
                      }}
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full border border-black peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:bg-white after:border-black after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-red-600"></div>
                  </label>
                </div>

                <div className="pt-4 border-t border-black/15 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-bold text-black">Free Direct 1-to-1 Emergency Tries per Profile / Month</p>
                    <p className="text-xs text-black">
                      Strict overall monthly allowance per profile across ALL tradespeople, categories, and jobs combined (default 1; set 0 to require paid upgrade for direct emergencies too).
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="number"
                      min={0}
                      max={10}
                      step={1}
                      disabled={!canSuperAdmin}
                      value={tempConfig.directEmergencyMonthlyLimit ?? 1}
                      onChange={(e) => {
                        const parsed = parseInt(e.target.value, 10);
                        const clamped = Number.isFinite(parsed) ? Math.max(0, Math.min(10, parsed)) : 0;
                        setTempConfig({
                          ...tempConfig,
                          directEmergencyMonthlyLimit: clamped,
                        });
                        setHasUnsavedChanges(true);
                      }}
                      className="w-24 px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black text-right"
                    />
                    <span className="text-xs font-black text-black">/ mo overall</span>
                  </div>
                </div>

                {(tempConfig.emergencyRequiresPaidUpgrade ?? true) === false && (
                  <div className="pt-4 border-t border-black/15 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-bold text-black">Legacy Free Broadcast Emergency Posts per Profile</p>
                      <p className="text-xs text-black">
                        Applies only when Premium Emergency Broadcast Policy is switched OFF. Maximum free broadcast emergency jobs per profile per month.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <input
                        type="number"
                        min={0}
                        max={50}
                        step={1}
                        disabled={!canSuperAdmin}
                        value={tempConfig.freeMonthlyEmergencyLimit ?? 2}
                        onChange={(e) => {
                          const parsed = parseInt(e.target.value, 10);
                          const clamped = Number.isFinite(parsed) ? Math.max(0, Math.min(50, parsed)) : 0;
                          setTempConfig({
                            ...tempConfig,
                            freeMonthlyEmergencyLimit: clamped,
                          });
                          setHasUnsavedChanges(true);
                        }}
                        className="w-24 px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black text-right"
                      />
                      <span className="text-xs font-black text-black">/ mo</span>
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="space-y-8">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center">
                  <Activity className="w-5 h-5 text-slate-600" />
                </div>
                <h4 className="text-sm font-black text-slate-900 uppercase tracking-widest">Tier Perks & Privilege Matrix</h4>
              </div>

              <div className="w-full">
                <AdminTierManager modelsToShow={["one_off_trades"]} />
              </div>
            </section>

            <div className="pt-12 border-t border-black space-y-12">
               {/* PROVIDER TIERS MANAGEMENT */}
               <div className="space-y-6">
                <div className="flex items-center justify-between">
                  <div className="space-y-1">
                    <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Trade Provider Tier Management</h4>
                    <p className="text-xs text-slate-500">Edit core parameters and quote limits for tradespeople.</p>
                  </div>
                  <button 
                    onClick={() => {
                      const newTiers = [...tempConfig.feeTiers, { 
                        name: "New Tier", 
                        price: 0, 
                        maxQuotes: 10, 
                        maxAcceptedQuotes: 5,
                        limitPeriod: "monthly",
                        description: "Description here", 
                        includesRecommendation: false,
                        commission: 10,
                        leadFee: 0
                      }];
                      setTempConfig({ ...tempConfig, feeTiers: newTiers });
                    }}
                    className="flex items-center gap-1.5 bg-blue-600 text-white px-4 py-2 rounded-xl text-xs font-bold hover:bg-blue-700 transition-all shadow-sm"
                  >
                    <Plus className="w-4 h-4" /> Add Provider Tier
                  </button>
                </div>

                <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                  {tempConfig.feeTiers.map((tier: any, index: number) => {
                    const isEditing = editingTiers.includes(index);
                    return (
                      <div key={`provider-tier-${tier.name}-${index}`} className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-3 font-bold text-slate-900">
                            {isEditing ? (
                              <input 
                                className="px-2 py-1 rounded bg-slate-50 border-none focus:ring-2 focus:ring-blue-600 text-lg w-full"
                                value={tier.name}
                                onChange={(e) => {
                                  const newTiers = [...tempConfig.feeTiers];
                                  newTiers[index].name = e.target.value;
                                  setTempConfig({ ...tempConfig, feeTiers: newTiers });
                                }}
                              />
                            ) : <span className="text-lg">{tier.name}</span>}
                          </div>
                          <div className="flex items-center gap-2">
                            <button 
                              onClick={() => setEditingTiers(prev => prev.includes(index) ? prev.filter(i => i !== index) : [...prev, index])}
                              className={cn("p-2 rounded-lg transition-colors", isEditing ? "bg-blue-600 text-white" : "text-slate-400 hover:bg-slate-50")}
                            >
                              {isEditing ? <CheckCircle2 className="w-4 h-4" /> : <Edit2 className="w-4 h-4" />}
                            </button>
                            <button 
                              onClick={() => {
                                const newTiers = tempConfig.feeTiers.filter((_: any, i: number) => i !== index);
                                setTempConfig({ ...tempConfig, feeTiers: newTiers });
                              }}
                              className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                          <div className="space-y-1">
                            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Monthly Price</label>
                            <div className="relative">
                              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">£</span>
                              <input 
                                type="number" 
                                className="w-full pl-7 pr-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold"
                                value={tier.price}
                                onChange={(e) => {
                                  const newTiers = [...tempConfig.feeTiers];
                                  newTiers[index].price = parseFloat(e.target.value);
                                  setTempConfig({ ...tempConfig, feeTiers: newTiers });
                                }}
                              />
                            </div>
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Max Quotes</label>
                            <input 
                              type="number" 
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold"
                              value={tier.maxQuotes}
                              onChange={(e) => {
                                const newTiers = [...tempConfig.feeTiers];
                                newTiers[index].maxQuotes = parseInt(e.target.value);
                                setTempConfig({ ...tempConfig, feeTiers: newTiers });
                              }}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Comm (%)</label>
                            <input 
                              type="number" 
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold"
                              value={tier.commission || 0}
                              onChange={(e) => {
                                const newTiers = [...tempConfig.feeTiers];
                                newTiers[index].commission = parseFloat(e.target.value);
                                setTempConfig({ ...tempConfig, feeTiers: newTiers });
                              }}
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Description / Perks List</label>
                          <textarea 
                            className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-xs font-medium h-20 resize-none"
                            value={tier.description || ""}
                            onChange={(e) => {
                              const newTiers = [...tempConfig.feeTiers];
                              newTiers[index].description = e.target.value;
                              setTempConfig({ ...tempConfig, feeTiers: newTiers });
                            }}
                            placeholder="List perks separated by commas or on new lines..."
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
               </div>

               {/* BUSINESS TIERS MANAGEMENT */}
               <div className="space-y-6">
                <div className="flex items-center justify-between">
                  <div className="space-y-1">
                    <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Business Hirer Tier Management</h4>
                    <p className="text-xs text-slate-500">Configure professional tiers for property managers and large businesses.</p>
                  </div>
                  <button 
                    onClick={() => {
                      const newTiers = [...(tempConfig.businessTiers || []), { 
                        name: "New Business Tier", 
                        price: 99, 
                        jobPostsLimit: 20,
                        limitPeriod: "monthly",
                        description: "Description here",
                        commission: 5
                      }];
                      setTempConfig({ ...tempConfig, businessTiers: newTiers });
                    }}
                    className="flex items-center gap-1.5 bg-indigo-600 text-white px-4 py-2 rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all shadow-sm"
                  >
                    <Plus className="w-4 h-4" /> Add Business Tier
                  </button>
                </div>

                <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                  {(tempConfig.businessTiers || []).map((tier: any, index: number) => {
                    const tierId = index + 100;
                    const isEditing = editingTiers.includes(tierId);
                    return (
                      <div key={`business-tier-${tier.name}-${index}`} className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-3 font-bold text-slate-900">
                            {isEditing ? (
                              <input 
                                className="px-2 py-1 rounded bg-slate-50 border-none focus:ring-2 focus:ring-indigo-600 text-lg w-full"
                                value={tier.name}
                                onChange={(e) => {
                                  const newTiers = [...tempConfig.businessTiers];
                                  newTiers[index].name = e.target.value;
                                  setTempConfig({ ...tempConfig, businessTiers: newTiers });
                                }}
                              />
                            ) : <span className="text-lg">{tier.name}</span>}
                          </div>
                          <div className="flex items-center gap-2">
                            <button 
                              onClick={() => setEditingTiers(prev => prev.includes(tierId) ? prev.filter(i => i !== tierId) : [...prev, tierId])}
                              className={cn("p-2 rounded-lg transition-colors", isEditing ? "bg-indigo-600 text-white" : "text-slate-400 hover:bg-slate-50")}
                            >
                              {isEditing ? <CheckCircle2 className="w-4 h-4" /> : <Edit2 className="w-4 h-4" />}
                            </button>
                            <button 
                              onClick={() => {
                                const newTiers = tempConfig.businessTiers.filter((_: any, i: number) => i !== index);
                                setTempConfig({ ...tempConfig, businessTiers: newTiers });
                              }}
                              className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                          <div className="space-y-1">
                            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Monthly Price</label>
                            <div className="relative">
                              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">£</span>
                              <input 
                                type="number" 
                                className="w-full pl-7 pr-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold"
                                value={tier.price}
                                onChange={(e) => {
                                  const newTiers = [...tempConfig.businessTiers];
                                  newTiers[index].price = parseFloat(e.target.value);
                                  setTempConfig({ ...tempConfig, businessTiers: newTiers });
                                }}
                              />
                            </div>
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Post Limit</label>
                            <input 
                              type="number" 
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold"
                              value={tier.jobPostsLimit}
                              onChange={(e) => {
                                const newTiers = [...tempConfig.businessTiers];
                                newTiers[index].jobPostsLimit = parseInt(e.target.value);
                                setTempConfig({ ...tempConfig, businessTiers: newTiers });
                              }}
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Comm (%)</label>
                            <input 
                              type="number" 
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold"
                              value={tier.commission || 0}
                              onChange={(e) => {
                                const newTiers = [...tempConfig.businessTiers];
                                newTiers[index].commission = parseFloat(e.target.value);
                                setTempConfig({ ...tempConfig, businessTiers: newTiers });
                              }}
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Description / Perks List</label>
                          <textarea 
                            className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-xs font-medium h-20 resize-none"
                            value={tier.description || ""}
                            onChange={(e) => {
                              const newTiers = [...tempConfig.businessTiers];
                              newTiers[index].description = e.target.value;
                              setTempConfig({ ...tempConfig, businessTiers: newTiers });
                            }}
                            placeholder="Describe the target business and specific perks..."
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
               </div>

               {/* PAID ADD-ONS & ANCILLARY FEATURE PRICING CONTROLS */}
               <div className="space-y-6 pt-10 border-t border-black">
                 <div className="flex items-center justify-between flex-wrap gap-3">
                   <div className="space-y-1">
                     <div className="flex items-center gap-2">
                       <span className="p-1.5 rounded-lg bg-amber-50 text-amber-600 border border-amber-300">
                         <Zap className="w-4 h-4" />
                       </span>
                       <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">Paid Add-Ons & Ancillary Feature Pricing Controls</h4>
                     </div>
                     <p className="text-xs text-slate-500">Live controls for platform add-ons: Exclusive Leads, Verified Video Pro, Emergency Boosts, Instant Match, and Milestone Escrow.</p>
                   </div>
                   <span className="text-[11px] font-bold px-3 py-1 bg-slate-100 text-slate-700 rounded-full border border-black">
                     Stripe Connect Dual-Rail & Dynamic Checkout
                   </span>
                 </div>

                 <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                   {/* 1. EXCLUSIVE LEADS ADD-ON */}
                   <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4 flex flex-col justify-between">
                     <div className="space-y-3">
                       <div className="flex items-center justify-between">
                         <div className="flex items-center gap-2">
                           <div className="w-8 h-8 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center font-bold text-sm border border-amber-200">
                             ⚡
                           </div>
                           <div>
                             <h5 className="font-bold text-sm text-slate-900">Exclusive Leads Add-On</h5>
                             <p className="text-[10px] text-slate-500 font-medium">Monthly recurring subscription</p>
                           </div>
                         </div>
                         <label className="relative inline-flex items-center cursor-pointer">
                           <input 
                             type="checkbox" 
                             className="sr-only peer"
                             checked={tempConfig.paidAddons?.exclusiveLeads?.enabled ?? true}
                             onChange={(e) => {
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   exclusiveLeads: {
                                     ...prev?.paidAddons?.exclusiveLeads,
                                     enabled: e.target.checked
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                           <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-amber-500"></div>
                         </label>
                       </div>

                       <p className="text-xs text-slate-600">
                         Grants subscribing tradespeople early-access lead notifications before standard dispatch broadcast.
                       </p>

                       <div className="grid grid-cols-2 gap-3 pt-2">
                         <div>
                           <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Price (£/mo)</label>
                           <input 
                             type="number"
                             step="0.01"
                             className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold mt-1"
                             value={tempConfig.paidAddons?.exclusiveLeads?.price ?? 29.00}
                             onChange={(e) => {
                               const val = parseFloat(e.target.value) || 0;
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   exclusiveLeads: {
                                     ...prev?.paidAddons?.exclusiveLeads,
                                     price: val
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                         <div>
                           <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Early Buffer (mins)</label>
                           <input 
                             type="number"
                             className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold mt-1"
                             value={tempConfig.paidAddons?.exclusiveLeads?.earlyAccessMinutes ?? 30}
                             onChange={(e) => {
                               const val = parseInt(e.target.value) || 30;
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   exclusiveLeads: {
                                     ...prev?.paidAddons?.exclusiveLeads,
                                     earlyAccessMinutes: val
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                       </div>
                     </div>
                     <div className="text-[11px] text-amber-700 bg-amber-50/70 p-2 rounded-xl border border-amber-200">
                       ✓ Auto-renews via Stripe Checkout • Synced with TradesDashboard
                     </div>
                   </div>

                   {/* 2. VERIFIED VIDEO PRO PLAN */}
                   <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4 flex flex-col justify-between">
                     <div className="space-y-3">
                       <div className="flex items-center justify-between">
                         <div className="flex items-center gap-2">
                           <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center font-bold text-sm border border-blue-200">
                             📹
                           </div>
                           <div>
                             <h5 className="font-bold text-sm text-slate-900">Verified Video Pro</h5>
                             <p className="text-[10px] text-slate-500 font-medium">Monthly / Annual subscription</p>
                           </div>
                         </div>
                         <label className="relative inline-flex items-center cursor-pointer">
                           <input 
                             type="checkbox" 
                             className="sr-only peer"
                             checked={tempConfig.paidAddons?.verifiedVideoPro?.enabled ?? true}
                             onChange={(e) => {
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   verifiedVideoPro: {
                                     ...prev?.paidAddons?.verifiedVideoPro,
                                     enabled: e.target.checked
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                           <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600"></div>
                         </label>
                       </div>

                       <p className="text-xs text-slate-600">
                         Provides Verified Video badge, priority quote positioning, and algorithmic match score boost (+35 pts).
                       </p>

                       <div className="grid grid-cols-3 gap-2 pt-2">
                         <div>
                           <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Monthly (£)</label>
                           <input 
                             type="number"
                             step="0.01"
                             className="w-full px-2.5 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold mt-1"
                             value={tempConfig.paidAddons?.verifiedVideoPro?.monthlyPrice ?? 15.00}
                             onChange={(e) => {
                               const val = parseFloat(e.target.value) || 0;
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   verifiedVideoPro: {
                                     ...prev?.paidAddons?.verifiedVideoPro,
                                     monthlyPrice: val
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                         <div>
                           <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Annual (£)</label>
                           <input 
                             type="number"
                             step="0.01"
                             className="w-full px-2.5 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold mt-1"
                             value={tempConfig.paidAddons?.verifiedVideoPro?.annualPrice ?? 144.00}
                             onChange={(e) => {
                               const val = parseFloat(e.target.value) || 0;
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   verifiedVideoPro: {
                                     ...prev?.paidAddons?.verifiedVideoPro,
                                     annualPrice: val
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                         <div>
                           <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Match Pts</label>
                           <input 
                             type="number"
                             className="w-full px-2.5 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold mt-1"
                             value={tempConfig.paidAddons?.verifiedVideoPro?.matchScoreBonus ?? 35}
                             onChange={(e) => {
                               const val = parseInt(e.target.value) || 35;
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   verifiedVideoPro: {
                                     ...prev?.paidAddons?.verifiedVideoPro,
                                     matchScoreBonus: val
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                       </div>
                     </div>
                     <div className="text-[11px] text-blue-700 bg-blue-50/70 p-2 rounded-xl border border-blue-200">
                       ✓ 20% discount on Annual plan • Integrated with 40-Signal matching engine
                     </div>
                   </div>

                   {/* 3. EMERGENCY JOB BOOST */}
                   <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4 flex flex-col justify-between">
                     <div className="space-y-3">
                       <div className="flex items-center justify-between">
                         <div className="flex items-center gap-2">
                           <div className="w-8 h-8 rounded-xl bg-red-50 text-red-700 flex items-center justify-center font-bold text-sm border border-red-200">
                             🚨
                           </div>
                           <div>
                             <h5 className="font-bold text-sm text-slate-900">Emergency Job Boost</h5>
                             <p className="text-[10px] text-slate-500 font-medium">One-off homeowner surcharge</p>
                           </div>
                         </div>
                         <label className="relative inline-flex items-center cursor-pointer">
                           <input 
                             type="checkbox" 
                             className="sr-only peer"
                             checked={tempConfig.paidAddons?.emergencyBoost?.enabled ?? true}
                             onChange={(e) => {
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   emergencyBoost: {
                                     ...prev?.paidAddons?.emergencyBoost,
                                     enabled: e.target.checked
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                           <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-red-600"></div>
                         </label>
                       </div>

                        <p className="text-xs text-black">
                          Top-of-feed priority pin, merit-only ranking, expanded local radius, and immediate SMS + push broadcast alerts to available emergency pros.
                        </p>

                        <div className="grid grid-cols-2 gap-3 pt-2">
                          <div>
                            <label className="text-[10px] font-black text-black uppercase tracking-widest">Boost Fee (£)</label>
                            <input 
                              type="number"
                              step="0.01"
                              min="0.50"
                              max="199"
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black mt-1"
                              value={tempConfig.paidAddons?.emergencyBoost?.price ?? 4.99}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                setTempConfig((prev: any) => ({
                                  ...prev,
                                  paidAddons: {
                                    ...prev?.paidAddons,
                                    emergencyBoost: {
                                      ...prev?.paidAddons?.emergencyBoost,
                                      price: Number.isFinite(val) ? val : 0
                                    }
                                  }
                                }));
                                setHasUnsavedChanges(true);
                              }}
                            />
                          </div>
                          <div>
                            <label className="text-[10px] font-black text-black uppercase tracking-widest">Duration (Hours)</label>
                            <input 
                              type="number"
                              min={1}
                              max={24}
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black mt-1"
                              value={tempConfig.paidAddons?.emergencyBoost?.durationHours ?? 4}
                              onChange={(e) => {
                                const val = parseInt(e.target.value, 10);
                                setTempConfig((prev: any) => ({
                                  ...prev,
                                  paidAddons: {
                                    ...prev?.paidAddons,
                                    emergencyBoost: {
                                      ...prev?.paidAddons?.emergencyBoost,
                                      durationHours: Number.isFinite(val) ? Math.max(1, Math.min(24, val)) : 4
                                    }
                                  }
                                }));
                                setHasUnsavedChanges(true);
                              }}
                            />
                          </div>
                          <div>
                            <label className="text-[10px] font-black text-black uppercase tracking-widest">Max Pros Reached</label>
                            <input 
                              type="number"
                              min={5}
                              max={200}
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black mt-1"
                              value={tempConfig.paidAddons?.emergencyBoost?.maxRecipients ?? 40}
                              onChange={(e) => {
                                const val = parseInt(e.target.value, 10);
                                setTempConfig((prev: any) => ({
                                  ...prev,
                                  paidAddons: {
                                    ...prev?.paidAddons,
                                    emergencyBoost: {
                                      ...prev?.paidAddons?.emergencyBoost,
                                      maxRecipients: Number.isFinite(val) ? Math.max(5, Math.min(200, val)) : 40
                                    }
                                  }
                                }));
                                setHasUnsavedChanges(true);
                              }}
                            />
                          </div>
                          <div>
                            <label className="text-[10px] font-black text-black uppercase tracking-widest">Extra Radius (+mi)</label>
                            <input 
                              type="number"
                              min={0}
                              max={50}
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black mt-1"
                              value={tempConfig.paidAddons?.emergencyBoost?.extraRadiusMiles ?? 10}
                              onChange={(e) => {
                                const val = parseInt(e.target.value, 10);
                                setTempConfig((prev: any) => ({
                                  ...prev,
                                  paidAddons: {
                                    ...prev?.paidAddons,
                                    emergencyBoost: {
                                      ...prev?.paidAddons?.emergencyBoost,
                                      extraRadiusMiles: Number.isFinite(val) ? Math.max(0, Math.min(50, val)) : 10
                                    }
                                  }
                                }));
                                setHasUnsavedChanges(true);
                              }}
                            />
                          </div>
                        </div>
                      </div>
                      <div className="text-[11px] text-black bg-red-50/70 p-2 rounded-xl border border-black font-semibold">
                        ✓ Live Stripe price • Immediate SMS flush • Merit-only ranking
                      </div>
                    </div>

                    {/* 4. INSTANT MATCH GUARANTEE */}
                    <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4 flex flex-col justify-between">
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-xl bg-purple-50 text-purple-700 flex items-center justify-center font-bold text-sm border border-black">
                              🎯
                            </div>
                            <div>
                              <h5 className="font-bold text-sm text-black">Instant Match Dispatch</h5>
                              <p className="text-[10px] text-black font-medium">Dedicated 1-to-1 live dispatch</p>
                            </div>
                          </div>
                          <label className="relative inline-flex items-center cursor-pointer">
                            <input 
                              type="checkbox" 
                              className="sr-only peer"
                              checked={tempConfig.paidAddons?.instantMatch?.enabled ?? true}
                              onChange={(e) => {
                                setTempConfig((prev: any) => ({
                                  ...prev,
                                  paidAddons: {
                                    ...prev?.paidAddons,
                                    instantMatch: {
                                      ...prev?.paidAddons?.instantMatch,
                                      enabled: e.target.checked
                                    }
                                  }
                                }));
                                setHasUnsavedChanges(true);
                              }}
                            />
                            <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-purple-600"></div>
                          </label>
                        </div>

                        <p className="text-xs text-black">
                          Contacts verified emergency pros one-by-one every 60s via immediate SMS &amp; push. Auto-refunds in full and triggers local quote fallback if unmatched.
                        </p>

                        <div className="grid grid-cols-2 gap-3 pt-2">
                          <div>
                            <label className="text-[10px] font-black text-black uppercase tracking-widest">Price (£)</label>
                            <input 
                              type="number"
                              step="0.01"
                              min="0.50"
                              max="199"
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black mt-1"
                              value={tempConfig.paidAddons?.instantMatch?.price ?? 9.99}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                setTempConfig((prev: any) => ({
                                  ...prev,
                                  paidAddons: {
                                    ...prev?.paidAddons,
                                    instantMatch: {
                                      ...prev?.paidAddons?.instantMatch,
                                      price: Number.isFinite(val) ? val : 0
                                    }
                                  }
                                }));
                                setHasUnsavedChanges(true);
                              }}
                            />
                          </div>
                          <div>
                            <label className="text-[10px] font-black text-black uppercase tracking-widest">SLA (Mins)</label>
                            <input 
                              type="number"
                              min={5}
                              max={60}
                              className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black mt-1"
                              value={tempConfig.paidAddons?.instantMatch?.slaMinutes ?? 15}
                              onChange={(e) => {
                                const val = parseInt(e.target.value, 10);
                                setTempConfig((prev: any) => ({
                                  ...prev,
                                  paidAddons: {
                                    ...prev?.paidAddons,
                                    instantMatch: {
                                      ...prev?.paidAddons?.instantMatch,
                                      slaMinutes: Number.isFinite(val) ? Math.max(5, Math.min(60, val)) : 15
                                    }
                                  }
                                }));
                                setHasUnsavedChanges(true);
                              }}
                            />
                          </div>
                        </div>
                      </div>
                      <div className="text-[11px] text-black bg-purple-50/70 p-2 rounded-xl border border-black font-semibold">
                        ✓ Full auto-refund if unmatched • Auto local Wave 1 fallback
                      </div>
                    </div>

                   {/* 5. MILESTONE ESCROW & MEDIATION */}
                   <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4 flex flex-col justify-between">
                     <div className="space-y-3">
                       <div className="flex items-center justify-between">
                         <div className="flex items-center gap-2">
                           <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center font-bold text-sm border border-emerald-200">
                             ⚖️
                           </div>
                           <div>
                             <h5 className="font-bold text-sm text-slate-900">Milestone Escrow & Stakes</h5>
                             <p className="text-[10px] text-slate-500 font-medium">Stripe Connect dual-rail escrow</p>
                           </div>
                         </div>
                         <label className="relative inline-flex items-center cursor-pointer">
                           <input 
                             type="checkbox" 
                             className="sr-only peer"
                             checked={tempConfig.paidAddons?.milestoneEscrow?.enabled ?? true}
                             onChange={(e) => {
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   milestoneEscrow: {
                                     ...prev?.paidAddons?.milestoneEscrow,
                                     enabled: e.target.checked
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                           <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
                         </label>
                       </div>

                       <p className="text-xs text-slate-600">
                         Non-custodial escrow for phased jobs. In formal disputes, both parties stake mediation deposits to prevent frivolous claims.
                       </p>

                       <div className="grid grid-cols-2 gap-3 pt-2">
                         <div>
                           <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Homeowner Stake (£)</label>
                           <input 
                             type="number"
                             step="1.00"
                             className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold mt-1"
                             value={tempConfig.paidAddons?.milestoneEscrow?.homeownerMediationStake ?? 25.00}
                             onChange={(e) => {
                               const val = parseFloat(e.target.value) || 0;
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   milestoneEscrow: {
                                     ...prev?.paidAddons?.milestoneEscrow,
                                     homeownerMediationStake: val
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                         <div>
                           <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Trader Stake (£)</label>
                           <input 
                             type="number"
                             step="1.00"
                             className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold mt-1"
                             value={tempConfig.paidAddons?.milestoneEscrow?.traderMediationStake ?? 25.00}
                             onChange={(e) => {
                               const val = parseFloat(e.target.value) || 0;
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   milestoneEscrow: {
                                     ...prev?.paidAddons?.milestoneEscrow,
                                     traderMediationStake: val
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                       </div>
                     </div>
                     <div className="text-[11px] text-emerald-700 bg-emerald-50/70 p-2 rounded-xl border border-emerald-200">
                       ✓ Direct transfer to Trader Connect Account • Platform commission (1.5%–5%) automatically deducted
                     </div>
                   </div>

                   {/* 6. AUTOMATED APPOINTMENTS ADD-ON */}
                   <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4 flex flex-col justify-between">
                     <div className="space-y-3">
                       <div className="flex items-center justify-between">
                         <div className="flex items-center gap-2">
                           <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center font-bold text-sm border border-black">
                             📅
                           </div>
                           <div>
                             <h5 className="font-bold text-sm text-black">Automated Appointments</h5>
                             <p className="text-[10px] text-slate-600 font-medium">Real-time customer booking slots</p>
                           </div>
                         </div>
                         <label className="relative inline-flex items-center cursor-pointer">
                           <input
                             type="checkbox"
                             className="sr-only peer"
                             checked={tempConfig.paidAddons?.appointments?.enabled ?? true}
                             onChange={(e) => {
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   appointments: {
                                     ...prev?.paidAddons?.appointments,
                                     enabled: e.target.checked
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                           <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600"></div>
                         </label>
                       </div>

                       <p className="text-xs text-black">
                         Allows traders to enable live appointment booking calendars on their public profile (synced directly with Stripe Checkout).
                       </p>

                       <div className="grid grid-cols-1 gap-3 pt-2">
                         <div>
                           <label className="text-[10px] font-black text-black uppercase tracking-widest">Monthly Price (£/mo)</label>
                           <input
                             type="number"
                             step="0.01"
                             min="0"
                             className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-sm font-bold text-black mt-1"
                             value={tempConfig.paidAddons?.appointments?.price ?? 9.99}
                             onChange={(e) => {
                               const val = parseFloat(e.target.value);
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   appointments: {
                                     ...prev?.paidAddons?.appointments,
                                     price: Number.isFinite(val) && val >= 0 ? val : 0
                                   }
                                 }
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                       </div>
                     </div>
                     <div className="text-[11px] text-blue-800 bg-blue-50/70 p-2 rounded-xl border border-black">
                       ✓ Synced live to Billing & Stripe Checkout (price_appointments)
                     </div>
                   </div>

                   {/* 6b. SITE VISIT TO INVOICE PRO ADD-ON (Traders & Businesses Only) */}
                   <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4 flex flex-col justify-between">
                     <div className="space-y-3">
                       <div className="flex items-center justify-between">
                         <div className="flex items-center gap-2">
                           <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center font-bold text-sm border border-black">
                             📋
                           </div>
                           <div>
                             <h5 className="font-bold text-sm text-black">Site Visit to Invoice Pro</h5>
                             <p className="text-[10px] text-slate-600 font-medium">Traders & Businesses Only · 28d Trial</p>
                           </div>
                         </div>
                         <label className="relative inline-flex items-center cursor-pointer">
                           <input
                             type="checkbox"
                             className="sr-only peer"
                             checked={tempConfig.paidAddons?.siteVisit?.enabled ?? true}
                             onChange={(e) => {
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   siteVisit: {
                                     ...prev?.paidAddons?.siteVisit,
                                     enabled: e.target.checked,
                                   },
                                 },
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                           <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
                         </label>
                       </div>

                       <div className="grid grid-cols-3 gap-2 pt-1">
                         <div>
                           <label className="text-[10px] font-black text-black uppercase tracking-wider">Solo (£)</label>
                           <input
                             type="number"
                             step="0.50"
                             min="1"
                             className="w-full px-2.5 py-1.5 rounded-xl border border-black bg-slate-50 text-xs font-bold text-black mt-1 tabular-nums"
                             value={tempConfig.paidAddons?.siteVisit?.soloPriceGbp ?? 19}
                             onChange={(e) => {
                               const val = parseFloat(e.target.value);
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   siteVisit: {
                                     ...prev?.paidAddons?.siteVisit,
                                     soloPriceGbp: Number.isFinite(val) && val > 0 ? val : 19,
                                   },
                                 },
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                         <div>
                           <label className="text-[10px] font-black text-black uppercase tracking-wider">Pro (£)</label>
                           <input
                             type="number"
                             step="0.50"
                             min="1"
                             className="w-full px-2.5 py-1.5 rounded-xl border border-black bg-slate-50 text-xs font-bold text-black mt-1 tabular-nums"
                             value={tempConfig.paidAddons?.siteVisit?.proPriceGbp ?? 39}
                             onChange={(e) => {
                               const val = parseFloat(e.target.value);
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   siteVisit: {
                                     ...prev?.paidAddons?.siteVisit,
                                     proPriceGbp: Number.isFinite(val) && val > 0 ? val : 39,
                                   },
                                 },
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                         <div>
                           <label className="text-[10px] font-black text-black uppercase tracking-wider">Team (£)</label>
                           <input
                             type="number"
                             step="0.50"
                             min="1"
                             className="w-full px-2.5 py-1.5 rounded-xl border border-black bg-slate-50 text-xs font-bold text-black mt-1 tabular-nums"
                             value={tempConfig.paidAddons?.siteVisit?.teamPriceGbp ?? 79}
                             onChange={(e) => {
                               const val = parseFloat(e.target.value);
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   siteVisit: {
                                     ...prev?.paidAddons?.siteVisit,
                                     teamPriceGbp: Number.isFinite(val) && val > 0 ? val : 79,
                                   },
                                 },
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                       </div>

                       <div className="grid grid-cols-2 gap-2">
                         <div>
                           <label className="text-[10px] font-black text-black uppercase tracking-wider">Gold Off (%)</label>
                           <input
                             type="number"
                             min="0"
                             max="90"
                             className="w-full px-2.5 py-1.5 rounded-xl border border-black bg-slate-50 text-xs font-bold text-black mt-1 tabular-nums"
                             value={tempConfig.paidAddons?.siteVisit?.goldDiscountPct ?? 25}
                             onChange={(e) => {
                               const val = parseInt(e.target.value, 10);
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   siteVisit: {
                                     ...prev?.paidAddons?.siteVisit,
                                     goldDiscountPct: Number.isFinite(val) ? Math.max(0, Math.min(90, val)) : 25,
                                   },
                                 },
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                         <div>
                           <label className="text-[10px] font-black text-black uppercase tracking-wider">Platinum Off (%)</label>
                           <input
                             type="number"
                             min="0"
                             max="90"
                             className="w-full px-2.5 py-1.5 rounded-xl border border-black bg-slate-50 text-xs font-bold text-black mt-1 tabular-nums"
                             value={tempConfig.paidAddons?.siteVisit?.platinumDiscountPct ?? 40}
                             onChange={(e) => {
                               const val = parseInt(e.target.value, 10);
                               setTempConfig((prev: any) => ({
                                 ...prev,
                                 paidAddons: {
                                   ...prev?.paidAddons,
                                   siteVisit: {
                                     ...prev?.paidAddons?.siteVisit,
                                     platinumDiscountPct: Number.isFinite(val) ? Math.max(0, Math.min(90, val)) : 40,
                                   },
                                 },
                               }));
                               setHasUnsavedChanges(true);
                             }}
                           />
                         </div>
                       </div>

                       <label className="flex items-center gap-2 text-xs font-bold text-black cursor-pointer">
                         <input
                           type="checkbox"
                           checked={tempConfig.paidAddons?.siteVisit?.platinumSoloIncluded ?? true}
                           onChange={(e) => {
                             setTempConfig((prev: any) => ({
                               ...prev,
                               paidAddons: {
                                 ...prev?.paidAddons,
                                 siteVisit: {
                                   ...prev?.paidAddons?.siteVisit,
                                   platinumSoloIncluded: e.target.checked,
                                 },
                               },
                             }));
                             setHasUnsavedChanges(true);
                           }}
                           className="w-4 h-4 accent-black"
                         />
                         Include Solo (£0/mo) for Platinum Enterprise
                       </label>
                     </div>
                     <div className="text-[11px] text-emerald-900 bg-emerald-50 p-2 rounded-xl border border-black">
                       ✓ Server-resolved Gold/Platinum discounts · 28-day trial (10-invoice cap)
                     </div>
                     <SiteVisitAdminAnalyticsCard />
                   </div>

                   {/* 7. COMMISSION & TAX PROTECTION SUMMARY */}
                   <div className="bg-slate-900 text-white p-6 rounded-3xl border border-white/20 shadow-sm space-y-4 flex flex-col justify-between">
                     <div className="space-y-3">
                       <div className="flex items-center gap-2">
                         <div className="w-8 h-8 rounded-xl bg-white/10 text-white flex items-center justify-center font-bold text-sm border border-white/20">
                           🛡️
                         </div>
                         <div>
                           <h5 className="font-bold text-sm text-white">Tax & Escrow Non-Custodial Shield</h5>
                           <p className="text-[10px] text-slate-400 font-medium">Stripe Connect Direct Transfer Architecture</p>
                         </div>
                       </div>

                       <p className="text-xs text-slate-300">
                         All milestone escrow payments and job payments flow directly to the tradesperson's connected Stripe account. The platform only receives its exact commission and service fees as application fees.
                       </p>

                       <div className="p-3 bg-white/5 rounded-2xl border border-white/10 space-y-1.5 text-xs">
                         <div className="flex justify-between">
                           <span className="text-slate-400">Free Explorer (PAYG):</span>
                           <span className="font-bold text-white">5.0% commission</span>
                         </div>
                         <div className="flex justify-between">
                           <span className="text-slate-400">Silver Professional:</span>
                           <span className="font-bold text-white">3.5% commission</span>
                         </div>
                         <div className="flex justify-between">
                           <span className="text-slate-400">Gold Elite:</span>
                           <span className="font-bold text-white">2.5% commission</span>
                         </div>
                         <div className="flex justify-between">
                           <span className="text-slate-400">Platinum Enterprise:</span>
                           <span className="font-bold text-white">1.5% commission</span>
                         </div>
                       </div>
                     </div>
                     <div className="text-[11px] text-slate-400 bg-white/5 p-2 rounded-xl border border-white/10">
                       ✓ Zero tax liability from holding gross user escrow funds
                     </div>
                   </div>
                 </div>
               </div>
             </div>
           </div>
         )}

        {activeTab === "subscriptions" && (() => {
          const tradespeople = users.filter(u => u.role === "tradesperson");
          const activeSubscribers = tradespeople.filter(u => u.subscriptionStatus === "active");
          const trialingUsers = tradespeople.filter(u => u.subscriptionStatus === "trialing" || (!u.subscriptionStatus && u.tierId === "Free Trial"));
          
          const exclusiveLeadsPrice = tempConfig?.paidAddons?.exclusiveLeads?.price ?? 29.00;
          const videoProMonthlyPrice = tempConfig?.paidAddons?.verifiedVideoPro?.monthlyPrice ?? 15.00;

          // Calculate core tiers MRR using canonical tier normalization
          const tiersMrr = activeSubscribers.reduce((total, u) => {
            const canonical = normalizeTraderTier(u.tierId || u.tier);
            let price = 0;
            if (canonical === 'pro') price = 19.99;
            else if (canonical === 'premium') price = 49.99;
            else if (canonical === 'platinum') price = 99.99;

            const matchedTier = platformConfig?.feeTiers?.find((t: any) => normalizeTraderTier(t.name) === canonical);
            if (matchedTier && typeof matchedTier.price === 'number') {
              price = matchedTier.price;
            }
            return total + price;
          }, 0);

          // Calculate paid add-ons MRR
          const exclusiveAddonUsers = tradespeople.filter(u => u.hasExclusiveAddon || u.isExclusiveActive);
          const exclusiveMrr = exclusiveAddonUsers.length * exclusiveLeadsPrice;

          const videoProUsers = tradespeople.filter(u => u.hasVerifiedVideoProSubscription);
          const videoProMrr = videoProUsers.length * videoProMonthlyPrice;

          const totalCombinedMrr = tiersMrr + exclusiveMrr + videoProMrr;

          const homeowners = users.filter(u => u.role === "homeowner");
          const proHomeowners = homeowners.filter(u => u.subscriptionType === "landlord");

          const tierBreakdown = (platformConfig?.feeTiers || []).map((tier: any) => {
            const canonical = normalizeTraderTier(tier.name);
            const count = tradespeople.filter(u => normalizeTraderTier(u.tierId || u.tier) === canonical).length;
            const revenue = tradespeople.filter(u => normalizeTraderTier(u.tierId || u.tier) === canonical && u.subscriptionStatus === "active").length * (tier.price || 0);
            return {
              name: tier.name,
              canonical,
              price: tier.price || 0,
              count,
              revenue
            };
          });

          const exportSubscriptionsCSV = () => {
            const headers = ["Name", "Email", "Tier", "AddOns", "Status", "Next Billing Date", "Cancel at Period End"];
            const rows = tradespeople.map(u => {
              const addons: string[] = [];
              if (u.hasExclusiveAddon || u.isExclusiveActive) addons.push("Exclusive Leads");
              if (u.hasVerifiedVideoProSubscription) addons.push("Video Pro");
              return [
                u.name || "N/A",
                u.email || "N/A",
                u.tierId || u.tier || "Free Explorer",
                addons.length > 0 ? addons.join(" + ") : "None",
                u.subscriptionStatus || "active",
                u.currentPeriodEnd ? new Date(u.currentPeriodEnd).toLocaleDateString() : "N/A",
                u.cancelAtPeriodEnd ? "Yes" : "No"
              ];
            });

            const csvContent = [
              headers.join(","),
              ...rows.map(row => row.map(cell => `"${cell}"`).join(","))
            ].join("\n");

            const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
            const link = document.createElement("a");
            const url = URL.createObjectURL(blob);
            link.setAttribute("href", url);
            link.setAttribute("download", `subscriptions_report_${new Date().toISOString().split('T')[0]}.csv`);
            link.style.visibility = 'hidden';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
          };

          const filteredTradespeople = tradespeople.filter(u => {
            if (filter === "all") return true;
            if (filter === "active") return u.subscriptionStatus === "active";
            if (filter === "trialing") return u.subscriptionStatus === "trialing" || (!u.subscriptionStatus && u.tierId === "Free Trial");
            if (filter === "canceled") return u.cancelAtPeriodEnd === true;
            return true;
          }).filter(u => 
            searchTerm === "" || 
            u.name?.toLowerCase().includes(searchTerm.toLowerCase()) || 
            u.email?.toLowerCase().includes(searchTerm.toLowerCase())
          );

          return (
            <div className="p-6 space-y-8">
              {/* MRR & SUBSCRIBER KPI METRICS */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
                <div className="bg-white p-6 rounded-2xl border border-black shadow-sm">
                  <div className="flex items-center gap-2 text-slate-500 text-xs font-bold uppercase tracking-tight">
                    <DollarSign className="w-4 h-4 text-emerald-600" />
                    <span>Total Platform MRR</span>
                  </div>
                  <p className="text-3xl font-black text-slate-900 mt-2">£{totalCombinedMrr.toFixed(2)}</p>
                  <p className="text-[11px] text-slate-500 mt-1">Tiers + Paid Add-ons combined</p>
                </div>
                <div className="bg-white p-6 rounded-2xl border border-black shadow-sm">
                  <div className="flex items-center gap-2 text-slate-500 text-xs font-bold uppercase tracking-tight">
                    <CreditCard className="w-4 h-4 text-blue-600" />
                    <span>Core Tiers MRR</span>
                  </div>
                  <p className="text-3xl font-black text-slate-900 mt-2">£{tiersMrr.toFixed(2)}</p>
                  <p className="text-[11px] text-slate-500 mt-1">{activeSubscribers.length} paying trade subscriptions</p>
                </div>
                <div className="bg-white p-6 rounded-2xl border border-black shadow-sm">
                  <div className="flex items-center gap-2 text-slate-500 text-xs font-bold uppercase tracking-tight">
                    <Zap className="w-4 h-4 text-amber-500" />
                    <span>Add-Ons MRR</span>
                  </div>
                  <p className="text-3xl font-black text-slate-900 mt-2">£{(exclusiveMrr + videoProMrr).toFixed(2)}</p>
                  <p className="text-[11px] text-slate-500 mt-1">{exclusiveAddonUsers.length} Exclusive + {videoProUsers.length} Video Pro</p>
                </div>
                <div className="bg-white p-6 rounded-2xl border border-black shadow-sm">
                  <div className="flex items-center gap-2 text-slate-500 text-xs font-bold uppercase tracking-tight">
                    <Building2 className="w-4 h-4 text-indigo-600" />
                    <span>Pro Landlords</span>
                  </div>
                  <p className="text-3xl font-black text-slate-900 mt-2">{proHomeowners.length}</p>
                  <p className="text-[11px] text-slate-500 mt-1">Portfolio & compliance tiers</p>
                </div>
              </div>

              {/* TIER REVENUE BREAKDOWN */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white p-6 rounded-2xl border border-black shadow-sm">
                  <h3 className="font-bold text-base text-slate-900 mb-4 flex items-center justify-between">
                    <span>Trade Provider Tiers Breakdown</span>
                    <span className="text-xs text-slate-500 font-normal">Active Pricing</span>
                  </h3>
                  <div className="space-y-2">
                    <div className="flex justify-between p-3 bg-slate-50 rounded-lg font-bold text-xs text-slate-600">
                      <span>Tier Name</span>
                      <span>Traders</span>
                      <span>Active MRR</span>
                    </div>
                    {tierBreakdown.map(tier => (
                      <div key={tier.name} className="flex justify-between p-3 border-b border-black text-xs items-center">
                        <div>
                          <span className="font-bold text-slate-900">{tier.name}</span>
                          <span className="text-slate-400 ml-2">£{tier.price}/mo</span>
                        </div>
                        <span className="font-bold text-slate-700">{tier.count}</span>
                        <span className="font-black text-emerald-600">£{tier.revenue.toFixed(2)}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-white p-6 rounded-2xl border border-black shadow-sm">
                  <h3 className="font-bold text-base text-slate-900 mb-4 flex items-center justify-between">
                    <span>Paid Add-Ons Live Performance</span>
                    <span className="text-xs text-slate-500 font-normal">Active Subscriptions</span>
                  </h3>
                  <div className="space-y-2">
                    <div className="flex justify-between p-3 bg-slate-50 rounded-lg font-bold text-xs text-slate-600">
                      <span>Feature Add-On</span>
                      <span>Subscribers</span>
                      <span>Monthly Revenue</span>
                    </div>
                    <div className="flex justify-between p-3 border-b border-black text-xs items-center">
                      <div>
                        <span className="font-bold text-slate-900">⚡ Exclusive Leads Buffer</span>
                        <span className="text-slate-400 ml-2">£{exclusiveLeadsPrice}/mo</span>
                      </div>
                      <span className="font-bold text-slate-700">{exclusiveAddonUsers.length}</span>
                      <span className="font-black text-emerald-600">£{exclusiveMrr.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between p-3 border-b border-black text-xs items-center">
                      <div>
                        <span className="font-bold text-slate-900">📹 Verified Video Pro</span>
                        <span className="text-slate-400 ml-2">£{videoProMonthlyPrice}/mo</span>
                      </div>
                      <span className="font-bold text-slate-700">{videoProUsers.length}</span>
                      <span className="font-black text-emerald-600">£{videoProMrr.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between p-3 bg-slate-50 rounded-xl text-xs items-center font-bold">
                      <span className="text-slate-700">Combined Add-Ons Total</span>
                      <span>{exclusiveAddonUsers.length + videoProUsers.length}</span>
                      <span className="text-emerald-700 font-black">£{(exclusiveMrr + videoProMrr).toFixed(2)}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* SUBSCRIBERS TABLE */}
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Subscriptions & Members</h3>
                  <p className="text-sm text-slate-500">Manage tradesperson subscriptions and track active tiers and add-ons.</p>
                </div>
                <button 
                  onClick={exportSubscriptionsCSV}
                  className="bg-blue-50 text-blue-600 px-4 py-2 rounded-xl font-bold text-xs hover:bg-blue-100 transition-colors flex items-center gap-2 border border-blue-200"
                >
                  <FileText className="w-4 h-4" />
                  Export CSV
                </button>
              </div>

              <div className="bg-white rounded-3xl border border-black shadow-sm overflow-hidden">
                <div className="p-6 border-b border-black flex items-center justify-between">
                  <h4 className="font-bold text-slate-900">Subscribers & Add-On Roster</h4>
                  {filteredTradespeople.length > 5 && (
                    <button 
                      onClick={() => setIsSubscribersExpanded(!isSubscribersExpanded)}
                      className="text-xs font-bold text-blue-600 hover:text-blue-700 flex items-center gap-1"
                    >
                      {isSubscribersExpanded ? (
                        <>See Less <ChevronUp className="w-3 h-3" /></>
                      ) : (
                        <>See All ({filteredTradespeople.length}) <ChevronDown className="w-3 h-3" /></>
                      )}
                    </button>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
                        <th className="p-4 font-bold">Tradesperson</th>
                        <th className="p-4 font-bold">Core Tier</th>
                        <th className="p-4 font-bold">Active Add-Ons</th>
                        <th className="p-4 font-bold">Status</th>
                        <th className="p-4 font-bold">Next Billing</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(isSubscribersExpanded ? filteredTradespeople : filteredTradespeople.slice(0, 5)).map(user => {
                        const canonical = normalizeTraderTier(user.tierId || user.tier);
                        return (
                          <tr key={user.id} className="hover:bg-slate-50 transition-colors">
                            <td className="p-4">
                              <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-full bg-slate-200 overflow-hidden">
                                  {user.photoURL ? (
                                    <img src={user.photoURL} alt={user.name} className="w-full h-full object-cover" />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center text-xs font-bold text-slate-500">
                                      {user.name?.charAt(0) || "U"}
                                    </div>
                                  )}
                                </div>
                                <div>
                                  <p className="font-bold text-sm text-slate-900">{user.name}</p>
                                  <p className="text-[10px] text-slate-500">{user.email}</p>
                                </div>
                              </div>
                            </td>
                            <td className="p-4">
                              <span className={cn(
                                "px-2.5 py-1 rounded-lg text-xs font-bold border",
                                canonical === "platinum" ? "bg-purple-50 text-purple-700 border-purple-300" :
                                canonical === "premium" ? "bg-amber-50 text-amber-700 border-amber-300" :
                                canonical === "pro" ? "bg-blue-50 text-blue-700 border-blue-300" :
                                "bg-slate-100 text-slate-700 border-slate-300"
                              )}>
                                {user.tierId || user.tier || "Free Explorer"}
                              </span>
                            </td>
                            <td className="p-4">
                              <div className="flex flex-wrap gap-1.5">
                                {(user.hasExclusiveAddon || user.isExclusiveActive) && (
                                  <span className="px-2 py-0.5 bg-amber-50 text-amber-700 border border-amber-300 rounded text-[10px] font-bold flex items-center gap-1">
                                    ⚡ Exclusive Leads
                                  </span>
                                )}
                                {user.hasVerifiedVideoProSubscription && (
                                  <span className="px-2 py-0.5 bg-blue-50 text-blue-700 border border-blue-300 rounded text-[10px] font-bold flex items-center gap-1">
                                    📹 Video Pro
                                  </span>
                                )}
                                {!user.hasExclusiveAddon && !user.isExclusiveActive && !user.hasVerifiedVideoProSubscription && (
                                  <span className="text-slate-400 text-xs">—</span>
                                )}
                              </div>
                            </td>
                            <td className="p-4">
                              {user.subscriptionStatus === "active" ? (
                                <span className="px-2 py-1 bg-green-100 text-green-700 rounded-lg text-xs font-bold flex items-center gap-1 w-max">
                                  <CheckCircle2 className="w-3 h-3" /> Active
                                </span>
                              ) : (
                                <span className="px-2 py-1 bg-slate-100 text-slate-600 rounded-lg text-xs font-bold w-max">
                                  {user.subscriptionStatus || "Active"}
                                </span>
                              )}
                              {user.cancelAtPeriodEnd && (
                                <p className="text-[10px] text-red-500 mt-1 font-bold">Cancels at period end</p>
                              )}
                            </td>
                            <td className="p-4 text-xs text-slate-600 font-medium">
                              {user.currentPeriodEnd ? new Date(user.currentPeriodEnd).toLocaleDateString() : "-"}
                            </td>
                          </tr>
                        );
                      })}
                      {filteredTradespeople.length === 0 && (
                        <tr>
                          <td colSpan={5} className="p-8 text-center text-slate-500">
                            No tradespeople found matching your filters.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          );
        })()}

        {activeTab === "analytics" && (
            <div className="p-6 space-y-8">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Platform Analytics</h3>
                  <p className="text-sm text-slate-500">Track growth, revenue, and marketplace activity.</p>
                </div>
                <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-xl">
                  {["7D", "30D", "90D", "1Y"].map(d => (
                    <button key={d} className={cn("px-3 py-1 text-[10px] font-bold rounded-lg transition-all", d === "30D" ? "bg-white text-blue-600 shadow-sm" : "text-slate-500 hover:text-slate-700")}>
                      {d}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6">
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-slate-900 flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-blue-600" />
                      User Growth
                    </h4>
                    <span className="text-xs font-bold text-green-600 bg-green-50 px-2 py-1 rounded-lg">+12% vs last month</span>
                  </div>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={[
                        { name: 'Week 1', users: 400 },
                        { name: 'Week 2', users: 600 },
                        { name: 'Week 3', users: 800 },
                        { name: 'Week 4', users: 1200 },
                      ]}>
                        <defs>
                          <linearGradient id="colorUsers" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#2563eb" stopOpacity={0.1}/>
                            <stop offset="95%" stopColor="#2563eb" stopOpacity={0}/>
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                        <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#94a3b8' }} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#94a3b8' }} />
                        <Tooltip 
                          contentStyle={{ borderRadius: '16px', border: 'none', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1)' }}
                        />
                        <Area type="monotone" dataKey="users" stroke="#2563eb" strokeWidth={3} fillOpacity={1} fill="url(#colorUsers)" />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6">
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-slate-900 flex items-center gap-2">
                      <Briefcase className="w-4 h-4 text-purple-600" />
                      Job Volume
                    </h4>
                    <span className="text-xs font-bold text-blue-600 bg-blue-50 px-2 py-1 rounded-lg">84 Total Jobs</span>
                  </div>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={[
                        { name: 'Mon', jobs: 12 },
                        { name: 'Tue', jobs: 19 },
                        { name: 'Wed', jobs: 15 },
                        { name: 'Thu', jobs: 22 },
                        { name: 'Fri', jobs: 30 },
                        { name: 'Sat', jobs: 25 },
                        { name: 'Sun', jobs: 18 },
                      ]}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                        <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#94a3b8' }} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#94a3b8' }} />
                        <Tooltip 
                          cursor={{ fill: '#f8fafc' }}
                          contentStyle={{ borderRadius: '16px', border: 'none', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1)' }}
                        />
                        <Bar dataKey="jobs" fill="#9333ea" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4">
                  <h4 className="text-sm font-bold text-slate-900">Top Trade Categories</h4>
                  <div className="space-y-3">
                    {[
                      { name: "Plumbing", count: 24, color: "bg-blue-500" },
                      { name: "Electrical", count: 18, color: "bg-amber-500" },
                      { name: "Carpentry", count: 15, color: "bg-green-500" },
                      { name: "Roofing", count: 12, color: "bg-red-500" },
                    ].map(c => (
                      <div key={c.name} className="space-y-1">
                        <div className="flex justify-between text-xs font-bold">
                          <span className="text-slate-700">{c.name}</span>
                          <span className="text-slate-400">{c.count} jobs</span>
                        </div>
                        <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                          <div className={cn("h-full rounded-full", c.color)} style={{ width: `${(c.count / 24) * 100}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4">
                  <h4 className="text-sm font-bold text-slate-900">Revenue Breakdown</h4>
                  <div className="h-48">
                    <ResponsiveContainer width="100%" height="100%">
                      <RePieChart>
                        <Pie
                          data={[
                            { name: 'Commission', value: 65, color: '#2563eb' },
                            { name: 'Lead Fees', value: 25, color: '#9333ea' },
                            { name: 'Subscriptions', value: 10, color: '#10b981' },
                          ]}
                          cx="50%"
                          cy="50%"
                          innerRadius={40}
                          outerRadius={60}
                          paddingAngle={5}
                          dataKey="value"
                        >
                          {[
                            { name: 'Commission', value: 65, color: '#2563eb' },
                            { name: 'Lead Fees', value: 25, color: '#9333ea' },
                            { name: 'Subscriptions', value: 10, color: '#10b981' },
                          ].map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip />
                      </RePieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="flex justify-center gap-4">
                    {["Commission", "Lead Fees", "Subs"].map((l, i) => (
                      <div key={l} className="flex items-center gap-1.5">
                        <div className={cn("w-2 h-2 rounded-full", i === 0 ? "bg-blue-600" : i === 1 ? "bg-purple-600" : "bg-green-600")} />
                        <span className="text-[10px] font-bold text-slate-500">{l}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4">
                  <h4 className="text-sm font-bold text-slate-900">Marketplace Health</h4>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="p-4 bg-slate-50 rounded-2xl space-y-1">
                      <p className="text-[10px] font-bold text-slate-400 uppercase">Avg. Quote Time</p>
                      <p className="text-xl font-black text-slate-900">4.2h</p>
                    </div>
                    <div className="p-4 bg-slate-50 rounded-2xl space-y-1">
                      <p className="text-[10px] font-bold text-slate-400 uppercase">Hire Rate</p>
                      <p className="text-xl font-black text-slate-900">72%</p>
                    </div>
                    <div className="p-4 bg-slate-50 rounded-2xl space-y-1">
                      <p className="text-[10px] font-bold text-slate-400 uppercase">Dispute Rate</p>
                      <p className="text-xl font-black text-slate-900 text-green-600">0.8%</p>
                    </div>
                    <div className="p-4 bg-slate-50 rounded-2xl space-y-1">
                      <p className="text-[10px] font-bold text-slate-400 uppercase">Active Trades</p>
                      <p className="text-xl font-black text-slate-900">142</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === "categories" && (
            <div className="p-6">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Manage Trade Categories</h3>
                  <p className="text-sm text-slate-500">Add, edit or remove trade categories and subcategories.</p>
                </div>
                <div className="flex items-center gap-3">
                  <button 
                    onClick={() => {
                      setEditingCategory(null);
                      setCatName("");
                      setCatIcon("");
                      setCatSubcategories([]);
                      setCatBomProfile("construction_supply");
                      setShowCategoryModal(true);
                    }}
                    className="flex items-center gap-2 bg-slate-900 text-white px-4 py-2 rounded-xl text-sm font-bold shadow-lg hover:bg-slate-800 transition-all"
                  >
                    <Plus className="w-4 h-4" /> Add Category
                  </button>
                  <button 
                    onClick={() => setShowSyncConfirm(true)}
                    disabled={isGeneratingCategories}
                    className="bg-blue-600 text-white px-4 py-2 rounded-xl text-sm font-bold shadow-lg hover:bg-blue-700 active:scale-95 transition-all disabled:opacity-50"
                  >
                    {isGeneratingCategories ? "Migrating..." : "Sync from Constants"}
                  </button>
                </div>
              </div>

              {categories.length === 0 ? (
                <div className="text-center py-12 bg-slate-50 rounded-3xl border border-dashed border-black">
                  <Tag className="w-12 h-12 text-slate-300 mx-auto mb-4" />
                  <p className="text-slate-500 font-medium">No categories found in Firestore.</p>
                  <p className="text-xs text-slate-400 mt-1">Click "Sync from Constants" to populate the database.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {categories.map((cat: any) => {
                    const resolvedBom = resolveCategoryBomProfile(cat.name, cat.bomProfile);
                    return (
                    <div key={cat.docId || cat.id} className="bg-white p-5 rounded-2xl border border-black shadow-sm hover:shadow-md transition-all group">
                      <div className="flex items-center justify-between mb-4">
                        <div className="w-12 h-12 rounded-xl bg-slate-50 flex items-center justify-center text-2xl">
                          {cat.icon}
                        </div>
                        <div className="flex items-center gap-1 transition-opacity">
                          <button 
                            onClick={() => {
                              setEditingCategory(cat);
                              setCatName(cat.name);
                              setCatIcon(cat.icon);
                              setCatSubcategories(cat.subcategories || []);
                              setCatBomProfile(resolvedBom.profile);
                              setShowCategoryModal(true);
                            }}
                            className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-all"
                          >
                            <Edit2 className="w-5 h-5" />
                          </button>
                          <button 
                            onClick={() => setDeleteConfirm({ id: cat.docId, name: cat.name })}
                            className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-all"
                          >
                            <Trash2 className="w-5 h-5" />
                          </button>
                        </div>
                      </div>
                      <h4 className="font-bold text-black text-lg">{cat.name}</h4>
                      <div className="flex flex-wrap items-center justify-between gap-1.5 mt-1">
                        <p className="text-xs text-black/70 font-medium">{cat.subcategories?.length || 0} subcategories</p>
                        <span className="text-[10px] font-black px-2 py-0.5 rounded-md bg-slate-100 text-black border border-black">
                          BOM: {resolvedBom.shortLabel}
                        </span>
                      </div>
                      
                      <div className="mt-4 flex flex-wrap gap-1.5">
                        {(expandedCategories.includes(cat.docId) ? cat.subcategories : cat.subcategories?.slice(0, 5)).map((sub: string, i: number) => (
                          <span key={`${cat.docId}-sub-${i}`} className="text-[10px] px-2 py-0.5 bg-slate-50 text-slate-600 rounded-md border border-black">
                            {sub}
                          </span>
                        ))}
                        {cat.subcategories?.length > 5 && (
                          <button 
                            onClick={() => {
                              if (expandedCategories.includes(cat.docId)) {
                                setExpandedCategories(expandedCategories.filter(id => id !== cat.docId));
                              } else {
                                setExpandedCategories([...expandedCategories, cat.docId]);
                              }
                            }}
                            className="text-[10px] px-2 py-0.5 bg-slate-50 hover:bg-slate-100 text-slate-500 font-bold rounded-md border border-black transition-colors"
                          >
                            {expandedCategories.includes(cat.docId) ? "Show Less" : `+${(cat.subcategories?.length || 0) - 5} more`}
                          </button>
                        )}
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === "reconciliation" && (
            <AdminFinancialReconciliationTab
              user={user}
              disputedJobs={allDisputedJobs}
              onResolveDispute={handleResolveDispute}
              onOpenDisputesTab={() => handleTabChange("disputes")}
            />
          )}

          {activeTab === "ops_health" && <AdminOperationalHealthTab />}

          {activeTab === "supply_network" && (
            <AdminSupplyNetworkTab
              canMutate={canMutateAdmin}
              onBadgeCountChange={setSupplyNetworkBadgeCount}
            />
          )}

          {activeTab === "reviews" && (
            <AdminReviewsModerationTab reviews={reviews} users={users} />
          )}

          {activeTab === "gdpr" && <AdminGdprRequestsTab />}

          {activeTab === "ai_intelligence" && <AdminIntelligenceApiTab user={user} />}

          {(activeTab === "users" || activeTab === "jobs" || activeTab === "logs") && (
            <div className="px-6 py-3 bg-slate-50 border-t border-black flex flex-wrap items-center justify-between gap-2 text-xs text-black">
              <span className="font-bold">
                Paginated view: showing {activeTab === "users" ? users.length : activeTab === "jobs" ? jobs.length : logs.length} {activeTab}
              </span>
              {activeTab === "users" && hasMoreUsers && (
                <button
                  onClick={handleLoadMoreUsers}
                  className="px-3 py-1.5 bg-white text-black font-bold rounded-lg border border-black hover:bg-slate-100"
                >
                  Load Next 50 Users
                </button>
              )}
              {activeTab === "jobs" && hasMoreJobs && (
                <button
                  onClick={handleLoadMoreJobs}
                  className="px-3 py-1.5 bg-white text-black font-bold rounded-lg border border-black hover:bg-slate-100"
                >
                  Load Next 50 Jobs
                </button>
              )}
              {activeTab === "logs" && logs.length >= logsPageSize && (
                <button
                  onClick={() => setLogsPageSize((prev) => prev + 50)}
                  className="px-3 py-1.5 bg-white text-black font-bold rounded-lg border border-black hover:bg-slate-100"
                >
                  Load More Logs
                </button>
              )}
            </div>
          )}

          {activeTab === "settings" && tempConfig && (
            <div className="p-6 space-y-8">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Platform Configuration</h3>
                  <p className="text-sm text-slate-500">Manage fees, tiers, and global system settings.</p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button 
                    onClick={syncWithUnifiedPricing}
                    className="flex items-center gap-2 bg-blue-50 text-blue-600 px-4 py-2.5 rounded-xl font-bold text-xs hover:bg-blue-100 transition-all border border-blue-100 whitespace-nowrap"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Sync with Unified Pricing
                  </button>
                  <button 
                    onClick={handleSaveSettings}
                    disabled={isSavingSettings || !canSuperAdmin}
                    title={!canSuperAdmin ? "Super Admin permissions required" : undefined}
                    className="flex items-center gap-2 bg-slate-900 text-white px-6 py-2.5 rounded-xl font-bold text-sm hover:bg-slate-800 transition-all shadow-lg disabled:opacity-50"
                  >
                    {isSavingSettings ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />}
                    Save Changes
                  </button>
                </div>
              </div>

              <div className="p-8 bg-blue-50/30 rounded-[32px] border border-blue-100 border-dashed flex flex-col sm:flex-row items-center justify-between gap-6">
                <div className="flex items-center gap-6 text-left">
                  <div className="w-16 h-16 rounded-3xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xl shadow-blue-100">
                    <DollarSign className="w-8 h-8" />
                  </div>
                  <div>
                    <h4 className="text-xl font-black text-slate-900 mb-1">Monetization Settings Moved</h4>
                    <p className="text-sm text-slate-500 max-w-lg">To provide a more comprehensive overview and easier management, all subscription tiers and paywall controls have been relocated.</p>
                  </div>
                </div>
                <button 
                  onClick={() => handleTabChange("monetization")}
                  className="shrink-0 inline-flex items-center gap-2 bg-white px-6 py-3 rounded-2xl border border-black text-slate-900 font-bold text-sm hover:border-blue-600 hover:text-blue-600 transition-all shadow-sm group"
                >
                  Open Tiers Tab
                  <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-1" />
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
                  {/* Promoted Supply Network Jump Banner */}
                  <div className="md:col-span-2 bg-slate-50 p-5 rounded-2xl border border-black flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl border border-black bg-white flex items-center justify-center">
                        <Store className="w-5 h-5 text-black" />
                      </div>
                      <div>
                        <h4 className="text-sm font-black text-black">
                          AnyTrader Supply Network Moved to Dedicated Workspace
                        </h4>
                        <p className="text-xs text-black/75">
                          Manage Partner Merchants, BOM Settlement Policy &amp; Commission %, Line Disputes, Payouts, and Live 15m RFQs in one place.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleTabChange("supply_network")}
                      className="inline-flex items-center gap-2 bg-black text-white px-4 py-2.5 rounded-xl border border-black font-black text-xs hover:bg-slate-800 cursor-pointer min-h-0"
                    >
                      Open Supply Network
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Daily Auto-Updating Top-6 Quick-Fill Job Pills */}
                  <div className="md:col-span-2">
                    <AdminQuickFillPillsCard canMutate={canMutateAdmin} />
                  </div>

                  {/* Referral Program */}
                  <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6">
                    <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Referral Program</h4>
                    <div className="space-y-4">
                      <div className="space-y-2">
                        <label className="text-[10px] font-bold text-slate-400 uppercase">Referral Boost Duration (Days)</label>
                        <div className="relative">
                          <Zap className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input 
                            type="number"
                            value={tempConfig.referralBoostDays || 7}
                            onChange={(e) => setTempConfig({ ...tempConfig, referralBoostDays: parseInt(e.target.value) })}
                            className="w-full pl-10 pr-4 py-3 rounded-xl border border-black bg-slate-50 focus:bg-white transition-all font-bold text-slate-900"
                          />
                        </div>
                        <p className="text-[10px] text-slate-500">Duration of profile boost and priority job offers for referrers.</p>
                      </div>
                    </div>
                  </div>

                  {/* Regional Launch Postcode Controls, Anti-Spoofing GPS, Waitlist & Relocations */}
                  <RegionalLaunchControlsPanel
                    tempConfig={tempConfig}
                    setTempConfig={setTempConfig}
                    setHasUnsavedChanges={setHasUnsavedChanges}
                    canMutateAdmin={canMutateAdmin}
                  />

                  {/* Trader Document Upload Grace Period & Auto-Restrict Controls */}
                  {(() => {
                    const activeGraceDays =
                      tempConfig.documentGracePeriodDays !== undefined && tempConfig.documentGracePeriodDays !== ""
                        ? Number(tempConfig.documentGracePeriodDays)
                        : DEFAULT_DOCUMENT_GRACE_PERIOD_DAYS;
                    const activeProvisionalMaxQuotes =
                      tempConfig.provisionalMaxQuotes !== undefined && tempConfig.provisionalMaxQuotes !== ""
                        ? Number(tempConfig.provisionalMaxQuotes)
                        : DEFAULT_PROVISIONAL_MAX_QUOTES;
                    const activeEnforceGrace = tempConfig.enforceDocumentGracePeriod !== false;
                    const providerUsers = users.filter((u) => isServiceProviderProfile(u));
                    let provisionalNoDocsCount = 0;
                    let restrictedPastGraceCount = 0;
                    let regulatedPendingCount = 0;

                    for (const provider of providerUsers) {
                      const statusObj = evaluateTraderDocumentCompliance(provider, {
                        gracePeriodDays: Number.isFinite(activeGraceDays) ? activeGraceDays : DEFAULT_DOCUMENT_GRACE_PERIOD_DAYS,
                        enforceGracePeriod: activeEnforceGrace,
                        provisionalMaxQuotes: Number.isFinite(activeProvisionalMaxQuotes)
                          ? activeProvisionalMaxQuotes
                          : DEFAULT_PROVISIONAL_MAX_QUOTES,
                      });
                      if (
                        statusObj.status === "grace_expired_restricted" ||
                        statusObj.status === "provisional_quote_cap_reached"
                      ) {
                        restrictedPastGraceCount += 1;
                      } else if (statusObj.status === "regulated_pending_admin") {
                        regulatedPendingCount += 1;
                      } else if (statusObj.status === "provisional_grace_active" && !statusObj.hasUploadedAnyDoc) {
                        provisionalNoDocsCount += 1;
                      }
                    }

                    return (
                      <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-5">
                        <div className="flex items-start justify-between gap-4">
                          <div>
                            <h4 className="text-xs font-black text-black uppercase tracking-wider flex items-center gap-2">
                              <ShieldAlert className="w-4 h-4 text-amber-600" />
                              Trader Document Grace Period, Quote Cap &amp; Auto-Restrict
                            </h4>
                            <p className="text-xs text-black mt-1 leading-relaxed">
                              Automatically restrict quoting on non-regulated trader profiles that exceed the provisional quote cap or fail to upload Photo ID / Public Liability Insurance within the grace window. Regulated trades and re-registered phone numbers always require Admin approval first.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setTempConfig({
                                ...tempConfig,
                                enforceDocumentGracePeriod: !activeEnforceGrace,
                              });
                              setHasUnsavedChanges(true);
                            }}
                            aria-label="Toggle automatic restriction after document grace period"
                            className={cn(
                              "w-12 h-6 rounded-full relative transition-all shrink-0 cursor-pointer border border-black",
                              activeEnforceGrace ? "bg-emerald-600" : "bg-slate-200"
                            )}
                          >
                            <div
                              className={cn(
                                "absolute top-0.5 w-4 h-4 bg-white rounded-full transition-all border border-black/20",
                                activeEnforceGrace ? "right-1" : "left-1"
                              )}
                            />
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                          <div className="space-y-1.5">
                            <label className="text-[10px] font-black text-black uppercase tracking-wider">
                              Grace Period (Days)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={365}
                              value={Number.isFinite(activeGraceDays) ? activeGraceDays : DEFAULT_DOCUMENT_GRACE_PERIOD_DAYS}
                              onChange={(e) => {
                                const parsed = Math.max(0, Math.min(365, parseInt(e.target.value || "0", 10) || 0));
                                setTempConfig({
                                  ...tempConfig,
                                  documentGracePeriodDays: parsed,
                                });
                                setHasUnsavedChanges(true);
                              }}
                              className="w-full px-3.5 py-2.5 rounded-xl border border-black bg-slate-50 focus:bg-white text-sm font-black text-black"
                            />
                            <p className="text-[10px] text-slate-600 font-medium">
                              Default: {DEFAULT_DOCUMENT_GRACE_PERIOD_DAYS} days.
                            </p>
                          </div>

                          <div className="space-y-1.5">
                            <label className="text-[10px] font-black text-black uppercase tracking-wider">
                              Provisional Quote Cap (0 Docs)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={
                                Number.isFinite(activeProvisionalMaxQuotes)
                                  ? activeProvisionalMaxQuotes
                                  : DEFAULT_PROVISIONAL_MAX_QUOTES
                              }
                              onChange={(e) => {
                                const parsed = Math.max(0, Math.min(100, parseInt(e.target.value || "0", 10) || 0));
                                setTempConfig({
                                  ...tempConfig,
                                  provisionalMaxQuotes: parsed,
                                });
                                setHasUnsavedChanges(true);
                              }}
                              className="w-full px-3.5 py-2.5 rounded-xl border border-black bg-slate-50 focus:bg-white text-sm font-black text-black"
                            />
                            <p className="text-[10px] text-slate-600 font-medium">
                              Default: {DEFAULT_PROVISIONAL_MAX_QUOTES} quotes (0 = unlimited).
                            </p>
                          </div>

                          <div className="flex sm:justify-end">
                            <button
                              type="button"
                              onClick={() => handleTabChange("verifications")}
                              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white border border-black text-xs font-black cursor-pointer"
                            >
                              <ShieldCheck className="w-4 h-4 text-amber-400" />
                              <span>Open KYC Queue</span>
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2.5 pt-2 border-t border-slate-200">
                          <div className="p-3 rounded-2xl border border-black bg-blue-50">
                            <p className="text-xl font-black text-black">{provisionalNoDocsCount}</p>
                            <p className="text-[10px] font-bold text-black uppercase tracking-wider mt-0.5">
                              In Grace (0 Docs)
                            </p>
                          </div>
                          <div className="p-3 rounded-2xl border border-black bg-red-50">
                            <p className="text-xl font-black text-black">{restrictedPastGraceCount}</p>
                            <p className="text-[10px] font-bold text-black uppercase tracking-wider mt-0.5">
                              Auto-Restricted
                            </p>
                          </div>
                          <div className="p-3 rounded-2xl border border-black bg-amber-50">
                            <p className="text-xl font-black text-black">{regulatedPendingCount}</p>
                            <p className="text-[10px] font-bold text-black uppercase tracking-wider mt-0.5">
                              Admin Check Req.
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* FlexiPay Repair Financing Launch Control (Off / Coming Soon / Live) */}
                  {(() => {
                    const activeFlexiPayMode: "off" | "coming_soon" | "live" =
                      tempConfig.flexiPayMode === "off" || tempConfig.flexiPayMode === "live" || tempConfig.flexiPayMode === "coming_soon"
                        ? tempConfig.flexiPayMode
                        : "coming_soon";
                    return (
                      <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-5">
                        <div className="flex items-start justify-between gap-4 pb-3 border-b border-slate-100">
                          <div>
                            <h4 className="text-sm font-black text-black uppercase tracking-wider flex items-center gap-2">
                              <CreditCard className="w-4 h-4 text-indigo-600" />
                              FlexiPay Repair Financing Controls
                            </h4>
                            <p className="text-xs text-black mt-0.5 leading-relaxed">
                              Control how FlexiPay (£1,000+ repair financing) appears across quote comparison, home health, search, and trader growth banners. Save settings to publish live.
                            </p>
                          </div>
                          <span
                            className={cn(
                              "px-3 py-1 rounded-full text-xs font-black uppercase tracking-wide border border-black shrink-0",
                              activeFlexiPayMode === "live"
                                ? "bg-emerald-100 text-black"
                                : activeFlexiPayMode === "off"
                                ? "bg-slate-200 text-black"
                                : "bg-amber-100 text-black"
                            )}
                          >
                            {activeFlexiPayMode === "live"
                              ? "Live"
                              : activeFlexiPayMode === "off"
                              ? "Off (Hidden)"
                              : "Coming Soon"}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              setTempConfig({ ...tempConfig, flexiPayMode: "off" });
                              setHasUnsavedChanges(true);
                            }}
                            className={cn(
                              "p-4 rounded-2xl border text-left transition-all cursor-pointer",
                              activeFlexiPayMode === "off"
                                ? "bg-slate-100 border-black shadow-md ring-2 ring-black/20"
                                : "bg-white border-black/30 hover:border-black"
                            )}
                          >
                            <p className="text-xs font-black text-black uppercase">Off (Hidden)</p>
                            <p className="text-[11px] text-slate-700 font-medium mt-1">
                              Completely hides all FlexiPay tabs, banners, search items, and quote financing CTAs.
                            </p>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setTempConfig({ ...tempConfig, flexiPayMode: "coming_soon" });
                              setHasUnsavedChanges(true);
                            }}
                            className={cn(
                              "p-4 rounded-2xl border text-left transition-all cursor-pointer",
                              activeFlexiPayMode === "coming_soon"
                                ? "bg-amber-50 border-black shadow-md ring-2 ring-amber-400/40"
                                : "bg-white border-black/30 hover:border-black"
                            )}
                          >
                            <p className="text-xs font-black text-black uppercase">Coming Soon (Default)</p>
                            <p className="text-[11px] text-slate-700 font-medium mt-1">
                              Shows a transparent &ldquo;Coming Soon&rdquo; badge &amp; info modal without active credit checks.
                            </p>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setTempConfig({ ...tempConfig, flexiPayMode: "live" });
                              setHasUnsavedChanges(true);
                            }}
                            className={cn(
                              "p-4 rounded-2xl border text-left transition-all cursor-pointer",
                              activeFlexiPayMode === "live"
                                ? "bg-emerald-50 border-black shadow-md ring-2 ring-emerald-400/40"
                                : "bg-white border-black/30 hover:border-black"
                            )}
                          >
                            <p className="text-xs font-black text-black uppercase">Live</p>
                            <p className="text-[11px] text-slate-700 font-medium mt-1">
                              Enables the interactive repair financing payment calculator across homeowner &amp; trader flows.
                            </p>
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Portal & Launch Controls */}
                  <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6">
                    <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                      <div>
                        <h4 className="text-sm font-black text-black uppercase tracking-wider flex items-center gap-2">
                          <Car className="w-4 h-4 text-amber-500" /> "Book Taxi" & AnyRoller Launch Controls
                        </h4>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Control visibility and interaction for the AnyRoller Taxi & Courier transport portal.
                        </p>
                      </div>
                      <span className={cn(
                        "px-3 py-1 rounded-full text-xs font-black uppercase tracking-wide border",
                        (tempConfig.taxiPortalMode === "coming_soon" || tempConfig.taxiComingSoon === true || tempConfig.showBookTaxiButton === "coming_soon")
                          ? "bg-amber-100 border-amber-300 text-amber-900"
                          : tempConfig.showBookTaxiButton === false || tempConfig.taxiPortalMode === "hidden"
                          ? "bg-slate-100 border-slate-300 text-slate-700"
                          : "bg-emerald-100 border-emerald-300 text-emerald-900"
                      )}>
                        {(tempConfig.taxiPortalMode === "coming_soon" || tempConfig.taxiComingSoon === true || tempConfig.showBookTaxiButton === "coming_soon")
                          ? "Coming Soon Mode"
                          : tempConfig.showBookTaxiButton === false || tempConfig.taxiPortalMode === "hidden"
                          ? "Hidden"
                          : "Live & Active"}
                      </span>
                    </div>

                    {/* Mode Selector */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {/* Option 1: Coming Soon (Greyed Out) */}
                      <button
                        type="button"
                        onClick={() => setTempConfig({
                          ...tempConfig,
                          taxiPortalMode: "coming_soon",
                          taxiComingSoon: true,
                          showBookTaxiButton: "coming_soon"
                        })}
                        className={cn(
                          "p-4 rounded-2xl border text-left transition-all relative overflow-hidden flex flex-col justify-between cursor-pointer",
                          (tempConfig.taxiPortalMode === "coming_soon" || tempConfig.taxiComingSoon === true || tempConfig.showBookTaxiButton === "coming_soon")
                            ? "bg-amber-50 border-black shadow-md ring-2 ring-amber-400/40"
                            : "bg-slate-50 border-slate-200 hover:border-black/50"
                        )}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="px-2 py-0.5 bg-amber-500 text-black text-[9px] font-black uppercase rounded-md">
                            Recommended for Launch
                          </span>
                          {(tempConfig.taxiPortalMode === "coming_soon" || tempConfig.taxiComingSoon === true || tempConfig.showBookTaxiButton === "coming_soon") && (
                            <CheckCircle2 className="w-4 h-4 text-amber-700" />
                          )}
                        </div>
                        <p className="text-xs font-black text-black">Coming Soon (Greyed Out)</p>
                        <p className="text-[11px] text-slate-600 mt-1 leading-tight">
                          Button is visible with a "SOON" badge. Clicking opens the Coming Soon overlay to focus on AnyTrader.
                        </p>
                      </button>

                      {/* Option 2: Live & Active */}
                      <button
                        type="button"
                        onClick={() => setTempConfig({
                          ...tempConfig,
                          taxiPortalMode: "active",
                          taxiComingSoon: false,
                          showBookTaxiButton: true
                        })}
                        className={cn(
                          "p-4 rounded-2xl border text-left transition-all relative overflow-hidden flex flex-col justify-between cursor-pointer",
                          tempConfig.taxiPortalMode === "active" || (tempConfig.showBookTaxiButton === true && !tempConfig.taxiComingSoon && tempConfig.taxiPortalMode !== "coming_soon")
                            ? "bg-emerald-50 border-black shadow-md ring-2 ring-emerald-400/40"
                            : "bg-slate-50 border-slate-200 hover:border-black/50"
                        )}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="px-2 py-0.5 bg-emerald-600 text-white text-[9px] font-black uppercase rounded-md">
                            Full Ecosystem
                          </span>
                          {(tempConfig.taxiPortalMode === "active" || (tempConfig.showBookTaxiButton === true && !tempConfig.taxiComingSoon && tempConfig.taxiPortalMode !== "coming_soon")) && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                          )}
                        </div>
                        <p className="text-xs font-black text-black">Live & Active</p>
                        <p className="text-[11px] text-slate-600 mt-1 leading-tight">
                          Full on-demand passenger taxi dispatch and driver navigation terminal are active.
                        </p>
                      </button>

                      {/* Option 3: Completely Hidden */}
                      <button
                        type="button"
                        onClick={() => setTempConfig({
                          ...tempConfig,
                          taxiPortalMode: "hidden",
                          taxiComingSoon: false,
                          showBookTaxiButton: false
                        })}
                        className={cn(
                          "p-4 rounded-2xl border text-left transition-all relative overflow-hidden flex flex-col justify-between cursor-pointer",
                          tempConfig.taxiPortalMode === "hidden" || (tempConfig.showBookTaxiButton === false && tempConfig.taxiPortalMode !== "coming_soon")
                            ? "bg-slate-200 border-black shadow-md ring-2 ring-slate-400/40"
                            : "bg-slate-50 border-slate-200 hover:border-black/50"
                        )}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="px-2 py-0.5 bg-slate-700 text-white text-[9px] font-black uppercase rounded-md">
                            Disabled
                          </span>
                          {(tempConfig.taxiPortalMode === "hidden" || (tempConfig.showBookTaxiButton === false && tempConfig.taxiPortalMode !== "coming_soon")) && (
                            <CheckCircle2 className="w-4 h-4 text-slate-800" />
                          )}
                        </div>
                        <p className="text-xs font-black text-black">Completely Hidden</p>
                        <p className="text-[11px] text-slate-600 mt-1 leading-tight">
                          Removes the button entirely from the header and displays the AnyTrader badge.
                        </p>
                      </button>
                    </div>

                    {/* Custom Coming Soon Text Fields */}
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-3">
                      <p className="text-xs font-bold text-black flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                        Customizable Coming Soon Overlay Message
                      </p>
                      
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-slate-700">Overlay Headline Title</label>
                        <input
                          type="text"
                          value={tempConfig.taxiComingSoonTitle || ""}
                          placeholder="Focusing on AnyTrader at Launch"
                          onChange={(e) => setTempConfig({ ...tempConfig, taxiComingSoonTitle: e.target.value })}
                          className="w-full px-3 py-2 bg-white border border-black/30 rounded-xl text-xs font-bold text-black focus:outline-none focus:ring-2 focus:ring-black"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-slate-700">Overlay Description</label>
                        <textarea
                          rows={2}
                          value={tempConfig.taxiComingSoonMessage || ""}
                          placeholder="We are currently dedicating 100% of our capacity to onboarding top verified UK tradespeople, homeowners, and landlords on AnyTrader. AnyRoller passenger rides and bulky appliance courier dispatch will unlock in our upcoming phase!"
                          onChange={(e) => setTempConfig({ ...tempConfig, taxiComingSoonMessage: e.target.value })}
                          className="w-full px-3 py-2 bg-white border border-black/30 rounded-xl text-xs font-medium text-black focus:outline-none focus:ring-2 focus:ring-black resize-none"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Advertising Configuration */}
                  <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                        <Zap className="w-4 h-4" /> Premium User Features
                      </h4>
                      <button 
                        onClick={() => setTempConfig({ ...tempConfig, premiumJobUpgradesEnabled: !tempConfig.premiumJobUpgradesEnabled })}
                        className={cn(
                          "w-12 h-6 rounded-full relative transition-all",
                          tempConfig.premiumJobUpgradesEnabled ? "bg-blue-600" : "bg-slate-200"
                        )}
                      >
                        <div className={cn(
                          "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                          tempConfig.premiumJobUpgradesEnabled ? "right-1" : "left-1"
                        )} />
                      </button>
                    </div>
                    <p className="text-[10px] text-slate-500">
                      Enable premium paid job upgrades (Emergency Boost & Instant Match) for regular users during job posting.
                    </p>
                  </div>

                  {/* Instant Match Engine Configuration */}
                  <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                        <Zap className="w-4 h-4" /> Instant Match Engine configuration
                      </h4>
                    </div>
                    <div className="space-y-4">
                      <div className="space-y-2">
                        <label className="text-[10px] font-bold text-slate-400 uppercase">Max Attempts Per Job</label>
                        <input
                          type="number"
                          value={tempConfig.imMaxAttempts || 10}
                          onChange={(e) => setTempConfig({ ...tempConfig, imMaxAttempts: parseInt(e.target.value) })}
                          className="w-full px-4 py-3 rounded-xl border border-black bg-slate-50 focus:bg-white transition-all font-bold text-slate-900 outline-none"
                        />
                        <p className="text-[10px] text-slate-500">Maximum number of tradespeople to contact before giving up.</p>
                      </div>

                      <div className="space-y-2">
                        <label className="text-[10px] font-bold text-slate-400 uppercase">Attempt Interval (Seconds)</label>
                        <input
                          type="number"
                          value={tempConfig.imAttemptIntervalSeconds || 60}
                          onChange={(e) => setTempConfig({ ...tempConfig, imAttemptIntervalSeconds: parseInt(e.target.value) })}
                          className="w-full px-4 py-3 rounded-xl border border-black bg-slate-50 focus:bg-white transition-all font-bold text-slate-900 outline-none"
                        />
                        <p className="text-[10px] text-slate-500">Time given for each contacted tradesperson to respond.</p>
                      </div>

                      <div className="space-y-2">
                         <div className="flex items-center justify-between mt-4">
                           <label className="text-[10px] font-bold text-slate-400 uppercase">Require Emergency Toggle</label>
                           <button 
                              onClick={() => setTempConfig({ ...tempConfig, imRequireEmergencyToggle: !tempConfig.imRequireEmergencyToggle })}
                              className={cn(
                                "w-12 h-6 rounded-full relative transition-all",
                                tempConfig.imRequireEmergencyToggle ? "bg-blue-600" : "bg-slate-200"
                              )}
                            >
                              <div className={cn(
                                "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                                tempConfig.imRequireEmergencyToggle ? "right-1" : "left-1"
                              )} />
                            </button>
                         </div>
                         <p className="text-[10px] text-slate-500 mt-1">If enabled, only tradespeople currently marked 'Available for Emergency' will be pinged.</p>
                      </div>
                      <div className="space-y-2">
                         <div className="flex items-center justify-between mt-4">
                           <label className="text-[10px] font-bold text-slate-400 uppercase">Require Verified Profile</label>
                           <button 
                              onClick={() => setTempConfig({ ...tempConfig, imRequireVerified: !tempConfig.imRequireVerified })}
                              className={cn(
                                "w-12 h-6 rounded-full relative transition-all",
                                tempConfig.imRequireVerified ? "bg-blue-600" : "bg-slate-200"
                              )}
                            >
                              <div className={cn(
                                "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                                tempConfig.imRequireVerified ? "right-1" : "left-1"
                              )} />
                            </button>
                         </div>
                         <p className="text-[10px] text-slate-500 mt-1">If enabled, only fully vetted professionals will be considered.</p>
                      </div>
                      <div className="space-y-2">
                         <div className="flex items-center justify-between mt-4">
                           <label className="text-[10px] font-bold text-slate-400 uppercase">Require Category Match</label>
                           <button 
                              onClick={() => setTempConfig({ ...tempConfig, imRequireCategoryMatch: !tempConfig.imRequireCategoryMatch })}
                              className={cn(
                                "w-12 h-6 rounded-full relative transition-all",
                                tempConfig.imRequireCategoryMatch ? "bg-blue-600" : "bg-slate-200"
                              )}
                            >
                              <div className={cn(
                                "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                                tempConfig.imRequireCategoryMatch ? "right-1" : "left-1"
                              )} />
                            </button>
                         </div>
                         <p className="text-[10px] text-slate-500 mt-1">If enabled, tradesperson must be explicitly registered under the job's category.</p>
                      </div>
                      <div className="space-y-2">
                         <div className="flex items-center justify-between mt-4">
                           <label className="text-[10px] font-bold text-slate-400 uppercase">Require Tag/Skill Match</label>
                           <button 
                              onClick={() => setTempConfig({ ...tempConfig, imRequireTagMatch: !tempConfig.imRequireTagMatch })}
                              className={cn(
                                "w-12 h-6 rounded-full relative transition-all",
                                tempConfig.imRequireTagMatch ? "bg-blue-600" : "bg-slate-200"
                              )}
                            >
                              <div className={cn(
                                "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                                tempConfig.imRequireTagMatch ? "right-1" : "left-1"
                              )} />
                            </button>
                         </div>
                         <p className="text-[10px] text-slate-500 mt-1">If enabled, the tradesperson's profile tags/skills must appear in the job description or title.</p>
                      </div>
                    </div>
                  </div>

                  <div className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6">
                    <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                      <Tag className="w-4 h-4" /> Advertising Settings
                    </h4>
                    <div className="space-y-4">
                      <div className="space-y-2">
                        <label className="text-[10px] font-bold text-slate-400 uppercase">Banner Rotation Speed</label>
                        <select 
                          value={tempConfig.adRotationSpeedSeconds || 5}
                          onChange={(e) => setTempConfig({ ...tempConfig, adRotationSpeedSeconds: parseInt(e.target.value) })}
                          className="w-full px-4 py-3 rounded-xl border border-black bg-slate-50 focus:bg-white transition-all font-bold text-slate-900 outline-none"
                        >
                          <option value={3}>Every 3 seconds (Fast)</option>
                          <option value={5}>Every 5 seconds (Standard)</option>
                          <option value={10}>Every 10 seconds (Slow)</option>
                          <option value={15}>Every 15 seconds (Very Slow)</option>
                        </select>
                        <p className="text-[10px] text-slate-500">How frequently the partner banners change on user dashboards.</p>
                      </div>
                    </div>
                  </div>

                  {/* Trust & Fairness Engine */}
                  <div id="fairness-engine" className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6 scroll-mt-20">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-5 h-5 text-emerald-500" />
                      <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Trust & Fairness Engine</h4>
                    </div>

                    <div className="space-y-6">
                      {/* Serial Complainer Protection */}
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="text-sm font-bold text-slate-900">Serial Complainer Protection</p>
                            <p className="text-[10px] text-slate-500">Reduce the weight of reviews from users who consistently leave low ratings.</p>
                          </div>
                          <button 
                            onClick={() => setTempConfig({ ...tempConfig, fairness_serialComplainerProtection: tempConfig.fairness_serialComplainerProtection === false ? true : false })}
                            className={cn(
                              "w-12 h-6 rounded-full relative transition-all shrink-0",
                              tempConfig.fairness_serialComplainerProtection !== false ? "bg-emerald-500" : "bg-slate-200"
                            )}
                          >
                            <div className={cn(
                              "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                              tempConfig.fairness_serialComplainerProtection !== false ? "right-1" : "left-1"
                            )} />
                          </button>
                        </div>
                        {tempConfig.fairness_serialComplainerProtection !== false && (
                          <div className="bg-slate-50 p-4 rounded-xl space-y-2">
                            <label className="text-[10px] font-bold text-slate-400 uppercase">Average Rating Threshold</label>
                            <div className="flex items-center gap-3">
                              <input 
                                type="number"
                                step="0.1"
                                min="1"
                                max="5"
                                value={tempConfig.fairness_complainerThreshold || 2.5}
                                onChange={(e) => setTempConfig({ ...tempConfig, fairness_complainerThreshold: parseFloat(e.target.value) })}
                                className="w-24 px-4 py-2 rounded-lg border border-black bg-white focus:outline-none focus:border-emerald-500 text-sm font-bold text-slate-900"
                              />
                              <span className="text-xs text-slate-500">stars or lower</span>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Newcomer Boost */}
                      <div className="space-y-3 pt-4 border-t border-black">
                        <div>
                          <p className="text-sm font-bold text-slate-900">Newcomer Boost</p>
                          <p className="text-[10px] text-slate-500">Give new tradespeople a temporary visibility boost to help them win their first jobs.</p>
                        </div>
                        <div className="bg-slate-50 p-4 rounded-xl space-y-2">
                          <label className="text-[10px] font-bold text-slate-400 uppercase">Boost Duration (Days)</label>
                          <input 
                            type="number"
                            min="0"
                            value={tempConfig.fairness_newcomerBoostDays || 30}
                            onChange={(e) => setTempConfig({ ...tempConfig, fairness_newcomerBoostDays: parseInt(e.target.value) })}
                            className="w-full px-4 py-2 rounded-lg border border-black bg-white focus:outline-none focus:border-emerald-500 text-sm font-bold text-slate-900"
                          />
                        </div>
                      </div>

                      {/* Fair Job Distribution */}
                      <div className="space-y-3 pt-4 border-t border-black">
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="text-sm font-bold text-slate-900">Fair Job Distribution</p>
                            <p className="text-[10px] text-slate-500">Prioritize tradespeople in AI recommendations who haven't won a job recently.</p>
                          </div>
                          <button 
                            onClick={() => setTempConfig({ ...tempConfig, fairness_jobDistribution: tempConfig.fairness_jobDistribution === false ? true : false })}
                            className={cn(
                              "w-12 h-6 rounded-full relative transition-all shrink-0",
                              tempConfig.fairness_jobDistribution !== false ? "bg-emerald-500" : "bg-slate-200"
                            )}
                          >
                            <div className={cn(
                              "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                              tempConfig.fairness_jobDistribution !== false ? "right-1" : "left-1"
                            )} />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* System Status & Maintenance */}
                  <div id="maintenance-control" className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6 scroll-mt-20">
                    <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">System Status & Maintenance</h4>
                    
                    <div className="space-y-4">
                      {/* Maintenance Mode */}
                      <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-black/50">
                        <div className="flex items-center gap-3">
                          <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center", tempConfig.maintenanceMode ? "bg-red-50 text-red-600" : "bg-green-50 text-green-600")}>
                            <Lock className="w-5 h-5" />
                          </div>
                          <div>
                            <p className="text-sm font-bold text-slate-900">Maintenance Mode</p>
                            <p className="text-[10px] text-slate-500">{tempConfig.maintenanceMode ? "Platform is offline" : "Platform is live"}</p>
                          </div>
                        </div>
                        <button 
                          onClick={handleToggleMaintenance}
                          className={cn(
                            "w-12 h-6 rounded-full relative transition-all",
                            tempConfig.maintenanceMode ? "bg-red-600" : "bg-slate-200"
                          )}
                        >
                          <div className={cn(
                            "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                            tempConfig.maintenanceMode ? "right-1" : "left-1"
                          )} />
                        </button>
                      </div>

                      {/* Scheduled Maintenance Toggle */}
                      <div id="scheduled-maintenance" className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-black/50 scroll-mt-20">
                        <div className="flex items-center gap-3">
                          <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center", tempConfig.scheduledMaintenance?.enabled ? "bg-amber-50 text-amber-600" : "bg-slate-100 text-slate-400")}>
                            <Calendar className="w-5 h-5" />
                          </div>
                          <div>
                            <p className="text-sm font-bold text-slate-900">Scheduled Maintenance</p>
                            <p className="text-[10px] text-slate-500">{tempConfig.scheduledMaintenance?.enabled ? "Scheduled ahead" : "Not scheduled"}</p>
                          </div>
                        </div>
                        <button 
                          onClick={() => setTempConfig({ 
                            ...tempConfig, 
                            scheduledMaintenance: { 
                              ...tempConfig.scheduledMaintenance, 
                              enabled: !tempConfig.scheduledMaintenance?.enabled 
                            } 
                          })}
                          className={cn(
                            "w-12 h-6 rounded-full relative transition-all",
                            tempConfig.scheduledMaintenance?.enabled ? "bg-amber-500" : "bg-slate-200"
                          )}
                        >
                          <div className={cn(
                            "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                            tempConfig.scheduledMaintenance?.enabled ? "right-1" : "left-1"
                          )} />
                        </button>
                      </div>

                      {tempConfig.scheduledMaintenance?.enabled && (
                        <div className="pt-4 space-y-4 border-t border-black">
                          <div className="space-y-2">
                            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Maintenance Time</label>
                            <div className="relative">
                              <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                              <input 
                                type="text"
                                value={tempConfig.scheduledMaintenance?.time || ""}
                                onChange={(e) => setTempConfig({
                                  ...tempConfig,
                                  scheduledMaintenance: { ...tempConfig.scheduledMaintenance, time: e.target.value }
                                })}
                                placeholder="e.g. Monday 14th April, 2:00 PM"
                                className="w-full pl-10 pr-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-amber-600/10 focus:border-amber-600 transition-all text-sm font-medium bg-slate-50 focus:bg-white"
                              />
                            </div>
                          </div>

                          <div className="space-y-2">
                            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Announcement Message</label>
                            <textarea 
                              value={tempConfig.scheduledMaintenance?.message || ""}
                              onChange={(e) => setTempConfig({
                                ...tempConfig,
                                scheduledMaintenance: { ...tempConfig.scheduledMaintenance, message: e.target.value }
                              })}
                              rows={3}
                              placeholder="Message to show to users..."
                              className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-amber-600/10 focus:border-amber-600 transition-all text-sm font-medium bg-slate-50 focus:bg-white resize-none"
                            />
                            <p className="text-[10px] text-slate-500 italic mt-1">
                              This will show a dismissible banner to all users on their dashboard.
                            </p>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="space-y-3 pt-4 border-t border-black">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500">Last Updated</span>
                        <span className="font-bold text-slate-900">
                          {platformConfig?.updatedAt ? new Date(platformConfig.updatedAt.seconds * 1000).toLocaleString() : "Never"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500">Updated By</span>
                        <span className="font-bold text-slate-900">
                          {platformConfig?.maintenanceModeUpdatedBy || "System"}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* App Version & OTA Update Control */}
                  <div id="app-update-control" className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6 scroll-mt-20">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2 px-1">
                        <Sparkles className="w-4 h-4 text-blue-600" /> App Version Control & Update Prompt Broadcast
                      </h4>
                      <span className="px-3 py-1 bg-blue-50 text-blue-700 font-mono text-xs font-bold rounded-full border border-blue-200">
                        Current Installed: v{CURRENT_APP_VERSION}
                      </span>
                    </div>

                    <p className="text-xs text-slate-500 font-medium leading-relaxed">
                      Configure platform update alerts for iOS, Android, and Web users. When you bump the target version, all connected clients will instantly receive an in-app update prompt with release notes and store links.
                    </p>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* Target Latest Version */}
                      <div className="p-4 bg-slate-50 rounded-2xl border border-black/50 space-y-2">
                        <label className="text-xs font-bold text-slate-900 block">Target Latest Version</label>
                        <input
                          type="text"
                          placeholder="e.g. 1.1.0"
                          value={tempConfig?.latestVersion || CURRENT_APP_VERSION}
                          onChange={(e) => setTempConfig({ ...tempConfig, latestVersion: e.target.value })}
                          className="w-full px-4 py-2.5 bg-white border border-black rounded-xl text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <p className="text-[10px] text-slate-500">Users on versions lower than this will see an update recommendation.</p>
                      </div>

                      {/* Minimum Required Version */}
                      <div className="p-4 bg-slate-50 rounded-2xl border border-black/50 space-y-2">
                        <label className="text-xs font-bold text-slate-900 block">Minimum Required Version</label>
                        <input
                          type="text"
                          placeholder="e.g. 1.0.0"
                          value={tempConfig?.minRequiredVersion || CURRENT_APP_VERSION}
                          onChange={(e) => setTempConfig({ ...tempConfig, minRequiredVersion: e.target.value })}
                          className="w-full px-4 py-2.5 bg-white border border-black rounded-xl text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <p className="text-[10px] text-slate-500">Users on versions below this will be forced to update to proceed.</p>
                      </div>
                    </div>

                    {/* Force Update Toggle */}
                    <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-black/50">
                      <div className="flex items-center gap-3">
                        <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center", tempConfig?.forceUpdate ? "bg-red-50 text-red-600" : "bg-blue-50 text-blue-600")}>
                          <ShieldAlert className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-slate-900">Force Update Mode (Mandatory)</p>
                          <p className="text-[10px] text-slate-500">{tempConfig?.forceUpdate ? "All users must update immediately" : "Optional update prompt (users can dismiss)"}</p>
                        </div>
                      </div>
                      <button
                        onClick={() => setTempConfig({ ...tempConfig, forceUpdate: !tempConfig?.forceUpdate })}
                        className={cn(
                          "w-12 h-6 rounded-full relative transition-all",
                          tempConfig?.forceUpdate ? "bg-red-600" : "bg-slate-200"
                        )}
                      >
                        <div className={cn(
                          "absolute top-1 w-4 h-4 bg-white rounded-full transition-all",
                          tempConfig?.forceUpdate ? "right-1" : "left-1"
                        )} />
                      </button>
                    </div>

                    {/* Title & Description */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-900 block">Update Headline</label>
                        <input
                          type="text"
                          placeholder="e.g. AnyTrader 1.1.0 Released!"
                          value={tempConfig?.updateTitle || "New Version Available!"}
                          onChange={(e) => setTempConfig({ ...tempConfig, updateTitle: e.target.value })}
                          className="w-full px-4 py-2.5 bg-slate-50 border border-black rounded-xl text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-900 block">Short Description</label>
                        <input
                          type="text"
                          placeholder="e.g. Performance upgrades, new messaging tools, and instant biometrics."
                          value={tempConfig?.updateDescription || "A new update for AnyTrader is ready. Update now to get the latest features and fixes."}
                          onChange={(e) => setTempConfig({ ...tempConfig, updateDescription: e.target.value })}
                          className="w-full px-4 py-2.5 bg-slate-50 border border-black rounded-xl text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                    </div>

                    {/* Release Notes */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-900 block">Release Notes (One feature per line)</label>
                      <textarea
                        rows={3}
                        placeholder="⚡ Faster GPS live tracking&#10;🔒 Face ID & Touch ID login&#10;📲 Deep link navigation"
                        value={Array.isArray(tempConfig?.releaseNotes) ? tempConfig.releaseNotes.join("\n") : (tempConfig?.releaseNotes || "")}
                        onChange={(e) => setTempConfig({ ...tempConfig, releaseNotes: e.target.value.split("\n").filter(Boolean) })}
                        className="w-full px-4 py-2.5 bg-slate-50 border border-black rounded-xl text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>

                    {/* Store URLs */}
                    <div className="p-4 bg-slate-50 rounded-2xl border border-black/50 space-y-3">
                      <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Download & Store URLs</p>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                        <div>
                          <label className="text-[10px] font-bold text-slate-600 block mb-1">iOS App Store URL</label>
                          <input
                            type="text"
                            placeholder="https://apps.apple.com/app/id647000000"
                            value={tempConfig?.iosAppUrl || ""}
                            onChange={(e) => setTempConfig({ ...tempConfig, iosAppUrl: e.target.value })}
                            className="w-full px-3 py-2 bg-white border border-black rounded-lg text-xs"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] font-bold text-slate-600 block mb-1">Android Play Store URL</label>
                          <input
                            type="text"
                            placeholder="https://play.google.com/store/apps/details?id=com.anytrader.app"
                            value={tempConfig?.androidAppUrl || ""}
                            onChange={(e) => setTempConfig({ ...tempConfig, androidAppUrl: e.target.value })}
                            className="w-full px-3 py-2 bg-white border border-black rounded-lg text-xs"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] font-bold text-slate-600 block mb-1">Web Refresh URL</label>
                          <input
                            type="text"
                            placeholder="https://anytrader.app"
                            value={tempConfig?.webAppUrl || ""}
                            onChange={(e) => setTempConfig({ ...tempConfig, webAppUrl: e.target.value })}
                            className="w-full px-3 py-2 bg-white border border-black rounded-lg text-xs"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Admin Action Buttons */}
                    <div className="flex flex-wrap gap-3 pt-2">
                      <button
                        onClick={() => setShowAdminUpdatePreviewModal(true)}
                        className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-xl transition-all flex items-center gap-2 min-h-[44px]"
                      >
                        <Eye className="w-4 h-4 text-slate-600" />
                        Preview Update Prompt Live
                      </button>

                      <button
                        onClick={handleSaveSettings}
                        disabled={isSavingSettings || !canSuperAdmin}
                        title={!canSuperAdmin ? "Super Admin permissions required" : undefined}
                        className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl shadow-md transition-all flex items-center gap-2 active:scale-95 disabled:opacity-50 ml-auto min-h-[44px]"
                      >
                        {isSavingSettings ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                        Broadcast App Update Prompt
                      </button>
                    </div>

                    <AppUpdateModal
                      platformConfig={tempConfig}
                      isOpenOverride={showAdminUpdatePreviewModal}
                      onCloseOverride={() => setShowAdminUpdatePreviewModal(false)}
                      isManualCheck={true}
                    />
                  </div>

                  {/* AI Global Settings */}
                  <div id="ai-model-control" className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-6 scroll-mt-20">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2 px-1">
                        <Cpu className="w-4 h-4" /> AI Platform Configuration
                      </h4>
                      <button
                        onClick={handleGenerateAiRecommendations}
                        disabled={isGeneratingAiRecs}
                        className="flex items-center gap-2 bg-gradient-to-r from-blue-500 to-indigo-600 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-md hover:shadow-lg transition-all active:scale-95 disabled:opacity-50"
                      >
                        {isGeneratingAiRecs ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                        Ask AI for Model Suggestions
                      </button>
                    </div>
                    
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="p-4 bg-slate-50 rounded-2xl border border-black/50 space-y-4">
                        <div>
                          <label className="text-sm font-bold text-slate-900 block mb-2">Default Gemini Model</label>
                          <select 
                            value={tempConfig.aiModel || "gemini-2.5-flash"}
                            onChange={(e) => setTempConfig({...tempConfig, aiModel: e.target.value})}
                            className="w-full bg-white border-2 border-black rounded-xl px-4 py-3 text-sm focus:border-blue-500 outline-none transition-colors"
                          >
                            <option value="gemini-2.5-flash">Gemini 2.5 Flash (Fast & Reliable - Default)</option>
                            <option value="gemini-2.5-pro">Gemini 2.5 Pro (Complex Reasoning & Planning)</option>
                            <option value="gemini-2.5-flash-lite">Gemini 2.5 Flash Lite (Ultra Fast Response)</option>
                          </select>
                          <p className="text-[10px] text-slate-500 mt-2">
                            Controls the master language model for quoting, parsing, and moderation.
                          </p>
                        </div>
                      </div>

                      <div className="p-4 bg-slate-50 rounded-2xl border border-black/50 space-y-4">
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="text-sm font-bold text-slate-900">AI Budget Tracker</p>
                            <p className="text-[10px] text-slate-500">Alert admins when approaching cost limits</p>
                          </div>
                          <button 
                            onClick={() => setTempConfig({...tempConfig, aiBudgetEnabled: !tempConfig.aiBudgetEnabled})}
                            className={cn(
                              "w-10 h-5 rounded-full relative transition-all",
                              tempConfig.aiBudgetEnabled ? "bg-blue-600" : "bg-slate-200"
                            )}
                          >
                            <div className={cn(
                              "absolute top-0.5 w-4 h-4 bg-white rounded-full transition-all",
                              tempConfig.aiBudgetEnabled ? "right-0.5" : "left-0.5"
                            )} />
                          </button>
                        </div>

                        {tempConfig.aiBudgetEnabled && (
                          <div id="ai-budget-control" className="space-y-3 pt-2 border-t border-black/50 scroll-mt-20">
                            <div className="grid grid-cols-2 gap-3">
                              <div>
                                <label className="text-xs font-bold text-black block mb-1">Monthly Limit (£)</label>
                                <div className="relative">
                                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-black/60">£</span>
                                  <input 
                                    type="number"
                                    placeholder="200"
                                    value={tempConfig.aiBudgetLimit || ""}
                                    onChange={(e) => setTempConfig({...tempConfig, aiBudgetLimit: Number(e.target.value)})}
                                    className="w-full bg-white border-2 border-black rounded-xl py-2 pl-7 pr-3 text-sm text-black focus:border-blue-500 outline-none transition-colors tabular-nums"
                                  />
                                </div>
                              </div>
                              <div>
                                <label className="text-xs font-bold text-black block mb-1">
                                  Current Spend (£){tempConfig.aiSpendMonthKey ? ` · ${tempConfig.aiSpendMonthKey}` : ""}
                                </label>
                                <div className="relative">
                                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-black/60">£</span>
                                  <input 
                                    type="number"
                                    step="0.01"
                                    placeholder="0"
                                    value={tempConfig.aiCurrentSpend ?? 0}
                                    onChange={(e) => setTempConfig({...tempConfig, aiCurrentSpend: Number(e.target.value)})}
                                    className="w-full bg-white border-2 border-black rounded-xl py-2 pl-7 pr-3 text-sm text-black focus:border-blue-500 outline-none transition-colors tabular-nums"
                                  />
                                </div>
                                <p className="text-[10px] text-black/70 mt-1 pl-1">
                                  Auto-rolls over to £0.00 on the 1st of each UTC month.
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                              <span className="text-[11px] font-bold text-black/75">
                                Super-Admin manual billing cycle reset (audited):
                              </span>
                              <button
                                type="button"
                                disabled={!canSuperAdmin || isResettingAiSpend}
                                onClick={() => void handleResetMonthlyAiSpend()}
                                className="px-3 py-1.5 rounded-lg border border-black bg-white hover:bg-slate-100 text-black text-xs font-black inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 min-h-0"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${isResettingAiSpend ? "animate-spin" : ""}`} />
                                {isResettingAiSpend ? "Resetting..." : "Reset Monthly Spend (£0)"}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

              </div>
              
              {/* Global Master Command Center */}
                  <div id="quick-actions" className="bg-white/95 backdrop-blur-2xl p-8 sm:p-10 rounded-[48px] shadow-[0_32px_128px_-16px_rgba(0,0,0,0.1)] space-y-10 scroll-mt-20 border border-black/60 overflow-hidden relative group">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 relative z-10">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 rounded-full bg-blue-600 animate-pulse" />
                          <h4 className="text-sm font-black text-slate-900 uppercase tracking-[0.2em]">Master Command Center</h4>
                        </div>
                        <p className="text-[11px] text-slate-500 font-bold uppercase tracking-widest">Administrative Data oversight & specialized global exports</p>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="px-4 py-2 bg-slate-100 rounded-2xl border border-black/50 flex items-center gap-2">
                          <ShieldCheck className="w-4 h-4 text-emerald-600" />
                          <span className="text-[10px] font-black text-slate-600 uppercase">Superuser Mode</span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-10 relative z-10">
                      {/* Left Column: System & Compliance */}
                      <div className="space-y-8">
                        <div className="space-y-5">
                          <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.25em] flex items-center gap-2">
                            <Settings2 className="w-3 h-3" /> System Health
                          </p>
                          <div className="grid grid-cols-2 gap-4">
                            <button 
                              onClick={() => {
                                showToast("Cache Cleared", "Platform data has been force-refreshed.", "success");
                                setTimeout(() => window.location.reload(), 1500);
                              }}
                              className="flex flex-col items-center gap-3 p-6 bg-slate-50 hover:bg-white hover:shadow-xl hover:shadow-blue-500/10 rounded-3xl transition-all group border border-black"
                            >
                              <div className="w-12 h-12 rounded-[20px] bg-blue-50 flex items-center justify-center text-blue-600 group-hover:scale-110 transition-transform">
                                <RefreshCw className="w-6 h-6" />
                              </div>
                              <span className="text-xs font-black text-slate-700">Purge Cache</span>
                            </button>

                            <button 
                              onClick={() => setShowFlushLogsModal(true)}
                              className="flex flex-col items-center gap-3 p-6 bg-slate-50 hover:bg-white hover:shadow-xl hover:shadow-red-500/10 rounded-3xl transition-all group border border-black"
                            >
                              <div className="w-12 h-12 rounded-[20px] bg-red-50 flex items-center justify-center text-red-600 group-hover:scale-110 transition-transform">
                                <Trash2 className="w-6 h-6" />
                              </div>
                              <span className="text-xs font-black text-slate-700">Flush Logs</span>
                            </button>
                          </div>
                        </div>

                        <div className="space-y-5">
                          <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.25em] flex items-center gap-2">
                            <BarChart3 className="w-3 h-3" /> Specialized Reporting
                          </p>
                          <div className="space-y-3">
                            <button 
                              onClick={() => exportDisputesCSV()}
                              className="w-full flex items-center justify-between p-5 bg-indigo-50 hover:bg-white hover:shadow-xl hover:shadow-indigo-500/10 rounded-3xl transition-all group border border-indigo-100/50"
                            >
                              <div className="flex items-center gap-4">
                                <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center text-indigo-600 shadow-sm border border-indigo-50">
                                  <AlertTriangle className="w-5 h-5" />
                                </div>
                                <div className="text-left">
                                  <p className="text-sm font-black text-indigo-900">Legal & Disputes</p>
                                  <p className="text-[9px] text-indigo-500 font-bold uppercase">Mediation outcomes & case history</p>
                                </div>
                              </div>
                              <div className="w-8 h-8 rounded-full bg-indigo-600 flex items-center justify-center text-white scale-0 group-hover:scale-100 transition-all shadow-lg shadow-indigo-200">
                                <Download className="w-4 h-4" />
                              </div>
                            </button>

                            <button 
                              onClick={() => exportEcosystemCSV()}
                              className="w-full flex items-center justify-between p-5 bg-emerald-50 hover:bg-white hover:shadow-xl hover:shadow-emerald-500/10 rounded-3xl transition-all group border border-emerald-100/50"
                            >
                              <div className="flex items-center gap-4">
                                <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center text-emerald-600 shadow-sm border border-emerald-50">
                                  <Globe className="w-5 h-5" />
                                </div>
                                <div className="text-left">
                                  <p className="text-sm font-black text-emerald-900">Ecosystem Growth</p>
                                  <p className="text-[9px] text-emerald-500 font-bold uppercase">Referral metrics & verified users</p>
                                </div>
                              </div>
                              <div className="w-8 h-8 rounded-full bg-emerald-600 flex items-center justify-center text-white scale-0 group-hover:scale-100 transition-all shadow-lg shadow-emerald-200">
                                <Download className="w-4 h-4" />
                              </div>
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Right Column: Dynamic Data Hub */}
                      <div className="space-y-8">
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.25em] flex items-center gap-2">
                          <Database className="w-3 h-3" /> Database Extraction (CSV)
                        </p>
                        
                        <div className="space-y-6">
                          {/* Export Users Segment */}
                          <div className="bg-slate-50 p-6 rounded-[32px] border border-black space-y-5">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-black text-slate-900 uppercase tracking-widest">User Database</span>
                              <button 
                                onClick={() => exportUsersCSV()}
                                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-black rounded-xl transition-all shadow-lg shadow-blue-200 active:scale-95"
                              >
                                Export Full DB
                              </button>
                            </div>
                            <div className="flex gap-2">
                              <select 
                                value={exportRole}
                                onChange={(e) => setExportRole(e.target.value)}
                                className="flex-1 bg-white border border-black text-slate-900 text-xs font-bold rounded-2xl px-5 py-3 focus:ring-4 focus:ring-blue-500/5 focus:border-blue-600 outline-none appearance-none cursor-pointer shadow-sm"
                              >
                                <option value="homeowner">🏡 Homeowners</option>
                                <option value="tradesperson">🛠️ Tradespeople</option>
                                <option value="business">🏢 Business Partners</option>
                                <option value="admin">👮 Staff Members</option>
                              </select>
                              <button 
                                onClick={() => exportUsersCSV(exportRole)}
                                className="w-12 h-12 flex items-center justify-center bg-blue-50 hover:bg-blue-600 text-blue-600 hover:text-white rounded-2xl transition-all border border-blue-100 active:scale-90"
                              >
                                <Download className="w-5 h-5" />
                              </button>
                            </div>
                          </div>

                          {/* Export Jobs Segment */}
                          <div className="bg-slate-50 p-6 rounded-[32px] border border-black space-y-5">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-black text-slate-900 uppercase tracking-widest">Marketplace History</span>
                              <button 
                                onClick={() => exportJobsCSV()}
                                className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white text-[10px] font-black rounded-xl transition-all shadow-lg shadow-purple-200 active:scale-95"
                              >
                                Export Jobs
                              </button>
                            </div>
                            <div className="flex gap-2">
                              <select 
                                value={exportCategory}
                                onChange={(e) => setExportCategory(e.target.value)}
                                className="flex-1 bg-white border border-black text-slate-900 text-xs font-bold rounded-2xl px-5 py-3 focus:ring-4 focus:ring-purple-500/5 focus:border-purple-600 outline-none appearance-none cursor-pointer shadow-sm"
                              >
                                {TRADE_CATEGORIES.map(cat => (
                                  <option key={cat.id} value={cat.name}>{cat.name}</option>
                                ))}
                              </select>
                              <button 
                                onClick={() => exportJobsCSV(exportCategory)}
                                className="w-12 h-12 flex items-center justify-center bg-purple-50 hover:bg-purple-600 text-purple-600 hover:text-white rounded-2xl transition-all border border-purple-100 active:scale-90"
                              >
                                <Download className="w-5 h-5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="pt-8 border-t border-black flex flex-col sm:flex-row items-center justify-between gap-6 relative z-10">
                       <div className="flex items-center gap-3">
                         <div className="flex -space-x-2">
                            {[1,2,3].map(i => (
                              <div key={i} className="w-6 h-6 rounded-full border-2 border-black bg-slate-200" />
                            ))}
                         </div>
                         <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">Auto-purging inactive accounts</p>
                       </div>
                       
                       <div className="flex items-center gap-6">
                         <div className="flex items-center gap-2 text-[10px] font-black text-slate-400 uppercase tracking-widest">
                           <Shield className="w-4 h-4 text-slate-300" /> Secure Protocol v4.2
                         </div>
                         <div className="px-4 py-2 bg-slate-900 rounded-2xl text-[10px] font-black text-white uppercase tracking-[0.2em] shadow-lg shadow-slate-200">
                           System Active
                         </div>
                       </div>
                    </div>

                    {/* Background Decorative Gradient to fix overlapping & improve focus */}
                    <div className="absolute -top-32 -left-32 w-96 h-96 bg-blue-500/5 blur-[120px] rounded-full pointer-events-none group-hover:bg-blue-500/10 transition-colors" />
                    <div className="absolute -bottom-32 -right-32 w-96 h-96 bg-purple-500/5 blur-[120px] rounded-full pointer-events-none group-hover:bg-purple-500/10 transition-colors" />
                  </div>
            </div>
          )}
        </div>
      </div>
            </>
          )}
      </div>
    </div>

    {/* Bulk Delete Confirmation Modal */}
    <AnimatePresence>
      {showBulkDeleteModal && (
        <motion.div 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4"
        >
          <motion.div 
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-xl border border-black"
          >
            <div className="flex items-center gap-4 mb-6">
              <div className="w-12 h-12 bg-red-100 text-red-600 rounded-2xl flex items-center justify-center flex-shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-slate-900">Bulk Delete Users</h3>
                <p className="text-sm text-slate-500">This action is irreversible.</p>
              </div>
            </div>
            
            <p className="text-slate-600 mb-8">
              Are you sure you want to permanently delete <span className="font-bold text-slate-900">{selectedUserIds.length}</span> selected user accounts? All associated data will be removed.
            </p>

            <div className="flex gap-3">
              <button 
                onClick={() => setShowBulkDeleteModal(false)}
                disabled={isSubmitting}
                className="flex-1 py-3 rounded-xl font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button 
                onClick={handleBulkDelete}
                disabled={isSubmitting}
                className="flex-1 py-3 rounded-xl font-bold text-white bg-red-600 hover:bg-red-700 transition-colors shadow-lg shadow-red-200 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                Delete {selectedUserIds.length} Users
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>

    {/* Guest Delete Confirmation Modal */}
    <AnimatePresence>
      {showGuestDeleteModal && (
        <motion.div 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4"
        >
          <motion.div 
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-xl border border-black"
          >
            <div className="flex items-center gap-4 mb-6">
              <div className="w-12 h-12 bg-red-100 text-red-600 rounded-2xl flex items-center justify-center flex-shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-slate-900">Delete All Guests</h3>
                <p className="text-sm text-slate-500">This action is irreversible.</p>
              </div>
            </div>
            
            <p className="text-slate-600 mb-8">
              Are you sure you want to permanently delete <span className="font-bold text-slate-900">{filteredGuestUsers.length}</span> guest accounts? All associated data will be removed.
            </p>

            <div className="flex gap-3">
              <button 
                onClick={() => setShowGuestDeleteModal(false)}
                disabled={isSubmitting}
                className="flex-1 py-3 rounded-xl font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button 
                onClick={handleDeleteAllGuests}
                disabled={isSubmitting}
                className="flex-1 py-3 rounded-xl font-bold text-white bg-red-600 hover:bg-red-700 transition-colors shadow-lg shadow-red-200 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                Delete {filteredGuestUsers.length} Guests
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>

    {/* Flush Logs Confirmation Modal */}
    <AnimatePresence>
      {showFlushLogsModal && (
        <motion.div 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4"
        >
          <motion.div 
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.95, opacity: 0 }}
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-xl border border-black"
          >
            <div className="flex items-center gap-4 mb-6">
              <div className="w-12 h-12 bg-red-100 text-red-600 rounded-2xl flex items-center justify-center flex-shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-slate-900">Flush Audit Logs</h3>
                <p className="text-sm text-slate-500">This action is irreversible.</p>
              </div>
            </div>
            
            <p className="text-slate-600 mb-8">
              Compliance audit logs are <span className="font-bold text-slate-900">immutable and append-only</span>. Purging administrative history is disabled to preserve security provenance.
            </p>

            <div className="flex gap-3">
              <button 
                onClick={() => setShowFlushLogsModal(false)}
                className="flex-1 py-3 rounded-xl font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 transition-colors"
              >
                Close
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>

    {/* Toast Notification */}
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            initial={{ opacity: 0, y: 50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 50 }}
            className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[100] px-4 w-full max-w-sm"
          >
            <div className={cn(
              "flex items-center gap-3 p-4 rounded-2xl shadow-xl border",
              toastMessage.type === "success" ? "bg-green-50 border-green-100 text-green-800" : "bg-red-50 border-red-100 text-red-800"
            )}>
              {toastMessage.type === "success" ? <CheckCircle2 className="w-5 h-5 text-green-600" /> : <AlertTriangle className="w-5 h-5 text-red-600" />}
              <div>
                <h4 className="text-sm font-bold">{toastMessage.title}</h4>
                <p className="text-xs opacity-80">{toastMessage.message}</p>
              </div>
              <button 
                onClick={() => setToastMessage(null)}
                className="ml-auto p-1 hover:bg-black/5 rounded-lg transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* AI Recommendations Modal */}
      <AnimatePresence>
        {showAiRecsModal && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-3xl max-w-4xl w-full p-6 shadow-xl border border-black max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between mb-6">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 bg-blue-100 text-blue-600 rounded-2xl flex items-center justify-center flex-shrink-0">
                    <Sparkles className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-xl font-bold text-slate-900">AI Model Recommendations</h3>
                    <p className="text-sm text-slate-500">Suggested configuration based on platform usage</p>
                  </div>
                </div>
                <button 
                  onClick={() => setShowAiRecsModal(false)}
                  className="p-2 hover:bg-slate-100 rounded-full transition-colors"
                >
                  <X className="w-5 h-5 text-slate-400" />
                </button>
              </div>
              
              {isGeneratingAiRecs ? (
                <div className="py-20 flex flex-col items-center justify-center gap-4">
                  <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
                  <p className="text-slate-500 text-sm font-bold animate-pulse">Analyzing platform workflows and AI usage patterns...</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
                  {aiRecommendations.map((rec) => (
                    <div key={rec.id} className={cn(
                      "p-5 rounded-2xl border-2 flex flex-col h-full",
                      rec.isRecommended ? "border-blue-500 bg-blue-50/30" : "border-black bg-white"
                    )}>
                      {rec.isRecommended && (
                        <div className="bg-blue-500 text-white text-[10px] font-black uppercase tracking-wider px-3 py-1 rounded-full self-start mb-3 inline-block">
                          Recommended
                        </div>
                      )}
                      <h4 className="text-lg font-bold text-slate-900 mb-1">{rec.name}</h4>
                      <p className="text-xs text-slate-500 font-mono mb-4">{rec.id}</p>
                      
                      <div className="space-y-4 flex-1">
                        <div>
                          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Capabilities</p>
                          <p className="text-sm text-slate-700">{rec.capabilities}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Cost Profile</p>
                          <p className="text-sm text-slate-700">{rec.costEstimate}</p>
                        </div>
                        <div className="pt-4 border-t border-black/50">
                          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Why this model</p>
                          <p className="text-sm text-slate-600 italic">"{rec.reason}"</p>
                        </div>
                      </div>
                      
                      <div className="mt-6 pt-4 border-t border-black flex items-end">
                        <button 
                          onClick={() => applyAiModel(rec.id)}
                          className={cn(
                            "w-full py-3 rounded-xl font-bold transition-all",
                            rec.id === tempConfig.aiModel 
                              ? "bg-emerald-100 text-emerald-700 pointer-events-none" 
                              : rec.isRecommended 
                                ? "bg-blue-600 text-white hover:bg-blue-700 shadow-lg shadow-blue-200" 
                                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                          )}
                        >
                          {rec.id === tempConfig.aiModel ? "Currently Active" : "Select this model"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete User Modal */}
      <AnimatePresence>
        {userToDelete && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-3xl max-w-md w-full p-6 shadow-xl border border-black"
            >
              <div className="flex items-center gap-4 mb-6">
                <div className="w-12 h-12 bg-red-100 text-red-600 rounded-2xl flex items-center justify-center flex-shrink-0">
                  <AlertTriangle className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-xl font-bold text-slate-900">Delete User</h3>
                  <p className="text-sm text-slate-500">This action is irreversible.</p>
                </div>
              </div>
              
              <p className="text-slate-600 mb-8">
                Are you sure you want to permanently delete this user account? All associated data will be removed.
              </p>

              <div className="flex gap-3">
                <button 
                  onClick={() => setUserToDelete(null)}
                  className="flex-1 py-3 rounded-xl font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors"
                >
                  Cancel
                </button>
                <button 
                  onClick={confirmDeleteUser}
                  className="flex-1 py-3 rounded-xl font-bold text-white bg-red-600 hover:bg-red-700 transition-colors shadow-lg shadow-red-200"
                >
                  Delete User
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Maintenance Confirmation Modal */}
      <AnimatePresence>
        {showMaintenanceConfirm && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowMaintenanceConfirm(false)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-white rounded-3xl p-8 max-w-md w-full shadow-2xl space-y-6"
            >
              <div className={cn(
                "w-16 h-16 rounded-2xl flex items-center justify-center mx-auto",
                tempConfig.maintenanceMode ? "bg-green-50 text-green-600" : "bg-red-50 text-red-600"
              )}>
                {tempConfig.maintenanceMode ? <Unlock className="w-8 h-8" /> : <Lock className="w-8 h-8" />}
              </div>
              
              <div className="text-center space-y-2">
                <h3 className="text-xl font-bold text-slate-900">
                  {tempConfig.maintenanceMode ? "Disable Maintenance Mode?" : "Enable Maintenance Mode?"}
                </h3>
                <p className="text-sm text-slate-500">
                  {tempConfig.maintenanceMode 
                    ? "This will bring the platform back online for all users. Are you sure?" 
                    : "This will take the platform offline for all non-admin users. Active sessions may be interrupted."}
                </p>
              </div>

              <div className="flex gap-3">
                <button 
                  onClick={() => setShowMaintenanceConfirm(false)}
                  className="flex-1 py-3 rounded-xl font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors"
                >
                  Cancel
                </button>
                <button 
                  onClick={confirmToggleMaintenance}
                  className={cn(
                    "flex-1 py-3 rounded-xl font-bold text-white transition-colors shadow-lg",
                    tempConfig.maintenanceMode ? "bg-green-600 hover:bg-green-700 shadow-green-200" : "bg-red-600 hover:bg-red-700 shadow-red-200"
                  )}
                >
                  {tempConfig.maintenanceMode ? "Bring Online" : "Go Offline"}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Monetization Confirmation Modal */}
      <AnimatePresence>
        {showPaywallConfirm && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowPaywallConfirm(false)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-white rounded-2xl border border-black p-6 max-w-md w-full shadow-2xl space-y-5"
            >
              {(() => {
                const currentPolicy = resolveEffectiveMonetizationPolicy(tempConfig);
                const targetMode: MonetizationMode =
                  pendingMonetizationMode ||
                  (currentPolicy.mode === "live" ? "launch_growth" : "live");
                const isTargetLive = targetMode === "live";
                const isTargetLaunch = targetMode === "launch_growth";
                return (
                  <>
                    <div className={cn(
                      "w-14 h-14 rounded-2xl border border-black flex items-center justify-center mx-auto",
                      isTargetLive
                        ? "bg-blue-50 text-blue-700"
                        : isTargetLaunch
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-amber-50 text-amber-700"
                    )}>
                      {isTargetLive ? <DollarSign className="w-7 h-7" /> : <Sparkles className="w-7 h-7" />}
                    </div>

                    <div className="text-center space-y-2">
                      <h3 className="text-lg font-black text-black">
                        {isTargetLive
                          ? "Switch to Monetization Live?"
                          : isTargetLaunch
                            ? "Activate Launch Growth Mode?"
                            : "Switch to Full Free Beta?"}
                      </h3>
                      <p className="text-xs text-black leading-relaxed">
                        {isTargetLive
                          ? "Standard platform commissions, paid subscription tiers, and full Stripe Checkout will take effect immediately."
                          : isTargetLaunch
                            ? "Waives core commissions (0%) and subscriptions (£0) to accelerate early signups while keeping AI, SMS, and add-on cost shields active."
                            : "Pauses all subscriptions, commissions, and paid add-ons across AnyTrader for open beta testing."}
                      </p>
                      <div className="mt-3 p-3.5 bg-slate-50 rounded-xl border border-black">
                        <p className="text-[10px] font-black text-black uppercase tracking-widest mb-1">Impact Analysis</p>
                        <ul className="text-[11px] text-black text-left space-y-1 list-disc pl-4">
                          {isTargetLive ? (
                            <>
                              <li>Standard PAYG (5%) and paid tier commissions apply immediately.</li>
                              <li>Subscription checkouts and standard tier quote/job quotas resume.</li>
                              <li>Server pricing and AI budget caches invalidate automatically.</li>
                            </>
                          ) : isTargetLaunch ? (
                            <>
                              <li>0% AnyTrader commission &amp; £0 subscriptions with crossed-out price anchoring.</li>
                              <li>Fair-use monthly job/quote caps, daily AI user cap &amp; free SMS suppression active.</li>
                              <li>Emergency Boost, Mediation Stake, Ads &amp; Video Pro stay paid to offset costs.</li>
                            </>
                          ) : (
                            <>
                              <li>All subscriptions, commissions, and paid add-ons are paused globally.</li>
                              <li>Milestone escrow funding remains active at 0% platform commission.</li>
                              <li>Server pricing and AI budget caches invalidate automatically.</li>
                            </>
                          )}
                        </ul>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2.5 pt-1">
                      <button
                        onClick={confirmTogglePaywall}
                        className={cn(
                          "w-full py-3 rounded-xl border border-black font-black text-sm text-white transition-colors",
                          isTargetLive
                            ? "bg-blue-600 hover:bg-blue-700"
                            : isTargetLaunch
                              ? "bg-emerald-600 hover:bg-emerald-700"
                              : "bg-amber-600 hover:bg-amber-700"
                        )}
                      >
                        {isTargetLive
                          ? "Enable Monetization Live"
                          : isTargetLaunch
                            ? "Activate Launch Growth Mode"
                            : "Switch to Full Free Beta"}
                      </button>
                      <button
                        onClick={() => {
                          setShowPaywallConfirm(false);
                          setPendingMonetizationMode(null);
                        }}
                        className="w-full py-3 rounded-xl border border-black font-bold text-xs text-black bg-slate-100 hover:bg-slate-200 transition-colors"
                      >
                        Cancel &amp; Keep Current Mode
                      </button>
                    </div>
                  </>
                );
              })()}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Category Management Modal */}
      <AnimatePresence>
        {showCategoryModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                if (catName && catIcon) {
                  handleSaveCategory();
                } else {
                  setShowCategoryModal(false);
                }
              }}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-lg bg-white rounded-[32px] overflow-hidden shadow-2xl"
            >
              <div className="p-8 border-b border-slate-50 flex items-center justify-between bg-slate-50/50">
                <div>
                  <h3 className="text-2xl font-black text-slate-900">
                    {editingCategory ? "Edit Category" : "Add New Category"}
                  </h3>
                  <p className="text-sm text-slate-500">Define trade category and its sub-specialties.</p>
                </div>
                <button 
                  onClick={() => {
                    if (catName && catIcon) {
                      handleSaveCategory();
                    } else {
                      setShowCategoryModal(false);
                    }
                  }} 
                  className="p-2 hover:bg-white rounded-xl transition-colors"
                >
                  <X className="w-6 h-6 text-slate-400" />
                </button>
              </div>

              <div className="p-8 space-y-6 max-h-[70vh] overflow-y-auto custom-scrollbar">
                <div className="grid grid-cols-4 gap-4">
                  <div className="col-span-3 space-y-2">
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Category Name</label>
                    <input 
                      type="text" 
                      value={catName}
                      onChange={(e) => setCatName(e.target.value)}
                      placeholder="e.g. Plumbing"
                      className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-600/10 focus:border-blue-600 transition-all font-medium"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Icon</label>
                    <input 
                      type="text" 
                      value={catIcon}
                      onChange={(e) => setCatIcon(e.target.value)}
                      placeholder="🔧"
                      className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-600/10 focus:border-blue-600 transition-all text-center text-xl"
                    />
                  </div>
                </div>

                {/* BOM & Supply Network Profile Override */}
                <div className="space-y-2">
                  <label className="text-xs font-bold text-black uppercase tracking-wider">
                    BOM &amp; Supply Network Profile
                  </label>
                  <select
                    value={catBomProfile}
                    onChange={(e) => setCatBomProfile(e.target.value as BomProfileType)}
                    className="w-full px-4 py-3 rounded-xl border border-black bg-white text-black text-sm font-bold focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  >
                    {(Object.keys(BOM_PROFILE_CONFIGS) as BomProfileType[]).map((profileKey) => {
                      const cfg = BOM_PROFILE_CONFIGS[profileKey];
                      return (
                        <option key={profileKey} value={profileKey}>
                          {cfg.label} ({cfg.shortLabel})
                        </option>
                      );
                    })}
                  </select>
                  <p className="text-xs text-black/75">
                    {BOM_PROFILE_CONFIGS[catBomProfile].sectionSubtitle}
                  </p>
                </div>

                <div className="space-y-4">
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center justify-between">
                    Subcategories
                    <span className="text-[10px] bg-slate-100 px-2 py-0.5 rounded-full text-slate-500">{catSubcategories.length} Total</span>
                  </label>
                  
                  <div className="flex gap-2">
                    <input 
                      type="text" 
                      value={newSubcategory}
                      onChange={(e) => setNewSubcategory(e.target.value)}
                      onKeyPress={(e) => e.key === 'Enter' && (e.preventDefault(), newSubcategory && (setCatSubcategories([...catSubcategories, newSubcategory]), setNewSubcategory("")))}
                      placeholder="Add subcategory..."
                      className="flex-1 px-4 py-2 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-600/10 focus:border-blue-600 transition-all text-sm"
                    />
                    <button 
                      onClick={() => newSubcategory && (setCatSubcategories([...catSubcategories, newSubcategory]), setNewSubcategory(""))}
                      className="p-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-all shadow-md"
                    >
                      <Plus className="w-5 h-5" />
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {catSubcategories.map((sub, index) => (
                      <span key={index} className="flex items-center gap-2 px-3 py-1.5 bg-slate-50 text-slate-700 rounded-xl border border-black text-sm group">
                        {sub}
                        {deleteSubcategoryConfirm === index ? (
                          <div className="flex items-center gap-2 ml-2 border-l border-black pl-2">
                            <button 
                              onClick={() => {
                                setCatSubcategories(catSubcategories.filter((_, i) => i !== index));
                                setDeleteSubcategoryConfirm(null);
                              }}
                              className="text-xs font-bold text-red-600 hover:text-red-700"
                            >
                              Delete
                            </button>
                            <button 
                              onClick={() => setDeleteSubcategoryConfirm(null)}
                              className="text-xs text-slate-400 hover:text-slate-600"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button 
                            onClick={() => setDeleteSubcategoryConfirm(index)}
                            className="text-slate-300 hover:text-red-500 transition-colors"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </span>
                    ))}
                    {catSubcategories.length === 0 && (
                      <p className="text-xs text-slate-400 italic py-2">No subcategories added yet.</p>
                    )}
                  </div>
                </div>
              </div>

              <div className="p-8 bg-slate-50 flex items-center justify-end gap-3">
                <button 
                  onClick={() => setShowCategoryModal(false)}
                  className="px-6 py-3 rounded-xl font-bold text-sm text-slate-500 hover:bg-white transition-all"
                >
                  Cancel
                </button>
                <button 
                  onClick={handleSaveCategory}
                  disabled={isSavingCategory}
                  className="flex items-center gap-2 bg-slate-900 text-white px-8 py-3 rounded-xl font-bold text-sm hover:bg-slate-800 transition-all shadow-lg disabled:opacity-50"
                >
                  {isSavingCategory ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  {editingCategory ? "Update Category" : "Create Category"}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {deleteConfirm && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDeleteConfirm(null)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-sm bg-white rounded-[32px] overflow-hidden shadow-2xl p-8 text-center"
            >
              <div className="w-16 h-16 rounded-2xl bg-red-50 flex items-center justify-center mx-auto mb-6">
                <AlertTriangle className="w-8 h-8 text-red-600" />
              </div>
              <h3 className="text-xl font-black text-slate-900 mb-2">Delete Category?</h3>
              <p className="text-slate-500 text-sm mb-8">
                Are you sure you want to delete <span className="font-bold text-slate-900">"{deleteConfirm.name}"</span>? This action cannot be undone.
              </p>
              <div className="flex flex-col gap-3">
                <button 
                  onClick={() => handleDeleteCategory(deleteConfirm.id, deleteConfirm.name)}
                  className="w-full py-4 rounded-2xl bg-red-600 text-white font-bold hover:bg-red-700 transition-all shadow-lg shadow-red-200"
                >
                  Yes, Delete Category
                </button>
                <button 
                  onClick={() => setDeleteConfirm(null)}
                  className="w-full py-4 rounded-2xl bg-slate-100 text-slate-600 font-bold hover:bg-slate-200 transition-all"
                >
                  Cancel
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Sync Confirmation Modal */}
      <AnimatePresence>
        {showSyncConfirm && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                if (!isGeneratingCategories) {
                  setShowSyncConfirm(false);
                  setSyncConfirmText("");
                }
              }}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-md bg-white rounded-[32px] overflow-hidden shadow-2xl p-8"
            >
              <div className="w-16 h-16 rounded-2xl bg-blue-50 flex items-center justify-center mx-auto mb-6">
                <Sparkles className="w-8 h-8 text-blue-600" />
              </div>
              <h3 className="text-2xl font-black text-slate-900 mb-2 text-center">Sync Categories?</h3>
              <p className="text-slate-500 text-sm mb-6 text-center">
                This will synchronize all <span className="font-bold text-slate-900">64 default categories</span> from the system constants. It will update existing ones and add any missing ones.
              </p>
              
              <div className="bg-slate-50 rounded-2xl p-4 mb-6 border border-black">
                <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">To confirm, type "SYNC" below:</p>
                <input 
                  type="text"
                  value={syncConfirmText}
                  onChange={(e) => setSyncConfirmText(e.target.value)}
                  placeholder="Type SYNC here"
                  className="w-full bg-white border border-black rounded-xl px-4 py-3 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all"
                />
              </div>

              <div className="flex flex-col gap-3">
                <button 
                  onClick={handleSyncCategories}
                  disabled={syncConfirmText.toUpperCase() !== "SYNC" || isGeneratingCategories}
                  className="w-full py-4 rounded-2xl bg-blue-600 text-white font-bold hover:bg-blue-700 transition-all shadow-lg shadow-blue-200 disabled:opacity-50 disabled:shadow-none flex items-center justify-center gap-2"
                >
                  {isGeneratingCategories ? <Loader2 className="w-5 h-5 animate-spin" /> : <CheckCircle2 className="w-5 h-5" />}
                  {isGeneratingCategories ? "Synchronizing..." : "Confirm Sync"}
                </button>
                <button 
                  onClick={() => {
                    setShowSyncConfirm(false);
                    setSyncConfirmText("");
                  }}
                  disabled={isGeneratingCategories}
                  className="w-full py-4 rounded-2xl bg-slate-100 text-slate-600 font-bold hover:bg-slate-200 transition-all disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Broadcast Modal */}
      <AnimatePresence>
        {showBroadcastModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowBroadcastModal(false)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-2xl bg-white rounded-[32px] overflow-hidden shadow-2xl"
            >
              <div className="p-8 space-y-8">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-2xl bg-green-50 flex items-center justify-center">
                      <Megaphone className="w-6 h-6 text-green-600" />
                    </div>
                    <div>
                      <h3 className="text-2xl font-black text-slate-900">Create Broadcast</h3>
                      <p className="text-sm text-slate-500">Reach your users with a mass message.</p>
                    </div>
                  </div>
                  <button onClick={() => setShowBroadcastModal(false)} className="p-2 hover:bg-slate-50 rounded-full transition-colors">
                    <X className="w-6 h-6 text-slate-400" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-6">
                    <div className="space-y-2">
                      <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Broadcast Type</label>
                      <div className="grid grid-cols-2 gap-2">
                        {["announcement", "offer", "greeting", "update"].map(t => (
                          <button 
                            key={t}
                            onClick={() => setBroadcastType(t as any)}
                            className={cn(
                              "p-3 rounded-xl border text-xs font-bold capitalize transition-all",
                              broadcastType === t ? "bg-green-50 border-green-200 text-green-700" : "bg-white border-black text-slate-500 hover:border-black"
                            )}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Target Segments</label>
                      <div className="grid grid-cols-1 gap-2">
                        {[
                          { id: "homeowners", label: "Homeowners" },
                          { id: "tradespeople", label: "Tradespeople" }
                        ].map(s => (
                          <button 
                            key={s.id}
                            onClick={() => {
                              setBroadcastSegments(prev => {
                                const newSegments = prev.includes(s.id) ? prev.filter(id => id !== s.id) : [...prev, s.id];
                                // Clear trades if tradespeople is deselected
                                if (!newSegments.includes("tradespeople")) {
                                  setBroadcastTrades([]);
                                }
                                return newSegments;
                              });
                            }}
                            className={cn(
                              "p-3 rounded-xl border text-xs font-bold transition-all text-left flex items-center justify-between group",
                              broadcastSegments.includes(s.id) ? "bg-blue-50 border-blue-200 text-blue-700" : "bg-white border-black text-slate-500 hover:border-black"
                            )}
                          >
                            <div className="flex items-center gap-3">
                              <div className={cn(
                                "w-5 h-5 rounded flex items-center justify-center transition-colors",
                                broadcastSegments.includes(s.id) ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-300 group-hover:bg-slate-200"
                              )}>
                                {broadcastSegments.includes(s.id) ? <CheckSquare className="w-3 h-3" /> : <Square className="w-3 h-3" />}
                              </div>
                              {s.label}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    {broadcastSegments.includes("tradespeople") && (
                      <div className="space-y-2">
                        <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Specific Trades (Optional)</label>
                        <div className="max-h-48 overflow-y-auto pr-2 space-y-1 custom-scrollbar">
                          {TRADE_CATEGORIES.map(t => (
                            <button 
                              key={t.id}
                              onClick={() => {
                                setBroadcastTrades(prev => 
                                  prev.includes(t.name) ? prev.filter(name => name !== t.name) : [...prev, t.name]
                                );
                              }}
                              className={cn(
                                "w-full p-2 rounded-lg border text-[10px] font-bold transition-all text-left flex items-center justify-between group",
                                broadcastTrades.includes(t.name) ? "bg-amber-50 border-amber-200 text-amber-700" : "bg-white border-black text-slate-500 hover:border-black"
                              )}
                            >
                              <div className="flex items-center gap-2">
                                <div className={cn(
                                  "w-4 h-4 rounded flex items-center justify-center transition-colors",
                                  broadcastTrades.includes(t.name) ? "bg-amber-600 text-white" : "bg-slate-100 text-slate-300 group-hover:bg-slate-200"
                                )}>
                                  {broadcastTrades.includes(t.name) ? <CheckSquare className="w-2.5 h-2.5" /> : <Square className="w-2.5 h-2.5" />}
                                </div>
                                {t.icon} {t.name}
                              </div>
                            </button>
                          ))}
                        </div>
                        <p className="text-[10px] text-slate-400 italic">Leave empty to target all tradespeople.</p>
                      </div>
                    )}
                  </div>

                  <div className="space-y-6">
                    <div className="space-y-2">
                      <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Message Title</label>
                      <input 
                        type="text" 
                        placeholder="e.g. Spring Discount Code!"
                        className="w-full p-4 rounded-2xl border border-black focus:outline-none focus:ring-2 focus:ring-green-600/20 focus:border-green-600 transition-all font-medium"
                        value={broadcastTitle}
                        onChange={(e) => setBroadcastTitle(e.target.value)}
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Message Content</label>
                        <button 
                          onClick={handleGenerateBroadcastDraft}
                          disabled={isDraftingBroadcast || !broadcastTitle}
                          className="text-[10px] font-bold text-blue-600 bg-blue-50 px-2 py-1 rounded-lg hover:bg-blue-100 transition-colors flex items-center gap-1 disabled:opacity-50"
                        >
                          {isDraftingBroadcast ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
                          AI Draft
                        </button>
                      </div>
                      <textarea 
                        placeholder="Write your message here or use AI Draft..."
                        rows={5}
                        className="w-full p-4 rounded-2xl border border-black focus:outline-none focus:ring-2 focus:ring-green-600/20 focus:border-green-600 transition-all font-medium resize-none"
                        value={broadcastContent}
                        onChange={(e) => setBroadcastContent(e.target.value)}
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-col gap-3">
                  <button 
                    onClick={handleSendBroadcast}
                    disabled={!broadcastTitle || !broadcastContent || isBroadcasting}
                    className="w-full bg-green-600 text-white p-5 rounded-2xl font-bold hover:bg-green-700 transition-all shadow-lg shadow-green-100 flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {isBroadcasting ? <Loader2 className="w-6 h-6 animate-spin" /> : <><Send className="w-5 h-5" /> Launch Broadcast</>}
                  </button>
                  <p className="text-[10px] text-center text-slate-400">
                    This will send a real-time notification to approximately {
                      users.filter(u => {
                        const segmentMatch = broadcastSegments.includes(u.role);
                        if (!segmentMatch) return false;
                        if (u.role === "tradesperson" && broadcastTrades.length > 0) {
                          return u.trades?.some((t: string) => broadcastTrades.includes(t));
                        }
                        return true;
                      }).length
                    } users.
                  </p>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Trader Portfolio Photo Moderation Modal */}
      <AnimatePresence>
        {portfolioModerationUser && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setPortfolioModerationUser(null)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              className="relative w-full max-w-3xl max-h-[85vh] overflow-y-auto bg-white rounded-2xl border border-black p-6 shadow-2xl space-y-4 text-black"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl border border-black bg-slate-50 flex items-center justify-center">
                    <Camera className="w-4 h-4 text-black" />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-black">
                      Portfolio Photo Moderation · {portfolioModerationUser.businessName || portfolioModerationUser.name || "Trader"}
                    </h3>
                    <p className="text-xs text-black/75">
                      {extractCanonicalPortfolioMedia(portfolioModerationUser).length} / 20 live photos synced across main profile &amp; search feed
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPortfolioModerationUser(null)}
                  className="p-2 rounded-xl border border-black bg-slate-50 hover:bg-slate-200 text-black cursor-pointer min-h-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {extractCanonicalPortfolioMedia(portfolioModerationUser).length === 0 ? (
                <div className="rounded-xl border border-black bg-slate-50 p-6 text-center text-xs font-bold text-black/75">
                  This trader has no uploaded work portfolio photos.
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                  {extractCanonicalPortfolioMedia(portfolioModerationUser).map((item, idx) => {
                    const photoUrl = item.url;
                    return (
                      <div
                        key={item.id || `${photoUrl}-${idx}`}
                        className="rounded-xl border border-black bg-slate-50 overflow-hidden flex flex-col"
                      >
                        <div className="relative aspect-square bg-slate-200">
                          <img
                            src={photoUrl}
                            alt={`Portfolio photo ${idx + 1}`}
                            className="w-full h-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                          {idx === 0 && (
                            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black text-white text-[9px] font-black uppercase">
                              Cover
                            </span>
                          )}
                        </div>
                        {canMutateAdmin && (
                          <button
                            type="button"
                            disabled={removingPortfolioUrl === photoUrl}
                            onClick={() => void handleRemoveTraderPortfolioPhoto(portfolioModerationUser, photoUrl)}
                            className="w-full py-1.5 bg-red-600 hover:bg-red-700 text-white text-[11px] font-black flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 min-h-0"
                          >
                            <Trash2 className="w-3 h-3" />
                            {removingPortfolioUrl === photoUrl ? "Removing..." : "Remove"}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Invite Modal */}
      <AnimatePresence>
        {showInviteModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowInviteModal(false)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white rounded-2xl border border-black shadow-2xl"
            >
              <div className="p-6 space-y-6">
                <div className="flex items-center justify-between border-b border-black pb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-xl bg-blue-50 border border-black flex items-center justify-center">
                      <UserPlus className="w-5 h-5 text-black" />
                    </div>
                    <div>
                      <h3 className="text-xl font-black text-black">Invite Team Member</h3>
                      <p className="text-xs font-medium text-black">Scope access by product portal, regional hub, and exact permissions.</p>
                    </div>
                  </div>
                  <button onClick={() => setShowInviteModal(false)} className="p-2 hover:bg-slate-100 rounded-xl border border-black transition-colors">
                    <X className="w-5 h-5 text-black" />
                  </button>
                </div>

                {/* Quick-Apply Role Presets */}
                <div className="space-y-2">
                  <label className="text-xs font-black text-black uppercase tracking-wider">Quick-Apply Role Preset</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {STAFF_ROLE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setInvitePortals([...preset.allowedPortals]);
                          setInvitePermissions([...preset.permissions]);
                          setInviteLocation(preset.suggestedLocation);
                          setInviteRole(preset.id === "ecosystem_manager" ? "ecosystem_manager" : "admin");
                        }}
                        className="p-3 rounded-xl bg-slate-50 hover:bg-blue-50 border border-black text-left transition-all"
                      >
                        <p className="text-xs font-black text-black">{preset.name}</p>
                        <p className="text-[11px] text-black mt-0.5 line-clamp-2">{preset.description}</p>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-black text-black uppercase tracking-wider">Email Address</label>
                    <div className="relative">
                      <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-black" />
                      <input 
                        type="email" 
                        placeholder="colleague@anytrader.co.uk"
                        className="w-full pl-10 pr-4 py-3 rounded-xl border border-black text-sm font-bold text-black focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-black text-black uppercase tracking-wider">Assigned Hub / Location</label>
                    <div className="relative">
                      <MapPin className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-black" />
                      <input 
                        type="text" 
                        placeholder="e.g. Manchester Ops Hub"
                        maxLength={80}
                        className="w-full pl-10 pr-4 py-3 rounded-xl border border-black text-sm font-bold text-black focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        value={inviteLocation}
                        onChange={(e) => setInviteLocation(e.target.value)}
                      />
                    </div>
                  </div>
                </div>

                {/* Portal Scope Selection */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-black text-black uppercase tracking-wider">Allowed Portals</label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setInviteRole("admin")}
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border border-black",
                          inviteRole === "admin" ? "bg-slate-900 text-white" : "bg-white text-black"
                        )}
                      >
                        Portal Staff
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInviteRole("ecosystem_manager");
                          setInvitePortals(["ecosystem"]);
                          setInvitePermissions(["view_analytics", "manage_ecosystem"]);
                        }}
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border border-black",
                          inviteRole === "ecosystem_manager" ? "bg-slate-900 text-white" : "bg-white text-black"
                        )}
                      >
                        Ecosystem Manager Only
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {ALL_ADMIN_PORTALS.map((portal) => {
                      const selected = inviteRole === "ecosystem_manager" ? portal === "ecosystem" : invitePortals.includes(portal);
                      const disabled = inviteRole === "ecosystem_manager" && portal !== "ecosystem";
                      return (
                        <button
                          key={portal}
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            setInvitePortals((prev) =>
                              prev.includes(portal) ? prev.filter((p) => p !== portal) : [...prev, portal]
                            );
                          }}
                          className={cn(
                            "p-3 rounded-xl border border-black text-xs font-black uppercase transition-all flex items-center justify-center gap-2 disabled:opacity-40",
                            selected ? "bg-blue-600 text-white" : "bg-white text-black hover:bg-slate-50"
                          )}
                        >
                          {selected ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                          {portal === "anytrader" ? "AnyTrader" : portal === "anyroller" ? "AnyRoller" : "Ecosystem"}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Granular Permissions Selection */}
                <div className="space-y-2">
                  <label className="text-xs font-black text-black uppercase tracking-wider">
                    Granular Permissions ({invitePermissions.length} selected)
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
                    {ADMIN_PERMISSION_CATALOG.map((p) => {
                      const isChecked = invitePermissions.includes(p.key);
                      return (
                        <button 
                          key={p.key}
                          type="button"
                          onClick={() => {
                            setInvitePermissions(prev => 
                              prev.includes(p.key) ? prev.filter(id => id !== p.key) : [...prev, p.key]
                            );
                          }}
                          className={cn(
                            "flex items-start gap-2.5 p-3 rounded-xl border border-black transition-all text-left",
                            isChecked ? "bg-blue-50" : "bg-white hover:bg-slate-50"
                          )}
                        >
                          <div className={cn(
                            "w-5 h-5 rounded-md flex items-center justify-center shrink-0 mt-0.5 border border-black",
                            isChecked ? "bg-blue-600 text-white" : "bg-white text-black"
                          )}>
                            {isChecked ? <CheckSquare className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <p className="text-xs font-black text-black truncate">{p.label}</p>
                              <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-white border border-black text-black shrink-0">
                                {p.portal}
                              </span>
                            </div>
                            <p className="text-[10px] text-black mt-0.5">{p.description}</p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-2 pt-2 border-t border-black">
                  <button 
                    onClick={handleSendInvite}
                    disabled={!inviteEmail || invitePermissions.length === 0 || invitePortals.length === 0 || isInviting}
                    className="w-full bg-blue-600 text-white py-3.5 rounded-xl font-black text-sm border border-black hover:bg-blue-700 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {isInviting ? <Loader2 className="w-5 h-5 animate-spin" /> : <><Mail className="w-4 h-4" /> Send Scoped Invitation</>}
                  </button>
                  <p className="text-[11px] text-center text-black">
                    Portal isolation and granular permissions are enforced across the console, API, and Firestore rules.
                  </p>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Edit Existing Staff Access Modal (Super Admin Only) */}
      <AnimatePresence>
        {editingStaffMember && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setEditingStaffMember(null)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white rounded-2xl border border-black shadow-2xl"
            >
              <div className="p-6 space-y-5">
                <div className="flex items-center justify-between border-b border-black pb-4">
                  <div>
                    <h3 className="text-lg font-black text-black">Edit Staff Portal &amp; Permissions</h3>
                    <p className="text-xs font-medium text-black">
                      {editingStaffMember.name || "Staff Member"} ({editingStaffMember.email})
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingStaffMember(null)}
                    className="p-2 rounded-xl border border-black hover:bg-slate-100"
                  >
                    <X className="w-5 h-5 text-black" />
                  </button>
                </div>

                {/* Quick Presets */}
                <div className="space-y-1.5">
                  <label className="text-xs font-black text-black uppercase tracking-wider">Apply Preset</label>
                  <div className="flex flex-wrap gap-1.5">
                    {STAFF_ROLE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setEditStaffPortals([...preset.allowedPortals]);
                          setEditStaffPermissions([...preset.permissions]);
                          if (!editStaffLocation.trim()) setEditStaffLocation(preset.suggestedLocation);
                          setEditStaffRole(preset.id === "ecosystem_manager" ? "ecosystem_manager" : "admin");
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-blue-50 border border-black text-[11px] font-black text-black"
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-black text-black uppercase tracking-wider">Role Classification</label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setEditStaffRole("admin")}
                        className={cn(
                          "flex-1 py-2.5 rounded-xl text-xs font-black border border-black",
                          editStaffRole === "admin" ? "bg-slate-900 text-white" : "bg-white text-black"
                        )}
                      >
                        Portal Staff
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditStaffRole("ecosystem_manager");
                          setEditStaffPortals(["ecosystem"]);
                          setEditStaffPermissions(["view_analytics", "manage_ecosystem"]);
                        }}
                        className={cn(
                          "flex-1 py-2.5 rounded-xl text-xs font-black border border-black",
                          editStaffRole === "ecosystem_manager" ? "bg-slate-900 text-white" : "bg-white text-black"
                        )}
                      >
                        Ecosystem Only
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-black text-black uppercase tracking-wider">Assigned Location / Hub</label>
                    <input
                      type="text"
                      maxLength={80}
                      placeholder="e.g. Leeds Support Desk"
                      value={editStaffLocation}
                      onChange={(e) => setEditStaffLocation(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-black text-xs font-bold text-black"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-black text-black uppercase tracking-wider">Allowed Portals</label>
                  <div className="grid grid-cols-3 gap-2">
                    {ALL_ADMIN_PORTALS.map((portal) => {
                      const selected = editStaffRole === "ecosystem_manager" ? portal === "ecosystem" : editStaffPortals.includes(portal);
                      const disabled = editStaffRole === "ecosystem_manager" && portal !== "ecosystem";
                      return (
                        <button
                          key={portal}
                          type="button"
                          disabled={disabled}
                          onClick={() =>
                            setEditStaffPortals((prev) =>
                              prev.includes(portal) ? prev.filter((p) => p !== portal) : [...prev, portal]
                            )
                          }
                          className={cn(
                            "p-2.5 rounded-xl border border-black text-xs font-black uppercase flex items-center justify-center gap-1.5 disabled:opacity-40",
                            selected ? "bg-blue-600 text-white" : "bg-white text-black"
                          )}
                        >
                          {selected ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                          {portal}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-black text-black uppercase tracking-wider">
                    Granular Permissions ({editStaffPermissions.length} active)
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-1">
                    {ADMIN_PERMISSION_CATALOG.map((p) => {
                      const isChecked = editStaffPermissions.includes(p.key);
                      return (
                        <button
                          key={p.key}
                          type="button"
                          onClick={() =>
                            setEditStaffPermissions((prev) =>
                              prev.includes(p.key) ? prev.filter((k) => k !== p.key) : [...prev, p.key]
                            )
                          }
                          className={cn(
                            "flex items-start gap-2 p-2.5 rounded-xl border border-black text-left",
                            isChecked ? "bg-blue-50" : "bg-white hover:bg-slate-50"
                          )}
                        >
                          <div className={cn(
                            "w-4 h-4 rounded flex items-center justify-center shrink-0 mt-0.5 border border-black",
                            isChecked ? "bg-blue-600 text-white" : "bg-white text-black"
                          )}>
                            {isChecked ? <CheckSquare className="w-3 h-3" /> : <Square className="w-3 h-3" />}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-black text-black truncate">{p.label}</p>
                            <p className="text-[10px] text-black">{p.portal}</p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-black">
                  <button
                    type="button"
                    onClick={() => setEditingStaffMember(null)}
                    className="px-4 py-2.5 rounded-xl bg-white border border-black text-xs font-black text-black hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isSavingStaffAccess || editStaffPortals.length === 0 || editStaffPermissions.length === 0}
                    onClick={handleSaveStaffAccess}
                    className="px-5 py-2.5 rounded-xl bg-blue-600 text-white border border-black text-xs font-black hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-2"
                  >
                    {isSavingStaffAccess ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save Access Scope"}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Revoke Staff Access Confirmation Modal (Super Admin Only) */}
      <AnimatePresence>
        {staffToRevoke && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => !isRevokingStaff && setStaffToRevoke(null)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative w-full max-w-md bg-white rounded-2xl border border-black shadow-2xl p-6 space-y-5"
            >
              <div className="flex items-start justify-between gap-3 border-b border-black pb-3">
                <div>
                  <h3 className="text-lg font-black text-black">Revoke Staff Access</h3>
                  <p className="text-xs font-medium text-black">
                    {staffToRevoke.name || staffToRevoke.email || staffToRevoke.id}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isRevokingStaff}
                  onClick={() => setStaffToRevoke(null)}
                  className="p-1.5 rounded-lg border border-black hover:bg-slate-100"
                >
                  <X className="w-4 h-4 text-black" />
                </button>
              </div>
              <div className="p-4 rounded-xl bg-red-50 border border-black space-y-1.5">
                <p className="text-xs font-black text-black uppercase">Immediate Remote Lockout</p>
                <p className="text-xs font-medium text-black leading-relaxed">
                  This removes their admin record, clears all portal permissions and custom claims, and immediately revokes active remote sessions. Their base account record is preserved for audit integrity.
                </p>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={isRevokingStaff}
                  onClick={() => setStaffToRevoke(null)}
                  className="px-4 py-2.5 rounded-xl bg-white border border-black text-xs font-black text-black hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isRevokingStaff}
                  onClick={handleRevokeStaffAccess}
                  className="px-4 py-2.5 rounded-xl bg-red-600 text-white border border-black text-xs font-black hover:bg-red-700 disabled:opacity-50 inline-flex items-center gap-2"
                >
                  {isRevokingStaff ? <Loader2 className="w-4 h-4 animate-spin" /> : "Revoke Admin Access"}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Key Modal */}
      <AnimatePresence>
        {showKeyModal && editingKey && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-[32px] shadow-2xl w-full max-w-md overflow-hidden"
            >
              <div className="p-8 space-y-6">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-2xl bg-blue-50 flex items-center justify-center text-blue-600">
                      <Key className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="text-xl font-black text-slate-900">Update API Key</h3>
                      <p className="text-xs text-slate-500">{editingKey.label}</p>
                    </div>
                  </div>
                  <button onClick={() => setShowKeyModal(false)} className="p-2 hover:bg-slate-50 rounded-full transition-colors">
                    <X className="w-6 h-6 text-slate-400" />
                  </button>
                </div>

                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">API Key Value</label>
                    <input 
                      type="password"
                      placeholder="Enter new key value..."
                      className="w-full p-4 rounded-2xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-all font-mono text-sm"
                      value={editingKey.value}
                      onChange={(e) => setEditingKey({ ...editingKey, value: e.target.value })}
                    />
                  </div>
                  <div className="bg-amber-50 p-4 rounded-2xl flex gap-3">
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                    <p className="text-[10px] text-amber-700 leading-relaxed">
                      Updating this key will affect all platform operations immediately. Ensure the key is valid before saving. Keys are stored securely in Firestore and only accessible to verified administrators.
                    </p>
                  </div>
                </div>

                <div className="flex gap-3">
                  <button 
                    onClick={() => setShowKeyModal(false)}
                    className="flex-1 py-4 bg-slate-100 text-slate-600 rounded-2xl font-bold hover:bg-slate-200 transition-all"
                  >
                    Cancel
                  </button>
                  <button 
                    onClick={handleSaveSecret}
                    disabled={isSavingSecrets}
                    className="flex-1 py-4 bg-blue-600 text-white rounded-2xl font-bold hover:bg-blue-700 transition-all shadow-lg shadow-blue-100 flex items-center justify-center gap-2"
                  >
                    {isSavingSecrets ? <Loader2 className="w-5 h-5 animate-spin" /> : "Save Key"}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* User Recommendation Modal */}
      <AnimatePresence>
        {userToRecommend && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="bg-white rounded-[2.5rem] shadow-2xl w-full max-w-lg overflow-hidden border border-black"
            >
              <div className="p-8 space-y-6">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-2xl bg-orange-50 flex items-center justify-center text-orange-600">
                      <Award className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="text-xl font-black text-slate-900">Manage Recommendations</h3>
                      <p className="text-xs text-slate-500">Promote {userToRecommend.name} in specific categories</p>
                    </div>
                  </div>
                  <button 
                    onClick={() => setUserToRecommend(null)}
                    className="p-2 hover:bg-slate-50 rounded-full transition-colors"
                  >
                    <X className="w-6 h-6 text-slate-400" />
                  </button>
                </div>

                <div className="space-y-4">
                  <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Select Categories</p>
                  <div className="grid grid-cols-2 gap-2 max-h-[40vh] overflow-y-auto pr-2 custom-scrollbar">
                    {categories.map(cat => {
                      const isRecommended = userToRecommend.recommendedCategories?.includes(cat.name);
                      return (
                        <button
                          key={cat.docId || cat.id}
                          onClick={() => handleToggleRecommendation(userToRecommend.id, cat.name)}
                          className={cn(
                            "flex items-center justify-between p-3 rounded-2xl border transition-all text-left",
                            isRecommended 
                              ? "bg-orange-50 border-orange-200 text-orange-700 ring-1 ring-orange-200" 
                              : "bg-slate-50 border-black text-slate-600 hover:border-black"
                          )}
                        >
                          <div className="flex items-center gap-2">
                            <span className="text-sm">{cat.icon}</span>
                            <span className="text-xs font-bold">{cat.name}</span>
                          </div>
                          {isRecommended && <CheckCircle2 className="w-4 h-4" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="bg-blue-50 p-4 rounded-2xl flex gap-3">
                  <Info className="w-5 h-5 text-blue-600 shrink-0" />
                  <p className="text-[10px] text-blue-700 leading-relaxed">
                    Recommended tradespeople appear at the top of search results for their selected categories and display a <strong>"Recommended"</strong> badge to homeowners.
                  </p>
                </div>

                <button 
                  onClick={() => setUserToRecommend(null)}
                  className="w-full py-4 bg-slate-900 text-white rounded-2xl font-bold hover:bg-slate-800 transition-all shadow-lg"
                >
                  Done
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Tier Confirmation Modal */}
      <AnimatePresence>
        {deleteTierConfirm !== null && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-black"
            >
              <div className="p-6 border-b border-black bg-red-50 flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-100 flex items-center justify-center text-red-600">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-black text-slate-900">Delete Tier</h3>
                  <p className="text-xs text-slate-500">This action cannot be undone.</p>
                </div>
              </div>
              <div className="p-6 space-y-6">
                <p className="text-sm text-slate-600">
                  Are you sure you want to delete the <span className="font-bold text-slate-900">"{tempConfig?.feeTiers[deleteTierConfirm]?.name}"</span> tier?
                </p>
                <div className="flex gap-3">
                  <button 
                    onClick={() => setDeleteTierConfirm(null)}
                    className="flex-1 bg-slate-100 text-slate-700 p-4 rounded-2xl font-bold hover:bg-slate-200 transition-all"
                  >
                    Cancel
                  </button>
                  <button 
                    onClick={() => {
                      const newTiers = tempConfig.feeTiers.filter((_: any, i: number) => i !== deleteTierConfirm);
                      setTempConfig({ ...tempConfig, feeTiers: newTiers });
                      setEditingTiers(editingTiers.filter(i => i !== deleteTierConfirm).map(i => i > deleteTierConfirm ? i - 1 : i));
                      setDeleteTierConfirm(null);
                    }}
                    className="flex-1 bg-red-600 text-white p-4 rounded-2xl font-bold hover:bg-red-700 transition-all shadow-lg shadow-red-200"
                  >
                    Delete Tier
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Unsaved Changes Sticky Reminder */}
      <AnimatePresence>
        {hasUnsavedChanges && (
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-slate-900 text-white px-6 py-4 rounded-2xl shadow-2xl flex items-center gap-4 z-50 border border-slate-700"
          >
            <div className="flex items-center gap-3">
              <AlertCircle className="w-5 h-5 text-amber-400" />
              <div>
                <p className="font-bold text-sm">Unsaved Tier Changes</p>
                <p className="text-xs text-slate-400">Click "Save Changes" at the top to apply.</p>
              </div>
            </div>
            <button 
              onClick={() => {
                setEditingTiers([]);
                handleSaveSettings();
              }}
              disabled={isSavingSettings}
              className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-xl text-sm font-bold transition-colors disabled:opacity-50 flex items-center gap-2"
            >
              {isSavingSettings ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />}
              Save Now
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  </div>
);
}

function TabButton({ active, onClick, icon, label }: { active: boolean, onClick: () => void, icon: React.ReactNode, label: string }) {
  return (
    <button 
      onClick={onClick}
      className={cn(
        "flex items-center gap-2 px-5 py-3 rounded-2xl text-[13px] font-black transition-all shrink-0 snap-center whitespace-nowrap",
        active 
          ? "bg-slate-900 text-white shadow-xl shadow-slate-200 scale-105" 
          : "text-slate-500 hover:bg-slate-50 hover:text-slate-700"
      )}
    >
      <span className={cn("transition-colors", active ? "text-blue-400" : "text-slate-400")}>{icon}</span>
      {label}
    </button>
  );
}

function StatCard({ label, value, icon, color, onClick }: { 
  label: string, 
  value: string | number, 
  icon: React.ReactNode, 
  color: "blue" | "purple" | "red" | "amber" | "green" | "emerald" | "orange" | "indigo",
  onClick?: () => void
}) {
  const colors = {
    blue: "bg-blue-50 text-blue-600",
    purple: "bg-purple-50 text-purple-600",
    red: "bg-red-50 text-red-600",
    amber: "bg-amber-50 text-amber-600",
    green: "bg-green-50 text-green-600",
    emerald: "bg-emerald-50 text-emerald-600",
    orange: "bg-orange-50 text-orange-600",
    indigo: "bg-indigo-50 text-indigo-600"
  };

  return (
    <div 
      onClick={onClick}
      className={cn(
        "bg-white p-6 rounded-3xl border border-black shadow-sm space-y-4 transition-all",
        onClick && "cursor-pointer hover:border-blue-200 hover:shadow-md active:scale-95"
      )}
    >
      <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center", colors[color])}>
        {icon}
      </div>
      <div>
        <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">{label}</p>
        <p className={cn(
          "font-black text-slate-900",
          typeof value === "string" && value.length > 10 ? "text-xl" : "text-3xl"
        )}>{value}</p>
      </div>
    </div>
  );
}

// Side-by-side comparison card for Monetization Tiers
const TierComparisonCard = ({ tier, type }: { tier: any, type: 'provider' | 'business', key?: any }) => {
  return (
    <div className={cn(
      "p-6 rounded-[32px] border-2 bg-white flex flex-col h-full transition-all hover:shadow-2xl hover:-translate-y-1 group",
      type === "provider" ? "border-blue-50/50 hover:border-blue-100" : "border-indigo-50/50 hover:border-indigo-100"
    )}>
      <div className="mb-6">
        <div className={cn(
          "w-12 h-12 rounded-2xl flex items-center justify-center mb-4 transition-transform group-hover:scale-110",
          type === "provider" ? "bg-blue-600 text-white shadow-lg shadow-blue-200" : "bg-indigo-600 text-white shadow-lg shadow-indigo-200"
        )}>
          {type === 'provider' ? <Star className="w-6 h-6" /> : <Building2 className="w-6 h-6" />}
        </div>
        <h4 className="text-xl font-black text-slate-900 leading-tight">{tier.name}</h4>
        <div className="flex items-center gap-2 mt-2">
          <span className={cn(
            "text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-tighter",
            type === "provider" ? "bg-blue-50 text-blue-600" : "bg-indigo-50 text-indigo-600"
          )}>
            {type === 'provider' ? 'Trade Provider' : 'Business Hirer'}
          </span>
          {tier.price === 0 && (
            <span className="text-[9px] font-black px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600 uppercase tracking-tighter">
              Free Tier
            </span>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-6">
        <div className="space-y-1">
           <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Base Pricing</p>
           <div className="flex items-baseline gap-1">
             <span className="text-2xl font-black text-slate-900">£{tier.price}</span>
             <span className="text-xs font-bold text-slate-400 lowercase">/ {tier.limitPeriod || 'monthly'}</span>
           </div>
        </div>

        <div className="space-y-3">
           <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Key Limits & Perks</p>
           <ul className="space-y-2.5">
             <li className="flex items-start gap-2 text-xs font-bold text-slate-600">
               <div className="w-4 h-4 rounded-full bg-slate-50 flex items-center justify-center shrink-0 mt-0.5">
                 <CheckCircle2 className="w-2.5 h-2.5 text-slate-400" />
               </div>
               {type === 'provider' ? `${tier.maxQuotes} Quotes per cycle` : `${tier.jobPostsLimit} Job posts per cycle`}
             </li>
             {type === 'provider' && (
               <li className="flex items-start gap-2 text-xs font-bold text-slate-600">
                 <div className="w-4 h-4 rounded-full bg-slate-50 flex items-center justify-center shrink-0 mt-0.5">
                   <CheckCircle2 className="w-2.5 h-2.5 text-slate-400" />
                 </div>
                 {tier.maxAcceptedQuotes} Accepted Quotes
               </li>
             )}
             <li className="flex items-start gap-2 text-xs font-bold text-slate-600">
               <div className="w-4 h-4 rounded-full bg-blue-50/50 flex items-center justify-center shrink-0 mt-0.5">
                 <Percent className="w-2.5 h-2.5 text-blue-600" />
               </div>
               {tier.commission}% Platform Commission
             </li>
             {(tier.shopDiscount || 0) > 0 && (
               <li className="flex items-start gap-2 text-xs font-bold text-slate-600">
                 <div className="w-4 h-4 rounded-full bg-orange-50/50 flex items-center justify-center shrink-0 mt-0.5">
                   <ShoppingBag className="w-2.5 h-2.5 text-orange-600" />
                 </div>
                 {tier.shopDiscount}% Shop Discount
               </li>
             )}
             {type === 'business' && tier.hasTeamManagement && (
               <li className="flex items-start gap-2 text-xs font-bold text-slate-600">
                 <div className="w-4 h-4 rounded-full bg-purple-50/50 flex items-center justify-center shrink-0 mt-0.5">
                   <Users className="w-2.5 h-2.5 text-purple-600" />
                 </div>
                 Multi-seat Team Management
               </li>
             )}
             {type === 'provider' && (tier.leadFee || 0) > 0 && (
               <li className="flex items-start gap-2 text-xs font-bold text-slate-600">
                 <div className="w-4 h-4 rounded-full bg-emerald-50/50 flex items-center justify-center shrink-0 mt-0.5">
                   <DollarSign className="w-2.5 h-2.5 text-emerald-600" />
                 </div>
                 £{tier.leadFee} Lead Fee
               </li>
             )}
           </ul>
        </div>

        {tier.description && (
          <div className="pt-4 border-t border-slate-50">
             <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">Privileges & Description</p>
             <p className="text-[11px] font-medium text-slate-500 italic leading-relaxed">
               "{tier.description}"
             </p>
          </div>
        )}
      </div>
    </div>
  );
};

function UserIcon(props: any) {
  return (
    <svg {...props} xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}
