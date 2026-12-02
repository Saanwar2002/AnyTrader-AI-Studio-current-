import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { useNavigate } from "react-router-dom";
import {
  Shield,
  Wrench,
  PoundSterling,
  ChevronRight,
  ExternalLink,
  Zap,
  Award,
} from "lucide-react";
import { cn } from "@/src/lib/utils";
import { openSafeExternalUrl } from "@/src/lib/safeExternalUrl";
import { db, collection, query, where, limit as fsLimit, onSnapshot } from "@/src/firebase";
import { useAuth } from "./AuthProvider";
import { trackClick, generateLead } from "@/src/services/leadService";
import {
  SanitizedPartnerPerk,
  sanitizeCampaignPerk,
} from "@/src/lib/monetizationPerksHelpers";

interface Perk extends SanitizedPartnerPerk {
  icon: any;
  color: string;
}

const DEFAULT_TRADER_PERKS: Perk[] = [
  {
    id: "trader-compliance-docs",
    title: "Verify Insurance & Credentials",
    description:
      "Upload your Public Liability Insurance and trade accreditations to earn Verified Pro badges on every quote.",
    icon: Shield,
    color: "blue",
    category: "Verification",
    cta: "Verify Profile",
    link: "/profile#verification",
    isExternal: false,
    isCampaign: false,
    badge: "Most Popular",
  },
  {
    id: "trader-banner-ads",
    title: "Local Banner & Search Promotions",
    description:
      "Feature your business at the top of local homeowner dashboards and directory results.",
    icon: Zap,
    color: "orange",
    category: "Growth",
    cta: "Open Ad Studio",
    link: "/trader/banner-ads",
    isExternal: false,
    isCampaign: false,
  },
  {
    id: "trader-tradeos-billing",
    title: "Zero-Lead-Fee Billing & Invoices",
    description:
      "Manage subscription tiers, Stripe Connect payouts, and automated UK sole trader tax reserves.",
    icon: PoundSterling,
    color: "green",
    category: "TradeOS",
    cta: "Open Billing",
    link: "/billing",
    isExternal: false,
    isCampaign: false,
  },
  {
    id: "trader-outreach",
    title: "Availability & Smart Calendar",
    description:
      "Keep your working schedule synced so homeowners only send requests on dates you are free.",
    icon: Wrench,
    color: "rose",
    category: "Scheduling",
    cta: "Manage Calendar",
    link: "/trader/calendar",
    isExternal: false,
    isCampaign: false,
  },
];

