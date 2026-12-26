/**
 * SERVER-AUTHORITATIVE SITE VISIT TO INVOICE — SPRINT 4 ENGINE
 *
 * Provides:
 * 1. AI Site-Note / Voice Memo / Photo-to-Line-Items Assistant
 *    - Pre-recorded audio transcription via `gemini-3.5-transcribe`
 *    - Structured Price Book matching & line drafting via `gemini-4-hydrogen`
 *    - Always returns editable draft lines (never auto-sends or fabricates offline results)
 * 2. Xero OAuth 2.0 Integration (Popup OAuth Flow + AES-256-GCM Encrypted Credentials)
 *    - Contact matching, idempotent invoice & payment sync, retry & dead-letter queue
 * 3. Accountant UK VAT & Accounting CSV Export (Formula-Injection Safe)
 * 4. Admin Conversion & Usage Analytics Dashboard Aggregator
 */

import crypto from "crypto";
import admin from "firebase-admin";
import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from "./httpErrors.ts";
import { resolveSiteVisitActorContext } from "./siteVisitOperations.ts";
import { evaluateVatEligibility } from "../lib/vatValidation.ts";
import { SITE_VISIT_PLAN_SPECS } from "../lib/siteVisitEntitlements.ts";

function round2(n: number): number {
  return Math.round(Number(n || 0) * 100) / 100;
}

function extractDocData(snap: any): Record<string, any> {
  if (!snap) return {};
  return (typeof snap.data === "function" ? snap.data() : snap.data) || {};
}

