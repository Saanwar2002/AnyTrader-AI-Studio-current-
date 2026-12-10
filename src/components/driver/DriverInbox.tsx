import React, { useEffect, useMemo, useState, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  MessageSquare,
  Bell,
  Zap,
  ShieldAlert,
  CheckCircle2,
  Car,
  X,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Loader2,
} from "lucide-react";
import { cn } from "@/src/lib/utils";
import { PullToRefresh } from "../common/PullToRefresh";
import { useAuth } from "../AuthProvider";
import {
  db,
  collection,
  doc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  getDocs,
  updateDoc,
  deleteDoc,
  serverTimestamp,
} from "@/src/firebase";
import { toast } from "sonner";
import {
  categorizeDriverNotification,
  deriveDriverComplianceAlerts,
  type DriverInboxActionTab,
  type DriverInboxCategory,
} from "@/src/lib/driverOperationalHelpers";

type FilterType = "all" | "rides" | "alerts" | "anytrader";

interface InboxItem {
  id: string;
  source: "notification" | "compliance";
  notificationDocId?: string;
  type: DriverInboxCategory;
  title: string;
  desc: string;
  fullText: string;
  time: string;
  sortMs: number;
  unread: boolean;
  actionTab: DriverInboxActionTab;
  actionLabel: string | null;
  severity?: "expired" | "expiring" | "rejected";
}

