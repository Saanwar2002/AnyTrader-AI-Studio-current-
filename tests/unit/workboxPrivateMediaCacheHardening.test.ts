import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import {
  purgeClientSessionOnUidTransition,
  purgeRuntimeMediaCaches,
} from "../../src/lib/sessionIsolation";

const readRepo = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), "utf-8");

function extractRegexFromViteConfig(viteConfig: string, marker: string, lookback = 500): RegExp {
  const markerIndex = viteConfig.indexOf(marker);
  expect(markerIndex).toBeGreaterThan(-1);
  const slice = viteConfig.slice(Math.max(0, markerIndex - lookback), markerIndex + 300);
  const matches = Array.from(slice.matchAll(/urlPattern:\s*(\/.*?\/[a-z]*)\s*,/g));
  expect(matches.length, `Expected urlPattern regex near ${marker}`).toBeGreaterThan(0);
  const literal = matches[matches.length - 1][1];
  const lastSlash = literal.lastIndexOf("/");
  return new RegExp(literal.slice(1, lastSlash), literal.slice(lastSlash + 1));
}

describe("Workbox Private-Media Cache Hardening & Logout Cache Purge", () => {
  const viteConfig = readRepo("vite.config.ts");
  const mainTsx = readRepo("src/main.tsx");

  it("caches only strictly allowlisted public Firebase Storage prefixes with non-opaque HTTP 200 responses", () => {
    expect(viteConfig).not.toContain("cacheName: 'firebase-storage-cache-v1'");
    expect(viteConfig).toContain("cacheName: 'firebase-storage-public-cache-v2'");

    // Confirm statuses: [200] (no opaque status 0) for the public storage cache
    const publicBlockStart = viteConfig.indexOf("firebase-storage-public-cache-v2");
    const publicBlock = viteConfig.slice(publicBlockStart, publicBlockStart + 350);
    expect(publicBlock).toContain("statuses: [200]");
    expect(publicBlock).not.toContain("statuses: [0, 200]");

    const publicStorageRegex = extractRegexFromViteConfig(
      viteConfig,
      "cacheName: 'firebase-storage-public-cache-v2'"
    );

    const publicUrls = [
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/avatars%2Fuser123%2Favatar.webp?alt=media&token=abc",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/portfolio%2Ftrader42%2Fkitchen_after.jpg?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/public_job_media%2Fjob99%2Fhero.png?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Fuid_abc%2Fpublic%2Fbanner.jpg?alt=media&token=123",
    ];

    for (const url of publicUrls) {
      expect(publicStorageRegex.test(url), `Expected public URL to be cacheable: ${url}`).toBe(true);
    }
  });

  it("forces NetworkOnly on every private Firebase Storage prefix and traversal bypass attempt", () => {
    const publicStorageRegex = extractRegexFromViteConfig(
      viteConfig,
      "cacheName: 'firebase-storage-public-cache-v2'"
    );

    const networkOnlyIndex = viteConfig.indexOf("urlPattern: /^https:\\/\\/(?:firebasestorage");
    expect(networkOnlyIndex).toBeGreaterThan(-1);
    const networkOnlyBlock = viteConfig.slice(networkOnlyIndex, networkOnlyIndex + 250);
    expect(networkOnlyBlock).toContain("handler: 'NetworkOnly'");

    const privateFallbackRegex = extractRegexFromViteConfig(
      viteConfig,
      "firebasestorage\\.app",
      120
    );

    const privateOrBypassUrls = [
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/jobs%2Fjob1%2Fprivate_spec.pdf?alt=media&token=t1",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/properties%2Fprop1%2Fcp12.pdf?alt=media&token=t2",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/properties%2Fprop1%2Ftenant-issues%2Fleak.jpg?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Fu1%2Fprivate%2Fpassport.jpg?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/verifications%2Fu1%2Fgas_safe.pdf?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Fu1%2Fvideo_verification%2Fintro.mp4?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/chats%2Fconv1%2Fattachment.png?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/disputes%2Fjob1%2Fevidence.jpg?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/rides%2Fride1%2Freceipt.pdf?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/vehicles%2Fveh1%2Finsurance.pdf?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/intelligence_raw%2Fagg1%2Fraw.json?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/intelligence_evidence%2Fev1%2Fdoc.pdf?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/site_visits%2Fbiz1%2Fv1%2Fsignature.png?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/bookkeeping%2Fu1%2Fe1%2Freceipt.pdf?alt=media",
      // Prefix-confusion and path-traversal attempts
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/users%2Fu1%2Fprivate%2Fpublic%2Fsecret.pdf?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/avatars%2Fu1%2F..%2F..%2Fverifications%2Fu1%2Fid.jpg?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/avatars%2Fu1%2F%2e%2e%2Fverifications%2Fu1%2Fid.jpg?alt=media",
      "https://firebasestorage.googleapis.com/v0/b/anytrader.appspot.com/o/avatars%2Fu1%2F%2E%2E%2Fverifications%2Fu1%2Fid.jpg?alt=media",
      "https://anytrader.firebasestorage.app/v0/b/anytrader/o/verifications%2Fu1%2Fid.pdf?alt=media",
    ];

    for (const url of privateOrBypassUrls) {
      expect(
        publicStorageRegex.test(url),
        `Private/bypass URL must NOT match public cache rule: ${url}`
      ).toBe(false);
      expect(
        privateFallbackRegex.test(url),
        `Private/bypass URL must hit NetworkOnly fallback: ${url}`
      ).toBe(true);
    }
  });

  it("evicts legacy firebase-storage-cache-v1 on startup in main.tsx while preserving anytrader-assets-v1", () => {
    expect(mainTsx).toContain("cacheName === 'firebase-storage-cache-v1'");
    expect(mainTsx).toContain("name.startsWith('firebase-storage-')");
    expect(mainTsx).toContain("activeAssetCache = 'anytrader-assets-v1'");
  });

  describe("CacheStorage purge on sign-out and UID switch", () => {
    let originalCaches: unknown;
    let store: Set<string>;

    beforeEach(() => {
      originalCaches = (globalThis as any).caches;
      store = new Set([
        "firebase-storage-cache-v1",
        "firebase-storage-public-cache-v2",
        "api-cache-v1",
        "google-fonts-cache-v1",
        "anytrader-assets-v1",
      ]);
      (globalThis as any).caches = {
        keys: async () => Array.from(store),
        delete: async (name: string) => store.delete(name),
      };
    });

    afterEach(() => {
      if (originalCaches === undefined) {
        delete (globalThis as any).caches;
      } else {
        (globalThis as any).caches = originalCaches;
      }
    });

    it("deletes all firebase-storage-* and api-cache* buckets while preserving font and app-shell caches", async () => {
      const deleted = await purgeRuntimeMediaCaches();
      expect(deleted.sort()).toEqual([
        "api-cache-v1",
        "firebase-storage-cache-v1",
        "firebase-storage-public-cache-v2",
      ]);
      expect(Array.from(store).sort()).toEqual([
        "anytrader-assets-v1",
        "google-fonts-cache-v1",
      ]);
    });

    it("triggers runtime media cache purge during sign-out and account switching, but not on initial login", async () => {
      // Initial login (null -> user_A) should NOT purge caches
      const initResult = purgeClientSessionOnUidTransition(null, "user_A");
      expect(initResult.purged).toBe(false);
      await new Promise((r) => setTimeout(r, 10));
      expect(store.has("firebase-storage-cache-v1")).toBe(true);

      // Account switch (user_A -> user_B) MUST purge media caches
      const switchResult = purgeClientSessionOnUidTransition("user_A", "user_B");
      expect(switchResult.purged).toBe(true);
      await new Promise((r) => setTimeout(r, 10));
      expect(store.has("firebase-storage-cache-v1")).toBe(false);
      expect(store.has("firebase-storage-public-cache-v2")).toBe(false);
      expect(store.has("api-cache-v1")).toBe(false);
      expect(store.has("anytrader-assets-v1")).toBe(true);

      // Repopulate and test sign-out (user_B -> null)
      store.add("firebase-storage-public-cache-v2");
      const signOutResult = purgeClientSessionOnUidTransition("user_B", null);
      expect(signOutResult.purged).toBe(true);
      await new Promise((r) => setTimeout(r, 10));
      expect(store.has("firebase-storage-public-cache-v2")).toBe(false);
    });
  });
});
