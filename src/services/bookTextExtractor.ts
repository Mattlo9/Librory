import { strFromU8 } from 'fflate';
import { normalizeZipLookupKey, safeUnzipEpubAsync } from '@/lib/safeZip';
import type { BookContentSectionInput } from '@/types/domain';

export const MAX_INDEX_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_INDEX_SECTIONS = 2_000;
export const MAX_SECTION_CHARS = 65_536;
export const MAX_BOOK_CHARS = 12_000_000;

const EPUB_YIELD_INTERVAL = 8;

const SKIP_SUBTREE_TAGS = new Set([
  'script',
  'style',
  'head',
  'title',
  'noscript',
  'svg',
  'template',
]);

const BLOCK_BREAK_TAGS = new Set([
  'p',
  'div',
  'li',
  'tr',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'section',
  'article',
  'aside',
  'header',
  'footer',
  'main',
  'nav',
  'dt',
  'dd',
  'figcaption',
  'figure',
  'pre',
  'caption',
  'table',
]);

const INLINE_SPACE_TAGS = new Set(['td', 'th']);

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  times: '×',
  middot: '·',
  bull: '•',
  sect: '§',
  iquest: '¿',
  iexcl: '¡',
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  uuml: 'ü',
  Aacute: 'Á',
  Eacute: 'É',
  Iacute: 'Í',
  Oacute: 'Ó',
  Uacute: 'Ú',
  Ntilde: 'Ñ',
  Uuml: 'Ü',
  ccedil: 'ç',
  Ccedil: 'Ç',
};

export interface ExtractBookTextOptions {
  signal?: AbortSignal;
  onProgress?: (current: number, total: number) => void;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Indexación cancelada', 'AbortError');
  }
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function stripForbiddenSearchChars(text: string): string {
  if (
    !text.includes('\0') &&
    !text.includes('\uE000') &&
    !text.includes('\uE001')
  ) {
    return text;
  }
  return text.replace(/[\0\uE000\uE001]/g, '');
}

function decodeEntity(raw: string): string {
  if (raw.startsWith('#x') || raw.startsWith('#X')) {
    const code = Number.parseInt(raw.slice(2), 16);
    if (
      Number.isInteger(code) &&
      code > 0 &&
      code <= 0x10ffff &&
      (code < 0xd800 || code > 0xdfff) &&
      code !== 0xe000 &&
      code !== 0xe001
    ) {
      return String.fromCodePoint(code);
    }
    return '';
  }
  if (raw.startsWith('#')) {
    const code = Number.parseInt(raw.slice(1), 10);
    if (
      Number.isInteger(code) &&
      code > 0 &&
      code <= 0x10ffff &&
      (code < 0xd800 || code > 0xdfff) &&
      code !== 0xe000 &&
      code !== 0xe001
    ) {
      return String.fromCodePoint(code);
    }
    return '';
  }
  return Object.hasOwn(NAMED_HTML_ENTITIES, raw)
    ? NAMED_HTML_ENTITIES[raw]!
    : `&${raw};`;
}

function decodeHtmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  let out = '';
  let i = 0;
  const len = text.length;

  while (i < len) {
    const amp = text.indexOf('&', i);
    if (amp === -1) {
      out += text.slice(i);
      break;
    }
    if (amp > i) {
      out += text.slice(i, amp);
    }
    const semi = text.indexOf(';', amp + 1);
    if (semi !== -1 && semi - amp <= 12) {
      const entityName = text.slice(amp + 1, semi);
      out += decodeEntity(entityName);
      i = semi + 1;
    } else {
      out += '&';
      i = amp + 1;
    }
  }

  return out;
}

/**
 * Strips HTML/XHTML markup to clean readable plain text using an O(N) linear scanner.
 */
