import React from "react";
import { Award, Zap, ShieldCheck, Star, Trophy, Sparkles, CheckCircle2, Heart, Video, Shield } from "lucide-react";
import { cn } from "./utils";
import { PROFESSIONAL_BADGES } from "../constants";
import {
  getCanonicalCompletedJobsCount,
  getCanonicalRating,
  getCanonicalResponseRate,
  getCanonicalReviewCount,
  isCanonicalTraderInsured,
  isCanonicalTraderVerified,
} from "./profileOfferingsAndBadges";
import { isCanonicalTraderVideoVerified } from "./videoVerificationHelpers";

export interface Badge {
  id: string;
  label: string;
  icon: React.ReactNode;
  color: string;
  bgColor: string;
  description: string;
  priority: number;
  category?: "earned" | "guarantee";
}

export const getTraderBadges = (profile: any): Badge[] => {
  if (!profile) return [];
  const badges: Badge[] = [];

  // 1. Founding Member (Highest Status)
  if (profile.isFoundingMember === true) {
    badges.push({
      id: "founding_member",
      label: "Founding Member",
      icon: <Sparkles className="w-3 h-3" />,
      color: "text-amber-900",
      bgColor: "bg-amber-100",
      description: "Early supporter with locked-in lifetime pricing & perks.",
      priority: 1,
      category: "earned",
    });
  }

  // 2. Top Rated (4.8+ Rating with 5+ Reviews)
  const rating = getCanonicalRating(profile);
  const reviewCount = getCanonicalReviewCount(profile);
  if (rating !== null && rating >= 4.8 && reviewCount >= 5) {
    badges.push({
      id: "top_rated",
      label: "Top Rated",
      icon: <Star className="w-3 h-3 fill-current" />,
      color: "text-yellow-900",
      bgColor: "bg-yellow-100",
      description: `Consistently rated 4.8+ stars across ${reviewCount}+ verified client reviews.`,
      priority: 2,
      category: "earned",
    });
  }

  // 3. Fast Responder (90%+ Response Rate)
  const responseRate = getCanonicalResponseRate(profile);
  if (responseRate !== null && responseRate >= 90) {
    badges.push({
      id: "fast_responder",
      label: "Fast Responder",
      icon: <Zap className="w-3 h-3 fill-current" />,
      color: "text-blue-900",
      bgColor: "bg-blue-100",
      description: "Replies to new client inquiries and job leads quickly.",
      priority: 3,
      category: "earned",
    });
  }

  // 4. Community Hero (3+ Boosted Emergency Jobs Completed)
  const jobsDone = getCanonicalCompletedJobsCount(profile);
  const boostedEmergencyJobsDone = Number(profile.boostedEmergencyJobsDone || 0);

  if (Number.isFinite(boostedEmergencyJobsDone) && boostedEmergencyJobsDone >= 3) {
    badges.push({
      id: "community_hero",
      label: "Community Hero",
      icon: <Heart className="w-3 h-3 fill-current" />,
      color: "text-rose-900",
      bgColor: "bg-rose-100",
      description: "Completed 3+ Boosted Emergency call-outs with rapid assistance.",
      priority: 3.5,
      category: "earned",
    });
  }

  // 5. Milestone Jobs (50+ or 10+)
  if (jobsDone >= 50) {
    badges.push({
      id: "milestone_50",
      label: "Master Pro (50+)",
      icon: <Trophy className="w-3 h-3" />,
      color: "text-purple-900",
      bgColor: "bg-purple-100",
      description: "Successfully completed over 50 jobs on AnyTrader.",
      priority: 4,
      category: "earned",
    });
  } else if (jobsDone >= 10) {
    badges.push({
      id: "milestone_10",
      label: "10+ Jobs Pro",
      icon: <Award className="w-3 h-3" />,
      color: "text-emerald-900",
      bgColor: "bg-emerald-100",
      description: "Successfully completed 10+ jobs on AnyTrader.",
      priority: 4,
      category: "earned",
    });
  }

  // 6. Video Verified (Admin-Approved Credential Video)
  if (isCanonicalTraderVideoVerified(profile)) {
    badges.push({
      id: "video_verified",
      label: "Video Verified",
      icon: <Video className="w-3 h-3" />,
      color: "text-indigo-900",
      bgColor: "bg-indigo-100",
      description: "Identity and trade credentials verified via Admin-approved video.",
      priority: 4.5,
      category: "earned",
    });
  }

  // 7. Tiered Trust & Verification Badges (Strict Server Status)
  const verificationStatusLower = String(profile.verificationStatus || "").toLowerCase();
  if (verificationStatusLower === "auditioned") {
    badges.push({
      id: "auditioned_pro",
      label: "Auditioned Master",
      icon: <ShieldCheck className="w-3 h-3 fill-current" />,
      color: "text-indigo-900",
      bgColor: "bg-indigo-100",
      description: "Highest level of vetting: physical site audit & verified client references.",
      priority: 5,
      category: "earned",
    });
  } else if (verificationStatusLower === "vetted") {
    badges.push({
      id: "vetted_pro",
      label: "Vetted Pro",
      icon: <ShieldCheck className="w-3 h-3" />,
      color: "text-emerald-900",
      bgColor: "bg-emerald-100",
      description: "Multi-stage background, insurance, and certification verification.",
      priority: 5,
      category: "earned",
    });
  } else if (isCanonicalTraderVerified(profile)) {
    badges.push({
      id: "verified_pro",
      label: "ID Verified",
      icon: <CheckCircle2 className="w-3 h-3" />,
      color: "text-blue-900",
      bgColor: "bg-blue-100",
      description: "Official Identity & Trade Documents approved by AnyTrader.",
      priority: 5,
      category: "earned",
    });
  }

  // 8. Fully Insured (Admin-Approved Active Public Liability Insurance)
  if (isCanonicalTraderInsured(profile)) {
    badges.push({
      id: "fully_insured",
      label: "Fully Insured",
      icon: <Shield className="w-3 h-3" />,
      color: "text-emerald-900",
      bgColor: "bg-emerald-100",
      description: "Verified active Public Liability Insurance on file.",
      priority: 5.5,
      category: "earned",
    });
  }

  // 9. Guarantee Protection Badge (Membership Tier Backed)
  const tierLower = String(profile.tier || profile.tierId || "").toLowerCase();
  if (tierLower.includes("elite") || tierLower.includes("gold")) {
    badges.push({
      id: "guarantee_1k",
      label: "£1,000 Protected",
      icon: <ShieldCheck className="w-3 h-3" />,
      color: "text-purple-900",
      bgColor: "bg-purple-100",
      description: "Jobs booked with this trader are protected up to £1,000 under the AnyTrader Guarantee.",
      priority: 6,
      category: "earned",
    });
  } else if (tierLower.includes("pro") || tierLower.includes("silver") || profile.isFoundingMember === true) {
    badges.push({
      id: "guarantee_500",
      label: "£500 Protected",
      icon: <ShieldCheck className="w-3 h-3" />,
      color: "text-sky-900",
      bgColor: "bg-sky-100",
      description: "Jobs booked with this trader are protected up to £500 under the AnyTrader Guarantee.",
      priority: 6,
      category: "earned",
    });
  }

  // 10. Local Favorite (Server-assigned)
  if (profile.isLocalFavorite === true) {
    badges.push({
      id: "local_favorite",
      label: "Local Favorite",
      icon: <Heart className="w-3 h-3 fill-current" />,
      color: "text-rose-900",
      bgColor: "bg-rose-100",
      description: "Highly recommended by neighbors in your postcode.",
      priority: 7,
      category: "earned",
    });
  }

  return badges.sort((a, b) => a.priority - b.priority);
};

