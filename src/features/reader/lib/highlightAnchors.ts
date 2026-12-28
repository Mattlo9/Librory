import {
  HIGHLIGHT_COLORS,
  type Highlight as DomainHighlight,
  type HighlightColor,
} from '@/types/domain';

export interface NormalizedPdfRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfHighlightAnchor {
  v: 1;
  kind: 'pdf';
  page: number;
  rects: NormalizedPdfRect[];
}

export interface EpubHighlightAnchor {
  v: 1;
  kind: 'epub';
  chapter: number;
  start: number;
  end: number;
  prefix: string;
  suffix: string;
}

export interface LegacyEpubHighlightAnchor {
  legacy: true;
  chapter: number;
}

export type ParsedEpubHighlightAnchor = EpubHighlightAnchor | LegacyEpubHighlightAnchor;

const MAX_PDF_ANCHOR_RECTS = 48;
const MAX_EPUB_CONTEXT_CHARS = 32;
const LEGACY_CHAPTER_RE = /^chapter:(\d+)$/;

interface CssHighlightBucket {
  add: (range: AbstractRange) => void;
  clear: () => void;
}

interface CssHighlightRegistry {
  set: (name: string, highlight: CssHighlightBucket) => void;
  delete: (name: string) => void;
}

type HighlightConstructor = new (...ranges: AbstractRange[]) => CssHighlightBucket;

export const EPUB_CSS_HIGHLIGHT_ACTIVE_NAME = 'librory-hl-active';

export function getEpubCssHighlightName(color: HighlightColor): string {
  return `librory-hl-${color}`;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function serializePdfHighlightAnchor(
  pageNumber: number,
  rects: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
  pageSize: { width: number; height: number },
): string | null {
  if (
    !Number.isInteger(pageNumber) ||
    pageNumber <= 0 ||
    pageSize.width <= 0 ||
    pageSize.height <= 0 ||
    rects.length === 0
  ) {
    return null;
  }

  const normalized: NormalizedPdfRect[] = [];
  for (const r of rects) {
    if (normalized.length >= MAX_PDF_ANCHOR_RECTS) break;
    if (
      !Number.isFinite(r.x) ||
      !Number.isFinite(r.y) ||
      !Number.isFinite(r.width) ||
      !Number.isFinite(r.height)
    ) {
      continue;
    }
    const x1 = clamp01(r.x / pageSize.width);
    const y1 = clamp01(r.y / pageSize.height);
    const x2 = clamp01((r.x + r.width) / pageSize.width);
    const y2 = clamp01((r.y + r.height) / pageSize.height);
    const w = round4(x2 - x1);
    const h = round4(y2 - y1);
    if (w > 0 && h > 0) {
      normalized.push({
        x: round4(x1),
        y: round4(y1),
        w,
        h,
      });
    }
  }

  if (normalized.length === 0) {
    return null;
  }

  const payload: PdfHighlightAnchor = {
    v: 1,
    kind: 'pdf',
    page: pageNumber,
    rects: normalized,
  };
  return JSON.stringify(payload);
}

export function parsePdfHighlightAnchor(raw: string | null | undefined): PdfHighlightAnchor | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;

  try {
    const parsed = JSON.parse(trimmed) as Partial<PdfHighlightAnchor>;
    if (
      !parsed ||
      parsed.v !== 1 ||
      parsed.kind !== 'pdf' ||
      typeof parsed.page !== 'number' ||
      !Number.isInteger(parsed.page) ||
      parsed.page <= 0 ||
      !Array.isArray(parsed.rects) ||
      parsed.rects.length === 0
    ) {
      return null;
    }

    const rects: NormalizedPdfRect[] = [];
    for (const item of parsed.rects.slice(0, MAX_PDF_ANCHOR_RECTS)) {
      if (!item || typeof item !== 'object') continue;
      const x = Number(item.x);
      const y = Number(item.y);
      const w = Number(item.w);
      const h = Number(item.h);
      if (
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Number.isFinite(w) &&
        Number.isFinite(h) &&
        x >= 0 &&
        x <= 1 &&
        y >= 0 &&
        y <= 1 &&
        w > 0 &&
        h > 0
      ) {
        rects.push({ x, y, w: Math.min(1 - x, w), h: Math.min(1 - y, h) });
      }
    }

    return rects.length > 0 ? { v: 1, kind: 'pdf', page: parsed.page, rects } : null;
  } catch {
    return null;
  }
}

