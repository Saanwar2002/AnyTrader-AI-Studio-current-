import {
  getEffectiveDocumentStatus,
  isDocumentExpired,
} from "./verificationComplianceHelpers.ts";
import { getEffectiveVideoVerificationStatus } from "./videoVerificationHelpers.ts";

export interface UnifiedTrustBadge {
  id:
    | "liability_insurance"
    | "trade_licence"
    | "identity_dbs"
    | "video_credentials"
    | "bank_guarantee";
  label: string;
  shortLabel: string;
  categorySpecificName: string;
  status: "approved" | "expired" | "pending" | "missing";
  statusText: string;
  expiryDate?: string | null;
  isExpired: boolean;
  /** True when the underlying document is private KYC/ID and must never be exposed publicly */
  isPrivateKyc?: boolean;
  docUrl?: string;
  docName?: string;
  policyOrRegNumber?: string;
  verifiedProvider?: string;
  autoCheckMessage?: string;
  iconName: string;
}

/**
 * Maps a trade/category to its compulsory regulatory certification requirements in the UK.
 */
export const getCategoryTradeLicenceName = (
  trades: string[] = [],
  primaryTrade?: string
): { name: string; short: string; provider: string } => {
  const allTradeStr = [...trades, primaryTrade || ""].join(" ").toLowerCase();

  if (
    allTradeStr.includes("gas") ||
    allTradeStr.includes("plumb") ||
    allTradeStr.includes("heating") ||
    allTradeStr.includes("boiler")
  ) {
    return {
      name: "Gas Safe Register ID & WaterSafe",
      short: "Gas Safe Reg",
      provider: "Gas Safe Register",
    };
  }
  if (
    allTradeStr.includes("electr") ||
    allTradeStr.includes("smart home") ||
    allTradeStr.includes("ev charger") ||
    allTradeStr.includes("solar")
  ) {
    return {
      name: "NICEIC / NAPIT EICR Certification",
      short: "NICEIC Cert",
      provider: "NICEIC / NAPIT Register",
    };
  }
  if (
    allTradeStr.includes("bak") ||
    allTradeStr.includes("cake") ||
    allTradeStr.includes("cater") ||
    allTradeStr.includes("chef") ||
    allTradeStr.includes("food")
  ) {
    return {
      name: "FSA Food Hygiene & Allergen Cert",
      short: "Food Hygiene",
      provider: "Food Standards Agency",
    };
  }
  if (
    allTradeStr.includes("child") ||
    allTradeStr.includes("babysit") ||
    allTradeStr.includes("nanny") ||
    allTradeStr.includes("care")
  ) {
    return {
      name: "Enhanced DBS & First Aid",
      short: "Enhanced DBS",
      provider: "DBS Update Service",
    };
  }
  if (
    allTradeStr.includes("pet") ||
    allTradeStr.includes("dog") ||
    allTradeStr.includes("cat") ||
    allTradeStr.includes("board")
  ) {
    return {
      name: "DEFRA Pet Boarding & Welfare License",
      short: "DEFRA Licensed",
      provider: "Local Authority / DEFRA",
    };
  }
  if (
    allTradeStr.includes("clean") ||
    allTradeStr.includes("carpet") ||
    allTradeStr.includes("tenancy")
  ) {
    return {
      name: "COSHH Health & Safety Compliance",
      short: "COSHH Safety",
      provider: "HSE Health & Safety Compliance",
    };
  }
  if (
    allTradeStr.includes("build") ||
    allTradeStr.includes("roof") ||
    allTradeStr.includes("carpen") ||
    allTradeStr.includes("joiner") ||
    allTradeStr.includes("extension")
  ) {
    return {
      name: "City & Guilds / CSCS Certification",
      short: "City & Guilds",
      provider: "Construction Skills Certification Scheme",
    };
  }
  if (
    allTradeStr.includes("auto") ||
    allTradeStr.includes("mechanic") ||
    allTradeStr.includes("vehicle") ||
    allTradeStr.includes("breakdown")
  ) {
    return {
      name: "IMI Technician & MOT Certification",
      short: "IMI Tech Cert",
      provider: "Institute of the Motor Industry",
    };
  }

  return {
    name: "Trade Qualification & Professional Licence",
    short: "Trade Licensed",
    provider: "AnyTrader Admin Verification",
  };
};

