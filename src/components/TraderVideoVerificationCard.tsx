import React, { useState, useRef, useEffect } from "react";
import {
  Video,
  Camera,
  StopCircle,
  Upload,
  CheckCircle2,
  ShieldCheck,
  Loader2,
  Trash2,
  Sparkles,
  AlertCircle,
  Award,
  Zap,
  Check,
  RotateCcw,
  SwitchCamera,
  RefreshCw,
  Calendar,
  AlertTriangle,
  XCircle,
} from "lucide-react";
import { auth, db, doc, uploadStorageFile, onSnapshot } from "@/src/firebase";
import { toast } from "sonner";
import { cn } from "@/src/lib/utils";
import { getApiUrl } from "@/src/lib/apiUrl";
import { sanitizeExternalUrl } from "@/src/lib/safeExternalUrl";
import { calculateVerifiedVideoProSubscription } from "@/src/services/stripeIntegrationService";
import {
  MAX_RECORDING_SECONDS,
  MAX_UPLOAD_VIDEO_DURATION_SECONDS,
  getEffectiveVideoVerificationStatus,
  hasActiveVideoProSubscription,
  normalizeVideoMimeType,
  resolveVideoFileExtension,
  validateVerificationVideoFile,
} from "@/src/lib/videoVerificationHelpers";

interface TraderVideoVerificationCardProps {
  profile: any;
  onUpdateProfile?: (updatedFields: Partial<any>) => void;
  isReadOnly?: boolean;
}

