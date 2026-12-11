import React, { useEffect, useState } from "react";
import {
  Bot,
  Key,
  Shield,
  ShieldAlert,
  ShieldCheck,
  RefreshCw,
  Copy,
  Check,
  Plus,
  Pause,
  Play,
  Trash2,
  Loader2,
  Lock,
  Activity,
  PoundSterling,
  Database,
  AlertTriangle,
  Gift,
} from "lucide-react";
import { toast } from "sonner";
import { getApiUrl } from "@/src/lib/apiUrl";
import { useAdminCapabilities } from "@/src/lib/adminCapabilities";

interface AdminIntelligenceApiTabProps {
  user: any;
}

const SCOPE_LABELS: Record<string, { label: string; desc: string }> = {
  "benchmarks:read": {
    label: "UK Price Benchmarks",
    desc: "Aggregated k-anonymous UK trade prices & durations",
  },
  "training:jobs_read": {
    label: "Opted-In Training Jobs",
    desc: "PII-scrubbed, outward-postcode-only opted-in job scopes",
  },
  "training:property_read": {
    label: "Opted-In Property Intel",
    desc: "Anonymized property maintenance & lifecycle signals",
  },
  "revocations:read": {
    label: "Revocation Manifest Feed",
    desc: "Mandatory GDPR/consent withdrawal purge tokens",
  },
};