export function serializeEpubHighlightAnchor(
  anchor: Omit<EpubHighlightAnchor, 'v' | 'kind'>,
): string {
  const payload: EpubHighlightAnchor = {
    v: 1,
    kind: 'epub',
    chapter: Math.max(1, Math.floor(anchor.chapter)),
    start: Math.max(0, Math.floor(anchor.start)),
    end: Math.max(0, Math.floor(anchor.end)),
    prefix: anchor.prefix.slice(-MAX_EPUB_CONTEXT_CHARS),
    suffix: anchor.suffix.slice(0, MAX_EPUB_CONTEXT_CHARS),
  };
  return JSON.stringify(payload);
}

export function parseEpubHighlightAnchor(
  raw: string | null | undefined,
): ParsedEpubHighlightAnchor | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const legacyMatch = LEGACY_CHAPTER_RE.exec(trimmed);
  if (legacyMatch) {
    const ch = Number.parseInt(legacyMatch[1] ?? '0', 10);
    if (Number.isInteger(ch) && ch > 0) {
      return { legacy: true, chapter: ch };
    }
    return null;
  }
  if (!trimmed.startsWith('{')) return null;

  try {
    const parsed = JSON.parse(trimmed) as Partial<EpubHighlightAnchor>;
    if (
      !parsed ||
      parsed.v !== 1 ||
      parsed.kind !== 'epub' ||
      typeof parsed.chapter !== 'number' ||
      !Number.isInteger(parsed.chapter) ||
      parsed.chapter <= 0 ||
      typeof parsed.start !== 'number' ||
      typeof parsed.end !== 'number' ||
      !Number.isInteger(parsed.start) ||
      !Number.isInteger(parsed.end) ||
      parsed.start < 0 ||
      parsed.end <= parsed.start
    ) {
      return null;
    }

    return {
      v: 1,
      kind: 'epub',
      chapter: parsed.chapter,
      start: parsed.start,
      end: parsed.end,
      prefix: typeof parsed.prefix === 'string' ? parsed.prefix : '',
      suffix: typeof parsed.suffix === 'string' ? parsed.suffix : '',
    };
  } catch {
    return null;
  }
}

interface TextSegmentEntry {
  node: Text;
  start: number;
  end: number;
}

interface ProjectedTextIndex {
  text: string;
  starts: number[];
  ends: number[];
}

export interface EpubTextIndex {
  segments: TextSegmentEntry[];
  fullText: string;
  wsNormalized?: ProjectedTextIndex;
  wsCompact?: ProjectedTextIndex;
}

interface CachedEpubTextIndex {
  version: string | number;
  index: EpubTextIndex;
}

const epubTextIndexCache = new WeakMap<HTMLElement, CachedEpubTextIndex>();

function collectTextSegments(container: HTMLElement): EpubTextIndex {
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const segments: TextSegmentEntry[] = [];
  const chunks: string[] = [];
  let cursor = 0;

  while (true) {
    const current = walker.nextNode();
    if (!current) break;
    const textNode = current as Text;
    const len = textNode.data.length;
    if (len === 0) continue;
    segments.push({ node: textNode, start: cursor, end: cursor + len });
    chunks.push(textNode.data);
    cursor += len;
  }

  return { segments, fullText: chunks.join('') };
}

/**
 * Returns a cached `{ segments, fullText }` index for `(container, chapterVersion)`.
 * When `chapterVersion` is omitted, walks the DOM once without reading/writing cache.
 */
