/**
 * Canonical Isomorphic Admin RBAC Policy Engine
 *
 * Single source of truth shared by:
 * - Client hooks & admin consoles (`src/lib/adminCapabilities.ts`, `MasterAdminLayout.tsx`,
 *   `AnyTraderAdmin.tsx`, `AnyRollerAdmin.tsx`, `EcosystemAdmin.tsx`)
 * - Server middleware & governance (`src/server/adminGovernance.ts`, `src/server/staffInvitations.ts`, `server.ts`)
 * - Mirrored by `firestore.rules` portal & granular permission helpers.
 */

export type AdminPortalScope = "anytrader" | "anyroller" | "ecosystem";

export const ALL_ADMIN_PORTALS: readonly AdminPortalScope[] = [
  "anytrader",
  "anyroller",
  "ecosystem",
] as const;

export type AdminCapabilityTier =
  | "support_readonly"
  | "financial_operator"
  | "super_admin";

export type AdminPermissionKey =
  | "view_analytics"
  | "view_logs"
  | "manage_users"
  | "manage_jobs"
  | "manage_disputes"
  | "manage_payouts"
  | "manage_billing"
  | "manage_adverts"
  | "manage_categories"
  | "manage_support"
  | "manage_supply_network"
  | "manage_compliance"
  | "manage_ai_ops"
  | "manage_rides"
  | "manage_drivers"
  | "manage_sos"
  | "manage_ecosystem"
  | "manage_team"
  | "manage_settings";

export interface AdminPermissionMeta {
  key: AdminPermissionKey;
  label: string;
  description: string;
  portal: AdminPortalScope | "shared";
  mutating: boolean;
  superAdminOnly?: boolean;
}

export const ADMIN_PERMISSION_CATALOG: readonly AdminPermissionMeta[] = [
  {
    key: "view_analytics",
    label: "View Analytics & Dashboards",
    description: "Read-only access to dashboards, operational health, and KPIs.",
    portal: "shared",
    mutating: false,
  },
  {
    key: "view_logs",
    label: "View Audit Logs & Security",
    description: "Inspect audit trails, login history, and read-only risk reports.",
    portal: "shared",
    mutating: false,
  },
  {
    key: "manage_users",
    label: "Manage Users & Verifications",
    description: "Verify traders, moderate profiles, suspend/ban users, and handle account attributes.",
    portal: "anytrader",
    mutating: true,
  },
  {
    key: "manage_jobs",
    label: "Manage Jobs & Reviews",
    description: "Moderate marketplace jobs, guest requests, and customer reviews.",
    portal: "anytrader",
    mutating: true,
  },
  {
    key: "manage_disputes",
    label: "Resolve Disputes",
    description: "Mediate disputes, inspect evidence, and approve resolution outcomes.",
    portal: "anytrader",
    mutating: true,
  },
  {
    key: "manage_payouts",
    label: "Manage Payouts & Escrow",
    description: "Execute or approve trader/driver payouts, escrow releases, and reconciliation.",
    portal: "shared",
    mutating: true,
  },
  {
    key: "manage_billing",
    label: "Manage Subscriptions & Pricing",
    description: "Manage memberships, billing tiers, and fee schedules.",
    portal: "anytrader",
    mutating: true,
  },
  {
    key: "manage_adverts",
    label: "Manage Adverts & Affiliates",
    description: "Review ad campaigns, banner placements, and affiliate programs.",
    portal: "anytrader",
    mutating: true,
  },
  {
    key: "manage_categories",
    label: "Manage Categories & Search",
    description: "Edit trade categories, search synonyms, and quick-fill pills.",
    portal: "anytrader",
    mutating: true,
  },
  {
    key: "manage_supply_network",
    label: "Manage Supply Network",
    description: "Approve local trade merchants, BOM settlement terms, and supply disputes.",
    portal: "anytrader",
    mutating: true,
  },
  {
    key: "manage_compliance",
    label: "Manage GDPR & Data Rights",
    description: "Process DSAR exports, erasure queues, and regulatory compliance controls.",
    portal: "anytrader",
    mutating: true,
  },
  {
    key: "manage_ai_ops",
    label: "Manage AI Agents & Intelligence",
    description: "Operate AI agent controls, bot knowledge training, and intelligence queues.",
    portal: "anytrader",
    mutating: true,
  },
  {
    key: "manage_support",
    label: "Manage Support & Broadcasts",
    description: "Handle support tickets, user alerts, and operational notices.",
    portal: "shared",
    mutating: true,
  },
  {
    key: "manage_rides",
    label: "Manage AnyRoller Rides & Dispatch",
    description: "Control live ride dispatch, surge pricing, zones, and vehicle classes.",
    portal: "anyroller",
    mutating: true,
  },
  {
    key: "manage_drivers",
    label: "Manage AnyRoller Drivers & Docs",
    description: "Approve driver onboarding, compliance documents, tiers, and rider accounts.",
    portal: "anyroller",
    mutating: true,
  },
  {
    key: "manage_sos",
    label: "Manage AnyRoller SOS & Safety",
    description: "Respond to live SOS panic alerts and passenger/driver safety incidents.",
    portal: "anyroller",
    mutating: true,
  },
  {
    key: "manage_ecosystem",
    label: "Manage Ecosystem Partners & Campaigns",
    description: "Manage cross-network affiliate partners, campaigns, leads, and compliance watchdog.",
    portal: "ecosystem",
    mutating: true,
  },
  {
    key: "manage_team",
    label: "Manage Admin Staff & Access",
    description: "Invite staff, assign portal scopes/locations, and revoke admin privileges.",
    portal: "shared",
    mutating: true,
    superAdminOnly: true,
  },
  {
    key: "manage_settings",
    label: "Manage Core Platform Settings",
    description: "Publish global launch modes, feature flags, and system security settings.",
    portal: "shared",
    mutating: true,
    superAdminOnly: true,
  },
] as const;