export default function AdminIntelligenceApiTab({ user }: AdminIntelligenceApiTabProps) {
  const { canMutate, isReadOnly, label: adminTierLabel } = useAdminCapabilities();
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<any>(null);
  const [isRetraining, setIsRetraining] = useState(false);
  const [isUpdatingConfig, setIsUpdatingConfig] = useState(false);
  const [isMinting, setIsMinting] = useState(false);
  const [busyKeyId, setBusyKeyId] = useState<string | null>(null);
  const [newlyMintedSecret, setNewlyMintedSecret] = useState<{
    partnerName: string;
    rawApiKey: string;
    keyPrefix: string;
  } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Mint Form State
  const [partnerName, setPartnerName] = useState("");
  const [partnerEmail, setPartnerEmail] = useState("");
  const [organization, setOrganization] = useState("");
  const [licenseTier, setLicenseTier] = useState<"sandbox_eval" | "growth_api" | "enterprise_license">("growth_api");
  const [selectedScopes, setSelectedScopes] = useState<string[]>([
    "benchmarks:read",
    "training:jobs_read",
    "revocations:read",
  ]);
  const [allowedIpsText, setAllowedIpsText] = useState("");
  const [rateLimitPerMinute, setRateLimitPerMinute] = useState("60");
  const [dailyRecordQuota, setDailyRecordQuota] = useState("2500");
  const [expiresInDays, setExpiresInDays] = useState("90");

  // Periodic Amber Zone Opt-In Campaign & Perks State
  const [amberEnabled, setAmberEnabled] = useState(true);
  const [amberIntervalDays, setAmberIntervalDays] = useState("90");
  const [amberMaxDeclines, setAmberMaxDeclines] = useState("3");
  const [amberHomeownerPerkId, setAmberHomeownerPerkId] = useState("emergency_boost_credit");
  const [amberTraderPerkId, setAmberTraderPerkId] = useState("profile_visibility_boost_14d");
  const [amberCustomHeadline, setAmberCustomHeadline] = useState("");
  const [amberCustomSubtext, setAmberCustomSubtext] = useState("");
  const [isSavingAmberCampaign, setIsSavingAmberCampaign] = useState(false);

  const fetchOverview = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl("/api/admin/intelligence/overview"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to load AI intelligence overview.");
      setOverview(data);
      if (data.amberCampaign) {
        setAmberEnabled(data.amberCampaign.enabled !== false);
        setAmberIntervalDays(String(data.amberCampaign.promptIntervalDays || 90));
        setAmberMaxDeclines(String(data.amberCampaign.maxPromptDeclines || 3));
        setAmberHomeownerPerkId(data.amberCampaign.homeownerPerkId || "emergency_boost_credit");
        setAmberTraderPerkId(data.amberCampaign.traderPerkId || "profile_visibility_boost_14d");
        setAmberCustomHeadline(data.amberCampaign.customHeadline || "");
        setAmberCustomSubtext(data.amberCampaign.customSubtext || "");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to load AI Intelligence console.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchOverview();
  }, [user?.uid]);

  const handleSaveAmberCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate || isSavingAmberCampaign || !user) return;
    setIsSavingAmberCampaign(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl("/api/admin/intelligence/amber-campaign"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          enabled: amberEnabled,
          promptIntervalDays: Math.max(7, Math.min(365, Number(amberIntervalDays) || 90)),
          maxPromptDeclines: Math.max(1, Math.min(5, Number(amberMaxDeclines) || 3)),
          homeownerPerkId: amberHomeownerPerkId,
          traderPerkId: amberTraderPerkId,
          customHeadline: amberCustomHeadline.trim() || undefined,
          customSubtext: amberCustomSubtext.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to save Amber opt-in campaign.");
      setOverview((prev: any) => (prev ? { ...prev, amberCampaign: data.amberCampaign } : prev));
      toast.success("Periodic Amber Zone opt-in campaign & real-time perks updated.");
    } catch (err: any) {
      toast.error(err?.message || "Unable to save Amber opt-in campaign.");
    } finally {
      setIsSavingAmberCampaign(false);
    }
  };

  const handleTierChange = (nextTier: "sandbox_eval" | "growth_api" | "enterprise_license") => {
    setLicenseTier(nextTier);
    const tierCfg = overview?.tiers?.[nextTier];
    if (tierCfg) {
      setRateLimitPerMinute(String(tierCfg.defaultRateLimitPerMinute));
      setDailyRecordQuota(String(tierCfg.defaultDailyRecordQuota));
      setSelectedScopes((prev) => {
        const filtered = prev.filter((s) => tierCfg.allowedScopes.includes(s));
        return filtered.length > 0 ? filtered : [...tierCfg.allowedScopes];
      });
    }
  };

  const toggleScope = (scope: string) => {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  };

  const handleToggleGlobalFlag = async (field: "autoTrainEnabled" | "externalPartnerApiEnabled", value: boolean) => {
    if (!canMutate || isUpdatingConfig || !user) return;
    setIsUpdatingConfig(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl("/api/admin/intelligence/config"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ [field]: value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to update governance setting.");
      setOverview((prev: any) => (prev ? { ...prev, config: data.config } : prev));
      toast.success(
        field === "externalPartnerApiEnabled"
          ? value
            ? "Third-Party Partner API Gateway ENABLED."
            : "GLOBAL KILL SWITCH ACTIVATED: All Partner API keys paused immediately."
          : value
          ? "Built-In AI Bot Auto-Training ENABLED."
          : "Built-In AI Bot Auto-Training PAUSED."
      );
    } catch (err: any) {
      toast.error(err?.message || "Unable to update config.");
    } finally {
      setIsUpdatingConfig(false);
    }
  };

  const handleRetrainNow = async () => {
    if (!canMutate || isRetraining || !user) return;
    setIsRetraining(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl("/api/admin/intelligence/bot/retrain"), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Auto-training cycle failed.");
      toast.success(
        `Built-In AI Bot retrained (v${data.snapshot?.version}): ${data.snapshot?.consentedJobsIncluded || 0} consented jobs across ${data.snapshot?.categoriesTrainedCount || 0} trade categories.`
      );
      await fetchOverview();
    } catch (err: any) {
      toast.error(err?.message || "Failed to retrain AI bot.");
    } finally {
      setIsRetraining(false);
    }
  };

  const handleMintKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate || isMinting || !user) return;
    if (!partnerName.trim() || !partnerEmail.trim()) {
      toast.error("Partner name and contact email are required.");
      return;
    }
    if (selectedScopes.length === 0) {
      toast.error("Select at least one API scope.");
      return;
    }
    setIsMinting(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl("/api/admin/intelligence/partner-keys"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          partnerName: partnerName.trim(),
          partnerEmail: partnerEmail.trim(),
          organization: organization.trim() || undefined,
          licenseTier,
          scopes: selectedScopes,
          allowedIps: allowedIpsText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          rateLimitPerMinute: Number(rateLimitPerMinute) || 60,
          dailyRecordQuota: Number(dailyRecordQuota) || 2500,
          expiresInDays: Number(expiresInDays) || 90,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to create Partner API key.");

      setNewlyMintedSecret({
        partnerName: data.key.partnerName,
        rawApiKey: data.rawApiKey,
        keyPrefix: data.key.keyPrefix,
      });
      setCopiedSecret(false);
      setPartnerName("");
      setPartnerEmail("");
      setOrganization("");
      setAllowedIpsText("");
      toast.success("Partner API key created. Copy the secret now — it will never be displayed again.");
      await fetchOverview();
    } catch (err: any) {
      toast.error(err?.message || "Could not mint API key.");
    } finally {
      setIsMinting(false);
    }
  };

  const handleKeyStatusChange = async (
    keyId: string,
    status: "active" | "suspended" | "revoked"
  ) => {
    if (!canMutate || !user) return;
    setBusyKeyId(keyId);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl(`/api/admin/intelligence/partner-keys/${keyId}/status`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          status,
          reason: `Admin set key status to ${status}`,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Status update failed.");
      toast.success(`API key ${status.toUpperCase()}.`);
      await fetchOverview();
    } catch (err: any) {
      toast.error(err?.message || "Failed to update API key status.");
    } finally {
      setBusyKeyId(null);
    }
  };

  const handleRotateKey = async (keyId: string) => {
    if (!canMutate || !user) return;
    setBusyKeyId(keyId);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl(`/api/admin/intelligence/partner-keys/${keyId}/rotate`), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Key rotation failed.");
      setNewlyMintedSecret({
        partnerName: data.key.partnerName,
        rawApiKey: data.rawApiKey,
        keyPrefix: data.key.keyPrefix,
      });
      setCopiedSecret(false);
      toast.success("Key rotated. Old secret invalidated immediately.");
      await fetchOverview();
    } catch (err: any) {
      toast.error(err?.message || "Failed to rotate API key.");
    } finally {
      setBusyKeyId(null);
    }
  };

  const handleCopySecret = async () => {
    if (!newlyMintedSecret) return;
    try {
      await navigator.clipboard.writeText(newlyMintedSecret.rawApiKey);
      setCopiedSecret(true);
      toast.success("Partner API key copied to clipboard.");
    } catch {
      toast.error("Copy failed. Please copy the key manually.");
    }
  };

  if (loading && !overview) {
    return (
      <div className="p-8 flex items-center justify-center gap-2 text-sm font-bold text-black">
        <Loader2 className="w-5 h-5 animate-spin" />
        Loading AI Intelligence &amp; Partner API Console...
      </div>
    );
  }

  const metrics = overview?.metrics || {};
  const config = overview?.config || { autoTrainEnabled: true, externalPartnerApiEnabled: true };
  const snapshot = overview?.activeSnapshot || null;
  const partnerKeys = overview?.partnerKeys || [];
  const auditLogs = overview?.auditLogs || [];
  const allowedScopesForSelectedTier: string[] =
    overview?.tiers?.[licenseTier]?.allowedScopes || Object.keys(SCOPE_LABELS);

  return (
    <div className="p-5 sm:p-6 space-y-6 text-black">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-black text-black flex items-center gap-2">
            <Bot className="w-5 h-5 text-blue-700" />
            AI Bot Auto-Training &amp; Third-Party Partner API Control
          </h3>
          <p className="text-xs text-black mt-0.5">
            Manage automated UK platform-data training for AnyTrader AI, user consent telemetry, commercial partner API keys, and anti-misuse kill switches.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchOverview()}
            className="px-3 py-2 bg-white text-black text-xs font-black rounded-xl border border-black hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            disabled={!canMutate || isRetraining}
            onClick={handleRetrainNow}
            className="px-4 py-2 bg-slate-900 text-white text-xs font-black rounded-xl border border-black hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
          >
            {isRetraining ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bot className="w-3.5 h-3.5" />}
            {isRetraining ? "Training..." : "Retrain Built-In Bot Now"}
          </button>
        </div>
      </div>

      {isReadOnly && (
        <div className="p-3 bg-amber-50 border border-black rounded-xl text-xs font-bold text-black flex items-center gap-2">
          <Lock className="w-4 h-4 text-amber-700 shrink-0" />
          Read-only view ({adminTierLabel}): You can inspect snapshots, partner keys, and security logs, but mutating actions are disabled.
        </div>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 bg-white rounded-2xl border border-black space-y-1">
          <p className="text-[10px] font-black uppercase tracking-wider text-black flex items-center gap-1">
            <Database className="w-3.5 h-3.5 text-blue-700" /> Bot Trained Jobs
          </p>
          <p className="text-2xl font-black text-black">
            {snapshot ? snapshot.consentedJobsIncluded : 0}
          </p>
          <p className="text-[11px] font-bold text-black">
            {snapshot ? `v${snapshot.version} • ${snapshot.categoriesTrainedCount} trades` : "Not trained yet"}
          </p>
        </div>

        <div className="p-4 bg-white rounded-2xl border border-black space-y-1">
          <p className="text-[10px] font-black uppercase tracking-wider text-black flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" /> Consent Status
          </p>
          <p className="text-2xl font-black text-black">{metrics.externalOptInCount || 0} Opt-In</p>
          <p className="text-[11px] font-bold text-black">
            {metrics.internalOptOutCount || 0} internal opt-outs • {metrics.revocationNoticeCount || 0} revocations
          </p>
        </div>

        <div className="p-4 bg-white rounded-2xl border border-black space-y-1">
          <p className="text-[10px] font-black uppercase tracking-wider text-black flex items-center gap-1">
            <PoundSterling className="w-3.5 h-3.5 text-emerald-700" /> Partner API Revenue
          </p>
          <p className="text-2xl font-black text-black">
            £{(metrics.estimatedMonthlyPartnerRevenueGbp || 0).toLocaleString()}
          </p>
          <p className="text-[11px] font-bold text-black">
            {metrics.activeKeyCount || 0} active keys • {metrics.suspendedKeyCount || 0} suspended
          </p>
        </div>

        <div className="p-4 bg-white rounded-2xl border border-black space-y-1">
          <p className="text-[10px] font-black uppercase tracking-wider text-black flex items-center gap-1">
            <ShieldAlert className="w-3.5 h-3.5 text-red-700" /> Blocked Misuse Events
          </p>
          <p className="text-2xl font-black text-black">{metrics.blockedMisuseCount || 0}</p>
          <p className="text-[11px] font-bold text-black">
            Auto-suspends after 5 security strikes
          </p>
        </div>
      </div>

      {/* Master Governance Kill Switches */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-4 bg-white rounded-2xl border border-black flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-black text-black">Built-In AI Bot Auto-Training (Every 6h)</p>
            <p className="text-xs text-black mt-0.5">
              Automatically distills consented UK jobs into real-time pricing &amp; diagnostic benchmarks for TradeBot while strictly excluding opted-out accounts.
            </p>
          </div>
          <button
            type="button"
            disabled={!canMutate || isUpdatingConfig}
            onClick={() => void handleToggleGlobalFlag("autoTrainEnabled", !config.autoTrainEnabled)}
            className={`px-4 py-2 rounded-xl border border-black text-xs font-black shrink-0 cursor-pointer disabled:opacity-40 ${
              config.autoTrainEnabled ? "bg-emerald-600 text-white" : "bg-slate-200 text-black"
            }`}
          >
            {config.autoTrainEnabled ? "ACTIVE" : "PAUSED"}
          </button>
        </div>

        <div className="p-4 bg-white rounded-2xl border border-black flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-black text-black flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-red-600" />
              Third-Party Partner API Master Switch
            </p>
            <p className="text-xs text-black mt-0.5">
              Emergency kill switch for <span className="font-mono">/api/v1/partner/*</span>. Pausing immediately blocks all external partner keys with HTTP 503.
            </p>
          </div>
          <button
            type="button"
            disabled={!canMutate || isUpdatingConfig}
            onClick={() =>
              void handleToggleGlobalFlag("externalPartnerApiEnabled", !config.externalPartnerApiEnabled)
            }
            className={`px-4 py-2 rounded-xl border border-black text-xs font-black shrink-0 cursor-pointer disabled:opacity-40 ${
              config.externalPartnerApiEnabled ? "bg-emerald-600 text-white" : "bg-red-600 text-white"
            }`}
          >
            {config.externalPartnerApiEnabled ? "GATEWAY LIVE" : "KILLED / PAUSED"}
          </button>
        </div>
      </div>

      {/* Periodic Amber Zone Opt-In Dialog & Real-Time Perks Manager */}
      <form
        onSubmit={handleSaveAmberCampaign}
        className="p-5 bg-white rounded-2xl border border-black space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-black text-black flex items-center gap-2">
              <Gift className="w-4 h-4 text-emerald-700" />
              Periodic Amber Zone Opt-In Dialog &amp; Real-Time Role Perks
            </h4>
            <p className="text-xs text-black mt-0.5">
              Green Zone aggregated stats (k ≥ 5) run automatically with zero onboarding friction. Configure the periodic opt-in prompt for Amber Zone record-level data, real-time rewards, and hard 3-decline suppression.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="px-2.5 py-1 bg-slate-100 border border-black rounded-lg text-[10px] font-black text-black">
              {metrics.amberPerksClaimedCount || 0} perks claimed • {metrics.amberPermanentlySuppressedCount || 0} stopped (3x/never)
            </span>
            <button
              type="button"
              disabled={!canMutate}
              onClick={() => setAmberEnabled((v) => !v)}
              className={`px-3 py-1.5 rounded-xl border border-black text-xs font-black cursor-pointer disabled:opacity-40 ${
                amberEnabled ? "bg-emerald-600 text-white" : "bg-slate-200 text-black"
              }`}
            >
              {amberEnabled ? "CAMPAIGN ON" : "CAMPAIGN OFF"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-black text-black mb-1">
              Repeat Prompt Every (Days)
            </label>
            <input
              type="number"
              min={7}
              max={365}
              disabled={!canMutate}
              value={amberIntervalDays}
              onChange={(e) => setAmberIntervalDays(e.target.value)}
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
            <p className="text-[10px] text-black mt-0.5">Default: 90 days (every 3 months)</p>
          </div>

          <div>
            <label className="block text-[11px] font-black text-black mb-1">
              Max Declines Before Permanent Stop
            </label>
            <input
              type="number"
              min={1}
              max={5}
              disabled={!canMutate}
              value={amberMaxDeclines}
              onChange={(e) => setAmberMaxDeclines(e.target.value)}
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
            <p className="text-[10px] text-black mt-0.5">Default: 3 declines → never ask again</p>
          </div>

          <div>
            <label className="block text-[11px] font-black text-black mb-1">
              Homeowner / Landlord Instant Perk
            </label>
            <select
              disabled={!canMutate}
              value={amberHomeownerPerkId}
              onChange={(e) => setAmberHomeownerPerkId(e.target.value)}
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            >
              {Object.values(overview?.homeownerPerks || {
                emergency_boost_credit: { id: "emergency_boost_credit", title: "1 Free Emergency Boost Credit (£5)" },
                instant_match_credit: { id: "instant_match_credit", title: "2 Free Instant Match Credits (£5.98)" },
                property_intel_pass_30d: { id: "property_intel_pass_30d", title: "30-Day Property Risk & Maintenance Pass" },
              }).map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-black text-black mb-1">
              Tradesperson / Business Instant Perk
            </label>
            <select
              disabled={!canMutate}
              value={amberTraderPerkId}
              onChange={(e) => setAmberTraderPerkId(e.target.value)}
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            >
              {Object.values(overview?.traderPerks || {
                profile_visibility_boost_14d: { id: "profile_visibility_boost_14d", title: "14-Day Search & Match Priority Boost" },
                bonus_quote_credits_5: { id: "bonus_quote_credits_5", title: "5 Bonus Quote Credits" },
                priority_offers_trial_7d: { id: "priority_offers_trial_7d", title: "7-Day Priority Offers Early-Access Trial" },
              }).map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-black text-black mb-1">
              Optional Custom Dialog Headline
            </label>
            <input
              type="text"
              maxLength={120}
              disabled={!canMutate}
              value={amberCustomHeadline}
              onChange={(e) => setAmberCustomHeadline(e.target.value)}
              placeholder="Leave blank to use automatic role-tailored headline"
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[11px] font-black text-black mb-1">
              Optional Custom Privacy Explanation
            </label>
            <input
              type="text"
              maxLength={320}
              disabled={!canMutate}
              value={amberCustomSubtext}
              onChange={(e) => setAmberCustomSubtext(e.target.value)}
              placeholder="Leave blank to use standard UK GDPR privacy summary"
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <p className="text-[11px] font-bold text-black">
            Anti-farming protection active: perks are credited once per account; B2B Gotham Housing tenant jobs are always excluded.
          </p>
          <button
            type="submit"
            disabled={!canMutate || isSavingAmberCampaign}
            className="px-4 py-2 bg-slate-900 text-white text-xs font-black rounded-xl border border-black hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            {isSavingAmberCampaign ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Gift className="w-3.5 h-3.5" />}
            Save Campaign &amp; Perks
          </button>
        </div>
      </form>

      {/* One-Time Newly Minted / Rotated API Secret Display */}
      {newlyMintedSecret && (
        <div className="p-4 bg-amber-50 border-2 border-black rounded-2xl space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-sm font-black text-black flex items-center gap-1.5">
                <Key className="w-4 h-4 text-amber-700" />
                One-Time Partner API Secret for {newlyMintedSecret.partnerName}
              </p>
              <p className="text-xs font-bold text-black mt-0.5">
                Copy and transmit this secret securely now. It is stored as an HMAC-SHA256 hash on the server and cannot be viewed again.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setNewlyMintedSecret(null)}
              className="px-2.5 py-1 bg-white text-black text-xs font-black rounded-lg border border-black cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <code className="flex-1 p-3 bg-white border border-black rounded-xl text-xs font-mono font-bold text-black break-all">
              {newlyMintedSecret.rawApiKey}
            </code>
            <button
              type="button"
              onClick={handleCopySecret}
              className="px-4 py-3 bg-slate-900 text-white text-xs font-black rounded-xl border border-black flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {copiedSecret ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {copiedSecret ? "Copied" : "Copy Key"}
            </button>
          </div>
          <p className="text-[11px] font-mono text-black bg-white p-2.5 rounded-xl border border-black">
            Header usage: X-AnyTrader-API-Key: {newlyMintedSecret.keyPrefix}_... → GET /api/v1/partner/training/jobs?limit=25
          </p>
        </div>
      )}

      {/* Mint New Partner API Key Form */}
      <form onSubmit={handleMintKey} className="p-5 bg-white rounded-2xl border border-black space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-sm font-black text-black flex items-center gap-2">
              <Plus className="w-4 h-4 text-blue-700" />
              Issue Scoped Third-Party AI Partner API Key
            </h4>
            <p className="text-xs text-black mt-0.5">
              Enforce strict commercial tiers, least-privilege scopes, IP allowlists, per-minute rate limits, and daily record caps.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-black text-black mb-1">Partner / AI Agent Name *</label>
            <input
              type="text"
              required
              disabled={!canMutate}
              value={partnerName}
              onChange={(e) => setPartnerName(e.target.value)}
              placeholder="e.g. UK HomeStats AI"
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[11px] font-black text-black mb-1">Technical Contact Email *</label>
            <input
              type="email"
              required
              disabled={!canMutate}
              value={partnerEmail}
              onChange={(e) => setPartnerEmail(e.target.value)}
              placeholder="engineering@partner.co.uk"
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[11px] font-black text-black mb-1">Commercial License Tier</label>
            <select
              disabled={!canMutate}
              value={licenseTier}
              onChange={(e) => handleTierChange(e.target.value as any)}
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            >
              <option value="sandbox_eval">Sandbox Evaluation (£0/mo • Benchmarks Only)</option>
              <option value="growth_api">Growth AI Partner (£499/mo • 25k rec + £18/1k)</option>
              <option value="enterprise_license">Enterprise License (£1,999/mo • 250k rec + £10/1k)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-black text-black mb-1">Rate Limit (req / min)</label>
            <input
              type="number"
              min={1}
              max={600}
              disabled={!canMutate}
              value={rateLimitPerMinute}
              onChange={(e) => setRateLimitPerMinute(e.target.value)}
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[11px] font-black text-black mb-1">Daily Record Quota</label>
            <input
              type="number"
              min={10}
              max={500000}
              disabled={!canMutate}
              value={dailyRecordQuota}
              onChange={(e) => setDailyRecordQuota(e.target.value)}
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[11px] font-black text-black mb-1">Auto-Expiry (Days)</label>
            <input
              type="number"
              min={1}
              max={365}
              disabled={!canMutate}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[11px] font-black text-black mb-1">IP Allowlist (Optional CSV)</label>
            <input
              type="text"
              disabled={!canMutate}
              value={allowedIpsText}
              onChange={(e) => setAllowedIpsText(e.target.value)}
              placeholder="e.g. 51.140.12.5, 10.0.0.0/24"
              className="w-full px-3 py-2 text-xs font-bold text-black bg-slate-50 border border-black rounded-xl"
            />
          </div>
        </div>

        {/* Scopes selector */}
        <div className="space-y-1.5">
          <p className="text-[11px] font-black text-black">Granted Least-Privilege Scopes</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {Object.entries(SCOPE_LABELS).map(([scopeKey, meta]) => {
              const allowedByTier = allowedScopesForSelectedTier.includes(scopeKey);
              const checked = selectedScopes.includes(scopeKey);
              return (
                <label
                  key={scopeKey}
                  className={`p-2.5 rounded-xl border border-black flex items-start gap-2 ${
                    allowedByTier ? "bg-slate-50 cursor-pointer" : "bg-slate-100 opacity-50 cursor-not-allowed"
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!canMutate || !allowedByTier}
                    checked={checked}
                    onChange={() => toggleScope(scopeKey)}
                    className="mt-0.5 accent-black"
                  />
                  <div>
                    <span className="text-xs font-black text-black block">{meta.label}</span>
                    <span className="text-[10px] text-black block">{meta.desc}</span>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!canMutate || isMinting}
            className="px-5 py-2.5 bg-slate-900 text-white text-xs font-black rounded-xl border border-black hover:bg-slate-800 disabled:opacity-40 flex items-center gap-2 cursor-pointer"
          >
            {isMinting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Key className="w-4 h-4" />}
            {isMinting ? "Minting Key..." : "Create Partner API Key"}
          </button>
        </div>
      </form>

      {/* Partner API Keys Table */}
      <div className="bg-white rounded-2xl border border-black overflow-hidden">
        <div className="p-4 border-b border-black bg-slate-50 flex items-center justify-between">
          <h4 className="text-sm font-black text-black flex items-center gap-2">
            <Key className="w-4 h-4 text-blue-700" />
            Issued Third-Party Partner API Keys ({partnerKeys.length})
          </h4>
        </div>
        {partnerKeys.length === 0 ? (
          <div className="p-8 text-center text-xs font-bold text-black">
            No third-party partner API keys issued yet. Use the form above to mint a scoped partner credential.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-black bg-slate-50 text-[10px] font-black uppercase text-black">
                  <th className="p-3">Partner &amp; Prefix</th>
                  <th className="p-3">Tier &amp; Est. Bill</th>
                  <th className="p-3">Scopes &amp; Guards</th>
                  <th className="p-3">Usage / Quotas</th>
                  <th className="p-3">Security</th>
                  <th className="p-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs text-black">
                {partnerKeys.map((k: any) => (
                  <tr key={k.keyId} className="hover:bg-slate-50">
                    <td className="p-3">
                      <p className="font-black text-black">{k.partnerName}</p>
                      <p className="text-[11px] text-black">{k.partnerEmail}</p>
                      <code className="text-[10px] font-mono bg-slate-100 px-1.5 py-0.5 rounded border border-black">
                        {k.keyPrefix}_••••••••
                      </code>
                    </td>
                    <td className="p-3">
                      <p className="font-black text-black uppercase text-[11px]">
                        {String(k.licenseTier || "").replace(/_/g, " ")}
                      </p>
                      <p className="text-[11px] font-bold text-emerald-800">
                        £{Number(k.usage?.estimatedMonthlyBillGbp ?? k.monthlyFeeGbp ?? 0).toLocaleString()}/mo
                      </p>
                    </td>
                    <td className="p-3 space-y-1">
                      <div className="flex flex-wrap gap-1">
                        {(k.scopes || []).map((s: string) => (
                          <span
                            key={s}
                            className="px-1.5 py-0.5 bg-white border border-black rounded text-[10px] font-bold text-black"
                          >
                            {s}
                          </span>
                        ))}
                      </div>
                      <p className="text-[10px] font-bold text-black">
                        {k.rateLimitPerMinute}/min •{" "}
                        {k.allowedIps?.length ? `IP Locked (${k.allowedIps.length})` : "Any IP"}
                      </p>
                    </td>
                    <td className="p-3">
                      <p className="font-bold text-black">
                        Today: {k.usage?.dailyRecordsUsed || 0} / {k.dailyRecordQuota}
                      </p>
                      <p className="text-[11px] text-black">
                        Month: {k.usage?.monthlyRecordsUsed || 0} / {k.monthlyRecordQuota}
                      </p>
                      <p className="text-[10px] text-black">
                        {k.usage?.totalRequests || 0} total calls
                      </p>
                    </td>
                    <td className="p-3 space-y-1">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-lg text-[10px] font-black uppercase border border-black ${
                          k.status === "active"
                            ? "bg-emerald-100 text-emerald-950"
                            : k.status === "suspended"
                            ? "bg-amber-100 text-amber-950"
                            : "bg-red-100 text-red-950"
                        }`}
                      >
                        {k.status}
                      </span>
                      <p className="text-[10px] font-bold text-black">
                        Strikes: {k.security?.misuseStrikeCount || 0}/5
                      </p>
                      {k.security?.autoSuspended && (
                        <p className="text-[10px] font-black text-red-700">Auto-Suspended</p>
                      )}
                    </td>
                    <td className="p-3">
                      <div className="flex flex-wrap gap-1.5">
                        {k.status !== "revoked" && (
                          <>
                            <button
                              type="button"
                              disabled={!canMutate || busyKeyId === k.keyId}
                              onClick={() => void handleRotateKey(k.keyId)}
                              title="Rotate API Key Secret"
                              className="px-2 py-1 bg-white text-black border border-black rounded-lg text-[10px] font-black hover:bg-slate-100 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
                            >
                              <RefreshCw className="w-3 h-3" /> Rotate
                            </button>
                            {k.status === "active" ? (
                              <button
                                type="button"
                                disabled={!canMutate || busyKeyId === k.keyId}
                                onClick={() => void handleKeyStatusChange(k.keyId, "suspended")}
                                className="px-2 py-1 bg-amber-100 text-black border border-black rounded-lg text-[10px] font-black hover:bg-amber-200 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
                              >
                                <Pause className="w-3 h-3" /> Suspend
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={!canMutate || busyKeyId === k.keyId}
                                onClick={() => void handleKeyStatusChange(k.keyId, "active")}
                                className="px-2 py-1 bg-emerald-100 text-black border border-black rounded-lg text-[10px] font-black hover:bg-emerald-200 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
                              >
                                <Play className="w-3 h-3" /> Resume
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={!canMutate || busyKeyId === k.keyId}
                              onClick={() => void handleKeyStatusChange(k.keyId, "revoked")}
                              className="px-2 py-1 bg-red-600 text-white border border-black rounded-lg text-[10px] font-black hover:bg-red-700 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" /> Revoke
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Live Auto-Trained Knowledge Snapshot Preview */}
      {snapshot && snapshot.categoryBenchmarks?.length > 0 && (
        <div className="bg-white rounded-2xl border border-black overflow-hidden">
          <div className="p-4 border-b border-black bg-slate-50 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-black text-black flex items-center gap-2">
                <Bot className="w-4 h-4 text-blue-700" />
                Live Built-In AI Bot Knowledge Snapshot (v{snapshot.version})
              </h4>
              <p className="text-[11px] text-black">
                Trained {new Date(snapshot.trainedAt).toLocaleString()} • {snapshot.consentedJobsIncluded} consented jobs • {snapshot.optedOutJobsExcluded} opted-out jobs excluded
              </p>
            </div>
            <span className="text-[10px] font-mono bg-white px-2 py-1 rounded-lg border border-black text-black">
              SHA256: {String(snapshot.datasetFingerprintSha256 || "").slice(0, 14)}…
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-black bg-slate-50 text-[10px] font-black uppercase text-black">
                  <th className="p-3">Trade Category</th>
                  <th className="p-3">Sample Jobs</th>
                  <th className="p-3">UK Price Range (p25–p75)</th>
                  <th className="p-3">Median £</th>
                  <th className="p-3">Avg Quotes</th>
                  <th className="p-3">Top Learned Scopes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs text-black">
                {snapshot.categoryBenchmarks.slice(0, 10).map((b: any) => (
                  <tr key={b.category} className="hover:bg-slate-50">
                    <td className="p-3 font-black text-black">{b.category}</td>
                    <td className="p-3 font-bold text-black">{b.sampleCount}</td>
                    <td className="p-3 font-bold text-black">
                      {b.p25PriceGbp && b.p75PriceGbp ? `£${b.p25PriceGbp} – £${b.p75PriceGbp}` : "—"}
                    </td>
                    <td className="p-3 font-black text-black">
                      {b.medianPriceGbp ? `£${b.medianPriceGbp}` : "—"}
                    </td>
                    <td className="p-3 font-bold text-black">{b.avgQuotesPerJob}</td>
                    <td className="p-3 text-[11px] text-black">
                      {(b.topCommonScopes || []).join(", ") || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Partner Security & Misuse Audit Log */}
      <div className="bg-white rounded-2xl border border-black overflow-hidden">
        <div className="p-4 border-b border-black bg-slate-50">
          <h4 className="text-sm font-black text-black flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-700" />
            Partner API Security &amp; Access Audit Log ({auditLogs.length})
          </h4>
        </div>
        {auditLogs.length === 0 ? (
          <div className="p-6 text-center text-xs font-bold text-black">
            No partner API access or misuse events recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-black bg-slate-50 text-[10px] font-black uppercase text-black">
                  <th className="p-3">Time</th>
                  <th className="p-3">Partner</th>
                  <th className="p-3">Action</th>
                  <th className="p-3">Outcome</th>
                  <th className="p-3">IP / Endpoint</th>
                  <th className="p-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs text-black">
                {auditLogs.slice(0, 25).map((log: any) => (
                  <tr key={log.eventId} className="hover:bg-slate-50">
                    <td className="p-3 text-[11px] whitespace-nowrap">
                      {log.createdAt ? new Date(log.createdAt).toLocaleString() : "—"}
                    </td>
                    <td className="p-3 font-bold">{log.partnerName}</td>
                    <td className="p-3 font-mono text-[11px]">{log.action}</td>
                    <td className="p-3">
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-black uppercase border border-black ${
                          log.outcome === "denied"
                            ? "bg-red-100 text-red-950"
                            : log.outcome === "allowed"
                            ? "bg-emerald-100 text-emerald-950"
                            : "bg-slate-100 text-black"
                        }`}
                      >
                        {log.outcome}
                      </span>
                    </td>
                    <td className="p-3 font-mono text-[11px]">
                      {log.ipAddress || "—"} {log.endpoint ? `• ${log.endpoint}` : ""}
                    </td>
                    <td className="p-3 text-[11px]">
                      {log.reason || (log.recordsReturned !== undefined ? `${log.recordsReturned} records returned` : "—")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
