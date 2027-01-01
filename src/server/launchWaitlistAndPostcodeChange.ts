/**
 * Server-Authoritative Launch Waitlist, Area-Opening Email Notifier &
 * Admin-Reviewed Postcode Relocation Change Request Engine
 *
 * Collections:
 * - `launch_postcode_waitlist/{id}`: Out-of-area interest capture + area-launch email notifications
 * - `postcode_change_requests/{id}`: Relocation / postcode change requests with supporting documents
 */

import crypto from "crypto";
import { z } from "zod";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "./httpErrors.ts";
import {
  evaluatePostcodeAgainstAllowedRules,
  parseLaunchPostcodeRule,
  parseUkPostcode,
  resolveAnyRollerLaunchPostcodePolicy,
  resolveLaunchPostcodePolicy,
} from "../lib/launchPostcodePolicy.ts";
import { loadLaunchConfigDocs, lookupAuthoritativeUkPostcode } from "./launchPostcodeGuard.ts";
import { dispatchTransactionalEmail } from "./emailTransport.ts";

const waitlistSignupSchema = z
  .object({
    email: z.string().trim().email("Please enter a valid email address.").max(180),
    postcode: z.string().trim().min(2, "Please enter your UK postcode.").max(12),
    role: z
      .enum(["homeowner", "tradesperson", "business", "fleet_driver", "driver", "passenger"])
      .default("homeowner"),
    portal: z.enum(["anytrader", "anyroller"]).default("anytrader"),
    name: z.string().trim().max(120).optional().default(""),
    source: z.string().trim().max(60).optional().default("onboarding"),
  })
  .strict();

const supportingDocSchema = z
  .object({
    type: z.string().trim().min(1).max(120),
    fileUrl: z
      .string()
      .trim()
      .url("Supporting document must be a valid URL.")
      .max(2048)
      .refine((url) => {
        try {
          const parsed = new URL(url);
          return (
            parsed.protocol === "https:" &&
            (parsed.hostname === "firebasestorage.googleapis.com" ||
              parsed.hostname.endsWith(".firebasestorage.app") ||
              parsed.hostname === "storage.googleapis.com")
          );
        } catch {
          return false;
        }
      }, "Supporting documents must be uploaded to Firebase Storage."),
    storagePath: z.string().trim().min(1).max(512),
    fileName: z.string().trim().max(200).optional(),
    contentType: z.string().trim().max(100).optional(),
  })
  .strict();

const createPostcodeChangeRequestSchema = z
  .object({
    requestedPostcode: z.string().trim().min(3, "Please enter your new UK postcode.").max(12),
    reason: z
      .string()
      .trim()
      .min(10, "Please explain why you need to change your postcode (at least 10 characters).")
      .max(1000),
    supportingDocs: z
      .array(supportingDocSchema)
      .min(1, "Please upload at least one supporting document (e.g. utility bill, council tax letter, or business address proof).")
      .max(5),
  })
  .strict();

function escapeHtml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Registers an out-of-area user (Homeowner, Trader, Business, or Driver) onto the
 * launch waitlist so Admins can see regional demand and email them when their area opens.
 */