export function getOrBuildEpubTextIndex(
  container: HTMLElement,
  chapterVersion?: string | number,
): EpubTextIndex {
  if (chapterVersion !== undefined) {
    const cached = epubTextIndexCache.get(container);
    if (cached && cached.version === chapterVersion) {
      return cached.index;
    }
    const index = collectTextSegments(container);
    epubTextIndexCache.set(container, { version: chapterVersion, index });
    return index;
  }
  return collectTextSegments(container);
}

function buildRangeFromOffsets(
  doc: Document,
  segments: TextSegmentEntry[],
  startOffset: number,
  endOffset: number,
): Range | null {
  if (startOffset < 0 || endOffset <= startOffset || segments.length === 0) {
    return null;
  }

  let startSeg: TextSegmentEntry | null = null;
  let endSeg: TextSegmentEntry | null = null;

  for (const seg of segments) {
    if (!startSeg && startOffset >= seg.start && startOffset < seg.end) {
      startSeg = seg;
    }
    if (endOffset > seg.start && endOffset <= seg.end) {
      endSeg = seg;
      break;
    }
  }

  if (!startSeg || !endSeg) return null;

  try {
    const range = doc.createRange();
    range.setStart(
      startSeg.node,
      Math.min(startSeg.node.data.length, startOffset - startSeg.start),
    );
    range.setEnd(endSeg.node, Math.min(endSeg.node.data.length, endOffset - endSeg.start));
    return range;
  } catch {
    return null;
  }
}

function normalizeWs(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function captureEpubSelectionAnchor(
  container: HTMLElement,
  range: Range,
  chapterNumber: number,
  chapterVersion?: string | number,
): string | null {
  const { segments, fullText } = getOrBuildEpubTextIndex(container, chapterVersion);
  if (segments.length === 0) return null;

  const findContainerOffset = (targetNode: Node, targetOffset: number): number | null => {
    for (const seg of segments) {
      if (seg.node === targetNode) {
        return seg.start + Math.min(seg.node.data.length, targetOffset);
      }
    }
    return null;
  };

  let start = findContainerOffset(range.startContainer, range.startOffset);
  let end = findContainerOffset(range.endContainer, range.endOffset);

  if (start === null || end === null || end <= start) {
    const doc = container.ownerDocument;
    for (const seg of segments) {
      try {
        if (start === null && range.intersectsNode(seg.node)) {
          const cmpStart = doc.createRange();
          cmpStart.selectNodeContents(seg.node);
          if (range.compareBoundaryPoints(Range.START_TO_START, cmpStart) <= 0) {
            start = seg.start;
          } else {
            start = seg.start + Math.min(seg.node.data.length, range.startOffset);
          }
        }
        if (range.intersectsNode(seg.node)) {
          const cmpEnd = doc.createRange();
          cmpEnd.selectNodeContents(seg.node);
          if (range.compareBoundaryPoints(Range.END_TO_END, cmpEnd) >= 0) {
            end = seg.end;
          } else {
            end = seg.start + Math.min(seg.node.data.length, range.endOffset);
          }
        }
      } catch {
        // Ignore boundary comparison edge cases across detached nodes.
      }
    }
  }

  if (start === null || end === null || end <= start) {
    return null;
  }

  const prefix = fullText.slice(Math.max(0, start - MAX_EPUB_CONTEXT_CHARS), start);
  const suffix = fullText.slice(end, end + MAX_EPUB_CONTEXT_CHARS);

  return serializeEpubHighlightAnchor({
    chapter: chapterNumber,
    start,
    end,
    prefix,
    suffix,
  });
}

function getOrBuildWsNormalizedProjection(index: EpubTextIndex): ProjectedTextIndex {
  if (index.wsNormalized) return index.wsNormalized;
  const raw = index.fullText;
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let inWs = true;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (/\s/.test(ch)) {
      if (!inWs) {
        chars.push(' ');
        starts.push(i);
        ends.push(i + 1);
        inWs = true;
      } else if (ends.length > 0) {
        ends[ends.length - 1] = i + 1;
      }
    } else {
      chars.push(ch);
      starts.push(i);
      ends.push(i + 1);
      inWs = false;
    }
  }
  while (chars.length > 0 && chars[chars.length - 1] === ' ') {
    chars.pop();
    starts.pop();
    ends.pop();
  }
  const projection = { text: chars.join(''), starts, ends };
  index.wsNormalized = projection;
  return projection;
}