export const VALID_ADMIN_PERMISSION_KEYS = new Set<string>(
  ADMIN_PERMISSION_CATALOG.map((item) => item.key)
);

const PERMISSION_ALIASES: Record<string, AdminPermissionKey> = {
  manage_finance: "manage_payouts",
  financial_operator: "manage_payouts",
  manage_ads: "manage_adverts",
  manage_staff: "manage_team",
  view_audit_logs: "view_logs",
  view_reports: "view_analytics",
};

export interface StaffRolePreset {
  id: string;
  name: string;
  description: string;
  allowedPortals: AdminPortalScope[];
  permissions: AdminPermissionKey[];
  suggestedLocation: string;
}

export const STAFF_ROLE_PRESETS: readonly StaffRolePreset[] = [
  {
    id: "anytrader_ops_lead",
    name: "AnyTrader Operations Lead",
    description: "Runs day-to-day AnyTrader verifications, jobs, disputes, categories, and support — no AnyRoller access.",
    allowedPortals: ["anytrader"],
    permissions: [
      "view_analytics",
      "view_logs",
      "manage_users",
      "manage_jobs",
      "manage_disputes",
      "manage_categories",
      "manage_supply_network",
      "manage_support",
    ],
    suggestedLocation: "AnyTrader UK Ops Hub",
  },
  {
    id: "anytrader_finance",
    name: "AnyTrader Finance & Payouts",
    description: "Handles AnyTrader escrow reconciliation, trader payouts, subscriptions, and disputes only.",
    allowedPortals: ["anytrader"],
    permissions: [
      "view_analytics",
      "view_logs",
      "manage_payouts",
      "manage_billing",
      "manage_disputes",
    ],
    suggestedLocation: "AnyTrader Finance Desk",
  },
  {
    id: "anytrader_marketing",
    name: "AnyTrader Adverts & Growth",
    description: "Scoped strictly to ad campaigns, affiliate links, and read-only analytics.",
    allowedPortals: ["anytrader"],
    permissions: ["view_analytics", "manage_adverts"],
    suggestedLocation: "AnyTrader Marketing Desk",
  },
  {
    id: "anytrader_support_ro",
    name: "AnyTrader Support (Read-Only)",
    description: "Read-only visibility into AnyTrader dashboards, users, jobs, and logs for customer support.",
    allowedPortals: ["anytrader"],
    permissions: ["view_analytics", "view_logs"],
    suggestedLocation: "AnyTrader Support Hub",
  },
  {
    id: "anyroller_dispatch_lead",
    name: "AnyRoller Dispatch & Fleet Lead",
    description: "Runs AnyRoller live dispatch, zones, driver onboarding, SOS safety, and tickets — zero AnyTrader access.",
    allowedPortals: ["anyroller"],
    permissions: [
      "view_analytics",
      "view_logs",
      "manage_rides",
      "manage_drivers",
      "manage_sos",
      "manage_support",
    ],
    suggestedLocation: "AnyRoller Dispatch Center",
  },
  {
    id: "anyroller_finance",
    name: "AnyRoller Driver Payouts",
    description: "Manages AnyRoller driver payouts and ride billing without touching AnyTrader accounts.",
    allowedPortals: ["anyroller"],
    permissions: ["view_analytics", "view_logs", "manage_payouts", "manage_drivers"],
    suggestedLocation: "AnyRoller Finance Desk",
  },
  {
    id: "anyroller_safety_sos",
    name: "AnyRoller 24/7 Safety & SOS Desk",
    description: "Dedicated incident desk for live SOS alerts, ride monitoring, and support tickets.",
    allowedPortals: ["anyroller"],
    permissions: ["view_analytics", "manage_sos", "manage_support"],
    suggestedLocation: "AnyRoller Safety Hub",
  },
  {
    id: "ecosystem_manager",
    name: "Ecosystem Partner Manager",
    description: "Isolated strictly to the Ecosystem Partner & Campaign portal — cannot access AnyTrader or AnyRoller consoles.",
    allowedPortals: ["ecosystem"],
    permissions: ["view_analytics", "manage_ecosystem"],
    suggestedLocation: "Partnerships Hub",
  },
] as const;

