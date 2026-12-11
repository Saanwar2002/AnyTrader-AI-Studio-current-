/**
 * AnyTrader V8.4 — Periodic Amber Zone Opt-In Campaign & Real-Time Perk Delivery Engine
 *
 * Design & UK GDPR Safeguards:
 * - Green Zone aggregated statistics run automatically without onboarding friction.
 * - Amber Zone record-level external training requires explicit, freely-given opt-in via a
 *   non-coercive periodic in-app dialog (default: once every 90 days / 3 months).
 * - Hard 3-Decline Permanent Stop: After declining `maxPromptDeclines` times (default: 3),
 *   or clicking "Never ask again", `promptPermanentlySuppressed` is set to `true` and the
 *   user is NEVER prompted again.
 * - Admin-Configurable Real-Time Role Perks: Admin selects live perks tailored to Homeowners
 *   vs. Tradespeople/Businesses, applied immediately server-side on first opt-in.
 * - Anti-Perk-Farming Guard: Each account can claim its opt-in perk strictly ONCE (`amberPerkClaimedAt`),
 *   preventing repeated opt-out / re-opt-in loops to farm credits or visibility boosts.
 */

import * as admin from 'firebase-admin';
import {
  buildAccountConsentDocId,
  getAccountAiConsent,
  updateAccountAiConsent,
} from './piiRedactionAndExport';

export type HomeownerAmberPerkId =
  | 'emergency_boost_credit'
  | 'instant_match_credit'
  | 'property_intel_pass_30d';

export type TraderAmberPerkId =
  | 'profile_visibility_boost_14d'
  | 'bonus_quote_credits_5'
  | 'priority_offers_trial_7d';

export type AmberPerkId = HomeownerAmberPerkId | TraderAmberPerkId;

export interface AmberPerkDefinition {
  id: AmberPerkId;
  audience: 'homeowner' | 'trader';
  title: string;
  badgeText: string;
  description: string;
  valueLabel: string;
}

export const HOMEOWNER_AMBER_PERKS: Record<HomeownerAmberPerkId, AmberPerkDefinition> = {
  emergency_boost_credit: {
    id: 'emergency_boost_credit',
    audience: 'homeowner',
    title: '1 Free Emergency Boost Credit',
    badgeText: '£5 Value • Instant Credit',
    description:
      'Get priority rapid-dispatch visibility on your next urgent home repair at no extra cost.',
    valueLabel: '£5.00 credit',
  },
  instant_match_credit: {
    id: 'instant_match_credit',
    audience: 'homeowner',
    title: '2 Free Instant Match Credits',
    badgeText: '£5.98 Value • Instant Credit',
    description:
      'Unlock live instant-dispatch matching to top local verified tradespeople on your next 2 jobs.',
    valueLabel: '£5.98 credit',
  },
  property_intel_pass_30d: {
    id: 'property_intel_pass_30d',
    audience: 'homeowner',
    title: '30-Day Property Risk & Maintenance Pass',
    badgeText: '30-Day Free Unlock',
    description:
      'Unlock AI predictive maintenance forecasts and 5-year repair cost analytics inside your Property Passport.',
    valueLabel: '30-day pass',
  },
};

export const TRADER_AMBER_PERKS: Record<TraderAmberPerkId, AmberPerkDefinition> = {
  profile_visibility_boost_14d: {
    id: 'profile_visibility_boost_14d',
    audience: 'trader',
    title: '14-Day Search & Match Priority Boost',
    badgeText: '14 Days Live Immediately',
    description:
      'Boost your verified profile higher in homeowner search results and job matching scores for 14 days.',
    valueLabel: '14-day boost',
  },
  bonus_quote_credits_5: {
    id: 'bonus_quote_credits_5',
    audience: 'trader',
    title: '5 Bonus Quote Credits',
    badgeText: '5 Extra Quotes • Instant',
    description:
      'Receive 5 extra monthly quote credits immediately so you can bid on more local jobs.',
    valueLabel: '5 quote credits',
  },
  priority_offers_trial_7d: {
    id: 'priority_offers_trial_7d',
    audience: 'trader',
    title: '7-Day Priority Offers Early-Access Trial',
    badgeText: '7-Day Early Access',
    description:
      'See newly posted matching jobs before standard feeds for 7 days to win more first-mover quotes.',
    valueLabel: '7-day trial',
  },
};

