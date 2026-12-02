import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  BASE_VERIFICATION_REQUIREMENTS,
  MAX_VERIFICATION_FILE_BYTES,
  parseExpiryEndOfDayMs,
  isValidVerificationExpiryDate,
  isDocumentExpired,
  isDocumentExpiringSoon,
  getEffectiveDocumentStatus,
  canDocumentBeUploadedOrRenewed,
  getRequiredVerificationChecklist,
  isTrustedFirebaseStorageUrl,
  isValidVerificationStoragePath,
  validateVerificationFile,
  deriveVerifiedCredentialFlags,
  summarizeTraderDocumentHealth,
} from "../../src/lib/verificationComplianceHelpers.ts";
import { getTraderUnifiedTrustBadges } from "../../src/lib/trustBadges.ts";
import { evaluateTraderDocumentCompliance } from "../../src/lib/traderCompliance.ts";
import { executeSubmitVerificationDocumentCommand } from "../../src/server/verificationLifecycle.ts";
import { reviewTraderVerificationDocument } from "../../src/server/accountLifecycle.ts";
import { executeSyncExpiredVerificationDocsCommand } from "../../src/server/slice1AccountCommands.ts";
import { BadRequestError, ForbiddenError } from "../../src/server/httpErrors.ts";

function createInMemoryFirestore(initial: Record<string, Record<string, any>> = {}) {
  const store: Record<string, Record<string, any>> = {};
  for (const [col, docs] of Object.entries(initial)) {
    store[col] = {};
    for (const [id, data] of Object.entries(docs)) {
      store[col][id] = structuredClone(data);
    }
  }

  let autoId = 1;
  const ensureCol = (col: string) => {
    if (!store[col]) store[col] = {};
    return store[col];
  };

  const applyWrite = (col: string, id: string, data: Record<string, any>, merge: boolean) => {
    const bucket = ensureCol(col);
    const prev = merge && bucket[id] ? structuredClone(bucket[id]) : {};
    bucket[id] = { ...prev, ...structuredClone(data) };
  };

  const makeDocRef = (col: string, id: string) => ({
    __col: col,
    __id: id,
    id,
    path: `${col}/${id}`,
    async get() {
      const bucket = ensureCol(col);
      const exists = Object.prototype.hasOwnProperty.call(bucket, id);
      return {
        id,
        exists,
        data: () => (exists ? structuredClone(bucket[id]) : undefined),
      };
    },
    async set(data: Record<string, any>, opts?: { merge?: boolean }) {
      applyWrite(col, id, data, Boolean(opts?.merge));
    },
    async update(data: Record<string, any>) {
      const bucket = ensureCol(col);
      if (!bucket[id]) throw new Error(`Missing ${col}/${id}`);
      applyWrite(col, id, data, true);
    },
  });

  return {
    store,
    collection(col: string) {
      return {
        doc(id?: string) {
          return makeDocRef(col, id || `auto_${autoId++}`);
        },
        async add(data: Record<string, any>) {
          const id = `auto_${autoId++}`;
          applyWrite(col, id, data, false);
          return makeDocRef(col, id);
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
          applyWrite(ref.__col, ref.__id, data, Boolean(opts?.merge));
        },
        update(ref: any, data: Record<string, any>) {
          const bucket = ensureCol(ref.__col);
          if (!bucket[ref.__id]) throw new Error(`Missing ${ref.__col}/${ref.__id}`);
          applyWrite(ref.__col, ref.__id, data, true);
        },
      };
      return fn(tx);
    },
  };
}