const SUPER_ADMIN_PERMISSIONS = new Set<string>([
  "manage_team",
  "manage_settings",
  "super_admin",
  "all",
]);

const MUTATING_PERMISSIONS = new Set<string>(
  ADMIN_PERMISSION_CATALOG.filter((p) => p.mutating).map((p) => p.key)
);

const ANYTRADER_ONLY_PERMISSIONS = new Set<string>([
  "manage_users",
  "manage_jobs",
  "manage_disputes",
  "manage_billing",
  "manage_adverts",
  "manage_categories",
  "manage_supply_network",
  "manage_compliance",
  "manage_ai_ops",
]);

const ANYROLLER_ONLY_PERMISSIONS = new Set<string>([
  "manage_rides",
  "manage_drivers",
  "manage_sos",
]);

export function normalizeAdminPermissions(raw?: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const item of raw) {
    const cleaned = String(item || "").trim().toLowerCase();
    if (!cleaned) continue;
    if (cleaned === "super_admin" || cleaned === "all") {
      out.add(cleaned);
      continue;
    }
    const mapped = PERMISSION_ALIASES[cleaned] || cleaned;
    if (VALID_ADMIN_PERMISSION_KEYS.has(mapped)) {
      out.add(mapped);
    }
  }
  return Array.from(out);
}

export function normalizeAllowedPortals(
  rawPortals?: unknown,
  permissions?: string[],
  role?: string | null,
  isSuperAdmin: boolean = false
): AdminPortalScope[] {
  const normalizedRole = String(role || "").trim().toLowerCase();
  if (normalizedRole === "ecosystem_manager") {
    return ["ecosystem"];
  }
  if (isSuperAdmin) {
    return [...ALL_ADMIN_PORTALS];
  }

  if (Array.isArray(rawPortals) && rawPortals.length > 0) {
    const valid = new Set<AdminPortalScope>();
    for (const entry of rawPortals) {
      const p = String(entry || "").trim().toLowerCase();
      if (p === "anytrader" || p === "anyroller" || p === "ecosystem") {
        valid.add(p);
      }
    }
    if (valid.size > 0) {
      return ALL_ADMIN_PORTALS.filter((p) => valid.has(p));
    }
  }

  // Infer from explicit granular permissions if no explicit portal list was stored
  const perms = normalizeAdminPermissions(permissions);
  if (perms.length > 0) {
    const inferred = new Set<AdminPortalScope>();
    for (const p of perms) {
      if (ANYTRADER_ONLY_PERMISSIONS.has(p)) inferred.add("anytrader");
      if (ANYROLLER_ONLY_PERMISSIONS.has(p)) inferred.add("anyroller");
      if (p === "manage_ecosystem") inferred.add("ecosystem");
    }
    if (inferred.size > 0) {
      return ALL_ADMIN_PORTALS.filter((p) => inferred.has(p));
    }
    // Shared-only permissions (e.g. view_logs, manage_payouts) default to anytrader unless explicitly granted others
    return ["anytrader"];
  }

  return [...ALL_ADMIN_PORTALS];
}

