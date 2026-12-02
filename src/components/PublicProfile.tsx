import React, { useState, useEffect, useRef } from "react";
import { useParams, Link, useNavigate, useLocation } from "react-router-dom";
import { 
  db, doc, getDoc, collection, query, where, orderBy, onSnapshot, 
  handleFirestoreError, OperationType, addDoc, updateDoc, serverTimestamp, sendNotification, getDocs 
} from "@/src/firebase";
import { arrayUnion, limit } from "firebase/firestore";
import { useAuth } from "./AuthProvider";
import { 
  Star, MapPin, Calendar, Shield, Check, Briefcase, Clock, Zap, MessageSquare, ChevronLeft, Loader2, Image as ImageIcon, Users, ChevronDown,
  ShieldCheck, CheckCircle, Heart, FileText, AlertTriangle, X, Send, ChevronRight, Award, Share2, UserPlus, HelpCircle, Medal, CalendarClock, Pencil, PoundSterling
} from "lucide-react";
import { cn, getOutwardPostcode, getDealPricing } from "@/src/lib/utils";
import { getApiUrl } from "@/src/lib/apiUrl";
import { motion, AnimatePresence } from "motion/react";
import { toast } from "sonner";
import { PROFESSIONAL_BADGES } from "@/src/constants";
import { getTraderBadges } from "@/src/lib/badges";
import { getTraderUnifiedTrustBadges } from "@/src/lib/trustBadges";
import { TraderDocumentViewerModal } from "./TraderDocumentViewerModal";
import { SlowTrustBadgesCarousel } from "./SlowTrustBadgesCarousel";
import { format } from "date-fns";
import { SEO } from "./SEO";
import { Logo } from "./Logo";
import { TraderVideoVerificationCard } from "./TraderVideoVerificationCard";
import { DealCountdownBadge, shareDeal } from "@/src/lib/dealUtils";
import { isDealSoldOut, isDealPaused, isDealExpired, getRemainingSlots, getDealCapacityInfo, formatDealBadgeText, formatDealScheduleText } from "@/src/lib/flashDeals";
import { findCategoryForTrader, getCategoryHotSearches, isJobMatchingTrader, CategoryHotSearchPreset } from "@/src/utils/tradePresets";
import { isProfileAcceptingNewWork } from "@/src/lib/marketplaceContracts";
import { isPublicVideoShowcaseVisible } from "@/src/lib/videoVerificationHelpers";
import {
  getCanonicalCompletedJobsCount,
  getCanonicalRating,
  getCanonicalResponseRate,
  getCanonicalReviewCount,
  getCanonicalTrustScore,
  getMemberSinceYear,
  resolveTraderCardBadges,
} from "@/src/lib/profileOfferingsAndBadges";
import {
  formatCallOutFeeDisplay,
  formatDayRateDisplay,
  formatHourlyRateDisplay,
  hasConfiguredStandardRates,
  resolveStandardRates,
  sanitizeFaqsList,
} from "@/src/lib/ratesAndFaqsHelpers";
import {
  buildPublicProfileSeoData,
  getSafePublicImageUrl,
  resolvePublicProfileDisplayHeader,
  shareProfileWithFallback,
} from "@/src/lib/publicProfileHelpers";

