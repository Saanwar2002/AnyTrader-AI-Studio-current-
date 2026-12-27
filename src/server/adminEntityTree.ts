/**
 * Server-Authoritative Admin Entity Lookup & Full Relationship Tree Explorer
 *
 * Allows authenticated administrators to resolve ANY Profile ID (`T-10001`, `H-10002`, `B-10003`,
 * `D-10004`, `T-001`, or historical `previousMemberIds`), AnyTrader Job ID (`AT-100001`, `JOB-...`,
 * or Firestore `jobId`), AnyRoller Ride ID (`AR-100002`, or Firestore `rideId`), email, or Firebase `uid`
 * and inspect the complete interlinked lifecycle tree from creation through completion.
 */

import { BadRequestError, NotFoundError } from "./httpErrors.ts";
import {
  buildProfileRoleMemberIds,
  classifyAdminLookupQuery,
  extractUnifiedProfileSequence,
} from "./unifiedIdEngine.ts";

export type AdminTreeEntityType = "profile" | "job" | "ride";

function readExists(snap: any): boolean {
  if (!snap) return false;
  return typeof snap.exists === "function" ? Boolean(snap.exists()) : Boolean(snap.exists);
}

function readData(snap: any): Record<string, any> {
  if (!snap) return {};
  return (typeof snap.data === "function" ? snap.data() : snap.data) || {};
}

async function safeGetDoc(ref: any): Promise<{ exists: boolean; id: string; data: Record<string, any> }> {
  try {
    const snap = await ref.get();
    const exists = readExists(snap);
    return { exists, id: snap?.id || ref?.id || "", data: exists ? readData(snap) : {} };
  } catch {
    return { exists: false, id: ref?.id || "", data: {} };
  }
}

async function safeQueryDocs(queryOrPromise: any): Promise<Array<{ id: string; data: Record<string, any> }>> {
  try {
    const snap = typeof queryOrPromise?.get === "function" ? await queryOrPromise.get() : await queryOrPromise;
    const docs = Array.isArray(snap?.docs) ? snap.docs : [];
    return docs.map((d: any) => ({ id: d.id, data: readData(d) }));
  } catch {
    return [];
  }
}

function toIsoTimestamp(val: any): string | null {
  if (!val) return null;
  if (typeof val === "string") return val;
  if (typeof val?.toDate === "function") {
    try {
      return val.toDate().toISOString();
    } catch {
      return null;
    }
  }
  if (typeof val?.seconds === "number") {
    return new Date(val.seconds * 1000).toISOString();
  }
  return null;
}

function sanitizeProfileNode(uid: string, data: Record<string, any>) {
  return {
    uid,
    memberId: data.memberId || null,
    originalMemberId: data.originalMemberId || data.standardMemberId || null,
    previousMemberIds: Array.isArray(data.previousMemberIds) ? data.previousMemberIds : [],
    memberSequence: typeof data.memberSequence === "number" ? data.memberSequence : null,
    roleMemberIds: buildProfileRoleMemberIds(data),
    name: data.businessName || data.name || data.displayName || "Unknown User",
    email: data.email || null,
    phone: data.phone || data.phoneNumber || null,
    role: data.role || "homeowner",
    accountType: data.accountType || null,
    capabilities: Array.isArray(data.capabilities) ? data.capabilities : [],
    businessLayer: data.businessLayer || null,
    primaryTrade: data.primaryTrade || data.category || null,
    city: data.city || null,
    postcodeArea: data.postcodeArea || null,
    tierId: data.tierId || null,
    verificationStatus: data.verificationStatus || "unverified",
    isVerified: Boolean(data.isVerified || data.verifiedTrader),
    isFoundingMember: Boolean(data.isFoundingMember),
    driverApproved: data.driverApproved ?? null,
    status: data.isSuspended || data.isDisabled ? "suspended" : data.status || "active",
    createdAt: toIsoTimestamp(data.createdAt),
    updatedAt: toIsoTimestamp(data.updatedAt),
  };
}

