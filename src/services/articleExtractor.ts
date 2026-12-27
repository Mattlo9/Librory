import { Readability } from '@mozilla/readability';
import { cleanMetadataString, isSafeHttpUrl, normalizeArticleUrl } from '@/lib/validation';
import type { WebArticleTocEntry } from '@/types/domain';

const MAX_SANITIZE_DEPTH = 64;
const MAX_SANITIZE_NODES = 50_000;
const MAX_MANUAL_ARTICLE_CHARS = 4 * 1024 * 1024;
const MAX_EMBEDDED_IMAGES = 24;
const MAX_TOC_ENTRIES = 200;
const WORDS_PER_MINUTE = 220;

const ALLOWED_ARTICLE_TAGS = new Set([
  'p',
  'div',
  'span',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'code',
  'em',
  'strong',
  'i',
  'b',
  'u',
  's',
  'del',
  'ins',
  'sub',
  'sup',
  'small',
  'mark',
  'abbr',
  'cite',
  'q',
  'dfn',
  'kbd',
  'samp',
  'var',
  'time',
  'ruby',
  'rt',
  'rp',
  'bdi',
  'bdo',
  'wbr',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'colgroup',
  'col',
  'figure',
  'figcaption',
  'section',
  'article',
  'aside',
  'address',
  'img',
  'a',
]);

const VOID_XHTML_TAGS = new Set(['br', 'hr', 'img', 'col', 'wbr']);

const DROP_SUBTREE_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'fieldset',
  'option',
  'optgroup',
  'base',
  'meta',
  'link',
  'head',
  'title',
  'audio',
  'video',
  'source',
  'track',
  'canvas',
  'dialog',
  'marquee',
  'portal',
  'frame',
  'frameset',
  'svg',
  'math',
  'annotation-xml',
  'xmp',
  'noembed',
  'noframes',
  'plaintext',
  'nav',
]);

const HTML_DETECT_RE =
  /<\s*(p|div|article|main|section|h[1-6]|br|ul|ol|li|blockquote|pre|figure|table|html|body)\b/i;

export interface ExtractedWebArticle {
  title: string;
  author: string;
  siteName: string;
  sourceUrl: string | null;
  publishedAt: string | null;
  language: string;
  excerpt: string;
  wordCount: number;
  readingMinutes: number;
  leadImageUrl: string | null;
  bodyXhtml: string;
  imageUrls: string[];
  tocEntries: WebArticleTocEntry[];
}

function escapeXmlText(raw: string): string {
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlAttr(raw: string): string {
  return escapeXmlText(raw)
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getMetaContent(doc: Document, selectors: string[]): string | null {
  for (const selector of selectors) {
    const el = doc.querySelector(selector);
    const value = el?.getAttribute('content')?.trim();
    if (value) return value;
  }
  return null;
}

function resolveSafeRasterUrl(
  raw: string | null | undefined,
  baseUrl: string | null,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /^data:/i.test(trimmed) || /^blob:/i.test(trimmed)) {
    return null;
  }

  let resolved = trimmed;
  if (baseUrl) {
    try {
      resolved = new URL(trimmed, baseUrl).toString();
    } catch {
      return null;
    }
  } else if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }

  if (!isSafeHttpUrl(resolved)) {
    return null;
  }

  try {
    const pathLower = new URL(resolved).pathname.toLowerCase();
    if (pathLower.endsWith('.svg') || pathLower.endsWith('.svgz')) {
      return null;
    }
  } catch {
    return null;
  }

  return resolved;
}

function resolveSafeLinkUrl(
  raw: string | null | undefined,
  baseUrl: string | null,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  let resolved = trimmed;
  if (baseUrl) {
    try {
      resolved = new URL(trimmed, baseUrl).toString();
    } catch {
      return null;
    }
  }
  return isSafeHttpUrl(resolved) ? resolved : null;
}

function pickFirstSrcsetCandidate(srcset: string | null): string | null {
  if (!srcset) return null;
  const firstEntry = srcset.split(',')[0]?.trim();
  if (!firstEntry) return null;
  const urlToken = firstEntry.split(/\s+/)[0]?.trim();
  return urlToken || null;
}

