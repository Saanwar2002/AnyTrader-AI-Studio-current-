import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import { 
  Bot, ShieldAlert, Zap, Megaphone, Cpu, Power, Settings2, 
  RefreshCw, CheckCircle2, AlertTriangle, Play, Sparkles, Send, 
  Copy, ExternalLink, HelpCircle, Eye, ShieldCheck, DollarSign, Clock, Filter, ArrowRight, Share2, Layers, UserPlus,
  ShoppingBag, Users, CloudLightning, FileText, AlertOctagon, ArrowUpRight, Search, Mail, Bell
} from "lucide-react";
import TraderOutreachAgent from "./TraderOutreachAgent";
import AdminMaterialsArbitrageTab from "./AdminMaterialsArbitrageTab";
import AdminTraderChurnTab from "./AdminTraderChurnTab";
import AdminDemandSurgeTab from "./AdminDemandSurgeTab";
import AdminAiAuditLogsTab from "./AdminAiAuditLogsTab";
import AdminFlashDealsAndAiAnalyticsTab from "./AdminFlashDealsAndAiAnalyticsTab";
import AdminSearchDemandTab from "./AdminSearchDemandTab";
import { 
  getAiAgentSettings, 
  updateAiAgentSettings, 
  runSentinelGuardScan, 
  generateSocialCampaigns, 
  runPlatformDiagnostics, 
  runFinancialIntelligenceAnalysis,
  runDisputeMediatorScan,
  runComplianceGuardianScan,
  runCustomerConciergeScan,
  executeAgentAction,
  AiAgentSettings, 
  SecurityThreatLog, 
  SocialMediaCampaign, 
  DiagnosticInsight,
  PlatformFinancialIntelligence,
  DisputeResolutionCase,
  ComplianceAuditAlert,
  PrequalifiedLeadSpec 
} from "../services/aiAgentEcosystemService";
import { cn } from "@/src/lib/utils";
import { useAdminCapabilities } from "@/src/lib/adminCapabilities";

interface AdminAiAgentsTabProps {
  users: any[];
  jobs: any[];
  reviews: any[];
  logs: any[];
  onNavigateTab?: (tab: string) => void;
}

