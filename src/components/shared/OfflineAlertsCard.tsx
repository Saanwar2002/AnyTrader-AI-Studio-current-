import React, { useCallback, useEffect, useState } from "react";
import {
  Bell,
  MessageSquare,
  Check,
  ExternalLink,
  Loader2,
  X,
  Smartphone,
  ShieldCheck,
  RefreshCw,
  AlertCircle,
  Moon,
  Copy,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../AuthProvider";
import {
  enableWebPushNotifications,
  fetchNotificationPreferencesResult,
  getWebPushStatus,
  requestWhatsAppActivationLink,
  updateNotificationPreferences,
  type NotificationPreferencesDTO,
  type WebPushPermissionState,
} from "@/src/lib/pushNotifications";
import { openSafeExternalUrl } from "@/src/lib/safeExternalUrl";
import {
  isQuietHoursActiveNow,
  validateWhatsAppMobileInput,
} from "@/src/lib/notificationPreferencesHelpers";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface OfflineAlertsCardProps {
  variant?: "full" | "compact";
  contextLabel?: string;
  className?: string;
}

export const OfflineAlertsCard: React.FC<OfflineAlertsCardProps> = ({
  variant = "full",
  contextLabel,
  className = "",
}) => {
  const { user } = useAuth();
  const [prefs, setPrefs] = useState<NotificationPreferencesDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [enablingPush, setEnablingPush] = useState(false);
  const [activatingWa, setActivatingWa] = useState(false);
  const [phoneInput, setPhoneInput] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [pushState, setPushState] = useState<WebPushPermissionState>(() => getWebPushStatus());
  const [dismissed, setDismissed] = useState(() => {
    if (variant !== "compact" || typeof sessionStorage === "undefined") return false;
    return sessionStorage.getItem("anytrader_offline_alerts_banner_dismissed") === "true";
  });
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [lastActivationCode, setLastActivationCode] = useState<string | null>(null);
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalledPwa, setIsInstalledPwa] = useState(() => {
    if (typeof window === "undefined") return false;
    return (
      window.matchMedia?.("(display-mode: standalone)").matches ||
      (window.navigator as any)?.standalone === true
    );
  });

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setIsInstalledPwa(true);
      setDeferredInstallPrompt(null);
      setPushState(getWebPushStatus());
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  const loadPreferences = useCallback(async () => {
    if (!user) {
      setLoading(false);
      setLoadError(null);
      return;
    }
    setLoading(true);
    setLoadError(null);
    const { preferences, error } = await fetchNotificationPreferencesResult();
    setPrefs(preferences);
    setLoadError(error || null);
    setPushState(getWebPushStatus());
    setLoading(false);
  }, [user?.uid]);

  useEffect(() => {
    let cancelled = false;
    if (!user) {
      setLoading(false);
      setLoadError(null);
      return;
    }
    (async () => {
      setLoading(true);
      setLoadError(null);
      const { preferences, error } = await fetchNotificationPreferencesResult();
      if (!cancelled) {
        setPrefs(preferences);
        setLoadError(error || null);
        setPushState(getWebPushStatus());
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.uid]);

  if (!user) return null;

  // Compact contextual prompt automatically hides once user has opted in or dismissed for this session
  if (variant === "compact") {
    if (dismissed || loading || loadError) return null;
    if (prefs?.whatsappOptIn && pushState === "granted" && (prefs?.activePushDevicesCount ?? 0) > 0) {
      return null;
    }
  }

  const handleDismissCompact = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem("anytrader_offline_alerts_banner_dismissed", "true");
    } catch {
      // Ignore storage errors
    }
  };

  const handleInstallPwa = async () => {
    if (!deferredInstallPrompt) return;
    await deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === "accepted") {
      setIsInstalledPwa(true);
      setDeferredInstallPrompt(null);
      toast.success("AnyTrader installed to your home screen.");
    }
  };

  const handleEnableBrowserPush = async () => {
    if (!user) return;
    if (pushState === "ios_needs_install") {
      setShowIosGuide(true);
      return;
    }
    setEnablingPush(true);
    try {
      const result = await enableWebPushNotifications(user.uid);
      setPushState(result.status);
      if (result.enabled) {
        toast.success("Free browser push alerts enabled on this device.");
        const { preferences } = await fetchNotificationPreferencesResult();
        if (preferences) {
          setPrefs(preferences);
          setLoadError(null);
        }
      } else if (result.status === "denied") {
        toast.error("Browser notifications are blocked. Allow them in your browser site settings.");
      } else if (result.status === "unconfigured") {
        toast.info("Browser push key is not configured yet in this environment.");
      } else {
        toast.error("Could not enable browser notifications on this device.");
      }
    } finally {
      setEnablingPush(false);
    }
  };

  const handleSaveWhatsAppPreferences = async (
    nextOptIn: boolean,
    mode: "toggle" | "update_phone" = "toggle"
  ) => {
    setPhoneError(null);
    const trimmedPhone = phoneInput.trim();

    if (trimmedPhone.length > 0) {
      const check = validateWhatsAppMobileInput(trimmedPhone);
      if (!check.valid) {
        const msg = check.error || "Enter a valid UK mobile number.";
        setPhoneError(msg);
        toast.error(msg);
        return;
      }
    } else if (mode === "update_phone") {
      const msg = "Enter a UK mobile number to update.";
      setPhoneError(msg);
      toast.error(msg);
      return;
    } else if (nextOptIn && !prefs?.whatsappHasPhone) {
      const msg = "Enter a valid UK mobile number before enabling WhatsApp alerts.";
      setPhoneError(msg);
      toast.error(msg);
      return;
    }

    setSaving(true);
    try {
      const payload: { whatsappOptIn: boolean; whatsappPhone?: string } = {
        whatsappOptIn: nextOptIn,
      };
      if (trimmedPhone.length > 0) {
        payload.whatsappPhone = trimmedPhone;
      }
      const { preferences, error } = await updateNotificationPreferences(payload);
      if (error) {
        setPhoneError(error);
        toast.error(error);
        return;
      }
      if (preferences) {
        setPrefs(preferences);
        setPhoneInput("");
        setPhoneError(null);
      }
      if (mode === "update_phone") {
        toast.success("WhatsApp mobile number updated.");
      } else {
        toast.success(
          nextOptIn
            ? "WhatsApp offline nudges enabled (max 1 alert per 5 mins)."
            : "WhatsApp offline nudges paused."
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const handleActivateOnWhatsApp = async () => {
    setActivatingWa(true);
    try {
      const { data, error } = await requestWhatsAppActivationLink(contextLabel);
      if (error || !data) {
        toast.error(error || "Unable to generate WhatsApp activation code.");
        return;
      }
      setLastActivationCode(data.activationCode);
      if (data.waMeUrl) {
        openSafeExternalUrl(data.waMeUrl);
        toast.success("Opening WhatsApp — tap Send to activate offline alerts.");
      } else {
        toast.info(
          `Activation code ${data.activationCode} generated. Send it to the official AnyTrader WhatsApp number to verify.`
        );
      }
    } finally {
      setActivatingWa(false);
    }
  };

  const handleCopyActivationCode = async () => {
    if (!lastActivationCode) return;
    try {
      await navigator.clipboard.writeText(lastActivationCode);
      toast.success("Activation code copied.");
    } catch {
      toast.info(`Code: ${lastActivationCode}`);
    }
  };

  const needsPushDeviceSync =
    pushState === "granted" && Boolean(prefs) && (prefs?.activePushDevicesCount ?? 0) === 0;
  const quietActiveNow = prefs?.quietHoursEnabled
    ? isQuietHoursActiveNow({
        quietHoursEnabled: prefs.quietHoursEnabled,
        quietHoursStart: prefs.quietHoursStart,
        quietHoursEnd: prefs.quietHoursEnd,
      })
    : false;
  const hasTypedPhone = phoneInput.trim().length > 0;

  if (variant === "compact") {
    return (
      <div
        className={`bg-white border border-black rounded-xl p-3.5 text-black space-y-2.5 ${className}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <h3 className="text-sm font-bold text-black">
              Never miss a quote or reply
            </h3>
            <p className="text-xs text-black/80 leading-relaxed">
              Get free browser alerts or a 1-off WhatsApp nudge if you are offline (max 1 every 5 mins · your number stays private).
            </p>
          </div>
          <button
            type="button"
            onClick={handleDismissCompact}
            aria-label="Dismiss alert prompt"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-lg text-black hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!prefs?.whatsappOptIn && (
            <button
              type="button"
              onClick={handleActivateOnWhatsApp}
              disabled={activatingWa}
              className="min-h-[44px] px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
            >
              {activatingWa ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <MessageSquare className="w-4 h-4" />
              )}
              Activate on WhatsApp
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}

          {((pushState !== "granted" && pushState !== "unsupported") || needsPushDeviceSync) && (
            <button
              type="button"
              onClick={handleEnableBrowserPush}
              disabled={enablingPush}
              className="min-h-[44px] px-3.5 py-2 rounded-lg bg-white hover:bg-slate-100 text-black border border-black text-xs font-bold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
            >
              {enablingPush ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Bell className="w-4 h-4" />
              )}
              {pushState === "ios_needs_install"
                ? "Install for iPhone Alerts"
                : needsPushDeviceSync
                  ? "Sync Push on This Device"
                  : "Enable Free Push"}
            </button>
          )}
        </div>

        {lastActivationCode && !prefs?.businessWhatsAppConfigured && (
          <p className="text-xs text-black/80">
            Activation code: <span className="font-mono font-bold">{lastActivationCode}</span> (expires in 15 mins)
          </p>
        )}

        {showIosGuide && (
          <div className="p-3 rounded-lg bg-slate-50 border border-black text-xs text-black space-y-1">
            <p className="font-bold">Enable lock-screen alerts on iPhone / iPad</p>
            <p>1. Tap the <strong>Share</strong> icon in Safari.</p>
            <p>2. Tap <strong>Add to Home Screen</strong>, then open AnyTrader from your home screen.</p>
          </div>
        )}
      </div>
    );
  }

  return (
    <section
      id="offline-alerts-settings"
      className={`bg-white border border-black rounded-xl p-5 text-black space-y-5 ${className}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-black/15 pb-3.5">
        <div className="space-y-1">
          <h2 className="text-base font-extrabold text-black">
            Offline Alerts & Messaging Channels
          </h2>
          <p className="text-xs text-black/80 leading-relaxed">
            In-app chat and browser push run first for free. WhatsApp triggers only if you miss a message for 45 seconds (max 1 alert per 5 mins).
          </p>
        </div>
        {!isInstalledPwa && deferredInstallPrompt && (
          <button
            type="button"
            onClick={handleInstallPwa}
            className="min-h-[44px] px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Smartphone className="w-4 h-4" />
            Install App
          </button>
        )}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-black py-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading notification preferences...
        </div>
      ) : loadError && !prefs ? (
        <div className="p-3.5 rounded-xl bg-red-50 border border-black flex flex-wrap items-center justify-between gap-3 text-xs text-black">
          <div className="flex items-center gap-2 font-bold">
            <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={loadPreferences}
            className="min-h-[38px] px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-black font-bold text-black inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          {prefs?.quietHoursEnabled && (
            <div className="p-3 rounded-xl bg-slate-50 border border-black flex items-center justify-between gap-2 text-xs text-black">
              <div className="flex items-center gap-2">
                <Moon className="w-4 h-4 text-blue-700 shrink-0" />
                <span className="font-bold">
                  Quiet Hours ({prefs.quietHoursStart || "22:00"} – {prefs.quietHoursEnd || "07:00"}):{" "}
                  {quietActiveNow
                    ? "Active now — non-urgent push & WhatsApp alerts are silenced."
                    : "Scheduled — non-urgent push & WhatsApp alerts pause overnight."}
                </span>
              </div>
            </div>
          )}

          {/* Tier 2: Free Browser / PWA Push */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-black/10">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-black shrink-0" />
                <span className="text-sm font-bold text-black">Free Browser & PWA Push</span>
              </div>
              <div className="text-xs text-black flex flex-wrap items-center gap-1.5">
                <span>
                  Status:{" "}
                  <strong className="text-black">
                    {pushState === "granted"
                      ? needsPushDeviceSync
                        ? "Permission granted (device not synced)"
                        : prefs?.pushNotifications === false
                          ? "Paused in notification settings"
                          : "Active"
                      : pushState === "denied"
                        ? "Blocked in browser"
                        : pushState === "ios_needs_install"
                          ? "Install to Home Screen required"
                          : pushState === "unconfigured"
                            ? "Pending VAPID setup"
                            : pushState === "unsupported"
                              ? "Not supported in this browser"
                              : "Not enabled"}
                  </strong>
                </span>
                {prefs && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {prefs.activePushDevicesCount} active device{prefs.activePushDevicesCount === 1 ? "" : "s"}
                    </span>
                  </>
                )}
              </div>
            </div>

            {((pushState !== "granted" && pushState !== "unsupported") || needsPushDeviceSync) && (
              <button
                type="button"
                onClick={handleEnableBrowserPush}
                disabled={enablingPush}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-black hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
              >
                {enablingPush ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Bell className="w-4 h-4" />
                )}
                {pushState === "ios_needs_install"
                  ? "How to Enable on iOS"
                  : needsPushDeviceSync
                    ? "Sync This Device"
                    : "Enable Browser Alerts"}
              </button>
            )}

            {pushState === "granted" && !needsPushDeviceSync && (
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700">
                <Check className="w-4 h-4" />
                Connected
              </div>
            )}
          </div>

          {showIosGuide && (
            <div className="p-3.5 rounded-xl bg-slate-50 border border-black text-xs text-black space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold">Install AnyTrader on iPhone / iPad</span>
                <button
                  type="button"
                  onClick={() => setShowIosGuide(false)}
                  className="text-xs font-bold underline cursor-pointer"
                >
                  Close
                </button>
              </div>
              <p>1. Tap the <strong>Share</strong> icon in Safari.</p>
              <p>2. Select <strong>Add to Home Screen</strong>, then launch AnyTrader from the new icon to turn on push alerts.</p>
            </div>
          )}

          {/* Tier 4: Direct Meta WhatsApp Offline Fallback */}
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span className="text-sm font-bold text-black">WhatsApp Offline Wake-Up Alerts</span>
                </div>
                <div className="text-xs text-black flex flex-wrap items-center gap-1.5">
                  <span className="font-bold">
                    {prefs?.whatsappOptIn ? "Enabled" : "Paused"}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {prefs?.whatsappVerified ? "Verified via WhatsApp" : "Not verified yet"}
                  </span>
                  {prefs?.whatsappPhoneMasked && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{prefs.whatsappPhoneMasked}</span>
                    </>
                  )}
                  {prefs?.whatsappWindowActive && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>24h window open</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="flex-1">
                <label htmlFor="wa-phone-input" className="sr-only">
                  UK Mobile Number for WhatsApp Alerts
                </label>
                <input
                  id="wa-phone-input"
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => {
                    setPhoneInput(e.target.value);
                    if (phoneError) setPhoneError(null);
                  }}
                  placeholder={
                    prefs?.whatsappPhoneMasked
                      ? `Update mobile (${prefs.whatsappPhoneMasked})`
                      : "UK mobile e.g. 07700 900123"
                  }
                  aria-invalid={Boolean(phoneError)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-black bg-white text-sm text-black placeholder:text-black/45 focus:outline-none focus:ring-2 focus:ring-black"
                />
              </div>

              {prefs?.whatsappOptIn && hasTypedPhone && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveWhatsAppPreferences(true, "update_phone")}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-black hover:bg-slate-800 text-white text-xs font-bold border border-black transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  Update Number
                </button>
              )}

              <button
                type="button"
                disabled={saving}
                onClick={() => handleSaveWhatsAppPreferences(!prefs?.whatsappOptIn, "toggle")}
                className={`min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold border border-black transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer ${
                  prefs?.whatsappOptIn
                    ? "bg-white hover:bg-slate-100 text-black"
                    : "bg-black hover:bg-slate-800 text-white"
                }`}
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                {prefs?.whatsappOptIn ? "Pause WhatsApp" : "Save & Enable"}
              </button>
            </div>

            {phoneError && (
              <p role="alert" className="text-xs font-bold text-red-700">
                {phoneError}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={handleActivateOnWhatsApp}
                disabled={activatingWa}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
              >
                {activatingWa ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <MessageSquare className="w-4 h-4" />
                )}
                1-Tap Activate on WhatsApp
                <ExternalLink className="w-3.5 h-3.5" />
              </button>

              <div className="flex items-center gap-1.5 text-xs text-black">
                <ShieldCheck className="w-4 h-4 text-black shrink-0" />
                <span>Your phone number is never shared with other users. Reply STOP anytime.</span>
              </div>
            </div>

            {lastActivationCode && (
              <div className="text-xs text-black bg-slate-50 border border-black rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Single-use activation code: <strong className="font-mono">{lastActivationCode}</strong> (valid for 15 minutes).
                </span>
                <button
                  type="button"
                  onClick={handleCopyActivationCode}
                  className="px-2.5 py-1 bg-white hover:bg-slate-100 border border-black rounded-md text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  Copy
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
