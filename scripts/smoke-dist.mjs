import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FORBIDDEN_ASSET_PREFIXES = [
  'pdf.worker',
  'preact',
  'viewer-chrome',
  'emscripten-module',
  'great-vibes',
  'caveat',
  'allura',
  'fflate',
  'pdfjs',
];

const FORBIDDEN_ENTRY_LEAKS = ['embedpdf', 'readability', 'quickjs'];

const FORBIDDEN_QUICKJS_MARKERS = [
  'quickjs',
  'core-js-sandbox',
  'newQuickJSWASMModuleFromVariant',
  '__acrojsBoot',
];

const FORBIDDEN_QUICKJS_MARKERS_LOWER = FORBIDDEN_QUICKJS_MARKERS.map((marker) => ({
  marker,
  lower: marker.toLowerCase(),
}));

export const DEFAULT_DIST_BUDGETS = {
  maxEntryJsBytes: 450 * 1024,
  maxEntryCssBytes: 180 * 1024,
  maxInitialJsBytes: 900 * 1024,
};

function collectFiles(dirPath, prefix = '') {
  const entries = readdirSync(dirPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(abs, rel));
    } else if (entry.isFile()) {
      files.push({
        rel,
        name: entry.name,
        bytes: statSync(abs).size,
      });
    }
  }
  return files;
}

