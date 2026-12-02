import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  auditAndSanitizeOutreachPack,
  buildAdminTestCampaignPayload,
  buildMailtoOutreachUrl,
  buildOutreachQueueIdempotencyKey,
  buildWhatsAppOutreachUrl,
  evaluateOutreachScheduleStatus,
  formatUkWhatsAppNumber,
  isValidOutreachEmail,
} from "../../src/lib/outreachAgentHelpers";
import {
  enqueueOutreachMessageCommand,
  listOutreachQueueCommand,
} from "../../src/server/outreachQueue";
import { BadRequestError } from "../../src/server/httpErrors";

function createInMemoryOutreachDb() {
  const store = new Map<string, Record<string, any>>();
  return {
    collection: (colName: string) => ({
      doc: (id?: string) => {
        const docId = id || `${colName}_${store.size + 1}`;
        return {
          id: docId,
          get: async () => {
            const data = store.get(docId);
            return {
              exists: Boolean(data),
              id: docId,
              data: () => (data ? { ...data } : undefined),
            };
          },
          set: async (data: Record<string, any>) => {
            store.set(docId, { ...data });
          },
        };
      },
      orderBy: () => ({
        limit: (n: number) => ({
          get: async () => ({
            docs: Array.from(store.entries())
              .slice(0, n)
              .map(([id, data]) => ({ id, data: () => ({ ...data }) })),
          }),
        }),
      }),
    }),
  };
}