function getOrBuildWsCompactProjection(index: EpubTextIndex): ProjectedTextIndex {
  if (index.wsCompact) return index.wsCompact;
  const raw = index.fullText;
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (!/\s/.test(ch)) {
      chars.push(ch);
      starts.push(i);
      ends.push(i + 1);
    }
  }
  const projection = { text: chars.join(''), starts, ends };
  index.wsCompact = projection;
  return projection;
}

function findBestProjectedMatch(
  projection: ProjectedTextIndex,
  needle: string,
  fullText: string,
  anchor: EpubHighlightAnchor | null,
): { start: number; end: number } | null {
  if (!needle || projection.text.length < needle.length) return null;
  let bestStart = -1;
  let bestEnd = -1;
  let bestScore = -1;
  let searchFrom = 0;

  while (searchFrom < projection.text.length) {
    const found = projection.text.indexOf(needle, searchFrom);
    if (found < 0) break;
    const rawStart = projection.starts[found] ?? -1;
    const rawEnd = projection.ends[found + needle.length - 1] ?? -1;
    if (rawStart >= 0 && rawEnd > rawStart) {
      let score = 1;
      if (anchor) {
        const candPrefix = fullText.slice(Math.max(0, rawStart - MAX_EPUB_CONTEXT_CHARS), rawStart);
        const candSuffix = fullText.slice(rawEnd, rawEnd + MAX_EPUB_CONTEXT_CHARS);
        if (anchor.prefix && candPrefix.endsWith(anchor.prefix.slice(-12))) {
          score += 4;
        }
        if (anchor.suffix && candSuffix.startsWith(anchor.suffix.slice(0, 12))) {
          score += 4;
        }
        score -= Math.abs(rawStart - anchor.start) / Math.max(1, fullText.length);
      }
      if (score > bestScore) {
        bestScore = score;
        bestStart = rawStart;
        bestEnd = rawEnd;
      }
    }
    searchFrom = found + Math.max(1, needle.length);
  }

  return bestStart >= 0 && bestEnd > bestStart ? { start: bestStart, end: bestEnd } : null;
}

