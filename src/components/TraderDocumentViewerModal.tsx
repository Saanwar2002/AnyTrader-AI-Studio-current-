import React, { useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  ShieldCheck,
  Flame,
  UserCheck,
  Video,
  Building,
  AlertTriangle,
  CheckCircle2,
  FileText,
  ExternalLink,
  Download,
  Lock,
  Calendar,
  Sparkles,
  Check,
  Clock,
  Shield,
} from "lucide-react";
import { getTraderUnifiedTrustBadges } from "@/src/lib/trustBadges";
import { cn } from "@/src/lib/utils";
import { openSafeExternalUrl, sanitizeExternalUrl } from "@/src/lib/safeExternalUrl";

interface TraderDocumentViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  trader: any;
  initialBadgeId?: string;
}

export const TraderDocumentViewerModal: React.FC<TraderDocumentViewerModalProps> = ({
  isOpen,
  onClose,
  trader,
  initialBadgeId,
}) => {
  const badges = useMemo(
    () => (trader ? getTraderUnifiedTrustBadges(trader) : []),
    [trader]
  );

  const [selectedBadgeId, setSelectedBadgeId] = useState<string>("liability_insurance");

  useEffect(() => {
    if (!isOpen || badges.length === 0) return;
    if (initialBadgeId && badges.some((b) => b.id === initialBadgeId)) {
      setSelectedBadgeId(initialBadgeId);
    } else {
      setSelectedBadgeId(badges[0].id);
    }
  }, [isOpen, initialBadgeId, trader?.uid, trader?.id, badges]);

  if (!isOpen || !trader) return null;

  const activeBadge = badges.find((b) => b.id === selectedBadgeId) || badges[0];
  const approvedCount = badges.filter((b) => b.status === "approved").length;
  const verifStatus = String(trader.verificationStatus || "").trim().toLowerCase();
  const isTraderVerified = Boolean(
    trader.isVerified === true ||
      trader.verifiedTrader === true ||
      trader.verified === true ||
      ["verified", "vetted", "auditioned"].includes(verifStatus)
  );

  const safeAttachmentUrl =
    activeBadge && !activeBadge.isPrivateKyc
      ? sanitizeExternalUrl(activeBadge.docUrl)
      : null;

  const getBadgeIcon = (iconName: string, className: string = "w-4 h-4") => {
    switch (iconName) {
      case "ShieldCheck":
        return <ShieldCheck className={className} />;
      case "Flame":
        return <Flame className={className} />;
      case "UserCheck":
        return <UserCheck className={className} />;
      case "Video":
        return <Video className={className} />;
      case "Building":
        return <Building className={className} />;
      default:
        return <CheckCircle2 className={className} />;
    }
  };

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-[120] bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
        onClick={onClose}
      >
        <motion.div
          initial={{ scale: 0.95, opacity: 0, y: 20 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.95, opacity: 0, y: 20 }}
          transition={{ type: "spring", damping: 25, stiffness: 300 }}
          className="bg-white rounded-3xl border border-black shadow-2xl w-full max-w-3xl overflow-hidden my-auto flex flex-col max-h-[90vh]"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="bg-slate-900 text-white p-5 sm:p-6 relative border-b border-white/20 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="absolute top-4 right-4 p-2 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-4">
              <div className="w-14 h-14 rounded-2xl bg-slate-800 border border-white/20 overflow-hidden flex items-center justify-center text-white text-2xl font-black shrink-0">
                {trader.avatarUrl ? (
                  <img
                    src={trader.avatarUrl}
                    alt={trader.name || "Tradesperson"}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  trader.name?.charAt(0) || "T"
                )}
              </div>
              <div className="min-w-0 pr-8">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-xl sm:text-2xl font-black text-white truncate">
                    {trader.name || trader.businessName || "Tradesperson"}
                  </h2>
                  {isTraderVerified ? (
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 text-[10px] font-extrabold uppercase tracking-wider flex items-center gap-1">
                      <Sparkles className="w-3 h-3" /> Trust Verified
                    </span>
                  ) : verifStatus === "pending" || verifStatus === "provisional" ? (
                    <span className="px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-400/40 text-[10px] font-extrabold uppercase tracking-wider flex items-center gap-1">
                      <Clock className="w-3 h-3" /> Verification Pending
                    </span>
                  ) : (
                    <span className="px-2.5 py-0.5 rounded-full bg-slate-700 text-slate-200 border border-white/20 text-[10px] font-extrabold uppercase tracking-wider flex items-center gap-1">
                      <Shield className="w-3 h-3" /> Unverified
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-300 font-medium truncate mt-0.5">
                  {trader.businessName || trader.trades?.[0] || "AnyTrader Tradesperson"}
                </p>
              </div>
            </div>

            {/* Truthful Trust Checks Summary */}
            <div className="mt-4 p-3 bg-slate-800/90 rounded-2xl border border-white/20 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <div
                  className={cn(
                    "w-2.5 h-2.5 rounded-full",
                    approvedCount > 0 ? "bg-emerald-400" : "bg-amber-400"
                  )}
                />
                <span className="font-bold text-slate-100">
                  {approvedCount} of {badges.length} Verification Checks Active
                </span>
              </div>
              <span className="text-[10px] font-extrabold text-slate-200 uppercase tracking-widest bg-slate-900 px-2.5 py-1 rounded-full border border-white/20">
                Admin Audited
              </span>
            </div>
          </div>

          {/* 5 Unified Checkmark Tab Bar */}
          <div className="bg-slate-100 p-2 sm:p-3 border-b border-black overflow-x-auto no-scrollbar flex items-center gap-2 shrink-0">
            {badges.map((badge) => {
              const isSelected = badge.id === selectedBadgeId;
              const isApproved = badge.status === "approved";
              const isExpired = badge.status === "expired";
              const isPending = badge.status === "pending";

              return (
                <button
                  key={badge.id}
                  type="button"
                  onClick={() => setSelectedBadgeId(badge.id)}
                  className={cn(
                    "px-3 py-2 rounded-2xl text-xs font-bold transition-all flex items-center gap-2 shrink-0 border cursor-pointer relative",
                    isSelected
                      ? "bg-white text-black border-black shadow-sm"
                      : "bg-slate-200/80 text-black border-black/20 hover:bg-white",
                    isExpired && "border-red-600 bg-red-50 text-black"
                  )}
                >
                  <div
                    className={cn(
                      "w-5 h-5 rounded-full flex items-center justify-center shrink-0 text-white font-bold",
                      isApproved
                        ? "bg-emerald-600"
                        : isExpired
                        ? "bg-red-600"
                        : isPending
                        ? "bg-amber-500"
                        : "bg-slate-500"
                    )}
                  >
                    {isApproved ? (
                      <Check className="w-3 h-3 stroke-[3]" />
                    ) : isExpired ? (
                      <AlertTriangle className="w-3 h-3" />
                    ) : isPending ? (
                      <Clock className="w-3 h-3" />
                    ) : (
                      <Lock className="w-3 h-3" />
                    )}
                  </div>

                  <div className="text-left min-w-0">
                    <p className="text-[11px] font-black text-black leading-tight truncate">
                      {badge.shortLabel}
                    </p>
                    <p
                      className={cn(
                        "text-[9px] font-bold uppercase tracking-wider truncate",
                        isApproved
                          ? "text-emerald-800"
                          : isExpired
                          ? "text-red-700"
                          : isPending
                          ? "text-amber-800"
                          : "text-slate-700"
                      )}
                    >
                      {isApproved
                        ? "Verified"
                        : isExpired
                        ? "Expired"
                        : isPending
                        ? "Pending"
                        : "Unverified"}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active Badge Detailed Panel */}
          <div className="p-5 sm:p-6 overflow-y-auto space-y-5 flex-1">
            {activeBadge && (
              <div className="space-y-4">
                {/* Status Callout Banner */}
                <div
                  className={cn(
                    "p-4 rounded-2xl border border-black flex items-start gap-3.5",
                    activeBadge.status === "approved"
                      ? "bg-emerald-50 text-black"
                      : activeBadge.status === "expired"
                      ? "bg-red-50 text-black"
                      : activeBadge.status === "pending"
                      ? "bg-amber-50 text-black"
                      : "bg-slate-50 text-black"
                  )}
                >
                  <div
                    className={cn(
                      "p-2.5 rounded-xl shrink-0 text-white border border-black",
                      activeBadge.status === "approved"
                        ? "bg-emerald-600"
                        : activeBadge.status === "expired"
                        ? "bg-red-600"
                        : activeBadge.status === "pending"
                        ? "bg-amber-600"
                        : "bg-slate-700"
                    )}
                  >
                    {getBadgeIcon(activeBadge.iconName, "w-6 h-6")}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <h3 className="font-black text-base sm:text-lg text-black tracking-tight">
                        {activeBadge.categorySpecificName}
                      </h3>
                      <span
                        className={cn(
                          "px-3 py-1 rounded-full text-xs font-black uppercase tracking-wider border border-black",
                          activeBadge.status === "approved"
                            ? "bg-emerald-200 text-black"
                            : activeBadge.status === "expired"
                            ? "bg-red-200 text-black"
                            : activeBadge.status === "pending"
                            ? "bg-amber-200 text-black"
                            : "bg-slate-200 text-black"
                        )}
                      >
                        {activeBadge.status === "approved"
                          ? "Verified"
                          : activeBadge.status === "expired"
                          ? "Expired"
                          : activeBadge.status === "pending"
                          ? "Pending Review"
                          : "Not Uploaded"}
                      </span>
                    </div>

                    <p className="text-xs font-medium text-black mt-1 leading-relaxed">
                      {activeBadge.autoCheckMessage}
                    </p>
                  </div>
                </div>

                {/* Metadata Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-black">
                    <p className="text-[10px] font-extrabold text-slate-600 uppercase tracking-widest">
                      Verification Authority
                    </p>
                    <p className="text-sm font-bold text-black mt-1 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
                      {activeBadge.verifiedProvider || "AnyTrader Compliance"}
                    </p>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-black">
                    <p className="text-[10px] font-extrabold text-slate-600 uppercase tracking-widest">
                      Reference / Record Status
                    </p>
                    <p className="text-sm font-mono font-bold text-black mt-1 flex items-center gap-1.5">
                      <FileText className="w-4 h-4 text-slate-700 shrink-0" />
                      {activeBadge.policyOrRegNumber || "Not provided"}
                    </p>
                  </div>

                  {activeBadge.expiryDate && (
                    <div className="p-3.5 rounded-2xl bg-slate-50 border border-black sm:col-span-2">
                      <p className="text-[10px] font-extrabold text-slate-600 uppercase tracking-widest">
                        Expiration & Renewal Status
                      </p>
                      <p
                        className={cn(
                          "text-sm font-bold mt-1 flex items-center gap-2",
                          activeBadge.isExpired ? "text-red-700 font-black" : "text-black"
                        )}
                      >
                        <Calendar className="w-4 h-4 text-slate-700 shrink-0" />
                        {activeBadge.isExpired ? (
                          <>EXPIRED on {new Date(activeBadge.expiryDate).toLocaleDateString("en-GB")}</>
                        ) : (
                          <>Valid until {new Date(activeBadge.expiryDate).toLocaleDateString("en-GB")}</>
                        )}
                      </p>
                    </div>
                  )}
                </div>

                {/* Document Attachment / Privacy Shield Panel */}
                <div className="p-4 bg-slate-900 text-white rounded-2xl border border-white/20 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                      {activeBadge.isPrivateKyc ? (
                        <Lock className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <FileText className="w-4 h-4 text-blue-400" />
                      )}
                      {activeBadge.id === "video_credentials"
                        ? "Credential Video Preview"
                        : "Privacy-Protected Verification Record"}
                    </h4>
                    <span className="text-[10px] font-extrabold text-slate-300 uppercase tracking-widest">
                      {activeBadge.isPrivateKyc ? "UK GDPR Redacted" : "Verified Media"}
                    </span>
                  </div>

                  {activeBadge.id === "video_credentials" ? (
                    <div className="w-full rounded-xl overflow-hidden bg-black border border-white/20 aspect-video relative">
                      {safeAttachmentUrl ? (
                        <video
                          src={safeAttachmentUrl}
                          controls
                          className="w-full h-full object-cover"
                          poster={trader.avatarUrl}
                        >
                          Your browser does not support the video tag.
                        </video>
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-slate-300">
                          <Video className="w-8 h-8 text-slate-400 mb-2" />
                          <p className="text-xs font-bold">
                            {activeBadge.status === "pending"
                              ? "Credential video is currently awaiting Admin approval."
                              : "No verified credential video uploaded yet."}
                          </p>
                        </div>
                      )}
                    </div>
                  ) : activeBadge.isPrivateKyc ? (
                    <div className="rounded-xl border border-white/20 bg-slate-800/80 p-5 text-center space-y-2">
                      <div className="w-10 h-10 rounded-full bg-slate-900 border border-white/20 flex items-center justify-center mx-auto">
                        <Lock className="w-5 h-5 text-emerald-400" />
                      </div>
                      <p className="text-xs font-bold text-white">
                        {activeBadge.status === "approved"
                          ? "Original document verified & stored securely by AnyTrader"
                          : activeBadge.status === "pending"
                          ? "Document received and awaiting private Admin compliance check"
                          : activeBadge.status === "expired"
                          ? "Document expired — awaiting updated renewal upload"
                          : "No verified document on file yet"}
                      </p>
                      <p className="text-[11px] text-slate-300 max-w-md mx-auto leading-relaxed">
                        To protect personal data under UK GDPR, raw passport scans, policy schedules, and private KYC files are only accessible to the tradesperson and AnyTrader Compliance Administrators.
                      </p>
                    </div>
                  ) : safeAttachmentUrl ? (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/20 bg-slate-800/80 p-4">
                      <span className="text-xs font-bold text-white truncate">
                        {activeBadge.docName || "Verified_Document"}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => openSafeExternalUrl(safeAttachmentUrl)}
                          className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> View
                        </button>
                        <a
                          href={safeAttachmentUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-white rounded-xl text-xs font-bold flex items-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5" /> Open
                        </a>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </div>

          {/* Footer Close */}
          <div className="bg-slate-50 p-4 border-t border-black flex items-center justify-between shrink-0">
            <p className="text-[11px] text-black font-medium">
              AnyTrader monitors uploaded certificate expiry dates and requires Admin approval for all compliance records.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-black text-white text-xs font-bold transition-all shadow-sm cursor-pointer shrink-0 ml-3"
            >
              Close
            </button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
};