export function deriveAdminTierFromPermissions(
  permissions: string[],
  role?: string | null
): AdminCapabilityTier {
  const normalizedRole = String(role || "").trim().toLowerCase();
  if (normalizedRole === "super_admin") {
    return "super_admin";
  }
  const normalized = normalizeAdminPermissions(permissions);
  if (normalized.some((p) => SUPER_ADMIN_PERMISSIONS.has(p))) {
    return "super_admin";
  }
  if (normalized.some((p) => MUTATING_PERMISSIONS.has(p))) {
    return "financial_operator";
  }
  return "support_readonly";
}

export interface ResolvedAdminAccess {
  tier: AdminCapabilityTier;
  isReadOnly: boolean;
  canMutate: boolean;
  canSuperAdmin: boolean;
  isSuperAdmin: boolean;
  isEcosystemManagerOnly: boolean;
  allowedPortals: AdminPortalScope[];
  permissions: string[];
  hasUnrestrictedPermissions: boolean;
  assignedLocation: string;
  label: string;
}

export function resolveAdminAccess(
  claims?: Record<string, any> | null,
  profile?: Record<string, any> | null,
  adminDoc?: Record<string, any> | null
): ResolvedAdminAccess {
  const docRole = String(adminDoc?.role || "").trim().toLowerCase();
  const profileRole = String(profile?.role || "").trim().toLowerCase();
  const claimIsAdmin = claims?.admin === true || claims?.isAdmin === true;
  const claimIsEcosystemManager = claims?.ecosystemManager === true;

  // Strict Ecosystem Manager isolation: never promote to full platform admin unless explicitly granted super_admin
  const isEcosystemManagerOnly =
    !claimIsAdmin &&
    (claimIsEcosystemManager ||
      docRole === "ecosystem_manager" ||
      profileRole === "ecosystem_manager");

  const assignedLocation = String(
    adminDoc?.assignedLocation ||
      claims?.assignedLocation ||
      profile?.assignedLocation ||
      ""
  )
    .trim()
    .slice(0, 80);

  if (isEcosystemManagerOnly) {
    const ecoPerms = normalizeAdminPermissions(
      adminDoc?.permissions || profile?.permissions || ["view_analytics", "manage_ecosystem"]
    );
    const effectivePerms = ecoPerms.length > 0 ? ecoPerms : ["view_analytics", "manage_ecosystem"];
    const canMutateEco = effectivePerms.includes("manage_ecosystem");
    return {
      tier: canMutateEco ? "financial_operator" : "support_readonly",
      isReadOnly: !canMutateEco,
      canMutate: canMutateEco,
      canSuperAdmin: false,
      isSuperAdmin: false,
      isEcosystemManagerOnly: true,
      allowedPortals: ["ecosystem"],
      permissions: effectivePerms,
      hasUnrestrictedPermissions: false,
      assignedLocation,
      label: canMutateEco ? "Ecosystem Manager" : "Ecosystem (Read-Only)",
    };
  }

  // Extract explicit granular permissions if present
  const rawPermissions =
    (Array.isArray(adminDoc?.permissions) && adminDoc.permissions.length > 0
      ? adminDoc.permissions
      : null) ||
    (Array.isArray(profile?.permissions) && profile.permissions.length > 0
      ? profile.permissions
      : null) ||
    (Array.isArray(profile?.adminPermissions) && profile.adminPermissions.length > 0
      ? profile.adminPermissions
      : null);

  const normalizedPermissions = normalizeAdminPermissions(rawPermissions);
  const explicitTier =
    claims?.adminTier ||
    claims?.capabilityTier ||
    adminDoc?.adminTier ||
    adminDoc?.capabilityTier ||
    profile?.adminTier ||
    profile?.capabilityTier;

  let tier: AdminCapabilityTier = "support_readonly";

  if (
    explicitTier === "support_readonly" ||
    explicitTier === "financial_operator" ||
    explicitTier === "super_admin"
  ) {
    tier = explicitTier;
  } else if (
    claims?.isSuperAdmin === true ||
    adminDoc?.isSuperAdmin === true ||
    profile?.isSuperAdmin === true ||
    docRole === "super_admin" ||
    profileRole === "super_admin"
  ) {
    tier = "super_admin";
  } else if (normalizedPermissions.length > 0) {
    tier = deriveAdminTierFromPermissions(normalizedPermissions, docRole || profileRole);
  } else if (
    claimIsAdmin ||
    docRole === "admin" ||
    profileRole === "admin" ||
    profile?.isAdmin === true
  ) {
    // Unscoped bootstrap / primary platform admin with no restricted staff permission array
    tier = "super_admin";
  }

  const isSuperAdmin =
    tier === "super_admin" ||
    claims?.isSuperAdmin === true ||
    adminDoc?.isSuperAdmin === true ||
    normalizedPermissions.some((p) => SUPER_ADMIN_PERMISSIONS.has(p));

  const hasUnrestrictedPermissions =
    isSuperAdmin ||
    (normalizedPermissions.length === 0 &&
      (claimIsAdmin || docRole === "admin" || profileRole === "admin" || profile?.isAdmin === true) &&
      tier === "super_admin");

  const rawPortals =
    (Array.isArray(adminDoc?.allowedPortals) && adminDoc.allowedPortals.length > 0
      ? adminDoc.allowedPortals
      : null) ||
    (Array.isArray(claims?.allowedPortals) && claims.allowedPortals.length > 0
      ? claims.allowedPortals
      : null) ||
    (Array.isArray(profile?.allowedPortals) && profile.allowedPortals.length > 0
      ? profile.allowedPortals
      : null);

  const allowedPortals = normalizeAllowedPortals(
    rawPortals,
    normalizedPermissions,
    docRole || profileRole,
    isSuperAdmin
  );

  const isReadOnly = tier === "support_readonly";
  const canMutate = tier !== "support_readonly";
  const canSuperAdmin = isSuperAdmin;

  const label = isSuperAdmin
    ? "Super Admin"
    : tier === "financial_operator"
      ? allowedPortals.length === 1
        ? `${
            allowedPortals[0] === "anytrader"
              ? "AnyTrader"
              : allowedPortals[0] === "anyroller"
                ? "AnyRoller"
                : "Ecosystem"
          } Operator`
        : "Operations Admin"
      : "Support (Read-Only)";

  return {
    tier,
    isReadOnly,
    canMutate,
    canSuperAdmin,
    isSuperAdmin,
    isEcosystemManagerOnly: false,
    allowedPortals,
    permissions: hasUnrestrictedPermissions
      ? ADMIN_PERMISSION_CATALOG.map((p) => p.key)
      : normalizedPermissions,
    hasUnrestrictedPermissions,
    assignedLocation,
    label,
  };
}

