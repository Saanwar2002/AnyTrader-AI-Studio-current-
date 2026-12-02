import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { db, doc, getDoc } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { getApiUrl } from "@/src/lib/apiUrl";
import { ShareType, maskSensitiveInfo } from "@/src/utils/shareUtils";
import {
  buildCanonicalProfileUrl,
  copyTextWithFallback,
  isValidShareType,
  resolvePublicProfileDisplayHeader,
} from "@/src/lib/publicProfileHelpers";
import {
  X,
  ShieldCheck,
  MessageSquare,
  ExternalLink,
  Copy,
  Check,
  FileText,
  Home,
  DollarSign,
  Wrench,
  AlertCircle,
  UserCheck,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { toast } from "sonner";

interface ShareViewModalProps {
  shareType: ShareType;
  shareId: string;
  onClose: () => void;
  onOpenChat?: (recipientId?: string, jobTitle?: string) => void;
}

export function ShareViewModal({ shareType, shareId, onClose, onOpenChat }: ShareViewModalProps) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function fetchSharedResource() {
      setLoading(true);
      setError(null);
      setData(null);

      if (!isValidShareType(shareType) || !shareId?.trim()) {
        setError("This share link is invalid or malformed.");
        setLoading(false);
        return;
      }

      try {
        let snapshot;
        if (shareType === "profile") {
          snapshot = await getDoc(doc(db, "public_profiles", shareId));
          if (!cancelled) {
            if (snapshot.exists() && snapshot.data()?.isDisabled !== true) {
              setData({ id: snapshot.id, uid: snapshot.id, ...snapshot.data() });
            } else {
              setError("This tradesperson profile is unavailable or no longer active.");
            }
          }
          if (!cancelled) setLoading(false);
          return;
        } else if (shareType === "passport") {
          const publicRef = doc(db, "public_properties", shareId);
          snapshot = await getDoc(publicRef);
          if (!snapshot.exists()) {
            const privateRef = doc(db, "properties", shareId);
            snapshot = await getDoc(privateRef);
          }
        } else if (shareType === "job") {
          const publicRef = doc(db, "public_job_cards", shareId);
          snapshot = await getDoc(publicRef);
          if (!snapshot.exists()) {
            const privateRef = doc(db, "jobs", shareId);
            snapshot = await getDoc(privateRef);
          }
        } else if (shareType === "quote") {
          const params = new URLSearchParams(window.location.search);
          const jobIdParam = params.get("jobId");
          if (!jobIdParam) {
            if (!cancelled) {
              setError("This shared quote requires its associated job link. Please sign in and view the quote from your dashboard.");
              setLoading(false);
            }
            return;
          }
          snapshot = await getDoc(doc(db, "jobs", jobIdParam, "quotes", shareId));
        } else {
          const params = new URLSearchParams(window.location.search);
          const shareToken = params.get("token");
          if (shareToken) {
            const resp = await fetch(
              getApiUrl(`/api/invoices/shared/${encodeURIComponent(shareId)}?token=${encodeURIComponent(shareToken)}`)
            );
            const json = await resp.json().catch(() => ({}));
            if (!cancelled) {
              if (resp.ok && json?.invoice) {
                setData(json.invoice);
              } else {
                setError(json?.error || "Shared invoice not found or link has expired.");
              }
              setLoading(false);
            }
            return;
          }
          const docRef = doc(db, "invoices", shareId);
          snapshot = await getDoc(docRef);
        }

        if (!cancelled) {
          if (snapshot && snapshot.exists()) {
            setData({ id: snapshot.id, ...snapshot.data() });
          } else {
            setError(`Shared ${shareType} record not found or link has expired.`);
          }
        }
      } catch (err: any) {
        console.error("Error fetching shared link:", err);
        if (!cancelled) {
          if (err?.code === "permission-denied") {
            setError("This shared record is private. Please sign in with an authorized account to view it.");
          } else {
            setError("Failed to load shared details. Please try again later.");
          }
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    if (shareId && shareType) {
      fetchSharedResource();
    }
    return () => {
      cancelled = true;
    };
  }, [shareType, shareId]);

  const handleCopy = async () => {
    const urlToCopy =
      shareType === "profile"
        ? buildCanonicalProfileUrl(shareId)
        : window.location.href;
    const ok = await copyTextWithFallback(urlToCopy);
    if (ok) {
      setCopied(true);
      toast.success("Link copied to clipboard!");
      setTimeout(() => setCopied(false), 2000);
    } else {
      toast.error("Could not copy link automatically. Please copy it from your address bar.");
    }
  };

  const recipientId = data ? (data.ownerId || data.homeownerId || data.traderId || data.uid || data.userId) : undefined;
  const isSelfRecord = Boolean(user?.uid && recipientId && user.uid === recipientId);
  const profileHeader = shareType === "profile" && data ? resolvePublicProfileDisplayHeader(data) : null;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 10 }}
          className="relative w-full max-w-lg bg-white rounded-3xl border border-black shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        >
          {/* Header */}
          <div className="flex items-center justify-between p-5 border-b border-white/20 bg-slate-900 text-white">
            <div className="flex items-center gap-2.5">
              <div className="p-2 bg-blue-600/30 text-blue-400 rounded-xl border border-white/20">
                {shareType === "passport" && <Home className="w-5 h-5" />}
                {shareType === "job" && <Wrench className="w-5 h-5" />}
                {shareType === "quote" && <FileText className="w-5 h-5" />}
                {shareType === "invoice" && <DollarSign className="w-5 h-5" />}
                {shareType === "profile" && <UserCheck className="w-5 h-5" />}
              </div>
              <div>
                <h3 className="text-base font-extrabold capitalize tracking-tight flex items-center gap-1.5">
                  Shared TradeOS {shareType}
                  <span className="bg-emerald-500/20 text-emerald-300 text-[10px] uppercase font-extrabold px-2 py-0.5 rounded-full border border-white/20">
                    Privacy Verified
                  </span>
                </h3>
                <p className="text-xs text-slate-300">Direct In-App Contact Bridge</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close shared preview"
              className="p-2 text-slate-300 hover:text-white rounded-full hover:bg-white/10 transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body */}
          <div className="p-6 overflow-y-auto space-y-4 flex-1">
            {loading ? (
              <div className="py-12 text-center text-black space-y-3">
                <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
                <p className="text-xs font-bold">Loading privacy-verified record...</p>
              </div>
            ) : error ? (
              <div className="p-4 bg-amber-50 border border-black rounded-2xl text-black text-xs font-medium flex items-start gap-3">
                <AlertCircle className="w-5 h-5 shrink-0 text-amber-700 mt-0.5" />
                <div>
                  <p className="font-black text-black">Record Unavailable</p>
                  <p className="mt-0.5">{error}</p>
                </div>
              </div>
            ) : data ? (
              <div className="space-y-4">
                {/* Privacy Badge */}
                <div className="p-3 bg-emerald-50 border border-black rounded-2xl flex items-center gap-3 text-xs text-black">
                  <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0" />
                  <p className="font-medium">
                    <span className="font-black">Privacy Guaranteed:</span> Personal phone numbers and emails are masked. All communications happen securely inside TradeOS in-app messaging.
                  </p>
                </div>

                {/* Details Card */}
                <div className="p-5 rounded-2xl border border-black bg-slate-50 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="font-black text-black text-lg leading-snug">
                        {profileHeader
                          ? profileHeader.mainHeading
                          : data.title || data.jobTitle || data.name || `${shareType.toUpperCase()} #${String(data.id || shareId).slice(0, 8)}`}
                      </h4>
                      {shareType === "profile" && (
                        <p className="text-[11px] font-bold text-black/80 mt-0.5">
                          {(Array.isArray(data.trades) && data.trades[0]) || data.category || "Tradesperson"}
                          {data.city || data.postcodeArea ? ` • ${[data.city, data.postcodeArea].filter(Boolean).join(", ")}` : ""}
                        </p>
                      )}
                      {shareType === "invoice" && (
                        <p className="text-[11px] font-bold text-black/70 mt-0.5">
                          {data.invoiceNumber ? `${data.invoiceNumber} • ` : ""}
                          Issued by {data.traderName || data.tradespersonBusinessName || "TradeOS Specialist"}
                          {data.tradespersonVatNumber ? ` (VAT: ${data.tradespersonVatNumber})` : ""}
                        </p>
                      )}
                    </div>
                    {shareType === "invoice" && data.status && (
                      <span
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border border-black shrink-0 ${
                          data.status === "paid"
                            ? "bg-emerald-100 text-black"
                            : data.status === "void"
                            ? "bg-slate-200 text-black"
                            : "bg-amber-100 text-black"
                        }`}
                      >
                        {data.status}
                      </span>
                    )}
                  </div>

                  {(data.description || data.bio) && (
                    <p className="text-xs text-black leading-relaxed font-medium">
                      {maskSensitiveInfo(String(data.description || data.bio))}
                    </p>
                  )}

                  {/* Invoice Line Items Breakdown */}
                  {shareType === "invoice" && Array.isArray(data.items) && data.items.length > 0 && (
                    <div className="bg-white rounded-xl border border-black p-3 space-y-1.5 text-xs">
                      <p className="text-[10px] uppercase font-black text-black">Itemized Breakdown</p>
                      {data.items.map((item: any, idx: number) => (
                        <div key={idx} className="flex items-center justify-between gap-2 text-black border-t border-black/10 pt-1.5">
                          <span className="font-medium truncate">{maskSensitiveInfo(String(item.description || "Trade Service"))}</span>
                          <span className="font-black shrink-0">£{Number(item.amount || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </div>
                      ))}
                      <div className="border-t border-black pt-2 mt-2 space-y-1">
                        <div className="flex justify-between text-[11px] font-bold text-black">
                          <span>Subtotal</span>
                          <span>£{Number(data.subtotal || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </div>
                        {Number(data.vatAmount || 0) > 0 && (
                          <div className="flex justify-between text-[11px] font-bold text-black">
                            <span>UK VAT ({data.vatRate || 20}%)</span>
                            <span>£{Number(data.vatAmount || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          </div>
                        )}
                        <div className="flex justify-between text-sm font-black text-black pt-1 border-t border-black/20">
                          <span>{data.status === "paid" ? "Total Paid" : "Total Due"}</span>
                          <span>£{Number(data.totalAmount ?? data.amount ?? 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Specific Fields */}
                  <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-black/15">
                    {(data.amount || data.totalAmount) && !(shareType === "invoice" && Array.isArray(data.items) && data.items.length > 0) && (
                      <div className="bg-white p-2.5 rounded-xl border border-black">
                        <p className="text-[10px] text-black/70 uppercase font-extrabold">Amount</p>
                        <p className="font-black text-black text-sm">£{Number(data.totalAmount ?? data.amount).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                      </div>
                    )}

                    {shareType === "invoice" && data.clientName && (
                      <div className="bg-white p-2.5 rounded-xl border border-black">
                        <p className="text-[10px] text-black/70 uppercase font-extrabold">Billed To</p>
                        <p className="font-bold text-black">{maskSensitiveInfo(data.clientName)}{data.clientArea ? ` (${data.clientArea})` : ""}</p>
                      </div>
                    )}

                    {shareType === "invoice" && data.dueDate && (
                      <div className="bg-white p-2.5 rounded-xl border border-black">
                        <p className="text-[10px] text-black/70 uppercase font-extrabold">Due Date</p>
                        <p className="font-bold text-black">
                          {new Date(data.dueDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                        </p>
                      </div>
                    )}

                    {shareType === "invoice" && data.notes && (
                      <div className="bg-white p-2.5 rounded-xl border border-black col-span-2">
                        <p className="text-[10px] text-black/70 uppercase font-extrabold">Notes</p>
                        <p className="font-medium text-black">{maskSensitiveInfo(data.notes)}</p>
                      </div>
                    )}

                    {shareType === "invoice" && data.isBrandedPro && data.tradespersonBankDetails?.accountNumber && (
                      <div className="bg-white p-2.5 rounded-xl border border-black col-span-2 space-y-0.5">
                        <p className="text-[10px] text-black/70 uppercase font-extrabold">Direct Bank Transfer Details</p>
                        <p className="font-bold text-black">
                          {data.tradespersonBankDetails.bankName} • Sort: {data.tradespersonBankDetails.sortCode} • Acc: {data.tradespersonBankDetails.accountNumber}
                        </p>
                        {data.invoiceNumber && (
                          <p className="text-[11px] font-bold text-black/70">Reference: {data.invoiceNumber}</p>
                        )}
                      </div>
                    )}

                    {data.propertyType && (
                      <div className="bg-white p-2.5 rounded-xl border border-black">
                        <p className="text-[10px] text-black/70 uppercase font-extrabold">Property Type</p>
                        <p className="font-bold text-black capitalize">{data.propertyType}</p>
                      </div>
                    )}

                    {data.address?.line1 && (
                      <div className="bg-white p-2.5 rounded-xl border border-black col-span-2">
                        <p className="text-[10px] text-black/70 uppercase font-extrabold">Address / Location</p>
                        <p className="font-bold text-black">{maskSensitiveInfo(data.address.line1)}</p>
                      </div>
                    )}

                    {data.epcRating && (
                      <div className="bg-white p-2.5 rounded-xl border border-black">
                        <p className="text-[10px] text-black/70 uppercase font-extrabold">EPC Rating</p>
                        <p className="font-black text-blue-600">{data.epcRating}</p>
                      </div>
                    )}

                    {data.boilerInfo?.model && (
                      <div className="bg-white p-2.5 rounded-xl border border-black">
                        <p className="text-[10px] text-black/70 uppercase font-extrabold">Boiler Specs</p>
                        <p className="font-bold text-black">{data.boilerInfo.model}</p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Actions */}
                <div className="space-y-2 pt-2">
                  {shareType === "profile" && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigate(`/profile/${encodeURIComponent(shareId)}`);
                      }}
                      className="w-full py-3.5 px-4 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-sm rounded-xl border border-black shadow-md flex items-center justify-center gap-2 transition cursor-pointer"
                    >
                      <ExternalLink className="w-4 h-4" />
                      View Full Public Profile
                    </button>
                  )}

                  {!isSelfRecord && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        if (onOpenChat) {
                          onOpenChat(
                            recipientId,
                            profileHeader?.mainHeading || data.title || `${shareType} #${shareId}`
                          );
                        }
                      }}
                      className="w-full py-3.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-sm rounded-xl border border-black shadow-md flex items-center justify-center gap-2 active:scale-98 transition cursor-pointer"
                    >
                      <MessageSquare className="w-4 h-4" />
                      Contact via In-App Chat
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleCopy}
                    className="w-full py-3 px-4 bg-white hover:bg-slate-100 text-black font-bold text-xs rounded-xl border border-black flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                    {copied ? "Link Copied to Clipboard!" : "Copy Link to Re-Share"}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