/**
 * Resolves display metadata for any badge ID (either an earned badge from `getTraderBadges`
 * or a selectable guarantee from `PROFESSIONAL_BADGES`) for compact Search Card chips.
 */
export const resolveBadgeChipForCard = (
  badgeId: string,
  profile: any,
  earnedBadges?: Badge[]
): Badge | null => {
  const earnedList = earnedBadges ?? getTraderBadges(profile);

  // Map `id_verified` alias to the trader's canonical verification badge (`auditioned_pro` / `vetted_pro` / `verified_pro`)
  if (badgeId === "id_verified") {
    const verBadge = earnedList.find(
      (b) => b.id === "auditioned_pro" || b.id === "vetted_pro" || b.id === "verified_pro"
    );
    if (verBadge) return verBadge;
  }

  const matchedEarned = earnedList.find((b) => b.id === badgeId);
  if (matchedEarned) return matchedEarned;

  const prof = PROFESSIONAL_BADGES.find((b) => b.id === badgeId);
  if (!prof) return null;

  return {
    id: prof.id,
    label: prof.name,
    icon: <Award className="w-3 h-3" />,
    color: "text-black",
    bgColor: "bg-slate-100",
    description: prof.name,
    priority: 10,
    category: "guarantee",
  };
};

export const BadgeOverlay: React.FC<{ badges: Badge[]; className?: string }> = ({ badges, className }) => {
  if (!badges || badges.length === 0) return null;

  // Show the top priority badge as an overlay chip
  const topBadge = badges[0];

  return (
    <div className={cn("flex items-center gap-1 pointer-events-none", className)}>
      <div
        className={cn(
          "flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black shadow-sm border border-black whitespace-nowrap",
          topBadge.bgColor,
          topBadge.color
        )}
        title={topBadge.description}
      >
        {topBadge.icon}
        <span>{topBadge.label}</span>
      </div>
    </div>
  );
};