function normalizeLocalAssetHref(href) {
  const withoutQuery = href.split(/[?#]/, 1)[0] ?? '';
  return withoutQuery.replace(/^\.?\//, '');
}

function extractTagHrefs(html, tagName, attrName, relFilter) {
  const tagRegex = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');
  const attrRegex = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*["']([^"']+)["']`, 'i');
  const relRegex = /\brel\s*=\s*["']([^"']+)["']/i;
  const hrefs = [];

  for (const match of html.matchAll(tagRegex)) {
    const tag = match[0];
    if (relFilter) {
      const relMatch = relRegex.exec(tag);
      const relValue = relMatch ? relMatch[1].toLowerCase() : '';
      if (!relFilter(relValue)) continue;
    }
    const attrMatch = attrRegex.exec(tag);
    if (attrMatch?.[1]) {
      hrefs.push(attrMatch[1]);
    }
  }

  return hrefs;
}

export function verifyDistBundle(distDir, mode = 'generic', budgetOverrides = {}) {
  const budgets = { ...DEFAULT_DIST_BUDGETS, ...budgetOverrides };
  const resolvedDist = path.resolve(distDir);
  const indexHtmlPath = path.join(resolvedDist, 'index.html');
  const assetsDir = path.join(resolvedDist, 'assets');

  if (!existsSync(indexHtmlPath) || statSync(indexHtmlPath).size === 0) {
    throw new Error(`Missing or empty index.html in ${resolvedDist}`);
  }
  if (!existsSync(assetsDir)) {
    throw new Error(`Missing assets directory in ${resolvedDist}`);
  }

  const assets = collectFiles(assetsDir);
  if (assets.length === 0) {
    throw new Error(`Assets directory is empty in ${resolvedDist}`);
  }

  const wasmAssets = assets.filter((a) => a.name.toLowerCase().endsWith('.wasm'));
  if (wasmAssets.length === 0) {
    throw new Error(`Expected at least one EmbedPDF WASM binary in ${assetsDir}`);
  }

  const sourceWorkers = assets.filter((a) => /^embedpdf-worker\.source/i.test(a.name));
  const fileWorkers = assets.filter(
    (a) => /^embedpdf-worker-.*\.js$/i.test(a.name) && !/^embedpdf-worker\.source/i.test(a.name),
  );

  if (mode === 'windows') {
    if (fileWorkers.length === 0) {
      throw new Error(`Expected dedicated file worker embedpdf-worker-*.js in ${assetsDir}`);
    }
    if (sourceWorkers.length > 0) {
      throw new Error(
        `Unexpected embedpdf-worker.source fallback in Windows build: ${sourceWorkers.map((a) => a.name).join(', ')}`,
      );
    }
  } else if (mode === 'unix') {
    if (sourceWorkers.length === 0) {
      throw new Error(`Expected inline blob worker embedpdf-worker.source* in ${assetsDir}`);
    }
    if (fileWorkers.length > 0) {
      throw new Error(
        `Unexpected non-source embedpdf-worker-*.js in Unix build: ${fileWorkers.map((a) => a.name).join(', ')}`,
      );
    }
  } else if (mode === 'generic') {
    if (sourceWorkers.length === 0 && fileWorkers.length === 0) {
      throw new Error(`Expected EmbedPDF worker asset in ${assetsDir}`);
    }
  } else {
    throw new Error(`Unsupported smoke-dist mode "${mode}" (expected windows, unix, or generic).`);
  }

  const forbiddenHits = assets.filter((asset) => {
    const lower = asset.name.toLowerCase();
    return FORBIDDEN_ASSET_PREFIXES.some((prefix) => lower.startsWith(prefix));
  });
  if (forbiddenHits.length > 0) {
    throw new Error(
      `Forbidden legacy/dead assets emitted in ${assetsDir}: ${forbiddenHits.map((a) => a.name).join(', ')}`,
    );
  }

  for (const asset of assets) {
    const lowerName = asset.rel.toLowerCase();
    for (const { marker, lower } of FORBIDDEN_QUICKJS_MARKERS_LOWER) {
      if (lowerName.includes(lower)) {
        throw new Error(
          `Forbidden QuickJS/AcroJS asset emitted in ${assetsDir}: ${asset.rel} (matched "${marker}")`,
        );
      }
    }
    if (/\.(?:js|mjs|cjs)$/i.test(asset.name)) {
      const contentLower = readFileSync(path.join(assetsDir, asset.rel), 'utf8').toLowerCase();
      for (const { marker, lower } of FORBIDDEN_QUICKJS_MARKERS_LOWER) {
        if (contentLower.includes(lower)) {
          throw new Error(
            `Forbidden QuickJS/AcroJS marker "${marker}" found in emitted bundle asset: ${asset.rel}`,
          );
        }
      }
    }
  }

  const indexHtml = readFileSync(indexHtmlPath, 'utf8');
  for (const match of indexHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';
    if (body.trim().length > 0) {
      throw new Error('Inline <script> body content is forbidden in index.html.');
    }
    if (!/\bsrc\s*=\s*["'][^"']+["']/i.test(attrs)) {
      throw new Error('Local <script> tag in index.html must reference an explicit src attribute.');
    }
  }

  const allScriptHrefs = extractTagHrefs(indexHtml, 'script', 'src');
  const allLinkHrefs = extractTagHrefs(indexHtml, 'link', 'href');
  for (const rawHref of [...allScriptHrefs, ...allLinkHrefs]) {
    if (/^(?:https?:)?\/\//i.test(rawHref.trim())) {
      throw new Error(`External resource URL is forbidden in index.html: "${rawHref}"`);
    }
  }

  const scriptHrefs = allScriptHrefs.filter((h) =>
    normalizeLocalAssetHref(h).startsWith('assets/'),
  );
  const modulePreloadHrefs = extractTagHrefs(
    indexHtml,
    'link',
    'href',
    (rel) => rel === 'modulepreload',
  ).filter((h) => normalizeLocalAssetHref(h).startsWith('assets/'));
  const cssHrefs = extractTagHrefs(indexHtml, 'link', 'href', (rel) => rel === 'stylesheet').filter(
    (h) => normalizeLocalAssetHref(h).startsWith('assets/'),
  );
  const fontPreloadHrefs = extractTagHrefs(
    indexHtml,
    'link',
    'href',
    (rel) => rel === 'preload',
  ).filter((h) => /\.woff2(?:[?#]|$)/i.test(h));

  const measureHrefs = (hrefs, label) => {
    let bytes = 0;
    const files = [];
    for (const raw of hrefs) {
      const rel = normalizeLocalAssetHref(raw);
      const abs = path.join(resolvedDist, rel);
      if (!existsSync(abs)) {
        throw new Error(`Referenced ${label} asset does not exist: ${rel}`);
      }
      const size = statSync(abs).size;
      bytes += size;
      files.push({ rel, bytes: size });
    }
    return { bytes, files };
  };

  const entryJs = measureHrefs(scriptHrefs, 'entry JS');
  const modulePreloadJs = measureHrefs(modulePreloadHrefs, 'modulepreload JS');
  const entryCss = measureHrefs(cssHrefs, 'entry CSS');
  measureHrefs(fontPreloadHrefs, 'font preload');
  // Verify non-assets local scripts (e.g. /theme-init.js) exist physically without counting them as entry JS.
  const otherLocalScripts = allScriptHrefs.filter(
    (h) => !normalizeLocalAssetHref(h).startsWith('assets/'),
  );
  measureHrefs(otherLocalScripts, 'local script');

  if (entryJs.files.length === 0) {
    throw new Error(`Expected at least one entry JS script under assets/ in ${indexHtmlPath}`);
  }
  if (entryCss.files.length === 0) {
    throw new Error(`Expected at least one entry CSS stylesheet under assets/ in ${indexHtmlPath}`);
  }

  const initialJsFiles = [...entryJs.files, ...modulePreloadJs.files];
  const initialJsBytes = entryJs.bytes + modulePreloadJs.bytes;

  const entryLeaks = initialJsFiles.filter((file) => {
    const lower = path.basename(file.rel).toLowerCase();
    return FORBIDDEN_ENTRY_LEAKS.some((token) => lower.includes(token));
  });
  if (entryLeaks.length > 0) {
    throw new Error(
      `Heavy lazy dependency leaked into initial entry graph: ${entryLeaks.map((f) => f.rel).join(', ')}`,
    );
  }

  if (entryJs.bytes > budgets.maxEntryJsBytes) {
    throw new Error(
      `Entry JS bundle (${(entryJs.bytes / 1024).toFixed(1)} KiB) exceeds budget (${(budgets.maxEntryJsBytes / 1024).toFixed(1)} KiB): ${entryJs.files.map((f) => f.rel).join(', ')}`,
    );
  }
  if (entryCss.bytes > budgets.maxEntryCssBytes) {
    throw new Error(
      `Entry CSS bundle (${(entryCss.bytes / 1024).toFixed(1)} KiB) exceeds budget (${(budgets.maxEntryCssBytes / 1024).toFixed(1)} KiB): ${entryCss.files.map((f) => f.rel).join(', ')}`,
    );
  }
  if (initialJsBytes > budgets.maxInitialJsBytes) {
    throw new Error(
      `Initial JS (entry + modulepreload: ${(initialJsBytes / 1024).toFixed(1)} KiB) exceeds budget (${(budgets.maxInitialJsBytes / 1024).toFixed(1)} KiB)`,
    );
  }

  const totalBytes = assets.reduce((sum, a) => sum + a.bytes, 0);
  return {
    resolvedDist,
    mode,
    assetCount: assets.length,
    totalBytes,
    entryJsBytes: entryJs.bytes,
    entryCssBytes: entryCss.bytes,
    initialJsBytes,
    fontPreloadCount: fontPreloadHrefs.length,
    wasmNames: wasmAssets.map((a) => a.name),
    workerNames: [...fileWorkers, ...sourceWorkers].map((a) => a.name),
  };
}

const isCliEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCliEntrypoint) {
  const distDir = process.argv[2] ?? 'dist';
  const mode = process.argv[3] ?? 'generic';
  try {
    const summary = verifyDistBundle(distDir, mode);
    const totalKiB = (summary.totalBytes / 1024).toFixed(1);
    const entryJsKiB = (summary.entryJsBytes / 1024).toFixed(1);
    const initialJsKiB = (summary.initialJsBytes / 1024).toFixed(1);
    const entryCssKiB = (summary.entryCssBytes / 1024).toFixed(1);
    console.log(
      `[smoke-dist] OK (${summary.mode}): ${summary.assetCount} assets (${totalKiB} KiB), entryJS=${entryJsKiB} KiB (initialJS=${initialJsKiB} KiB), entryCSS=${entryCssKiB} KiB, fontPreloads=${summary.fontPreloadCount}, WASM=[${summary.wasmNames.join(', ')}], workers=[${summary.workerNames.join(', ')}]`,
    );
  } catch (err) {
    console.error(`[smoke-dist] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