export default function PublicProfile() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { isB2B, linkedPropertyId, linkedPropertyName } = location.state || {};
  const { profile: currentUserProfile, user: currentUser } = useAuth();

  const initialProfileData = location.state?.initialProfile || null;

  const [profile, setProfile] = useState<any>(() => initialProfileData);
  const [platformConfig, setPlatformConfig] = useState<any>(null);
  const [reviews, setReviews] = useState<any[]>([]);
  const [visibleReviewsCount, setVisibleReviewsCount] = useState<number>(5);
  const [portfolioItems, setPortfolioItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(() => !initialProfileData);
  const [loadingReviews, setLoadingReviews] = useState(true);
  const [isAchievementsExpanded, setIsAchievementsExpanded] = useState(false);
  const [isServicesExpanded, setIsServicesExpanded] = useState(false);
  const [openFaqIds, setOpenFaqIds] = useState<string[]>([]);
  const [isDocViewerOpen, setIsDocViewerOpen] = useState(false);
  const [docViewerBadgeId, setDocViewerBadgeId] = useState<string>("liability_insurance");
  const [activeDeals, setActiveDeals] = useState<any[]>([]);
  const [selectedPortfolioPhoto, setSelectedPortfolioPhoto] = useState<{
    url: string;
    title?: string;
    description?: string;
  } | null>(null);

  // Instant scroll to top on mount
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [id]);

  useEffect(() => {
    if (!id) return;
    const q = query(
      collection(db, "flash_deals"),
      where("traderId", "==", id),
      where("status", "in", ["active", "sold_out"])
    );
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const dbDeals = snapshot.docs
        .map(doc => ({ id: doc.id, ...doc.data() }))
        .filter((d: any) => !isDealPaused(d) && !isDealExpired(d));
      setActiveDeals(dbDeals);
    }, (error) => {
      console.error("Error fetching trader flash deals:", error);
      setActiveDeals([]);
    });
    return () => unsubscribe();
  }, [id]);

  const faqSeededForIdRef = useRef<string | null>(null);
  useEffect(() => {
    const profileKey = String(profile?.uid || profile?.id || id || "");
    const cleanFaqs = sanitizeFaqsList(profile?.faqs);
    if (!profileKey || cleanFaqs.length === 0) return;
    if (faqSeededForIdRef.current !== profileKey) {
      faqSeededForIdRef.current = profileKey;
      setOpenFaqIds(cleanFaqs.slice(0, 3).map((faq, idx) => faq.id || `faq_${idx}`));
    }
  }, [profile?.uid, profile?.id, profile?.faqs, id]);

  const toggleFaq = (faqId: string) => {
    setOpenFaqIds(prev => 
      prev.includes(faqId) ? prev.filter(itemId => itemId !== faqId) : [...prev, faqId]
    );
  };

  const handleCloseProfile = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate("/find-trades");
    }
  };

  const isOwnProfile = Boolean(
    currentUser &&
      (currentUser.uid === id ||
        (profile && (currentUser.uid === profile.uid || currentUser.uid === profile.id)))
  );

  // Quote Request State
  const [isQuoteModalOpen, setIsQuoteModalOpen] = useState(false);
  const [selectedDealForQuote, setSelectedDealForQuote] = useState<any>(location.state?.activeDeal || null);
  const [userJobs, setUserJobs] = useState<any[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const autoOpenedQuoteRef = useRef(false);

  useEffect(() => {
    if (location.state?.activeDeal) {
      const isSoldOut = isDealSoldOut(location.state.activeDeal);
      if (!isSoldOut) {
        setSelectedDealForQuote(location.state.activeDeal);
      } else {
        setSelectedDealForQuote(null);
      }
    }
    if (location.state?.autoOpenQuoteModal && profile && !isOwnProfile && !autoOpenedQuoteRef.current) {
      autoOpenedQuoteRef.current = true;
      if (location.state?.activeDeal && !isDealSoldOut(location.state.activeDeal)) {
        openQuoteModal(location.state.activeDeal);
      } else {
        openQuoteModal(null);
      }
    }
  }, [location.state, profile, isOwnProfile]);

  // Smooth scroll to Active Deals when navigated from search deal pill
  useEffect(() => {
    if (location.hash === "#active-deals" || location.state?.scrollToDeals) {
      const timer = setTimeout(() => {
        const dealsElement = document.getElementById("active-deals");
        if (dealsElement) {
          dealsElement.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [location.hash, location.state, activeDeals]);

  // Booking Appointments
  const [isBookingModalOpen, setIsBookingModalOpen] = useState(false);
  const [selectedService, setSelectedService] = useState<any>(null);
  const [bookingDate, setBookingDate] = useState("");
  const [bookingTime, setBookingTime] = useState("");
  const [bookingNotes, setBookingNotes] = useState("");

  const isBusyToday = () => {
    if (!profile?.dateOverrides) return false;
    const todayStr = format(new Date(), "yyyy-MM-dd");
    const status = profile.dateOverrides[todayStr];
    return status === "busy" || status === "booked";
  };

  const handleSubmitBooking = async () => {
    if (!currentUser) {
      navigate('/login');
      return;
    }
    if (!id || id === currentUser.uid) {
      toast.error("You cannot book an appointment with yourself.");
      return;
    }
    setIsProcessing(true);
    try {
      const token = await currentUser.getIdToken();
      const res = await fetch(getApiUrl("/api/appointments"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          traderId: id,
          serviceId: selectedService?.id || "general",
          date: bookingDate,
          startTime: bookingTime,
          notes: bookingNotes,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to send appointment request.");
      }

      setIsBookingModalOpen(false);
      setBookingDate("");
      setBookingTime("");
      setBookingNotes("");
      setSelectedService(null);
      toast.success("Appointment request sent! You will be notified when it is confirmed.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to send appointment request.");
    } finally {
      setIsProcessing(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const unsubConfig = onSnapshot(doc(db, "platform_config", "global"), (configDoc) => {
      if (!cancelled && configDoc.exists()) {
        setPlatformConfig(configDoc.data());
      }
    });

    const fetchProfile = async () => {
      if (!id) {
        if (!cancelled) {
          setProfile(null);
          setLoading(false);
        }
        return;
      }

      const seededProfile =
        location.state?.initialProfile &&
        (location.state.initialProfile.uid === id || location.state.initialProfile.id === id)
          ? location.state.initialProfile
          : null;

      if (seededProfile) {
        setProfile(seededProfile);
        setLoading(false);
      } else {
        setProfile(null);
        setLoading(true);
      }

      try {
        const docRef = doc(db, "public_profiles", id);
        const docSnap = await getDoc(docRef);
        if (cancelled) return;
        if (docSnap.exists()) {
          const profileData = { uid: docSnap.id, ...docSnap.data() };
          setProfile(profileData);

          // Update Recently Viewed
          try {
            const stored = localStorage.getItem("recentlyViewedTraders");
            let ids: string[] = [];
            try {
              ids = stored && stored !== "undefined" ? JSON.parse(stored) : [];
            } catch (e) {
              console.warn("Invalid JSON in localStorage for recentlyViewedTraders");
            }
            // Remove if already exists to move to front
            ids = ids.filter(item => item !== id);
            // Add to front
            ids.unshift(id);
            // Keep only last 10
            ids = ids.slice(0, 10);
            localStorage.setItem("recentlyViewedTraders", JSON.stringify(ids));
          } catch (e) {
            console.error("Error updating recently viewed:", e);
          }
        } else {
          setProfile(null);
          console.error("No such profile!");
        }
      } catch (error) {
        if (cancelled) return;
        console.error("Error fetching profile:", error);
        handleFirestoreError(error, OperationType.GET, `public_profiles/${id}`);
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    fetchProfile();
    return () => {
      cancelled = true;
      unsubConfig();
    };
  }, [id]);

  useEffect(() => {
    if (!loading && profile) {
      if (location.state?.openQuote) {
        openQuoteModal();
        // Clear state to prevent re-opening on refresh
        navigate(location.pathname, { replace: true, state: {} });
      } else if (location.state?.openChat) {
        handleMessage();
        // Clear state to prevent re-opening on refresh
        navigate(location.pathname, { replace: true, state: {} });
      }
    }
  }, [loading, profile, location.state]);

  useEffect(() => {
    if (!id) return;
    setLoadingReviews(true);
    const q = query(
      collection(db, "reviews"),
      where("revieweeId", "==", id),
      orderBy("createdAt", "desc"),
      limit(50)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const fetchedReviews = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      const activeReviews = fetchedReviews.filter(
        (r: any) =>
          r.isHidden !== true &&
          !["cooling_off", "hidden", "rejected"].includes(String(r.status || "published").toLowerCase())
      );
      setReviews(activeReviews);
      setLoadingReviews(false);
    }, (error) => {
      console.error("Error fetching reviews:", error);
      handleFirestoreError(error, OperationType.LIST, "reviews");
      setLoadingReviews(false);
    });

    const portfolioQ = query(
      collection(db, "portfolioItems"),
      where("consultantId", "==", id),
      orderBy("createdAt", "desc"),
      limit(30)
    );
    const unsubPortfolio = onSnapshot(portfolioQ, (snapshot) => {
      setPortfolioItems(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => {
      console.error("Error fetching portfolio items:", error);
    });

    return () => {
      unsubscribe();
      unsubPortfolio();
    };
  }, [id]);

  const checkBidirectionalChatBlock = async (targetUid: string): Promise<boolean> => {
    if (!currentUser || !targetUid || targetUid === currentUser.uid) return false;
    try {
      const token = await currentUser.getIdToken();
      const res = await fetch(getApiUrl("/api/chat/blocks"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return false;
      const data = await res.json().catch(() => ({}));
      const blocked = Array.isArray(data.blockedUserIds) ? data.blockedUserIds : [];
      const blockedBy = Array.isArray(data.blockedByUserIds) ? data.blockedByUserIds : [];
      return blocked.includes(targetUid) || blockedBy.includes(targetUid);
    } catch {
      return false;
    }
  };

  const handleMessage = async () => {
    if (!currentUser) {
      navigate("/login");
      return;
    }
    if (!id || !profile) return;
    if (currentUser.uid === id || currentUser.uid === profile.uid || currentUser.uid === profile.id) {
      toast.error("You cannot message your own profile.");
      return;
    }

    setIsProcessing(true);
    try {
      if (await checkBidirectionalChatBlock(id)) {
        toast.error("Messaging is unavailable because one of the accounts has blocked the other.");
        return;
      }

      // Check if conversation already exists
      const q = query(
        collection(db, "conversations"),
        where("participants", "array-contains", currentUser.uid)
      );
      const snapshot = await getDocs(q);
      const existingConv = snapshot.docs.find(doc => 
        doc.data().participants.includes(id) && doc.data().jobId === "general"
      );

      if (existingConv) {
        navigate(`/chat/${existingConv.id}`, { 
          state: { recipientName: profile.name, jobTitle: "General Discussion" } 
        });
      } else {
        // Create new conversation
        const convRef = await addDoc(collection(db, "conversations"), {
          participants: [currentUser.uid, id],
          participantNames: {
            [currentUser.uid]: currentUserProfile?.name || currentUser.displayName || "Member",
            [id]: profile.name || "Tradesperson",
          },
          unreadCounts: {
            [currentUser.uid]: 0,
            [id]: 0,
          },
          jobId: "general",
          jobTitle: "General Discussion",
          lastMessage: "Conversation started",
          lastMessageAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          createdAt: serverTimestamp()
        });
        navigate(`/chat/${convRef.id}`, { 
          state: { recipientName: profile.name, jobTitle: "General Discussion" } 
        });
      }
    } catch (error) {
      console.error("Error starting chat:", error);
    } finally {
      setIsProcessing(false);
    }
  };

  const openQuoteModal = async (dealToClaim?: any) => {
    if (dealToClaim && isDealSoldOut(dealToClaim)) {
      dealToClaim = null;
    }
    if (!currentUser) {
      navigate("/login", { state: { redirectTo: `/profile/${id}`, activeDeal: dealToClaim || (selectedDealForQuote && !isDealSoldOut(selectedDealForQuote) ? selectedDealForQuote : null), autoOpenQuoteModal: true } });
      return;
    }
    if (currentUser.uid === id || (profile && (currentUser.uid === profile.uid || currentUser.uid === profile.id))) {
      toast.error("You cannot request a quote from your own profile.");
      return;
    }
    if (dealToClaim !== undefined) {
      setSelectedDealForQuote(dealToClaim);
    } else if (selectedDealForQuote && isDealSoldOut(selectedDealForQuote)) {
      setSelectedDealForQuote(null);
    }
    setIsQuoteModalOpen(true);
    setLoadingJobs(true);
    try {
      const q = query(
        collection(db, "jobs"),
        where("homeownerId", "==", currentUser.uid),
        where("status", "in", ["posted", "quoting"])
      );
      const snapshot = await getDocs(q);
      const jobs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() as any }));
      // Filter out emergency jobs as they cannot be directly requested
      setUserJobs(jobs.filter(job => job.urgency !== "emergency"));
    } catch (error) {
      console.error("Error fetching jobs:", error);
    } finally {
      setLoadingJobs(false);
    }
  };

  const handleInviteToJob = async (job: any) => {
    if (!currentUser || !id || !profile) return;

    // Check emergency availability (fallback, though emergency jobs are filtered out)
    if (job.urgency === "emergency") {
      setError("Emergency jobs cannot be directly requested. They must be broadcasted to all available tradespeople.");
      return;
    }

    setIsProcessing(true);
    setError(null);
    try {
      if (!currentUser || !id || !profile) return;
      if (currentUser.uid === id) {
        toast.error("You cannot invite yourself to quote on your own job.");
        return;
      }
      if (!isProfileAcceptingNewWork(profile)) {
        toast.error("This tradesperson is currently not accepting new work requests.");
        return;
      }

      if (await checkBidirectionalChatBlock(id)) {
        toast.error("Cannot invite or message this user because one of the accounts has blocked the other.");
        return;
      }

      const activeDeal =
        selectedDealForQuote?.id && !isDealSoldOut(selectedDealForQuote)
          ? selectedDealForQuote
          : null;

      // 1. Authoritative server-side invite & optional atomic Flash Deal claim FIRST
      // (prevents orphan chat messages if the job is closed, emergency, already declined, or deal is sold out)
      const idToken = await currentUser.getIdToken();
      const inviteRes = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(job.id)}/invite-trader`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          traderId: id,
          ...(activeDeal?.id ? { claimedDealId: activeDeal.id } : {}),
        }),
      });
      const inviteBody = await inviteRes.json().catch(() => ({}));
      if (!inviteRes.ok) {
        toast.error(inviteBody?.error || "Could not send quote invitation. Please try again.");
        return;
      }

      const verifiedDeal = inviteBody?.claimedDeal || activeDeal;
      const dealNote = verifiedDeal
        ? `\n\n⚡ CLAIMED FLASH DEAL (${verifiedDeal.discountPercentage}% OFF):\n• Service: ${verifiedDeal.service || verifiedDeal.dealTitle || "Off-Peak Deal"}\n• Off-Peak Rate: £${verifiedDeal.discountedPrice || verifiedDeal.targetRate || verifiedDeal.price}`
        : "";
      const inviteMessageText = verifiedDeal
        ? `Hi ${profile.name}, I'd like to invite you to quote for my job: "${job.title}".${dealNote}\n\nPlease review the job details and confirm the quote with the Flash Deal discount!`
        : `Hi ${profile.name}, I'd like to invite you to quote for my job: "${job.title}". Please review the job details and let me know your quote!`;
      const lastMessageSummary = verifiedDeal
        ? `⚡ Invitation with ${verifiedDeal.discountPercentage}% OFF Deal: ${job.title}`
        : `Invitation to quote for: ${job.title}`;

      // 2. Check for existing conversation for this job
      const q = query(
        collection(db, "conversations"),
        where("jobId", "==", job.id),
        where("participants", "array-contains", currentUser.uid)
      );
      const snapshot = await getDocs(q);
      const existingConv = snapshot.docs.find((d) => Array.isArray(d.data().participants) && d.data().participants.includes(id));

      let convId;
      if (existingConv) {
        convId = existingConv.id;
        const prevUnread = Number(existingConv.data()?.unreadCounts?.[id] || 0);
        await addDoc(collection(db, "conversations", convId, "messages"), {
          senderId: currentUser.uid,
          text: inviteMessageText,
          createdAt: serverTimestamp()
        });
        await updateDoc(doc(db, "conversations", convId), {
          lastMessage: lastMessageSummary,
          lastSenderId: currentUser.uid,
          [`unreadCounts.${id}`]: prevUnread + 1,
          lastMessageAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      } else {
        // Create new conversation
        const convRef = await addDoc(collection(db, "conversations"), {
          participants: [currentUser.uid, id],
          participantNames: {
            [currentUser.uid]: currentUserProfile?.name || currentUser.displayName || "Member",
            [id]: profile.name || "Tradesperson",
          },
          unreadCounts: {
            [currentUser.uid]: 0,
            [id]: 1,
          },
          jobId: job.id,
          jobTitle: job.title,
          lastMessage: lastMessageSummary,
          lastSenderId: currentUser.uid,
          lastMessageAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          createdAt: serverTimestamp()
        });
        convId = convRef.id;

        // Add initial invitation message
        await addDoc(collection(db, "conversations", convId, "messages"), {
          senderId: currentUser.uid,
          text: inviteMessageText,
          createdAt: serverTimestamp()
        });
      }

      // 3. Send notification with authoritative jobId context
      await sendNotification(
        id,
        verifiedDeal ? "⚡ Flash Deal Invite! 🎉" : "New Quote Request! 📝",
        `${currentUserProfile?.name || 'A homeowner'} invited you to quote for "${job.title}"${verifiedDeal ? ` (${verifiedDeal.discountPercentage}% OFF Flash Deal)` : ''}`,
        "quote",
        `/job/${job.id}`,
        { jobId: job.id }
      );

      setIsQuoteModalOpen(false);
      navigate(`/chat/${convId}`, { 
        state: { recipientName: profile.name, jobTitle: job.title } 
      });
    } catch (error) {
      console.error("Error inviting to job:", error);
      toast.error("Failed to send quote invitation.");
    } finally {
      setIsProcessing(false);
    }
  };

  // Filter existing jobs strictly to match target trader's category/trades (no unrelated jobs like Gas Safety or Taxi)
  const matchingUserJobs = userJobs.filter(job => isJobMatchingTrader(job, profile));
  // Strictly capped at 3 max hot searched terms in related category
  const categoryPresets = getCategoryHotSearches(profile, 3);
  const { categoryName } = findCategoryForTrader(profile);

  const handleSelectPreset = (preset: CategoryHotSearchPreset) => {
    const validDeal = selectedDealForQuote && !isDealSoldOut(selectedDealForQuote) ? selectedDealForQuote : null;
    setIsQuoteModalOpen(false);
    const targetTraderTrades = Array.from(new Set([
      profile?.primaryCategory,
      profile?.trade,
      ...(Array.isArray(profile?.trades) ? profile.trades : profile?.trades ? [profile.trades] : []),
      ...(Array.isArray(profile?.categories) ? profile.categories : profile?.categories ? [profile.categories] : []),
      categoryName
    ].filter(Boolean)));

    navigate("/post-job", {
      state: {
        targetTradespersonId: id,
        targetTradespersonName: profile?.name,
        targetTrades: targetTraderTrades,
        isB2B,
        linkedPropertyId,
        linkedPropertyName,
        claimedDeal: validDeal,
        title: preset.title,
        category: preset.category || categoryName,
        subcategory: preset.subcategory || preset.title,
        description: preset.description ? `${preset.description}. Targeted quote request for ${profile?.name}.` : `Looking for a quote for ${preset.title} from ${profile?.name}.`,
        budget: preset.typicalPriceRange ? preset.typicalPriceRange.replace(/[^0-9]/g, '').slice(0, 3) : undefined,
        prefilledByAI: true,
        prefillSource: "category_hot_search_preset"
      }
    });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="w-12 h-12 animate-spin text-blue-600" />
      </div>
    );
  }

  // Check if profile exists, and if disabled, only show if current user is admin
  if (!profile || (profile.isDisabled && currentUserProfile?.role !== "admin")) {
    return (
      <div className="max-w-md mx-auto text-center py-16 px-4">
        <SEO
          title="Profile Unavailable"
          description="The requested AnyTrader profile is unavailable or no longer active."
          noindex
        />
        <div className="bg-white rounded-3xl border border-black p-8 shadow-sm">
          <h2 className="text-2xl font-black text-black mb-2">Profile Unavailable</h2>
          <p className="text-sm text-black/80 mb-6">
            The tradesperson you are looking for does not exist or is currently unavailable.
          </p>
          <button
            type="button"
            onClick={handleCloseProfile}
            className="px-5 py-2.5 bg-blue-600 text-white rounded-xl font-bold text-sm border border-black hover:bg-blue-700 transition-colors"
          >
            Go Back
          </button>
        </div>
      </div>
    );
  }

  const profileUid = String(id || profile.uid || profile.id || "").trim();
  const displayHeader = resolvePublicProfileDisplayHeader(profile);
  const seoData = buildPublicProfileSeoData(profileUid, profile);
  const safeAvatarUrl = getSafePublicImageUrl(profile.photoURL || profile.avatarUrl || profile.profileImage);
  const headerRating = getCanonicalRating(profile);
  const headerReviewCount = getCanonicalReviewCount(profile);

  const handleShareProfile = async () => {
    if (!profileUid) return;
    const outcome = await shareProfileWithFallback({
      uid: profileUid,
      displayName: displayHeader.mainHeading,
    });
    if (outcome.status === "copied") {
      toast.success("Profile link copied to clipboard!");
    } else if (outcome.status === "failed") {
      toast.error("Unable to copy profile link automatically.");
    }
  };

  return (
    <div className={cn("max-w-2xl mx-auto pb-40 px-3 sm:px-4", !currentUser && "pt-16")}>
      <SEO
        title={seoData.title}
        description={seoData.description}
        canonical={seoData.canonical}
        ogImage={seoData.ogImage}
        ogType="profile"
        structuredData={seoData.structuredData}
      />
      {!currentUser && (
        <header className="fixed top-0 left-0 right-0 glass z-50 h-16 flex items-center px-4">
          <div className="max-w-4xl mx-auto w-full flex items-center justify-between">
            <Link to="/" className="flex items-center gap-3 group">
              <div className="w-10 h-10 bg-primary rounded-xl flex items-center justify-center shadow-lg shadow-primary/20 group-hover:scale-105 transition-transform duration-500">
                <Logo size={28} className="text-white" />
              </div>
              <div className="hidden sm:block">
                <span className="text-lg font-display font-black text-slate-900 tracking-tight">AnyTrader</span>
                <p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest -mt-1">Every Skill</p>
              </div>
            </Link>
            <Link 
              to="/login" 
              className="text-xs font-black uppercase tracking-widest text-white bg-primary px-6 py-2.5 rounded-xl hover:bg-primary-hover transition-all shadow-lg shadow-primary/20 active:scale-95"
            >
              Sign In
            </Link>
          </div>
        </header>
      )}
      {/* Header */}
      <div className="flex items-center justify-between mb-6 gap-2">
        <div className="flex items-center gap-2 sm:gap-4 relative min-w-0">
          <button 
            type="button"
            onClick={handleCloseProfile} 
            title="Go Back"
            aria-label="Go Back"
            className="p-2 sm:p-2.5 bg-white border border-black rounded-xl shadow-sm hover:bg-slate-50 hover:shadow-md transition-all group shrink-0 active:scale-95 cursor-pointer"
          >
            <ChevronLeft className="w-5 h-5 sm:w-6 sm:h-6 text-slate-800 group-hover:-translate-x-0.5 transition-transform" />
          </button>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 truncate">Tradesperson Profile</h1>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button 
            type="button"
            onClick={handleShareProfile}
            className="px-3 py-1.5 sm:px-4 sm:py-2 bg-white rounded-xl shadow-sm hover:bg-slate-50 transition-colors flex items-center gap-1.5 sm:gap-2 text-black border border-black shrink-0 text-xs sm:text-sm font-bold"
          >
            <Share2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-blue-600" />
            <span>Share Profile</span>
          </button>
          <button 
            type="button"
            onClick={handleCloseProfile}
            title="Close Profile"
            aria-label="Close Profile"
            className="p-2 sm:p-2.5 bg-white border border-black rounded-xl shadow-sm hover:bg-slate-50 hover:shadow-md transition-all text-slate-800 hover:text-black shrink-0 active:scale-95 cursor-pointer"
          >
            <X className="w-4 h-4 sm:w-5 sm:h-5 stroke-[2.5]" />
          </button>
        </div>
      </div>

      {/* Admin Suspension Banner */}
      {profile.isDisabled && currentUserProfile?.role === "admin" && (
        <div className="bg-red-50 border border-red-100 p-4 rounded-2xl mb-6 flex items-center gap-3 text-red-800">
          <AlertTriangle className="w-5 h-5 text-red-600" />
          <div className="flex-1">
            <p className="text-sm font-bold">This profile is currently suspended.</p>
            <p className="text-xs opacity-80">Only administrators can view this profile. Homeowners and other tradespeople cannot see this.</p>
          </div>
        </div>
      )}

      {/* Profile Card */}
      <div className="bg-white rounded-3xl border border-black shadow-sm p-4 sm:p-8 mb-8 relative w-full overflow-hidden">
        {/* Prominent Profile Close Button (Cross) */}
        <button 
          type="button"
          onClick={handleCloseProfile}
          title="Close Profile"
          aria-label="Close Profile"
          className="absolute top-3.5 sm:top-5 right-3.5 sm:right-5 z-30 p-2 sm:p-2.5 bg-slate-100/90 hover:bg-slate-200 text-slate-800 hover:text-black border border-black rounded-full shadow-xs transition-all active:scale-90 flex items-center justify-center cursor-pointer group"
        >
          <X className="w-5 h-5 sm:w-6 sm:h-6 text-slate-900 stroke-[2.5] transition-transform group-hover:scale-110" />
        </button>

        <div className="flex flex-col items-center w-full">
          <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-full bg-slate-900 flex items-center justify-center text-white text-3xl sm:text-4xl font-bold overflow-hidden border-4 border-white/20 shadow-lg mb-4 shrink-0">
            {safeAvatarUrl ? (
              <img src={safeAvatarUrl} alt={displayHeader.mainHeading} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
            ) : (
              displayHeader.mainHeading.charAt(0).toUpperCase() || "U"
            )}
          </div>
          
          <div className="text-center w-full">
            {profile.memberId && (
              <span className="text-[10px] font-black tracking-[0.2em] text-[#1e3a5f] bg-[#1e3a5f]/5 px-2 py-1 rounded-lg border border-[#1e3a5f]/10 mb-3 inline-block">
                {profile.memberId}
              </span>
            )}
            {/* Trader / Business Display Header */}
            <>
              <div className="flex flex-wrap items-center justify-center gap-1.5 mb-1 w-full">
                <h2 className="text-xl sm:text-2xl font-bold text-black">{displayHeader.mainHeading}</h2>
                {!isProfileAcceptingNewWork(profile) && (
                  <span className="bg-red-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border border-red-700 flex items-center gap-1 shadow-sm shrink-0">
                    <AlertTriangle className="w-3 h-3" />
                    Currently Unavailable
                  </span>
                )}
                {isBusyToday() && isProfileAcceptingNewWork(profile) && (
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    <span className="bg-orange-100 text-orange-600 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border border-orange-200 flex items-center gap-1 shrink-0">
                      <Clock className="w-3 h-3" />
                      Busy Today
                    </span>
                    <div className="flex items-center gap-1.5 px-2 py-1 bg-blue-50/50 rounded-lg border border-blue-100/50">
                      <HelpCircle className="w-3 h-3 text-blue-600 shrink-0" />
                      <p className="text-[9px] text-blue-700 font-bold leading-none uppercase tracking-tighter">
                        Available for Messages & Quotes
                      </p>
                    </div>
                  </div>
                )}
                {profile.isDisabled && (
                  <span className="bg-red-100 text-red-600 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border border-red-200 shrink-0">
                    Suspended
                  </span>
                )}
                {(profile.recommendedCategories?.length > 0 || platformConfig?.feeTiers?.find((t: any) => t.name === (profile.tierId || "Basic"))?.includesRecommendation) && (
                  <span className="bg-orange-100 text-orange-600 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border border-orange-200 flex items-center gap-1 shrink-0">
                    <Award className="w-3 h-3 fill-orange-500" />
                    Recommended
                  </span>
                )}
              </div>

              {displayHeader.businessSubtitle && (
                <div className="flex items-center justify-center gap-1.5 mb-2.5 flex-wrap px-2">
                  <span className="text-xs sm:text-sm font-extrabold text-blue-800 bg-blue-50/80 px-3 py-1 rounded-lg border border-blue-200 shadow-2xs flex items-center gap-1.5">
                    <Briefcase className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span>{displayHeader.businessSubtitle}</span>
                    {profile.trades?.[0] && (
                      <span className="text-blue-600/80 font-semibold">· {profile.trades[0]}</span>
                    )}
                  </span>
                </div>
              )}
              {displayHeader.isBusinessOnly && (
                <div className="flex items-center justify-center gap-1.5 mb-2.5 flex-wrap px-2">
                  <span className="text-[10px] sm:text-xs font-bold text-black bg-slate-100 px-3 py-1 rounded-full border border-black/20 flex items-center gap-1.5">
                    <span>🏢 {displayHeader.verifiedBusinessLabel}</span>
                    {profile.trades?.[0] && (
                      <span className="text-black/70 font-semibold">· {profile.trades[0]}</span>
                    )}
                  </span>
                </div>
              )}
            </>

            <div className="flex flex-col items-center gap-3 mb-6 w-full">
              <div className="flex items-stretch gap-2 sm:gap-3 bg-white p-1.5 sm:p-2 rounded-[1.25rem] sm:rounded-[1.5rem] border border-black shadow-lg shadow-slate-200/50 w-full max-w-sm mx-auto">
                <div className="flex-1 flex items-center justify-center gap-2 px-2.5 sm:px-3 py-2.5 sm:py-3 bg-slate-900 rounded-xl sm:rounded-2xl shadow-md">
                  <Star className="w-4 h-4 sm:w-5 sm:h-5 text-yellow-400 fill-yellow-400 shrink-0" />
                  <div className="flex flex-col items-start min-w-0">
                    <span className="font-black text-white text-base sm:text-lg leading-none">
                      {headerRating !== null ? headerRating.toFixed(1) : "New"}
                    </span>
                    <span className="text-slate-400 text-[8px] sm:text-[9px] font-black uppercase tracking-tighter mt-0.5 truncate">{headerReviewCount} reviews</span>
                  </div>
                </div>
                
                <div className="flex-1 flex items-center justify-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-2.5 sm:py-3 bg-green-100/50 rounded-xl sm:rounded-2xl border border-green-200/50">
                  <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-lg bg-green-500 flex items-center justify-center shadow-md shadow-green-500/20 shrink-0">
                    <Users className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-white" />
                  </div>
                  <div className="flex flex-col items-start min-w-0">
                    <span className="text-[7.5px] sm:text-[8px] font-black text-green-900 uppercase tracking-widest leading-none mb-0.5 truncate">Recmd By</span>
                    <span className="text-base sm:text-lg font-black text-green-900 leading-none">{profile.totalRecommendations || 0}</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 my-4 max-w-full">
              <span className="inline-flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-full border border-black/10 text-xs font-semibold text-black shadow-2xs">
                <Briefcase className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="truncate max-w-[180px] sm:max-w-none">{profile.trades?.[0] || "Professional Tradesperson"}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-full border border-black/10 text-xs font-semibold text-black shadow-2xs">
                <MapPin className="w-3.5 h-3.5 text-red-500 shrink-0" />
                <span>{profile.postcode ? getOutwardPostcode(profile.postcode) : (profile.location || "Location not set")}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-full border border-black/10 text-xs font-semibold text-black shadow-2xs">
                <Calendar className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Member since {getMemberSinceYear(profile.createdAt)}</span>
              </span>
            </div>

            <div className="flex flex-wrap justify-center gap-2 mb-5 max-w-2xl mx-auto">
              {profile.isAvailableForEmergency && (
                <div className="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 rounded-lg border border-red-100 text-xs font-bold text-red-700 shadow-sm transition-all hover:shadow-md">
                  <Zap className="w-4 h-4 text-red-500" />
                  Accepting Emergency Jobs
                </div>
              )}
            </div>

            {/* 5-Point Verified Compliance Slow Carousel */}
            <div className="w-full max-w-2xl mx-auto mb-6 p-2.5 sm:p-3 bg-slate-50 rounded-2xl border-2 border-black overflow-hidden">
              <SlowTrustBadgesCarousel
                trader={profile}
                bgClass="bg-slate-50"
                onSelectBadge={(badgeId) => {
                  setDocViewerBadgeId(badgeId);
                  setIsDocViewerOpen(true);
                }}
                onOpenAllDocs={() => {
                  setDocViewerBadgeId("liability_insurance");
                  setIsDocViewerOpen(true);
                }}
              />
            </div>

            <div className="flex flex-wrap justify-center gap-1.5 sm:gap-2 mb-6 max-w-2xl mx-auto w-full">
              {(() => {
                const earnedBadges = getTraderBadges(profile);
                const earnedIdSet = new Set(earnedBadges.map((b) => b.id));
                const { selectableGuarantees } = resolveTraderCardBadges(profile);
                const iconMap: Record<string, any> = {
                  ShieldCheck,
                  Clock,
                  FileText,
                  Shield,
                  CheckCircle,
                  MapPin,
                  Heart,
                  Star,
                };
                const iconColorClasses: Record<string, string> = {
                  blue: "text-blue-600",
                  red: "text-red-600",
                  green: "text-green-600",
                  indigo: "text-indigo-600",
                  amber: "text-amber-600",
                  yellow: "text-amber-600",
                  slate: "text-slate-600",
                  rose: "text-rose-600",
                };

                return (
                  <>
                    {earnedBadges.map((badge) => (
                      <div
                        key={`earned-${badge.id}`}
                        className={cn(
                          "flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-black text-xs font-bold shadow-sm transition-all hover:shadow-md text-black",
                          badge.bgColor
                        )}
                        title={badge.description}
                      >
                        {badge.icon}
                        <span>{badge.label}</span>
                      </div>
                    ))}
                    {selectableGuarantees
                      .filter((badge) => !earnedIdSet.has(badge.id))
                      .map((badge) => {
                        const Icon = iconMap[badge.icon] || Award;
                        return (
                          <div
                            key={`guarantee-${badge.id}`}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-white rounded-lg border border-black text-xs font-bold text-black shadow-sm transition-all hover:shadow-md"
                          >
                            <Icon className={cn("w-4 h-4", iconColorClasses[badge.color] || "text-slate-600")} />
                            <span>{badge.name}</span>
                          </div>
                        );
                      })}
                  </>
                );
              })()}
            </div>
          </div>
        </div>

        {/* Performance Stats (Truthful — zero fabricated 100% / 95 defaults) */}
        {(() => {
          const jobsDone = getCanonicalCompletedJobsCount(profile);
          const responseRate = getCanonicalResponseRate(profile);
          const trustScore = getCanonicalTrustScore(profile);
          return (
            <div className="grid grid-cols-3 gap-2 sm:gap-4 mt-4 border-t border-black pt-6 sm:pt-8 w-full">
              <div className="text-center min-w-0">
                <div className="w-10 h-10 sm:w-12 sm:h-12 mx-auto bg-slate-50 rounded-full border border-black flex items-center justify-center mb-1.5">
                  <Briefcase className="w-4 h-4 sm:w-5 sm:h-5 text-black" />
                </div>
                <p className="text-base sm:text-xl font-bold text-black leading-tight">{jobsDone}</p>
                <p className="text-[10px] sm:text-xs text-slate-600 font-medium truncate">Jobs</p>
              </div>
              <div className="text-center min-w-0">
                <div className="w-10 h-10 sm:w-12 sm:h-12 mx-auto bg-slate-50 rounded-full border border-black flex items-center justify-center mb-1.5">
                  <Clock className="w-4 h-4 sm:w-5 sm:h-5 text-black" />
                </div>
                <p className="text-base sm:text-xl font-bold text-black leading-tight">
                  {responseRate !== null ? `${responseRate}%` : "—"}
                </p>
                <p className="text-[10px] sm:text-xs text-slate-600 font-medium truncate">Response</p>
              </div>
              <div className="text-center min-w-0">
                <div className="w-10 h-10 sm:w-12 sm:h-12 mx-auto bg-slate-50 rounded-full border border-black flex items-center justify-center mb-1.5">
                  <Shield className="w-4 h-4 sm:w-5 sm:h-5 text-black" />
                </div>
                <p className="text-base sm:text-xl font-bold text-black leading-tight">
                  {trustScore !== null ? trustScore : "—"}
                </p>
                <p className="text-[10px] sm:text-xs text-slate-600 font-medium truncate">Trust</p>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Active Off-Peak Weekdays Flash Deals */}
      {activeDeals.length > 0 && (
        <div id="active-deals" className="bg-gradient-to-br from-emerald-50 to-teal-50 p-6 rounded-3xl border border-black shadow-sm space-y-4 mb-8 scroll-mt-24">
          <div className="flex items-center gap-2">
            <span className="text-2xl">🍂</span>
            <div>
              <h3 className="text-lg font-black text-slate-900 leading-tight">Active Quiet Period Off-Peak Deals</h3>
              <p className="text-xs text-slate-500 font-medium">Book one of these services for the off-peak weekday to claim the discount on your quote!</p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {activeDeals.map(deal => {
              const { origPrice, discPrice, discountPct, savings } = getDealPricing(deal);
              const cap = getDealCapacityInfo(deal);
              const soldOut = cap.isSoldOut;
              const isHighlighted = location.state?.highlightDealId === deal.id || location.state?.activeDeal?.id === deal.id;

              return (
                <div
                  key={deal.id}
                  id={`deal-${deal.id}`}
                  className={cn(
                    "border rounded-2xl p-4 flex flex-col justify-between relative overflow-hidden shadow-xs transition-all",
                    soldOut ? "bg-slate-100/90 border-slate-300 opacity-80" : "bg-white border-black",
                    isHighlighted && "ring-3 ring-emerald-500 shadow-md animate-[pulse_2s_ease-in-out_3]"
                  )}
                >
                  {/* Compact Share Button in Top Right Corner */}
                  <button
                    type="button"
                    onClick={(e) => shareDeal(e, { ...deal, traderName: profile?.name || deal.traderName })}
                    title="Share offer via WhatsApp or Social Apps"
                    className="absolute top-2 right-2 z-20 w-4 h-4 rounded-full bg-blue-600 hover:bg-blue-700 text-white flex items-center justify-center transition-all cursor-pointer shadow-2xs active:scale-90 shrink-0"
                  >
                    <Share2 className="w-2.5 h-2.5 text-white stroke-[2.5]" />
                  </button>

                  <div className="space-y-2 pr-6">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {soldOut ? (
                        <span className="bg-slate-700 text-white font-black text-[10px] px-2.5 py-0.5 uppercase rounded-full shadow-2xs">
                          🔴 Sold Out
                        </span>
                      ) : (
                        <span className="bg-emerald-600 text-white font-black text-xs px-2.5 py-0.5 uppercase rounded-full shadow-2xs">
                          {discountPct || deal.discountPercentage}% OFF
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 text-[9.5px] bg-emerald-50 text-emerald-800 border border-emerald-200 px-2.5 py-0.5 rounded-full font-black uppercase">
                        {formatDealBadgeText(deal.dayOfWeek)}
                      </span>
                      {/* Prominent Booking Limit Pill in Header */}
                      {cap.isSoldOut ? (
                        <span className="text-[9.5px] font-black text-amber-900 bg-amber-100 border border-amber-300 px-2.5 py-0.5 rounded-full">
                          🔴 0 of {cap.max} Left
                        </span>
                      ) : cap.isUnlimited ? (
                        <span className="text-[9.5px] font-black text-blue-800 bg-blue-50 border border-blue-200 px-2.5 py-0.5 rounded-full">
                          ⚡ Unlimited Slots
                        </span>
                      ) : (
                        <span className="text-[9.5px] font-black text-amber-900 bg-amber-100 border border-amber-300 px-2.5 py-0.5 rounded-full shadow-2xs flex items-center gap-1">
                          🔥 {cap.remaining} of {cap.max} Left
                        </span>
                      )}
                      <DealCountdownBadge deal={deal} className="text-[9.5px] px-2.5 py-0.5 rounded-full" />
                    </div>
                    <h4 className={cn("font-extrabold text-sm sm:text-base", soldOut ? "text-slate-700" : "text-slate-900")}>
                      {deal.service}
                    </h4>
                    <p className="text-xs text-slate-500 line-clamp-3 leading-snug">{deal.description}</p>

                    {/* Prominent Daily Booking Limit & Capacity Bar */}
                    <div className="bg-slate-50 border border-black/20 rounded-xl p-2 mt-2 space-y-1">
                      <div className="flex items-center justify-between text-xs font-black">
                        <span className="text-slate-800 flex items-center gap-1">
                          <Shield className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>Daily Booking Limit:</span>
                        </span>
                        {cap.isUnlimited ? (
                          <span className="text-emerald-700 font-black">Unlimited Deals</span>
                        ) : cap.isSoldOut ? (
                          <span className="text-amber-800 font-black bg-amber-100 px-2 py-0.5 rounded border border-amber-300">
                            🔴 Sold Out ({cap.max}/{cap.max} Booked)
                          </span>
                        ) : (
                          <span className="text-emerald-800 font-black bg-emerald-100 px-2 py-0.5 rounded border border-emerald-300">
                            🔥 {cap.remaining} of {cap.max} Left Today
                          </span>
                        )}
                      </div>
                      {!cap.isUnlimited && (
                        <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all duration-300",
                              cap.isSoldOut ? "bg-amber-500" : "bg-emerald-500"
                            )}
                            style={{ width: `${cap.progressPct}%` }}
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Clear Unambiguous Price Breakdown Box */}
                  <div className={cn(
                    "border rounded-xl p-2.5 mt-3 flex items-center justify-between gap-2",
                    soldOut ? "bg-slate-200/70 border-slate-300" : "bg-emerald-50/80 border-emerald-200/90"
                  )}>
                    <div className="flex items-baseline gap-2 flex-wrap">
                      {origPrice && origPrice > discPrice && (
                        <span className="text-xs font-extrabold text-slate-400 line-through">
                          Was £{origPrice}
                        </span>
                      )}
                      <div className="flex items-baseline gap-1">
                        <span className={cn("text-base font-black", soldOut ? "text-slate-700" : "text-emerald-700")}>
                          £{discPrice}
                        </span>
                        <span className={cn(
                          "text-[10px] font-black uppercase tracking-tight px-1.5 py-0.5 rounded",
                          soldOut ? "bg-slate-300 text-slate-700" : "bg-emerald-200/60 text-emerald-800"
                        )}>
                          Deal Rate
                        </span>
                      </div>
                    </div>
                    {savings > 0 && !soldOut && (
                      <span className="text-xs font-black text-emerald-700 bg-white border border-emerald-300 px-2 py-0.5 rounded-md shadow-2xs shrink-0">
                        Save £{savings}
                      </span>
                    )}
                    {soldOut && (
                      <span className="text-xs font-black text-slate-600 bg-white border border-slate-300 px-2 py-0.5 rounded-md shadow-2xs shrink-0">
                        Capacity Filled
                      </span>
                    )}
                  </div>

                  {soldOut ? (
                    <button
                      type="button"
                      onClick={() => openQuoteModal(null)}
                      className="w-full mt-3 bg-slate-200 hover:bg-slate-300 text-slate-700 font-extrabold text-xs sm:text-sm py-2.5 px-3 rounded-xl border border-slate-300 transition-all flex items-center justify-center gap-1.5 active:scale-98 cursor-pointer"
                    >
                      <span>Deal Sold Out • Request Standard Quote</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openQuoteModal(deal)}
                      className="w-full mt-3 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs sm:text-sm py-2.5 px-3 rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5 active:scale-98 cursor-pointer"
                    >
                      <Zap className="w-4 h-4 fill-white shrink-0" />
                      <span>Claim Deal & Request Quote ({discountPct || deal.discountPercentage}% OFF)</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Video Credential Verification Showcase (Verified videos only) */}
      {isPublicVideoShowcaseVisible(profile) && (
        <TraderVideoVerificationCard profile={profile} isReadOnly={true} />
      )}

      {/* Achievements */}
      <div className="bg-white rounded-3xl border border-black shadow-sm p-4 sm:p-6 mb-8 overflow-hidden">
        <div 
          className="flex items-center justify-between cursor-pointer"
          onClick={() => setIsAchievementsExpanded(!isAchievementsExpanded)}
        >
          <h3 className="text-lg sm:text-xl font-bold text-slate-900">Achievements</h3>
          <div className={cn(
            "w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-slate-50 flex items-center justify-center transition-transform shrink-0",
            isAchievementsExpanded && "rotate-180"
          )}>
            <ChevronDown className="w-5 h-5 sm:w-6 sm:h-6 text-slate-500" />
          </div>
        </div>
        
        {isAchievementsExpanded && (() => {
          const achTrustScore = getCanonicalTrustScore(profile);
          const achRating = getCanonicalRating(profile);
          const achReviews = getCanonicalReviewCount(profile);
          const isTopRated = achRating !== null && achRating >= 4.8 && achReviews >= 3;
          return (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 pt-6">
            <div className="bg-blue-50 p-3.5 sm:p-4 rounded-2xl flex items-center gap-3 border border-black">
              <Shield className="w-7 h-7 sm:w-8 sm:h-8 text-blue-600 shrink-0" />
              <div className="min-w-0">
                <p className="font-bold text-black text-base sm:text-lg leading-tight">
                  {achTrustScore !== null ? `${achTrustScore} Trust Score` : "Building Trust Score"}
                </p>
                <p className="text-xs text-black/80 truncate">
                  {achTrustScore !== null ? "Verified platform reliability" : "Score updates as jobs complete"}
                </p>
              </div>
            </div>
            <div className="bg-orange-50 p-3.5 sm:p-4 rounded-2xl flex items-center gap-3 border border-black">
              <Star className={cn("w-7 h-7 sm:w-8 sm:h-8 shrink-0", achRating !== null ? "text-orange-500 fill-orange-500" : "text-slate-400")} />
              <div className="min-w-0">
                <p className="font-bold text-black text-base sm:text-lg leading-tight">
                  {isTopRated ? "Top Rated" : achRating !== null ? "Client Rating" : "New on AnyTrader"}
                </p>
                <p className="text-xs text-black/80 truncate">
                  {achRating !== null ? `${achRating.toFixed(1)} average (${achReviews} review${achReviews === 1 ? "" : "s"})` : "No verified reviews yet"}
                </p>
              </div>
            </div>
            <div className="bg-green-50 p-3.5 sm:p-4 rounded-2xl flex items-center gap-3 border border-green-100">
              {profile.verificationStatus === "auditioned" ? <Medal className="w-7 h-7 sm:w-8 sm:h-8 text-amber-600 fill-amber-500/20 shrink-0" /> :
               profile.verificationStatus === "vetted" ? <ShieldCheck className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-600 fill-emerald-500/20 shrink-0" /> :
               <Shield className="w-7 h-7 sm:w-8 sm:h-8 text-blue-600 shrink-0" />}
              <div className="min-w-0">
                <p className="font-bold text-slate-900 text-base sm:text-lg leading-tight">
                  {profile.verificationStatus === "auditioned" ? "Auditioned Pro" :
                   profile.verificationStatus === "vetted" ? "Vetted Pro" : 
                   profile.verificationStatus === "verified" ? "Verified Pro" : "Unverified"}
                </p>
                <p className="text-xs text-slate-600 truncate">
                  {profile.verificationStatus === "auditioned" ? "Physical work inspection passed" :
                   profile.verificationStatus === "vetted" ? "References & work reviewed" :
                   profile.verificationStatus === "verified" ? "Identity & Insurance checked" : "Onboarding in progress"}
                </p>
              </div>
            </div>
            <div className="bg-amber-50 p-3.5 sm:p-4 rounded-2xl flex items-center gap-3 border border-black">
              <Zap className="w-7 h-7 sm:w-8 sm:h-8 text-amber-600 shrink-0" />
              <div className="min-w-0">
                {(() => {
                  const achResponseRate = getCanonicalResponseRate(profile);
                  return (
                    <>
                      <p className="font-bold text-black text-base sm:text-lg leading-tight">
                        {achResponseRate !== null && achResponseRate >= 90 ? "Fast Responder" : "Responsiveness"}
                      </p>
                      <p className="text-xs text-black/80 truncate">
                        {achResponseRate !== null ? `${achResponseRate}% response rate` : "Tracked as quotes are answered"}
                      </p>
                    </>
                  );
                })()}
              </div>
            </div>
          </div>
          );
        })()}
      </div>

      {/* Products and Services */}
      {profile.services && profile.services.length > 0 && (
        <div className="bg-white rounded-3xl border border-black shadow-sm p-4 sm:p-8 mb-8 overflow-hidden">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-blue-50 flex items-center justify-center text-blue-600 shrink-0">
              <Briefcase className="w-5 h-5" />
            </div>
            <h3 className="text-lg sm:text-xl font-bold text-slate-900">Products and Services</h3>
          </div>
          
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(isServicesExpanded ? profile.services : profile.services.slice(0, 4)).map((service: string, index: number) => (
              <div key={index} className="flex items-center gap-3 p-4 bg-slate-50 rounded-2xl border border-black hover:border-blue-200 hover:bg-blue-50/50 transition-all">
                <div className="w-2 h-2 rounded-full bg-blue-600 shrink-0" />
                <span className="text-sm font-bold text-slate-700 leading-relaxed">{service}</span>
              </div>
            ))}
          </div>
          
          {(profile.services?.length || 0) > 4 && (
            <button 
              onClick={() => setIsServicesExpanded(!isServicesExpanded)}
              className="mt-6 w-full py-3 flex items-center justify-center gap-2 text-blue-600 font-bold text-sm bg-blue-50 hover:bg-blue-100 rounded-xl transition-colors"
            >
              {isServicesExpanded ? "Show less" : `Show all ${profile.services?.length || 0} services`}
              <ChevronDown className={cn("w-4 h-4 transition-transform", isServicesExpanded && "rotate-180")} />
            </button>
          )}
        </div>
      )}

      {/* About & Specializations */}
      <div className="bg-white rounded-3xl border border-black shadow-sm p-8 mb-8">
        <h3 className="text-xl font-bold text-slate-900 mb-4">About</h3>
        <p className="text-slate-600 text-sm leading-relaxed mb-6">{profile.bio || "No bio provided."}</p>
        
        <h4 className="text-sm font-bold text-slate-900 mb-3">Skills/Services</h4>
        <div className="flex flex-wrap gap-2">
          {profile.trades?.map((trade: string) => (
            <span key={trade} className="bg-blue-50 text-blue-700 px-3 py-1 rounded-full text-xs font-bold">
              {trade}
            </span>
          ))}
          {profile.tags?.map((tag: string) => (
            <span key={tag} className="bg-slate-100 text-slate-600 px-3 py-1 rounded-full text-xs font-bold">
              {tag}
            </span>
          ))}
        </div>

        {profile.postcode && (
          <div className="mt-8 pt-8 border-t border-black">
            <h4 className="text-sm font-bold text-slate-900 mb-3 flex items-center gap-2">
              <MapPin className="w-4 h-4 text-slate-400" />
              Trader Location
            </h4>
            <div className="aspect-video bg-slate-100 rounded-2xl relative flex items-center justify-center overflow-hidden border border-black pointer-events-none">
              <iframe
                width="100%"
                height="100%"
                style={{ border: 0 }}
                loading="lazy"
                allowFullScreen
                referrerPolicy="no-referrer-when-downgrade"
                src={`https://maps.google.com/maps?q=${encodeURIComponent(getOutwardPostcode(profile.postcode) + ', ' + (profile.city || 'UK'))}&t=&z=10&ie=UTF8&iwloc=&output=embed`}
              ></iframe>

              {/* Dotted Area Overlay */}
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <div className="w-48 h-48 border-2 border-dashed border-red-500/40 rounded-full bg-red-500/5" />
              </div>

              <div className="absolute bottom-4 left-4 right-4 flex items-center justify-between">
                <div className="bg-white/90 backdrop-blur-sm px-3 py-1.5 rounded-full shadow-lg flex items-center gap-2">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  <span className="text-xs font-bold text-slate-900 uppercase">
                    {getOutwardPostcode(profile.postcode)} {profile.city ? `• ${profile.city}` : ''}
                  </span>
                  <span className="bg-orange-50 text-orange-600 text-[8px] font-bold px-1.5 py-0.5 rounded uppercase">Approx. area</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Portfolio Section */}
      {(() => {
        const safeBasicPortfolio = Array.isArray(profile.portfolio)
          ? profile.portfolio
              .map((rawUrl: unknown) => getSafePublicImageUrl(rawUrl))
              .filter((u): u is string => Boolean(u))
          : [];
        if (safeBasicPortfolio.length === 0 && portfolioItems.length === 0) return null;
        return (
          <div className="bg-white rounded-3xl border border-black shadow-sm p-6 sm:p-8 mb-8">
            <div className="flex items-center justify-between gap-2 mb-6">
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 bg-orange-50 rounded-xl border border-black flex items-center justify-center text-orange-600">
                  <ImageIcon className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-black">Work Portfolio</h3>
                  <p className="text-xs text-black/70 font-medium">Tap any photo to inspect full size</p>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
              {safeBasicPortfolio.map((safeUrl: string, index: number) => (
                <button
                  key={`basic-${index}`}
                  type="button"
                  onClick={() =>
                    setSelectedPortfolioPhoto({
                      url: safeUrl,
                      title: `${displayHeader.mainHeading} — Project ${index + 1}`,
                    })
                  }
                  className="aspect-square rounded-2xl overflow-hidden border border-black bg-slate-100 cursor-pointer group focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <img
                    src={safeUrl}
                    alt={`Portfolio ${index + 1}`}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    referrerPolicy="no-referrer"
                  />
                </button>
              ))}
              {portfolioItems.map((item) => {
                const safeItemUrl = getSafePublicImageUrl(item.imageUrls?.[0]);
                return (
                  <button
                    key={`complex-${item.id}`}
                    type="button"
                    disabled={!safeItemUrl}
                    onClick={() => {
                      if (safeItemUrl) {
                        setSelectedPortfolioPhoto({
                          url: safeItemUrl,
                          title: item.title,
                          description: item.description,
                        });
                      }
                    }}
                    className="aspect-square rounded-2xl overflow-hidden border border-black bg-slate-100 relative group text-left cursor-pointer disabled:cursor-default focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    {safeItemUrl ? (
                      <img
                        src={safeItemUrl}
                        alt={item.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <div className="flex items-center justify-center h-full w-full bg-slate-100">
                        <ImageIcon className="w-8 h-8 text-slate-300" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent flex flex-col justify-end p-4">
                      <h4 className="text-white font-bold text-sm leading-tight mb-1">{item.title}</h4>
                      {item.description && (
                        <p className="text-white/80 text-[10px] line-clamp-2">{item.description}</p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Standard Rates & Pricing Guide */}
      {(hasConfiguredStandardRates(profile) || isOwnProfile) && (() => {
        const standardRates = resolveStandardRates(profile);
        const hasAnyRate = hasConfiguredStandardRates(profile);
        return (
          <div id="rates" className="bg-white rounded-3xl border border-black shadow-sm p-6 sm:p-8 mb-8">
            <div className="flex items-center justify-between gap-3 mb-5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-50 border border-black flex items-center justify-center text-blue-700 shrink-0">
                  <PoundSterling className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-black">Standard Rates &amp; Pricing Guide</h3>
                  <p className="text-xs text-black font-medium mt-0.5">
                    Transparent guide rates published by {profile.name || "this trader"}
                  </p>
                </div>
              </div>
              {isOwnProfile && (
                <Link
                  to="/profile#rates"
                  className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-black text-xs font-black rounded-xl border border-black transition-colors flex items-center gap-1 shrink-0"
                >
                  <Pencil className="w-3 h-3" />
                  Edit Rates
                </Link>
              )}
            </div>

            {hasAnyRate ? (
              <div className="space-y-3">
                <div className={cn("grid gap-3", standardRates.dayRate !== null ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-2")}>
                  <div className="bg-slate-50 rounded-2xl border border-black p-4 text-center">
                    <p className="text-[10px] font-black uppercase tracking-widest text-black mb-1">Call-Out Fee</p>
                    <p className="text-xl font-black text-black">
                      {formatCallOutFeeDisplay(standardRates.callOutFee, "Not set")}
                    </p>
                  </div>
                  <div className="bg-slate-50 rounded-2xl border border-black p-4 text-center">
                    <p className="text-[10px] font-black uppercase tracking-widest text-black mb-1">Hourly Rate</p>
                    <p className="text-xl font-black text-black">
                      {formatHourlyRateDisplay(standardRates.hourlyRate, "Quote on request")}
                    </p>
                  </div>
                  {standardRates.dayRate !== null && (
                    <div className="bg-slate-50 rounded-2xl border border-black p-4 text-center">
                      <p className="text-[10px] font-black uppercase tracking-widest text-black mb-1">Day Rate</p>
                      <p className="text-xl font-black text-black">
                        {formatDayRateDisplay(standardRates.dayRate, "Not set")}
                      </p>
                    </div>
                  )}
                </div>

                {standardRates.extraInfo && (
                  <div className="bg-slate-50 rounded-2xl border border-black p-3.5 text-xs font-medium text-black">
                    <span className="font-black">Pricing Note: </span>
                    {standardRates.extraInfo}
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center py-6 bg-slate-50 rounded-2xl border border-dashed border-black p-4">
                <p className="text-xs text-black font-medium">No standard rates published yet.</p>
                {isOwnProfile && (
                  <Link
                    to="/profile#rates"
                    className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white text-xs font-black rounded-xl border border-black hover:bg-blue-700 transition-colors shadow-sm"
                  >
                    + Add Standard Rates in Profile
                  </Link>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Frequently Asked Questions */}
      {(() => {
        const cleanFaqs = sanitizeFaqsList(profile.faqs);
        if (cleanFaqs.length === 0 && !isOwnProfile) return null;
        return (
          <div id="faqs" className="bg-white rounded-3xl border border-black shadow-sm p-6 sm:p-8 mb-8">
            <div className="flex items-center justify-between mb-6 gap-2">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-black flex items-center justify-center text-indigo-600 shrink-0">
                  <HelpCircle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-black">Frequently Asked Questions</h3>
                  <p className="text-xs text-black font-medium mt-0.5">Quick answers provided directly by {profile.name || "this trader"}</p>
                </div>
              </div>
              {isOwnProfile && (
                <Link
                  to="/profile#faqs"
                  className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-black text-xs font-black rounded-xl border border-black transition-colors flex items-center gap-1 shrink-0"
                >
                  <Pencil className="w-3 h-3" />
                  Edit FAQs
                </Link>
              )}
            </div>

            {cleanFaqs.length > 0 ? (
              <div className="space-y-3">
                {cleanFaqs.map((faq, idx) => {
                  const faqId = faq.id || `faq_${idx}`;
                  const isOpen = openFaqIds.includes(faqId);
                  return (
                    <div
                      key={faqId}
                      className="border border-black rounded-2xl overflow-hidden bg-slate-50/60 transition-all hover:bg-slate-50"
                    >
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => toggleFaq(faqId)}
                        className="w-full text-left p-4 flex items-center justify-between gap-3 font-bold text-sm text-black cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="w-2 h-2 rounded-full bg-indigo-600 shrink-0" />
                          <span>{faq.question}</span>
                        </div>
                        <ChevronDown className={cn("w-4 h-4 text-black shrink-0 transition-transform duration-200", isOpen && "rotate-180")} />
                      </button>

                      <AnimatePresence initial={false}>
                        {isOpen && (
                          <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.2 }}
                            className="overflow-hidden"
                          >
                            <div className="px-4 pb-4 pt-2 border-t border-black/20 text-xs text-black leading-relaxed font-medium bg-white">
                              <div className="pl-3 border-l-2 border-indigo-600 py-1 whitespace-pre-line">
                                {faq.answer}
                              </div>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-center py-8 bg-slate-50 rounded-2xl border border-dashed border-black p-4">
                <HelpCircle className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                <p className="text-xs text-black font-medium">No frequently asked questions added yet.</p>
                {isOwnProfile && (
                  <Link
                    to="/profile#faqs"
                    className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white text-xs font-black rounded-xl border border-black hover:bg-blue-700 transition-colors shadow-sm"
                  >
                    + Add FAQs in Business Dashboard
                  </Link>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Reviews */}
      <div className="space-y-6 mb-24">
        <div className="flex items-center justify-between">
          <h3 className="text-xl font-black text-black">Client Reviews</h3>
          {(() => {
            const reviewsRating = getCanonicalRating(profile);
            const reviewsTotal = getCanonicalReviewCount(profile);
            return (
              <div className="flex items-center gap-1 text-orange-600">
                <Star className={cn("w-4 h-4", reviewsRating !== null ? "fill-current" : "text-slate-400")} />
                <span className="font-black text-black">{reviewsRating !== null ? reviewsRating.toFixed(1) : "New"}</span>
                <span className="text-black/70 text-sm font-medium">({reviewsTotal})</span>
              </div>
            );
          })()}
        </div>

        {loadingReviews ? (
          <div className="flex justify-center py-8">
            <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
          </div>
        ) : reviews.length > 0 ? (
          <div className="space-y-4">
            {reviews.slice(0, visibleReviewsCount).map((review) => (
              <div key={review.id} className="bg-white p-6 rounded-3xl border border-black shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1">
                    {[...Array(5)].map((_, i) => (
                      <Star 
                        key={i} 
                        className={cn(
                          "w-3.5 h-3.5",
                          i < (review.rating || 5) ? "text-orange-500 fill-current" : "text-slate-200"
                        )} 
                      />
                    ))}
                  </div>
                  <span className="text-xs text-slate-400 font-medium">
                    {review.createdAt?.seconds 
                      ? new Date(review.createdAt.seconds * 1000).toLocaleDateString()
                      : review.timeAgo || "Recently"}
                  </span>
                </div>
                {review.reviewerName && (
                  <p className="text-xs font-bold text-slate-900 uppercase tracking-wider">{review.reviewerName}</p>
                )}
                <p className="text-slate-600 text-sm leading-relaxed italic">"{review.comment}"</p>
              </div>
            ))}

            {reviews.length > visibleReviewsCount ? (
              <button
                onClick={() => setVisibleReviewsCount(prev => prev + 5)}
                className="w-full py-3 px-4 bg-slate-100 hover:bg-slate-200 text-slate-900 rounded-2xl text-xs font-bold transition-all border border-black flex items-center justify-center gap-2 mt-4 cursor-pointer shadow-sm active:scale-[0.99]"
              >
                <ChevronDown className="w-4 h-4 text-slate-700" />
                <span>Show More Reviews (+5 of {reviews.length - visibleReviewsCount} remaining)</span>
              </button>
            ) : reviews.length > 5 ? (
              <button
                onClick={() => setVisibleReviewsCount(5)}
                className="w-full py-2.5 px-4 bg-slate-50 hover:bg-slate-100 text-slate-500 rounded-2xl text-xs font-semibold transition-all border border-slate-300 flex items-center justify-center gap-1.5 mt-4 cursor-pointer"
              >
                <span>Show Fewer Reviews</span>
              </button>
            ) : null}
          </div>
        ) : (
          <div className="bg-white p-8 rounded-3xl border border-black text-center">
            <p className="text-slate-500 text-sm">No reviews yet.</p>
          </div>
        )}
      </div>

      {/* Fixed Bottom Action Bar */}
      <div className="fixed bottom-4 sm:bottom-0 left-4 right-4 sm:left-0 sm:right-0 bg-white/95 backdrop-blur-xl border border-black sm:border-t p-4 z-[90] rounded-3xl sm:rounded-none shadow-2xl sm:shadow-none pb-safe sm:pb-4">
        {!currentUser ? (
          <div className="max-w-2xl mx-auto">
            <button 
              type="button"
              onClick={() => navigate("/login")}
              className="w-full bg-blue-600 text-white py-4 rounded-2xl font-bold hover:bg-blue-700 transition-colors shadow-lg shadow-blue-200 flex items-center justify-center gap-2 border border-black"
            >
              <UserPlus className="w-5 h-5" />
              Sign In to Contact {displayHeader.mainHeading}
            </button>
          </div>
        ) : isOwnProfile ? (
          <div className="max-w-2xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="text-center sm:text-left">
              <p className="text-xs font-black uppercase tracking-wider text-black">
                Viewing Your Public Profile
              </p>
              <p className="text-xs text-black/70 font-medium">
                This is how homeowners and clients see your profile.
              </p>
            </div>
            <div className="flex items-center gap-2.5 w-full sm:w-auto">
              <Link
                to="/profile"
                className="flex-1 sm:flex-initial px-4 py-3 bg-white border border-black text-black rounded-2xl text-xs font-black hover:bg-slate-50 transition-colors flex items-center justify-center gap-1.5"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit Profile
              </Link>
              <button
                type="button"
                onClick={handleShareProfile}
                className="flex-1 sm:flex-initial px-4 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-xs font-black border border-black transition-colors flex items-center justify-center gap-1.5 shadow-sm"
              >
                <Share2 className="w-3.5 h-3.5" />
                Share Profile
              </button>
            </div>
          </div>
        ) : !isProfileAcceptingNewWork(profile) ? (
          <div className="max-w-2xl mx-auto">
            <div className="bg-amber-50 border border-black rounded-2xl p-4 flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-amber-100 border border-black flex items-center justify-center shrink-0">
                <Clock className="w-5 h-5 text-amber-700" />
              </div>
              <div>
                <p className="text-sm font-bold text-black">{displayHeader.mainHeading} is currently not accepting new requests</p>
                <p className="text-xs text-black/80">This tradesperson has paused new work. Please check back later or try another tradesperson.</p>
              </div>
            </div>
          </div>
        ) : (
          <div className="max-w-2xl mx-auto space-y-2">
            {selectedDealForQuote && !isDealSoldOut(selectedDealForQuote) && (
              <div className="bg-emerald-600 text-white px-3.5 py-1.5 rounded-xl flex items-center justify-between text-xs font-bold shadow-sm">
                <div className="flex items-center gap-1.5 truncate">
                  <Zap className="w-3.5 h-3.5 fill-white shrink-0" />
                  <span className="truncate">Claiming <strong>{selectedDealForQuote.discountPercentage}% OFF</strong> for {selectedDealForQuote.service}</span>
                </div>
                <button 
                  type="button"
                  onClick={() => setSelectedDealForQuote(null)} 
                  className="text-[11px] underline text-emerald-100 hover:text-white shrink-0 ml-2"
                >
                  Clear
                </button>
              </div>
            )}
            <div className="flex gap-3">
              <button 
                onClick={handleMessage}
                disabled={isProcessing}
                className="flex-1 bg-white border-2 border-blue-600 text-blue-600 py-3.5 rounded-2xl font-bold hover:bg-blue-50 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {isProcessing ? <Loader2 className="w-5 h-5 animate-spin" /> : <MessageSquare className="w-5 h-5" />}
                Message
              </button>
              <button 
                onClick={() => openQuoteModal(selectedDealForQuote && !isDealSoldOut(selectedDealForQuote) ? selectedDealForQuote : null)}
                disabled={isProcessing}
                className={cn(
                  "flex-1 py-3.5 rounded-2xl font-bold transition-all shadow-lg flex items-center justify-center gap-2 disabled:opacity-50",
                  selectedDealForQuote && !isDealSoldOut(selectedDealForQuote)
                    ? "bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-200"
                    : "bg-blue-600 hover:bg-blue-700 text-white shadow-blue-200"
                )}
              >
                {isProcessing ? <Loader2 className="w-5 h-5 animate-spin" /> : (selectedDealForQuote && !isDealSoldOut(selectedDealForQuote) ? <Zap className="w-5 h-5 fill-white shrink-0" /> : <FileText className="w-5 h-5" />)}
                <span>{selectedDealForQuote && !isDealSoldOut(selectedDealForQuote) ? `Request Quote (${selectedDealForQuote.discountPercentage}% OFF)` : 'Request Quote'}</span>
              </button>
            </div>
            {profile.appointmentSettings?.enabled && isProfileAcceptingNewWork(profile) && (
              <button 
                onClick={() => setIsBookingModalOpen(true)}
                disabled={isProcessing}
                className="w-full bg-slate-900 border-2 border-white/20 text-white py-4 rounded-2xl font-bold hover:bg-slate-800 transition-all shadow-md flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <CalendarClock className="w-5 h-5" />
                Book an Appointment
              </button>
            )}
          </div>
        )}
      </div>

      {/* Booking Appointment Modal */}
      <AnimatePresence>
        {isBookingModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsBookingModalOpen(false)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              className="relative w-full max-w-lg bg-white rounded-t-[2.5rem] sm:rounded-[2.5rem] overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            >
              <div className="p-6 border-b border-black flex items-center justify-between shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center text-blue-600">
                    <CalendarClock className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Book Appointment</h2>
                    <p className="text-xs text-slate-500">Pick a service and date</p>
                  </div>
                </div>
                <button onClick={() => setIsBookingModalOpen(false)} className="p-2 hover:bg-slate-100 rounded-full transition-colors">
                  <X className="w-5 h-5 text-slate-400" />
                </button>
              </div>

              <div className="p-6 overflow-y-auto">
                <div className="space-y-6">
                  {/* Service Selection */}
                  <div>
                     <h3 className="text-sm font-bold text-slate-900 mb-3">1. Select a Service</h3>
                     {(!profile.appointmentSettings?.services || profile.appointmentSettings.services.length === 0) ? (
                        <div className="p-4 bg-slate-50 border border-black rounded-xl text-center">
                          <p className="text-sm text-slate-500 font-medium">No specific services listed.</p>
                          <p className="text-xs text-slate-400 mt-1">You will request a general consultation.</p>
                        </div>
                     ) : (
                        <div className="space-y-2">
                           {profile.appointmentSettings.services.map((svc: any) => (
                             <button
                               key={svc.id}
                               onClick={() => setSelectedService(svc)}
                               className={`w-full text-left p-4 rounded-xl border-2 transition-all flex items-center justify-between ${selectedService?.id === svc.id ? 'border-blue-600 bg-blue-50' : 'border-black hover:border-black bg-white'}`}
                             >
                               <div>
                                  <p className="font-bold text-slate-900">{svc.name}</p>
                                  <p className="text-xs text-slate-500">{svc.durationMinutes} minutes</p>
                               </div>
                               <p className="font-black text-slate-900">£{svc.price}</p>
                             </button>
                           ))}
                        </div>
                     )}
                  </div>

                  {/* Date & Time Selection */}
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 mb-3">2. Choose Date & Time</h3>
                    <div className="grid grid-cols-2 gap-3 mb-3">
                      <div>
                        <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1 block">Date</label>
                        <input 
                          type="date" 
                          min={new Date().toISOString().split("T")[0]}
                          value={bookingDate}
                          onChange={(e) => setBookingDate(e.target.value)}
                          className="w-full bg-slate-50 border border-black px-4 py-3 rounded-xl font-medium outline-none focus:border-blue-600 focus:bg-white transition-colors"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1 block">Start Time</label>
                        <input 
                          type="time" 
                          value={bookingTime}
                          onChange={(e) => setBookingTime(e.target.value)}
                          className="w-full bg-slate-50 border border-black px-4 py-3 rounded-xl font-medium outline-none focus:border-blue-600 focus:bg-white transition-colors"
                        />
                      </div>
                    </div>
                  </div>

                  <div>
                     <h3 className="text-sm font-bold text-slate-900 mb-3">3. Notes (Optional)</h3>
                     <textarea
                       value={bookingNotes}
                       onChange={(e) => setBookingNotes(e.target.value)}
                       placeholder="Briefly describe what you need help with..."
                       className="w-full bg-slate-50 border border-black px-4 py-3 rounded-xl font-medium outline-none focus:border-blue-600 focus:bg-white transition-colors resize-none h-24 text-sm placeholder:text-slate-400"
                     />
                  </div>
                </div>
              </div>

              <div className="p-6 border-t border-black bg-slate-50 shrink-0">
                <button
                  onClick={handleSubmitBooking}
                  disabled={isProcessing || !bookingDate || !bookingTime}
                  className="w-full bg-slate-900 text-white py-4 rounded-xl font-bold hover:bg-slate-800 transition-colors shadow-lg shadow-blue-200 flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {isProcessing ? <Loader2 className="w-5 h-5 animate-spin" /> : <CalendarClock className="w-5 h-5" />}
                  Confirm Appointment Request
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Quote Request Modal */}
      <AnimatePresence>
        {isQuoteModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsQuoteModalOpen(false)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              className="relative w-full max-w-lg bg-white rounded-t-[2.5rem] sm:rounded-[2.5rem] overflow-hidden shadow-2xl max-h-[92vh] flex flex-col"
            >
              {/* Pinned Top Header with Close Button */}
              <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between bg-white shrink-0">
                <h2 className="text-xl font-extrabold text-slate-900">Request a Quote</h2>
                <button 
                  onClick={() => setIsQuoteModalOpen(false)} 
                  className="p-2 hover:bg-slate-100 rounded-full transition-colors cursor-pointer"
                  aria-label="Close"
                  title="Close modal"
                >
                  <X className="w-6 h-6 text-slate-400 hover:text-slate-600 transition-colors" />
                </button>
              </div>

              {/* Scrollable Modal Content */}
              <div className="p-6 overflow-y-auto flex-1 no-scrollbar space-y-5">
                <div className="bg-slate-50 border border-black rounded-2xl p-3.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-blue-100 border border-blue-200 flex items-center justify-center font-black text-blue-700 text-sm shrink-0">
                      {profile.name ? profile.name.charAt(0).toUpperCase() : 'T'}
                    </div>
                    <div className="min-w-0">
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-wider">Target Tradesperson</p>
                      <div className="flex items-center gap-2 flex-wrap mt-0.5">
                        <h4 className="font-extrabold text-slate-900 text-sm sm:text-base leading-tight truncate">{profile.name}</h4>
                        {(profile.primaryCategory || profile.trade || (Array.isArray(profile.trades) && profile.trades.length > 0)) && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-black bg-blue-600 text-white px-2.5 py-0.5 rounded-full shadow-2xs">
                            <Briefcase className="w-3 h-3 text-white shrink-0" />
                            <span>{profile.primaryCategory || profile.trade || (Array.isArray(profile.trades) ? profile.trades.slice(0, 2).join(" • ") : profile.trades)}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <p className="text-slate-600 text-xs sm:text-sm font-medium">
                  Choose a popular <strong className="text-slate-900">{categoryName}</strong> quote preset below, or post a custom job targeted directly to <strong className="text-slate-900">{profile.name}</strong>.
                </p>

                {selectedDealForQuote && !isDealSoldOut(selectedDealForQuote) && (() => {
                  const { origPrice, discPrice, discountPct, savings } = getDealPricing(selectedDealForQuote);
                  return (
                    <div className="bg-gradient-to-r from-emerald-600 to-teal-600 text-white p-4 rounded-2xl shadow-sm flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center font-black text-sm shrink-0">
                          ⚡
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[10px] font-black uppercase tracking-wider bg-amber-400 text-slate-950 px-2 py-0.5 rounded-md">
                              {discountPct}% OFF
                            </span>
                            <span className="text-xs font-extrabold text-emerald-100">
                              {selectedDealForQuote.dayOfWeek ? `Off-Peak ${selectedDealForQuote.dayOfWeek}` : 'Flash Deal'}
                            </span>
                          </div>
                          <p className="text-xs font-bold text-white truncate mt-0.5">
                            {selectedDealForQuote.service} • Deal Rate: £{discPrice} {origPrice && origPrice > discPrice ? `(Was £${origPrice})` : ''} {savings > 0 ? `• Save £${savings}` : ''}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedDealForQuote(null)}
                        className="text-xs font-extrabold text-white/80 hover:text-white underline shrink-0 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  );
                })()}

                {error && (
                  <div className="bg-red-50 border border-red-100 text-red-700 p-4 rounded-2xl text-sm font-bold flex items-center gap-2">
                    <AlertTriangle className="w-5 h-5" />
                    {error}
                  </div>
                )}

                <div className="space-y-4">
                  {loadingJobs ? (
                    <div className="flex justify-center py-12">
                      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
                    </div>
                  ) : (
                    <>
                      {/* Hot Searched Presets (Strictly capped at 3 max in related category) */}
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5">
                            <span className="text-base">🔥</span>
                            <div>
                              <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
                                Popular {categoryName} Presets
                              </h3>
                              <p className="text-[11px] text-slate-500 font-medium">
                                Top 3 hot searched terms in this trade category
                              </p>
                            </div>
                          </div>
                          <span className="text-[10px] font-black bg-amber-100 text-amber-950 px-2 py-0.5 rounded-full border border-amber-300 shrink-0">
                            3 Max
                          </span>
                        </div>

                        <div className="space-y-2">
                          {categoryPresets.map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => handleSelectPreset(preset)}
                              className="w-full p-3 rounded-xl border border-black hover:border-blue-600 hover:bg-blue-50/40 bg-white transition-all text-left flex flex-col justify-between gap-2 group cursor-pointer shadow-2xs"
                            >
                              <div className="flex items-start gap-3 w-full">
                                <div className="w-10 h-10 rounded-xl bg-orange-50 border border-orange-200 flex items-center justify-center text-xl shrink-0 group-hover:scale-105 transition-transform mt-0.5">
                                  {preset.icon || "✨"}
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <h4 className="font-extrabold text-black text-xs sm:text-[13px] group-hover:text-blue-600 transition-colors leading-snug">
                                      {preset.title}
                                    </h4>
                                    <span className="text-[9px] font-black uppercase tracking-wider bg-orange-100 text-orange-950 px-1.5 py-0.5 rounded border border-orange-200 shrink-0">
                                      {preset.tag}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-slate-500 line-clamp-1 mt-0.5 font-medium">
                                    {preset.description}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 w-full">
                                <div>
                                  {preset.typicalPriceRange ? (
                                    <p className="text-[11px] font-bold text-slate-700">
                                      Typical: <span className="text-emerald-700 font-black">{preset.typicalPriceRange}</span>
                                    </p>
                                  ) : (
                                    <span className="text-[10px] text-slate-400 font-semibold">Bespoke Quote</span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1 bg-slate-900 group-hover:bg-blue-600 text-white text-[11px] font-bold px-3 py-1.5 rounded-lg transition-colors shadow-2xs shrink-0">
                                  <span>Request</span>
                                  <ChevronRight className="w-3.5 h-3.5 stroke-[2.5]" />
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Custom Job Alternative */}
                <div className="pt-3 border-t border-black">
                  <p className="text-center text-xs text-slate-500 font-medium mb-3">
                    Need a custom or bespoke job not listed in the presets?
                  </p>
                  {(() => {
                    const validDeal = selectedDealForQuote && !isDealSoldOut(selectedDealForQuote) ? selectedDealForQuote : null;
                    const targetTraderTrades = Array.from(new Set([
                      profile.primaryCategory,
                      profile.trade,
                      ...(Array.isArray(profile.trades) ? profile.trades : profile.trades ? [profile.trades] : []),
                      ...(Array.isArray(profile.categories) ? profile.categories : profile.categories ? [profile.categories] : []),
                      categoryName
                    ].filter(Boolean)));

                    return (
                      <Link 
                        to="/post-job"
                        state={{ 
                          targetTradespersonId: id, 
                          targetTradespersonName: profile.name, 
                          targetTrades: targetTraderTrades, 
                          isB2B, 
                          linkedPropertyId, 
                          linkedPropertyName,
                          claimedDeal: validDeal,
                          category: categoryName,
                          title: validDeal ? validDeal.service : undefined,
                          description: validDeal ? validDeal.description : undefined,
                          budget: validDeal ? (validDeal.discountedPrice || validDeal.price) : undefined,
                        }}
                        className={cn(
                          "w-full py-3.5 px-4 rounded-xl font-black flex items-center justify-center gap-2 transition-all shadow-md cursor-pointer text-xs sm:text-sm active:scale-98 border border-black",
                          validDeal
                            ? "bg-emerald-600 text-white hover:bg-emerald-700"
                            : "bg-blue-600 hover:bg-blue-700 text-white"
                        )}
                      >
                        {validDeal ? <Zap className="w-4 h-4 fill-white shrink-0" /> : <Pencil className="w-4 h-4 text-white shrink-0" />}
                        <span className="truncate">{validDeal ? `Post Custom Job with ${validDeal.discountPercentage}% OFF` : `Post Custom Job for ${profile.name}`}</span>
                      </Link>
                    );
                  })()}
                </div>
              </div>
              <div className="h-4 bg-white shrink-0 sm:hidden" />
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Portfolio Fullscreen Lightbox Modal */}
      <AnimatePresence>
        {selectedPortfolioPhoto && (
          <div
            className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
            onClick={() => setSelectedPortfolioPhoto(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={(e) => e.stopPropagation()}
              className="relative max-w-3xl w-full bg-white rounded-3xl border border-black overflow-hidden shadow-2xl"
            >
              <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-black bg-white">
                <p className="text-sm font-black text-black truncate">
                  {selectedPortfolioPhoto.title || "Portfolio Photo"}
                </p>
                <button
                  type="button"
                  onClick={() => setSelectedPortfolioPhoto(null)}
                  aria-label="Close photo preview"
                  className="p-1.5 rounded-xl border border-black bg-slate-50 hover:bg-slate-100 text-black transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="bg-slate-950 flex items-center justify-center max-h-[70vh] overflow-hidden">
                <img
                  src={selectedPortfolioPhoto.url}
                  alt={selectedPortfolioPhoto.title || "Portfolio Photo"}
                  className="max-h-[70vh] w-auto object-contain"
                  referrerPolicy="no-referrer"
                />
              </div>
              {selectedPortfolioPhoto.description && (
                <div className="px-5 py-3.5 border-t border-black bg-white">
                  <p className="text-xs font-medium text-black leading-relaxed">
                    {selectedPortfolioPhoto.description}
                  </p>
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Trader Document & Compliance Proof Viewer Modal */}
      <TraderDocumentViewerModal
        isOpen={isDocViewerOpen}
        onClose={() => setIsDocViewerOpen(false)}
        trader={profile}
        initialBadgeId={docViewerBadgeId}
      />
    </div>
  );
}
