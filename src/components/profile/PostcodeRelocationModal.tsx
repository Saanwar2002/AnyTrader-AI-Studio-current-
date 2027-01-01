import React, { useCallback, useEffect, useState } from "react";
import {
  X,
  MapPin,
  Upload,
  FileText,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  Clock,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { auth, uploadStorageFile } from "@/src/firebase";
import { cn } from "@/src/lib/utils";
import {
  evaluatePostcodeAgainstAllowedRules,
  parseUkPostcode,
  resolveLaunchPostcodePolicy,
} from "@/src/lib/launchPostcodePolicy";

interface PostcodeRelocationModalProps {
  open: boolean;
  onClose: () => void;
  userId: string;
  currentPostcode: string;
  platformConfig: Record<string, any> | null;
}

interface UploadedDoc {
  name: string;
  url: string;
  storagePath: string;
  documentType: string;
}

interface MyRelocationRequest {
  id: string;
  currentPostcode: string;
  requestedPostcode: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  reviewNotes?: string;
  createdAt?: string;
  reviewedAt?: string | null;
  supportingDocs?: Array<{
    type: string;
    fileUrl: string;
    storagePath: string;
    fileName?: string;
  }>;
}

const DOC_TYPES = [
  "Utility Bill (Gas / Electric / Water)",
  "Council Tax Statement",
  "Tenancy Agreement / Mortgage Letter",
  "Companies House / Business Proof",
  "Driving Licence (Updated Address)",
  "Other Address Proof",
];

export const PostcodeRelocationModal: React.FC<PostcodeRelocationModalProps> = ({
  open,
  onClose,
  userId,
  currentPostcode,
  platformConfig,
}) => {
  const [requestedPostcode, setRequestedPostcode] = useState("");
  const [reason, setReason] = useState("");
  const [selectedDocType, setSelectedDocType] = useState(DOC_TYPES[0]);
  const [uploadedDocs, setUploadedDocs] = useState<UploadedDoc[]>([]);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [historyLoading, setHistoryLoading] = useState(false);
  const [history, setHistory] = useState<MyRelocationRequest[]>([]);

  const policy = resolveLaunchPostcodePolicy(platformConfig);
  const parsedRequested = requestedPostcode.trim() ? parseUkPostcode(requestedPostcode) : null;
  const targetAreaCheck = requestedPostcode.trim()
    ? policy.enabled
      ? evaluatePostcodeAgainstAllowedRules(requestedPostcode, policy.allowedPostcodes)
      : { allowed: !!parsedRequested, reason: parsedRequested ? undefined : "Enter a valid UK postcode." }
    : null;

  const hasPendingRequest = history.some((h) => h.status === "pending");

  const loadMyRequests = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      const res = await fetch("/api/account/postcode-change-requests/mine", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setHistory(Array.isArray(data.requests) ? data.requests : []);
      }
    } catch {
      // ignore non-fatal history load error
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadMyRequests();
    }
  }, [open, loadMyRequests]);

  if (!open) return null;

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Supporting document must be under 10 MB.");
      return;
    }
    setUploading(true);
    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
      const storagePath = `users/${userId}/private/postcode-change/${Date.now()}_${safeName}`;
      const downloadUrl = await uploadStorageFile(file, storagePath, {
        contentType: file.type || "application/octet-stream",
      });
      setUploadedDocs((prev) => [
        ...prev,
        {
          name: file.name,
          url: downloadUrl,
          storagePath,
          documentType: selectedDocType,
        },
      ]);
      toast.success(`Uploaded "${file.name}".`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to upload supporting document.");
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (hasPendingRequest) {
      toast.error("You already have a pending postcode change request under review.");
      return;
    }
    if (!parsedRequested) {
      toast.error("Please enter a valid full UK postcode (e.g. B1 1AA).");
      return;
    }
    if (targetAreaCheck && !targetAreaCheck.allowed) {
      toast.error(
        `Relocation to ${parsedRequested.normalized} is not available yet because that postcode area is not open.`
      );
      return;
    }
    if (reason.trim().length < 10) {
      toast.error("Please explain your relocation reason in at least 10 characters.");
      return;
    }
    if (uploadedDocs.length === 0) {
      toast.error("Please upload at least one supporting document (e.g. utility bill, council tax, or business proof).");
      return;
    }

    setSubmitting(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Not signed in.");
      const res = await fetch("/api/account/postcode-change-requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          requestedPostcode: parsedRequested.normalized,
          reason: reason.trim(),
          supportingDocs: uploadedDocs.map((d) => ({
            type: d.documentType,
            fileUrl: d.url,
            storagePath: d.storagePath,
            fileName: d.name,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to submit postcode relocation request.");
      }
      toast.success("Relocation request submitted! Admin will review your documents and notify you by email.");
      setRequestedPostcode("");
      setReason("");
      setUploadedDocs([]);
      await loadMyRequests();
    } catch (err: any) {
      toast.error(err?.message || "Could not submit relocation request.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] bg-black/60 flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-xl bg-white rounded-2xl border border-black shadow-2xl p-6 space-y-5 text-black my-auto max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 border-b border-black/15 pb-3">
          <div>
            <h3 className="text-base font-black text-black flex items-center gap-2">
              <MapPin className="w-4 h-4 text-blue-600" />
              Request Profile Postcode Relocation
            </h3>
            <p className="text-xs text-black/75 mt-0.5">
              Direct postcode edits are locked during regional launch. If you have moved to another open launch area, submit your new postcode and supporting proof for Admin approval.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-black hover:bg-slate-100"
            aria-label="Close modal"
          >
            <X className="w-4 h-4 text-black" />
          </button>
        </div>

        {/* Current Postcode Banner */}
        <div className="flex items-center justify-between p-3 rounded-xl border border-black bg-slate-50 text-xs">
          <span className="font-bold text-black/70 uppercase">Current Registered Postcode</span>
          <span className="font-mono font-black text-black text-sm">{currentPostcode || "Not Set"}</span>
        </div>

        {hasPendingRequest ? (
          <div className="p-4 rounded-xl border border-black bg-amber-50 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-black uppercase text-black">
              <Clock className="w-4 h-4 text-amber-700" />
              Relocation Request Under Review
            </div>
            <p className="text-xs text-black/80">
              You already have a pending postcode change request. Our admin team will review your supporting documents and email you once processed.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* New Postcode */}
            <div className="space-y-1.5">
              <label className="text-xs font-black uppercase text-black block">
                New UK Postcode
              </label>
              <input
                type="text"
                required
                value={requestedPostcode}
                onChange={(e) => setRequestedPostcode(e.target.value.toUpperCase())}
                placeholder="e.g. B1 1AA"
                className="w-full px-3 py-2.5 rounded-xl border border-black bg-white font-mono text-sm font-bold text-black uppercase"
              />
              {targetAreaCheck && (
                <div
                  className={cn(
                    "p-2.5 rounded-lg border border-black text-xs font-bold flex items-center gap-2",
                    targetAreaCheck.allowed ? "bg-emerald-50 text-black" : "bg-red-50 text-black"
                  )}
                >
                  {targetAreaCheck.allowed ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-red-700 shrink-0" />
                  )}
                  <span>
                    {targetAreaCheck.allowed
                      ? `Open launch area verified (${parsedRequested?.normalized}). Eligible for relocation review.`
                      : targetAreaCheck.reason ||
                        "This postcode area is not open yet. Relocations are only accepted into active launch areas."}
                  </span>
                </div>
              )}
            </div>

            {/* Reason */}
            <div className="space-y-1.5">
              <label className="text-xs font-black uppercase text-black block">
                Reason for Relocation
              </label>
              <textarea
                required
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Explain why you are changing your postcode (e.g. relocated business base or moved home address)..."
                className="w-full px-3 py-2.5 rounded-xl border border-black bg-white text-xs text-black"
              />
            </div>

            {/* Supporting Document Upload */}
            <div className="space-y-2 p-3.5 rounded-xl border border-black bg-slate-50">
              <label className="text-xs font-black uppercase text-black block">
                Supporting Address Proof (Required)
              </label>
              <p className="text-[11px] text-black/75">
                Upload a recent utility bill, council tax letter, tenancy agreement, updated driving licence, or business registration showing your new postcode.
              </p>

              <div className="flex flex-col sm:flex-row gap-2">
                <select
                  value={selectedDocType}
                  onChange={(e) => setSelectedDocType(e.target.value)}
                  className="flex-1 px-2.5 py-2 rounded-lg border border-black bg-white text-xs font-bold text-black"
                >
                  {DOC_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <label className="px-3.5 py-2 rounded-lg border border-black bg-black text-white text-xs font-bold hover:bg-slate-800 cursor-pointer inline-flex items-center justify-center gap-1.5 shrink-0">
                  {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                  {uploading ? "Uploading..." : "Upload File"}
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    disabled={uploading}
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>
              </div>

              {uploadedDocs.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {uploadedDocs.map((d, idx) => (
                    <div
                      key={`${d.storagePath}-${idx}`}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-black text-xs"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span className="font-bold truncate">{d.name}</span>
                        <span className="text-[10px] text-black/60 shrink-0">({d.documentType})</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setUploadedDocs((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-black hover:text-red-600"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-black/15">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-black bg-white text-xs font-bold text-black hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || uploading || (targetAreaCheck !== null && !targetAreaCheck.allowed)}
                className="px-4 py-2 rounded-xl border border-black bg-blue-600 text-white text-xs font-black hover:bg-blue-700 disabled:opacity-40 inline-flex items-center gap-1.5"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Submit Relocation Request
              </button>
            </div>
          </form>
        )}

        {/* Request History */}
        {(historyLoading || history.length > 0) && (
          <div className="space-y-2 pt-3 border-t border-black/15">
            <h4 className="text-[11px] font-black uppercase text-black">Your Previous Requests</h4>
            {historyLoading ? (
              <div className="text-xs text-black/60">Loading request history...</div>
            ) : (
              <div className="space-y-2">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="p-3 rounded-xl border border-black bg-slate-50 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-black">
                        {item.currentPostcode || "None"} → {item.requestedPostcode}
                      </span>
                      <span
                        className={cn(
                          "px-2 py-0.5 rounded border border-black text-[10px] font-black uppercase",
                          item.status === "approved"
                            ? "bg-emerald-100"
                            : item.status === "rejected"
                            ? "bg-red-100"
                            : "bg-amber-100"
                        )}
                      >
                        {item.status}
                      </span>
                    </div>
                    {item.reviewNotes && (
                      <p className="text-[11px] text-black/80">
                        <span className="font-bold">Admin Note:</span> {item.reviewNotes}
                      </p>
                    )}
                    {item.supportingDocs && item.supportingDocs.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {item.supportingDocs.map((d, i) => (
                          <a
                            key={i}
                            href={d.fileUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[10px] font-bold underline"
                          >
                            {d.fileName || d.type}
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default PostcodeRelocationModal;