export async function executeJoinLaunchWaitlistCommand(input: {
  db: any;
  callerUid?: string | null;
  rawInput: unknown;
}): Promise<{
  success: true;
  id: string;
  alreadyRegistered: boolean;
  postcode: string;
  postcodeArea: string;
  outwardPostcode: string;
}> {
  if (!input.db) throw new BadRequestError("Database unavailable");
  const parsed = waitlistSignupSchema.safeParse(input.rawInput);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues?.[0]?.message || "Invalid waitlist payload.");
  }

  const data = parsed.data;
  const ukPostcode = parseUkPostcode(data.postcode);
  if (!ukPostcode) {
    throw new BadRequestError("Please enter a valid UK postcode (e.g. HD6 4TF or LS1 4AP).");
  }

  const normalizedEmail = data.email.toLowerCase();
  const normalizedRole = data.role === "driver" ? "fleet_driver" : data.role;
  const dedupeKey = crypto
    .createHash("sha256")
    .update(`${normalizedEmail}:${ukPostcode.district}:${data.portal}:${normalizedRole}`)
    .digest("hex")
    .slice(0, 32);

  const docRef = input.db.collection("launch_postcode_waitlist").doc(dedupeKey);
  const existingSnap = await docRef.get();
  const alreadyRegistered = Boolean(
    existingSnap && (typeof existingSnap.exists === "function" ? existingSnap.exists() : existingSnap.exists)
  );
  const nowIso = new Date().toISOString();

  await docRef.set(
    {
      id: dedupeKey,
      email: normalizedEmail,
      name: data.name || "",
      uid: input.callerUid || null,
      role: normalizedRole,
      portal: data.portal,
      postcode: ukPostcode.normalized,
      postcodeArea: ukPostcode.area,
      outwardPostcode: ukPostcode.district,
      source: data.source || "onboarding",
      status: alreadyRegistered ? (existingSnap.data()?.status || "waiting") : "waiting",
      updatedAt: nowIso,
      ...(alreadyRegistered ? {} : { createdAt: nowIso }),
    },
    { merge: true }
  );

  return {
    success: true,
    id: dedupeKey,
    alreadyRegistered,
    postcode: ukPostcode.normalized,
    postcodeArea: ukPostcode.area,
    outwardPostcode: ukPostcode.district,
  };
}

/**
 * Returns launch waitlist entries + grouped demand summary by postcode area and district.
 */
export async function listAdminLaunchWaitlist(input: {
  db: any;
  portal?: "anytrader" | "anyroller" | "all";
  limit?: number;
}) {
  if (!input.db) throw new BadRequestError("Database unavailable");
  const maxItems = Math.min(Math.max(Number(input.limit) || 300, 1), 1000);
  const snap = await input.db.collection("launch_postcode_waitlist").limit(maxItems).get();
  const rawDocs = Array.isArray(snap?.docs) ? snap.docs : [];

  const entries = rawDocs
    .map((d: any) => ({ id: d.id, ...(typeof d.data === "function" ? d.data() : d.data) }))
    .filter((entry: any) => !input.portal || input.portal === "all" || entry.portal === input.portal)
    .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

  const areaDemandMap = new Map<
    string,
    {
      postcodeArea: string;
      total: number;
      waiting: number;
      notified: number;
      homeowners: number;
      traders: number;
      businesses: number;
      drivers: number;
      districts: Record<string, number>;
    }
  >();

  for (const e of entries) {
    const area = String(e.postcodeArea || "UNKNOWN").toUpperCase();
    const district = String(e.outwardPostcode || area).toUpperCase();
    const bucket = areaDemandMap.get(area) || {
      postcodeArea: area,
      total: 0,
      waiting: 0,
      notified: 0,
      homeowners: 0,
      traders: 0,
      businesses: 0,
      drivers: 0,
      districts: {},
    };
    bucket.total += 1;
    if (e.status === "notified") bucket.notified += 1;
    else bucket.waiting += 1;

    if (e.role === "tradesperson") bucket.traders += 1;
    else if (e.role === "business") bucket.businesses += 1;
    else if (e.role === "fleet_driver" || e.role === "driver") bucket.drivers += 1;
    else bucket.homeowners += 1;

    bucket.districts[district] = (bucket.districts[district] || 0) + 1;
    areaDemandMap.set(area, bucket);
  }

  const areaSummary = Array.from(areaDemandMap.values()).sort((a, b) => b.waiting - a.waiting || b.total - a.total);

  return {
    entries,
    areaSummary,
    totalCount: entries.length,
    waitingCount: entries.filter((e: any) => e.status !== "notified").length,
  };
}

/**
 * Emails all waiting waitlist users whose postcode matches a newly opened area/district rule
 * (with optional role filter, e.g. notify Traders first, or notify Homeowners & Traders).
 */
