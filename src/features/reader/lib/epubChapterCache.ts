import type { EpubChapterPayload } from '@/types/domain';

export const EPUB_CHAPTER_CACHE_CAPACITY = 24;

export interface EpubChapterHeading {
  id: string;
  text: string;
  level: number;
}

export interface CachedEpubChapter {
  key: string;
  version: number;
  payload: EpubChapterPayload;
  sanitizedHtml: string;
  headings: EpubChapterHeading[];
}

const chapterLruCache = new Map<string, CachedEpubChapter>();
let nextChapterVersion = 1;

export function makeEpubChapterCacheKey(
  filePath: string,
  chapterIndex: number,
): string {
  return `${filePath}::${chapterIndex}`;
}

export function extractChapterHeadings(
  doc: Document,
  maxHeadings = 128,
): EpubChapterHeading[] {
  const root = doc.body ?? doc.documentElement;
  if (!root || typeof root.querySelectorAll !== 'function') {
    return [];
  }
  const elements = root.querySelectorAll('h1, h2, h3, h4, h5, h6');
  const headings: EpubChapterHeading[] = [];
  for (let i = 0; i < elements.length && headings.length < maxHeadings; i += 1) {
    const el = elements[i];
    if (!el) continue;
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const level = Number.parseInt(el.localName.slice(1), 10);
    const id = (el.getAttribute('id') ?? el.getAttribute('name') ?? '').trim();
    headings.push({
      id,
      text: text.slice(0, 200),
      level: Number.isFinite(level) ? level : 2,
    });
  }
  return headings;
}

export function getCachedEpubChapter(
  filePath: string,
  chapterIndex: number,
): CachedEpubChapter | undefined {
  const key = makeEpubChapterCacheKey(filePath, chapterIndex);
  const entry = chapterLruCache.get(key);
  if (!entry) return undefined;
  // Promote to most-recently-used.
  chapterLruCache.delete(key);
  chapterLruCache.set(key, entry);
  return entry;
}

export function setCachedEpubChapter(
  filePath: string,
  chapterIndex: number,
  payload: EpubChapterPayload,
  sanitizedHtml: string,
  headings: EpubChapterHeading[],
  capacity = EPUB_CHAPTER_CACHE_CAPACITY,
): CachedEpubChapter {
  const key = makeEpubChapterCacheKey(filePath, chapterIndex);
  const safeCapacity = Math.max(1, Math.floor(capacity));
  const entry: CachedEpubChapter = {
    key,
    version: nextChapterVersion++,
    payload,
    sanitizedHtml,
    headings,
  };

  chapterLruCache.delete(key);
  chapterLruCache.set(key, entry);

  while (chapterLruCache.size > safeCapacity) {
    const oldestKey = chapterLruCache.keys().next().value;
    if (oldestKey === undefined) break;
    chapterLruCache.delete(oldestKey);
  }

  return entry;
}

export function clearEpubChapterCache(filePath?: string): void {
  if (!filePath) {
    chapterLruCache.clear();
    return;
  }
  const prefix = `${filePath}::`;
  for (const key of Array.from(chapterLruCache.keys())) {
    if (key.startsWith(prefix)) {
      chapterLruCache.delete(key);
    }
  }
}

export function getEpubChapterCacheSize(): number {
  return chapterLruCache.size;
}
