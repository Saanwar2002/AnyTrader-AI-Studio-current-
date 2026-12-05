/**
 * Offline Field Capture Queue for AnyTrader Site Visit Pro (Sprint 3 + Sprint 4 IndexedDB Upgrade)
 *
 * Persists:
 * 1. Pending field visit creations and coalesced draft updates (localStorage)
 * 2. Pending binary photo & customer signature captures (IndexedDB with safe fallback)
 * Replays idempotently with deterministic `clientId` keys once connectivity returns.
 */

export type OfflineSiteVisitActionType = "create_visit" | "update_visit";

export interface OfflineSiteVisitAction {
  id: string;
  businessId: string;
  type: OfflineSiteVisitActionType;
  visitId?: string;
  payload: Record<string, any>;
  queuedAt: string;
  attempts: number;
  lastError?: string;
}

export type OfflineSiteVisitMediaKind = "photo" | "signature";

export interface OfflineSiteVisitMediaItem {
  clientId: string;
  businessId: string;
  visitId: string;
  mediaKind: OfflineSiteVisitMediaKind;
  photoKind?: "before" | "during" | "after" | "part" | "other";
  caption?: string;
  signerName?: string;
  mimeType: string;
  blob: Blob;
  queuedAt: string;
  attempts: number;
  lastError?: string;
}

const STORAGE_KEY_PREFIX = "anytrader_sv_offline_queue_v1_";
const IDB_NAME = "anytrader_sv_offline_media_v1";
const IDB_STORE = "pending_media";
const IDB_VERSION = 1;

// Headless / fallback in-memory store when IndexedDB is unavailable (e.g. restricted private mode or Node tests)
const memoryMediaFallback = new Map<string, OfflineSiteVisitMediaItem>();

function getStorageKey(businessId: string): string {
  return `${STORAGE_KEY_PREFIX}${String(businessId || "default").trim()}`;
}

