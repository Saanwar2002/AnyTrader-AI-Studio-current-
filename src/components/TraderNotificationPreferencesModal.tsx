import React, { useEffect, useState } from "react";
import {
  Bell,
  Clock,
  ShieldAlert,
  Volume2,
  VolumeX,
  MapPin,
  Check,
  X,
  Smartphone,
  Send,
} from "lucide-react";
import { motion } from "motion/react";
import { cn } from "@/src/lib/utils";
import {
  TraderMatchNotificationSettings,
  DEFAULT_NOTIFICATION_SETTINGS,
  MatchNotificationSchedule,
  triggerDeviceNotification,
} from "@/src/services/traderNotificationEngine";
import { extractTraderCategories } from "@/src/lib/unifiedJobMatching";
import { db, doc, updateDoc } from "@/src/firebase";
import { toast } from "sonner";
import { useAuth } from "./AuthProvider";
import { useDialogA11y } from "@/src/lib/useDialogA11y";
import { enableWebPushNotifications } from "@/src/lib/pushNotifications";
import {
  ALLOWED_MATCH_RADII,
  normalizeMatchNotificationSettings,
} from "@/src/lib/notificationPreferencesHelpers";

interface TraderNotificationPreferencesModalProps {
  isOpen: boolean;
  onClose: () => void;
  traderProfile: any;
  onSaved?: (updatedSettings: TraderMatchNotificationSettings) => void;
}

