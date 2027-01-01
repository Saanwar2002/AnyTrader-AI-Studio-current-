import React, { useCallback, useEffect, useState } from "react";
import {
  MapPin,
  ShieldCheck,
  X,
  Plus,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Mail,
  RefreshCw,
  FileText,
  ExternalLink,
  Crosshair,
  Users,
  Briefcase,
  Search,
  Sparkles,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/src/lib/utils";
import { auth } from "@/src/firebase";
import {
  evaluatePostcodeAgainstAllowedRules,
  parseLaunchPostcodeRule,
  resolveLaunchPostcodePolicy,
} from "@/src/lib/launchPostcodePolicy";

interface RegionalLaunchControlsPanelProps {
  tempConfig: Record<string, any>;
  setTempConfig: React.Dispatch<React.SetStateAction<any>>;
  setHasUnsavedChanges: (dirty: boolean) => void;
  canMutateAdmin: boolean;
}

interface WaitlistAreaSummary {
  postcodeArea: string;
  total: number;
  waiting: number;
  notified: number;
  homeowners: number;
  traders: number;
  businesses: number;
  drivers: number;
  districts: Record<string, number>;
}

interface WaitlistEntry {
  id: string;
  email: string;
  name?: string;
  role: string;
  portal: string;
  postcode: string;
  postcodeArea?: string;
  outwardPostcode?: string;
  status: string;
  createdAt?: string;
  notifiedAt?: string | null;
}

interface PostcodeChangeRequestItem {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  userRole: string;
  memberId?: string;
  currentPostcode: string;
  requestedPostcode: string;
  requestedPostcodeArea?: string;
  requestedOutwardPostcode?: string;
  reason: string;
  supportingDocs: Array<{
    type: string;
    fileUrl: string;
    storagePath: string;
    fileName?: string;
  }>;
  status: "pending" | "approved" | "rejected";
  reviewNotes?: string;
  reviewedByEmail?: string;
  createdAt?: string;
  reviewedAt?: string | null;
}

const ROLE_LABELS: Record<string, string> = {
  homeowner: "Homeowners",
  tradesperson: "Tradespeople",
  business: "Businesses",
  driver: "Drivers",
  passenger: "Passengers",
};

export const RegionalLaunchControlsPanel: React.FC<RegionalLaunchControlsPanelProps> = ({
  tempConfig,
  setTempConfig,
  setHasUnsavedChanges,
  canMutateAdmin,
}) => {
  const [subTab, setSubTab] = useState<"rules" | "waitlist" | "relocations">("rules");
  const [bulkPostcodeInput, setBulkPostcodeInput] = useState("");
  const [testPostcode, setTestPostcode] = useState("");

  // Waitlist state
  const [waitlistLoading, setWaitlistLoading] = useState(false);
  const [waitlistAreas, setWaitlistAreas] = useState<WaitlistAreaSummary[]>([]);
  const [waitlistEntries, setWaitlistEntries] = useState<WaitlistEntry[]>([]);
  const [notifyRule, setNotifyRule] = useState("");
  const [notifyRoles, setNotifyRoles] = useState<string[]>(["homeowner", "tradesperson", "business", "driver"]);
  const [notifyNote, setNotifyNote] = useState("");
  const [notifying, setNotifying] = useState(false);

  // Relocation requests state
  const [relocLoading, setRelocLoading] = useState(false);
  const [relocRequests, setRelocRequests] = useState<PostcodeChangeRequestItem[]>([]);
  const [relocFilter, setRelocFilter] = useState<"pending" | "all">("pending");
  const [reviewNotesMap, setReviewNotesMap] = useState<Record<string, string>>({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  const policy = resolveLaunchPostcodePolicy(tempConfig);
  const allowedList: string[] = Array.isArray(tempConfig.allowedPostcodes)
    ? tempConfig.allowedPostcodes
    : [];

  const updateField = (patch: Record<string, any>) => {
    setTempConfig((prev: any) => ({ ...prev, ...patch }));
    setHasUnsavedChanges(true);
  };

  const handleAddPostcodes = () => {
    const rawTokens = bulkPostcodeInput
      .split(/[\n,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (rawTokens.length === 0) return;

    const existing = new Set<string>(allowedList.map((p) => String(p).toUpperCase().trim()));
    const added: string[] = [];
    const invalid: string[] = [];

    for (const token of rawTokens) {
      const parsed = parseLaunchPostcodeRule(token);
      if (!parsed) {
        invalid.push(token);
        continue;
      }
      if (!existing.has(parsed.normalized)) {
        existing.add(parsed.normalized);
        added.push(parsed.normalized);
      }
    }

    if (invalid.length > 0) {
      toast.error(`Invalid UK postcode rule(s): ${invalid.slice(0, 4).join(", ")}`);
    }
    if (added.length > 0) {
      updateField({ allowedPostcodes: [...allowedList, ...added] });
      setBulkPostcodeInput("");
      toast.success(`Added ${added.length} launch postcode rule${added.length === 1 ? "" : "s"}. Remember to click Save Settings.`);
    }
  };

  const handleRemovePostcode = (code: string) => {
    updateField({
      allowedPostcodes: allowedList.filter((p) => p !== code),
    });
  };

  const applyTraderPreLaunchPreset = () => {
    updateField({
      onboardingRestrictionsEnabled: true,
      restrictProfileCreation: true,
      restrictJobPosting: true,
      restrictHomeownerSignup: true,
      restrictTraderSignup: false,
      restrictBusinessSignup: false,
      restrictDriverSignup: false,
    });
    toast.success("Preset applied: Traders can pre-register nationwide while Homeowner signups & Job Postings stay restricted to allowed postcodes.");
  };

  const applyStrictRegionalLaunchPreset = () => {
    updateField({
      onboardingRestrictionsEnabled: true,
      restrictProfileCreation: true,
      restrictJobPosting: true,
      restrictHomeownerSignup: true,
      restrictTraderSignup: true,
      restrictBusinessSignup: true,
      restrictDriverSignup: true,
      requireLocationCrossCheck: true,
    });
    toast.success("Preset applied: All profile signups, job postings, and GPS location checks restricted to allowed postcodes.");
  };

  const testResult = testPostcode.trim()
    ? evaluatePostcodeAgainstAllowedRules(testPostcode, allowedList)
    : null;

  const loadWaitlist = useCallback(async () => {
    setWaitlistLoading(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Not signed in.");
      const res = await fetch("/api/admin/launch/waitlist?portal=anytrader", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to load waitlist.");
      }
      setWaitlistAreas(Array.isArray(data.areaSummary) ? data.areaSummary : []);
      setWaitlistEntries(Array.isArray(data.entries) ? data.entries : []);
    } catch (err: any) {
      toast.error(err?.message || "Failed to load launch waitlist.");
    } finally {
      setWaitlistLoading(false);
    }
  }, []);

  const loadRelocationRequests = useCallback(async () => {
    setRelocLoading(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Not signed in.");
      const qs = relocFilter === "pending" ? "?status=pending" : "";
      const res = await fetch(`/api/admin/postcode-change-requests${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to load relocation requests.");
      }
      setRelocRequests(Array.isArray(data.requests) ? data.requests : []);
    } catch (err: any) {
      toast.error(err?.message || "Failed to load postcode change requests.");
    } finally {
      setRelocLoading(false);
    }
  }, [relocFilter]);

  useEffect(() => {
    if (subTab === "waitlist") {
      void loadWaitlist();
    } else if (subTab === "relocations") {
      void loadRelocationRequests();
    }
  }, [subTab, loadWaitlist, loadRelocationRequests]);

  const handleNotifyArea = async () => {
    if (!canMutateAdmin) {
      toast.error("Operations Admin or Super Admin privileges are required.");
      return;
    }
    const parsed = parseLaunchPostcodeRule(notifyRule);
    if (!parsed) {
      toast.error("Enter a valid UK postcode area or district (e.g. B, B1, M1).");
      return;
    }
    if (notifyRoles.length === 0) {
      toast.error("Select at least one user role to notify.");
      return;
    }
    setNotifying(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Not signed in.");
      const res = await fetch("/api/admin/launch/waitlist/notify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          postcodeRule: parsed.normalized,
          portal: "anytrader",
          roles: notifyRoles,
          customMessage: notifyNote.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to send area launch emails.");
      }
      toast.success(
        data.matchedCount === 0
          ? `No waiting users matched ${parsed.normalized} for the selected roles.`
          : `Processed launch emails for ${data.matchedCount} waiting user(s) in ${parsed.normalized} (${data.deliveredCount || 0} delivered).`
      );
      setNotifyNote("");
      await loadWaitlist();
    } catch (err: any) {
      toast.error(err?.message || "Could not notify area.");
    } finally {
      setNotifying(false);
    }
  };

  const handleReviewRelocation = async (requestId: string, decision: "approved" | "rejected") => {
    if (!canMutateAdmin) {
      toast.error("Operations Admin or Super Admin privileges are required.");
      return;
    }
    setReviewingId(requestId);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Not signed in.");
      const res = await fetch(`/api/admin/postcode-change-requests/${requestId}/review`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          decision,
          reviewNotes: (reviewNotesMap[requestId] || "").trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to review request.");
      }
      toast.success(
        decision === "approved"
          ? `Approved relocation to ${data.newPostcode}. User profile updated & emailed.`
          : "Relocation request rejected and user notified."
      );
      await loadRelocationRequests();
    } catch (err: any) {
      toast.error(err?.message || "Failed to process relocation decision.");
    } finally {
      setReviewingId(null);
    }
  };

  const toggleNotifyRole = (r: string) => {
    setNotifyRoles((prev) =>
      prev.includes(r) ? prev.filter((item) => item !== r) : [...prev, r]
    );
  };

  const pendingRelocCount = relocRequests.filter((r) => r.status === "pending").length;
  const totalWaitingCount = waitlistAreas.reduce((sum, a) => sum + a.waiting, 0);

  return (
    <div className="bg-white p-6 rounded-2xl border border-black shadow-sm space-y-5 text-black">
      {/* Header & Master Switch */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-black/15 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4 text-blue-600 shrink-0" />
            <h4 className="text-xs font-black text-black uppercase tracking-wider">
              Regional Launch Postcode Controls & Anti-Spoofing
            </h4>
          </div>
          <p className="text-[11px] text-black/70">
            Gate profile creation, job postings, and GPS location verification by UK postcode area or district. Manage out-of-area waitlists and relocation document requests.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span
            className={cn(
              "px-2.5 py-1 rounded-lg border border-black text-[10px] font-black uppercase",
              policy.enabled ? "bg-blue-600 text-white" : "bg-slate-100 text-black"
            )}
          >
            {policy.enabled ? "Restrictions Active" : "UK-Wide Open"}
          </span>
          <button
            type="button"
            onClick={() => updateField({ onboardingRestrictionsEnabled: !policy.enabled })}
            className={cn(
              "w-12 h-6 rounded-full relative transition-all border border-black",
              policy.enabled ? "bg-blue-600" : "bg-slate-200"
            )}
            aria-label="Toggle Regional Launch Restrictions"
          >
            <div
              className={cn(
                "absolute top-0.5 w-4 h-4 bg-white rounded-full transition-all border border-black",
                policy.enabled ? "right-0.5" : "left-0.5"
              )}
            />
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSubTab("rules")}
          className={cn(
            "px-3 py-1.5 rounded-xl border border-black text-xs font-bold transition-colors flex items-center gap-1.5",
            subTab === "rules" ? "bg-black text-white" : "bg-slate-50 text-black hover:bg-slate-100"
          )}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          Postcode Rules & Toggles
        </button>
        <button
          type="button"
          onClick={() => setSubTab("waitlist")}
          className={cn(
            "px-3 py-1.5 rounded-xl border border-black text-xs font-bold transition-colors flex items-center gap-1.5",
            subTab === "waitlist" ? "bg-black text-white" : "bg-slate-50 text-black hover:bg-slate-100"
          )}
        >
          <Mail className="w-3.5 h-3.5" />
          Waitlist Demand & Notify
          {totalWaitingCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white text-[10px] font-black">
              {totalWaitingCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setSubTab("relocations")}
          className={cn(
            "px-3 py-1.5 rounded-xl border border-black text-xs font-bold transition-colors flex items-center gap-1.5",
            subTab === "relocations" ? "bg-black text-white" : "bg-slate-50 text-black hover:bg-slate-100"
          )}
        >
          <FileText className="w-3.5 h-3.5" />
          Relocation Requests
          {pendingRelocCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-amber-400 text-black border border-black text-[10px] font-black">
              {pendingRelocCount}
            </span>
          )}
        </button>
      </div>

      {/* TAB 1: RULES & TOGGLES */}
      {subTab === "rules" && (
        <div className="space-y-5">
          {/* Quick Presets */}
          <div className="flex flex-wrap items-center gap-2 bg-slate-50 border border-black rounded-xl p-3">
            <span className="text-[10px] font-black uppercase tracking-wider text-black flex items-center gap-1 mr-1">
              <Sparkles className="w-3.5 h-3.5 text-blue-600" />
              Launch Presets:
            </span>
            <button
              type="button"
              onClick={applyTraderPreLaunchPreset}
              className="px-2.5 py-1 rounded-lg bg-white border border-black text-[11px] font-bold text-black hover:bg-blue-50 transition-colors"
            >
              Pre-Sign Up Traders (Block Homeowner Jobs)
            </button>
            <button
              type="button"
              onClick={applyStrictRegionalLaunchPreset}
              className="px-2.5 py-1 rounded-lg bg-white border border-black text-[11px] font-bold text-black hover:bg-blue-50 transition-colors"
            >
              Strict Regional Launch (All Roles + GPS)
            </button>
          </div>

          {/* Separate Enforcement Sub-Toggles */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Profile Signups Sub-Toggle */}
            <div className="p-4 rounded-xl border border-black bg-slate-50 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-black text-black uppercase flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-blue-600" />
                    Restrict Profile Signups
                  </div>
                  <p className="text-[11px] text-black/70 mt-0.5">
                    Block new account creation outside allowed postcodes. Select specific roles below so you can pre-onboard traders early.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={policy.restrictProfileCreation}
                  disabled={!policy.enabled}
                  onChange={(e) => updateField({ restrictProfileCreation: e.target.checked })}
                  className="w-4 h-4 accent-blue-600 mt-0.5 shrink-0 cursor-pointer"
                />
              </div>

              {policy.enabled && policy.restrictProfileCreation && (
                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-black/15">
                  {[
                    { key: "restrictHomeownerSignup", label: "Homeowners", val: policy.restrictHomeownerSignup },
                    { key: "restrictTraderSignup", label: "Tradespeople", val: policy.restrictTraderSignup },
                    { key: "restrictBusinessSignup", label: "Businesses", val: policy.restrictBusinessSignup },
                    { key: "restrictDriverSignup", label: "Fleet Drivers", val: policy.restrictDriverSignup },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className={cn(
                        "flex items-center justify-between px-2.5 py-1.5 rounded-lg border border-black text-[11px] font-bold cursor-pointer",
                        item.val ? "bg-blue-50 text-black" : "bg-white text-black/70"
                      )}
                    >
                      <span>{item.label}</span>
                      <input
                        type="checkbox"
                        checked={item.val}
                        onChange={(e) => updateField({ [item.key]: e.target.checked })}
                        className="accent-blue-600"
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* Job Posting & Anti-Spoofing GPS */}
            <div className="space-y-3">
              <div className="p-4 rounded-xl border border-black bg-slate-50 flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-black text-black uppercase flex items-center gap-1.5">
                    <Briefcase className="w-3.5 h-3.5 text-blue-600" />
                    Restrict Job Postings
                  </div>
                  <p className="text-[11px] text-black/70 mt-0.5">
                    Block homeowners & businesses from posting or moving jobs to postcodes outside the allowed launch list (Admins exempt).
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={policy.restrictJobPosting}
                  disabled={!policy.enabled}
                  onChange={(e) => updateField({ restrictJobPosting: e.target.checked })}
                  className="w-4 h-4 accent-blue-600 mt-0.5 shrink-0 cursor-pointer"
                />
              </div>

              <div className="p-4 rounded-xl border border-black bg-slate-50 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-black text-black uppercase flex items-center gap-1.5">
                      <Crosshair className="w-3.5 h-3.5 text-emerald-700" />
                      GPS Location Cross-Check on Signup
                    </div>
                    <p className="text-[11px] text-black/70 mt-0.5">
                      Requires device GPS during profile creation and verifies it matches the entered UK postcode coordinates to stop fake postcodes.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={policy.requireLocationCrossCheck}
                    onChange={(e) => updateField({ requireLocationCrossCheck: e.target.checked })}
                    className="w-4 h-4 accent-emerald-600 mt-0.5 shrink-0 cursor-pointer"
                  />
                </div>
                {policy.requireLocationCrossCheck && (
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-black/15">
                    <label className="text-[11px] font-bold text-black">
                      Max allowed GPS distance from postcode:
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={policy.locationMaxDistanceMiles}
                        onChange={(e) =>
                          updateField({
                            locationMaxDistanceMiles: Math.max(1, Math.min(100, Number(e.target.value) || 15)),
                          })
                        }
                        className="w-16 px-2 py-1 rounded-lg border border-black bg-white text-xs font-black text-black text-center"
                      />
                      <span className="text-[11px] font-bold text-black">miles</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Allowed Postcodes Manager */}
          <div className="space-y-3 p-4 rounded-xl border border-black bg-white">
            <div className="flex items-center justify-between">
              <label className="text-xs font-black text-black uppercase">
                Allowed Launch Postcodes ({allowedList.length})
              </label>
              {policy.enabled && allowedList.length === 0 && (
                <span className="text-[11px] font-bold text-red-700 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Add at least 1 postcode before saving!
                </span>
              )}
            </div>

            {allowedList.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {allowedList.map((p, idx) => {
                  const parsed = parseLaunchPostcodeRule(p);
                  return (
                    <div
                      key={`${p}-${idx}`}
                      className="flex items-center gap-1.5 bg-blue-50 text-black border border-black px-2.5 py-1 rounded-lg text-xs font-bold"
                    >
                      <span className="font-mono font-black">{p}</span>
                      {parsed && (
                        <span className="text-[9px] uppercase font-black px-1 py-0.5 rounded bg-white border border-black/30 text-black/80">
                          {parsed.scope}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemovePostcode(p)}
                        className="hover:text-red-600 transition-colors"
                        title={`Remove ${p}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-black/60 italic">No allowed launch postcodes configured yet.</p>
            )}

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={bulkPostcodeInput}
                onChange={(e) => setBulkPostcodeInput(e.target.value.toUpperCase())}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddPostcodes();
                  }
                }}
                placeholder="Add one or bulk comma-separated: e.g. B, M1, LS2, SW1A 1AA"
                className="flex-1 p-2.5 rounded-xl border border-black bg-slate-50 focus:bg-white font-mono text-xs text-black"
              />
              <button
                type="button"
                onClick={handleAddPostcodes}
                className="bg-blue-600 text-white border border-black px-4 py-2.5 rounded-xl font-bold text-xs hover:bg-blue-700 flex items-center justify-center gap-1.5 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Postcodes
              </button>
            </div>
            <p className="text-[10px] text-black/70 leading-relaxed">
              Canonical UK boundary matching: <span className="font-mono font-bold">B</span> matches Birmingham (<span className="font-mono">B1–B99</span>) only and will <span className="font-bold">never</span> accidentally match <span className="font-mono">BD</span>, <span className="font-mono">BL</span>, or <span className="font-mono">BS</span>. Use <span className="font-mono font-bold">B1</span> for a single district, <span className="font-mono font-bold">B1 1</span> for a sector, or <span className="font-mono font-bold">B1 1AA</span> for an exact postcode.
            </p>
          </div>

          {/* Live Postcode Tester & Custom Message */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-4 rounded-xl border border-black bg-slate-50 space-y-2">
              <label className="text-[11px] font-black text-black uppercase flex items-center gap-1.5">
                <Search className="w-3.5 h-3.5" />
                Test a UK Postcode Against Your Rules
              </label>
              <input
                type="text"
                value={testPostcode}
                onChange={(e) => setTestPostcode(e.target.value.toUpperCase())}
                placeholder="Type any UK postcode e.g. BD1 1AA or B1 1AA"
                className="w-full p-2.5 rounded-xl border border-black bg-white font-mono text-xs text-black"
              />
              {testResult && (
                <div
                  className={cn(
                    "p-2.5 rounded-lg border border-black text-xs font-bold flex items-center gap-2",
                    testResult.allowed ? "bg-emerald-50 text-black" : "bg-red-50 text-black"
                  )}
                >
                  {testResult.allowed ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-red-700 shrink-0" />
                  )}
                  <span>
                    {testResult.allowed
                      ? `ALLOWED — Matched rule "${testResult.matchedRule}" (${testResult.parsed?.district || testPostcode})`
                      : testResult.reason || `BLOCKED — Not inside your ${allowedList.length} allowed rule(s).`}
                  </span>
                </div>
              )}
            </div>

            <div className="p-4 rounded-xl border border-black bg-slate-50 space-y-2">
              <label className="text-[11px] font-black text-black uppercase">
                Custom Restricted-Area Banner Message (Optional)
              </label>
              <textarea
                rows={2}
                value={tempConfig.restrictedAreaMessage || ""}
                onChange={(e) => updateField({ restrictedAreaMessage: e.target.value })}
                placeholder="e.g. We are launching city by city! Join the waitlist below and we'll email you the day your postcode opens."
                className="w-full p-2.5 rounded-xl border border-black bg-white text-xs text-black resize-none"
              />
            </div>
          </div>

          <p className="text-[11px] font-bold text-black/70">
            Note: Click the main <span className="font-black text-black">Save Settings</span> button at the top of this tab to publish rule changes atomically to production.
          </p>
        </div>
      )}

      {/* TAB 2: LAUNCH WAITLIST & NOTIFY AREA */}
      {subTab === "waitlist" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-black/80">
              Demand captured from users outside currently open postcodes. Select an area below to email everyone waiting when you open it.
            </p>
            <button
              type="button"
              onClick={loadWaitlist}
              disabled={waitlistLoading}
              className="px-3 py-1.5 rounded-xl border border-black bg-slate-50 hover:bg-slate-100 text-xs font-bold text-black flex items-center gap-1.5 shrink-0"
            >
              <RefreshCw className={cn("w-3.5 h-3.5", waitlistLoading && "animate-spin")} />
              Refresh
            </button>
          </div>

          {/* Notify Area Action Box */}
          <div className="p-4 rounded-xl border border-black bg-blue-50 space-y-3">
            <div className="text-xs font-black uppercase text-black flex items-center gap-1.5">
              <Mail className="w-4 h-4 text-blue-700" />
              Notify Waiting Users in an Opened Postcode Area
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <input
                type="text"
                value={notifyRule}
                onChange={(e) => setNotifyRule(e.target.value.toUpperCase())}
                placeholder="Postcode area/district e.g. B or M1"
                className="p-2.5 rounded-xl border border-black bg-white font-mono text-xs font-bold text-black"
              />
              <input
                type="text"
                value={notifyNote}
                onChange={(e) => setNotifyNote(e.target.value)}
                placeholder="Optional personal launch note..."
                className="p-2.5 rounded-xl border border-black bg-white text-xs text-black md:col-span-2"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-black uppercase text-black mr-1">Target Roles:</span>
                {["homeowner", "tradesperson", "business", "driver"].map((roleKey) => {
                  const selected = notifyRoles.includes(roleKey);
                  return (
                    <button
                      key={roleKey}
                      type="button"
                      onClick={() => toggleNotifyRole(roleKey)}
                      className={cn(
                        "px-2.5 py-1 rounded-lg border border-black text-[11px] font-bold transition-colors",
                        selected ? "bg-black text-white" : "bg-white text-black"
                      )}
                    >
                      {ROLE_LABELS[roleKey]}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={handleNotifyArea}
                disabled={notifying || !notifyRule.trim() || !canMutateAdmin}
                className="px-4 py-2 rounded-xl border border-black bg-blue-600 text-white text-xs font-black hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1.5"
              >
                {notifying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
                Send Area Launch Emails
              </button>
            </div>
          </div>

          {/* Demand Table by District */}
          {waitlistLoading ? (
            <div className="py-8 text-center text-xs font-bold text-black/70">Loading waitlist demand...</div>
          ) : waitlistAreas.length === 0 ? (
            <div className="p-6 rounded-xl border border-black bg-slate-50 text-center text-xs font-bold text-black/70">
              No out-of-area waitlist signups yet.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-black">
              <table className="w-full text-left text-xs text-black">
                <thead className="bg-slate-100 border-b border-black">
                  <tr>
                    <th className="p-2.5 font-black uppercase">Area</th>
                    <th className="p-2.5 font-black uppercase">Waiting</th>
                    <th className="p-2.5 font-black uppercase">Notified</th>
                    <th className="p-2.5 font-black uppercase">Role & District Breakdown</th>
                    <th className="p-2.5 font-black uppercase text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/15">
                  {waitlistAreas.map((row) => (
                    <tr key={row.postcodeArea} className="bg-white">
                      <td className="p-2.5 font-mono font-black">{row.postcodeArea}</td>
                      <td className="p-2.5 font-black">{row.waiting}</td>
                      <td className="p-2.5 text-black/70">{row.notified}</td>
                      <td className="p-2.5">
                        <div className="flex flex-wrap gap-1">
                          {row.homeowners > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-black/40 text-[10px] font-bold">
                              Homeowners: {row.homeowners}
                            </span>
                          )}
                          {row.traders > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-black/40 text-[10px] font-bold">
                              Tradespeople: {row.traders}
                            </span>
                          )}
                          {row.businesses > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-black/40 text-[10px] font-bold">
                              Businesses: {row.businesses}
                            </span>
                          )}
                          {row.drivers > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-black/40 text-[10px] font-bold">
                              Drivers: {row.drivers}
                            </span>
                          )}
                          {Object.entries(row.districts || {}).map(([dist, cnt]) => (
                            <button
                              key={dist}
                              type="button"
                              onClick={() => setNotifyRule(dist)}
                              className="px-1.5 py-0.5 rounded bg-blue-50 border border-black/40 font-mono text-[10px] font-bold hover:bg-blue-100"
                            >
                              {dist}: {cnt}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td className="p-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => setNotifyRule(row.postcodeArea)}
                          className="px-2.5 py-1 rounded-lg border border-black bg-slate-50 hover:bg-blue-50 text-[11px] font-bold"
                        >
                          Select {row.postcodeArea}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {waitlistEntries.length > 0 && (
            <details className="rounded-xl border border-black bg-slate-50 p-3">
              <summary className="text-xs font-black uppercase cursor-pointer">
                View Recent Individual Waitlist Signups ({waitlistEntries.length})
              </summary>
              <div className="mt-3 max-h-60 overflow-y-auto space-y-1.5">
                {waitlistEntries.slice(0, 50).map((e) => (
                  <div
                    key={e.id}
                    className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-lg bg-white border border-black/30 text-[11px]"
                  >
                    <div>
                      <span className="font-bold">{e.email}</span>
                      {e.name ? <span className="text-black/70"> ({e.name})</span> : null}
                      <span className="ml-2 font-mono font-black bg-slate-100 px-1.5 py-0.5 rounded">
                        {e.postcode}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="uppercase font-bold text-[10px]">{ROLE_LABELS[e.role] || e.role}</span>
                      <span
                        className={cn(
                          "px-1.5 py-0.5 rounded border border-black text-[10px] font-black uppercase",
                          e.status === "notified" ? "bg-emerald-100" : "bg-amber-100"
                        )}
                      >
                        {e.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {/* TAB 3: RELOCATION / POSTCODE CHANGE REQUESTS */}
      {subTab === "relocations" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRelocFilter("pending")}
                className={cn(
                  "px-3 py-1 rounded-lg border border-black text-xs font-bold",
                  relocFilter === "pending" ? "bg-black text-white" : "bg-white text-black"
                )}
              >
                Pending Review
              </button>
              <button
                type="button"
                onClick={() => setRelocFilter("all")}
                className={cn(
                  "px-3 py-1 rounded-lg border border-black text-xs font-bold",
                  relocFilter === "all" ? "bg-black text-white" : "bg-white text-black"
                )}
              >
                All Requests
              </button>
            </div>
            <button
              type="button"
              onClick={loadRelocationRequests}
              disabled={relocLoading}
              className="px-3 py-1.5 rounded-xl border border-black bg-slate-50 hover:bg-slate-100 text-xs font-bold flex items-center gap-1.5"
            >
              <RefreshCw className={cn("w-3.5 h-3.5", relocLoading && "animate-spin")} />
              Refresh
            </button>
          </div>

          {relocLoading ? (
            <div className="py-8 text-center text-xs font-bold text-black/70">Loading relocation requests...</div>
          ) : relocRequests.length === 0 ? (
            <div className="p-6 rounded-xl border border-black bg-slate-50 text-center text-xs font-bold text-black/70">
              No {relocFilter === "pending" ? "pending " : ""}postcode relocation requests found.
            </div>
          ) : (
            <div className="space-y-3">
              {relocRequests.map((req) => {
                const targetAllowed = policy.enabled
                  ? evaluatePostcodeAgainstAllowedRules(req.requestedPostcode, allowedList).allowed
                  : true;
                return (
                  <div
                    key={req.id}
                    className="p-4 rounded-xl border border-black bg-slate-50 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-black text-black flex flex-wrap items-center gap-2">
                          <span>{req.userName || req.userEmail}</span>
                          {req.memberId && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white border border-black">
                              {req.memberId}
                            </span>
                          )}
                          <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-blue-50 border border-black">
                            {req.userRole}
                          </span>
                        </div>
                        <div className="text-[11px] text-black/70 mt-0.5">{req.userEmail}</div>
                      </div>
                      <span
                        className={cn(
                          "px-2 py-0.5 rounded-lg border border-black text-[10px] font-black uppercase",
                          req.status === "approved"
                            ? "bg-emerald-100 text-black"
                            : req.status === "rejected"
                            ? "bg-red-100 text-black"
                            : "bg-amber-100 text-black"
                        )}
                      >
                        {req.status}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold bg-white border border-black rounded-lg p-2.5">
                      <span className="font-mono">{req.currentPostcode || "None"}</span>
                      <span>→</span>
                      <span className="font-mono text-blue-700 font-black">{req.requestedPostcode}</span>
                      <span
                        className={cn(
                          "ml-auto px-2 py-0.5 rounded border border-black text-[10px] font-black uppercase",
                          targetAllowed ? "bg-emerald-50" : "bg-red-100"
                        )}
                      >
                        {targetAllowed ? "Target Area Open" : "Target Area Closed"}
                      </span>
                    </div>

                    <div className="text-xs text-black bg-white border border-black/30 rounded-lg p-2.5">
                      <span className="font-black uppercase text-[10px] block mb-0.5">Reason for Relocation:</span>
                      {req.reason}
                    </div>

                    {/* Supporting Documents */}
                    <div className="space-y-1.5">
                      <span className="text-[10px] font-black uppercase text-black">
                        Supporting Proof Documents ({req.supportingDocs?.length || 0}):
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {(req.supportingDocs || []).map((docItem, dIdx) => (
                          <a
                            key={`${docItem.storagePath}-${dIdx}`}
                            href={docItem.fileUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-black text-xs font-bold text-black hover:bg-blue-50"
                          >
                            <FileText className="w-3.5 h-3.5 text-blue-600" />
                            <span>{docItem.fileName || `Document ${dIdx + 1}`}</span>
                            {docItem.type && (
                              <span className="text-[10px] text-black/60">({docItem.type})</span>
                            )}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ))}
                      </div>
                    </div>

                    {req.status === "pending" ? (
                      <div className="pt-2 border-t border-black/15 flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={reviewNotesMap[req.id] || ""}
                          onChange={(e) =>
                            setReviewNotesMap((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                          placeholder="Optional admin note (sent to user by email)..."
                          className="flex-1 p-2 rounded-lg border border-black bg-white text-xs text-black"
                        />
                        <div className="flex gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={reviewingId === req.id || !canMutateAdmin || !targetAllowed}
                            onClick={() => handleReviewRelocation(req.id, "approved")}
                            className="px-3 py-2 rounded-lg border border-black bg-emerald-600 text-white text-xs font-black hover:bg-emerald-700 disabled:opacity-40"
                          >
                            Approve & Update
                          </button>
                          <button
                            type="button"
                            disabled={reviewingId === req.id || !canMutateAdmin}
                            onClick={() => handleReviewRelocation(req.id, "rejected")}
                            className="px-3 py-2 rounded-lg border border-black bg-red-600 text-white text-xs font-black hover:bg-red-700 disabled:opacity-40"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    ) : (
                      req.reviewNotes && (
                        <div className="text-[11px] text-black/80">
                          <span className="font-bold">Admin Note:</span> {req.reviewNotes}
                        </div>
                      )
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default RegionalLaunchControlsPanel;
