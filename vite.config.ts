import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const host = process.env.TAURI_DEV_HOST;
const tauriPlatform = process.env.TAURI_ENV_PLATFORM;
const buildTarget = tauriPlatform === 'windows' ? 'chrome115' : 'safari16.4';

const VIRTUAL_INLINE_TRANSPORT_STUB = '\0embedpdf-stub-inline-transport';
const VIRTUAL_WORKER_SOURCE_STUB = '\0embedpdf-stub-worker-source';
const VIRTUAL_QUICKJS_STUB = '\0embedpdf-stub-sandbox';

function isEmbedPdfEngineImporter(importer: string | undefined): boolean {
  return Boolean(importer && /[\\/]@embedpdf[\\/]engine[\\/]/.test(importer));
}

function isEmbedPdfPackageImporter(
  importer: string | undefined,
  pkg: string,
): boolean {
  return Boolean(
    importer && new RegExp(`[\\\\/]@embedpdf[\\\\/]${pkg}[\\\\/]`).test(importer),
  );
}

function isBlockedQuickJsImport(source: string): boolean {
  return (
    source === '@embedpdf/core-js-sandbox' ||
    source.startsWith('@embedpdf/core-js-sandbox/') ||
    source === 'quickjs-emscripten-core' ||
    source.startsWith('quickjs-emscripten-core/') ||
    source.startsWith('@jitl/quickjs-')
  );
}

/**
 * Blocks the unused QuickJS PDF JavaScript sandbox and strips the dead AcroJS
 * prelude (`__acrojsBoot` / indirect `eval`) in both dev and production builds.
 */
function embedPdfQuickJsStub(): Plugin {
  return {
    name: 'librory-embedpdf-quickjs-stub',
    enforce: 'pre',
    resolveId(source) {
      if (isBlockedQuickJsImport(source)) {
        return VIRTUAL_QUICKJS_STUB;
      }
      return null;
    },
    transform(code, id) {
      if (isEmbedPdfPackageImporter(id, 'plugin-actions')) {
        const nextCode = code.replace(
          /import\(\s*["']@embedpdf\/core-js-sandbox["']\s*\)\.then\(\s*\(\{\s*createQuickJsSandbox\s*\}\)\s*=>\s*createQuickJsSandbox\(\)\s*\)/g,
          'Promise.reject(new Error("[embedpdf] PDF JavaScript sandbox is disabled in Librory."))',
        );
        if (nextCode !== code) {
          return { code: nextCode, map: null };
        }
      }
      if (isEmbedPdfPackageImporter(id, 'core-acrojs')) {
        const nextCode = code.replace(
          /const\s+PRELUDE_SOURCE\s*=\s*`\(\$\{installAcroJs\.toString\(\)\}\)\(globalThis\);`/g,
          'const PRELUDE_SOURCE = "";',
        );
        if (nextCode !== code) {
          return { code: nextCode, map: null };
        }
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_QUICKJS_STUB) {
        return [
          'export async function createQuickJsSandbox() { throw new Error("[embedpdf] PDF JavaScript sandbox is disabled in Librory."); }',
          'export class QuickJsSandbox {}',
        ].join('\n');
      }
      return null;
    },
  };
}

/**
 * Strips dead EmbedPDF worker/transport fallback copies:
 * - `#inline-transport`: Node/SSR fallback when `typeof Worker === 'undefined'`.
 * - `embedpdf-worker.source`: stubbed on Windows (`http://tauri.localhost` same-origin).
 * - `embedpdf-worker.js`: stubbed on macOS/Linux (`tauri://localhost` yields
 *   `origin === "null"`, so the blob fallback `embedpdf-worker.source` is always used).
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
      return null;
    },
  };
}

function geistFontPreload(): Plugin {
  let basePath = '/';
  return {
    name: 'librory-geist-font-preload',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      basePath = config.base || '/';
      if (!basePath.endsWith('/')) {
        basePath = `${basePath}/`;
      }
    },
    transformIndexHtml(html, ctx) {
      const bundle = ctx.bundle;
      if (!bundle) return html;
      const fontAsset = Object.keys(bundle).find((fileName) =>
        /(?:^|\/)geist-latin-wght-normal-[^/]+\.woff2$/i.test(fileName),
      );
      if (!fontAsset) return html;
      const href = `${basePath}${fontAsset.replace(/^\/+/, '')}`;
      return {
        html,
        tags: [
          {
            tag: 'link',
            attrs: {
              rel: 'preload',
              as: 'font',
              type: 'font/woff2',
              crossorigin: '',
              href,
            },
            injectTo: 'head',
          },
        ],
      };
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    embedPdfQuickJsStub(),
    embedPdfDeadFallbackStubs(),
    geistFontPreload(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  clearScreen: false,
  optimizeDeps: {
    exclude: ['@embedpdf/engine', '@embedpdf/react'],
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
              name: 'vendor-icons',
              test: /node_modules[\\/]lucide-react[\\/]/,
              priority: 18,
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
        '.npmrc',
        '.envrc',
        '*.{crt,cer,der,pem,p12,pfx,jks,keystore,minisig,gpg}',
        '*.key',
        '*.db*',
        '*.sqlite*',
        '**/.git/**',
        '**/src-tauri/**',
      ],
    },
  },
});
