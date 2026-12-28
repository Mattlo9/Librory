import { isSafeHttpUrl } from '@/lib/validation';

const MAX_SANITIZE_DEPTH = 64;
const MAX_SANITIZE_NODES = 50_000;
const MAX_INLINE_DATA_URI_CHARS = 2 * 1024 * 1024;
const MAX_CHAPTER_DATA_URI_CHARS = 8 * 1024 * 1024;

const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * Strict allowlist of safe prose HTML elements (zero raw-text elements, zero foreign namespaces,
 * zero interactive/executable/navigation/style tags).
 */
const ALLOWED_HTML_TAGS = new Set([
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
  'header',
  'footer',
  'nav',
  'main',
  'address',
  'img',
  'a',
]);

/**
 * Elements whose entire subtree must be discarded (never unwrapped as plain text).
 */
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
  'math',
  'annotation-xml',
  'xmp',
  'noembed',
  'noframes',
  'plaintext',
]);

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function splitHref(href: string): {
  pathPart: string;
  hashPart: string | null;
} {
  const hashIndex = href.indexOf('#');
  const withoutHash = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const hashPart = hashIndex >= 0 ? href.slice(hashIndex + 1) : null;
  const queryIndex = withoutHash.indexOf('?');
  const pathPart = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  return {
    pathPart,
    hashPart: hashPart ? decodeSafe(hashPart) : null,
  };
}

export function resolveRelativePath(baseFilePath: string, href: string): string {
  const { pathPart } = splitHref(href);
  const decoded = decodeSafe(pathPart).replace(/\\/g, '/');
  const normalizedBase = baseFilePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lastSlash = normalizedBase.lastIndexOf('/');
  const baseParts =
    lastSlash >= 0 ? normalizedBase.slice(0, lastSlash).split('/').filter(Boolean) : [];

  for (const segment of decoded.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      baseParts.pop();
    } else {
      baseParts.push(segment);
    }
  }

  return baseParts.join('/');
}

function getElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const byNs = root.getElementsByTagNameNS('*', localName);
  if (byNs.length > 0) {
    return Array.from(byNs);
  }
  return Array.from(root.getElementsByTagName(localName));
}

function getAttributeByLocalName(el: Element, targetLocalName: string): string | null {
  const direct = el.getAttribute(targetLocalName);
  if (direct !== null) return direct;
  const attrs = el.attributes;
  for (let i = 0, len = attrs.length; i < len; i += 1) {
    const attr = attrs[i];
    if (attr && attr.localName.toLowerCase() === targetLocalName) {
      return attr.value;
    }
  }
  return null;
}

function sanitizePositiveIntAttr(raw: string | null, max: number): string | null {
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > max) return null;
  return String(parsed);
}

let sharedDomParser: DOMParser | null = null;
let sharedDomParserCtor: typeof DOMParser | null = null;

function getSharedDomParser(): DOMParser {
  if (sharedDomParser !== null && sharedDomParserCtor === DOMParser) {
    return sharedDomParser;
  }
  sharedDomParserCtor = DOMParser;
  sharedDomParser = new DOMParser();
  return sharedDomParser;
}

/**
 * Parses raw EPUB XHTML/HTML markup reusing a single module-level DOMParser
 * (XHTML first, HTML fallback). Callers may still pass an explicit parser
 * instance (for example, from an isolated test Window).
 */
export function parseChapterDocument(rawMarkup: string, parser?: DOMParser): Document {
  const activeParser = parser ?? getSharedDomParser();
  const xhtmlDoc = activeParser.parseFromString(rawMarkup, 'application/xhtml+xml');
  if (xhtmlDoc.getElementsByTagName('parsererror').length === 0) {
    return xhtmlDoc;
  }
  return activeParser.parseFromString(rawMarkup, 'text/html');
}