function sanitizeJobSummaryNode(id: string, data: Record<string, any>) {
  return {
    id,
    jobId: id,
    jobNo: data.jobNo || data.unifiedJobId || null,
    unifiedJobId: data.unifiedJobId || data.jobNo || null,
    jobPlatform: "anytrader" as const,
    title: data.title || "Untitled Job",
    category: data.category || null,
    status: data.status || "open",
    urgency: data.urgency || "standard",
    city: data.city || null,
    postcodeArea: data.postcodeArea || null,
    homeownerId: data.homeownerId || data.userId || null,
    homeownerMemberId: data.homeownerMemberId || null,
    acceptedTraderId:
      data.acceptedTradespersonId || data.acceptedTraderId || data.tradespersonId || data.assignedTraderId || null,
    acceptedTraderMemberId: data.acceptedTraderMemberId || null,
    targetTraderId: data.targetTradespersonId || data.targetTraderId || data.directTraderId || null,
    targetTraderMemberId: data.targetTraderMemberId || null,
    isDirectJob: Boolean(data.isDirectJob || data.isDirectQuote),
    quoteCount: Number(data.quoteCount || 0),
    acceptedQuoteId: data.acceptedQuoteId || null,
    acceptedAmount: data.acceptedAmount ?? data.agreedPrice ?? data.price ?? null,
    paymentStatus: data.paymentStatus || null,
    escrowStatus: data.escrowStatus || null,
    hasDispute: Boolean(data.status === "disputed" || data.disputeId || data.dispute),
    createdAt: toIsoTimestamp(data.createdAt || data.postedDate),
    acceptedAt: toIsoTimestamp(data.acceptedAt),
    startedAt: toIsoTimestamp(data.startedAt),
    completedAt: toIsoTimestamp(data.completedAt),
    cancelledAt: toIsoTimestamp(data.cancelledAt),
    updatedAt: toIsoTimestamp(data.updatedAt),
  };
}

function sanitizeRideSummaryNode(id: string, data: Record<string, any>) {
  return {
    id,
    rideId: id,
    jobNo: data.jobNo || data.rideNo || data.unifiedJobId || null,
    rideNo: data.rideNo || data.jobNo || data.unifiedJobId || null,
    unifiedJobId: data.unifiedJobId || data.rideNo || data.jobNo || null,
    jobPlatform: "anyroller" as const,
    status: data.status || "pending",
    pickup: data.pickup || data.pickupAddress || null,
    dropoff: data.dropoff || data.dropoffAddress || null,
    carCategory: data.carCategory || data.vehicleCategory || "standard",
    passengerId: data.passengerId || data.riderId || null,
    passengerMemberId: data.passengerMemberId || null,
    passengerName: data.passengerName || null,
    driverId: data.driverId || data.assignedDriverId || null,
    driverMemberId: data.driverMemberId || null,
    driverName: data.driverName || null,
    fareEstimate: data.fareEstimate ?? null,
    finalFare: data.finalFare ?? data.fare ?? data.totalFare ?? data.fareEstimate ?? null,
    paymentStatus: data.paymentStatus || "unpaid",
    payoutStatus: data.payoutStatus || "unpaid",
    createdAt: toIsoTimestamp(data.createdAt),
    acceptedAt: toIsoTimestamp(data.acceptedAt),
    startedAt: toIsoTimestamp(data.startedAt || data.tripStartedAt),
    completedAt: toIsoTimestamp(data.completedAt),
    cancelledAt: toIsoTimestamp(data.cancelledAt),
    updatedAt: toIsoTimestamp(data.updatedAt),
  };
}