describe("Phase D20 — Trader Outreach Agent Hardening", () => {
  it("normalizes UK & international phone numbers to clean E.164 WhatsApp URLs", () => {
    expect(formatUkWhatsAppNumber("07700 900123")).toBe("447700900123");
    expect(formatUkWhatsAppNumber("+44 7700 900123")).toBe("447700900123");
    expect(formatUkWhatsAppNumber("0044 7700 900123")).toBe("447700900123");
    expect(formatUkWhatsAppNumber("12345")).toBeNull();
    expect(formatUkWhatsAppNumber("")).toBeNull();

    const waUrl = buildWhatsAppOutreachUrl("07700 900123", "Hello from AnyTrader!");
    expect(waUrl).toBe("https://wa.me/447700900123?text=Hello%20from%20AnyTrader!");
    expect(buildWhatsAppOutreachUrl("invalid", "Hi")).toBeNull();
  });

  it("validates outreach emails and prevents CRLF header injection in mailto URLs", () => {
    expect(isValidOutreachEmail("admin@anytrader.co.uk")).toBe(true);
    expect(isValidOutreachEmail("bad-email")).toBe(false);
    expect(isValidOutreachEmail("a@b.co.uk\r\nBcc:evil@x.com")).toBe(false);
    expect(isValidOutreachEmail("")).toBe(false);

    const mailto = buildMailtoOutreachUrl(
      "admin@anytrader.co.uk",
      "Test\r\nSubject",
      "Hello team"
    );
    expect(mailto).toContain("mailto:admin%40anytrader.co.uk?");
    expect(mailto).not.toContain("%0D");
    expect(mailto).not.toContain("%0A");
    expect(buildMailtoOutreachUrl("", "Test", "Body")).toBeNull();
  });

  it("audits and scrubs out-of-scope promotional claims inside generated outreach packs", () => {
    const nonCompliantPack = {
      emailSubject: "Guaranteed 10 jobs this month with 0% commission on your first 3 jobs!",
      emailBody:
        "Join now for +35% match boost, skip Gas Safe checks, and claim free physical tools today.",
      whatsappMessage: "We guarantee work and a cash sign-up bonus!",
      nested: {
        note: "Enjoy 0% platform fees forever.",
      },
    };

    const result = auditAndSanitizeOutreachPack(nonCompliantPack);
    expect(result.complianceAudit.isFullyCompliant).toBe(false);
    expect(result.complianceAudit.violationsDetected.length).toBeGreaterThanOrEqual(4);
    expect(result.sanitizedPack.emailSubject).not.toMatch(/0% commission on your first 3 jobs/i);
    expect(result.sanitizedPack.emailBody).not.toMatch(/\+35%\s*match boost/i);
    expect(result.sanitizedPack.emailBody).toContain("+25 reputation match score points");
    expect(result.sanitizedPack.emailBody).not.toMatch(/skip Gas Safe checks/i);
    expect(result.sanitizedPack.whatsappMessage).not.toMatch(/cash sign-up bonus/i);
    expect(result.sanitizedPack.nested.note).not.toMatch(/0% platform fees forever/i);

    const cleanPack = {
      emailSubject: "AnyTrader UK Partnership — £0 upfront lead fees",
      emailBody:
        "Pay £0 monthly listing fees and £0 upfront lead fees. Complete optional video verification for +25 reputation match score points.",
    };
    const cleanResult = auditAndSanitizeOutreachPack(cleanPack);
    expect(cleanResult.complianceAudit.isFullyCompliant).toBe(true);
    expect(cleanResult.complianceAudit.violationsDetected).toEqual([]);
  });

  it("evaluates outreach campaign schedule windows deterministically in UTC", () => {
    const fixedNow = Date.UTC(2026, 11, 2, 12, 0, 0); // 2026-12-02

    expect(
      evaluateOutreachScheduleStatus(
        {
          enabled: false,
          postcodes: ["M1"],
          startDate: "2026-12-01",
          endDate: "2026-12-10",
          targetAudience: "all",
          campaignName: "Test",
        },
        fixedNow
      ).status
    ).toBe("disabled");

    expect(
      evaluateOutreachScheduleStatus(
        {
          enabled: true,
          postcodes: ["M1"],
          startDate: "2026-12-05",
          endDate: "2026-12-20",
          targetAudience: "all",
          campaignName: "Future",
        },
        fixedNow
      ).status
    ).toBe("scheduled");

    expect(
      evaluateOutreachScheduleStatus(
        {
          enabled: true,
          postcodes: ["M1"],
          startDate: "2026-12-01",
          endDate: "2026-12-10",
          targetAudience: "all",
          campaignName: "Active",
        },
        fixedNow
      ).status
    ).toBe("active");

    expect(
      evaluateOutreachScheduleStatus(
        {
          enabled: true,
          postcodes: ["M1"],
          startDate: "2026-11-01",
          endDate: "2026-11-15",
          targetAudience: "all",
          campaignName: "Expired",
        },
        fixedNow
      ).status
    ).toBe("expired");
  });

  it("honors selected testType in Admin Test Campaign payload with scope-compliant copy", () => {
    const traderOnly = buildAdminTestCampaignPayload({
      testType: "trader",
      campaignName: "Manchester Blitz",
      postcodes: ["M1", "M2"],
    });
    expect(traderOnly.emailBody).toContain("TRADER B2B ONBOARDING PITCH");
    expect(traderOnly.emailBody).not.toContain("HOMEOWNER B2C CAMPAIGN");
    expect(traderOnly.whatsappText).toContain("Trader B2B Pitch");
    expect(traderOnly.whatsappText).not.toContain("Homeowner B2C Offer");
    expect(traderOnly.emailBody).not.toMatch(/0% commission on your first 3 jobs/i);
    expect(traderOnly.emailBody).not.toMatch(/\+35%/i);
    expect(traderOnly.emailBody).toContain("+25 reputation match score points");

    const homeownerOnly = buildAdminTestCampaignPayload({
      testType: "homeowner",
      campaignName: "London Launch",
      postcodes: ["SE1"],
    });
    expect(homeownerOnly.emailBody).toContain("HOMEOWNER B2C CAMPAIGN");
    expect(homeownerOnly.emailBody).not.toContain("TRADER B2B ONBOARDING PITCH");
    expect(homeownerOnly.whatsappText).toContain("Homeowner B2C Offer");
    expect(homeownerOnly.whatsappText).not.toContain("Trader B2B Pitch");

    const both = buildAdminTestCampaignPayload({
      testType: "both",
      campaignName: "National",
      postcodes: ["B1"],
    });
    expect(both.emailBody).toContain("TRADER B2B ONBOARDING PITCH");
    expect(both.emailBody).toContain("HOMEOWNER B2C CAMPAIGN");
  });

  it("enforces server-side daily idempotency, UK E.164 normalization, and recipient validation in outreachQueue.ts", async () => {
    const db = createInMemoryOutreachDb();
    const fixedDay = new Date("2026-12-02T10:00:00.000Z");

    const first = await enqueueOutreachMessageCommand({
      db,
      adminUid: "admin_1",
      leadId: "LEAD_900",
      businessName: "North West Plumbing Ltd",
      channel: "whatsapp",
      recipient: "07700 900123",
      body: "Hi from AnyTrader!",
      providerConfig: { whatsappConfigured: true },
      now: fixedDay,
    });
    expect(first.id).toBe(buildOutreachQueueIdempotencyKey("LEAD_900", "whatsapp", fixedDay.getTime()));
    expect(first.recipient).toBe("+447700900123");
    expect(first.deliveryStatus).toBe("queued");
    expect(first.deduplicated).toBeUndefined();

    // Second call for the same lead + channel on the same UTC day deduplicates cleanly
    const duplicate = await enqueueOutreachMessageCommand({
      db,
      adminUid: "admin_1",
      leadId: "LEAD_900",
      businessName: "North West Plumbing Ltd",
      channel: "whatsapp",
      recipient: "07700 900123",
      body: "Duplicate autopilot tick",
      providerConfig: { whatsappConfigured: true },
      now: new Date("2026-12-02T10:00:15.000Z"),
    });
    expect(duplicate.id).toBe(first.id);
    expect(duplicate.deduplicated).toBe(true);

    // Different channel creates a second record
    const emailRecord = await enqueueOutreachMessageCommand({
      db,
      adminUid: "admin_1",
      leadId: "LEAD_900",
      businessName: "North West Plumbing Ltd",
      channel: "email",
      recipient: "hello@nwplumbing.co.uk",
      body: "Email outreach",
      providerConfig: { emailConfigured: false },
      now: fixedDay,
    });
    expect(emailRecord.deliveryStatus).toBe("skipped_no_provider");

    const all = await listOutreachQueueCommand(db, 20);
    expect(all.length).toBe(2);

    // Invalid email rejected
    await expect(
      enqueueOutreachMessageCommand({
        db,
        adminUid: "admin_1",
        leadId: "LEAD_BAD_EMAIL",
        businessName: "Bad Email Co",
        channel: "email",
        recipient: "not-an-email",
        body: "Hello",
      })
    ).rejects.toThrow(BadRequestError);

    // Invalid phone rejected
    await expect(
      enqueueOutreachMessageCommand({
        db,
        adminUid: "admin_1",
        leadId: "LEAD_BAD_PHONE",
        businessName: "Bad Phone Co",
        channel: "sms",
        recipient: "123",
        body: "Hello",
      })
    ).rejects.toThrow(BadRequestError);

    // CRLF injection rejected
    await expect(
      enqueueOutreachMessageCommand({
        db,
        adminUid: "admin_1",
        leadId: "LEAD_CRLF",
        businessName: "CRLF Co",
        channel: "email",
        recipient: "a@b.co.uk\r\nBcc:evil@x.com",
        body: "Hello",
      })
    ).rejects.toThrow(BadRequestError);
  });

  it("enforces static RBAC, Gemini 4 schema alignment, and iframe/a11y hygiene guards across outreach files", () => {
    const root = process.cwd();
    const appSrc = fs.readFileSync(path.join(root, "src/App.tsx"), "utf8");
    const outreachSrc = fs.readFileSync(path.join(root, "src/components/TraderOutreachAgent.tsx"), "utf8");
    const geminiServerSrc = fs.readFileSync(path.join(root, "src/services/geminiServer.ts"), "utf8");
    const ecosystemSrc = fs.readFileSync(path.join(root, "src/services/aiAgentEcosystemService.ts"), "utf8");

    // 1. Route RBAC strictly admin-only
    expect(appSrc).toContain(
      '<Route path="trader/outreach" element={<RoleRoute allowed="admin"><TraderOutreachAgent /></RoleRoute>} />'
    );
    expect(appSrc).not.toContain(
      '<Route path="trader/outreach" element={<RoleRoute allowed="trader"><TraderOutreachAgent /></RoleRoute>} />'
    );

    // 2. TraderOutreachAgent.tsx guards
    expect(outreachSrc).toContain("isAdminAccount(profile)");
    expect(outreachSrc).toContain("useDialogA11y");
    expect(outreachSrc).toContain('getApiUrl("/api/admin/outreach/queue?limit=30")');
    expect(outreachSrc).toContain('getApiUrl("/api/admin/outreach/enqueue")');
    expect(outreachSrc).toContain("Durable Server Outbound Queue");
    expect(outreachSrc).not.toMatch(/\balert\s*\(/);
    expect(outreachSrc).not.toMatch(/\bconfirm\s*\(/);
    expect(outreachSrc).not.toContain("Gemini 2.5 Flash");
    expect(outreachSrc).not.toContain("0% commission on your first 3 jobs");
    expect(outreachSrc).not.toContain("+35% match boost");

    // 3. Gemini Server outreach tasks upgraded to DEFAULT_FAST_AI_MODEL with matching schemas
    const outreachSectionStart = geminiServerSrc.indexOf('case "trader_outreach_pack":');
    const outreachSectionEnd = geminiServerSrc.indexOf("default:", outreachSectionStart);
    const outreachSection = geminiServerSrc.slice(outreachSectionStart, outreachSectionEnd);
    expect(outreachSection).not.toContain('"gemini-2.5-flash"');
    expect(outreachSection).toContain("model: DEFAULT_FAST_AI_MODEL");
    expect(outreachSection).toContain("emailSubject");
    expect(outreachSection).toContain("onboardingStrategyBlueprint");
    expect(outreachSection).toContain("propertyPassportInvite");
    expect(outreachSection).toContain("voucherReferralCampaign");
    expect(outreachSection).toContain("localPrintFlyerCopy");

    // 4. aiAgentEcosystemService.ts real compliance auditor & no fake phone fallback
    expect(ecosystemSrc).toContain("auditAndSanitizeOutreachPack");
    expect(ecosystemSrc).not.toContain('"07700 900000"');
  });
});