export interface AmberOptInCampaignConfig {
  enabled: boolean;
  promptIntervalDays: number; // Default 90 (every 3 months)
  maxPromptDeclines: number; // Default 3 (never ask again after 3 declines)
  homeownerPerkId: HomeownerAmberPerkId;
  traderPerkId: TraderAmberPerkId;
  customHeadline?: string;
  customSubtext?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface UserAmberPromptState {
  promptDeclineCount: number;
  promptPermanentlySuppressed: boolean;
  lastPromptedAt?: string;
  lastAction?: 'accepted' | 'declined' | 'never_ask';
  amberPerkClaimedAt?: string;
  amberPerkClaimedId?: AmberPerkId;
}

export interface AmberPromptEligibilityResult {
  shouldPrompt: boolean;
  reason: string;
  roleAudience: 'homeowner' | 'trader';
  declineCount: number;
  maxDeclines: number;
  promptIntervalDays: number;
  nextEligibleAt?: string;
  perkAlreadyClaimed: boolean;
  perk: AmberPerkDefinition;
  headline: string;
  subtext: string;
}

export const DEFAULT_AMBER_OPT_IN_CAMPAIGN: AmberOptInCampaignConfig = {
  enabled: true,
  promptIntervalDays: 90,
  maxPromptDeclines: 3,
  homeownerPerkId: 'emergency_boost_credit',
  traderPerkId: 'profile_visibility_boost_14d',
};

export function normalizeAmberCampaignConfig(raw: any): AmberOptInCampaignConfig {
  const d = raw && typeof raw === 'object' ? raw : {};
  const homeownerPerkId: HomeownerAmberPerkId =
    d.homeownerPerkId && d.homeownerPerkId in HOMEOWNER_AMBER_PERKS
      ? d.homeownerPerkId
      : DEFAULT_AMBER_OPT_IN_CAMPAIGN.homeownerPerkId;
  const traderPerkId: TraderAmberPerkId =
    d.traderPerkId && d.traderPerkId in TRADER_AMBER_PERKS
      ? d.traderPerkId
      : DEFAULT_AMBER_OPT_IN_CAMPAIGN.traderPerkId;

  return {
    enabled: d.enabled !== false,
    promptIntervalDays: Math.max(7, Math.min(365, Math.floor(Number(d.promptIntervalDays || 90)))),
    maxPromptDeclines: Math.max(1, Math.min(5, Math.floor(Number(d.maxPromptDeclines || 3)))),
    homeownerPerkId,
    traderPerkId,
    ...(typeof d.customHeadline === 'string' && d.customHeadline.trim()
      ? { customHeadline: d.customHeadline.trim().slice(0, 120) }
      : {}),
    ...(typeof d.customSubtext === 'string' && d.customSubtext.trim()
      ? { customSubtext: d.customSubtext.trim().slice(0, 320) }
      : {}),
    ...(d.updatedAt ? { updatedAt: String(d.updatedAt) } : {}),
    ...(d.updatedBy ? { updatedBy: String(d.updatedBy) } : {}),
  };
}

export function resolveAmberAudienceForUser(userDoc: Record<string, any> | null | undefined): 'homeowner' | 'trader' | 'excluded' {
  if (!userDoc) return 'excluded';
  const role = String(userDoc.role || '').toLowerCase();
  const accountType = String(userDoc.accountType || '').toLowerCase();
  const businessLayer = String(userDoc.businessLayer || '').toLowerCase();

  // Never prompt Admins, AnyRoller-only drivers/passengers, or suspended/disabled accounts
  if (userDoc.isAdmin === true || role === 'admin' || role === 'super_admin') return 'excluded';
  if (userDoc.isDisabled === true || userDoc.isSuspended === true || userDoc.status === 'suspended') {
    return 'excluded';
  }
  if (role === 'taxi_driver' || role === 'driver' || role === 'passenger' || accountType === 'driver') {
    return 'excluded';
  }

  if (
    role === 'tradesperson' ||
    role === 'trader' ||
    (role === 'business' && (businessLayer === 'field_services' || businessLayer === 'consultancy'))
  ) {
    return 'trader';
  }

  return 'homeowner';
}

/**
 * Pure deterministic eligibility evaluator enforcing:
 * 1. Global campaign enabled switch
 * 2. Already opted-in suppression
 * 3. Hard permanent stop after `maxPromptDeclines` (3) or explicit "never ask again"
 * 4. 90-day (3-month) minimum cooldown between prompts
 */
export function evaluateAmberOptInPromptEligibility(params: {
  campaign: AmberOptInCampaignConfig;
  roleAudience: 'homeowner' | 'trader';
  externalAiTrainingOptIn: boolean;
  promptState: UserAmberPromptState;
  nowMs?: number;
}): AmberPromptEligibilityResult {
  const nowMs = params.nowMs ?? Date.now();
  const { campaign, roleAudience, externalAiTrainingOptIn, promptState } = params;
  const perk =
    roleAudience === 'trader'
      ? TRADER_AMBER_PERKS[campaign.traderPerkId] || TRADER_AMBER_PERKS.profile_visibility_boost_14d
      : HOMEOWNER_AMBER_PERKS[campaign.homeownerPerkId] || HOMEOWNER_AMBER_PERKS.emergency_boost_credit;

  const headline =
    campaign.customHeadline ||
    (roleAudience === 'trader'
      ? `Unlock ${perk.title} by Helping Train Smarter UK Trade AI`
      : `Claim ${perk.title} by Sharing Anonymized Job Insights`);

  const subtext =
    campaign.customSubtext ||
    'Optionally allow PII-scrubbed, outward-postcode-only job summaries to train vetted UK AI tools. Your name, contact info, full address, photos, and KYC docs are NEVER shared, and you can revoke anytime in Profile Settings.';

  const declineCount = Math.max(0, Number(promptState.promptDeclineCount || 0));
  const perkAlreadyClaimed = Boolean(promptState.amberPerkClaimedAt);

  const base = {
    roleAudience,
    declineCount,
    maxDeclines: campaign.maxPromptDeclines,
    promptIntervalDays: campaign.promptIntervalDays,
    perkAlreadyClaimed,
    perk,
    headline,
    subtext,
  };

  if (!campaign.enabled) {
    return { ...base, shouldPrompt: false, reason: 'campaign_disabled' };
  }
  if (externalAiTrainingOptIn) {
    return { ...base, shouldPrompt: false, reason: 'already_opted_in' };
  }
  if (promptState.promptPermanentlySuppressed || promptState.lastAction === 'never_ask') {
    return { ...base, shouldPrompt: false, reason: 'permanently_suppressed' };
  }
  if (declineCount >= campaign.maxPromptDeclines) {
    return { ...base, shouldPrompt: false, reason: 'max_declines_reached' };
  }

  if (promptState.lastPromptedAt) {
    const lastMs = new Date(promptState.lastPromptedAt).getTime();
    if (!Number.isNaN(lastMs)) {
      const intervalMs = campaign.promptIntervalDays * 86_400_000;
      const nextMs = lastMs + intervalMs;
      if (nowMs < nextMs) {
        return {
          ...base,
          shouldPrompt: false,
          reason: 'cooldown_active',
          nextEligibleAt: new Date(nextMs).toISOString(),
        };
      }
    }
  }

  return { ...base, shouldPrompt: true, reason: 'eligible' };
}

export async function getAmberCampaignConfig(
  db: admin.firestore.Firestore | null
): Promise<AmberOptInCampaignConfig> {
  if (!db) return { ...DEFAULT_AMBER_OPT_IN_CAMPAIGN };
  try {
    const snap = await db.collection('platform_config').doc('ai_intelligence').get();
    if (!snap.exists) return { ...DEFAULT_AMBER_OPT_IN_CAMPAIGN };
    const data = snap.data() || {};
    return normalizeAmberCampaignConfig(data.amberOptInCampaign);
  } catch {
    return { ...DEFAULT_AMBER_OPT_IN_CAMPAIGN };
  }
}

export async function updateAmberCampaignConfig(
  db: admin.firestore.Firestore,
  patch: Partial<AmberOptInCampaignConfig>,
  actorUid: string
): Promise<AmberOptInCampaignConfig> {
  const current = await getAmberCampaignConfig(db);
  const merged = normalizeAmberCampaignConfig({
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
    updatedBy: actorUid,
  });
  await db
    .collection('platform_config')
    .doc('ai_intelligence')
    .set({ amberOptInCampaign: merged }, { merge: true });
  return merged;
}

export async function getUserAmberPromptEligibility(
  db: admin.firestore.Firestore | null,
  uid: string
): Promise<AmberPromptEligibilityResult & { excluded?: boolean }> {
  const campaign = await getAmberCampaignConfig(db);
  if (!db) {
    return {
      ...evaluateAmberOptInPromptEligibility({
        campaign,
        roleAudience: 'homeowner',
        externalAiTrainingOptIn: false,
        promptState: { promptDeclineCount: 0, promptPermanentlySuppressed: false },
      }),
      shouldPrompt: false,
      reason: 'db_unavailable',
    };
  }

  const [userSnap, consent, controlSnap] = await Promise.all([
    db.collection('users').doc(uid).get(),
    getAccountAiConsent(db, uid),
    db.collection('ai_usage_controls').doc(buildAccountConsentDocId(uid)).get(),
  ]);

  const userData = userSnap.exists ? userSnap.data() : null;
  const audience = resolveAmberAudienceForUser(userData);
  if (audience === 'excluded') {
    const fallback = evaluateAmberOptInPromptEligibility({
      campaign,
      roleAudience: 'homeowner',
      externalAiTrainingOptIn: true,
      promptState: { promptDeclineCount: 0, promptPermanentlySuppressed: true },
    });
    return { ...fallback, shouldPrompt: false, reason: 'role_excluded', excluded: true };
  }

  const ctrl = controlSnap.exists ? controlSnap.data() || {} : {};
  const promptState: UserAmberPromptState = {
    promptDeclineCount: Number(ctrl.promptDeclineCount || 0),
    promptPermanentlySuppressed: Boolean(ctrl.promptPermanentlySuppressed),
    lastPromptedAt: ctrl.lastPromptedAt ? String(ctrl.lastPromptedAt) : undefined,
    lastAction: ctrl.lastPromptAction,
    amberPerkClaimedAt: ctrl.amberPerkClaimedAt ? String(ctrl.amberPerkClaimedAt) : undefined,
    amberPerkClaimedId: ctrl.amberPerkClaimedId,
  };

  return evaluateAmberOptInPromptEligibility({
    campaign,
    roleAudience: audience,
    externalAiTrainingOptIn: consent.externalAiTrainingOptIn,
    promptState,
  });
}

/**
 * Server-authoritative response handler for the periodic Amber Zone Opt-In dialog.
 * Applies real-time role-specific perks once per account on acceptance, or enforces the
 * 90-day cooldown & hard 3-decline permanent stop on decline.
 */
export async function handleAmberOptInPromptResponse(params: {
  db: admin.firestore.Firestore;
  uid: string;
  action: 'accept' | 'decline' | 'never_ask';
}): Promise<{
  success: boolean;
  action: 'accept' | 'decline' | 'never_ask';
  declineCount: number;
  permanentlySuppressed: boolean;
  perkGranted?: AmberPerkDefinition | null;
  perkAlreadyClaimed?: boolean;
}> {
  const { db, uid, action } = params;
  const campaign = await getAmberCampaignConfig(db);
  const docId = buildAccountConsentDocId(uid);
  const controlRef = db.collection('ai_usage_controls').doc(docId);
  const userRef = db.collection('users').doc(uid);
  const now = new Date();
  const nowIso = now.toISOString();

  const [userSnap, controlSnap] = await Promise.all([userRef.get(), controlRef.get()]);
  const userData = userSnap.exists ? userSnap.data() || {} : {};
  const audience = resolveAmberAudienceForUser(userData);
  const ctrl = controlSnap.exists ? controlSnap.data() || {} : {};
  const currentDeclines = Number(ctrl.promptDeclineCount || 0);

  if (action === 'never_ask') {
    await controlRef.set(
      {
        controlId: docId,
        tenantId: uid,
        promptDeclineCount: Math.max(currentDeclines, campaign.maxPromptDeclines),
        promptPermanentlySuppressed: true,
        lastPromptedAt: nowIso,
        lastPromptAction: 'never_ask',
        updatedAt: nowIso,
      },
      { merge: true }
    );
    return {
      success: true,
      action,
      declineCount: Math.max(currentDeclines, campaign.maxPromptDeclines),
      permanentlySuppressed: true,
    };
  }

  if (action === 'decline') {
    const nextDeclines = currentDeclines + 1;
    const permanentlySuppressed = nextDeclines >= campaign.maxPromptDeclines;
    await controlRef.set(
      {
        controlId: docId,
        tenantId: uid,
        promptDeclineCount: nextDeclines,
        promptPermanentlySuppressed: permanentlySuppressed,
        lastPromptedAt: nowIso,
        lastPromptAction: 'declined',
        updatedAt: nowIso,
      },
      { merge: true }
    );
    return {
      success: true,
      action,
      declineCount: nextDeclines,
      permanentlySuppressed,
    };
  }

  // action === 'accept': activate Amber Zone opt-in + deliver real-time perk once per account
  await updateAccountAiConsent({
    db,
    uid,
    internalAiUse: true,
    externalAiTrainingOptIn: true,
    commercialLicensingOptIn: true,
    reConsentCeremony: true,
    reason: 'User accepted periodic Amber Zone AI opt-in dialog',
  });

  const roleAudience: 'homeowner' | 'trader' = audience === 'trader' ? 'trader' : 'homeowner';
  const perk =
    roleAudience === 'trader'
      ? TRADER_AMBER_PERKS[campaign.traderPerkId] || TRADER_AMBER_PERKS.profile_visibility_boost_14d
      : HOMEOWNER_AMBER_PERKS[campaign.homeownerPerkId] || HOMEOWNER_AMBER_PERKS.emergency_boost_credit;

  const alreadyClaimed = Boolean(ctrl.amberPerkClaimedAt);
  let perkGranted: AmberPerkDefinition | null = null;

  if (!alreadyClaimed) {
    const userPatch: Record<string, any> = {
      amberOptInPerkId: perk.id,
      amberOptInPerkGrantedAt: nowIso,
    };

    if (perk.id === 'emergency_boost_credit') {
      userPatch.freeEmergencyBoostCredits = admin.firestore.FieldValue.increment(1);
    } else if (perk.id === 'instant_match_credit') {
      userPatch.freeInstantMatchCredits = admin.firestore.FieldValue.increment(2);
    } else if (perk.id === 'property_intel_pass_30d') {
      userPatch.amberPropertyIntelPassUntil = new Date(now.getTime() + 30 * 86_400_000).toISOString();
    } else if (perk.id === 'profile_visibility_boost_14d') {
      const existingBoostMs = userData.referralBoostUntil
        ? new Date(userData.referralBoostUntil).getTime()
        : 0;
      const baseMs = Math.max(now.getTime(), Number.isFinite(existingBoostMs) ? existingBoostMs : 0);
      const boostUntil = new Date(baseMs + 14 * 86_400_000).toISOString();
      userPatch.referralBoostUntil = boostUntil;
      userPatch.amberOptInBoostUntil = boostUntil;

      // Mirror boost onto public_profiles/{uid} for immediate live matching & search priority
      const pubRef = db.collection('public_profiles').doc(uid);
      const pubSnap = await pubRef.get();
      if (pubSnap.exists) {
        await pubRef.set(
          { referralBoostUntil: boostUntil, amberOptInBoostUntil: boostUntil },
          { merge: true }
        );
      }
    } else if (perk.id === 'bonus_quote_credits_5') {
      userPatch.bonusQuoteCredits = admin.firestore.FieldValue.increment(5);
    } else if (perk.id === 'priority_offers_trial_7d') {
      userPatch.amberPriorityOffersTrialUntil = new Date(now.getTime() + 7 * 86_400_000).toISOString();
    }

    await userRef.set(userPatch, { merge: true });
    perkGranted = perk;

    // Send real-time in-app confirmation notification
    try {
      await db.collection('notifications').add({
        userId: uid,
        type: 'system',
        title: `Reward Activated: ${perk.title}`,
        message: `Thank you for opting into anonymized AnyTrader AI training! Your reward (${perk.title}) is active on your account now. You can change AI preferences anytime in Profile Settings.`,
        read: false,
        link: '/profile#privacy',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch {
      // Non-fatal notification write
    }
  }

  await controlRef.set(
    {
      lastPromptedAt: nowIso,
      lastPromptAction: 'accepted',
      ...(!alreadyClaimed
        ? {
            amberPerkClaimedAt: nowIso,
            amberPerkClaimedId: perk.id,
          }
        : {}),
      updatedAt: nowIso,
    },
    { merge: true }
  );

  return {
    success: true,
    action,
    declineCount: currentDeclines,
    permanentlySuppressed: false,
    perkGranted,
    perkAlreadyClaimed: alreadyClaimed,
  };
}
