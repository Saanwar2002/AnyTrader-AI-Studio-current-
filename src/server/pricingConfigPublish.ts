/**
 * Atomic Versioned Pricing & Commission Configuration Publisher (AT-ADMIN-CONFIG-01)
 *
 * Ensures platform_config/global, platform_config/global_tiers, an immutable
 * platform_config_versions/{version} audit snapshot, and admin_audit_logs
 * are published inside a single atomic Firestore transaction.
 */

import { BadRequestError } from "./httpErrors.ts";
import {
  DEFAULT_ANYTRADER_COMMISSION_CAP_GBP,
  invalidateDynamicConfigCache,
} from "./pricingCatalog.ts";
import { invalidateAiBudgetCache } from "./aiBudgetGuard.ts";
import { resolveFlexiPayMode, type FlexiPayMode } from "../lib/marketplaceContracts.ts";
import {
  extractTransportTier,
  resolveLiveDriverPricingConfig,
} from "../lib/driverPricingAndBookkeeping.ts";
import {
  normalizeMonetizationMode,
  sanitizeLaunchGrowthConfig,
  DEFAULT_FULL_BETA_CONFIG,
  DEFAULT_LAUNCH_GROWTH_CONFIG,
  type MonetizationMode,
  type LaunchGrowthConfig,
} from "../lib/monetizationMode.ts";
import {
  DEFAULT_LOCATION_MAX_DISTANCE_MILES,
  MAX_LOCATION_MAX_DISTANCE_MILES,
  MIN_LOCATION_MAX_DISTANCE_MILES,
  resolveLaunchPostcodePolicy,
  sanitizeAllowedPostcodesList,
} from "../lib/launchPostcodePolicy.ts";
import {
  MAX_DIRECT_EMERGENCY_MONTHLY_LIMIT,
  MAX_FREE_MONTHLY_EMERGENCY_LIMIT,
  resolveDirectEmergencyMonthlyLimit,
  resolveEmergencyRequiresPaidUpgrade,
  resolveFreeMonthlyEmergencyLimit,
} from "../lib/emergencyAllowance.ts";
import {
  resolveEmergencyBoostDurationHours,
  resolveEmergencyBoostExtraRadiusMiles,
  resolveEmergencyBoostMaxRecipients,
  resolveEmergencyBoostPriceGbp,
  resolveInstantMatchPriceGbp,
} from "../lib/paidAddonPricing.ts";

export interface PublishPricingConfigInput {
  db: any;
  adminUid: string;
  adminEmail?: string;
  tempConfig: Record<string, any>;
  feeTiers?: any[];
  businessTiers?: any[];
  paidAddons?: Record<string, any>;
  commissionCapGbp?: number;
  globalTiersProviderModels?: Record<string, any>;
}

export interface PublishPricingConfigResult {
  success: boolean;
  configVersion: number;
  publishedAt: string;
  publishedBy: string;
  commissionCapGbp: number;
  flexiPayMode: FlexiPayMode;
  monetizationMode: MonetizationMode;
  paywallEnabled: boolean;
  launchGrowthConfig: LaunchGrowthConfig;
}

function normalizeTraderTierKey(name: unknown): string {
  const raw = String(name || "").trim().toLowerCase();
  if (!raw || raw.includes("free") || raw.includes("payg") || raw.includes("explorer")) return "payg";
  if (raw.includes("silver") || raw.includes("pro")) return "pro";
  if (raw.includes("gold") || raw.includes("premium") || raw.includes("elite")) return "premium";
  if (raw.includes("platinum") || raw.includes("enterprise")) return "platinum";
  return raw.replace(/[^a-z0-9_]+/g, "_");
}

function assertFiniteNonNegative(value: unknown, field: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new BadRequestError(`Invalid configuration value for '${field}': must be a finite non-negative number.`);
  }
  return num;
}

