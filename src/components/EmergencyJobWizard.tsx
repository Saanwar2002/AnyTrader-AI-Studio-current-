import { textContainsTokenMatch, tokenize, tokenMatches, categoryMatchesSearch, getMatchingCategoriesForTrader } from "@/src/lib/fuzzyMatch";
import React, { useState, useRef } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { ChevronRight, X, AlertTriangle, MapPin, Camera, Image as ImageIcon, Loader2, Zap, CreditCard, Lock, Locate, Info, Sparkles, CheckCircle2, ShieldCheck, Tag, ExternalLink, Briefcase, Mic, StopCircle } from "lucide-react";
import { cn, generateJobNumber } from "@/src/lib/utils";
import { TRADE_CATEGORIES } from "@/src/constants";
import { lookupPostcode } from "@/src/services/postcodeService";
import { db, collection, serverTimestamp, doc, setDoc, OperationType, handleFirestoreError, storage, ref, uploadBytesResumable, getDownloadURL, uploadBytes, uploadString, getDoc, getDocs, query, where } from "@/src/firebase";
import { distributeJobNotifications } from "@/src/services/notificationService";
import { useAuth } from "./AuthProvider";
import { createJobViaCommand } from "../services/jobCommandService";
import { AnimatePresence, motion } from "framer-motion";
import { useJsApiLoader } from "@react-google-maps/api";
import { getGoogleMapsApiKey } from "@/src/lib/capacitor";
import { formatDetectedUkAddress, formatMilesBadge, geocodeViaProxy, isGmpQuotaError, notifyGmpQuotaExceeded, parseUkAddressFields, searchPlacesNearestFirst } from "@/src/lib/geocodeProxy";
import { getEmergencyBoostCopy, getInstantMatchCopy } from "@/src/lib/boosts";
import { toast } from "sonner";
import VoiceJobAssistant, { type ExtractedVoiceJob } from "./voice/VoiceJobAssistant";
import { useVoiceDictation, mergeDictatedText } from "@/src/lib/voiceDictation";
import {
  CANONICAL_EMERGENCY_BOOST_PRICE_ID,
  CANONICAL_INSTANT_MATCH_PRICE_ID,
  formatGbpPrice,
  isEmergencyBoostEnabled,
  isInstantMatchEnabled,
  resolveEmergencyBoostDurationHours,
  resolveEmergencyBoostExtraRadiusMiles,
  resolveEmergencyBoostMaxRecipients,
  resolveEmergencyBoostPriceGbp,
  resolveInstantMatchPriceGbp,
} from "@/src/lib/paidAddonPricing";
import {
  DEFAULT_DIRECT_EMERGENCY_MONTHLY_LIMIT,
  DEFAULT_EMERGENCY_REQUIRES_PAID_UPGRADE,
  DEFAULT_FREE_MONTHLY_EMERGENCY_LIMIT,
  EMERGENCY_QUOTA_COLLECTION,
  computeEmergencyAllowanceState,
  getEmergencyQuotaDocId,
  getUtcMonthKey,
  resolveDirectEmergencyMonthlyLimit,
  resolveEmergencyRequiresPaidUpgrade,
  resolveFreeMonthlyEmergencyLimit,
  type EmergencyAllowanceState,
} from "@/src/lib/emergencyAllowance";

const libraries: any[] = ['places', 'geometry'];

const compressImageFile = (file: File, maxDim = 1200, quality = 0.75): Promise<File> => {
  return new Promise((resolve) => {
    if (!file.type.startsWith("image/")) {
      resolve(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > maxDim) {
            height *= maxDim / width;
            width = maxDim;
          }
        } else {
          if (height > maxDim) {
            width *= maxDim / height;
            height = maxDim;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(file);
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              resolve(file);
              return;
            }
            const compressedFile = new File([blob], file.name.replace(/\.[^/.]+$/, "") + ".jpg", {
              type: "image/jpeg",
              lastModified: Date.now(),
            });
            resolve(compressedFile);
          },
          "image/jpeg",
          quality
        );
      };
      img.onerror = () => resolve(file);
      img.src = e.target?.result as string;
    };
    reader.onerror = () => resolve(file);
    reader.readAsDataURL(file);
  });
};