export default function AdminAiAgentsTab({ users, jobs, reviews, logs, onNavigateTab }: AdminAiAgentsTabProps) {
  const { canMutate, isReadOnly } = useAdminCapabilities();
  const [settings, setSettings] = useState<AiAgentSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activeSubTab, setActiveSubTab] = useState<
    "toggles" | "outreach" | "materials_arbitrage" | "trader_churn" | "demand_surge" | "search_demand" |
    "finances" | "disputes" | "compliance" | "concierge" | "threats" | "campaigns" | "diagnostics" | "audit_logs" | "sentinel_analytics"
  >("outreach");
  
  const [statusNotice, setStatusNotice] = useState<{ text: string; type: "success" | "error" | "info" } | null>(null);

  const showNotice = (text: string, type: "success" | "error" | "info" = "success") => {
    setStatusNotice({ text, type });
    setTimeout(() => setStatusNotice(null), 4000);
  };

  const [threats, setThreats] = useState<SecurityThreatLog[]>([]);
  const [campaigns, setCampaigns] = useState<SocialMediaCampaign[]>([]);
  const [diagnostics, setDiagnostics] = useState<DiagnosticInsight[]>([]);
  const [financials, setFinancials] = useState<PlatformFinancialIntelligence | null>(null);
  const [disputes, setDisputes] = useState<DisputeResolutionCase[]>([]);
  const [complianceAlerts, setComplianceAlerts] = useState<ComplianceAuditAlert[]>([]);
  const [leads, setLeads] = useState<PrequalifiedLeadSpec[]>([]);
  const [finTimeframe, setFinTimeframe] = useState<"daily" | "weekly" | "monthly" | "yearly">("monthly");
  const [isRunningScan, setIsRunningScan] = useState(false);
  const [executingDisputeId, setExecutingDisputeId] = useState<string | null>(null);
  const [executingComplianceId, setExecutingComplianceId] = useState<string | null>(null);
  const [attachingLeadId, setAttachingLeadId] = useState<string | null>(null);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [dailyBudgetInput, setDailyBudgetInput] = useState<string>("5");
  const [dailyMaxRunsInput, setDailyMaxRunsInput] = useState<string>("25");
  const [complianceAlsoEmail, setComplianceAlsoEmail] = useState<boolean>(false);
  const [complianceAlsoPush, setComplianceAlsoPush] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      const loaded = await loadSettings();
      if (!active) return;
      setInitialLoaded(true);
      await Promise.allSettled([
        loadFinancials(finTimeframe),
        loadDisputes(loaded),
        loadCompliance(loaded),
        loadLeads(loaded),
      ]);
    };
    bootstrap();
    return () => {
      active = false;
    };
  }, []);

  const loadDisputes = async (overrideSettings?: AiAgentSettings | null) => {
    const activeSettings = overrideSettings || settings;
    if (!activeSettings) return;
    try {
      const d = await runDisputeMediatorScan(jobs, activeSettings);
      setDisputes(d);
    } catch (e) {
      console.warn("Error loading disputes:", e);
    }
  };

  const loadCompliance = async (overrideSettings?: AiAgentSettings | null) => {
    const activeSettings = overrideSettings || settings;
    if (!activeSettings) return;
    try {
      const c = await runComplianceGuardianScan(users, jobs, activeSettings);
      setComplianceAlerts(c);
    } catch (e) {
      console.warn("Error loading compliance alerts:", e);
    }
  };

  const loadLeads = async (overrideSettings?: AiAgentSettings | null) => {
    const activeSettings = overrideSettings || settings;
    if (!activeSettings) return;
    try {
      const l = await runCustomerConciergeScan(jobs, activeSettings);
      setLeads(l);
    } catch (e) {
      console.warn("Error loading concierge leads:", e);
    }
  };

  useEffect(() => {
    if (!initialLoaded) return;
    loadFinancials(finTimeframe);
  }, [finTimeframe]);

  const loadFinancials = async (tf: "daily" | "weekly" | "monthly" | "yearly") => {
    try {
      const finData = await runFinancialIntelligenceAnalysis(users, jobs, tf);
      setFinancials(finData);
    } catch (err) {
      console.error("Failed to run financial analysis:", err);
    }
  };

  const loadSettings = async (): Promise<AiAgentSettings> => {
    setLoading(true);
    const data = await getAiAgentSettings();
    setSettings(data);
    setDailyBudgetInput(String(data.perAgentDailyBudgetGbp ?? 5));
    setDailyMaxRunsInput(String(data.perAgentDailyMaxRuns ?? 25));
    setLoading(false);
    return data;
  };

  const handleSaveGuardrails = async () => {
    if (!settings || !canMutate) return;
    const budgetVal = Number(dailyBudgetInput);
    const runsVal = Number(dailyMaxRunsInput);
    if (!Number.isFinite(budgetVal) || budgetVal < 0.25 || budgetVal > 500) {
      showNotice("Per-agent daily spend cap must be between £0.25 and £500.", "error");
      return;
    }
    if (!Number.isFinite(runsVal) || runsVal < 1 || runsVal > 1000) {
      showNotice("Per-agent daily max runs must be between 1 and 1,000.", "error");
      return;
    }
    setSaving(true);
    const roundedBudget = Math.round(budgetVal * 100) / 100;
    const roundedRuns = Math.round(runsVal);
    const ok = await updateAiAgentSettings({
      perAgentDailyBudgetGbp: roundedBudget,
      perAgentDailyMaxRuns: roundedRuns,
    });
    setSaving(false);
    if (ok) {
      setSettings((prev) => prev ? { ...prev, perAgentDailyBudgetGbp: roundedBudget, perAgentDailyMaxRuns: roundedRuns } : prev);
      showNotice(`Saved per-agent daily guardrails (£${roundedBudget.toFixed(2)}/day, ${roundedRuns} runs/day).`, "success");
    } else {
      showNotice("Failed to save per-agent daily guardrails.", "error");
    }
  };

  const handleToggleAgent = async (agentKey: keyof AiAgentSettings) => {
    if (!settings) return;
    if (!canMutate) {
      showNotice("Read-only admins cannot modify AI agent states.", "error");
      return;
    }
    const previousValue = settings[agentKey];
    const updatedValue = !previousValue;
    setSettings({ ...settings, [agentKey]: updatedValue });
    
    setSaving(true);
    const success = await updateAiAgentSettings({ [agentKey]: updatedValue });
    setSaving(false);

    if (success) {
      showNotice(`${agentKey} status updated: ${updatedValue ? "ENABLED (Active)" : "DISABLED (Dormant)"}`, "success");
    } else {
      setSettings({ ...settings, [agentKey]: previousValue });
      showNotice("Failed to update agent state", "error");
    }
  };

  const handleToggleAllAgents = async (enable: boolean) => {
    if (!settings) return;
    if (!canMutate) {
      showNotice("Read-only admins cannot modify master AI agent states.", "error");
      return;
    }
    const updates: Partial<AiAgentSettings> = {
      sentinelGuardEnabled: enable,
      profileOptimizationCoachEnabled: enable,
      complianceGuardianEnabled: enable,
      disputeMediatorEnabled: enable,
      financialIntelligenceEnabled: enable,
      leadConciergeEnabled: enable,
      materialsArbitrageEnabled: enable,
      traderChurnPredictorEnabled: enable,
      demandSurgePredictorEnabled: enable,
      socialCampaignEngineEnabled: enable,
      selfHealingDiagnosticsEnabled: enable,
      traderOutreachAgentEnabled: enable,
    };
    const previousSettings = settings;
    setSettings({ ...settings, ...updates });
    
    setSaving(true);
    const success = await updateAiAgentSettings(updates);
    setSaving(false);

    if (success) {
      showNotice(`All 12 Autonomous AI Agents have been ${enable ? "ENABLED" : "DISABLED (Dormant)"}!`, "success");
    } else {
      setSettings(previousSettings);
      showNotice("Failed to update master agent states", "error");
    }
  };

  const handleTriggerManualScan = async () => {
    if (!settings) return;
    setIsRunningScan(true);
    showNotice("Running server-side autonomous agent sweep across live Firestore collections...", "info");

    try {
      const [newThreats, newCampaigns, newDiags, newFin, newDisputes, newCompliance, newLeads] = await Promise.all([
        runSentinelGuardScan(users, logs, settings),
        generateSocialCampaigns(jobs, reviews, settings),
        runPlatformDiagnostics(users, jobs),
        runFinancialIntelligenceAnalysis(users, jobs, finTimeframe),
        runDisputeMediatorScan(jobs, settings),
        runComplianceGuardianScan(users, jobs, settings),
        runCustomerConciergeScan(jobs, settings)
      ]);

      setThreats(newThreats);
      setCampaigns(newCampaigns);
      setDiagnostics(newDiags);
      setFinancials(newFin);
      setDisputes(newDisputes);
      setComplianceAlerts(newCompliance);
      setLeads(newLeads);

      showNotice(`Live Server Sweep Complete! Generated ${newCampaigns.length} campaigns, ${newThreats.length} security alerts, ${newDisputes.length} disputes, ${newCompliance.length} compliance alerts, and ${newLeads.length} leads.`, "success");
    } catch (err) {
      console.error("Failed to run manual sweep:", err);
      showNotice("Failed to complete AI agent sweep", "error");
    } finally {
      setIsRunningScan(false);
    }
  };

  const handleOpenDisputeInConsole = async (c: DisputeResolutionCase) => {
    if (onNavigateTab) {
      onNavigateTab("disputes");
      showNotice(`Opened Disputes console for Job ${c.jobId} to execute audited Stripe escrow settlement.`, "info");
      return;
    }
    setExecutingDisputeId(c.id);
    try {
      const res = await executeAgentAction(
        "EXECUTE_DISPUTE_SETTLEMENT",
        {
          disputeId: c.id,
          jobId: c.jobId,
          traderPayout: c.proposedSettlement.traderPayout,
          customerRefund: c.proposedSettlement.customerRefund,
          rationale: c.proposedSettlement.rationale
        },
        "DISPUTE_MEDIATOR_AGENT"
      );
      showNotice(res.outcomeMessage || "Dispute settlement must be executed from the authoritative Disputes console.", "info");
    } catch (err: any) {
      showNotice(err?.message || "Dispute settlement must be executed from the authoritative Disputes console.", "info");
    } finally {
      setExecutingDisputeId(null);
    }
  };

  const handleDispatchComplianceReminder = async (alert: ComplianceAuditAlert) => {
    if (!canMutate) {
      showNotice("Read-only admins cannot send compliance notices.", "error");
      return;
    }
    setExecutingComplianceId(alert.id);
    try {
      const res = await executeAgentAction(
        "DISPATCH_COMPLIANCE_REMINDER",
        {
          alertId: alert.id,
          targetUserId: alert.targetUserId || undefined,
          propertyId: alert.propertyId || undefined,
          jobId: alert.jobId || undefined,
          entityName: alert.entityName,
          issueType: alert.issueType,
          daysRemaining: alert.daysRemaining,
          recommendedAction: alert.recommendedAction,
          channels: {
            email: complianceAlsoEmail,
            push: complianceAlsoPush,
          }
        },
        "COMPLIANCE_GUARDIAN_AGENT"
      );

      if (res.success) {
        showNotice(res.outcomeMessage, "success");
        setComplianceAlerts(prev => prev.map(a => a.id === alert.id ? { ...a, autoActionTaken: true, status: "reminder_sent" } : a));
      } else {
        showNotice(res.outcomeMessage || "Could not dispatch compliance reminder.", "info");
      }
    } catch (err: any) {
      showNotice(err?.message || "Could not dispatch compliance reminder.", "error");
    } finally {
      setExecutingComplianceId(null);
    }
  };

  const handleAttachConciergeSummary = async (lead: PrequalifiedLeadSpec) => {
    if (!canMutate) {
      showNotice("Read-only admins cannot modify live jobs.", "error");
      return;
    }
    setAttachingLeadId(lead.id);
    try {
      const res = await executeAgentAction(
        "ATTACH_CONCIERGE_SUMMARY",
        {
          jobId: lead.jobId,
          conciergeSummary: lead.conciergeSummary,
          qualityScore: lead.qualityScore,
        },
        "LEAD_CONCIERGE_AGENT"
      );

      if (res.success) {
        showNotice(res.outcomeMessage, "success");
        setLeads(prev => prev.map(item => item.id === lead.id ? { ...item, alreadyAttached: true, status: "prequalified" } : item));
      } else {
        showNotice(res.outcomeMessage || "Could not attach concierge summary.", "info");
      }
    } catch (err: any) {
      showNotice(err?.message || "Could not attach concierge summary.", "error");
    } finally {
      setAttachingLeadId(null);
    }
  };

  if (loading || !settings) {
    return (
      <div className="bg-white rounded-3xl p-12 border border-black text-center space-y-4 shadow-sm">
        <RefreshCw className="w-8 h-8 animate-spin text-slate-800 mx-auto" />
        <h3 className="text-lg font-black text-slate-900">Loading AI Agent Ecosystem...</h3>
        <p className="text-xs text-slate-500 font-medium">Fetching settings from Firestore</p>
      </div>
    );
  }

  const anyAgentEnabled = Object.entries(settings).some(
    ([k, v]) => k.endsWith("Enabled") && v === true
  );

  return (
    <div className="space-y-6" id="admin-ai-agents-tab-root">
      {/* Toast Notice */}
      {statusNotice && (
        <div className={cn(
          "p-4 rounded-2xl border text-sm font-bold flex items-center justify-between shadow-md animate-in fade-in slide-in-from-top-4 duration-300",
          statusNotice.type === "success" && "bg-emerald-50 text-emerald-900 border-emerald-300",
          statusNotice.type === "error" && "bg-rose-50 text-rose-900 border-rose-300",
          statusNotice.type === "info" && "bg-indigo-50 text-indigo-900 border-indigo-300"
        )}>
          <span>{statusNotice.text}</span>
          <button onClick={() => setStatusNotice(null)} className="text-xs underline font-black">Dismiss</button>
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 rounded-3xl p-6 text-white border border-black shadow-lg relative overflow-hidden">
        <div className="absolute right-0 top-0 bottom-0 w-1/3 bg-[radial-gradient(circle_at_top_right,rgba(99,102,241,0.2),transparent_70%)] pointer-events-none"></div>
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-indigo-500/20 rounded-2xl border border-indigo-400/30">
                <Bot className="w-6 h-6 text-indigo-400" />
              </div>
              <div>
                <h2 className="text-2xl font-black text-white tracking-tight flex items-center gap-2">
                  Autonomous AI Operations & Marketing Ecosystem
                </h2>
                <p className="text-slate-300 text-sm font-medium">
                  12 Specialized autonomous AI agents managing security, growth, materials arbitrage, churn, profile optimization, compliance, and dispute mediation.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className={cn("px-4 py-2 rounded-2xl border border-black text-xs font-black uppercase tracking-wider flex items-center gap-2", anyAgentEnabled ? "bg-emerald-500 text-slate-950" : "bg-slate-800 text-slate-300")}>
              <span className={cn("w-2.5 h-2.5 rounded-full", anyAgentEnabled ? "bg-slate-950 animate-pulse" : "bg-slate-500")} />
              {anyAgentEnabled ? "Agents Active" : "All Agents Dormant (Off at Launch)"}
            </div>

            <button
              onClick={handleTriggerManualScan}
              disabled={isRunningScan}
              className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs px-4 py-2.5 rounded-2xl transition-all shadow-md flex items-center gap-2 border border-indigo-400/30 disabled:opacity-50"
            >
              <RefreshCw className={cn("w-4 h-4", isRunningScan && "animate-spin")} />
              {isRunningScan ? "Running Scan..." : "Run Test Sweep"}
            </button>
          </div>
        </div>

        {/* Cost Safeguard Note */}
        <div className="mt-6 pt-4 border-t border-white/10 flex flex-wrap items-center justify-between text-xs text-slate-300 gap-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span><strong>Zero-Cost Idle Protection:</strong> Disabled agents skip scheduled crons and incur £0.00 overhead.</span>
          </div>
          <div className="flex items-center gap-2">
            <DollarSign className="w-4 h-4 text-amber-400" />
            <span><strong>Active Inference Model:</strong> <code className="font-mono text-amber-300">{settings.activeModel || "gemini-4-hydrogen"}</code> (Server-enforced budget cap).</span>
          </div>
        </div>
      </div>

      {isReadOnly && (
        <div className="bg-amber-50 border border-black rounded-2xl p-3.5 text-xs font-bold text-black flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>Read-only Admin Access: You can inspect live agent telemetry and run read-only scans, while agent toggles and closed-loop actions are restricted to Admin / Super Admin accounts.</span>
        </div>
      )}

      {/* Sub Tab Navigation */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2 overflow-x-auto">
        <button
          onClick={() => setActiveSubTab("toggles")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0",
            activeSubTab === "toggles" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <Power className="w-4 h-4 text-amber-400" />
          Master Toggles
        </button>

        <button
          onClick={() => setActiveSubTab("outreach")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0 relative",
            activeSubTab === "outreach" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <UserPlus className="w-4 h-4 text-indigo-400" />
          Trader Outreach CRM
        </button>

        <button
          onClick={() => setActiveSubTab("materials_arbitrage")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0 relative",
            activeSubTab === "materials_arbitrage" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <ShoppingBag className="w-4 h-4 text-emerald-500" />
          Materials Arbitrage
          <span className="bg-emerald-600 text-white text-[10px] px-1.5 py-0.2 rounded-full font-black">
            New
          </span>
        </button>

        <button
          onClick={() => setActiveSubTab("trader_churn")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0 relative",
            activeSubTab === "trader_churn" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <Users className="w-4 h-4 text-indigo-400" />
          Trader Churn Predictor
          <span className="bg-indigo-600 text-white text-[10px] px-1.5 py-0.2 rounded-full font-black">
            New
          </span>
        </button>

        <button
          onClick={() => setActiveSubTab("demand_surge")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0 relative",
            activeSubTab === "demand_surge" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <CloudLightning className="w-4 h-4 text-sky-400" />
          Weather & Demand Surge
          <span className="bg-sky-600 text-white text-[10px] px-1.5 py-0.2 rounded-full font-black">
            New
          </span>
        </button>

        <button
          onClick={() => setActiveSubTab("search_demand")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0 relative",
            activeSubTab === "search_demand" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <Search className="w-4 h-4 text-amber-400" />
          Search Demand & Synonyms
          <span className="bg-amber-600 text-white text-[10px] px-1.5 py-0.2 rounded-full font-black">
            Live
          </span>
        </button>

        <button
          onClick={() => setActiveSubTab("disputes")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black relative shrink-0",
            activeSubTab === "disputes" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <ShieldCheck className="w-4 h-4 text-purple-400" />
          Dispute Mediator
          {disputes.length > 0 && (
            <span className="bg-purple-600 text-white text-[10px] px-2 py-0.5 rounded-full font-black">
              {disputes.length}
            </span>
          )}
        </button>

        <button
          onClick={() => setActiveSubTab("compliance")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black relative shrink-0",
            activeSubTab === "compliance" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <ShieldAlert className="w-4 h-4 text-rose-400" />
          Compliance Guardian
          {complianceAlerts.length > 0 && (
            <span className="bg-rose-600 text-white text-[10px] px-2 py-0.5 rounded-full font-black">
              {complianceAlerts.length}
            </span>
          )}
        </button>

        <button
          onClick={() => setActiveSubTab("finances")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0",
            activeSubTab === "finances" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <DollarSign className="w-4 h-4 text-emerald-400" />
          Treasury Intelligence
        </button>

        <button
          onClick={() => setActiveSubTab("concierge")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black relative shrink-0",
            activeSubTab === "concierge" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <Sparkles className="w-4 h-4 text-sky-400" />
          Customer Concierge
        </button>

        <button
          onClick={() => setActiveSubTab("threats")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black relative shrink-0",
            activeSubTab === "threats" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <ShieldAlert className="w-4 h-4 text-rose-500" />
          Sentinel Security
        </button>

        <button
          onClick={() => setActiveSubTab("campaigns")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black relative shrink-0",
            activeSubTab === "campaigns" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <Megaphone className="w-4 h-4 text-indigo-400" />
          Social Engine
        </button>

        <button
          onClick={() => setActiveSubTab("diagnostics")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0",
            activeSubTab === "diagnostics" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <Zap className="w-4 h-4 text-amber-400" />
          Supply Gaps
        </button>

        <button
          onClick={() => setActiveSubTab("sentinel_analytics")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0 relative",
            activeSubTab === "sentinel_analytics" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <ShieldAlert className="w-4 h-4 text-amber-400" />
          Deals & AI Sentinel
          <span className="bg-amber-600 text-white text-[10px] px-1.5 py-0.2 rounded-full font-black">
            Live
          </span>
        </button>

        <button
          onClick={() => setActiveSubTab("audit_logs")}
          className={cn(
            "px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 border border-black shrink-0 relative",
            activeSubTab === "audit_logs" ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
          )}
        >
          <FileText className="w-4 h-4 text-slate-800" />
          Audit Trail
          <span className="bg-slate-900 text-white text-[10px] px-1.5 py-0.2 rounded-full font-black">
            Gov
          </span>
        </button>
      </div>

      {/* Outreach Agent SubTab */}
      {activeSubTab === "outreach" && (
        <TraderOutreachAgent />
      )}

      {/* Materials Arbitrage SubTab */}
      {activeSubTab === "materials_arbitrage" && (
        <AdminMaterialsArbitrageTab onShowNotice={showNotice} />
      )}

      {/* Trader Churn Predictor SubTab */}
      {activeSubTab === "trader_churn" && (
        <AdminTraderChurnTab users={users} onShowNotice={showNotice} />
      )}

      {/* Dynamic Weather & Demand Surge SubTab */}
      {activeSubTab === "demand_surge" && (
        <AdminDemandSurgeTab onShowNotice={showNotice} />
      )}

      {/* Search Demand Telemetry & Dynamic Synonyms SubTab */}
      {activeSubTab === "search_demand" && (
        <AdminSearchDemandTab />
      )}

      {/* Governance & Audit Logs SubTab */}
      {activeSubTab === "audit_logs" && (
        <AdminAiAuditLogsTab onShowNotice={showNotice} />
      )}

      {/* Deals & AI Sentinel Analytics SubTab */}
      {activeSubTab === "sentinel_analytics" && (
        <AdminFlashDealsAndAiAnalyticsTab />
      )}

      {/* 1. Master Toggles & Config SubTab */}
      {activeSubTab === "toggles" && (
        <div className="space-y-6">
          {/* Master Control Bar */}
          <div className="bg-slate-900 text-white p-5 rounded-3xl border border-white/20 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-md">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-indigo-500/20 rounded-2xl border border-indigo-400/30 text-indigo-400">
                <Power className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-black text-white text-base">Fleet Master Controls</h3>
                <p className="text-xs text-slate-300 font-medium">Enable or disable all 12 active autonomous AI agents across AnyTrader with 1-click.</p>
              </div>
            </div>

            <div className="flex items-center gap-2.5 w-full sm:w-auto">
              <button
                onClick={() => handleToggleAllAgents(true)}
                disabled={saving || !canMutate}
                title={isReadOnly ? "Read-only admin access" : "Enable all 12 agents"}
                className="flex-1 sm:flex-none px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black rounded-xl text-xs transition-all border border-black shadow-sm disabled:opacity-50"
              >
                Enable All 12 Agents
              </button>
              <button
                onClick={() => handleToggleAllAgents(false)}
                disabled={saving || !canMutate}
                title={isReadOnly ? "Read-only admin access" : "Disable all 12 agents"}
                className="flex-1 sm:flex-none px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold rounded-xl text-xs transition-all border border-white/20 shadow-sm disabled:opacity-50"
              >
                Disable All (Dormant)
              </button>
            </div>
          </div>

          {/* Autonomous Execution Safeguards */}
          <div className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <Zap className="w-5 h-5 text-amber-500" />
              <h4 className="font-black text-black text-base">Autonomous Execution & Closed-Loop Safeguards</h4>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 bg-slate-50 rounded-2xl border border-black flex items-center justify-between gap-3">
                <div>
                  <h5 className="font-black text-black text-xs">Auto-Execute Compliance Reminders</h5>
                  <p className="text-[11px] text-black/70">Allow Daily 06:00 Cron to notify traders/landlords on urgent expirations (&lt;7 days) with 7-day deduplication.</p>
                </div>
                <button
                  onClick={() => handleToggleAgent("autoExecuteComplianceDispatches")}
                  disabled={saving || !canMutate}
                  className={cn(
                    "w-12 h-7 rounded-full p-1 transition-colors relative border border-black shrink-0 disabled:opacity-50",
                    settings.autoExecuteComplianceDispatches ? "bg-emerald-500" : "bg-slate-300"
                  )}
                >
                  <motion.div
                    animate={{ x: settings.autoExecuteComplianceDispatches ? 20 : 0 }}
                    className="w-5 h-5 bg-white rounded-full shadow-md"
                  />
                </button>
              </div>

              <div className="p-4 bg-slate-50 rounded-2xl border border-black flex items-center justify-between gap-3">
                <div>
                  <h5 className="font-black text-black text-xs">Auto-Compliance Email Delivery</h5>
                  <p className="text-[11px] text-black/70">Also enqueue an email reminder when the Daily 06:00 Cron dispatches an urgent compliance alert.</p>
                </div>
                <button
                  onClick={() => handleToggleAgent("complianceEmailAlertsEnabled")}
                  disabled={saving || !canMutate}
                  className={cn(
                    "w-12 h-7 rounded-full p-1 transition-colors relative border border-black shrink-0 disabled:opacity-50",
                    settings.complianceEmailAlertsEnabled ? "bg-emerald-500" : "bg-slate-300"
                  )}
                >
                  <motion.div
                    animate={{ x: settings.complianceEmailAlertsEnabled ? 20 : 0 }}
                    className="w-5 h-5 bg-white rounded-full shadow-md"
                  />
                </button>
              </div>

              <div className="p-4 bg-slate-50 rounded-2xl border border-black flex items-center justify-between gap-3">
                <div>
                  <h5 className="font-black text-black text-xs">Queue Social Drafts Automatically</h5>
                  <p className="text-[11px] text-black/70">When enabled, generated social campaigns are persisted into the admin publishing queue (`social_campaign_queue`).</p>
                </div>
                <button
                  onClick={() => handleToggleAgent("autoPublishSocial")}
                  disabled={saving || !canMutate}
                  className={cn(
                    "w-12 h-7 rounded-full p-1 transition-colors relative border border-black shrink-0 disabled:opacity-50",
                    settings.autoPublishSocial ? "bg-emerald-500" : "bg-slate-300"
                  )}
                >
                  <motion.div
                    animate={{ x: settings.autoPublishSocial ? 20 : 0 }}
                    className="w-5 h-5 bg-white rounded-full shadow-md"
                  />
                </button>
              </div>

              <div className="p-4 bg-slate-50 rounded-2xl border border-black flex items-center justify-between gap-3">
                <div>
                  <h5 className="font-black text-black text-xs">Dispute Escrow Human-in-the-Loop Policy</h5>
                  <p className="text-[11px] text-black/70">AI proposes UK-standards settlements; final Stripe Connect escrow splits remain strictly locked to human Admin approval.</p>
                </div>
                <span className="text-[10px] font-black uppercase px-2.5 py-1 rounded-full bg-purple-100 text-black border border-black shrink-0">
                  Admin Gated · Escrow Protected
                </span>
              </div>
            </div>

            {/* Per-Agent Daily Cost & Run Guardrails */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-black flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div className="space-y-1">
                <h5 className="font-black text-black text-xs">Per-Agent Daily Spend & Run Cap Guardrails</h5>
                <p className="text-[11px] text-black/70">
                  Server-enforced daily ceiling per agent type. Exceeding either cap blocks further runs with HTTP 429; ≥3 consecutive failures trigger a Security Alert.
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col text-[11px] font-bold text-black gap-1">
                  Daily Spend Cap (£)
                  <input
                    id="per-agent-daily-budget-input"
                    type="number"
                    step="0.25"
                    min="0.25"
                    max="500"
                    value={dailyBudgetInput}
                    onChange={(e) => setDailyBudgetInput(e.target.value)}
                    disabled={!canMutate || saving}
                    className="w-28 px-2.5 py-1.5 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  />
                </label>
                <label className="flex flex-col text-[11px] font-bold text-black gap-1">
                  Daily Max Runs
                  <input
                    id="per-agent-daily-max-runs-input"
                    type="number"
                    step="1"
                    min="1"
                    max="1000"
                    value={dailyMaxRunsInput}
                    onChange={(e) => setDailyMaxRunsInput(e.target.value)}
                    disabled={!canMutate || saving}
                    className="w-28 px-2.5 py-1.5 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  />
                </label>
                <button
                  id="save-agent-guardrails-btn"
                  type="button"
                  onClick={handleSaveGuardrails}
                  disabled={!canMutate || saving}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black border border-black disabled:opacity-50"
                >
                  Save Guardrails
                </button>
              </div>
            </div>
          </div>

          {/* All 12 Individual Agent Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[
              {
                key: "sentinelGuardEnabled" as keyof AiAgentSettings,
                title: "Sentinel Security Guard",
                subtitle: "Sybil, Disposable Email & Flash Deal Abuse Defense",
                desc: "Scans live user accounts and flash deal pricing anomalies via 2-hour autonomous cron and on-demand server scans, with persistent mitigation actions.",
                activeLabel: "Active (Autonomous 2h Cron)",
                icon: <ShieldAlert className="w-6 h-6 text-rose-600" />,
                iconBg: "bg-rose-50 border-rose-200",
              },
              {
                key: "profileOptimizationCoachEnabled" as keyof AiAgentSettings,
                title: "Profile Optimization Coach",
                subtitle: "Auto-Bio, Skill Parity & Readiness Engine",
                desc: "Audits trader and homeowner profiles for wording, missing category tags, video selfie credentials, and Stripe payout readiness via public_flags sync.",
                activeLabel: "Active (On Signup & 14-Day Audit)",
                icon: <Sparkles className="w-6 h-6 text-amber-600" />,
                iconBg: "bg-amber-50 border-amber-200",
              },
              {
                key: "complianceGuardianEnabled" as keyof AiAgentSettings,
                title: "Compliance Guardian",
                subtitle: "Awaab's Law & Gas Safe / EICR / CP12 Auditor",
                desc: "Audits Gas Safe, EICR, PLI, and CP12 deadlines across up to 500 traders and 500 properties plus statutory Awaab's Law damp/mould tickets.",
                activeLabel: "Active (Daily 06:00 Cron)",
                icon: <ShieldAlert className="w-6 h-6 text-rose-600" />,
                iconBg: "bg-rose-50 border-rose-200",
              },
              {
                key: "disputeMediatorEnabled" as keyof AiAgentSettings,
                title: "Dispute Mediator & Arbitrator",
                subtitle: "UK Standards Evidence Triage & Settlement Proposals",
                desc: "Reviews all open disputed jobs server-side and drafts structured UK Consumer Rights Act settlement recommendations for admin sign-off.",
                activeLabel: "Active (On-Demand Server Scan)",
                icon: <ShieldCheck className="w-6 h-6 text-purple-600" />,
                iconBg: "bg-purple-50 border-purple-200",
              },
              {
                key: "financialIntelligenceEnabled" as keyof AiAgentSettings,
                title: "Financial Intelligence & Treasury",
                subtitle: "Live Pricing Catalog, Gotham SaaS & Stripe Ledger CFO",
                desc: "Computes real revenue, escrow commissions, Stripe rail fees, and live Gemini metered spend directly from Firestore platform config and ledger.",
                activeLabel: "Active (Live Server P&L)",
                icon: <DollarSign className="w-6 h-6 text-emerald-600" />,
                iconBg: "bg-emerald-50 border-emerald-200",
              },
              {
                key: "leadConciergeEnabled" as keyof AiAgentSettings,
                title: "Customer Lead Concierge",
                subtitle: "Job Spec Pre-Qualification & Diagnostic Summaries",
                desc: "Scores open homeowner job posts for photos, appliance details, and urgency, attaching concise diagnostic summaries directly to live jobs.",
                activeLabel: "Active (Server Queue Triage)",
                icon: <Sparkles className="w-6 h-6 text-sky-600" />,
                iconBg: "bg-sky-50 border-sky-200",
              },
              {
                key: "materialsArbitrageEnabled" as keyof AiAgentSettings,
                title: "Materials Arbitrage Agent",
                subtitle: "Benchmark Merchant Pricing & Trader Broadcasts",
                desc: "Analyses live job material lists against UK trade merchant benchmarks and dispatches targeted in-app broadcasts to local tradespeople.",
                activeLabel: "Active (On-Demand + Broadcast)",
                icon: <ShoppingBag className="w-6 h-6 text-emerald-600" />,
                iconBg: "bg-emerald-50 border-emerald-200",
              },
              {
                key: "traderChurnPredictorEnabled" as keyof AiAgentSettings,
                title: "Trader Churn Predictor",
                subtitle: "Live Quote Win-Rate & Contractor Retention Engine",
                desc: "Measures real Firestore quote submission activity and win rates per trader before prescribing redeemable retention offers.",
                activeLabel: "Active (Daily 07:00 Cron + Live Scan)",
                icon: <Users className="w-6 h-6 text-indigo-600" />,
                iconBg: "bg-indigo-50 border-indigo-200",
              },
              {
                key: "demandSurgePredictorEnabled" as keyof AiAgentSettings,
                title: "Weather & Demand Surge Predictor",
                subtitle: "Live Open-Meteo UK Weather & Supply Mobilizer",
                desc: "Combines live regional Open-Meteo weather telemetry with verified contractor supply to pre-alert on-call tradespeople ahead of demand spikes.",
                activeLabel: "Active (6h Weather Cron + Live Feed)",
                icon: <CloudLightning className="w-6 h-6 text-sky-600" />,
                iconBg: "bg-sky-50 border-sky-200",
              },
              {
                key: "socialCampaignEngineEnabled" as keyof AiAgentSettings,
                title: "Social Campaign Engine",
                subtitle: "Localized Multi-Channel Growth Copy Generator",
                desc: "Reads top active job categories and anonymized 4-star+ platform reviews server-side to draft localized growth campaigns.",
                activeLabel: "Active (On-Demand + Queue)",
                icon: <Megaphone className="w-6 h-6 text-indigo-600" />,
                iconBg: "bg-indigo-50 border-indigo-200",
              },
              {
                key: "selfHealingDiagnosticsEnabled" as keyof AiAgentSettings,
                title: "Supply Gaps & DB Diagnostics",
                subtitle: "Real Firestore Latency & Category Coverage Monitor",
                desc: "Measures live Firestore round-trip probe latency, flags trade categories with open demand but zero verified supply, and monitors KYC backlog.",
                activeLabel: "Active (Daily 07:30 Cron + Probe)",
                icon: <Zap className="w-6 h-6 text-amber-600" />,
                iconBg: "bg-amber-50 border-amber-200",
              },
              {
                key: "traderOutreachAgentEnabled" as keyof AiAgentSettings,
                title: "Trader Outreach CRM Agent",
                subtitle: "Directory Prospecting & Compliant Onboarding Packs",
                desc: "Generates compliant UK trade onboarding emails, WhatsApp intros, and call scripts (server-enforced toggle on AI endpoints).",
                activeLabel: "Active (Server-Gated CRM Packs)",
                icon: <UserPlus className="w-6 h-6 text-indigo-600" />,
                iconBg: "bg-indigo-50 border-indigo-200",
              },
            ].map((agent) => {
              const isEnabled = Boolean(settings[agent.key]);
              return (
                <div key={String(agent.key)} className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className={cn("p-3 rounded-2xl border", agent.iconBg)}>
                        {agent.icon}
                      </div>
                      <div>
                        <h3 className="font-black text-black text-base">{agent.title}</h3>
                        <p className="text-xs text-slate-600 font-medium">{agent.subtitle}</p>
                      </div>
                    </div>

                    <button
                      onClick={() => handleToggleAgent(agent.key)}
                      disabled={saving || !canMutate}
                      title={isReadOnly ? "Read-only admin access" : `Toggle ${agent.title}`}
                      className={cn(
                        "w-14 h-8 rounded-full p-1 transition-colors duration-300 relative border border-black shrink-0 disabled:opacity-50",
                        isEnabled ? "bg-emerald-500" : "bg-slate-300"
                      )}
                    >
                      <motion.div
                        animate={{ x: isEnabled ? 24 : 0 }}
                        className="w-6 h-6 bg-white rounded-full shadow-md"
                      />
                    </button>
                  </div>

                  <p className="text-xs text-slate-700 leading-relaxed">{agent.desc}</p>

                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-500">Status:</span>
                    <span className={cn("font-black uppercase tracking-wider", isEnabled ? "text-emerald-700" : "text-slate-500")}>
                      {isEnabled ? agent.activeLabel : "OFF (Dormant)"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* AI Dispute Mediator SubTab */}
      {activeSubTab === "disputes" && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-black shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-purple-600" />
                <h3 className="font-black text-slate-900 text-lg">AI Dispute Mediator & Guarantee Arbitrator</h3>
                <span className="bg-purple-100 text-purple-900 text-[10px] font-black px-2.5 py-0.5 rounded-full border border-purple-300 uppercase">
                  AnyTrader Guarantee
                </span>
              </div>
              <p className="text-xs text-slate-500 font-medium">
                Evaluates job specifications, quotes, photos/videos, and chat transcripts against UK building codes to resolve customer/trader quality or pricing disputes.
              </p>
            </div>

            <button
              onClick={() => loadDisputes()}
              className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-all flex items-center gap-2 border border-black shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Re-evaluate Open Disputes
            </button>
          </div>

          {disputes.length === 0 ? (
            <div className="bg-white rounded-3xl p-12 border border-black shadow-sm text-center space-y-3">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
              <h4 className="font-black text-slate-900 text-base">No Active Job Disputes</h4>
              <p className="text-xs text-slate-500 max-w-md mx-auto font-medium">
                All AnyTrader jobs are currently progressing smoothly or resolved with high customer satisfaction.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {disputes.map((c) => {
                const isExecuting = executingDisputeId === c.id;

                return (
                  <div key={c.id} className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-black text-slate-900 text-base">{c.category} Dispute</span>
                          <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2.5 py-0.5 rounded-full border border-slate-200">
                            {c.jobId}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 font-bold">
                          Customer: <span className="text-slate-900">{c.customerName}</span> | Trader: <span className="text-slate-900">{c.traderName}</span>
                        </p>
                      </div>

                      <div className="text-right">
                        <span className="text-xs font-bold text-slate-500">Amount in Dispute:</span>
                        <p className="text-lg font-black text-purple-700">£{c.amountInDispute}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-1.5">
                        <span className="font-bold text-slate-500 uppercase tracking-wider text-[10px]">Dispute Reason & Evidence:</span>
                        <p className="text-slate-800 font-medium leading-relaxed">{c.disputeReason}</p>
                        <p className="text-[11px] text-slate-500 font-medium italic pt-1 border-t border-slate-200">
                          {c.evidenceSummary}
                        </p>
                      </div>

                      <div className="bg-purple-50/80 p-4 rounded-2xl border border-purple-200 space-y-2">
                        <span className="font-bold text-purple-900 uppercase tracking-wider text-[10px] flex items-center gap-1">
                          <Sparkles className="w-3 h-3 text-purple-600" />
                          AI 1st-Stage Settlement Proposal:
                        </span>

                        <div className="flex items-center justify-between text-xs font-bold">
                          <span className="text-emerald-800">Trader Payout: £{c.proposedSettlement.traderPayout}</span>
                          <span className="text-rose-800">Customer Refund: £{c.proposedSettlement.customerRefund}</span>
                        </div>

                        <p className="text-purple-950 font-bold leading-relaxed">
                          {c.proposedSettlement.actionRequired}
                        </p>

                        <p className="text-[11px] text-purple-800 font-medium border-t border-purple-200 pt-1.5">
                          <strong className="text-purple-950">UK Code Rationale:</strong> {c.proposedSettlement.rationale}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                      <span className="text-slate-500 font-medium">Logged: {new Date(c.createdAt).toLocaleDateString("en-GB")}</span>
                      <div className="flex items-center gap-2">
                        <button
                          id={`execute-dispute-settlement-btn-${c.id}`}
                          onClick={() => handleOpenDisputeInConsole(c)}
                          disabled={isExecuting}
                          className="px-4 py-2 bg-purple-700 hover:bg-purple-800 text-white rounded-xl font-bold transition-all border border-black text-xs shadow-sm flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {isExecuting ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              Opening Disputes Console...
                            </>
                          ) : (
                            <>
                              <ExternalLink className="w-3.5 h-3.5" />
                              Review & Settle in Disputes Console
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Compliance & Certification Guardian SubTab */}
      {activeSubTab === "compliance" && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-black shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-rose-600" />
                <h3 className="font-black text-black text-lg">Compliance & Certification Guardian</h3>
                <span className="bg-rose-100 text-black text-[10px] font-black px-2.5 py-0.5 rounded-full border border-black uppercase">
                  Statutory Audit
                </span>
              </div>
              <p className="text-xs text-slate-600 font-medium">
                Audits up to 500 traders (Gas Safe, EICR, PLI), 500 properties (CP12/EICR expirations), and Awaab's Law damp/mould SLA tickets server-side.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-xs font-bold text-black cursor-pointer">
                <input
                  type="checkbox"
                  checked={complianceAlsoEmail}
                  onChange={(e) => setComplianceAlsoEmail(e.target.checked)}
                  disabled={!canMutate}
                  className="rounded border-black accent-rose-600"
                />
                <Mail className="w-3.5 h-3.5 text-rose-700" />
                Also Email
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs font-bold text-black cursor-pointer">
                <input
                  type="checkbox"
                  checked={complianceAlsoPush}
                  onChange={(e) => setComplianceAlsoPush(e.target.checked)}
                  disabled={!canMutate}
                  className="rounded border-black accent-rose-600"
                />
                <Bell className="w-3.5 h-3.5 text-rose-700" />
                Also Push
              </label>
              <button
                onClick={() => loadCompliance()}
                className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-all flex items-center gap-2 border border-black shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Run Compliance Audit
              </button>
            </div>
          </div>

          {complianceAlerts.length === 0 ? (
            <div className="bg-white rounded-3xl p-12 border border-black shadow-sm text-center space-y-3">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
              <h4 className="font-black text-black text-base">100% Legal & Certification Compliance</h4>
              <p className="text-xs text-slate-600 max-w-md mx-auto font-medium">
                All Gas Safe, EICR, PLI, CP12, and Awaab's Law statutory deadlines across scanned records are current.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {complianceAlerts.map((a) => {
                const isExecuting = executingComplianceId === a.id;

                return (
                  <div key={a.id} className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-black text-black text-base">{a.entityName}</span>
                          <span className="text-[10px] font-bold text-rose-800 bg-rose-50 px-2.5 py-0.5 rounded-full border border-rose-200 uppercase">
                            {a.issueType.replace(/_/g, " ")}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 font-medium">{a.details}</p>
                      </div>

                      <div className="text-right">
                        <span className="text-xs font-bold text-slate-500">Deadline Notice:</span>
                        <p className="text-lg font-black text-rose-700">{a.daysRemaining} Days Remaining</p>
                      </div>
                    </div>

                    <div className="bg-rose-50/70 p-4 rounded-2xl border border-rose-200 space-y-1.5 text-xs">
                      <span className="font-bold text-rose-900 uppercase tracking-wider text-[10px] flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-rose-600" />
                        Guardian Recommended Action:
                      </span>
                      <p className="text-black font-bold leading-relaxed">{a.recommendedAction}</p>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                      <span className="text-slate-500 font-medium">Audited: {new Date(a.auditDate).toLocaleDateString("en-GB")}</span>
                      <div className="flex items-center gap-2">
                        {a.autoActionTaken || a.status === "reminder_sent" ? (
                          <span className="bg-emerald-100 text-black text-[10px] font-black px-2.5 py-1 rounded-full border border-black">
                            Compliance Notice Dispatched
                          </span>
                        ) : (
                          <button
                            id={`dispatch-compliance-pro-btn-${a.id}`}
                            onClick={() => handleDispatchComplianceReminder(a)}
                            disabled={isExecuting || !canMutate}
                            title={isReadOnly ? "Read-only admin access" : "Send real in-app compliance notice"}
                            className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl font-bold transition-all border border-black text-xs shadow-sm flex items-center gap-1.5 disabled:opacity-50"
                          >
                            {isExecuting ? (
                              <>
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                Sending Notice...
                              </>
                            ) : (
                              <>
                                <Send className="w-3.5 h-3.5" />
                                Send In-App Compliance Notice
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Financial Treasury SubTab */}
      {activeSubTab === "finances" && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-black shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <DollarSign className="w-5 h-5 text-emerald-600" />
                <h3 className="font-black text-black text-lg">Financial Intelligence & Treasury Agent</h3>
                <span className="bg-emerald-100 text-black text-[10px] font-black px-2.5 py-0.5 rounded-full border border-black uppercase">
                  Live Pricing Catalog & Ledger
                </span>
              </div>
              <p className="text-xs text-slate-600 font-medium">
                Live server computation of AnyTrader escrow commissions, trader tier subscriptions, B2B Gotham SaaS doors, Stripe rail fees, and metered Gemini spend.
              </p>
            </div>

            <div className="flex items-center gap-2">
              {(["daily", "weekly", "monthly", "yearly"] as const).map((tf) => (
                <button
                  key={tf}
                  onClick={() => setFinTimeframe(tf)}
                  className={cn(
                    "px-3 py-1.5 rounded-xl text-xs font-bold capitalize transition-all border border-black",
                    finTimeframe === tf ? "bg-slate-900 text-white" : "bg-white text-black hover:bg-slate-100"
                  )}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>

          {financials && (() => {
            const revItems = financials.revenueBreakdown || [];
            const outItems = financials.outgoingBreakdown || financials.outgoingsBreakdown || [];
            const cfoRecs = financials.optimizationSuggestions || financials.aiOptimizationRecommendations || [];
            return (
              <div className="space-y-6">
                {/* Summary KPI Row */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white p-5 rounded-3xl border border-black shadow-sm space-y-1">
                    <span className="text-[11px] font-bold text-slate-500 uppercase">Total Platform Revenue</span>
                    <p className="text-2xl font-black text-emerald-700">£{(financials.totalRevenue ?? 0).toFixed(2)}</p>
                    <span className="text-[10px] font-bold text-slate-500">Commissions + Subs + Gotham</span>
                  </div>
                  <div className="bg-white p-5 rounded-3xl border border-black shadow-sm space-y-1">
                    <span className="text-[11px] font-bold text-slate-500 uppercase">Gross Escrow Volume</span>
                    <p className="text-2xl font-black text-black">£{(financials.grossEscrowVolume ?? 0).toFixed(2)}</p>
                    <span className="text-[10px] font-bold text-slate-500">Settled / Completed GMV</span>
                  </div>
                  <div className="bg-white p-5 rounded-3xl border border-black shadow-sm space-y-1">
                    <span className="text-[11px] font-bold text-slate-500 uppercase">Direct Variable Outgoings</span>
                    <p className="text-2xl font-black text-rose-700">£{(financials.totalOutgoings ?? 0).toFixed(2)}</p>
                    <span className="text-[10px] font-bold text-slate-500">Stripe Rail + Live Gemini Spend</span>
                  </div>
                  <div className="bg-white p-5 rounded-3xl border border-black shadow-sm space-y-1">
                    <span className="text-[11px] font-bold text-slate-500 uppercase">Net Operating Profit</span>
                    <p className="text-2xl font-black text-black">£{(financials.netProfit ?? 0).toFixed(2)} ({(financials.profitMarginPct ?? 0).toFixed(1)}%)</p>
                    <span className="text-[10px] font-bold text-emerald-800 block">
                      {financials.dataScope
                        ? `Scanned ${financials.dataScope.usersScanned}/${financials.dataScope.totalUsersCount ?? financials.dataScope.usersScanned} users • ${financials.dataScope.jobsScanned}/${financials.dataScope.totalJobsCount ?? financials.dataScope.jobsScanned} jobs • ${financials.dataScope.ledgerEntriesScanned}/${financials.dataScope.totalLedgerCount ?? financials.dataScope.ledgerEntriesScanned} ledger`
                        : "Live Firestore Snapshot"}
                    </span>
                    {financials.dataScope?.isSampled && (
                      <span className="inline-block mt-1 text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-amber-100 text-black border border-black">
                        Sampled &gt;500 docs · Exact Totals Shown
                      </span>
                    )}
                  </div>
                </div>

                {/* Revenue & Outgoings Breakdown */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-3">
                    <h4 className="font-black text-black text-sm uppercase tracking-wider">Revenue Breakdown ({financials.timeframe})</h4>
                    <div className="space-y-3">
                      {revItems.map((item, idx) => (
                        <div key={idx} className="space-y-1">
                          <div className="flex items-center justify-between text-xs font-bold text-black">
                            <span>{item.source || item.label}</span>
                            <span>£{(item.amount ?? 0).toFixed(2)} ({item.percentage ?? 0}%)</span>
                          </div>
                          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
                            <div
                              className="h-full bg-emerald-600 rounded-full"
                              style={{ width: `${Math.min(100, Math.max(2, item.percentage ?? 0))}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-3">
                    <h4 className="font-black text-black text-sm uppercase tracking-wider">Metered Outgoings Breakdown</h4>
                    <div className="space-y-3">
                      {outItems.map((item, idx) => (
                        <div key={idx} className="space-y-1">
                          <div className="flex items-center justify-between text-xs font-bold text-black">
                            <span>{item.category || item.label}</span>
                            <span>£{(item.amount ?? 0).toFixed(2)} ({item.percentage ?? 0}%)</span>
                          </div>
                          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
                            <div
                              className="h-full bg-rose-500 rounded-full"
                              style={{ width: `${Math.min(100, Math.max(2, item.percentage ?? 0))}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Gemini CFO Optimization Recommendations */}
                {cfoRecs.length > 0 && (
                  <div className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-3">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-emerald-600" />
                      <h4 className="font-black text-black text-sm uppercase tracking-wider">AI CFO Optimization Recommendations</h4>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {cfoRecs.map((rec, idx) => (
                        <div key={idx} className="p-4 bg-slate-50 rounded-2xl border border-black space-y-1.5 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-black text-black">{rec.category}</span>
                            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-100 text-black border border-black">
                              {rec.impact}
                            </span>
                          </div>
                          <p className="text-slate-700 font-medium leading-relaxed">{rec.suggestion}</p>
                          {rec.potentialMonthlySavings && (
                            <p className="text-emerald-700 font-black pt-1">{rec.potentialMonthlySavings}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {/* Customer Concierge SubTab */}
      {activeSubTab === "concierge" && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-black shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-sky-600" />
                <h3 className="font-black text-black text-lg">AI Customer Concierge & Lead Pre-Qualifier</h3>
                <span className="bg-sky-100 text-black text-[10px] font-black px-2.5 py-0.5 rounded-full border border-black uppercase">
                  Lead Quality Maximizer
                </span>
              </div>
              <p className="text-xs text-slate-600 font-medium">
                Evaluates open homeowner job posts server-side for diagnostic clarity, photos, and urgency, allowing 1-click attachment of structured summaries onto live jobs.
              </p>
            </div>

            <button
              onClick={() => loadLeads()}
              className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-all flex items-center gap-2 border border-black shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Scan Lead Queue
            </button>
          </div>

          {leads.length === 0 ? (
            <div className="bg-white rounded-3xl p-12 border border-black shadow-sm text-center space-y-3">
              <CheckCircle2 className="w-10 h-10 text-sky-500 mx-auto" />
              <h4 className="font-black text-black text-base">All Inbound Jobs Pre-Qualified</h4>
              <p className="text-xs text-slate-600 max-w-md mx-auto font-medium">
                No raw unstructured open homeowner job requests pending triage.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {leads.map((l) => {
                const isAttaching = attachingLeadId === l.id;
                const isAttached = Boolean(l.alreadyAttached);
                return (
                  <div key={l.id} className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                      <div>
                        <span className="font-black text-black text-sm">{l.rawJobTitle || l.category}</span>
                        <span className="ml-2 text-[11px] font-bold text-slate-500">#{l.jobId} • {l.category}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-black text-black bg-slate-100 px-2.5 py-0.5 rounded-full border border-black">
                          Spec Score: {l.qualityScore}/100
                        </span>
                        <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                          {isAttached ? "Attached to Live Job" : l.status === "prequalified" ? "Pre-Qualified" : "Draft Ready"}
                        </span>
                      </div>
                    </div>
                    <p className="text-xs text-black font-medium leading-relaxed">{l.conciergeSummary}</p>
                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                      <span className="text-slate-500 font-medium">
                        Customer: {l.customerName} • Media: {l.structuredPassportSpec?.photoVideoAttached ? "Attached" : "Missing"}
                      </span>
                      {!isAttached && (
                        <button
                          onClick={() => handleAttachConciergeSummary(l)}
                          disabled={isAttaching || !canMutate}
                          title={isReadOnly ? "Read-only admin access" : "Attach summary directly to Firestore job"}
                          className="px-3.5 py-1.5 bg-sky-600 hover:bg-sky-500 text-white rounded-xl font-bold transition-all border border-black text-xs shadow-sm flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {isAttaching ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              Attaching...
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Attach Summary to Live Job
                            </>
                          )}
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

      {/* Sentinel Threats SubTab */}
      {activeSubTab === "threats" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-lg flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-rose-500" />
              Sentinel Security Threat Logs
            </h3>
          </div>

          {threats.length === 0 ? (
            <div className="bg-white rounded-3xl p-12 text-center space-y-3 border border-black shadow-sm">
              <ShieldCheck className="w-12 h-12 text-emerald-500 mx-auto" />
              <h4 className="font-bold text-slate-800 text-base">No Active Security Threats</h4>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Platform registrations, IP velocity, and disposable domains are all within safe operational thresholds.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {threats.map((t) => (
                <div key={t.id} className="bg-white rounded-3xl p-5 border border-black shadow-sm space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="bg-rose-100 text-rose-800 text-xs font-bold px-2.5 py-1 rounded-full border border-rose-300">
                      {t.type.toUpperCase()}
                    </span>
                    <span className="text-xs text-slate-400">{new Date(t.detectedAt).toLocaleTimeString()}</span>
                  </div>
                  <p className="text-xs text-slate-700 font-medium">{t.details}</p>
                  <p className="text-xs font-bold text-emerald-600">Action: {t.status}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Social Campaigns SubTab */}
      {activeSubTab === "campaigns" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-lg flex items-center gap-2">
              <Megaphone className="w-5 h-5 text-indigo-600" />
              Real-Time Social Growth Campaigns
            </h3>
          </div>

          {campaigns.length === 0 ? (
            <div className="bg-white rounded-3xl p-12 text-center space-y-3 border border-black shadow-sm">
              <Megaphone className="w-12 h-12 text-slate-400 mx-auto" />
              <h4 className="font-bold text-slate-800 text-base">No Draft Campaigns in Queue</h4>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Trigger a manual sweep to generate fresh localized marketing posts.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {campaigns.map((c) => (
                <div key={c.id} className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="bg-indigo-100 text-indigo-900 text-xs font-bold px-3 py-1 rounded-full border border-indigo-300">
                      {c.platform.toUpperCase()}
                    </span>
                    <span className="text-xs text-slate-400">{new Date(c.createdAt).toLocaleTimeString()}</span>
                  </div>
                  <h4 className="font-black text-slate-900 text-base">{c.headline}</h4>
                  <p className="text-xs text-slate-600 whitespace-pre-wrap">{c.bodyText}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Diagnostics SubTab */}
      {activeSubTab === "diagnostics" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-lg flex items-center gap-2">
              <Zap className="w-5 h-5 text-amber-500" />
              Supply Gaps & Database Health
            </h3>
          </div>

          {diagnostics.length === 0 ? (
            <div className="bg-white rounded-3xl p-12 text-center space-y-3 border border-black shadow-sm">
              <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto" />
              <h4 className="font-bold text-slate-800 text-base">All Telemetry Healthy</h4>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                No active supply shortages or index errors detected.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {diagnostics.map((d) => (
                <div key={d.id} className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="bg-amber-100 text-amber-900 text-xs font-bold px-3 py-1 rounded-full border border-amber-300">
                      {d.category.toUpperCase()}
                    </span>
                  </div>
                  <h4 className="font-black text-slate-900 text-base">{d.title}</h4>
                  <p className="text-xs text-slate-600">{d.description}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
