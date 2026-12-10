import React, { useMemo } from "react";
import {
  Shield,
  ChevronDown,
  AlertCircle,
  Zap,
  Loader2,
  Upload,
  ExternalLink,
  Clock,
  CheckCircle2,
  FileText,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { AiProfileOptimizerSection } from "../AiProfileOptimizerSection";
import { TraderVideoVerificationCard } from "../TraderVideoVerificationCard";
import { cn } from "@/src/lib/utils";
import { openSafeExternalUrl, sanitizeExternalUrl } from "@/src/lib/safeExternalUrl";
import {
  canDocumentBeUploadedOrRenewed,
  getDaysUntilExpiry,
  getEffectiveDocumentStatus,
  getRequiredVerificationChecklist,
  getTodayUtcDateString,
  isDocumentExpiringSoon,
  summarizeTraderDocumentHealth,
} from "@/src/lib/verificationComplianceHelpers";

interface TrustVerificationCardProps {
  profile: any;
  user: any;
  onUpdateProfile: (updates: any) => void;
  isVerificationExpanded: boolean;
  setIsVerificationExpanded: (val: boolean) => void;
  verificationError: string | null;
  expiryDates: Record<string, string>;
  setExpiryDates: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  policyNumbers: Record<string, string>;
  setPolicyNumbers: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  privacyConsent: Record<string, boolean>;
  setPrivacyConsent: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  handleVerificationUpload: (
    e: React.ChangeEvent<HTMLInputElement>,
    certType: string
  ) => void;
  isUploading: boolean;
  uploadingCertType?: string | null;
  onOpenPayments?: () => void;
  onOpenEditProfile?: () => void;
}

export const TrustVerificationCard: React.FC<TrustVerificationCardProps> = ({
  profile,
  user,
  onUpdateProfile,
  isVerificationExpanded,
  setIsVerificationExpanded,
  verificationError,
  expiryDates,
  setExpiryDates,
  policyNumbers,
  setPolicyNumbers,
  privacyConsent,
  setPrivacyConsent,
  handleVerificationUpload,
  isUploading,
  uploadingCertType,
  onOpenPayments,
  onOpenEditProfile,
}) => {
  const checklist = useMemo(
    () => getRequiredVerificationChecklist(profile),
    [profile?.trades, profile?.subcategories]
  );

  const health = useMemo(
    () => summarizeTraderDocumentHealth(profile?.verificationDocs || []),
    [profile?.verificationDocs]
  );

  const todayMinDate = getTodayUtcDateString();
  const verifStatus = String(profile?.verificationStatus || "unverified").toLowerCase();

  return (
    <div className="space-y-4">
      {/* AI Profile Optimization & Readiness Coach */}
      <AiProfileOptimizerSection
        profile={profile}
        onUpdateProfile={onUpdateProfile}
        onOpenVerification={() => {
          setIsVerificationExpanded(true);
          setTimeout(() => {
            document.getElementById("verification")?.scrollIntoView({ behavior: "smooth", block: "start" });
          }, 120);
        }}
        onOpenPayments={onOpenPayments}
        onOpenEditProfile={onOpenEditProfile}
      />

      {/* Trader Video Credential Verification */}
      <div id="trader-video-verification" className="scroll-mt-24">
        <TraderVideoVerificationCard
          profile={profile}
          onUpdateProfile={onUpdateProfile}
        />
      </div>

      {/* Verification Center Card */}
      <div
        id="verification"
        className="bg-white rounded-[2rem] border border-black shadow-md bg-gradient-to-b from-white to-slate-50/50 overflow-hidden"
      >
        <button
          type="button"
          onClick={() => setIsVerificationExpanded(!isVerificationExpanded)}
          className="w-full p-5 sm:p-6 flex items-center justify-between hover:bg-slate-50 transition-colors text-left cursor-pointer"
        >
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 bg-blue-50 rounded-2xl border border-black flex items-center justify-center text-blue-600 shadow-xs shrink-0">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-black text-black leading-tight">
                Verification Center
              </h3>
              <p className="text-xs text-black font-medium">
                Manage Photo ID, insurance &amp; UK trade certificates ({checklist.length} required)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span
              className={cn(
                "text-[10px] font-black px-3 py-1.5 rounded-xl uppercase tracking-wider shadow-xs border border-black text-black",
                verifStatus === "verified" || verifStatus === "vetted" || verifStatus === "auditioned"
                  ? "bg-green-100"
                  : verifStatus === "pending" || verifStatus === "provisional"
                  ? "bg-amber-100"
                  : verifStatus === "rejected" || verifStatus === "revoked" || verifStatus === "expired"
                  ? "bg-red-100"
                  : "bg-slate-100"
              )}
            >
              {profile.verificationStatus || "Unverified"}
            </span>
            <motion.div
              animate={{ rotate: isVerificationExpanded ? 180 : 0 }}
              transition={{ duration: 0.2 }}
            >
              <ChevronDown className="w-5 h-5 text-black" />
            </motion.div>
          </div>
        </button>

        <AnimatePresence>
          {isVerificationExpanded && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.3 }}
            >
              <div className="p-5 sm:p-6 pt-0 border-t border-black">
                {/* Compact Compliance Health Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-4">
                  <div className="p-2.5 rounded-xl bg-green-50 border border-black">
                    <p className="text-[10px] font-bold uppercase text-black">Approved</p>
                    <p className="text-base font-black text-black">{health.approvedActiveDocs.length}</p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-black">
                    <p className="text-[10px] font-bold uppercase text-black">In Review</p>
                    <p className="text-base font-black text-black">{health.pendingDocs.length}</p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-amber-100/70 border border-black">
                    <p className="text-[10px] font-bold uppercase text-black">Expiring (&lt;30d)</p>
                    <p className="text-base font-black text-black">{health.expiringSoonDocs.length}</p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-red-50 border border-black">
                    <p className="text-[10px] font-bold uppercase text-black">Action Needed</p>
                    <p className="text-base font-black text-black">
                      {health.expiredDocs.length + health.rejectedDocs.length}
                    </p>
                  </div>
                </div>

                {user?.isAnonymous && (
                  <div className="mb-4 p-3.5 bg-amber-50 border border-black rounded-2xl flex items-start gap-2.5 mt-4">
                    <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-xs font-black text-black">Guest Account</p>
                      <p className="text-[11px] text-black leading-relaxed font-medium">
                        You are currently in guest preview. Sign in with a registered account to upload and verify compliance documents.
                      </p>
                    </div>
                  </div>
                )}

                {verificationError && (
                  <div className="mb-4 p-3 bg-red-50 border border-black rounded-2xl text-red-700 text-xs font-bold flex items-center gap-2 mt-4">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{verificationError}</span>
                  </div>
                )}

                <div className="space-y-3.5 mt-4">
                  {checklist.map((item, idx) => {
                    const cert = item.certType;
                    const existingDoc = profile.verificationDocs?.find(
                      (d: any) => d.type === cert
                    );
                    const effectiveStatus = getEffectiveDocumentStatus(existingDoc);
                    const expiringSoon = isDocumentExpiringSoon(existingDoc);
                    const daysLeft = getDaysUntilExpiry(existingDoc?.expiryDate);
                    const canUpload = canDocumentBeUploadedOrRenewed(existingDoc);
                    const isThisCertUploading =
                      isUploading && (!uploadingCertType || uploadingCertType === cert);
                    const safeDocUrl = sanitizeExternalUrl(existingDoc?.fileUrl);
                    const inputKey = `cert-${idx}`;

                    const statusBadgeLabel =
                      effectiveStatus === "approved"
                        ? expiringSoon
                          ? "Expiring Soon"
                          : "Approved"
                        : effectiveStatus === "expired"
                        ? "Expired"
                        : effectiveStatus === "rejected"
                        ? "Rejected"
                        : effectiveStatus === "pending"
                        ? "Pending Review"
                        : "Required";

                    const statusBadgeClass =
                      effectiveStatus === "approved" && !expiringSoon
                        ? "bg-green-100 text-black"
                        : effectiveStatus === "expired" || effectiveStatus === "rejected"
                        ? "bg-red-100 text-black"
                        : effectiveStatus === "pending" || expiringSoon
                        ? "bg-amber-100 text-black"
                        : "bg-slate-200 text-black";

                    return (
                      <div
                        key={cert}
                        className={cn(
                          "p-4 rounded-2xl border border-black space-y-3",
                          item.isBaseRequirement ? "bg-blue-50/30" : "bg-slate-50"
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-black text-black">{cert}</p>
                            <p className="text-[10px] text-slate-700 font-medium">
                              {item.subtitle}
                            </p>

                            {existingDoc?.rejectionReason && effectiveStatus === "rejected" && (
                              <p className="text-[11px] text-red-700 font-bold mt-1.5 bg-red-50 px-2.5 py-1.5 rounded-lg border border-black">
                                Rejected: {existingDoc.rejectionReason}
                              </p>
                            )}

                            {existingDoc?.autoCheck && effectiveStatus !== "rejected" && (
                              <div className="mt-1.5 p-2 bg-white rounded-lg border border-black">
                                <div className="flex items-center gap-1 mb-0.5">
                                  <Zap className="w-3 h-3 text-blue-600" />
                                  <span className="text-[9px] font-black text-blue-700 uppercase tracking-wider">
                                    Verification Queue
                                  </span>
                                </div>
                                <p className="text-[10px] text-black font-medium">
                                  {existingDoc.autoCheck.message}
                                </p>
                              </div>
                            )}

                            {existingDoc && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-black">
                                {existingDoc.fileName && (
                                  <span className="inline-flex items-center gap-1 font-bold">
                                    <FileText className="w-3 h-3 text-slate-600" />
                                    {existingDoc.fileName}
                                  </span>
                                )}
                                {existingDoc.policyOrRegNumber && (
                                  <span className="font-mono font-bold bg-white px-1.5 py-0.5 rounded border border-black/30">
                                    Ref: {existingDoc.policyOrRegNumber}
                                  </span>
                                )}
                                {existingDoc.expiryDate && (
                                  <span
                                    className={cn(
                                      "font-bold inline-flex items-center gap-1",
                                      effectiveStatus === "expired"
                                        ? "text-red-700 font-black"
                                        : expiringSoon
                                        ? "text-amber-800 font-black"
                                        : "text-black"
                                    )}
                                  >
                                    <Clock className="w-3 h-3" />
                                    Expires:{" "}
                                    {new Date(existingDoc.expiryDate).toLocaleDateString("en-GB")}
                                    {effectiveStatus === "expired" && " (EXPIRED)"}
                                    {expiringSoon &&
                                      typeof daysLeft === "number" &&
                                      ` (${Math.max(0, daysLeft)}d left)`}
                                  </span>
                                )}
                                {safeDocUrl && (
                                  <button
                                    type="button"
                                    onClick={() => openSafeExternalUrl(safeDocUrl)}
                                    className="inline-flex items-center gap-1 text-blue-700 hover:underline font-bold cursor-pointer"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    View Uploaded File
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          <span
                            className={cn(
                              "text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase border border-black shrink-0",
                              statusBadgeClass
                            )}
                          >
                            {statusBadgeLabel}
                          </span>
                        </div>

                        {canUpload && !user?.isAnonymous && (
                          <div className="space-y-2.5 pt-2 border-t border-black/15">
                            {expiringSoon && effectiveStatus === "approved" && (
                              <p className="text-[11px] font-bold text-amber-900 bg-amber-50 p-2 rounded-xl border border-black">
                                This certificate expires soon. Upload your renewal now to keep your Verified status uninterrupted.
                              </p>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <div className="space-y-1">
                                <label
                                  htmlFor={`expiry-${inputKey}`}
                                  className="text-[10px] font-bold text-black uppercase block"
                                >
                                  Expiry Date *
                                </label>
                                <input
                                  id={`expiry-${inputKey}`}
                                  type="date"
                                  className="w-full p-2 bg-white rounded-xl border border-black text-xs font-bold text-black focus:ring-2 focus:ring-blue-500 outline-none"
                                  value={expiryDates[cert] || ""}
                                  onChange={(e) =>
                                    setExpiryDates((prev) => ({
                                      ...prev,
                                      [cert]: e.target.value,
                                    }))
                                  }
                                  min={todayMinDate}
                                />
                              </div>

                              <div className="space-y-1">
                                <label
                                  htmlFor={`ref-${inputKey}`}
                                  className="text-[10px] font-bold text-black uppercase block"
                                >
                                  Policy / Registration # (Optional)
                                </label>
                                <input
                                  id={`ref-${inputKey}`}
                                  type="text"
                                  maxLength={64}
                                  placeholder="e.g. Gas Safe ID or Policy #"
                                  className="w-full p-2 bg-white rounded-xl border border-black text-xs font-bold text-black placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500 outline-none"
                                  value={
                                    policyNumbers[cert] ??
                                    existingDoc?.policyOrRegNumber ??
                                    ""
                                  }
                                  onChange={(e) =>
                                    setPolicyNumbers((prev) => ({
                                      ...prev,
                                      [cert]: e.target.value,
                                    }))
                                  }
                                />
                              </div>
                            </div>

                            <div className="flex items-start gap-2 p-2 bg-white/80 rounded-xl border border-black">
                              <input
                                type="checkbox"
                                id={`consent-${inputKey}`}
                                className="mt-0.5 rounded border-black text-blue-600 focus:ring-blue-500"
                                checked={privacyConsent[cert] || false}
                                onChange={(e) =>
                                  setPrivacyConsent((prev) => ({
                                    ...prev,
                                    [cert]: e.target.checked,
                                  }))
                                }
                              />
                              <label
                                htmlFor={`consent-${inputKey}`}
                                className="text-[10px] text-black leading-tight font-medium cursor-pointer"
                              >
                                I consent to secure processing of this document by AnyTrader in accordance with UK GDPR.
                              </label>
                            </div>

                            <div className="relative">
                              <input
                                type="file"
                                id={`file-${inputKey}`}
                                className="sr-only"
                                accept=".pdf,image/jpeg,image/png,image/webp,image/heic,image/heif"
                                onChange={(e) => handleVerificationUpload(e, cert)}
                                disabled={isUploading || !privacyConsent[cert]}
                              />
                              <label
                                htmlFor={`file-${inputKey}`}
                                className={cn(
                                  "w-full flex items-center justify-center gap-2 p-2.5 rounded-xl border border-dashed text-xs font-bold transition-all",
                                  isThisCertUploading
                                    ? "bg-slate-50 border-black text-black cursor-wait"
                                    : privacyConsent[cert] && !isUploading
                                    ? "border-black bg-white text-black hover:border-blue-600 hover:bg-blue-50/40 cursor-pointer"
                                    : "border-black text-slate-500 cursor-not-allowed bg-slate-100"
                                )}
                              >
                                {isThisCertUploading ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Upload className="w-3.5 h-3.5" />
                                )}
                                {isThisCertUploading
                                  ? "Uploading & Submitting..."
                                  : effectiveStatus === "expired" || expiringSoon
                                  ? "Upload Renewal Document (PDF / Image, max 15MB)"
                                  : existingDoc
                                  ? "Replace Document (PDF / Image, max 15MB)"
                                  : "Upload Document (PDF / Image, max 15MB)"}
                              </label>
                            </div>
                          </div>
                        )}

                        {!canUpload && effectiveStatus === "approved" && (
                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-800 pt-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span>Verified &amp; active. Renewal opens automatically 30 days before expiry.</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