export const TraderNotificationPreferencesModal: React.FC<TraderNotificationPreferencesModalProps> = ({
  isOpen,
  onClose,
  traderProfile,
  onSaved,
}) => {
  const { user } = useAuth();
  const resolvedUid = user?.uid || traderProfile?.uid || "";

  const currentSettings: TraderMatchNotificationSettings = {
    ...DEFAULT_NOTIFICATION_SETTINGS,
    ...(traderProfile?.matchNotificationSettings || {}),
  };

  const [schedule, setSchedule] = useState<MatchNotificationSchedule>(currentSettings.schedule);
  const [radiusMiles, setRadiusMiles] = useState<number>(currentSettings.radiusMiles || 25);
  const [bypassEmergency, setBypassEmergency] = useState<boolean>(
    currentSettings.bypassEmergency ?? true
  );
  const [soundEnabled, setSoundEnabled] = useState<boolean>(currentSettings.soundEnabled ?? true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [enablingPush, setEnablingPush] = useState(false);
  const [permissionStatus, setPermissionStatus] = useState<NotificationPermission>(
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "default"
  );

  const dialogRef = useDialogA11y<HTMLDivElement>(isOpen, onClose, saving);

  // Sync local form state whenever modal opens or profile settings update remotely
  useEffect(() => {
    if (!isOpen) return;
    const fresh: TraderMatchNotificationSettings = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      ...(traderProfile?.matchNotificationSettings || {}),
    };
    setSchedule(fresh.schedule);
    setRadiusMiles(fresh.radiusMiles || 25);
    setBypassEmergency(fresh.bypassEmergency ?? true);
    setSoundEnabled(fresh.soundEnabled ?? true);
    if (typeof window !== "undefined" && "Notification" in window) {
      setPermissionStatus(Notification.permission);
    }
  }, [isOpen, traderProfile?.matchNotificationSettings]);

  if (!isOpen) return null;

  const registeredCategories = extractTraderCategories(traderProfile || {});

  const requestPermissionIfNeeded = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    setEnablingPush(true);
    try {
      if (resolvedUid) {
        const regResult = await enableWebPushNotifications(resolvedUid);
        if (typeof Notification !== "undefined") {
          setPermissionStatus(Notification.permission);
        }
        if (regResult.enabled) {
          toast.success("Push notifications enabled and synced with this device.");
          return;
        }
        if (regResult.status === "denied") {
          toast.error("Notifications are blocked in your browser/device settings.");
          return;
        }
        if (regResult.status === "ios_needs_install") {
          toast.info("Install AnyTrader to your iPhone Home Screen to enable lock-screen push alerts.");
          return;
        }
      }

      // Fallback when VAPID key is unconfigured in local dev so local test alerts can still run
      const res = await Notification.requestPermission();
      setPermissionStatus(res);
      if (res === "granted") {
        toast.success("Device notification permission granted.");
      } else if (res === "denied") {
        toast.error("Notifications are blocked in your browser/device settings.");
      }
    } catch (e) {
      console.warn("Notification request error:", e);
    } finally {
      setEnablingPush(false);
    }
  };

  const handleSave = async () => {
    if (!resolvedUid) {
      toast.error("Sign in required to save notification preferences.");
      return;
    }
    setSaving(true);
    const existing = traderProfile?.matchNotificationSettings || {};
    const updated: TraderMatchNotificationSettings = normalizeMatchNotificationSettings(
      {
        schedule,
        radiusMiles,
        bypassEmergency,
        soundEnabled,
      },
      existing
    );

    try {
      await updateDoc(doc(db, "users", resolvedUid), {
        matchNotificationSettings: updated,
      });
      toast.success("Notification preferences saved!");
      if (onSaved) onSaved(updated);
      onClose();
    } catch (e: any) {
      console.error("Error saving notification settings:", e);
      toast.error("Failed to save settings: " + (e?.message || "Unknown error"));
    } finally {
      setSaving(false);
    }
  };

  const handleSendTestNotification = async () => {
    setTesting(true);
    try {
      await requestPermissionIfNeeded();

      const isSilent = schedule === "silent_in_app_only" || !soundEnabled;
      const sampleCategory = registeredCategories[0] || "Local Trade";
      const title = `🔔 AnyTrader: Sample Match Alert (${radiusMiles}mi)`;
      const body = `New ${sampleCategory} request posted within ${radiusMiles} miles of your coverage area. Tap to view Job Feed.`;

      const sent = await triggerDeviceNotification({
        title,
        body,
        tag: "test-match-notification",
        silent: isSilent,
        data: { url: "/job-feed" },
      });

      if (sent) {
        toast.success("Test notification delivered to your device banner!");
      } else {
        toast.info("In-app test notification triggered (enable OS permissions for phone bar banner).");
      }
    } finally {
      setTesting(false);
    }
  };

  const scheduleOptions = [
    {
      id: "every_5_hours" as MatchNotificationSchedule,
      title: "Every 5 Hours (Periodic Digest)",
      description:
        "Smart background summary of all newly matched jobs in your trade & radius every 5 hours.",
      badge: "Recommended",
      badgeColor: "bg-blue-100 text-black border-black",
    },
    {
      id: "morning_8am" as MatchNotificationSchedule,
      title: "Morning Digest (8:00 AM)",
      description:
        "Receive a concentrated morning notification with jobs posted overnight before starting your day.",
      badge: "8:00 AM",
      badgeColor: "bg-amber-100 text-black border-black",
    },
    {
      id: "afternoon_2pm" as MatchNotificationSchedule,
      title: "Afternoon Digest (2:00 PM)",
      description:
        "Mid-day summary of fresh customer requests, afternoon bookings, and next-day scheduled quotes.",
      badge: "2:00 PM",
      badgeColor: "bg-emerald-100 text-black border-black",
    },
    {
      id: "silent_in_app_only" as MatchNotificationSchedule,
      title: "Don't Send Push (Silent In-App Only)",
      description:
        "No phone pop-ups or sounds. Matched jobs will still be highlighted inside your in-app ALERTS hub & dashboard.",
      badge: "Silent Mode",
      badgeColor: "bg-slate-200 text-black border-black",
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/70 backdrop-blur-sm overflow-y-auto animate-fadeIn"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="match-notif-modal-title"
        tabIndex={-1}
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="bg-white rounded-[2rem] border border-black shadow-2xl max-w-lg w-full overflow-hidden my-auto focus:outline-none"
      >
        {/* Header */}
        <div className="bg-[#002B5C] text-white p-5 sm:p-6 relative border-b border-black">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center text-amber-300 shrink-0 shadow-inner">
                <Bell className="w-5 h-5 stroke-[2.5]" />
              </div>
              <div>
                <h3
                  id="match-notif-modal-title"
                  className="text-base sm:text-lg font-black leading-tight text-white"
                >
                  Match Notification Timing
                </h3>
                <p className="text-xs text-blue-200 font-medium">
                  Background job alerts for your exact trades & radius
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              aria-label="Close notification timing modal"
              className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors border border-white/20 shrink-0 cursor-pointer disabled:opacity-50"
            >
              <X className="w-4 h-4 stroke-[2.5]" />
            </button>
          </div>

          {/* OS Permission Banner if default or denied */}
          {permissionStatus !== "granted" && (
            <div className="mt-4 p-3 bg-white/10 rounded-xl border border-white/20 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-amber-200 font-semibold">
                <Smartphone className="w-4 h-4 shrink-0 text-amber-300" />
                <span>Device notifications not yet authorized</span>
              </div>
              <button
                type="button"
                onClick={requestPermissionIfNeeded}
                disabled={enablingPush}
                className="px-3 py-1 bg-amber-400 hover:bg-amber-300 text-black text-[11px] font-black uppercase tracking-wider rounded-lg transition-all shrink-0 cursor-pointer disabled:opacity-60"
              >
                {enablingPush ? "Enabling..." : "Enable"}
              </button>
            </div>
          )}
        </div>

        {/* Modal Body */}
        <div className="p-5 sm:p-6 space-y-6 max-h-[70vh] overflow-y-auto">
          {/* Section 1: Timing Options */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-black uppercase tracking-wider flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-blue-600" />
                Notification Schedule
              </span>
              <span className="text-[10px] text-black font-bold">Pick 1 of 4 options</span>
            </div>

            <div className="space-y-2.5" role="radiogroup" aria-label="Notification Schedule">
              {scheduleOptions.map((opt) => {
                const isSelected = schedule === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => setSchedule(opt.id)}
                    className={cn(
                      "w-full p-3.5 rounded-2xl border transition-all cursor-pointer text-left flex items-start gap-3 relative",
                      isSelected
                        ? "bg-blue-50/70 border-black ring-2 ring-blue-600 shadow-sm"
                        : "bg-slate-50 border-black hover:bg-slate-100"
                    )}
                  >
                    <div
                      className={cn(
                        "w-5 h-5 rounded-full border border-black flex items-center justify-center shrink-0 mt-0.5",
                        isSelected ? "bg-blue-600 text-white" : "bg-white"
                      )}
                    >
                      {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                    </div>

                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-black text-black">{opt.title}</span>
                        <span
                          className={cn(
                            "text-[9px] font-black px-2 py-0.5 rounded-md border",
                            opt.badgeColor
                          )}
                        >
                          {opt.badge}
                        </span>
                      </div>
                      <p className="text-[11px] text-black font-medium leading-relaxed">
                        {opt.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Section 2: Matching Radius Selector */}
          <div className="space-y-3 pt-4 border-t border-black">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-black uppercase tracking-wider flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-red-600" />
                Coverage Radius
              </span>
              <span className="text-xs font-black text-black bg-blue-50 px-2.5 py-0.5 rounded-md border border-black">
                {radiusMiles} Miles
              </span>
            </div>

            <div className="grid grid-cols-5 gap-2">
              {ALLOWED_MATCH_RADII.map((miles) => (
                <button
                  key={miles}
                  type="button"
                  onClick={() => setRadiusMiles(miles)}
                  className={cn(
                    "py-2 rounded-xl text-xs font-black border transition-all cursor-pointer",
                    radiusMiles === miles
                      ? "bg-black text-white border-black shadow-md scale-105"
                      : "bg-slate-50 text-black border-black hover:bg-slate-100"
                  )}
                >
                  {miles} mi
                </button>
              ))}
            </div>
            <p className="text-[10px] text-black font-medium">
              Only notify jobs posted within <strong className="text-black">{radiusMiles} miles</strong> of your registered postcode/location.
            </p>
          </div>

          {/* Section 3: Emergency Bypass & Sound Toggles */}
          <div className="pt-4 border-t border-black space-y-3">
            <div className="flex items-center justify-between p-3.5 bg-amber-50/80 rounded-2xl border border-black">
              <div className="flex items-center gap-3 pr-2">
                <div className="w-9 h-9 rounded-xl bg-amber-500 text-black flex items-center justify-center border border-black shrink-0 font-black">
                  ⚡
                </div>
                <div>
                  <h4 className="text-xs font-black text-black">Bypass for Emergency Leads</h4>
                  <p className="text-[10px] text-black font-medium leading-tight mt-0.5">
                    Deliver urgent plumbing bursts, boiler breakdowns & roof leaks immediately without waiting for periodic timers or Quiet Hours.
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-label="Toggle Emergency Lead Bypass"
                aria-checked={bypassEmergency}
                onClick={() => setBypassEmergency(!bypassEmergency)}
                className={cn(
                  "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-black transition-colors duration-200 ease-in-out focus:outline-none",
                  bypassEmergency ? "bg-amber-500" : "bg-slate-200"
                )}
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-md border border-black transition duration-200 ease-in-out",
                    bypassEmergency ? "translate-x-6" : "translate-x-1"
                  )}
                />
              </button>
            </div>

            {/* Notification Sound Toggle */}
            <div className="flex items-center justify-between p-3.5 bg-slate-50 rounded-2xl border border-black">
              <div className="flex items-center gap-3 pr-2">
                <div className="w-9 h-9 rounded-xl bg-white text-black flex items-center justify-center border border-black shrink-0">
                  {soundEnabled && schedule !== "silent_in_app_only" ? (
                    <Volume2 className="w-4 h-4 text-blue-600" />
                  ) : (
                    <VolumeX className="w-4 h-4 text-slate-600" />
                  )}
                </div>
                <div>
                  <h4 className="text-xs font-black text-black">Alert Sound & Vibration</h4>
                  <p className="text-[10px] text-black font-medium leading-tight mt-0.5">
                    {schedule === "silent_in_app_only"
                      ? "Automatically muted while Silent Mode is selected."
                      : "Play notification sound & vibration when matched job alerts arrive."}
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-label="Toggle Alert Sound and Vibration"
                disabled={schedule === "silent_in_app_only"}
                aria-checked={schedule !== "silent_in_app_only" && soundEnabled}
                onClick={() => setSoundEnabled(!soundEnabled)}
                className={cn(
                  "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-black transition-colors duration-200 ease-in-out focus:outline-none disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed",
                  schedule !== "silent_in_app_only" && soundEnabled ? "bg-blue-600" : "bg-slate-200"
                )}
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-md border border-black transition duration-200 ease-in-out",
                    schedule !== "silent_in_app_only" && soundEnabled ? "translate-x-6" : "translate-x-1"
                  )}
                />
              </button>
            </div>
          </div>

          {/* Section 4: Exact Trade Matching Assurance Note */}
          <div className="p-3 bg-blue-50/80 rounded-xl border border-black flex items-start gap-2.5 text-xs text-black font-medium">
            <ShieldAlert className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
            <p className="leading-snug">
              <strong className="font-black text-black">Strict Trade Matching:</strong> Notifications only trigger for your registered trades ({registeredCategories.slice(0, 3).join(", ") || "General Trade"}) and never repeat alerts for jobs you already quoted or dismissed.
            </p>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="p-4 sm:p-5 bg-slate-50 border-t border-black flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleSendTestNotification}
            disabled={testing || enablingPush}
            className="px-3.5 py-2.5 bg-white border border-black rounded-xl text-xs font-black text-black hover:bg-slate-100 active:scale-95 transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{testing ? "Testing..." : "Test Notification"}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2.5 bg-white border border-black rounded-xl text-xs font-black text-black hover:bg-slate-100 transition-all cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-black border border-black shadow-md active:scale-95 transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Preferences"}
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
export default TraderNotificationPreferencesModal;
