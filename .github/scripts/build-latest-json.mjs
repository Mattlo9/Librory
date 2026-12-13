import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REQUIRED_UPDATER_PLATFORMS = [
  'windows-x86_64',
  'darwin-aarch64',
  'darwin-x86_64',
  'linux-x86_64',
];

function readSignature(signaturesByName, sigName) {
  if (!signaturesByName) return '';
  if (signaturesByName instanceof Map) {
    return String(signaturesByName.get(sigName) ?? '').trim();
  }
  return String(signaturesByName[sigName] ?? '').trim();
}

function normalizeDownloadUrl(rawUrl, tag) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return '';
  }
  if (!tag) return rawUrl;
  return rawUrl.replace(
    /\/download\/untagged-[^/]+\//,
    `/download/${encodeURIComponent(tag)}/`,
  );
}

function resolvePlatformEntries(assetName, platforms) {
  const entries = [];

  if (assetName.endsWith('_aarch64.app.tar.gz')) {
    entries.push('darwin-aarch64', 'darwin-aarch64-app');
  } else if (assetName.endsWith('_x64.app.tar.gz')) {
    entries.push('darwin-x86_64', 'darwin-x86_64-app');
  } else if (assetName.endsWith('_amd64.AppImage')) {
    entries.push('linux-x86_64', 'linux-x86_64-appimage');
  } else if (assetName.endsWith('_amd64.AppImage.tar.gz')) {
    if (!platforms['linux-x86_64']) {
      entries.push('linux-x86_64');
    }
    if (!platforms['linux-x86_64-appimage']) {
      entries.push('linux-x86_64-appimage');
    }
  } else if (assetName.endsWith('_amd64.deb')) {
    entries.push('linux-x86_64-deb');
  } else if (assetName.endsWith('.x86_64.rpm')) {
    entries.push('linux-x86_64-rpm');
  } else if (assetName.includes('_x64') && assetName.endsWith('.msi')) {
    entries.push('windows-x86_64', 'windows-x86_64-msi');
  } else if (assetName.includes('_x64') && assetName.endsWith('.msi.zip')) {
    if (!platforms['windows-x86_64']) {
      entries.push('windows-x86_64');
    }
    if (!platforms['windows-x86_64-msi']) {
      entries.push('windows-x86_64-msi');
    }
  } else if (assetName.includes('_x64') && assetName.endsWith('-setup.exe')) {
    entries.push('windows-x86_64-nsis');
  } else if (assetName.includes('_x64') && assetName.endsWith('.nsis.zip')) {
    if (!platforms['windows-x86_64-nsis']) {
      entries.push('windows-x86_64-nsis');
    }
  }

  return entries;
}

export function extractUpdaterNotesFromMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) {
    return '';
  }

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const paragraphLines = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (paragraphLines.length > 0) break;
      continue;
    }
    if (
      line.startsWith('#') ||
      line === '---' ||
      line.startsWith('- ') ||
      line.startsWith('* ')
    ) {
      if (paragraphLines.length > 0) break;
      continue;
    }
    paragraphLines.push(line);
  }

  return paragraphLines
    .join(' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildLatestJsonManifest({
  version,
  tag,
  notes = '',
  pubDate = new Date().toISOString(),
  assets,
  signaturesByName,
}) {
  if (typeof version !== 'string' || !version.trim() || version.includes('__VERSION__')) {
    throw new Error(`Invalid release version for latest.json: "${version}"`);
  }
  if (!Array.isArray(assets) || assets.length === 0) {
    throw new Error('Release contains no assets to build latest.json.');
  }

  const assetsByName = new Map();
  for (const asset of assets) {
    if (asset && typeof asset.name === 'string') {
      assetsByName.set(asset.name, asset);
    }
  }

  const platforms = {};

  for (const asset of assets) {
    if (!asset?.name?.endsWith('.sig')) continue;
    const targetName = asset.name.slice(0, -4);
    const targetAsset = assetsByName.get(targetName);
    if (!targetAsset) {
      throw new Error(`Signature "${asset.name}" has no matching binary asset "${targetName}".`);
    }

    const platformKeys = resolvePlatformEntries(targetName, platforms);
    if (platformKeys.length === 0) continue;

    const signature = readSignature(signaturesByName, asset.name);
    if (!signature) {
      throw new Error(`Signature asset "${asset.name}" is empty or missing.`);
    }

    const url = normalizeDownloadUrl(targetAsset.browser_download_url, tag);
    if (!url.startsWith('https://') || url.includes('__VERSION__') || url.includes('/untagged-')) {
      throw new Error(`Invalid download URL for "${targetName}": "${url}"`);
    }

    for (const key of platformKeys) {
      platforms[key] = { signature, url };
    }
  }

  const missingPlatforms = REQUIRED_UPDATER_PLATFORMS.filter(
    (platform) => !platforms[platform],
  );
  if (missingPlatforms.length > 0) {
    throw new Error(
      `latest.json is missing required platforms: ${missingPlatforms.join(', ')}. Found: ${Object.keys(platforms).join(', ') || '(none)'}`,
    );
  }

  const manifest = {
    version: version.trim(),
    notes,
    pub_date: pubDate,
    platforms,
  };

  if (JSON.stringify(manifest).includes('__VERSION__')) {
    throw new Error('latest.json still contains unresolved __VERSION__ placeholder.');
  }

  return manifest;
}