export async function notifyLaunchWaitlistAreaCommand(input: {
  db: any;
  adminUid: string;
  adminEmail?: string;
  postcodeRule: string;
  portal?: "anytrader" | "anyroller";
  roles?: string[];
  customMessage?: string;
  appUrl?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}): Promise<{
  success: true;
  matchedCount: number;
  deliveredCount: number;
  queuedOrFailedCount: number;
  postcodeRule: string;
}> {
  if (!input.db) throw new BadRequestError("Database unavailable");
  const parsedRule = parseLaunchPostcodeRule(input.postcodeRule);
  if (!parsedRule.valid) {
    throw new BadRequestError("Invalid UK postcode area or district rule (e.g. HD, HD6, SW1A).");
  }

  const portal = input.portal === "anyroller" ? "anyroller" : "anytrader";
  const roleFilter =
    Array.isArray(input.roles) && input.roles.length > 0
      ? new Set(input.roles.map((r) => String(r).trim().toLowerCase()))
      : null;

  const snap = await input.db.collection("launch_postcode_waitlist").limit(1000).get();
  const docs = Array.isArray(snap?.docs) ? snap.docs : [];
  const nowIso = new Date().toISOString();
  const targetAppUrl = String(input.appUrl || process.env.APP_URL || "https://anytrader.co.uk").replace(/\/+$/, "");
  const brandLabel = portal === "anyroller" ? "AnyRoller" : "AnyTrader";

  let matchedCount = 0;
  let deliveredCount = 0;
  let queuedOrFailedCount = 0;

  for (const docSnap of docs) {
    const data = (typeof docSnap.data === "function" ? docSnap.data() : docSnap.data) || {};
    if (data.status === "notified") continue;
    if (data.portal && data.portal !== portal) continue;
    if (roleFilter && !roleFilter.has(String(data.role || "homeowner").toLowerCase())) continue;

    const match = evaluatePostcodeAgainstAllowedRules(data.postcode, [parsedRule.normalized]);
    if (!match.allowed) continue;

    matchedCount += 1;
    const recipientName = data.name ? `Hi ${escapeHtml(data.name)},` : "Hello,";
    const roleLabel =
      data.role === "tradesperson"
        ? "Tradesperson"
        : data.role === "business"
          ? "Business"
          : data.role === "fleet_driver"
            ? "Driver"
            : "Homeowner";
    const safeCustomMessage = input.customMessage ? `<p>${escapeHtml(input.customMessage)}</p>` : "";

    const emailRes = await dispatchTransactionalEmail({
      db: input.db,
      to: data.email,
      subject: `${brandLabel} is now live in ${parsedRule.normalized}!`,
      html: `
        <div style="font-family: Arial, sans-serif; color: #111827; max-width: 560px; margin: 0 auto;">
          <h2 style="margin-bottom: 12px;">${brandLabel} is now open in ${escapeHtml(parsedRule.normalized)}!</h2>
          <p>${recipientName}</p>
          <p>Great news — we have just opened <strong>${brandLabel}</strong> for <strong>${roleLabel}</strong> registrations in your postcode area (<strong>${escapeHtml(data.postcode)}</strong>).</p>
          ${safeCustomMessage}
          <p style="margin: 24px 0;">
            <a href="${escapeHtml(targetAppUrl)}/login" style="background: #000000; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: bold;">Create Your ${brandLabel} Profile</a>
          </p>
          <p style="font-size: 12px; color: #6b7280;">You received this email because you joined the ${brandLabel} regional launch waitlist.</p>
        </div>
      `,
      text: `${brandLabel} is now open in ${parsedRule.normalized}! Create your ${roleLabel} profile at ${targetAppUrl}/login`,
      metadata: {
        type: "launch_waitlist_area_opened",
        waitlistId: docSnap.id,
        postcodeRule: parsedRule.normalized,
        portal,
      },
      env: input.env,
      fetchFn: input.fetchFn,
    });

    if (emailRes.delivered) {
      deliveredCount += 1;
    } else {
      queuedOrFailedCount += 1;
    }

    await input.db.collection("launch_postcode_waitlist").doc(docSnap.id).set(
      {
        status: "notified",
        notifiedAt: nowIso,
        notifiedBy: input.adminUid,
        notifiedRule: parsedRule.normalized,
        emailDeliveryStatus: emailRes.status,
        updatedAt: nowIso,
      },
      { merge: true }
    );
  }

  await input.db.collection("admin_audit_logs").add({
    action: "LAUNCH_WAITLIST_AREA_NOTIFIED",
    adminUid: input.adminUid,
    adminEmail: input.adminEmail || "",
    portal,
    postcodeRule: parsedRule.normalized,
    roles: roleFilter ? Array.from(roleFilter) : ["all"],
    matchedCount,
    deliveredCount,
    queuedOrFailedCount,
    timestamp: nowIso,
  });

  return {
    success: true,
    matchedCount,
    deliveredCount,
    queuedOrFailedCount,
    postcodeRule: parsedRule.normalized,
  };
}

