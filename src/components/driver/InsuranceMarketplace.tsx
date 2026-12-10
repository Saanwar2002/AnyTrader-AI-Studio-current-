import React, { useEffect, useState } from "react";
import {
  ChevronLeft,
  CheckCircle2,
  Star,
  ExternalLink,
  ShieldCheck,
  ShieldAlert,
  Upload,
} from "lucide-react";
import { cn } from "@/src/lib/utils";
import { openSafeExternalUrl, sanitizeExternalUrl } from "@/src/lib/safeExternalUrl";
import { db, collection, getDocs, query, where, limit } from "@/src/firebase";
import { toast } from "sonner";

interface Partner {
  id: string;
  name: string;
  description: string;
  logoUrl?: string;
  trackingUrl: string;
  rating: number;
  totalDrivers: number;
  startingPrice: string;
  benefits: string[];
  highlight?: string;
  tier: "basic" | "featured" | "exclusive";
}

export default function InsuranceMarketplace({
  onBack,
  onUploadInsurance,
  currentProvider,
  daysUntilExpiry,
}: {
  onBack: () => void;
  onUploadInsurance?: () => void;
  currentProvider: string | null;
  daysUntilExpiry: number | null;
}) {
  const [partners, setPartners] = useState<Partner[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    const fetchPartners = async () => {
      try {
        const q = query(
          collection(db, "partners"),
          where("category", "==", "Insurance"),
          where("status", "==", "active"),
          limit(25)
        );
        const snapshot = await getDocs(q);
        if (!isMounted) return;
        const fetched = snapshot.docs
          .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Partner))
          .filter((p) => Boolean(sanitizeExternalUrl(p.trackingUrl)));

        fetched.sort((a, b) => {
          const tierScore = (t?: string) => (t === "exclusive" ? 2 : t === "featured" ? 1 : 0);
          const diff = tierScore(b.tier) - tierScore(a.tier);
          if (diff !== 0) return diff;
          return (Number(b.rating) || 0) - (Number(a.rating) || 0);
        });
        setPartners(fetched);
      } catch (err) {
        console.error("[InsuranceMarketplace] Failed fetching active partners:", err);
        if (isMounted) setPartners([]);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchPartners();
    return () => {
      isMounted = false;
    };
  }, []);

  const handlePartnerClick = (partner: Partner) => {
    const safeUrl = sanitizeExternalUrl(partner.trackingUrl);
    if (!safeUrl) {
      toast.error("Partner quote link is currently unavailable.");
      return;
    }
    const opened = openSafeExternalUrl(safeUrl);
    if (!opened) {
      toast.info(`Open ${partner.name} in a new browser tab if popups are blocked.`);
    }
  };

  const handleUpdatePolicy = () => {
    if (onUploadInsurance) {
      onUploadInsurance();
    } else {
      onBack();
    }
  };

  const hasActivePolicyInfo = Boolean(currentProvider) || daysUntilExpiry !== null;
  const isExpired = daysUntilExpiry !== null && daysUntilExpiry <= 0;
  const isExpiringSoon = daysUntilExpiry !== null && daysUntilExpiry > 0 && daysUntilExpiry <= 28;

  return (
    <div className="flex-1 bg-[#0D0D0F] text-white flex flex-col h-full font-sans absolute inset-0 z-50">
      <div className="sticky top-0 bg-[#0D0D0F]/90 backdrop-blur-xl z-20 px-4 py-4 flex items-center justify-between border-b border-white/20">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="w-10 h-10 bg-[#1A1A1E] border border-white/20 rounded-xl flex items-center justify-center text-[#E4E4E7] active:text-white transition-colors group"
          >
            <ChevronLeft className="w-6 h-6 group-hover:-translate-x-0.5 transition-transform" />
          </button>
          <h1 className="text-xl font-black tracking-tight">Insurance</h1>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-6 pb-24">
        {/* Current Policy Card */}
        <div className="bg-[#1A1A1E] border border-white/20 rounded-2xl p-5 mb-8">
          <div className="flex items-center gap-3 mb-4">
            <div
              className={cn(
                "w-10 h-10 rounded-xl flex items-center justify-center shrink-0",
                !hasActivePolicyInfo || isExpired
                  ? "bg-[#FF3B30]/10 text-[#FF3B30]"
                  : isExpiringSoon
                  ? "bg-[#FF9500]/10 text-[#FF9500]"
                  : "bg-[#00D26A]/10 text-[#00D26A]"
              )}
            >
              {!hasActivePolicyInfo || isExpired ? (
                <ShieldAlert className="w-5 h-5" />
              ) : (
                <ShieldCheck className="w-5 h-5" />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="text-sm font-bold text-white tracking-tight truncate">
                {hasActivePolicyInfo
                  ? currentProvider
                    ? `${currentProvider} Cover`
                    : "Hire & Reward PHV Policy"
                  : "No active PHV policy on file"}
              </h2>
              <p
                className={cn(
                  "text-xs font-bold leading-relaxed",
                  !hasActivePolicyInfo || isExpired
                    ? "text-[#FF3B30]"
                    : isExpiringSoon
                    ? "text-[#FF9500]"
                    : "text-[#A1A1AA]"
                )}
              >
                {!hasActivePolicyInfo
                  ? "Upload your Hire & Reward certificate in Vehicle & Docs"
                  : daysUntilExpiry === null
                  ? "Expiry date pending verification"
                  : isExpired
                  ? "Policy expired — renewal required"
                  : `Expires in ${daysUntilExpiry} ${daysUntilExpiry === 1 ? "day" : "days"}`}
              </p>
            </div>
          </div>

          <div className="bg-[#0D0D0F] p-3 rounded-xl border border-white/20 flex items-center justify-between gap-2">
            <div>
              <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-wider mb-0.5">
                Status
              </p>
              <div className="flex items-center gap-1.5 text-xs font-black text-white">
                <div
                  className={cn(
                    "w-2 h-2 rounded-full",
                    !hasActivePolicyInfo || isExpired
                      ? "bg-[#FF3B30]"
                      : isExpiringSoon
                      ? "bg-[#FF9500]"
                      : "bg-[#00D26A]"
                  )}
                />
                {!hasActivePolicyInfo
                  ? "Not Uploaded"
                  : isExpired
                  ? "Expired"
                  : isExpiringSoon
                  ? "Expiring Soon"
                  : "Active Policy"}
              </div>
            </div>
            <button
              type="button"
              onClick={handleUpdatePolicy}
              className="text-[11px] font-black uppercase text-[#00D26A] bg-[#00D26A]/10 hover:bg-[#00D26A]/20 border border-[#00D26A]/30 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5"
            >
              <Upload className="w-3 h-3" />
              {hasActivePolicyInfo ? "Update Policy" : "Upload Policy"}
            </button>
          </div>
        </div>

        {/* Marketplace Section */}
        <div>
          <h3 className="text-sm font-black text-white uppercase tracking-widest mb-1">
            Compare Partners
          </h3>
          <p className="text-xs text-[#A1A1AA] font-medium leading-relaxed mb-4">
            Verified PHV Hire & Reward partners for AnyRoller drivers.
          </p>

          {loading ? (
            <div className="text-center py-10">
              <div className="w-8 h-8 rounded-full border-2 border-[#00D26A] border-t-transparent animate-spin mx-auto mb-4" />
              <p className="text-sm text-[#A1A1AA] font-bold">Loading verified partners...</p>
            </div>
          ) : partners.length === 0 ? (
            <div className="bg-[#1A1A1E] border border-white/20 rounded-2xl p-6 text-center">
              <ShieldCheck className="w-10 h-10 text-[#00D26A] mx-auto mb-3 opacity-80" />
              <h4 className="text-sm font-black text-white mb-1">Partner quotes coming soon</h4>
              <p className="text-xs text-[#A1A1AA] leading-relaxed mb-4">
                Partner quotes coming soon — upload your existing PHV certificate in Vehicle & Docs to stay compliant and active on AnyRoller.
              </p>
              <button
                type="button"
                onClick={handleUpdatePolicy}
                className="bg-white text-black border border-black text-xs font-black uppercase tracking-widest px-4 py-2.5 rounded-xl active:scale-95 transition-transform inline-flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload Existing PHV Certificate
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {partners.map((partner) => (
                <div
                  key={partner.id}
                  className={cn(
                    "bg-[#1A1A1E] border rounded-2xl transition-all relative overflow-hidden",
                    partner.tier === "featured" || partner.tier === "exclusive"
                      ? "border-[#00D26A]/60 shadow-[0_0_20px_rgba(0,210,106,0.05)]"
                      : "border-white/20"
                  )}
                >
                  {(partner.tier === "featured" || partner.tier === "exclusive") && (
                    <div className="absolute top-0 right-0 bg-[#00D26A] text-[#0D0D0F] text-[9px] font-black uppercase tracking-widest px-2.5 py-0.5 rounded-bl-lg z-10">
                      Recommended
                    </div>
                  )}

                  <div className="p-4">
                    <div className="flex justify-between items-start mb-3">
                      <div>
                        <h4 className="text-lg font-black text-white tracking-tight leading-none mb-1.5">
                          {partner.name}
                        </h4>
                        <div className="flex items-center gap-2 text-xs font-medium">
                          <div className="flex items-center text-[#FF9500]">
                            <Star className="w-3.5 h-3.5 fill-[#FF9500] mr-1" />
                            <span className="font-bold text-white">
                              {(Number(partner.rating) || 0).toFixed(1)}
                            </span>
                          </div>
                          <span className="text-[#A1A1AA]">·</span>
                          <span className="text-[#A1A1AA]">
                            {Number(partner.totalDrivers) || 0} drivers
                          </span>
                        </div>
                      </div>
                    </div>

                    {partner.highlight && (
                      <div className="bg-[#00D26A]/10 border border-[#00D26A]/20 text-[#00D26A] text-[11px] font-black uppercase tracking-widest px-2.5 py-1.5 rounded-lg mb-3 inline-flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {partner.highlight}
                      </div>
                    )}

                    <p className="text-xs text-[#E4E4E7] leading-relaxed mb-4">
                      {partner.description}
                    </p>

                    {Array.isArray(partner.benefits) && partner.benefits.length > 0 && (
                      <div className="space-y-2 mb-4">
                        {partner.benefits.slice(0, 3).map((benefit, idx) => (
                          <div key={idx} className="flex items-start gap-2">
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#00D26A] shrink-0 mt-0.5" />
                            <span className="text-xs text-[#A1A1AA] font-medium">{benefit}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="pt-4 border-t border-white/15 flex items-center justify-between">
                      <div>
                        <p className="text-[10px] font-bold text-[#A1A1AA] uppercase tracking-widest mb-0.5">
                          Estimated
                        </p>
                        <p className="text-[#00D26A] font-black">{partner.startingPrice}</p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handlePartnerClick(partner)}
                        className="bg-[#252529] hover:bg-[#333338] text-white text-xs font-black uppercase tracking-widest px-4 py-2.5 rounded-xl border border-white/20 transition-colors flex items-center gap-1.5"
                      >
                        Get Quote <ExternalLink className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
