import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { executeBootstrapProfileCommand } from "../../src/server/accountBootstrap.ts";
import {
  assertAdminEscrowReleaseAuthorized,
  resolveMilestoneTargetAmountGbp,
} from "../../src/server/escrowAdminGuard.ts";
import {
  isBlockedSignupEmail,
  isClientProfileFallbackAllowed,
  normalizeUkOrE164Phone,
} from "../../src/lib/signupValidation.ts";
import { generateTransferCode } from "../../src/components/property/propertyUtils.ts";
import { CURRENT_TERMS_VERSION } from "../../src/constants/termsAndPrivacy.ts";
import { BadRequestError, ForbiddenError, ServiceUnavailableError } from "../../src/server/httpErrors.ts";

function createMockFirestore(initialStore: Record<string, any> = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(initialStore));
  const auditLogs: any[] = [];

  const db: any = {
    _store: store,
    _auditLogs: auditLogs,
    collection: (col: string) => ({
      add: async (entry: any) => {
        auditLogs.push({ col, ...entry });
        return { id: `audit_${auditLogs.length}` };
      },
      doc: (id: string) => ({
        id,
        path: `${col}/${id}`,
        async get() {
          const data = store[`${col}/${id}`];
          return {
            id,
            exists: data !== undefined,
            data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
          };
        },
      }),
    }),
    runTransaction: async (fn: any) => {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: any, opts?: any) => {
          const current = store[ref.path];
          store[ref.path] = opts?.merge && current
            ? { ...current, ...JSON.parse(JSON.stringify(data)) }
            : JSON.parse(JSON.stringify(data));
        },
        update: (ref: any, data: any) => {
          const current = store[ref.path];
          if (!current) throw new Error(`Missing doc ${ref.path}`);
          store[ref.path] = { ...current, ...JSON.parse(JSON.stringify(data)) };
        },
      };
      return fn(tx);
    },
  };
  return db;
}

