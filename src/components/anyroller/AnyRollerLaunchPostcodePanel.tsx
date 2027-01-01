import React, { useCallback, useEffect, useState } from "react";
import {
  MapPin,
  Plus,
  X,
  CheckCircle2,
  XCircle,
  Save,
  Mail,
  RefreshCw,
  Crosshair,
  Search,
  Loader2,
  Car,
  Users,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import { auth, db, doc, onSnapshot } from "@/src/firebase";
import { cn } from "@/src/lib/utils";
import {
  evaluatePostcodeAgainstAllowedRules,
  parseLaunchPostcodeRule,
  resolveAnyRollerLaunchPostcodePolicy,
} from "@/src/lib/launchPostcodePolicy";

interface AnyRollerWaitlistArea {
  postcodeArea: string;
  total: number;
  waiting: number;
  notified: number;
  districts: Record<string, number>;
}

export const AnyRollerLaunchPostcodePanel: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [allowedPostcodes, setAllowedPostcodes] = useState<string[]>([]);
  const [restrictDriverSignup, setRestrictDriverSignup] = useState(true);
  const [restrictRideBooking, setRestrictRideBooking] = useState(true);
  const [requireLocationCrossCheck, setRequireLocationCrossCheck] = useState(false);
  const [locationMaxDistanceMiles, setLocationMaxDistanceMiles] = useState(15);
  const [restrictedAreaMessage, setRestrictedAreaMessage] = useState("");
  const [dirty, setDirty] = useState(false);

  const [bulkInput, setBulkInput] = useState("");
  const [testPostcode, setTestPostcode] = useState("");

  // AnyRoller Waitlist state
  const [showWaitlist, setShowWaitlist] = useState(false);
  const [waitlistLoading, setWaitlistLoading] = useState(false);
  const [waitlistAreas, setWaitlistAreas] = useState<AnyRollerWaitlistArea[]>([]);
  const [notifyRule, setNotifyRule] = useState("");
  const [notifyNote, setNotifyNote] = useState("");
  const [notifying, setNotifying] = useState(false);

  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, "platform_config", "rides"),
      (snap) => {
        const data = snap.exists() ? snap.data() : {};
        const resolved = resolveAnyRollerLaunchPostcodePolicy(data);
        setEnabled(resolved.enabled);
        setAllowedPostcodes(resolved.allowedPostcodes);
        setRestrictDriverSignup(resolved.restrictDriverSignup);
        setRestrictRideBooking(resolved.restrictRideBooking);
        setRequireLocationCrossCheck(resolved.requireLocationCrossCheck);
        setLocationMaxDistanceMiles(resolved.locationMaxDistanceMiles);
        setRestrictedAreaMessage(resolved.restrictedAreaMessage || "");
        setDirty(false);
        setLoading(false);
      },
      () => {
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  const loadWaitlist = useCallback(async () => {
    setWaitlistLoading(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Not signed in.");
      const res = await fetch("/api/admin/launch/waitlist?portal=anyroller", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to load AnyRoller waitlist.");
      }
      setWaitlistAreas(Array.isArray(data.areaSummary) ? data.areaSummary : []);
    } catch (err: any) {
      toast.error(err?.message || "Could not load AnyRoller waitlist.");
    } finally {
      setWaitlistLoading(false);
    }
  }, []);

  useEffect(() => {
    if (showWaitlist) {
      void loadWaitlist();
    }
  }, [showWaitlist, loadWaitlist]);

  const handleAddPostcodes = () => {
    const tokens = bulkInput
      .split(/[\n,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tokens.length === 0) return;

    const existing = new Set(allowedPostcodes.map((p) => p.toUpperCase().trim()));
    const added: string[] = [];
    const invalid: string[] = [];

    for (const token of tokens) {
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
      setAllowedPostcodes((prev) => [...prev, ...added]);
      setBulkInput("");
      setDirty(true);
    }
  };

  const handleSave = async () => {
    if (enabled && allowedPostcodes.length === 0) {
      toast.error("Add at least one allowed UK postcode area or district before enabling coverage restrictions.");
      return;
    }
    setSaving(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Not signed in.");
      const res = await fetch("/api/admin/anyroller/launch-postcodes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          anyrollerPostcodeRestrictionsEnabled: enabled,
          anyrollerAllowedPostcodes: allowedPostcodes,
          anyrollerRestrictDriverSignup: restrictDriverSignup,
          anyrollerRestrictRideBooking: restrictRideBooking,
          anyrollerRequireLocationCrossCheck: requireLocationCrossCheck,
          anyrollerLocationMaxDistanceMiles: locationMaxDistanceMiles,
          anyrollerRestrictedAreaMessage: restrictedAreaMessage.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to save AnyRoller coverage postcodes.");
      }
      setDirty(false);
      toast.success("AnyRoller regional coverage postcodes saved to live production.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to publish AnyRoller postcode coverage.");
    } finally {
      setSaving(false);
    }
  };

  const handleNotifyArea = async () => {
    const parsed = parseLaunchPostcodeRule(notifyRule);
    if (!parsed) {
      toast.error("Enter a valid UK postcode area or district (e.g. B, B1, M1).");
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
          portal: "anyroller",
          roles: ["driver", "passenger"],
          customMessage: notifyNote.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Failed to notify AnyRoller waitlist.");
      }
      toast.success(
        data.matchedCount === 0
          ? `No waiting AnyRoller users matched ${parsed.normalized}.`
          : `Processed launch emails for ${data.matchedCount} AnyRoller user(s) in ${parsed.normalized} (${data.deliveredCount || 0} delivered).`
      );
      setNotifyNote("");
      await loadWaitlist();
    } catch (err: any) {
      toast.error(err?.message || "Failed to send AnyRoller launch emails.");
    } finally {
      setNotifying(false);
    }
  };

  const testResult = testPostcode.trim()
    ? evaluatePostcodeAgainstAllowedRules(testPostcode, allowedPostcodes)
    : null;

  return (
    <div className="mb-6 bg-white border border-black rounded-xl p-5 text-black space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-black/15 pb-3">
        <div>
          <h2 className="text-sm font-black uppercase tracking-wider flex items-center gap-2 text-black">
            <MapPin className="w-4 h-4 text-[#007AFF]" />
            AnyRoller Regional Coverage & Driver Launch Postcodes
          </h2>
          <p className="text-xs text-black/70 mt-0.5">
            Gradually open or close AnyRoller driver signups and passenger ride pickups by UK postcode area or district — completely independent of AnyTrader launch areas.
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <span
            className={cn(
              "px-2.5 py-1 rounded-lg border border-black text-[10px] font-black uppercase",
              enabled ? "bg-[#007AFF] text-white" : "bg-slate-100 text-black"
            )}
          >
            {enabled ? "Coverage Restricted" : "UK-Wide Open"}
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              setEnabled(!enabled);
              setDirty(true);
            }}
            className={cn(
              "w-12 h-6 rounded-full relative transition-all border border-black",
              enabled ? "bg-[#007AFF]" : "bg-slate-200"
            )}
            aria-label="Toggle AnyRoller Regional Launch Postcodes"
          >
            <span
              className={cn(
                "absolute top-0.5 w-4 h-4 bg-white rounded-full border border-black transition-all",
                enabled ? "right-0.5" : "left-0.5"
              )}
            />
          </button>
        </div>
      </div>

      {/* Sub-Toggles */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <label className="p-3.5 rounded-xl border border-black bg-slate-50 flex items-start justify-between gap-2 cursor-pointer">
          <div>
            <div className="text-xs font-black uppercase flex items-center gap-1.5 text-black">
              <Users className="w-3.5 h-3.5 text-[#007AFF]" />
              Driver Signups
            </div>
            <p className="text-[11px] text-black/70 mt-0.5">
              Only allow new AnyRoller drivers inside open postcodes.
            </p>
          </div>
          <input
            type="checkbox"
            checked={restrictDriverSignup}
            disabled={!enabled}
            onChange={(e) => {
              setRestrictDriverSignup(e.target.checked);
              setDirty(true);
            }}
            className="w-4 h-4 accent-[#007AFF] mt-0.5 shrink-0"
          />
        </label>

        <label className="p-3.5 rounded-xl border border-black bg-slate-50 flex items-start justify-between gap-2 cursor-pointer">
          <div>
            <div className="text-xs font-black uppercase flex items-center gap-1.5 text-black">
              <Car className="w-3.5 h-3.5 text-[#007AFF]" />
              Ride Bookings
            </div>
            <p className="text-[11px] text-black/70 mt-0.5">
              Block ride pickups outside open postcodes (turn off driver restriction to pre-recruit drivers first).
            </p>
          </div>
          <input
            type="checkbox"
            checked={restrictRideBooking}
            disabled={!enabled}
            onChange={(e) => {
              setRestrictRideBooking(e.target.checked);
              setDirty(true);
            }}
            className="w-4 h-4 accent-[#007AFF] mt-0.5 shrink-0"
          />
        </label>

        <div className="p-3.5 rounded-xl border border-black bg-slate-50 space-y-2">
          <label className="flex items-start justify-between gap-2 cursor-pointer">
            <div>
              <div className="text-xs font-black uppercase flex items-center gap-1.5 text-black">
                <Crosshair className="w-3.5 h-3.5 text-emerald-700" />
                Driver GPS Check
              </div>
              <p className="text-[11px] text-black/70 mt-0.5">
                Cross-check driver GPS vs postcode at signup.
              </p>
            </div>
            <input
              type="checkbox"
              checked={requireLocationCrossCheck}
              onChange={(e) => {
                setRequireLocationCrossCheck(e.target.checked);
                setDirty(true);
              }}
              className="w-4 h-4 accent-emerald-600 mt-0.5 shrink-0"
            />
          </label>
          {requireLocationCrossCheck && (
            <div className="flex items-center justify-between pt-1.5 border-t border-black/15 text-[11px] font-bold">
              <span>Max distance:</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={locationMaxDistanceMiles}
                  onChange={(e) => {
                    setLocationMaxDistanceMiles(Math.max(1, Math.min(100, Number(e.target.value) || 15)));
                    setDirty(true);
                  }}
                  className="w-14 px-1.5 py-0.5 rounded border border-black bg-white text-center font-black text-black"
                />
                <span>mi</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Allowed Postcodes */}
      <div className="space-y-2.5 p-4 rounded-xl border border-black bg-slate-50">
        <div className="flex items-center justify-between">
          <span className="text-xs font-black uppercase text-black">
            Allowed AnyRoller Postcodes ({allowedPostcodes.length})
          </span>
          {enabled && allowedPostcodes.length === 0 && (
            <span className="text-[11px] font-bold text-red-700 flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" />
              Add at least 1 postcode before publishing
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {allowedPostcodes.map((code, idx) => {
            const parsed = parseLaunchPostcodeRule(code);
            return (
              <div
                key={`${code}-${idx}`}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-black text-xs font-bold text-black"
              >
                <span className="font-mono font-black">{code}</span>
                {parsed && (
                  <span className="text-[9px] uppercase font-black px-1 py-0.5 rounded bg-blue-50 border border-black/30">
                    {parsed.scope}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setAllowedPostcodes((prev) => prev.filter((p) => p !== code));
                    setDirty(true);
                  }}
                  className="hover:text-red-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
          {allowedPostcodes.length === 0 && (
            <span className="text-xs text-black/60 italic">No AnyRoller coverage postcodes configured yet.</span>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={bulkInput}
            onChange={(e) => setBulkInput(e.target.value.toUpperCase())}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAddPostcodes();
              }
            }}
            placeholder="Add one or comma-separated postcodes: e.g. B, CV1, M1"
            className="flex-1 px-3 py-2 rounded-lg border border-black bg-white font-mono text-xs text-black"
          />
          <button
            type="button"
            onClick={handleAddPostcodes}
            className="px-3.5 py-2 rounded-lg border border-black bg-black text-white text-xs font-bold hover:bg-slate-800 flex items-center justify-center gap-1.5 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Add
          </button>
        </div>
      </div>

      {/* Live Tester + Custom Message */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="p-3.5 rounded-xl border border-black bg-white space-y-2">
          <label className="text-[11px] font-black uppercase text-black flex items-center gap-1.5">
            <Search className="w-3.5 h-3.5" />
            Test Postcode Coverage
          </label>
          <input
            type="text"
            value={testPostcode}
            onChange={(e) => setTestPostcode(e.target.value.toUpperCase())}
            placeholder="e.g. B1 1AA or BD1 1AA"
            className="w-full px-3 py-2 rounded-lg border border-black bg-slate-50 font-mono text-xs text-black"
          />
          {testResult && (
            <div
              className={cn(
                "p-2 rounded-lg border border-black text-xs font-bold flex items-center gap-1.5",
                testResult.allowed ? "bg-emerald-50" : "bg-red-50"
              )}
            >
              {testResult.allowed ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 text-red-700 shrink-0" />
              )}
              <span>
                {testResult.allowed
                  ? `OPEN — Matched "${testResult.matchedRule}"`
                  : testResult.reason || "CLOSED — Outside AnyRoller coverage."}
              </span>
            </div>
          )}
        </div>

        <div className="p-3.5 rounded-xl border border-black bg-white space-y-2">
          <label className="text-[11px] font-black uppercase text-black">
            Custom Out-of-Area Message (Optional)
          </label>
          <textarea
            rows={2}
            value={restrictedAreaMessage}
            onChange={(e) => {
              setRestrictedAreaMessage(e.target.value);
              setDirty(true);
            }}
            placeholder="e.g. AnyRoller is expanding city by city. Join the driver waitlist to be notified when your city launches!"
            className="w-full px-3 py-2 rounded-lg border border-black bg-slate-50 text-xs text-black resize-none"
          />
        </div>
      </div>

      {/* Footer Actions + Waitlist Drawer */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-black/15">
        <button
          type="button"
          onClick={() => setShowWaitlist((prev) => !prev)}
          className="px-3.5 py-2 rounded-lg border border-black bg-slate-50 hover:bg-slate-100 text-xs font-bold text-black flex items-center gap-1.5"
        >
          <Mail className="w-3.5 h-3.5 text-[#007AFF]" />
          {showWaitlist ? "Hide AnyRoller Waitlist" : "AnyRoller Waitlist & Notify Area"}
        </button>

        <button
          type="button"
          disabled={saving || !dirty}
          onClick={handleSave}
          className="px-4 py-2 rounded-lg border border-black bg-[#007AFF] text-white text-xs font-black uppercase hover:bg-[#005EC2] disabled:opacity-40 flex items-center gap-1.5"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          Publish AnyRoller Coverage
        </button>
      </div>

      {showWaitlist && (
        <div className="p-4 rounded-xl border border-black bg-blue-50 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black uppercase text-black">
              AnyRoller Out-of-Area Driver & Passenger Waitlist
            </span>
            <button
              type="button"
              onClick={loadWaitlist}
              disabled={waitlistLoading}
              className="px-2.5 py-1 rounded-lg border border-black bg-white text-[11px] font-bold flex items-center gap-1"
            >
              <RefreshCw className={cn("w-3 h-3", waitlistLoading && "animate-spin")} />
              Refresh
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <input
              type="text"
              value={notifyRule}
              onChange={(e) => setNotifyRule(e.target.value.toUpperCase())}
              placeholder="Area/District to notify e.g. B"
              className="px-3 py-2 rounded-lg border border-black bg-white font-mono text-xs font-bold text-black"
            />
            <input
              type="text"
              value={notifyNote}
              onChange={(e) => setNotifyNote(e.target.value)}
              placeholder="Optional launch message..."
              className="px-3 py-2 rounded-lg border border-black bg-white text-xs text-black"
            />
            <button
              type="button"
              disabled={notifying || !notifyRule.trim()}
              onClick={handleNotifyArea}
              className="px-3 py-2 rounded-lg border border-black bg-black text-white text-xs font-black hover:bg-slate-800 disabled:opacity-40 flex items-center justify-center gap-1.5"
            >
              {notifying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
              Email Waiting Users
            </button>
          </div>

          {waitlistLoading ? (
            <div className="text-xs font-bold text-black/70">Loading AnyRoller waitlist...</div>
          ) : waitlistAreas.length === 0 ? (
            <div className="text-xs font-bold text-black/70 bg-white border border-black rounded-lg p-3">
              No AnyRoller waitlist entries yet.
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {waitlistAreas.map((a) => (
                <button
                  key={a.postcodeArea}
                  type="button"
                  onClick={() => setNotifyRule(a.postcodeArea)}
                  className="px-3 py-1.5 rounded-lg border border-black bg-white hover:bg-slate-50 text-xs font-bold text-black flex items-center gap-2"
                >
                  <span className="font-mono font-black">{a.postcodeArea}</span>
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 border border-black/40 text-[10px] font-black">
                    {a.waiting} waiting
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default AnyRollerLaunchPostcodePanel;
