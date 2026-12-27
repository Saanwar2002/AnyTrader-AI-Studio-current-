import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../components/AuthProvider";
import {
  type AdminCapabilityTier,
  type AdminPermissionKey,
  type AdminPortalScope,
  type ResolvedAdminAccess,
  resolveAdminAccess,
  canAccessPortalScope,
  hasGranularAdminPermission,
  canAccessAnyTraderTab,
  canAccessAnyRollerScreen,
} from "./adminRbacPolicy";

export type ClientAdminCapabilityTier = AdminCapabilityTier;

export interface ClientAdminCapabilities extends ResolvedAdminAccess {
  loading: boolean;
  canAccessPortal: (portal: AdminPortalScope) => boolean;
  hasPermission: (required: AdminPermissionKey | readonly AdminPermissionKey[]) => boolean;
  canViewAnyTraderTab: (tabId: string) => boolean;
  canViewAnyRollerScreen: (screenId: string) => boolean;
}

/**
 * Unified client resolver backed by `src/lib/adminRbacPolicy.ts`.
 * Guaranteed zero drift with server `resolveAdminCapabilityTier` / `resolveAdminActorContext`
 * (`src/server/adminGovernance.ts`) and `firestore.rules`.
 */
export function resolveClientAdminCapabilities(
  claims?: Record<string, any> | null,
  profile?: Record<string, any> | null,
  adminDoc?: Record<string, any> | null
): Omit<ClientAdminCapabilities, "loading"> {
  const access = resolveAdminAccess(claims, profile, adminDoc);
  return {
    ...access,
    canAccessPortal: (portal) => canAccessPortalScope(access, portal),
    hasPermission: (required) => hasGranularAdminPermission(access, required),
    canViewAnyTraderTab: (tabId) => canAccessAnyTraderTab(access, tabId),
    canViewAnyRollerScreen: (screenId) => canAccessAnyRollerScreen(access, screenId),
  };
}

export function useAdminCapabilities(): ClientAdminCapabilities {
  const { user, profile } = useAuth();
  const [state, setState] = useState<ClientAdminCapabilities>(() => ({
    ...resolveClientAdminCapabilities(null, profile as any, null),
    loading: Boolean(user),
  }));

  const profileRole = (profile as any)?.role;
  const profileAdminTier = (profile as any)?.adminTier;
  const profileAssignedLocation = (profile as any)?.assignedLocation;
  const profileIsSuperAdmin = Boolean((profile as any)?.isSuperAdmin);
  const profilePortalsKey = Array.isArray((profile as any)?.allowedPortals)
    ? (profile as any).allowedPortals.join(",")
    : "";
  const profilePermsKey = Array.isArray((profile as any)?.permissions)
    ? (profile as any).permissions.join(",")
    : "";
  const profileSuspended = Boolean((profile as any)?.isDisabled || (profile as any)?.isSuspended);

  useEffect(() => {
    let active = true;
    if (!user) {
      setState({
        ...resolveClientAdminCapabilities(null, null, null),
        loading: false,
      });
      return;
    }

    let latestClaims: Record<string, any> | null = null;
    let latestAdminData: Record<string, any> | null = null;
    let lastAdminUpdatedAt: string | null = null;

    const recompute = () => {
      if (!active) return;
      const isSuspended =
        profileSuspended ||
        latestAdminData?.isDisabled === true ||
        latestAdminData?.isSuspended === true ||
        String(latestAdminData?.status || "").toLowerCase() === "suspended";

      if (isSuspended) {
        setState({
          ...resolveClientAdminCapabilities(null, null, null),
          loading: false,
        });
        return;
      }

      setState({
        ...resolveClientAdminCapabilities(latestClaims, profile as any, latestAdminData),
        loading: false,
      });
    };

    // Initial claims fetch
    user
      .getIdTokenResult()
      .then((tokenRes) => {
        if (!active) return;
        latestClaims = (tokenRes?.claims as any) || null;
        recompute();
      })
      .catch(() => {
        if (!active) return;
        recompute();
      });

    // Live single-document listener on `admins/{uid}` so Super Admin edits or revocations
    // immediately update the remote staff session's UI scope and trigger a fresh ID token pull.
    const unsubAdmin = onSnapshot(
      doc(db, "admins", user.uid),
      (adminSnap) => {
        if (!active) return;
        const nextData = adminSnap.exists() ? (adminSnap.data() as Record<string, any>) : null;
        const nextUpdatedAt = nextData?.updatedAt ? String(nextData.updatedAt) : null;
        const adminChangedAfterMount =
          lastAdminUpdatedAt !== null && nextUpdatedAt !== lastAdminUpdatedAt;
        const adminDeletedAfterMount = lastAdminUpdatedAt !== null && nextData === null;
        lastAdminUpdatedAt = nextUpdatedAt ?? (nextData ? "loaded" : "missing");
        latestAdminData = nextData;

        if (adminChangedAfterMount || adminDeletedAfterMount) {
          // Force-refresh Firebase ID token so updated/revoked custom claims apply immediately
          user
            .getIdTokenResult(true)
            .then((freshToken) => {
              if (!active) return;
              latestClaims = (freshToken?.claims as any) || null;
              recompute();
            })
            .catch(() => {
              recompute();
            });
        } else {
          recompute();
        }
      },
      () => {
        if (!active) return;
        latestAdminData = null;
        recompute();
      }
    );

    return () => {
      active = false;
      unsubAdmin();
    };
  }, [
    user?.uid,
    profileRole,
    profileAdminTier,
    profileAssignedLocation,
    profileIsSuperAdmin,
    profilePortalsKey,
    profilePermsKey,
    profileSuspended,
  ]);

  return state;
}