function promoteLazyImages(doc: Document): void {
  const images = doc.querySelectorAll('img');
  for (const img of Array.from(images)) {
    const currentSrc = img.getAttribute('src')?.trim() ?? '';
    const isPlaceholder =
      !currentSrc || /^data:image\/(svg\+xml|gif)/i.test(currentSrc);
    if (!isPlaceholder) continue;

    const candidate =
      img.getAttribute('data-src') ??
      img.getAttribute('data-lazy-src') ??
      img.getAttribute('data-original') ??
      img.getAttribute('data-orig-file') ??
      pickFirstSrcsetCandidate(img.getAttribute('data-srcset')) ??
      pickFirstSrcsetCandidate(img.getAttribute('srcset'));

    if (candidate?.trim()) {
      img.setAttribute('src', candidate.trim());
    }
  }
}

function isTinyTrackingPixel(el: Element): boolean {
  const w = Number.parseInt(el.getAttribute('width') ?? '', 10);
  const h = Number.parseInt(el.getAttribute('height') ?? '', 10);
  return (Number.isFinite(w) && w > 0 && w <= 2) || (Number.isFinite(h) && h > 0 && h <= 2);
}

function sanitizePositiveIntAttr(raw: string | null, max: number): string | null {
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > max) return null;
  return String(parsed);
}

