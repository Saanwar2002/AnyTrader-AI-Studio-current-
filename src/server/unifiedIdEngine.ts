/**
 * Server-Authoritative Unified ID Engine (AnyTrader + AnyRoller)
 *
 * Single canonical source of truth for:
 * 1. One unified profile ID (`memberId`) per user account with role prefix:
 *      - T-10001..  Tradesperson (Founding Traders: T-001..T-100)
 *      - B-10001..  Business
 *      - H-10001..  Homeowner / Consumer / Passenger
 *      - D-10001..  Fleet Driver
 *      - A-10001..  Admin
 *    Allocated strictly server-side from `platform_counters/member_id` (starting at 10001).
 *    Preserves `memberSequence` and `previousMemberIds` across role upgrades and Founding ID transitions.
 * 2. One unified job/ride sequence (`platform_counters/unified_job_id`, starting at 100001):
 *      - AT-100001..  AnyTrader Jobs (`jobs/{jobId}` -> `jobNo` & `unifiedJobId`)
 *      - AR-100001..  AnyRoller Rides (`ride_requests/{rideId}` -> `jobNo`, `rideNo` & `unifiedJobId`)
 *    Interlinked to participant profile `memberId` values from creation through completion.
 */

import {
  type UnifiedProfilePrefix,
  type UnifiedActingRole,
  type UnifiedProfileIdLike,
  UNIFIED_MEMBER_ID_START_SEQUENCE,
  resolveProfileIdPrefix,
  isFoundingTraderMemberId,
  extractUnifiedProfileSequence,
  resolvePermanentProfileSequence,
  resolveRoleContextualMemberId,
  buildProfileRoleMemberIds,
} from "../lib/unifiedProfileId.ts";

export type { UnifiedProfilePrefix, UnifiedActingRole, UnifiedProfileIdLike };
export {
  resolveProfileIdPrefix,
  isFoundingTraderMemberId,
  extractUnifiedProfileSequence,
  resolvePermanentProfileSequence,
  resolveRoleContextualMemberId,
  buildProfileRoleMemberIds,
};
export type UnifiedJobPlatform = "anytrader" | "anyroller";

export const MEMBER_ID_COUNTER_DOC = "member_id";
export const FOUNDING_TRADER_COUNTER_DOC = "founding_trader_id";
export const UNIFIED_JOB_COUNTER_DOC = "unified_job_id";

export const MEMBER_ID_START_SEQUENCE = UNIFIED_MEMBER_ID_START_SEQUENCE;
export const UNIFIED_JOB_START_SEQUENCE = 100001;
export const FOUNDING_TRADER_MAX_SEQUENCE = 100;

