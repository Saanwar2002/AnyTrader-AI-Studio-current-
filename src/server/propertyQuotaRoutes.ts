import type express from "express";
import crypto from "crypto";
import admin from "firebase-admin";
import type Stripe from "stripe";
import {
  decrementGothamPropertyUsage,
  evaluateGothamPropertyQuota,
} from "./gothamPropertyQuota.ts";
import { buildClaimPropertyTransferUpdate } from "./propertyTransferCommand.ts";
import {
  sendHttpError,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} from "./httpErrors.ts";

export interface PropertyQuotaRouteDeps {
  getDb: () => any;
  requireAuth: express.RequestHandler;
  paymentLimiter: express.RequestHandler;
  getStripe: () => Stripe;
  checkIsAdmin: (user: any) => Promise<boolean>;
}

/**
 * Registers the server-authoritative Property CRUD & Ownership Transfer routes
 * with Gotham SaaS door-quota enforcement, live Stripe subscription verification,
 * deterministic idempotency replay, legacy backfill, and OCC-serialized usage counters.
 */
export function registerPropertyQuotaRoutes(
  app: express.Express,
  deps: PropertyQuotaRouteDeps
): void {
  const { getDb, requireAuth, paymentLimiter, getStripe, checkIsAdmin } = deps;

  // All property creation is server-authoritative so Gotham door entitlements
  // cannot be bypassed by writing directly to Firestore from a client.
  app.post("/api/properties", requireAuth, async (req, res) => {
    try {
      const db = getDb();
      if (!db) return res.status(503).json({ error: "Database service unavailable" });
      const userId = String((req as any).user?.uid || "");
      if (!userId) throw new ForbiddenError("Authenticated user is required.");

      const body = req.body || {};
      const allowedFields = [
        "name", "address", "postcode", "city", "propertyType", "status", "association",
        "contactName", "contactPhone", "accessInstructions", "era", "heatingType",
        "boilerInfo", "roofCondition", "epcRating", "gasSafetyExpiry", "eicrExpiry",
        "totalAreaSqFt", "unitCount", "photos"
      ];
      const protectedFields = [
        "id", "ownerId", "userId", "homeownerId", "landlordId", "tenantId",
        "gothamDoorsCount", "gothamSubscriptionStatus", "subscriptionStatus",
        "usage", "propertyCount", "createdAt", "transferClaimedByUid", "verifiedByAdmin"
      ];
      if (Object.keys(body).some((key) => protectedFields.includes(key))) {
        throw new BadRequestError("Property payload contains server-managed fields.");
      }
      if (Object.keys(body).some((key) => !allowedFields.includes(key))) {
        throw new BadRequestError("Property payload contains unsupported fields.");
      }
      if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 160) {
        throw new BadRequestError("A property name of 1–160 characters is required.");
      }
      if (typeof body.propertyType !== "string" || body.propertyType.length > 80) {
        throw new BadRequestError("A valid property type is required.");
      }
      if (!body.address || typeof body.address !== "object" || Array.isArray(body.address)) {
        throw new BadRequestError("A structured property address is required.");
      }
      const address = {
        line1: typeof body.address.line1 === "string" ? body.address.line1.slice(0, 200) : "",
        city: typeof body.address.city === "string" ? body.address.city.slice(0, 100) : "",
        postcode: typeof body.address.postcode === "string" ? body.address.postcode.slice(0, 20).toUpperCase() : "",
        country: typeof body.address.country === "string" ? body.address.country.slice(0, 80) : "UK"
      };
      const propertyData: Record<string, any> = {
        name: body.name.trim(),
        address,
        postcode: typeof body.postcode === "string" ? body.postcode.slice(0, 20).toUpperCase() : address.postcode,
        city: typeof body.city === "string" ? body.city.slice(0, 100) : address.city,
        propertyType: body.propertyType.trim(),
        status: "active",
        isPublicPassport: false,
        publicConsent: false,
        ownerId: userId,
        userId,
        homeownerId: userId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      for (const key of ["association", "contactName", "contactPhone", "accessInstructions", "era", "heatingType", "roofCondition", "epcRating", "gasSafetyExpiry", "eicrExpiry"]) {
        if (typeof body[key] === "string") propertyData[key] = body[key].slice(0, key === "accessInstructions" ? 2000 : 200);
      }
      if (body.totalAreaSqFt !== undefined && body.totalAreaSqFt !== "") {
        const parsedArea = Number(body.totalAreaSqFt);
        if (!Number.isFinite(parsedArea) || parsedArea <= 0 || parsedArea > 1_000_000) {
          throw new BadRequestError("totalAreaSqFt must be a positive number.");
        }
        propertyData.totalAreaSqFt = Math.round(parsedArea);
      }
      if (body.unitCount !== undefined && body.unitCount !== "") {
        const parsedUnits = Number(body.unitCount);
        if (!Number.isInteger(parsedUnits) || parsedUnits < 1 || parsedUnits > 5000) {
          throw new BadRequestError("unitCount must be an integer between 1 and 5000.");
        }
        propertyData.unitCount = parsedUnits;
      }
      if (Array.isArray(body.photos)) {
        const safePhotos = body.photos
          .filter((p: unknown): p is string => typeof p === "string" && (p.startsWith("https://") || p.startsWith("data:image/")) && p.length <= 200_000)
          .slice(0, 8);
        propertyData.photos = safePhotos;
      }
      if (body.boilerInfo && typeof body.boilerInfo === "object" && !Array.isArray(body.boilerInfo)) {
        propertyData.boilerInfo = {
          brand: typeof body.boilerInfo.brand === "string" ? body.boilerInfo.brand.slice(0, 100) : "",
          model: typeof body.boilerInfo.model === "string" ? body.boilerInfo.model.slice(0, 100) : "",
          age: typeof body.boilerInfo.age === "string" ? body.boilerInfo.age.slice(0, 20) : "",
          lastServiced: typeof body.boilerInfo.lastServiced === "string" ? body.boilerInfo.lastServiced.slice(0, 40) : ""
        };
      }

      // AT-PROP-07: Deterministic SHA-256 hash of canonical creation payload bound to Idempotency-Key
      const canonicalForHash = {
        name: propertyData.name,
        address: propertyData.address,
        postcode: propertyData.postcode,
        city: propertyData.city,
        propertyType: propertyData.propertyType,
        totalAreaSqFt: propertyData.totalAreaSqFt ?? null,
        unitCount: propertyData.unitCount ?? null,
        photosCount: Array.isArray(propertyData.photos) ? propertyData.photos.length : 0,
        epcRating: propertyData.epcRating ?? null,
        roofCondition: propertyData.roofCondition ?? null,
      };
      const payloadHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(canonicalForHash))
        .digest("hex");

      const rawKey = String(req.headers["idempotency-key"] || "");
      const idempotencyKey = /^[A-Za-z0-9_-]{12,100}$/.test(rawKey) ? rawKey : "";
      if (rawKey && !idempotencyKey) {
        throw new BadRequestError("Invalid Idempotency-Key header format.");
      }
      const propertyRef = db.collection("properties").doc();
      const userRef = db.collection("users").doc(userId);
      const usageRef = db.collection("gotham_property_usage").doc(userId);
      const requestRef = idempotencyKey
        ? db.collection("property_creation_requests").doc(userId + "_" + idempotencyKey)
        : null;
      if (requestRef) {
        const previousRequest = await requestRef.get();
        if (previousRequest.exists) {
          const previous = previousRequest.data() || {};
          if (previous.payloadHash && previous.payloadHash !== payloadHash) {
            throw new ConflictError("Idempotency-Key was already used with a different property payload.");
          }
          const previousPropertyId = String(previous.propertyId || "");
          if (!previousPropertyId) throw new Error("Property creation idempotency record is invalid.");
          return res.status(200).json({ success: true, id: previousPropertyId, duplicate: true });
        }
      }
      const entitlementSnap = await userRef.get();
      // An authenticated ordinary homeowner may predate profile bootstrap; absence
      // of a server-owned Gotham subscription record means no Gotham quota applies.
      const entitlementProfile = entitlementSnap.exists ? (entitlementSnap.data() || {}) : {};
      const isGothamAccount = entitlementProfile.subscriptionType === "gotham_saas" || entitlementProfile.isGothamSubscriber === true;
      let verifiedGothamSubscriptionId = "";
      let verifiedGothamStatus = "";
      if (isGothamAccount) {
        verifiedGothamSubscriptionId = String(entitlementProfile.gothamSubscriptionId || "");
        if (!verifiedGothamSubscriptionId) {
          throw new ForbiddenError("No verified Gotham subscription is linked to this account.");
        }
        if (verifiedGothamSubscriptionId.startsWith("mock_")) {
          if (process.env.NODE_ENV === "production" || process.env.ALLOW_MOCK_PAYMENTS !== "true") {
            return res.status(503).json({ error: "Gotham subscription verification is unavailable." });
          }
          verifiedGothamStatus = String(entitlementProfile.gothamSubscriptionStatus || "").trim().toLowerCase();
          if (entitlementProfile.gothamCancelAtPeriodEnd) {
            const mockEndMs = entitlementProfile.gothamCurrentPeriodEnd
              ? new Date(entitlementProfile.gothamCurrentPeriodEnd).getTime()
              : 0;
            if (!Number.isFinite(mockEndMs) || mockEndMs <= Date.now()) {
              throw new ForbiddenError("Gotham subscription is not currently entitled to add properties.");
            }
          }
        } else {
          let stripeClient: Stripe;
          try {
            stripeClient = getStripe();
          } catch (_) {
            return res.status(503).json({ error: "Stripe is unavailable; Gotham entitlement could not be verified." });
          }
          let liveSubscription: Stripe.Subscription;
          try {
            liveSubscription = await stripeClient.subscriptions.retrieve(verifiedGothamSubscriptionId);
          } catch (_) {
            return res.status(503).json({ error: "Gotham subscription could not be verified with Stripe." });
          }
          verifiedGothamStatus = String(liveSubscription.status || "").trim().toLowerCase();
          const paidThrough = Number((liveSubscription as any).current_period_end || 0);
          const paidPeriodExpired = Boolean((liveSubscription as any).cancel_at_period_end) &&
            (!paidThrough || Date.now() >= paidThrough * 1000);
          if (!["active", "trialing"].includes(verifiedGothamStatus) || paidPeriodExpired) {
            throw new ForbiddenError("Gotham subscription is not currently entitled to add properties.");
          }
        }
        if (!["active", "trialing"].includes(verifiedGothamStatus)) {
          throw new ForbiddenError("Gotham subscription is not currently entitled to add properties.");
        }
      }
      const result = await db.runTransaction(async (tx: any) => {
        const [userSnap, usageSnap, requestSnap] = await Promise.all([
          tx.get(userRef),
          tx.get(usageRef),
          requestRef ? tx.get(requestRef) : Promise.resolve(null)
        ]);
        if (requestSnap?.exists) {
          const prior = requestSnap.data() || {};
          if (prior.payloadHash && prior.payloadHash !== payloadHash) {
            throw new ConflictError("Idempotency-Key was already used with a different property payload.");
          }
          return { id: String(prior.propertyId || ""), duplicate: true };
        }
        const profile = userSnap.exists ? (userSnap.data() || {}) : {};
        const txIsGothamAccount = profile.subscriptionType === "gotham_saas" || profile.isGothamSubscriber === true;
        const isGothamEntitled = txIsGothamAccount &&
          Boolean(verifiedGothamSubscriptionId) &&
          profile.gothamSubscriptionId === verifiedGothamSubscriptionId &&
          ["active", "trialing"].includes(verifiedGothamStatus.toLowerCase());
        if (txIsGothamAccount && !isGothamEntitled) {
          throw new ForbiddenError("Gotham subscription is not active. Property creation is unavailable until billing is restored.");
        }
        const doorsAllowed = isGothamEntitled ? Number(profile.gothamDoorsCount) : 0;
        // Once a Gotham usage document exists, keep it current even while the
        // account is on another plan so a later Gotham renewal starts accurately.
        if (isGothamEntitled || usageSnap.exists) {
          let currentUsage: number;
          if (usageSnap.exists) {
            currentUsage = Number(usageSnap.data()?.propertyCount);
          } else {
            // One-time legacy backfill. The usage document then becomes the
            // serialization point for all later creates and deletes.
            const [ownerQuery, userQuery, landlordQuery] = await Promise.all([
              tx.get(db.collection("properties").where("ownerId", "==", userId)),
              tx.get(db.collection("properties").where("userId", "==", userId)),
              tx.get(db.collection("properties").where("landlordId", "==", userId))
            ]);
            const existingIds = new Set<string>();
            for (const snap of [ownerQuery, userQuery, landlordQuery]) {
              snap.docs.forEach((doc: any) => existingIds.add(doc.id));
            }
            currentUsage = existingIds.size;
          }
          const quotaDecision = evaluateGothamPropertyQuota(currentUsage, doorsAllowed, isGothamEntitled);
          if (!quotaDecision.allowed) {
            if ("reason" in quotaDecision && quotaDecision.reason === "invalid_usage") {
              throw new ForbiddenError("Gotham property usage is invalid. Please contact support.");
            }
            if ("reason" in quotaDecision && quotaDecision.reason === "invalid_allowance") {
              throw new ForbiddenError("Gotham door allowance is invalid. Please contact support.");
            }
            throw new ForbiddenError("Your Gotham subscription has reached its purchased property limit.");
          }
          const usagePatch: Record<string, any> = {
            userId,
            propertyCount: quotaDecision.nextUsage,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          };
          if (isGothamEntitled) {
            usagePatch.allowance = doorsAllowed;
            usagePatch.reconciledAt = admin.firestore.FieldValue.serverTimestamp();
          }
          tx.set(usageRef, usagePatch, { merge: true });
        }
        tx.create(propertyRef, propertyData);
        if (requestRef) {
          tx.create(requestRef, {
            userId,
            propertyId: propertyRef.id,
            payloadHash,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
        }
        return { id: propertyRef.id, duplicate: false };
      });
      if (!result.id) throw new Error("Property creation idempotency record is invalid.");
      res.status(result.duplicate ? 200 : 201).json({ success: true, id: result.id, duplicate: result.duplicate });
    } catch (error: any) {
      console.error("Create Property Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Transfer initiation is server-authoritative; clients cannot mint or mutate transfer metadata.
  app.post("/api/properties/:id/transfer", requireAuth, paymentLimiter, async (req, res) => {
    try {
      const db = getDb();
      if (!db) throw new BadRequestError("Database service unavailable");
      const userId = String((req as any).user?.uid || "");
      if (!userId) throw new ForbiddenError("Authenticated user is required.");
      const propertyId = String(req.params.id || "").trim();
      if (!propertyId) throw new BadRequestError("Property ID is required.");
      const buyerName = typeof req.body?.buyerName === "string" ? req.body.buyerName.trim().slice(0, 120) : "";
      const buyerEmail = typeof req.body?.buyerEmail === "string" ? req.body.buyerEmail.trim().toLowerCase() : "";
      const validityDays = Number(req.body?.validityDays);
      if (![14, 30, 60].includes(validityDays)) throw new BadRequestError("Transfer validity must be 14, 30, or 60 days.");
      if (buyerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) {
        throw new BadRequestError("A valid buyer email address is required.");
      }

      const propertyRef = db.collection("properties").doc(propertyId);
      // AF-204: Upgrade newly minted transfer codes to 10 chars (32^10 ≈ 1.12e15 space) while remaining backwards compatible with legacy 6-char codes
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      const code = "TRF-" + Array.from({ length: 10 }, () => alphabet[crypto.randomInt(0, alphabet.length)]).join("");
      const now = new Date();
      const expiresAt = new Date(now.getTime() + validityDays * 24 * 60 * 60 * 1000).toISOString();
      await db.runTransaction(async (tx: any) => {
        const propertySnap = await tx.get(propertyRef);
        if (!propertySnap.exists) throw new NotFoundError("Property not found.");
        const property = propertySnap.data() || {};
        const currentOwnerId = String(property.ownerId || property.userId || "");
        if (currentOwnerId !== userId) throw new ForbiddenError("Only the current property owner can initiate a transfer.");
        const duplicateCode = await tx.get(db.collection("properties")
          .where("transferCode", "==", code)
          .where("transferStatus", "==", "pending")
          .limit(1));
        if (!duplicateCode.empty) throw new ConflictError("Could not generate a unique transfer code. Please try again.");
        tx.update(propertyRef, {
          transferStatus: "pending",
          transferCode: code,
          transferExpiresAt: expiresAt,
          transferTargetName: buyerName || null,
          transferTargetEmail: buyerEmail || null,
          transferInitiatedAt: now.toISOString(),
          transferInitiatorUid: userId,
          updatedAt: now.toISOString()
        });
      });
      res.status(201).json({ success: true, code, expiresAt });
    } catch (error: any) {
      console.error("Initiate Property Transfer Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Revocation is also owner-authorized and server-only.
  app.post("/api/properties/:id/transfer/revoke", requireAuth, paymentLimiter, async (req, res) => {
    try {
      const db = getDb();
      if (!db) throw new BadRequestError("Database service unavailable");
      const userId = String((req as any).user?.uid || "");
      if (!userId) throw new ForbiddenError("Authenticated user is required.");
      const propertyId = String(req.params.id || "").trim();
      if (!propertyId) throw new BadRequestError("Property ID is required.");
      const propertyRef = db.collection("properties").doc(propertyId);
      await db.runTransaction(async (tx: any) => {
        const propertySnap = await tx.get(propertyRef);
        if (!propertySnap.exists) throw new NotFoundError("Property not found.");
        const property = propertySnap.data() || {};
        const currentOwnerId = String(property.ownerId || property.userId || "");
        if (currentOwnerId !== userId) throw new ForbiddenError("Only the current property owner can revoke a transfer.");
        if (property.transferStatus !== "pending") throw new ConflictError("There is no pending transfer to revoke.");
        tx.update(propertyRef, {
          transferStatus: "none",
          transferCode: null,
          transferExpiresAt: null,
          transferTargetName: null,
          transferTargetEmail: null,
          transferInitiatedAt: null,
          transferInitiatorUid: null,
          updatedAt: new Date().toISOString()
        });
      });
      res.json({ success: true });
    } catch (error: any) {
      console.error("Revoke Property Transfer Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Property deletion also flows through the server so Gotham usage counters stay exact.
  app.delete("/api/properties/:id", requireAuth, async (req, res) => {
    try {
      const db = getDb();
      if (!db) throw new BadRequestError("Database service unavailable");
      const authUid = String((req as any).user?.uid || "");
      if (!authUid) throw new ForbiddenError("Authenticated user is required.");
      const user = (req as any).user;
      const isAdmin = await checkIsAdmin(user);
      const propertyRef = db.collection("properties").doc(req.params.id);
      const result = await db.runTransaction(async (tx: any) => {
        const propertySnap = await tx.get(propertyRef);
        if (!propertySnap.exists) throw new NotFoundError("Property not found.");
        const property = propertySnap.data() || {};
        const ownerIds = [property.ownerId, property.userId, property.landlordId, property.homeownerId]
          .filter((value: any) => typeof value === "string" && value.length > 0);
        const isOwner = ownerIds.includes(authUid);
        if (!isOwner && !isAdmin) throw new ForbiddenError("You are not authorized to delete this property.");
        const quotaOwnerId = isOwner ? authUid : String(ownerIds[0] || "");
        const quotaOwnerRef = quotaOwnerId ? db.collection("users").doc(quotaOwnerId) : null;
        const usageRef = quotaOwnerId ? db.collection("gotham_property_usage").doc(quotaOwnerId) : null;
        const [quotaOwnerSnap, usageSnap] = quotaOwnerRef && usageRef
          ? await Promise.all([tx.get(quotaOwnerRef), tx.get(usageRef)])
          : [null, null];
        if (quotaOwnerSnap?.exists || usageSnap?.exists) {
          const ownerProfile = quotaOwnerSnap?.exists ? (quotaOwnerSnap.data() || {}) : {};
          const isGothamAccount = ownerProfile.subscriptionType === "gotham_saas" || ownerProfile.isGothamSubscriber === true;
          if ((isGothamAccount || usageSnap?.exists) && usageRef) {
            let currentUsage: number;
            if (usageSnap?.exists) {
              const decrement = decrementGothamPropertyUsage(Number(usageSnap.data()?.propertyCount));
              if (!decrement.allowed) {
                if ("reason" in decrement && decrement.reason === "invalid_usage") {
                  throw new ForbiddenError("Gotham property usage is invalid; deletion requires reconciliation.");
                }
                throw new ForbiddenError("Gotham property usage is inconsistent; deletion requires reconciliation.");
              }
              currentUsage = decrement.nextUsage;
            } else {
              // If no reservation counter exists yet, backfill after excluding the
              // property being deleted so the delete and first create serialize.
              const [ownerQuery, userQuery, landlordQuery] = await Promise.all([
                tx.get(db.collection("properties").where("ownerId", "==", quotaOwnerId)),
                tx.get(db.collection("properties").where("userId", "==", quotaOwnerId)),
                tx.get(db.collection("properties").where("landlordId", "==", quotaOwnerId))
              ]);
              const existingIds = new Set<string>();
              for (const snap of [ownerQuery, userQuery, landlordQuery]) {
                snap.docs.forEach((doc: any) => {
                  if (doc.id !== propertyRef.id) existingIds.add(doc.id);
                });
              }
              currentUsage = existingIds.size;
            }
            tx.set(usageRef, {
              userId: quotaOwnerId,
              propertyCount: currentUsage,
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
          }
        }
        tx.delete(propertyRef);
        tx.delete(db.collection("public_properties").doc(propertyRef.id));
        return { id: propertyRef.id };
      });
      res.json({ success: true, ...result });
    } catch (error: any) {
      console.error("Delete Property Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // AF-204: Track failed transfer-code lookup attempts per caller IP/UID to block online guessing
  const transferFailureTracker = new Map<string, { count: number; resetAt: number }>();
  const TRANSFER_FAILURE_MAX = 10;
  const TRANSFER_FAILURE_WINDOW_MS = 15 * 60 * 1000;

  const isTransferCallerLocked = (key: string): boolean => {
    const entry = transferFailureTracker.get(key);
    if (!entry) return false;
    if (Date.now() > entry.resetAt) {
      transferFailureTracker.delete(key);
      return false;
    }
    return entry.count >= TRANSFER_FAILURE_MAX;
  };

  const recordTransferFailure = (key: string): void => {
    const now = Date.now();
    const existing = transferFailureTracker.get(key);
    if (!existing || now > existing.resetAt) {
      transferFailureTracker.set(key, { count: 1, resetAt: now + TRANSFER_FAILURE_WINDOW_MS });
    } else {
      existing.count += 1;
    }
    if (transferFailureTracker.size > 5000) {
      for (const [k, v] of transferFailureTracker.entries()) {
        if (now > v.resetAt) transferFailureTracker.delete(k);
      }
    }
  };

  const TRANSFER_CODE_PATTERN = /^TRF-[A-HJ-NP-Z2-9]{6,10}$/;

  // Public transfer-code verification returns only the preview fields shown to a buyer.
  app.get("/api/properties/transfer/:code", paymentLimiter, async (req, res) => {
    try {
      const callerKey = `verify:${req.ip || req.socket?.remoteAddress || "unknown"}`;
      if (isTransferCallerLocked(callerKey)) {
        return res.status(429).json({ error: "Too many failed transfer code attempts. Please try again later." });
      }
      const db = getDb();
      const code = String(req.params.code || "").trim().toUpperCase();
      if (!TRANSFER_CODE_PATTERN.test(code)) {
        recordTransferFailure(callerKey);
        return res.status(400).json({ error: "Invalid transfer code." });
      }
      if (!db) return res.status(503).json({ error: "Property transfer verification is unavailable." });
      const matches = await db.collection("properties")
        .where("transferCode", "==", code)
        .where("transferStatus", "==", "pending")
        .limit(2)
        .get();
      if (matches.size !== 1) {
        recordTransferFailure(callerKey);
        return res.status(404).json({ error: "Invalid or expired transfer code." });
      }
      const propertyDoc = matches.docs[0];
      const property = propertyDoc.data() || {};
      // AT-PASS-06: Require an explicit valid future expiration timestamp on pending transfer codes
      const rawExpiry = property.transferExpiresAt || property.expiresAt;
      if (!rawExpiry) {
        return res.status(410).json({ error: "This transfer code has expired or is missing an expiration timestamp." });
      }
      const expiry = new Date(rawExpiry).getTime();
      if (!Number.isFinite(expiry) || expiry <= Date.now()) {
        return res.status(410).json({ error: "This transfer code has expired or is invalid." });
      }
      // AT-PASS-05: Never fabricate synthetic defaults ("C", "Standard", "Good") when attributes are missing
      res.json({
        success: true,
        expiresAt: new Date(expiry).toISOString(),
        property: {
          id: propertyDoc.id,
          name: property.name || "Residential Property",
          propertyType: property.propertyType || null,
          address: {
            line1: property.address?.line1 || "",
            postcode: property.address?.postcode || property.postcode || "",
            city: property.address?.city || property.city || ""
          },
          epcRating: property.epcRating || null,
          boilerInfo: property.boilerInfo?.brand
            ? { brand: property.boilerInfo.brand, model: property.boilerInfo.model || null }
            : null,
          roofCondition: property.roofCondition || null,
          transferExpiresAt: new Date(expiry).toISOString()
        }
      });
    } catch (error: any) {
      console.error("Verify Property Transfer Code Error:", error);
      sendHttpError(res, error, req);
    }
  });

  // Ownership claim updates both owners' Gotham counters atomically with the transfer.
  app.post("/api/properties/claim-transfer", requireAuth, paymentLimiter, async (req, res) => {
    try {
      const db = getDb();
      if (!db) throw new BadRequestError("Database service unavailable");
      const user = (req as any).user;
      const userId = String(user?.uid || "");
      const claimCallerKey = `claim:${userId || req.ip || "unknown"}`;
      if (isTransferCallerLocked(claimCallerKey)) {
        return res.status(429).json({ error: "Too many failed transfer claim attempts. Please try again later." });
      }
      const code = String(req.body?.code || "").trim().toUpperCase();
      if (!userId) throw new ForbiddenError("Authenticated user is required.");
      if (!TRANSFER_CODE_PATTERN.test(code)) {
        recordTransferFailure(claimCallerKey);
        throw new BadRequestError("A valid transfer code is required.");
      }

      const claimRef = db.collection("property_transfer_claims").doc(userId + "_" + code);
      const priorClaim = await claimRef.get();
      if (priorClaim.exists) {
        const prior = priorClaim.data() || {};
        const priorPropertyId = String(prior.propertyId || "");
        if (!priorPropertyId) throw new Error("Property transfer idempotency record is invalid.");
        return res.json({ success: true, id: priorPropertyId, duplicate: true });
      }

      const newOwnerRef = db.collection("users").doc(userId);
      const newOwnerSnap = await newOwnerRef.get();
      const newOwnerProfile = newOwnerSnap.exists ? (newOwnerSnap.data() || {}) : {};
      const newOwnerIsGotham = newOwnerProfile.subscriptionType === "gotham_saas" || newOwnerProfile.isGothamSubscriber === true;
      let verifiedGothamSubscriptionId = "";
      let verifiedGothamStatus = "";
      if (newOwnerIsGotham) {
        verifiedGothamSubscriptionId = String(newOwnerProfile.gothamSubscriptionId || "");
        if (!verifiedGothamSubscriptionId) throw new ForbiddenError("No verified Gotham subscription is linked to this account.");
        if (verifiedGothamSubscriptionId.startsWith("mock_")) {
          if (process.env.NODE_ENV === "production" || process.env.ALLOW_MOCK_PAYMENTS !== "true") {
            return res.status(503).json({ error: "Gotham subscription verification is unavailable." });
          }
          verifiedGothamStatus = String(newOwnerProfile.gothamSubscriptionStatus || "").trim().toLowerCase();
          if (newOwnerProfile.gothamCancelAtPeriodEnd) {
            const mockEndMs = newOwnerProfile.gothamCurrentPeriodEnd
              ? new Date(newOwnerProfile.gothamCurrentPeriodEnd).getTime()
              : 0;
            if (!Number.isFinite(mockEndMs) || mockEndMs <= Date.now()) {
              throw new ForbiddenError("Gotham subscription is not currently entitled to receive another property.");
            }
          }
        } else {
          let stripeClient: Stripe;
          try { stripeClient = getStripe(); } catch (_) {
            return res.status(503).json({ error: "Stripe is unavailable; Gotham entitlement could not be verified." });
          }
          let liveSubscription: Stripe.Subscription;
          try { liveSubscription = await stripeClient.subscriptions.retrieve(verifiedGothamSubscriptionId); } catch (_) {
            return res.status(503).json({ error: "Gotham subscription could not be verified with Stripe." });
          }
          verifiedGothamStatus = String(liveSubscription.status || "").trim().toLowerCase();
          const paidThrough = Number((liveSubscription as any).current_period_end || 0);
          const expiredCancellation = Boolean((liveSubscription as any).cancel_at_period_end) &&
            (!paidThrough || Date.now() >= paidThrough * 1000);
          if (!["active", "trialing"].includes(verifiedGothamStatus) || expiredCancellation) {
            throw new ForbiddenError("Gotham subscription is not currently entitled to receive another property.");
          }
        }
        if (!["active", "trialing"].includes(verifiedGothamStatus)) {
          throw new ForbiddenError("Gotham subscription is not currently entitled to receive another property.");
        }
      }

      const transferQuery = db.collection("properties")
        .where("transferCode", "==", code)
        .where("transferStatus", "==", "pending")
        .limit(2);
      const result = await db.runTransaction(async (tx: any) => {
        // Check buyer's idempotency claim FIRST inside the transaction so concurrent
        // duplicate claim requests from the same buyer return duplicate: true cleanly
        // even after the first request clears transferCode / transferStatus.
        const [claimSnap, matches] = await Promise.all([
          tx.get(claimRef),
          tx.get(transferQuery),
        ]);
        if (claimSnap.exists) {
          const prior = claimSnap.data() || {};
          const priorPropertyId = String(prior.propertyId || "");
          if (!priorPropertyId) throw new Error("Property transfer idempotency record is invalid.");
          return { id: priorPropertyId, duplicate: true };
        }
        if (matches.size !== 1) throw new NotFoundError("Invalid, expired, or already claimed transfer code.");
        const propertyDoc = matches.docs[0];
        const propertyRef = propertyDoc.ref;
        const property = propertyDoc.data() || {};
        // AT-PASS-06: Reject missing or expired transfer expiration timestamps server-side
        const rawExpiry = property.transferExpiresAt || property.expiresAt;
        if (!rawExpiry) {
          throw new ForbiddenError("This property transfer code is missing an expiration timestamp and cannot be claimed.");
        }
        const expiry = new Date(rawExpiry).getTime();
        if (!Number.isFinite(expiry) || expiry <= Date.now()) {
          throw new ForbiddenError("This property transfer code has expired or is invalid.");
        }
        if (property.transferTargetEmail) {
          const expectedEmail = String(property.transferTargetEmail).trim().toLowerCase();
          const claimantEmail = String(user.email || "").trim().toLowerCase();
          if (!user.email_verified || !claimantEmail || claimantEmail !== expectedEmail) {
            throw new ForbiddenError("This transfer code is restricted to the verified buyer email specified by the owner.");
          }
        }
        const previousOwnerId = String(property.ownerId || property.userId || property.landlordId || "");
        if (!previousOwnerId) throw new ForbiddenError("Property has no verifiable previous owner.");
        if (previousOwnerId === userId) throw new BadRequestError("This property is already owned by your account.");

        const previousOwnerRef = db.collection("users").doc(previousOwnerId);
        const previousUsageRef = db.collection("gotham_property_usage").doc(previousOwnerId);
        const newUsageRef = db.collection("gotham_property_usage").doc(userId);
        const [previousOwnerSnap, latestNewOwnerSnap, previousUsageSnap, newUsageSnap] = await Promise.all([
          tx.get(previousOwnerRef), tx.get(newOwnerRef), tx.get(previousUsageRef), tx.get(newUsageRef)
        ]);
        const previousProfile = previousOwnerSnap.exists ? (previousOwnerSnap.data() || {}) : {};
        const currentNewProfile = latestNewOwnerSnap.exists ? (latestNewOwnerSnap.data() || {}) : {};
        const previousIsGotham = previousProfile.subscriptionType === "gotham_saas" || previousProfile.isGothamSubscriber === true || previousUsageSnap.exists;
        const currentNewIsGotham = currentNewProfile.subscriptionType === "gotham_saas" || currentNewProfile.isGothamSubscriber === true;
        if (currentNewIsGotham && (
          currentNewProfile.gothamSubscriptionId !== verifiedGothamSubscriptionId ||
          !["active", "trialing"].includes(verifiedGothamStatus.toLowerCase())
        )) throw new ForbiddenError("Gotham subscription changed during the property transfer. Please retry.");

        let previousCount: number | null = null;
        let newCount: number | null = null;
        if (previousIsGotham) {
          if (previousUsageSnap.exists) {
            const decrement = decrementGothamPropertyUsage(Number(previousUsageSnap.data()?.propertyCount));
            if (!decrement.allowed) {
              if ("reason" in decrement && decrement.reason === "invalid_usage") {
                throw new ForbiddenError("Previous owner's Gotham usage requires reconciliation.");
              }
              throw new ForbiddenError("Previous owner's Gotham usage is inconsistent; transfer requires reconciliation.");
            }
            previousCount = decrement.nextUsage;
          } else {
            const [ownerQ, userQ, landlordQ] = await Promise.all([
              tx.get(db.collection("properties").where("ownerId", "==", previousOwnerId)),
              tx.get(db.collection("properties").where("userId", "==", previousOwnerId)),
              tx.get(db.collection("properties").where("landlordId", "==", previousOwnerId))
            ]);
            const ids = new Set<string>();
            for (const snap of [ownerQ, userQ, landlordQ]) snap.docs.forEach((doc: any) => {
              if (doc.id !== propertyRef.id) ids.add(doc.id);
            });
            previousCount = ids.size;
          }
        }
        if (currentNewIsGotham || newUsageSnap.exists) {
          const allowance = currentNewIsGotham ? Number(currentNewProfile.gothamDoorsCount) : 0;
          let currentNewCount: number;
          if (newUsageSnap.exists) {
            currentNewCount = Number(newUsageSnap.data()?.propertyCount);
          } else {
            const [ownerQ, userQ, landlordQ] = await Promise.all([
              tx.get(db.collection("properties").where("ownerId", "==", userId)),
              tx.get(db.collection("properties").where("userId", "==", userId)),
              tx.get(db.collection("properties").where("landlordId", "==", userId))
            ]);
            const ids = new Set<string>();
            for (const snap of [ownerQ, userQ, landlordQ]) snap.docs.forEach((doc: any) => ids.add(doc.id));
            currentNewCount = ids.size;
          }
          const quotaDecision = evaluateGothamPropertyQuota(currentNewCount, allowance, currentNewIsGotham);
          if (!quotaDecision.allowed) {
            if ("reason" in quotaDecision && quotaDecision.reason === "invalid_usage") {
              throw new ForbiddenError("New owner's Gotham usage requires reconciliation.");
            }
            if ("reason" in quotaDecision && quotaDecision.reason === "invalid_allowance") {
              throw new ForbiddenError("New owner's Gotham door allowance is invalid.");
            }
            throw new ForbiddenError("Your Gotham subscription has reached its purchased property limit.");
          }
          newCount = quotaDecision.nextUsage;
        }

        tx.update(
          propertyRef,
          buildClaimPropertyTransferUpdate({
            property,
            newOwnerId: userId,
            newOwnerEmail: user.email || null,
            transferCode: code,
          })
        );
        // Remove previous owner's public passport projection atomically upon ownership transfer
        tx.delete(db.collection("public_properties").doc(propertyRef.id));
        if (previousCount !== null) tx.set(previousUsageRef, {
          userId: previousOwnerId, propertyCount: previousCount,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
        if (newCount !== null) tx.set(newUsageRef, {
          userId, propertyCount: newCount,
          ...(currentNewIsGotham ? { allowance: Number(currentNewProfile.gothamDoorsCount) } : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
        tx.create(claimRef, {
          userId, propertyId: propertyRef.id,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
        return { id: propertyRef.id, duplicate: false };
      });
      if (!result.id) throw new Error("Property transfer idempotency record is invalid.");
      res.json({ success: true, ...result });
    } catch (error: any) {
      console.error("Claim Property Transfer Error:", error);
      sendHttpError(res, error, req);
    }
  });
}