export function stripMarkupToPlainText(markup: string): string {
  const len = markup.length;
  if (len === 0) return '';

  const chunks: string[] = [];
  let skipTag: string | null = null;
  let i = 0;

  while (i < len) {
    const lt = markup.indexOf('<', i);
    if (lt === -1) {
      if (!skipTag) {
        chunks.push(markup.slice(i));
      }
      break;
    }

    if (lt > i && !skipTag) {
      chunks.push(markup.slice(i, lt));
    }

    if (markup.startsWith('<!--', lt)) {
      const commentEnd = markup.indexOf('-->', lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    if (markup.startsWith('<![CDATA[', lt)) {
      const cdataEnd = markup.indexOf(']]>', lt + 9);
      if (cdataEnd === -1) {
        if (!skipTag) chunks.push(markup.slice(lt + 9));
        break;
      }
      if (!skipTag) chunks.push(markup.slice(lt + 9, cdataEnd));
      i = cdataEnd + 3;
      continue;
    }

    // Advance cleanly past '>' while honoring quoted attribute values.
    let j = lt + 1;
    let quote: string | null = null;
    while (j < len) {
      const ch = markup[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    if (j >= len) break;

    const rawTag = markup.slice(lt + 1, j).trim();
    i = j + 1;

    if (!rawTag || rawTag.startsWith('!') || rawTag.startsWith('?')) {
      continue;
    }

    const isClosing = rawTag.startsWith('/');
    const isSelfClosing = !isClosing && rawTag.endsWith('/');
    const body = isClosing ? rawTag.slice(1).trim() : rawTag;
    let nameEnd = 0;
    while (nameEnd < body.length) {
      const code = body.charCodeAt(nameEnd);
      const isAlphaNum =
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        (code >= 48 && code <= 57) ||
        code === 58; // ':'
      if (!isAlphaNum) break;
      nameEnd += 1;
    }
    if (nameEnd === 0) continue;

    const fullName = body.slice(0, nameEnd).toLowerCase();
    const colonIdx = fullName.indexOf(':');
    const tagName = colonIdx >= 0 ? fullName.slice(colonIdx + 1) : fullName;

    if (skipTag) {
      if (isClosing && tagName === skipTag) {
        skipTag = null;
      }
      continue;
    }

    if (!isClosing && !isSelfClosing && SKIP_SUBTREE_TAGS.has(tagName)) {
      skipTag = tagName;
      continue;
    }

    if (BLOCK_BREAK_TAGS.has(tagName)) {
      chunks.push('\n');
    } else if (INLINE_SPACE_TAGS.has(tagName)) {
      chunks.push(' ');
    }
  }

  const decoded = stripForbiddenSearchChars(decodeHtmlEntities(chunks.join('')));
  return decoded
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const LOWER_END_HYPHEN_RE = /[a-záéíóúüñàèìòùâêîôû]-$/;
const LOWER_START_RE = /^[a-záéíóúüñàèìòùâêîôû]/;

/**
 * Joins PDF.js `getTextContent().items` into clean prose, handling line breaks
 * and lowercase hyphenated word wraps without glueing neighboring tokens.
 */
export function joinPdfTextItems(
  items: ReadonlyArray<{ str?: string; hasEOL?: boolean }>,
): string {
  const lines: string[] = [];
  let currentLine = '';

  for (const item of items) {
    const piece = typeof item.str === 'string' ? item.str : '';
    if (piece) {
      const cleaned = piece.replace(/[\0\uE000\uE001\r\n]+/g, ' ');
      if (cleaned) {
        if (
          currentLine.length > 0 &&
          !currentLine.endsWith(' ') &&
          !cleaned.startsWith(' ')
        ) {
          currentLine += ' ';
        }
        currentLine += cleaned;
      }
    }
    if (item.hasEOL) {
      const trimmedLine = currentLine.trim();
      if (trimmedLine) {
        lines.push(trimmedLine);
      }
      currentLine = '';
    }
  }

  const trailing = currentLine.trim();
  if (trailing) {
    lines.push(trailing);
  }

  if (lines.length === 0) return '';

  let merged = lines[0]!;
  for (let idx = 1; idx < lines.length; idx += 1) {
    const next = lines[idx]!;
    if (LOWER_END_HYPHEN_RE.test(merged) && LOWER_START_RE.test(next)) {
      merged = merged.slice(0, -1) + next;
    } else {
      merged = `${merged}\n${next}`;
    }
  }

  return stripForbiddenSearchChars(merged)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function resolveRelativeZipPath(baseFilePath: string, href: string): string {
  let cleanHref = (href.split('#')[0] ?? href).split('?')[0] ?? href;
  try {
    cleanHref = decodeURIComponent(cleanHref);
  } catch {
    // Mantener cadena original si hay secuencias % malformadas.
  }

  const normalizedBase = baseFilePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lastSlash = normalizedBase.lastIndexOf('/');
  const stack =
    lastSlash >= 0
      ? normalizedBase.slice(0, lastSlash).split('/').filter(Boolean)
      : [];

  for (const seg of cleanHref.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      stack.pop();
    } else {
      stack.push(seg);
    }
  }

  return stack.join('/');
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const len = attrText.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(attrText[i]!)) i += 1;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrText[i]!)) i += 1;
    const rawName = attrText.slice(nameStart, i).toLowerCase();
    if (!rawName) {
      i += 1;
      continue;
    }
    const colon = rawName.indexOf(':');
    const name = colon >= 0 ? rawName.slice(colon + 1) : rawName;

    while (i < len && /\s/.test(attrText[i]!)) i += 1;
    if (attrText[i] !== '=') {
      attrs[name] = '';
      continue;
    }
    i += 1;
    while (i < len && /\s/.test(attrText[i]!)) i += 1;

    const quote = attrText[i];
    if (quote === '"' || quote === "'") {
      i += 1;
      const valStart = i;
      const valEnd = attrText.indexOf(quote, valStart);
      if (valEnd === -1) {
        attrs[name] = decodeHtmlEntities(attrText.slice(valStart));
        break;
      }
      attrs[name] = decodeHtmlEntities(attrText.slice(valStart, valEnd));
      i = valEnd + 1;
    } else {
      const valStart = i;
      while (i < len && !/[\s>]/.test(attrText[i]!)) i += 1;
      attrs[name] = decodeHtmlEntities(attrText.slice(valStart, i));
    }
  }

  return attrs;
}

function collectXmlTags(
  xml: string,
  targetLocalNames: ReadonlySet<string>,
): Array<{ name: string; attrs: Record<string, string> }> {
  const results: Array<{ name: string; attrs: Record<string, string> }> = [];
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    let j = lt + 1;
    let quote: string | null = null;
    while (j < len) {
      const ch = xml[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    if (j >= len) break;

    const raw = xml.slice(lt + 1, j).trim();
    i = j + 1;
    if (!raw || raw.startsWith('/') || raw.startsWith('!') || raw.startsWith('?')) {
      continue;
    }

    const stripped = raw.endsWith('/') ? raw.slice(0, -1) : raw;
    let nameEnd = 0;
    while (nameEnd < stripped.length && !/\s/.test(stripped[nameEnd]!)) {
      nameEnd += 1;
    }
    const fullName = stripped.slice(0, nameEnd).toLowerCase();
    const colon = fullName.indexOf(':');
    const localName = colon >= 0 ? fullName.slice(colon + 1) : fullName;
    if (!targetLocalNames.has(localName)) continue;

    results.push({
      name: localName,
      attrs: parseAttributes(stripped.slice(nameEnd)),
    });
  }

  return results;
}

function parseNcxTocTitles(
  ncxXml: string,
  ncxPath: string,
  titleByNormPath: Map<string, string>,
): void {
  const lower = ncxXml.toLowerCase();
  let cursor = 0;
  let count = 0;

  while (count < 4_000) {
    const navIdx = lower.indexOf('<navpoint', cursor);
    if (navIdx === -1) break;
    const afterPrefix = lower.charCodeAt(navIdx + 9);
    if (
      !Number.isNaN(afterPrefix) &&
      afterPrefix !== 32 &&
      afterPrefix !== 9 &&
      afterPrefix !== 10 &&
      afterPrefix !== 13 &&
      afterPrefix !== 62 &&
      afterPrefix !== 47
    ) {
      cursor = navIdx + 9;
      continue;
    }

    const navOpenEnd = ncxXml.indexOf('>', navIdx);
    if (navOpenEnd === -1) break;
    count += 1;

    const nextOpen = lower.indexOf('<navpoint', navOpenEnd + 1);
    const nextClose = lower.indexOf('</navpoint', navOpenEnd + 1);
    let ownEnd = ncxXml.length;
    if (nextOpen !== -1 && nextOpen < ownEnd) ownEnd = nextOpen;
    if (nextClose !== -1 && nextClose < ownEnd) ownEnd = nextClose;

    const textTagIdx = lower.indexOf('<text', navOpenEnd + 1);
    let rawLabel = '';
    if (textTagIdx !== -1 && textTagIdx < ownEnd) {
      const textOpenEnd = ncxXml.indexOf('>', textTagIdx);
      if (textOpenEnd !== -1 && textOpenEnd < ownEnd) {
        const textCloseIdx = lower.indexOf('</text>', textOpenEnd + 1);
        if (textCloseIdx !== -1 && textCloseIdx < ownEnd) {
          rawLabel = stripMarkupToPlainText(
            ncxXml.slice(textOpenEnd + 1, textCloseIdx),
          );
        }
      }
    }

    let src = '';
    const contentIdx = lower.indexOf('<content', navOpenEnd + 1);
    if (contentIdx !== -1 && contentIdx < ownEnd) {
      const contentEnd = ncxXml.indexOf('>', contentIdx);
      if (contentEnd !== -1 && contentEnd < ownEnd) {
        const attrs = parseAttributes(ncxXml.slice(contentIdx, contentEnd + 1));
        src = attrs.src ?? '';
      }
    }

    cursor = Math.max(cursor + 1, ownEnd);
    if (!rawLabel || !src) continue;
    const norm = normalizeZipLookupKey(resolveRelativeZipPath(ncxPath, src));
    if (!titleByNormPath.has(norm)) {
      titleByNormPath.set(norm, rawLabel.slice(0, 180));
    }
  }
}

function parseNavTocTitles(
  navHtml: string,
  navPath: string,
  titleByNormPath: Map<string, string>,
): void {
  const anchorRe = /<a\b([^>]*)>([\s\S]{1,300}?)<\/a>/gi;
  let count = 0;
  while (count < 4_000) {
    const match = anchorRe.exec(navHtml);
    if (match === null) break;
    count += 1;
    const attrs = parseAttributes(match[1] ?? '');
    if (!attrs.href) continue;
    const label = stripMarkupToPlainText(match[2] ?? '').replace(/\s+/g, ' ').trim();
    if (!label) continue;
    const norm = normalizeZipLookupKey(resolveRelativeZipPath(navPath, attrs.href));
    if (!titleByNormPath.has(norm)) {
      titleByNormPath.set(norm, label.slice(0, 180));
    }
  }
}

function extractHeadingTitle(markup: string, fallback: string): string {
  const headSlice = markup.slice(0, 8192);
  const headingMatch =
    /<h1\b[^>]*>([\s\S]{1,300}?)<\/h1>/i.exec(headSlice) ??
    /<h2\b[^>]*>([\s\S]{1,300}?)<\/h2>/i.exec(headSlice) ??
    /<title\b[^>]*>([\s\S]{1,300}?)<\/title>/i.exec(headSlice);
  if (headingMatch?.[1]) {
    const clean = stripMarkupToPlainText(headingMatch[1])
      .replace(/\s+/g, ' ')
      .trim();
    if (clean) return clean.slice(0, 180);
  }
  return fallback;
}

function isTextExtractableEpubEntry(normalizedPath: string): boolean {
  if (normalizedPath === 'meta-inf/container.xml') return true;
  const dotIdx = normalizedPath.lastIndexOf('.');
  if (dotIdx === -1) return false;
  const ext = normalizedPath.slice(dotIdx);
  return (
    ext === '.opf' ||
    ext === '.ncx' ||
    ext === '.xml' ||
    ext === '.xhtml' ||
    ext === '.html' ||
    ext === '.htm'
  );
}

/**
 * Extracts bounded plain-text chapter sections from an EPUB archive without touching DOM APIs.
 * Section `page_number` is 1-based spine index (`chapterIndex + 1`) to match `EpubReaderView`.
 */
export async function extractEpubTextSections(
  epubBytes: Uint8Array,
  options?: ExtractBookTextOptions,
): Promise<BookContentSectionInput[]> {
  throwIfAborted(options?.signal);
  const filesByNormalized = await safeUnzipEpubAsync(epubBytes, {
    filterNormalizedPath: isTextExtractableEpubEntry,
  });
  throwIfAborted(options?.signal);

  const getFile = (path: string): Uint8Array | undefined =>
    filesByNormalized.get(normalizeZipLookupKey(path));

  let opfPath: string | null = null;
  const containerBytes = getFile('META-INF/container.xml');
  if (containerBytes) {
    const containerXml = strFromU8(containerBytes);
    const rootfiles = collectXmlTags(containerXml, new Set(['rootfile']));
    for (const tag of rootfiles) {
      if (tag.attrs['full-path']) {
        opfPath = tag.attrs['full-path'];
        break;
      }
    }
  }

  if (!opfPath) {
    for (const key of filesByNormalized.keys()) {
      if (key.endsWith('.opf')) {
        opfPath = key;
        break;
      }
    }
  }
  if (!opfPath) {
    throw new Error('El archivo EPUB no contiene un paquete OPF legible.');
  }

  const opfBytes = getFile(opfPath);
  if (!opfBytes) {
    throw new Error('No se encontró el archivo OPF dentro del EPUB.');
  }
  const opfXml = strFromU8(opfBytes);

  const manifestById = new Map<
    string,
    { zipPath: string; mediaType: string; properties: string }
  >();
  const spineIds: string[] = [];
  let tocId = '';

  const tags = collectXmlTags(opfXml, new Set(['item', 'spine', 'itemref']));
  for (const tag of tags) {
    if (tag.name === 'item' && tag.attrs.id && tag.attrs.href) {
      manifestById.set(tag.attrs.id, {
        zipPath: resolveRelativeZipPath(opfPath, tag.attrs.href),
        mediaType: (tag.attrs['media-type'] ?? '').toLowerCase(),
        properties: tag.attrs.properties ?? '',
      });
    } else if (tag.name === 'spine') {
      if (tag.attrs.toc) {
        tocId = tag.attrs.toc;
      }
    } else if (tag.name === 'itemref' && tag.attrs.idref) {
      if (tag.attrs.linear !== 'no' && spineIds.length < MAX_INDEX_SECTIONS) {
        spineIds.push(tag.attrs.idref);
      }
    }
  }

  const chapterPaths: string[] = [];
  for (const idref of spineIds) {
    const entry = manifestById.get(idref);
    if (!entry) continue;
    const lowerPath = entry.zipPath.toLowerCase();
    const isHtml =
      entry.mediaType.includes('html') ||
      entry.mediaType.includes('xml') ||
      lowerPath.endsWith('.xhtml') ||
      lowerPath.endsWith('.html') ||
      lowerPath.endsWith('.htm');
    if (isHtml) {
      chapterPaths.push(entry.zipPath);
    }
  }

  if (chapterPaths.length === 0) {
    for (const entry of manifestById.values()) {
      const lower = entry.zipPath.toLowerCase();
      if (
        lower.endsWith('.xhtml') ||
        lower.endsWith('.html') ||
        lower.endsWith('.htm')
      ) {
        chapterPaths.push(entry.zipPath);
        if (chapterPaths.length >= MAX_INDEX_SECTIONS) break;
      }
    }
  }

  const titleByNormPath = new Map<string, string>();
  for (const entry of manifestById.values()) {
    const propTokens = entry.properties.split(/\s+/);
    if (propTokens.includes('nav')) {
      const navBytes = getFile(entry.zipPath);
      if (navBytes) {
        parseNavTocTitles(strFromU8(navBytes), entry.zipPath, titleByNormPath);
      }
    }
  }

  const ncxEntry =
    (tocId ? manifestById.get(tocId) : undefined) ??
    Array.from(manifestById.values()).find((e) =>
      e.mediaType.includes('dtbncx'),
    );
  if (ncxEntry) {
    const ncxBytes = getFile(ncxEntry.zipPath);
    if (ncxBytes) {
      parseNcxTocTitles(strFromU8(ncxBytes), ncxEntry.zipPath, titleByNormPath);
    }
  }

  const sections: BookContentSectionInput[] = [];
  const total = chapterPaths.length;
  let totalChars = 0;

  for (let idx = 0; idx < total; idx += 1) {
    throwIfAborted(options?.signal);
    const zipPath = chapterPaths[idx]!;
    const pageNumber = idx + 1;
    options?.onProgress?.(pageNumber, total);

    const chapterBytes = getFile(zipPath);
    if (!chapterBytes) continue;

    const markup = strFromU8(chapterBytes);
    const text = stripMarkupToPlainText(markup);
    if (text) {
      const bounded = text.slice(0, MAX_SECTION_CHARS).trim();
      if (bounded) {
        if (totalChars + bounded.length > MAX_BOOK_CHARS) {
          break;
        }
        totalChars += bounded.length;
        const normPath = normalizeZipLookupKey(zipPath);
        const tocTitle = titleByNormPath.get(normPath);
        const sectionTitle =
          tocTitle ?? extractHeadingTitle(markup, `Capítulo ${pageNumber}`);
        sections.push({
          page_number: pageNumber,
          section_title: sectionTitle,
          content: bounded,
        });
      }
    }

    if (idx % EPUB_YIELD_INTERVAL === EPUB_YIELD_INTERVAL - 1) {
      await yieldToMainThread();
    }
  }

  return sections;
}