function formatPublishedDate(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const isoDateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (isoDateMatch?.[1]) {
    return isoDateMatch[1];
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return cleanMetadataString(trimmed, 40);
}

function normalizeForHeadingCompare(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function buildExcerpt(text: string, fallback: string | null): string {
  const cleanFallback = cleanMetadataString(fallback, 260);
  const normalized = text.replace(/\s+/g, ' ').trim();
  const source =
    cleanFallback && cleanFallback.length >= 40 ? cleanFallback : normalized;
  if (source.length <= 260) return source;
  const sliced = source.slice(0, 257);
  const lastSpace = sliced.lastIndexOf(' ');
  const trimmed = lastSpace > 180 ? sliced.slice(0, lastSpace) : sliced;
  return `${trimmed.trimEnd()}…`;
}

function sanitizeLanguage(raw: string | null | undefined): string {
  if (!raw) return 'es';
  const clean = raw.trim().replace(/[^A-Za-z0-9-]/g, '').slice(0, 16);
  return clean.length >= 2 ? clean : 'es';
}

function appendSerializedNodeToXhtml(node: Node, out: string[]): void {
  if (node.nodeType === 3 /* TEXT_NODE */) {
    out.push(escapeXmlText(node.nodeValue ?? ''));
    return;
  }
  if (node.nodeType !== 1 /* ELEMENT_NODE */) {
    return;
  }

  const el = node as Element;
  const tag = el.localName.toLowerCase();
  out.push('<', tag);
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes[i];
    if (!attr) continue;
    out.push(' ', attr.name, '="', escapeXmlAttr(attr.value), '"');
  }

  if (VOID_XHTML_TAGS.has(tag)) {
    out.push('/>');
    return;
  }

  out.push('>');
  for (let i = 0; i < el.childNodes.length; i += 1) {
    const child = el.childNodes[i];
    if (child) {
      appendSerializedNodeToXhtml(child, out);
    }
  }
  out.push('</', tag, '>');
}

export function serializeNodeToXhtml(node: Node): string {
  const parts: string[] = [];
  appendSerializedNodeToXhtml(node, parts);
  return parts.join('');
}

interface SanitizeArticleResult {
  bodyXhtml: string;
  plainText: string;
  imageUrls: string[];
  tocEntries: WebArticleTocEntry[];
}

function sanitizeArticleFragment(
  sourceRoot: Node,
  articleTitle: string,
  baseUrl: string | null,
  ownerDocument: Document,
): SanitizeArticleResult {
  const outputContainer = ownerDocument.createElement('div');
  const imageUrls: string[] = [];
  const imageIndexByUrl = new Map<string, number>();
  const tocEntries: WebArticleTocEntry[] = [];
  const normalizedTitle = normalizeForHeadingCompare(articleTitle);

  let emittedNodes = 0;
  let skippedDuplicateH1 = false;
  let sawSubstantialContent = false;

  const walk = (sourceNode: Node, targetParent: Node, depth: number): void => {
    if (depth > MAX_SANITIZE_DEPTH || emittedNodes >= MAX_SANITIZE_NODES) {
      return;
    }

    if (sourceNode.nodeType === 3 /* TEXT_NODE */) {
      const value = sourceNode.nodeValue;
      if (value) {
        if (!sawSubstantialContent && value.trim().length > 0) {
          sawSubstantialContent = true;
        }
        emittedNodes += 1;
        targetParent.appendChild(ownerDocument.createTextNode(value));
      }
      return;
    }

    if (sourceNode.nodeType !== 1 /* ELEMENT_NODE */) {
      return;
    }

    const sourceEl = sourceNode as Element;
    const localTag = sourceEl.localName.toLowerCase();

    if (DROP_SUBTREE_TAGS.has(localTag)) {
      return;
    }

    if (!ALLOWED_ARTICLE_TAGS.has(localTag)) {
      for (let i = 0; i < sourceEl.childNodes.length; i += 1) {
        const child = sourceEl.childNodes[i];
        if (child) walk(child, targetParent, depth + 1);
      }
      return;
    }

    if (localTag === 'h1' && !skippedDuplicateH1 && !sawSubstantialContent) {
      const headingNorm = normalizeForHeadingCompare(sourceEl.textContent ?? '');
      if (headingNorm && headingNorm === normalizedTitle) {
        skippedDuplicateH1 = true;
        return;
      }
    }

    if (localTag === 'img') {
      if (isTinyTrackingPixel(sourceEl)) return;
      const rawSrc =
        sourceEl.getAttribute('src') ??
        sourceEl.getAttribute('data-src') ??
        pickFirstSrcsetCandidate(sourceEl.getAttribute('srcset'));
      const resolved = resolveSafeRasterUrl(rawSrc, baseUrl);
      if (!resolved) return;

      let imgIndex = imageIndexByUrl.get(resolved);
      if (imgIndex === undefined) {
        if (imageUrls.length >= MAX_EMBEDDED_IMAGES) return;
        imgIndex = imageUrls.length;
        imageUrls.push(resolved);
        imageIndexByUrl.set(resolved, imgIndex);
      }

      const img = ownerDocument.createElement('img');
      img.setAttribute('src', `__LIBRORY_IMG_${imgIndex}__`);
      const alt = cleanMetadataString(sourceEl.getAttribute('alt'), 400);
      if (alt) {
        img.setAttribute('alt', alt);
      }
      emittedNodes += 1;
      targetParent.appendChild(img);
      return;
    }

    if (localTag === 'a') {
      const resolvedHref = resolveSafeLinkUrl(sourceEl.getAttribute('href'), baseUrl);
      if (!resolvedHref) {
        // Unwrap unsafe or empty links while keeping their readable text.
        for (let i = 0; i < sourceEl.childNodes.length; i += 1) {
          const child = sourceEl.childNodes[i];
          if (child) walk(child, targetParent, depth + 1);
        }
        return;
      }
      const cleanLink = ownerDocument.createElement('a');
      cleanLink.setAttribute('href', resolvedHref);
      emittedNodes += 1;
      for (let i = 0; i < sourceEl.childNodes.length; i += 1) {
        const child = sourceEl.childNodes[i];
        if (child) walk(child, cleanLink, depth + 1);
      }
      targetParent.appendChild(cleanLink);
      return;
    }

    const cleanEl = ownerDocument.createElement(localTag);
    emittedNodes += 1;

    if (localTag === 'h2' || localTag === 'h3') {
      const headingLabel = cleanMetadataString(sourceEl.textContent, 180);
      if (headingLabel && tocEntries.length < MAX_TOC_ENTRIES) {
        const secId = `sec-${tocEntries.length + 1}`;
        cleanEl.setAttribute('id', secId);
        tocEntries.push({
          id: secId,
          label: headingLabel,
          depth: localTag === 'h2' ? 1 : 2,
        });
      }
    }

    const dir = sourceEl.getAttribute('dir');
    if (dir === 'ltr' || dir === 'rtl' || dir === 'auto') {
      cleanEl.setAttribute('dir', dir);
    }

    const lang = sourceEl.getAttribute('lang');
    if (lang && /^[A-Za-z0-9-]{2,20}$/.test(lang)) {
      cleanEl.setAttribute('lang', lang);
    }

    if (localTag === 'td' || localTag === 'th') {
      const colspan = sanitizePositiveIntAttr(sourceEl.getAttribute('colspan'), 50);
      const rowspan = sanitizePositiveIntAttr(sourceEl.getAttribute('rowspan'), 50);
      if (colspan) cleanEl.setAttribute('colspan', colspan);
      if (rowspan) cleanEl.setAttribute('rowspan', rowspan);
    } else if (localTag === 'ol') {
      const start = sanitizePositiveIntAttr(sourceEl.getAttribute('start'), 10_000);
      if (start) cleanEl.setAttribute('start', start);
    }

    for (let i = 0; i < sourceEl.childNodes.length; i += 1) {
      const child = sourceEl.childNodes[i];
      if (child) walk(child, cleanEl, depth + 1);
    }

    targetParent.appendChild(cleanEl);
  };

  for (let i = 0; i < sourceRoot.childNodes.length; i += 1) {
    const child = sourceRoot.childNodes[i];
    if (child) walk(child, outputContainer, 0);
  }

  const parts: string[] = [];
  for (let i = 0; i < outputContainer.childNodes.length; i += 1) {
    const child = outputContainer.childNodes[i];
    if (child) appendSerializedNodeToXhtml(child, parts);
  }
  const bodyXhtml = parts.join('');

  return {
    bodyXhtml: bodyXhtml.trim(),
    plainText: outputContainer.textContent ?? '',
    imageUrls,
    tocEntries,
  };
}

function getFallbackContentRoot(doc: Document): Element | null {
  return (
    doc.querySelector('article') ??
    doc.querySelector('main') ??
    doc.querySelector('[role="main"]') ??
    doc.body
  );
}

/**
 * Extracts and cleans a web article from raw HTML using Mozilla Readability and
 * serializes the result to strictly well-formed XHTML with deterministic image
 * placeholders (`__LIBRORY_IMG_N__`) and `h2`/`h3` TOC entries.
 */
export function extractReadableArticleFromHtml(
  rawHtml: string,
  baseUrl: string | null,
  parser: DOMParser = new DOMParser(),
  ownerDocument: Document = document,
): ExtractedWebArticle {
  const normalizedBase = baseUrl ? normalizeArticleUrl(baseUrl) : null;
  const doc = parser.parseFromString(rawHtml, 'text/html');

  // Extract metadata before Readability mutates the DOM tree.
  const metaTitle = getMetaContent(doc, [
    'meta[property="og:title"]',
    'meta[name="twitter:title"]',
  ]);
  const metaAuthor = getMetaContent(doc, [
    'meta[name="author"]',
    'meta[property="article:author"]',
    'meta[name="twitter:creator"]',
  ]);
  const metaSiteName = getMetaContent(doc, [
    'meta[property="og:site_name"]',
    'meta[name="application-name"]',
  ]);
  const metaPublished = getMetaContent(doc, [
    'meta[property="article:published_time"]',
    'meta[name="article:published_time"]',
    'meta[name="pubdate"]',
    'meta[property="og:article:published_time"]',
    'meta[name="date"]',
  ]);
  const metaDescription = getMetaContent(doc, [
    'meta[property="og:description"]',
    'meta[name="description"]',
    'meta[name="twitter:description"]',
  ]);
  const metaLeadImage = resolveSafeRasterUrl(
    getMetaContent(doc, [
      'meta[property="og:image"]',
      'meta[property="og:image:secure_url"]',
      'meta[name="twitter:image"]',
    ]),
    normalizedBase,
  );
  const docTitle = doc.title?.trim() || null;
  const docLang = sanitizeLanguage(
    doc.documentElement?.getAttribute('lang') ??
      getMetaContent(doc, ['meta[http-equiv="content-language"]']),
  );
  const timeElDate = doc
    .querySelector('article time[datetime], time[datetime]')
    ?.getAttribute('datetime');

  promoteLazyImages(doc);

  let parsedTitle: string | null = null;
  let parsedAuthor: string | null = null;
  let parsedSiteName: string | null = null;
  let parsedExcerpt: string | null = null;
  let parsedPublished: string | null = null;
  let parsedLang: string | null = null;
  let contentRoot: Node | null = null;

  try {
    const reader = new Readability<Node>(doc, {
      serializer: (node) => node,
    });
    const article = reader.parse();
    if (article?.content) {
      parsedTitle = article.title ?? null;
      parsedAuthor = article.byline ?? null;
      parsedSiteName = article.siteName ?? null;
      parsedExcerpt = article.excerpt ?? null;
      parsedPublished = article.publishedTime ?? null;
      parsedLang = article.lang ?? null;
      if (
        article.content.nodeType === 1 /* ELEMENT_NODE */ ||
        article.content.nodeType === 11 /* DOCUMENT_FRAGMENT_NODE */
      ) {
        contentRoot = article.content;
      }
    }
  } catch {
    contentRoot = null;
  }

  if (!contentRoot) {
    const fallbackRoot = getFallbackContentRoot(doc);
    const fallbackText = (fallbackRoot?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (fallbackRoot && fallbackText.length >= 60) {
      contentRoot = fallbackRoot;
    }
  }

  if (!contentRoot) {
    throw new Error(
      'No se pudo extraer contenido legible de esta página. Puede requerir JavaScript o tener un paywall; prueba con la pestaña «Pegar contenido».',
    );
  }

  let domainFallback = '';
  if (normalizedBase) {
    try {
      const host = new URL(normalizedBase).hostname.toLowerCase();
      domainFallback = host.startsWith('www.') ? host.slice(4) : host;
    } catch {
      domainFallback = '';
    }
  }

  const title =
    (cleanMetadataString(parsedTitle ?? metaTitle ?? docTitle, 512) ??
      domainFallback) ||
    'Artículo sin título';
  const author =
    cleanMetadataString(parsedAuthor ?? metaAuthor ?? metaSiteName, 256) ?? '';
  const siteName =
    cleanMetadataString(parsedSiteName ?? metaSiteName ?? domainFallback, 128) ??
    '';
  const publishedAt = formatPublishedDate(
    parsedPublished ?? metaPublished ?? timeElDate ?? null,
  );
  const language = sanitizeLanguage(parsedLang ?? docLang);

  const sanitized = sanitizeArticleFragment(
    contentRoot,
    title,
    normalizedBase,
    ownerDocument,
  );
  const wordCount = countWords(sanitized.plainText);
  if (wordCount === 0 && sanitized.imageUrls.length === 0) {
    throw new Error(
      'El artículo extraído quedó vacío. Prueba pegando el texto manualmente en la pestaña «Pegar contenido».',
    );
  }

  const readingMinutes = Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE));
  const excerpt = buildExcerpt(
    sanitized.plainText,
    parsedExcerpt ?? metaDescription,
  );
  const leadImageUrl = metaLeadImage ?? sanitized.imageUrls[0] ?? null;

  return {
    title,
    author,
    siteName,
    sourceUrl: normalizedBase,
    publishedAt,
    language,
    excerpt,
    wordCount,
    readingMinutes,
    leadImageUrl,
    bodyXhtml: sanitized.bodyXhtml,
    imageUrls: sanitized.imageUrls,
    tocEntries: sanitized.tocEntries,
  };
}

