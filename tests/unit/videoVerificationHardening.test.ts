import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  MAX_VERIFICATION_VIDEO_BYTES,
  normalizeVideoMimeType,
  resolveVideoFileExtension,
  validateVerificationVideoFile,
  isValidVideoStoragePath,
  getEffectiveVideoVerificationStatus,
  isCanonicalTraderVideoVerified,
  hasActiveVideoProSubscription,
  isPublicVideoShowcaseVisible,
} from "../../src/lib/videoVerificationHelpers.ts";
import { executeSubmitVideoVerificationCommand } from "../../src/server/videoVerificationLifecycle.ts";
import { executeAdminVideoVerificationCommand } from "../../src/server/adminControlCommands.ts";
import { executeRemoveVideoVerificationCommand } from "../../src/server/slice1AccountCommands.ts";
import { isTraderVideoVerified } from "../../src/lib/unifiedJobMatching.ts";
import { getTraderUnifiedTrustBadges } from "../../src/lib/trustBadges.ts";
import { BadRequestError, ForbiddenError } from "../../src/server/httpErrors.ts";

function createMockDb(initial: Record<string, Record<string, any>> = {}) {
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

describe("Phase C13 — Trader Video Credential Verification", () => {
  describe("Pure Video Validation, Status & Entitlement Helpers", () => {
    it("normalizes codec-suffixed MIME types and resolves matching extensions cleanly", () => {
      expect(normalizeVideoMimeType("video/webm;codecs=vp9,opus")).toBe("video/webm");
      expect(normalizeVideoMimeType("VIDEO/MP4; codecs=avc1")).toBe("video/mp4");
      expect(resolveVideoFileExtension("video/webm;codecs=vp8,opus")).toBe("webm");
      expect(resolveVideoFileExtension("video/quicktime")).toBe("mov");
      expect(resolveVideoFileExtension("video/mp4")).toBe("mp4");
    });

    it("enforces <= 50MB size cap and rejects non-video files", () => {
      expect(
        validateVerificationVideoFile({ name: "intro.webm", size: 4_000_000, type: "video/webm;codecs=vp9,opus" })
      ).toEqual({
        valid: true,
        normalizedMimeType: "video/webm",
        extension: "webm",
      });

      expect(
        validateVerificationVideoFile({ name: "huge.mp4", size: MAX_VERIFICATION_VIDEO_BYTES + 1, type: "video/mp4" })
          .valid
      ).toBe(false);

      expect(validateVerificationVideoFile({ name: "payload.html", size: 1200, type: "text/html" }).valid).toBe(false);
      expect(validateVerificationVideoFile({ name: "empty.mp4", size: 0, type: "video/mp4" }).valid).toBe(false);
    });

    it("enforces strict owner-scoped storage paths and blocks traversal", () => {
      expect(isValidVideoStoragePath("users/u1/video_verification/170000.webm", "u1")).toBe(true);
      expect(isValidVideoStoragePath("users/u2/video_verification/170000.webm", "u1")).toBe(false);
      expect(isValidVideoStoragePath("users/u1/video_verification/../private/x.mp4", "u1")).toBe(false);
      expect(isValidVideoStoragePath("verifications/u1/video.mp4", "u1")).toBe(false);
    });

    it("honors explicit rejected/pending/none status over stale boolean flags across matching, badges & public showcase", () => {
      const rejectedWithStaleBool = {
        videoVerificationStatus: "rejected",
        videoVerified: true,
        isVideoVerified: true,
        videoVerificationUrl:
          "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Fu1%2Fvideo_verification%2Fv.mp4?alt=media",
      };
      expect(getEffectiveVideoVerificationStatus(rejectedWithStaleBool)).toBe("rejected");
      expect(isCanonicalTraderVideoVerified(rejectedWithStaleBool)).toBe(false);
      expect(isTraderVideoVerified(rejectedWithStaleBool)).toBe(false);
      expect(isPublicVideoShowcaseVisible(rejectedWithStaleBool)).toBe(false);

      const badges = getTraderUnifiedTrustBadges(rejectedWithStaleBool);
      const videoBadge = badges.find((b) => b.id === "video_credentials")!;
      expect(videoBadge.status).toBe("missing");
      expect(videoBadge.statusText).toBe("Re-upload Required");
      expect(videoBadge.docUrl).toBeUndefined();

      const pendingVideo = {
        videoVerificationStatus: "pending",
        videoVerificationUrl:
          "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Fu1%2Fvideo_verification%2Fv.mp4?alt=media",
      };
      expect(isPublicVideoShowcaseVisible(pendingVideo)).toBe(false);

      const verifiedVideo = {
        videoVerificationStatus: "verified",
        videoVerified: true,
        isVideoVerified: true,
        videoVerificationUrl:
          "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Fu1%2Fvideo_verification%2Fv.mp4?alt=media",
      };
      expect(isCanonicalTraderVideoVerified(verifiedVideo)).toBe(true);
      expect(isTraderVideoVerified(verifiedVideo)).toBe(true);
      expect(isPublicVideoShowcaseVisible(verifiedVideo)).toBe(true);
    });

    it("evaluates Verified Video Pro subscription health accurately", () => {
      const nowMs = Date.parse("2026-12-02T12:00:00.000Z");
      expect(
        hasActiveVideoProSubscription(
          {
            hasVerifiedVideoProSubscription: true,
            videoProSubscriptionStatus: "active",
            videoProCurrentPeriodEnd: "2027-01-02T00:00:00.000Z",
          },
          nowMs
        )
      ).toBe(true);
      expect(
        hasActiveVideoProSubscription(
          {
            hasVerifiedVideoProSubscription: true,
            videoProSubscriptionStatus: "canceled",
            videoProCurrentPeriodEnd: "2027-01-02T00:00:00.000Z",
          },
          nowMs
        )
      ).toBe(false);
      expect(
        hasActiveVideoProSubscription(
          {
            hasVerifiedVideoProSubscription: true,
            videoProSubscriptionStatus: "active",
            videoProCurrentPeriodEnd: "2026-11-01T00:00:00.000Z",
          },
          nowMs
        )
      ).toBe(false);
    });
  });

  describe("Server-Authoritative Video Submission, Admin Review & Removal", () => {
    const validUrl =
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Ftrader_1%2Fvideo_verification%2Fintro.webm?alt=media";

    it("rejects anonymous guests, disabled users, spoofed URLs, cross-user storage paths, and self-verification payloads", async () => {
      const db = createMockDb({
        users: {
          trader_1: { uid: "trader_1", role: "tradesperson" },
          trader_disabled: { uid: "trader_disabled", role: "tradesperson", isDisabled: true },
        },
      });

      await expect(
        executeSubmitVideoVerificationCommand({
          db,
          identity: { uid: "trader_1", isAnonymous: true } as any,
          rawInput: { videoUrl: validUrl, storagePath: "users/trader_1/video_verification/intro.webm" },
        })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        executeSubmitVideoVerificationCommand({
          db,
          identity: { uid: "trader_disabled" } as any,
          rawInput: {
            videoUrl:
              "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Ftrader_disabled%2Fvideo_verification%2Fintro.webm?alt=media",
            storagePath: "users/trader_disabled/video_verification/intro.webm",
          },
        })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        executeSubmitVideoVerificationCommand({
          db,
          identity: { uid: "trader_1" } as any,
          rawInput: {
            videoUrl: "https://evil.example/fake.mp4",
            storagePath: "users/trader_1/video_verification/intro.webm",
          },
        })
      ).rejects.toThrow(BadRequestError);

      await expect(
        executeSubmitVideoVerificationCommand({
          db,
          identity: { uid: "trader_1" } as any,
          rawInput: {
            videoUrl: validUrl,
            storagePath: "users/other_trader/video_verification/intro.webm",
          },
        })
      ).rejects.toThrow(ForbiddenError);

      // Extra privileged field rejected by .strict()
      await expect(
        executeSubmitVideoVerificationCommand({
          db,
          identity: { uid: "trader_1" } as any,
          rawInput: {
            videoUrl: validUrl,
            storagePath: "users/trader_1/video_verification/intro.webm",
            videoVerificationStatus: "verified",
          },
        })
      ).rejects.toThrow(BadRequestError);
    });

    it("submits video as pending, retracts stale public video during re-upload, syncs both flags on admin approval, and retracts public URL on admin rejection & removal", async () => {
      const db = createMockDb({
        users: {
          trader_1: {
            uid: "trader_1",
            name: "Alex Plumbing",
            role: "tradesperson",
            videoVerificationStatus: "verified",
            videoVerified: true,
            isVideoVerified: true,
            videoVerificationUrl:
              "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Ftrader_1%2Fvideo_verification%2Fold.mp4?alt=media",
            videoVerificationRejectionReason: "Old reason",
          },
        },
        public_profiles: {
          trader_1: {
            uid: "trader_1",
            videoVerificationStatus: "verified",
            videoVerified: true,
            isVideoVerified: true,
            videoVerificationUrl:
              "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Ftrader_1%2Fvideo_verification%2Fold.mp4?alt=media",
          },
        },
      });

      // 1. Trader submits replacement video -> pending on both users & public_profiles, old public URL cleared
      const submitRes = await executeSubmitVideoVerificationCommand({
        db,
        identity: { uid: "trader_1" } as any,
        rawInput: {
          videoUrl: validUrl,
          storagePath: "users/trader_1/video_verification/intro.webm",
          contentType: "video/webm;codecs=vp9,opus",
          fileSizeBytes: 3_500_000,
          durationSeconds: 24,
        },
      });

      expect(submitRes.videoVerificationStatus).toBe("pending");
      expect(submitRes.publicProfileSynced).toBe(true);
      expect(db.store.users.trader_1.videoVerificationStatus).toBe("pending");
      expect(db.store.users.trader_1.videoVerified).toBe(false);
      expect(db.store.users.trader_1.isVideoVerified).toBe(false);
      expect(db.store.users.trader_1.videoVerificationRejectionReason).toBeNull();
      expect(db.store.users.trader_1.videoVerificationContentType).toBe("video/webm");
      expect(db.store.public_profiles.trader_1.videoVerificationStatus).toBe("pending");
      expect(db.store.public_profiles.trader_1.videoVerificationUrl).toBeNull();
      expect(db.store.public_profiles.trader_1.videoVerified).toBe(false);

      // 2. Admin approves -> stamps BOTH videoVerified & isVideoVerified on users + public_profiles and publishes URL
      const approveRes = await executeAdminVideoVerificationCommand({
        db,
        admin: { uid: "admin_1", email: "admin@anytrader.uk" },
        targetUid: "trader_1",
        decision: "verified",
      });
      expect(approveRes.videoVerificationStatus).toBe("verified");
      expect(db.store.users.trader_1.videoVerified).toBe(true);
      expect(db.store.users.trader_1.isVideoVerified).toBe(true);
      expect(db.store.users.trader_1.videoVerificationRejectionReason).toBeNull();
      expect(db.store.public_profiles.trader_1.videoVerified).toBe(true);
      expect(db.store.public_profiles.trader_1.isVideoVerified).toBe(true);
      expect(db.store.public_profiles.trader_1.videoVerificationUrl).toBe(validUrl);

      // 3. Admin rejects -> revokes BOTH flags AND clears public_profiles.videoVerificationUrl
      const rejectRes = await executeAdminVideoVerificationCommand({
        db,
        admin: { uid: "admin_1", email: "admin@anytrader.uk" },
        targetUid: "trader_1",
        decision: "rejected",
        reason: "Audio could not be heard clearly",
      });
      expect(rejectRes.videoVerificationStatus).toBe("rejected");
      expect(db.store.users.trader_1.videoVerified).toBe(false);
      expect(db.store.users.trader_1.isVideoVerified).toBe(false);
      expect(db.store.users.trader_1.videoVerificationRejectionReason).toBe("Audio could not be heard clearly");
      expect(db.store.public_profiles.trader_1.videoVerified).toBe(false);
      expect(db.store.public_profiles.trader_1.isVideoVerified).toBe(false);
      expect(db.store.public_profiles.trader_1.videoVerificationUrl).toBeNull();

      // 4. Trader removes video -> clears all fields and logs audit entry
      const removeRes = await executeRemoveVideoVerificationCommand({
        db,
        caller: { uid: "trader_1" },
      });
      expect(removeRes.success).toBe(true);
      expect(db.store.users.trader_1.videoVerificationUrl).toBeNull();
      expect(db.store.users.trader_1.videoVerificationStoragePath).toBeNull();
      expect(db.store.users.trader_1.videoVerificationRejectionReason).toBeNull();
      expect(db.store.users.trader_1.videoVerificationStatus).toBe("none");
      expect(db.store.public_profiles.trader_1.videoVerificationStatus).toBe("none");

      const auditActions = Object.values(db.store.audit_logs || {}).map((a: any) => a.action);
      expect(auditActions).toContain("video_verification_submitted");
      expect(auditActions).toContain("video_verification_verified");
      expect(auditActions).toContain("video_verification_rejected");
      expect(auditActions).toContain("video_verification_removed");
    });
  });

  describe("Static Security & Architecture Regression Guards", () => {
    it("firestore.rules locks videoVerificationUrl & videoVerificationTimestamp while preserving preProductionSecurityAudit check", () => {
      const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
      expect(rules).toContain(
        "!request.resource.data.diff(resource.data).affectedKeys().hasAny(['videoVerificationUrl', 'videoVerificationTimestamp'])"
      );
      expect(rules).toContain("request.resource.data.get('videoVerificationStatus', '') in ['pending', 'none']");
    });

    it("TraderVideoVerificationCard submits via /api/account/video-verification with zero direct updateDoc writes and revokes object URLs", () => {
      const src = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/TraderVideoVerificationCard.tsx"),
        "utf8"
      );
      expect(src).toContain("/api/account/video-verification");
      expect(src).toContain("getApiUrl(");
      expect(src).toContain("sanitizeExternalUrl(");
      expect(src).toContain("URL.revokeObjectURL");
      expect(src).not.toContain("updateDoc(");
      expect(src).toContain('videoVerificationStatus: "pending"');
      expect(src).not.toContain('videoVerificationStatus: "verified"');
    });

    it("PublicProfile gates Video Credential Showcase strictly via isPublicVideoShowcaseVisible", () => {
      const src = fs.readFileSync(path.resolve(process.cwd(), "src/components/PublicProfile.tsx"), "utf8");
      expect(src).toContain("isPublicVideoShowcaseVisible(profile)");
    });
  });
});