function parseTimestampMs(raw: any): number {
  if (!raw) return 0;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw.toMillis === "function") return raw.toMillis();
  if (typeof raw.seconds === "number") return raw.seconds * 1000;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatRelativeTime(ms: number): string {
  if (!ms || ms <= 0) return "Now";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "Yesterday";
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function DoubleTapDeleteButton({
  onDelete,
  className,
  tooltipSide = "left",
}: {
  onDelete: () => void;
  className?: string;
  tooltipSide?: "left" | "right" | "top" | "bottom";
}) {
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    if (confirming) {
      timeout = setTimeout(() => {
        setConfirming(false);
      }, 3000);
    }
    return () => {
      if (timeout) clearTimeout(timeout);
    };
  }, [confirming]);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirming) {
      setConfirming(false);
      onDelete();
    } else {
      setConfirming(true);
    }
  };

  return (
    <div className={cn("relative flex items-center justify-center", className)}>
      <button
        type="button"
        onClick={handleClick}
        aria-label={confirming ? "Confirm delete notification" : "Delete notification"}
        className={cn(
          "w-10 h-10 flex items-center justify-center rounded-xl transition-all",
          confirming
            ? "bg-[#FF3B30] text-white scale-110 shadow-[0_0_15px_rgba(255,59,48,0.5)]"
            : "text-[#FF3B30] hover:bg-[#FF3B30]/10"
        )}
      >
        <Trash2 className="w-5 h-5" />
      </button>

      <AnimatePresence>
        {confirming && (
          <motion.div
            initial={{
              opacity: 0,
              scale: 0.9,
              x: tooltipSide === "left" ? 10 : tooltipSide === "right" ? -10 : 0,
              y: tooltipSide === "top" ? 10 : tooltipSide === "bottom" ? -10 : 0,
            }}
            animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
            exit={{ opacity: 0, scale: 0.9 }}
            className={cn(
              "absolute z-10 bg-[#FF3B30] text-white text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded shadow-lg whitespace-nowrap pointer-events-none",
              tooltipSide === "left" && "right-[calc(100%+8px)]",
              tooltipSide === "right" && "left-[calc(100%+8px)]",
              tooltipSide === "top" && "bottom-[calc(100%+8px)]",
              tooltipSide === "bottom" && "top-[calc(100%+8px)]"
            )}
          >
            Press Again
            <div
              className={cn(
                "absolute w-2 h-2 bg-[#FF3B30] rotate-45",
                tooltipSide === "left" && "-right-1 top-1/2 -translate-y-1/2",
                tooltipSide === "right" && "-left-1 top-1/2 -translate-y-1/2",
                tooltipSide === "top" && "-bottom-1 left-1/2 -translate-x-1/2",
                tooltipSide === "bottom" && "-top-1 left-1/2 -translate-x-1/2"
              )}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function DriverInbox({
  onClose,
  onNavigate,
}: {
  onClose?: () => void;
  onNavigate?: (tab: string) => void;
}) {
  const { user, profile } = useAuth();
  const [filter, setFilter] = useState<FilterType>("all");
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [rawNotifications, setRawNotifications] = useState<Array<Record<string, any>>>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user?.uid) {
      setRawNotifications([]);
      setLoading(false);
      return;
    }

    let fallbackUnsub: (() => void) | null = null;
    const primaryQuery = query(
      collection(db, "notifications"),
      where("userId", "==", user.uid),
      orderBy("createdAt", "desc"),
      limit(50)
    );

    const primaryUnsub = onSnapshot(
      primaryQuery,
      (snapshot) => {
        setRawNotifications(
          snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
        );
        setLoading(false);
      },
      (err: any) => {
        console.warn("[DriverInbox] Ordered notifications listener error, trying bounded fallback:", err?.code || err?.message);
        const fallbackQuery = query(
          collection(db, "notifications"),
          where("userId", "==", user.uid),
          limit(50)
        );
        fallbackUnsub = onSnapshot(
          fallbackQuery,
          (snap) => {
            const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            docs.sort((a: any, b: any) => parseTimestampMs(b.createdAt) - parseTimestampMs(a.createdAt));
            setRawNotifications(docs);
            setLoading(false);
          },
          (fallbackErr) => {
            console.error("[DriverInbox] Fallback notifications listener failed:", fallbackErr);
            setLoading(false);
          }
        );
      }
    );

    return () => {
      primaryUnsub();
      if (fallbackUnsub) fallbackUnsub();
    };
  }, [user?.uid]);

  const handleRefresh = useCallback(async () => {
    if (!user?.uid) return;
    try {
      const snap = await getDocs(
        query(collection(db, "notifications"), where("userId", "==", user.uid), limit(50))
      );
      const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      docs.sort((a: any, b: any) => parseTimestampMs(b.createdAt) - parseTimestampMs(a.createdAt));
      setRawNotifications(docs);
    } catch (err) {
      console.error("[DriverInbox] Refresh failed:", err);
      toast.error("Could not refresh inbox right now.");
    }
  }, [user?.uid]);

  const complianceAlerts = useMemo(
    () => deriveDriverComplianceAlerts(profile as Record<string, any> | null),
    [profile]
  );

  const messages: InboxItem[] = useMemo(() => {
    const complianceItems: InboxItem[] = complianceAlerts.map((alert, idx) => ({
      id: alert.id,
      source: "compliance",
      type: "alerts",
      title: alert.title,
      desc: alert.summary,
      fullText: alert.fullText,
      time: alert.severity === "expired" ? "Urgent" : alert.severity === "rejected" ? "Action" : "Compliance",
      sortMs: Number.MAX_SAFE_INTEGER - idx,
      unread: true,
      actionTab: "documents",
      actionLabel: alert.ctaLabel,
      severity: alert.severity,
    }));

    const notifItems: InboxItem[] = rawNotifications.map((n) => {
      const meta = categorizeDriverNotification(n);
      const createdMs = parseTimestampMs(n.createdAt ?? n.updatedAt);
      const title = String(n.title || "Notification").trim();
      const body = String(n.body || n.message || n.description || "").trim();
      const isRead = n.read === true || n.isRead === true;
      return {
        id: `notif_${n.id}`,
        source: "notification",
        notificationDocId: String(n.id),
        type: meta.category,
        title,
        desc: body || title,
        fullText: body || title,
        time: formatRelativeTime(createdMs),
        sortMs: createdMs,
        unread: !isRead,
        actionTab: meta.actionTab,
        actionLabel: meta.actionLabel,
      };
    });

    notifItems.sort((a, b) => b.sortMs - a.sortMs);
    return [...complianceItems, ...notifItems];
  }, [complianceAlerts, rawNotifications]);

  const filteredMessages = useMemo(
    () => messages.filter((m) => filter === "all" || m.type === filter),
    [messages, filter]
  );

  const selectedMessage = useMemo(
    () => messages.find((m) => m.id === selectedMessageId) || null,
    [messages, selectedMessageId]
  );

  const urgentComplianceAlert = complianceAlerts[0] || null;

  const handleOpenMessage = async (msg: InboxItem) => {
    setSelectedMessageId(msg.id);
    if (msg.source === "notification" && msg.notificationDocId && msg.unread) {
      try {
        await updateDoc(doc(db, "notifications", msg.notificationDocId), {
          read: true,
          isRead: true,
          readAt: serverTimestamp(),
        });
      } catch (err) {
        console.warn("[DriverInbox] Failed to mark notification read:", err);
      }
    }
  };

  const handleDelete = async (msg: InboxItem) => {
    if (msg.source !== "notification" || !msg.notificationDocId) return;
    try {
      await deleteDoc(doc(db, "notifications", msg.notificationDocId));
      if (selectedMessageId === msg.id) {
        setSelectedMessageId(null);
      }
      toast.success("Notification deleted");
    } catch (err) {
      console.error("[DriverInbox] Failed to delete notification:", err);
      toast.error("Unable to delete notification right now.");
    }
  };

  const renderVisualStyle = (msg: InboxItem) => {
    if (msg.source === "compliance") {
      return {
        Icon: ShieldAlert,
        color: msg.severity === "expiring" ? "text-[#FF9500]" : "text-[#FF3B30]",
        bg: msg.severity === "expiring" ? "bg-[#FF9500]/10" : "bg-[#FF3B30]/10",
      };
    }
    if (msg.type === "rides") {
      return { Icon: MessageSquare, color: "text-[#00D26A]", bg: "bg-[#00D26A]/10" };
    }
    if (msg.type === "anytrader") {
      return { Icon: Zap, color: "text-[#AF52DE]", bg: "bg-[#AF52DE]/10" };
    }
    return { Icon: Bell, color: "text-white", bg: "bg-[#252529]" };
  };

  return (
    <div className="flex-1 bg-[#0D0D0F] text-white relative font-sans min-h-0 flex flex-col items-stretch overflow-hidden">
      {!selectedMessage ? (
        <PullToRefresh onRefresh={handleRefresh} className="flex-1">
          <div className="flex-1 overflow-y-auto px-4 py-6 pb-24">
            {/* Header */}
            <div className="flex justify-between items-center mb-6">
              <div>
                <h1 className="text-2xl font-black tracking-tight">Inbox</h1>
                <p className="text-[11px] font-bold uppercase tracking-widest text-[#A1A1AA] mt-0.5">
                  Live Alerts & Notifications
                </p>
              </div>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close inbox"
                  className="w-8 h-8 flex items-center justify-center bg-[#1A1A1E] rounded-xl border border-white/20 text-[#A1A1AA] hover:text-white transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>

            {/* Filter Chips */}
            <div className="flex gap-2 mb-6 overflow-x-auto pb-2 scrollbar-hide">
              {(["all", "rides", "alerts", "anytrader"] as const).map((f) => {
                const hasUnread = messages.some((m) => (f === "all" || m.type === f) && m.unread);
                return (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilter(f)}
                    className={cn(
                      "px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider whitespace-nowrap transition-colors border relative",
                      filter === f
                        ? "bg-white text-[#0D0D0F] border-white"
                        : "bg-[#1A1A1E] text-[#E4E4E7] border-white/20 hover:border-white/40"
                    )}
                  >
                    {f}
                    {hasUnread && f !== "all" && (
                      <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#AF52DE] opacity-75" />
                        <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#AF52DE] border border-[#1A1A1E]" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Real Compliance Expiry / Rejection Callout (Only rendered when real doc requires action) */}
            <AnimatePresence>
              {urgentComplianceAlert && (filter === "all" || filter === "alerts") && (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, height: 0 }}
                  className="mb-4 bg-gradient-to-r from-[#FF3B30]/20 to-[#FF9500]/10 border border-white/20 rounded-2xl p-4 relative overflow-hidden"
                >
                  <div className="flex items-start gap-4 z-10 relative">
                    <div className="w-10 h-10 rounded-xl bg-[#FF3B30]/20 flex items-center justify-center shrink-0 border border-[#FF3B30]/40">
                      <ShieldAlert className="w-5 h-5 text-[#FF3B30]" />
                    </div>
                    <div>
                      <h3 className="font-black text-white leading-tight">
                        Action Required: {urgentComplianceAlert.title}
                      </h3>
                      <p className="text-xs text-white/80 mt-1 mb-3">
                        {urgentComplianceAlert.summary}
                      </p>
                      <button
                        type="button"
                        onClick={() => onNavigate?.("documents")}
                        className="bg-white text-black text-xs font-black uppercase tracking-widest px-4 py-2 rounded-xl shadow-lg border border-black active:scale-95 transition-all"
                      >
                        {urgentComplianceAlert.ctaLabel}
                      </button>
                    </div>
                  </div>
                  <Car className="absolute -bottom-4 -right-4 w-24 h-24 text-[#FF3B30] opacity-10 pointer-events-none" />
                </motion.div>
              )}
            </AnimatePresence>

            {/* Message List */}
            {loading ? (
              <div className="flex flex-col items-center justify-center py-12 text-[#A1A1AA]">
                <Loader2 className="w-7 h-7 animate-spin mb-3 text-[#00D26A]" />
                <p className="text-xs font-bold uppercase tracking-widest">Loading notifications...</p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredMessages.map((msg, idx) => {
                  const { Icon, color, bg } = renderVisualStyle(msg);
                  return (
                    <motion.div
                      key={msg.id}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: Math.min(idx * 0.03, 0.25) }}
                      onClick={() => handleOpenMessage(msg)}
                      className={cn(
                        "bg-[#1A1A1E] border border-white/20 rounded-2xl p-4 flex items-center gap-4 transition-colors cursor-pointer active:bg-[#252529]",
                        msg.unread ? "border-white/50" : ""
                      )}
                    >
                      <div className="relative">
                        <div className={cn("w-12 h-12 rounded-xl flex items-center justify-center shrink-0", bg)}>
                          <Icon className={cn("w-6 h-6", color)} />
                        </div>
                        {msg.unread && (
                          <span className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-[#FF3B30] rounded-full border-2 border-[#1A1A1E]" />
                        )}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex justify-between items-baseline mb-0.5">
                          <h3
                            className={cn(
                              "text-sm truncate font-bold",
                              msg.unread ? "text-white font-black" : "text-[#EBEBF5]"
                            )}
                          >
                            {msg.title}
                          </h3>
                          <span className="text-[10px] font-bold text-[#A1A1AA] shrink-0 ml-2 uppercase tracking-wider">
                            {msg.time}
                          </span>
                        </div>
                        <p className="text-xs text-[#E4E4E7] truncate">{msg.desc}</p>
                      </div>

                      {msg.source === "notification" ? (
                        <DoubleTapDeleteButton
                          onDelete={() => handleDelete(msg)}
                          tooltipSide="left"
                          className="shrink-0 ml-1"
                        />
                      ) : (
                        <ChevronRight className="w-5 h-5 text-[#A1A1AA] shrink-0 ml-1" />
                      )}
                    </motion.div>
                  );
                })}

                {filteredMessages.length === 0 && (
                  <div className="text-center py-12 bg-[#1A1A1E] border border-white/20 rounded-2xl px-6">
                    <CheckCircle2 className="w-12 h-12 text-[#00D26A] mx-auto mb-3 opacity-60" />
                    <p className="text-white font-bold">You're all caught up</p>
                    <p className="text-xs text-[#A1A1AA] mt-1">
                      Real trip updates, payout confirmations, and compliance reminders will appear here.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </PullToRefresh>
      ) : (
        <AnimatePresence>
          <motion.div
            key={selectedMessage.id}
            initial={{ opacity: 0, x: "100%" }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: "100%" }}
            transition={{ type: "spring", bounce: 0, duration: 0.3 }}
            className="absolute inset-0 z-50 bg-[#0D0D0F] flex flex-col pb-24"
          >
            {/* Message Header */}
            <div className="shrink-0 sticky top-0 bg-[#0D0D0F]/90 backdrop-blur-xl z-20 px-4 py-4 flex items-center justify-between border-b border-white/20">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => setSelectedMessageId(null)}
                  className="w-10 h-10 bg-[#1A1A1E] border border-white/20 rounded-xl flex items-center justify-center text-[#E4E4E7] active:text-white transition-colors group shrink-0"
                >
                  <ChevronLeft className="w-6 h-6 group-hover:-translate-x-0.5 transition-transform" />
                </button>
                <h1 className="text-lg font-black tracking-tight truncate">
                  {selectedMessage.title}
                </h1>
              </div>
              {selectedMessage.source === "notification" && (
                <DoubleTapDeleteButton
                  onDelete={() => handleDelete(selectedMessage)}
                  tooltipSide="bottom"
                />
              )}
            </div>

            {/* Message Content */}
            <div className="flex-1 overflow-y-auto px-4 py-6">
              {(() => {
                const { Icon, color, bg } = renderVisualStyle(selectedMessage);
                return (
                  <div className="flex items-center gap-3 mb-6">
                    <div className={cn("w-14 h-14 rounded-xl flex items-center justify-center shrink-0", bg)}>
                      <Icon className={cn("w-7 h-7", color)} />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-xl font-black text-white">{selectedMessage.title}</h2>
                      <p className="text-xs font-bold text-[#A1A1AA] uppercase tracking-wider mt-0.5">
                        {selectedMessage.time}
                      </p>
                    </div>
                  </div>
                );
              })()}

              <div className="bg-[#1A1A1E] p-5 rounded-2xl border border-white/20">
                <p className="text-sm text-[#E4E4E7] leading-relaxed whitespace-pre-wrap">
                  {selectedMessage.fullText}
                </p>
              </div>

              {selectedMessage.source === "notification" && selectedMessage.type === "rides" && (
                <p className="text-xs text-[#A1A1AA] mt-4 px-1">
                  To reply to an active passenger, use the live Ride Chat button inside your active trip card on the Driver Terminal.
                </p>
              )}
            </div>

            {/* Contextual Navigation Actions */}
            <div className="p-4 border-t border-white/20 bg-[#0D0D0F] shrink-0 space-y-2">
              {selectedMessage.actionTab && onNavigate ? (
                <button
                  type="button"
                  onClick={() => {
                    const targetTab = selectedMessage.actionTab!;
                    setSelectedMessageId(null);
                    onNavigate(targetTab);
                  }}
                  className="w-full py-4 rounded-xl bg-white text-black font-black uppercase tracking-widest text-sm border border-black active:scale-95 transition-all"
                >
                  {selectedMessage.actionLabel || "Open Section"}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setSelectedMessageId(null)}
                className="w-full py-3.5 rounded-xl bg-[#252529] hover:bg-[#333338] text-white font-black uppercase tracking-widest text-xs border border-white/20 transition-colors active:scale-95"
              >
                Back to Inbox
              </button>
            </div>
          </motion.div>
        </AnimatePresence>
      )}
    </div>
  );
}
