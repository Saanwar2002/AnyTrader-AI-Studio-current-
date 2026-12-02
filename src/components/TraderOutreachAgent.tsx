import React, { useState, useEffect, useRef, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import { toast } from "sonner";
import {
  Bot, Phone, Mail, MessageSquare, Send, Sparkles, Plus, Search, Filter,
  Trash2, Copy, Check, ExternalLink, RefreshCw, Upload,
  ShieldCheck, FileText, CheckCircle2,
  Building2, MapPin, Star, AlertCircle, Lock, Zap,
  Target, Calendar, Clock, X, Server
} from "lucide-react";
import {
  TraderProspectLead,
  generateTraderOutreachPack,
  parseUnstructuredTraderText,
  generateHomeownerOutreachPack,
  HomeownerOutreachCampaign
} from "../services/aiAgentEcosystemService";
import { cn } from "@/src/lib/utils";
import { useAuth } from "./AuthProvider";
import { isAdminAccount } from "@/src/lib/accountRoles";
import { getApiUrl } from "@/src/lib/apiUrl";
import { copyTextWithFallback } from "@/src/lib/publicProfileHelpers";
import { useDialogA11y } from "@/src/lib/useDialogA11y";
import {
  buildAdminTestCampaignPayload,
  buildMailtoOutreachUrl,
  buildWhatsAppOutreachUrl,
  evaluateOutreachScheduleStatus,
  isValidOutreachEmail,
} from "@/src/lib/outreachAgentHelpers";

const SAMPLE_PROSPECT_LEADS: TraderProspectLead[] = [
  {
    id: "LEAD_YP_001",
    businessName: "Apex Plumbing & Heating Ltd",
    contactName: "Dave Miller",
    tradeCategory: "Plumbing & Heating",
    cityLocation: "Manchester",
    phone: "07700 900123",
    email: "dave@apexplumbingmcr.co.uk",
    source: "Yellow Pages",
    rating: "4.9★ (38 reviews)",
    notes: "Top Gas Safe listing in Central Manchester. 15 yrs experience.",
    isSample: true,
    status: "new",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: "LEAD_YELL_002",
    businessName: "West Midlands Electrical Solutions",
    contactName: "Sarah Jenkins",
    tradeCategory: "Electrical",
    cityLocation: "Birmingham",
    phone: "07700 900456",
    email: "info@wmelectrical.co.uk",
    source: "Yell.com",
    rating: "4.8★ (52 reviews)",
    notes: "NICEIC registered contractor. Specialises in EICR inspections and EV chargers.",
    isSample: true,
    status: "new",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: "LEAD_GMAPS_003",
    businessName: "Vanguard Roofing & Fascias",
    contactName: "Mark Robinson",
    tradeCategory: "Roofing",
    cityLocation: "London SE1",
    phone: "07700 900789",
    email: "contact@vanguardroofing.london",
    source: "Google Maps",
    rating: "5.0★ (19 reviews)",
    notes: "Flat roof specialist & emergency leak repairs.",
    isSample: true,
    status: "new",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }
];

export default function TraderOutreachAgent() {
  const { user, profile } = useAuth();
  const isAdmin = isAdminAccount(profile);
  const activeAdminUid = isAdmin ? (user?.uid || null) : null;

  // AT-OUTREACH-01: Scope all prospect outreach state strictly to active authenticated admin UID in sessionStorage
  const buildScopedKey = (suffix: string, uid: string | null) =>
    uid ? `anytrader_outreach_${uid}_${suffix}` : null;

  const readScopedSession = <T,>(suffix: string, uid: string | null, fallback: T): T => {
    const key = buildScopedKey(suffix, uid);
    if (!key || typeof sessionStorage === "undefined") return fallback;
    try {
      const saved = sessionStorage.getItem(key);
      if (saved !== null) return JSON.parse(saved) as T;
    } catch (e) {
      console.warn(`Failed to parse scoped outreach ${suffix}:`, e);
    }
    return fallback;
  };

  const defaultTargetedSchedule = () => {
    const defaultEnd = new Date();
    defaultEnd.setDate(defaultEnd.getDate() + 14);
    return {
      enabled: true,
      postcodes: ["M1", "M2", "M3", "M14", "M20", "SE1", "EC1", "B1"],
      startDate: new Date().toISOString().split("T")[0],
      endDate: defaultEnd.toISOString().split("T")[0],
      targetAudience: "all" as const,
      campaignName: "Greater Manchester & London Sector Blitz"
    };
  };

  const defaultAutopilotLogs = () => ([
    { id: "log-1", timestamp: new Date().toLocaleTimeString(), message: "🤖 Autopilot Engine initialized. Scoped to authenticated admin session.", type: "info" as const },
    { id: "log-2", timestamp: new Date().toLocaleTimeString(), message: "⚡ Server-backed outbound queue ready for audited dispatch.", type: "success" as const }
  ]);

  const [leads, setLeads] = useState<TraderProspectLead[]>(() =>
    readScopedSession("leads", activeAdminUid, [])
  );

  // Autopilot Engine State
  const [isAutopilotEnabled, setIsAutopilotEnabled] = useState<boolean>(() =>
    readScopedSession("autopilot_enabled", activeAdminUid, false)
  );

  const [autopilotLogs, setAutopilotLogs] = useState<Array<{ id: string; timestamp: string; message: string; type: "info" | "success" | "action" }>>(() =>
    readScopedSession("autopilot_logs", activeAdminUid, defaultAutopilotLogs())
  );

  const [serverQueueItems, setServerQueueItems] = useState<Array<{
    id: string;
    leadId: string;
    businessName: string;
    channel: string;
    recipient: string;
    deliveryStatus: string;
    providerNotice: string;
    createdAt: string;
  }>>([]);
  const [isRefreshingQueue, setIsRefreshingQueue] = useState(false);
  const [pendingDeleteLeadId, setPendingDeleteLeadId] = useState<string | null>(null);
  const queuedLeadIdsRef = useRef<Set<string>>(new Set());

  const [autopilotSettings, setAutopilotSettings] = useState({
    autoGeneratePacks: true,
    autoDraftCampaigns: true,
    autoFollowUpAlerts: true,
    autoAdvanceSequences: true,
  });

  // Admin Scheduled Targeted Campaign State (Postcode Area & Time Window)
  const [targetedSchedule, setTargetedSchedule] = useState<{
    enabled: boolean;
    postcodes: string[];
    startDate: string;
    endDate: string;
    targetAudience: "all" | "traders_b2b" | "homeowners_b2c";
    campaignName: string;
  }>(() => readScopedSession("targeted_schedule", activeAdminUid, defaultTargetedSchedule()));

  const [newPostcodeInput, setNewPostcodeInput] = useState("");

  // Admin Test Dispatch Modal State
  const [isAdminTestModalOpen, setIsAdminTestModalOpen] = useState(false);
  const [adminTestEmail, setAdminTestEmail] = useState("");
  const [adminTestPhone, setAdminTestPhone] = useState("");
  const [adminTestType, setAdminTestType] = useState<"trader" | "homeowner" | "both">("both");
  const [testDispatchSuccessNotice, setTestDispatchSuccessNotice] = useState<string | null>(null);

  const fetchServerQueue = useCallback(async (showToast = false) => {
    if (!isAdmin || !user) return;
    setIsRefreshingQueue(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl("/api/admin/outreach/queue?limit=30"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data?.items)) {
        setServerQueueItems(data.items);
        queuedLeadIdsRef.current = new Set(
          data.items.map((item: { leadId?: string }) => String(item.leadId || "")).filter(Boolean)
        );
        if (showToast) {
          toast.success(`Refreshed outbound queue (${data.items.length} record${data.items.length === 1 ? "" : "s"}).`);
        }
      } else if (showToast) {
        toast.error(data?.error || "Could not refresh server outbound queue.");
      }
    } catch {
      if (showToast) {
        toast.error("Failed to reach server outbound queue.");
      }
    } finally {
      setIsRefreshingQueue(false);
    }
  }, [isAdmin, user]);

  // AT-OUTREACH-01: Reload/reset outreach state cleanly whenever the authenticated admin UID changes or signs out
  useEffect(() => {
    if (!activeAdminUid || !isAdmin) {
      setLeads([]);
      setIsAutopilotEnabled(false);
      setAutopilotLogs([]);
      setServerQueueItems([]);
      queuedLeadIdsRef.current = new Set();
      setTargetedSchedule(defaultTargetedSchedule());
      return;
    }
    setLeads(readScopedSession("leads", activeAdminUid, []));
    setIsAutopilotEnabled(readScopedSession("autopilot_enabled", activeAdminUid, false));
    setAutopilotLogs(readScopedSession("autopilot_logs", activeAdminUid, defaultAutopilotLogs()));
    setTargetedSchedule(readScopedSession("targeted_schedule", activeAdminUid, defaultTargetedSchedule()));

    void fetchServerQueue(false);
  }, [activeAdminUid, isAdmin, fetchServerQueue]);

  useEffect(() => {
    const key = buildScopedKey("targeted_schedule", activeAdminUid);
    if (key && typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(key, JSON.stringify(targetedSchedule));
    }
  }, [targetedSchedule, activeAdminUid]);

  const addTargetPostcode = () => {
    if (!newPostcodeInput.trim()) return;
    const clean = newPostcodeInput.trim().toUpperCase();
    if (!targetedSchedule.postcodes.includes(clean)) {
      setTargetedSchedule(prev => ({
        ...prev,
        postcodes: [...prev.postcodes, clean]
      }));
    }
    setNewPostcodeInput("");
  };

  const removeTargetPostcode = (pcToRemove: string) => {
    setTargetedSchedule(prev => ({
      ...prev,
      postcodes: prev.postcodes.filter(p => p !== pcToRemove)
    }));
  };

  const setCampaignDurationDays = (days: number) => {
    const start = new Date();
    const end = new Date();
    end.setDate(end.getDate() + days);
    setTargetedSchedule(prev => ({
      ...prev,
      startDate: start.toISOString().split("T")[0],
      endDate: end.toISOString().split("T")[0]
    }));
  };

  const getScheduleStatus = () => evaluateOutreachScheduleStatus(targetedSchedule);

  const [isAutopilotRunningCycle, setIsAutopilotRunningCycle] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [selectedLead, setSelectedLead] = useState<TraderProspectLead | null>(null);

  // Modals state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isPasteModalOpen, setIsPasteModalOpen] = useState(false);
  const [isGeneratingPack, setIsGeneratingPack] = useState<string | null>(null);
  const [isBatchGenerating, setIsBatchGenerating] = useState(false);
  const [isParsingText, setIsParsingText] = useState(false);

  const packDialogRef = useDialogA11y(Boolean(selectedLead?.aiOutreachPack), () => setSelectedLead(null));
  const addDialogRef = useDialogA11y(isAddModalOpen, () => setIsAddModalOpen(false));
  const pasteDialogRef = useDialogA11y(isPasteModalOpen, () => setIsPasteModalOpen(false), isParsingText);
  const testDialogRef = useDialogA11y(isAdminTestModalOpen, () => setIsAdminTestModalOpen(false));

  // New lead form
  const [newLeadForm, setNewLeadForm] = useState<Partial<TraderProspectLead>>({
    businessName: "",
    contactName: "",
    tradeCategory: "Plumbing & Heating",
    cityLocation: "Manchester",
    phone: "",
    email: "",
    source: "Yellow Pages",
    rating: "",
    notes: ""
  });

  // Raw paste area
  const [rawDirectoryText, setRawDirectoryText] = useState("");
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Outreach Target Mode Tab
  const [activeOutreachTab, setActiveOutreachTab] = useState<"trader_b2b" | "homeowner_b2c">("trader_b2b");

  // Homeowner & Public Campaign Hub State
  const [homeownerCity, setHomeownerCity] = useState("Manchester / M1");
  const [homeownerCategory, setHomeownerCategory] = useState("Multi-Service Ecosystem (Trades, Pet Care, Tutoring, Babysitting, Car Detailing)");
  const [homeownerCampaign, setHomeownerCampaign] = useState<HomeownerOutreachCampaign | null>(null);
  const [isGeneratingHomeownerCampaign, setIsGeneratingHomeownerCampaign] = useState(false);

  const handleGenerateHomeownerCampaign = async () => {
    setIsGeneratingHomeownerCampaign(true);
    try {
      const campaign = await generateHomeownerOutreachPack(homeownerCity, homeownerCategory);
      setHomeownerCampaign(campaign);
    } catch (err) {
      console.error("Homeowner campaign generation error:", err);
    } finally {
      setIsGeneratingHomeownerCampaign(false);
    }
  };

  // AT-OUTREACH-01: Sync outreach state strictly to UID-scoped sessionStorage (never global localStorage)
  useEffect(() => {
    const key = buildScopedKey("leads", activeAdminUid);
    if (key && typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(key, JSON.stringify(leads));
    }
  }, [leads, activeAdminUid]);

  useEffect(() => {
    const key = buildScopedKey("autopilot_enabled", activeAdminUid);
    if (key && typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(key, JSON.stringify(isAutopilotEnabled));
    }
  }, [isAutopilotEnabled, activeAdminUid]);

  useEffect(() => {
    const key = buildScopedKey("autopilot_logs", activeAdminUid);
    if (key && typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(key, JSON.stringify(autopilotLogs.slice(0, 30)));
    }
  }, [autopilotLogs, activeAdminUid]);

  const addAutopilotLog = (message: string, type: "info" | "success" | "action" = "info") => {
    setAutopilotLogs(prev => [
      { id: `log-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`, timestamp: new Date().toLocaleTimeString(), message, type },
      ...prev
    ].slice(0, 50));
  };

  // Autopilot Autonomous Background Cycle
  const runAutopilotCycle = async () => {
    if (!isAdmin || isAutopilotRunningCycle) return;
    setIsAutopilotRunningCycle(true);

    try {
      // Check Admin Targeted Schedule Window
      if (targetedSchedule.enabled) {
        const scheduleStatus = getScheduleStatus();
        if (scheduleStatus.status === "expired") {
          addAutopilotLog(`⏰ Autopilot Notice: Admin Scheduled Campaign "${targetedSchedule.campaignName}" expired on ${targetedSchedule.endDate}. Update campaign period in settings to resume targeted outreach.`, "info");
          return;
        } else if (scheduleStatus.status === "scheduled") {
          addAutopilotLog(`⏰ Autopilot Notice: Admin Scheduled Campaign "${targetedSchedule.campaignName}" is set for future start on ${targetedSchedule.startDate}. Standby mode active.`, "info");
          return;
        }
      }

      // 1. Auto-generate AI Outreach Packs for unprocessed leads matching schedule filter
      const pendingLeads = leads.filter(l => {
        if (l.aiOutreachPack) return false;
        if (!autopilotSettings.autoGeneratePacks) return false;
        if (targetedSchedule.enabled) {
          const textUpper = `${l.cityLocation} ${l.notes || ""}`.toUpperCase();
          const targetPostcodes = targetedSchedule.postcodes || [];
          const matchesPostcode = targetPostcodes.length === 0 || targetPostcodes.some(pc => textUpper.includes(pc.toUpperCase()));
          return matchesPostcode;
        }
        return true;
      });

      if (pendingLeads.length > 0) {
        const leadToProcess = pendingLeads[0];
        addAutopilotLog(`🤖 Autopilot [${targetedSchedule.enabled ? targetedSchedule.campaignName : "Global"}]: Generating pitch pack for "${leadToProcess.businessName}" in ${leadToProcess.cityLocation}...`, "action");

        const pack = await generateTraderOutreachPack(leadToProcess);

        setLeads(prev => prev.map(l => l.id === leadToProcess.id ? {
          ...l,
          status: autopilotSettings.autoDraftCampaigns ? "campaign_drafted" : l.status,
          aiOutreachPack: pack,
          updatedAt: new Date().toISOString()
        } : l));

        addAutopilotLog(`⚡ Autopilot: AI Outreach Pack ready for "${leadToProcess.businessName}". Email & WhatsApp pitches prepared.`, "success");
      } else {
        const allUnprocessed = leads.filter(l => !l.aiOutreachPack);
        if (allUnprocessed.length > 0 && targetedSchedule.enabled) {
          addAutopilotLog(`📍 Autopilot Target Filter: ${allUnprocessed.length} pending lead(s) fall outside active target postcodes [${targetedSchedule.postcodes.join(", ")}].`, "info");
        } else if (autopilotSettings.autoFollowUpAlerts && user) {
          // AT-OUTREACH-02: Persist outbound dispatch into durable server queue with honest delivery status.
          // Strictly skip sample leads and leads already queued in this session/queue to prevent duplicate re-enqueue loops.
          const queuedIds = new Set([
            ...queuedLeadIdsRef.current,
            ...serverQueueItems.map(item => item.leadId),
          ]);
          const eligibleDraftedLeads = leads.filter(
            l =>
              l.status === "campaign_drafted" &&
              !l.isSample &&
              !queuedIds.has(l.id) &&
              (isValidOutreachEmail(l.email) || Boolean(buildWhatsAppOutreachUrl(l.phone, "")))
          );

          if (eligibleDraftedLeads.length > 0) {
            const candidate = eligibleDraftedLeads[0];
            const idToken = await user.getIdToken();
            const useEmail = isValidOutreachEmail(candidate.email);
            const channel = useEmail ? "email" : "whatsapp";
            const recipient = useEmail ? String(candidate.email).trim() : String(candidate.phone).trim();
            const body =
              (useEmail ? candidate.aiOutreachPack?.emailBody : candidate.aiOutreachPack?.whatsappMessage) ||
              candidate.aiOutreachPack?.emailBody ||
              candidate.aiOutreachPack?.whatsappMessage ||
              `Outreach draft for ${candidate.businessName}`;

            const queueRes = await fetch(getApiUrl("/api/admin/outreach/enqueue"), {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({
                leadId: candidate.id,
                businessName: candidate.businessName,
                channel,
                recipient,
                subject: candidate.aiOutreachPack?.emailSubject || `AnyTrader Invite — ${candidate.businessName}`,
                body,
                campaignName: targetedSchedule.campaignName,
              }),
            });
            const queueData = await queueRes.json().catch(() => ({}));
            if (queueRes.ok && queueData?.record) {
              queuedLeadIdsRef.current.add(candidate.id);
              setServerQueueItems((prev) => {
                const filtered = prev.filter((item) => item.id !== queueData.record.id);
                return [queueData.record, ...filtered].slice(0, 50);
              });
              addAutopilotLog(
                `📩 Server Queue [${queueData.record.deliveryStatus}${queueData.record.deduplicated ? " • deduplicated" : ""}]: "${candidate.businessName}" (${channel}) — ${queueData.record.providerNotice}`,
                queueData.record.deliveryStatus === "queued" ? "success" : "info"
              );
            } else {
              addAutopilotLog(
                `⚠️ Outbound queue rejected dispatch for "${candidate.businessName}": ${queueData?.error || "Server unavailable"}`,
                "info"
              );
            }
          }
        }
      }
    } catch (err) {
      console.warn("Autopilot cycle warning:", err);
    } finally {
      setIsAutopilotRunningCycle(false);
    }
  };

  // Autonomous Interval Effect (runs every 15 seconds if Autopilot is enabled for an admin)
  useEffect(() => {
    if (!isAdmin || !isAutopilotEnabled) return;

    const interval = setInterval(() => {
      void runAutopilotCycle();
    }, 15000);

    return () => clearInterval(interval);
  }, [isAdmin, isAutopilotEnabled, leads, autopilotSettings, serverQueueItems]);

  const handleCopy = async (text: string, label: string) => {
    const ok = await copyTextWithFallback(text);
    if (ok) {
      setCopiedField(label);
      toast.success("Copied to clipboard.");
      setTimeout(() => setCopiedField(null), 2500);
    } else {
      toast.error("Could not copy automatically — please select and copy manually.");
    }
  };

  const handleLoadSampleLeads = () => {
    setLeads(prev => {
      const existingIds = new Set(prev.map(l => l.id));
      const toAdd = SAMPLE_PROSPECT_LEADS.filter(s => !existingIds.has(s.id)).map(s => ({
        ...s,
        isSample: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }));
      if (toAdd.length === 0) {
        toast.info("Sample prospect leads are already loaded.");
        return prev;
      }
      toast.success(`Loaded ${toAdd.length} sample lead${toAdd.length === 1 ? "" : "s"} (excluded from live server outbound queue).`);
      return [...toAdd, ...prev];
    });
  };

  const handleCreateLead = (e: React.FormEvent) => {
    e.preventDefault();
    const businessName = String(newLeadForm.businessName || "").trim();
    const phone = String(newLeadForm.phone || "").trim();
    const email = String(newLeadForm.email || "").trim();

    if (!businessName || (!phone && !email)) {
      toast.error("Please provide a Business Name and at least a Phone number or Email address.");
      return;
    }
    if (email && !isValidOutreachEmail(email)) {
      toast.error("Please enter a valid email address.");
      return;
    }

    const created: TraderProspectLead = {
      id: `LEAD_${Date.now()}`,
      businessName,
      contactName: String(newLeadForm.contactName || "").trim(),
      tradeCategory: newLeadForm.tradeCategory || "General Trade",
      cityLocation: String(newLeadForm.cityLocation || "UK").trim(),
      phone,
      email,
      source: (newLeadForm.source as TraderProspectLead["source"]) || "Yellow Pages",
      rating: String(newLeadForm.rating || "").trim(),
      notes: String(newLeadForm.notes || "").trim(),
      status: "new",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    setLeads(prev => [created, ...prev]);
    setIsAddModalOpen(false);
    toast.success(`Added prospect "${created.businessName}".`);
    setNewLeadForm({
      businessName: "",
      contactName: "",
      tradeCategory: "Plumbing & Heating",
      cityLocation: "Manchester",
      phone: "",
      email: "",
      source: "Yellow Pages",
      rating: "",
      notes: ""
    });
  };

  const handleParseDirectoryText = async () => {
    if (!rawDirectoryText.trim()) return;
    setIsParsingText(true);
    try {
      const parsed = await parseUnstructuredTraderText(rawDirectoryText, "Yellow Pages");
      if (parsed.length > 0) {
        const fullLeads: TraderProspectLead[] = parsed.map((p, idx) => ({
          id: p.id || `LEAD_PARSE_${Date.now()}_${idx}`,
          businessName: p.businessName || "Directory Business",
          contactName: p.contactName || "",
          tradeCategory: p.tradeCategory || "General Trade",
          cityLocation: p.cityLocation || "UK",
          phone: p.phone || "",
          email: p.email || "",
          source: (p.source as TraderProspectLead["source"]) || "Yellow Pages",
          rating: p.rating || "",
          notes: p.notes || "",
          status: "new",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }));

        setLeads(prev => [...fullLeads, ...prev]);
        setIsPasteModalOpen(false);
        setRawDirectoryText("");
        toast.success(`Imported ${fullLeads.length} prospect${fullLeads.length === 1 ? "" : "s"} from directory text.`);
      } else {
        toast.error("Could not extract leads from that text. Check the format and try again.");
      }
    } catch (err) {
      console.error("Error parsing directory text:", err);
      toast.error("Failed to parse directory listings.");
    } finally {
      setIsParsingText(false);
    }
  };

  const handleGeneratePackForLead = async (lead: TraderProspectLead) => {
    setIsGeneratingPack(lead.id);
    try {
      const pack = await generateTraderOutreachPack(lead);
      const updated: TraderProspectLead = {
        ...lead,
        status: lead.status === "new" ? "campaign_drafted" : lead.status,
        aiOutreachPack: pack,
        updatedAt: new Date().toISOString()
      };

      setLeads(prev => prev.map(l => l.id === lead.id ? updated : l));
      setSelectedLead(updated);
      toast.success(`Outreach pack generated for ${lead.businessName}.`);
    } catch (err) {
      console.error("Failed to generate outreach pack:", err);
      toast.error("Error generating outreach campaign pack.");
    } finally {
      setIsGeneratingPack(null);
    }
  };

  const handleBatchGeneratePacks = async () => {
    const ungenerated = leads.filter(l => !l.aiOutreachPack);
    if (ungenerated.length === 0) {
      toast.info(leads.length === 0 ? "Add or import leads first." : "All leads already have AI Outreach Packs generated.");
      return;
    }

    setIsBatchGenerating(true);
    let generatedCount = 0;
    for (const lead of ungenerated) {
      try {
        const pack = await generateTraderOutreachPack(lead);
        setLeads(prev => prev.map(l => l.id === lead.id ? {
          ...l,
          status: l.status === "new" ? "campaign_drafted" : l.status,
          aiOutreachPack: pack,
          updatedAt: new Date().toISOString()
        } : l));
        generatedCount += 1;
      } catch (e) {
        console.warn(`Failed batch pack for ${lead.businessName}:`, e);
      }
    }
    setIsBatchGenerating(false);
    toast.success(`Generated ${generatedCount} outreach pack${generatedCount === 1 ? "" : "s"}.`);
  };

  const handleUpdateStatus = (leadId: string, newStatus: TraderProspectLead["status"]) => {
    setLeads(prev => prev.map(l => l.id === leadId ? {
      ...l,
      status: newStatus,
      updatedAt: new Date().toISOString()
    } : l));
    if (selectedLead && selectedLead.id === leadId) {
      setSelectedLead(prev => prev ? { ...prev, status: newStatus } : null);
    }
  };

  const handleConfirmDeleteLead = (leadId: string) => {
    setLeads(prev => prev.filter(l => l.id !== leadId));
    if (selectedLead?.id === leadId) setSelectedLead(null);
    setPendingDeleteLeadId(null);
    toast.success("Prospect removed.");
  };

  // Filtered list
  const filteredLeads = leads.filter(l => {
    const q = searchQuery.toLowerCase();
    const matchesSearch =
      l.businessName.toLowerCase().includes(q) ||
      (l.contactName && l.contactName.toLowerCase().includes(q)) ||
      l.tradeCategory.toLowerCase().includes(q) ||
      l.cityLocation.toLowerCase().includes(q) ||
      l.phone.includes(searchQuery);

    const matchesStatus = statusFilter === "all" || l.status === statusFilter;
    const matchesSource = sourceFilter === "all" || l.source === sourceFilter;

    return matchesSearch && matchesStatus && matchesSource;
  });

  // KPI calculations
  const totalLeads = leads.length;
  const packsGenerated = leads.filter(l => !!l.aiOutreachPack).length;
  const contactedCount = leads.filter(l => ["contacted_whatsapp", "contacted_email", "followed_up", "onboarded"].includes(l.status)).length;
  const onboardedCount = leads.filter(l => l.status === "onboarded").length;
  const conversionRate = contactedCount > 0 ? ((onboardedCount / contactedCount) * 100).toFixed(1) : "0.0";

  if (!isAdmin) {
    return (
      <div className="max-w-xl mx-auto my-8 bg-white rounded-2xl border border-black p-6 shadow-sm space-y-3 text-black">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-slate-100 border border-black flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5 text-black" />
          </div>
          <div>
            <h2 className="text-base font-black text-black">Administrator Access Required</h2>
            <p className="text-xs text-black/80">
              The AnyTrader Outreach &amp; Growth Console is restricted to authorized platform administrators.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const testCampaignPayload = buildAdminTestCampaignPayload({
    testType: adminTestType,
    campaignName: targetedSchedule.campaignName,
    postcodes: targetedSchedule.postcodes,
  });
  const adminTestMailtoUrl = buildMailtoOutreachUrl(
    adminTestEmail,
    testCampaignPayload.emailSubject,
    testCampaignPayload.emailBody
  );
  const adminTestWhatsAppUrl = buildWhatsAppOutreachUrl(
    adminTestPhone,
    testCampaignPayload.whatsappText
  );

  return (
    <div className="space-y-6">
      {/* Mode Switcher Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 p-1.5 bg-slate-100 rounded-2xl border border-black max-w-fit">
        <button
          onClick={() => setActiveOutreachTab("trader_b2b")}
          className={cn(
            "px-5 py-2.5 rounded-xl text-xs font-black transition-all flex items-center gap-2 cursor-pointer",
            activeOutreachTab === "trader_b2b"
              ? "bg-slate-900 text-white shadow-md border border-black"
              : "text-slate-600 hover:text-slate-900 hover:bg-slate-200/60"
          )}
        >
          <Bot className="w-4 h-4 text-indigo-400" />
          <span>Trader B2B Onboarding Agent</span>
        </button>

        <button
          onClick={() => {
            setActiveOutreachTab("homeowner_b2c");
            if (!homeownerCampaign) {
              handleGenerateHomeownerCampaign();
            }
          }}
          className={cn(
            "px-5 py-2.5 rounded-xl text-xs font-black transition-all flex items-center gap-2 cursor-pointer",
            activeOutreachTab === "homeowner_b2c"
              ? "bg-slate-900 text-white shadow-md border border-black"
              : "text-slate-600 hover:text-slate-900 hover:bg-slate-200/60"
          )}
        >
          <Building2 className="w-4 h-4 text-emerald-400" />
          <span>Homeowner & Public Onboarding Hub</span>
        </button>
      </div>

      {activeOutreachTab === "homeowner_b2c" ? (
        /* 🏡 HOMEOWNER & PUBLIC ONBOARDING CAMPAIGN HUB */
        <div className="space-y-6">
          {/* Header */}
          <div className="bg-slate-900 text-white rounded-3xl p-6 md:p-8 border border-black shadow-xl space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-emerald-300 text-xs font-bold">
                  <Building2 className="w-4 h-4 text-emerald-400" />
                  <span>Public & Homeowner Growth Engine</span>
                </div>
                <h2 className="text-2xl md:text-3xl font-black text-white">
                  Homeowner & Public Onboarding Campaign Hub
                </h2>
                <p className="text-xs md:text-sm text-slate-300 max-w-3xl leading-relaxed">
                  Engage homeowners, landlords, and the general public legally and ethically under PECR/GDPR laws using hyper-local community posts, Property Digital Twin invitations, £20 voucher referral campaigns, and local print flyers.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={handleGenerateHomeownerCampaign}
                  disabled={isGeneratingHomeownerCampaign}
                  className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white px-5 py-2.5 rounded-xl text-xs font-bold transition-all shadow-md flex items-center gap-2 cursor-pointer"
                >
                  <RefreshCw className={cn("w-4 h-4", isGeneratingHomeownerCampaign && "animate-spin")} />
                  <span>{isGeneratingHomeownerCampaign ? "Generating AI Campaign..." : "Re-Generate Campaign"}</span>
                </button>
              </div>
            </div>

            {/* Target Selectors */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-800">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-300">Target Location / Postcode District</label>
                <input
                  type="text"
                  value={homeownerCity}
                  onChange={e => setHomeownerCity(e.target.value)}
                  placeholder="e.g. Manchester / M1 or London SE1"
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2 text-xs font-bold text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-300">Focus Onboarding Angle</label>
                <select
                  value={homeownerCategory}
                  onChange={e => setHomeownerCategory(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2 text-xs font-bold text-white focus:outline-none focus:border-emerald-500"
                >
                  <option value="Multi-Service Ecosystem (Trades, Pet Care, Tutoring, Babysitting, Car Detailing)">🌟 All Services (Fair Mix: Trades, Pet Care, Tutoring, Babysitting, Detailing)</option>
                  <option value="Pet Sitting, Dog Walking & Animal Care">🐶 Pet Sitting, Dog Walking & Animal Care</option>
                  <option value="Academic Tutoring & Private Education">📚 Academic Tutoring & Private Education</option>
                  <option value="Babysitting & Childcare Services">👶 Babysitting & Childcare Services</option>
                  <option value="Mobile Car Detailing & Valeting">🚗 Mobile Car Detailing & Valeting</option>
                  <option value="On-Demand Courier & Bulky Goods Delivery">📦 On-Demand Courier & Bulky Goods Delivery</option>
                  <option value="General Labour, Trade Mates & Site Helpers">🔨 General Labour, Trade Mates & Site Helpers</option>
                  <option value="Home Repairs & Property Passports">🛠️ Home Repairs & Property Passports</option>
                  <option value="Boiler Servicing & Gas Safety CP12">🔥 Boiler Servicing & Gas Safety CP12</option>
                  <option value="Emergency Electrical & Plumbing">⚡ Emergency Electrical & Plumbing</option>
                  <option value="Specialist Domestic & Deep Cleaning">🧹 Specialist Domestic & Deep Cleaning</option>
                </select>
              </div>
            </div>
          </div>

          {/* GDPR Compliance Guarantee Banner */}
          <div className="bg-emerald-950/80 border border-emerald-500/40 rounded-2xl p-4 text-white flex items-start gap-3 shadow-sm">
            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-xs font-black text-emerald-300 uppercase tracking-wider">UK PECR & GDPR B2C Compliance Protected</p>
              <p className="text-[11px] text-emerald-100 leading-relaxed">
                Homeowners and the general public are protected from unsolicited cold calls and SMS under Privacy and Electronic Communications Regulations (PECR). Our B2C campaign engine focuses strictly on inbound community recommendation channels (Nextdoor, Facebook groups), opt-in Property Passport digital invites, and peer-to-peer £20 neighbor referral links.
              </p>
            </div>
          </div>

          {/* Generated Campaign Content */}
          {homeownerCampaign && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Card 1: Nextdoor & Community Group Post */}
              <div className="bg-white rounded-3xl border border-black p-6 space-y-4 shadow-md">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="w-5 h-5 text-indigo-600" />
                    <h3 className="font-black text-slate-900 text-sm">Nextdoor & Facebook Community Group Post</h3>
                  </div>
                  <button
                    onClick={() => handleCopy(`${homeownerCampaign.nextdoorCommunityPost.title}\n\n${homeownerCampaign.nextdoorCommunityPost.body}\n\n${homeownerCampaign.nextdoorCommunityPost.callToAction}`, "nextdoor")}
                    className="text-xs font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 cursor-pointer"
                  >
                    {copiedField === "nextdoor" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedField === "nextdoor" ? "Copied!" : "Copy Post"}</span>
                  </button>
                </div>

                <div className="space-y-3 text-xs">
                  <div>
                    <span className="font-extrabold text-slate-400 uppercase text-[10px]">Headline / Title</span>
                    <p className="font-bold text-slate-900 text-xs mt-0.5">{homeownerCampaign.nextdoorCommunityPost.title}</p>
                  </div>
                  <div>
                    <span className="font-extrabold text-slate-400 uppercase text-[10px]">Body Content</span>
                    <p className="text-slate-700 leading-relaxed bg-slate-50 p-3 rounded-xl border border-slate-200 mt-0.5 whitespace-pre-wrap">{homeownerCampaign.nextdoorCommunityPost.body}</p>
                  </div>
                  <div className="bg-indigo-50 p-3 rounded-xl border border-indigo-100">
                    <span className="font-extrabold text-indigo-900 uppercase text-[10px]">Call To Action</span>
                    <p className="font-bold text-indigo-900 text-xs mt-0.5">{homeownerCampaign.nextdoorCommunityPost.callToAction}</p>
                  </div>
                </div>
              </div>

              {/* Card 2: Property Passport Digital Twin Invitation */}
              <div className="bg-white rounded-3xl border border-black p-6 space-y-4 shadow-md">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2">
                    <FileText className="w-5 h-5 text-emerald-600" />
                    <h3 className="font-black text-slate-900 text-sm">Property Passport Digital Twin Letter / Email</h3>
                  </div>
                  <button
                    onClick={() => handleCopy(`${homeownerCampaign.propertyPassportInvite.headline}\n\n${homeownerCampaign.propertyPassportInvite.emailOrLetterBody}`, "passport_invite")}
                    className="text-xs font-bold text-emerald-600 hover:text-emerald-800 flex items-center gap-1 cursor-pointer"
                  >
                    {copiedField === "passport_invite" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedField === "passport_invite" ? "Copied!" : "Copy Letter"}</span>
                  </button>
                </div>

                <div className="space-y-3 text-xs">
                  <div>
                    <span className="font-extrabold text-slate-400 uppercase text-[10px]">Invite Headline</span>
                    <p className="font-bold text-slate-900 text-xs mt-0.5">{homeownerCampaign.propertyPassportInvite.headline}</p>
                  </div>
                  <div>
                    <span className="font-extrabold text-slate-400 uppercase text-[10px]">Message Body</span>
                    <p className="text-slate-700 leading-relaxed bg-slate-50 p-3 rounded-xl border border-slate-200 mt-0.5 whitespace-pre-wrap">{homeownerCampaign.propertyPassportInvite.emailOrLetterBody}</p>
                  </div>
                  <div className="space-y-1">
                    <span className="font-extrabold text-slate-400 uppercase text-[10px]">Homeowner Key Benefits</span>
                    <div className="space-y-1">
                      {homeownerCampaign.propertyPassportInvite.valuePoints.map((pt, i) => (
                        <div key={i} className="flex items-center gap-2 text-slate-700 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>{pt}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Card 3: £20 Neighbor Voucher Referral Campaign */}
              <div className="bg-white rounded-3xl border border-black p-6 space-y-4 shadow-md">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2">
                    <Zap className="w-5 h-5 text-amber-500 fill-amber-500" />
                    <h3 className="font-black text-slate-900 text-sm">£20 Neighbor Voucher Referral Campaign</h3>
                  </div>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(homeownerCampaign.voucherReferralCampaign.shareableWhatsAppText)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-bold text-emerald-600 hover:text-emerald-800 flex items-center gap-1 cursor-pointer bg-emerald-50 px-3 py-1 rounded-xl border border-emerald-200"
                  >
                    <Send className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Share on WhatsApp</span>
                  </a>
                </div>

                <div className="space-y-3 text-xs">
                  <div className="bg-amber-50 border border-amber-200 p-3 rounded-xl">
                    <span className="font-black text-amber-900 uppercase text-[10px]">Referral Headline</span>
                    <p className="font-black text-amber-950 text-sm mt-0.5">{homeownerCampaign.voucherReferralCampaign.headline}</p>
                  </div>
                  <div>
                    <span className="font-extrabold text-slate-400 uppercase text-[10px]">Shareable Neighbor WhatsApp Message</span>
                    <p className="text-slate-800 font-medium bg-slate-50 p-3 rounded-xl border border-slate-200 mt-0.5">{homeownerCampaign.voucherReferralCampaign.shareableWhatsAppText}</p>
                  </div>

                  {/* Early-Stage Launch Unit Economics & Funding Breakdown */}
                  <div className="bg-indigo-50/90 border border-indigo-200/90 p-3.5 rounded-2xl space-y-2 text-[11px]">
                    <div className="flex items-center gap-1.5 text-indigo-950 font-black">
                      <Zap className="w-3.5 h-3.5 text-indigo-600 fill-indigo-600 shrink-0" />
                      <span>Early Launch Funding Strategy (Unit Economics):</span>
                    </div>
                    <ul className="space-y-1 text-indigo-900 font-medium list-disc list-inside pl-0.5 leading-relaxed">
                      <li><strong className="font-extrabold text-indigo-950">Minimum Order Threshold (£80–£100):</strong> Credit is applied as an in-app discount on completed jobs (£80+), so cash never leaves the platform.</li>
                      <li><strong className="font-extrabold text-indigo-950">Marketplace Commission Offsetting:</strong> Platform transaction fees on completed jobs cover 50–100% of the voucher value.</li>
                      <li><strong className="font-extrabold text-indigo-950">Trader Customer Acquisition Co-Op:</strong> Onboarded service pros absorb £10 of the discount in exchange for direct client acquisition without paying Checkatrade/Yell lead costs.</li>
                      <li><strong className="font-extrabold text-indigo-950">Zero Fraud Escrow Trigger:</strong> Credits unlock strictly after Stripe Escrow job sign-off and payment completion.</li>
                    </ul>
                  </div>
                </div>
              </div>

              {/* Card 4: Door-to-Door Print Flyer Copy */}
              <div className="bg-white rounded-3xl border border-black p-6 space-y-4 shadow-md">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2">
                    <FileText className="w-5 h-5 text-slate-800" />
                    <h3 className="font-black text-slate-900 text-sm">Local Print Door Flyer Copy</h3>
                  </div>
                  <button
                    onClick={() => handleCopy(`${homeownerCampaign.localPrintFlyerCopy.frontHeadline}\n\nKey Highlights:\n${homeownerCampaign.localPrintFlyerCopy.backDetails.join("\n")}\n\n${homeownerCampaign.localPrintFlyerCopy.footerDisclaimer}`, "flyer")}
                    className="text-xs font-bold text-slate-700 hover:text-slate-900 flex items-center gap-1 cursor-pointer"
                  >
                    {copiedField === "flyer" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedField === "flyer" ? "Copied!" : "Copy Flyer"}</span>
                  </button>
                </div>

                <div className="space-y-3 text-xs">
                  <div className="bg-slate-900 text-white p-3.5 rounded-2xl border border-black">
                    <span className="font-extrabold text-amber-400 uppercase text-[10px]">Front Side Headline</span>
                    <p className="font-black text-white text-xs mt-0.5">{homeownerCampaign.localPrintFlyerCopy.frontHeadline}</p>
                  </div>
                  <div className="space-y-1">
                    <span className="font-extrabold text-slate-400 uppercase text-[10px]">Back Side Bullet Points</span>
                    <div className="space-y-1">
                      {homeownerCampaign.localPrintFlyerCopy.backDetails.map((detail, idx) => (
                        <p key={idx} className="bg-slate-50 p-2 rounded-lg border border-slate-200 text-slate-700 font-medium text-[11px]">{detail}</p>
                      ))}
                    </div>
                  </div>
                  <p className="text-[10px] text-slate-500 italic text-center pt-2 border-t border-slate-100">{homeownerCampaign.localPrintFlyerCopy.footerDisclaimer}</p>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* 🛠️ TRADER B2B ONBOARDING & DIRECTORY PROSPECTING TAB */
        <>
      {/* Header Banner */}
      <div className="bg-slate-900 text-white rounded-3xl p-6 md:p-8 border border-black shadow-xl relative overflow-hidden">
        <div className="absolute -right-10 -bottom-10 w-64 h-64 bg-indigo-600/20 rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 text-xs font-bold">
              <Bot className="w-4 h-4 text-indigo-400" />
              <span>Directory Outreach & Onboarding Agent</span>
            </div>
            <h2 className="text-2xl md:text-3xl font-black tracking-tight text-white">
              Yellow Pages & Directory Trader Prospecting
            </h2>
            <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
              Import local trader contact details directly from Yellow Pages, Yell, or Google Maps. Our AI agent crafts tailored pitches (Email, WhatsApp, Cold Call Scripts) and tracks onboarding conversions with £0 upfront lead fees & £0 monthly listing costs (15% PAYG success fee on completed jobs, reduced to 3-10% on Pro tiers).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleLoadSampleLeads}
              className="bg-slate-800 hover:bg-slate-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-md active:scale-95 transition-all inline-flex items-center gap-2 border border-white/20 cursor-pointer"
            >
              <Sparkles className="w-4 h-4 text-amber-300" />
              <span>Load 3 Sample Leads</span>
            </button>
            <button
              type="button"
              onClick={() => setIsPasteModalOpen(true)}
              className="bg-indigo-600 hover:bg-indigo-500 text-white px-5 py-2.5 rounded-xl text-xs font-bold shadow-md hover:shadow-indigo-500/20 active:scale-95 transition-all inline-flex items-center gap-2 border border-white/20 cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>Paste Yellow Pages Text</span>
            </button>
            <button
              type="button"
              onClick={() => setIsAddModalOpen(true)}
              className="bg-white text-black hover:bg-slate-100 px-5 py-2.5 rounded-xl text-xs font-bold shadow-md active:scale-95 transition-all inline-flex items-center gap-2 border border-black cursor-pointer"
            >
              <Plus className="w-4 h-4 text-black" />
              <span>Add Single Lead</span>
            </button>
          </div>
        </div>

        {/* Stats Strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-6 pt-6 border-t border-slate-800">
          <div className="bg-slate-800/60 rounded-2xl p-3.5 border border-slate-700/60">
            <p className="text-xs text-slate-400 font-medium">Total Prospects</p>
            <p className="text-xl font-black text-white mt-0.5">{totalLeads}</p>
          </div>
          <div className="bg-slate-800/60 rounded-2xl p-3.5 border border-slate-700/60">
            <p className="text-xs text-indigo-400 font-medium">AI Packs Ready</p>
            <p className="text-xl font-black text-indigo-300 mt-0.5">{packsGenerated} / {totalLeads}</p>
          </div>
          <div className="bg-slate-800/60 rounded-2xl p-3.5 border border-slate-700/60">
            <p className="text-xs text-blue-400 font-medium">Contacted Leads</p>
            <p className="text-xl font-black text-blue-300 mt-0.5">{contactedCount}</p>
          </div>
          <div className="bg-slate-800/60 rounded-2xl p-3.5 border border-slate-700/60">
            <p className="text-xs text-emerald-400 font-medium">Onboarded (Joined)</p>
            <div className="flex items-baseline gap-2 mt-0.5">
              <span className="text-xl font-black text-emerald-300">{onboardedCount}</span>
              <span className="text-xs text-emerald-400 font-bold">({conversionRate}%)</span>
            </div>
          </div>
        </div>
      </div>

      {/* Autopilot Engine Control Panel */}
      <div className="bg-slate-900 border border-black rounded-3xl p-6 text-white shadow-xl space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className={cn(
              "w-10 h-10 rounded-2xl flex items-center justify-center border transition-all",
              isAutopilotEnabled ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.3)]" : "bg-slate-800 border-slate-700 text-slate-400"
            )}>
              <Bot className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-black tracking-tight text-white">Autopilot Autonomous Agent Mode</h3>
                <span className={cn(
                  "px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider flex items-center gap-1.5",
                  isAutopilotEnabled ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40" : "bg-slate-800 text-slate-400 border border-slate-700"
                )}>
                  {isAutopilotEnabled ? (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                      Independent & Active
                    </>
                  ) : (
                    "Paused"
                  )}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                When enabled, the AI Agent operates independently in the background: scanning directory listings, generating outreach packs, drafting WhatsApp/Email pitches, and tracking conversion sequences automatically.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 self-end md:self-center">
            <button
              onClick={runAutopilotCycle}
              disabled={isAutopilotRunningCycle}
              className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer shadow-md"
            >
              <RefreshCw className={cn("w-3.5 h-3.5", isAutopilotRunningCycle && "animate-spin")} />
              <span>{isAutopilotRunningCycle ? "Running Cycle..." : "Run Autopilot Cycle Now"}</span>
            </button>

            <button
              onClick={() => setIsAutopilotEnabled(!isAutopilotEnabled)}
              className={cn(
                "px-5 py-2 rounded-xl text-xs font-black transition-all cursor-pointer border shadow-md flex items-center gap-2",
                isAutopilotEnabled 
                  ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/50 hover:bg-emerald-500/30" 
                  : "bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700"
              )}
            >
              <Zap className={cn("w-4 h-4", isAutopilotEnabled ? "text-emerald-400 fill-emerald-400" : "text-slate-400")} />
              <span>{isAutopilotEnabled ? "Autopilot ON" : "Enable Autopilot"}</span>
            </button>
          </div>
        </div>

        {/* Autopilot Rules Configuration */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-slate-800/80 rounded-2xl p-3.5 border border-slate-700/80 flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-white flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                Auto-Generate AI Packs
              </p>
              <p className="text-[11px] text-slate-400 mt-1">Crafts Email, WhatsApp & Cold Call scripts immediately upon lead import.</p>
            </div>
            <input
              type="checkbox"
              checked={autopilotSettings.autoGeneratePacks}
              onChange={e => setAutopilotSettings(s => ({ ...s, autoGeneratePacks: e.target.checked }))}
              className="mt-1 w-4 h-4 accent-indigo-500 cursor-pointer"
            />
          </div>

          <div className="bg-slate-800/80 rounded-2xl p-3.5 border border-slate-700/80 flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-white flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-emerald-400" />
                Auto-Draft Campaigns
              </p>
              <p className="text-[11px] text-slate-400 mt-1">Transitions new leads to "Campaign Drafted" once pitches are ready.</p>
            </div>
            <input
              type="checkbox"
              checked={autopilotSettings.autoDraftCampaigns}
              onChange={e => setAutopilotSettings(s => ({ ...s, autoDraftCampaigns: e.target.checked }))}
              className="mt-1 w-4 h-4 accent-emerald-500 cursor-pointer"
            />
          </div>

          <div className="bg-slate-800/80 rounded-2xl p-3.5 border border-slate-700/80 flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-white flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-blue-400" />
                Auto-Follow Up Alerts
              </p>
              <p className="text-[11px] text-slate-400 mt-1">Schedules automated 48-hour re-engagement notifications for contacts.</p>
            </div>
            <input
              type="checkbox"
              checked={autopilotSettings.autoFollowUpAlerts}
              onChange={e => setAutopilotSettings(s => ({ ...s, autoFollowUpAlerts: e.target.checked }))}
              className="mt-1 w-4 h-4 accent-blue-500 cursor-pointer"
            />
          </div>

          <div className="bg-slate-800/80 rounded-2xl p-3.5 border border-slate-700/80 flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-white flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-amber-400" />
                Auto-Advance Sequences
              </p>
              <p className="text-[11px] text-slate-400 mt-1">Monitors trader responses & auto-flags onboarded accounts.</p>
            </div>
            <input
              type="checkbox"
              checked={autopilotSettings.autoAdvanceSequences}
              onChange={e => setAutopilotSettings(s => ({ ...s, autoAdvanceSequences: e.target.checked }))}
              className="mt-1 w-4 h-4 accent-amber-500 cursor-pointer"
            />
          </div>
        </div>

        {/* 📍 ADMIN TARGETED CAMPAIGN SCHEDULER (POSTCODE AREA & TIME PERIOD) */}
        <div className="bg-slate-800/90 border border-slate-700 rounded-2xl p-4 md:p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-700/80">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-indigo-400 shrink-0">
                <Target className="w-4 h-4" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-sm font-black text-white">Admin Scheduled Targeted Campaign Settings</h4>
                  <span className={cn("px-2.5 py-0.5 rounded-md text-[10px] font-extrabold border", getScheduleStatus().color)}>
                    {getScheduleStatus().label}
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  Restrict autonomous outreach to specific UK postcode districts and set active campaign start & expiry date limits.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={() => setIsAdminTestModalOpen(true)}
                className="bg-indigo-600 hover:bg-indigo-500 text-white px-3.5 py-1.5 rounded-xl text-xs font-black transition-all flex items-center gap-1.5 shadow-sm border border-indigo-400/40 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5 text-indigo-200" />
                <span>Send Test Campaign (Email / WhatsApp)</span>
              </button>

              <label className="text-xs font-bold text-slate-300 flex items-center gap-2 cursor-pointer bg-slate-900 px-3 py-1.5 rounded-xl border border-slate-700">
                <span>Active Schedule Filtering</span>
                <input
                  type="checkbox"
                  checked={targetedSchedule.enabled}
                  onChange={e => setTargetedSchedule(s => ({ ...s, enabled: e.target.checked }))}
                  className="w-4 h-4 accent-indigo-500 cursor-pointer"
                />
              </label>
            </div>
          </div>

          {targetedSchedule.enabled && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 pt-1">
              {/* Campaign Name & Audience */}
              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-300 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Campaign Name</span>
                  </label>
                  <input
                    type="text"
                    value={targetedSchedule.campaignName}
                    onChange={e => setTargetedSchedule(s => ({ ...s, campaignName: e.target.value }))}
                    placeholder="e.g. Greater Manchester Summer Blitz"
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-300 flex items-center gap-1.5">
                    <Filter className="w-3.5 h-3.5 text-blue-400" />
                    <span>Target Audience Filter</span>
                  </label>
                  <select
                    value={targetedSchedule.targetAudience}
                    onChange={e => setTargetedSchedule(s => ({ ...s, targetAudience: e.target.value as any }))}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-white focus:outline-none focus:border-indigo-500"
                  >
                    <option value="all">All Audiences (B2B Traders & B2C Homeowners)</option>
                    <option value="traders_b2b">Traders B2B Only</option>
                    <option value="homeowners_b2c">Homeowners B2C Only</option>
                  </select>
                </div>
              </div>

              {/* Time Period & Duration Picker */}
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-slate-300 flex items-center gap-1">
                      <Calendar className="w-3 h-3 text-emerald-400" />
                      <span>Start Date</span>
                    </label>
                    <input
                      type="date"
                      value={targetedSchedule.startDate}
                      onChange={e => setTargetedSchedule(s => ({ ...s, startDate: e.target.value }))}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-bold text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-slate-300 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-rose-400" />
                      <span>Expiry Date</span>
                    </label>
                    <input
                      type="date"
                      value={targetedSchedule.endDate}
                      onChange={e => setTargetedSchedule(s => ({ ...s, endDate: e.target.value }))}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-bold text-white focus:outline-none focus:border-rose-500"
                    />
                  </div>
                </div>

                {/* Quick Duration Presets */}
                <div className="space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase">Quick Period Presets:</span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {[7, 14, 30, 60].map(days => (
                      <button
                        key={days}
                        onClick={() => setCampaignDurationDays(days)}
                        className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-700 border border-slate-700 text-[10px] font-extrabold text-indigo-300 transition-all cursor-pointer"
                      >
                        +{days} Days
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Targeted Postcode Districts */}
              <div className="space-y-2 md:col-span-2 lg:col-span-1">
                <label className="text-[11px] font-bold text-slate-300 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-amber-400" />
                    Target Postcode Districts ({targetedSchedule.postcodes?.length || 0})
                  </span>
                  <span className="text-[10px] text-slate-400">e.g. M1, M2, SE1</span>
                </label>

                {/* Postcode Badges list */}
                <div className="flex flex-wrap items-center gap-1.5 bg-slate-900 p-2.5 rounded-xl border border-slate-700 min-h-[42px] max-h-24 overflow-y-auto">
                  {(targetedSchedule.postcodes || []).map(pc => (
                    <span key={pc} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[11px] font-black">
                      <span>{pc}</span>
                      <button
                        onClick={() => removeTargetPostcode(pc)}
                        className="hover:text-rose-400 transition-colors cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  {(targetedSchedule.postcodes?.length || 0) === 0 && (
                    <span className="text-[10px] text-slate-500 italic">No postcodes added (Targeting all areas)</span>
                  )}
                </div>

                {/* Add Postcode Input */}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newPostcodeInput}
                    onChange={e => setNewPostcodeInput(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") addTargetPostcode(); }}
                    placeholder="Add postcode (e.g. SW1)"
                    className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1 text-xs font-bold text-white focus:outline-none focus:border-amber-400"
                  />
                  <button
                    onClick={addTargetPostcode}
                    className="bg-amber-500 hover:bg-amber-400 text-slate-950 px-3 py-1 rounded-xl text-xs font-black transition-all cursor-pointer shadow-sm"
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Real-Time Autopilot Audit Log Feed */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
              <Bot className="w-3.5 h-3.5 text-indigo-400" />
              Autonomous Agent Activity Audit Log ({autopilotLogs.length})
            </span>
            <button
              onClick={() => setAutopilotLogs([])}
              className="text-[11px] text-slate-500 hover:text-slate-300 transition-colors cursor-pointer"
            >
              Clear Feed
            </button>
          </div>

          <div className="bg-slate-950/80 rounded-2xl border border-white/20 p-3.5 max-h-40 overflow-y-auto space-y-2 font-mono text-[11px] scrollbar-thin scrollbar-thumb-slate-800">
            {autopilotLogs.length === 0 ? (
              <p className="text-slate-400 italic">No activity logged yet. Enable Autopilot or run a cycle to view autonomous agent operations.</p>
            ) : (
              autopilotLogs.map(log => (
                <div key={log.id} className="flex items-start gap-2 text-slate-300">
                  <span className="text-slate-500 select-none">[{log.timestamp}]</span>
                  <span className={cn(
                    log.type === "success" && "text-emerald-400 font-bold",
                    log.type === "action" && "text-indigo-300 font-bold",
                    log.type === "info" && "text-slate-300"
                  )}>
                    {log.message}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Durable Server Outbound Queue (AT-OUTREACH-02) */}
        <div className="space-y-2 pt-2 border-t border-slate-800">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
              <Server className="w-3.5 h-3.5 text-emerald-400" />
              Durable Server Outbound Queue ({serverQueueItems.length})
            </span>
            <button
              type="button"
              onClick={() => void fetchServerQueue(true)}
              disabled={isRefreshingQueue}
              className="text-[11px] font-bold text-indigo-300 hover:text-white flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 border border-white/20 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={cn("w-3 h-3", isRefreshingQueue && "animate-spin")} />
              <span>{isRefreshingQueue ? "Refreshing..." : "Refresh Queue"}</span>
            </button>
          </div>

          <div className="bg-slate-950/80 rounded-2xl border border-white/20 p-3.5 max-h-48 overflow-y-auto space-y-2 text-xs">
            {serverQueueItems.length === 0 ? (
              <p className="text-slate-400 text-[11px] italic">
                No server outbound messages queued yet. Real (non-sample) drafted leads are persisted here once per lead and channel per day with honest transport status.
              </p>
            ) : (
              serverQueueItems.map(item => (
                <div
                  key={item.id}
                  className="bg-slate-900/90 border border-white/15 rounded-xl p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-white truncate">{item.businessName}</span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-200 border border-white/20 text-[10px] font-bold uppercase">
                        {item.channel}
                      </span>
                      <span className="text-[11px] text-slate-300 font-mono truncate">{item.recipient}</span>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-snug">{item.providerNotice}</p>
                  </div>
                  <span
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase tracking-wider border shrink-0 self-start sm:self-center",
                      item.deliveryStatus === "queued" && "bg-emerald-500/20 text-emerald-300 border-emerald-400/50",
                      item.deliveryStatus === "sent" && "bg-blue-500/20 text-blue-300 border-blue-400/50",
                      item.deliveryStatus === "skipped_no_provider" && "bg-amber-500/20 text-amber-200 border-amber-400/50",
                      item.deliveryStatus === "failed" && "bg-rose-500/20 text-rose-200 border-rose-400/50"
                    )}
                  >
                    {item.deliveryStatus}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Toolbar & Filters */}
      <div className="bg-white rounded-2xl border border-black p-4 shadow-sm flex flex-col md:flex-row gap-4 items-stretch md:items-center justify-between">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search business name, contact, trade, or location..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5">
            <Filter className="w-3.5 h-3.5 text-slate-500" />
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="bg-transparent text-xs font-bold text-slate-700 focus:outline-none"
            >
              <option value="all">All Statuses</option>
              <option value="new">New Lead</option>
              <option value="campaign_drafted">Campaign Drafted</option>
              <option value="contacted_whatsapp">Contacted (WhatsApp)</option>
              <option value="contacted_email">Contacted (Email)</option>
              <option value="followed_up">Followed Up</option>
              <option value="onboarded">Onboarded (Joined)</option>
              <option value="declined">Declined</option>
            </select>
          </div>

          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5">
            <Building2 className="w-3.5 h-3.5 text-slate-500" />
            <select
              value={sourceFilter}
              onChange={e => setSourceFilter(e.target.value)}
              className="bg-transparent text-xs font-bold text-slate-700 focus:outline-none"
            >
              <option value="all">All Sources</option>
              <option value="Yellow Pages">Yellow Pages</option>
              <option value="Yell.com">Yell.com</option>
              <option value="Google Maps">Google Maps</option>
              <option value="Checkatrade">Checkatrade</option>
              <option value="Manual Direct">Manual Direct</option>
            </select>
          </div>

          <button
            onClick={handleBatchGeneratePacks}
            disabled={isBatchGenerating}
            className="bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 px-4 py-2 rounded-xl text-xs font-bold transition-all disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer"
          >
            {isBatchGenerating ? <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-600" /> : <Sparkles className="w-3.5 h-3.5 text-indigo-600" />}
            <span>Batch Generate AI Packs</span>
          </button>
        </div>
      </div>

      {/* Main CRM Table */}
      <div className="bg-white rounded-2xl border border-black shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 border-b border-black text-slate-700 font-bold uppercase tracking-wider text-[11px]">
                <th className="p-4">Trader / Business</th>
                <th className="p-4">Trade & Location</th>
                <th className="p-4">Contact Info</th>
                <th className="p-4">Source & Rating</th>
                <th className="p-4">Status</th>
                <th className="p-4 text-right">AI Outreach & Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-medium text-slate-800">
              {filteredLeads.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-black">
                    <div className="max-w-sm mx-auto space-y-3">
                      <Bot className="w-8 h-8 text-slate-500 mx-auto" />
                      <p className="font-black text-black">
                        {leads.length === 0 ? "No prospect leads in this session yet." : "No prospects match your search."}
                      </p>
                      <p className="text-xs text-black/80">
                        Add a single lead, paste Yellow Pages / Yell directory listings, or load 3 sample leads to preview the workflow safely.
                      </p>
                      {leads.length === 0 && (
                        <div className="flex items-center justify-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={handleLoadSampleLeads}
                            className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-black font-bold text-xs border border-black cursor-pointer"
                          >
                            Load 3 Sample Leads
                          </button>
                          <button
                            type="button"
                            onClick={() => setIsAddModalOpen(true)}
                            className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs border border-black cursor-pointer"
                          >
                            Add Single Lead
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                filteredLeads.map(lead => {
                  const isGeneratingThis = isGeneratingPack === lead.id;
                  const hasPack = !!lead.aiOutreachPack;
                  const leadWhatsAppUrl = buildWhatsAppOutreachUrl(
                    lead.phone,
                    lead.aiOutreachPack?.whatsappMessage ||
                      `Hi ${lead.contactName || lead.businessName}! We saw your great reputation for ${lead.tradeCategory} in ${lead.cityLocation}. AnyTrader connects local verified trades directly with homeowners with £0 upfront lead fees and £0 monthly fees (pay only a success fee when you complete a job). Take a look: https://anytrader.app/trader/register`
                  );

                  return (
                    <tr key={lead.id} className="hover:bg-slate-50 transition-colors">
                      <td className="p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-black text-black text-sm">{lead.businessName}</span>
                          {lead.isSample && (
                            <span className="px-2 py-0.5 rounded-md bg-amber-100 text-black border border-black text-[10px] font-black uppercase">
                              Sample
                            </span>
                          )}
                        </div>
                        {lead.contactName && (
                          <div className="text-black/75 text-xs font-medium flex items-center gap-1 mt-0.5">
                            <span>Contact:</span> <strong className="text-black">{lead.contactName}</strong>
                          </div>
                        )}
                      </td>

                      <td className="p-4">
                        <span className="inline-block px-2.5 py-1 rounded-md bg-slate-100 text-black font-bold text-[11px] border border-black mb-1">
                          {lead.tradeCategory}
                        </span>
                        <div className="flex items-center gap-1 text-black/80 text-xs">
                          <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          <span>{lead.cityLocation}</span>
                        </div>
                      </td>

                      <td className="p-4 space-y-1">
                        {lead.phone ? (
                          <div className="flex items-center gap-1.5 text-black font-bold">
                            <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span>{lead.phone}</span>
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-500 italic">No phone listed</div>
                        )}
                        {lead.email && (
                          <div className="flex items-center gap-1.5 text-black/80 text-[11px]">
                            <Mail className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                            <span className="truncate max-w-[160px]">{lead.email}</span>
                          </div>
                        )}
                      </td>

                      <td className="p-4">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-black font-bold text-[11px] border border-black">
                          <Building2 className="w-3 h-3 text-amber-700" />
                          <span>{lead.source}</span>
                        </span>
                        {lead.rating && (
                          <div className="text-black/80 text-xs font-semibold mt-1 flex items-center gap-1">
                            <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
                            <span>{lead.rating}</span>
                          </div>
                        )}
                      </td>

                      <td className="p-4">
                        <select
                          aria-label={`Status for ${lead.businessName}`}
                          value={lead.status}
                          onChange={e => handleUpdateStatus(lead.id, e.target.value as TraderProspectLead["status"])}
                          className={cn(
                            "px-2.5 py-1 rounded-lg text-xs font-black border focus:outline-none cursor-pointer",
                            lead.status === "new" && "bg-slate-100 text-black border-black",
                            lead.status === "campaign_drafted" && "bg-indigo-50 text-black border-black",
                            lead.status === "contacted_whatsapp" && "bg-emerald-50 text-black border-black",
                            lead.status === "contacted_email" && "bg-blue-50 text-black border-black",
                            lead.status === "followed_up" && "bg-amber-50 text-black border-black",
                            lead.status === "onboarded" && "bg-emerald-600 text-white border-black",
                            lead.status === "declined" && "bg-red-50 text-black border-black"
                          )}
                        >
                          <option value="new">New Lead</option>
                          <option value="campaign_drafted">Campaign Drafted</option>
                          <option value="contacted_whatsapp">Contacted (WhatsApp)</option>
                          <option value="contacted_email">Contacted (Email)</option>
                          <option value="followed_up">Followed Up</option>
                          <option value="onboarded">Onboarded (Joined!)</option>
                          <option value="declined">Declined</option>
                        </select>
                      </td>

                      <td className="p-4 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {hasPack ? (
                            <button
                              type="button"
                              onClick={() => setSelectedLead(lead)}
                              className="bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-xl font-bold text-xs shadow-sm flex items-center gap-1.5 border border-black cursor-pointer"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>View AI Pack</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleGeneratePackForLead(lead)}
                              disabled={isGeneratingThis}
                              className="bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-xl font-bold text-xs shadow-sm flex items-center gap-1.5 border border-black disabled:opacity-50 cursor-pointer"
                            >
                              {isGeneratingThis ? (
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Bot className="w-3.5 h-3.5 text-indigo-400" />
                              )}
                              <span>{isGeneratingThis ? "Generating..." : "Generate Pitch"}</span>
                            </button>
                          )}

                          {leadWhatsAppUrl && (
                            <a
                              href={leadWhatsAppUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => handleUpdateStatus(lead.id, "contacted_whatsapp")}
                              title="1-Tap Open WhatsApp"
                              aria-label={`Open WhatsApp outreach for ${lead.businessName}`}
                              className="p-2 rounded-xl bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-black transition-colors cursor-pointer"
                            >
                              <MessageSquare className="w-4 h-4" />
                            </a>
                          )}

                          {pendingDeleteLeadId === lead.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleConfirmDeleteLead(lead.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-black border border-black cursor-pointer"
                              >
                                Remove
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingDeleteLeadId(null)}
                                className="px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-black text-[11px] font-bold border border-black cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setPendingDeleteLeadId(lead.id)}
                              className="p-2 rounded-xl bg-slate-100 text-black hover:text-red-600 hover:bg-red-50 border border-black transition-colors cursor-pointer"
                              title="Delete lead"
                              aria-label={`Delete ${lead.businessName}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* AI OUTREACH PACK MODAL / DRAWER */}
      <AnimatePresence>
        {selectedLead && selectedLead.aiOutreachPack && (
          <div
            onClick={(e) => { if (e.target === e.currentTarget) setSelectedLead(null); }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
          >
            <motion.div
              ref={packDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="outreach-pack-dialog-title"
              tabIndex={-1}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl border border-black shadow-2xl max-w-3xl w-full max-h-[90vh] overflow-y-auto flex flex-col focus:outline-none"
            >
              {/* Modal Header */}
              <div className="p-6 bg-slate-900 text-white border-b border-black flex items-center justify-between sticky top-0 z-10">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-black border border-white/20">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 id="outreach-pack-dialog-title" className="text-base font-black text-white">{selectedLead.businessName}</h3>
                    <p className="text-xs text-indigo-300 font-medium">
                      AI Outreach Pack • {selectedLead.tradeCategory} ({selectedLead.cityLocation})
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  aria-label="Close AI Outreach Pack dialog"
                  onClick={() => setSelectedLead(null)}
                  className="p-2 rounded-xl text-slate-300 hover:text-white hover:bg-slate-800 transition-all cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-6 space-y-6">
                {/* 🛡️ Platform Scope Compliance Guardrail Verification Badge */}
                {(() => {
                  const audit = selectedLead.aiOutreachPack.complianceAudit;
                  const violationCount = audit?.violationsDetected?.length ?? 0;
                  const fullyCompliant = audit ? audit.isFullyCompliant && violationCount === 0 : true;
                  return (
                    <div
                      className={cn(
                        "rounded-2xl p-4 text-white space-y-2 shadow-md border",
                        fullyCompliant
                          ? "bg-emerald-950/90 border-emerald-400/50"
                          : "bg-amber-950/90 border-amber-400/50"
                      )}
                    >
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div
                            className={cn(
                              "w-10 h-10 rounded-xl border flex items-center justify-center shrink-0",
                              fullyCompliant
                                ? "bg-emerald-500/20 border-emerald-400/50 text-emerald-300"
                                : "bg-amber-500/20 border-amber-400/50 text-amber-300"
                            )}
                          >
                            {fullyCompliant ? <ShieldCheck className="w-5 h-5" /> : <AlertCircle className="w-5 h-5" />}
                          </div>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h5 className={cn("text-xs font-black uppercase tracking-wider", fullyCompliant ? "text-emerald-300" : "text-amber-300")}>
                                {fullyCompliant ? "Platform Scope Compliant" : "Auto-Sanitized for Platform Scope"}
                              </h5>
                              <span className="px-2 py-0.5 rounded-full bg-white/10 text-white text-[10px] font-bold">
                                {audit?.verifiedScopeVersion || "TradeOS Scope v2.5"}
                              </span>
                            </div>
                            <p className="text-[11px] text-white/85 mt-0.5">
                              {fullyCompliant
                                ? "Checked against AnyTrader terms: no fake job guarantees, unauthorized fee waivers, or stale boost figures."
                                : `${violationCount} out-of-scope claim${violationCount === 1 ? "" : "s"} detected and automatically replaced with compliant copy.`}
                            </p>
                          </div>
                        </div>

                        <div
                          className={cn(
                            "flex items-center gap-1.5 self-end md:self-center text-[10px] font-extrabold px-3 py-1.5 rounded-xl border shrink-0",
                            fullyCompliant
                              ? "text-emerald-200 bg-emerald-900/80 border-emerald-400/50"
                              : "text-amber-200 bg-amber-900/80 border-amber-400/50"
                          )}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {fullyCompliant
                              ? "0 Out-of-Scope Violations"
                              : `${violationCount} Sanitized`}
                          </span>
                        </div>
                      </div>

                      {!fullyCompliant && audit?.violationsDetected && audit.violationsDetected.length > 0 && (
                        <ul className="list-disc list-inside text-[11px] text-amber-100 pl-2 pt-1 border-t border-white/15 space-y-0.5">
                          {audit.violationsDetected.map((v, idx) => (
                            <li key={idx}>{v}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })()}

                {/* 🧠 AI Strategic Onboarding Master Plan */}
                {selectedLead.aiOutreachPack.onboardingStrategyBlueprint && (
                  <div className="bg-slate-900 border border-black rounded-2xl p-5 text-white space-y-4 shadow-lg">
                    <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                      <div className="flex items-center gap-2">
                        <Bot className="w-5 h-5 text-indigo-400" />
                        <div>
                          <h4 className="text-sm font-black text-white">AI Onboarding Master Strategy Plan</h4>
                          <p className="text-[11px] text-slate-400">Custom psychological persuasion framework for {selectedLead.businessName}</p>
                        </div>
                      </div>
                      <div className="px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-extrabold text-xs flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Conversion Score: {selectedLead.aiOutreachPack.onboardingStrategyBlueprint.estimatedConversionProbability}</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="bg-slate-800/80 rounded-xl p-3.5 border border-slate-700/80 space-y-1.5">
                        <p className="text-[10px] font-extrabold uppercase tracking-wider text-indigo-300">Target Strategy Angle</p>
                        <p className="text-xs font-bold text-white">{selectedLead.aiOutreachPack.onboardingStrategyBlueprint.primaryTargetAngle}</p>
                      </div>

                      <div className="bg-slate-800/80 rounded-xl p-3.5 border border-slate-700/80 space-y-1.5">
                        <p className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-300">Competitor Differentiator</p>
                        <p className="text-xs font-medium text-slate-200">{selectedLead.aiOutreachPack.onboardingStrategyBlueprint.competitorDifferentiator}</p>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Recommended 4-Step Autonomous Cadence</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                        {selectedLead.aiOutreachPack.onboardingStrategyBlueprint.recommendedSequence.map((step, idx) => (
                          <div key={idx} className="bg-slate-950/80 border border-slate-800 rounded-xl p-2.5 text-slate-300 text-[11px] font-medium flex items-center gap-2">
                            <span className="w-5 h-5 rounded-full bg-indigo-600/40 border border-indigo-400/50 text-indigo-300 font-bold text-[10px] flex items-center justify-center shrink-0">
                              {idx + 1}
                            </span>
                            <span>{step}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* Value Highlights */}
                <div className="bg-indigo-50/70 border border-indigo-200 rounded-2xl p-4 space-y-2">
                  <h4 className="text-xs font-black text-indigo-900 uppercase tracking-wider flex items-center gap-1.5">
                    <Zap className="w-4 h-4 text-indigo-600" />
                    <span>Tailored Value Drivers for {selectedLead.businessName}</span>
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {selectedLead.aiOutreachPack.valueHighlights.map((vh, i) => (
                      <div key={i} className="flex items-start gap-2 text-xs font-semibold text-slate-800">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{vh}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 1. WhatsApp / SMS Script */}
                <div className="bg-white border border-black rounded-2xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <MessageSquare className="w-4 h-4 text-emerald-600" />
                      <h4 className="text-sm font-black text-slate-900">WhatsApp / SMS Outreach Message</h4>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopy(selectedLead.aiOutreachPack!.whatsappMessage, "whatsapp")}
                        className="text-xs font-bold text-black bg-slate-100 hover:bg-slate-200 border border-black px-3 py-1 rounded-lg flex items-center gap-1 cursor-pointer"
                      >
                        {copiedField === "whatsapp" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedField === "whatsapp" ? "Copied!" : "Copy Msg"}</span>
                      </button>
                      {(() => {
                        const modalWaUrl = buildWhatsAppOutreachUrl(
                          selectedLead.phone,
                          selectedLead.aiOutreachPack!.whatsappMessage
                        );
                        return modalWaUrl ? (
                          <a
                            href={modalWaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => handleUpdateStatus(selectedLead.id, "contacted_whatsapp")}
                            className="bg-emerald-600 text-white px-3 py-1 rounded-lg text-xs font-bold hover:bg-emerald-700 transition-colors flex items-center gap-1 border border-black cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Open WhatsApp</span>
                          </a>
                        ) : null;
                      })()}
                    </div>
                  </div>
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs text-slate-800 font-medium whitespace-pre-wrap leading-relaxed">
                    {selectedLead.aiOutreachPack.whatsappMessage}
                  </div>
                </div>

                {/* 2. Email Pitch */}
                <div className="bg-white border border-black rounded-2xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Mail className="w-4 h-4 text-blue-600" />
                      <h4 className="text-sm font-black text-slate-900">Personalized Email Pitch</h4>
                    </div>
                    <button
                      onClick={() => handleCopy(`Subject: ${selectedLead.aiOutreachPack!.emailSubject}\n\n${selectedLead.aiOutreachPack!.emailBody}`, "email")}
                      className="text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 px-3 py-1 rounded-lg flex items-center gap-1 cursor-pointer"
                    >
                      {copiedField === "email" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedField === "email" ? "Copied Email" : "Copy Full Email"}</span>
                    </button>
                  </div>

                  <div className="space-y-2">
                    <div className="bg-slate-100 border border-slate-300 rounded-xl p-2.5 text-xs font-bold text-slate-900">
                      Subject: {selectedLead.aiOutreachPack.emailSubject}
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs text-slate-800 font-medium whitespace-pre-wrap leading-relaxed">
                      {selectedLead.aiOutreachPack.emailBody}
                    </div>
                  </div>
                </div>

                {/* 3. Phone Call Script & Objection Handler */}
                <div className="bg-white border border-black rounded-2xl p-5 space-y-4">
                  <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
                    <Phone className="w-4 h-4 text-purple-600" />
                    <h4 className="text-sm font-black text-slate-900">Cold Call / Gatekeeper Script</h4>
                  </div>

                  <div className="space-y-3 text-xs">
                    <div>
                      <p className="font-bold text-slate-700 uppercase tracking-wider text-[10px] mb-1">Opening Pitch:</p>
                      <p className="bg-purple-50 border border-purple-200 rounded-xl p-3 font-medium text-slate-900">
                        {selectedLead.aiOutreachPack.callScript.opening}
                      </p>
                    </div>

                    <div>
                      <p className="font-bold text-slate-700 uppercase tracking-wider text-[10px] mb-1">60-Second Value Pitch:</p>
                      <p className="bg-slate-50 border border-slate-200 rounded-xl p-3 font-medium text-slate-800 leading-relaxed">
                        {selectedLead.aiOutreachPack.callScript.valuePitch}
                      </p>
                    </div>

                    <div>
                      <p className="font-bold text-slate-700 uppercase tracking-wider text-[10px] mb-2">Objection Rebuttals:</p>
                      <div className="space-y-2">
                        {selectedLead.aiOutreachPack.callScript.objectionHandlers.map((obj, i) => (
                          <div key={i} className="border border-slate-200 rounded-xl p-3 bg-white space-y-1">
                            <p className="font-bold text-red-600">"{obj.objection}"</p>
                            <p className="text-slate-700 font-medium">👉 {obj.response}</p>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="font-bold text-slate-700 uppercase tracking-wider text-[10px] mb-1">Closing Permission Call-to-Action:</p>
                      <p className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 font-bold text-emerald-900">
                        {selectedLead.aiOutreachPack.callScript.closingCallToAction}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Strategy 1 Direct Link */}
                <div className="bg-slate-900 text-white rounded-2xl p-4 border border-black flex flex-col sm:flex-row items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-indigo-300">Strategy 1 Direct Onboarding URL:</p>
                    <p className="text-xs text-slate-300 font-mono mt-0.5">{selectedLead.aiOutreachPack.strategy1OnboardingUrl}</p>
                  </div>
                  <button
                    onClick={() => handleCopy(selectedLead.aiOutreachPack!.strategy1OnboardingUrl, "link")}
                    className="bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 border border-indigo-400/30 cursor-pointer"
                  >
                    {copiedField === "link" ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedField === "link" ? "Copied Link" : "Copy Link"}</span>
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      </>
      )}

      {/* ADD SINGLE LEAD MODAL */}
      <AnimatePresence>
        {isAddModalOpen && (
          <div
            onClick={(e) => { if (e.target === e.currentTarget) setIsAddModalOpen(false); }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
          >
            <motion.div
              ref={addDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="add-lead-dialog-title"
              tabIndex={-1}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl border border-black shadow-2xl max-w-md w-full overflow-hidden focus:outline-none"
            >
              <div className="p-6 bg-slate-900 text-white border-b border-black flex items-center justify-between">
                <h3 id="add-lead-dialog-title" className="text-base font-black text-white">Add Trader Lead</h3>
                <button
                  type="button"
                  aria-label="Close Add Trader Lead dialog"
                  onClick={() => setIsAddModalOpen(false)}
                  className="text-slate-300 hover:text-white cursor-pointer p-1"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleCreateLead} className="p-6 space-y-4 text-xs">
                <div>
                  <label className="block font-bold text-slate-900 mb-1">Business / Trader Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Apex Plumbing & Heating Ltd"
                    value={newLeadForm.businessName}
                    onChange={e => setNewLeadForm({ ...newLeadForm, businessName: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-900 mb-1">Contact Name</label>
                    <input
                      type="text"
                      placeholder="e.g. Dave Miller"
                      value={newLeadForm.contactName}
                      onChange={e => setNewLeadForm({ ...newLeadForm, contactName: e.target.value })}
                      className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-900 mb-1">Trade Category</label>
                    <select
                      value={newLeadForm.tradeCategory}
                      onChange={e => setNewLeadForm({ ...newLeadForm, tradeCategory: e.target.value })}
                      className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="Plumbing & Heating">Plumbing & Heating</option>
                      <option value="Electrical">Electrical</option>
                      <option value="Roofing">Roofing</option>
                      <option value="Carpentry">Carpentry</option>
                      <option value="Painting & Decorating">Painting & Decorating</option>
                      <option value="Specialist Cleaning">Specialist Cleaning</option>
                      <option value="On-Demand Courier">On-Demand Courier</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-900 mb-1">Phone / WhatsApp *</label>
                    <input
                      type="text"
                      required
                      placeholder="07700 900123"
                      value={newLeadForm.phone}
                      onChange={e => setNewLeadForm({ ...newLeadForm, phone: e.target.value })}
                      className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-900 mb-1">City / Location</label>
                    <input
                      type="text"
                      placeholder="e.g. Manchester"
                      value={newLeadForm.cityLocation}
                      onChange={e => setNewLeadForm({ ...newLeadForm, cityLocation: e.target.value })}
                      className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-900 mb-1">Email Address</label>
                    <input
                      type="email"
                      placeholder="dave@apex.co.uk"
                      value={newLeadForm.email}
                      onChange={e => setNewLeadForm({ ...newLeadForm, email: e.target.value })}
                      className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-900 mb-1">Directory Source</label>
                    <select
                      value={newLeadForm.source}
                      onChange={e => setNewLeadForm({ ...newLeadForm, source: e.target.value as any })}
                      className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="Yellow Pages">Yellow Pages</option>
                      <option value="Yell.com">Yell.com</option>
                      <option value="Google Maps">Google Maps</option>
                      <option value="Checkatrade">Checkatrade</option>
                      <option value="Manual Direct">Manual Direct</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-900 mb-1">Notes / Rating</label>
                  <input
                    type="text"
                    placeholder="e.g. 4.9★ (38 reviews) - Gas Safe verified"
                    value={newLeadForm.notes}
                    onChange={e => setNewLeadForm({ ...newLeadForm, notes: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="pt-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsAddModalOpen(false)}
                    className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl border border-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-black rounded-xl border border-black shadow-md cursor-pointer"
                  >
                    Save Lead
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* SMART DIRECTORY PASTE MODAL */}
      <AnimatePresence>
        {isPasteModalOpen && (
          <div
            onClick={(e) => { if (e.target === e.currentTarget && !isParsingText) setIsPasteModalOpen(false); }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
          >
            <motion.div
              ref={pasteDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="paste-directory-dialog-title"
              tabIndex={-1}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl border border-black shadow-2xl max-w-xl w-full overflow-hidden focus:outline-none"
            >
              <div className="p-6 bg-slate-900 text-white border-b border-black flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Upload className="w-5 h-5 text-indigo-400" />
                  <h3 id="paste-directory-dialog-title" className="text-base font-black text-white">Smart Directory Paste (Yellow Pages / Yell)</h3>
                </div>
                <button
                  type="button"
                  aria-label="Close Smart Directory Paste dialog"
                  disabled={isParsingText}
                  onClick={() => setIsPasteModalOpen(false)}
                  className="text-slate-300 hover:text-white cursor-pointer p-1 disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-6 space-y-4 text-xs">
                <p className="text-black leading-relaxed font-medium">
                  Copy and paste raw text from <strong>Yellow Pages</strong>, <strong>Yell.com</strong>, or <strong>Google Maps listings</strong> below. AnyTrader AI Parser will extract business names, trades, locations, phone numbers, and ratings into your outreach list.
                </p>

                <textarea
                  rows={8}
                  placeholder={`Paste raw directory text here... e.g.
Apex Plumbing & Heating Ltd - Manchester
07700 900123 - Gas Safe Registered - 4.9 stars (38 reviews)

West Midlands Electrical Solutions - Birmingham
07700 900456 - info@wmelectrical.co.uk - 4.8 stars`}
                  value={rawDirectoryText}
                  onChange={e => setRawDirectoryText(e.target.value)}
                  className="w-full p-3.5 bg-slate-50 border border-black rounded-2xl text-black font-mono text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />

                <div className="pt-2 flex items-center justify-between">
                  <p className="text-[11px] text-black/70 font-medium">Powered by AnyTrader AI Parser</p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIsPasteModalOpen(false)}
                      className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-black font-bold rounded-xl border border-black cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isParsingText || !rawDirectoryText.trim()}
                      onClick={handleParseDirectoryText}
                      className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-black rounded-xl border border-black shadow-md disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer"
                    >
                      {isParsingText ? (
                        <>
                          <RefreshCw className="w-4 h-4 animate-spin" />
                          <span>Parsing listings...</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-4 h-4" />
                          <span>Parse &amp; Add Leads</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 🧪 ADMIN DISPATCH TEST CAMPAIGN MODAL (EMAIL & WHATSAPP) */}
      <AnimatePresence>
        {isAdminTestModalOpen && (
          <div
            onClick={(e) => { if (e.target === e.currentTarget) setIsAdminTestModalOpen(false); }}
            className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          >
            <motion.div
              ref={testDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="admin-test-dispatch-title"
              tabIndex={-1}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl border border-black max-w-xl w-full p-6 space-y-6 shadow-2xl relative focus:outline-none"
            >
              <div className="flex items-center justify-between border-b border-slate-200 pb-4">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-50 border border-black flex items-center justify-center text-indigo-700 shrink-0">
                    <Send className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 id="admin-test-dispatch-title" className="text-lg font-black text-black">Dispatch Test Campaign to Admin</h3>
                    <p className="text-xs text-black/75">Preview and test scope-compliant outreach drafts via email or WhatsApp</p>
                  </div>
                </div>

                <button
                  type="button"
                  aria-label="Close Dispatch Test Campaign dialog"
                  onClick={() => setIsAdminTestModalOpen(false)}
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 border border-black flex items-center justify-center text-black transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {testDispatchSuccessNotice && (
                <div className="bg-emerald-50 border border-black p-3 rounded-xl text-black text-xs font-bold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>{testDispatchSuccessNotice}</span>
                </div>
              )}

              <div className="space-y-4 text-xs">
                {/* Admin Contact Information Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-extrabold text-black">Admin Email Address</label>
                    <input
                      type="email"
                      value={adminTestEmail}
                      onChange={e => setAdminTestEmail(e.target.value)}
                      placeholder="admin@anytrader.co.uk"
                      className="w-full px-3 py-2 bg-slate-50 border border-black rounded-xl font-bold text-black focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="font-extrabold text-black">Admin WhatsApp Number</label>
                    <input
                      type="tel"
                      value={adminTestPhone}
                      onChange={e => setAdminTestPhone(e.target.value)}
                      placeholder="e.g. 07700 900123 or +44 7700 900123"
                      className="w-full px-3 py-2 bg-slate-50 border border-black rounded-xl font-bold text-black focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                {/* Campaign Selection */}
                <div className="space-y-1">
                  <label className="font-extrabold text-black">Test Campaign Type</label>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setAdminTestType("both")}
                      className={cn(
                        "p-2.5 rounded-xl border text-center font-bold text-xs transition-all cursor-pointer",
                        adminTestType === "both" ? "bg-indigo-900 text-white border-black" : "bg-slate-50 text-black border-black"
                      )}
                    >
                      All (Trader + Homeowner)
                    </button>
                    <button
                      type="button"
                      onClick={() => setAdminTestType("trader")}
                      className={cn(
                        "p-2.5 rounded-xl border text-center font-bold text-xs transition-all cursor-pointer",
                        adminTestType === "trader" ? "bg-indigo-900 text-white border-black" : "bg-slate-50 text-black border-black"
                      )}
                    >
                      Trader B2B Pitch
                    </button>
                    <button
                      type="button"
                      onClick={() => setAdminTestType("homeowner")}
                      className={cn(
                        "p-2.5 rounded-xl border text-center font-bold text-xs transition-all cursor-pointer",
                        adminTestType === "homeowner" ? "bg-indigo-900 text-white border-black" : "bg-slate-50 text-black border-black"
                      )}
                    >
                      Homeowner B2C Pack
                    </button>
                  </div>
                </div>

                {/* Previews & Direct Dispatch Links */}
                <div className="bg-slate-900 text-white rounded-2xl p-4 space-y-3 border border-black">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2 gap-2">
                    <span className="font-black text-amber-400 text-xs uppercase tracking-wider truncate">
                      Targeted Campaign Preview ({targetedSchedule.campaignName})
                    </span>
                    <span className="text-[10px] text-slate-300 shrink-0">
                      Postcodes: {targetedSchedule.postcodes.slice(0, 4).join(", ") || "UK"}
                    </span>
                  </div>

                  <p className="text-[11px] text-slate-200 leading-relaxed whitespace-pre-wrap max-h-28 overflow-y-auto bg-slate-950/70 p-2.5 rounded-xl border border-white/15">
                    {testCampaignPayload.whatsappText}
                  </p>

                  <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
                    {/* Send Mailto Link */}
                    {adminTestMailtoUrl ? (
                      <a
                        href={adminTestMailtoUrl}
                        onClick={() => {
                          setTestDispatchSuccessNotice(`Email test draft opened for ${adminTestEmail.trim()}!`);
                        }}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white py-2.5 px-4 rounded-xl font-black text-xs transition-all flex items-center justify-center gap-2 border border-white/20 shadow-md"
                      >
                        <Mail className="w-4 h-4" />
                        <span>Send Test Email</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => toast.error("Enter a valid admin email address before opening a test email draft.")}
                        className="flex-1 bg-slate-800 text-slate-300 py-2.5 px-4 rounded-xl font-black text-xs flex items-center justify-center gap-2 border border-white/20 cursor-pointer"
                      >
                        <Mail className="w-4 h-4" />
                        <span>Enter Valid Email</span>
                      </button>
                    )}

                    {/* Send WhatsApp Link */}
                    {adminTestWhatsAppUrl ? (
                      <a
                        href={adminTestWhatsAppUrl}
                        onClick={() => {
                          setTestDispatchSuccessNotice(`WhatsApp test payload opened for ${adminTestPhone.trim()}!`);
                        }}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white py-2.5 px-4 rounded-xl font-black text-xs transition-all flex items-center justify-center gap-2 border border-white/20 shadow-md"
                      >
                        <MessageSquare className="w-4 h-4" />
                        <span>Send Test WhatsApp</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => toast.error("Enter a valid UK or international WhatsApp number first.")}
                        className="flex-1 bg-slate-800 text-slate-300 py-2.5 px-4 rounded-xl font-black text-xs flex items-center justify-center gap-2 border border-white/20 cursor-pointer"
                      >
                        <MessageSquare className="w-4 h-4" />
                        <span>Enter Valid Phone</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
