import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const host = process.env.TAURI_DEV_HOST;
const tauriPlatform = process.env.TAURI_ENV_PLATFORM;
const buildTarget = tauriPlatform === 'windows' ? 'chrome115' : 'safari16.4';

const VIRTUAL_INLINE_TRANSPORT_STUB = '\0embedpdf-stub-inline-transport';
const VIRTUAL_WORKER_SOURCE_STUB = '\0embedpdf-stub-worker-source';
const VIRTUAL_DEFAULT_STAMPS_STUB = '\0embedpdf-stub-default-stamps';
const VIRTUAL_SIGNATURE_FONTS_STUB = '\0embedpdf-stub-signature-fonts';
const VIRTUAL_QUICKJS_STUB = '\0embedpdf-stub-quickjs';
const VIRTUAL_UNUSED_LOCALE_STUB = '\0embedpdf-stub-unused-locale';
const VIRTUAL_DISABLED_PANEL_STUB = '\0embedpdf-stub-disabled-panel';

const UNUSED_LOCALE_CHUNK_RE =
  /^\.\/(?:de|fr|it|nl|pt|pl|sv|ja|zh-cn|zh-tw|ko|ar|he)-[A-Za-z0-9_-]+\.js$/;
const DISABLED_PANEL_CHUNK_RE =
  /^\.\/(?:stamps-panel|signatures-panel|sign-dialog|signature-maker|signature-inspector|redaction-panel|redact-confirm|measurement|attachments-panel|form-design-panel)-[A-Za-z0-9_-]+\.js$/;

function isEmbedPdfEngineImporter(importer: string | undefined): boolean {
  return Boolean(importer && /[\\/]@embedpdf[\\/]engine[\\/]/.test(importer));
}

function isEmbedPdfViewerImporter(importer: string | undefined): boolean {
  return Boolean(
    importer && /[\\/]@embedpdf[\\/]viewer(?:-chrome)?[\\/]/.test(importer),
  );
}

/**
 * Strips dead EmbedPDF worker/transport fallback copies and unused feature payloads:
 * - `#inline-transport` (~1.63 MB): Node/SSR fallback when `typeof Worker === 'undefined'`.
 * - `embedpdf-worker.source` (~1.65 MB): stubbed on Windows (`http://tauri.localhost` same-origin).
 * - `embedpdf-worker.js` (~1.65 MB): stubbed on macOS/Linux (`tauri://localhost` yields
 *   `origin === "null"`, so the blob fallback `embedpdf-worker.source` is always used).
 * - `@embedpdf/default-stamps/library` (~784 KB), `@embedpdf/default-signature-fonts/library` (~474 KB),
 *   `@embedpdf/core-js-sandbox` QuickJS VM (~724 KB), 13 unused i18n locales (keeping `es-*`),
 *   and disabled UI panels/dialogs matching `EMBEDPDF_FEATURES` / `EMBEDPDF_PLUGINS`.
 */
function embedPdfDeadFallbackStubs(): Plugin {
  const stubWorkerSource = tauriPlatform === 'windows';
  const stubWorkerFile =
    tauriPlatform === 'darwin' ||
    tauriPlatform === 'macos' ||
    tauriPlatform === 'linux';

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
      if (source === '@embedpdf/default-stamps/library') {
        return VIRTUAL_DEFAULT_STAMPS_STUB;
      }
      if (source === '@embedpdf/default-signature-fonts/library') {
        return VIRTUAL_SIGNATURE_FONTS_STUB;
      }
      if (source === '@embedpdf/core-js-sandbox') {
        return VIRTUAL_QUICKJS_STUB;
      }
      if (isEmbedPdfViewerImporter(importer)) {
        if (UNUSED_LOCALE_CHUNK_RE.test(source)) {
          return VIRTUAL_UNUSED_LOCALE_STUB;
        }
        if (DISABLED_PANEL_CHUNK_RE.test(source)) {
          return VIRTUAL_DISABLED_PANEL_STUB;
        }
      }
      return null;
    },
    transform(code, id) {
      if (
        stubWorkerFile &&
        isEmbedPdfEngineImporter(id) &&
        code.includes('../workers/embedpdf-worker.js')
      ) {
        const nextCode = code
          .replace(
            /new URL\("\.\.\/workers\/embedpdf-worker\.js",\s*import\.meta\.url\)/g,
            '(() => { throw new Error("[embedpdf] file worker disabled on Unix WebViews"); })()',
          )
          .replace(
            /new URL\('\.\.\/workers\/embedpdf-worker\.js',\s*import\.meta\.url\)/g,
            '(() => { throw new Error("[embedpdf] file worker disabled on Unix WebViews"); })()',
          );
        if (nextCode !== code) {
          return { code: nextCode, map: null };
        }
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
      if (id === VIRTUAL_DEFAULT_STAMPS_STUB) {
        return [
          'export const LOCALES = ["en"];',
          'export async function loadDefaultLibrary() { throw new Error("[embedpdf] default stamps are disabled in Librory."); }',
        ].join('\n');
      }
      if (id === VIRTUAL_SIGNATURE_FONTS_STUB) {
        return [
          'export const DEFAULT_SIGNATURE_FONTS = [];',
          'export async function loadSignatureFont() { throw new Error("[embedpdf] default signature fonts are disabled in Librory."); }',
        ].join('\n');
      }
      if (id === VIRTUAL_QUICKJS_STUB) {
        return [
          'export async function createQuickJsSandbox() { throw new Error("[embedpdf] PDF JavaScript sandbox (QuickJS) is disabled in Librory."); }',
          'export class QuickJsSandbox {}',
        ].join('\n');
      }
      if (id === VIRTUAL_UNUSED_LOCALE_STUB) {
        return [
          'const EMPTY = {};',
          'export const de = EMPTY;',
          'export const fr = EMPTY;',
          'export const it = EMPTY;',
          'export const nl = EMPTY;',
          'export const pt = EMPTY;',
          'export const pl = EMPTY;',
          'export const sv = EMPTY;',
          'export const ja = EMPTY;',
          'export const zhCN = EMPTY;',
          'export const zhTW = EMPTY;',
          'export const ko = EMPTY;',
          'export const ar = EMPTY;',
          'export const he = EMPTY;',
          'export default EMPTY;',
        ].join('\n');
      }
      if (id === VIRTUAL_DISABLED_PANEL_STUB) {
        return [
          'const DisabledPanel = () => null;',
          'export const StampsPanel = DisabledPanel;',
          'export const SignaturesPanel = DisabledPanel;',
          'export const SignDialog = DisabledPanel;',
          'export const SignatureMakerModal = DisabledPanel;',
          'export const SignatureInspector = DisabledPanel;',
          'export const RedactionPanel = DisabledPanel;',
          'export const RedactConfirmModal = DisabledPanel;',
          'export const MeasurementSection = DisabledPanel;',
          'export const CalibrationDialog = DisabledPanel;',
          'export const AttachmentsPanel = DisabledPanel;',
          'export const FormDesignPanel = DisabledPanel;',
          'export default DisabledPanel;',
        ].join('\n');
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
