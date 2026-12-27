import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import {
  clearEpubChapterCache,
  EPUB_CHAPTER_CACHE_CAPACITY,
  extractChapterHeadings,
  getCachedEpubChapter,
  getEpubChapterCacheSize,
  setCachedEpubChapter,
} from '@/features/reader/lib/epubChapterCache';
import {
  clearEpubCssHighlights,
  EPUB_CSS_HIGHLIGHT_ACTIVE_NAME,
  getEpubCssHighlightName,
  paintEpubHighlights,
  serializeEpubHighlightAnchor,
  setEpubActiveHighlight,
} from '@/features/reader/lib/highlightAnchors';
import {
  getSharedPdfEngine,
  resetSharedPdfEngineForTests,
} from '@/features/reader/lib/pdfEnginePool';
import { READER_WORKSPACE_STORAGE_KEY } from '@/lib/storageKeys';
import {
  parseChapterDocument,
  sanitizeChapterMarkupToHtml,
} from '@/services/epubSanitizer';
import {
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  useReaderWorkspaceStore,
} from '@/store/readerWorkspaceStore';
import type { EpubChapterPayload, Highlight } from '@/types/domain';

function makePayload(index: number, title = `Ch ${index}`): EpubChapterPayload {
  return {
    index,
    zipPath: `OEBPS/ch${index}.xhtml`,
    title,
    isHtml: true,
    rawMarkup: `<p>Chapter ${index} content</p>`,
  };
}

function makeHighlight(
  id: string,
  quote: string,
  locationCfi: string | null,
  color: Highlight['color'] = 'amber',
): Highlight {
  return {
    id,
    item_id: 'book-1',
    quote_text: quote,
    note_markdown: '',
    page_number: 1,
    location_cfi: locationCfi,
    color,
    created_at: '',
    updated_at: '',
  };
}

