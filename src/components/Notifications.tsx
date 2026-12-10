import React, { useEffect, useState } from "react";
import {
  db,
  collection,
  query,
  where,
  orderBy,
  onSnapshot,
  updateDoc,
  doc,
  deleteDoc,
  handleFirestoreError,
  OperationType,
} from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { motion, AnimatePresence } from "motion/react";
import {
  Bell,
  MessageSquare,
  FileText,
  Info,
  Check,
  Loader2,
  Clock,
  X,
  Calendar,
  ArrowRight,
  Sparkles,
  ShieldCheck,
  CreditCard,
  Building,
  Settings,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { cn } from "@/src/lib/utils";
import { isTradeProviderAccount } from "@/src/lib/accountRoles";
import { sanitizeNotificationTargetRoute } from "@/src/lib/notificationPreferencesHelpers";
import TraderNotificationPreferencesModal from "./TraderNotificationPreferencesModal";
import { OfflineAlertsCard } from "./shared/OfflineAlertsCard";

export default function Notifications() {
  const { user, profile } = useAuth();
  const [notifications, setNotifications] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<"all" | "unread">("all");
  const [showPreferencesModal, setShowPreferencesModal] = useState(false);
  const [isMarkingAllRead, setIsMarkingAllRead] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    if (!user) {
      setNotifications([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const q = query(
      collection(db, "notifications"),
      where("userId", "==", user.uid),
      orderBy("createdAt", "desc")
    );

    let visibilityTimer: number | null = null;
    const applyVisibleSnapshot = (allNotifs: any[]) => {
      const nowMs = Date.now();
      let earliestFutureMs: number | null = null;

      const visibleNotifs = allNotifs.filter((n: any) => {
        if (!n.visibleAt) return true;
        const visibleAt = n.visibleAt.toDate ? n.visibleAt.toDate() : new Date(n.visibleAt);
        const visibleMs = visibleAt.getTime();
        if (Number.isNaN(visibleMs) || visibleMs <= nowMs) {
          return true;
        }
        if (earliestFutureMs === null || visibleMs < earliestFutureMs) {
          earliestFutureMs = visibleMs;
        }
        return false;
      });

      setNotifications(visibleNotifs);
      setError(null);
      setLoading(false);

      if (visibilityTimer !== null) {
        window.clearTimeout(visibilityTimer);
        visibilityTimer = null;
      }
      if (earliestFutureMs !== null) {
        const delayMs = Math.min(Math.max(500, earliestFutureMs - Date.now() + 250), 2147483000);
        visibilityTimer = window.setTimeout(() => {
          applyVisibleSnapshot(allNotifs);
        }, delayMs);
      }
    };

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const allNotifs = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        applyVisibleSnapshot(allNotifs);
      },
      (err) => {
        console.error(err);
        try {
          handleFirestoreError(err, OperationType.LIST, "notifications");
        } catch (e: any) {
          setError(e.message);
        }
        setLoading(false);
      }
    );

    return () => {
      if (visibilityTimer !== null) {
        window.clearTimeout(visibilityTimer);
      }
      unsubscribe();
    };
  }, [user?.uid]);

  const markAsRead = async (id: string) => {
    try {
      await updateDoc(doc(db, "notifications", id), {
        read: true,
        isRead: true,
        readAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error("Error marking notification as read:", err);
      toast.error("Could not update notification status.");
    }
  };

  const markAllAsRead = async () => {
    const unread = notifications.filter((n) => !n.read);
    if (unread.length === 0 || isMarkingAllRead) return;
    setIsMarkingAllRead(true);
    try {
      const nowIso = new Date().toISOString();
      await Promise.all(
        unread.map((n) =>
          updateDoc(doc(db, "notifications", n.id), {
            read: true,
            isRead: true,
            readAt: nowIso,
          })
        )
      );
      toast.success(`Marked ${unread.length} notification${unread.length === 1 ? "" : "s"} as read.`);
    } catch (err) {
      console.error("Error marking all notifications as read:", err);
      toast.error("Could not mark all notifications as read.");
    } finally {
      setIsMarkingAllRead(false);
    }
  };

  const formatNotificationTimestamp = (raw: any): string => {
    if (!raw) return "Just now";
    const parsed =
      typeof raw?.toDate === "function"
        ? raw.toDate()
        : typeof raw?.seconds === "number"
          ? new Date(raw.seconds * 1000)
          : new Date(raw);
    if (!(parsed instanceof Date) || Number.isNaN(parsed.getTime())) {
      return "Just now";
    }
    const now = new Date();
    const isSameDay =
      parsed.getFullYear() === now.getFullYear() &&
      parsed.getMonth() === now.getMonth() &&
      parsed.getDate() === now.getDate();
    if (isSameDay) {
      return parsed.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    return parsed.toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const deleteNotification = async (id: string) => {
    try {
      await deleteDoc(doc(db, "notifications", id));
    } catch (err: any) {
      console.error("Error deleting notification:", err);
      toast.error(err?.message || "Could not delete notification.");
    }
  };

  const resolveNotificationRoute = (notification: any): string => {
    // 1. Direct path properties on notification document (strictly sanitized against open redirect / javascript: URIs)
    const directPath =
      notification.actionPath ||
      notification.link ||
      notification.actionUrl ||
      notification.url ||
      notification.targetUrl ||
      notification.path;
    if (directPath && typeof directPath === "string" && directPath.trim().length > 0) {
      const normalizedPath = directPath.trim().replace(/^\/jobs\//i, "/job/");
      return sanitizeNotificationTargetRoute(normalizedPath, "/notifications");
    }

    // 2. ID based routing
    if (notification.jobId) return `/job/${encodeURIComponent(String(notification.jobId))}`;
    if (notification.conversationId) {
      return `/chat/${encodeURIComponent(String(notification.conversationId))}`;
    }
    if (notification.chatId) return `/chat/${encodeURIComponent(String(notification.chatId))}`;
    if (notification.bookingId) return `/job/${encodeURIComponent(String(notification.bookingId))}`;
    if (notification.propertyId) return `/profile#property-passport`;

    // 3. Smart title / content matching
    const title = (notification.title || "").toLowerCase();
    const message = (notification.message || "").toLowerCase();
    const type = (notification.type || "").toLowerCase();

    // Profile Optimization / AI Coach / Match Score
    if (
      type === "profile_optimization" ||
      title.includes("profile") ||
      title.includes("coach") ||
      title.includes("match score") ||
      message.includes("profile") ||
      message.includes("match score")
    ) {
      if (title.includes("verification") || message.includes("verification") || title.includes("id")) {
        return "/profile#verification";
      }
      return "/profile#ai-profile-optimizer";
    }

    // Verification / CSCS / Trust Credentials
    if (title.includes("verification") || title.includes("cscs") || message.includes("verification")) {
      return "/profile#verification";
    }

    // Quotes / Bids / Jobs / Leads
    if (
      type === "quote" ||
      type === "bid" ||
      type === "lead" ||
      title.includes("quote") ||
      title.includes("bid") ||
      title.includes("job") ||
      title.includes("lead") ||
      message.includes("quote") ||
      message.includes("job")
    ) {
      if (type === "lead" || title.includes("lead") || title.includes("match")) {
        return "/job-feed";
      }
      return "/my-jobs";
    }

    // Messages / Chat
    if (
      type === "message" ||
      title.includes("message") ||
      title.includes("chat") ||
      message.includes("message")
    ) {
      return "/messages";
    }

    // Invoices / Financials / Payments
    if (
      title.includes("invoice") ||
      title.includes("payment") ||
      title.includes("payout") ||
      title.includes("earning") ||
      title.includes("tax") ||
      message.includes("payment")
    ) {
      return "/billing";
    }

    // Property Passport / CP12 / EICR
    if (
      title.includes("property") ||
      title.includes("passport") ||
      title.includes("cp12") ||
      title.includes("eicr") ||
      message.includes("property")
    ) {
      return "/profile#property-passport";
    }

    // Taxi / Delivery
    if (title.includes("taxi") || title.includes("ride") || title.includes("driver")) {
      return "/find-trades";
    }

    return "/profile";
  };

  const getActionButtonDetails = (notification: any, targetRoute: string) => {
    const title = (notification.title || "").toLowerCase();
    const type = (notification.type || "").toLowerCase();

    if (
      targetRoute.includes("#ai-profile-optimizer") ||
      type === "profile_optimization" ||
      title.includes("coach")
    ) {
      return {
        label: "View Optimization Coach",
        icon: <Sparkles className="w-4 h-4 text-amber-300 stroke-[2.5]" />,
      };
    }
    if (targetRoute.includes("#verification") || title.includes("verification")) {
      return { label: "View Verification", icon: <ShieldCheck className="w-4 h-4 stroke-[2.5]" /> };
    }
    if (
      targetRoute.includes("job") ||
      targetRoute.includes("my-jobs") ||
      targetRoute.includes("my-quotes") ||
      type === "quote" ||
      title.includes("quote")
    ) {
      return { label: "View Job & Quotes", icon: <FileText className="w-4 h-4 stroke-[2.5]" /> };
    }
    if (targetRoute.includes("messages") || targetRoute.includes("/chat/") || type === "message") {
      return { label: "Open Messages", icon: <MessageSquare className="w-4 h-4 stroke-[2.5]" /> };
    }
    if (
      targetRoute.includes("billing") ||
      targetRoute.includes("financials") ||
      title.includes("invoice") ||
      title.includes("payment")
    ) {
      return {
        label: "View Billing & Payments",
        icon: <CreditCard className="w-4 h-4 stroke-[2.5]" />,
      };
    }
    if (targetRoute.includes("#property-passport") || title.includes("property")) {
      return { label: "Open Property Passport", icon: <Building className="w-4 h-4 stroke-[2.5]" /> };
    }

    return { label: "View Section & Take Action", icon: <ArrowRight className="w-4 h-4 stroke-[2.5]" /> };
  };

  const handleNotificationCardClick = async (notification: any) => {
    if (!notification.read) {
      await markAsRead(notification.id);
    }
    const route = resolveNotificationRoute(notification);
    navigate(route);

    // If target route has a hash and we are navigating to /profile, scroll to section smoothly
    if (route.includes("#")) {
      const hash = route.split("#")[1];
      setTimeout(() => {
        const el = document.getElementById(hash);
        if (el) {
          el.scrollIntoView({ behavior: "smooth" });
        }
      }, 150);
    }
  };

  const handleCloseBack = () => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      navigate(-1);
    } else {
      navigate("/dashboard");
    }
  };

  const getIcon = (type: string) => {
    switch (type) {
      case "quote":
        return <FileText className="w-5 h-5 text-blue-600" />;
      case "message":
        return <MessageSquare className="w-5 h-5 text-green-600" />;
      case "status":
        return <Check className="w-5 h-5 text-amber-600" />;
      case "scheduled_repair_reminder":
        return <Calendar className="w-5 h-5 text-blue-600" />;
      case "profile_optimization":
        return <Sparkles className="w-5 h-5 text-amber-500" />;
      default:
        return <Info className="w-5 h-5 text-black" />;
    }
  };

  const unreadCount = notifications.filter((n) => !n.read).length;
  const displayedNotifications =
    filterTab === "unread" ? notifications.filter((n) => !n.read) : notifications;
  const canConfigureTraderMatchTiming = isTradeProviderAccount(profile);

  if (loading) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 className="animate-spin text-black" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6 pb-12">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h1 className="text-2xl font-black text-black">Notifications</h1>
        <div className="flex items-center gap-2 sm:gap-3 text-sm font-extrabold text-black flex-wrap justify-end">
          <span className="bg-slate-100 border border-black px-3 py-1 rounded-xl">
            {unreadCount} Unread
          </span>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={markAllAsRead}
              disabled={isMarkingAllRead}
              className="px-3 py-1.5 rounded-xl bg-white border border-black hover:bg-slate-100 text-xs font-black text-black transition-all active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              {isMarkingAllRead ? "Marking..." : "Mark all read"}
            </button>
          )}

          {canConfigureTraderMatchTiming && (
            <button
              type="button"
              onClick={() => setShowPreferencesModal(true)}
              className="w-10 h-10 rounded-xl bg-slate-100 border border-black hover:bg-slate-200 flex items-center justify-center text-black hover:text-blue-600 transition-all active:scale-95 shadow-xs cursor-pointer"
              title="Job Match Notification Timing & Settings"
              aria-label="Job Match Notification Timing and Settings"
            >
              <Settings className="w-5 h-5 stroke-[2.5]" />
            </button>
          )}

          <button
            type="button"
            onClick={handleCloseBack}
            className="w-10 h-10 rounded-xl bg-slate-100 border border-black hover:bg-slate-200 flex items-center justify-center text-black hover:text-blue-600 transition-colors cursor-pointer"
            title="Close"
            aria-label="Close notifications"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-50 border border-black rounded-xl text-black text-sm font-black">
          {error}
        </div>
      )}

      <OfflineAlertsCard variant="full" />

      {/* Filter Tabs */}
      {notifications.length > 0 && (
        <div className="flex items-center gap-2" role="tablist" aria-label="Filter notifications">
          <button
            type="button"
            role="tab"
            aria-selected={filterTab === "all"}
            onClick={() => setFilterTab("all")}
            className={cn(
              "px-3.5 py-1.5 rounded-xl border border-black text-xs font-black transition-colors cursor-pointer",
              filterTab === "all"
                ? "bg-black text-white"
                : "bg-white text-black hover:bg-slate-100"
            )}
          >
            All ({notifications.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filterTab === "unread"}
            onClick={() => setFilterTab("unread")}
            className={cn(
              "px-3.5 py-1.5 rounded-xl border border-black text-xs font-black transition-colors cursor-pointer",
              filterTab === "unread"
                ? "bg-black text-white"
                : "bg-white text-black hover:bg-slate-100"
            )}
          >
            Unread ({unreadCount})
          </button>
        </div>
      )}

      <div className="space-y-3">
        <AnimatePresence mode="popLayout">
          {displayedNotifications.length === 0 ? (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="bg-white p-12 rounded-2xl border border-black text-center space-y-4 shadow-sm"
            >
              <div className="w-16 h-16 bg-slate-100 border border-black rounded-2xl flex items-center justify-center mx-auto text-black">
                <Bell className="w-8 h-8 text-black" />
              </div>
              <p className="text-black font-extrabold text-base">
                {filterTab === "unread" && notifications.length > 0
                  ? "All caught up — no unread notifications."
                  : "No notifications yet."}
              </p>
            </motion.div>
          ) : (
            displayedNotifications.map((notification) => {
              const targetRoute = resolveNotificationRoute(notification);
              const actionDetails = getActionButtonDetails(notification, targetRoute);

              return (
                <motion.div
                  key={notification.id}
                  layout
                  initial={{ opacity: 0, x: -20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 20 }}
                  onClick={() => handleNotificationCardClick(notification)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleNotificationCardClick(notification);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  className={cn(
                    "bg-white p-4 rounded-2xl border border-black transition-all flex gap-4 items-start group shadow-sm cursor-pointer hover:border-blue-600 hover:shadow-md hover:scale-[1.005] active:scale-[0.995]",
                    notification.read ? "bg-slate-50/90" : "bg-blue-50/50"
                  )}
                >
                  <div
                    className={cn(
                      "w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border border-black",
                      notification.read ? "bg-white" : "bg-blue-100"
                    )}
                  >
                    {getIcon(notification.type)}
                  </div>

                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-black text-black text-base truncate leading-snug group-hover:text-blue-600 transition-colors">
                        {notification.title}
                      </h3>
                      <span className="text-xs text-black font-extrabold flex items-center gap-1 shrink-0 bg-slate-100 border border-black px-2 py-0.5 rounded-md">
                        <Clock className="w-3.5 h-3.5 text-black stroke-[2.5]" />
                        {formatNotificationTimestamp(notification.createdAt)}
                      </span>
                    </div>
                    <p className="text-sm text-black font-bold leading-normal">
                      {notification.message}
                    </p>

                    <div className="flex items-center gap-3 pt-2.5 flex-wrap">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleNotificationCardClick(notification);
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-black rounded-xl border border-black shadow-md transition-all hover:scale-[1.02] active:scale-95 cursor-pointer shrink-0"
                      >
                        {actionDetails.icon}
                        <span>{actionDetails.label}</span>
                      </button>

                      {!notification.read && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            markAsRead(notification.id);
                          }}
                          className="text-xs font-black text-black hover:text-blue-700 underline underline-offset-2 cursor-pointer"
                        >
                          Mark as read
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0 flex items-center h-full">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteNotification(notification.id);
                      }}
                      className="p-2 text-black hover:text-red-700 hover:bg-red-50 rounded-xl transition-colors border border-transparent hover:border-black cursor-pointer"
                      title="Delete notification"
                      aria-label="Delete notification"
                    >
                      <X className="w-4 h-4 stroke-[2.5]" />
                    </button>
                  </div>
                </motion.div>
              );
            })
          )}
        </AnimatePresence>
      </div>

      {/* Trader Notification Timing & Radius Preferences Modal */}
      {canConfigureTraderMatchTiming && (
        <TraderNotificationPreferencesModal
          isOpen={showPreferencesModal}
          onClose={() => setShowPreferencesModal(false)}
          traderProfile={profile}
        />
      )}
    </div>
  );
}
