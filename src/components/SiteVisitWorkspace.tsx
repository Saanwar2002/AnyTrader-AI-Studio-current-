import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { auth } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { getApiUrl } from "@/src/lib/apiUrl";
import {
  canSiteVisitRolePerform,
  isSiteVisitEligibleAccount,
  type SiteVisitAccessEvaluation,
  type SiteVisitTeamRole,
} from "@/src/lib/siteVisitEntitlements";
import {
  uploadSiteVisitPhoto,
  uploadSiteVisitSignature,
  type UploadedSiteVisitPhoto,
} from "@/src/lib/siteVisitMedia";
import {
  enqueueOfflineSiteVisitAction,
  enqueueOfflineSiteVisitMedia,
  flushOfflineSiteVisitMediaQueue,
  flushOfflineSiteVisitQueue,
  listOfflineSiteVisitActions,
  listOfflineSiteVisitMedia,
  type OfflineSiteVisitAction,
  type OfflineSiteVisitMediaItem,
} from "@/src/lib/siteVisitOfflineQueue";
import { downloadInvoicePDF, type InvoiceData } from "@/src/services/invoiceService";
import { evaluateVatEligibility } from "@/src/lib/vatValidation";
import { SignatureCanvas } from "./SignatureCanvas";
import { SiteVisitAccountingPanel } from "./SiteVisitAccountingPanel";
import { toast } from "sonner";
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Briefcase,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  FileCheck2,
  FileSpreadsheet,
  Home,
  Link2,
  Loader2,
  Lock,
  Mic,
  Plus,
  Receipt,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  WifiOff,
  XCircle,
} from "lucide-react";

type WorkspaceTab = "visits" | "invoices" | "price_book" | "customers" | "team" | "accounting";

interface DraftLine {
  id: string;
  priceBookItemId?: string | null;
  description: string;
  category: "labour" | "parts" | "service" | "custom";
  unit: "each" | "hour" | "day" | "metre" | "job";
  quantity: number;
  unitPrice: number;
  costPrice: number;
  vatRate: 0 | 5 | 20;
}

const ROLE_LABELS: Record<SiteVisitTeamRole, string> = {
  owner: "Business Owner",
  office_admin: "Office Admin",
  approver: "Approver",
  engineer: "Field Engineer",
  accountant: "Accountant (Read-Only)",
};

const ROLE_DESCRIPTIONS: Record<string, string> = {
  office_admin: "Manage team seats, edit Price Book, approve/send/void invoices & record payments.",
  approver: "Approve, reject, or void invoices from the Approval Queue and capture site visits.",
  engineer: "Capture field visits, photos & customer signatures; draft invoices go to Office Approval Queue.",
  accountant: "Read-only access to invoices, PDFs & financial exports.",
};