describe('EPUB O(N+H) highlight anchors & instant active highlight updates', () => {
  test('walks DOM once per (container, chapterVersion) and updates active highlight without re-walking', () => {
    const g = globalThis as Record<string, unknown>;
    const prevCss = g.CSS;
    const prevHighlight = g.Highlight;
    const prevNodeFilter = g.NodeFilter;
    const prevRange = g.Range;

    const registryMap = new Map<string, { ranges: AbstractRange[] }>();
    const setCalls: string[] = [];
    const deleteCalls: string[] = [];

    class MockHighlight {
      ranges: AbstractRange[];
      constructor(...ranges: AbstractRange[]) {
        this.ranges = ranges;
      }
      add(range: AbstractRange) {
        this.ranges.push(range);
      }
      clear() {
        this.ranges = [];
      }
    }

    g.Highlight = MockHighlight;
    g.CSS = {
      highlights: {
        set: (name: string, hl: { ranges: AbstractRange[] }) => {
          setCalls.push(name);
          registryMap.set(name, hl);
        },
        delete: (name: string) => {
          deleteCalls.push(name);
          registryMap.delete(name);
        },
      },
    };

    const win = new Window();
    g.NodeFilter = win.NodeFilter;
    g.Range = win.Range;

    try {
      const container = win.document.createElement('article') as unknown as HTMLElement;
      const phrases: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        const p = win.document.createElement('p');
        const phrase = `Fragmento único número ${i} dentro del capítulo de prueba`;
        p.textContent = `Intro ${phrase}. `;
        container.appendChild(p as unknown as Node);
        phrases.push(phrase);
      }

      const fullText = container.textContent ?? '';
      const highlights: Highlight[] = phrases.map((phrase, idx) => {
        const start = fullText.indexOf(phrase);
        const end = start + phrase.length;
        const cfi =
          idx % 2 === 0
            ? serializeEpubHighlightAnchor({
                chapter: 1,
                start,
                end,
                prefix: fullText.slice(Math.max(0, start - 16), start),
                suffix: fullText.slice(end, end + 16),
              })
            : 'chapter:1';
        return makeHighlight(
          `hl-${idx}`,
          phrase,
          cfi,
          idx % 3 === 0 ? 'amber' : idx % 3 === 1 ? 'sage' : 'clay',
        );
      });

      const doc = container.ownerDocument;
      const origCreateTreeWalker = doc.createTreeWalker.bind(doc);
      let walkerCalls = 0;
      doc.createTreeWalker = ((...args: Parameters<typeof doc.createTreeWalker>) => {
        walkerCalls += 1;
        return origCreateTreeWalker(...args);
      }) as typeof doc.createTreeWalker;

      // First paint with 20 highlights walks DOM EXACTLY ONCE (O(N+H)).
      const map1 = paintEpubHighlights(
        container,
        1,
        highlights,
        null,
        'perf-test',
        'v1',
      );
      expect(walkerCalls).toBe(1);
      expect(map1.size).toBe(20);
      for (let i = 0; i < 20; i += 1) {
        expect(map1.get(`hl-${i}`)?.toString()).toBe(phrases[i]);
      }

      // Second paint on the same chapterVersion hits WeakMap cache: 0 new walks.
      const map2 = paintEpubHighlights(
        container,
        1,
        highlights,
        null,
        'perf-test',
        'v1',
      );
      expect(walkerCalls).toBe(1);
      expect(map2.size).toBe(20);

      // Flash active highlight updates ONLY librory-hl-active, never color buckets or DOM walker.
      setCalls.length = 0;
      deleteCalls.length = 0;
      const targetRange = map2.get('hl-5') ?? null;
      expect(targetRange).not.toBeNull();
      setEpubActiveHighlight(targetRange, 'perf-test');
      expect(walkerCalls).toBe(1);
      expect(setCalls).toEqual([EPUB_CSS_HIGHLIGHT_ACTIVE_NAME]);
      expect(registryMap.get(EPUB_CSS_HIGHLIGHT_ACTIVE_NAME)?.ranges).toEqual([
        targetRange as unknown as AbstractRange,
      ]);

      // Clearing active highlight only deletes librory-hl-active.
      setCalls.length = 0;
      deleteCalls.length = 0;
      setEpubActiveHighlight(null, 'perf-test');
      expect(walkerCalls).toBe(1);
      expect(setCalls).toEqual([]);
      expect(deleteCalls).toEqual([EPUB_CSS_HIGHLIGHT_ACTIVE_NAME]);
      expect(
        (registryMap.get(getEpubCssHighlightName('amber'))?.ranges.length ?? 0) >
          0,
      ).toBe(true);

      // Advancing chapterVersion triggers one fresh walk.
      paintEpubHighlights(container, 1, highlights, null, 'perf-test', 'v2');
      expect(walkerCalls).toBe(2);

      clearEpubCssHighlights('perf-test');
    } finally {
      void win.happyDOM.close();
      if (prevNodeFilter === undefined) delete g.NodeFilter;
      else g.NodeFilter = prevNodeFilter;
      if (prevRange === undefined) delete g.Range;
      else g.Range = prevRange;
      if (prevCss === undefined) delete g.CSS;
      else g.CSS = prevCss;
      if (prevHighlight === undefined) delete g.Highlight;
      else g.Highlight = prevHighlight;
    }
  });
});