describe("Phase C12 — Verification Center & Document Compliance Lifecycle", () => {
  describe("Pure Verification Compliance Helpers", () => {
    it("parses YYYY-MM-DD as end-of-day UTC so certificates expiring today stay valid until 23:59:59.999Z", () => {
      const noonToday = new Date("2026-12-02T12:00:00.000Z");
      const endOfToday = parseExpiryEndOfDayMs("2026-12-02");
      expect(endOfToday).toBe(Date.UTC(2026, 11, 2, 23, 59, 59, 999));
      expect(isDocumentExpired({ status: "approved", expiryDate: "2026-12-02" }, noonToday)).toBe(false);
      expect(isDocumentExpired({ status: "approved", expiryDate: "2026-12-01" }, noonToday)).toBe(true);
      expect(parseExpiryEndOfDayMs("2026-02-31")).toBeNull();
    });

    it("validates expiry dates within today..+15 years and rejects past or unreasonable dates", () => {
      const now = new Date("2026-12-02T12:00:00.000Z");
      expect(isValidVerificationExpiryDate("2026-12-02", now)).toBe(true);
      expect(isValidVerificationExpiryDate("2028-06-15", now)).toBe(true);
      expect(isValidVerificationExpiryDate("2026-12-01", now)).toBe(false);
      expect(isValidVerificationExpiryDate("2099-01-01", now)).toBe(false);
      expect(isValidVerificationExpiryDate("not-a-date", now)).toBe(false);
    });

    it("enforces file size (<=15MB) and allowed MIME/extension checks", () => {
      expect(validateVerificationFile({ name: "cert.pdf", size: 1024, type: "application/pdf" }).valid).toBe(true);
      expect(validateVerificationFile({ name: "id.png", size: 2048, type: "image/png" }).valid).toBe(true);
      expect(
        validateVerificationFile({ name: "huge.pdf", size: MAX_VERIFICATION_FILE_BYTES + 1, type: "application/pdf" })
          .valid
      ).toBe(false);
      expect(validateVerificationFile({ name: "script.html", size: 512, type: "text/html" }).valid).toBe(false);
      expect(validateVerificationFile({ name: "empty.pdf", size: 0, type: "application/pdf" }).valid).toBe(false);
    });

    it("deduplicates base + trade + subcategory certifications in the checklist", () => {
      const mockCatalog = [
        {
          name: "Gas & Heating",
          requiredCertifications: ["Gas Safe Register", "Public Liability Insurance"],
          subcategoryCertifications: {
            "Boiler Installation": ["Gas Safe Register", "Unvented Hot Water G3"],
          },
        },
      ];
      const list = getRequiredVerificationChecklist(
        { trades: ["Gas & Heating"], subcategories: ["Boiler Installation"] },
        mockCatalog
      );
      const types = list.map((item) => item.certType);
      expect(types).toEqual([
        ...BASE_VERIFICATION_REQUIREMENTS,
        "Gas Safe Register",
        "Unvented Hot Water G3",
      ]);
      expect(list.filter((i) => i.isBaseRequirement)).toHaveLength(2);
    });

    it("allows upload/renewal for missing, rejected, pending, expired, and expiring-soon docs only", () => {
      const now = new Date("2026-12-02T12:00:00.000Z");
      expect(canDocumentBeUploadedOrRenewed(null, now)).toBe(true);
      expect(canDocumentBeUploadedOrRenewed({ status: "rejected", expiryDate: "2028-01-01" }, now)).toBe(true);
      expect(canDocumentBeUploadedOrRenewed({ status: "pending", expiryDate: "2028-01-01" }, now)).toBe(true);
      expect(canDocumentBeUploadedOrRenewed({ status: "approved", expiryDate: "2026-11-01" }, now)).toBe(true);
      expect(canDocumentBeUploadedOrRenewed({ status: "approved", expiryDate: "2026-12-20" }, now)).toBe(true);
      expect(canDocumentBeUploadedOrRenewed({ status: "approved", expiryDate: "2027-12-20" }, now)).toBe(false);
      expect(isDocumentExpiringSoon({ status: "approved", expiryDate: "2026-12-20" }, now)).toBe(true);
      expect(isDocumentExpiringSoon({ status: "rejected", expiryDate: "2026-12-20" }, now)).toBe(false);
    });

    it("derives authoritative credential flags strictly from active non-expired approved docs", () => {
      const now = new Date("2026-12-02T12:00:00.000Z");
      const flags = deriveVerifiedCredentialFlags(
        [
          { type: "Identity Verification (Passport/Driving License)", status: "approved", expiryDate: "2030-01-01" },
          { type: "Public Liability Insurance", status: "approved", expiryDate: "2026-11-01" }, // expired!
          { type: "Gas Safe Register", status: "approved", expiryDate: "2027-06-01" },
          { type: "NICEIC Approved Contractor", status: "rejected", expiryDate: "2027-06-01" },
        ],
        now
      );
      expect(flags).toEqual({
        idVerified: true,
        publicLiabilityVerified: false,
        insuranceVerified: false,
        isGasSafeRegistered: true,
        isNiceicApproved: false,
      });

      const health = summarizeTraderDocumentHealth(
        [
          { type: "A", status: "approved", expiryDate: "2026-12-15" },
          { type: "B", status: "approved", expiryDate: "2026-10-01" },
          { type: "C", status: "rejected", expiryDate: "2028-01-01" },
          { type: "D", status: "pending", expiryDate: "2028-01-01" },
        ],
        now
      );
      expect(health.approvedActiveDocs).toHaveLength(1);
      expect(health.expiringSoonDocs).toHaveLength(1);
      expect(health.expiredDocs).toHaveLength(1);
      expect(health.rejectedDocs).toHaveLength(1);
      expect(health.pendingDocs).toHaveLength(1);
    });

    it("validates Firebase Storage URLs and owner-scoped storage paths strictly", () => {
      expect(
        isTrustedFirebaseStorageUrl(
          "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/verifications%2Fu1%2Fdoc.pdf?alt=media"
        )
      ).toBe(true);
      expect(isTrustedFirebaseStorageUrl("https://placehold.co/600x400")).toBe(false);
      expect(isTrustedFirebaseStorageUrl("data:application/pdf;base64,abc")).toBe(false);
      expect(isValidVerificationStoragePath("verifications/u1/cert_123.pdf", "u1")).toBe(true);
      expect(isValidVerificationStoragePath("verifications/u2/cert_123.pdf", "u1")).toBe(false);
      expect(isValidVerificationStoragePath("verifications/u1/../u2/cert.pdf", "u1")).toBe(false);
    });
  });

  describe("Truthful Unified Trust Badges & UK GDPR KYC Privacy", () => {
    it("NEVER fabricates approvals, fake stock URLs, or fake policy numbers for unverified tradespeople", () => {
      const now = new Date("2026-12-02T12:00:00.000Z");
      const badges = getTraderUnifiedTrustBadges(
        {
          uid: "trader_new",
          role: "tradesperson",
          trades: ["Gas & Heating"],
          verificationStatus: "provisional",
          isVerified: false,
          verificationDocs: [],
        },
        now
      );

      expect(badges).toHaveLength(5);
      for (const badge of badges) {
        expect(badge.status).not.toBe("approved");
        expect(String(badge.docUrl || "")).not.toContain("unsplash.com");
        expect(String(badge.docUrl || "")).not.toContain("mixkit.co");
        expect(String(badge.policyOrRegNumber || "")).not.toContain("PL-884920");
        expect(String(badge.policyOrRegNumber || "")).not.toContain("GB-ID-772910");
      }
    });

    it("NEVER exposes raw government photo ID fileUrl on identity_dbs badge and marks KYC badges private", () => {
      const now = new Date("2026-12-02T12:00:00.000Z");
      const badges = getTraderUnifiedTrustBadges(
        {
          uid: "trader_verified",
          role: "tradesperson",
          trades: ["Electrical"],
          verificationStatus: "verified",
          isVerified: true,
          verificationDocs: [
            {
              type: "Identity Verification (Passport/Driving License)",
              status: "approved",
              expiryDate: "2030-05-01",
              fileUrl: "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/verifications%2Fu1%2Fpassport.jpg?alt=media",
              fileName: "passport.jpg",
            },
            {
              type: "Public Liability Insurance",
              status: "approved",
              expiryDate: "2026-11-01", // expired
              policyOrRegNumber: "POL-12345",
              fileUrl: "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/verifications%2Fu1%2Fpli.pdf?alt=media",
            },
          ],
        },
        now
      );

      const idBadge = badges.find((b) => b.id === "identity_dbs")!;
      expect(idBadge.status).toBe("approved");
      expect(idBadge.isPrivateKyc).toBe(true);
      expect(idBadge.docUrl).toBeUndefined();
      expect(idBadge.docName).toBeUndefined();

      const pliBadge = badges.find((b) => b.id === "liability_insurance")!;
      expect(pliBadge.status).toBe("expired");
      expect(pliBadge.isExpired).toBe(true);
      expect(pliBadge.isPrivateKyc).toBe(true);
      expect(pliBadge.policyOrRegNumber).toBe("POL-12345");
    });
  });

  describe("Server-Authoritative Document Submission (/api/account/verification-docs)", () => {
    const validStorageUrl =
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/verifications%2Ftrader_1%2Fpli.pdf?alt=media";

    it("rejects anonymous guests, missing GDPR consent, past expiry dates, spoofed URLs, and cross-user paths", async () => {
      const db = createInMemoryFirestore({
        users: { trader_1: { uid: "trader_1", role: "tradesperson", verificationStatus: "unverified" } },
      });
      const now = new Date("2026-12-02T12:00:00.000Z");

      // Anonymous blocked
      await expect(
        executeSubmitVerificationDocumentCommand({
          db,
          identity: { uid: "trader_1", isAnonymous: true } as any,
          now,
          rawInput: {
            certType: "Public Liability Insurance",
            fileUrl: validStorageUrl,
            storagePath: "verifications/trader_1/pli.pdf",
            fileName: "pli.pdf",
            expiryDate: "2027-12-01",
            gdprConsent: true,
          },
        })
      ).rejects.toThrow(ForbiddenError);

      // Missing GDPR consent blocked
      await expect(
        executeSubmitVerificationDocumentCommand({
          db,
          identity: { uid: "trader_1" } as any,
          now,
          rawInput: {
            certType: "Public Liability Insurance",
            fileUrl: validStorageUrl,
            storagePath: "verifications/trader_1/pli.pdf",
            fileName: "pli.pdf",
            expiryDate: "2027-12-01",
            gdprConsent: false,
          },
        })
      ).rejects.toThrow(BadRequestError);

      // Past expiry date blocked
      await expect(
        executeSubmitVerificationDocumentCommand({
          db,
          identity: { uid: "trader_1" } as any,
          now,
          rawInput: {
            certType: "Public Liability Insurance",
            fileUrl: validStorageUrl,
            storagePath: "verifications/trader_1/pli.pdf",
            fileName: "pli.pdf",
            expiryDate: "2026-11-01",
            gdprConsent: true,
          },
        })
      ).rejects.toThrow(BadRequestError);

      // Untrusted placeholder URL blocked
      await expect(
        executeSubmitVerificationDocumentCommand({
          db,
          identity: { uid: "trader_1" } as any,
          now,
          rawInput: {
            certType: "Public Liability Insurance",
            fileUrl: "https://placehold.co/600x400",
            storagePath: "verifications/trader_1/pli.pdf",
            fileName: "pli.pdf",
            expiryDate: "2027-12-01",
            gdprConsent: true,
          },
        })
      ).rejects.toThrow(BadRequestError);

      // Cross-user storagePath blocked
      await expect(
        executeSubmitVerificationDocumentCommand({
          db,
          identity: { uid: "trader_1" } as any,
          now,
          rawInput: {
            certType: "Public Liability Insurance",
            fileUrl: validStorageUrl,
            storagePath: "verifications/victim_2/pli.pdf",
            fileName: "pli.pdf",
            expiryDate: "2027-12-01",
            gdprConsent: true,
          },
        })
      ).rejects.toThrow(ForbiddenError);

      // Self-approval extra field blocked by .strict()
      await expect(
        executeSubmitVerificationDocumentCommand({
          db,
          identity: { uid: "trader_1" } as any,
          now,
          rawInput: {
            certType: "Public Liability Insurance",
            fileUrl: validStorageUrl,
            storagePath: "verifications/trader_1/pli.pdf",
            fileName: "pli.pdf",
            expiryDate: "2027-12-01",
            gdprConsent: true,
            status: "approved",
          },
        })
      ).rejects.toThrow(BadRequestError);
    });

    it("forces status='pending', promotes unverified -> pending + syncs public_profiles, preserves verified on pre-expiry renewal, and logs audit event", async () => {
      const now = new Date("2026-12-02T12:00:00.000Z");
      const db = createInMemoryFirestore({
        users: {
          trader_1: { uid: "trader_1", role: "tradesperson", verificationStatus: "unverified", verificationDocs: [] },
          trader_2: { uid: "trader_2", role: "tradesperson", verificationStatus: "verified", isVerified: true, verificationDocs: [] },
        },
        public_profiles: {
          trader_1: { uid: "trader_1", verificationStatus: "unverified", isVerified: false },
          trader_2: { uid: "trader_2", verificationStatus: "verified", isVerified: true },
        },
      });

      const res1 = await executeSubmitVerificationDocumentCommand({
        db,
        identity: { uid: "trader_1" } as any,
        now,
        rawInput: {
          certType: "Public Liability Insurance",
          fileUrl: validStorageUrl,
          storagePath: "verifications/trader_1/pli.pdf",
          fileName: "pli.pdf",
          contentType: "application/pdf",
          expiryDate: "2027-12-01",
          gdprConsent: true,
          policyOrRegNumber: "AXA-99201",
        },
      });

      expect(res1.verificationStatus).toBe("pending");
      expect(res1.publicProfileSynced).toBe(true);
      expect(res1.verificationDocs[0].status).toBe("pending");
      expect(res1.verificationDocs[0].policyOrRegNumber).toBe("AXA-99201");
      expect(db.store.users.trader_1.verificationStatus).toBe("pending");
      expect(db.store.public_profiles.trader_1.verificationStatus).toBe("pending");

      // Pre-expiry renewal for already-verified trader preserves active verified status
      const res2 = await executeSubmitVerificationDocumentCommand({
        db,
        identity: { uid: "trader_2" } as any,
        now,
        rawInput: {
          certType: "Public Liability Insurance",
          fileUrl:
            "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/verifications%2Ftrader_2%2Fpli.pdf?alt=media",
          storagePath: "verifications/trader_2/pli.pdf",
          fileName: "pli_renewed.pdf",
          expiryDate: "2027-12-01",
          gdprConsent: true,
        },
      });

      expect(res2.verificationStatus).toBe("verified");
      expect(res2.verificationDocs[0].status).toBe("pending");
      expect(db.store.users.trader_2.verificationStatus).toBe("verified");
      expect(Object.keys(db.store.audit_logs || {})).toHaveLength(2);
    });
  });

  describe("Admin Review Guard, Credential Flag Sync & Expiry Revocation", () => {
    it("blocks approving an already-expired document and syncs derived credential flags on approval & expiry", async () => {
      const db = createInMemoryFirestore({
        users: {
          t1: {
            uid: "t1",
            role: "tradesperson",
            verificationStatus: "pending",
            isVerified: false,
            verificationDocs: [
              { type: "Public Liability Insurance", status: "pending", expiryDate: "2020-01-01" },
              { type: "Gas Safe Register", status: "pending", expiryDate: "2028-12-31" },
            ],
          },
        },
        public_profiles: {
          t1: { uid: "t1", verificationStatus: "pending", isVerified: false },
        },
      });

      // Cannot approve an already-expired document
      await expect(
        reviewTraderVerificationDocument({
          db,
          adminUid: "admin_1",
          targetUid: "t1",
          docType: "Public Liability Insurance",
          decision: "approved",
        })
      ).rejects.toThrow(BadRequestError);

      // Replace PLI with valid future expiry and approve both
      db.store.users.t1.verificationDocs[0].expiryDate = "2028-12-31";
      await reviewTraderVerificationDocument({
        db,
        adminUid: "admin_1",
        targetUid: "t1",
        docType: "Public Liability Insurance",
        decision: "approved",
      });
      await reviewTraderVerificationDocument({
        db,
        adminUid: "admin_1",
        targetUid: "t1",
        docType: "Gas Safe Register",
        decision: "approved",
      });

      expect(db.store.users.t1.publicLiabilityVerified).toBe(true);
      expect(db.store.users.t1.isGasSafeRegistered).toBe(true);
      expect(db.store.public_profiles.t1.publicLiabilityVerified).toBe(true);
      expect(db.store.public_profiles.t1.isGasSafeRegistered).toBe(true);
      const notifs = Object.values(db.store.notifications || {});
      expect(notifs.every((n: any) => n.link === "/profile#verification")).toBe(true);

      // Fast-forward past expiry -> sync revokes verified + derived credential flags on both collections
      const afterExpiry = new Date("2029-01-15T12:00:00.000Z");
      const syncRes = await executeSyncExpiredVerificationDocsCommand({
        db,
        caller: { uid: "t1" },
        now: afterExpiry,
      });
      expect(syncRes.expiredCount).toBe(2);
      expect(db.store.users.t1.verified).toBe(false);
      expect(db.store.users.t1.publicLiabilityVerified).toBe(false);
      expect(db.store.users.t1.isGasSafeRegistered).toBe(false);
      expect(db.store.public_profiles.t1.verified).toBe(false);
      expect(db.store.public_profiles.t1.publicLiabilityVerified).toBe(false);
      expect(db.store.public_profiles.t1.isGasSafeRegistered).toBe(false);
    });

    it("does NOT count an expired uploaded document as satisfying compliance grace upload", () => {
      const now = new Date("2026-12-02T12:00:00.000Z");
      const res = evaluateTraderDocumentCompliance(
        {
          role: "tradesperson",
          trades: ["Cleaning"],
          verificationStatus: "provisional",
          createdAt: "2026-11-01T00:00:00.000Z",
          verificationDocs: [
            {
              type: "Public Liability Insurance",
              status: "approved",
              expiryDate: "2026-11-15",
              fileUrl: "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/verifications%2Fu1%2Fpli.pdf?alt=media",
            },
          ],
        },
        { now }
      );
      expect(res.hasUploadedAnyDoc).toBe(false);
      expect(res.status).toBe("grace_expired_restricted");
      expect(res.canQuote).toBe(false);
    });
  });

  describe("Static Security & Architecture Regression Guards", () => {
    it("firestore.rules locks verificationDocs & verificationStatus for AnyTrader owners while preserving AnyRoller driver uploads", () => {
      const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
      expect(rules).toContain(
        "(!request.resource.data.diff(resource.data).affectedKeys().hasAny(['verificationDocs']) || resource.data.get('role', '') in ['driver', 'fleet_driver'])"
      );
      expect(rules).toContain(
        "(!request.resource.data.diff(resource.data).affectedKeys().hasAny(['verificationStatus']) || (resource.data.get('role', '') in ['driver', 'fleet_driver'] && request.resource.data.get('verificationStatus', '') == 'pending'))"
      );
      // Ensure verificationDocs is NOT in users create allowlist
      const usersCreateBlock = rules.match(/match \/users\/\{userId\}[\s\S]*?allow create:[\s\S]*?hasOnly\(\[([\s\S]*?)\]\)/);
      expect(usersCreateBlock).toBeTruthy();
      expect(usersCreateBlock![1]).not.toContain("'verificationDocs'");
    });

    it("TraderDocumentViewerModal invokes React hooks before early return and contains zero fake stock URLs", () => {
      const src = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/TraderDocumentViewerModal.tsx"),
        "utf8"
      );
      const hookIdx = src.indexOf("useMemo(");
      const earlyReturnIdx = src.indexOf("if (!isOpen || !trader) return null;");
      expect(hookIdx).toBeGreaterThan(-1);
      expect(earlyReturnIdx).toBeGreaterThan(hookIdx);
      expect(src).not.toContain("unsplash.com");
      expect(src).not.toContain("mixkit.co");
    });

    it("Profile.tsx submits verification docs via /api/account/verification-docs with zero placehold.co simulation", () => {
      const src = fs.readFileSync(path.resolve(process.cwd(), "src/components/Profile.tsx"), "utf8");
      const fnStart = src.indexOf("const handleVerificationUpload");
      expect(fnStart).toBeGreaterThan(-1);
      const verificationUploadBlock = src.slice(fnStart);
      expect(verificationUploadBlock).toContain("/api/account/verification-docs");
      expect(verificationUploadBlock).toContain("validateVerificationFile");
      expect(verificationUploadBlock).toContain("isValidVerificationExpiryDate");
      expect(verificationUploadBlock).not.toContain("placehold.co");
    });

    it("TrustVerificationCard uses deduplicated checklist and renewal eligibility helpers", () => {
      const src = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/profile/TrustVerificationCard.tsx"),
        "utf8"
      );
      expect(src).toContain("getRequiredVerificationChecklist");
      expect(src).toContain("canDocumentBeUploadedOrRenewed");
      expect(src).toContain("getEffectiveDocumentStatus");
    });
  });
});