function readRawQueue(businessId: string): OfflineSiteVisitAction[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(getStorageKey(businessId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeRawQueue(businessId: string, items: OfflineSiteVisitAction[]): void {
  if (typeof window === "undefined") return;
  try {
    if (items.length === 0) {
      window.localStorage.removeItem(getStorageKey(businessId));
    } else {
      window.localStorage.setItem(getStorageKey(businessId), JSON.stringify(items.slice(-50)));
    }
  } catch {
    // Ignore quota/private-mode storage errors safely
  }
}

export function listOfflineSiteVisitActions(businessId: string): OfflineSiteVisitAction[] {
  return readRawQueue(businessId);
}

export function enqueueOfflineSiteVisitAction(options: {
  businessId: string;
  type: OfflineSiteVisitActionType;
  visitId?: string;
  payload: Record<string, any>;
}): OfflineSiteVisitAction {
  const existing = readRawQueue(options.businessId);
  const action: OfflineSiteVisitAction = {
    id: `off_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    businessId: options.businessId,
    type: options.type,
    visitId: options.visitId,
    payload: options.payload,
    queuedAt: new Date().toISOString(),
    attempts: 0,
  };

  // Coalesce repeated offline draft updates for the same visitId so only the latest state replays
  const next =
    options.type === "update_visit" && options.visitId
      ? [
          ...existing.filter(
            (item) => !(item.type === "update_visit" && item.visitId === options.visitId)
          ),
          action,
        ]
      : [...existing, action];

  writeRawQueue(options.businessId, next);
  return action;
}

export function removeOfflineSiteVisitAction(businessId: string, actionId: string): void {
  const existing = readRawQueue(businessId);
  writeRawQueue(
    businessId,
    existing.filter((item) => item.id !== actionId)
  );
}

export async function flushOfflineSiteVisitQueue(options: {
  businessId: string;
  executor: (action: OfflineSiteVisitAction) => Promise<void>;
}): Promise<{ syncedCount: number; failedCount: number; remaining: OfflineSiteVisitAction[] }> {
  const queue = readRawQueue(options.businessId);
  if (queue.length === 0) {
    return { syncedCount: 0, failedCount: 0, remaining: [] };
  }

  let syncedCount = 0;
  let failedCount = 0;
  const remaining: OfflineSiteVisitAction[] = [];

  for (const item of queue) {
    try {
      await options.executor(item);
      syncedCount += 1;
    } catch (err: any) {
      failedCount += 1;
      remaining.push({
        ...item,
        attempts: item.attempts + 1,
        lastError: String(err?.message || "Sync failed"),
      });
    }
  }

  writeRawQueue(options.businessId, remaining);
  return { syncedCount, failedCount, remaining };
}

// ---------------------------------------------------------------------------
// IndexedDB Binary Media Queue (Photos & Customer Signatures Offline)
// ---------------------------------------------------------------------------

function hasIndexedDb(): boolean {
  return typeof globalThis !== "undefined" && typeof (globalThis as any).indexedDB !== "undefined";
}

function openMediaDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        const store = db.createObjectStore(IDB_STORE, { keyPath: "clientId" });
        store.createIndex("by_business", "businessId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
  });
}

export async function enqueueOfflineSiteVisitMedia(options: {
  clientId?: string;
  businessId: string;
  visitId: string;
  mediaKind: OfflineSiteVisitMediaKind;
  photoKind?: "before" | "during" | "after" | "part" | "other";
  caption?: string;
  signerName?: string;
  mimeType: string;
  blob: Blob;
}): Promise<OfflineSiteVisitMediaItem> {
  const item: OfflineSiteVisitMediaItem = {
    clientId:
      options.clientId ||
      `media_${options.mediaKind}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    businessId: options.businessId,
    visitId: options.visitId,
    mediaKind: options.mediaKind,
    photoKind: options.photoKind,
    caption: options.caption,
    signerName: options.signerName,
    mimeType: options.mimeType || "image/jpeg",
    blob: options.blob,
    queuedAt: new Date().toISOString(),
    attempts: 0,
  };

  if (!hasIndexedDb()) {
    memoryMediaFallback.set(item.clientId, item);
    return item;
  }

  try {
    const db = await openMediaDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    memoryMediaFallback.set(item.clientId, item);
  }
  return item;
}

export async function listOfflineSiteVisitMedia(
  businessId: string
): Promise<OfflineSiteVisitMediaItem[]> {
  if (!hasIndexedDb()) {
    return [...memoryMediaFallback.values()].filter((i) => i.businessId === businessId);
  }

  try {
    const db = await openMediaDb();
    const items = await new Promise<OfflineSiteVisitMediaItem[]>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const idx = tx.objectStore(IDB_STORE).index("by_business");
      const req = idx.getAll(businessId);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return items;
  } catch {
    return [...memoryMediaFallback.values()].filter((i) => i.businessId === businessId);
  }
}

export async function removeOfflineSiteVisitMedia(clientId: string): Promise<void> {
  memoryMediaFallback.delete(clientId);
  if (!hasIndexedDb()) return;
  try {
    const db = await openMediaDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(clientId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // non-fatal cleanup
  }
}

export async function flushOfflineSiteVisitMediaQueue(options: {
  businessId: string;
  executor: (item: OfflineSiteVisitMediaItem) => Promise<void>;
}): Promise<{ syncedCount: number; failedCount: number; remaining: OfflineSiteVisitMediaItem[] }> {
  const items = await listOfflineSiteVisitMedia(options.businessId);
  if (items.length === 0) {
    return { syncedCount: 0, failedCount: 0, remaining: [] };
  }

  let syncedCount = 0;
  let failedCount = 0;
  const remaining: OfflineSiteVisitMediaItem[] = [];

  for (const item of items) {
    try {
      await options.executor(item);
      await removeOfflineSiteVisitMedia(item.clientId);
      syncedCount += 1;
    } catch (err: any) {
      failedCount += 1;
      const updated: OfflineSiteVisitMediaItem = {
        ...item,
        attempts: item.attempts + 1,
        lastError: String(err?.message || "Media upload failed"),
      };
      await enqueueOfflineSiteVisitMedia(updated);
      remaining.push(updated);
    }
  }

  return { syncedCount, failedCount, remaining };
}
