import * as crypto from 'crypto';
import * as admin from 'firebase-admin';
import { dispatchTransactionalEmail, DispatchEmailResult } from './emailTransport';
import {
  type AdminCapabilityTier,
  type AdminPortalScope,
  deriveAdminTierFromPermissions as sharedDeriveAdminTierFromPermissions,
  normalizeAdminPermissions,
  normalizeAllowedPortals,
  buildCompactAdminClaims,
} from '../lib/adminRbacPolicy';
import {
  MEMBER_ID_COUNTER_DOC,
  MEMBER_ID_START_SEQUENCE,
  allocateUnifiedProfileIdFromHandle,
  computeUpgradedProfileId,
  readCounterInTx,
} from './unifiedIdEngine';

export class StaffInvitationError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400
  ) {
    super(message);
    this.name = 'StaffInvitationError';
  }
}

export type StaffInviteRole = 'admin' | 'ecosystem_manager';

export interface StaffAuthClient {
  getUser?: (uid: string) => Promise<any>;
  setCustomUserClaims: (uid: string, claims: Record<string, any>) => Promise<void>;
  revokeRefreshTokens?: (uid: string) => Promise<void>;
}

export interface CreateStaffInvitationInput {
  db: admin.firestore.Firestore | any;
  email: string;
  permissions: string[];
  allowedPortals?: AdminPortalScope[];
  assignedLocation?: string;
  role?: StaffInviteRole;
  invitedByUid: string;
  invitedByEmail?: string;
  appOrigin?: string;
  ttlHours?: number;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}

export interface CreateStaffInvitationResult {
  success: boolean;
  invitationId: string;
  email: string;
  expiresAt: string;
  status: 'pending' | 'delivery_failed';
  deliveryStatus: 'delivered' | 'unconfigured' | 'failed';
  allowedPortals: AdminPortalScope[];
  assignedLocation: string;
  role: StaffInviteRole;
  adminTier: DerivedStaffAdminTier;
  queueId?: string;
  error?: string;
}

const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function hashInvitationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export type DerivedStaffAdminTier = AdminCapabilityTier;

/**
 * Maps explicit staff invitation permissions to the least-privileged server capability tier.
 * Delegates to shared `src/lib/adminRbacPolicy.ts` for zero client/server drift.
 */
export function deriveAdminTierFromPermissions(permissions: string[]): DerivedStaffAdminTier {
  return sharedDeriveAdminTierFromPermissions(permissions);
}

function getDefaultAuthClient(authClient?: StaffAuthClient | null): StaffAuthClient | null {
  if (authClient) return authClient;
  if (typeof admin?.apps?.length === 'number' && admin.apps.length > 0 && typeof admin.auth === 'function') {
    return admin.auth() as unknown as StaffAuthClient;
  }
  return null;
}

/**
 * Best-effort sync of compact Firebase Auth custom claims (stays well under 1000 bytes).
 * Full granular `permissions[]` and `assignedLocation` remain authoritatively in `admins/{uid}`.
 */
export async function syncAdminCustomClaims(
  uid: string,
  params: {
    role: 'admin' | 'super_admin' | 'ecosystem_manager';
    tier: AdminCapabilityTier;
    allowedPortals: AdminPortalScope[];
  },
  authClient?: StaffAuthClient | null
): Promise<boolean> {
  try {
    const client = getDefaultAuthClient(authClient);
    if (!client || typeof client.setCustomUserClaims !== 'function') {
      return false;
    }
    let existingClaims: Record<string, any> = {};
    if (typeof client.getUser === 'function') {
      const userRecord = await client.getUser(uid).catch(() => null);
      existingClaims = (userRecord?.customClaims as Record<string, any>) || {};
    }
    const nextClaims = {
      ...existingClaims,
      ...buildCompactAdminClaims(params),
    };
    await client.setCustomUserClaims(uid, nextClaims);
    return true;
  } catch (err: any) {
    console.warn(`[syncAdminCustomClaims] Unable to sync auth claims for ${uid}:`, err?.message || err);
    return false;
  }
}

