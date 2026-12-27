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

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isSafeHexColor(color: string | null | undefined): color is string {
  return typeof color === 'string' && HEX_COLOR_RE.test(color);
}

export function isSafeAssetUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  return (
    url.startsWith('asset://localhost/') ||
    url.startsWith('http://asset.localhost/') ||
    url.startsWith('https://asset.localhost/')
  );
}

export function isSafeBookProtocolUrl(
  url: string | null | undefined,
): url is string {
  if (!url) return false;
  return (
    url.startsWith('librory-book://localhost/') ||
    url.startsWith('http://librory-book.localhost/') ||
    url.startsWith('https://librory-book.localhost/')
  );
}

function hasUnsafeUrlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

function parseIpv4Octets(quad: string): [number, number, number, number] | null {
  const parts = quad.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [
    octets[0] ?? 0,
    octets[1] ?? 0,
    octets[2] ?? 0,
    octets[3] ?? 0,
  ];
}

function parseIpv4TailToWords(quad: string): [number, number] | null {
  const octets = parseIpv4Octets(quad);
  if (!octets) return null;
  const [a, b, c, d] = octets;
  return [(a << 8) | b, (c << 8) | d];
}

function isBlockedEmbeddedIpv4(hiWord: number, loWord: number): boolean {
  const first = (hiWord >> 8) & 0xff;
  const second = hiWord & 0xff;
  return (
    first === 0 ||
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    (first === 100 && second >= 64 && second <= 127) ||
    (hiWord === 0 && loWord === 0)
  );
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
  const rawHost = hostname.toLowerCase();
  if (!rawHost || rawHost.includes('..')) {
    return true;
  }

  const host = rawHost.replace(/\.+$/, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  const ipv4Octets = parseIpv4Octets(host);
  if (ipv4Octets) {
    return ipv4Octets[0] === 0 || ipv4Octets[0] === 127;
  }

  if (host.startsWith('[') && host.endsWith(']')) {
    const bare = host.slice(1, -1);
    const words = parseIpv6Hextets(bare);
    if (!words) return false;

    const w0 = words[0] ?? 0;
    const w1 = words[1] ?? 0;
    const w2 = words[2] ?? 0;
    const w3 = words[3] ?? 0;
    const w4 = words[4] ?? 0;
    const w5 = words[5] ?? 0;
    const w6 = words[6] ?? 0;
    const w7 = words[7] ?? 0;

    // Unique Local Address (fc00::/7) and Link-local (fe80::/10)
    if ((w0 & 0xfe00) === 0xfc00 || (w0 & 0xffc0) === 0xfe80) {
      return true;
    }

    const allZeroPrefix6 =
      w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0;
    const isIpv4Mapped =
      w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff;
    const isIpv4Translated =
      w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0;
    const isNat64WellKnown =
      w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0;
    const isNat64LocalUse = w0 === 0x0064 && w1 === 0xff9b && w2 === 0x0001;

    // Reject ::ffff:0:0/96 (IPv4-mapped), ::ffff:0:0:0/96 (IPv4-translated),
    // 64:ff9b::/96 (NAT64 well-known), and 64:ff9b:1::/48 (NAT64 local-use).
    if (
      isIpv4Mapped ||
      isIpv4Translated ||
      isNat64WellKnown ||
      isNat64LocalUse
    ) {
      return true;
    }

    // 6to4 (2002::/16) embedding loopback/unspecified/private IPv4
    if (w0 === 0x2002 && isBlockedEmbeddedIpv4(w1, w2)) {
      return true;
    }

    // `::` (unspecified), `::1` (loopback), and IPv4-compatible (`::a.b.c.d`)
    if (allZeroPrefix6) {
      if ((w6 === 0 && (w7 === 0 || w7 === 1)) || isBlockedEmbeddedIpv4(w6, w7)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Validates external links: strictly `http:` or `https:`, disallowing embedded credentials,
 * control/Bidi characters, localhost, `*.localhost`/`*.local`/`*.internal`, `0.0.0.0/8`,
 * `127.0.0.0/8`, and loopback/unspecified/mapped/NAT64/link-local/ULA IPv6 hosts.
 */
export function isSafeHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || hasUnsafeUrlChars(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username !== '' || parsed.password !== '') {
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