export function TraderVideoVerificationCard({
  profile,
  onUpdateProfile,
  isReadOnly = false,
}: TraderVideoVerificationCardProps) {
  const [platformConfig, setPlatformConfig] = useState<any>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [mediaBlobUrl, setMediaBlobUrl] = useState<string | null>(null);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [selectedDurationSeconds, setSelectedDurationSeconds] = useState<number | undefined>(
    undefined
  );
  const [isUploading, setIsUploading] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isSubscribing, setIsSubscribing] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [showRemoveVideoConfirm, setShowRemoveVideoConfirm] = useState(false);
  const [isReplacingVideo, setIsReplacingVideo] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const recordedSecondsRef = useRef<number>(0);

  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, "platform_config", "global"),
      (snap) => {
        if (snap.exists()) {
          setPlatformConfig(snap.data());
        }
      },
      (err) => {
        console.warn("Platform config listener error (Video Verification):", err);
      }
    );
    return () => unsub();
  }, []);

  const clearPendingMediaPreview = () => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    setMediaBlobUrl(null);
    setRecordedBlob(null);
    setSelectedDurationSeconds(undefined);
  };

  const setPendingMediaPreview = (blob: Blob, durationSec?: number) => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
    }
    const nextUrl = URL.createObjectURL(blob);
    blobUrlRef.current = nextUrl;
    setRecordedBlob(blob);
    setMediaBlobUrl(nextUrl);
    setSelectedDurationSeconds(durationSec);
  };

  // Clean up camera stream, timer, and object URLs on unmount
  useEffect(() => {
    return () => {
      stopCamera();
      if (timerRef.current) clearInterval(timerRef.current);
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  // Ensure camera stream is attached as soon as the video preview element is mounted
  useEffect(() => {
    if (isCameraActive && liveStreamRef.current && videoPreviewRef.current) {
      if (videoPreviewRef.current.srcObject !== liveStreamRef.current) {
        videoPreviewRef.current.srcObject = liveStreamRef.current;
        videoPreviewRef.current
          .play()
          .catch((e) => console.warn("Video preview play error:", e));
      }
    }
  }, [isCameraActive]);

  const videoAddonConfig = platformConfig?.paidAddons?.verifiedVideoPro;
  const isVideoProAddonEnabled = videoAddonConfig?.enabled !== false;
  const plan = calculateVerifiedVideoProSubscription("monthly", videoAddonConfig);
  const isVideoProSubscriber = hasActiveVideoProSubscription(profile);
  const isVideoProCanceling = isVideoProSubscriber && Boolean(profile?.videoProCancelAtPeriodEnd);

  const formatPeriodDate = (isoString?: string) => {
    if (!isoString) return "End of billing period";
    try {
      const d = new Date(isoString);
      if (isNaN(d.getTime())) return "End of billing period";
      return d.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    } catch {
      return "End of billing period";
    }
  };

  const handleCancelVideoPro = async () => {
    setIsSubscribing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in to manage your subscription.");
        return;
      }
      const response = await fetch(getApiUrl("/api/cancel-subscription"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ subscriptionType: "video_pro" }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        toast.success("Subscription scheduled to cancel", {
          description: `Your Video Pro subscription will cancel on ${formatPeriodDate(
            data.currentPeriodEnd
          )}. Benefits remain active until then.`,
        });
      } else {
        toast.error(data.error || "Failed to schedule cancellation.");
      }
    } catch (err) {
      console.error("Cancel video pro error:", err);
      toast.error("Failed to cancel subscription.");
    } finally {
      setIsSubscribing(false);
    }
  };

  const handleReactivateVideoPro = async () => {
    setIsSubscribing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Please sign in to manage your subscription.");
        return;
      }
      const response = await fetch(getApiUrl("/api/reactivate-subscription"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ subscriptionType: "video_pro" }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success) {
        toast.success("Subscription reactivated!", {
          description: "Your Video Pro subscription will continue auto-renewing normally.",
        });
      } else {
        toast.error(data.error || "Failed to reactivate subscription.");
      }
    } catch (err) {
      console.error("Reactivate video pro error:", err);
      toast.error("Failed to reactivate subscription.");
    } finally {
      setIsSubscribing(false);
    }
  };

  const handleSubscribeVideoPro = async () => {
    if (!profile?.uid || auth.currentUser?.isAnonymous) {
      toast.error("Please sign in with a registered account to manage subscriptions.");
      return;
    }

    if (isVideoProSubscriber && isVideoProCanceling) {
      await handleReactivateVideoPro();
      return;
    }

    if (isVideoProSubscriber) {
      await handleCancelVideoPro();
      return;
    }

    setIsSubscribing(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Authentication required. Please sign in again.");
        return;
      }
      const response = await fetch(getApiUrl("/api/create-checkout-session"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          userId: profile.uid,
          priceId: "price_video_pro",
          tierName: "Verified Video Pro",
          mode: "subscription",
          price_data: {
            currency: "gbp",
            unit_amount: Math.round(plan.monthlyPrice * 100),
            recurring: { interval: "month" },
            product_data: {
              name: "Verified Video Pro Add-on",
              description: `Verified video intro badge, priority placement, and +${plan.matchScoreBonus} AI match score boost.`,
            },
          },
          successUrl: `${window.location.origin}/profile?video_pro=success`,
          cancelUrl: `${window.location.origin}/profile`,
          metadata: {
            isVideoPro: "true",
            type: "video_pro_subscription",
            userId: profile.uid,
          },
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok && data.url) {
        window.location.href = data.url;
      } else {
        toast.error(
          data.error ||
            "Unable to start Stripe Checkout. Your subscription was not activated."
        );
      }
    } catch (err) {
      console.error("Subscription checkout error:", err);
      toast.error("Failed to initiate subscription checkout. Please try again.");
    } finally {
      setIsSubscribing(false);
    }
  };

  const startCamera = async (targetFacingMode: "user" | "environment" = facingMode) => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      const msg = "Live camera recording is not supported in this browser. Please upload a pre-recorded video.";
      setCameraError(msg);
      toast.error(msg);
      return;
    }

    try {
      if (liveStreamRef.current) {
        liveStreamRef.current.getTracks().forEach((t) => t.stop());
        liveStreamRef.current = null;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: targetFacingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: true,
        });
      } catch (errConstraint) {
        console.warn(
          "Target facingMode constraint failed, falling back to basic video:",
          errConstraint
        );
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      }

      liveStreamRef.current = stream;
      setIsCameraActive(true);

      if (videoPreviewRef.current) {
        videoPreviewRef.current.srcObject = stream;
        videoPreviewRef.current
          .play()
          .catch((e) => console.warn("Video play error:", e));
      }
    } catch (err: any) {
      console.error("Camera access error:", err);
      setCameraError(err.message || "Camera access was denied or is not supported.");
      toast.error(
        "Unable to access camera. Please allow camera permissions or upload a pre-recorded video file."
      );
    }
  };

  const toggleCameraFacing = async () => {
    const nextMode = facingMode === "user" ? "environment" : "user";
    setFacingMode(nextMode);
    await startCamera(nextMode);
  };

  const stopCamera = () => {
    if (liveStreamRef.current) {
      liveStreamRef.current.getTracks().forEach((track) => track.stop());
      liveStreamRef.current = null;
    }
    if (videoPreviewRef.current) {
      videoPreviewRef.current.srcObject = null;
    }
    setIsCameraActive(false);
  };

  const startRecording = () => {
    if (!liveStreamRef.current) {
      toast.error("Camera stream is not active. Please start camera first.");
      return;
    }

    const chunks: Blob[] = [];
    let selectedMimeType = "";

    if (typeof MediaRecorder !== "undefined") {
      const candidateTypes = [
        "video/mp4;codecs=avc1,mp4a.40.2",
        "video/mp4",
        "video/webm;codecs=vp9,opus",
        "video/webm;codecs=vp8,opus",
        "video/webm",
      ];
      for (const t of candidateTypes) {
        if (MediaRecorder.isTypeSupported(t)) {
          selectedMimeType = t;
          break;
        }
      }
    }

    try {
      const options: MediaRecorderOptions = selectedMimeType
        ? { mimeType: selectedMimeType }
        : {};
      const mediaRecorder = new MediaRecorder(liveStreamRef.current, options);
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunks.push(e.data);
        }
      };

      mediaRecorder.onstop = () => {
        const normalizedType = normalizeVideoMimeType(selectedMimeType) || "video/webm";
        const blob = new Blob(chunks, { type: normalizedType });
        const finalSeconds = Math.max(1, recordedSecondsRef.current);
        setPendingMediaPreview(blob, finalSeconds);
        stopCamera();
      };

      mediaRecorder.start(1000);
      setIsRecording(true);
      recordedSecondsRef.current = 0;
      setRecordingSeconds(0);

      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => {
          const next = prev + 1;
          recordedSecondsRef.current = next;
          if (prev >= MAX_RECORDING_SECONDS) {
            stopRecording();
            return MAX_RECORDING_SECONDS;
          }
          return next;
        });
      }, 1000);
    } catch (err: any) {
      console.error("MediaRecorder creation error:", err);
      toast.error(
        "Failed to start video recorder. Please try uploading a pre-recorded file instead."
      );
    }
  };

  const stopRecording = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    inputEl.value = ""; // Always reset so the same file can be re-selected cleanly
    if (!file) return;

    const validation = validateVerificationVideoFile(file);
    if (!validation.valid) {
      toast.error(validation.error || "Please select a valid video file under 50 MB.");
      return;
    }

    // Check video duration locally via temporary metadata probe
    const probeUrl = URL.createObjectURL(file);
    const probeVideo = document.createElement("video");
    probeVideo.preload = "metadata";
    probeVideo.onloadedmetadata = () => {
      const duration = Number(probeVideo.duration);
      URL.revokeObjectURL(probeUrl);
      if (Number.isFinite(duration) && duration > MAX_UPLOAD_VIDEO_DURATION_SECONDS) {
        toast.error(
          `Video is ${Math.round(duration)}s long. Please keep your intro under ${MAX_UPLOAD_VIDEO_DURATION_SECONDS} seconds.`
        );
        return;
      }
      setPendingMediaPreview(
        file,
        Number.isFinite(duration) && duration >= 1 ? Math.round(duration) : undefined
      );
    };
    probeVideo.onerror = () => {
      URL.revokeObjectURL(probeUrl);
      // Fallback: still allow preview if browser cannot pre-parse container metadata
      setPendingMediaPreview(file);
    };
    probeVideo.src = probeUrl;
  };

  const handleSaveVideoVerification = async () => {
    if (!recordedBlob || !profile?.uid) return;

    if (!auth.currentUser || auth.currentUser.isAnonymous) {
      toast.error("Please sign in with a registered account to submit video verification.");
      return;
    }

    const fileNameHint = recordedBlob instanceof File ? recordedBlob.name : undefined;
    const validation = validateVerificationVideoFile({
      name: fileNameHint,
      size: recordedBlob.size,
      type: recordedBlob.type,
    });
    if (!validation.valid) {
      toast.error(validation.error || "Invalid video file.");
      return;
    }

    const contentType = validation.normalizedMimeType || "video/mp4";
    const extension =
      validation.extension || resolveVideoFileExtension(contentType, fileNameHint);

    setIsUploading(true);
    try {
      const storagePath = `users/${profile.uid}/video_verification/${Date.now()}.${extension}`;
      const downloadUrl = await uploadStorageFile(recordedBlob, storagePath, {
        contentType,
      });

      const token = await auth.currentUser.getIdToken();
      const res = await fetch(getApiUrl("/api/account/video-verification"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          videoUrl: downloadUrl,
          storagePath,
          contentType,
          fileSizeBytes: recordedBlob.size,
          ...(typeof selectedDurationSeconds === "number"
            ? { durationSeconds: selectedDurationSeconds }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to submit video verification.");
      }

      const updates = {
        videoVerificationUrl: data.videoVerificationUrl || downloadUrl,
        videoVerificationStatus: "pending",
        videoVerified: false,
        isVideoVerified: false,
        videoVerificationRejectionReason: null,
        videoVerificationTimestamp:
          data.videoVerificationTimestamp || new Date().toISOString(),
      };

      if (onUpdateProfile) onUpdateProfile(updates);

      toast.success("Video credential uploaded and submitted for Admin review!");
      clearPendingMediaPreview();
      setIsReplacingVideo(false);
    } catch (err: any) {
      console.error("Failed to upload video credential:", err);
      toast.error(
        err?.message || "Upload failed. Please check your connection and try again."
      );
    } finally {
      setIsUploading(false);
    }
  };

  const handleRemoveVideo = () => {
    if (!profile?.uid) return;
    setShowRemoveVideoConfirm(true);
  };

  const executeRemoveVideo = async () => {
    if (!profile?.uid) return;
    setIsRemoving(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        throw new Error("Please sign in again to remove your video credential.");
      }
      const res = await fetch(getApiUrl("/api/account/remove-video-verification"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to remove Video Credential.");
      }
      const updates = {
        videoVerificationUrl: null,
        videoVerificationStatus: "none",
        videoVerified: false,
        isVideoVerified: false,
        videoVerificationRejectionReason: null,
      };
      if (onUpdateProfile) onUpdateProfile(updates);
      setShowRemoveVideoConfirm(false);
      setIsReplacingVideo(false);
      clearPendingMediaPreview();
      toast.success("Video Credential removed.");
    } catch (err: any) {
      console.error("Error removing video verification:", err);
      toast.error(err?.message || "Failed to remove Video Credential.");
    } finally {
      setIsRemoving(false);
    }
  };

  const effectiveStatus = getEffectiveVideoVerificationStatus(profile);
  const safeExistingVideoUrl = sanitizeExternalUrl(profile?.videoVerificationUrl);
  const hasExistingVideo = Boolean(safeExistingVideoUrl);
  const isVideoVerified = effectiveStatus === "verified" && hasExistingVideo;
  const isVideoPending = effectiveStatus === "pending" && hasExistingVideo;
  const isVideoRejected = effectiveStatus === "rejected";
  const showUploadControls =
    !isReadOnly &&
    !isCameraActive &&
    !mediaBlobUrl &&
    (!hasExistingVideo || isVideoRejected || isReplacingVideo);

  // Read-only public viewers should never see non-verified or invalid videos
  if (isReadOnly && !isVideoVerified) {
    return null;
  }

  return (
    <div id="trader-video-verification" className="bg-white rounded-[2rem] border border-black shadow-md p-5 mb-6 overflow-hidden relative">
      <div className="flex items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-indigo-50 border border-black flex items-center justify-center text-indigo-700 shrink-0">
            <Video className="w-5 h-5 stroke-[2.5]" />
          </div>
          <div>
            <h3 className="text-lg font-black text-black leading-tight flex flex-wrap items-center gap-2">
              Video Credential Verification
              {isVideoVerified ? (
                <span className="bg-emerald-100 text-emerald-900 text-[10px] font-black uppercase px-2 py-0.5 rounded-lg flex items-center gap-1 border border-black">
                  <CheckCircle2 className="w-3 h-3 text-emerald-700" />
                  Verified
                </span>
              ) : isVideoRejected ? (
                <span className="bg-red-100 text-red-900 text-[10px] font-black uppercase px-2 py-0.5 rounded-lg flex items-center gap-1 border border-black">
                  <XCircle className="w-3 h-3 text-red-700" />
                  Action Needed
                </span>
              ) : isVideoPending ? (
                <span className="bg-amber-100 text-amber-900 text-[10px] font-black uppercase px-2 py-0.5 rounded-lg flex items-center gap-1 border border-black">
                  Pending Review
                </span>
              ) : null}
            </h3>
            <p className="text-xs text-black/75 font-medium">
              15–30 sec video selfie intro &amp; credential showcase to build homeowner trust.
            </p>
          </div>
        </div>

        {!isReadOnly && hasExistingVideo && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setIsReplacingVideo((v) => !v)}
              className="px-2.5 py-1.5 text-[11px] font-black text-black bg-slate-100 hover:bg-slate-200 rounded-xl border border-black transition-all cursor-pointer"
              title="Record or Upload Replacement Video"
            >
              {isReplacingVideo ? "Cancel Replace" : "Replace"}
            </button>
            <button
              type="button"
              onClick={handleRemoveVideo}
              className="p-2 text-black hover:text-red-700 hover:bg-red-50 rounded-xl border border-black transition-all cursor-pointer"
              title="Remove Video Verification"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Rejected Banner with Admin Reason */}
      {!isReadOnly && isVideoRejected && (
        <div className="mb-4 bg-red-50 border border-black p-3.5 rounded-2xl flex items-start gap-3 text-black text-xs">
          <XCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-black text-red-900">
              Video Credential Not Approved — Please Re-upload
            </p>
            <p className="font-semibold text-black">
              {profile?.videoVerificationRejectionReason ||
                "Your previous video could not be approved. Please record or upload a clear, well-lit 15–30s introduction."}
            </p>
          </div>
        </div>
      )}

      {/* Existing Video Showcase */}
      {hasExistingVideo && !mediaBlobUrl && !isCameraActive && (
        <div className="space-y-3 mb-4">
          <div className="relative rounded-2xl overflow-hidden border border-black bg-slate-900 max-h-64 flex items-center justify-center">
            <video
              src={safeExistingVideoUrl!}
              controls
              playsInline
              className="w-full max-h-64 object-contain"
            />
          </div>

          {isVideoVerified ? (
            <div className="bg-emerald-50 border border-black p-3.5 rounded-2xl flex items-center gap-3 text-black text-xs font-semibold">
              <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0" />
              <span>
                <strong>Verified Trader Video Intro Active.</strong> Homeowners can watch your
                intro on your public profile &amp; verification modal, and your profile receives
                the Video Verified matching boost.
              </span>
            </div>
          ) : isVideoPending ? (
            <div className="bg-amber-50 border border-black p-3.5 rounded-2xl flex items-center gap-3 text-black text-xs font-semibold">
              <AlertCircle className="w-5 h-5 text-amber-700 shrink-0" />
              <span>
                <strong>Pending Admin Review.</strong> Your video intro has been uploaded and will
                appear as Verified on your public profile once approved by our team.
              </span>
            </div>
          ) : null}
        </div>
      )}

      {/* Recording / Preview / Subscription Section for Trader */}
      {!isReadOnly && (
        <div className="space-y-4 pt-2 border-t border-black/15">
          {cameraError && (
            <div className="p-3 bg-red-50 border border-black rounded-xl text-xs font-bold text-black flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
              <span>{cameraError}</span>
            </div>
          )}

          {/* Live Camera Stream View */}
          {isCameraActive && (
            <div className="relative rounded-2xl overflow-hidden bg-black border border-black aspect-video flex items-center justify-center shadow-inner">
              <video
                ref={(el) => {
                  videoPreviewRef.current = el;
                  if (el && liveStreamRef.current && el.srcObject !== liveStreamRef.current) {
                    el.srcObject = liveStreamRef.current;
                    el.play().catch((e) => console.warn("Video element play error:", e));
                  }
                }}
                autoPlay
                playsInline
                muted
                className={cn(
                  "w-full h-full object-cover",
                  facingMode === "user" && "scale-x-[-1]"
                )}
              />

              <div className="absolute top-3 inset-x-3 flex items-center justify-between z-10 pointer-events-none">
                {isRecording ? (
                  <div className="bg-red-600 text-white font-black text-xs px-3 py-1 rounded-full flex items-center gap-2 animate-pulse shadow-lg pointer-events-auto">
                    <div className="w-2 h-2 rounded-full bg-white animate-ping" />
                    REC ({recordingSeconds}s / {MAX_RECORDING_SECONDS}s)
                  </div>
                ) : (
                  <div className="bg-black/70 backdrop-blur-md text-white font-bold text-[11px] px-3 py-1 rounded-full flex items-center gap-1.5 border border-white/20 pointer-events-auto">
                    <Camera className="w-3.5 h-3.5 text-amber-300" />
                    <span>{facingMode === "user" ? "Selfie Front Camera" : "Rear Camera"}</span>
                  </div>
                )}

                {!isRecording && (
                  <button
                    type="button"
                    onClick={toggleCameraFacing}
                    className="p-2 bg-black/70 hover:bg-black/90 text-white rounded-full backdrop-blur-md border border-white/20 shadow-md transition active:scale-90 pointer-events-auto cursor-pointer"
                    title="Switch Camera (Front/Back)"
                  >
                    <SwitchCamera className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="absolute bottom-3 inset-x-3 flex justify-center gap-2.5 z-10">
                {!isRecording ? (
                  <button
                    type="button"
                    onClick={startRecording}
                    className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white font-black text-xs rounded-xl shadow-lg flex items-center gap-2 transition-all active:scale-95 border border-white/20 cursor-pointer"
                  >
                    <div className="w-3 h-3 rounded-full bg-white" />
                    Start 30s Recording
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="px-5 py-2.5 bg-slate-900 hover:bg-black text-white font-black text-xs rounded-xl shadow-lg flex items-center gap-2 transition-all active:scale-95 border border-white/20 cursor-pointer"
                  >
                    <StopCircle className="w-4 h-4 text-red-400" />
                    Stop Recording ({Math.max(0, MAX_RECORDING_SECONDS - recordingSeconds)}s left)
                  </button>
                )}

                <button
                  type="button"
                  onClick={stopCamera}
                  className="px-4 py-2.5 bg-white hover:bg-slate-100 text-black font-bold text-xs rounded-xl shadow-md transition-all border border-black active:scale-95 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Video Preview after recording or file selection */}
          {mediaBlobUrl && !isCameraActive && (
            <div className="space-y-3">
              <div className="relative rounded-2xl overflow-hidden bg-black border border-black max-h-64 flex items-center justify-center">
                <video
                  src={mediaBlobUrl}
                  controls
                  playsInline
                  className="w-full max-h-64 object-contain"
                />
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleSaveVideoVerification}
                  disabled={isUploading}
                  className="flex-1 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-black text-xs border border-black shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  {isUploading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  {isUploading ? "Uploading Video..." : "Submit for Admin Verification"}
                </button>
                <button
                  type="button"
                  disabled={isUploading}
                  onClick={clearPendingMediaPreview}
                  className="px-4 py-3 bg-slate-100 hover:bg-slate-200 text-black rounded-xl font-bold text-xs border border-black transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Retake
                </button>
              </div>
            </div>
          )}

          {/* Action trigger buttons for new upload, rejected re-upload, or replacement */}
          {showUploadControls && (
            <div className="space-y-2">
              {isReplacingVideo && hasExistingVideo && !isVideoRejected && (
                <p className="text-[11px] font-bold text-amber-900 bg-amber-50 border border-black rounded-xl px-3 py-2">
                  Uploading a new video will move your Video Credential back to Pending Review
                  until approved by our Admin team.
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => startCamera("user")}
                  className="p-4 rounded-2xl border border-black bg-slate-900 text-white font-bold text-xs hover:bg-slate-800 transition-all flex items-center justify-center gap-2 shadow-sm active:scale-98 cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-indigo-300" />
                  {isVideoRejected ? "Re-record Live Video Selfie" : "Record Live Video Selfie"}
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="p-4 rounded-2xl border border-black bg-slate-50 text-black font-bold text-xs hover:bg-slate-100 transition-all flex items-center justify-center gap-2 shadow-sm active:scale-98 cursor-pointer"
                >
                  <Upload className="w-4 h-4 text-black" />
                  Upload Pre-Recorded Video (MP4/MOV/WebM, max 50MB)
                </button>

                <input
                  type="file"
                  ref={fileInputRef}
                  className="hidden"
                  accept="video/mp4,video/webm,video/quicktime,video/ogg,video/x-m4v"
                  onChange={handleFileUpload}
                />
              </div>
            </div>
          )}

          {/* Verified Video Pro Subscription Card (shown if add-on enabled OR user already subscribed) */}
          {(isVideoProAddonEnabled || isVideoProSubscriber) && (
            <div className="mt-4 p-4 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl border border-white/20 shadow-md space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-amber-400 text-black flex items-center justify-center font-black shrink-0 border border-black">
                    <Award className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-extrabold text-white text-xs">
                        Verified Video Pro Badge Subscription
                      </h4>
                      <span className="bg-amber-400 text-black font-black text-[9px] px-1.5 py-0.5 rounded border border-black">
                        £{plan.monthlyPrice.toFixed(2)} / month
                      </span>
                      {isVideoProCanceling && (
                        <span className="bg-rose-600 text-white font-black text-[9px] px-1.5 py-0.5 rounded border border-white/20 flex items-center gap-1">
                          <AlertTriangle className="w-2.5 h-2.5" />
                          Cancels on {formatPeriodDate(profile?.videoProCurrentPeriodEnd)}
                        </span>
                      )}
                      {isVideoProSubscriber &&
                        !isVideoProCanceling &&
                        profile?.videoProCurrentPeriodEnd && (
                          <span className="text-[9px] text-indigo-200 font-medium flex items-center gap-1">
                            <Calendar className="w-2.5 h-2.5" />
                            Renews on {formatPeriodDate(profile?.videoProCurrentPeriodEnd)}
                          </span>
                        )}
                    </div>
                    <p className="text-[10px] text-indigo-200">
                      Unlock priority quote placement, +{plan.matchScoreBonus} AI match points,
                      and gold trust badges.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleSubscribeVideoPro}
                  disabled={isSubscribing}
                  className={cn(
                    "px-4 py-2.5 rounded-xl font-extrabold text-xs border border-white/20 shadow-sm flex items-center justify-center gap-2 transition active:scale-98 shrink-0 cursor-pointer disabled:opacity-50",
                    isVideoProCanceling
                      ? "bg-emerald-500 hover:bg-emerald-600 text-white"
                      : isVideoProSubscriber
                      ? "bg-amber-400 hover:bg-rose-500 hover:text-white text-black"
                      : "bg-indigo-600 hover:bg-indigo-700 text-white"
                  )}
                >
                  {isSubscribing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : isVideoProCanceling ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Resume Auto-Renewal</span>
                    </>
                  ) : isVideoProSubscriber ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Subscribed (Click to Cancel)</span>
                    </>
                  ) : (
                    <>
                      <Zap className="w-4 h-4 text-amber-300" />
                      <span>Upgrade for £{plan.monthlyPrice.toFixed(2)}/mo</span>
                    </>
                  )}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] pt-1">
                <div className="p-2 bg-white/10 rounded-xl border border-white/20">
                  <p className="text-[9px] font-extrabold uppercase text-indigo-200">
                    Matching Bonus
                  </p>
                  <p className="font-extrabold text-amber-300 text-xs mt-0.5">
                    +{plan.matchScoreBonus} Signal Points
                  </p>
                </div>
                <div className="p-2 bg-white/10 rounded-xl border border-white/20">
                  <p className="text-[9px] font-extrabold uppercase text-indigo-200">
                    Quote Positioning
                  </p>
                  <p className="font-extrabold text-emerald-300 text-xs mt-0.5">
                    Priority Top Slot
                  </p>
                </div>
                <div className="p-2 bg-white/10 rounded-xl border border-white/20">
                  <p className="text-[9px] font-extrabold uppercase text-indigo-200">
                    Profile Trust Badge
                  </p>
                  <p className="font-extrabold text-white text-xs mt-0.5">Verified Video Pro</p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {showRemoveVideoConfirm && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[120] flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-black space-y-4">
            <div className="text-center space-y-2">
              <h4 className="text-base font-black text-black">Remove Video Credential?</h4>
              <p className="text-xs text-black leading-relaxed">
                Are you sure you want to remove your Video Credential Verification? You can
                record or upload a new one anytime.
              </p>
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={isRemoving}
                onClick={() => setShowRemoveVideoConfirm(false)}
                className="flex-1 py-2.5 rounded-xl border border-black text-black text-xs font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isRemoving}
                onClick={executeRemoveVideo}
                className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-xs font-black border border-black hover:bg-red-700 cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {isRemoving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Remove Video
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