/**
 * Submits a relocation / profile postcode change request with supporting proof documents.
 * Strictly verifies that the requested new postcode IS in an open/launched area if
 * launch restrictions are currently active.
 */
export async function executeCreatePostcodeChangeRequestCommand(input: {
  db: any;
  caller: { uid: string; email?: string | null };
  rawInput: unknown;
  fetchFn?: typeof fetch;
}): Promise<{
  success: true;
  requestId: string;
  status: "pending";
  requestedPostcode: string;
}> {
  if (!input.db) throw new BadRequestError("Database unavailable");
  const parsed = createPostcodeChangeRequestSchema.safeParse(input.rawInput);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues?.[0]?.message || "Invalid postcode change request.");
  }

  const payload = parsed.data;
  const parsedTarget = parseUkPostcode(payload.requestedPostcode);
  if (!parsedTarget || !parsedTarget.isFullPostcode) {
    throw new BadRequestError("Please enter a valid full UK postcode (e.g. HD6 4TF).");
  }

  // Verify every uploaded supporting doc belongs strictly to the authenticated caller
  for (const docItem of payload.supportingDocs) {
    if (
      !docItem.storagePath.startsWith(`users/${input.caller.uid}/private/`) &&
      !docItem.storagePath.startsWith(`verifications/${input.caller.uid}/`)
    ) {
      throw new ForbiddenError("Supporting document storage path must belong to your account.");
    }
  }

  const userRef = input.db.collection("users").doc(input.caller.uid);
  const [userSnap, { globalConfig, ridesConfig }] = await Promise.all([
    userRef.get(),
    loadLaunchConfigDocs(input.db),
  ]);

  const userExists = userSnap && (typeof userSnap.exists === "function" ? userSnap.exists() : userSnap.exists);
  if (!userExists) {
    throw new NotFoundError("User profile not found.");
  }
  const userData = (typeof userSnap.data === "function" ? userSnap.data() : userSnap.data) || {};

  // Check target postcode is open/launched under active restrictions
  const policy = resolveLaunchPostcodePolicy(globalConfig);
  const ridesPolicy = resolveAnyRollerLaunchPostcodePolicy(ridesConfig);
  const userRole = String(userData.role || "homeowner").toLowerCase();
  const isDriver =
    userRole === "fleet_driver" || userRole === "driver" || userData.isDriver === true;

  if (policy.enabled) {
    const check = evaluatePostcodeAgainstAllowedRules(parsedTarget.normalized, policy.allowedPostcodes);
    if (!check.allowed) {
      throw new ForbiddenError(
        `We cannot accept relocation requests to ${parsedTarget.normalized} yet because that postcode area is not currently open on AnyTrader.`,
        {
          code: "POSTCODE_NOT_LAUNCHED",
          postcode: parsedTarget.normalized,
          postcodeArea: parsedTarget.area,
        }
      );
    }
  }
  if (isDriver && ridesPolicy.enabled && ridesPolicy.restrictDriverSignup) {
    const check = evaluatePostcodeAgainstAllowedRules(parsedTarget.normalized, ridesPolicy.allowedPostcodes);
    if (!check.allowed) {
      throw new ForbiddenError(
        `We cannot accept driver relocation requests to ${parsedTarget.normalized} yet because that area is not currently open on AnyRoller.`,
        {
          code: "POSTCODE_NOT_LAUNCHED",
          portal: "anyroller",
          postcode: parsedTarget.normalized,
          postcodeArea: parsedTarget.area,
        }
      );
    }
  }

  // Prevent duplicate open pending request for same user
  const existingPendingSnap = await input.db
    .collection("postcode_change_requests")
    .where("userId", "==", input.caller.uid)
    .where("status", "==", "pending")
    .limit(1)
    .get();
  if (existingPendingSnap && !existingPendingSnap.empty) {
    throw new ConflictError("You already have a pending postcode change request awaiting Admin review.");
  }

  const authoritativeGeo = await lookupAuthoritativeUkPostcode(parsedTarget.normalized, {
    fetchFn: input.fetchFn,
  });

  const nowIso = new Date().toISOString();
  const reqRef = input.db.collection("postcode_change_requests").doc();
  await reqRef.set({
    id: reqRef.id,
    userId: input.caller.uid,
    memberId: userData.memberId || null,
    userName: userData.businessName || userData.name || userData.displayName || "",
    userEmail: userData.email || input.caller.email || "",
    userRole,
    currentPostcode: userData.postcode || "",
    currentPostcodeArea: userData.postcodeArea || "",
    requestedPostcode: authoritativeGeo?.postcode || parsedTarget.normalized,
    requestedPostcodeArea: parsedTarget.area,
    requestedOutwardPostcode: parsedTarget.district,
    requestedCity: authoritativeGeo?.city || "",
    requestedCounty: authoritativeGeo?.county || "",
    requestedLat: authoritativeGeo?.latitude ?? null,
    requestedLng: authoritativeGeo?.longitude ?? null,
    reason: payload.reason,
    supportingDocs: payload.supportingDocs,
    status: "pending",
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  return {
    success: true,
    requestId: reqRef.id,
    status: "pending",
    requestedPostcode: authoritativeGeo?.postcode || parsedTarget.normalized,
  };
}

/**
 * Admin review (Approve or Reject) for a user's relocation / postcode change request.
 * On Approve: re-verifies the target postcode is still allowed, atomically updates
 * `users/{uid}` and `public_profiles/{uid}`, logs an audit event, and notifies the user by email.
 */
export async function executeReviewPostcodeChangeRequestCommand(input: {
  db: any;
  requestId: string;
  decision: "approved" | "rejected";
  reviewNotes?: string;
  adminUid: string;
  adminEmail?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}): Promise<{
  success: true;
  requestId: string;
  decision: "approved" | "rejected";
  userId: string;
  newPostcode?: string;
}> {
  if (!input.db) throw new BadRequestError("Database unavailable");
  const requestId = String(input.requestId || "").trim();
  if (!requestId) throw new BadRequestError("requestId is required.");

  const reqRef = input.db.collection("postcode_change_requests").doc(requestId);
  const reqSnap = await reqRef.get();
  const exists = reqSnap && (typeof reqSnap.exists === "function" ? reqSnap.exists() : reqSnap.exists);
  if (!exists) throw new NotFoundError("Postcode change request not found.");

  const reqData = (typeof reqSnap.data === "function" ? reqSnap.data() : reqSnap.data) || {};
  if (reqData.status !== "pending") {
    throw new ConflictError(`This postcode change request has already been ${reqData.status}.`);
  }

  const targetUid = String(reqData.userId || "").trim();
  const requestedPostcode = String(reqData.requestedPostcode || "").trim();
  const parsedTarget = parseUkPostcode(requestedPostcode);
  const nowIso = new Date().toISOString();
  const notes = String(input.reviewNotes || "").trim().slice(0, 500);

  if (input.decision === "approved") {
    if (!parsedTarget) {
      throw new BadRequestError("Requested postcode on record is invalid.");
    }
    const { globalConfig, ridesConfig } = await loadLaunchConfigDocs(input.db);
    const policy = resolveLaunchPostcodePolicy(globalConfig);
    if (policy.enabled) {
      const check = evaluatePostcodeAgainstAllowedRules(parsedTarget.normalized, policy.allowedPostcodes);
      if (!check.allowed) {
        throw new ForbiddenError(
          `Cannot approve relocation to ${parsedTarget.normalized} because that postcode area is currently restricted.`
        );
      }
    }
    const ridesPolicy = resolveAnyRollerLaunchPostcodePolicy(ridesConfig);
    if (
      (reqData.userRole === "fleet_driver" || reqData.userRole === "driver") &&
      ridesPolicy.enabled &&
      ridesPolicy.restrictDriverSignup
    ) {
      const check = evaluatePostcodeAgainstAllowedRules(parsedTarget.normalized, ridesPolicy.allowedPostcodes);
      if (!check.allowed) {
        throw new ForbiddenError(
          `Cannot approve driver relocation to ${parsedTarget.normalized} because that postcode area is currently restricted on AnyRoller.`
        );
      }
    }

    const userRef = input.db.collection("users").doc(targetUid);
    const publicRef = input.db.collection("public_profiles").doc(targetUid);

    await input.db.runTransaction(async (tx: any) => {
      const [uSnap, pSnap] = await Promise.all([tx.get(userRef), tx.get(publicRef)]);
      const uExists = uSnap && (typeof uSnap.exists === "function" ? uSnap.exists() : uSnap.exists);
      if (!uExists) throw new NotFoundError("Target user profile not found.");

      const userPatch: Record<string, any> = {
        postcode: parsedTarget.normalized,
        postcodeArea: parsedTarget.district,
        ...(reqData.requestedCity ? { city: reqData.requestedCity } : {}),
        ...(reqData.requestedCounty ? { county: reqData.requestedCounty } : {}),
        ...(typeof reqData.requestedLat === "number" ? { lat: reqData.requestedLat } : {}),
        ...(typeof reqData.requestedLng === "number" ? { lng: reqData.requestedLng } : {}),
        postcodeChangedAt: nowIso,
        postcodeChangedByAdmin: input.adminUid,
        updatedAt: nowIso,
      };
      tx.set(userRef, userPatch, { merge: true });

      const pExists = pSnap && (typeof pSnap.exists === "function" ? pSnap.exists() : pSnap.exists);
      if (pExists) {
        tx.set(
          publicRef,
          {
            postcode: parsedTarget.district,
            postcodeArea: parsedTarget.district,
            ...(reqData.requestedCity ? { city: reqData.requestedCity } : {}),
            ...(reqData.requestedCounty ? { county: reqData.requestedCounty } : {}),
            updatedAt: nowIso,
          },
          { merge: true }
        );
      }

      tx.set(
        reqRef,
        {
          status: "approved",
          reviewedBy: input.adminUid,
          reviewedByEmail: input.adminEmail || "",
          reviewNotes: notes,
          reviewedAt: nowIso,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    });
  } else {
    await reqRef.set(
      {
        status: "rejected",
        reviewedBy: input.adminUid,
        reviewedByEmail: input.adminEmail || "",
        reviewNotes: notes || "Supporting documentation was insufficient or area unavailable.",
        reviewedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );
  }

  await input.db.collection("admin_audit_logs").add({
    action: input.decision === "approved" ? "POSTCODE_CHANGE_APPROVED" : "POSTCODE_CHANGE_REJECTED",
    adminUid: input.adminUid,
    adminEmail: input.adminEmail || "",
    requestId,
    targetUid,
    previousPostcode: reqData.currentPostcode || "",
    requestedPostcode,
    reviewNotes: notes,
    timestamp: nowIso,
  });

  if (reqData.userEmail) {
    await dispatchTransactionalEmail({
      db: input.db,
      to: reqData.userEmail,
      subject:
        input.decision === "approved"
          ? `Your postcode relocation to ${requestedPostcode} has been approved`
          : `Update on your postcode change request (${requestedPostcode})`,
      html:
        input.decision === "approved"
          ? `<p>Your profile postcode has been updated to <strong>${escapeHtml(requestedPostcode)}</strong> after Admin review.</p>${notes ? `<p>Admin note: ${escapeHtml(notes)}</p>` : ""}`
          : `<p>Your request to update your profile postcode to <strong>${escapeHtml(requestedPostcode)}</strong> was not approved.</p><p>Reason: ${escapeHtml(notes || "Please contact support with updated proof of address.")}</p>`,
      metadata: { type: "postcode_change_review", requestId, decision: input.decision },
      env: input.env,
      fetchFn: input.fetchFn,
    }).catch(() => {});
  }

  return {
    success: true,
    requestId,
    decision: input.decision,
    userId: targetUid,
    ...(input.decision === "approved" ? { newPostcode: parsedTarget?.normalized } : {}),
  };
}
