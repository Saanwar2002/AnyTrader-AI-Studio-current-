import React from "react";
import {
  Zap,
  Moon,
  Bell,
  Mail,
  ChevronDown,
  Sliders,
  Clock,
  AlertTriangle,
} from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/src/lib/utils";
import { MatchNotificationSchedule } from "@/src/services/traderNotificationEngine";
import { RecurringContractsCard } from "./RecurringContractsCard";
import type { RecurringAction } from "@/src/lib/recurringContractsHelpers";
import {
  isQuietHoursActiveNow,
  isQuietHoursWindowDegenerate,
} from "@/src/lib/notificationPreferencesHelpers";

const TIME_OPTIONS = Array.from({ length: 24 }, (_, i) => {
  const hour = i.toString().padStart(2, "0");
  return `${hour}:00`;
});

interface GrowthNotificationsCardProps {
  isBusinessProfile: boolean;
  isBannerAdsEnabled: boolean;
  traderProfile?: any;
  onOpenTimingModal?: () => void;
  // Notifications
  notificationSettings: {
    quietHoursEnabled: boolean;
    quietHoursStart: string;
    quietHoursEnd: string;
    pushEnabled: boolean;
    emailEnabled: boolean;
  };
  setNotificationSettings: React.Dispatch<React.SetStateAction<any>>;
  handleSaveNotifications: (newSettings: any) => void;
  isSavingNotifications?: boolean;
  // Recurring
  loadingRecurring: boolean;
  recurringSchedules: any[];
  currentUserId?: string;
  userRole?: string;
  updatingRecurringId?: string | null;
  handleUpdateRecurringStatus: (scheduleId: string, action: RecurringAction, title: string) => void;
}