async function resolveProfileDoc(
  db: any,
  idOrMemberId: string
): Promise<{ id: string; data: Record<string, any> } | null> {
  const clean = String(idOrMemberId || "").trim();
  if (!clean) return null;
  const upper = clean.toUpperCase().replace(/^#/, "");

  // 1. Direct UID lookup
  const direct = await safeGetDoc(db.collection("users").doc(clean));
  if (direct.exists) return { id: direct.id, data: direct.data };

  // 2. Active memberId lookup
  const byMemberId = await safeQueryDocs(
    db.collection("users").where("memberId", "==", upper).limit(1)
  );
  if (byMemberId.length > 0) return byMemberId[0];

  // 3. Historical previousMemberIds lookup (e.g. H-10042 after upgrade to T-10042 or T-001)
  const byPrev = await safeQueryDocs(
    db.collection("users").where("previousMemberIds", "array-contains", upper).limit(1)
  );
  if (byPrev.length > 0) return byPrev[0];

  // 4. Unified permanent profile sequence lookup (matches H-10042, T-10042, D-10042, B-10042, A-10042, or bare 10042)
  const seq = extractUnifiedProfileSequence(upper);
  if (seq !== null) {
    const bySeq = await safeQueryDocs(
      db.collection("users").where("memberSequence", "==", seq).limit(1)
    );
    if (bySeq.length > 0) return bySeq[0];
  }

  // 5. Email lookup
  if (clean.includes("@")) {
    const byEmail = await safeQueryDocs(
      db.collection("users").where("email", "==", clean.toLowerCase()).limit(1)
    );
    if (byEmail.length > 0) return byEmail[0];
  }

  return null;
}

async function resolveJobDoc(
  db: any,
  jobIdOrNo: string
): Promise<{ id: string; data: Record<string, any> } | null> {
  const clean = String(jobIdOrNo || "").trim();
  if (!clean) return null;
  const upper = clean.toUpperCase().replace(/^#/, "");

  const direct = await safeGetDoc(db.collection("jobs").doc(clean));
  if (direct.exists) return { id: direct.id, data: direct.data };

  const byJobNo = await safeQueryDocs(db.collection("jobs").where("jobNo", "==", upper).limit(1));
  if (byJobNo.length > 0) return byJobNo[0];

  const byUnified = await safeQueryDocs(db.collection("jobs").where("unifiedJobId", "==", upper).limit(1));
  if (byUnified.length > 0) return byUnified[0];

  return null;
}

async function resolveRideDoc(
  db: any,
  rideIdOrNo: string
): Promise<{ id: string; data: Record<string, any> } | null> {
  const clean = String(rideIdOrNo || "").trim();
  if (!clean) return null;
  const upper = clean.toUpperCase().replace(/^#/, "");

  const direct = await safeGetDoc(db.collection("ride_requests").doc(clean));
  if (direct.exists) return { id: direct.id, data: direct.data };

  const byRideNo = await safeQueryDocs(db.collection("ride_requests").where("rideNo", "==", upper).limit(1));
  if (byRideNo.length > 0) return byRideNo[0];

  const byJobNo = await safeQueryDocs(db.collection("ride_requests").where("jobNo", "==", upper).limit(1));
  if (byJobNo.length > 0) return byJobNo[0];

  const byUnified = await safeQueryDocs(db.collection("ride_requests").where("unifiedJobId", "==", upper).limit(1));
  if (byUnified.length > 0) return byUnified[0];

  return null;
}

/**
 * Global admin entity lookup across Profiles (current & previous memberId, uid, email),
 * AnyTrader Jobs (AT-..., JOB-..., jobId), and AnyRoller Rides (AR-..., rideId).
 */
export async function lookupAdminEntities(db: any, rawQuery: string): Promise<{
  query: string;
  profiles: ReturnType<typeof sanitizeProfileNode>[];
  jobs: ReturnType<typeof sanitizeJobSummaryNode>[];
  rides: ReturnType<typeof sanitizeRideSummaryNode>[];
}> {
  if (!db) throw new BadRequestError("Database service unavailable");
  const q = classifyAdminLookupQuery(rawQuery);
  if (!q.raw || q.raw.length < 2 || q.raw.length > 128) {
    throw new BadRequestError("Lookup query must be between 2 and 128 characters.");
  }

  const profileMap = new Map<string, Record<string, any>>();
  const jobMap = new Map<string, Record<string, any>>();
  const rideMap = new Map<string, Record<string, any>>();

  const tasks: Array<Promise<void>> = [];

  // Profile lookups (UID, memberId, previousMemberIds, unified memberSequence, email)
  tasks.push(
    (async () => {
      const [byUid, byMemberId, byPrev, bySequence, byEmail] = await Promise.all([
        safeGetDoc(db.collection("users").doc(q.raw)),
        safeQueryDocs(db.collection("users").where("memberId", "==", q.upper).limit(10)),
        safeQueryDocs(db.collection("users").where("previousMemberIds", "array-contains", q.upper).limit(10)),
        q.memberSequence !== null
          ? safeQueryDocs(db.collection("users").where("memberSequence", "==", q.memberSequence).limit(10))
          : Promise.resolve([]),
        q.isEmail
          ? safeQueryDocs(db.collection("users").where("email", "==", q.lower).limit(10))
          : Promise.resolve([]),
      ]);
      if (byUid.exists) profileMap.set(byUid.id, byUid.data);
      for (const d of [...byMemberId, ...byPrev, ...bySequence, ...byEmail]) {
        profileMap.set(d.id, d.data);
      }
    })()
  );

  // AnyTrader Job lookups (jobId, jobNo, unifiedJobId)
  tasks.push(
    (async () => {
      const [byId, byJobNo, byUnified] = await Promise.all([
        safeGetDoc(db.collection("jobs").doc(q.raw)),
        safeQueryDocs(db.collection("jobs").where("jobNo", "==", q.upper).limit(10)),
        safeQueryDocs(db.collection("jobs").where("unifiedJobId", "==", q.upper).limit(10)),
      ]);
      if (byId.exists) jobMap.set(byId.id, byId.data);
      for (const d of [...byJobNo, ...byUnified]) {
        jobMap.set(d.id, d.data);
      }
    })()
  );

  // AnyRoller Ride lookups (rideId, rideNo, jobNo, unifiedJobId)
  tasks.push(
    (async () => {
      const [byId, byRideNo, byJobNo] = await Promise.all([
        safeGetDoc(db.collection("ride_requests").doc(q.raw)),
        safeQueryDocs(db.collection("ride_requests").where("rideNo", "==", q.upper).limit(10)),
        safeQueryDocs(db.collection("ride_requests").where("jobNo", "==", q.upper).limit(10)),
      ]);
      if (byId.exists) rideMap.set(byId.id, byId.data);
      for (const d of [...byRideNo, ...byJobNo]) {
        rideMap.set(d.id, d.data);
      }
    })()
  );

  await Promise.all(tasks);

  return {
    query: q.raw,
    profiles: Array.from(profileMap.entries()).map(([id, data]) => sanitizeProfileNode(id, data)),
    jobs: Array.from(jobMap.entries()).map(([id, data]) => sanitizeJobSummaryNode(id, data)),
    rides: Array.from(rideMap.entries()).map(([id, data]) => sanitizeRideSummaryNode(id, data)),
  };
}

/**
 * Resolves the complete interlinked admin tree for a Profile, AnyTrader Job, or AnyRoller Ride.
 */
export async function getAdminEntityTree(
  db: any,
  entityType: AdminTreeEntityType,
  rawEntityId: string
): Promise<Record<string, any>> {
  if (!db) throw new BadRequestError("Database service unavailable");
  const cleanId = String(rawEntityId || "").trim();
  if (!cleanId || cleanId.length > 128) {
    throw new BadRequestError("Valid entity identifier is required.");
  }

  if (entityType === "profile") {
    const resolved = await resolveProfileDoc(db, cleanId);
    if (!resolved) {
      throw new NotFoundError(`Profile '${cleanId}' was not found.`);
    }
    const uid = resolved.id;
    const profileNode = sanitizeProfileNode(uid, resolved.data);

    const [
      publicProfileDoc,
      jobsAsHomeowner,
      jobsAsAcceptedTrader,
      jobsAsLegacyTrader,
      ridesAsPassenger,
      ridesAsDriver,
      ridesAsAssignedDriver,
      disputesByUser,
      propertiesOwned,
      invoicesOwned,
      auditLogs,
    ] = await Promise.all([
      safeGetDoc(db.collection("public_profiles").doc(uid)),
      safeQueryDocs(db.collection("jobs").where("homeownerId", "==", uid).limit(40)),
      safeQueryDocs(db.collection("jobs").where("acceptedTradespersonId", "==", uid).limit(40)),
      safeQueryDocs(db.collection("jobs").where("tradespersonId", "==", uid).limit(40)),
      safeQueryDocs(db.collection("ride_requests").where("passengerId", "==", uid).limit(40)),
      safeQueryDocs(db.collection("ride_requests").where("driverId", "==", uid).limit(40)),
      safeQueryDocs(db.collection("ride_requests").where("assignedDriverId", "==", uid).limit(40)),
      safeQueryDocs(db.collection("disputes").where("raisedBy", "==", uid).limit(20)),
      safeQueryDocs(db.collection("properties").where("ownerId", "==", uid).limit(25)),
      safeQueryDocs(db.collection("site_visit_invoices").where("traderUid", "==", uid).limit(25)),
      safeQueryDocs(db.collection("admin_audit_logs").where("targetId", "==", uid).limit(25)),
    ]);

    const traderJobsMap = new Map<string, Record<string, any>>();
    for (const d of [...jobsAsAcceptedTrader, ...jobsAsLegacyTrader]) {
      traderJobsMap.set(d.id, d.data);
    }

    const driverRidesMap = new Map<string, Record<string, any>>();
    for (const d of [...ridesAsDriver, ...ridesAsAssignedDriver]) {
      driverRidesMap.set(d.id, d.data);
    }

    let submittedQuotes: Array<{ id: string; data: Record<string, any> }> = [];
    if (typeof db.collectionGroup === "function") {
      submittedQuotes = await safeQueryDocs(
        db.collectionGroup("quotes").where("tradespersonId", "==", uid).limit(40)
      );
    }

    return {
      entityType: "profile",
      root: profileNode,
      publicProfile: {
        exists: publicProfileDoc.exists,
        memberId: publicProfileDoc.data?.memberId || null,
        isVerified: Boolean(publicProfileDoc.data?.isVerified || publicProfileDoc.data?.verifiedTrader),
        isFoundingMember: Boolean(publicProfileDoc.data?.isFoundingMember),
        inSyncWithUser: !publicProfileDoc.exists
          ? null
          : (publicProfileDoc.data?.memberId || null) === (profileNode.memberId || null),
      },
      summary: {
        anyTraderJobsAsHomeowner: jobsAsHomeowner.length,
        anyTraderJobsAsTrader: traderJobsMap.size,
        submittedQuotes: submittedQuotes.length,
        anyRollerRidesAsPassenger: ridesAsPassenger.length,
        anyRollerRidesAsDriver: driverRidesMap.size,
        properties: propertiesOwned.length,
        invoices: invoicesOwned.length,
        disputes: disputesByUser.length,
      },
      branches: {
        anyTraderJobsAsHomeowner: jobsAsHomeowner.map((d) => sanitizeJobSummaryNode(d.id, d.data)),
        anyTraderJobsAsTrader: Array.from(traderJobsMap.entries()).map(([id, d]) => sanitizeJobSummaryNode(id, d)),
        submittedQuotes: submittedQuotes.map((q) => ({
          id: q.id,
          jobId: q.data.jobId || null,
          jobNo: q.data.jobNo || null,
          status: q.data.status || "pending",
          amount: q.data.amount ?? q.data.totalAmount ?? null,
          homeownerId: q.data.homeownerId || null,
          homeownerMemberId: q.data.homeownerMemberId || null,
          createdAt: toIsoTimestamp(q.data.createdAt),
        })),
        anyRollerRidesAsPassenger: ridesAsPassenger.map((d) => sanitizeRideSummaryNode(d.id, d.data)),
        anyRollerRidesAsDriver: Array.from(driverRidesMap.entries()).map(([id, d]) => sanitizeRideSummaryNode(id, d)),
        properties: propertiesOwned.map((p) => ({
          id: p.id,
          name: p.data.name || p.data.address?.line1 || "Property",
          postcodeArea: p.data.postcodeArea || null,
          status: p.data.status || "active",
        })),
        invoices: invoicesOwned.map((inv) => ({
          id: inv.id,
          invoiceNumber: inv.data.invoiceNumber || inv.id,
          jobId: inv.data.jobId || null,
          status: inv.data.status || "draft",
          totalGbp: inv.data.totalGbp ?? inv.data.total ?? null,
          createdAt: toIsoTimestamp(inv.data.createdAt),
        })),
        disputes: disputesByUser.map((disp) => ({
          id: disp.id,
          jobId: disp.data.jobId || null,
          rideId: disp.data.rideId || null,
          status: disp.data.status || "open",
          reason: disp.data.reason || null,
          createdAt: toIsoTimestamp(disp.data.createdAt),
        })),
        auditLogs: auditLogs.map((a) => ({
          id: a.id,
          action: a.data.action || "unknown",
          details: a.data.details || "",
          adminEmail: a.data.adminEmail || null,
          timestamp: toIsoTimestamp(a.data.timestamp || a.data.createdAt),
        })),
      },
    };
  }

  if (entityType === "job") {
    const resolved = await resolveJobDoc(db, cleanId);
    if (!resolved) {
      throw new NotFoundError(`AnyTrader job '${cleanId}' was not found.`);
    }
    const jobId = resolved.id;
    const jobData = resolved.data;
    const root = sanitizeJobSummaryNode(jobId, jobData);

    const homeownerUid = root.homeownerId;
    const acceptedTraderUid = root.acceptedTraderId;
    const targetTraderUid = root.targetTraderId && root.targetTraderId !== acceptedTraderUid ? root.targetTraderId : null;

    const [
      homeownerDoc,
      acceptedTraderDoc,
      targetTraderDoc,
      publicCardDoc,
      arrivalPinDoc,
      quotesDocs,
      ledgerDocs,
      conversationsDocs,
      reviewsDocs,
      disputesDocs,
      invoicesDocs,
    ] = await Promise.all([
      homeownerUid ? safeGetDoc(db.collection("users").doc(homeownerUid)) : Promise.resolve({ exists: false, id: "", data: {} as Record<string, any> }),
      acceptedTraderUid ? safeGetDoc(db.collection("users").doc(acceptedTraderUid)) : Promise.resolve({ exists: false, id: "", data: {} as Record<string, any> }),
      targetTraderUid ? safeGetDoc(db.collection("users").doc(targetTraderUid)) : Promise.resolve({ exists: false, id: "", data: {} as Record<string, any> }),
      safeGetDoc(db.collection("public_job_cards").doc(jobId)),
      safeGetDoc(db.collection("job_arrival_pins").doc(jobId)),
      safeQueryDocs(db.collection("jobs").doc(jobId).collection("quotes").limit(50)),
      safeQueryDocs(db.collection("payment_ledger").where("jobId", "==", jobId).limit(50)),
      safeQueryDocs(db.collection("conversations").where("jobId", "==", jobId).limit(30)),
      safeQueryDocs(db.collection("reviews").where("jobId", "==", jobId).limit(20)),
      safeQueryDocs(db.collection("disputes").where("jobId", "==", jobId).limit(20)),
      safeQueryDocs(db.collection("site_visit_invoices").where("jobId", "==", jobId).limit(20)),
    ]);

    // Enrich root memberIds from live profiles if older jobs predate memberId stamping
    if (!root.homeownerMemberId && homeownerDoc.exists) {
      root.homeownerMemberId = homeownerDoc.data.memberId || null;
    }
    if (!root.acceptedTraderMemberId && acceptedTraderDoc.exists) {
      root.acceptedTraderMemberId = acceptedTraderDoc.data.memberId || null;
    }
    if (!root.targetTraderMemberId && targetTraderDoc.exists) {
      root.targetTraderMemberId = targetTraderDoc.data.memberId || null;
    }

    const milestones = Array.isArray(jobData.milestones) ? jobData.milestones : [];

    return {
      entityType: "job",
      root,
      lifecycle: {
        createdAt: root.createdAt,
        acceptedAt: root.acceptedAt,
        startedAt: root.startedAt,
        completedAt: root.completedAt,
        cancelledAt: root.cancelledAt,
        publicCardActive: publicCardDoc.exists,
        arrivalPinIssued: arrivalPinDoc.exists,
        arrivalPinVerified: Boolean(arrivalPinDoc.data?.verified || arrivalPinDoc.data?.usedAt),
      },
      profiles: {
        homeowner: homeownerDoc.exists ? sanitizeProfileNode(homeownerDoc.id, homeownerDoc.data) : null,
        acceptedTrader: acceptedTraderDoc.exists ? sanitizeProfileNode(acceptedTraderDoc.id, acceptedTraderDoc.data) : null,
        targetTrader: targetTraderDoc.exists ? sanitizeProfileNode(targetTraderDoc.id, targetTraderDoc.data) : null,
      },
      branches: {
        quotes: quotesDocs.map((q) => ({
          id: q.id,
          tradespersonId: q.data.tradespersonId || q.data.traderId || null,
          traderMemberId: q.data.traderMemberId || null,
          amount: q.data.amount ?? q.data.totalAmount ?? null,
          status: q.data.status || "pending",
          createdAt: toIsoTimestamp(q.data.createdAt),
          acceptedAt: toIsoTimestamp(q.data.acceptedAt),
        })),
        milestones: milestones.map((m: any) => ({
          id: m.id || null,
          title: m.title || "Milestone",
          amount: m.amount ?? null,
          status: m.status || "pending",
          transferStatus: m.transferStatus || null,
        })),
        paymentLedger: ledgerDocs.map((l) => ({
          id: l.id,
          type: l.data.type || l.data.eventType || "entry",
          amount: l.data.amount ?? l.data.grossAmount ?? null,
          netPayout: l.data.netPayout ?? null,
          platformFee: l.data.platformFee ?? null,
          status: l.data.status || null,
          createdAt: toIsoTimestamp(l.data.createdAt || l.data.timestamp),
        })),
        conversations: conversationsDocs.map((c) => ({
          id: c.id,
          participants: Array.isArray(c.data.participants) ? c.data.participants : [],
          lastMessageAt: toIsoTimestamp(c.data.lastMessageAt || c.data.updatedAt),
        })),
        invoices: invoicesDocs.map((inv) => ({
          id: inv.id,
          invoiceNumber: inv.data.invoiceNumber || inv.id,
          status: inv.data.status || "draft",
          totalGbp: inv.data.totalGbp ?? inv.data.total ?? null,
        })),
        reviews: reviewsDocs.map((r) => ({
          id: r.id,
          reviewerId: r.data.reviewerId || r.data.authorId || null,
          rating: r.data.rating ?? null,
          status: r.data.status || "published",
          createdAt: toIsoTimestamp(r.data.createdAt),
        })),
        disputes: disputesDocs.map((disp) => ({
          id: disp.id,
          status: disp.data.status || "open",
          reason: disp.data.reason || null,
          raisedBy: disp.data.raisedBy || null,
          createdAt: toIsoTimestamp(disp.data.createdAt),
        })),
      },
    };
  }

  if (entityType === "ride") {
    const resolved = await resolveRideDoc(db, cleanId);
    if (!resolved) {
      throw new NotFoundError(`AnyRoller ride '${cleanId}' was not found.`);
    }
    const rideId = resolved.id;
    const rideData = resolved.data;
    const root = sanitizeRideSummaryNode(rideId, rideData);

    const [passengerDoc, driverDoc, payoutDocs, disputesDocs, messagesDocs] = await Promise.all([
      root.passengerId
        ? safeGetDoc(db.collection("users").doc(root.passengerId))
        : Promise.resolve({ exists: false, id: "", data: {} as Record<string, any> }),
      root.driverId
        ? safeGetDoc(db.collection("users").doc(root.driverId))
        : Promise.resolve({ exists: false, id: "", data: {} as Record<string, any> }),
      safeQueryDocs(db.collection("driver_payouts").where("rideId", "==", rideId).limit(20)),
      safeQueryDocs(db.collection("disputes").where("rideId", "==", rideId).limit(20)),
      safeQueryDocs(db.collection("ride_requests").doc(rideId).collection("messages").limit(25)),
    ]);

    if (!root.passengerMemberId && passengerDoc.exists) {
      root.passengerMemberId = passengerDoc.data.memberId || null;
    }
    if (!root.driverMemberId && driverDoc.exists) {
      root.driverMemberId = driverDoc.data.memberId || null;
    }

    return {
      entityType: "ride",
      root,
      lifecycle: {
        createdAt: root.createdAt,
        acceptedAt: root.acceptedAt,
        startedAt: root.startedAt,
        completedAt: root.completedAt,
        cancelledAt: root.cancelledAt,
        paymentStatus: root.paymentStatus,
        payoutStatus: root.payoutStatus,
      },
      profiles: {
        passenger: passengerDoc.exists ? sanitizeProfileNode(passengerDoc.id, passengerDoc.data) : null,
        driver: driverDoc.exists ? sanitizeProfileNode(driverDoc.id, driverDoc.data) : null,
      },
      branches: {
        payouts: payoutDocs.map((p) => ({
          id: p.id,
          amount: p.data.amount ?? p.data.amountPence ?? null,
          status: p.data.status || null,
          stripeTransferId: p.data.stripeTransferId || p.data.transferId || null,
          createdAt: toIsoTimestamp(p.data.createdAt),
        })),
        disputes: disputesDocs.map((disp) => ({
          id: disp.id,
          status: disp.data.status || "open",
          reason: disp.data.reason || null,
          createdAt: toIsoTimestamp(disp.data.createdAt),
        })),
        messagesCount: messagesDocs.length,
      },
    };
  }

  throw new BadRequestError(`Unsupported entityType '${String(entityType)}'. Expected profile, job, or ride.`);
}