export function resolveEpubAnchorRange(
  container: HTMLElement,
  anchor: EpubHighlightAnchor | null,
  quoteText: string,
  prebuiltIndex?: EpubTextIndex,
): Range | null {
  const cleanQuote = normalizeWs(quoteText);
  if (!cleanQuote) return null;

  const textIndex = prebuiltIndex ?? collectTextSegments(container);
  const { segments, fullText } = textIndex;
  if (!fullText) return null;

  const doc = container.ownerDocument;
  const compactQuote = cleanQuote.replace(/\s+/g, '');

  if (anchor && anchor.end <= fullText.length) {
    const rawSlice = fullText.slice(anchor.start, anchor.end);
    const slice = normalizeWs(rawSlice);
    const compactSlice = rawSlice.replace(/\s+/g, '');
    if (
      slice === cleanQuote ||
      slice.includes(cleanQuote) ||
      (compactQuote.length > 0 && compactSlice === compactQuote)
    ) {
      const exactRange = buildRangeFromOffsets(doc, segments, anchor.start, anchor.end);
      if (exactRange) return exactRange;
    }
  }

  // Fallback fuzzy match when HTML offsets shift slightly across revisions:
  // search exact quote_text, whitespace-normalized projection, then compact projection.
  const searchNeedle = quoteText.trim();
  if (searchNeedle.length >= 2) {
    let bestStart = -1;
    let bestScore = -1;
    let searchFrom = 0;

    while (searchFrom < fullText.length) {
      const found = fullText.indexOf(searchNeedle, searchFrom);
      if (found < 0) break;

      let score = 1;
      if (anchor) {
        const candPrefix = fullText.slice(Math.max(0, found - MAX_EPUB_CONTEXT_CHARS), found);
        const candSuffix = fullText.slice(
          found + searchNeedle.length,
          found + searchNeedle.length + MAX_EPUB_CONTEXT_CHARS,
        );
        if (anchor.prefix && candPrefix.endsWith(anchor.prefix.slice(-12))) {
          score += 4;
        }
        if (anchor.suffix && candSuffix.startsWith(anchor.suffix.slice(0, 12))) {
          score += 4;
        }
        const distancePenalty = Math.abs(found - anchor.start) / Math.max(1, fullText.length);
        score -= distancePenalty;
      }

      if (score > bestScore) {
        bestScore = score;
        bestStart = found;
      }
      searchFrom = found + Math.max(1, searchNeedle.length);
    }

    if (bestStart >= 0) {
      return buildRangeFromOffsets(doc, segments, bestStart, bestStart + searchNeedle.length);
    }
  }

  if (cleanQuote.length >= 2) {
    const normalizedMatch = findBestProjectedMatch(
      getOrBuildWsNormalizedProjection(textIndex),
      cleanQuote,
      fullText,
      anchor,
    );
    if (normalizedMatch) {
      return buildRangeFromOffsets(doc, segments, normalizedMatch.start, normalizedMatch.end);
    }
  }

  if (compactQuote.length >= 2) {
    const compactMatch = findBestProjectedMatch(
      getOrBuildWsCompactProjection(textIndex),
      compactQuote,
      fullText,
      anchor,
    );
    if (compactMatch) {
      return buildRangeFromOffsets(doc, segments, compactMatch.start, compactMatch.end);
    }
  }

  return null;
}

function getCssHighlightRegistry(): {
  registry: CssHighlightRegistry;
  Ctor: HighlightConstructor;
} | null {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) {
    return null;
  }
  const ctor = (globalThis as unknown as { Highlight?: HighlightConstructor }).Highlight;
  const registry = (CSS as unknown as { highlights?: CssHighlightRegistry }).highlights;
  if (!registry || typeof ctor !== 'function') {
    return null;
  }
  return { registry, Ctor: ctor };
}

interface EpubHighlightBucketEntry {
  byColor: Record<HighlightColor, Range[]>;
  active: Range | null;
}

const epubHighlightBuckets = new Map<string, EpubHighlightBucketEntry>();

function syncMergedEpubCssHighlights(): void {
  const api = getCssHighlightRegistry();
  if (!api) return;

  for (const color of HIGHLIGHT_COLORS) {
    const merged: Range[] = [];
    for (const bucket of epubHighlightBuckets.values()) {
      const list = bucket.byColor[color];
      if (list.length > 0) {
        merged.push(...list);
      }
    }
    const name = getEpubCssHighlightName(color);
    if (merged.length > 0) {
      api.registry.set(name, new api.Ctor(...merged));
    } else {
      api.registry.delete(name);
    }
  }

  const activeMerged: Range[] = [];
  for (const bucket of epubHighlightBuckets.values()) {
    if (bucket.active) {
      activeMerged.push(bucket.active);
    }
  }
  if (activeMerged.length > 0) {
    api.registry.set(EPUB_CSS_HIGHLIGHT_ACTIVE_NAME, new api.Ctor(...activeMerged));
  } else {
    api.registry.delete(EPUB_CSS_HIGHLIGHT_ACTIVE_NAME);
  }
}

function syncMergedActiveEpubCssHighlight(): void {
  const api = getCssHighlightRegistry();
  if (!api) return;

  const activeMerged: Range[] = [];
  for (const bucket of epubHighlightBuckets.values()) {
    if (bucket.active) {
      activeMerged.push(bucket.active);
    }
  }
  if (activeMerged.length > 0) {
    api.registry.set(EPUB_CSS_HIGHLIGHT_ACTIVE_NAME, new api.Ctor(...activeMerged));
  } else {
    api.registry.delete(EPUB_CSS_HIGHLIGHT_ACTIVE_NAME);
  }
}

