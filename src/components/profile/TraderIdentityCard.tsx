import React from "react";
import { Camera, Zap, Star, Users, Briefcase, Clock, Shield, Award, Pencil, MapPin, Calendar, ShieldCheck } from "lucide-react";
import { getTraderBadges, BadgeOverlay } from "@/src/lib/badges";
import {
  getCanonicalCompletedJobsCount,
  getCanonicalRating,
  getCanonicalResponseRate,
  getCanonicalReviewCount,
  getCanonicalTrustScore,
  getMemberSinceYear,
  isCanonicalTraderVerified,
  resolveTraderCardBadges,
} from "@/src/lib/profileOfferingsAndBadges";
import { cn } from "@/src/lib/utils";
import { resolveRoleContextualMemberId } from "@/src/lib/unifiedProfileId";

interface TraderIdentityCardProps {
  profile: any;
  onEditClick: () => void;
  onPhotoUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  isUploading: boolean;
}

export const TraderIdentityCard: React.FC<TraderIdentityCardProps> = ({
  profile,
  onEditClick,
  onPhotoUpload,
  isUploading,
}) => {
  const traderBadges = getTraderBadges(profile);
  const { selectableGuarantees } = resolveTraderCardBadges(profile);
  const isVerified = isCanonicalTraderVerified(profile);
  const rating = getCanonicalRating(profile);
  const reviewCount = getCanonicalReviewCount(profile);
  const jobsDone = getCanonicalCompletedJobsCount(profile);
  const responseRate = getCanonicalResponseRate(profile);
  const trustScore = getCanonicalTrustScore(profile);
  const memberSinceYear = getMemberSinceYear(profile.createdAt);
  const traderMemberId = resolveRoleContextualMemberId(
    profile,
    profile?.role === "business" ? "business" : "tradesperson"
  );

  return (
    <div className="bg-white rounded-[2rem] border border-black shadow-md bg-gradient-to-b from-white to-slate-50/50 overflow-hidden p-5 sm:p-7 relative">
      {/* Edit button */}
      <button
        type="button"
        onClick={onEditClick}
        className="absolute top-5 right-5 p-2.5 rounded-full bg-slate-50 border border-black text-black hover:text-blue-600 hover:bg-blue-50 transition-all shadow-xs cursor-pointer"
        title="Edit Profile"
      >
        <Pencil className="w-4 h-4" />
      </button>

      {/* Identity Top Row */}
      <div className="flex flex-col items-center text-center">
        {/* Avatar (BadgeOverlay sits OUTSIDE overflow-hidden so it never clips) */}
        <div className="relative mb-5">
          <div className="w-20 h-20 md:w-24 md:h-24 rounded-full bg-slate-900 flex items-center justify-center text-white text-2xl md:text-3xl font-bold overflow-hidden border-4 border-white shadow-lg ring-1 ring-black/15">
            {profile.photoURL || profile.avatarUrl ? (
              <img
                src={profile.photoURL || profile.avatarUrl}
                alt={profile.name}
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              profile.name?.charAt(0).toUpperCase() || "T"
            )}
          </div>
          <BadgeOverlay
            badges={traderBadges}
            className="absolute -bottom-2.5 left-1/2 -translate-x-1/2 justify-center z-10"
          />
          <label className="absolute -bottom-1 -right-1 w-8 h-8 md:w-9 md:h-9 bg-white rounded-full shadow-md flex items-center justify-center cursor-pointer hover:bg-slate-50 transition-colors border border-black z-20">
            <Camera className="w-4 h-4 text-orange-500" />
            <input type="file" className="hidden" accept="image/*" onChange={onPhotoUpload} disabled={isUploading} />
          </label>
        </div>

        {/* Name & Boost */}
        <h2 className="text-2xl font-black text-black mb-1 flex items-center justify-center gap-2">
          {profile.name || "Trade Professional"}
          {isVerified && (
            <span title="Verified Trader" className="inline-flex shrink-0">
              <ShieldCheck className="w-5 h-5 text-blue-600" />
            </span>
          )}
          {profile.referralBoostUntil && new Date(profile.referralBoostUntil) > new Date() && (
            <div
              className="w-6 h-6 bg-yellow-400 rounded-lg flex items-center justify-center shadow-lg shadow-yellow-400/20 border border-black"
              title="Profile Boost Active"
            >
              <Zap className="w-4 h-4 text-black fill-black" />
            </div>
          )}
        </h2>

        {/* Location & Member Since */}
        <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-bold text-black mb-4">
          <span className="px-2.5 py-0.5 bg-slate-100 rounded-lg border border-black text-black text-[11px] font-black">
            {profile?.role === "business" ? "Business Provider" : "Professional Tradesperson"}
          </span>
          {traderMemberId && (
            <span className="px-2.5 py-0.5 bg-slate-50 rounded-lg border border-black text-black text-[11px] font-mono font-black">
              ID: {traderMemberId}
            </span>
          )}
          <span className="text-black">•</span>
          <span className="flex items-center gap-1 text-black font-bold">
            <MapPin className="w-3.5 h-3.5 text-black" />
            {profile.postcode || profile.location || "Location not set"}
          </span>
          {memberSinceYear && (
            <>
              <span className="text-black">•</span>
              <span className="flex items-center gap-1 text-black font-bold">
                <Calendar className="w-3.5 h-3.5 text-black" />
                Member since {memberSinceYear}
              </span>
            </>
          )}
        </div>

        {/* Rating & Recommendation Box */}
        <div className="flex items-stretch gap-3 bg-white p-2 rounded-[1.5rem] border border-black shadow-md w-full max-w-sm mb-6">
          <div className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 bg-slate-900 rounded-2xl shadow-sm border border-white/20">
            <Star className={cn("w-4 h-4", rating !== null ? "text-yellow-400 fill-yellow-400" : "text-slate-400")} />
            <div className="flex flex-col items-start">
              <span className="font-black text-white text-base leading-none">
                {rating !== null ? rating.toFixed(1) : "New"}
              </span>
              <span className="text-slate-300 text-[9px] font-black uppercase tracking-tighter mt-0.5">
                {reviewCount} {reviewCount === 1 ? "review" : "reviews"}
              </span>
            </div>
          </div>

          <div className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 bg-green-50 rounded-2xl border border-black">
            <div className="w-6 h-6 rounded-lg bg-green-600 flex items-center justify-center shadow-sm shrink-0 border border-black">
              <Users className="w-3 h-3 text-white" />
            </div>
            <div className="flex flex-col items-start">
              <span className="text-[8px] font-black text-green-900 uppercase tracking-widest leading-none mb-0.5">Recmd By</span>
              <span className="text-base font-black text-black leading-none">{profile.totalRecommendations || 0}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Performance Metrics Trio (Truthful — zero fabricated 100% / 95 defaults) */}
      <div className="grid grid-cols-3 gap-3 pt-5 border-t border-black">
        <div className="bg-slate-50 p-3.5 rounded-2xl border border-black text-center">
          <div className="w-9 h-9 mx-auto bg-white rounded-xl border border-black flex items-center justify-center mb-1.5 shadow-xs">
            <Briefcase className="w-4 h-4 text-blue-600" />
          </div>
          <p className="text-lg font-black text-black leading-tight">{jobsDone}</p>
          <p className="text-[10px] text-black font-bold uppercase tracking-wider">Jobs Done</p>
        </div>

        <div className="bg-slate-50 p-3.5 rounded-2xl border border-black text-center">
          <div className="w-9 h-9 mx-auto bg-white rounded-xl border border-black flex items-center justify-center mb-1.5 shadow-xs">
            <Clock className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-lg font-black text-black leading-tight">
            {responseRate !== null ? `${responseRate}%` : "—"}
          </p>
          <p className="text-[10px] text-black font-bold uppercase tracking-wider">Response</p>
        </div>

        <div className="bg-slate-50 p-3.5 rounded-2xl border border-black text-center">
          <div className="w-9 h-9 mx-auto bg-white rounded-xl border border-black flex items-center justify-center mb-1.5 shadow-xs">
            <Shield className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="text-lg font-black text-black leading-tight">
            {trustScore !== null ? trustScore : "—"}
          </p>
          <p className="text-[10px] text-black font-bold uppercase tracking-wider">Trust Score</p>
        </div>
      </div>

      {/* Earned Badges, Milestones & Active Guarantees (Zero Hardcoded Fake Badges) */}
      <div className="mt-6 pt-5 border-t border-black">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-black text-black uppercase tracking-widest flex items-center gap-1.5">
            <Award className="w-4 h-4 text-indigo-600" />
            Earned Badges & Milestones
          </h3>
          <span className="text-[10px] font-black text-black bg-slate-100 border border-black px-2 py-0.5 rounded-md">
            {traderBadges.length} Earned
          </span>
        </div>

        {traderBadges.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {traderBadges.map((badge) => (
              <div
                key={badge.id}
                className={cn(
                  "flex items-center gap-3 p-3 rounded-2xl border border-black transition-all hover:shadow-sm",
                  badge.bgColor,
                  badge.color
                )}
              >
                <div className="w-9 h-9 rounded-xl bg-white border border-black flex items-center justify-center shadow-xs shrink-0">
                  {badge.icon}
                </div>
                <div className="min-w-0">
                  <p className="font-black text-xs uppercase tracking-tight truncate text-black">{badge.label}</p>
                  <p className="text-[10px] text-black font-medium leading-tight line-clamp-2">{badge.description}</p>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="bg-slate-50 p-3.5 rounded-2xl border border-dashed border-black text-center">
            <p className="text-xs font-black text-black">No earned badges unlocked yet</p>
            <p className="text-[11px] text-black/80 font-medium mt-0.5">
              Complete Verification Center checks, upload a Video Credential, or complete jobs with 4.8★+ reviews to automatically unlock trusted badges.
            </p>
          </div>
        )}

        {selectableGuarantees.length > 0 && (
          <div className="mt-3 pt-3 border-t border-black/15">
            <p className="text-[10px] font-black text-black uppercase tracking-wider mb-2">
              Active Service Guarantees ({selectableGuarantees.length})
            </p>
            <div className="flex flex-wrap gap-1.5">
              {selectableGuarantees.map((g) => (
                <span
                  key={g.id}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-black text-[11px] font-bold text-black"
                >
                  <Award className="w-3 h-3 text-emerald-700 shrink-0" />
                  {g.name}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
