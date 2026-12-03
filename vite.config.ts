import { defineConfig, loadEnv, type PluginOption } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { VitePWA } from 'vite-plugin-pwa';
import { sentryVitePlugin } from '@sentry/vite-plugin';
import {
  FINANCIAL_REST_PATH_SOURCE,
  SAFE_REFERENCE_REST_PATH_SOURCE,
} from './src/lib/swApiCachePolicy';
import { latestMigrationVersion } from './scripts/ci/migration-target.mjs';

export default defineConfig(({ mode }) => {
  // Supabase host for the PWA API-caching rules below. Derived from the same
  // env var the app client uses (src/lib/supabase.ts) so a staging build
  // caches against the staging project instead of silently using prod. Falls
  // back to the production ref only when VITE_SUPABASE_URL is unset (legacy
  // behaviour).
  const env = loadEnv(mode, process.cwd(), '');
  const supabaseHost = (() => {
    try {
      return new URL(env.VITE_SUPABASE_URL ?? '').hostname;
    } catch {
      return 'hsuhuvuxfuufrlejsatw.supabase.co';
    }
  })();
  // Embed the computed host in a RegExp source: workbox serialises urlPattern
  // values into the service worker via toString(), so a closure variable
  // (function pattern) would be referenced but never defined in the SW.
  const supabaseUrlPattern = (pathPrefix: string) =>
    new RegExp(`^https://${supabaseHost.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${pathPrefix}`);

  // IC 2026-09-25 P9: release identity. /version.json records which frontend
  // commit is live and which DB migration it expects, so a mixed-version
  // window (new backend, old frontend — as on 2026-09-24) is detectable.
  const appVersion = process.env.VITE_APP_VERSION || `local-${new Date().toISOString()}`;
  const migrationTarget = process.env.VITE_MIGRATION_TARGET || latestMigrationVersion();
  const versionManifest: PluginOption = {
    name: 'ledgr-version-manifest',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({
          commit: appVersion,
          migrationTarget,
          builtAt: new Date().toISOString(),
          mode,
        }, null, 2),
      });
    },
  };

  const plugins: PluginOption[] = [
    versionManifest,
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'generateSW',
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['icons/*.png', 'icons/*.svg', 'favicon.svg'],
      manifest: {
        name: 'Ledgr — Business Accounting for Malawi',
        short_name: 'Ledgr',
        description: 'MWK-first accounting, invoicing, payroll, and inventory for Malawian SMEs. Works offline.',
        id: '/',
        theme_color: '#0E7C5A',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'any',
        scope: '/',
        start_url: '/',
        lang: 'en-MW',
        dir: 'ltr',
        categories: ['business', 'finance', 'productivity'],
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        shortcuts: [
          {
            name: 'New Invoice',
            short_name: 'Invoice',
            url: '/invoices?action=new',
            icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: 'Record Expense',
            short_name: 'Expense',
            url: '/expenses?action=new',
            icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: 'Record Income',
            short_name: 'Income',
            url: '/income?action=new',
            icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
      },
      workbox: {
        // generateSW handles the app shell/cache strategies; this companion
        // script adds push, notification-click, and Background Sync events.
        importScripts: ['sw-events.js'],
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff,woff2}'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        runtimeCaching: [
          // IC 2026-09-25 P8 & WP-03 (DEF-05): financial + healthcare PHI REST
          // reads are NEVER served from or stored in the SW cache — first match
          // wins, so this precedes the allowlist route.
          {
            urlPattern: supabaseUrlPattern(`/rest/v1/${FINANCIAL_REST_PATH_SOURCE}`),
            handler: 'NetworkOnly',
          },
          {
            // Explicit non-PHI reference data allowlist only (products, branches, …).
            urlPattern: supabaseUrlPattern(`/rest/v1/${SAFE_REFERENCE_REST_PATH_SOURCE}`),
            handler: 'NetworkFirst',
            method: 'GET',
            options: {
              cacheName: 'ledgr-api-cache',
              networkTimeoutSeconds: 4,
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 60 * 60 * 24,
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Fail-closed catch-all: any non-allowlisted /rest/v1/ endpoint is NetworkOnly.
            urlPattern: supabaseUrlPattern('/rest/v1/'),
            handler: 'NetworkOnly',
          },
          {
            urlPattern: supabaseUrlPattern('/auth/v1/'),
            handler: 'NetworkOnly',
          },
          {
            urlPattern: ({ request }) =>
              request.destination === 'image' || request.destination === 'font',
            handler: 'CacheFirst',
            options: {
              cacheName: 'ledgr-static-assets',
              expiration: { maxEntries: 100, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
        ],
      },
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
  ];

  if (process.env.SENTRY_AUTH_TOKEN) {
    plugins.push(
      sentryVitePlugin({
        org: process.env.SENTRY_ORG || '',
        project: process.env.SENTRY_PROJECT || '',
        authToken: process.env.SENTRY_AUTH_TOKEN,
        release: { name: process.env.VITE_APP_VERSION || mode },
      }),
    );
  }

  return {
    plugins,
    define: {
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
      'import.meta.env.VITE_MIGRATION_TARGET': JSON.stringify(migrationTarget),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    build: {
      chunkSizeWarningLimit: 800,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (/node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id)) {
                return 'vendor-react';
              }
              if (/node_modules[\\/](recharts|d3-.*|victory-.*|internmap|decimal\.js-light)[\\/]/.test(id)) {
                return 'vendor-charts';
              }
              if (/node_modules[\\/](@supabase|@tanstack|dexie|dexie-react-hooks)[\\/]/.test(id)) {
                return 'vendor-data';
              }
              if (/node_modules[\\/](i18next.*|react-i18next)[\\/]/.test(id)) {
                return 'vendor-i18n';
              }
              return 'vendor';
            }
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      strictPort: true,
      allowedHosts: true,
      hmr: {
        clientPort: 443,
      },
    },
  };
});