/**
 * Rebuilds an EPUB XHTML/HTML chapter DOM strictly from scratch using an HTML-only element
 * and attribute allowlist. Eliminates XML namespace-prefix bypasses, XHTML-to-HTML raw-text
 * mXSS (`xmp`/`noembed`/`noframes`/`plaintext`), `<template>` blind spots, SVG/SMIL/XLink
 * vectors, inline `style` UI redressing, and DOM clobbering (`id`/`name`).
 */
export function sanitizeChapterMarkupToHtml(
  doc: Document,
  chapterZipPath: string,
  resolveRasterImageUrl: (zipPath: string) => string | null,
  ownerDocument: Document = document,
): string {
  const outputContainer = ownerDocument.createElement('div');
  const sourceRoot = doc.body ?? doc.documentElement;
  if (!sourceRoot) {
    return '';
  }

  let emittedNodes = 0;
  let chapterDataUriChars = 0;

  const createSafeImg = (
    rawSrc: string | null,
    altText: string | null,
  ): HTMLImageElement | null => {
    if (!rawSrc) return null;
    const trimmed = rawSrc.trim();
    if (!trimmed) return null;

    let resolvedSrc: string | null = null;
    if (SAFE_RASTER_DATA_URI_RE.test(trimmed)) {
      if (
        trimmed.length > MAX_INLINE_DATA_URI_CHARS ||
        chapterDataUriChars + trimmed.length > MAX_CHAPTER_DATA_URI_CHARS
      ) {
        return null;
      }
      chapterDataUriChars += trimmed.length;
      resolvedSrc = trimmed;
    } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !trimmed.startsWith('//')) {
      const imgZipPath = resolveRelativePath(chapterZipPath, trimmed);
      resolvedSrc = resolveRasterImageUrl(imgZipPath);
    }

    if (!resolvedSrc) return null;
    const img = ownerDocument.createElement('img');
    img.setAttribute('src', resolvedSrc);
    if (altText) {
      img.setAttribute('alt', altText.slice(0, 500));
    }
    return img;
  };

  const walk = (sourceNode: Node, targetParent: Node, depth: number): void => {
    if (depth > MAX_SANITIZE_DEPTH || emittedNodes >= MAX_SANITIZE_NODES) {
      return;
    }

    if (sourceNode.nodeType === 3 /* TEXT_NODE */) {
      const text = sourceNode.nodeValue;
      if (text) {
        emittedNodes += 1;
        targetParent.appendChild(ownerDocument.createTextNode(text));
      }
      return;
    }

    if (sourceNode.nodeType !== 1 /* ELEMENT_NODE */) {
      return;
    }

    const sourceEl = sourceNode as Element;
    // Always inspect `localName`, never `tagName`, so XML namespace prefixes cannot bypass checks.
    const localTag = sourceEl.localName.toLowerCase();

    if (DROP_SUBTREE_TAGS.has(localTag)) {
      return;
    }

    // Preserve cover illustrations wrapped in `<svg><image href="..."/></svg>` as safe raster `<img>`,
    // while dropping `<svg>` and all other SVG/SMIL elements entirely.
    if (localTag === 'svg') {
      const images = getElementsByLocalName(sourceEl, 'image');
      for (const svgImg of images) {
        if (emittedNodes >= MAX_SANITIZE_NODES) break;
        const rawHref = getAttributeByLocalName(svgImg, 'href');
        const safeImg = createSafeImg(rawHref, null);
        if (safeImg) {
          emittedNodes += 1;
          targetParent.appendChild(safeImg);
        }
      }
      return;
    }

    if (!ALLOWED_HTML_TAGS.has(localTag)) {
      const children = sourceEl.childNodes;
      for (let i = 0, len = children.length; i < len; i += 1) {
        const child = children[i];
        if (child) walk(child, targetParent, depth + 1);
      }
      return;
    }

    if (localTag === 'img') {
      const rawSrc = getAttributeByLocalName(sourceEl, 'src');
      const alt = getAttributeByLocalName(sourceEl, 'alt');
      const safeImg = createSafeImg(rawSrc, alt);
      if (safeImg) {
        const anchorId = getAttributeByLocalName(sourceEl, 'id')?.trim();
        if (anchorId && anchorId.length <= 200) {
          safeImg.setAttribute('data-epub-id', anchorId);
        }
        emittedNodes += 1;
        targetParent.appendChild(safeImg);
      }
      return;
    }

    const cleanEl = ownerDocument.createElement(localTag);
    emittedNodes += 1;

    // Store original anchor IDs in `data-epub-id` instead of live `id`/`name` to prevent DOM Clobbering.
    const rawAnchorId =
      getAttributeByLocalName(sourceEl, 'id') ?? getAttributeByLocalName(sourceEl, 'name');
    if (rawAnchorId && rawAnchorId.trim() && rawAnchorId.length <= 200) {
      cleanEl.setAttribute('data-epub-id', rawAnchorId.trim());
    }

    const dir = getAttributeByLocalName(sourceEl, 'dir');
    if (dir === 'ltr' || dir === 'rtl' || dir === 'auto') {
      cleanEl.setAttribute('dir', dir);
    }

    const lang = getAttributeByLocalName(sourceEl, 'lang');
    if (lang && /^[A-Za-z0-9-]{2,20}$/.test(lang)) {
      cleanEl.setAttribute('lang', lang);
    }

    const titleAttr = getAttributeByLocalName(sourceEl, 'title');
    if (titleAttr && localTag !== 'a') {
      cleanEl.setAttribute('title', titleAttr.slice(0, 300));
    }

    if (localTag === 'td' || localTag === 'th') {
      const colspan = sanitizePositiveIntAttr(getAttributeByLocalName(sourceEl, 'colspan'), 50);
      const rowspan = sanitizePositiveIntAttr(getAttributeByLocalName(sourceEl, 'rowspan'), 50);
      if (colspan) cleanEl.setAttribute('colspan', colspan);
      if (rowspan) cleanEl.setAttribute('rowspan', rowspan);
    } else if (localTag === 'ol') {
      const start = sanitizePositiveIntAttr(getAttributeByLocalName(sourceEl, 'start'), 10_000);
      if (start) cleanEl.setAttribute('start', start);
    } else if (localTag === 'a') {
      const rawHref = getAttributeByLocalName(sourceEl, 'href')?.trim() ?? '';
      cleanEl.setAttribute('draggable', 'false');
      if (rawHref) {
        if (isSafeHttpUrl(rawHref)) {
          cleanEl.setAttribute('href', rawHref);
          cleanEl.setAttribute('title', rawHref);
          cleanEl.setAttribute('data-epub-external', 'true');
          cleanEl.setAttribute('target', '_blank');
          cleanEl.setAttribute('rel', 'noopener noreferrer');
        } else if (rawHref.startsWith('#')) {
          cleanEl.setAttribute('href', '#');
          cleanEl.setAttribute('data-epub-path', chapterZipPath);
          cleanEl.setAttribute('data-epub-hash', decodeSafe(rawHref.slice(1)));
        } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawHref) && !rawHref.startsWith('//')) {
          const targetPath = resolveRelativePath(chapterZipPath, rawHref);
          const { hashPart } = splitHref(rawHref);
          cleanEl.setAttribute('href', '#');
          cleanEl.setAttribute('data-epub-path', targetPath);
          if (hashPart) {
            cleanEl.setAttribute('data-epub-hash', hashPart);
          }
        }
      }
    }

    const children = sourceEl.childNodes;
    for (let i = 0, len = children.length; i < len; i += 1) {
      const child = children[i];
      if (child) walk(child, cleanEl, depth + 1);
    }

    targetParent.appendChild(cleanEl);
  };

  const rootLocalName = sourceRoot.localName.toLowerCase();
  if (!doc.body && rootLocalName !== 'html' && rootLocalName !== 'body') {
    walk(sourceRoot, outputContainer, 0);
  } else {
    const rootChildren = sourceRoot.childNodes;
    for (let i = 0, len = rootChildren.length; i < len; i += 1) {
      const child = rootChildren[i];
      if (child) walk(child, outputContainer, 0);
    }
  }

  return outputContainer.innerHTML;
}