export const GrowthNotificationsCard: React.FC<GrowthNotificationsCardProps> = ({
  isBusinessProfile,
  isBannerAdsEnabled,
  traderProfile,
  onOpenTimingModal,
  notificationSettings,
  setNotificationSettings,
  handleSaveNotifications,
  isSavingNotifications = false,
  loadingRecurring,
  recurringSchedules,
  currentUserId,
  updatingRecurringId,
  handleUpdateRecurringStatus,
}) => {
  const matchSettings = traderProfile?.matchNotificationSettings || {
    schedule: "every_5_hours" as MatchNotificationSchedule,
    radiusMiles: 25,
    bypassEmergency: true,
  };

  const quietStart = notificationSettings.quietHoursStart || "22:00";
  const quietEnd = notificationSettings.quietHoursEnd || "07:00";
  const isDegenerateQuietWindow =
    notificationSettings.quietHoursEnabled && isQuietHoursWindowDegenerate(quietStart, quietEnd);
  const quietActiveNow =
    notificationSettings.quietHoursEnabled &&
    !isDegenerateQuietWindow &&
    isQuietHoursActiveNow(notificationSettings);

  const getScheduleLabel = (sched: MatchNotificationSchedule) => {
    switch (sched) {
      case "every_5_hours":
        return "Every 5 Hours";
      case "morning_8am":
        return "8:00 AM Morning Digest";
      case "afternoon_2pm":
        return "2:00 PM Afternoon Digest";
      case "silent_in_app_only":
        return "Silent In-App Only";
      default:
        return "Every 5 Hours";
    }
  };

  return (
    <div className="bg-white rounded-[2rem] border border-black shadow-md bg-gradient-to-b from-white to-slate-50/50 overflow-hidden p-5 sm:p-7 relative space-y-7">
      {/* 1. Promotion & Advertising (Traders Banner Ad Studio) */}
      {isBusinessProfile && isBannerAdsEnabled && (
        <div>
          <div className="flex items-center gap-2 mb-3">
            <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center border border-black">
              <Zap className="w-4 h-4" />
            </div>
            <h3 className="text-base font-black text-black leading-tight">
              Growth & Native Advertising
            </h3>
          </div>

          <div className="bg-gradient-to-r from-blue-600 to-indigo-700 rounded-2xl p-5 text-white relative overflow-hidden flex flex-col sm:flex-row items-center justify-between gap-4 border border-black shadow-sm">
            <div className="relative z-10 text-center sm:text-left">
              <h4 className="text-base font-black mb-1">Traders Banner Ad Studio</h4>
              <p className="text-blue-100 text-xs max-w-sm font-medium">
                Promote your services across top search categories to win direct client bookings.
              </p>
            </div>
            <div className="relative z-10 shrink-0 w-full sm:w-auto">
              <Link
                to="/trader/banner-ads"
                className="w-full sm:w-auto bg-white text-black border border-black px-5 py-2.5 rounded-xl font-black text-xs hover:bg-slate-50 transition-colors inline-block text-center shadow-md uppercase tracking-wider cursor-pointer"
              >
                Open Ad Studio
              </Link>
            </div>
            <div className="absolute top-0 right-0 opacity-10 pointer-events-none transform translate-x-1/4 -translate-y-1/4">
              <Zap className="w-48 h-48" />
            </div>
          </div>
        </div>
      )}

      {/* 2. Notification Preferences */}
      <div
        id="notifications"
        className={cn(isBusinessProfile && isBannerAdsEnabled && "pt-5 border-t border-black")}
      >
        <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center border border-black">
              <Bell className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-black text-black leading-tight">
                Lead Alerts & Notifications
              </h3>
              <p className="text-[11px] text-black font-medium">
                Manage how and when you receive job lead alerts
              </p>
            </div>
          </div>
          {notificationSettings.quietHoursEnabled && !isDegenerateQuietWindow && (
            <span className="text-[10px] font-black px-2.5 py-1 rounded-lg border border-black bg-slate-100 text-black">
              {quietActiveNow
                ? `Quiet Hours active (${quietStart} – ${quietEnd})`
                : `Quiet Hours: ${quietStart} – ${quietEnd}`}
            </span>
          )}
        </div>

        <div className="space-y-4">
          {/* Quiet Hours Toggle */}
          <div className="flex items-center justify-between p-3.5 bg-slate-50 rounded-2xl border border-black">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-orange-100/70 text-black flex items-center justify-center border border-black">
                <Moon className="w-4 h-4" />
              </div>
              <div>
                <h4 className="text-xs font-black text-black">Quiet Hours (Do Not Disturb)</h4>
                <p className="text-[10px] text-black font-bold">
                  Silence non-urgent push & WhatsApp alerts during set hours
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Toggle Quiet Hours"
              aria-checked={notificationSettings.quietHoursEnabled}
              disabled={isSavingNotifications}
              onClick={() => {
                const newSettings = {
                  ...notificationSettings,
                  quietHoursEnabled: !notificationSettings.quietHoursEnabled,
                };
                setNotificationSettings(newSettings);
                handleSaveNotifications(newSettings);
              }}
              className={cn(
                "relative inline-flex h-5 w-10 shrink-0 cursor-pointer items-center rounded-full border border-black transition-colors duration-200 ease-in-out focus:outline-none disabled:opacity-50",
                notificationSettings.quietHoursEnabled ? "bg-blue-600" : "bg-slate-200"
              )}
            >
              <span
                className={cn(
                  "pointer-events-none inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs border border-black transition duration-200 ease-in-out",
                  notificationSettings.quietHoursEnabled ? "translate-x-5.5" : "translate-x-0.5"
                )}
              />
            </button>
          </div>

          {/* Quiet Hours Time Range */}
          {notificationSettings.quietHoursEnabled && (
            <div className="space-y-2 pl-2">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="quiet-hours-start"
                    className="block text-[10px] font-black text-black uppercase mb-1"
                  >
                    Start Time
                  </label>
                  <div className="relative">
                    <select
                      id="quiet-hours-start"
                      value={quietStart}
                      disabled={isSavingNotifications}
                      onChange={(e) => {
                        const newSettings = {
                          ...notificationSettings,
                          quietHoursStart: e.target.value,
                        };
                        setNotificationSettings(newSettings);
                        if (!isQuietHoursWindowDegenerate(e.target.value, quietEnd)) {
                          handleSaveNotifications(newSettings);
                        }
                      }}
                      className="w-full p-2.5 bg-slate-50 border border-black rounded-xl text-xs font-black text-black appearance-none cursor-pointer disabled:opacity-50"
                    >
                      {TIME_OPTIONS.map((time) => (
                        <option key={time} value={time}>
                          {time}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-black absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
                <div>
                  <label
                    htmlFor="quiet-hours-end"
                    className="block text-[10px] font-black text-black uppercase mb-1"
                  >
                    End Time
                  </label>
                  <div className="relative">
                    <select
                      id="quiet-hours-end"
                      value={quietEnd}
                      disabled={isSavingNotifications}
                      onChange={(e) => {
                        const newSettings = {
                          ...notificationSettings,
                          quietHoursEnd: e.target.value,
                        };
                        setNotificationSettings(newSettings);
                        if (!isQuietHoursWindowDegenerate(quietStart, e.target.value)) {
                          handleSaveNotifications(newSettings);
                        }
                      }}
                      className="w-full p-2.5 bg-slate-50 border border-black rounded-xl text-xs font-black text-black appearance-none cursor-pointer disabled:opacity-50"
                    >
                      {TIME_OPTIONS.map((time) => (
                        <option key={time} value={time}>
                          {time}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-black absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              </div>

              {isDegenerateQuietWindow && (
                <div
                  role="alert"
                  className="p-2.5 rounded-xl bg-amber-50 border border-black text-[11px] font-bold text-black flex items-center gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    Start and end times cannot be the same. Choose a different end time to activate Quiet Hours.
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Push & Email Channels */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex items-center justify-between p-3 bg-slate-50 rounded-2xl border border-black">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-blue-600" />
                <span className="text-xs font-bold text-black">Push Alerts</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="Toggle Push Alerts"
                aria-checked={notificationSettings.pushEnabled}
                disabled={isSavingNotifications}
                onClick={() => {
                  const newSettings = {
                    ...notificationSettings,
                    pushEnabled: !notificationSettings.pushEnabled,
                  };
                  setNotificationSettings(newSettings);
                  handleSaveNotifications(newSettings);
                }}
                className={cn(
                  "relative inline-flex h-5 w-10 shrink-0 cursor-pointer items-center rounded-full border border-black transition-colors duration-200 ease-in-out focus:outline-none disabled:opacity-50",
                  notificationSettings.pushEnabled ? "bg-blue-600" : "bg-slate-200"
                )}
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs border border-black transition duration-200 ease-in-out",
                    notificationSettings.pushEnabled ? "translate-x-5" : "translate-x-0.5"
                  )}
                />
              </button>
            </div>

            <div className="flex items-center justify-between p-3 bg-slate-50 rounded-2xl border border-black">
              <div className="flex items-center gap-2">
                <Mail className="w-4 h-4 text-black" />
                <span className="text-xs font-bold text-black">Email Summaries</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="Toggle Email Summaries"
                aria-checked={notificationSettings.emailEnabled}
                disabled={isSavingNotifications}
                onClick={() => {
                  const newSettings = {
                    ...notificationSettings,
                    emailEnabled: !notificationSettings.emailEnabled,
                  };
                  setNotificationSettings(newSettings);
                  handleSaveNotifications(newSettings);
                }}
                className={cn(
                  "relative inline-flex h-5 w-10 shrink-0 cursor-pointer items-center rounded-full border border-black transition-colors duration-200 ease-in-out focus:outline-none disabled:opacity-50",
                  notificationSettings.emailEnabled ? "bg-blue-600" : "bg-slate-200"
                )}
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs border border-black transition duration-200 ease-in-out",
                    notificationSettings.emailEnabled ? "translate-x-5" : "translate-x-0.5"
                  )}
                />
              </button>
            </div>
          </div>

          {/* 3. Job Match Notification Timing (Periodic + Emergency Bypass) */}
          {onOpenTimingModal && (
            <div className="p-4 bg-gradient-to-r from-blue-50 to-indigo-50/60 rounded-2xl border border-black shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center border border-black shrink-0 mt-0.5 shadow-sm">
                  <Clock className="w-4 h-4 stroke-[2.5]" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-xs font-black text-black leading-tight">
                      Job Match Timing & Radius
                    </h4>
                    <span className="text-[9px] font-black px-2 py-0.5 rounded-lg bg-blue-100 text-black border border-black uppercase tracking-wider">
                      {getScheduleLabel(matchSettings.schedule)}
                    </span>
                  </div>
                  <p className="text-[11px] text-black font-medium mt-0.5">
                    {matchSettings.radiusMiles}mi radius •{" "}
                    {matchSettings.bypassEmergency
                      ? "⚡ Instant Emergency Bypass Enabled"
                      : "Standard Schedule Only"}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onOpenTimingModal}
                className="w-full sm:w-auto px-4 py-2 bg-white hover:bg-slate-100 text-black border border-black rounded-xl text-xs font-black shadow-xs active:scale-95 transition-all flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>Adjust Timing & Radius</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 3. Scheduled & Recurring Services */}
      <RecurringContractsCard
        embedded
        loadingRecurring={loadingRecurring}
        recurringSchedules={recurringSchedules}
        currentUserId={currentUserId}
        updatingScheduleId={updatingRecurringId}
        onAction={handleUpdateRecurringStatus}
      />
    </div>
  );
};