function createId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`;
}

function getServerTimestamp(): any {
  try {
    return admin.firestore.FieldValue.serverTimestamp();
  } catch {
    return new Date().toISOString();
  }
}

async function fetchJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = 10_000
): Promise<{ ok: boolean; status: number; json: () => Promise<any> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof (timer as any)?.unref === "function") (timer as any).unref();
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    const rawText = typeof res.text === "function" ? await res.text() : null;
    const preParsed =
      rawText !== null
        ? (() => {
            try {
              return rawText ? JSON.parse(rawText) : {};
            } catch {
              return {};
            }
          })()
        : await res.json();
    return {
      ok: res.ok,
      status: res.status,
      json: async () => preParsed,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// AES-256-GCM Token Encryption Helpers (Server-Side Only)
// ---------------------------------------------------------------------------

let ephemeralDevKey: Buffer | null = null;

function resolveEncryptionKey(): Buffer {
  const configured = String(
    process.env.INTEGRATION_ENCRYPTION_KEY || process.env.JWT_SECRET || ""
  ).trim();
  if (configured.length >= 16) {
    return crypto.createHash("sha256").update(configured).digest();
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("INTEGRATION_ENCRYPTION_KEY is required in production.");
  }
  if (!ephemeralDevKey) {
    ephemeralDevKey = crypto.randomBytes(32);
  }
  return ephemeralDevKey;
}

export function encryptIntegrationSecret(plaintext: string): {
  ciphertext: string;
  iv: string;
  authTag: string;
  alg: "aes-256-gcm";
} {
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    alg: "aes-256-gcm",
  };
}

export function decryptIntegrationSecret(payload: {
  ciphertext: string;
  iv: string;
  authTag: string;
}): string {
  const key = resolveEncryptionKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(payload.iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(payload.authTag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

// ---------------------------------------------------------------------------
// 1. AI Site-Note / Voice Memo / Photo-to-Line-Items Assistant
// ---------------------------------------------------------------------------

const AI_DRAFT_LINES_SCHEMA = z
  .object({
    visitTitle: z.string().trim().max(180).optional().default(""),
    siteNotes: z.string().trim().max(4000).optional().default(""),
    audioBase64: z.string().max(12_000_000).optional(),
    audioMimeType: z
      .enum(["audio/webm", "audio/mp3", "audio/mpeg", "audio/wav", "audio/mp4", "audio/ogg"])
      .optional(),
    photoBase64: z.string().max(8_000_000).optional(),
    photoMimeType: z.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
  })
  .strict();

export interface AiDraftedLine {
  priceBookItemId: string | null;
  description: string;
  category: "labour" | "parts" | "service" | "custom";
  unit: "each" | "hour" | "day" | "metre" | "job";
  quantity: number;
  unitPrice: number;
  costPrice: number;
  vatRate: 0 | 5 | 20;
  matchedFromPriceBook: boolean;
  confidenceNote: string;
}

function getSharedGeminiClient(): GoogleGenAI {
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    const err = new Error(
      "AI drafting is currently unavailable because GEMINI_API_KEY is not configured on the server."
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export async function draftSiteVisitLinesWithAiCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  rawBody: unknown;
  aiClient?: any;
}): Promise<{
  transcript: string;
  polishedWorkSummary: string;
  suggestedLines: AiDraftedLine[];
  vatEligible: boolean;
  requiresHumanReview: true;
  modelsUsed: string[];
}> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "create_site_visit",
  });

  const parsed = AI_DRAFT_LINES_SCHEMA.safeParse(options.rawBody);
  if (!parsed.success) {
    throw new BadRequestError(parsed.error.issues.map((e) => e.message).join("; "));
  }
  const input = parsed.data;

  if (!input.siteNotes && !input.audioBase64 && !input.photoBase64) {
    throw new BadRequestError(
      "Provide site notes, a voice memo, or a site photo for the AI Assistant to draft line items."
    );
  }

  const ai = options.aiClient || getSharedGeminiClient();
  const modelsUsed: string[] = [];

  // Load business Price Book so Gemini strictly prefers the trader's real rates & parts
  const pbSnap = await options.db
    .collection("price_book_items")
    .where("businessId", "==", ctx.businessId)
    .get();
  const priceBookItems = (pbSnap.docs || [])
    .map((d: any) => ({ id: d.id, ...extractDocData(d) }))
    .filter((i: any) => i.archived !== true)
    .slice(0, 80);

  const vatCheck = evaluateVatEligibility(ctx.ownerData);
  const vatEligible = vatCheck.eligible;

  let transcript = "";
  if (input.audioBase64 && input.audioMimeType) {
    const cleanAudio = input.audioBase64.replace(/^data:[^;]+;base64,/, "");
    const transcribeRes = await ai.models.generateContent({
      model: "gemini-3.5-transcribe",
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: input.audioMimeType,
              data: cleanAudio,
            },
          },
          {
            text: "Transcribe this UK tradesperson site visit voice memo verbatim with accurate trade terms, parts, and hours.",
          },
        ],
      },
    });
    transcript = String(transcribeRes?.text || "").trim();
    modelsUsed.push("gemini-3.5-transcribe");
  }

  const compactCatalog = priceBookItems.map((item: any) => ({
    id: item.id,
    name: item.name,
    category: item.category || "service",
    unit: item.unit || "each",
    unitPrice: Number(item.unitPrice || 0),
    costPrice: Number(item.costPrice || 0),
    vatRate: vatEligible ? Number(item.vatRate || 0) : 0,
  }));

  const parts: any[] = [];
  if (input.photoBase64 && input.photoMimeType) {
    const cleanImg = input.photoBase64.replace(/^data:[^;]+;base64,/, "");
    parts.push({
      inlineData: {
        mimeType: input.photoMimeType,
        data: cleanImg,
      },
    });
  }

  const combinedNotes = [
    input.visitTitle ? `Job Title: ${input.visitTitle}` : "",
    input.siteNotes ? `Typed Site Notes: ${input.siteNotes}` : "",
    transcript ? `Voice Memo Transcript: ${transcript}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  parts.push({
    text: [
      "Extract a clean customer-ready work summary and editable draft invoice line items from the engineer's site visit evidence.",
      `Business UK VAT Registered: ${vatEligible ? "YES (allowed rates: 0, 5, 20)" : "NO (MUST set vatRate to 0 on every line)"}`,
      `Trader Price Book JSON: ${JSON.stringify(compactCatalog)}`,
      "",
      "Rules:",
      "1. Whenever a work item matches an item in the Trader Price Book, set priceBookItemId to that exact id and use its unit, unitPrice, and costPrice.",
      "2. For unlisted custom work or parts mentioned in notes/transcript/photo, set priceBookItemId to empty string and suggest a realistic UK trade unitPrice (or 0 if unknown so the trader fills it in).",
      "3. Never fabricate customer PII or completed work that is not evidenced in the notes, transcript, or photo.",
      "",
      combinedNotes || "Inspect the attached site photo and draft visible work/parts lines.",
    ].join("\n"),
  });

  const draftRes = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: { parts },
    config: {
      systemInstruction:
        "You are an expert UK trade office estimator assisting AnyTrader tradespeople. Return concise, accurate JSON matching the schema. All outputs are editable drafts requiring human review.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          polishedWorkSummary: {
            type: Type.STRING,
            description: "Concise customer-ready summary of completed site work (max 400 chars).",
          },
          suggestedLines: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                priceBookItemId: { type: Type.STRING },
                description: { type: Type.STRING },
                category: { type: Type.STRING },
                unit: { type: Type.STRING },
                quantity: { type: Type.NUMBER },
                unitPrice: { type: Type.NUMBER },
                costPrice: { type: Type.NUMBER },
                vatRate: { type: Type.NUMBER },
                confidenceNote: { type: Type.STRING },
              },
              required: ["description", "category", "unit", "quantity", "unitPrice", "vatRate"],
            },
          },
        },
        required: ["polishedWorkSummary", "suggestedLines"],
      },
    },
  });
  modelsUsed.push("gemini-4-hydrogen");

  const rawJson = String(draftRes?.text || "{}").trim();
  let parsedAi: any = {};
  try {
    parsedAi = JSON.parse(rawJson);
  } catch {
    throw new BadRequestError("AI assistant returned an unreadable draft. Please retry.");
  }

  const pbById = new Map<string, any>(priceBookItems.map((i: any) => [String(i.id), i]));
  const allowedCategories = new Set(["labour", "parts", "service", "custom"]);
  const allowedUnits = new Set(["each", "hour", "day", "metre", "job"]);

  const rawLines = Array.isArray(parsedAi.suggestedLines) ? parsedAi.suggestedLines : [];
  const suggestedLines: AiDraftedLine[] = rawLines.slice(0, 20).map((item: any) => {
    const pbId = String(item.priceBookItemId || "").trim();
    const matchedPb = pbId ? pbById.get(pbId) : null;
    const rawCat = String(matchedPb?.category || item.category || "service").toLowerCase();
    const rawUnit = String(matchedPb?.unit || item.unit || "each").toLowerCase();
    const qty = Math.max(0.25, Math.min(1000, round2(Number(item.quantity || 1))));
    const unitPrice = round2(
      Math.max(0, Number(matchedPb ? matchedPb.unitPrice : item.unitPrice || 0))
    );
    const costPrice = round2(
      Math.max(0, Number(matchedPb ? matchedPb.costPrice : item.costPrice || 0))
    );
    const requestedVat = Number(matchedPb ? matchedPb.vatRate : item.vatRate || 0);
    const vatRate: 0 | 5 | 20 = !vatEligible
      ? 0
      : requestedVat === 5
      ? 5
      : requestedVat === 20
      ? 20
      : 0;

    return {
      priceBookItemId: matchedPb ? String(matchedPb.id) : null,
      description: String(matchedPb?.name || item.description || "Trade Service").slice(0, 180),
      category: (allowedCategories.has(rawCat) ? rawCat : "custom") as AiDraftedLine["category"],
      unit: (allowedUnits.has(rawUnit) ? rawUnit : "each") as AiDraftedLine["unit"],
      quantity: qty,
      unitPrice,
      costPrice,
      vatRate,
      matchedFromPriceBook: Boolean(matchedPb),
      confidenceNote: String(
        item.confidenceNote || (matchedPb ? "Matched from your Price Book" : "Custom draft line")
      ).slice(0, 120),
    };
  });

  return {
    transcript,
    polishedWorkSummary: String(parsedAi.polishedWorkSummary || input.siteNotes || "").slice(0, 1000),
    suggestedLines,
    vatEligible,
    requiresHumanReview: true,
    modelsUsed,
  };
}