function resolveBadgeStatusFromDoc(
  docItem: any,
  now: Date
): { status: "approved" | "expired" | "pending" | "missing"; isExpired: boolean; expiryDate: string | null } {
  if (!docItem) {
    return { status: "missing", isExpired: false, expiryDate: null };
  }
  const effective = getEffectiveDocumentStatus(docItem, now);
  const expiryDate = typeof docItem.expiryDate === "string" && docItem.expiryDate.trim() ? docItem.expiryDate.trim() : null;
  if (effective === "expired") {
    return { status: "expired", isExpired: true, expiryDate };
  }
  if (effective === "approved") {
    return { status: "approved", isExpired: false, expiryDate };
  }
  if (effective === "pending") {
    return { status: "pending", isExpired: false, expiryDate };
  }
  return { status: "missing", isExpired: false, expiryDate };
}

/**
 * Evaluates the 5 unified trust checkmarks strictly from real persisted verification data.
 * Never fabricates approvals, expiry dates, registration numbers, or stock document photos,
 * and never exposes private KYC/ID document URLs to public viewers.
 */
export const getTraderUnifiedTrustBadges = (
  trader: any,
  now: Date = new Date()
): UnifiedTrustBadge[] => {
  if (!trader) return [];

  const docs = Array.isArray(trader.verificationDocs) ? trader.verificationDocs : [];
  const primaryTrade = trader.trades?.[0] || trader.recommendedCategories?.[0] || "";
  const tradeLicenceInfo = getCategoryTradeLicenceName(trader.trades || [], primaryTrade);
  const storedVerifStatus = String(trader.verificationStatus || "").trim().toLowerCase();
  const isAccountVerified = Boolean(
    trader.isVerified === true ||
      trader.verifiedTrader === true ||
      trader.verified === true ||
      ["verified", "vetted", "auditioned"].includes(storedVerifStatus)
  );

  // 1. PUBLIC LIABILITY INSURANCE
  const liabilityDoc = docs.find(
    (d: any) =>
      d?.type === "Public Liability Insurance" ||
      d?.type === "Public Liability Cover" ||
      d?.category === "insurance" ||
      String(d?.type || "").toLowerCase().includes("public liability")
  );

  let liabilityState = resolveBadgeStatusFromDoc(liabilityDoc, now);
  if (
    !liabilityDoc &&
    (trader.publicLiabilityVerified === true ||
      trader.insuranceVerified === true ||
      trader.publicLiabilityInsurance === true)
  ) {
    liabilityState = {
      status: "approved",
      isExpired: false,
      expiryDate: typeof trader.insuranceExpiry === "string" ? trader.insuranceExpiry : null,
    };
  }

  const liabilityBadge: UnifiedTrustBadge = {
    id: "liability_insurance",
    label: "Public Liability Insurance",
    shortLabel: "Public Liability",
    categorySpecificName: "UK Public Liability Insurance",
    status: liabilityState.status,
    statusText:
      liabilityState.status === "approved"
        ? "Insurance Verified"
        : liabilityState.status === "expired"
        ? "EXPIRED"
        : liabilityState.status === "pending"
        ? "Under Review"
        : "Not Verified",
    expiryDate: liabilityState.expiryDate,
    isExpired: liabilityState.isExpired,
    isPrivateKyc: true,
    docName: liabilityDoc?.fileName || undefined,
    policyOrRegNumber:
      liabilityDoc?.policyOrRegNumber ||
      liabilityDoc?.policyNumber ||
      (liabilityState.status === "approved" ? "Verified on file (redacted)" : "Not provided"),
    verifiedProvider: "AnyTrader Compliance Verification",
    autoCheckMessage:
      liabilityDoc?.autoCheck?.message ||
      (liabilityState.status === "approved"
        ? "Public Liability Insurance certificate verified by AnyTrader Admin."
        : liabilityState.status === "expired"
        ? "Public Liability certificate has expired. Renewal requested."
        : liabilityState.status === "pending"
        ? "Insurance document submitted and awaiting Admin verification."
        : "No verified Public Liability Insurance document on file yet."),
    iconName: "ShieldCheck",
  };

  // 2. CATEGORY REGULATED TRADE LICENCE
  const licenceDoc = docs.find((d: any) => {
    const t = String(d?.type || "").toLowerCase();
    return (
      d?.type === tradeLicenceInfo.name ||
      t.includes("gas safe") ||
      t.includes("niceic") ||
      t.includes("napit") ||
      t.includes("food hygiene") ||
      t.includes("defra") ||
      t.includes("cscs") ||
      t.includes("city & guilds") ||
      t.includes("part p") ||
      t.includes("oftec") ||
      t.includes("fgas") ||
      t.includes("sia") ||
      d?.category === "licence"
    );
  });

  let licenceState = resolveBadgeStatusFromDoc(licenceDoc, now);
  if (
    !licenceDoc &&
    (trader.licenseVerified === true ||
      trader.isGasSafeRegistered === true ||
      trader.isNiceicApproved === true)
  ) {
    licenceState = { status: "approved", isExpired: false, expiryDate: null };
  }

  const tradeLicenceBadge: UnifiedTrustBadge = {
    id: "trade_licence",
    label: tradeLicenceInfo.name,
    shortLabel: tradeLicenceInfo.short,
    categorySpecificName: licenceDoc?.type || tradeLicenceInfo.name,
    status: licenceState.status,
    statusText:
      licenceState.status === "approved"
        ? "Licence Verified"
        : licenceState.status === "expired"
        ? "EXPIRED"
        : licenceState.status === "pending"
        ? "Under Review"
        : "Not Verified",
    expiryDate: licenceState.expiryDate,
    isExpired: licenceState.isExpired,
    isPrivateKyc: true,
    docName: licenceDoc?.fileName || undefined,
    policyOrRegNumber:
      licenceDoc?.policyOrRegNumber ||
      licenceDoc?.regNumber ||
      (licenceState.status === "approved" ? "Verified on file" : "Not provided"),
    verifiedProvider: tradeLicenceInfo.provider,
    autoCheckMessage:
      licenceDoc?.autoCheck?.message ||
      (licenceState.status === "approved"
        ? `Trade credential verified by AnyTrader Admin (${tradeLicenceInfo.provider}).`
        : licenceState.status === "expired"
        ? "Trade certificate has expired. Renewal requested."
        : licenceState.status === "pending"
        ? "Trade certificate submitted and awaiting Admin verification."
        : "No verified trade licence uploaded for this category yet."),
    iconName: "Flame",
  };

  // 3. VERIFIED PHOTO ID (STRICTLY PRIVATE KYC — NEVER EXPOSE RAW ID URL PUBLICLY)
  const idDoc = docs.find((d: any) => {
    const t = String(d?.type || "").toLowerCase();
    return (
      d?.type === "Identity Verification (Passport/Driving License)" ||
      t.includes("passport") ||
      t.includes("driving licen") ||
      t.includes("identity") ||
      t.includes("photo id") ||
      d?.category === "identity"
    );
  });

  let idState = resolveBadgeStatusFromDoc(idDoc, now);
  if (!idDoc && (trader.idVerified === true || trader.dbsChecked === true || isAccountVerified)) {
    idState = { status: "approved", isExpired: false, expiryDate: null };
  }

  const idBadge: UnifiedTrustBadge = {
    id: "identity_dbs",
    label: "Government Photo ID",
    shortLabel: "Verified ID",
    categorySpecificName: "UK Passport / Driving Licence Identity Check",
    status: idState.status,
    statusText:
      idState.status === "approved"
        ? "ID Verified"
        : idState.status === "expired"
        ? "ID EXPIRED"
        : idState.status === "pending"
        ? "Under Review"
        : "Not Verified",
    expiryDate: idState.expiryDate,
    isExpired: idState.isExpired,
    isPrivateKyc: true,
    // NEVER populate docUrl for government photo ID to protect PII/GDPR
    docUrl: undefined,
    docName: undefined,
    policyOrRegNumber: idState.status === "approved" ? "Identity Verified (Private KYC)" : "Not verified",
    verifiedProvider: "AnyTrader Privacy-Protected KYC Review",
    autoCheckMessage:
      idState.status === "approved"
        ? "Government-issued photo ID verified by AnyTrader Admin. Original ID images are kept private under UK GDPR."
        : idState.status === "expired"
        ? "Stored identity document has expired. Renewal requested."
        : idState.status === "pending"
        ? "Identity document uploaded and queued for private Admin KYC review."
        : "No verified identity document on file yet.",
    iconName: "UserCheck",
  };

  // 4. TRADER VIDEO CREDENTIAL VERIFICATION
  const effectiveVideoStatus = getEffectiveVideoVerificationStatus(trader);
  const realVideoUrl =
    typeof trader.videoVerificationUrl === "string" && trader.videoVerificationUrl.trim()
      ? trader.videoVerificationUrl.trim()
      : typeof trader.videoUrl === "string" && trader.videoUrl.trim()
      ? trader.videoUrl.trim()
      : undefined;

  const videoStatus: "approved" | "expired" | "pending" | "missing" =
    effectiveVideoStatus === "verified"
      ? "approved"
      : effectiveVideoStatus === "pending"
      ? "pending"
      : "missing";

  const videoBadge: UnifiedTrustBadge = {
    id: "video_credentials",
    label: "Video Credential Intro",
    shortLabel: "Video Verified",
    categorySpecificName: "Tradesperson Video Credential Introduction",
    status: videoStatus,
    statusText:
      videoStatus === "approved"
        ? "Video Verified"
        : videoStatus === "pending"
        ? "Under Review"
        : effectiveVideoStatus === "rejected"
        ? "Re-upload Required"
        : "Not Uploaded",
    isExpired: false,
    isPrivateKyc: false,
    docUrl: videoStatus === "approved" ? realVideoUrl : undefined,
    docName: videoStatus === "approved" && realVideoUrl ? "Trader_Credential_Intro.mp4" : undefined,
    policyOrRegNumber: videoStatus === "approved" ? "Admin Approved" : "Not verified",
    verifiedProvider: "AnyTrader Video Verification Review",
    autoCheckMessage:
      videoStatus === "approved"
        ? "Credential introduction video reviewed and approved by AnyTrader."
        : videoStatus === "pending"
        ? "Credential video submitted and awaiting review."
        : effectiveVideoStatus === "rejected"
        ? "Previous credential video was not approved. Awaiting a fresh upload."
        : "This tradesperson has not completed video credential verification yet.",
    iconName: "Video",
  };

  // 5. ANYTRADER PLATFORM VERIFICATION & ESCROW PROTECTION
  const hasStripePayout = Boolean(
    trader.stripeConnected === true ||
      trader.stripePayoutsEnabled === true ||
      trader.stripeChargesEnabled === true
  );
  const bankStatus: "approved" | "expired" | "pending" | "missing" =
    hasStripePayout || isAccountVerified ? "approved" : storedVerifStatus === "pending" ? "pending" : "missing";

  const hasAnyExpiredDoc = docs.some((d: any) => isDocumentExpired(d, now));

  const bankBadge: UnifiedTrustBadge = {
    id: "bank_guarantee",
    label: "AnyTrader Escrow & Account Check",
    shortLabel: "Escrow Protected",
    categorySpecificName: "Verified Account & Protected Milestone Escrow",
    status: hasAnyExpiredDoc && !isAccountVerified ? "pending" : bankStatus,
    statusText:
      bankStatus === "approved"
        ? "Escrow Ready"
        : bankStatus === "pending"
        ? "Pending Check"
        : "Not Verified",
    isExpired: false,
    isPrivateKyc: true,
    policyOrRegNumber: bankStatus === "approved" ? "Milestone Escrow Active" : "Pending setup",
    verifiedProvider: "AnyTrader Milestone Protection & Stripe Connect",
    autoCheckMessage:
      bankStatus === "approved"
        ? "Eligible for AnyTrader milestone escrow protection on platform-booked jobs."
        : "Full verified escrow status activates once verification checks are complete.",
    iconName: "Building",
  };

  return [liabilityBadge, tradeLicenceBadge, idBadge, videoBadge, bankBadge];
};