/**
 * Builds an `ExtractedWebArticle` from manually pasted HTML or plain text
 * (useful when a site has a paywall, login gate, or anti-bot challenge).
 */
export function buildArticleFromManualInput(
  params: {
    title: string;
    author?: string;
    sourceUrl?: string | null;
    rawContent: string;
  },
  parser: DOMParser = new DOMParser(),
  ownerDocument: Document = document,
): ExtractedWebArticle {
  if (params.rawContent.length > MAX_MANUAL_ARTICLE_CHARS) {
    throw new Error(
      'El contenido pegado supera el límite máximo permitido (4 MB).',
    );
  }
  const raw = params.rawContent.trim();
  if (!raw) {
    throw new Error('Pega el texto o HTML del artículo antes de continuar.');
  }

  const normalizedSource =
    params.sourceUrl && params.sourceUrl.trim()
      ? normalizeArticleUrl(params.sourceUrl.trim())
      : null;

  if (HTML_DETECT_RE.test(raw)) {
    try {
      const extracted = extractReadableArticleFromHtml(
        raw,
        normalizedSource,
        parser,
        ownerDocument,
      );
      const overrideTitle = cleanMetadataString(params.title, 512);
      const overrideAuthor = cleanMetadataString(params.author, 256);
      return {
        ...extracted,
        title: overrideTitle ?? extracted.title,
        author: overrideAuthor ?? extracted.author,
        sourceUrl: normalizedSource ?? extracted.sourceUrl,
      };
    } catch {
      // Fall through to direct allowlist sanitization for short HTML snippets.
      const fallbackTitle = cleanMetadataString(params.title, 512);
      if (!fallbackTitle) {
        throw new Error('Escribe un título para este artículo.');
      }
      const doc = parser.parseFromString(raw, 'text/html');
      const sanitized = sanitizeArticleFragment(
        doc.body,
        fallbackTitle,
        normalizedSource,
        ownerDocument,
      );
      const wordCount = countWords(sanitized.plainText);
      if (wordCount === 0) {
        throw new Error('El contenido pegado no contiene texto legible.');
      }
      return {
        title: fallbackTitle,
        author: cleanMetadataString(params.author, 256) ?? '',
        siteName: '',
        sourceUrl: normalizedSource,
        publishedAt: null,
        language: 'es',
        excerpt: buildExcerpt(sanitized.plainText, null),
        wordCount,
        readingMinutes: Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE)),
        leadImageUrl: sanitized.imageUrls[0] ?? null,
        bodyXhtml: sanitized.bodyXhtml,
        imageUrls: sanitized.imageUrls,
        tocEntries: sanitized.tocEntries,
      };
    }
  }

  const title = cleanMetadataString(params.title, 512);
  if (!title) {
    throw new Error('Escribe un título para el artículo pegado.');
  }

  const container = ownerDocument.createElement('div');
  const tocEntries: WebArticleTocEntry[] = [];
  const blocks = raw.split(/\r?\n\s*\r?\n+/);

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;

    const h2Match = /^#{1,2}\s+(.+)$/.exec(trimmed);
    const h3Match = /^###\s+(.+)$/.exec(trimmed);
    if (h3Match?.[1] && !trimmed.includes('\n')) {
      const label = cleanMetadataString(h3Match[1], 180);
      if (label) {
        const h3 = ownerDocument.createElement('h3');
        if (tocEntries.length < MAX_TOC_ENTRIES) {
          const secId = `sec-${tocEntries.length + 1}`;
          h3.setAttribute('id', secId);
          tocEntries.push({ id: secId, label, depth: 2 });
        }
        h3.textContent = label;
        container.appendChild(h3);
        continue;
      }
    }
    if (h2Match?.[1] && !trimmed.includes('\n')) {
      const label = cleanMetadataString(h2Match[1], 180);
      if (label) {
        const h2 = ownerDocument.createElement('h2');
        if (tocEntries.length < MAX_TOC_ENTRIES) {
          const secId = `sec-${tocEntries.length + 1}`;
          h2.setAttribute('id', secId);
          tocEntries.push({ id: secId, label, depth: 1 });
        }
        h2.textContent = label;
        container.appendChild(h2);
        continue;
      }
    }

    const p = ownerDocument.createElement('p');
    const lines = trimmed.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (i > 0) {
        p.appendChild(ownerDocument.createElement('br'));
      }
      p.appendChild(ownerDocument.createTextNode(lines[i] ?? ''));
    }
    container.appendChild(p);
  }

  const parts: string[] = [];
  for (let i = 0; i < container.childNodes.length; i += 1) {
    const child = container.childNodes[i];
    if (child) appendSerializedNodeToXhtml(child, parts);
  }
  const bodyXhtml = parts.join('');

  const plainText = container.textContent ?? '';
  const wordCount = countWords(plainText);
  if (wordCount === 0) {
    throw new Error('El texto pegado está vacío.');
  }

  return {
    title,
    author: cleanMetadataString(params.author, 256) ?? '',
    siteName: '',
    sourceUrl: normalizedSource,
    publishedAt: null,
    language: 'es',
    excerpt: buildExcerpt(plainText, null),
    wordCount,
    readingMinutes: Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE)),
    leadImageUrl: null,
    bodyXhtml,
    imageUrls: [],
    tocEntries,
  };
}
