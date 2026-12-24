const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const SAFE_ITEM_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SAFE_BOOK_PATH_RE = /^books\/([A-Za-z0-9_-]{1,80})\.(pdf|epub)$/;
const SAFE_COVER_PATH_RE = /^covers\/([A-Za-z0-9_-]{1,80})\.webp$/;
const SAFE_ITEM_PATH_RE = /^(books|sample)\/([A-Za-z0-9_-]{1,80})\.(pdf|epub)$/;
const MAX_FILENAME_STEM_CHARS = 120;
const MAX_FOLDER_DEPTH = 8;
const MAX_FOLDER_SEG_CHARS = 80;

export function isWindowsReservedName(name: string): boolean {
  return WINDOWS_RESERVED_RE.test(name.trim());
}

export function isSafeItemId(id: string): boolean {
  return SAFE_ITEM_ID_RE.test(id) && !isWindowsReservedName(id);
}

export function isSafeStoredBookPath(path: string | null | undefined): path is string {
  if (!path) return false;
  const match = SAFE_BOOK_PATH_RE.exec(path);
  if (!match) return false;
  return !isWindowsReservedName(match[1] ?? '');
}

export function isSafeStoredCoverPath(path: string | null | undefined): path is string {
  if (!path) return false;
  const match = SAFE_COVER_PATH_RE.exec(path);
  if (!match) return false;
  return !isWindowsReservedName(match[1] ?? '');
}

export function isSafeItemFilePath(path: string | null | undefined): path is string {
  if (!path) return false;
  const match = SAFE_ITEM_PATH_RE.exec(path);
  if (!match) return false;
  return !isWindowsReservedName(match[2] ?? '');
}

export function isSafeAssetUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  return (
    url.startsWith('asset://') ||
    url.startsWith('http://asset.localhost/') ||
    url.startsWith('https://asset.localhost/')
  );
}

export function isSafeBookProtocolUrl(
  url: string | null | undefined,
): url is string {
  if (!url) return false;
  return (
    url.startsWith('librory-book://') ||
    url.startsWith('http://librory-book.localhost/') ||
    url.startsWith('https://librory-book.localhost/')
  );
}

function parseIpv4TailToWords(quad: string): [number, number] | null {
  const parts = quad.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  return [(a << 8) | b, (c << 8) | d];
}

function parseIpv6Hextets(hostWithoutBrackets: string): number[] | null {
  if (!hostWithoutBrackets.includes(':')) return null;
  const doubleColonParts = hostWithoutBrackets.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (raw: string, allowIpv4Tail: boolean): number[] | null => {
    if (!raw) return [];
    const tokens = raw.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i] ?? '';
      if (allowIpv4Tail && i === tokens.length - 1 && tok.includes('.')) {
        const words = parseIpv4TailToWords(tok);
        if (!words) return null;
        out.push(words[0], words[1]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const words = parseSegmentList(doubleColonParts[0] ?? '', true);
    return words && words.length === 8 ? words : null;
  }

  const left = parseSegmentList(doubleColonParts[0] ?? '', false);
  const right = parseSegmentList(doubleColonParts[1] ?? '', true);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isLoopbackOrUnspecifiedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    /^127\./.test(host)
  ) {
    return true;
  }

  if (host.startsWith('[') && host.endsWith(']')) {
    const bare = host.slice(1, -1);
    const words = parseIpv6Hextets(bare);
    if (!words) return false;

    const allZeroPrefix6 =
      words[0] === 0 &&
      words[1] === 0 &&
      words[2] === 0 &&
      words[3] === 0 &&
      words[4] === 0 &&
      words[5] === 0;
    const isIpv4Mapped =
      words[0] === 0 &&
      words[1] === 0 &&
      words[2] === 0 &&
      words[3] === 0 &&
      words[4] === 0 &&
      words[5] === 0xffff;

    // `::` (unspecified) and `::1` (loopback)
    if (allZeroPrefix6 && words[6] === 0 && (words[7] === 0 || words[7] === 1)) {
      return true;
    }

    // IPv4-mapped (`::ffff:127.x.x.x`, `::ffff:0.0.0.0`) or IPv4-compatible (`::127.x.x.x`, `::0.0.0.0`)
    if (allZeroPrefix6 || isIpv4Mapped) {
      const hiWord = words[6] ?? 0;
      const loWord = words[7] ?? 0;
      const firstOctet = (hiWord >> 8) & 0xff;
      if (firstOctet === 127 || (hiWord === 0 && loWord === 0)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Validates external links: strictly `http:` or `https:`, disallowing control characters,
 * localhost, `*.localhost` (including `ipc.localhost`/`asset.localhost`), and loopback IPs.
 */
export function isSafeHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (isLoopbackOrUnspecifiedHost(parsed.hostname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  'ref_src',
  'igshid',
]);

/**
 * Normalizes an article `source_url` for storage and duplicate detection:
 * validates `http(s)`, strips fragments, removes tracking query parameters,
 * and trims trailing slashes on non-root paths. Returns `null` if invalid.
 */
export function normalizeArticleUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!isSafeHttpUrl(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';

    const keysToDelete: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      parsed.searchParams.delete(key);
    }

    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      const stripped = parsed.pathname.replace(/\/+$/, '');
      parsed.pathname = stripped || '/';
    }

    const normalized = parsed.toString();
    return normalized.length <= 2048 ? normalized : null;
  } catch {
    return null;
  }
}

/**
 * Extracts a clean display hostname (without leading `www.`) from an `http(s)` URL.
 */
export function getDisplayDomain(rawUrl: string | null | undefined): string {
  if (!rawUrl || !isSafeHttpUrl(rawUrl)) return '';
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase();
    return host.startsWith('www.') ? host.slice(4) : host;
  } catch {
    return '';
  }
}

