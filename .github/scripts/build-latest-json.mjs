import { createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REQUIRED_UPDATER_PLATFORMS = [
  'windows-x86_64',
  'darwin-aarch64',
  'darwin-x86_64',
  'linux-x86_64',
];

const SEMVER_REGEX = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const GITHUB_REPO_REGEX = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ALLOWED_GITHUB_API_ORIGINS = new Set([
  'https://api.github.com',
  'https://uploads.github.com',
]);

function readSignature(signaturesByName, sigName) {
  if (!signaturesByName) return '';
  if (signaturesByName instanceof Map) {
    return String(signaturesByName.get(sigName) ?? '').trim();
  }
  return String(signaturesByName[sigName] ?? '').trim();
}

function decodeBase64Strict(value, label) {
  const cleaned = value.trim();
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new Error(`Invalid base64 encoding for ${label}.`);
  }
  const bytes = Buffer.from(cleaned, 'base64');
  if (bytes.toString('base64') !== cleaned) {
    throw new Error(`Non-canonical base64 encoding for ${label}.`);
  }
  return bytes;
}

function decodeMinisignEnvelope(rawValue, label, { requireBase64 = false } = {}) {
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    throw new Error(`Missing or empty ${label}.`);
  }
  const trimmed = rawValue.trim();
  if (trimmed.startsWith('untrusted comment:')) {
    if (requireBase64) {
      throw new Error(`Expected base64-encoded ${label}, received raw minisign text.`);
    }
    return trimmed;
  }
  const compact = trimmed.replace(/\r?\n/g, '');
  return decodeBase64Strict(compact, label).toString('utf8');
}

function splitNonEmptyTrailingLines(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function parseMinisignPublicKey(expectedPubkeyBase64) {
  const text = decodeMinisignEnvelope(expectedPubkeyBase64, 'minisign public key');
  const lines = splitNonEmptyTrailingLines(text);
  if (lines.length !== 2 || !lines[0]?.startsWith('untrusted comment:')) {
    throw new Error(
      'Invalid minisign public key structure (expected 2 lines with untrusted comment header).',
    );
  }
  const pubBytes = decodeBase64Strict(lines[1] ?? '', 'minisign public key payload');
  if (pubBytes.length !== 42) {
    throw new Error(
      `Invalid minisign public key payload length: ${pubBytes.length} (expected 42).`,
    );
  }
  const alg = pubBytes.subarray(0, 2).toString('ascii');
  if (alg !== 'Ed') {
    throw new Error(`Unsupported minisign public key algorithm: "${alg}".`);
  }
  const keyId = pubBytes.subarray(2, 10);
  const rawEd25519Key = pubBytes.subarray(10, 42);
  const publicKey = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, rawEd25519Key]),
    format: 'der',
    type: 'spki',
  });
  return { keyId, publicKey };
}

/**
 * Cryptographically verifies a Tauri minisign `.sig` payload against the pinned
 * Ed25519 public key, checking algorithm, keyId, global Ed25519 signature over
 * `sig || trustedComment`, and optional signed `version:<expectedVersion>` token.
 */