describe('epubChapterCache bounded LRU', () => {
  test('enforces capacity 24, promotes on read, scopes by filePath, and assigns monotonic versions', () => {
    clearEpubChapterCache();
    expect(EPUB_CHAPTER_CACHE_CAPACITY).toBe(24);

    const versions: number[] = [];
    for (let i = 0; i < 24; i += 1) {
      const entry = setCachedEpubChapter(
        'books/a.epub',
        i,
        makePayload(i),
        `<p>${i}</p>`,
        [],
      );
      versions.push(entry.version);
    }
    expect(getEpubChapterCacheSize()).toBe(24);
    for (let i = 1; i < versions.length; i += 1) {
      expect(versions[i]! > versions[i - 1]!).toBe(true);
    }

    // Promote chapter 0 so chapter 1 becomes the least-recently-used entry.
    expect(getCachedEpubChapter('books/a.epub', 0)?.payload.index).toBe(0);

    setCachedEpubChapter('books/a.epub', 24, makePayload(24), '<p>24</p>', []);
    expect(getEpubChapterCacheSize()).toBe(24);
    expect(getCachedEpubChapter('books/a.epub', 0)?.payload.index).toBe(0);
    expect(getCachedEpubChapter('books/a.epub', 1)).toBeUndefined();

    // Scoped eviction removes only the requested book.
    setCachedEpubChapter('books/b.epub', 0, makePayload(0), '<p>b0</p>', []);
    clearEpubChapterCache('books/a.epub');
    expect(getCachedEpubChapter('books/a.epub', 0)).toBeUndefined();
    expect(getCachedEpubChapter('books/b.epub', 0)?.sanitizedHtml).toBe('<p>b0</p>');

    clearEpubChapterCache();
    expect(getEpubChapterCacheSize()).toBe(0);
  });

  test('extractChapterHeadings returns bounded structured headings', () => {
    const win = new Window();
    try {
      const doc = new win.DOMParser().parseFromString(
        '<html><body><h1 id="intro">  Introducción </h1><h2 name="s1">Sección 1</h2><h3></h3></body></html>',
        'text/html',
      );
      const headings = extractChapterHeadings(doc as unknown as Document);
      expect(headings).toEqual([
        { id: 'intro', text: 'Introducción', level: 1 },
        { id: 's1', text: 'Sección 1', level: 2 },
      ]);
    } finally {
      void win.happyDOM.close();
    }
  });
});

describe('readerWorkspaceStore tab metadata snapshot & split ratio persistence', () => {
  test('stores, updates, sanitizes, and rehydrates tab metadata snapshots and split ratio', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevLocalStorage = Object.getOwnPropertyDescriptor(g, 'localStorage');
    const storageMap = new Map<string, string>();
    Object.defineProperty(g, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storageMap.set(k, v);
        },
        removeItem: (k: string) => {
          storageMap.delete(k);
        },
        clear: () => {
          storageMap.clear();
        },
      },
    });

    try {
      const store = useReaderWorkspaceStore.getState();
      store.resetWorkspace();

      const tab = store.openTab('item-1', {
        title: 'Clean Architecture',
        fileFormat: 'pdf',
      });
      expect(tab.title).toBe('Clean Architecture');
      expect(tab.fileFormat).toBe('pdf');

      // Identical updateTabMeta is a no-op (reference equality).
      const beforeTabsRef = useReaderWorkspaceStore.getState().tabs;
      store.updateTabMeta(tab.id, {
        title: 'Clean Architecture',
        fileFormat: 'pdf',
      });
      expect(useReaderWorkspaceStore.getState().tabs).toBe(beforeTabsRef);

      store.updateTabMeta(tab.id, {
        title: 'Clean Architecture (2nd Ed.)',
        fileFormat: 'epub',
      });
      expect(useReaderWorkspaceStore.getState().tabs[0]?.title).toBe(
        'Clean Architecture (2nd Ed.)',
      );
      expect(useReaderWorkspaceStore.getState().tabs[0]?.fileFormat).toBe('epub');

      store.setSplitRatio(0.62);
      expect(useReaderWorkspaceStore.getState().splitRatio).toBe(0.62);
      store.setSplitRatio(0.05);
      expect(useReaderWorkspaceStore.getState().splitRatio).toBe(MIN_SPLIT_RATIO);
      store.setSplitRatio(0.95);
      expect(useReaderWorkspaceStore.getState().splitRatio).toBe(MAX_SPLIT_RATIO);
      store.setSplitRatio(Number.NaN);
      expect(useReaderWorkspaceStore.getState().splitRatio).toBe(DEFAULT_SPLIT_RATIO);

      // Verify sanitized rehydration handles valid snapshots, overlong titles, and invalid formats.
      storageMap.set(
        READER_WORKSPACE_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          state: {
            tabs: [
              {
                id: 't1',
                itemId: 'b1',
                title: '  Valid Title  ',
                fileFormat: 'epub',
                jumpNonce: 1,
              },
              {
                id: 't2',
                itemId: 'b2',
                title: 'x'.repeat(400),
                fileFormat: 'exe',
                jumpNonce: 1,
              },
            ],
            activeTabId: 't1',
            splitOpen: false,
            splitPane: null,
            splitRatio: 0.4,
          },
        }),
      );
      await useReaderWorkspaceStore.persist.rehydrate();
      const hydrated = useReaderWorkspaceStore.getState();
      expect(hydrated.tabs[0]?.title).toBe('Valid Title');
      expect(hydrated.tabs[0]?.fileFormat).toBe('epub');
      expect(hydrated.tabs[1]?.title?.length).toBe(240);
      expect(hydrated.tabs[1]?.fileFormat).toBeUndefined();
      expect(hydrated.splitRatio).toBe(0.4);
    } finally {
      useReaderWorkspaceStore.getState().resetWorkspace();
      if (prevLocalStorage) {
        Object.defineProperty(g, 'localStorage', prevLocalStorage);
      } else {
        delete g.localStorage;
      }
    }
  });
});

