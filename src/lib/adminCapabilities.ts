import { useEffect, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../components/AuthProvider";

export type ClientAdminCapabilityTier =
  | "support_readonly"
  | "financial_operator"
  | "super_admin";

export interface ClientAdminCapabilities {
  tier: ClientAdminCapabilityTier;
  isReadOnly: boolean;
  canMutate: boolean;
  canSuperAdmin: boolean;
  label: string;
  loading: boolean;
}

/**
 * Mirrors server `resolveAdminCapabilityTier` (`src/server/adminGovernance.ts`) and
 * `firestore.rules` (`isMutatingAdmin` / `isSuperAdmin`) so read-only and financial-operator
 * admins see clear UI guards instead of hitting silent Firestore `PERMISSION_DENIED` errors.
 */
export function resolveClientAdminCapabilities(
  claims?: Record<string, any> | null,
  profile?: Record<string, any> | null,
  adminDoc?: Record<string, any> | null
): Omit<ClientAdminCapabilities, "loading"> {
  const explicit =
    claims?.adminTier ||
    claims?.capabilityTier ||
    adminDoc?.adminTier ||
    adminDoc?.capabilityTier ||
    profile?.adminTier ||
    profile?.capabilityTier;

  let tier: ClientAdminCapabilityTier = "super_admin";

  if (
    explicit === "support_readonly" ||
    explicit === "financial_operator" ||
    explicit === "super_admin"
  ) {
    tier = explicit;
  } else if (
    claims?.isSuperAdmin === true ||
    adminDoc?.isSuperAdmin === true ||
    profile?.isSuperAdmin === true ||
    profile?.role === "super_admin"
  ) {
    tier = "super_admin";
  } else {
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

    if (rawPermissions && rawPermissions.length > 0) {
      const permSet = new Set(
        rawPermissions.map((p: any) => String(p || "").trim().toLowerCase()).filter(Boolean)
      );
      if (
        permSet.has("manage_team") ||
        permSet.has("manage_settings") ||
        permSet.has("super_admin") ||
        permSet.has("all")
      ) {
        tier = "super_admin";
      } else if (
        permSet.has("manage_payouts") ||
        permSet.has("manage_billing") ||
        permSet.has("manage_finance") ||
        permSet.has("financial_operator") ||
        permSet.has("manage_users") ||
        permSet.has("manage_jobs") ||
        permSet.has("manage_disputes")
      ) {
        tier = "financial_operator";
      } else {
        tier = "support_readonly";
      }
    }
  }

  const isReadOnly = tier === "support_readonly";
  const canMutate = tier !== "support_readonly";
  const canSuperAdmin = tier === "super_admin";
  const label =
    tier === "super_admin"
      ? "Super Admin"
      : tier === "financial_operator"
        ? "Financial Operator"
        : "Support (Read-Only)";

  return {
    tier,
    isReadOnly,
    canMutate,
    canSuperAdmin,
    label,
  };
}

export function useAdminCapabilities(): ClientAdminCapabilities {
  const { user, profile } = useAuth();
  const [state, setState] = useState<ClientAdminCapabilities>(() => ({
    ...resolveClientAdminCapabilities(null, profile as any, null),
    loading: Boolean(user),
  }));

  useEffect(() => {
    let active = true;
    if (!user) {
      setState({
        ...resolveClientAdminCapabilities(null, null, null),
        loading: false,
      });
      return;
    }

    (async () => {
      try {
        const [tokenRes, adminSnap] = await Promise.all([
          user.getIdTokenResult().catch(() => null),
          getDoc(doc(db, "admins", user.uid)).catch(() => null),
        ]);
        if (!active) return;
        const adminData = adminSnap?.exists() ? adminSnap.data() : null;
        setState({
          ...resolveClientAdminCapabilities(tokenRes?.claims as any, profile as any, adminData),
          loading: false,
        });
      } catch {
        if (!active) return;
        setState({
          ...resolveClientAdminCapabilities(null, profile as any, null),
          loading: false,
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [user?.uid, (profile as any)?.adminTier, (profile as any)?.role]);

  return state;
}