function formatGbp(val: unknown): string {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return "0.00";
  return num.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function SiteVisitWorkspace() {
  const { user, profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialJobId = (searchParams.get("jobId") || "").trim();
  const initialModeParam = (searchParams.get("mode") || "").trim().toLowerCase();
  const wantsNewVisit = searchParams.get("new") === "1" || Boolean(initialJobId);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>("visits");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activatingPlan, setActivatingPlan] = useState(false);

  // Offline Queue state (Sprint 3 + Sprint 4 IndexedDB Media)
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [offlineQueue, setOfflineQueue] = useState<OfflineSiteVisitAction[]>([]);
  const [offlineMediaQueue, setOfflineMediaQueue] = useState<OfflineSiteVisitMediaItem[]>([]);
  const [syncingOffline, setSyncingOffline] = useState(false);

  // Sprint 4: AI Note / Voice / Photo-to-Line-Items Assistant state
  const [aiDrafting, setAiDrafting] = useState(false);
  const [aiAudioFile, setAiAudioFile] = useState<File | null>(null);
  const [aiPhotoFile, setAiPhotoFile] = useState<File | null>(null);
  const [aiTranscriptBanner, setAiTranscriptBanner] = useState("");

  const [access, setAccess] = useState<SiteVisitAccessEvaluation | null>(null);
  const [actorRole, setActorRole] = useState<SiteVisitTeamRole>("owner");
  const [businessId, setBusinessId] = useState<string>("");

  const [visits, setVisits] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [invoiceSummary, setInvoiceSummary] = useState({
    pendingApprovalCount: 0,
    unpaidCount: 0,
    paidCount: 0,
    voidCount: 0,
    outstandingTotal: 0,
    paidTotal: 0,
  });
  const [priceBook, setPriceBook] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [team, setTeam] = useState<{ seatLimit: number; seatsUsed: number; members: any[] }>({
    seatLimit: 1,
    seatsUsed: 1,
    members: [],
  });

  // New Visit Form state
  const [showNewVisitForm, setShowNewVisitForm] = useState(wantsNewVisit);
  const [newVisitMode, setNewVisitMode] = useState<"private" | "escrow">(
    initialJobId ? "escrow" : initialModeParam === "escrow" ? "escrow" : "private"
  );
  const [newVisitJobId, setNewVisitJobId] = useState(initialJobId);
  const [newVisitCustomerId, setNewVisitCustomerId] = useState("");
  const [newVisitCustomerName, setNewVisitCustomerName] = useState("");
  const [newVisitCustomerPhone, setNewVisitCustomerPhone] = useState("");
  const [newVisitCustomerEmail, setNewVisitCustomerEmail] = useState("");
  const [newVisitAddress, setNewVisitAddress] = useState("");
  const [newVisitPostcode, setNewVisitPostcode] = useState("");
  const [newVisitTitle, setNewVisitTitle] = useState(
    initialJobId ? `Site Visit for Job ${initialJobId.slice(-6).toUpperCase()}` : ""
  );
  const [creatingVisit, setCreatingVisit] = useState(false);

  // Sprint 3 Modals: Delivery (Email/WhatsApp) & Property Passport Sync
  const [sendModalInv, setSendModalInv] = useState<any | null>(null);
  const [sendChannel, setSendChannel] = useState<"email" | "whatsapp" | "both">("email");
  const [sendEmail, setSendEmail] = useState("");
  const [sendPhone, setSendPhone] = useState("");
  const [sendIsReminder, setSendIsReminder] = useState(false);
  const [sendMessage, setSendMessage] = useState("");
  const [passportModalVisit, setPassportModalVisit] = useState<any | null>(null);
  const [passportPropertyId, setPassportPropertyId] = useState("");
  const [passportConsent, setPassportConsent] = useState(false);
  const [syncingPassport, setSyncingPassport] = useState(false);

  // Active Visit Editor state
  const [selectedVisitId, setSelectedVisitId] = useState<string | null>(null);
  const [editWorkSummary, setEditWorkSummary] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editLines, setEditLines] = useState<DraftLine[]>([]);
  const [editPhotos, setEditPhotos] = useState<UploadedSiteVisitPhoto[]>([]);
  const [editSignature, setEditSignature] = useState<any>(null);
  const [photoKind, setPhotoKind] = useState<UploadedSiteVisitPhoto["kind"]>("after");
  const [photoCaption, setPhotoCaption] = useState("");
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [savingSignature, setSavingSignature] = useState(false);
  const [savingVisit, setSavingVisit] = useState(false);
  const [completingVisit, setCompletingVisit] = useState(false);

  // Invoice Queue state
  const [invoiceFilter, setInvoiceFilter] = useState<"all" | "pending_approval" | "unpaid" | "paid" | "void">("all");
  const [busyInvoiceId, setBusyInvoiceId] = useState<string | null>(null);
  const [paymentModalInv, setPaymentModalInv] = useState<any | null>(null);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"bank_transfer" | "cash" | "card" | "cheque">("bank_transfer");
  const [paymentReference, setPaymentReference] = useState("");
  const [voidModalInv, setVoidModalInv] = useState<any | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [rejectModalInv, setRejectModalInv] = useState<any | null>(null);
  const [rejectNote, setRejectNote] = useState("");

  // Price Book form state
  const [pbName, setPbName] = useState("");
  const [pbCategory, setPbCategory] = useState<"labour" | "parts" | "service" | "custom">("service");
  const [pbUnit, setPbUnit] = useState<"each" | "hour" | "day" | "metre" | "job">("each");
  const [pbCost, setPbCost] = useState("0");
  const [pbSell, setPbSell] = useState("");
  const [pbVat, setPbVat] = useState<0 | 5 | 20>(0);
  const [pbSku, setPbSku] = useState("");
  const [savingPb, setSavingPb] = useState(false);

  // Customer form state
  const [custName, setCustName] = useState("");
  const [custCompany, setCustCompany] = useState("");
  const [custEmail, setCustEmail] = useState("");
  const [custPhone, setCustPhone] = useState("");
  const [custAddress, setCustAddress] = useState("");
  const [custPostcode, setCustPostcode] = useState("");
  const [custWhatsappOptIn, setCustWhatsappOptIn] = useState(false);
  const [savingCust, setSavingCust] = useState(false);

  // Team form state
  const [teamEmail, setTeamEmail] = useState("");
  const [teamRole, setTeamRole] = useState<"office_admin" | "approver" | "engineer" | "accountant">("engineer");
  const [savingTeam, setSavingTeam] = useState(false);

  const eligible = useMemo(() => isSiteVisitEligibleAccount(profile), [profile]);
  const vatCheck = useMemo(() => evaluateVatEligibility(profile), [profile]);

  const authedFetch = useCallback(async (path: string, init?: RequestInit) => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error("Please sign in again.");
    const res = await fetch(getApiUrl(path), {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(init?.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }, []);

  const loadWorkspaceData = useCallback(async (isSilent = false) => {
    if (!user || !eligible) {
      setLoading(false);
      return;
    }
    if (isSilent) setRefreshing(true);
    else setLoading(true);
    try {
      const [entRes, visitsRes, invRes, pbRes, custRes, teamRes] = await Promise.all([
        authedFetch("/api/site-visit/entitlements"),
        authedFetch("/api/site-visit/visits"),
        authedFetch("/api/site-visit/invoices"),
        authedFetch("/api/site-visit/price-book"),
        authedFetch("/api/site-visit/customers"),
        authedFetch("/api/site-visit/team"),
      ]);
      setAccess(entRes.access || null);
      setBusinessId(visitsRes.businessId || user.uid);
      setActorRole((visitsRes.role as SiteVisitTeamRole) || "owner");
      setVisits(Array.isArray(visitsRes.visits) ? visitsRes.visits : []);
      setInvoices(Array.isArray(invRes.invoices) ? invRes.invoices : []);
      if (invRes.summary) setInvoiceSummary(invRes.summary);
      setPriceBook(Array.isArray(pbRes.items) ? pbRes.items : []);
      setCustomers(Array.isArray(custRes.customers) ? custRes.customers : []);
      setTeam({
        seatLimit: Number(teamRes.seatLimit || 1),
        seatsUsed: Number(teamRes.seatsUsed || 1),
        members: Array.isArray(teamRes.members) ? teamRes.members : [],
      });
    } catch (err: any) {
      toast.error(err?.message || "Failed to load Site Visit workspace.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [authedFetch, eligible, user]);

  useEffect(() => {
    loadWorkspaceData(false);
  }, [loadWorkspaceData]);

  // Sync URL query params (?mode=private&new=1 or ?jobId=...) into form state
  useEffect(() => {
    const qJobId = (searchParams.get("jobId") || "").trim();
    const qMode = (searchParams.get("mode") || "").trim().toLowerCase();
    const qNew = searchParams.get("new") === "1";
    if (qJobId) {
      setActiveTab("visits");
      setNewVisitMode("escrow");
      setNewVisitJobId(qJobId);
      setNewVisitTitle(`Site Visit for Job ${qJobId.slice(-6).toUpperCase()}`);
      setShowNewVisitForm(true);
    } else if (qMode === "private" && qNew) {
      setActiveTab("visits");
      setNewVisitMode("private");
      setShowNewVisitForm(true);
    }
  }, [searchParams]);

  // Sprint 3: Offline Queue sync & network listeners
  const activeTenantId = businessId || user?.uid || "";

  const handleFlushOfflineQueue = useCallback(async () => {
    if (!activeTenantId || !navigator.onLine) return;
    const pendingActions = listOfflineSiteVisitActions(activeTenantId);
    const pendingMedia = await listOfflineSiteVisitMedia(activeTenantId);
    if (pendingActions.length === 0 && pendingMedia.length === 0) return;
    setSyncingOffline(true);
    try {
      let totalSynced = 0;
      let totalFailed = 0;

      if (pendingActions.length > 0) {
        const res = await flushOfflineSiteVisitQueue({
          businessId: activeTenantId,
          executor: async (action) => {
            if (action.type === "create_visit") {
              await authedFetch("/api/site-visit/visits", {
                method: "POST",
                body: JSON.stringify(action.payload),
              });
            } else if (action.type === "update_visit" && action.visitId) {
              await authedFetch(`/api/site-visit/visits/${action.visitId}`, {
                method: "PATCH",
                body: JSON.stringify(action.payload),
              });
            }
          },
        });
        setOfflineQueue(res.remaining);
        totalSynced += res.syncedCount;
        totalFailed += res.failedCount;
      }

      if (pendingMedia.length > 0) {
        const mediaRes = await flushOfflineSiteVisitMediaQueue({
          businessId: activeTenantId,
          executor: async (item) => {
            if (item.mediaKind === "photo") {
              const photoFile = new File([item.blob], `${item.clientId}.jpg`, {
                type: item.mimeType || "image/jpeg",
              });
              const uploaded = await uploadSiteVisitPhoto({
                businessId: item.businessId,
                visitId: item.visitId,
                file: photoFile,
                kind: item.photoKind || "other",
                caption: item.caption || "",
              });
              const existingVisit = visits.find((v) => v.id === item.visitId);
              const existingPhotos = Array.isArray(existingVisit?.photos) ? existingVisit.photos : [];
              await authedFetch(`/api/site-visit/visits/${item.visitId}`, {
                method: "PATCH",
                body: JSON.stringify({ photos: [...existingPhotos, uploaded] }),
              });
            } else if (item.mediaKind === "signature") {
              const uploaded = await uploadSiteVisitSignature({
                businessId: item.businessId,
                visitId: item.visitId,
                signerName: item.signerName || "Customer",
                pngBlob: item.blob,
              });
              await authedFetch(`/api/site-visit/visits/${item.visitId}`, {
                method: "PATCH",
                body: JSON.stringify({ signature: uploaded }),
              });
            }
          },
        });
        setOfflineMediaQueue(mediaRes.remaining);
        totalSynced += mediaRes.syncedCount;
        totalFailed += mediaRes.failedCount;
      }

      if (totalSynced > 0) {
        toast.success(`Synced ${totalSynced} offline field capture${totalSynced === 1 ? "" : "s"}!`);
        await loadWorkspaceData(true);
      }
      if (totalFailed > 0) {
        toast.error(`${totalFailed} offline item(s) could not sync yet.`);
      }
    } finally {
      setSyncingOffline(false);
    }
  }, [activeTenantId, authedFetch, loadWorkspaceData, visits]);

  useEffect(() => {
    if (!activeTenantId) return;
    setOfflineQueue(listOfflineSiteVisitActions(activeTenantId));
    listOfflineSiteVisitMedia(activeTenantId).then(setOfflineMediaQueue).catch(() => {});
  }, [activeTenantId]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      handleFlushOfflineQueue();
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [handleFlushOfflineQueue]);

  // Inline activation so traders arriving via "New Private Job Visit" can activate in 1 click
  const handleInlineActivate = async (kind: "trial" | "platinum_solo") => {
    setActivatingPlan(true);
    try {
      const endpoint =
        kind === "platinum_solo"
          ? "/api/site-visit/activate-included-solo"
          : "/api/site-visit/start-trial";
      await authedFetch(endpoint, { method: "POST", body: JSON.stringify({}) });
      toast.success(
        kind === "platinum_solo"
          ? "Site Visit Solo (£0/mo Platinum perk) activated! Ready to log private jobs."
          : "28-Day Free Trial activated (no card required)! Ready to log private jobs."
      );
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Activation failed.");
    } finally {
      setActivatingPlan(false);
    }
  };

  // Sprint 3: Stripe Connect 1-Tap Pay Link
  const handleCreatePayLink = async (inv: any) => {
    setBusyInvoiceId(inv.id);
    try {
      const res = await authedFetch(`/api/site-visit/invoices/${inv.id}/pay-link`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      const linkToCopy = res.sharePortalUrl || res.url;
      if (linkToCopy && navigator.clipboard) {
        await navigator.clipboard.writeText(linkToCopy).catch(() => {});
      }
      toast.success("1-Tap Stripe Connect Pay Link generated & copied to clipboard!");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Could not create Stripe Connect pay link.");
    } finally {
      setBusyInvoiceId(null);
    }
  };

  // Sprint 3: Branded Email & GDPR WhatsApp Delivery / Chaser Reminder
  const handleSendInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sendModalInv) return;
    setBusyInvoiceId(sendModalInv.id);
    try {
      const res = await authedFetch(`/api/site-visit/invoices/${sendModalInv.id}/send`, {
        method: "POST",
        body: JSON.stringify({
          channel: sendChannel,
          ...(sendEmail.trim() ? { recipientEmail: sendEmail.trim() } : {}),
          ...(sendPhone.trim() ? { recipientPhone: sendPhone.trim() } : {}),
          isReminder: sendIsReminder,
          customMessage: sendMessage.trim(),
        }),
      });
      toast.success(
        `${sendIsReminder ? "Reminder" : "Invoice"} queued via ${(res.dispatchedChannels || []).join(" + ").toUpperCase()}!`
      );
      setSendModalInv(null);
      setSendMessage("");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Could not send invoice.");
    } finally {
      setBusyInvoiceId(null);
    }
  };

  // Sprint 3: Property Passport Sync
  const handleSyncPassport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passportModalVisit) return;
    setSyncingPassport(true);
    try {
      await authedFetch(`/api/site-visit/visits/${passportModalVisit.id}/sync-passport`, {
        method: "POST",
        body: JSON.stringify({
          ...(passportModalVisit.isEscrowJob ? {} : { propertyId: passportPropertyId.trim() }),
          customerConsentConfirmed: passportConsent,
        }),
      });
      toast.success("Service Record synced to Property Passport maintenance history!");
      setPassportModalVisit(null);
      setPassportPropertyId("");
      setPassportConsent(false);
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Property Passport sync failed.");
    } finally {
      setSyncingPassport(false);
    }
  };

  // Populate editor when a visit is selected
  const selectedVisit = useMemo(
    () => visits.find((v) => v.id === selectedVisitId) || null,
    [visits, selectedVisitId]
  );

  const openVisitInEditor = (visit: any) => {
    setSelectedVisitId(visit.id);
    setEditWorkSummary(visit.workSummary || "");
    setEditNotes(visit.notes || "");
    setEditLines(
      Array.isArray(visit.lines)
        ? visit.lines.map((l: any) => ({
            id: l.id || `line_${Math.random().toString(36).slice(2, 7)}`,
            priceBookItemId: l.priceBookItemId || null,
            description: l.description || "",
            category: l.category || "service",
            unit: l.unit || "each",
            quantity: Number(l.quantity || 1),
            unitPrice: Number(l.unitPrice || 0),
            costPrice: Number(l.costPrice || 0),
            vatRate: (Number(l.vatRate) === 20 ? 20 : Number(l.vatRate) === 5 ? 5 : 0) as 0 | 5 | 20,
          }))
        : []
    );
    setEditPhotos(Array.isArray(visit.photos) ? visit.photos : []);
    setEditSignature(visit.signature || null);
  };

  // Compute live draft totals
  const draftTotals = useMemo(() => {
    let subtotal = 0;
    let vatAmount = 0;
    let totalCost = 0;
    for (const l of editLines) {
      const sub = Math.round(Number(l.quantity || 0) * Number(l.unitPrice || 0) * 100) / 100;
      const vat = l.vatRate > 0 ? Math.round(sub * (l.vatRate / 100) * 100) / 100 : 0;
      const cost = Math.round(Number(l.quantity || 0) * Number(l.costPrice || 0) * 100) / 100;
      subtotal = Math.round((subtotal + sub) * 100) / 100;
      vatAmount = Math.round((vatAmount + vat) * 100) / 100;
      totalCost = Math.round((totalCost + cost) * 100) / 100;
    }
    const total = Math.round((subtotal + vatAmount) * 100) / 100;
    const marginAmt = Math.round((subtotal - totalCost) * 100) / 100;
    const marginPct = subtotal > 0 ? Math.round((marginAmt / subtotal) * 1000) / 10 : 0;
    return { subtotal, vatAmount, total, totalCost, marginAmt, marginPct };
  }, [editLines]);

  const handleCreateVisit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newVisitTitle.trim()) {
      toast.error("Enter a title for this site visit.");
      return;
    }
    if (newVisitMode === "escrow" && !newVisitJobId.trim()) {
      toast.error("Enter the AnyTrader Job ID for this Escrow Service Record.");
      return;
    }
    if (newVisitMode === "private" && !newVisitCustomerId && !newVisitCustomerName.trim()) {
      toast.error("Select a saved customer or enter a client name.");
      return;
    }
    setCreatingVisit(true);
    try {
      const payload: Record<string, any> = {
        title: newVisitTitle.trim(),
      };
      if (newVisitMode === "escrow") {
        payload.anyTraderJobId = newVisitJobId.trim();
      } else {
        if (newVisitCustomerId) payload.customerId = newVisitCustomerId;
        if (newVisitCustomerName.trim()) payload.customerName = newVisitCustomerName.trim();
        if (newVisitCustomerPhone.trim()) payload.customerPhone = newVisitCustomerPhone.trim();
        if (newVisitCustomerEmail.trim()) payload.customerEmail = newVisitCustomerEmail.trim();
        if (newVisitAddress.trim()) payload.siteAddress = newVisitAddress.trim();
        if (newVisitPostcode.trim()) payload.postcode = newVisitPostcode.trim();
      }

      if (!navigator.onLine) {
        enqueueOfflineSiteVisitAction({
          businessId: activeTenantId,
          type: "create_visit",
          payload,
        });
        setOfflineQueue(listOfflineSiteVisitActions(activeTenantId));
        toast.info("You are offline — Private Site Visit saved to Offline Queue and will sync automatically when online.");
        setShowNewVisitForm(false);
        return;
      }

      const res = await authedFetch("/api/site-visit/visits", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      toast.success("Site visit started! Capture photos, line items & sign-off below.");
      setShowNewVisitForm(false);
      setNewVisitTitle("");
      setNewVisitJobId("");
      setNewVisitCustomerId("");
      setNewVisitCustomerName("");
      setNewVisitCustomerPhone("");
      setNewVisitCustomerEmail("");
      setNewVisitAddress("");
      setNewVisitPostcode("");
      if (searchParams.get("jobId") || searchParams.get("new")) {
        setSearchParams({});
      }
      await loadWorkspaceData(true);
      if (res.visit) {
        openVisitInEditor(res.visit);
      }
    } catch (err: any) {
      toast.error(err?.message || "Could not start site visit.");
    } finally {
      setCreatingVisit(false);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !selectedVisit) return;
    if (!navigator.onLine) {
      await enqueueOfflineSiteVisitMedia({
        businessId: activeTenantId,
        visitId: selectedVisit.id,
        mediaKind: "photo",
        photoKind,
        caption: photoCaption,
        mimeType: file.type || "image/jpeg",
        blob: file,
      });
      setOfflineMediaQueue(await listOfflineSiteVisitMedia(activeTenantId));
      setPhotoCaption("");
      toast.info("Offline mode — site photo saved to IndexedDB and queued for auto-upload.");
      return;
    }
    setUploadingPhoto(true);
    try {
      const uploaded = await uploadSiteVisitPhoto({
        businessId: businessId || user?.uid || "",
        visitId: selectedVisit.id,
        file,
        kind: photoKind,
        caption: photoCaption,
      });
      const nextPhotos = [...editPhotos, uploaded];
      setEditPhotos(nextPhotos);
      setPhotoCaption("");
      await authedFetch(`/api/site-visit/visits/${selectedVisit.id}`, {
        method: "PATCH",
        body: JSON.stringify({ photos: nextPhotos }),
      });
      toast.success("Photo stripped of EXIF GPS & saved to visit record.");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Photo upload failed.");
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSaveSignature = async (payload: {
    signerName: string;
    pngBlob: Blob;
    dataUrl: string;
  }) => {
    if (!selectedVisit) return;
    if (!navigator.onLine) {
      await enqueueOfflineSiteVisitMedia({
        businessId: activeTenantId,
        visitId: selectedVisit.id,
        mediaKind: "signature",
        signerName: payload.signerName,
        mimeType: "image/png",
        blob: payload.pngBlob,
      });
      setOfflineMediaQueue(await listOfflineSiteVisitMedia(activeTenantId));
      toast.info("Offline mode — customer signature saved to IndexedDB for auto-upload.");
      return;
    }
    setSavingSignature(true);
    try {
      const uploaded = await uploadSiteVisitSignature({
        businessId: businessId || user?.uid || "",
        visitId: selectedVisit.id,
        signerName: payload.signerName,
        pngBlob: payload.pngBlob,
        fallbackDataUrl: payload.dataUrl,
      });
      setEditSignature(uploaded);
      await authedFetch(`/api/site-visit/visits/${selectedVisit.id}`, {
        method: "PATCH",
        body: JSON.stringify({ signature: uploaded }),
      });
      toast.success(`Customer sign-off saved for ${uploaded.signerName}.`);
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Could not save customer signature.");
    } finally {
      setSavingSignature(false);
    }
  };

  const fileToBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || "");
        resolve(res.includes(",") ? res.split(",")[1] : res);
      };
      reader.onerror = () => reject(new Error("Could not read file"));
      reader.readAsDataURL(file);
    });

  const handleAiDraftLines = async () => {
    if (!selectedVisit) return;
    if (!editWorkSummary.trim() && !editNotes.trim() && !aiAudioFile && !aiPhotoFile) {
      toast.error("Type site notes or attach a voice memo / photo for AI drafting.");
      return;
    }
    setAiDrafting(true);
    try {
      const payload: Record<string, any> = {
        visitTitle: selectedVisit.title || "",
        siteNotes: [editWorkSummary, editNotes].filter(Boolean).join("\n"),
      };
      if (aiAudioFile) {
        payload.audioBase64 = await fileToBase64(aiAudioFile);
        payload.audioMimeType = aiAudioFile.type || "audio/webm";
      }
      if (aiPhotoFile) {
        payload.photoBase64 = await fileToBase64(aiPhotoFile);
        payload.photoMimeType = aiPhotoFile.type || "image/jpeg";
      }
      const res = await authedFetch("/api/site-visit/ai/draft-lines", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (res.polishedWorkSummary && !editWorkSummary.trim()) {
        setEditWorkSummary(res.polishedWorkSummary);
      }
      if (res.transcript) {
        setAiTranscriptBanner(res.transcript);
      }
      const drafted: DraftLine[] = (Array.isArray(res.suggestedLines) ? res.suggestedLines : []).map(
        (l: any, idx: number) => ({
          id: `ai_line_${Date.now()}_${idx}`,
          priceBookItemId: l.priceBookItemId || null,
          description: l.description || "Trade Service",
          category: l.category || "service",
          unit: l.unit || "each",
          quantity: Number(l.quantity || 1),
          unitPrice: Number(l.unitPrice || 0),
          costPrice: Number(l.costPrice || 0),
          vatRate: (vatCheck.eligible ? l.vatRate : 0) as 0 | 5 | 20,
        })
      );
      if (drafted.length > 0) {
        setEditLines((prev) => [...prev, ...drafted]);
        toast.success(`AI drafted ${drafted.length} editable line item(s) — please review before issuing.`);
      } else {
        toast.info("AI polished your summary, but no billable lines were extracted.");
      }
      setAiAudioFile(null);
      setAiPhotoFile(null);
    } catch (err: any) {
      toast.error(err?.message || "AI drafting failed.");
    } finally {
      setAiDrafting(false);
    }
  };

  const handleAddFromPriceBook = (item: any) => {
    const allowedVat = vatCheck.eligible ? (item.vatRate as 0 | 5 | 20) : 0;
    setEditLines((prev) => [
      ...prev,
      {
        id: `line_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        priceBookItemId: item.id,
        description: item.name,
        category: item.category || "service",
        unit: item.unit || "each",
        quantity: 1,
        unitPrice: Number(item.sellPrice || 0),
        costPrice: Number(item.costPrice || 0),
        vatRate: allowedVat,
      },
    ]);
  };

  const handleAddCustomLine = () => {
    setEditLines((prev) => [
      ...prev,
      {
        id: `line_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        priceBookItemId: null,
        description: "",
        category: "service",
        unit: "each",
        quantity: 1,
        unitPrice: 0,
        costPrice: 0,
        vatRate: 0,
      },
    ]);
  };

  const handleSaveVisitDraft = async () => {
    if (!selectedVisit) return;
    const draftPayload = {
      workSummary: editWorkSummary,
      notes: editNotes,
      lines: editLines.filter((l) => l.description.trim().length > 0),
      photos: editPhotos,
      signature: editSignature,
    };
    if (!navigator.onLine) {
      enqueueOfflineSiteVisitAction({
        businessId: activeTenantId,
        type: "update_visit",
        visitId: selectedVisit.id,
        payload: draftPayload,
      });
      setOfflineQueue(listOfflineSiteVisitActions(activeTenantId));
      toast.info("Offline mode — draft saved locally and queued for automatic sync.");
      return;
    }
    setSavingVisit(true);
    try {
      await authedFetch(`/api/site-visit/visits/${selectedVisit.id}`, {
        method: "PATCH",
        body: JSON.stringify(draftPayload),
      });
      toast.success("Site visit draft saved.");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Failed to save draft.");
    } finally {
      setSavingVisit(false);
    }
  };

  const handleCompleteVisit = async () => {
    if (!selectedVisit) return;
    if (!editWorkSummary.trim()) {
      toast.error("Please enter a work summary before completing this visit.");
      return;
    }
    const validLines = editLines.filter((l) => l.description.trim().length > 0);
    if (!selectedVisit.isEscrowJob && validLines.length === 0) {
      toast.error("Add at least one billable line item before generating a Private Site Visit invoice.");
      return;
    }
    setCompletingVisit(true);
    try {
      const res = await authedFetch(`/api/site-visit/visits/${selectedVisit.id}/complete`, {
        method: "POST",
        body: JSON.stringify({
          workSummary: editWorkSummary.trim(),
          notes: editNotes.trim(),
          lines: selectedVisit.isEscrowJob ? undefined : validLines,
          photos: editPhotos,
          signature: editSignature,
        }),
      });
      if (res.mode === "escrow_service_record") {
        toast.success(
          `Verified Service Record attached directly to Official Job Invoice ${res.invoice?.invoiceNumber || res.invoiceId} (zero duplicate billing, 0 quota used).`
        );
      } else if (res.invoice?.approvalStatus === "pending_approval") {
        toast.success(
          `Draft invoice ${res.invoice?.invoiceNumber} submitted to the Office Approval Queue.`
        );
      } else {
        toast.success(`Site Visit invoice ${res.invoice?.invoiceNumber} issued & approved!`);
      }
      setSelectedVisitId(null);
      await loadWorkspaceData(true);
      setActiveTab("invoices");
    } catch (err: any) {
      toast.error(err?.message || "Could not complete site visit.");
    } finally {
      setCompletingVisit(false);
    }
  };

  // Invoice Queue Actions
  const handleApproveInvoice = async (inv: any) => {
    setBusyInvoiceId(inv.id);
    try {
      await authedFetch(`/api/site-visit/invoices/${inv.id}/approve`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      toast.success(`Invoice ${inv.invoiceNumber} approved and ready to send.`);
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Approval failed.");
    } finally {
      setBusyInvoiceId(null);
    }
  };

  const handleRejectInvoice = async () => {
    if (!rejectModalInv || rejectNote.trim().length < 3) {
      toast.error("Enter a brief rejection note for the engineer.");
      return;
    }
    setBusyInvoiceId(rejectModalInv.id);
    try {
      await authedFetch(`/api/site-visit/invoices/${rejectModalInv.id}/reject`, {
        method: "POST",
        body: JSON.stringify({ rejectionNote: rejectNote.trim() }),
      });
      toast.success(`Invoice ${rejectModalInv.invoiceNumber} returned to draft.`);
      setRejectModalInv(null);
      setRejectNote("");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Rejection failed.");
    } finally {
      setBusyInvoiceId(null);
    }
  };

  const handleVoidInvoice = async () => {
    if (!voidModalInv || voidReason.trim().length < 3) {
      toast.error("Enter a mandatory reason to void this invoice.");
      return;
    }
    setBusyInvoiceId(voidModalInv.id);
    try {
      await authedFetch(`/api/site-visit/invoices/${voidModalInv.id}/void`, {
        method: "POST",
        body: JSON.stringify({ reason: voidReason.trim() }),
      });
      toast.success(`Invoice ${voidModalInv.invoiceNumber} voided with audit log.`);
      setVoidModalInv(null);
      setVoidReason("");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Void failed.");
    } finally {
      setBusyInvoiceId(null);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentModalInv) return;
    const amt = Number(paymentAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error("Enter a valid payment amount.");
      return;
    }
    setBusyInvoiceId(paymentModalInv.id);
    try {
      await authedFetch(`/api/site-visit/invoices/${paymentModalInv.id}/record-payment`, {
        method: "POST",
        body: JSON.stringify({
          amount: amt,
          method: paymentMethod,
          reference: paymentReference.trim(),
        }),
      });
      toast.success(`Recorded £${formatGbp(amt)} payment on ${paymentModalInv.invoiceNumber}.`);
      setPaymentModalInv(null);
      setPaymentAmount("");
      setPaymentReference("");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Payment recording failed.");
    } finally {
      setBusyInvoiceId(null);
    }
  };

  const handleDownloadSiteVisitPdf = async (inv: any) => {
    try {
      const pdfModel: InvoiceData = {
        id: inv.id,
        invoiceNumber: inv.invoiceNumber || inv.id,
        jobId: inv.jobId || "",
        jobTitle: inv.title || inv.jobTitle || "Site Visit Service",
        category: inv.category || "Site Visit Pro",
        postcode: inv.postcode || inv.clientAddress || "UK",
        homeownerId: inv.homeownerId || "",
        homeownerName: inv.clientName || inv.homeownerName || "Client",
        homeownerEmail: inv.clientEmail || inv.homeownerEmail || "",
        homeownerAddress: inv.clientAddress || inv.homeownerAddress || "",
        tradespersonId: inv.tradespersonId || inv.traderId || businessId,
        tradespersonName: inv.tradespersonName || inv.traderName || profile?.name || "Tradesperson",
        tradespersonBusinessName: inv.tradespersonBusinessName || inv.traderName || profile?.businessName || "",
        tradespersonVatNumber: inv.tradespersonVatNumber || "",
        tradespersonPhone: inv.tradespersonPhone || profile?.phone || "",
        tradespersonBankDetails: inv.tradespersonBankDetails,
        tier: "pro",
        status: (inv.status as InvoiceData["status"]) || "unpaid",
        createdAt: inv.createdAt,
        dueDate: inv.dueDate || "",
        laborAmount: Number(inv.laborAmount ?? inv.subtotal ?? 0),
        materialsAmount: Number(inv.materialsAmount || 0),
        platformFee: Number(inv.platformFee || 0),
        subtotal: Number(inv.subtotal || 0),
        vatAmount: Number(inv.vatAmount || 0),
        totalAmount: Number(inv.totalAmount ?? inv.amount ?? 0),
        isBrandedPro: true,
        notes: inv.notes || "",
        source: inv.jobId ? "job" : "site_visit",
        items: Array.isArray(inv.items) ? inv.items : undefined,
        lines: Array.isArray(inv.lines) ? inv.lines : undefined,
        serviceRecord: inv.serviceRecord || undefined,
      };
      await downloadInvoicePDF(pdfModel);
      toast.success(`Downloaded ${pdfModel.invoiceNumber}.pdf`);
    } catch (err: any) {
      toast.error(err?.message || "PDF download failed.");
    }
  };

  // Price Book CRUD
  const handleCreatePriceBookItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const sellPrice = Number(pbSell);
    const costPrice = Number(pbCost || 0);
    if (!pbName.trim() || !Number.isFinite(sellPrice) || sellPrice <= 0) {
      toast.error("Enter an item name and a selling price above £0.00.");
      return;
    }
    setSavingPb(true);
    try {
      await authedFetch("/api/site-visit/price-book", {
        method: "POST",
        body: JSON.stringify({
          name: pbName.trim(),
          category: pbCategory,
          unit: pbUnit,
          costPrice: Number.isFinite(costPrice) && costPrice >= 0 ? costPrice : 0,
          sellPrice,
          vatRate: vatCheck.eligible ? pbVat : 0,
          sku: pbSku.trim(),
        }),
      });
      toast.success(`Added "${pbName.trim()}" to Price Book.`);
      setPbName("");
      setPbCost("0");
      setPbSell("");
      setPbSku("");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Could not add Price Book item.");
    } finally {
      setSavingPb(false);
    }
  };

  const handleArchivePriceBookItem = async (itemId: string) => {
    try {
      await authedFetch(`/api/site-visit/price-book/${itemId}`, { method: "DELETE" });
      toast.success("Price Book item archived.");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Could not archive item.");
    }
  };

  // Customer CRUD
  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!custName.trim()) {
      toast.error("Enter a customer name.");
      return;
    }
    setSavingCust(true);
    try {
      await authedFetch("/api/site-visit/customers", {
        method: "POST",
        body: JSON.stringify({
          name: custName.trim(),
          companyName: custCompany.trim(),
          email: custEmail.trim(),
          phone: custPhone.trim(),
          billingAddress: custAddress.trim(),
          siteAddress: custAddress.trim(),
          postcode: custPostcode.trim(),
          whatsappOptIn: custWhatsappOptIn,
          whatsappConsentSource: "customer_directory",
        }),
      });
      toast.success(`Customer "${custName.trim()}" saved.`);
      setCustName("");
      setCustCompany("");
      setCustEmail("");
      setCustPhone("");
      setCustAddress("");
      setCustPostcode("");
      setCustWhatsappOptIn(false);
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Could not create customer.");
    } finally {
      setSavingCust(false);
    }
  };

  // Team Sub-Role Management
  const handleAddTeamMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!teamEmail.trim()) {
      toast.error("Enter your team member's AnyTrader account email.");
      return;
    }
    setSavingTeam(true);
    try {
      await authedFetch("/api/site-visit/team", {
        method: "POST",
        body: JSON.stringify({
          memberEmail: teamEmail.trim().toLowerCase(),
          role: teamRole,
        }),
      });
      toast.success(`Assigned ${ROLE_LABELS[teamRole]} seat to ${teamEmail.trim()}.`);
      setTeamEmail("");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Could not assign team seat.");
    } finally {
      setSavingTeam(false);
    }
  };

  const handleRevokeTeamMember = async (memberUid: string) => {
    try {
      await authedFetch(`/api/site-visit/team/${memberUid}`, { method: "DELETE" });
      toast.success("Team seat revoked immediately.");
      await loadWorkspaceData(true);
    } catch (err: any) {
      toast.error(err?.message || "Could not revoke seat.");
    }
  };

  const filteredInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      const st = String(inv.status || "").toLowerCase();
      if (invoiceFilter === "all") return true;
      if (invoiceFilter === "pending_approval") return inv.approvalStatus === "pending_approval" && st !== "void";
      if (invoiceFilter === "unpaid") return st === "unpaid" || st === "part_paid" || (st === "draft" && inv.approvalStatus !== "pending_approval");
      if (invoiceFilter === "paid") return st === "paid" || inv.paid === true;
      if (invoiceFilter === "void") return st === "void";
      return true;
    });
  }, [invoices, invoiceFilter]);

  // Strict non-trader/business gate
  if (!eligible) {
    return (
      <div className="max-w-3xl mx-auto p-4 sm:p-6">
        <div className="bg-white rounded-2xl border border-black p-6 space-y-3">
          <div className="flex items-center gap-2 text-black">
            <Lock className="w-5 h-5" />
            <h1 className="text-lg font-black text-black">Tradespeople & Trade Businesses Only</h1>
          </div>
          <p className="text-sm font-medium text-black leading-relaxed">
            Site Visit to Invoice Pro is exclusively built for AnyTrader Tradespeople, Contractors, Consultants, and Trade Businesses.
          </p>
          <Link
            to="/"
            className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black"
          >
            Return to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-black" />
      </div>
    );
  }

  const canEditPriceBook = canSiteVisitRolePerform(actorRole, "edit_price_book");
  const canManageTeam = canSiteVisitRolePerform(actorRole, "manage_team");
  const canApprove = canSiteVisitRolePerform(actorRole, "approve_send_void_invoice");
  const canCreateVisit = canSiteVisitRolePerform(actorRole, "create_site_visit");

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-5">
      {/* Top Dark Workspace Command Header */}
      <header className="bg-slate-900 text-white rounded-2xl border border-white/20 p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
            <ClipboardCheck className="w-4 h-4 text-emerald-400" />
            <span>AnyTrader Site Visit to Invoice Pro</span>
            <span className="px-2 py-0.5 rounded-md bg-white/10 border border-white/20 text-white">
              {ROLE_LABELS[actorRole]}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-white">
            Field Capture, Price Book & Approval Queue
          </h1>
          <p className="text-xs sm:text-sm text-slate-200 max-w-2xl">
            Attach verified photo & signature service records to AnyTrader escrow jobs (zero double-billing) or issue instant branded invoices for private client visits.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {access && (
            <div className="px-3.5 py-2 rounded-xl bg-white/10 border border-white/20 text-xs font-bold text-white tabular-nums">
              <div className="text-[10px] uppercase text-slate-300">
                {access.isTrial ? `28-Day Trial (${access.trialDaysRemaining}d left)` : `${access.activePlan.toUpperCase()} Plan`}
              </div>
              <div className="text-sm font-black">
                {access.invoicesUsed} / {access.invoiceLimit} invoices
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => loadWorkspaceData(true)}
            disabled={refreshing}
            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/20 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            Sync
          </button>
          <Link
            to="/billing#site-visit-pro"
            className="min-h-[44px] px-4 py-2 rounded-xl bg-white text-black border border-white font-black text-xs flex items-center gap-1.5"
          >
            <CreditCard className="w-4 h-4" />
            Plan & Billing
          </Link>
        </div>
      </header>

      {/* Offline Queue Status Bar (Sprint 3 + Sprint 4 IndexedDB Media) */}
      {(!isOnline || offlineQueue.length > 0 || offlineMediaQueue.length > 0) && (
        <div className="bg-slate-100 rounded-2xl border border-black p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-black">
            <WifiOff className="w-4 h-4 text-black shrink-0" />
            <span className="font-black">
              {!isOnline
                ? `Offline Field Mode Active — ${offlineQueue.length} visit change(s) & ${offlineMediaQueue.length} photo/signature file(s) saved safely on device`
                : `${offlineQueue.length + offlineMediaQueue.length} offline field capture(s) ready to sync`}
            </span>
          </div>
          {isOnline && (offlineQueue.length > 0 || offlineMediaQueue.length > 0) && (
            <button
              type="button"
              onClick={handleFlushOfflineQueue}
              disabled={syncingOffline}
              className="min-h-[40px] px-4 py-1.5 rounded-xl border border-black bg-slate-900 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingOffline ? "animate-spin" : ""}`} />
              {syncingOffline ? "Syncing..." : "Sync Offline Queue Now"}
            </button>
          )}
        </div>
      )}

      {/* Read-Only / Activation Lock Banner with 1-Click Inline Activation */}
      {access && access.isReadOnlyLocked && (
        <div className="bg-amber-50 rounded-2xl border border-black p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-black shrink-0 mt-0.5" />
            <div className="space-y-0.5 text-xs text-black">
              <p className="font-black text-sm text-black">
                {access.lockReason === "not_activated"
                  ? "Activate Site Visit Pro to Log Private Jobs & Issue Branded Invoices"
                  : access.lockReason === "trial_expired"
                  ? "Trial Ended — Read-Only Mode Active"
                  : `Invoice Cap Reached (${access.invoicesUsed}/${access.invoiceLimit})`}
              </p>
              <p className="font-medium text-black">
                Historical visits, service records, and PDFs remain downloadable. Start your 28-day free trial (no card required) or upgrade in Billing.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {access.canActivateIncludedSolo && (
              <button
                type="button"
                disabled={activatingPlan}
                onClick={() => handleInlineActivate("platinum_solo")}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white border border-black text-xs font-black cursor-pointer disabled:opacity-50"
              >
                {activatingPlan ? "Activating..." : "Activate Included Platinum Solo (£0)"}
              </button>
            )}
            {access.canStartTrial && (
              <button
                type="button"
                disabled={activatingPlan}
                onClick={() => handleInlineActivate("trial")}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white border border-black text-xs font-black cursor-pointer disabled:opacity-50"
              >
                {activatingPlan ? "Starting Trial..." : "Start 28-Day Free Trial (No Card)"}
              </button>
            )}
            <Link
              to="/billing#site-visit-pro"
              className="min-h-[44px] px-4 py-2 rounded-xl bg-white text-black border border-black text-xs font-black inline-flex items-center justify-center"
            >
              View Plans
            </Link>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <nav className="flex flex-wrap gap-2">
        {(
          [
            { key: "visits", label: `Site Visits (${visits.length})`, icon: Camera },
            {
              key: "invoices",
              label: `Approval & Invoices (${invoices.length})${invoiceSummary.pendingApprovalCount > 0 ? ` • ${invoiceSummary.pendingApprovalCount} Pending` : ""}`,
              icon: Receipt,
            },
            { key: "price_book", label: `Price Book (${priceBook.length})`, icon: BookOpen },
            { key: "customers", label: `Customers (${customers.length})`, icon: Users },
            { key: "team", label: `Team (${team.seatsUsed}/${team.seatLimit})`, icon: UserPlus },
            ...(canSiteVisitRolePerform(actorRole, "export_accounting")
              ? [{ key: "accounting" as const, label: "Accounting & Xero", icon: FileSpreadsheet }]
              : []),
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`min-h-[44px] px-4 py-2 rounded-xl border border-black text-xs font-black flex items-center gap-2 transition cursor-pointer tabular-nums ${
                active
                  ? "bg-slate-900 text-white"
                  : "bg-white text-black hover:bg-slate-100"
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* =================================================================== */}
      {/* TAB 1: SITE VISITS & FIELD CAPTURE                                   */}
      {/* =================================================================== */}
      {activeTab === "visits" && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-black text-black">Field Site Visits</h2>
              <p className="text-xs font-medium text-black">
                Capture arrival, photos, parts/labour, and customer sign-off on site.
              </p>
            </div>
            {canCreateVisit && (
              <button
                type="button"
                onClick={() => setShowNewVisitForm((prev) => !prev)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-slate-900 hover:bg-slate-800 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {showNewVisitForm ? "Close Form" : "Start New Site Visit"}
              </button>
            )}
          </div>

          {/* Start New Site Visit Form */}
          {showNewVisitForm && canCreateVisit && (
            <form
              onSubmit={handleCreateVisit}
              className="bg-white rounded-2xl border border-black p-5 space-y-4"
            >
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setNewVisitMode("private")}
                  className={`min-h-[44px] px-4 py-2 rounded-xl border border-black text-xs font-black cursor-pointer ${
                    newVisitMode === "private" ? "bg-slate-900 text-white" : "bg-slate-50 text-black"
                  }`}
                >
                  Private Client Visit (Creates Branded Invoice)
                </button>
                <button
                  type="button"
                  onClick={() => setNewVisitMode("escrow")}
                  className={`min-h-[44px] px-4 py-2 rounded-xl border border-black text-xs font-black cursor-pointer ${
                    newVisitMode === "escrow" ? "bg-slate-900 text-white" : "bg-slate-50 text-black"
                  }`}
                >
                  AnyTrader Escrow Job (Service Record Only)
                </button>
              </div>

              {newVisitMode === "escrow" ? (
                <div className="p-3.5 rounded-xl border border-black bg-emerald-50 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-black text-black">
                    <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                    Zero Double-Billing Escrow Guard Active
                  </div>
                  <p className="text-xs font-medium text-black">
                    Completing this visit attaches your photos, work summary & customer sign-off directly onto the job&apos;s official AnyTrader Escrow Invoice (<code className="font-bold">INV_jobId</code>) without creating a duplicate bill or using your monthly invoice quota.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label className="block text-xs font-bold text-black mb-1">
                        Assigned AnyTrader Job ID *
                      </label>
                      <input
                        type="text"
                        value={newVisitJobId}
                        onChange={(e) => setNewVisitJobId(e.target.value)}
                        placeholder="Paste AnyTrader Job ID"
                        className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-black mb-1">
                        Visit Title *
                      </label>
                      <input
                        type="text"
                        value={newVisitTitle}
                        onChange={(e) => setNewVisitTitle(e.target.value)}
                        placeholder="e.g. Boiler Replacement & Commissioning"
                        className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                        required
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-black mb-1">
                      Saved Customer (Optional)
                    </label>
                    <select
                      value={newVisitCustomerId}
                      onChange={(e) => {
                        const cid = e.target.value;
                        setNewVisitCustomerId(cid);
                        const found = customers.find((c) => c.id === cid);
                        if (found) {
                          setNewVisitCustomerName(found.name || "");
                          setNewVisitCustomerPhone(found.phoneE164 || found.phoneRaw || "");
                          setNewVisitCustomerEmail(found.email || "");
                          setNewVisitAddress(found.siteAddress || found.billingAddress || "");
                          setNewVisitPostcode(found.postcode || "");
                        }
                      }}
                      className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    >
                      <option value="">-- Enter client details manually --</option>
                      {customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} {c.postcode ? `(${c.postcode})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-black mb-1">
                      Visit Title / Job Description *
                    </label>
                    <input
                      type="text"
                      value={newVisitTitle}
                      onChange={(e) => setNewVisitTitle(e.target.value)}
                      placeholder="e.g. Emergency Leak Repair — Kitchen Pipe"
                      className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-black mb-1">
                      Client Name *
                    </label>
                    <input
                      type="text"
                      value={newVisitCustomerName}
                      onChange={(e) => setNewVisitCustomerName(e.target.value)}
                      placeholder="e.g. David Clarke"
                      className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                      required={!newVisitCustomerId}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-black mb-1">
                      Client UK Mobile (Optional)
                    </label>
                    <input
                      type="tel"
                      value={newVisitCustomerPhone}
                      onChange={(e) => setNewVisitCustomerPhone(e.target.value)}
                      placeholder="07700 900123"
                      className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-black mb-1">
                      Site Address
                    </label>
                    <input
                      type="text"
                      value={newVisitAddress}
                      onChange={(e) => setNewVisitAddress(e.target.value)}
                      placeholder="14 High Street, Bristol"
                      className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-black mb-1">
                      Postcode
                    </label>
                    <input
                      type="text"
                      value={newVisitPostcode}
                      onChange={(e) => setNewVisitPostcode(e.target.value)}
                      placeholder="BS1 4TR"
                      className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewVisitForm(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-white text-black text-xs font-black cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingVisit}
                  className="min-h-[44px] px-5 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {creatingVisit && <Loader2 className="w-4 h-4 animate-spin" />}
                  Start Site Visit
                </button>
              </div>
            </form>
          )}

          {/* Active Visit Field Capture Editor */}
          {selectedVisit && (
            <div className="bg-white rounded-2xl border border-black p-5 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-black pb-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-1 rounded-lg border border-black bg-slate-100 text-black text-[11px] font-black uppercase">
                      {selectedVisit.isEscrowJob ? "Escrow Service Record" : "Private Visit Invoice"}
                    </span>
                    <span className="px-2.5 py-1 rounded-lg border border-black bg-amber-50 text-black text-[11px] font-black uppercase">
                      {selectedVisit.status}
                    </span>
                  </div>
                  <h3 className="text-lg font-black text-black">{selectedVisit.title}</h3>
                  <p className="text-xs font-medium text-black">
                    Client: <strong>{selectedVisit.customerName}</strong>
                    {selectedVisit.siteAddress ? ` • ${selectedVisit.siteAddress}` : ""}
                    {selectedVisit.postcode ? ` (${selectedVisit.postcode})` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedVisitId(null)}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-black bg-slate-50 text-black text-xs font-black cursor-pointer"
                >
                  Close Editor
                </button>
              </div>

              {selectedVisit.status !== "in_progress" ? (
                <div className="p-4 rounded-xl border border-black bg-emerald-50 space-y-1.5 text-xs text-black">
                  <p className="font-black text-sm">
                    Visit Finalized ({selectedVisit.invoiceNumber || selectedVisit.linkedInvoiceId})
                  </p>
                  <p className="font-medium">
                    Work Summary: {selectedVisit.workSummary}
                  </p>
                  <p className="font-medium tabular-nums">
                    Photos attached: {Array.isArray(selectedVisit.photos) ? selectedVisit.photos.length : 0} •{" "}
                    {selectedVisit.signature?.signerName
                      ? `Signed by ${selectedVisit.signature.signerName}`
                      : "No customer signature captured"}
                  </p>
                </div>
              ) : (
                <>
                  {/* Work Summary & Notes */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-black text-black">
                        Work Carried Out / Inspection Summary *
                      </label>
                      <textarea
                        rows={4}
                        value={editWorkSummary}
                        onChange={(e) => setEditWorkSummary(e.target.value)}
                        placeholder="Describe repairs completed, parts fitted, safety checks & test readings..."
                        className="w-full p-3 bg-white text-black text-sm rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-black"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="block text-xs font-black text-black">
                        Invoice Footer / Recommendations (Optional)
                      </label>
                      <textarea
                        rows={4}
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                        placeholder="e.g. 12-month workmanship guarantee. Recommended annual boiler service in 12 months."
                        className="w-full p-3 bg-white text-black text-sm rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-black"
                      />
                    </div>
                  </div>

                  {/* Photo Evidence Section */}
                  <div className="bg-slate-50 rounded-xl border border-black p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Camera className="w-4 h-4 text-black" />
                        <h4 className="text-sm font-black text-black">
                          Site Photos (EXIF GPS Automatically Stripped)
                        </h4>
                      </div>
                      <span className="text-xs font-bold text-black tabular-nums">
                        {editPhotos.length} / 20 photos
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <select
                        value={photoKind}
                        onChange={(e) => setPhotoKind(e.target.value as any)}
                        className="min-h-[44px] px-3 py-2 bg-white text-black text-xs font-bold rounded-lg border border-black"
                      >
                        <option value="before">Before Photo</option>
                        <option value="during">Work In Progress</option>
                        <option value="after">After / Completed</option>
                        <option value="part">Part / Serial Plate</option>
                        <option value="other">Other Evidence</option>
                      </select>
                      <input
                        type="text"
                        value={photoCaption}
                        onChange={(e) => setPhotoCaption(e.target.value)}
                        placeholder="Caption (e.g. New copper valve fitted)"
                        className="min-h-[44px] px-3 py-2 bg-white text-black text-xs rounded-lg border border-black"
                      />
                      <label className="min-h-[44px] px-4 py-2 rounded-lg border border-black bg-slate-900 hover:bg-slate-800 text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer">
                        {uploadingPhoto ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Camera className="w-4 h-4" />
                        )}
                        {uploadingPhoto ? "Compressing & Uploading..." : "Capture / Upload Photo"}
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          onChange={handlePhotoUpload}
                          disabled={uploadingPhoto}
                          className="hidden"
                        />
                      </label>
                    </div>

                    {editPhotos.length > 0 && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                        {editPhotos.map((p) => (
                          <div
                            key={p.clientId}
                            className="bg-white rounded-lg border border-black overflow-hidden"
                          >
                            {p.downloadUrl ? (
                              <img
                                src={p.downloadUrl}
                                alt={p.caption || p.kind}
                                className="w-full h-24 object-cover border-b border-black"
                              />
                            ) : (
                              <div className="w-full h-24 bg-slate-100 flex items-center justify-center text-xs font-bold text-black border-b border-black">
                                Photo Saved
                              </div>
                            )}
                            <div className="p-2 flex items-center justify-between gap-1">
                              <div className="min-w-0">
                                <div className="text-[10px] font-black uppercase text-black">{p.kind}</div>
                                <div className="text-[11px] font-medium text-black truncate">
                                  {p.caption || "Evidence photo"}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditPhotos((prev) => prev.filter((x) => x.clientId !== p.clientId))
                                }
                                className="p-1.5 rounded-lg border border-black bg-white hover:bg-red-50 text-black cursor-pointer"
                                title="Remove photo"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Line Items Builder (Private Visits ONLY — hidden for Escrow Jobs so escrow price stays authoritative) */}
                  {!selectedVisit.isEscrowJob && (
                    <div className="bg-slate-50 rounded-xl border border-black p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-black text-black">
                            Billable Parts & Labour Lines
                          </h4>
                          <p className="text-[11px] font-medium text-black">
                            {vatCheck.eligible
                              ? `HMRC VAT Verified (${vatCheck.vatNumber}) — 0%, 5%, or 20% UK VAT available.`
                              : "Non-VAT registered account — VAT locked at 0% per HMRC compliance."}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={handleAddCustomLine}
                          className="min-h-[44px] px-3.5 py-2 rounded-lg border border-black bg-white hover:bg-slate-100 text-black text-xs font-black flex items-center gap-1.5 cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                          Custom Line
                        </button>
                      </div>

                      {priceBook.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-black uppercase text-black">
                            Quick-Add From Price Book:
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {priceBook.slice(0, 12).map((pb) => (
                              <button
                                key={pb.id}
                                type="button"
                                onClick={() => handleAddFromPriceBook(pb)}
                                className="min-h-[36px] px-2.5 py-1 rounded-lg border border-black bg-white hover:bg-slate-900 hover:text-white text-black text-xs font-bold transition cursor-pointer tabular-nums"
                              >
                                + {pb.name} (£{formatGbp(pb.sellPrice)})
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Sprint 4: AI Site-Note / Voice / Photo-to-Line-Items Draft Assistant */}
                      <div className="bg-white rounded-xl border border-black p-3.5 space-y-2.5">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <h5 className="text-xs font-black text-black flex items-center gap-1.5">
                              <Sparkles className="w-4 h-4 text-emerald-700" />
                              AI Line-Item Assistant (Editable Draft Only)
                            </h5>
                            <p className="text-[11px] text-black/70">
                              Match your site notes, voice memo, or photo against your Price Book into editable lines.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={handleAiDraftLines}
                            disabled={aiDrafting}
                            className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-black text-white text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                          >
                            {aiDrafting ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            {aiDrafting ? "Drafting..." : "AI Draft Lines"}
                          </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <label className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-black bg-slate-50 font-bold text-black flex items-center gap-1.5 cursor-pointer hover:bg-slate-100">
                            <Mic className="w-3.5 h-3.5" />
                            {aiAudioFile ? `Voice: ${aiAudioFile.name.slice(0, 18)}` : "Attach Voice Memo"}
                            <input
                              type="file"
                              accept="audio/*"
                              className="hidden"
                              onChange={(e) => setAiAudioFile(e.target.files?.[0] || null)}
                            />
                          </label>
                          <label className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-black bg-slate-50 font-bold text-black flex items-center gap-1.5 cursor-pointer hover:bg-slate-100">
                            <Camera className="w-3.5 h-3.5" />
                            {aiPhotoFile ? `Photo: ${aiPhotoFile.name.slice(0, 18)}` : "Attach Reference Photo"}
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              className="hidden"
                              onChange={(e) => setAiPhotoFile(e.target.files?.[0] || null)}
                            />
                          </label>
                        </div>
                        {aiTranscriptBanner && (
                          <div className="p-2.5 rounded-lg border border-black bg-emerald-50 text-[11px] text-black">
                            <span className="font-black">Voice Transcript: </span>
                            {aiTranscriptBanner}
                          </div>
                        )}
                      </div>

                      {editLines.length === 0 ? (
                        <p className="text-xs font-medium text-black bg-white rounded-lg border border-black p-3">
                          No line items added yet. Tap a Price Book item above or add a custom line.
                        </p>
                      ) : (
                        <div className="space-y-2.5">
                          {editLines.map((line, idx) => (
                            <div
                              key={line.id}
                              className="bg-white rounded-lg border border-black p-3 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
                            >
                              <div className="sm:col-span-5">
                                <label className="block text-[10px] font-black uppercase text-black mb-0.5">
                                  Description
                                </label>
                                <input
                                  type="text"
                                  value={line.description}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setEditLines((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, description: val } : x))
                                    );
                                  }}
                                  placeholder="e.g. Emergency Call-Out Labour"
                                  className="w-full min-h-[40px] px-2.5 py-1.5 bg-white text-black text-xs font-medium rounded-lg border border-black"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block text-[10px] font-black uppercase text-black mb-0.5">
                                  Qty ({line.unit})
                                </label>
                                <input
                                  type="number"
                                  step="0.5"
                                  min="0.5"
                                  value={line.quantity}
                                  onChange={(e) => {
                                    const val = Math.max(0.1, Number(e.target.value || 1));
                                    setEditLines((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, quantity: val } : x))
                                    );
                                  }}
                                  className="w-full min-h-[40px] px-2.5 py-1.5 bg-white text-black text-xs font-bold rounded-lg border border-black tabular-nums"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block text-[10px] font-black uppercase text-black mb-0.5">
                                  Unit Price (£)
                                </label>
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  value={line.unitPrice}
                                  onChange={(e) => {
                                    const val = Math.max(0, Number(e.target.value || 0));
                                    setEditLines((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, unitPrice: val } : x))
                                    );
                                  }}
                                  className="w-full min-h-[40px] px-2.5 py-1.5 bg-white text-black text-xs font-bold rounded-lg border border-black tabular-nums"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block text-[10px] font-black uppercase text-black mb-0.5">
                                  VAT
                                </label>
                                <select
                                  value={vatCheck.eligible ? line.vatRate : 0}
                                  disabled={!vatCheck.eligible}
                                  onChange={(e) => {
                                    const val = Number(e.target.value) as 0 | 5 | 20;
                                    setEditLines((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, vatRate: val } : x))
                                    );
                                  }}
                                  className="w-full min-h-[40px] px-2 py-1.5 bg-white text-black text-xs font-bold rounded-lg border border-black disabled:opacity-60"
                                >
                                  <option value={0}>0%</option>
                                  <option value={5}>5%</option>
                                  <option value={20}>20%</option>
                                </select>
                              </div>
                              <div className="sm:col-span-1 flex justify-end">
                                <button
                                  type="button"
                                  onClick={() => setEditLines((prev) => prev.filter((_, i) => i !== idx))}
                                  className="min-h-[40px] min-w-[40px] rounded-lg border border-black bg-white hover:bg-red-50 text-black flex items-center justify-center cursor-pointer"
                                  title="Remove line"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Live Totals Strip */}
                      <div className="bg-white rounded-xl border border-black p-3 flex flex-wrap items-center justify-between gap-3 text-xs tabular-nums">
                        <div className="flex flex-wrap items-center gap-4 font-bold text-black">
                          <span>Subtotal: £{formatGbp(draftTotals.subtotal)}</span>
                          <span>VAT: £{formatGbp(draftTotals.vatAmount)}</span>
                          {canApprove && draftTotals.totalCost > 0 && (
                            <span className="px-2 py-0.5 rounded bg-emerald-50 border border-black">
                              Est. Margin: £{formatGbp(draftTotals.marginAmt)} ({draftTotals.marginPct}%)
                            </span>
                          )}
                        </div>
                        <div className="text-base font-black text-black">
                          Total: £{formatGbp(draftTotals.total)}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Customer On-Glass Signature Pad */}
                  <SignatureCanvas
                    defaultSignerName={selectedVisit.customerName || ""}
                    existingSignature={editSignature}
                    saving={savingSignature}
                    onSaveSignature={handleSaveSignature}
                  />

                  {/* Action Footer */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-black">
                    <p className="text-xs font-bold text-black">
                      {selectedVisit.isEscrowJob
                        ? "Completion attaches this verified Service Record directly to Official Job Invoice INV_" + selectedVisit.anyTraderJobId + "."
                        : canApprove
                        ? "Completing will immediately issue & approve this branded Site Visit invoice."
                        : "As a Field Engineer, completing submits this invoice to the Office Approval Queue."}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSaveVisitDraft}
                        disabled={savingVisit || completingVisit}
                        className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-white hover:bg-slate-100 text-black text-xs font-black cursor-pointer disabled:opacity-50"
                      >
                        {savingVisit ? "Saving..." : "Save Draft"}
                      </button>
                      <button
                        type="button"
                        onClick={handleCompleteVisit}
                        disabled={completingVisit || savingVisit}
                        className="min-h-[44px] px-5 py-2 rounded-xl border border-black bg-slate-900 hover:bg-slate-800 text-white text-xs font-black flex items-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        {completingVisit ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <FileCheck2 className="w-4 h-4" />
                        )}
                        {selectedVisit.isEscrowJob
                          ? "Complete & Attach Service Record"
                          : canApprove
                          ? "Complete & Issue Invoice"
                          : "Complete & Submit for Approval"}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Site Visits List */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {visits.length === 0 ? (
              <div className="md:col-span-2 bg-white rounded-2xl border border-black p-8 text-center space-y-2">
                <ClipboardCheck className="w-8 h-8 text-black mx-auto" />
                <p className="text-sm font-black text-black">No Site Visits Recorded Yet</p>
                <p className="text-xs font-medium text-black">
                  Start your first Private Client Visit or link an accepted AnyTrader Job above.
                </p>
              </div>
            ) : (
              visits.map((v) => (
                <div
                  key={v.id}
                  className="bg-white rounded-2xl border border-black p-4 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="px-2 py-0.5 rounded-md border border-black bg-slate-100 text-black text-[10px] font-black uppercase">
                        {v.isEscrowJob ? "Escrow Service Record" : "Private Invoice"}
                      </span>
                      <span className="px-2 py-0.5 rounded-md border border-black bg-white text-black text-[10px] font-black uppercase">
                        {v.status}
                      </span>
                    </div>
                    <h3 className="text-sm font-black text-black">{v.title}</h3>
                    <p className="text-xs font-medium text-black">
                      {v.customerName}
                      {v.postcode ? ` • ${v.postcode}` : ""}
                    </p>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold text-black tabular-nums">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        {v.createdAt ? new Date(v.createdAt).toLocaleDateString("en-GB") : ""}
                      </span>
                      <span>Photos: {Array.isArray(v.photos) ? v.photos.length : 0}</span>
                      {v.signature?.signerName && <span>Signed ✓</span>}
                      {!v.isEscrowJob && <span>£{formatGbp(v.totalAmount)}</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-black/15">
                    <span className="text-[11px] font-bold text-black">
                      {v.invoiceNumber || `Engineer: ${v.engineerName || "Team"}`}
                      {v.propertyPassportSyncedAt ? " • Passport Synced ✓" : ""}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {(v.status === "completed" || v.status === "invoiced") && !v.propertyPassportSyncedAt && canCreateVisit && (
                        <button
                          type="button"
                          onClick={() => {
                            setPassportModalVisit(v);
                            setPassportPropertyId("");
                            setPassportConsent(false);
                          }}
                          className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-white hover:bg-slate-100 text-black text-xs font-black flex items-center gap-1 cursor-pointer"
                        >
                          <Home className="w-3.5 h-3.5" />
                          Sync Passport
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openVisitInEditor(v)}
                        className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-black bg-slate-900 hover:bg-slate-800 text-white text-xs font-black cursor-pointer"
                      >
                        {v.status === "in_progress" ? "Continue Capture" : "View Record"}
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: APPROVAL QUEUE & SITE VISIT INVOICES                          */}
      {/* =================================================================== */}
      {activeTab === "invoices" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-2xl border border-black p-4">
              <p className="text-[10px] font-black uppercase text-black">Pending Approval</p>
              <p className="text-2xl font-black text-black mt-1 tabular-nums">
                {invoiceSummary.pendingApprovalCount}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-black p-4">
              <p className="text-[10px] font-black uppercase text-black">Outstanding Balance</p>
              <p className="text-2xl font-black text-black mt-1 tabular-nums">
                £{formatGbp(invoiceSummary.outstandingTotal)}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-black p-4">
              <p className="text-[10px] font-black uppercase text-black">Collected (Paid)</p>
              <p className="text-2xl font-black text-black mt-1 tabular-nums">
                £{formatGbp(invoiceSummary.paidTotal)}
              </p>
            </div>
            <div className="bg-white rounded-2xl border border-black p-4">
              <p className="text-[10px] font-black uppercase text-black">Voided</p>
              <p className="text-2xl font-black text-black mt-1 tabular-nums">
                {invoiceSummary.voidCount}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {(["all", "pending_approval", "unpaid", "paid", "void"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setInvoiceFilter(f)}
                className={`min-h-[40px] px-3.5 py-1.5 rounded-xl border border-black text-xs font-black uppercase cursor-pointer ${
                  invoiceFilter === f ? "bg-slate-900 text-white" : "bg-white text-black"
                }`}
              >
                {f.replace("_", " ")}
              </button>
            ))}
          </div>

          {filteredInvoices.length === 0 ? (
            <div className="bg-white rounded-2xl border border-black p-8 text-center">
              <p className="text-sm font-black text-black">No invoices match this filter.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredInvoices.map((inv) => {
                const isEscrow = Boolean(inv.jobId) || String(inv.id || "").startsWith("INV_");
                const isVoid = String(inv.status || "").toLowerCase() === "void";
                const isPaid = inv.paid === true || String(inv.status || "").toLowerCase() === "paid";
                const isPendingApproval = inv.approvalStatus === "pending_approval" && !isVoid;
                const total = Number(inv.totalAmount ?? inv.amount ?? 0);
                const paidAmt = Number(inv.amountPaid || (isPaid ? total : 0));
                const remaining = Math.max(0, Math.round((total - paidAmt) * 100) / 100);
                const busy = busyInvoiceId === inv.id;

                return (
                  <div
                    key={inv.id}
                    className="bg-white rounded-2xl border border-black p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-black text-black tabular-nums">
                            {inv.invoiceNumber || inv.id}
                          </span>
                          <span className="px-2 py-0.5 rounded-md border border-black bg-slate-100 text-black text-[10px] font-black uppercase">
                            {isEscrow ? "Escrow + Service Record" : "Site Visit Invoice"}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md border border-black text-[10px] font-black uppercase ${
                              isPendingApproval
                                ? "bg-amber-100 text-black"
                                : isPaid
                                ? "bg-emerald-100 text-black"
                                : isVoid
                                ? "bg-slate-200 text-black"
                                : "bg-white text-black"
                            }`}
                          >
                            {isPendingApproval ? "Pending Approval" : inv.status}
                          </span>
                        </div>
                        <p className="text-xs font-bold text-black">
                          {inv.title || inv.jobTitle} — {inv.clientName || inv.homeownerName}
                        </p>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-black tabular-nums">
                          <span>Due: {inv.dueDate ? String(inv.dueDate).slice(0, 10) : "On receipt"}</span>
                          {inv.serviceRecord?.photoCount ? (
                            <span>Photos: {inv.serviceRecord.photoCount}</span>
                          ) : null}
                          {inv.serviceRecord?.signature?.signerName && (
                            <span>Signed by {inv.serviceRecord.signature.signerName}</span>
                          )}
                          {canApprove && typeof inv.grossMarginPercent === "number" && inv.totalCost > 0 && (
                            <span className="font-bold">
                              Margin: {inv.grossMarginPercent}% (£{formatGbp(inv.grossMarginAmount)})
                            </span>
                          )}
                        </div>
                        {inv.rejectionNote && (
                          <p className="text-xs font-bold text-red-700">
                            Rejection Note: {inv.rejectionNote}
                          </p>
                        )}
                        {inv.voidReason && (
                          <p className="text-xs font-bold text-black">
                            Void Reason: {inv.voidReason}
                          </p>
                        )}
                      </div>

                      <div className="text-right tabular-nums">
                        <div className="text-lg font-black text-black">£{formatGbp(total)}</div>
                        {paidAmt > 0 && !isPaid && (
                          <div className="text-[11px] font-bold text-black">
                            Paid £{formatGbp(paidAmt)} • Due £{formatGbp(remaining)}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-black/15">
                      <button
                        type="button"
                        onClick={() => handleDownloadSiteVisitPdf(inv)}
                        className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-white hover:bg-slate-100 text-black text-xs font-black flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download PDF
                      </button>

                      {canApprove && !isEscrow && isPendingApproval && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleApproveInvoice(inv)}
                            className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-black bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Approve Invoice
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setRejectModalInv(inv);
                              setRejectNote("");
                            }}
                            className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-amber-50 hover:bg-amber-100 text-black text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                        </>
                      )}

                      {canApprove && !isEscrow && !isVoid && !isPaid && !isPendingApproval && inv.approvalStatus !== "rejected" && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleCreatePayLink(inv)}
                            className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Link2 className="w-3.5 h-3.5" />
                            1-Tap Pay Link
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setSendModalInv(inv);
                              setSendEmail(inv.clientEmail || "");
                              setSendPhone(inv.clientPhone || "");
                              setSendIsReminder(Boolean(inv.lastSentAt));
                              setSendChannel(inv.clientEmail ? "email" : "whatsapp");
                              setSendMessage("");
                            }}
                            className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-white hover:bg-slate-100 text-black text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Send className="w-3.5 h-3.5" />
                            {inv.lastSentAt ? "Send Reminder" : "Send Invoice"}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setPaymentModalInv(inv);
                              setPaymentAmount(remaining.toFixed(2));
                              setPaymentReference("");
                            }}
                            className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-black bg-slate-900 hover:bg-slate-800 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <CreditCard className="w-3.5 h-3.5" />
                            Record Payment
                          </button>
                        </>
                      )}

                      {!isEscrow && !isVoid && !isPendingApproval && inv.approvalStatus !== "rejected" && inv.shareToken && (
                        <Link
                          to={`/pay/invoice/${encodeURIComponent(inv.id)}?token=${encodeURIComponent(inv.shareToken)}`}
                          className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-slate-50 hover:bg-slate-100 text-black text-xs font-black flex items-center gap-1.5"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Client Portal
                        </Link>
                      )}

                      {canApprove && !isEscrow && !isVoid && !isPaid && paidAmt === 0 && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setVoidModalInv(inv);
                            setVoidReason("");
                          }}
                          className="min-h-[40px] px-3 py-1.5 rounded-xl border border-black bg-white hover:bg-red-50 text-black text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Void
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: REUSABLE PRICE BOOK                                           */}
      {/* =================================================================== */}
      {activeTab === "price_book" && (
        <div className="space-y-4">
          {canEditPriceBook && (
            <form
              onSubmit={handleCreatePriceBookItem}
              className="bg-white rounded-2xl border border-black p-5 space-y-3"
            >
              <h2 className="text-sm font-black text-black">Add Reusable Price Book Item</h2>
              <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-black mb-1">Item Name *</label>
                  <input
                    type="text"
                    value={pbName}
                    onChange={(e) => setPbName(e.target.value)}
                    placeholder="e.g. Standard Hourly Labour"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Category</label>
                  <select
                    value={pbCategory}
                    onChange={(e) => setPbCategory(e.target.value as any)}
                    className="w-full min-h-[44px] px-2.5 py-2 bg-white text-black text-xs font-bold rounded-lg border border-black"
                  >
                    <option value="labour">Labour</option>
                    <option value="parts">Parts</option>
                    <option value="service">Service</option>
                    <option value="custom">Custom</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Unit</label>
                  <select
                    value={pbUnit}
                    onChange={(e) => setPbUnit(e.target.value as any)}
                    className="w-full min-h-[44px] px-2.5 py-2 bg-white text-black text-xs font-bold rounded-lg border border-black"
                  >
                    <option value="each">Each</option>
                    <option value="hour">Hour</option>
                    <option value="day">Day</option>
                    <option value="metre">Metre</option>
                    <option value="job">Job</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Cost (£)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={pbCost}
                    onChange={(e) => setPbCost(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Sell (£) *</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={pbSell}
                    onChange={(e) => setPbSell(e.target.value)}
                    placeholder="85.00"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black tabular-nums"
                    required
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="text"
                    value={pbSku}
                    onChange={(e) => setPbSku(e.target.value)}
                    placeholder="SKU / Code (Optional)"
                    className="min-h-[40px] px-3 py-1.5 bg-white text-black text-xs rounded-lg border border-black"
                  />
                  <select
                    value={vatCheck.eligible ? pbVat : 0}
                    disabled={!vatCheck.eligible}
                    onChange={(e) => setPbVat(Number(e.target.value) as 0 | 5 | 20)}
                    className="min-h-[40px] px-3 py-1.5 bg-white text-black text-xs font-bold rounded-lg border border-black disabled:opacity-60"
                  >
                    <option value={0}>VAT 0%</option>
                    <option value={5}>VAT 5%</option>
                    <option value={20}>VAT 20%</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={savingPb}
                  className="min-h-[44px] px-5 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  {savingPb ? "Saving..." : "Save to Price Book"}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {priceBook.length === 0 ? (
              <div className="md:col-span-3 bg-white rounded-2xl border border-black p-8 text-center">
                <p className="text-sm font-black text-black">Your Price Book is empty.</p>
                <p className="text-xs font-medium text-black mt-1">
                  Add standard call-out rates, hourly labour, and common parts for 1-tap quoting on site.
                </p>
              </div>
            ) : (
              priceBook.map((item) => (
                <div
                  key={item.id}
                  className="bg-white rounded-2xl border border-black p-4 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="px-2 py-0.5 rounded-md border border-black bg-slate-100 text-black text-[10px] font-black uppercase">
                        {item.category}
                      </span>
                      {item.sku && (
                        <span className="text-[10px] font-bold text-black tabular-nums">{item.sku}</span>
                      )}
                    </div>
                    <h3 className="text-sm font-black text-black">{item.name}</h3>
                    <div className="flex flex-wrap items-center gap-3 text-xs font-bold text-black tabular-nums">
                      <span>£{formatGbp(item.sellPrice)} / {item.unit}</span>
                      <span>VAT {item.vatRate}%</span>
                    </div>
                    {canEditPriceBook && (
                      <p className="text-[11px] font-medium text-black tabular-nums">
                        Cost: £{formatGbp(item.costPrice)} • Margin: £{formatGbp(item.marginAmount)} ({item.marginPercent}%)
                      </p>
                    )}
                  </div>
                  {canEditPriceBook && (
                    <div className="pt-2 border-t border-black/15 flex justify-end">
                      <button
                        type="button"
                        onClick={() => handleArchivePriceBookItem(item.id)}
                        className="min-h-[36px] px-3 py-1 rounded-lg border border-black bg-white hover:bg-slate-100 text-black text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Archive className="w-3.5 h-3.5" />
                        Archive
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 4: CUSTOMER DIRECTORY                                            */}
      {/* =================================================================== */}
      {activeTab === "customers" && (
        <div className="space-y-4">
          {canCreateVisit && (
            <form
              onSubmit={handleCreateCustomer}
              className="bg-white rounded-2xl border border-black p-5 space-y-3"
            >
              <h2 className="text-sm font-black text-black">Add Private Client or Linked Homeowner</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Full Name *</label>
                  <input
                    type="text"
                    value={custName}
                    onChange={(e) => setCustName(e.target.value)}
                    placeholder="e.g. Emma Thornton"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Company (Optional)</label>
                  <input
                    type="text"
                    value={custCompany}
                    onChange={(e) => setCustCompany(e.target.value)}
                    placeholder="e.g. Oakwood Properties Ltd"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">UK Mobile / Phone</label>
                  <input
                    type="tel"
                    value={custPhone}
                    onChange={(e) => setCustPhone(e.target.value)}
                    placeholder="07700 900123"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Email</label>
                  <input
                    type="email"
                    value={custEmail}
                    onChange={(e) => setCustEmail(e.target.value)}
                    placeholder="emma@example.co.uk"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Site / Billing Address</label>
                  <input
                    type="text"
                    value={custAddress}
                    onChange={(e) => setCustAddress(e.target.value)}
                    placeholder="22 Park Road, Leeds"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Postcode</label>
                  <input
                    type="text"
                    value={custPostcode}
                    onChange={(e) => setCustPostcode(e.target.value)}
                    placeholder="LS1 5AA"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="flex items-center gap-2 text-xs font-bold text-black cursor-pointer">
                  <input
                    type="checkbox"
                    checked={custWhatsappOptIn}
                    onChange={(e) => setCustWhatsappOptIn(e.target.checked)}
                    className="w-4 h-4 accent-black"
                  />
                  Customer explicitly consented to WhatsApp invoice & reminder updates (UK GDPR logged)
                </label>
                <button
                  type="submit"
                  disabled={savingCust}
                  className="min-h-[44px] px-5 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  {savingCust ? "Saving..." : "Save Customer"}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {customers.length === 0 ? (
              <div className="md:col-span-2 bg-white rounded-2xl border border-black p-8 text-center">
                <p className="text-sm font-black text-black">No saved customers yet.</p>
              </div>
            ) : (
              customers.map((c) => (
                <div key={c.id} className="bg-white rounded-2xl border border-black p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-black text-black">{c.name}</h3>
                    {c.whatsappOptIn && (
                      <span className="px-2 py-0.5 rounded-md border border-black bg-emerald-50 text-black text-[10px] font-black">
                        WhatsApp Opt-In ✓
                      </span>
                    )}
                  </div>
                  {c.companyName && <p className="text-xs font-bold text-black">{c.companyName}</p>}
                  <p className="text-xs font-medium text-black">
                    {[c.phoneE164 || c.phoneRaw, c.email].filter(Boolean).join(" • ") || "No contact info"}
                  </p>
                  <p className="text-xs font-medium text-black">
                    {[c.siteAddress || c.billingAddress, c.postcode].filter(Boolean).join(", ")}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 5: TEAM & SUB-ROLES                                              */}
      {/* =================================================================== */}
      {activeTab === "team" && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-black p-5 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-black" />
                <h2 className="text-sm font-black text-black">
                  Team Seats & Operational Sub-Roles
                </h2>
              </div>
              <p className="text-xs font-medium text-black">
                Assign Engineers (drafts require office approval), Office Admins, Approvers, or Read-Only Accountants.
              </p>
            </div>
            <div className="px-3.5 py-2 rounded-xl border border-black bg-slate-50 text-xs font-black text-black tabular-nums">
              Seats Used: {team.seatsUsed} / {team.seatLimit}
            </div>
          </div>

          {canManageTeam && (
            <form
              onSubmit={handleAddTeamMember}
              className="bg-white rounded-2xl border border-black p-5 space-y-3"
            >
              <h3 className="text-sm font-black text-black">Assign Team Seat</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-black mb-1">
                    Team Member AnyTrader Email *
                  </label>
                  <input
                    type="email"
                    value={teamEmail}
                    onChange={(e) => setTeamEmail(e.target.value)}
                    placeholder="engineer@yourbusiness.co.uk"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-black mb-1">
                    Operational Sub-Role
                  </label>
                  <select
                    value={teamRole}
                    onChange={(e) => setTeamRole(e.target.value as any)}
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-xs font-bold rounded-lg border border-black"
                  >
                    <option value="engineer">Field Engineer</option>
                    <option value="approver">Approver</option>
                    <option value="office_admin">Office Admin</option>
                    <option value="accountant">Accountant (Read-Only)</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    type="submit"
                    disabled={savingTeam || team.seatsUsed >= team.seatLimit}
                    className="w-full min-h-[44px] px-4 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <UserPlus className="w-4 h-4" />
                    {team.seatsUsed >= team.seatLimit ? "Seat Limit Reached" : savingTeam ? "Assigning..." : "Assign Seat"}
                  </button>
                </div>
              </div>
              <p className="text-xs font-medium text-black">
                {ROLE_DESCRIPTIONS[teamRole]}
              </p>
            </form>
          )}

          <div className="space-y-2.5">
            {team.members.map((m) => (
              <div
                key={m.id}
                className="bg-white rounded-2xl border border-black p-4 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-black text-black">{m.memberName}</span>
                    <span className="px-2 py-0.5 rounded-md border border-black bg-slate-100 text-black text-[10px] font-black uppercase">
                      {ROLE_LABELS[m.role as SiteVisitTeamRole] || m.role}
                    </span>
                  </div>
                  <p className="text-xs font-medium text-black">{m.memberEmail || m.memberUid}</p>
                </div>
                {canManageTeam && !m.isOwner && (
                  <button
                    type="button"
                    onClick={() => handleRevokeTeamMember(m.memberUid)}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-black bg-white hover:bg-red-50 text-black text-xs font-black cursor-pointer"
                  >
                    Revoke Seat
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 6: ACCOUNTING, UK VAT CSV & XERO OAUTH 2.0 (SPRINT 4)            */}
      {/* =================================================================== */}
      {activeTab === "accounting" && canSiteVisitRolePerform(actorRole, "export_accounting") && (
        <SiteVisitAccountingPanel
          businessId={activeTenantId}
          invoices={invoices}
          onRefreshParent={() => loadWorkspaceData(true)}
        />
      )}

      {/* =================================================================== */}
      {/* MODALS: RECORD PAYMENT, VOID WITH REASON, REJECT WITH NOTE           */}
      {/* =================================================================== */}
      {paymentModalInv && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleRecordPayment}
            className="w-full max-w-md bg-white rounded-2xl border border-black p-5 space-y-4"
          >
            <h3 className="text-base font-black text-black">
              Record Manual Payment ({paymentModalInv.invoiceNumber})
            </h3>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-black mb-1">Amount Received (£)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm font-bold rounded-lg border border-black tabular-nums"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-black mb-1">Payment Method</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as any)}
                  className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-xs font-bold rounded-lg border border-black"
                >
                  <option value="bank_transfer">Bank Transfer (BACS / Faster Payments)</option>
                  <option value="cash">Cash</option>
                  <option value="card">Card Terminal</option>
                  <option value="cheque">Cheque</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-black mb-1">Reference (Optional)</label>
                <input
                  type="text"
                  value={paymentReference}
                  onChange={(e) => setPaymentReference(e.target.value)}
                  placeholder="e.g. BACS-99201"
                  className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPaymentModalInv(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-white text-black text-xs font-black cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyInvoiceId === paymentModalInv.id}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black cursor-pointer"
              >
                Confirm Payment
              </button>
            </div>
          </form>
        </div>
      )}

      {voidModalInv && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-black p-5 space-y-4">
            <h3 className="text-base font-black text-black">
              Void Invoice ({voidModalInv.invoiceNumber})
            </h3>
            <p className="text-xs font-medium text-black">
              Voiding keeps the sequential invoice number in your UK audit log and marks it permanently void.
            </p>
            <textarea
              rows={3}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Mandatory audit reason (e.g. Duplicate draft / customer cancelled prior to works)"
              className="w-full p-3 bg-white text-black text-sm rounded-xl border border-black"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVoidModalInv(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-white text-black text-xs font-black cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleVoidInvoice}
                disabled={busyInvoiceId === voidModalInv.id}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-red-600 text-white text-xs font-black cursor-pointer"
              >
                Confirm Void
              </button>
            </div>
          </div>
        </div>
      )}

      {rejectModalInv && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-black p-5 space-y-4">
            <h3 className="text-base font-black text-black">
              Return Invoice to Draft ({rejectModalInv.invoiceNumber})
            </h3>
            <textarea
              rows={3}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="Tell the engineer what needs updating (e.g. Add copper pipe material cost)"
              className="w-full p-3 bg-white text-black text-sm rounded-xl border border-black"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectModalInv(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-white text-black text-xs font-black cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRejectInvoice}
                disabled={busyInvoiceId === rejectModalInv.id}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black cursor-pointer"
              >
                Return to Draft
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sprint 3: Send Invoice / Reminder Modal (Email + UK GDPR WhatsApp) */}
      {sendModalInv && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSendInvoice}
            className="w-full max-w-md bg-white rounded-2xl border border-black p-5 space-y-4"
          >
            <h3 className="text-base font-black text-black">
              {sendIsReminder ? "Send Payment Reminder" : "Send Invoice to Client"} ({sendModalInv.invoiceNumber})
            </h3>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-black mb-1">Delivery Channel</label>
                <select
                  value={sendChannel}
                  onChange={(e) => setSendChannel(e.target.value as any)}
                  className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-xs font-bold rounded-lg border border-black"
                >
                  <option value="email">Branded Email (Includes 1-Tap Pay Portal Link)</option>
                  <option value="whatsapp">Meta WhatsApp (Requires Customer GDPR Opt-In)</option>
                  <option value="both">Both Email & WhatsApp</option>
                </select>
              </div>
              {(sendChannel === "email" || sendChannel === "both") && (
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Recipient Email *</label>
                  <input
                    type="email"
                    value={sendEmail}
                    onChange={(e) => setSendEmail(e.target.value)}
                    placeholder="client@example.co.uk"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    required
                  />
                </div>
              )}
              {(sendChannel === "whatsapp" || sendChannel === "both") && (
                <div>
                  <label className="block text-xs font-bold text-black mb-1">UK Mobile Number (Opted-In) *</label>
                  <input
                    type="tel"
                    value={sendPhone}
                    onChange={(e) => setSendPhone(e.target.value)}
                    placeholder="07700 900123"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    required
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-bold text-black mb-1">Optional Note</label>
                <textarea
                  rows={2}
                  value={sendMessage}
                  onChange={(e) => setSendMessage(e.target.value)}
                  placeholder="Thanks for having us today — click the secure link to view PDF or pay online."
                  className="w-full p-2.5 bg-white text-black text-xs rounded-lg border border-black"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSendModalInv(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-white text-black text-xs font-black cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyInvoiceId === sendModalInv.id}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {sendIsReminder ? "Queue Reminder" : "Queue & Send"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Sprint 3: Property Passport Sync Modal */}
      {passportModalVisit && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSyncPassport}
            className="w-full max-w-md bg-white rounded-2xl border border-black p-5 space-y-4"
          >
            <h3 className="text-base font-black text-black">
              Sync Service Record to Property Passport
            </h3>
            <p className="text-xs font-medium text-black">
              Logs &ldquo;{passportModalVisit.title}&rdquo; into the property&apos;s permanent maintenance history with your verified work summary and sign-off proof.
            </p>
            {!passportModalVisit.isEscrowJob && (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-bold text-black mb-1">Property Passport ID *</label>
                  <input
                    type="text"
                    value={passportPropertyId}
                    onChange={(e) => setPassportPropertyId(e.target.value)}
                    placeholder="Enter AnyTrader Property Passport ID"
                    className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm rounded-lg border border-black"
                    required
                  />
                </div>
                <label className="flex items-start gap-2 text-xs font-bold text-black cursor-pointer">
                  <input
                    type="checkbox"
                    checked={passportConsent}
                    onChange={(e) => setPassportConsent(e.target.checked)}
                    className="w-4 h-4 accent-black mt-0.5"
                    required
                  />
                  Homeowner confirmed consent to log this private maintenance record onto their matching postcode Property Passport.
                </label>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPassportModalVisit(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-white text-black text-xs font-black cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={syncingPassport}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-black bg-slate-900 text-white text-xs font-black cursor-pointer disabled:opacity-50"
              >
                {syncingPassport ? "Syncing..." : "Sync to Passport"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