/**
 * Updates only the active/flashed CSS highlight (`librory-hl-active`) from a
 * pre-resolved `Range`, without re-walking the chapter DOM or rewriting color sets.
 */
export function setEpubActiveHighlight(range: Range | null, instanceId = 'default'): void {
  const existing = epubHighlightBuckets.get(instanceId);
  if (existing) {
    if (existing.active === range) return;
    existing.active = range;
  } else if (range !== null) {
    epubHighlightBuckets.set(instanceId, {
      byColor: { amber: [], sage: [], clay: [], slate: [] },
      active: range,
    });
  } else {
    return;
  }
  syncMergedActiveEpubCssHighlight();
}

export function clearEpubCssHighlights(instanceId = 'default'): void {
  epubHighlightBuckets.delete(instanceId);
  syncMergedEpubCssHighlights();
}

const EPUB_BOOKMARK_SCROLL_RE = /^scroll:(\d+(?:\.\d+)?)$/;

export function serializeEpubBookmarkScrollRatio(ratio: number): string {
  const clamped = clamp01(ratio);
  return `scroll:${clamped.toFixed(4)}`;
}

export function parseEpubBookmarkScrollRatio(
  locationCfi: string | null | undefined,
): number | null {
  if (!locationCfi) return null;
  const match = EPUB_BOOKMARK_SCROLL_RE.exec(locationCfi.trim());
  if (!match) return null;
  const parsed = Number.parseFloat(match[1] ?? '');
  if (!Number.isFinite(parsed)) return null;
  return clamp01(parsed);
}

/**
 * Resolves DOM ranges for persisted highlights in the current EPUB chapter in a single
 * DOM pass (`O(N + H)`) and registers them in the CSS Custom Highlight API
 * (`::highlight(librory-hl-*)`), scoped by `instanceId` so parallel/keep-alive EPUB
 * readers never overwrite each other's highlights.
 */
export function paintEpubHighlights(
  container: HTMLElement,
  chapterNumber: number,
  highlights: readonly DomainHighlight[],
  activeHighlightId?: string | null,
  instanceId = 'default',
  chapterVersion?: string | number,
): Map<string, Range> {
  const resolved = new Map<string, Range>();
  const rangesByColor: Record<HighlightColor, Range[]> = {
    amber: [],
    sage: [],
    clay: [],
    slate: [],
  };
  let activeRange: Range | null = null;

  const chapterHighlights: Array<{
    entry: DomainHighlight;
    anchor: EpubHighlightAnchor | null;
  }> = [];

  for (const entry of highlights) {
    const parsedAnchor = parseEpubHighlightAnchor(entry.location_cfi);
    const belongsToChapter =
      parsedAnchor !== null
        ? parsedAnchor.chapter === chapterNumber
        : entry.page_number === chapterNumber;
    if (!belongsToChapter) continue;

    chapterHighlights.push({
      entry,
      anchor: parsedAnchor && !('legacy' in parsedAnchor) ? parsedAnchor : null,
    });
  }

  if (chapterHighlights.length > 0) {
    const textIndex = getOrBuildEpubTextIndex(container, chapterVersion);
    for (const { entry, anchor } of chapterHighlights) {
      const range = resolveEpubAnchorRange(container, anchor, entry.quote_text, textIndex);
      if (!range) continue;

      resolved.set(entry.id, range);
      rangesByColor[entry.color].push(range);
      if (activeHighlightId && entry.id === activeHighlightId) {
        activeRange = range;
      }
    }
  }

  epubHighlightBuckets.set(instanceId, {
    byColor: rangesByColor,
    active: activeRange,
  });
  syncMergedEpubCssHighlights();

  return resolved;
}
