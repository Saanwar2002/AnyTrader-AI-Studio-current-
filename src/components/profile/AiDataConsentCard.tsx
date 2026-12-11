import React, { useEffect, useState } from "react";
import { Bot, ShieldCheck, Lock, Loader2, CheckCircle2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { getApiUrl } from "@/src/lib/apiUrl";

interface AccountAiConsentState {
  controlId: string;
  tenantId: string;
  internalAiUse: boolean;
  externalAiTrainingOptIn: boolean;
  commercialLicensingOptIn: boolean;
  status: "active" | "revoked";
  hasPreviouslyRevokedExternal: boolean;
  consentVersion: string;
  updatedAt: string;
  revokedAt?: string;
}

interface AiDataConsentCardProps {
  user: any;
}

export const AiDataConsentCard: React.FC<AiDataConsentCardProps> = ({ user }) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [consent, setConsent] = useState<AccountAiConsentState | null>(null);
  const [internalAiUse, setInternalAiUse] = useState(true);
  const [externalAiOptIn, setExternalAiOptIn] = useState(false);
  const [reConsentChecked, setReConsentChecked] = useState(false);

  const loadConsent = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl("/api/intelligence/my-ai-consent"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.consent) {
        setConsent(data.consent);
        setInternalAiUse(Boolean(data.consent.internalAiUse));
        setExternalAiOptIn(Boolean(data.consent.externalAiTrainingOptIn));
        setReConsentChecked(false);
      }
    } catch (err) {
      console.error("Failed to load AI consent settings:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadConsent();
  }, [user?.uid]);

  const needsReConsentCeremony =
    Boolean(consent?.hasPreviouslyRevokedExternal) &&
    !consent?.externalAiTrainingOptIn &&
    externalAiOptIn;

  const hasChanges =
    consent !== null &&
    (internalAiUse !== consent.internalAiUse ||
      externalAiOptIn !== consent.externalAiTrainingOptIn);

  const handleSave = async () => {
    if (!user || saving) return;
    if (needsReConsentCeremony && !reConsentChecked) {
      toast.error("Please tick the re-consent confirmation box to re-enable external AI training.");
      return;
    }

    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(getApiUrl("/api/intelligence/my-ai-consent"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          internalAiUse,
          externalAiTrainingOptIn: externalAiOptIn,
          commercialLicensingOptIn: externalAiOptIn,
          reConsentCeremony: needsReConsentCeremony ? reConsentChecked : false,
          reason: "Updated from Profile AI Data Rights controls",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Unable to save AI privacy preferences.");
      }

      setConsent(data.consent);
      setReConsentChecked(false);
      if (data.revocationNoticeId) {
        toast.success(
          `AI preferences saved. External revocation notice (${data.revocationNoticeId}) published for third-party partners.`
        );
      } else {
        toast.success("Your AI data training preferences have been saved.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Could not update AI privacy preferences.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-black p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-black text-black flex items-center gap-2">
            <Bot className="w-4 h-4 text-blue-700" />
            AI Training &amp; Data Rights Controls (§8.3)
          </h4>
          <p className="text-[11px] text-black mt-1 leading-relaxed">
            Control whether anonymized job scopes &amp; UK price data may improve AnyTrader’s built-in AI assistant or be licensed to verified third-party AI partners. Personal contact details, full postcodes, KYC documents, and photos are <strong>never</strong> shared.
          </p>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-3 text-xs font-bold text-black">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading your AI privacy controls...
        </div>
      ) : (
        <div className="space-y-2.5">
          {/* Control 1: Internal AnyTrader AI Optimization */}
          <label className="flex items-start justify-between gap-3 p-3 bg-slate-50 rounded-xl border border-black cursor-pointer">
            <div className="space-y-0.5">
              <span className="text-xs font-black text-black block">
                Built-In AnyTrader AI Optimization
              </span>
              <span className="text-[11px] text-black block leading-snug">
                Allow anonymized job &amp; pricing trends to auto-train AnyTrader’s UK assistant for better price guides and matching.
              </span>
            </div>
            <input
              type="checkbox"
              checked={internalAiUse}
              onChange={(e) => setInternalAiUse(e.target.checked)}
              className="mt-1 h-4 w-4 accent-black shrink-0 cursor-pointer"
            />
          </label>

          {/* Control 2: External Third-Party AI Agent Training (OFF by default) */}
          <label className="flex items-start justify-between gap-3 p-3 bg-slate-50 rounded-xl border border-black cursor-pointer">
            <div className="space-y-0.5">
              <span className="text-xs font-black text-black flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-emerald-700" />
                Third-Party AI Agent Training (Opt-In Only)
              </span>
              <span className="text-[11px] text-black block leading-snug">
                Explicitly allow PII-scrubbed, outward-postcode-only job summaries to be licensed to vetted third-party AI partners. Revoking immediately sends a purge notice.
              </span>
            </div>
            <input
              type="checkbox"
              checked={externalAiOptIn}
              onChange={(e) => setExternalAiOptIn(e.target.checked)}
              className="mt-1 h-4 w-4 accent-black shrink-0 cursor-pointer"
            />
          </label>

          {needsReConsentCeremony && (
            <label className="flex items-start gap-2.5 p-3 bg-amber-50 rounded-xl border border-black cursor-pointer">
              <input
                type="checkbox"
                checked={reConsentChecked}
                onChange={(e) => setReConsentChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-black shrink-0 cursor-pointer"
              />
              <span className="text-[11px] font-bold text-black leading-snug">
                <AlertTriangle className="w-3.5 h-3.5 inline mr-1 text-amber-700" />
                Re-Consent Confirmation: I previously revoked external AI training and explicitly confirm I wish to opt back in for future anonymized batches.
              </span>
            </label>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[10px] font-bold text-black flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
              {consent?.updatedAt
                ? `Last verified: ${new Date(consent.updatedAt).toLocaleDateString()}`
                : "Default UK GDPR safe policy active"}
            </span>
            <button
              type="button"
              disabled={saving || !hasChanges}
              onClick={handleSave}
              className="px-4 py-2 bg-slate-900 text-white text-xs font-black rounded-xl border border-black hover:bg-slate-800 transition-colors disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
            >
              {saving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Save AI Preferences
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