export function canAccessPortalScope(
  access: ResolvedAdminAccess,
  portal: AdminPortalScope
): boolean {
  if (access.isSuperAdmin && !access.isEcosystemManagerOnly) {
    return true;
  }
  return access.allowedPortals.includes(portal);
}

/**
 * Checks whether an admin holds at least one of the required granular permissions.
 * - Super admins with unrestricted permissions always pass (unless ecosystem_manager only).
 * - Legacy financial_operator accounts with NO explicit permissions array retain tier compatibility
 *   for non-super-admin permissions.
 * - Staff with an explicit permissions array are strictly constrained to those permissions.
 */
export function hasGranularAdminPermission(
  access: ResolvedAdminAccess,
  required: AdminPermissionKey | readonly AdminPermissionKey[]
): boolean {
  const requiredList = Array.isArray(required) ? required : [required];
  if (requiredList.length === 0) return true;

  if (access.isSuperAdmin && !access.isEcosystemManagerOnly) {
    return true;
  }

  // Super-admin-only permissions cannot be satisfied by non-super-admin tiers
  const allSuperAdminOnly = requiredList.every((k) => SUPER_ADMIN_PERMISSIONS.has(k));
  if (allSuperAdminOnly) {
    return false;
  }

  if (access.permissions.length > 0) {
    const permSet = new Set(access.permissions);
    return requiredList.some((req) => permSet.has(req));
  }

  // Legacy fallback: unscoped support_readonly can only view analytics/logs
  if (access.tier === "support_readonly") {
    return requiredList.some((req) => req === "view_analytics" || req === "view_logs");
  }

  // Legacy fallback: unscoped financial_operator without explicit permission array
  return access.tier === "financial_operator";
}