export default function EmergencyJobWizard() {
  const { user, ensureFreshToken } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const targetTradespersonId = (location.state as any)?.targetTradespersonId;
  const targetTradespersonName = (location.state as any)?.targetTradespersonName;
  const targetTrades = (location.state as any)?.targetTrades;

  const initialSearchParams = new URLSearchParams(location.search);
  const rawParamCategory = initialSearchParams.get("category") || (location.state as any)?.category || "";
  const rawParamDescription = initialSearchParams.get("description") || (location.state as any)?.description || "";
  const rawParamPostcode = (initialSearchParams.get("postcode") || (location.state as any)?.postcode || "").trim().toUpperCase();
  const rawParamCity = (initialSearchParams.get("city") || (location.state as any)?.city || "").trim();
  const matchedInitialCategory = rawParamCategory
    ? (TRADE_CATEGORIES.find(c => c.name.toLowerCase() === rawParamCategory.trim().toLowerCase())?.name ||
       TRADE_CATEGORIES.find(c => categoryMatchesSearch(c, rawParamCategory))?.name ||
       "")
    : "";
  
  const [step, setStep] = useState(matchedInitialCategory && rawParamDescription ? 2 : 1);
  const [addressInput, setAddressInput] = useState(rawParamPostcode);
  const [formData, setFormData] = useState({
    category: matchedInitialCategory,
    description: rawParamDescription,
    postcode: rawParamPostcode,
    city: rawParamCity,
    area: "",
    county: "",
    fullAddress: rawParamPostcode,
    mobileNumber: "",
    urgency: "emergency",
    photos: [] as string[]
  });

  const [searchQuery, setSearchQuery] = useState(matchedInitialCategory ? "" : rawParamCategory);
  const [error, setError] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isLocating, setIsLocating] = useState(false);
  const [isEmergencyBoost, setIsEmergencyBoost] = useState(false);
  const [isInstantMatch, setIsInstantMatch] = useState(false);
  const [showBoostInfo, setShowBoostInfo] = useState<"emergency" | "instant" | null>(null);
  const [showCheckout, setShowCheckout] = useState(false);
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [platformConfig, setPlatformConfig] = useState<any>(null);
  const [emergencyAllowance, setEmergencyAllowance] = useState<EmergencyAllowanceState | null>(null);
  const [loadingAllowance, setLoadingAllowance] = useState(false);
  const [supplyCheck, setSupplyCheck] = useState<{
    eligibleBoostProsCount: number;
    eligibleInstantMatchProsCount: number;
    canBookEmergencyBoost: boolean;
    canBookInstantMatch: boolean;
    boostExtraRadiusMiles: number;
  } | null>(null);
  const [loadingSupplyCheck, setLoadingSupplyCheck] = useState(false);

  const emergencyBoostPriceGbp = resolveEmergencyBoostPriceGbp(platformConfig);
  const instantMatchPriceGbp = resolveInstantMatchPriceGbp(platformConfig);
  const emergencyBoostDurationHours = resolveEmergencyBoostDurationHours(platformConfig);
  const emergencyBoostMaxRecipients = resolveEmergencyBoostMaxRecipients(platformConfig);
  const emergencyBoostExtraRadiusMiles = resolveEmergencyBoostExtraRadiusMiles(platformConfig);
  const emergencyBoostEnabled = isEmergencyBoostEnabled(platformConfig);
  const instantMatchEnabled = isInstantMatchEnabled(platformConfig);

  const emergencyBoostCopy = React.useMemo(
    () =>
      getEmergencyBoostCopy({
        priceGbp: emergencyBoostPriceGbp,
        durationHours: emergencyBoostDurationHours,
        maxRecipients: emergencyBoostMaxRecipients,
        extraRadiusMiles: emergencyBoostExtraRadiusMiles,
      }),
    [
      emergencyBoostPriceGbp,
      emergencyBoostDurationHours,
      emergencyBoostMaxRecipients,
      emergencyBoostExtraRadiusMiles,
    ]
  );

  const instantMatchCopy = React.useMemo(
    () =>
      getInstantMatchCopy(formData.category || "", {
        priceGbp: instantMatchPriceGbp,
        maxAttempts: Number(platformConfig?.imMaxAttempts || 10),
        attemptIntervalSeconds: Number(platformConfig?.imAttemptIntervalSeconds || 60),
      }),
    [
      formData.category,
      instantMatchPriceGbp,
      platformConfig?.imMaxAttempts,
      platformConfig?.imAttemptIntervalSeconds,
    ]
  );

  const fetchEmergencyAllowance = React.useCallback(async () => {
    if (!user) return;
    setLoadingAllowance(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/jobs/emergency-allowance", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setEmergencyAllowance({
          emergencyRequiresPaidUpgrade:
            typeof data.emergencyRequiresPaidUpgrade === "boolean"
              ? data.emergencyRequiresPaidUpgrade
              : DEFAULT_EMERGENCY_REQUIRES_PAID_UPGRADE,
          directUsed: Number(data.directUsed || 0),
          directLimit: Number(data.directLimit ?? DEFAULT_DIRECT_EMERGENCY_MONTHLY_LIMIT),
          directRemaining: Number(data.directRemaining ?? DEFAULT_DIRECT_EMERGENCY_MONTHLY_LIMIT),
          isDirectExhausted: Boolean(data.isDirectExhausted),
          used: Number(data.used || 0),
          limit: Number(data.limit ?? DEFAULT_FREE_MONTHLY_EMERGENCY_LIMIT),
          remaining: Number(data.remaining ?? DEFAULT_FREE_MONTHLY_EMERGENCY_LIMIT),
          isExhausted: Boolean(data.isExhausted),
          monthKey: String(data.monthKey || ""),
        });
        return;
      }

      // If preview server Admin SDK lacks IAM permissions yet, read the caller's own quota doc via client Firebase SDK
      const errBody = await res.json().catch(() => ({} as any));
      if (res.status === 503 && errBody?.fallbackToClient) {
        const monthKey = getUtcMonthKey();
        const [cfgSnap, quotaSnap] = await Promise.all([
          getDoc(doc(db, "platform_config", "global")).catch(() => null),
          getDoc(doc(db, EMERGENCY_QUOTA_COLLECTION, getEmergencyQuotaDocId(user.uid, monthKey))).catch(() => null),
        ]);
        const cfg = cfgSnap?.exists() ? cfgSnap.data() : platformConfig;
        const quotaData = quotaSnap?.exists() ? (quotaSnap.data() || {}) : {};
        setEmergencyAllowance(
          computeEmergencyAllowanceState(
            Math.max(0, Number(quotaData.count || 0)),
            resolveFreeMonthlyEmergencyLimit(cfg),
            monthKey,
            {
              emergencyRequiresPaidUpgrade: resolveEmergencyRequiresPaidUpgrade(cfg),
              directUsed: Math.max(0, Number(quotaData.directCount || 0)),
              directLimit: resolveDirectEmergencyMonthlyLimit(cfg),
            }
          )
        );
      }
    } catch {
      // Non-blocking fallback
    } finally {
      setLoadingAllowance(false);
    }
  }, [user, platformConfig]);

  React.useEffect(() => {
    void fetchEmergencyAllowance();
  }, [fetchEmergencyAllowance]);

  const isDirectMode = Boolean(targetTradespersonId);
  const emergencyRequiresPaidUpgrade =
    emergencyAllowance?.emergencyRequiresPaidUpgrade ??
    resolveEmergencyRequiresPaidUpgrade(platformConfig);
  const directMonthlyLimit =
    emergencyAllowance?.directLimit ?? resolveDirectEmergencyMonthlyLimit(platformConfig);
  const isDirectEmergencyExhausted = Boolean(
    isDirectMode && (emergencyAllowance?.isDirectExhausted ?? directMonthlyLimit <= 0)
  );
  const isBroadcastPaidRequired = Boolean(
    !isDirectMode && (emergencyRequiresPaidUpgrade || emergencyAllowance?.isExhausted)
  );

  // Live pre-checkout local supply check (aggregate counts only — zero trader PII)
  React.useEffect(() => {
    if (step !== 2 || isDirectMode || !user) {
      setSupplyCheck(null);
      return;
    }
    const cleanCategory = formData.category.trim();
    const cleanPostcode = formData.postcode.trim();
    if (!cleanCategory || cleanPostcode.length < 3) {
      setSupplyCheck(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoadingSupplyCheck(true);
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/jobs/emergency-supply-check", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            category: cleanCategory,
            postcode: cleanPostcode,
            title: `Emergency ${cleanCategory} Job`,
            description: formData.description.slice(0, 300),
          }),
        });
        if (!cancelled && res.ok) {
          const data = await res.json();
          setSupplyCheck({
            eligibleBoostProsCount: Number(data.eligibleBoostProsCount || 0),
            eligibleInstantMatchProsCount: Number(data.eligibleInstantMatchProsCount || 0),
            canBookEmergencyBoost: Boolean(data.canBookEmergencyBoost),
            canBookInstantMatch: Boolean(data.canBookInstantMatch),
            boostExtraRadiusMiles: Number(data.boostExtraRadiusMiles ?? emergencyBoostExtraRadiusMiles),
          });
        }
      } catch {
        // Non-blocking fallback
      } finally {
        if (!cancelled) setLoadingSupplyCheck(false);
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [step, isDirectMode, user, formData.category, formData.postcode, formData.description, emergencyBoostExtraRadiusMiles]);

  const canSelectEmergencyBoost =
    emergencyBoostEnabled && (supplyCheck ? supplyCheck.canBookEmergencyBoost : true);
  const canSelectInstantMatch =
    instantMatchEnabled && (supplyCheck ? supplyCheck.canBookInstantMatch : true);
  const noLocalEmergencyPros = Boolean(
    !isDirectMode &&
      supplyCheck &&
      !supplyCheck.canBookEmergencyBoost &&
      !supplyCheck.canBookInstantMatch
  );

  // Keep selected tier synchronized with availability and paid-only broadcast requirement
  React.useEffect(() => {
    if (isDirectMode) {
      if (isEmergencyBoost) setIsEmergencyBoost(false);
      if (isInstantMatch) setIsInstantMatch(false);
      return;
    }
    if (isEmergencyBoost && !canSelectEmergencyBoost) {
      setIsEmergencyBoost(false);
    }
    if (isInstantMatch && !canSelectInstantMatch) {
      setIsInstantMatch(false);
    }
    if (isBroadcastPaidRequired && !isEmergencyBoost && !isInstantMatch) {
      if (canSelectEmergencyBoost) {
        setIsEmergencyBoost(true);
      } else if (canSelectInstantMatch) {
        setIsInstantMatch(true);
      }
    }
  }, [
    isDirectMode,
    isBroadcastPaidRequired,
    isEmergencyBoost,
    isInstantMatch,
    canSelectEmergencyBoost,
    canSelectInstantMatch,
  ]);

  const handleSwitchToStandardAsap = () => {
    navigate("/post-job", {
      state: {
        prefillFromEmergency: {
          category: formData.category,
          title: formData.category ? `Urgent ${formData.category} Job` : "",
          description: formData.description,
          postcode: formData.postcode,
          city: formData.city,
          area: formData.area,
          fullAddress: formData.fullAddress,
          mobileNumber: formData.mobileNumber,
          photos: formData.photos || [],
          urgency: "asap",
          targetTradespersonId: targetTradespersonId || undefined,
          targetTradespersonName: targetTradespersonName || undefined,
        },
        ...(targetTradespersonId ? { targetTradespersonId, targetTradespersonName } : {}),
      },
    });
  };

  const handleSwitchToPaidBroadcast = () => {
    navigate(location.pathname, {
      state: {
        ...(location.state as any),
        targetTradespersonId: null,
        targetTradespersonName: null,
        targetTrades: null,
      },
      replace: true,
    });
  };

  const [addressSuggestions, setAddressSuggestions] = useState<Array<{label: string, placeId: string, placePrediction?: any, distance?: string}>>([]);
  const [addressSuggestionTimeout, setAddressSuggestionTimeout] = useState<NodeJS.Timeout | null>(null);
  const addressSearchAbortRef = useRef<AbortController | null>(null);
  const [userProfile, setUserProfile] = useState<any>(null);
  const [useRegisteredAddress, setUseRegisteredAddress] = useState(false);
  const [searchBiasCoords, setSearchBiasCoords] = useState<{ lat: number; lng: number } | null>(null);

  React.useEffect(() => {
    const pc = (formData.postcode || userProfile?.postcode || "").trim();
    if (!pc || searchBiasCoords) return;
    let active = true;
    lookupPostcode(pc)
      .then((res) => {
        if (active && res && typeof res.latitude === "number" && typeof res.longitude === "number") {
          setSearchBiasCoords({ lat: res.latitude, lng: res.longitude });
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [formData.postcode, userProfile?.postcode, searchBiasCoords]);

  const { isLoaded } = useJsApiLoader({
    id: 'google-map-script',
    googleMapsApiKey: getGoogleMapsApiKey(),
    libraries,
    version: "quarterly"
  });

  React.useEffect(() => {
    import("@/src/firebase").then(({ onSnapshot, doc, db }) => {
      const unsub = onSnapshot(doc(db, "platform_config", "global"), (docSnapshot) => {
        if (docSnapshot.exists()) {
          setPlatformConfig(docSnapshot.data());
        }
      });
      return () => unsub();
    });
  }, []);

  React.useEffect(() => {
    if (!user) return;
    const fetchUser = async () => {
      const uDoc = await getDoc(doc(db, "users", user.uid));
      if (uDoc.exists()) {
        const data = uDoc.data();
        setUserProfile(data);
        if (data.postcode && !rawParamPostcode) {
          setUseRegisteredAddress(true);
          setFormData(prev => ({
            ...prev,
            postcode: prev.postcode || data.postcode,
            city: prev.city || data.city || "",
            area: prev.area || data.area || "",
            county: prev.county || data.county || "",
            fullAddress: prev.fullAddress || data.postcode
          }));
        }
      }
    };
    fetchUser();
  }, [user, rawParamPostcode]);

  const emergencyDictation = useVoiceDictation({
    onTranscript: (spokenText) => {
      setFormData((prev) => ({
        ...prev,
        description: mergeDictatedText(prev.description, spokenText),
      }));
      setError("");
      toast.success("Voice description added!");
    },
  });

  const handleApplyEmergencyVoiceJob = (extracted: ExtractedVoiceJob) => {
    const normalizedPostcode = extracted.postcode?.trim().toUpperCase() || "";
    setFormData((prev) => ({
      ...prev,
      category: extracted.category || prev.category,
      description: extracted.description || prev.description,
      city: extracted.city || prev.city,
      postcode: normalizedPostcode || prev.postcode,
      fullAddress: normalizedPostcode || prev.fullAddress,
    }));

    if (normalizedPostcode) {
      setAddressInput(normalizedPostcode);
      setUseRegisteredAddress(false);
      lookupPostcode(normalizedPostcode)
        .then((pcData) => {
          if (!pcData) return;
          setFormData((prev) => ({
            ...prev,
            postcode: pcData.postcode || prev.postcode,
            city: pcData.city || prev.city,
            area: pcData.area || prev.area,
            county: pcData.county || prev.county,
          }));
        })
        .catch(() => {});
    }

    setError("");
    toast.success(
      `Emergency ${extracted.category || "job"} details filled! Add a photo and confirm your location.`
    );
    setStep(2);
  };

  const traderRelatedCategories = React.useMemo(() => {
    if (!targetTradespersonId || !targetTrades) return TRADE_CATEGORIES;
    return getMatchingCategoriesForTrader(TRADE_CATEGORIES, targetTrades);
  }, [targetTrades, targetTradespersonId]);

  const filteredCategories = traderRelatedCategories.filter(cat => {
    return categoryMatchesSearch(cat, searchQuery);
  });

  const handleGalleryUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    console.log("handleGalleryUpload: files count:", files?.length, "user:", user?.uid);
    if (!files || files.length === 0 || !user) {
      console.error("handleGalleryUpload: missing files or user");
      return;
    }

    setIsUploading(true);
    setUploadProgress(0);
    setError("");

    if (user.isAnonymous) {
      console.log("Guest user detected, processing local images...");
      (async () => {
        try {
          const simulatedUrls: string[] = [];
          for (let i = 0; i < files.length; i++) {
            const file = files[i];
            if (file.type.startsWith('image/')) {
              try {
                const compressed = await compressImageFile(file, 1200, 0.75);
                const dataUrl = await new Promise<string>((res, rej) => {
                  const reader = new FileReader();
                  reader.onload = () => res(reader.result as string);
                  reader.onerror = () => rej(reader.error);
                  reader.readAsDataURL(compressed);
                });
                simulatedUrls.push(dataUrl);
              } catch (e) {
                simulatedUrls.push(`https://placehold.co/600x400?text=Emergency+Photo+${i+1}`);
              }
            }
          }
          setFormData(prev => ({ ...prev, photos: [...prev.photos, ...simulatedUrls] }));
        } catch (err) {
          console.error("Local media processing error:", err);
        } finally {
          setIsUploading(false);
          if (fileInputRef.current) fileInputRef.current.value = "";
        }
      })();
      return;
    }

    try {
      const uploadPromises = Array.from(files as FileList).map(async (file: File) => {
        if (!file.type.startsWith('image/')) {
          console.warn(`File ${file.name} is not an image, skipping.`);
          return null;
        }

        // Compress image first to avoid huge files and prevent UPLOAD_TIMEOUT
        let processedFile = file;
        try {
          processedFile = await compressImageFile(file, 1200, 0.75);
        } catch (compressErr) {
          console.warn("Compression failed, using original file instead:", compressErr);
        }

        const fileName = `jobs/${user.uid}/${Date.now()}_${processedFile.name}`;
        const storageRef = ref(storage, fileName);
        console.log("Attempting upload to:", storageRef.fullPath, "Bucket:", storage.app.options.storageBucket);

        // Define a 7-second timeout for the file upload
        const timeoutPromise = new Promise<null>((_, reject) => {
          setTimeout(() => reject(new Error("UPLOAD_TIMEOUT")), 7000);
        });

        const uploadOperationPromise = (async () => {
          const arrayBuffer = await processedFile.arrayBuffer();
          
          let progress = 10;
          setUploadProgress(progress);
          const progressInterval = setInterval(() => {
            if (progress < 90) {
              progress += 15;
              setUploadProgress(progress);
            }
          }, 150);

          try {
            const snapshot = await uploadBytes(storageRef, arrayBuffer, { contentType: processedFile.type });
            clearInterval(progressInterval);
            setUploadProgress(100);
            return await getDownloadURL(snapshot.ref);
          } catch (firstErr) {
            clearInterval(progressInterval);
            console.warn("First upload attempt failed, retrying once simply:", firstErr);
            // Simple backup retry attempt
            const snapshot = await uploadBytes(storageRef, arrayBuffer, { contentType: processedFile.type });
            setUploadProgress(100);
            return await getDownloadURL(snapshot.ref);
          }
        })();

        try {
          return await Promise.race([uploadOperationPromise, timeoutPromise]);
        } catch (uploadError) {
          console.warn("Standard Firebase Storage gallery upload failed or timed out. Falling back to secure local data URL:", uploadError);
          try {
            const localUrl = await new Promise<string>((res, rej) => {
              const reader = new FileReader();
              reader.onload = () => res(reader.result as string);
              reader.onerror = (error) => rej(error);
              reader.readAsDataURL(processedFile);
            });
            toast.success(`Attached "${file.name}" securely via offline fallback!`);
            return localUrl;
          } catch (fallbackError) {
            console.error("Local reading fallback failed:", fallbackError);
            toast.error(`Could not read "${file.name}" locally.`);
            return null;
          }
        }
      });

      const results = await Promise.all(uploadPromises);
      const urls = results.filter((url): url is string => url !== null);
      
      setFormData(prev => ({ ...prev, photos: [...prev.photos, ...urls] }));
    } catch (err) {
      console.error("Gallery upload error:", err);
      setError("Failed to upload one or more images. Please check your internet connection and try again.");
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleInitialSubmit = () => {
    if (!formData.description.trim()) {
      setError("Please describe the emergency.");
      return;
    }
    if ((formData.photos?.length || 0) === 0) {
      setError("Please upload at least one photo of the emergency.");
      return;
    }
    if (!formData.postcode.trim()) {
      setError("Please search or select an address for the emergency location.");
      return;
    }
    if (!formData.mobileNumber.trim()) {
      setError("Please provide your mobile number.");
      return;
    }
    if (isDirectMode && isDirectEmergencyExhausted) {
      setError(
        `You have used your ${directMonthlyLimit} free direct emergency request for this month across your account (all trades & categories combined). Send a free Standard ASAP direct request instead, or switch to the paid Emergency Service.`
      );
      return;
    }
    if (!isDirectMode && noLocalEmergencyPros) {
      setError(
        "There are currently no verified local emergency specialists available for this trade in your area. Please switch to a Free Standard ASAP job instead so you don't pay into an empty area."
      );
      return;
    }
    if (isBroadcastPaidRequired && !isEmergencyBoost && !isInstantMatch) {
      setError(
        "Emergency broadcast posting is a premium service. Please choose Emergency Boost or Instant Match below, or post a Free Standard ASAP job instead."
      );
      return;
    }
    if (isEmergencyBoost && !canSelectEmergencyBoost) {
      setError("Emergency Boost is unavailable for this area right now. Please switch to a Free Standard ASAP job.");
      return;
    }
    if (isInstantMatch && !canSelectInstantMatch) {
      setError("Instant Match has no opted-in local specialists available right now. Please choose Emergency Boost or Free Standard ASAP.");
      return;
    }
    if (isEmergencyBoost || isInstantMatch) {
      setShowCheckout(true);
    } else {
      handleSubmit(false);
    }
  };

  // Modifies handleSubmit to return the job ID so we can pass it to Stripe
  const handleSubmit = async (isPaidOption: boolean): Promise<string | void> => {
    if (!user) return;
    
    // Validate Auth session token first with lightweight session heartbeat check
    const isTokenFresh = await ensureFreshToken();
    if (!isTokenFresh) {
      return;
    }

    setError("");
    
    try {
      let finalCity = formData.city;
      let finalArea = formData.area;
      let finalCounty = formData.county;
      let finalPostcode = formData.postcode;

      // Safety net: lookup location if city is missing
      if (!finalCity && formData.postcode) {
        const data = await lookupPostcode(formData.postcode);
        if (data) {
          finalCity = data.city;
          finalArea = data.area;
          finalCounty = data.county;
          finalPostcode = data.postcode;
        }
      }

      // 4 hours if boosted, 2 hours if free
      const expiryHours = isPaidOption ? 4 : 2;
      const boostExpiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1000).toISOString();
      const currentBoostTier = isPaidOption ? (isInstantMatch ? "instant_match" : "emergency_boost") : null;
      const isDirectPrivate = Boolean(targetTradespersonId);

      const commandResult = await createJobViaCommand({
        user,
        payload: {
          category: formData.category,
          title: `Emergency ${formData.category} Job`,
          description: formData.description,
          postcode: finalPostcode,
          city: finalCity || undefined,
          area: finalArea || undefined,
          fullAddress: formData.fullAddress || undefined,
          mobileNumber: formData.mobileNumber || undefined,
          urgency: "emergency",
          isEmergency: true,
          photos: formData.photos || [],
          // Never claim Instant Match active pre-payment; Stripe webhook activates it after payment confirms
          isInstantMatch: false,
          holdForBoostPayment: isPaidOption,
          requestedBoostTier: currentBoostTier,
          ...(isDirectPrivate
            ? {
                isDirectJob: true,
                visibility: "private" as const,
                targetTradespersonId,
                targetTradespersonName: targetTradespersonName || undefined,
              }
            : {}),
          metadata: {
            county: finalCounty || null,
            paymentPreference: "negotiable",
            quoteScope: "complete_package",
            boostRequested: isPaidOption,
            requestedBoostTier: currentBoostTier,
            boostExpiresAt: boostExpiresAt || null,
          },
        },
      });

      const serverJobId = commandResult.jobId;

      // Only broadcast alerts if the job was published immediately (skip draft jobs held for Stripe payment)
      if (commandResult.status !== "draft") {
        await distributeJobNotifications(
          serverJobId,
          formData.category,
          finalPostcode,
          "emergency",
          isPaidOption
        );
      }

      if (!isPaidOption) {
        navigate(`/job/${serverJobId}`);
      }
      return serverJobId;
    } catch (err: any) {
      console.error("Error posting emergency job:", err);
      const msg = String(err?.message || "");
      if (
        msg.toLowerCase().includes("free emergency") ||
        msg.toLowerCase().includes("emergency allowance") ||
        msg.toLowerCase().includes("direct emergency") ||
        msg.toLowerCase().includes("premium service")
      ) {
        setError(msg);
        void fetchEmergencyAllowance();
        return;
      }
      setError(msg || "Could not post your emergency job. Please try again.");
      handleFirestoreError(err, OperationType.WRITE, "jobs");
    }
  };

  const handlePayment = async () => {
    setIsProcessingPayment(true);
    let createdJobId: string | undefined;
    try {
      // Create job as a held draft first without navigating away so Stripe redirect completes cleanly
      const jobId = await handleSubmit(true);
      if (!jobId) {
        setIsProcessingPayment(false);
        return;
      }
      createdJobId = jobId;

      // Initiate Stripe Checkout for the selected tier (Instant Match vs Emergency Boost)
      const token = await user?.getIdToken();
      if (!token) throw new Error("Please sign in to complete priority dispatch checkout.");

      const selectedTier = isInstantMatch ? "instant_match" : "emergency_boost";
      const selectedPriceId = isInstantMatch
        ? CANONICAL_INSTANT_MATCH_PRICE_ID
        : CANONICAL_EMERGENCY_BOOST_PRICE_ID;
      const response = await fetch("/api/create-checkout-session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": crypto.randomUUID()
        },
        body: JSON.stringify({
          userId: user?.uid,
          priceId: selectedPriceId,
          mode: "payment",
          metadata: {
            type: "boost",
            tier: selectedTier,
            jobId: jobId
          },
          successUrl: `${window.location.origin}/job/${jobId}?boost_success=true&tier=${selectedTier}`,
          cancelUrl: `${window.location.origin}/job/${jobId}?payment_cancelled=true`
        }),
      });

      const data = await response.json();
      if (response.ok && data.url) {
        window.location.href = data.url;
      } else {
        throw new Error(data.error || "Failed to initiate checkout");
      }
    } catch (err: any) {
      console.error("Checkout init failed:", err);
      toast.error(
        err?.message ||
          "Could not start checkout. Your emergency job is saved as a private draft until payment is completed."
      );
      setIsProcessingPayment(false);
      setShowCheckout(false);
      if (createdJobId) {
        navigate(`/job/${createdJobId}?payment_cancelled=true`);
      }
    }
  };

  return (
    <div className="max-w-2xl mx-auto bg-red-50/20 min-h-screen p-4 pb-48 border-x border-red-50">
      <div className="flex items-center justify-between mb-4 bg-red-50 p-4 rounded-2xl border border-red-100">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-6 h-6 text-red-600" />
          <h1 className="text-xl font-bold text-slate-900">Emergency Job</h1>
        </div>
        <button onClick={() => navigate(-1)} className="p-2 bg-white hover:bg-slate-100 rounded-full border border-red-100 transition-colors"><X className="w-5 h-5 text-slate-500" /></button>
      </div>

      {/* Target Tradesperson Indicator */}
      {targetTradespersonId && (
        <div className="bg-gradient-to-r from-blue-700 via-blue-600 to-indigo-700 text-white px-4 py-2.5 mb-4 rounded-xl flex items-center justify-between text-xs font-bold shadow-md">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center shrink-0">👤</span>
            <span className="font-medium text-blue-100">Requesting emergency quote from:</span>
            <span className="font-black text-white text-sm tracking-tight">{targetTradespersonName}</span>
            {targetTrades && (
              <span className="inline-flex items-center gap-1 bg-amber-400 text-slate-950 font-black text-[11px] px-2.5 py-0.5 rounded-full shadow-2xs">
                <Briefcase className="w-3 h-3 text-slate-950 shrink-0" />
                <span>{Array.isArray(targetTrades) ? targetTrades.slice(0, 2).join(" • ") : targetTrades}</span>
              </span>
            )}
          </div>
          <button 
            onClick={() => navigate(location.pathname, { state: { ...location.state, targetTradespersonId: null, targetTradespersonName: null, targetTrades: null } })}
            className="hover:bg-white/20 p-1 rounded-lg transition-colors shrink-0 ml-2 text-white/80 hover:text-white"
            title="Remove targeted trader"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {step === 2 && (
        <div className="mb-4 flex items-center justify-between">
          <div className="bg-blue-100 text-blue-800 px-3 py-1 rounded-full text-sm font-semibold">
            {formData.category}
          </div>
          <button 
            onClick={() => setStep(1)}
            className="text-sm text-slate-500 hover:text-slate-900 font-medium"
          >
            ← Back
          </button>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <h2 className="text-xl font-bold text-black">What is the emergency?</h2>

          {/* Fast Voice Fill for Emergency Dispatch */}
          <VoiceJobAssistant
            mode="emergency"
            categories={traderRelatedCategories}
            onApplyVoiceJob={handleApplyEmergencyVoiceJob}
            targetTradespersonName={targetTradespersonName}
          />

          <div className="flex items-center gap-3 py-1">
            <div className="h-px flex-1 bg-black/15" />
            <span className="text-[11px] font-black uppercase tracking-wider text-black/60">
              Or pick emergency trade manually
            </span>
            <div className="h-px flex-1 bg-black/15" />
          </div>

          <input 
            type="text"
            className="w-full p-4 border border-black rounded-2xl focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 bg-white text-black"
            placeholder="Search category (e.g. Plumbing)..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <div className="grid grid-cols-2 gap-4">
            {filteredCategories.map(cat => (
              <button 
                key={cat.name}
                onClick={() => {
                  setFormData({...formData, category: cat.name});
                  setStep(2);
                }}
                className="p-4 border border-black bg-white rounded-2xl hover:bg-blue-50 hover:border-blue-600 transition-all flex flex-col items-center gap-2 text-black"
              >
                <span className="text-3xl">{cat.icon}</span>
                <span className="font-bold text-sm text-black">{cat.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <div className={cn(
            "p-4 rounded-xl border border-black flex gap-3 mb-4",
            (isDirectEmergencyExhausted || noLocalEmergencyPros) ? "bg-amber-50" : "bg-red-50"
          )}>
            <AlertTriangle className={cn("w-6 h-6 flex-shrink-0", (isDirectEmergencyExhausted || noLocalEmergencyPros) ? "text-amber-700" : "text-red-600")} />
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="font-bold text-black">
                  {isDirectMode
                    ? "Direct 1-to-1 Emergency Request"
                    : isBroadcastPaidRequired
                    ? "Premium Emergency Dispatch Service"
                    : "Priority Emergency Service"}
                </h4>
                {!loadingAllowance && emergencyAllowance && isDirectMode && (
                  <span className="text-[11px] font-black px-2 py-0.5 rounded-md border border-black bg-white text-black">
                    {isDirectEmergencyExhausted
                      ? `${emergencyAllowance.directUsed ?? directMonthlyLimit}/${directMonthlyLimit} Free Try Used This Month`
                      : `${emergencyAllowance.directRemaining ?? directMonthlyLimit} of ${directMonthlyLimit} Free Try Left This Month`}
                  </span>
                )}
                {!isDirectMode && isBroadcastPaidRequired && (
                  <span className="text-[11px] font-black px-2 py-0.5 rounded-md border border-black bg-white text-black">
                    {emergencyBoostEnabled ? `Boost ${formatGbpPrice(emergencyBoostPriceGbp)}` : ""}
                    {emergencyBoostEnabled && instantMatchEnabled ? " · " : ""}
                    {instantMatchEnabled ? `Instant Match ${formatGbpPrice(instantMatchPriceGbp)}` : ""}
                  </span>
                )}
                {!loadingAllowance && emergencyAllowance && !isDirectMode && !isBroadcastPaidRequired && (
                  <span className="text-[11px] font-black px-2 py-0.5 rounded-md border border-black bg-white text-black">
                    {emergencyAllowance.isExhausted
                      ? `${emergencyAllowance.used}/${emergencyAllowance.limit} Free Used This Month`
                      : `${emergencyAllowance.remaining} of ${emergencyAllowance.limit} Free Left This Month`}
                  </span>
                )}
              </div>
              <p className="text-sm text-black">
                {isDirectMode
                  ? isDirectEmergencyExhausted
                    ? `You have already used your ${directMonthlyLimit} free direct emergency try for this month across all tradespeople and categories. Switch to a free Standard ASAP job or select a paid priority upgrade below.`
                    : `Direct 1-to-1 emergency requests are limited to ${directMonthlyLimit} free try per month overall across all tradespeople, categories, and jobs. Standard ASAP requests remain free.`
                  : isBroadcastPaidRequired
                  ? "Emergency broadcast dispatch is a premium priority service. Choose Emergency Boost or Instant Match below to publish immediately after secure Stripe checkout — or post a Standard ASAP job completely free."
                  : "Urgent alerts are dispatched immediately to matched local tradespeople. Paid priority upgrades never count toward your monthly allowance."}
              </p>
            </div>
          </div>
          
          {error && (
            <div className="bg-red-50 text-red-700 p-4 rounded-xl text-sm font-bold border border-black">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-xl font-bold text-black flex items-center gap-1">
              Describe the emergency <span className="text-red-500 font-extrabold">*</span>
            </h2>
            <button
              type="button"
              onClick={
                emergencyDictation.isRecording
                  ? emergencyDictation.stopDictation
                  : emergencyDictation.startDictation
              }
              disabled={emergencyDictation.isTranscribing}
              className={cn(
                "px-3 py-1.5 rounded-xl border text-xs font-black flex items-center gap-1.5 transition-all shadow-xs cursor-pointer",
                emergencyDictation.isRecording
                  ? "bg-red-600 text-white border-red-700 animate-pulse"
                  : emergencyDictation.isTranscribing
                    ? "bg-slate-100 text-black/60 border-black/30 cursor-wait"
                    : "bg-white text-black border-black hover:bg-red-50 active:scale-95"
              )}
              title={
                emergencyDictation.isRecording
                  ? "Stop speaking and add to description"
                  : "Speak to describe the emergency"
              }
            >
              {emergencyDictation.isTranscribing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Transcribing...</span>
                </>
              ) : emergencyDictation.isRecording ? (
                <>
                  <StopCircle className="w-3.5 h-3.5" />
                  <span>Stop ({emergencyDictation.duration}s)</span>
                </>
              ) : (
                <>
                  <Mic className="w-3.5 h-3.5 text-red-600" />
                  <span>Speak to Text</span>
                </>
              )}
            </button>
          </div>

          <textarea 
            className="w-full p-4 border border-black bg-white text-black shadow-sm rounded-2xl focus:ring-4 focus:ring-red-500/20 focus:border-red-500 transition-all font-medium placeholder:font-normal h-32 resize-none"
            placeholder="e.g. Pipe burst in kitchen — or tap Speak to Text above..."
            rows={4}
            value={formData.description}
            onChange={(e) => setFormData({...formData, description: e.target.value})}
          />

          {emergencyDictation.isRecording && (
            <div className="p-3 rounded-xl bg-slate-900 border border-white/20 text-white text-xs flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <span className="font-black text-red-400 uppercase tracking-wider text-[10px] mr-2">
                  Listening Live
                </span>
                <span className="text-slate-100 font-medium break-words">
                  {emergencyDictation.livePreview || "Speak clearly — tap Stop when finished..."}
                </span>
              </div>
              <button
                type="button"
                onClick={emergencyDictation.cancelDictation}
                className="p-1 rounded-lg bg-white/10 hover:bg-white/20 text-white shrink-0"
                title="Cancel dictation"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {emergencyDictation.error && (
            <div className="p-3 rounded-xl bg-amber-50 border border-black text-black text-xs font-semibold flex items-center justify-between gap-2">
              <span>{emergencyDictation.error}</span>
              <button
                type="button"
                onClick={emergencyDictation.clearError}
                className="p-0.5 text-black/60 hover:text-black shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          
          <div className="space-y-3">
            <h3 className="font-bold text-slate-900 flex items-center gap-1">Add photos <span className="text-red-500 font-extrabold">*</span></h3>
            <p className="text-sm text-slate-500">Photos help tradespeople understand the problem faster.</p>
            
            <input 
              type="file" 
              accept="image/*" 
              multiple 
              className="hidden" 
              ref={fileInputRef}
              onChange={handleGalleryUpload}
            />
            
            <button 
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              className="w-full p-4 border-2 border-dashed border-black rounded-2xl hover:border-red-500 hover:bg-red-50 transition-all flex items-center justify-center gap-2 text-slate-600 font-medium disabled:opacity-50"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Uploading... {Math.round(uploadProgress)}%
                </>
              ) : (
                <>
                  <ImageIcon className="w-5 h-5" />
                  Upload Photos
                </>
              )}
            </button>

            {(formData.photos?.length || 0) > 0 && (
              <div className="grid grid-cols-3 gap-3 pt-2">
                {formData.photos?.map((url, i) => (
                  <div key={`photo-${i}`} className="relative aspect-square rounded-2xl overflow-hidden border border-black group shadow-sm">
                    <img src={url} alt={`Emergency photo ${i + 1}`} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                    <button 
                      onClick={() => setFormData({ ...formData, photos: formData.photos.filter((_, idx) => idx !== i) })}
                      className="absolute top-2 right-2 bg-black/50 text-white p-1.5 rounded-full opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-4">
            <h3 className="font-bold text-slate-900 flex items-center gap-1">Emergency Location <span className="text-red-500 font-extrabold">*</span></h3>
            <div className="relative">
              <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
              <input 
                className="w-full p-4 pl-12 pr-12 border-2 border-black shadow-sm rounded-2xl focus:ring-4 focus:ring-red-500/20 focus:border-red-500 transition-all font-medium placeholder:font-normal"
                placeholder="Start typing your address or postcode..."
                value={addressInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setAddressInput(val);
                  setUseRegisteredAddress(false);
                  
                  if (addressSuggestionTimeout) clearTimeout(addressSuggestionTimeout);
                  if (addressSearchAbortRef.current) {
                    addressSearchAbortRef.current.abort();
                    addressSearchAbortRef.current = null;
                  }
                  
                  if (!val || val.length < 2) {
                    setAddressSuggestions([]);
                    return;
                  }
                  
                  const timeout = setTimeout(async () => {
                    const controller = new AbortController();
                    addressSearchAbortRef.current = controller;
                    const searchRes = await searchPlacesNearestFirst({
                      input: val,
                      origin: searchBiasCoords ?? undefined,
                      radiusMeters: 15000,
                      signal: controller.signal,
                    });
                    if (controller.signal.aborted || searchRes.status === "ABORTED") return;
                    const mapped =
                      searchRes.status === "OK"
                        ? searchRes.suggestions.map((item) => ({
                            label: item.label,
                            placeId: item.placeId,
                            placePrediction: item.placePrediction,
                            distance: formatMilesBadge(item.distanceMeters),
                          }))
                        : [];
                    setAddressSuggestions(mapped);
                  }, 350);
                  setAddressSuggestionTimeout(timeout);
                }}
                onBlur={async (e) => {
                  const val = e.target.value;
                  if (!val || addressSuggestions.length > 0) return;
                  if (useRegisteredAddress) return;
                  try {
                    const data = await lookupPostcode(val);
                    if (data) {
                      setFormData(prev => ({ 
                        ...prev, 
                        city: data.city,
                        area: data.area,
                        county: data.county,
                        postcode: data.postcode,
                        fullAddress: data.postcode
                      }));
                    }
                  } catch (err) {
                    console.error("Error looking up postcode:", err);
                  }
                }}
              />
              
              <button
                type="button"
                disabled={isLocating}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl transition-colors disabled:opacity-55"
                title="Auto-detect location"
                onClick={() => {
                  if ("geolocation" in navigator) {
                    setIsLocating(true);
                    navigator.geolocation.getCurrentPosition(
                      async (position) => {
                        try {
                          const { latitude: lat, longitude: lng } = position.coords;
                          setSearchBiasCoords({ lat, lng });
                          const geoRes = await geocodeViaProxy({ lat, lng });
                          if (geoRes.status === "OK" && geoRes.result?.formatted_address) {
                            const foundAddress = formatDetectedUkAddress(geoRes.result) || geoRes.result.formatted_address;
                            const parsed = parseUkAddressFields(foundAddress, geoRes.result.address_components);
                            setAddressInput(foundAddress);
                            setUseRegisteredAddress(false);
                            setFormData(prev => ({
                              ...prev,
                              fullAddress: foundAddress,
                              city: parsed.city || prev.city,
                              area: parsed.area || prev.area,
                              postcode: parsed.postcode || prev.postcode
                            }));
                          } else {
                            toast.error(geoRes.errorMessage || `Could not determine address from location (Status: ${geoRes.status})`);
                          }
                        } catch (err) {
                          console.warn("Geocoding failed:", err);
                          toast.error("Error during address lookup. Please try again.");
                        } finally {
                          setIsLocating(false);
                        }
                      },
                      (err) => {
                        let msg = "Could not determine your location.";
                        if (err.code === 1) msg = "Location permission denied. Please allow location access in your device settings.";
                        if (err.code === 2) msg = "Location unavailable. Please check your GPS/network.";
                        if (err.code === 3) msg = "Location request timed out. Please try again.";
                        toast.error(msg);
                        console.warn("Geolocation error:", err);
                        setIsLocating(false);
                      },
                      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
                    );
                  } else {
                    toast.error("Geolocation is not supported by your browser.");
                  }
                }}
              >
                {isLocating ? (
                  <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                ) : (
                  <Locate className="w-5 h-5" />
                )}
              </button>
              
              {addressSuggestions.length > 0 && (
                <div className="absolute top-full left-0 right-0 mt-2 bg-white rounded-xl shadow-xl border border-black max-h-64 overflow-y-auto z-50">
                  {addressSuggestions.map((suggestion, idx) => (
                    <div 
                      key={idx}
                      onClick={async () => {
                        setAddressInput(suggestion.label);
                        setFormData(prev => ({ ...prev, fullAddress: suggestion.label }));
                        setAddressSuggestions([]);
                        setUseRegisteredAddress(false);
                        
                        if (suggestion.placeId) {
                          try {
                            const { Place } = await google.maps.importLibrary("places") as any;
                            const place = new Place({ id: suggestion.placeId });
                            await place.fetchFields({ fields: ['addressComponents'] });
                            
                            if (place.addressComponents) {
                              let newCity = formData.city;
                              let newArea = formData.area;
                              let newPostcode = "";

                              place.addressComponents.forEach((comp: any) => {
                                if (comp.types.includes("postal_town") || comp.types.includes("locality")) newCity = comp.longText;
                                if (comp.types.includes("sublocality") || comp.types.includes("neighborhood")) newArea = comp.longText;
                                if (comp.types.includes("postal_code")) newPostcode = comp.longText;
                              });

                              // If no postcode is found from components, fallback to trying to extract from label or use label
                              if (!newPostcode) {
                                const pcMatch = suggestion.label.match(/[A-Z]{1,2}[0-9][A-Z0-9]?\s?[0-9][A-Z]{2}/i);
                                newPostcode = pcMatch ? pcMatch[0] : "";
                              }

                              setFormData(prev => ({
                                ...prev,
                                city: newCity || prev.city,
                                area: newArea || prev.area,
                                postcode: newPostcode
                              }));
                            }
                          } catch (err) {
                            if (isGmpQuotaError(err)) {
                              notifyGmpQuotaExceeded();
                            }
                            console.warn("New Places fetchFields failed, trying Geocoding REST proxy fallback:", err);
                            try {
                              const geoRes = await geocodeViaProxy({ placeId: suggestion.placeId });
                              if (geoRes.status === "OK" && geoRes.result) {
                                const parsed = parseUkAddressFields(
                                  geoRes.result.formatted_address,
                                  geoRes.result.address_components,
                                  suggestion.label
                                );
                                setFormData(prev => ({
                                  ...prev,
                                  city: parsed.city || prev.city,
                                  area: parsed.area || prev.area,
                                  postcode: parsed.postcode
                                }));
                              }
                            } catch (geoErr) {
                              console.error("Geocoding proxy fallback failed:", geoErr);
                            }
                          }
                        }
                      }}
                      className="p-3 hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-3 border-b border-slate-50 last:border-0"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <MapPin className="w-4 h-4 text-slate-400 shrink-0" />
                        <span className="text-sm text-slate-700 truncate">{suggestion.label}</span>
                      </div>
                      {suggestion.distance && (
                        <span className="text-[11px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md shrink-0">
                          {suggestion.distance}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              {formData.fullAddress && (
                <div 
                  className={cn("flex items-center gap-3 p-3 border rounded-xl cursor-pointer transition-colors", !useRegisteredAddress ? "border-red-200 bg-red-50/50" : "border-black hover:bg-slate-50")}
                  onClick={() => setUseRegisteredAddress(false)}
                >
                  <div className={cn("w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition-colors", !useRegisteredAddress ? "border-red-600 border-4 bg-white" : "border-black bg-white")}></div>
                  <div>
                    <div className="font-bold text-sm text-slate-900">Use selected address</div>
                    <div className="text-xs text-slate-600">
                      {formData.fullAddress}
                    </div>
                  </div>
                </div>
              )}

              {userProfile?.postcode && (
                <div 
                  className={cn("flex items-center gap-3 p-3 border rounded-xl cursor-pointer transition-colors", useRegisteredAddress ? "border-red-200 bg-red-50/50" : "border-black hover:bg-slate-50")}
                  onClick={() => {
                    setUseRegisteredAddress(true);
                    setAddressInput("");
                    setFormData(prev => ({
                      ...prev,
                      postcode: userProfile.postcode,
                      city: userProfile.city || prev.city,
                      area: userProfile.area || prev.area,
                      county: userProfile.county || prev.county,
                      fullAddress: userProfile.postcode
                    }));
                  }}
                >
                  <div className={cn("w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition-colors", useRegisteredAddress ? "border-red-600 border-4 bg-white" : "border-black bg-white")}></div>
                  <div>
                    <div className="font-bold text-sm text-slate-900">Use my registered address</div>
                    <div className="text-xs text-slate-600">
                      {userProfile.postcode} {userProfile.city ? `, ${userProfile.city}` : ''}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
          
          <div className="space-y-2">
            <h3 className="font-bold text-slate-900 flex items-center gap-1">Mobile Number <span className="text-red-500 font-extrabold">*</span></h3>
            <input 
              className="w-full p-4 border-2 border-black shadow-sm rounded-2xl focus:ring-4 focus:ring-red-500/20 focus:border-red-500 transition-all font-medium placeholder:font-normal"
              placeholder="e.g. 07123 456789"
              value={formData.mobileNumber}
              onChange={(e) => setFormData({...formData, mobileNumber: e.target.value})}
            />
          </div>

          {/* Direct 1-to-1 Monthly Cap Reached Notice */}
          {isDirectMode && isDirectEmergencyExhausted && (
            <div className="p-4 rounded-xl border border-black bg-amber-50 space-y-3">
              <div className="space-y-1">
                <h3 className="text-sm font-black text-black">
                  Monthly Free Direct Emergency Try Used ({emergencyAllowance?.directUsed ?? directMonthlyLimit}/{directMonthlyLimit} Overall)
                </h3>
                <p className="text-xs font-medium text-black leading-relaxed">
                  Your account allows {directMonthlyLimit} free direct emergency request per calendar month overall across all tradespeople, categories, and jobs. You can still send a Free Standard ASAP direct request to {targetTradespersonName || "this tradesperson"}, or switch to the Paid Emergency Service to reach all nearby specialists.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleSwitchToStandardAsap}
                  className="w-full py-2.5 px-3 rounded-xl bg-white hover:bg-slate-50 text-black font-black text-xs border border-black transition-colors cursor-pointer"
                >
                  Send Free Standard ASAP Request
                </button>
                <button
                  type="button"
                  onClick={handleSwitchToPaidBroadcast}
                  className="w-full py-2.5 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-black text-xs border border-black transition-colors cursor-pointer"
                >
                  Use Paid Emergency Broadcast
                </button>
              </div>
            </div>
          )}

          {/* Empty Local Area Safeguard (Blocks Paid Checkout When 0 Eligible Pros Exist) */}
          {!isDirectMode && noLocalEmergencyPros && (
            <div className="p-4 rounded-xl border border-black bg-amber-50 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="text-sm font-black text-black">
                    No Verified Local Emergency Specialists Online in {formData.postcode}
                  </h3>
                  <p className="text-xs font-medium text-black leading-relaxed">
                    We checked live local availability for {formData.category} around {formData.postcode} (+{supplyCheck?.boostExtraRadiusMiles ?? emergencyBoostExtraRadiusMiles} mi expanded reach) and found 0 alertable specialists right now. Paid emergency checkout is paused so you never pay into an empty area.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleSwitchToStandardAsap}
                className="w-full py-3 px-4 rounded-xl bg-white hover:bg-slate-50 text-black font-black text-xs border border-black transition-colors cursor-pointer"
              >
                Post as Free Standard ASAP Job Instead (Keep My Details)
              </button>
            </div>
          )}

          {/* Premium Emergency Service Tiers & Submit Action */}
          {(() => {
            const selectedUpgradePriceGbp = isInstantMatch
              ? instantMatchPriceGbp
              : isEmergencyBoost
                ? emergencyBoostPriceGbp
                : 0;
            const showUpgradeCards = !isDirectMode && (emergencyBoostEnabled || instantMatchEnabled);
            const requiresPaymentToSubmit = !isDirectMode && (isEmergencyBoost || isInstantMatch || isBroadcastPaidRequired);
            const submitBlocked =
              (isDirectMode && isDirectEmergencyExhausted) ||
              (!isDirectMode && noLocalEmergencyPros) ||
              (requiresPaymentToSubmit && !isEmergencyBoost && !isInstantMatch);

            return (
              <div className="space-y-3 pt-4 border-t border-red-100">
                {showUpgradeCards && (
                  <>
                    <div className="flex items-center justify-between gap-2 mt-2 mb-1 flex-wrap">
                      <h3 className="text-lg font-extrabold text-black">
                        {isBroadcastPaidRequired ? "Choose Your Emergency Dispatch Tier" : "Premium Emergency Upgrades"}
                      </h3>
                      {loadingSupplyCheck ? (
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-black bg-white px-2.5 py-1 rounded-md border border-black">
                          <Loader2 className="w-3 h-3 animate-spin" /> Checking local pros...
                        </span>
                      ) : supplyCheck && !noLocalEmergencyPros ? (
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-emerald-900 bg-emerald-50 px-2.5 py-1 rounded-md border border-black">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                          {supplyCheck.eligibleBoostProsCount} local {supplyCheck.eligibleBoostProsCount === 1 ? "pro" : "pros"} ready
                        </span>
                      ) : null}
                    </div>

                    {emergencyBoostEnabled && (
                      <div
                        className={cn(
                          "relative p-3.5 rounded-xl border transition-all flex items-start gap-3",
                          !canSelectEmergencyBoost
                            ? "border-black bg-slate-100 opacity-60 cursor-not-allowed"
                            : isEmergencyBoost
                            ? "border-2 border-red-600 bg-red-50/60 shadow-sm cursor-pointer"
                            : "border border-black hover:bg-slate-50 bg-white cursor-pointer"
                        )}
                        onClick={() => {
                          if (!canSelectEmergencyBoost) return;
                          if (isBroadcastPaidRequired && isEmergencyBoost) return;
                          const next = !isEmergencyBoost;
                          setIsEmergencyBoost(next);
                          if (next) setIsInstantMatch(false);
                        }}
                      >
                        <div className={cn(
                          "w-5 h-5 rounded-full border-2 flex shrink-0 mt-0.5 transition-colors items-center justify-center",
                          isEmergencyBoost ? "border-red-600 bg-red-600" : "border-black"
                        )}>
                          {isEmergencyBoost && <div className="w-1.5 h-1.5 bg-white rounded-full" />}
                        </div>
                        <div className="flex-1 pr-7 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="text-base font-extrabold text-black">
                              Emergency Boost <span className="text-red-600 font-black ml-1">{formatGbpPrice(emergencyBoostPriceGbp)}</span>
                            </h4>
                            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-md border border-black bg-white text-black">
                              Fast Local Quotes
                            </span>
                          </div>
                          <p className="text-xs text-black font-semibold leading-relaxed">
                            {emergencyBoostCopy.shortSummary}
                          </p>
                          {!canSelectEmergencyBoost && supplyCheck && (
                            <p className="text-[11px] font-black text-amber-800">
                              Unavailable in {formData.postcode}: 0 alertable local pros right now.
                            </p>
                          )}
                        </div>
                        <button
                          onClick={(e) => { e.stopPropagation(); setShowBoostInfo("emergency"); }}
                          className="absolute top-3 right-3 text-black hover:text-red-600 transition-colors"
                          type="button"
                          aria-label="Emergency Boost details"
                        >
                          <Info className="w-5 h-5" />
                        </button>
                      </div>
                    )}

                    {instantMatchEnabled && (
                      <div
                        className={cn(
                          "relative p-3.5 rounded-xl border transition-all flex items-start gap-3",
                          !canSelectInstantMatch
                            ? "border-black bg-slate-100 opacity-70 cursor-not-allowed"
                            : isInstantMatch
                            ? "border-2 border-amber-600 bg-amber-50/70 shadow-sm cursor-pointer"
                            : "border border-black hover:bg-slate-50 bg-white cursor-pointer"
                        )}
                        onClick={() => {
                          if (!canSelectInstantMatch) return;
                          if (isBroadcastPaidRequired && isInstantMatch) return;
                          const next = !isInstantMatch;
                          setIsInstantMatch(next);
                          if (next) setIsEmergencyBoost(false);
                        }}
                      >
                        <div className={cn(
                          "w-5 h-5 shrink-0 rounded-full border-2 flex mt-0.5 transition-colors items-center justify-center",
                          isInstantMatch ? "border-amber-600 bg-amber-600" : "border-black"
                        )}>
                          {isInstantMatch && <div className="w-1.5 h-1.5 bg-white rounded-full" />}
                        </div>
                        <div className="flex-1 pr-7 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="text-base font-extrabold text-black tracking-tight">
                              Instant Match <span className="text-amber-700 font-black ml-1">{formatGbpPrice(instantMatchPriceGbp)}</span>
                            </h4>
                            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-md border border-black bg-amber-100 text-black">
                              Auto-Refund Guarantee
                            </span>
                          </div>
                          <p className="text-xs text-black font-semibold leading-relaxed">
                            {instantMatchCopy.shortSummary}
                          </p>
                          {!canSelectInstantMatch && supplyCheck && (
                            <p className="text-[11px] font-black text-amber-800">
                              0 opted-in Instant Match specialists online in {formData.postcode} right now — choose Emergency Boost ({formatGbpPrice(emergencyBoostPriceGbp)}) instead.
                            </p>
                          )}
                        </div>
                        <button
                          onClick={(e) => { e.stopPropagation(); setShowBoostInfo("instant"); }}
                          className="absolute top-3 right-3 text-black hover:text-amber-600 transition-colors"
                          type="button"
                          aria-label="Instant Match details"
                        >
                          <Info className="w-5 h-5" />
                        </button>
                      </div>
                    )}

                    {(isEmergencyBoost || isInstantMatch) && !noLocalEmergencyPros && (
                      <div className="bg-white p-3 rounded-xl border border-black text-xs text-black flex items-start gap-2 shadow-sm font-semibold">
                        <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />
                        <span>
                          Selected {isInstantMatch ? `Instant Match (${formatGbpPrice(instantMatchPriceGbp)})` : `Emergency Boost (${formatGbpPrice(emergencyBoostPriceGbp)})`}. Your job stays private until Stripe Checkout confirms payment, then dispatches immediately.
                        </span>
                      </div>
                    )}
                  </>
                )}

                <div className="mt-4 p-4 bg-white border border-black rounded-xl shadow-sm space-y-3">
                  {(isEmergencyBoost || isInstantMatch) && !noLocalEmergencyPros && (
                    <div className="flex items-center justify-between px-1">
                      <span className="text-xs font-extrabold text-black uppercase">Total One-Time Fee</span>
                      <span className="text-lg font-black text-red-600">
                        {formatGbpPrice(selectedUpgradePriceGbp)}
                      </span>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={handleInitialSubmit}
                    disabled={submitBlocked}
                    className="w-full p-3.5 bg-red-600 text-white font-extrabold rounded-xl border border-black shadow-md shadow-red-600/20 active:scale-95 transition-transform disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {requiresPaymentToSubmit
                      ? `Pay ${formatGbpPrice(selectedUpgradePriceGbp)} & Dispatch Emergency Job`
                      : targetTradespersonName
                      ? `Send Direct Emergency Request to ${targetTradespersonName}`
                      : "Post Emergency Job Now"}
                  </button>
                  <button
                    type="button"
                    onClick={handleSwitchToStandardAsap}
                    className="w-full py-2.5 px-3 text-xs font-black text-black bg-slate-50 hover:bg-slate-100 rounded-xl border border-black cursor-pointer"
                  >
                    Not an immediate emergency? Post a Free Standard ASAP job instead
                  </button>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Stripe Checkout Confirmation Modal */}
      <AnimatePresence>
        {showCheckout && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-black"
            >
              <div className="p-6 border-b border-black bg-slate-50 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-red-600 flex items-center justify-center text-white shadow-lg shadow-red-200">
                    <CreditCard className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-black text-slate-900">Secure Checkout</h3>
                    <p className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">Powered by Stripe</p>
                  </div>
                </div>
                <button 
                  onClick={() => !isProcessingPayment && setShowCheckout(false)}
                  className="p-2 hover:bg-slate-200 rounded-full transition-colors"
                  disabled={isProcessingPayment}
                >
                  <X className="w-5 h-5 text-slate-400" />
                </button>
              </div>
              
              <div className="p-8 space-y-6">
                <div className="bg-slate-50 p-4 rounded-2xl border border-black flex items-center justify-between">
                  <div>
                    <p className="text-xs font-bold text-slate-500 uppercase">Selected Plan</p>
                    <p className="text-lg font-black text-slate-900">
                      {isInstantMatch ? "Instant Match" : "Emergency Boost"}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-bold text-slate-500 uppercase">One-time</p>
                    <p className="text-xl font-black text-red-600">
                      {formatGbpPrice(
                        isInstantMatch
                          ? resolveInstantMatchPriceGbp(platformConfig)
                          : resolveEmergencyBoostPriceGbp(platformConfig)
                      )}
                    </p>
                  </div>
                </div>

                <div className="text-center space-y-2 py-4">
                  <p className="text-sm text-slate-500">You will be redirected to our secure payment partner, Stripe, to complete this transaction.</p>
                </div>

                <button 
                  onClick={handlePayment}
                  disabled={isProcessingPayment}
                  className="w-full py-4 bg-red-600 hover:bg-red-700 text-white font-bold rounded-2xl transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {isProcessingPayment ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" /> Redirecting...
                    </>
                  ) : (
                    <>
                      <Lock className="w-5 h-5" /> Proceed to Secure Checkout
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Premium Info Modal */}
      <AnimatePresence>
        {showBoostInfo && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[110] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setShowBoostInfo(null)}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10 }}
              className="bg-white rounded-3xl p-6 max-w-[400px] w-full shadow-2xl relative overflow-hidden flex flex-col"
              onClick={e => e.stopPropagation()}
            >
              <div className="flex justify-between items-start mb-6">
                 <div className={cn(
                   "w-12 h-12 rounded-2xl flex items-center justify-center shadow-inner",
                   showBoostInfo === "emergency" ? "bg-red-50 text-red-600" : "bg-amber-50 text-amber-600"
                 )}>
                   {showBoostInfo === 'emergency' ? <Zap className="w-6 h-6" /> : <Sparkles className="w-6 h-6" />}
                 </div>
                 <button onClick={() => setShowBoostInfo(null)} className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400">
                    <X className="w-5 h-5" />
                 </button>
              </div>
              
              <div className="space-y-4 flex-1">
                <h3 className="text-2xl font-black text-black leading-tight">
                  {showBoostInfo === "emergency"
                    ? `${emergencyBoostCopy.title} (${emergencyBoostCopy.formattedPrice})`
                    : `${instantMatchCopy.title} (${instantMatchCopy.formattedPrice})`}
                </h3>
                <p className="text-black text-sm leading-relaxed">
                  {showBoostInfo === "emergency" ? emergencyBoostCopy.desc : instantMatchCopy.desc}
                </p>

                <div className="bg-slate-50 p-4 rounded-xl border border-black mt-4 space-y-2">
                  <h4 className="font-bold text-xs uppercase tracking-widest text-black">What you get</h4>
                  <ul className="space-y-2">
                    {(showBoostInfo === "emergency" ? emergencyBoostCopy.bullets : instantMatchCopy.bullets).map((b: any, i: number) => {
                      const BulletIcon = b.icon;
                      return (
                        <li key={i} className="flex items-start gap-2 text-sm text-black font-medium">
                          {BulletIcon && <BulletIcon className={`w-4 h-4 mt-0.5 shrink-0 ${b.color}`} />} {b.text}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
              <button
                onClick={() => setShowBoostInfo(null)}
                className={cn(
                  "mt-6 w-full py-3.5 rounded-xl border border-black font-bold flex items-center justify-center gap-2 text-white shadow-lg",
                  showBoostInfo === "emergency" ? "bg-red-600 shadow-red-600/20 hover:bg-red-700" : "bg-amber-600 shadow-amber-600/20 hover:bg-amber-700"
                )}
              >
                Got it
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
