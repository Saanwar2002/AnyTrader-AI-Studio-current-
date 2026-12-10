/// <reference types="vitest" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  return {
    plugins: [
      react(), 
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: 'auto',
        workbox: {
          maximumFileSizeToCacheInBytes: 10 * 1024 * 1024, // 10MB
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          // Precache ONLY the lightweight app shell & icons — never fire a 100+ request burst
          // downloading every lazy route chunk simultaneously during PWA install/startup.
          globPatterns: [
            'index.html',
            'manifest.json',
            'favicon.svg',
            'mask-icon.svg',
            'pwa-192.jpg',
            'pwa-512.jpg',
            'app-icon.jpg',
            'apple-touch-icon.jpg',
            'assets/index-*.js',
            'assets/index-*.css',
          ],
          navigateFallbackDenylist: [/^\/api/, /^\/\.well-known\//, /^\/__cookie_check\.html/],
          runtimeCaching: [
            {
              urlPattern: /\/assets\/.*\.(?:js|css)$/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'anytrader-assets-v1',
                expiration: {
                  maxEntries: 80,
                  maxAgeSeconds: 60 * 60 * 24 * 30
                },
                cacheableResponse: {
                  statuses: [0, 200]
                }
              }
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache-v1',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365
                },
                cacheableResponse: {
                  statuses: [0, 200]
                }
              }
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache-v1',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365
                },
                cacheableResponse: {
                  statuses: [0, 200]
                }
              }
            },
            {
              urlPattern: /^https:\/\/maps\.googleapis\.com\/.*/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'google-maps-cache-v1',
                expiration: {
                  maxEntries: 50,
                  maxAgeSeconds: 60 * 60 * 24 * 7
                },
                cacheableResponse: {
                  statuses: [0, 200]
                },
                networkTimeoutSeconds: 5
              }
            },
            {
              // Only cache explicitly public storage.rules prefixes (avatars, portfolio, public_job_media, users/{uid}/public)
              // with non-opaque HTTP 200 responses and no path traversal.
              urlPattern: /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/(?:public_job_media|avatars|portfolio|users%2F[^/?#%]+%2Fpublic)%2F(?:(?!%2e%2e|\.\.)[^?#])+(?:\?.*)?$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'firebase-storage-public-cache-v2',
                expiration: {
                  maxEntries: 60,
                  maxAgeSeconds: 60 * 60 * 24 * 7
                },
                cacheableResponse: {
                  statuses: [200]
                }
              }
            },
            {
              // CRITICAL: All private Firebase Storage paths (KYC/verifications, property passports, jobs, chats,
              // disputes, site visits, bookkeeping receipts, video verifications, intelligence) MUST be NetworkOnly
              // so private media is never persisted across sessions or accounts in CacheStorage.
              urlPattern: /^https:\/\/(?:firebasestorage\.googleapis\.com|[^/]+\.firebasestorage\.app)\/.*/i,
              handler: 'NetworkOnly'
            },
            {
              // CRITICAL: All /api/ endpoints must be NetworkOnly so Service Worker never serves stale cached data
              // or masks backend rate limits / transaction mutations.
              urlPattern: /\/api\/.*/i,
              handler: 'NetworkOnly'
            }
          ]
        },
        includeAssets: ['favicon.svg', 'app-icon.jpg', 'apple-touch-icon.jpg', 'pwa-192.jpg', 'pwa-512.jpg', 'mask-icon.svg'],
        // Single authoritative Web App Manifest served via /manifest.json linked in index.html
        manifest: false,
      })
    ],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        output: {
          // Consolidate tiny shared helper chunks (<35KB) to prevent HTTP request burst limits behind ingress proxies
          experimentalMinChunkSize: 35_000,
          manualChunks(id) {
            if (id.includes('preload-helper') || id.includes('commonjsHelpers')) {
              return 'vendor';
            }
            if (id.includes('node_modules')) {
              if (id.includes('firebase')) return 'vendor-firebase';
              if (id.includes('recharts') || id.includes('d3')) return 'vendor-charts';
              if (id.includes('@react-google-maps/api')) return 'vendor-maps';
              if (id.includes('leaflet') || id.includes('react-leaflet')) return 'vendor-leaflet';
              if (id.includes('jspdf')) return 'vendor-pdf';
              if (id.includes('@google/genai')) return 'vendor-genai';
              // Merge boot-critical UI deps (lucide-react, motion, react, router, etc.) into single vendor chunk
              return 'vendor';
            }
          }
        }
      },
      chunkSizeWarningLimit: 1500,
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    test: {
      exclude: [
        'node_modules/**',
        'dist/**',
      ],
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      allowedHosts: ['.run.app', '.google.com', 'localhost', '127.0.0.1'],
    },
  };
});