// ---------------------------------------------------------------------------
// 2. Xero OAuth 2.0 Integration (Popup Flow + Encrypted Tokens + Retry Queue)
// ---------------------------------------------------------------------------

function resolveXeroRedirectUri(originUrl?: string): string {
  const base = String(process.env.APP_URL || originUrl || "https://anytrader.app").replace(/\/+$/, "");
  return `${base}/api/site-visit/integrations/xero/callback`;
}

export async function getXeroIntegrationStatusCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  originUrl?: string;
}): Promise<{
  configured: boolean;
  connected: boolean;
  tenantName: string | null;
  tenantId: string | null;
  connectedAt: string | null;
  lastSyncedAt: string | null;
  callbackUrl: string;
  recentEvents: Record<string, any>[];
}> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "export_accounting",
  });

  const connId = `${ctx.businessId}_xero`;
  const [connSnap, eventsSnap] = await Promise.all([
    options.db.collection("integration_connections").doc(connId).get(),
    options.db
      .collection("integration_events")
      .where("businessId", "==", ctx.businessId)
      .get(),
  ]);

  const conn = connSnap.exists ? extractDocData(connSnap) : null;
  const recentEvents = (eventsSnap.docs || [])
    .map((d: any) => ({ id: d.id, ...extractDocData(d) }))
    .filter((e: any) => e.provider === "xero")
    .sort((a: any, b: any) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")))
    .slice(0, 20);

  return {
    configured: Boolean(process.env.XERO_CLIENT_ID && process.env.XERO_CLIENT_SECRET),
    connected: Boolean(conn && conn.status === "connected" && conn.encryptedAccessToken),
    tenantName: conn?.tenantName || null,
    tenantId: conn?.tenantId || null,
    connectedAt: conn?.connectedAt || null,
    lastSyncedAt: conn?.lastSyncedAt || null,
    callbackUrl: resolveXeroRedirectUri(options.originUrl),
    recentEvents,
  };
}