export function verifyMinisignSignature({ signatureText, expectedPubkeyBase64, expectedVersion }) {
  const { keyId: expectedKeyId, publicKey } = parseMinisignPublicKey(expectedPubkeyBase64);

  const decodedSigText = decodeMinisignEnvelope(signatureText, 'minisign signature');
  const lines = splitNonEmptyTrailingLines(decodedSigText);
  if (lines.length !== 4) {
    throw new Error(`Invalid minisign signature structure: expected 4 lines, got ${lines.length}.`);
  }
  if (!lines[0]?.startsWith('untrusted comment:')) {
    throw new Error('Invalid minisign signature: line 1 must start with "untrusted comment:".');
  }
  if (!lines[2]?.startsWith('trusted comment: ')) {
    throw new Error('Invalid minisign signature: line 3 must start with "trusted comment: ".');
  }

  const sigPacket = decodeBase64Strict(lines[1] ?? '', 'minisign signature packet');
  if (sigPacket.length !== 74) {
    throw new Error(`Invalid minisign signature packet length: ${sigPacket.length} (expected 74).`);
  }
  const sigAlg = sigPacket.subarray(0, 2).toString('ascii');
  // "ED" = Blake2b-512 prehashed Ed25519 (modern Tauri/minisign), "Ed" = legacy pure Ed25519.
  if (sigAlg !== 'ED' && sigAlg !== 'Ed') {
    throw new Error(`Unsupported minisign signature algorithm: "${sigAlg}".`);
  }
  const sigKeyId = sigPacket.subarray(2, 10);
  if (!sigKeyId.equals(expectedKeyId)) {
    throw new Error(
      `Minisign keyId mismatch: signature key ${sigKeyId.toString('hex')} != pinned key ${expectedKeyId.toString('hex')}.`,
    );
  }
  const sigBytes64 = sigPacket.subarray(10, 74);

  const trustedComment = lines[2].slice('trusted comment: '.length);
  const globalSigBytes64 = decodeBase64Strict(lines[3] ?? '', 'minisign global signature');
  if (globalSigBytes64.length !== 64) {
    throw new Error(
      `Invalid minisign global signature length: ${globalSigBytes64.length} (expected 64).`,
    );
  }

  const signedGlobalPayload = Buffer.concat([sigBytes64, Buffer.from(trustedComment, 'utf8')]);
  const isValid = verify(null, signedGlobalPayload, publicKey, globalSigBytes64);
  if (!isValid) {
    throw new Error(
      'Minisign global Ed25519 signature verification failed over signature and trusted comment.',
    );
  }

  if (expectedVersion !== undefined) {
    if (typeof expectedVersion !== 'string' || !SEMVER_REGEX.test(expectedVersion.trim())) {
      throw new Error(`Invalid expectedVersion for minisign verification: "${expectedVersion}".`);
    }
    const targetVersion = expectedVersion.trim();
    // Match tauri-plugin-updater's strict tab-delimited `version:` lookup (no whitespace fallback).
    const fields = trustedComment.split('\t');
    const versionFields = fields.filter((field) => field.startsWith('version:'));
    if (versionFields.length !== 1 || versionFields[0] !== `version:${targetVersion}`) {
      throw new Error(
        `Minisign trusted comment does not bind exact version:${targetVersion}. Found: ${versionFields.join(', ') || '(none)'}`,
      );
    }
  }

  return {
    valid: true,
    algorithm: sigAlg,
    keyIdHex: expectedKeyId.toString('hex'),
    trustedComment,
  };
}

function normalizeDownloadUrl(rawUrl, tag) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return '';
  }
  if (!tag) return rawUrl.trim();
  return rawUrl
    .trim()
    .replace(/\/download\/untagged-[^/]+\//, `/download/${encodeURIComponent(tag)}/`);
}