export async function clearAdminCustomClaims(
  uid: string,
  authClient?: StaffAuthClient | null
): Promise<boolean> {
  try {
    const client = getDefaultAuthClient(authClient);
    if (!client || typeof client.setCustomUserClaims !== 'function') {
      return false;
    }
    let existingClaims: Record<string, any> = {};
    if (typeof client.getUser === 'function') {
      const userRecord = await client.getUser(uid).catch(() => null);
      existingClaims = (userRecord?.customClaims as Record<string, any>) || {};
    }
    const nextClaims: Record<string, any> = { ...existingClaims };
    delete nextClaims.admin;
    delete nextClaims.isAdmin;
    delete nextClaims.superAdmin;
    delete nextClaims.isSuperAdmin;
    delete nextClaims.ecosystemManager;
    delete nextClaims.adminTier;
    delete nextClaims.allowedPortals;
    if (nextClaims.role === 'admin' || nextClaims.role === 'super_admin' || nextClaims.role === 'ecosystem_manager') {
      delete nextClaims.role;
    }
    await client.setCustomUserClaims(uid, nextClaims);
    return true;
  } catch (err: any) {
    console.warn(`[clearAdminCustomClaims] Unable to clear auth claims for ${uid}:`, err?.message || err);
    return false;
  }
}

export async function revokeStaffRefreshTokens(
  uid: string,
  authClient?: StaffAuthClient | null
): Promise<boolean> {
  try {
    const client = getDefaultAuthClient(authClient);
    if (!client || typeof client.revokeRefreshTokens !== 'function') {
      return false;
    }
    await client.revokeRefreshTokens(uid);
    return true;
  } catch (err: any) {
    console.warn(`[revokeStaffRefreshTokens] Unable to revoke refresh tokens for ${uid}:`, err?.message || err);
    return false;
  }
}

function resolveEffectiveInviteRole(
  requestedRole: unknown,
  allowedPortals: AdminPortalScope[]
): StaffInviteRole {
  if (requestedRole === 'ecosystem_manager') return 'ecosystem_manager';
  if (allowedPortals.length === 1 && allowedPortals[0] === 'ecosystem') {
    return 'ecosystem_manager';
  }
  return 'admin';
}

function sanitizeAssignedLocation(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 80);
}