describe("Audit Findings Remediation (AF-010/011/012/020/131/202/203/204/205)", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  describe("AF-010 / AF-205: Production bootstrap client fallback kill-switch", () => {
    it("disables client fallback in production and throws ServiceUnavailableError on Firestore permission errors", async () => {
      expect(isClientProfileFallbackAllowed("production")).toBe(false);
      expect(isClientProfileFallbackAllowed("development")).toBe(true);
      expect(isClientProfileFallbackAllowed("test")).toBe(true);

      process.env.NODE_ENV = "production";
      const errorDb: any = {
        collection: () => ({ doc: () => ({}) }),
        runTransaction: async () => {
          const err: any = new Error("7 PERMISSION_DENIED: Missing or insufficient permissions.");
          err.code = 7;
          throw err;
        },
      };

      await expect(
        executeBootstrapProfileCommand(
          errorDb,
          { uid: "prod_u1", email: "user@example.com" },
          { role: "homeowner", name: "Prod User", phone: "07123456789" },
          "127.0.0.1"
        )
      ).rejects.toThrow(ServiceUnavailableError);
    });
  });

  describe("AF-011 / AF-012 / AF-020: Server-side signup validation", () => {
    it("rejects disposable and blocked email domains on server bootstrap", async () => {
      expect(isBlockedSignupEmail("test@mailinator.com")).toBe(true);
      expect(isBlockedSignupEmail("x@sub.temp-mail.org")).toBe(true);
      expect(isBlockedSignupEmail("legit@gmail.com")).toBe(false);

      const db = createMockFirestore();
      await expect(
        executeBootstrapProfileCommand(
          db,
          { uid: "u_temp", email: "spammer@mailinator.com" },
          { role: "homeowner", name: "Spam User", phone: "07123456789" },
          "127.0.0.1"
        )
      ).rejects.toThrow(BadRequestError);
    });

    it("validates and normalizes UK mobile phone numbers to canonical +44 format", async () => {
      expect(normalizeUkOrE164Phone("07123 456 789")).toBe("+447123456789");
      expect(normalizeUkOrE164Phone("+447123456789")).toBe("+447123456789");
      expect(normalizeUkOrE164Phone("not-a-phone")).toBeNull();
      expect(normalizeUkOrE164Phone("12345")).toBeNull();

      const db = createMockFirestore();
      await expect(
        executeBootstrapProfileCommand(
          db,
          { uid: "u_badphone", email: "ok@example.com" },
          { role: "homeowner", name: "Bad Phone", phone: "invalid-phone" },
          "127.0.0.1"
        )
      ).rejects.toThrow(BadRequestError);

      await expect(
        executeBootstrapProfileCommand(
          db,
          { uid: "u_nophone", email: "ok@example.com" },
          { role: "homeowner", name: "No Phone" },
          "127.0.0.1",
          { requirePhone: true }
        )
      ).rejects.toThrow(BadRequestError);

      const res = await executeBootstrapProfileCommand(
        db,
        { uid: "u_goodphone", email: "ok@example.com" },
        { role: "homeowner", name: "Good Phone", phone: "07123 456789" },
        "127.0.0.1",
        { requirePhone: true }
      );
      expect(res.success).toBe(true);
      expect(db._store["users/u_goodphone"].phone).toBe("+447123456789");
    });

    it("enforces compliance declaration and current termsVersion for trade providers under strict policy", async () => {
      const db = createMockFirestore();

      await expect(
        executeBootstrapProfileCommand(
          db,
          { uid: "u_trader_noterms", email: "t@example.com" },
          { role: "tradesperson", name: "Bob", phone: "07123456789", trades: ["Plumbing"] },
          "127.0.0.1",
          { requireComplianceAcceptance: true }
        )
      ).rejects.toThrow(BadRequestError);

      await expect(
        executeBootstrapProfileCommand(
          db,
          { uid: "u_trader_oldterms", email: "t2@example.com" },
          {
            role: "tradesperson",
            name: "Bob",
            phone: "07123456789",
            trades: ["Plumbing"],
            acceptedComplianceDeclaration: true,
            termsVersion: "0.0-outdated",
          },
          "127.0.0.1",
          { requireComplianceAcceptance: true }
        )
      ).rejects.toThrow(BadRequestError);

      const ok = await executeBootstrapProfileCommand(
        db,
        { uid: "u_trader_ok", email: "t3@example.com" },
        {
          role: "tradesperson",
          name: "Bob",
          phone: "07123456789",
          trades: ["Plumbing"],
          acceptedComplianceDeclaration: true,
          termsVersion: CURRENT_TERMS_VERSION,
        },
        "127.0.0.1",
        { requirePhone: true, requireComplianceAcceptance: true }
      );
      expect(ok.success).toBe(true);
    });
  });

  describe("AF-202: Admin escrow release governance guard", () => {
    it("blocks support_readonly and suspended admins from releasing escrow", async () => {
      const db = createMockFirestore();

      await expect(
        assertAdminEscrowReleaseAuthorized({
          db,
          adminActor: {
            uid: "admin_ro",
            email: "ro@anytrader.co.uk",
            tier: "support_readonly",
            allowedPortals: ["anytrader"],
            permissions: ["view_analytics"],
          },
          jobId: "job1",
          quoteId: "q1",
          targetAmountGbp: 120,
        })
      ).rejects.toThrow(ForbiddenError);

      await expect(
        assertAdminEscrowReleaseAuthorized({
          db,
          adminActor: {
            uid: "admin_susp",
            email: "susp@anytrader.co.uk",
            tier: "financial_operator",
            allowedPortals: ["anytrader"],
            permissions: ["manage_payouts"],
          },
          isSuspended: true,
          jobId: "job1",
          quoteId: "q1",
          targetAmountGbp: 120,
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it("requires dual-control approval for admin escrow releases >= £500 and verifies target binding", async () => {
      const db = createMockFirestore({
        "admin_approval_requests/apr_valid": {
          actionType: "high_value_escrow_override",
          status: "approved",
          requestedByUid: "admin_requester",
          reviewedByUid: "admin_reviewer",
          reason: "Dispute settlement",
          amountGbp: 750,
          payload: { jobId: "job_high", quoteId: "quote_high", milestoneId: "ms_1" },
          expiresAtMs: Date.now() + 60_000,
        },
      });

      const finAdmin = {
        uid: "admin_exec",
        email: "fin@anytrader.co.uk",
        tier: "financial_operator" as const,
        allowedPortals: ["anytrader" as const],
        permissions: ["manage_payouts"],
      };

      // Missing approvalRequestId >= £500 must be blocked
      await expect(
        assertAdminEscrowReleaseAuthorized({
          db,
          adminActor: finAdmin,
          jobId: "job_high",
          quoteId: "quote_high",
          milestoneId: "ms_1",
          targetAmountGbp: 750,
        })
      ).rejects.toThrow(ForbiddenError);

      // Wrong jobId binding must be blocked
      await expect(
        assertAdminEscrowReleaseAuthorized({
          db,
          adminActor: finAdmin,
          jobId: "different_job",
          quoteId: "quote_high",
          milestoneId: "ms_1",
          targetAmountGbp: 750,
          approvalRequestId: "apr_valid",
        })
      ).rejects.toThrow(ForbiddenError);

      // Valid bound approval succeeds and marks approval executed + writes audit log
      const ok = await assertAdminEscrowReleaseAuthorized({
        db,
        adminActor: finAdmin,
        jobId: "job_high",
        quoteId: "quote_high",
        milestoneId: "ms_1",
        targetAmountGbp: 750,
        approvalRequestId: "apr_valid",
      });
      expect(ok.authorized).toBe(true);
      expect(ok.dualControlUsed).toBe(true);
      expect(db._store["admin_approval_requests/apr_valid"].status).toBe("executed");
      expect(db._auditLogs.some((l: any) => l.action === "admin_escrow_release")).toBe(true);
    });

    it("resolves milestone target amount accurately from quote milestones or total", () => {
      expect(
        resolveMilestoneTargetAmountGbp(
          { amount: 1200, milestones: [{ id: "m1", amount: 400 }, { id: "m2", amount: 800 }] },
          "m2"
        )
      ).toBe(800);
      expect(resolveMilestoneTargetAmountGbp({ amount: 650 }, undefined)).toBe(650);
    });
  });

  describe("AF-204 & AF-131: Transfer code entropy and chat message Firestore rules", () => {
    it("generates 10-character high-entropy TRF transfer codes", () => {
      const code = generateTransferCode();
      expect(code).toMatch(/^TRF-[A-HJ-NP-Z2-9]{10}$/);
    });

    it("enforces field allowlist, 4000-char text cap, and HTTPS media URLs in firestore.rules", () => {
      const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
      expect(rules).toContain("AF-131: Enforce allowlisted fields, max text length (4000)");
      expect(rules).toContain("request.resource.data.text.size() <= 4000");
      expect(rules).toContain("request.resource.data.imageUrl.matches('^https://.*')");
    });
  });
});
