import { bindGoogleCalendarSessionUid } from "../services/googleCalendarService";
import { bindGoogleDriveDocsSessionUid } from "../services/googleDriveDocsService";
import { bindGoogleSheetsSessionUid } from "../services/googleSheetsService";

const USER_SCOPED_LOCAL_KEYS = [
  "anytrader_active_portal",
  "anytrader_active_role",
  "anytrader_gsheets_spreadsheet_id",
  "master_admin_auth_config",
];

const USER_SCOPED_SESSION_KEYS = [
  "is_test_admin",
];

const MEDIA_OR_SENSITIVE_CACHE_PREFIXES = [
  "firebase-storage-",
  "api-cache",
];

/**
 * Deletes any runtime Firebase Storage or legacy API CacheStorage buckets so
 * signed-out or switched accounts can never read previously cached media.
 */
export async function purgeRuntimeMediaCaches(): Promise<string[]> {
  const deleted: string[] = [];
  try {
    const cacheStorage = typeof globalThis !== "undefined" ? globalThis.caches : undefined;
    if (!cacheStorage || typeof cacheStorage.keys !== "function") {
      return deleted;
    }
    const cacheNames = await cacheStorage.keys();
    await Promise.all(
      cacheNames
        .filter((name) =>
          MEDIA_OR_SENSITIVE_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix))
        )
        .map(async (name) => {
          const ok = await cacheStorage.delete(name);
          if (ok) deleted.push(name);
        })
    );
  } catch {
    // CacheStorage may be unavailable in restricted contexts
  }
  return deleted;
}

/**
 * Synchronously binds Google OAuth token caches to nextUid and purges
 * per-user cached storage keys (plus runtime media CacheStorage) when signing
 * out or switching Firebase UIDs.
 */
export function purgeClientSessionOnUidTransition(
  prevUid: string | null,
  nextUid: string | null
): { purged: boolean } {
  bindGoogleCalendarSessionUid(nextUid);
  bindGoogleDriveDocsSessionUid(nextUid);
  bindGoogleSheetsSessionUid(nextUid);

  const isSignOut = nextUid === null;
  const isAccountSwitch = prevUid !== null && prevUid !== nextUid;
  if (!isSignOut && !isAccountSwitch) {
    return { purged: false };
  }

  try {
    if (typeof localStorage !== "undefined") {
      for (const key of USER_SCOPED_LOCAL_KEYS) {
        localStorage.removeItem(key);
      }
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith("outreach_") || k.startsWith("anytrader_outreach_") || k.startsWith("maintenance_dismissed_"))) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => localStorage.removeItem(k));
    }
  } catch {
    // Storage may be unavailable in restricted contexts
  }

  try {
    if (typeof sessionStorage !== "undefined") {
      for (const key of USER_SCOPED_SESSION_KEYS) {
        sessionStorage.removeItem(key);
      }
      const sessKeysToRemove: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && (k.startsWith("outreach_") || k.startsWith("anytrader_outreach_"))) {
          sessKeysToRemove.push(k);
        }
      }
      sessKeysToRemove.forEach((k) => sessionStorage.removeItem(k));
    }
  } catch {
    // Storage may be unavailable in restricted contexts
  }

  void purgeRuntimeMediaCaches();

  return { purged: true };
}
