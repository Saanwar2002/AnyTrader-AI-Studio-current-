import React, { useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  Sparkles,
  Download,
  CheckCircle2,
  ShieldAlert,
  X,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import {
  CURRENT_APP_VERSION,
  PlatformUpdateConfig,
  checkUpdateNeeded,
  openUpdateStore,
} from "@/src/lib/version";
import { triggerHaptic, ImpactStyle } from "@/src/lib/capacitor";
import { useRemoteConfig } from "@/src/components/RemoteConfigProvider";
import { useDialogA11y } from "@/src/lib/useDialogA11y";
import {
  readSafeLocalStorage,
  writeSafeLocalStorage,
} from "@/src/lib/profileUtilitiesHelpers";

interface AppUpdateModalProps {
  platformConfig?: PlatformUpdateConfig;
  isOpenOverride?: boolean;
  onCloseOverride?: () => void;
  isManualCheck?: boolean;
}

export function AppUpdateModal({
  platformConfig,
  isOpenOverride,
  onCloseOverride,
  isManualCheck = false,
}: AppUpdateModalProps) {
  const { values: remoteConfig } = useRemoteConfig();
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => {
    return readSafeLocalStorage("dismissed_app_version");
  });

  // Consolidate platformConfig with RemoteConfig fallback
  const effectiveConfig: PlatformUpdateConfig = {
    latestVersion: platformConfig?.latestVersion || remoteConfig?.latestVersion,
    minRequiredVersion: platformConfig?.minRequiredVersion || remoteConfig?.minRequiredVersion,
    forceUpdate: platformConfig?.forceUpdate ?? remoteConfig?.forceUpdate,
    updateTitle: platformConfig?.updateTitle || remoteConfig?.updateTitle,
    updateDescription: platformConfig?.updateDescription || remoteConfig?.updateDescription,
    releaseNotes: platformConfig?.releaseNotes || remoteConfig?.releaseNotes,
    androidAppUrl: platformConfig?.androidAppUrl || remoteConfig?.androidAppUrl,
    iosAppUrl: platformConfig?.iosAppUrl || remoteConfig?.iosAppUrl,
    webAppUrl: platformConfig?.webAppUrl,
  };

  const updateInfo = checkUpdateNeeded(effectiveConfig, CURRENT_APP_VERSION);

  // Determine visibility
  let isVisible = false;
  if (isOpenOverride !== undefined) {
    isVisible = isOpenOverride;
  } else if (updateInfo.hasUpdate) {
    if (updateInfo.isForced) {
      isVisible = true; // Never dismissable if forced
    } else {
      isVisible = dismissedVersion !== updateInfo.latestVersion;
    }
  }

  const canDismiss = !updateInfo.isForced || Boolean(onCloseOverride);

  const handleDismiss = () => {
    if (!canDismiss) return;

    if (!updateInfo.isForced && updateInfo.hasUpdate && updateInfo.latestVersion) {
      writeSafeLocalStorage("dismissed_app_version", updateInfo.latestVersion);
      setDismissedVersion(updateInfo.latestVersion);
    }

    if (onCloseOverride) {
      onCloseOverride();
    }
  };

  const dialogRef = useDialogA11y<HTMLDivElement>(
    isVisible,
    handleDismiss,
    !canDismiss
  );

  const handleUpdate = () => {
    triggerHaptic(ImpactStyle.Medium);
    openUpdateStore(effectiveConfig);
  };

  const isUpToDateManualCheck = isManualCheck && !updateInfo.hasUpdate;

  return (
    <AnimatePresence>
      {isVisible && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6 overflow-y-auto bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget && canDismiss) handleDismiss();
          }}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="app-update-modal-title"
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.9, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: 20 }}
            transition={{ type: "spring", damping: 25, stiffness: 350 }}
            className="relative w-full max-w-md bg-white rounded-[28px] border border-black shadow-2xl overflow-hidden p-6 text-black focus:outline-none"
          >
            {/* Header Icon Badge */}
            <div className="flex items-center justify-between mb-4">
              <div
                className={`w-14 h-14 border border-black rounded-2xl flex items-center justify-center shadow-sm ${
                  isUpToDateManualCheck
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-blue-50 text-blue-700"
                }`}
              >
                {isUpToDateManualCheck ? (
                  <CheckCircle2 className="w-7 h-7 stroke-[2.5]" />
                ) : (
                  <Sparkles className="w-7 h-7 stroke-[2.5] animate-pulse" />
                )}
              </div>

              {canDismiss && (
                <button
                  type="button"
                  onClick={handleDismiss}
                  className="p-2 text-black hover:bg-slate-100 rounded-xl border border-black transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
                  aria-label="Close update modal"
                >
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>

            {/* Version Badge */}
            <div className="flex items-center gap-2 mb-3 flex-wrap">
              <span
                className={`px-3 py-1 text-xs font-black rounded-lg border border-black ${
                  isUpToDateManualCheck
                    ? "bg-emerald-100 text-black"
                    : "bg-blue-100 text-black"
                }`}
              >
                {isUpToDateManualCheck ? "Up to Date" : "Update Available"}
              </span>
              <span className="text-xs font-mono font-bold text-black">
                {isUpToDateManualCheck ? (
                  <>v{CURRENT_APP_VERSION}</>
                ) : (
                  <>
                    v{CURRENT_APP_VERSION} →{" "}
                    <span className="text-blue-700 font-black">v{updateInfo.latestVersion}</span>
                  </>
                )}
              </span>

              {updateInfo.isForced && updateInfo.hasUpdate && (
                <span className="ml-auto px-2.5 py-0.5 bg-red-100 text-black text-[10px] font-black uppercase tracking-wider rounded-md border border-black flex items-center gap-1">
                  <ShieldAlert className="w-3 h-3 text-red-700" />
                  Required
                </span>
              )}
            </div>

            {/* Title & Description */}
            <h2
              id="app-update-modal-title"
              className="text-2xl font-black text-black tracking-tight mb-2"
            >
              {isUpToDateManualCheck ? "You're on the Latest Version" : updateInfo.updateTitle}
            </h2>
            <p className="text-sm text-black leading-relaxed mb-5">
              {isUpToDateManualCheck
                ? `AnyTrader v${CURRENT_APP_VERSION} is already up to date. You can refresh your session anytime to pull the newest web assets.`
                : updateInfo.updateDescription}
            </p>

            {/* Release Notes Checklist (only when update is available) */}
            {!isUpToDateManualCheck &&
              updateInfo.releaseNotes &&
              updateInfo.releaseNotes.length > 0 && (
                <div className="mb-6 p-4 bg-slate-50 border border-black rounded-2xl space-y-2.5">
                  <p className="text-xs font-black uppercase tracking-wider text-black">
                    What's New
                  </p>
                  <ul className="space-y-2">
                    {updateInfo.releaseNotes.map((note, idx) => (
                      <li
                        key={idx}
                        className="flex items-start gap-2.5 text-xs font-bold text-black"
                      >
                        <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                        <span>{note}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

            {/* Action Buttons */}
            <div className="space-y-3">
              {isUpToDateManualCheck ? (
                <>
                  <button
                    type="button"
                    onClick={handleUpdate}
                    className="w-full py-3.5 px-4 bg-black hover:bg-slate-800 text-white font-black rounded-xl border border-black flex items-center justify-center gap-2 text-sm transition-all active:scale-[0.98] min-h-[48px] cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Refresh App Now</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDismiss}
                    className="w-full py-3 px-4 bg-white hover:bg-slate-100 text-black font-black rounded-xl border border-black text-xs transition-colors min-h-[44px] cursor-pointer"
                  >
                    Done
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleUpdate}
                    className="w-full py-3.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-black rounded-xl border border-black shadow-lg flex items-center justify-center gap-2 text-sm transition-all active:scale-[0.98] min-h-[48px] cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Update Now</span>
                    <ExternalLink className="w-3.5 h-3.5 opacity-80" />
                  </button>

                  {canDismiss && (
                    <button
                      type="button"
                      onClick={handleDismiss}
                      className="w-full py-3 px-4 bg-slate-100 hover:bg-slate-200 text-black font-black rounded-xl border border-black text-xs transition-colors min-h-[44px] cursor-pointer"
                    >
                      Remind Me Later
                    </button>
                  )}
                </>
              )}
            </div>

            {updateInfo.isForced && updateInfo.hasUpdate && (
              <p className="text-[11px] text-center text-black font-bold mt-4">
                This update contains critical security and stability improvements required to continue using AnyTrader.
              </p>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

export default AppUpdateModal;