async function githubRequest(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'librory-release-manifest-builder',
      ...(options.headers ?? {}),
    },
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    throw new Error(
      `GitHub API request failed (${response.status} ${response.statusText}) for ${url}: ${bodyText}`,
    );
  }

  return response;
}

async function listReleaseAssets(repo, releaseId, token) {
  const allAssets = [];
  let page = 1;

  while (true) {
    const url = `https://api.github.com/repos/${repo}/releases/${releaseId}/assets?per_page=100&page=${page}`;
    const res = await githubRequest(url, token, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    allAssets.push(...batch);
    if (batch.length < 100) break;
    page += 1;
  }

  return allAssets;
}

async function main() {
  const token = process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const releaseId = process.env.RELEASE_ID;
  const version = process.env.VERSION;
  const tag = process.env.TAG;
  const notesFile = process.env.RELEASE_NOTES_FILE;
  let notes = (process.env.RELEASE_NOTES ?? '').trim();
  if (!notes && notesFile && existsSync(notesFile)) {
    notes = extractUpdaterNotesFromMarkdown(readFileSync(notesFile, 'utf8'));
  }

  if (!token || !repo || !releaseId || !version || !tag) {
    throw new Error(
      'Missing required environment variables: GH_TOKEN, GITHUB_REPOSITORY, RELEASE_ID, VERSION, TAG',
    );
  }

  const assets = await listReleaseAssets(repo, releaseId, token);
  const sigAssets = assets.filter((asset) => asset.name.endsWith('.sig'));

  const signaturesByName = new Map();
  for (const sigAsset of sigAssets) {
    const res = await githubRequest(sigAsset.url, token, {
      headers: { Accept: 'application/octet-stream' },
    });
    const sigText = await res.text();
    signaturesByName.set(sigAsset.name, sigText);
  }

  const manifest = buildLatestJsonManifest({
    version,
    tag,
    notes,
    assets,
    signaturesByName,
  });

  const existingLatest = assets.find((asset) => asset.name === 'latest.json');
  if (existingLatest) {
    await githubRequest(
      `https://api.github.com/repos/${repo}/releases/assets/${existingLatest.id}`,
      token,
      {
        method: 'DELETE',
        headers: { Accept: 'application/vnd.github+json' },
      },
    );
  }

  const payload = JSON.stringify(manifest, null, 2);
  await githubRequest(
    `https://uploads.github.com/repos/${repo}/releases/${releaseId}/assets?name=latest.json`,
    token,
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload, 'utf8')),
      },
      body: payload,
    },
  );

  console.log(
    `Uploaded verified latest.json for ${tag} with platforms: ${Object.keys(manifest.platforms).join(', ')}`,
  );
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