/**
 * Linear O(N) trimmer for leading/trailing dots and whitespace (avoids regex backtracking).
 */
export function trimDotsAndSpaces(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end) {
    const ch = value.charCodeAt(start);
    if (ch === 46 || ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      start += 1;
    } else {
      break;
    }
  }
  while (end > start) {
    const ch = value.charCodeAt(end - 1);
    if (ch === 46 || ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      end -= 1;
    } else {
      break;
    }
  }
  return value.slice(start, end);
}

/**
 * Safely encodes a YAML double-quoted scalar, neutralizing standalone CR, Unicode line
 * separators (NEL/LS/PS), and C0/C1 control characters to prevent frontmatter breakout.
 */
export function escapeYamlString(value: string): string {
  const cleaned = value
    .replace(/[\r\n\u0085\u2028\u2029]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
  return `"${cleaned}"`;
}

/**
 * Produces a safe `.md` filename compatible with Windows (blocking reserved DOS device names)
 * and Obsidian vaults in O(N) time.
 */
export function sanitizeNoteFilename(title: string): string {
  const trimmed = title.trim();
  const withoutExt = trimmed.toLowerCase().endsWith('.md')
    ? trimmed.slice(0, -3)
    : trimmed;
  const cleaned = withoutExt
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ');
  const stripped = trimDotsAndSpaces(
    trimDotsAndSpaces(cleaned).slice(0, MAX_FILENAME_STEM_CHARS),
  );

  if (!stripped) {
    return 'Nota sin titulo.md';
  }
  if (isWindowsReservedName(stripped)) {
    return `_${stripped}.md`;
  }
  return `${stripped}.md`;
}

/**
 * Normalizes a relative Obsidian folder path, rejecting traversal and Windows reserved names.
 */
export function sanitizeNoteFolder(folder: string): string {
  const out: string[] = [];
  for (const rawSeg of folder.split(/[\\/]/)) {
    const cleaned = rawSeg
      .replace(/[<>:"|?*\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ');
    const seg = trimDotsAndSpaces(
      trimDotsAndSpaces(cleaned).slice(0, MAX_FOLDER_SEG_CHARS),
    );
    if (!seg || seg === '.' || seg === '..') {
      continue;
    }
    out.push(isWindowsReservedName(seg) ? `_${seg}` : seg);
    if (out.length >= MAX_FOLDER_DEPTH) {
      break;
    }
  }
  return out.join('/');
}

export function cleanMetadataString(
  raw: string | null | undefined,
  maxLength: number,
): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
  return cleaned || null;
}