function deriveStaffDisplayName(
  existingName: unknown,
  callerName: unknown,
  email: string
): string {
  const fromExisting = typeof existingName === 'string' ? existingName.trim() : '';
  if (fromExisting) return fromExisting.slice(0, 100);
  const fromCaller = typeof callerName === 'string' ? callerName.trim() : '';
  if (fromCaller) return fromCaller.slice(0, 100);
  const localPart = String(email || '').split('@')[0] || '';
  const cleaned = localPart
    .replace(/[._+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Staff Member';
  return cleaned
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ')
    .slice(0, 100);
}

/**
 * Persists a durable, expiring, SHA-256 token-hashed staff invitation in `invitations/{id}`
 * including portal isolation (`allowedPortals`), regional hub (`assignedLocation`), and granular permissions.
 */
export async function createAndDispatchStaffInvitation(
  input: CreateStaffInvitationInput
): Promise<CreateStaffInvitationResult> {
  if (!input.db) {
    throw new StaffInvitationError('Database service unavailable', 503);
  }
  const normalizedEmail = (input.email || '').trim().toLowerCase();
  if (!normalizedEmail || !BASIC_EMAIL_REGEX.test(normalizedEmail)) {
    throw new StaffInvitationError('Valid recipient email address is required', 400);
  }
  if (!Array.isArray(input.permissions) || input.permissions.length === 0) {
    throw new StaffInvitationError('At least one staff permission must be specified', 400);
  }
  if (!input.invitedByUid) {
    throw new StaffInvitationError('Authenticated inviter UID is required', 401);
  }

  const sanitizedPermissions = normalizeAdminPermissions(input.permissions);
  if (sanitizedPermissions.length === 0) {
    throw new StaffInvitationError('At least one valid permission string is required', 400);
  }

  const derivedTier = deriveAdminTierFromPermissions(sanitizedPermissions);
  const isSuperAdmin = derivedTier === 'super_admin';
  const effectivePortals = normalizeAllowedPortals(
    input.allowedPortals,
    sanitizedPermissions,
    input.role,
    isSuperAdmin
  );
  const effectiveRole: StaffInviteRole = isSuperAdmin
    ? 'admin'
    : resolveEffectiveInviteRole(input.role, effectivePortals);
  const finalPortals: AdminPortalScope[] =
    effectiveRole === 'ecosystem_manager' ? ['ecosystem'] : effectivePortals;
  const assignedLocation = sanitizeAssignedLocation(input.assignedLocation);

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const ttlHours = Math.max(1, Math.min(168, Number(input.ttlHours) || 72));
  const expiresAt = new Date(nowMs + ttlHours * 3_600_000).toISOString();

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashInvitationToken(rawToken);
  const invitationId = `inv_${nowMs}_${crypto.randomBytes(6).toString('hex')}`;

  const serverTs =
    typeof admin?.firestore?.FieldValue?.serverTimestamp === 'function'
      ? admin.firestore.FieldValue.serverTimestamp()
      : nowIso;

  const invRef = input.db.collection('invitations').doc(invitationId);
  await invRef.set({
    id: invitationId,
    email: normalizedEmail,
    role: effectiveRole,
    adminTier: derivedTier,
    allowedPortals: finalPortals,
    assignedLocation,
    permissions: sanitizedPermissions,
    status: 'pending',
    deliveryStatus: 'pending',
    tokenHash,
    expiresAt,
    invitedBy: input.invitedByUid,
    invitedByEmail: input.invitedByEmail || null,
    createdAt: serverTs,
    createdAtIso: nowIso,
    updatedAt: nowIso,
  });

  const baseOrigin =
    (input.appOrigin || process.env.APP_URL || process.env.PUBLIC_APP_URL || '').replace(/\/+$/, '') ||
    'https://anytrader.app';
  const inviteLink = `${baseOrigin}/admin-invite?id=${encodeURIComponent(invitationId)}&token=${encodeURIComponent(rawToken)}`;
  const portalSummary = finalPortals.map((p) => p.toUpperCase()).join(', ');

  const emailResult: DispatchEmailResult = await dispatchTransactionalEmail({
    db: input.db,
    to: normalizedEmail,
    subject: 'AnyEcosystem Admin Staff Invitation',
    text: `You have been invited to join AnyEcosystem Admin Staff (Portals: ${portalSummary}${assignedLocation ? ` · Hub: ${assignedLocation}` : ''}). Accept your invitation before ${expiresAt}: ${inviteLink}`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #000000; border-radius: 12px; overflow: hidden;">
        <div style="background: #0f172a; color: #ffffff; padding: 20px 24px;">
          <h2 style="margin: 0; font-size: 18px;">AnyEcosystem Staff Invitation</h2>
        </div>
        <div style="padding: 24px; color: #000000;">
          <p>You have been invited to join the administration team for <strong>${portalSummary}</strong> with <strong>${sanitizedPermissions.length}</strong> permission(s)${assignedLocation ? ` (${assignedLocation})` : ''}.</p>
          <p style="font-size: 13px;">This invitation expires on <strong>${expiresAt}</strong>.</p>
          <p style="margin: 24px 0;">
            <a href="${inviteLink}" style="background: #0f172a; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: 700;">Accept Staff Invitation</a>
          </p>
        </div>
      </div>
    `,
    metadata: {
      type: 'staff_invitation',
      invitationId,
      invitedBy: input.invitedByUid,
      allowedPortals: finalPortals,
      assignedLocation,
    },
    env: input.env,
    fetchFn: input.fetchFn,
  });

  if (!emailResult.delivered) {
    await invRef.set(
      {
        status: 'delivery_failed',
        deliveryStatus: emailResult.status,
        deliveryError: emailResult.error || 'Email delivery failed',
        emailQueueId: emailResult.queueId || null,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
    return {
      success: false,
      invitationId,
      email: normalizedEmail,
      expiresAt,
      status: 'delivery_failed',
      deliveryStatus: emailResult.status,
      allowedPortals: finalPortals,
      assignedLocation,
      role: effectiveRole,
      adminTier: derivedTier,
      queueId: emailResult.queueId,
      error:
        emailResult.error ||
        'Invitation email could not be delivered. Verify SENDGRID_API_KEY or RESEND_API_KEY configuration.',
    };
  }

  await invRef.set(
    {
      status: 'pending',
      deliveryStatus: 'delivered',
      emailQueueId: emailResult.queueId || null,
      providerMessageId: emailResult.providerMessageId || null,
      sentAt: emailResult.timestamp,
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );

  return {
    success: true,
    invitationId,
    email: normalizedEmail,
    expiresAt,
    status: 'pending',
    deliveryStatus: 'delivered',
    allowedPortals: finalPortals,
    assignedLocation,
    role: effectiveRole,
    adminTier: derivedTier,
    queueId: emailResult.queueId,
  };
}

/**
 * Verifies an invitation token hash, expiry, status, and recipient verified email before accepting,
 * persists complete unified `admins/{uid}` + `users/{uid}` (including sequential `A-10001+` memberId, name, email),
 * and syncs compact Firebase Auth custom claims.
 */
export async function acceptStaffInvitationToken(params: {
  db: admin.firestore.Firestore | any;
  invitationId: string;
  token: string;
  callerUid: string;
  callerEmail?: string;
  callerName?: string;
  emailVerified?: boolean;
  authClient?: StaffAuthClient | null;
}): Promise<{
  invitationId: string;
  status: 'accepted';
  role: StaffInviteRole;
  permissions: string[];
  allowedPortals: AdminPortalScope[];
  assignedLocation: string;
  adminTier: DerivedStaffAdminTier;
  memberId: string;
  name: string;
  claimsSynced: boolean;
}> {
  const { db, invitationId, token, callerUid, callerEmail, callerName, emailVerified, authClient } = params;
  if (!db) throw new StaffInvitationError('Database unavailable', 503);
  if (!invitationId || !token) {
    throw new StaffInvitationError('invitationId and token are required', 400);
  }
  if (!callerUid || !callerEmail || emailVerified !== true) {
    throw new StaffInvitationError('Verified recipient account email is required to accept invitation', 403);
  }

  const presentedHash = hashInvitationToken(token.trim());
  const invRef = db.collection('invitations').doc(invitationId);

  const accepted = await db.runTransaction(async (tx: any) => {
    const adminRef = db.collection('admins').doc(callerUid);
    const userRef = db.collection('users').doc(callerUid);

    // Phase 1 (READS before any WRITES for Firestore transaction compliance)
    const snap = await tx.get(invRef);
    if (!snap || !snap.exists) {
      throw new StaffInvitationError('Invitation not found', 404);
    }
    const existingUserSnap = await tx.get(userRef).catch(() => null);
    const existingUserData: Record<string, any> =
      existingUserSnap && (typeof existingUserSnap.exists === 'function' ? existingUserSnap.exists() : existingUserSnap.exists)
        ? ((typeof existingUserSnap.data === 'function' ? existingUserSnap.data() : existingUserSnap.data) || {})
        : {};

    const inv = snap.data() || {};
    if (inv.status !== 'pending') {
      throw new StaffInvitationError(`Invitation cannot be accepted in status '${inv.status}'`, 409);
    }
    if ((inv.email || '').toLowerCase() !== callerEmail.toLowerCase()) {
      throw new StaffInvitationError('Authenticated email does not match invitation recipient', 403);
    }
    if (!inv.expiresAt || Date.parse(inv.expiresAt) <= Date.now()) {
      throw new StaffInvitationError('Invitation has expired', 410);
    }
    if (!inv.tokenHash || inv.tokenHash !== presentedHash) {
      throw new StaffInvitationError('Invalid invitation token', 403);
    }

    const needsNewSequence = !existingUserData.memberId && typeof existingUserData.memberSequence !== 'number';
    const counterHandle = needsNewSequence
      ? await readCounterInTx(tx, db, MEMBER_ID_COUNTER_DOC, MEMBER_ID_START_SEQUENCE)
      : { ref: null, supported: false, nextSequence: MEMBER_ID_START_SEQUENCE };

    const nowIso = new Date().toISOString();
    const grantedPermissions = normalizeAdminPermissions(inv.permissions);
    const derivedTier = deriveAdminTierFromPermissions(grantedPermissions);
    const isSuperAdmin = derivedTier === 'super_admin';
    const allowedPortals = normalizeAllowedPortals(
      inv.allowedPortals,
      grantedPermissions,
      inv.role,
      isSuperAdmin
    );
    const effectiveRole: StaffInviteRole = isSuperAdmin
      ? 'admin'
      : resolveEffectiveInviteRole(inv.role, allowedPortals);
    const finalPortals: AdminPortalScope[] =
      effectiveRole === 'ecosystem_manager' ? ['ecosystem'] : allowedPortals;
    const assignedLocation = sanitizeAssignedLocation(inv.assignedLocation);

    const normalizedEmail = callerEmail.toLowerCase();
    const resolvedName = deriveStaffDisplayName(existingUserData.name, callerName, normalizedEmail);

    const unifiedProfileId = needsNewSequence
      ? allocateUnifiedProfileIdFromHandle({
          tx,
          counterHandle,
          uid: callerUid,
          role: effectiveRole,
          accountType: 'admin',
          nowIso,
        })
      : computeUpgradedProfileId({
          uid: callerUid,
          existingUser: existingUserData,
          newRole: effectiveRole,
          newAccountType: 'admin',
        });

    // Phase 2 (WRITES)
    await tx.set(
      invRef,
      { status: 'accepted', acceptedBy: callerUid, acceptedAt: nowIso, updatedAt: nowIso },
      { merge: true }
    );
    await tx.set(
      adminRef,
      {
        uid: callerUid,
        email: normalizedEmail,
        name: resolvedName,
        memberId: unifiedProfileId.memberId,
        role: effectiveRole,
        adminTier: derivedTier,
        isSuperAdmin,
        allowedPortals: finalPortals,
        assignedLocation,
        permissions: grantedPermissions,
        isDisabled: false,
        isSuspended: false,
        status: 'active',
        invitationId,
        grantedBy: inv.invitedBy,
        grantedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    const userPayload: Record<string, any> = {
      uid: callerUid,
      email: normalizedEmail,
      name: resolvedName,
      accountType: 'admin',
      role: effectiveRole,
      memberId: unifiedProfileId.memberId,
      originalMemberId: unifiedProfileId.originalMemberId,
      previousMemberIds: unifiedProfileId.previousMemberIds,
      adminTier: derivedTier,
      isSuperAdmin,
      allowedPortals: finalPortals,
      assignedLocation,
      permissions: grantedPermissions,
      adminPermissions: grantedPermissions,
      isDisabled: false,
      isSuspended: false,
      status: 'active',
      updatedAt: nowIso,
    };
    if (typeof unifiedProfileId.memberSequence === 'number') {
      userPayload.memberSequence = unifiedProfileId.memberSequence;
    }
    if (!existingUserData.createdAt) {
      userPayload.createdAt = nowIso;
    }

    await tx.set(userRef, userPayload, { merge: true });

    return {
      invitationId,
      status: 'accepted' as const,
      role: effectiveRole,
      permissions: grantedPermissions,
      allowedPortals: finalPortals,
      assignedLocation,
      adminTier: derivedTier,
      memberId: unifiedProfileId.memberId,
      name: resolvedName,
    };
  });

  const claimsSynced = await syncAdminCustomClaims(
    callerUid,
    {
      role: accepted.adminTier === 'super_admin' ? 'super_admin' : accepted.role,
      tier: accepted.adminTier,
      allowedPortals: accepted.allowedPortals,
    },
    authClient
  );

  return {
    ...accepted,
    claimsSynced,
  };
}

export interface UpdateStaffAdminAccessInput {
  db: admin.firestore.Firestore | any;
  targetUid: string;
  actorUid: string;
  actorEmail?: string;
  permissions: string[];
  allowedPortals?: AdminPortalScope[];
  assignedLocation?: string;
  role?: StaffInviteRole;
  authClient?: StaffAuthClient | null;
}

/**
 * Live Super Admin command to adjust an existing staff member's allowed portals,
 * granular permissions, and regional office/hub tag (`PATCH /api/admin/staff/:uid/access`).
 * Immediately syncs custom claims AND revokes refresh tokens so stale portal grants cannot persist.
 */
export async function updateStaffAdminAccessCommand(
  input: UpdateStaffAdminAccessInput
): Promise<{
  success: true;
  uid: string;
  role: StaffInviteRole;
  adminTier: DerivedStaffAdminTier;
  allowedPortals: AdminPortalScope[];
  assignedLocation: string;
  permissions: string[];
  claimsSynced: boolean;
  tokensRevoked: boolean;
}> {
  if (!input.db) {
    throw new StaffInvitationError('Database unavailable', 503);
  }
  const targetUid = String(input.targetUid || '').trim();
  if (!targetUid) {
    throw new StaffInvitationError('Target staff UID is required', 400);
  }
  if (targetUid === input.actorUid) {
    throw new StaffInvitationError('Super Admins cannot downgrade their own active session scope.', 400);
  }
  const sanitizedPermissions = normalizeAdminPermissions(input.permissions);
  if (sanitizedPermissions.length === 0) {
    throw new StaffInvitationError('At least one valid permission is required', 400);
  }

  const derivedTier = deriveAdminTierFromPermissions(sanitizedPermissions);
  const isSuperAdmin = derivedTier === 'super_admin';
  const normalizedPortals = normalizeAllowedPortals(
    input.allowedPortals,
    sanitizedPermissions,
    input.role,
    isSuperAdmin
  );
  const effectiveRole: StaffInviteRole = isSuperAdmin
    ? 'admin'
    : resolveEffectiveInviteRole(input.role, normalizedPortals);
  const finalPortals: AdminPortalScope[] =
    effectiveRole === 'ecosystem_manager' ? ['ecosystem'] : normalizedPortals;
  const assignedLocation = sanitizeAssignedLocation(input.assignedLocation);
  const nowIso = new Date().toISOString();

  const adminRef = input.db.collection('admins').doc(targetUid);
  const userRef = input.db.collection('users').doc(targetUid);
  const existingUserSnap = await userRef.get();
  const existingAdminSnap = await adminRef.get();
  if (!existingUserSnap?.exists && !existingAdminSnap?.exists) {
    throw new StaffInvitationError('Target staff account not found', 404);
  }

  const existingAdminData = existingAdminSnap?.exists ? existingAdminSnap.data() || {} : {};
  const existingUserData = existingUserSnap?.exists ? existingUserSnap.data() || {} : {};

  const targetEmail =
    existingAdminData.email ||
    existingUserData.email ||
    '';
  const targetName = deriveStaffDisplayName(
    existingUserData.name || existingAdminData.name,
    '',
    targetEmail
  );

  await adminRef.set(
    {
      uid: targetUid,
      email: targetEmail,
      name: targetName,
      role: effectiveRole,
      adminTier: derivedTier,
      isSuperAdmin,
      allowedPortals: finalPortals,
      assignedLocation,
      permissions: sanitizedPermissions,
      updatedBy: input.actorUid,
      updatedAt: nowIso,
    },
    { merge: true }
  );

  await userRef.set(
    {
      uid: targetUid,
      email: targetEmail,
      name: targetName,
      role: effectiveRole,
      adminTier: derivedTier,
      isSuperAdmin,
      allowedPortals: finalPortals,
      assignedLocation,
      permissions: sanitizedPermissions,
      adminPermissions: sanitizedPermissions,
      updatedAt: nowIso,
    },
    { merge: true }
  );

  await input.db.collection('admin_audit_logs').add({
    action: 'STAFF_ACCESS_SCOPE_UPDATED',
    adminUid: input.actorUid,
    adminEmail: input.actorEmail || '',
    targetUid,
    targetEmail,
    role: effectiveRole,
    adminTier: derivedTier,
    allowedPortals: finalPortals,
    assignedLocation,
    permissions: sanitizedPermissions,
    timestamp: nowIso,
  });

  const claimsSynced = await syncAdminCustomClaims(
    targetUid,
    {
      role: isSuperAdmin ? 'super_admin' : effectiveRole,
      tier: derivedTier,
      allowedPortals: finalPortals,
    },
    input.authClient
  );
  const tokensRevoked = await revokeStaffRefreshTokens(targetUid, input.authClient);

  return {
    success: true,
    uid: targetUid,
    role: effectiveRole,
    adminTier: derivedTier,
    allowedPortals: finalPortals,
    assignedLocation,
    permissions: sanitizedPermissions,
    claimsSynced,
    tokensRevoked,
  };
}

export interface RevokeStaffAdminAccessInput {
  db: admin.firestore.Firestore | any;
  targetUid: string;
  actorUid: string;
  actorEmail?: string;
  reason?: string;
  authClient?: StaffAuthClient | null;
}

/**
 * Permanently revokes a staff member's administrative privileges:
 * 1. Deletes `admins/{uid}`
 * 2. Downgrades `users/{uid}` to a non-admin standard account and clears admin fields
 * 3. Strips Firebase Auth admin custom claims AND revokes active refresh tokens immediately
 * 4. Records an immutable `STAFF_ACCESS_REVOKED` audit log entry
 */
export async function revokeStaffAdminAccessCommand(
  input: RevokeStaffAdminAccessInput
): Promise<{
  success: true;
  uid: string;
  targetEmail: string;
  memberId: string | null;
  claimsCleared: boolean;
  tokensRevoked: boolean;
}> {
  if (!input.db) {
    throw new StaffInvitationError('Database unavailable', 503);
  }
  const targetUid = String(input.targetUid || '').trim();
  if (!targetUid) {
    throw new StaffInvitationError('Target staff UID is required', 400);
  }
  if (targetUid === input.actorUid) {
    throw new StaffInvitationError('Super Admins cannot revoke their own administrative access.', 400);
  }

  const adminRef = input.db.collection('admins').doc(targetUid);
  const userRef = input.db.collection('users').doc(targetUid);
  const [existingAdminSnap, existingUserSnap] = await Promise.all([
    adminRef.get(),
    userRef.get(),
  ]);

  if (!existingAdminSnap?.exists && !existingUserSnap?.exists) {
    throw new StaffInvitationError('Target staff account not found', 404);
  }

  const existingAdminData = existingAdminSnap?.exists ? existingAdminSnap.data() || {} : {};
  const existingUserData = existingUserSnap?.exists ? existingUserSnap.data() || {} : {};
  const targetEmail = existingAdminData.email || existingUserData.email || '';
  const nowIso = new Date().toISOString();
  const reason = String(input.reason || 'Administrative access revoked by Super Admin').trim().slice(0, 300);

  if (existingAdminSnap?.exists && typeof adminRef.delete === 'function') {
    await adminRef.delete();
  }

  let revertedMemberId: string | null = null;
  const priorMemberId =
    typeof existingUserData.memberId === 'string' && existingUserData.memberId.trim()
      ? existingUserData.memberId.trim()
      : null;

  if (existingUserSnap?.exists) {
    const downgradedMember = computeUpgradedProfileId({
      uid: targetUid,
      existingUser: existingUserData,
      newRole: 'homeowner',
      newAccountType: 'consumer',
    });
    revertedMemberId = downgradedMember.memberId;

    const existingCapabilities: string[] = Array.isArray(existingUserData.capabilities)
      ? existingUserData.capabilities.map((c: unknown) => String(c).trim().toLowerCase()).filter(Boolean)
      : [];
    const nextCapabilities = Array.from(
      new Set([...existingCapabilities.filter((c) => c !== 'admin' && c !== 'ecosystem_manager'), 'homeowner'])
    );

    await userRef.set(
      {
        role: 'homeowner',
        accountType: 'consumer',
        capabilities: nextCapabilities,
        memberId: downgradedMember.memberId,
        originalMemberId: downgradedMember.originalMemberId,
        previousMemberIds: downgradedMember.previousMemberIds,
        ...(downgradedMember.memberSequence !== null ? { memberSequence: downgradedMember.memberSequence } : {}),
        isSuperAdmin: false,
        adminTier: null,
        allowedPortals: [],
        assignedLocation: '',
        permissions: [],
        adminPermissions: [],
        adminAccessRevokedAt: nowIso,
        adminAccessRevokedBy: input.actorUid,
        adminAccessRevokeReason: reason,
        updatedAt: nowIso,
      },
      { merge: true }
    );
  }

  const claimsCleared = await clearAdminCustomClaims(targetUid, input.authClient);
  const tokensRevoked = await revokeStaffRefreshTokens(targetUid, input.authClient);

  await input.db.collection('admin_audit_logs').add({
    action: 'STAFF_ACCESS_REVOKED',
    adminUid: input.actorUid,
    adminEmail: input.actorEmail || '',
    targetUid,
    targetEmail,
    previousMemberId: priorMemberId,
    newMemberId: revertedMemberId,
    reason,
    claimsCleared,
    tokensRevoked,
    timestamp: nowIso,
  });

  return {
    success: true,
    uid: targetUid,
    targetEmail,
    memberId: revertedMemberId,
    claimsCleared,
    tokensRevoked,
  };
}