describe('epubSanitizer shared DOMParser reuse & security parity', () => {
  test('reuses a single module-level DOMParser while preserving SEC-01/SEC-08 allowlist invariants', () => {
    const g = globalThis as Record<string, unknown>;
    const prevDomParser = g.DOMParser;
    const win = new Window();
    let ctorCount = 0;

    class CountingDOMParser extends win.DOMParser {
      constructor() {
        super();
        ctorCount += 1;
      }
    }

    g.DOMParser = CountingDOMParser;
    try {
      const payload = `<?xml version="1.0" encoding="utf-8"?>
        <html xmlns="http://www.w3.org/1999/xhtml" xmlns:x="urn:evil" xmlns:xlink="http://www.w3.org/1999/xlink">
          <body>
            <x:script>alert(1)</x:script>
            <x:iframe src="blob:evil"></x:iframe>
            <xmp>&lt;img src=x onerror=alert(1)&gt;</xmp>
            <template><script>alert(2)</script></template>
            <p id="root" style="position:fixed" onclick="alert(3)">Safe prose</p>
            <a href="javascript:alert(4)">Bad</a>
            <a href="https://example.org/ok">Good</a>
            <svg xmlns="http://www.w3.org/2000/svg"><script>alert(5)</script><image xlink:href="img/cover.png"/></svg>
          </body>
        </html>`;

      const doc1 = parseChapterDocument(payload);
      const doc2 = parseChapterDocument('<body><p>Second chapter</p></body>');
      expect(ctorCount).toBe(1);

      const sanitized1 = sanitizeChapterMarkupToHtml(
        doc1,
        'OEBPS/ch1.xhtml',
        (zipPath) => (zipPath.endsWith('.png') ? 'librory-book://localhost/epub/a/asset/img/cover.png' : null),
        win.document as unknown as Document,
      );
      const sanitized2 = sanitizeChapterMarkupToHtml(
        doc2,
        'OEBPS/ch2.xhtml',
        () => null,
        win.document as unknown as Document,
      );

      for (const forbidden of [
        '<script',
        '<iframe',
        '<xmp',
        '<template',
        '<svg',
        'onclick',
        'onerror',
        'style=',
        'javascript:',
        ' id="root"',
      ]) {
        expect(sanitized1).not.toContain(forbidden);
      }
      expect(sanitized1).toContain('data-epub-id="root"');
      expect(sanitized1).toContain('Safe prose');
      expect(sanitized1).toContain('href="https://example.org/ok"');
      expect(sanitized1).toContain('librory-book://localhost/epub/a/asset/img/cover.png');
      expect(sanitized2).toContain('Second chapter');
    } finally {
      void win.happyDOM.close();
      if (prevDomParser === undefined) delete g.DOMParser;
      else g.DOMParser = prevDomParser;
    }
  });
});

describe('pdfEnginePool singleton lifecycle', () => {
  test('returns the same borrowed LocalEngine instance until reset', () => {
    resetSharedPdfEngineForTests();
    const first = getSharedPdfEngine();
    const second = getSharedPdfEngine();
    expect(second).toBe(first);
    resetSharedPdfEngineForTests();
    const third = getSharedPdfEngine();
    expect(third).not.toBe(first);
    resetSharedPdfEngineForTests();
  });
});
