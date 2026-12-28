import { afterEach, describe, expect, test } from 'bun:test';
import type { LocalEngine } from '@embedpdf/engine';
import { Window } from 'happy-dom';
import { extractReadableArticleFromHtml, serializeNodeToXhtml } from '@/services/articleExtractor';
import {
  __setIndexingDepsForTest,
  cancelIndexing,
  enqueueBooks,
  getIndexingSnapshot,
  onItemIndexed,
  subscribeIndexingState,
} from '@/services/bookIndexingService';
import {
  __setPdfProcessorPoolConfigForTest,
  acquirePooledPdfEngine,
  destroyPdfProcessorEngine,
  hasMeaningfulVisualContentInRgba,
  processPdfForImport,
  releasePooledPdfEngine,
} from '@/services/pdfProcessor';
import { saveWebArticleToLibrary } from '@/services/webArticleService';
import type {
  BookContentSectionInput,
  BookIndexStatus,
  SaveWebArticleEpubInput,
} from '@/types/domain';

function makeSolidRgba(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
  stride = width * 4,
): Uint8Array {
  const buf = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    for (let x = 0; x < width; x += 1) {
      const i = row + x * 4;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = a;
    }
  }
  return buf;
}

function makeFakeIndexStatus(itemId: string): BookIndexStatus {
  return {
    item_id: itemId,
    status: 'indexed',
    section_count: 1,
    word_count: 10,
    error_message: '',
    indexed_at: '2026-12-27T00:00:00Z',
  };
}

describe('PDF raw RGBA visual content detection parity', () => {
  test('detects blank, transparent, low-noise, ink, and padded-stride buffers accurately', () => {
    expect(hasMeaningfulVisualContentInRgba(new Uint8Array(0), 0, 0)).toBe(false);
    expect(hasMeaningfulVisualContentInRgba(makeSolidRgba(48, 64, 255, 255, 255), 48, 64)).toBe(
      false,
    );
    expect(hasMeaningfulVisualContentInRgba(makeSolidRgba(48, 64, 12, 18, 30), 48, 64)).toBe(false);

    // Fully transparent page matches compositing over white (blank).
    expect(hasMeaningfulVisualContentInRgba(makeSolidRgba(48, 64, 0, 0, 0, 0), 48, 64)).toBe(false);

    // Transparent background with dark opaque ink band (>= 0.6% samples).
    const transparentWithInk = makeSolidRgba(48, 64, 0, 0, 0, 0);
    for (let y = 10; y < 20; y += 1) {
      for (let x = 10; x < 30; x += 1) {
        const i = (y * 48 + x) * 4;
        transparentWithInk[i] = 20;
        transparentWithInk[i + 1] = 20;
        transparentWithInk[i + 2] = 20;
        transparentWithInk[i + 3] = 255;
      }
    }
    expect(hasMeaningfulVisualContentInRgba(transparentWithInk, 48, 64)).toBe(true);

    // Noise within threshold (sum abs delta <= 14) must be ignored.
    const subtleNoise = makeSolidRgba(48, 64, 250, 250, 250, 255);
    for (let y = 0; y < 64; y += 1) {
      for (let x = 0; x < 48; x += 1) {
        const i = (y * 48 + x) * 4;
        subtleNoise[i] = 246;
        subtleNoise[i + 1] = 246;
        subtleNoise[i + 2] = 246;
      }
    }
    expect(hasMeaningfulVisualContentInRgba(subtleNoise, 48, 64)).toBe(false);

    // Padded row stride: garbage bytes outside `width * 4` must NOT trigger false positive.
    const width = 48;
    const height = 64;
    const paddedStride = width * 4 + 32;
    const blankPadded = makeSolidRgba(width, height, 255, 255, 255, 255, paddedStride);
    for (let y = 0; y < height; y += 1) {
      const padStart = y * paddedStride + width * 4;
      for (let p = 0; p < 32; p += 1) {
        blankPadded[padStart + p] = 0;
      }
    }
    expect(hasMeaningfulVisualContentInRgba(blankPadded, width, height, paddedStride)).toBe(false);

    // Ink inside visible region with padded stride must return true.
    for (let y = 16; y < 28; y += 1) {
      for (let x = 16; x < 32; x += 1) {
        const i = y * paddedStride + x * 4;
        blankPadded[i] = 0;
        blankPadded[i + 1] = 0;
        blankPadded[i + 2] = 0;
        blankPadded[i + 3] = 255;
      }
    }
    expect(hasMeaningfulVisualContentInRgba(blankPadded, width, height, paddedStride)).toBe(true);
  });
});