export async function publishPlatformPricingConfigAtomic(
  input: PublishPricingConfigInput
): Promise<PublishPricingConfigResult> {
  const { db, adminUid, adminEmail, tempConfig, feeTiers, businessTiers, paidAddons } = input;

  if (!db) {
    throw new BadRequestError("Database service unavailable");
  }
  if (!tempConfig || typeof tempConfig !== "object" || Array.isArray(tempConfig)) {
    throw new BadRequestError("Valid tempConfig object is required");
  }

  const hasExplicitFeeTiers = Array.isArray(feeTiers)
    ? true
    : Array.isArray(tempConfig.feeTiers);
  const inputFeeTiers = Array.isArray(feeTiers)
    ? feeTiers
    : Array.isArray(tempConfig.feeTiers)
      ? tempConfig.feeTiers
      : [];

  const hasExplicitBusinessTiers = Array.isArray(businessTiers)
    ? true
    : Array.isArray(tempConfig.businessTiers);
  const inputBusinessTiers = Array.isArray(businessTiers)
    ? businessTiers
    : Array.isArray(tempConfig.businessTiers)
      ? tempConfig.businessTiers
      : [];

  const hasExplicitPaidAddons = Boolean(
    (paidAddons && typeof paidAddons === "object" && !Array.isArray(paidAddons)) ||
    (tempConfig.paidAddons && typeof tempConfig.paidAddons === "object" && !Array.isArray(tempConfig.paidAddons))
  );
  const inputPaidAddons =
    (paidAddons && typeof paidAddons === "object" && !Array.isArray(paidAddons)
      ? paidAddons
      : tempConfig.paidAddons && typeof tempConfig.paidAddons === "object" && !Array.isArray(tempConfig.paidAddons)
        ? tempConfig.paidAddons
        : null);

  // Validate optional globalTiersProviderModels patch (e.g. from AdminTierManager)
  const sanitizedProviderModelsPatch: Record<string, any> = {};
  if (input.globalTiersProviderModels && typeof input.globalTiersProviderModels === "object") {
    for (const [modelKey, modelVal] of Object.entries(input.globalTiersProviderModels)) {
      if (!modelVal || typeof modelVal !== "object") continue;
      const modelCopy: Record<string, any> = { ...modelVal };
      if (modelCopy.commissionCapGbp !== undefined) {
        modelCopy.commissionCapGbp = assertFiniteNonNegative(
          modelCopy.commissionCapGbp,
          `globalTiersProviderModels.${modelKey}.commissionCapGbp`
        );
      }
      if (modelCopy.driverBookkeepingAnnualPriceGbp !== undefined) {
        modelCopy.driverBookkeepingAnnualPriceGbp = assertFiniteNonNegative(
          modelCopy.driverBookkeepingAnnualPriceGbp,
          `globalTiersProviderModels.${modelKey}.driverBookkeepingAnnualPriceGbp`
        );
      }
      if (modelCopy.tiers && typeof modelCopy.tiers === "object") {
        const validatedTiers: Record<string, any> = {};
        for (const [tierKey, tierCfg] of Object.entries<any>(modelCopy.tiers)) {
          if (!tierCfg || typeof tierCfg !== "object") continue;
          const price = assertFiniteNonNegative(
            tierCfg.price ?? 0,
            `globalTiersProviderModels.${modelKey}.tiers.${tierKey}.price`
          );
          const commission = assertFiniteNonNegative(
            tierCfg.commission ?? 0,
            `globalTiersProviderModels.${modelKey}.tiers.${tierKey}.commission`
          );
          if (commission > 1) {
            throw new BadRequestError(
              `Invalid decimal commission rate for '${modelKey}.${tierKey}': must be between 0 and 1.`
            );
          }
          validatedTiers[tierKey] = {
            ...tierCfg,
            price,
            commission,
          };
        }
        modelCopy.tiers = validatedTiers;
      }
      sanitizedProviderModelsPatch[modelKey] = modelCopy;
    }
  }

  const explicitCapInput =
    input.commissionCapGbp !== undefined
      ? input.commissionCapGbp
      : tempConfig.commissionCapGbp;
  const validatedExplicitCap =
    explicitCapInput !== undefined && explicitCapInput !== null && explicitCapInput !== ""
      ? assertFiniteNonNegative(explicitCapInput, "commissionCapGbp")
      : null;

  // Validate tiers before entering transaction
  const mappedOneOffTiers: Record<string, any> = {};
  for (const ft of inputFeeTiers) {
    if (!ft || typeof ft !== "object") {
      throw new BadRequestError("Each fee tier must be an object.");
    }
    const price = assertFiniteNonNegative(ft.price ?? 0, `feeTiers[${ft.name || "tier"}].price`);
    const rawCommission = assertFiniteNonNegative(ft.commission ?? 0, `feeTiers[${ft.name || "tier"}].commission`);
    if (rawCommission > 100) {
      throw new BadRequestError(`Invalid commission rate for '${ft.name}': cannot exceed 100%.`);
    }
    // feeTiers[].commission from Admin UI is ALWAYS a percentage (0..100, e.g. 5, 3.5, 1, 0.5, 0).
    // Always divide by 100 so promotional <= 1% rates (e.g. 1% or 0.5%) map to 0.01 / 0.005 instead of 100% / 50%.
    const normalizedCommission = Math.round((rawCommission / 100) * 1000000) / 1000000;
    const canonical = normalizeTraderTierKey(ft.name);

    mappedOneOffTiers[canonical] = {
      price,
      commission: normalizedCommission,
      maxQuotes: Number(ft.maxQuotes) || 9999,
      maxAcceptedQuotes: Number(ft.maxAcceptedQuotes) || 9999,
      leadFee: assertFiniteNonNegative(ft.leadFee ?? 0, `feeTiers[${ft.name || "tier"}].leadFee`),
      description: String(ft.description || ""),
      features: Array.isArray(ft.features) ? ft.features : ft.description ? [String(ft.description)] : [],
    };
  }

  for (const bt of inputBusinessTiers) {
    if (!bt || typeof bt !== "object") continue;
    assertFiniteNonNegative(bt.price ?? 0, `businessTiers[${bt.name || "tier"}].price`);
    const comm = assertFiniteNonNegative(bt.commission ?? 0, `businessTiers[${bt.name || "tier"}].commission`);
    if (comm > 100) {
      throw new BadRequestError(`Invalid business tier commission for '${bt.name}': cannot exceed 100%.`);
    }
  }

  const nowIso = new Date().toISOString();
  let publishedVersion = 1;
  let resolvedCommissionCapGbp = validatedExplicitCap ?? DEFAULT_ANYTRADER_COMMISSION_CAP_GBP;
  let resolvedFlexiPayMode: FlexiPayMode = "coming_soon";
  let resolvedMonetizationMode: MonetizationMode = "live";
  let resolvedPaywallEnabled = true;
  let resolvedLaunchGrowthConfig: LaunchGrowthConfig = DEFAULT_LAUNCH_GROWTH_CONFIG;

  await db.runTransaction(async (tx: any) => {
    const globalRef = db.collection("platform_config").doc("global");
    const globalTiersRef = db.collection("platform_config").doc("global_tiers");
    const ridesRef = db.collection("platform_config").doc("rides");
    const hasTransportPatch = Boolean(sanitizedProviderModelsPatch.on_demand_transport);

    const [globalSnap, globalTiersSnap, ridesSnap] = await Promise.all([
      tx.get(globalRef),
      tx.get(globalTiersRef),
      hasTransportPatch ? tx.get(ridesRef) : Promise.resolve(null),
    ]);

    const currentGlobal =
      (typeof globalSnap?.exists === "function" ? globalSnap.exists() : Boolean(globalSnap?.exists))
        ? (typeof globalSnap.data === "function" ? globalSnap.data() : globalSnap.data) || {}
        : {};
    const currentTiers =
      (typeof globalTiersSnap?.exists === "function" ? globalTiersSnap.exists() : Boolean(globalTiersSnap?.exists))
        ? (typeof globalTiersSnap.data === "function" ? globalTiersSnap.data() : globalTiersSnap.data) || { providerModels: {} }
        : { providerModels: {} };

    const prevVersion = Math.max(
      Number(currentGlobal.configVersion || 0) || 0,
      Number(currentTiers.configVersion || 0) || 0
    );
    publishedVersion = prevVersion + 1;

    if (validatedExplicitCap !== null) {
      resolvedCommissionCapGbp = validatedExplicitCap;
    } else {
      const existingCap =
        currentTiers.providerModels?.one_off_trades?.commissionCapGbp ??
        currentTiers.commissionCapGbp ??
        currentGlobal.commissionCapGbp;
      const parsedExisting = existingCap === undefined || existingCap === null ? NaN : Number(existingCap);
      resolvedCommissionCapGbp =
        Number.isFinite(parsedExisting) && parsedExisting >= 0
          ? parsedExisting
          : DEFAULT_ANYTRADER_COMMISSION_CAP_GBP;
    }

    const rawGraceDays = tempConfig.documentGracePeriodDays;
    const resolvedGraceDays =
      rawGraceDays !== undefined && rawGraceDays !== null && rawGraceDays !== ""
        ? Math.floor(assertFiniteNonNegative(rawGraceDays, "documentGracePeriodDays"))
        : Number.isFinite(Number(currentGlobal.documentGracePeriodDays))
          ? Math.floor(Number(currentGlobal.documentGracePeriodDays))
          : 14;
    const resolvedEnforceGrace =
      typeof tempConfig.enforceDocumentGracePeriod === "boolean"
        ? tempConfig.enforceDocumentGracePeriod
        : typeof currentGlobal.enforceDocumentGracePeriod === "boolean"
          ? currentGlobal.enforceDocumentGracePeriod
          : true;
    const rawProvisionalMaxQuotes = tempConfig.provisionalMaxQuotes;
    const resolvedProvisionalMaxQuotes =
      rawProvisionalMaxQuotes !== undefined && rawProvisionalMaxQuotes !== null && rawProvisionalMaxQuotes !== ""
        ? Math.floor(assertFiniteNonNegative(rawProvisionalMaxQuotes, "provisionalMaxQuotes"))
        : Number.isFinite(Number(currentGlobal.provisionalMaxQuotes))
          ? Math.floor(Number(currentGlobal.provisionalMaxQuotes))
          : 5;

    const resolvedEmergencyRequiresPaidUpgrade =
      typeof tempConfig.emergencyRequiresPaidUpgrade === "boolean"
        ? tempConfig.emergencyRequiresPaidUpgrade
        : resolveEmergencyRequiresPaidUpgrade(currentGlobal);

    const rawDirectEmergencyLimit = tempConfig.directEmergencyMonthlyLimit;
    if (
      rawDirectEmergencyLimit !== undefined &&
      rawDirectEmergencyLimit !== null &&
      rawDirectEmergencyLimit !== ""
    ) {
      const parsedDirectLimit = assertFiniteNonNegative(
        rawDirectEmergencyLimit,
        "directEmergencyMonthlyLimit"
      );
      if (parsedDirectLimit > MAX_DIRECT_EMERGENCY_MONTHLY_LIMIT) {
        throw new BadRequestError(
          `Invalid configuration value for 'directEmergencyMonthlyLimit': cannot exceed ${MAX_DIRECT_EMERGENCY_MONTHLY_LIMIT}.`
        );
      }
    }
    const resolvedDirectEmergencyMonthlyLimit =
      rawDirectEmergencyLimit !== undefined &&
      rawDirectEmergencyLimit !== null &&
      rawDirectEmergencyLimit !== ""
        ? resolveDirectEmergencyMonthlyLimit({ directEmergencyMonthlyLimit: rawDirectEmergencyLimit })
        : resolveDirectEmergencyMonthlyLimit(currentGlobal);

    const rawFreeMonthlyEmergencyLimit = tempConfig.freeMonthlyEmergencyLimit;
    if (
      rawFreeMonthlyEmergencyLimit !== undefined &&
      rawFreeMonthlyEmergencyLimit !== null &&
      rawFreeMonthlyEmergencyLimit !== ""
    ) {
      const parsedEmergLimit = assertFiniteNonNegative(
        rawFreeMonthlyEmergencyLimit,
        "freeMonthlyEmergencyLimit"
      );
      if (parsedEmergLimit > MAX_FREE_MONTHLY_EMERGENCY_LIMIT) {
        throw new BadRequestError(
          `Invalid configuration value for 'freeMonthlyEmergencyLimit': cannot exceed ${MAX_FREE_MONTHLY_EMERGENCY_LIMIT}.`
        );
      }
    }
    const resolvedFreeMonthlyEmergencyLimit =
      rawFreeMonthlyEmergencyLimit !== undefined &&
      rawFreeMonthlyEmergencyLimit !== null &&
      rawFreeMonthlyEmergencyLimit !== ""
        ? resolveFreeMonthlyEmergencyLimit({ freeMonthlyEmergencyLimit: rawFreeMonthlyEmergencyLimit })
        : resolveFreeMonthlyEmergencyLimit(currentGlobal);

    const rawFlexiPayMode = tempConfig.flexiPayMode;
    if (
      rawFlexiPayMode !== undefined &&
      rawFlexiPayMode !== null &&
      !["off", "coming_soon", "live"].includes(String(rawFlexiPayMode).trim().toLowerCase())
    ) {
      throw new BadRequestError("Invalid configuration value for 'flexiPayMode': must be 'off', 'coming_soon', or 'live'.");
    }
    resolvedFlexiPayMode =
      rawFlexiPayMode !== undefined && rawFlexiPayMode !== null
        ? resolveFlexiPayMode({ flexiPayMode: rawFlexiPayMode })
        : resolveFlexiPayMode(currentGlobal);

    const finalFeeTiers = hasExplicitFeeTiers
      ? inputFeeTiers
      : Array.isArray(currentGlobal.feeTiers)
        ? currentGlobal.feeTiers
        : [];
    const finalBusinessTiers = hasExplicitBusinessTiers
      ? inputBusinessTiers
      : Array.isArray(currentGlobal.businessTiers)
        ? currentGlobal.businessTiers
        : [];
    const mergedRawPaidAddons: Record<string, any> = hasExplicitPaidAddons
      ? { ...(currentGlobal.paidAddons || {}), ...(inputPaidAddons || {}) }
      : (currentGlobal.paidAddons && typeof currentGlobal.paidAddons === "object"
        ? { ...currentGlobal.paidAddons }
        : {});

    // Validate & normalize Emergency Boost and Instant Match paid add-ons
    if (mergedRawPaidAddons.emergencyBoost && typeof mergedRawPaidAddons.emergencyBoost === "object") {
      const eb = { ...mergedRawPaidAddons.emergencyBoost };
      if (eb.price !== undefined && eb.price !== null && eb.price !== "") {
        const p = assertFiniteNonNegative(eb.price, "paidAddons.emergencyBoost.price");
        if (p < 0.5 || p > 500) {
          throw new BadRequestError("Emergency Boost price must be between £0.50 and £500.00.");
        }
        eb.price = Math.round(p * 100) / 100;
      }
      if (eb.durationHours !== undefined && eb.durationHours !== null && eb.durationHours !== "") {
        const hrs = assertFiniteNonNegative(eb.durationHours, "paidAddons.emergencyBoost.durationHours");
        if (hrs < 1 || hrs > 24) {
          throw new BadRequestError("Emergency Boost duration must be between 1 and 24 hours.");
        }
        eb.durationHours = Math.floor(hrs);
      }
      if (eb.maxRecipients !== undefined && eb.maxRecipients !== null && eb.maxRecipients !== "") {
        const rec = assertFiniteNonNegative(eb.maxRecipients, "paidAddons.emergencyBoost.maxRecipients");
        if (rec < 5 || rec > 100) {
          throw new BadRequestError("Emergency Boost max recipients must be between 5 and 100.");
        }
        eb.maxRecipients = Math.floor(rec);
      }
      if (eb.extraRadiusMiles !== undefined && eb.extraRadiusMiles !== null && eb.extraRadiusMiles !== "") {
        const rad = assertFiniteNonNegative(eb.extraRadiusMiles, "paidAddons.emergencyBoost.extraRadiusMiles");
        if (rad > 50) {
          throw new BadRequestError("Emergency Boost extra radius cannot exceed 50 miles.");
        }
        eb.extraRadiusMiles = Math.floor(rad);
      }
      mergedRawPaidAddons.emergencyBoost = {
        ...eb,
        enabled: eb.enabled !== false,
        durationHours: resolveEmergencyBoostDurationHours({ paidAddons: { emergencyBoost: eb } }),
        maxRecipients: resolveEmergencyBoostMaxRecipients({ paidAddons: { emergencyBoost: eb } }),
        extraRadiusMiles: resolveEmergencyBoostExtraRadiusMiles({ paidAddons: { emergencyBoost: eb } }),
      };
    }

    if (mergedRawPaidAddons.instantMatch && typeof mergedRawPaidAddons.instantMatch === "object") {
      const im = { ...mergedRawPaidAddons.instantMatch };
      if (im.price !== undefined && im.price !== null && im.price !== "") {
        const p = assertFiniteNonNegative(im.price, "paidAddons.instantMatch.price");
        if (p < 0.5 || p > 500) {
          throw new BadRequestError("Instant Match price must be between £0.50 and £500.00.");
        }
        im.price = Math.round(p * 100) / 100;
      }
      if (im.slaMinutes !== undefined && im.slaMinutes !== null && im.slaMinutes !== "") {
        const sla = assertFiniteNonNegative(im.slaMinutes, "paidAddons.instantMatch.slaMinutes");
        if (sla < 1 || sla > 120) {
          throw new BadRequestError("Instant Match SLA window must be between 1 and 120 minutes.");
        }
        im.slaMinutes = Math.floor(sla);
      }
      mergedRawPaidAddons.instantMatch = {
        ...im,
        enabled: im.enabled !== false,
      };
    }

    const finalPaidAddons = mergedRawPaidAddons;
    const resolvedEmergencyBoostFeeGbp = resolveEmergencyBoostPriceGbp({
      paidAddons: finalPaidAddons,
      emergencyBoostFee: tempConfig.emergencyBoostFee ?? currentGlobal.emergencyBoostFee,
    });
    const resolvedInstantMatchFeeGbp = resolveInstantMatchPriceGbp({
      paidAddons: finalPaidAddons,
      instantMatchFee: tempConfig.instantMatchFee ?? currentGlobal.instantMatchFee,
    });

    const rawMonetizationMode = tempConfig.monetizationMode;
    if (
      rawMonetizationMode !== undefined &&
      rawMonetizationMode !== null &&
      !["launch_growth", "full_beta", "live"].includes(String(rawMonetizationMode).trim().toLowerCase())
    ) {
      throw new BadRequestError(
        "Invalid configuration value for 'monetizationMode': must be 'launch_growth', 'full_beta', or 'live'."
      );
    }
    const candidatePaywallEnabled =
      typeof tempConfig.paywallEnabled === "boolean"
        ? tempConfig.paywallEnabled
        : currentGlobal.paywallEnabled;
    resolvedMonetizationMode = normalizeMonetizationMode(
      rawMonetizationMode !== undefined && rawMonetizationMode !== null
        ? rawMonetizationMode
        : typeof tempConfig.paywallEnabled === "boolean"
          ? tempConfig.paywallEnabled
            ? "live"
            : currentGlobal.monetizationMode === "launch_growth"
              ? "launch_growth"
              : "full_beta"
          : currentGlobal.monetizationMode,
      candidatePaywallEnabled
    );
    resolvedPaywallEnabled = resolvedMonetizationMode === "live";

    const modeDefaults =
      resolvedMonetizationMode === "full_beta"
        ? DEFAULT_FULL_BETA_CONFIG
        : DEFAULT_LAUNCH_GROWTH_CONFIG;
    const mergedRawLaunchConfig = {
      ...(currentGlobal.launchGrowthConfig && typeof currentGlobal.launchGrowthConfig === "object"
        ? currentGlobal.launchGrowthConfig
        : {}),
      ...(tempConfig.launchGrowthConfig && typeof tempConfig.launchGrowthConfig === "object"
        ? tempConfig.launchGrowthConfig
        : {}),
    };
    resolvedLaunchGrowthConfig = sanitizeLaunchGrowthConfig(mergedRawLaunchConfig, modeDefaults);

    // Sanitize & validate Regional Launch Postcode Controls (prevents invalid tokens or accidental empty-list lockout)
    const incomingAllowedRaw =
      tempConfig.allowedPostcodes !== undefined
        ? tempConfig.allowedPostcodes
        : currentGlobal.allowedPostcodes;
    const { validRules: sanitizedAllowedPostcodes, invalidRules } =
      sanitizeAllowedPostcodesList(incomingAllowedRaw);
    if (tempConfig.allowedPostcodes !== undefined && invalidRules.length > 0) {
      throw new BadRequestError(
        `Invalid UK postcode rule(s): ${invalidRules.slice(0, 5).join(", ")}. Use UK areas (e.g. HD, B), districts (e.g. HD6, SW1A), sectors (e.g. HD6 4), or full postcodes (e.g. HD6 4TF).`
      );
    }

    const mergedPostcodeCandidate = {
      ...currentGlobal,
      ...tempConfig,
      allowedPostcodes: sanitizedAllowedPostcodes,
    };
    const resolvedPostcodePolicy = resolveLaunchPostcodePolicy(mergedPostcodeCandidate);
    if (resolvedPostcodePolicy.enabled && resolvedPostcodePolicy.allowedPostcodes.length === 0) {
      throw new BadRequestError(
        "At least one valid UK postcode area or district is required before enabling Regional Postcode Restrictions."
      );
    }
    if (tempConfig.locationMaxDistanceMiles !== undefined && tempConfig.locationMaxDistanceMiles !== "") {
      const dist = Number(tempConfig.locationMaxDistanceMiles);
      if (
        !Number.isFinite(dist) ||
        dist < MIN_LOCATION_MAX_DISTANCE_MILES ||
        dist > MAX_LOCATION_MAX_DISTANCE_MILES
      ) {
        throw new BadRequestError(
          `Location verification radius must be between ${MIN_LOCATION_MAX_DISTANCE_MILES} and ${MAX_LOCATION_MAX_DISTANCE_MILES} miles.`
        );
      }
    }

    // Merge currentGlobal FIRST so partial publishes (e.g. Launch Controls or FlexiPay toggles)
    // NEVER wipe out existing maintenanceMode, taxiPortalMode, feeTiers, businessTiers, or paidAddons.
    const nextGlobalPayload = {
      ...currentGlobal,
      ...tempConfig,
      onboardingRestrictionsEnabled: resolvedPostcodePolicy.enabled,
      restrictProfileCreation: resolvedPostcodePolicy.restrictProfileCreation,
      restrictJobPosting: resolvedPostcodePolicy.restrictJobPosting,
      restrictHomeownerSignup: resolvedPostcodePolicy.restrictHomeownerSignup,
      restrictTraderSignup: resolvedPostcodePolicy.restrictTraderSignup,
      restrictBusinessSignup: resolvedPostcodePolicy.restrictBusinessSignup,
      restrictDriverSignup: resolvedPostcodePolicy.restrictDriverSignup,
      requireLocationCrossCheck: resolvedPostcodePolicy.requireLocationCrossCheck,
      locationMaxDistanceMiles:
        resolvedPostcodePolicy.locationMaxDistanceMiles || DEFAULT_LOCATION_MAX_DISTANCE_MILES,
      allowedPostcodes: resolvedPostcodePolicy.allowedPostcodes,
      restrictedAreaMessage: resolvedPostcodePolicy.restrictedAreaMessage,
      monetizationMode: resolvedMonetizationMode,
      paywallEnabled: resolvedPaywallEnabled,
      launchGrowthConfig: resolvedLaunchGrowthConfig,
      feeTiers: finalFeeTiers,
      businessTiers: finalBusinessTiers,
      paidAddons: finalPaidAddons,
      emergencyBoostFee: resolvedEmergencyBoostFeeGbp,
      instantMatchFee: resolvedInstantMatchFeeGbp,
      commissionCapGbp: resolvedCommissionCapGbp,
      documentGracePeriodDays: resolvedGraceDays,
      enforceDocumentGracePeriod: resolvedEnforceGrace,
      provisionalMaxQuotes: resolvedProvisionalMaxQuotes,
      emergencyRequiresPaidUpgrade: resolvedEmergencyRequiresPaidUpgrade,
      directEmergencyMonthlyLimit: resolvedDirectEmergencyMonthlyLimit,
      freeMonthlyEmergencyLimit: resolvedFreeMonthlyEmergencyLimit,
      flexiPayMode: resolvedFlexiPayMode,
      configVersion: publishedVersion,
      updatedAt: nowIso,
      updatedBy: adminUid,
    };

    const mergedProviderModels: Record<string, any> = {
      ...(currentTiers.providerModels || {}),
      ...sanitizedProviderModelsPatch,
    };
    const existingOneOff = mergedProviderModels.one_off_trades || currentTiers.providerModels?.one_off_trades || {};
    mergedProviderModels.one_off_trades = {
      ...existingOneOff,
      commissionCapGbp: resolvedCommissionCapGbp,
      tiers: {
        ...(currentTiers.providerModels?.one_off_trades?.tiers || {}),
        ...(sanitizedProviderModelsPatch.one_off_trades?.tiers || {}),
        ...mappedOneOffTiers,
      },
    };

    const nextGlobalTiersPayload = {
      ...currentTiers,
      commissionCapGbp: resolvedCommissionCapGbp,
      configVersion: publishedVersion,
      updatedAt: nowIso,
      updatedBy: adminUid,
      providerModels: mergedProviderModels,
    };

    const versionRef = db.collection("platform_config_versions").doc(`v${publishedVersion}`);
    const auditRef = db.collection("admin_audit_logs").doc(`config_publish_v${publishedVersion}_${Date.now()}`);

    tx.set(globalRef, nextGlobalPayload);
    tx.set(globalTiersRef, nextGlobalTiersPayload, { merge: true });

    // Atomically sync AnyRoller platform_config/rides whenever on_demand_transport is published
    if (hasTransportPatch) {
      const currentRides =
        ridesSnap && (typeof ridesSnap.exists === "function" ? ridesSnap.exists() : Boolean(ridesSnap.exists))
          ? (typeof ridesSnap.data === "function" ? ridesSnap.data() : ridesSnap.data) || {}
          : {};
      const resolvedDriverCfg = resolveLiveDriverPricingConfig(currentRides, nextGlobalTiersPayload);
      const patchedStd = extractTransportTier(nextGlobalTiersPayload, "standard");
      const patchedGold = extractTransportTier(nextGlobalTiersPayload, "gold");

      const nextRidesPatch: Record<string, any> = {
        ...currentRides,
        commissionRate:
          patchedStd?.commission !== undefined
            ? Number(patchedStd.commission)
            : resolvedDriverCfg.standardCommissionRate,
        goldCommissionRate:
          patchedGold?.commission !== undefined
            ? Number(patchedGold.commission)
            : resolvedDriverCfg.goldCommissionRate,
        goldMonthlyPriceGbp:
          patchedGold?.price !== undefined
            ? Number(patchedGold.price)
            : resolvedDriverCfg.goldMonthlyPriceGbp,
        driverBookkeepingAnnualPriceGbp:
          sanitizedProviderModelsPatch.on_demand_transport?.driverBookkeepingAnnualPriceGbp !== undefined
            ? Number(sanitizedProviderModelsPatch.on_demand_transport.driverBookkeepingAnnualPriceGbp)
            : resolvedDriverCfg.driverBookkeepingAnnualPriceGbp,
        ...(patchedStd?.fixedTripFee !== undefined ? { fixedTripFee: Number(patchedStd.fixedTripFee) } : {}),
        ...(patchedGold?.fixedTripFee !== undefined ? { goldFixedTripFee: Number(patchedGold.fixedTripFee) } : {}),
        configVersion: publishedVersion,
        updatedAt: nowIso,
        updatedBy: adminUid,
      };
      tx.set(ridesRef, nextRidesPatch, { merge: true });
    }
    tx.set(versionRef, {
      version: publishedVersion,
      publishedAt: nowIso,
      publishedBy: adminUid,
      publishedByEmail: adminEmail || null,
      feeTiersCount: finalFeeTiers.length,
      businessTiersCount: finalBusinessTiers.length,
      commissionCapGbp: resolvedCommissionCapGbp,
      globalSnapshot: nextGlobalPayload,
      globalTiersSnapshot: nextGlobalTiersPayload,
    });
    tx.set(auditRef, {
      action: "update_settings",
      targetId: "global",
      targetType: "config",
      details: `Atomically published platform pricing config v${publishedVersion} across global and global_tiers (cap £${resolvedCommissionCapGbp})`,
      configVersion: publishedVersion,
      adminId: adminUid,
      adminEmail: adminEmail || null,
      timestamp: nowIso,
    });
  });

  invalidateDynamicConfigCache(db);
  invalidateAiBudgetCache();

  return {
    success: true,
    configVersion: publishedVersion,
    publishedAt: nowIso,
    publishedBy: adminUid,
    commissionCapGbp: resolvedCommissionCapGbp,
    flexiPayMode: resolvedFlexiPayMode,
    monetizationMode: resolvedMonetizationMode,
    paywallEnabled: resolvedPaywallEnabled,
    launchGrowthConfig: resolvedLaunchGrowthConfig,
  };
}