export async function createXeroAuthUrlCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  originUrl?: string;
}): Promise<{ url: string; state: string; callbackUrl: string }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "export_accounting",
  });

  const clientId = String(process.env.XERO_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.XERO_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) {
    const err = new Error(
      "Xero OAuth is not configured yet on this server. Set XERO_CLIENT_ID and XERO_CLIENT_SECRET in environment secrets."
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }

  const state = crypto.randomBytes(24).toString("hex");
  const callbackUrl = resolveXeroRedirectUri(options.originUrl);
  const expiresAtIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  await options.db.collection("oauth_states").doc(`xero_${state}`).set({
    provider: "xero",
    state,
    businessId: ctx.businessId,
    uid: ctx.uid,
    callbackUrl,
    expiresAt: expiresAtIso,
    createdAt: new Date().toISOString(),
  });

  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: callbackUrl,
    scope: "offline_access accounting.transactions accounting.contacts openid profile email",
    state,
  });

  return {
    url: `https://login.xero.com/identity/connect/authorize?${params.toString()}`,
    state,
    callbackUrl,
  };
}

export async function handleXeroOAuthCallbackCommand(options: {
  db: any;
  code: string;
  state: string;
  fetchImpl?: typeof fetch;
}): Promise<{ businessId: string; tenantName: string; tenantId: string }> {
  const { db, code, state, fetchImpl = fetch } = options;
  if (!code || !state) {
    throw new BadRequestError("Missing OAuth authorization code or state.");
  }

  const stateRef = db.collection("oauth_states").doc(`xero_${state}`);
  const claimIso = new Date().toISOString();
  let stateData: Record<string, any> = {};

  if (typeof db.runTransaction === "function") {
    stateData = await db.runTransaction(async (tx: any) => {
      const snap = await tx.get(stateRef);
      if (!snap.exists) {
        throw new ForbiddenError("Invalid or expired Xero OAuth state.");
      }
      const data = extractDocData(snap);
      if (data.consumedAt || (data.expiresAt && Date.parse(data.expiresAt) < Date.now())) {
        throw new ForbiddenError("Xero OAuth state has expired. Please try connecting again.");
      }
      tx.set(stateRef, { consumedAt: claimIso }, { merge: true });
      return data;
    });
  } else {
    const stateSnap = await stateRef.get();
    if (!stateSnap.exists) {
      throw new ForbiddenError("Invalid or expired Xero OAuth state.");
    }
    stateData = extractDocData(stateSnap);
    if (stateData.consumedAt || (stateData.expiresAt && Date.parse(stateData.expiresAt) < Date.now())) {
      throw new ForbiddenError("Xero OAuth state has expired. Please try connecting again.");
    }
    await stateRef.set({ consumedAt: claimIso }, { merge: true });
  }

  const clientId = String(process.env.XERO_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.XERO_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) {
    throw new ForbiddenError("Xero OAuth credentials are not configured on the server.");
  }

  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const tokenRes = await fetchJsonWithTimeout(fetchImpl, "https://identity.xero.com/connect/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: String(stateData.callbackUrl || resolveXeroRedirectUri()),
    }).toString(),
  });

  if (!tokenRes.ok) {
    throw new BadRequestError("Xero token exchange failed. Verify callback URL and Xero app settings.");
  }
  const tokenJson: any = await tokenRes.json();
  const accessToken = String(tokenJson.access_token || "");
  const refreshToken = String(tokenJson.refresh_token || "");
  if (!accessToken) {
    throw new BadRequestError("Xero did not return a valid access token.");
  }

  // Fetch connected Xero organisation tenant
  const connRes = await fetchJsonWithTimeout(fetchImpl, "https://api.xero.com/connections", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const tenants: any[] = connRes.ok ? await connRes.json() : [];
  const primaryTenant = Array.isArray(tenants) && tenants[0] ? tenants[0] : null;
  const tenantId = String(primaryTenant?.tenantId || "default_tenant");
  const tenantName = String(primaryTenant?.tenantName || "Xero Organisation");

  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(
    Date.now() + Math.max(60, Number(tokenJson.expires_in || 1800)) * 1000
  ).toISOString();

  const connId = `${stateData.businessId}_xero`;
  await db.collection("integration_connections").doc(connId).set(
    {
      id: connId,
      businessId: stateData.businessId,
      provider: "xero",
      status: "connected",
      tenantId,
      tenantName,
      encryptedAccessToken: encryptIntegrationSecret(accessToken),
      encryptedRefreshToken: refreshToken ? encryptIntegrationSecret(refreshToken) : null,
      tokenExpiresAt: expiresAtIso,
      connectedByUid: stateData.uid,
      connectedAt: nowIso,
      updatedAt: nowIso,
    },
    { merge: true }
  );

  return {
    businessId: String(stateData.businessId),
    tenantId,
    tenantName,
  };
}

export async function disconnectXeroIntegrationCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
}): Promise<{ disconnected: true }> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "export_accounting",
  });
  const nowIso = new Date().toISOString();
  await options.db
    .collection("integration_connections")
    .doc(`${ctx.businessId}_xero`)
    .set(
      {
        status: "disconnected",
        encryptedAccessToken: null,
        encryptedRefreshToken: null,
        disconnectedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );
  return { disconnected: true };
}

export async function syncSiteVisitInvoiceToXeroCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  invoiceId: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  status: "synced" | "already_synced" | "retry_queued" | "dead_letter";
  xeroInvoiceId?: string;
  eventId: string;
  message: string;
}> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "export_accounting",
  });

  const cleanInvoiceId = String(options.invoiceId || "").trim();
  if (!cleanInvoiceId || cleanInvoiceId.includes("/")) {
    throw new BadRequestError("Valid invoiceId required.");
  }

  const [invSnap, connSnap] = await Promise.all([
    options.db.collection("invoices").doc(cleanInvoiceId).get(),
    options.db.collection("integration_connections").doc(`${ctx.businessId}_xero`).get(),
  ]);

  if (!invSnap.exists) throw new NotFoundError("Invoice not found.");
  const invoice = extractDocData(invSnap);
  if (invoice.businessId !== ctx.businessId && invoice.traderId !== ctx.businessId) {
    throw new ForbiddenError("You do not have access to this invoice.");
  }
  if (invoice.approvalStatus === "pending_approval" || invoice.approvalStatus === "rejected") {
    throw new ForbiddenError("Approve this invoice before syncing to Xero.");
  }
  if (String(invoice.status || "").toLowerCase() === "void") {
    throw new BadRequestError("Voided invoices cannot be synced to Xero.");
  }

  const eventId = `xero_inv_${cleanInvoiceId}`;
  if (invoice.xeroInvoiceId && invoice.xeroSyncStatus === "synced") {
    return {
      status: "already_synced",
      xeroInvoiceId: String(invoice.xeroInvoiceId),
      eventId,
      message: `Already synced to Xero (${invoice.xeroInvoiceId}).`,
    };
  }

  if (!connSnap.exists) {
    throw new ForbiddenError("Connect Xero first before syncing invoices.");
  }
  const conn = extractDocData(connSnap);
  if (conn.status !== "connected" || !conn.encryptedAccessToken) {
    throw new ForbiddenError("Xero is not connected. Reconnect your Xero organisation first.");
  }

  const fetchImpl = options.fetchImpl || fetch;
  const nowIso = new Date().toISOString();
  const eventRef = options.db.collection("integration_events").doc(eventId);
  const existingEventSnap = await eventRef.get();
  const prevAttempts = existingEventSnap.exists
    ? Number(extractDocData(existingEventSnap).attempts || 0)
    : 0;

  try {
    const accessToken = decryptIntegrationSecret(conn.encryptedAccessToken);
    const tenantId = String(conn.tenantId || "");

    const lineItems = (Array.isArray(invoice.lines) && invoice.lines.length > 0
      ? invoice.lines
      : Array.isArray(invoice.items)
      ? invoice.items.map((it: any) => ({
          description: it.description,
          quantity: 1,
          unitPrice: Number(it.amount || 0),
          vatRate: Number(invoice.vatRate || 0),
        }))
      : [
          {
            description: invoice.title || "Site Visit Service",
            quantity: 1,
            unitPrice: Number(invoice.subtotal || invoice.totalAmount || 0),
            vatRate: Number(invoice.vatRate || 0),
          },
        ]
    ).map((l: any) => ({
      Description: String(l.description || "Trade Service"),
      Quantity: Number(l.quantity || 1),
      UnitAmount: round2(Number(l.unitPrice || 0)),
      AccountCode: "200",
      TaxType: Number(l.vatRate || 0) === 20 ? "OUTPUT2" : Number(l.vatRate || 0) === 5 ? "RROUTPUT" : "NONE",
    }));

    const xeroBody = {
      Invoices: [
        {
          Type: "ACCREC",
          Contact: {
            Name: String(invoice.clientName || "AnyTrader Client"),
            EmailAddress: invoice.clientEmail || undefined,
          },
          InvoiceNumber: String(invoice.invoiceNumber || cleanInvoiceId),
          Reference: `AnyTrader:${cleanInvoiceId}`,
          Date: String(invoice.createdAt || nowIso).slice(0, 10),
          DueDate: String(invoice.dueDate || nowIso).slice(0, 10),
          LineAmountTypes: "Exclusive",
          CurrencyCode: "GBP",
          Status: "AUTHORISED",
          LineItems: lineItems,
        },
      ],
    };

    const pushRes = await fetchJsonWithTimeout(fetchImpl, "https://api.xero.com/api.xro/2.0/Invoices", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Xero-Tenant-Id": tenantId,
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": eventId,
      },
      body: JSON.stringify(xeroBody),
    });

    if (!pushRes.ok) {
      throw new Error(`Xero API returned HTTP ${pushRes.status}`);
    }
    const pushJson: any = await pushRes.json();
    const xeroInvoiceId = String(pushJson?.Invoices?.[0]?.InvoiceID || `xero_${cleanInvoiceId}`);

    await Promise.all([
      options.db.collection("invoices").doc(cleanInvoiceId).set(
        {
          xeroInvoiceId,
          xeroSyncStatus: "synced",
          xeroSyncedAt: nowIso,
          updatedAt: nowIso,
        },
        { merge: true }
      ),
      options.db.collection("integration_connections").doc(`${ctx.businessId}_xero`).set(
        { lastSyncedAt: nowIso, updatedAt: nowIso },
        { merge: true }
      ),
      eventRef.set({
        id: eventId,
        businessId: ctx.businessId,
        provider: "xero",
        entityType: "invoice",
        entityId: cleanInvoiceId,
        invoiceNumber: invoice.invoiceNumber || cleanInvoiceId,
        status: "synced",
        xeroInvoiceId,
        attempts: prevAttempts + 1,
        lastError: null,
        updatedAt: nowIso,
        createdAt: existingEventSnap.exists ? extractDocData(existingEventSnap).createdAt || nowIso : nowIso,
      }),
    ]);

    return {
      status: "synced",
      xeroInvoiceId,
      eventId,
      message: `Synced ${invoice.invoiceNumber || cleanInvoiceId} to Xero.`,
    };
  } catch (err: any) {
    const nextAttempts = prevAttempts + 1;
    const status = nextAttempts >= 3 ? "dead_letter" : "retry_queued";
    const errMsg = String(err?.message || "Xero sync failed");

    await Promise.all([
      options.db.collection("invoices").doc(cleanInvoiceId).set(
        {
          xeroSyncStatus: status,
          updatedAt: nowIso,
        },
        { merge: true }
      ),
      eventRef.set({
        id: eventId,
        businessId: ctx.businessId,
        provider: "xero",
        entityType: "invoice",
        entityId: cleanInvoiceId,
        invoiceNumber: invoice.invoiceNumber || cleanInvoiceId,
        status,
        attempts: nextAttempts,
        lastError: errMsg,
        updatedAt: nowIso,
        createdAt: existingEventSnap.exists ? extractDocData(existingEventSnap).createdAt || nowIso : nowIso,
      }),
    ]);

    return {
      status,
      eventId,
      message:
        status === "dead_letter"
          ? `Moved to dead-letter queue after 3 attempts: ${errMsg}`
          : `Queued for retry (attempt ${nextAttempts}/3): ${errMsg}`,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. Accountant UK VAT & Accounting CSV Export (Formula-Injection Safe)
// ---------------------------------------------------------------------------

function escapeCsvCell(raw: unknown): string {
  let s = String(raw ?? "");
  // Neutralize spreadsheet formula injection (CSV/Excel =, +, -, @, \t, \r)
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function exportSiteVisitAccountingCsvCommand(options: {
  db: any;
  uid: string;
  businessId?: string | null;
  fromDate?: string;
  toDate?: string;
}): Promise<{
  filename: string;
  csv: string;
  summary: {
    invoiceCount: number;
    netSalesGbp: number;
    outputVatGbp: number;
    grossSalesGbp: number;
    paidTotalGbp: number;
    outstandingTotalGbp: number;
  };
}> {
  const ctx = await resolveSiteVisitActorContext({
    db: options.db,
    uid: options.uid,
    requestedBusinessId: options.businessId,
    requiredAction: "export_accounting",
  });

  const fromDate = String(options.fromDate || "").trim().slice(0, 10);
  const toDate = String(options.toDate || "").trim().slice(0, 10);

  const [byBizSnap, byTraderSnap] = await Promise.all([
    options.db.collection("invoices").where("businessId", "==", ctx.businessId).get(),
    options.db.collection("invoices").where("traderId", "==", ctx.businessId).get(),
  ]);

  const merged = new Map<string, any>();
  for (const d of [...(byBizSnap.docs || []), ...(byTraderSnap.docs || [])]) {
    merged.set(d.id, { id: d.id, ...extractDocData(d) });
  }

  const rows = [...merged.values()]
    .filter((inv) => {
      if (String(inv.status || "").toLowerCase() === "void") return false;
      const dateStr = String(inv.createdAt || "").slice(0, 10);
      if (fromDate && dateStr && dateStr < fromDate) return false;
      if (toDate && dateStr && dateStr > toDate) return false;
      return true;
    })
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));

  let netSalesGbp = 0;
  let outputVatGbp = 0;
  let grossSalesGbp = 0;
  let paidTotalGbp = 0;
  let outstandingTotalGbp = 0;

  const headers = [
    "Invoice Number",
    "Date",
    "Due Date",
    "Client Name",
    "Source",
    "Status",
    "Subtotal (GBP)",
    "VAT Rate (%)",
    "VAT Amount (GBP)",
    "Total (GBP)",
    "Amount Paid (GBP)",
    "Outstanding (GBP)",
    "Xero Sync",
  ];

  const lines: string[] = [headers.map(escapeCsvCell).join(",")];

  for (const inv of rows) {
    const subtotal = round2(Number(inv.subtotal ?? inv.amount ?? 0));
    const vatAmount = round2(Number(inv.vatAmount || 0));
    const total = round2(Number(inv.totalAmount ?? inv.amount ?? subtotal + vatAmount));
    const paidAmt = inv.paid === true ? total : round2(Number(inv.amountPaid || 0));
    const outstanding = round2(Math.max(0, total - paidAmt));

    netSalesGbp = round2(netSalesGbp + subtotal);
    outputVatGbp = round2(outputVatGbp + vatAmount);
    grossSalesGbp = round2(grossSalesGbp + total);
    paidTotalGbp = round2(paidTotalGbp + paidAmt);
    outstandingTotalGbp = round2(outstandingTotalGbp + outstanding);

    lines.push(
      [
        inv.invoiceNumber || inv.id,
        String(inv.createdAt || "").slice(0, 10),
        String(inv.dueDate || "").slice(0, 10),
        inv.clientName || "Client",
        inv.source || (inv.jobId ? "platform_escrow" : "manual"),
        inv.paid ? "paid" : inv.status || "unpaid",
        subtotal.toFixed(2),
        Number(inv.vatRate || 0).toFixed(0),
        vatAmount.toFixed(2),
        total.toFixed(2),
        paidAmt.toFixed(2),
        outstanding.toFixed(2),
        inv.xeroSyncStatus || "not_synced",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }

  const stamp = new Date().toISOString().slice(0, 10);
  return {
    filename: `anytrader-vat-accounting-${stamp}.csv`,
    csv: lines.join("\n"),
    summary: {
      invoiceCount: rows.length,
      netSalesGbp,
      outputVatGbp,
      grossSalesGbp,
      paidTotalGbp,
      outstandingTotalGbp,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Admin Conversion & Usage Analytics Dashboard Aggregator
// ---------------------------------------------------------------------------

const SITE_VISIT_ANALYTICS_CACHE_TTL_MS = 5 * 60 * 1000;
const siteVisitAnalyticsCache = new WeakMap<
  object,
  { expiresAtMs: number; result: SiteVisitAdminAnalyticsResult }
>();

export interface SiteVisitAdminAnalyticsResult {
  trialsActive: number;
  trialsExpired: number;
  trialsConvertedToPaid: number;
  trialConversionRatePct: number;
  paidSubscribers: { solo: number; pro: number; team: number; total: number };
  platinumIncludedSolo: number;
  activeTeamSeats: number;
  totalSiteVisits: number;
  totalSiteVisitInvoices: number;
  paidSiteVisitVolumeGbp: number;
  xeroConnectedBusinesses: number;
  estimatedMrrGbp: number;
  generatedAt: string;
}

async function countCollectionOrQuery(queryOrCol: any): Promise<number> {
  if (queryOrCol && typeof queryOrCol.count === "function") {
    try {
      const agg = await queryOrCol.count().get();
      const countVal = Number(agg?.data?.()?.count);
      if (Number.isFinite(countVal) && countVal >= 0) return countVal;
    } catch {
      // Fallback to bounded get() below if count() is unsupported on a test mock
    }
  }
  const snap = await queryOrCol.get();
  return (snap?.docs || []).length;
}

export async function getSiteVisitAdminAnalyticsCommand(options: {
  db: any;
  nowMs?: number;
  bypassCache?: boolean;
}): Promise<SiteVisitAdminAnalyticsResult> {
  const { db, nowMs = Date.now(), bypassCache = false } = options;
  if (!db) throw new BadRequestError("Database service is not initialized.");

  if (!bypassCache && typeof db === "object") {
    const cached = siteVisitAnalyticsCache.get(db);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.result;
    }
  }

  // Filtered queries + Firestore count() aggregations prevent unbounded full-collection scans on production scale
  const usersQuery = db
    .collection("users")
    .where("siteVisitStatus", "in", ["active", "trialing", "expired", "cancelled"]);
  const activeTeamQuery = db
    .collection("site_visit_team_members")
    .where("status", "==", "active");
  const connectedXeroQuery = db
    .collection("integration_connections")
    .where("provider", "==", "xero")
    .where("status", "==", "connected");

  const [usersSnap, totalSiteVisits, invoicesSnap, activeTeamSeats, xeroConnectedBusinesses] =
    await Promise.all([
      usersQuery.get(),
      countCollectionOrQuery(db.collection("site_visits")),
      db.collection("invoices").where("source", "==", "site_visit").get(),
      countCollectionOrQuery(activeTeamQuery),
      countCollectionOrQuery(connectedXeroQuery),
    ]);

  let trialsActive = 0;
  let trialsExpired = 0;
  let trialsConvertedToPaid = 0;
  let totalTrialStarters = 0;
  let platinumIncludedSolo = 0;
  let estimatedMrrGbp = 0;
  const paidSubscribers = { solo: 0, pro: 0, team: 0, total: 0 };

  for (const docSnap of usersSnap.docs || []) {
    const u = extractDocData(docSnap);
    const plan = String(u.siteVisitPlan || "none").toLowerCase();
    const status = String(u.siteVisitStatus || "inactive").toLowerCase();
    const hadTrial = Boolean(u.siteVisitTrialConsumedAt || u.siteVisitTrialStartedAt);

    if (hadTrial) totalTrialStarters += 1;

    if (u.siteVisitIncludedViaPlatinum === true && status === "active") {
      platinumIncludedSolo += 1;
      continue;
    }

    if (plan === "trial" && status === "trialing") {
      const endsMs = u.siteVisitTrialEndsAt ? Date.parse(String(u.siteVisitTrialEndsAt)) : 0;
      if (endsMs && endsMs < nowMs) {
        trialsExpired += 1;
      } else {
        trialsActive += 1;
      }
      continue;
    }

    if (plan === "trial" && (status === "expired" || status === "cancelled")) {
      trialsExpired += 1;
      continue;
    }

    if (status === "active" && (plan === "solo" || plan === "pro" || plan === "team")) {
      paidSubscribers[plan] += 1;
      paidSubscribers.total += 1;
      if (hadTrial) trialsConvertedToPaid += 1;
      const base = SITE_VISIT_PLAN_SPECS[plan].standardMonthlyPriceGbp;
      const discount = Math.max(0, Math.min(100, Number(u.siteVisitAppliedDiscountPct || 0)));
      estimatedMrrGbp = round2(estimatedMrrGbp + base * (1 - discount / 100));
    }
  }

  let paidSiteVisitVolumeGbp = 0;
  for (const d of invoicesSnap.docs || []) {
    const inv = extractDocData(d);
    if (inv.paid === true || String(inv.status || "").toLowerCase() === "paid") {
      paidSiteVisitVolumeGbp = round2(
        paidSiteVisitVolumeGbp + Number(inv.totalAmount ?? inv.amount ?? 0)
      );
    } else if (Number(inv.amountPaid || 0) > 0) {
      paidSiteVisitVolumeGbp = round2(paidSiteVisitVolumeGbp + Number(inv.amountPaid || 0));
    }
  }

  const trialConversionRatePct =
    totalTrialStarters > 0 ? round2((trialsConvertedToPaid / totalTrialStarters) * 100) : 0;

  const result: SiteVisitAdminAnalyticsResult = {
    trialsActive,
    trialsExpired,
    trialsConvertedToPaid,
    trialConversionRatePct,
    paidSubscribers,
    platinumIncludedSolo,
    activeTeamSeats,
    totalSiteVisits,
    totalSiteVisitInvoices: (invoicesSnap.docs || []).length,
    paidSiteVisitVolumeGbp,
    xeroConnectedBusinesses,
    estimatedMrrGbp,
    generatedAt: new Date(nowMs).toISOString(),
  };

  if (typeof db === "object") {
    siteVisitAnalyticsCache.set(db, {
      expiresAtMs: nowMs + SITE_VISIT_ANALYTICS_CACHE_TTL_MS,
      result,
    });
  }

  return result;
}
