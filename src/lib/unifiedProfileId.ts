/**
 * Isomorphic Unified Profile ID Policy & Role-Contextual Prefix Resolver
 *
 * Single canonical source of truth shared across frontend UI cards and server commands:
 * - Every person has ONE permanent unified numeric sequence (`memberSequence`, e.g. `10042`).
 * - The role prefix adapts to the role context (`H-10042`, `T-10042`, `B-10042`, `D-10042`, `A-10042`).
 * - Founding Trader badges (`T-001`..`T-100`) are preserved in Tradesperson context while
 *   secondary roles (e.g. Homeowner) still resolve cleanly from the permanent `memberSequence` (`H-10042`).
 *
 * Pure module: zero Firebase SDK, browser, or Node-only imports.
 */

export type UnifiedProfilePrefix = "T" | "B" | "H" | "D" | "A";
export type UnifiedActingRole =
  | "homeowner"
  | "customer"
  | "passenger"
  | "tradesperson"
  | "trader"
  | "contractor"
  | "business"
  | "fleet_driver"
  | "driver"
  | "admin"
  | "ecosystem_manager";

export const UNIFIED_MEMBER_ID_START_SEQUENCE = 10001;

export interface UnifiedProfileIdLike {
  uid?: string | null;
  id?: string | null;
  role?: string | null;
  accountType?: string | null;
  capabilities?: unknown;
  isTradesperson?: boolean | null;
  isDriver?: boolean | null;
  isFoundingMember?: boolean | null;
  memberId?: string | null;
  memberSequence?: number | null;
  standardMemberId?: string | null;
  originalMemberId?: string | null;
  previousMemberIds?: unknown;
}

export function resolveProfileIdPrefix(
  role?: string | null,
  accountType?: string | null
): UnifiedProfilePrefix {
  const r = String(role || "").trim().toLowerCase();
  const a = String(accountType || "").trim().toLowerCase();

  if (r === "admin" || r === "super_admin" || r === "ecosystem_manager" || a === "admin") return "A";
  if (r === "tradesperson" || r === "trader" || r === "pro" || r === "contractor" || r === "service_provider" || a === "service_provider") {
    return "T";
  }
  if (r === "business" || r === "enterprise" || r === "corporate" || r === "contractor_org" || a === "business") {
    return "B";
  }
  if (r === "fleet_driver" || r === "driver" || r === "taxi_driver" || a === "driver") {
    return "D";
  }
  return "H";
}

export function isFoundingTraderMemberId(memberId?: string | null): boolean {
  return /^T-(?:0[0-9]{2}|100)$/.test(String(memberId || "").trim().toUpperCase());
}

/**
 * Extracts a permanent sequential profile number (`>= 10001`) from a role-prefixed ID
 * (e.g. `H-10042`, `T-10042`, `D-10042`, `B-10042`, `A-10042`) or bare digits (`10042`).
 * Explicitly returns `null` for Founding Trader IDs (`T-001`..`T-100`) or legacy non-numeric UID suffixes.
 */