const waitUntil = async (cond: () => boolean, timeoutMs = 1500) => {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('PDF processor idle engine TTL pool and single-pass import', () => {
  afterEach(() => {
    __setPdfProcessorPoolConfigForTest(null);
  });

  test('reuses pooled engine across consecutive borrows and destroys after idle TTL or explicit shutdown', async () => {
    let created = 0;
    let destroyed = 0;

    __setPdfProcessorPoolConfigForTest({
      idleTtlMs: 180,
      createEngine: () => {
        created += 1;
        return { id: created } as unknown as LocalEngine;
      },
      destroyEngine: () => {
        destroyed += 1;
      },
    });

    const e1 = acquirePooledPdfEngine();
    releasePooledPdfEngine(e1);
    await new Promise((r) => setTimeout(r, 15));

    const e2 = acquirePooledPdfEngine();
    expect(e2).toBe(e1);
    expect(created).toBe(1);
    expect(destroyed).toBe(0);
    releasePooledPdfEngine(e2);

    await waitUntil(() => destroyed === 1);
    expect(destroyed).toBe(1);

    // Overlapping borrows must keep engine alive until the last borrower releases.
    const e3 = acquirePooledPdfEngine();
    const e4 = acquirePooledPdfEngine();
    expect(e3).toBe(e4);
    expect(created).toBe(2);
    releasePooledPdfEngine(e3);
    await new Promise((r) => setTimeout(r, 260));
    expect(destroyed).toBe(1);
    releasePooledPdfEngine(e4);
    await waitUntil(() => destroyed === 2);
    expect(destroyed).toBe(2);

    // Explicit shutdown destroys immediately and never double-destroys after TTL.
    const e5 = acquirePooledPdfEngine();
    releasePooledPdfEngine(e5);
    destroyPdfProcessorEngine();
    expect(destroyed).toBe(3);
    await new Promise((r) => setTimeout(r, 260));
    expect(destroyed).toBe(3);
  });

  test('processPdfForImport opens the PDF doc once for metadata, blank cover skip, and text extraction', async () => {
    let openCalls = 0;
    let closeCalls = 0;
    let renderCalls = 0;
    const textCalls: number[] = [];

    const blankRaster = makeSolidRgba(24, 32, 255, 255, 255, 255);
    const fakeEngine = {
      open: async () => {
        openCalls += 1;
        return {
          metadata: {
            get: async () => ({
              title: 'Sistemas Distribuidos',
              author: 'Leslie Lamport',
            }),
          },
          pages: {
            list: async () => ({
              pageCount: 2,
              pages: [
                { ref: { index: 0 }, size: { width: 600, height: 800 } },
                { ref: { index: 1 }, size: { width: 600, height: 800 } },
              ],
            }),
          },
          page: (ref: { index: number }) => ({
            render: {
              raw: () => {
                renderCalls += 1;
                return Promise.resolve({
                  width: 24,
                  height: 32,
                  stride: 24 * 4,
                  data: blankRaster.buffer,
                });
              },
            },
            text: {
              get: async () => {
                textCalls.push(ref.index);
                return { text: `Contenido   de   página ${ref.index + 1}` };
              },
            },
          }),
          close: async () => {
            closeCalls += 1;
          },
        };
      },
      destroy: async () => {},
    } as unknown as LocalEngine;

    const result = await processPdfForImport(new Uint8Array([1, 2, 3, 4]), {
      engine: fakeEngine,
      transferData: true,
    });

    expect(openCalls).toBe(1);
    expect(closeCalls).toBe(1);
    expect(renderCalls).toBe(1);
    expect(textCalls).toEqual([0, 1]);
    expect(result.title).toBe('Sistemas Distribuidos');
    expect(result.author).toBe('Leslie Lamport');
    expect(result.pageCount).toBe(2);
    expect(result.coverWebpBytes).toBeNull();
    expect(result.truncated).toBe(false);
    expect(result.textExtractionError).toBeNull();
    expect(result.sections).toEqual([
      { page_number: 1, section_title: 'Página 1', content: 'Contenido de página 1' },
      { page_number: 2, section_title: 'Página 2', content: 'Contenido de página 2' },
    ]);

    // extractText: false skips page text extraction while still using the single open/close pass.
    textCalls.length = 0;
    const metaOnly = await processPdfForImport(new Uint8Array([5, 6]), {
      engine: fakeEngine,
      extractText: false,
    });
    expect(openCalls).toBe(2);
    expect(closeCalls).toBe(2);
    expect(textCalls).toEqual([]);
    expect(metaOnly.sections).toEqual([]);
  });
});

describe('bookIndexingService split lanes and throttled progress', () => {
  afterEach(() => {
    cancelIndexing();
    __setIndexingDepsForTest(null);
  });

  test('fast EPUB lane completes immediately without being blocked by a slow PDF lane', async () => {
    let releasePdf!: (sections: BookContentSectionInput[]) => void;
    let pdfStarted!: () => void;
    const pdfStartedPromise = new Promise<void>((resolve) => {
      pdfStarted = resolve;
    });
    const indexedOrder: string[] = [];
    const unsubscribe = onItemIndexed((itemId) => {
      indexedOrder.push(itemId);
    });

    try {
      __setIndexingDepsForTest({
        readStoredFileBytes: async () => new Uint8Array([1, 2, 3]),
        extractPdfTextSections: () => {
          pdfStarted();
          return new Promise<BookContentSectionInput[]>((resolve) => {
            releasePdf = resolve;
          });
        },
        indexEpubBook: async (itemId) => makeFakeIndexStatus(itemId),
        replaceBookContentIndex: async (input) => makeFakeIndexStatus(input.item_id),
      });

      enqueueBooks([
        {
          id: 'slow-pdf',
          title: 'PDF Gigante',
          file_path: 'books/slow-pdf.pdf',
          file_format: 'pdf',
          file_size: 2048,
        },
        {
          id: 'fast-epub-1',
          title: 'EPUB 1',
          file_path: 'books/fast-epub-1.epub',
          file_format: 'epub',
          file_size: 1024,
        },
        {
          id: 'fast-epub-2',
          title: 'EPUB 2',
          file_path: 'books/fast-epub-2.epub',
          file_format: 'epub',
          file_size: 1024,
        },
      ]);

      await pdfStartedPromise;

      for (let i = 0; i < 40; i += 1) {
        if (indexedOrder.length >= 2) break;
        await new Promise((r) => setTimeout(r, 10));
      }

      // Both EPUBs must finish while the PDF is still blocked.
      expect(indexedOrder).toEqual(['fast-epub-1', 'fast-epub-2']);
      expect(getIndexingSnapshot().isRunning).toBe(true);

      releasePdf([{ page_number: 1, section_title: 'Página 1', content: 'Listo' }]);

      for (let i = 0; i < 40; i += 1) {
        if (!getIndexingSnapshot().isRunning) break;
        await new Promise((r) => setTimeout(r, 10));
      }

      expect(indexedOrder).toEqual(['fast-epub-1', 'fast-epub-2', 'slow-pdf']);
      expect(getIndexingSnapshot().isRunning).toBe(false);
      expect(getIndexingSnapshot().queuedCount).toBe(0);
    } finally {
      unsubscribe();
    }
  });

  test('throttles per-page PDF progress updates and flushes trailing progress', async () => {
    const progressEvents: Array<{ unit: number; total: number }> = [];
    let markIndexed!: () => void;
    const indexedPromise = new Promise<void>((resolve) => {
      markIndexed = resolve;
    });
    const unsubscribe = subscribeIndexingState((snap) => {
      if (snap.totalUnits > 0) {
        progressEvents.push({ unit: snap.currentUnit, total: snap.totalUnits });
      }
    });

    try {
      __setIndexingDepsForTest({
        readStoredFileBytes: async () => new Uint8Array([1, 2, 3]),
        extractPdfTextSections: async (_bytes, options) => {
          for (let page = 1; page <= 250; page += 1) {
            options?.onProgress?.(page, 500);
          }
          // Pause past the 150 ms throttle window so trailing page 250 flushes reliably.
          await new Promise((r) => setTimeout(r, 260));
          for (let page = 251; page <= 500; page += 1) {
            options?.onProgress?.(page, 500);
          }
          return [{ page_number: 1, section_title: 'Página 1', content: 'Texto' }];
        },
        replaceBookContentIndex: async (input) => {
          markIndexed();
          return makeFakeIndexStatus(input.item_id);
        },
      });

      enqueueBooks([
        {
          id: 'throttled-pdf',
          title: 'PDF Largo',
          file_path: 'books/throttled-pdf.pdf',
          file_format: 'pdf',
          file_size: 4096,
        },
      ]);

      await indexedPromise;
      for (let i = 0; i < 40; i += 1) {
        if (!getIndexingSnapshot().isRunning) break;
        await new Promise((r) => setTimeout(r, 10));
      }

      expect(getIndexingSnapshot().isRunning).toBe(false);
      expect(progressEvents.length).toBeGreaterThanOrEqual(2);
      expect(progressEvents.length).toBeLessThanOrEqual(10);
      expect(progressEvents[0]).toEqual({ unit: 1, total: 500 });
      expect(progressEvents.some((e) => e.unit === 250 && e.total === 500)).toBe(true);
      expect(progressEvents[progressEvents.length - 1]).toEqual({
        unit: 500,
        total: 500,
      });
    } finally {
      unsubscribe();
    }
  });
});

describe('articleExtractor single parse & linear XHTML serialization', () => {
  test('calls DOMParser.parseFromString only once when extracting readable HTML', () => {
    const win = new Window();
    try {
      const innerParser = new win.DOMParser() as unknown as DOMParser;
      let parseCalls = 0;
      const countingParser = {
        parseFromString: (str: string, type: DOMParserSupportedType) => {
          parseCalls += 1;
          return innerParser.parseFromString(str, type);
        },
      } as unknown as DOMParser;
      const doc = win.document as unknown as Document;

      const html = `<!DOCTYPE html>
      <html lang="es">
        <head><title>Prueba de Parseo</title></head>
        <body>
          <article>
            <h1>Prueba de Parseo</h1>
            <p>Este artículo tiene suficiente texto para que Readability lo extraiga correctamente sin necesidad de re-parsear el HTML resultante una segunda vez en el hilo principal.</p>
            <h2>Sección intermedia</h2>
            <p>Un segundo párrafo completo con detalles útiles y un enlace <a href="https://example.org/info">externo</a> para verificar el recorrido directo del árbol DOM.</p>
          </article>
        </body>
      </html>`;

      const article = extractReadableArticleFromHtml(
        html,
        'https://example.org/post',
        countingParser,
        doc,
      );

      expect(parseCalls).toBe(1);
      expect(article.title).toBe('Prueba de Parseo');
      expect(article.tocEntries).toEqual([{ id: 'sec-1', label: 'Sección intermedia', depth: 1 }]);
      const wrapped = `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><body>${article.bodyXhtml}</body></html>`;
      expect(
        innerParser
          .parseFromString(wrapped, 'application/xhtml+xml')
          .getElementsByTagName('parsererror').length,
      ).toBe(0);
    } finally {
      win.close();
    }
  });

  test('serializeNodeToXhtml serializes large sibling trees linearly with valid XML escaping', () => {
    const win = new Window();
    try {
      const doc = win.document as unknown as Document;
      const root = doc.createElement('div');
      for (let i = 0; i < 3000; i += 1) {
        const p = doc.createElement('p');
        p.setAttribute('id', `p-${i}`);
        p.setAttribute('data-note', `a "q" & '${i}'`);
        p.textContent = `Párrafo <${i}> & texto`;
        root.appendChild(p);
      }

      // Warm up serializer once before measuring to avoid cold JIT spikes under --isolate.
      const warmupNode = doc.createElement('p');
      warmupNode.textContent = 'warmup';
      serializeNodeToXhtml(warmupNode);

      const start = performance.now();
      const xml = serializeNodeToXhtml(root);
      const elapsedMs = performance.now() - start;

      expect(
        xml.startsWith(
          '<div><p id="p-0" data-note="a &quot;q&quot; &amp; &#39;0&#39;">Párrafo &lt;0&gt; &amp; texto</p>',
        ),
      ).toBe(true);
      expect(xml.endsWith('Párrafo &lt;2999&gt; &amp; texto</p></div>')).toBe(true);
      expect(elapsedMs).toBeLessThan(2000);
    } finally {
      win.close();
    }
  });
});

describe('webArticleService cover re-download skip', () => {
  test('omits coverImageUrl when previewCoverBytes is loaded unless leadImageUrl is already in imageUrls', async () => {
    const win = new Window();
    const g = globalThis as unknown as {
      window?: unknown;
      __TAURI_INTERNALS__?: {
        invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
      };
    };
    const prevWindow = Object.getOwnPropertyDescriptor(g, 'window');
    const prevTauri = Object.getOwnPropertyDescriptor(g, '__TAURI_INTERNALS__');
    const capturedInputs: SaveWebArticleEpubInput[] = [];

    try {
      const internals = {
        invoke: async (cmd: string, args?: Record<string, unknown>) => {
          if (cmd === 'save_web_article_epub') {
            const input = args?.input as SaveWebArticleEpubInput;
            capturedInputs.push(input);
            return {
              itemId: input.itemId,
              filePath: `books/${input.itemId}.epub`,
              fileSize: 1024,
              fileHash: 'a'.repeat(64),
              embeddedImages: 0,
              failedImages: 0,
              hasCover: Boolean(input.coverImageUrl),
            };
          }
          if (cmd === 'db_create_item') {
            const input = args?.input as Record<string, unknown>;
            return {
              ...input,
              cover_path: input.cover_path ?? null,
              cover_preset: null,
              current_page: 0,
              is_favorite: 0,
              rating: null,
              notes: '',
              created_at: '2026-12-27T00:00:00Z',
              updated_at: '2026-12-27T00:00:00Z',
              last_opened_at: null,
              finished_at: null,
              shelves: [],
              tags: [],
            };
          }
          if (cmd === 'db_index_epub_book') {
            return makeFakeIndexStatus(String(args?.itemId ?? 'art'));
          }
          return null;
        },
      };
      (win as unknown as { __TAURI_INTERNALS__: typeof internals }).__TAURI_INTERNALS__ = internals;
      g.window = win;
      g.__TAURI_INTERNALS__ = internals;

      const baseArticle = {
        title: 'Artículo',
        author: 'Ada',
        siteName: 'Blog',
        sourceUrl: 'https://example.org/a',
        publishedAt: '2026-12-20',
        language: 'es',
        excerpt: 'Resumen',
        wordCount: 100,
        readingMinutes: 1,
        leadImageUrl: 'https://example.org/hero.jpg',
        bodyXhtml: '<p>Hola</p>',
        imageUrls: ['https://example.org/inline.png'],
        tocEntries: [],
      };

      // Case 1: previewCoverBytes already loaded and lead image is NOT in body -> skip re-download.
      await saveWebArticleToLibrary({
        article: baseArticle,
        title: 'Artículo',
        author: 'Ada',
        status: 'inbox',
        shelfIds: [],
        tagIds: [],
        includeImages: true,
        useExtractedCover: true,
        previewCoverBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      });
      expect(capturedInputs[0]?.coverImageUrl).toBeNull();

      // Case 2: previewCoverBytes loaded AND lead image IS already in body imageUrls -> keep for cover-image flag (deduped in Rust).
      await saveWebArticleToLibrary({
        article: {
          ...baseArticle,
          imageUrls: ['https://example.org/hero.jpg'],
        },
        title: 'Artículo',
        author: 'Ada',
        status: 'inbox',
        shelfIds: [],
        tagIds: [],
        includeImages: true,
        useExtractedCover: true,
        previewCoverBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      });
      expect(capturedInputs[1]?.coverImageUrl).toBe('https://example.org/hero.jpg');

      // Case 3: previewCoverBytes missing -> Rust fetches leadImageUrl as fallback.
      await saveWebArticleToLibrary({
        article: baseArticle,
        title: 'Artículo',
        author: 'Ada',
        status: 'inbox',
        shelfIds: [],
        tagIds: [],
        includeImages: false,
        useExtractedCover: true,
        previewCoverBytes: null,
      });
      expect(capturedInputs[2]?.coverImageUrl).toBe('https://example.org/hero.jpg');
    } finally {
      win.close();
      if (prevWindow) Object.defineProperty(g, 'window', prevWindow);
      else delete g.window;
      if (prevTauri) Object.defineProperty(g, '__TAURI_INTERNALS__', prevTauri);
      else delete g.__TAURI_INTERNALS__;
    }
  });
});