const ANYTRADER_TAB_PERMISSIONS: Record<string, readonly AdminPermissionKey[]> = {
  users: ["manage_users", "view_analytics", "view_logs"],
  verifications: ["manage_users"],
  jobs: ["manage_jobs", "view_analytics", "view_logs"],
  guest_jobs: ["manage_jobs", "view_analytics"],
  disputes: ["manage_disputes", "manage_payouts"],
  reviews: ["manage_jobs", "manage_support"],
  advertising: ["manage_adverts"],
  affiliates: ["manage_adverts", "manage_billing"],
  supply_network: ["manage_supply_network", "manage_payouts"],
  categories: ["manage_categories"],
  trends: ["manage_categories", "view_analytics"],
  monetization: ["manage_billing", "manage_settings"],
  subscriptions: ["manage_billing", "manage_payouts"],
  reconciliation: ["manage_payouts", "manage_billing"],
  analytics: ["view_analytics", "manage_billing", "manage_adverts"],
  ops_health: ["view_analytics", "view_logs", "manage_settings"],
  insights: ["view_analytics", "manage_ai_ops"],
  sentinel_analytics: ["view_analytics", "manage_ai_ops"],
  ai_agents: ["manage_ai_ops", "manage_settings"],
  ai_intelligence: ["manage_ai_ops", "manage_settings"],
  risk: ["view_logs", "manage_users", "manage_disputes"],
  logs: ["view_logs"],
  security: ["view_logs", "manage_settings"],
  gdpr: ["manage_compliance", "manage_users"],
  broadcast: ["manage_support", "manage_settings"],
  team: ["manage_team"],
  settings: ["manage_settings"],
};

export function canAccessAnyTraderTab(
  access: ResolvedAdminAccess,
  tabId: string
): boolean {
  if (!canAccessPortalScope(access, "anytrader")) return false;
  if (access.isSuperAdmin) return true;

  // Hard guard: team & global settings always require super-admin / explicit permission
  if (tabId === "team") {
    return hasGranularAdminPermission(access, ["manage_team"]);
  }
  if (tabId === "settings") {
    return hasGranularAdminPermission(access, ["manage_settings"]);
  }

  const required = ANYTRADER_TAB_PERMISSIONS[tabId];
  if (!required) {
    return access.isSuperAdmin;
  }
  return hasGranularAdminPermission(access, required);
}

const ANYROLLER_SCREEN_PERMISSIONS: Record<string, readonly AdminPermissionKey[]> = {
  dashboard: ["view_analytics", "manage_rides", "manage_drivers", "manage_sos", "manage_payouts", "manage_support"],
  active_rides: ["manage_rides", "manage_sos", "view_analytics"],
  dispatch: ["manage_rides"],
  zones: ["manage_rides"],
  drivers: ["manage_drivers", "view_analytics"],
  riders: ["manage_drivers", "manage_support", "view_analytics"],
  documents: ["manage_drivers"],
  vehicles: ["manage_rides", "manage_drivers"],
  pricing: ["manage_rides", "manage_billing", "manage_settings"],
  tiers: ["manage_drivers", "manage_billing", "manage_settings"],
  priority: ["manage_rides", "manage_drivers"],
  payments: ["manage_payouts", "manage_billing"],
  sos: ["manage_sos", "manage_rides"],
  tickets: ["manage_support", "manage_sos", "manage_drivers"],
  settings: ["manage_settings"],
};

export function canAccessAnyRollerScreen(
  access: ResolvedAdminAccess,
  screenId: string
): boolean {
  if (!canAccessPortalScope(access, "anyroller")) return false;
  if (access.isSuperAdmin) return true;
  if (screenId === "settings") {
    return hasGranularAdminPermission(access, ["manage_settings"]);
  }
  const required = ANYROLLER_SCREEN_PERMISSIONS[screenId];
  if (!required) {
    return access.isSuperAdmin;
  }
  return hasGranularAdminPermission(access, required);
}

/**
 * Builds compact Firebase Auth custom claims (strictly well under Firebase's 1000-byte limit).
 * Full granular `permissions[]` and `assignedLocation` live authoritatively in `admins/{uid}`.
 */
export function buildCompactAdminClaims(params: {
  role: "admin" | "super_admin" | "ecosystem_manager";
  tier: AdminCapabilityTier;
  allowedPortals: AdminPortalScope[];
}): Record<string, any> {
  if (params.role === "ecosystem_manager") {
    return {
      admin: false,
      isAdmin: false,
      isSuperAdmin: false,
      ecosystemManager: true,
      adminTier: params.tier,
      allowedPortals: ["ecosystem"],
    };
  }
  const isSuper = params.tier === "super_admin" || params.role === "super_admin";
  return {
    admin: true,
    isAdmin: true,
    isSuperAdmin: isSuper,
    ecosystemManager: false,
    adminTier: params.tier,
    allowedPortals: isSuper ? [...ALL_ADMIN_PORTALS] : params.allowedPortals,
  };
}