export function extractUnifiedProfileSequence(raw?: string | number | null): number | null {
  if (typeof raw === "number") {
    if (Number.isFinite(raw) && Math.floor(raw) >= UNIFIED_MEMBER_ID_START_SEQUENCE) {
      return Math.floor(raw);
    }
    return null;
  }
  const clean = String(raw || "").trim().toUpperCase().replace(/^#/, "");
  if (!clean) return null;
  if (isFoundingTraderMemberId(clean)) return null;

  const prefixed = clean.match(/^[TBHDA]-(\d{5,9})$/);
  if (prefixed) {
    const num = Number(prefixed[1]);
    return Number.isFinite(num) && num >= UNIFIED_MEMBER_ID_START_SEQUENCE ? Math.floor(num) : null;
  }
  const bareDigits = clean.match(/^(\d{5,9})$/);
  if (bareDigits) {
    const num = Number(bareDigits[1]);
    return Number.isFinite(num) && num >= UNIFIED_MEMBER_ID_START_SEQUENCE ? Math.floor(num) : null;
  }
  return null;
}

/**
 * Resolves the permanent numeric sequence for a profile from `memberSequence`, `standardMemberId`,
 * `memberId`, `originalMemberId`, or `previousMemberIds`.
 */
export function resolvePermanentProfileSequence(user?: UnifiedProfileIdLike | null): number | null {
  if (!user) return null;
  const direct = extractUnifiedProfileSequence(user.memberSequence);
  if (direct !== null) return direct;

  const candidates: Array<unknown> = [
    user.standardMemberId,
    user.memberId,
    user.originalMemberId,
    ...(Array.isArray(user.previousMemberIds) ? user.previousMemberIds : []),
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const parsed = extractUnifiedProfileSequence(candidate);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

/**
 * Resolves the role-contextual unified Member ID for a single profile when acting in a specific role.
 *
 * Examples for a single profile with permanent sequence `10042`:
 * - Acting as Homeowner / Passenger -> `H-10042`
 * - Acting as Tradesperson -> `T-10042` (or `T-001` if Founding Trader)
 * - Acting as Business -> `B-10042`
 * - Acting as AnyRoller Driver -> `D-10042`
 * - Acting as Admin / Staff -> `A-10042`
 */
export function resolveRoleContextualMemberId(
  user?: UnifiedProfileIdLike | null,
  actingRole?: UnifiedActingRole | string | null
): string | null {
  if (!user) return null;
  const currentId = typeof user.memberId === "string" ? user.memberId.trim().toUpperCase() : "";
  const effectiveRole = actingRole || user.role || "homeowner";
  const targetPrefix = resolveProfileIdPrefix(effectiveRole, actingRole ? undefined : user.accountType);

  // Preserve Founding Trader badge (`T-001`..`T-100`) in Tradesperson context
  if (targetPrefix === "T" && isFoundingTraderMemberId(currentId)) {
    return currentId;
  }

  const seq = resolvePermanentProfileSequence(user);
  if (seq !== null) {
    return `${targetPrefix}-${seq}`;
  }

  // Fallback for legacy profiles that hold a non-sequential suffix (e.g. `H-AB12CD34`)
  if (currentId && /^[TBHDA]-([A-Z0-9]+)$/.test(currentId) && !isFoundingTraderMemberId(currentId)) {
    const suffix = currentId.split("-").slice(1).join("-");
    return `${targetPrefix}-${suffix}`;
  }

  return currentId || null;
}

/**
 * Computes all active role-prefixed unified IDs held by a single profile across its capabilities.
 */
export function buildProfileRoleMemberIds(user?: UnifiedProfileIdLike | null): Record<string, string> {
  if (!user) return {};
  const role = String(user.role || "").trim().toLowerCase();
  const caps = Array.isArray(user.capabilities)
    ? user.capabilities.map((c) => String(c || "").trim().toLowerCase()).filter(Boolean)
    : [];
  const result: Record<string, string> = {};

  const assign = (key: string, actingRole: UnifiedActingRole) => {
    const id = resolveRoleContextualMemberId(user, actingRole);
    if (id) result[key] = id;
  };

  if (role === "admin" || role === "super_admin" || role === "ecosystem_manager") {
    assign("admin", "admin");
  }
  if (role === "business" || user.accountType === "business") {
    assign("business", "business");
  }
  if (
    role === "tradesperson" ||
    role === "contractor" ||
    user.isTradesperson === true ||
    caps.includes("tradesperson") ||
    caps.includes("contractor")
  ) {
    assign("tradesperson", "tradesperson");
  }
  if (
    role === "fleet_driver" ||
    role === "driver" ||
    role === "taxi_driver" ||
    user.isDriver === true ||
    caps.includes("fleet_driver") ||
    caps.includes("driver")
  ) {
    assign("driver", "fleet_driver");
  }
  // Every non-admin profile (and any profile with homeowner capability) can act as homeowner/customer
  if (role !== "admin" && role !== "super_admin" && role !== "ecosystem_manager") {
    assign("homeowner", "homeowner");
  } else if (caps.includes("homeowner")) {
    assign("homeowner", "homeowner");
  }

  return result;
}
