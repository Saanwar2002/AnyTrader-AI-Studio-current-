/**
 * Shared helpers for classifying pending invitations and detecting un-onboarded
 * business team member account stubs during Onboarding & Invite Acceptance.
 *
 * Pure module: safe for both browser React components and Node server commands.
 */

export type OnboardingInvitationKind = "admin" | "business_team";

export interface ClassifiedInvitationMatch {
  id: string;
  kind: OnboardingInvitationKind;
  invite: Record<string, any>;
}

/**
 * Distinguishes platform admin staff invitations (`type` unset or `"admin"`,
 * `role === "admin"`, no `businessId`) from workspace business team member
 * invitations (`type === "business_team"`, `role === "member"`, `businessId`).
 */
export function classifyInvitationKind(
  invite: Record<string, any> | null | undefined,
  invitationId?: string | null
): OnboardingInvitationKind {
  const type = String(invite?.type || "").trim().toLowerCase();
  const role = String(invite?.role || "").trim().toLowerCase();
  const businessId = typeof invite?.businessId === "string" ? invite.businessId.trim() : "";
  const id = typeof invitationId === "string" ? invitationId.trim() : "";

  if (
    type === "business_team" ||
    role === "member" ||
    id.startsWith("team_inv_") ||
    (businessId.length > 0 && role !== "admin" && type !== "admin")
  ) {
    return "business_team";
  }

  return "admin";
}

/**
 * Selects the highest-priority active (pending + non-expired) invitation for
 * onboarding without ever promoting a `business_team` invite to `"admin"`.
 */
export function selectActiveOnboardingInvitation(
  docs: Array<{ id: string; data: Record<string, any> }>,
  nowMs: number = Date.now()
): ClassifiedInvitationMatch | null {
  const active = docs.filter(({ data }) => {
    if (!data) return false;
    const status = String(data.status || "pending").trim().toLowerCase();
    if (status !== "pending") return false;
    if (data.expiresAt) {
      const expiresMs = Date.parse(String(data.expiresAt));
      if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
        return false;
      }
    }
    return true;
  });

  if (active.length === 0) return null;

  const classified: ClassifiedInvitationMatch[] = active.map(({ id, data }) => ({
    id,
    kind: classifyInvitationKind(data, id),
    invite: data,
  }));

  const adminInvite = classified.find((item) => item.kind === "admin");
  return adminInvite || classified[0];
}

/**
 * Detects a minimal `users/{uid}` document written solely by
 * `executeAcceptBusinessTeamInviteCommand` before the invitee has completed
 * profile onboarding (`role` and `name` are still missing).
 */
export function isIncompleteBusinessTeamStubProfile(
  profile: Record<string, any> | null | undefined
): boolean {
  if (!profile || typeof profile !== "object") return false;
  const hasTeamBinding = Boolean(
    (typeof profile.businessId === "string" && profile.businessId.trim().length > 0) ||
      (typeof profile.businessTeamRole === "string" && profile.businessTeamRole.trim().length > 0)
  );
  if (!hasTeamBinding) return false;

  const hasRole = typeof profile.role === "string" && profile.role.trim().length > 0;
  const hasName = typeof profile.name === "string" && profile.name.trim().length > 0;
  return !hasRole && !hasName;
}
