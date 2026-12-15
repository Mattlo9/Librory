import { existsSync, readdirSync, statSync } from 'node:fs';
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

export function verifyDistBundle(distDir, mode = 'generic') {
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

  const totalBytes = assets.reduce((sum, a) => sum + a.bytes, 0);
  return {
    resolvedDist,
    mode,
    assetCount: assets.length,
    totalBytes,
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
    console.log(
      `[smoke-dist] OK (${summary.mode}): ${summary.assetCount} assets (${totalKiB} KiB), WASM=[${summary.wasmNames.join(', ')}], workers=[${summary.workerNames.join(', ')}]`,
    );
  } catch (err) {
    console.error(`[smoke-dist] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
