import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthProvider } from './components/AuthProvider';
import { RemoteConfigProvider } from './components/RemoteConfigProvider';
import SplashScreen from './components/SplashScreen';
import { HelmetProvider } from 'react-helmet-async';
import { registerSW } from 'virtual:pwa-register';
import { installApiAuthInterceptor } from './lib/apiAuthInterceptor';

// Install Global Fetch Interceptor for Auth Token Injection
installApiAuthInterceptor();

// Register service worker only on standalone production hosts; in dev/AI Studio preview actively unregister stale /sw.js
const isAiStudioPreviewHost =
  typeof window !== 'undefined' &&
  (
    /^ais-(dev|pre)-[a-z0-9-]+\.run\.app$/i.test(window.location.hostname) ||
    window.location.hostname.endsWith('.aistudio.google.com') ||
    window.location.hostname.endsWith('.ai.studio') ||
    window.location.hostname.endsWith('.usercontent.goog')
  );

if ('serviceWorker' in navigator) {
  if (import.meta.env.DEV || isAiStudioPreviewHost) {
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => {
        registrations.forEach((reg) => {
          const scriptUrl = reg.active?.scriptURL || reg.installing?.scriptURL || reg.waiting?.scriptURL || '';
          if (!scriptUrl.includes('firebase-messaging-sw.js')) {
            reg.unregister().catch(() => {});
          }
        });
      })
      .catch(() => {});
    if ('caches' in window) {
      caches
        .keys()
        .then((names) => {
          names.forEach((name) => {
            if (
              name.includes('workbox') ||
              name.startsWith('anytrader-') ||
              name.startsWith('api-cache') ||
              name.startsWith('firebase-storage-')
            ) {
              caches.delete(name).catch(() => {});
            }
          });
        })
        .catch(() => {});
    }
  } else {
    // Clear legacy or outdated versioned caches, any legacy api-cache entries,
    // and the retired unbounded firebase-storage-cache-v1 bucket on startup.
    if ('caches' in window) {
      const activeCachePrefix = 'anytrader-v1.0.4';
      const activeAssetCache = 'anytrader-assets-v1';
      caches.keys().then((cacheNames) => {
        cacheNames.forEach((cacheName) => {
          if (
            cacheName.startsWith('api-cache') ||
            cacheName === 'firebase-storage-cache-v1' ||
            (cacheName.startsWith('anytrader-') &&
              !cacheName.startsWith(activeCachePrefix) &&
              cacheName !== activeAssetCache)
          ) {
            console.log(`[SW] Purging outdated or legacy cache: ${cacheName}`);
            caches.delete(cacheName);
          }
        });
      }).catch((err) => console.warn('[SW] Cache cleanup check error:', err));
    }

    registerSW({
      immediate: false,
      onNeedRefresh() {
        console.log('App update ready and will apply on next navigation.');
      },
      onOfflineReady() {
        console.log('App ready to work offline');
      },
      onRegisteredSW(_swUrl: string, registration?: ServiceWorkerRegistration) {
        if (registration) {
          // Periodically check for updates every 4 hours (avoiding cold-start bursts)
          setInterval(() => {
            registration.update().catch((e: any) => console.warn('[SW] Periodic update check failed:', e));
          }, 4 * 60 * 60 * 1000);
        }
      }
    });
  }
}

if (typeof window !== 'undefined') {
  (window as any).gm_authFailure = () => {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  };
}

const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  if (typeof args[0] === 'string' && args[0].includes('DIRECTIONS_ROUTE: UNKNOWN_ERROR')) {
    return; // Suppress internal Google Maps SDK noise
  }
  originalConsoleError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <HelmetProvider>
        <RemoteConfigProvider>
          <AuthProvider>
            <SplashScreen />
            <App />
          </AuthProvider>
        </RemoteConfigProvider>
      </HelmetProvider>
    </ErrorBoundary>
  </StrictMode>,
);