export default function PartnerPerks({ limit }: { limit?: number }) {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [activeCampaigns, setActiveCampaigns] = useState<any[]>([]);
  const [showAll, setShowAll] = useState(false);
  const attributedCampaignIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!user?.uid) {
      setActiveCampaigns([]);
      return;
    }

    const q = query(
      collection(db, "campaigns"),
      where("status", "==", "active"),
      where("targetRole", "in", ["tradesperson", "both"]),
      fsLimit(25)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        setActiveCampaigns(snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
      },
      (error) => {
        console.warn("PartnerPerks campaigns listing unavailable:", error);
      }
    );

    return () => unsub();
  }, [user?.uid]);

  const mappedCampaigns: Perk[] = useMemo(() => {
    const valid: Perk[] = [];
    for (const c of activeCampaigns) {
      const sanitized = sanitizeCampaignPerk(c);
      if (!sanitized) continue;
      valid.push({
        ...sanitized,
        icon: Shield,
        color: "blue",
      });
    }
    return valid;
  }, [activeCampaigns]);

  const combinedPerks = useMemo(
    () => [...mappedCampaigns, ...DEFAULT_TRADER_PERKS],
    [mappedCampaigns]
  );

  const hasMore = Boolean(limit && combinedPerks.length > limit);
  const displayPerks =
    limit && !showAll ? combinedPerks.slice(0, limit) : combinedPerks;

  const handlePerkClick = (perk: Perk, e: React.MouseEvent) => {
    e.preventDefault();
    if (!perk.link || perk.link === "#") return;

    // Navigate synchronously inside click gesture so popup blockers do not block external offers
    if (!perk.isExternal && perk.link.startsWith("/")) {
      navigate(perk.link);
    } else if (perk.isExternal) {
      openSafeExternalUrl(perk.link);
    }

    // Fire server-verified click/lead attribution without blocking navigation (session-deduped)
    if (perk.isCampaign && user?.uid && perk.partnerId) {
      void trackClick(perk.id);
      if (!attributedCampaignIdsRef.current.has(perk.id)) {
        attributedCampaignIdsRef.current.add(perk.id);
        void generateLead(
          perk.partnerId,
          perk.id,
          user.uid,
          profile?.role || "tradesperson"
        );
      }
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-1.5">
          <Award className="w-4 h-4 text-black" />
          <h2 className="text-xs font-bold text-black uppercase tracking-wider">
            Partner Perks & Pro Tools
          </h2>
        </div>
        {hasMore ? (
          <button
            type="button"
            onClick={() => setShowAll((prev) => !prev)}
            className="text-xs font-bold text-black underline underline-offset-2 hover:text-black/75 cursor-pointer"
          >
            {showAll ? "Show Less" : `View All (${combinedPerks.length})`}
          </button>
        ) : (
          !limit && (
            <p className="text-xs text-black/75 font-medium">
              Exclusive tools & offers for AnyTrader Pros
            </p>
          )
        )}
      </div>

      <div
        className={cn(
          "grid gap-3",
          limit && !showAll ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2 lg:grid-cols-3"
        )}
      >
        {displayPerks.map((perk, idx) => (
          <motion.a
            key={perk.id}
            href={perk.link}
            target={perk.isExternal ? "_blank" : undefined}
            rel={perk.isExternal ? "noopener noreferrer" : undefined}
            onClick={(e) => handlePerkClick(perk, e)}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: idx * 0.04 }}
            className="group block bg-white hover:bg-slate-50 border border-black p-3 rounded-2xl transition-all relative overflow-hidden cursor-pointer"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 mb-1">
                  <span className="text-[9px] font-bold uppercase tracking-wider text-black bg-slate-100 border border-black/20 px-1.5 py-0.5 rounded flex items-center leading-none">
                    {perk.isCampaign ? "Partner Offer" : "Pro Tool"}
                  </span>
                  {perk.badge && (
                    <span className="text-[10px] font-semibold text-black/80 truncate leading-none">
                      • {perk.badge}
                    </span>
                  )}
                </div>
                <h3 className="text-sm font-semibold text-black truncate">
                  {perk.category}: {perk.title}
                </h3>
                <p className="text-[11px] text-black/80 line-clamp-1 mt-0.5">
                  {perk.description}
                </p>
              </div>
              <div className="shrink-0 flex items-center">
                {perk.isExternal ? (
                  <ExternalLink className="w-4 h-4 text-black/70 group-hover:text-black transition-colors" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-black/70 group-hover:text-black transition-colors" />
                )}
              </div>
            </div>
          </motion.a>
        ))}
      </div>

      {limit && (
        <div className="bg-primary/5 rounded-3xl p-5 border border-black flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-primary text-white border border-black flex items-center justify-center shadow-sm shrink-0">
              <Zap className="w-6 h-6 fill-current" />
            </div>
            <div>
              <h4 className="font-black text-black">Grow Your Local Visibility</h4>
              <p className="text-sm text-black/80">
                Promote your profile in search results or manage active banner ad campaigns.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate("/ad-studio")}
              className="bg-white text-black px-4 py-2.5 rounded-2xl font-black text-xs border border-black hover:bg-slate-50 transition-all cursor-pointer"
            >
              Search Ads
            </button>
            <button
              type="button"
              onClick={() => navigate("/trader/banner-ads")}
              className="bg-primary text-white px-5 py-2.5 rounded-2xl font-black text-xs border border-black hover:bg-primary-hover transition-all active:scale-95 cursor-pointer"
            >
              Banner Studio
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