function validateDownloadUrl(url, targetName, { tag, version, repo }) {
  if (!url || url.includes('__VERSION__') || url.includes('/untagged-')) {
    throw new Error(`Invalid download URL for "${targetName}": "${url}"`);
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Malformed download URL for "${targetName}": "${url}"`);
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'github.com' ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new Error(`Disallowed download URL origin/components for "${targetName}": "${url}"`);
  }

  if (repo !== undefined && repo !== '') {
    if (!GITHUB_REPO_REGEX.test(repo)) {
      throw new Error(`Invalid repository identifier: "${repo}"`);
    }
    const effectiveTag = tag || `v${version}`;
    const expectedPrefix = `/${repo}/releases/download/${encodeURIComponent(effectiveTag)}/`;
    if (!parsed.pathname.startsWith(expectedPrefix)) {
      throw new Error(
        `Download URL path for "${targetName}" does not match "${expectedPrefix}": "${parsed.pathname}"`,
      );
    }
    const tail = parsed.pathname.slice(expectedPrefix.length);
    if (!tail || tail.includes('/') || tail === '.' || tail === '..') {
      throw new Error(
        `Download URL filename segment for "${targetName}" is invalid: "${parsed.pathname}"`,
      );
    }
  }
}

function resolvePlatformEntries(assetName) {
  if (assetName.endsWith('_aarch64.app.tar.gz')) {
    return {
      isPrimary: true,
      keys: ['darwin-aarch64', 'darwin-aarch64-app'],
    };
  }
  if (assetName.endsWith('_x64.app.tar.gz')) {
    return {
      isPrimary: true,
      keys: ['darwin-x86_64', 'darwin-x86_64-app'],
    };
  }
  if (assetName.endsWith('_amd64.AppImage')) {
    return {
      isPrimary: true,
      keys: ['linux-x86_64', 'linux-x86_64-appimage'],
    };
  }
  if (assetName.endsWith('_amd64.AppImage.tar.gz')) {
    return {
      isPrimary: false,
      keys: ['linux-x86_64', 'linux-x86_64-appimage'],
    };
  }
  if (assetName.endsWith('_amd64.deb')) {
    return { isPrimary: true, keys: ['linux-x86_64-deb'] };
  }
  if (assetName.endsWith('.x86_64.rpm')) {
    return { isPrimary: true, keys: ['linux-x86_64-rpm'] };
  }
  if (assetName.includes('_x64') && assetName.endsWith('.msi')) {
    return {
      isPrimary: true,
      keys: ['windows-x86_64', 'windows-x86_64-msi'],
    };
  }
  if (assetName.includes('_x64') && assetName.endsWith('.msi.zip')) {
    return {
      isPrimary: false,
      keys: ['windows-x86_64', 'windows-x86_64-msi'],
    };
  }
  if (assetName.includes('_x64') && assetName.endsWith('-setup.exe')) {
    return { isPrimary: true, keys: ['windows-x86_64-nsis'] };
  }
  if (assetName.includes('_x64') && assetName.endsWith('.nsis.zip')) {
    return { isPrimary: false, keys: ['windows-x86_64-nsis'] };
  }

  return { isPrimary: false, keys: [] };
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
    if (line.startsWith('#') || line === '---' || line.startsWith('- ') || line.startsWith('* ')) {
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
  repo,
  expectedPubkey,
}) {
  if (typeof version !== 'string' || !version.trim() || version.includes('__VERSION__')) {
    throw new Error(`Invalid release version for latest.json: "${version}"`);
  }
  const trimmedVersion = version.trim();
  if (!SEMVER_REGEX.test(trimmedVersion)) {
    throw new Error(`Invalid SemVer release version for latest.json: "${trimmedVersion}"`);
  }
  if (tag !== undefined && tag !== '' && tag !== `v${trimmedVersion}`) {
    throw new Error(`Release tag "${tag}" does not match expected "v${trimmedVersion}".`);
  }
  if (!Array.isArray(assets) || assets.length === 0) {
    throw new Error('Release contains no assets to build latest.json.');
  }

  const assetsByName = new Map();
  for (const asset of assets) {
    if (!asset || typeof asset.name !== 'string' || !asset.name.trim()) {
      throw new Error('Release contains an asset with a missing or invalid name.');
    }
    if (assetsByName.has(asset.name)) {
      throw new Error(`Duplicate release asset name detected: "${asset.name}".`);
    }
    assetsByName.set(asset.name, asset);
  }

  const platforms = {};
  const primaryAssigned = new Set();
  const fallbackAssigned = new Set();

  const sigAssets = [];
  for (const asset of assets) {
    if (!asset.name.endsWith('.sig')) continue;
    const targetName = asset.name.slice(0, -4);
    const targetAsset = assetsByName.get(targetName);
    if (!targetAsset) {
      throw new Error(`Signature "${asset.name}" has no matching binary asset "${targetName}".`);
    }
    const { isPrimary, keys: candidateKeys } = resolvePlatformEntries(targetName);
    if (candidateKeys.length === 0) continue;
    sigAssets.push({ asset, targetName, targetAsset, isPrimary, candidateKeys });
  }

  // Always evaluate primary assets before fallback assets so resolution is order-independent.
  sigAssets.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));

  for (const { asset, targetName, targetAsset, isPrimary, candidateKeys } of sigAssets) {
    const assignedKeys = [];
    for (const key of candidateKeys) {
      if (isPrimary) {
        if (primaryAssigned.has(key)) {
          throw new Error(
            `Multiple primary assets map to platform "${key}" (conflict at "${targetName}").`,
          );
        }
        primaryAssigned.add(key);
        assignedKeys.push(key);
      } else {
        if (primaryAssigned.has(key)) {
          continue;
        }
        if (fallbackAssigned.has(key)) {
          throw new Error(
            `Multiple fallback assets map to platform "${key}" (conflict at "${targetName}").`,
          );
        }
        fallbackAssigned.add(key);
        assignedKeys.push(key);
      }
    }

    if (assignedKeys.length === 0) continue;

    const rawSignature = readSignature(signaturesByName, asset.name);
    if (!rawSignature) {
      throw new Error(`Signature asset "${asset.name}" is empty or missing.`);
    }
    const normalizedSignature = rawSignature.trim().startsWith('untrusted comment:')
      ? Buffer.from(rawSignature.trim(), 'utf8').toString('base64')
      : rawSignature.trim().replace(/\r?\n/g, '');

    if (expectedPubkey !== undefined && expectedPubkey !== '') {
      decodeBase64Strict(normalizedSignature, `signature "${asset.name}"`);
      try {
        verifyMinisignSignature({
          signatureText: normalizedSignature,
          expectedPubkeyBase64: expectedPubkey,
          expectedVersion: trimmedVersion,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Signature verification failed for "${asset.name}": ${message}`, {
          cause: error,
        });
      }
    }

    const url = normalizeDownloadUrl(targetAsset.browser_download_url, tag);
    validateDownloadUrl(url, targetName, {
      tag,
      version: trimmedVersion,
      repo,
    });

    for (const key of assignedKeys) {
      platforms[key] = { signature: normalizedSignature, url };
    }
  }

  const missingPlatforms = REQUIRED_UPDATER_PLATFORMS.filter((platform) => !platforms[platform]);
  if (missingPlatforms.length > 0) {
    throw new Error(
      `latest.json is missing required platforms: ${missingPlatforms.join(', ')}. Found: ${Object.keys(platforms).join(', ') || '(none)'}`,
    );
  }

  const manifest = {
    version: trimmedVersion,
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
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid GitHub API URL: "${url}"`);
  }
  if (
    !ALLOWED_GITHUB_API_ORIGINS.has(parsed.origin) ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    throw new Error(`Refusing to send GitHub credentials to untrusted origin: "${parsed.origin}"`);
  }

  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'librory-release-manifest-builder',
      ...options.headers,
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
  const repo = (process.env.GH_REPO || process.env.GITHUB_REPOSITORY || '').trim();
  const releaseId = process.env.RELEASE_ID;
  const version = process.env.VERSION;
  const tag = process.env.TAG;
  const tauriConfPath = process.env.TAURI_CONF_PATH || 'src-tauri/tauri.conf.json';
  const notesFile = process.env.RELEASE_NOTES_FILE;
  let notes = (process.env.RELEASE_NOTES ?? '').trim();
  if (!notes && notesFile && existsSync(notesFile)) {
    notes = extractUpdaterNotesFromMarkdown(readFileSync(notesFile, 'utf8'));
  }

  if (!token || !repo || !releaseId || !version || !tag) {
    throw new Error(
      'Missing required environment variables: GH_TOKEN, GH_REPO/GITHUB_REPOSITORY, RELEASE_ID, VERSION, TAG',
    );
  }
  if (!GITHUB_REPO_REGEX.test(repo)) {
    throw new Error(`Invalid repository identifier: "${repo}"`);
  }

  const tauriConf = JSON.parse(readFileSync(tauriConfPath, 'utf8'));
  const expectedPubkey = tauriConf?.plugins?.updater?.pubkey;
  if (typeof expectedPubkey !== 'string' || !expectedPubkey.trim()) {
    throw new Error(`Missing plugins.updater.pubkey in "${tauriConfPath}".`);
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
    repo,
    expectedPubkey: expectedPubkey.trim(),
  });

  const existingLatestAssets = assets.filter((asset) => asset.name === 'latest.json');
  for (const existingLatest of existingLatestAssets) {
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
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
