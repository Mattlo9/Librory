import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const host = process.env.TAURI_DEV_HOST;
const tauriPlatform = process.env.TAURI_ENV_PLATFORM;
const buildTarget = tauriPlatform === 'windows' ? 'chrome115' : 'safari16.4';

const VIRTUAL_INLINE_TRANSPORT_STUB = '\0embedpdf-stub-inline-transport';
const VIRTUAL_WORKER_SOURCE_STUB = '\0embedpdf-stub-worker-source';

function isEmbedPdfEngineImporter(importer: string | undefined): boolean {
  return Boolean(importer && /[\\/]@embedpdf[\\/]engine[\\/]/.test(importer));
}

/**
 * Strips dead EmbedPDF worker/transport fallback copies verified from
 * `@embedpdf/engine/dist/src-RqNkU2dM.js`:
 * - `#inline-transport` (~1.63 MB) only runs when `typeof Worker === 'undefined'`
 *   (Node/SSR). All Tauri WebViews (WebView2, WKWebView, WebKitGTK) support Web Workers.
 * - `embedpdf-worker.source` (~1.65 MB) is a blob-worker fallback used when
 *   `startableFile()` returns `null` (when `location.origin === 'null'` or
 *   `new URL(worker, location.href).origin !== location.origin`).
 *   - On Windows (WebView2, `http://tauri.localhost`), `origin` is always same-origin
 *     so `embedpdf-worker.js` is always used and `embedpdf-worker.source` is dead.
 *   - On macOS/Linux (`tauri://localhost`), WHATWG URL parsing yields `"null"` origin
 *     for custom schemes, so `embedpdf-worker.source` IS required as the blob fallback!
 */
function embedPdfDeadFallbackStubs(): Plugin {
  const stubWorkerSource = tauriPlatform === 'windows';

  return {
    name: 'librory-embedpdf-dead-fallback-stubs',
    apply: 'build',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === '#inline-transport' && isEmbedPdfEngineImporter(importer)) {
        return VIRTUAL_INLINE_TRANSPORT_STUB;
      }
      if (
        stubWorkerSource &&
        (source === '@embedpdf/engine/worker-source' ||
          (isEmbedPdfEngineImporter(importer) &&
            /(?:^|[\\/])embedpdf-worker\.source[^\\/]*\.js$/.test(source)))
      ) {
        return VIRTUAL_WORKER_SOURCE_STUB;
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_INLINE_TRANSPORT_STUB) {
        return 'export function createInlineTransport() { throw new Error("[embedpdf] inline transport is disabled in desktop WebView builds."); }';
      }
      if (id === VIRTUAL_WORKER_SOURCE_STUB) {
        return 'export default "";';
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), embedPdfDeadFallbackStubs()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  clearScreen: false,
  optimizeDeps: {
    exclude: ['@embedpdf/viewer-react', '@embedpdf/viewer'],
  },
  build: {
    target: buildTarget,
    cssTarget: buildTarget,
    rolldownOptions: {
      output: {
        codeSplitting: {
          minSize: 10000,
          groups: [
            {
              name: 'vendor-react',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'vendor-radix',
              test: /node_modules[\\/](radix-ui|@radix-ui|@floating-ui|react-remove-scroll|aria-hidden)[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor-query',
              test: /node_modules[\\/](@tanstack|zustand)[\\/]/,
              priority: 15,
            },
            {
              name: 'vendor-ui-utils',
              test: /node_modules[\\/](tailwind-merge|clsx|class-variance-authority)[\\/]/,
              priority: 12,
            },
          ],
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
    fs: {
      strict: true,
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '*.key',
        '*.db',
        '*.sqlite*',
        '**/.git/**',
        '**/src-tauri/**',
      ],
    },
  },
});