export function formatFallbackProfileId(
  uid: string,
  role?: string | null,
  accountType?: string | null
): string {
  const prefix = resolveProfileIdPrefix(role, accountType);
  const cleanSuffix = String(uid || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase() || "USER0001";
  return `${prefix}-${cleanSuffix}`;
}

export function formatSequentialProfileId(
  sequence: number,
  role?: string | null,
  accountType?: string | null
): string {
  const prefix = resolveProfileIdPrefix(role, accountType);
  return `${prefix}-${Math.max(1, Math.floor(sequence))}`;
}

export function formatFoundingTraderId(sequence: number): string {
  return `T-${String(Math.max(1, Math.floor(sequence))).padStart(3, "0")}`;
}

export function formatUnifiedJobNumber(platform: UnifiedJobPlatform, sequence: number): string {
  const prefix = platform === "anyroller" ? "AR" : "AT";
  return `${prefix}-${Math.max(1, Math.floor(sequence))}`;
}

function readSnapExists(snap: any): boolean {
  if (!snap) return false;
  return typeof snap.exists === "function" ? Boolean(snap.exists()) : Boolean(snap.exists);
}

function readSnapData(snap: any): Record<string, any> {
  if (!snap) return {};
  return (typeof snap.data === "function" ? snap.data() : snap.data) || {};
}

export interface CounterReadHandle {
  ref: any;
  supported: boolean;
  nextSequence: number;
}

/**
 * Phase 1 (READ): Reads an atomic counter document inside an active Firestore transaction.
 * Must be called BEFORE any writes in the transaction.
 */
export async function readCounterInTx(
  tx: any,
  db: any,
  counterDocId: string,
  startSequence: number
): Promise<CounterReadHandle> {
  try {
    if (!db || typeof db.collection !== "function" || !tx || typeof tx.get !== "function") {
      return { ref: null, supported: false, nextSequence: startSequence };
    }
    const ref = db.collection("platform_counters").doc(counterDocId);
    const snap = await tx.get(ref);
    if (readSnapExists(snap)) {
      const data = readSnapData(snap);
      const current = Number(data.currentValue);
      if (Number.isFinite(current) && current >= 0) {
        const nextSequence = current < startSequence - 1 ? startSequence : Math.floor(current) + 1;
        return { ref, supported: true, nextSequence };
      }
    }
    return { ref, supported: true, nextSequence: startSequence };
  } catch {
    return { ref: null, supported: false, nextSequence: startSequence };
  }
}

/**
 * Phase 2 (WRITE): Commits the incremented counter document inside the same Firestore transaction.
 */
export function writeCounterInTx(tx: any, handle: CounterReadHandle, nowIso?: string): void {
  if (!handle.supported || !handle.ref || !tx || typeof tx.set !== "function") return;
  tx.set(
    handle.ref,
    {
      currentValue: handle.nextSequence,
      updatedAt: nowIso || new Date().toISOString(),
    },
    { merge: true }
  );
}

/**
 * Allocates a unified server-authoritative profile ID inside an active transaction.
 * Uses `platform_counters/member_id` (starting at 10001) and commits the counter update.
 */
export function allocateUnifiedProfileIdFromHandle(params: {
  tx: any;
  counterHandle: CounterReadHandle;
  uid: string;
  role?: string | null;
  accountType?: string | null;
  nowIso?: string;
}): {
  memberId: string;
  memberSequence: number | null;
  originalMemberId: string;
  previousMemberIds: string[];
} {
  const { tx, counterHandle, uid, role, accountType, nowIso } = params;
  if (counterHandle.supported && counterHandle.ref) {
    writeCounterInTx(tx, counterHandle, nowIso);
    const memberId = formatSequentialProfileId(counterHandle.nextSequence, role, accountType);
    return {
      memberId,
      memberSequence: counterHandle.nextSequence,
      originalMemberId: memberId,
      previousMemberIds: [],
    };
  }
  const fallbackId = formatFallbackProfileId(uid, role, accountType);
  return {
    memberId: fallbackId,
    memberSequence: null,
    originalMemberId: fallbackId,
    previousMemberIds: [],
  };
}

/**
 * Preserves a user's unified numeric sequence when upgrading role (e.g. Homeowner H-10042 -> Trader T-10042),
 * appending the prior ID into `previousMemberIds` so historical tickets and links stay searchable forever.
 */
export function computeUpgradedProfileId(params: {
  uid: string;
  existingUser: Record<string, any>;
  newRole: string;
  newAccountType?: string;
}): {
  memberId: string;
  memberSequence: number | null;
  originalMemberId: string;
  previousMemberIds: string[];
  changed: boolean;
} {
  const { uid, existingUser, newRole, newAccountType } = params;
  const currentId = typeof existingUser.memberId === "string" ? existingUser.memberId.trim().toUpperCase() : "";
  const existingPrev = Array.isArray(existingUser.previousMemberIds)
    ? existingUser.previousMemberIds.map((v: unknown) => String(v || "").trim().toUpperCase()).filter(Boolean)
    : [];
  const existingSeq =
    typeof existingUser.memberSequence === "number" && Number.isFinite(existingUser.memberSequence)
      ? Math.floor(existingUser.memberSequence)
      : null;

  // Never downgrade a Founding Trader ID (T-001..T-100)
  if (isFoundingTraderMemberId(currentId)) {
    return {
      memberId: currentId,
      memberSequence: existingSeq,
      originalMemberId: String(existingUser.originalMemberId || currentId),
      previousMemberIds: existingPrev,
      changed: false,
    };
  }

  const targetPrefix = resolveProfileIdPrefix(newRole, newAccountType);
  let nextMemberId: string;

  if (existingSeq && existingSeq > 0) {
    nextMemberId = `${targetPrefix}-${existingSeq}`;
  } else if (currentId && /^[A-Z]{1,2}-([A-Z0-9]+)$/.test(currentId)) {
    const suffix = currentId.split("-").slice(1).join("-");
    nextMemberId = `${targetPrefix}-${suffix}`;
  } else {
    nextMemberId = formatFallbackProfileId(uid, newRole, newAccountType);
  }

  const changed = nextMemberId !== currentId;
  const previousMemberIds =
    changed && currentId
      ? Array.from(new Set([...existingPrev, currentId]))
      : existingPrev;

  return {
    memberId: nextMemberId,
    memberSequence: existingSeq,
    originalMemberId: String(existingUser.originalMemberId || currentId || nextMemberId),
    previousMemberIds,
    changed,
  };
}

/**
 * Builds an atomic Founding Trader ID (`T-001`..`T-100`) assignment inside a transaction.
 * Must be paired with `readCounterInTx(tx, db, FOUNDING_TRADER_COUNTER_DOC, 1)`.
 */
export function applyFoundingTraderIdFromHandle(params: {
  tx: any;
  foundingHandle: CounterReadHandle;
  existingUser: Record<string, any>;
  nowIso?: string;
}): {
  assigned: boolean;
  memberId: string | null;
  foundingSequence: number | null;
  userPatch: Record<string, any>;
  publicPatch: Record<string, any>;
} {
  const { tx, foundingHandle, existingUser, nowIso } = params;
  const currentId = typeof existingUser.memberId === "string" ? existingUser.memberId.trim().toUpperCase() : "";

  if (existingUser.isFoundingMember === true && isFoundingTraderMemberId(currentId)) {
    return {
      assigned: false,
      memberId: currentId,
      foundingSequence: Number(existingUser.foundingSequence || existingUser.memberSequence || 0) || null,
      userPatch: {},
      publicPatch: { memberId: currentId, isFoundingMember: true },
    };
  }

  if (!foundingHandle.supported || !foundingHandle.ref) {
    return { assigned: false, memberId: currentId || null, foundingSequence: null, userPatch: {}, publicPatch: {} };
  }

  const nextSeq = foundingHandle.nextSequence;
  if (nextSeq > FOUNDING_TRADER_MAX_SEQUENCE) {
    return { assigned: false, memberId: currentId || null, foundingSequence: null, userPatch: {}, publicPatch: {} };
  }

  writeCounterInTx(tx, foundingHandle, nowIso);
  const foundingId = formatFoundingTraderId(nextSeq);
  const existingPrev = Array.isArray(existingUser.previousMemberIds)
    ? existingUser.previousMemberIds.map((v: unknown) => String(v || "").trim().toUpperCase()).filter(Boolean)
    : [];
  const previousMemberIds =
    currentId && currentId !== foundingId
      ? Array.from(new Set([...existingPrev, currentId]))
      : existingPrev;
  const standardMemberId =
    (currentId && !isFoundingTraderMemberId(currentId) ? currentId : null) ||
    existingUser.standardMemberId ||
    existingUser.originalMemberId ||
    null;

  return {
    assigned: true,
    memberId: foundingId,
    foundingSequence: nextSeq,
    userPatch: {
      memberId: foundingId,
      foundingSequence: nextSeq,
      isFoundingMember: true,
      ...(standardMemberId ? { standardMemberId, originalMemberId: existingUser.originalMemberId || standardMemberId } : {}),
      previousMemberIds,
    },
    publicPatch: {
      memberId: foundingId,
      isFoundingMember: true,
    },
  };
}

/**
 * Builds a revocation patch when an admin removes Founding Member status,
 * restoring the trader's standard unified memberId while preserving the founding ID in `previousMemberIds`.
 */
export function buildFoundingRevocationPatch(params: {
  uid: string;
  existingUser: Record<string, any>;
}): {
  restoredMemberId: string;
  userPatch: Record<string, any>;
  publicPatch: Record<string, any>;
} {
  const { uid, existingUser } = params;
  const currentId = typeof existingUser.memberId === "string" ? existingUser.memberId.trim().toUpperCase() : "";
  const existingPrev = Array.isArray(existingUser.previousMemberIds)
    ? existingUser.previousMemberIds.map((v: unknown) => String(v || "").trim().toUpperCase()).filter(Boolean)
    : [];

  let restoredMemberId = String(existingUser.standardMemberId || existingUser.originalMemberId || "").trim().toUpperCase();
  if (!restoredMemberId || isFoundingTraderMemberId(restoredMemberId)) {
    const seq = Number(existingUser.memberSequence);
    if (Number.isFinite(seq) && seq >= MEMBER_ID_START_SEQUENCE) {
      restoredMemberId = formatSequentialProfileId(seq, existingUser.role, existingUser.accountType);
    } else {
      restoredMemberId = formatFallbackProfileId(uid, existingUser.role, existingUser.accountType);
    }
  }

  const previousMemberIds =
    currentId && currentId !== restoredMemberId
      ? Array.from(new Set([...existingPrev, currentId]))
      : existingPrev;

  return {
    restoredMemberId,
    userPatch: {
      memberId: restoredMemberId,
      isFoundingMember: false,
      previousMemberIds,
    },
    publicPatch: {
      memberId: restoredMemberId,
      isFoundingMember: false,
    },
  };
}

/**
 * Allocates a unified sequential job/ride ID (`AT-100001` or `AR-100002`) inside an active transaction.
 * Falls back safely to a high-entropy random ID only when `platform_counters` is absent in minimal mocks.
 */
export function allocateUnifiedJobIdFromHandle(params: {
  tx: any;
  counterHandle: CounterReadHandle;
  platform: UnifiedJobPlatform;
  nowIso?: string;
}): {
  jobNo: string;
  unifiedJobId: string;
  jobSequence: number | null;
  jobPlatform: UnifiedJobPlatform;
} {
  const { tx, counterHandle, platform, nowIso } = params;
  if (counterHandle.supported && counterHandle.ref) {
    writeCounterInTx(tx, counterHandle, nowIso);
    const jobNo = formatUnifiedJobNumber(platform, counterHandle.nextSequence);
    return {
      jobNo,
      unifiedJobId: jobNo,
      jobSequence: counterHandle.nextSequence,
      jobPlatform: platform,
    };
  }
  const fallbackSeq = Math.floor(100000 + Math.random() * 900000);
  const jobNo = formatUnifiedJobNumber(platform, fallbackSeq);
  return {
    jobNo,
    unifiedJobId: jobNo,
    jobSequence: null,
    jobPlatform: platform,
  };
}

/**
 * Standalone transaction helper for allocating a unified job/ride ID when the caller
 * is not already inside a larger Firestore transaction (e.g. AnyRoller ride booking creation).
 */
export async function allocateUnifiedJobIdStandalone(
  db: any,
  platform: UnifiedJobPlatform
): Promise<{
  jobNo: string;
  unifiedJobId: string;
  jobSequence: number | null;
  jobPlatform: UnifiedJobPlatform;
}> {
  if (db && typeof db.runTransaction === "function") {
    try {
      return await db.runTransaction(async (tx: any) => {
        const handle = await readCounterInTx(tx, db, UNIFIED_JOB_COUNTER_DOC, UNIFIED_JOB_START_SEQUENCE);
        return allocateUnifiedJobIdFromHandle({ tx, counterHandle: handle, platform });
      });
    } catch {
      // Fall through to safe fallback for minimal non-transactional mocks
    }
  }
  const fallbackSeq = Math.floor(100000 + Math.random() * 900000);
  const jobNo = formatUnifiedJobNumber(platform, fallbackSeq);
  return {
    jobNo,
    unifiedJobId: jobNo,
    jobSequence: null,
    jobPlatform: platform,
  };
}

/**
 * Classifies a raw admin search string into likely unified identifier formats.
 */
export function classifyAdminLookupQuery(rawQuery: string): {
  raw: string;
  upper: string;
  lower: string;
  isProfileMemberId: boolean;
  memberSequence: number | null;
  isAnyTraderJobNo: boolean;
  isAnyRollerRideNo: boolean;
  isEmail: boolean;
} {
  const raw = String(rawQuery || "").trim();
  const upper = raw.toUpperCase().replace(/^#/, "");
  const lower = raw.toLowerCase();
  const memberSequence = extractUnifiedProfileSequence(upper);

  return {
    raw,
    upper,
    lower,
    isProfileMemberId: /^[TBHDA]-[A-Z0-9]{3,16}$/.test(upper) || memberSequence !== null,
    memberSequence,
    isAnyTraderJobNo: /^(?:AT|JOB)-[A-Z0-9]{4,16}$/.test(upper),
    isAnyRollerRideNo: /^AR-[A-Z0-9]{4,16}$/.test(upper),
    isEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lower),
  };
}
