import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MarkdownPreview } from '@/components/ui/markdown-preview';
import {
  captureEpubSelectionAnchor,
  clearEpubCssHighlights,
  EPUB_CSS_HIGHLIGHT_ACTIVE_NAME,
  getEpubCssHighlightName,
  paintEpubHighlights,
  parseEpubHighlightAnchor,
  parsePdfHighlightAnchor,
  resolveEpubAnchorRange,
  serializeEpubHighlightAnchor,
  serializePdfHighlightAnchor,
} from '@/features/reader/lib/highlightAnchors';
import { isSafeBookProtocolUrl } from '@/lib/validation';
import {
  resolveRelativePath,
  sanitizeChapterMarkupToHtml,
  splitHref,
} from '@/services/epubSanitizer';
import { buildBookProtocolUrl, buildEpubAssetUrl } from '@/services/fileService';
import type { Highlight } from '@/types/domain';

describe('Phase 3 PDF & EPUB highlight anchors', () => {
  test('serializes, clamps, and parses PDF highlight anchors cleanly', () => {
    const serialized = serializePdfHighlightAnchor(
      4,
      [
        { x: -10, y: 50, width: 220, height: 40 },
        { x: 100, y: 200, width: 0, height: 20 },
      ],
      { width: 500, height: 1000 },
    );
    expect(serialized).not.toBeNull();

    const parsed = parsePdfHighlightAnchor(serialized);
    expect(parsed).toEqual({
      v: 1,
      kind: 'pdf',
      page: 4,
      rects: [{ x: 0, y: 0.05, w: 0.42, h: 0.04 }],
    });

    expect(parsePdfHighlightAnchor('not-json')).toBeNull();
    expect(parsePdfHighlightAnchor('{"v":1,"kind":"pdf","page":0,"rects":[]}')).toBeNull();
    expect(
      serializePdfHighlightAnchor(0, [{ x: 0, y: 0, width: 10, height: 10 }], {
        width: 100,
        height: 100,
      }),
    ).toBeNull();
  });

  test('parses v1 JSON EPUB anchors and legacy chapter:N markers', () => {
    const jsonAnchor = serializeEpubHighlightAnchor({
      chapter: 3,
      start: 18,
      end: 39,
      prefix: 'un sistema ',
      suffix: ' en equilibrio',
    });
    expect(parseEpubHighlightAnchor(jsonAnchor)).toEqual({
      v: 1,
      kind: 'epub',
      chapter: 3,
      start: 18,
      end: 39,
      prefix: 'un sistema ',
      suffix: ' en equilibrio',
    });
    expect(parseEpubHighlightAnchor('chapter:12')).toEqual({
      legacy: true,
      chapter: 12,
    });
    expect(parseEpubHighlightAnchor('chapter:0')).toBeNull();
    expect(
      parseEpubHighlightAnchor('{"v":1,"kind":"epub","chapter":1,"start":5,"end":3}'),
    ).toBeNull();
  });

  test('captures DOM selection offsets, resolves exact/shifted ranges, and populates CSS.highlights', () => {
    const win = new Window();
    const g = globalThis as unknown as {
      NodeFilter?: unknown;
      Range?: unknown;
      CSS?: unknown;
      Highlight?: unknown;
    };
    const prevNodeFilter = Object.getOwnPropertyDescriptor(g, 'NodeFilter');
    const prevRange = Object.getOwnPropertyDescriptor(g, 'Range');
    const prevCss = Object.getOwnPropertyDescriptor(g, 'CSS');
    const prevHighlight = Object.getOwnPropertyDescriptor(g, 'Highlight');

    const registry = new Map<
      string,
      { ranges: unknown[]; clear: () => void; add: (r: unknown) => void }
    >();
    class MockHighlight {
      ranges: unknown[];
      constructor(...ranges: unknown[]) {
        this.ranges = ranges;
      }
      add(range: unknown) {
        this.ranges.push(range);
      }
      clear() {
        this.ranges = [];
      }
    }

    try {
      g.NodeFilter = win.NodeFilter;
      g.Range = win.Range;
      g.Highlight = MockHighlight;
      g.CSS = {
        highlights: {
          set: (
            name: string,
            bucket: { ranges: unknown[]; clear: () => void; add: (r: unknown) => void },
          ) => registry.set(name, bucket),
          delete: (name: string) => registry.delete(name),
        },
      };

      const container = win.document.createElement('div');
      container.innerHTML =
        '<p>La estructura <strong>local-first</strong> preserva control total.</p><p>Texto repetido: clave exacta en el segundo bloque.</p>';
      win.document.body.appendChild(container);

      const strongText = container.querySelector('strong')?.firstChild;
      expect(strongText).not.toBeNull();
      if (!strongText) {
        throw new Error('Expected text node inside <strong>');
      }

      const selectionRange = win.document.createRange();
      selectionRange.setStart(strongText as Parameters<typeof selectionRange.setStart>[0], 0);
      selectionRange.setEnd(
        strongText as Parameters<typeof selectionRange.setEnd>[0],
        'local-first'.length,
      );

      const capturedRaw = captureEpubSelectionAnchor(
        container as unknown as HTMLElement,
        selectionRange as unknown as Range,
        2,
      );
      expect(capturedRaw).not.toBeNull();
      const captured = parseEpubHighlightAnchor(capturedRaw);
      expect(captured && !('legacy' in captured)).toBe(true);
      if (!captured || 'legacy' in captured) {
        throw new Error('Expected structured EPUB anchor');
      }

      // Exact offset resolution
      const exactResolved = resolveEpubAnchorRange(
        container as unknown as HTMLElement,
        captured,
        'local-first',
      );
      expect(exactResolved?.toString()).toBe('local-first');

      // Shifted text fallback using prefix/suffix context
      const shiftedContainer = win.document.createElement('div');
      shiftedContainer.innerHTML =
        '<p>Nuevo prefijo largo: local-first al inicio.</p><p>La estructura local-first preserva control.</p>';
      win.document.body.appendChild(shiftedContainer);

      const shiftedResolved = resolveEpubAnchorRange(
        shiftedContainer as unknown as HTMLElement,
        captured,
        'local-first',
      );
      expect(shiftedResolved?.toString()).toBe('local-first');

      // CSS.highlights registration and cleanup
      const entry: Highlight = {
        id: 'hl-1',
        item_id: 'book-1',
        page_number: 2,
        location_cfi: capturedRaw,
        quote_text: 'local-first',
        note_markdown: '',
        color: 'amber',
        created_at: '2026-12-14T00:00:00Z',
        updated_at: '2026-12-14T00:00:00Z',
      };
      const resolvedMap = paintEpubHighlights(
        container as unknown as HTMLElement,
        2,
        [entry],
        'hl-1',
      );
      expect(resolvedMap.size).toBe(1);
      expect(registry.get(getEpubCssHighlightName('amber'))?.ranges.length).toBe(1);
      expect(registry.get(EPUB_CSS_HIGHLIGHT_ACTIVE_NAME)?.ranges.length).toBe(1);

      clearEpubCssHighlights();
      expect(registry.size).toBe(0);
    } finally {
      win.close();
      if (prevNodeFilter) Object.defineProperty(g, 'NodeFilter', prevNodeFilter);
      else delete g.NodeFilter;
      if (prevRange) Object.defineProperty(g, 'Range', prevRange);
      else delete g.Range;
      if (prevCss) Object.defineProperty(g, 'CSS', prevCss);
      else delete g.CSS;
      if (prevHighlight) Object.defineProperty(g, 'Highlight', prevHighlight);
      else delete g.Highlight;
    }
  });
});

describe('Phase 3 EPUB sanitizer & librory-book:// URL builders', () => {
  test('resolves relative paths, splits hashes, and rewrites chapter assets onto librory-book:// URLs', () => {
    expect(splitHref('../Text/ch2.xhtml#sec_4')).toEqual({
      pathPart: '../Text/ch2.xhtml',
      hashPart: 'sec_4',
    });
    expect(resolveRelativePath('OEBPS/Text/ch1.xhtml', '../Images/cover.webp#top')).toBe(
      'OEBPS/Images/cover.webp',
    );

    const win = new Window();
    try {
      const parser = new win.DOMParser();
      const doc = parser.parseFromString(
        `<body>
          <script>alert(1)</script>
          <p><a href="../Text/ch2.xhtml#intro">Capítulo 2</a></p>
          <img src="../Images/diagram.png" onclick="evil()" alt="Diagrama"/>
          <svg><image href="../Images/cover.jpg"/></svg>
          <img src="../Images/bad.svg"/>
        </body>`,
        'text/html',
      );

      const html = sanitizeChapterMarkupToHtml(
        doc as unknown as Document,
        'OEBPS/Text/ch1.xhtml',
        (zipPath) =>
          zipPath.endsWith('.svg')
            ? null
            : `http://librory-book.localhost/epub/item-1/asset/${zipPath}`,
        win.document as unknown as Document,
      );

      expect(html).not.toContain('<script');
      expect(html).not.toContain('onclick');
      expect(html).not.toContain('bad.svg');
      expect(html).toContain('data-epub-path="OEBPS/Text/ch2.xhtml"');
      expect(html).toContain('data-epub-hash="intro"');
      expect(html).toContain(
        'src="http://librory-book.localhost/epub/item-1/asset/OEBPS/Images/diagram.png"',
      );
      expect(html).toContain(
        'src="http://librory-book.localhost/epub/item-1/asset/OEBPS/Images/cover.jpg"',
      );
    } finally {
      win.close();
    }
  });

  test('builds safe librory-book:// URLs and rejects traversal or SVG assets', () => {
    const g = globalThis as unknown as {
      window?: unknown;
      __TAURI_INTERNALS__?: unknown;
    };
    const prevWindow = Object.getOwnPropertyDescriptor(g, 'window');
    const prevTauri = Object.getOwnPropertyDescriptor(g, '__TAURI_INTERNALS__');

    try {
      const mockTauri = {
        convertFileSrc: (filePath: string, protocol = 'asset') =>
          `${protocol}://localhost/${filePath.split('/').map(encodeURIComponent).join('/')}`,
      };
      g.window = { __TAURI_INTERNALS__: mockTauri };
      g.__TAURI_INTERNALS__ = mockTauri;

      const pdfUrl = buildBookProtocolUrl('books/abc_123.pdf');
      expect(isSafeBookProtocolUrl(pdfUrl)).toBe(true);
      expect(pdfUrl).toBe('librory-book://localhost/books/abc_123.pdf');

      expect(buildBookProtocolUrl('sample/demo.pdf')).toBeNull();
      expect(buildBookProtocolUrl('../secret.pdf')).toBeNull();

      const assetUrl = buildEpubAssetUrl('books/abc_123.epub', 'OEBPS/Images/fig 1.png');
      expect(isSafeBookProtocolUrl(assetUrl)).toBe(true);
      expect(assetUrl).toBe('librory-book://localhost/epub/abc_123/asset/OEBPS/Images/fig%201.png');

      expect(buildEpubAssetUrl('books/abc_123.epub', '../secret.png')).toBeNull();
      expect(buildEpubAssetUrl('books/abc_123.epub', 'OEBPS/vector.svg')).toBeNull();
      expect(buildEpubAssetUrl('books/abc_123.pdf', 'OEBPS/fig.png')).toBeNull();
    } finally {
      if (prevWindow) Object.defineProperty(g, 'window', prevWindow);
      else delete g.window;
      if (prevTauri) Object.defineProperty(g, '__TAURI_INTERNALS__', prevTauri);
      else delete g.__TAURI_INTERNALS__;
    }
  });
});

describe('Phase 3 MarkdownPreview nested lists & link guard', () => {
  test('renders nested mixed lists, balanced-paren links, and avoids nested interactive elements', async () => {
    const win = new Window();
    const g = globalThis as unknown as {
      window?: unknown;
      document?: unknown;
      HTMLElement?: unknown;
      IS_REACT_ACT_ENVIRONMENT?: boolean;
    };
    const prevWindow = Object.getOwnPropertyDescriptor(g, 'window');
    const prevDocument = Object.getOwnPropertyDescriptor(g, 'document');
    const prevHtmlElement = Object.getOwnPropertyDescriptor(g, 'HTMLElement');
    const prevAct = Object.getOwnPropertyDescriptor(g, 'IS_REACT_ACT_ENVIRONMENT');

    try {
      g.window = win;
      g.document = win.document;
      g.HTMLElement = win.HTMLElement;
      g.IS_REACT_ACT_ENVIRONMENT = true;

      const md = [
        '1. Primer paso',
        '  - Subpunto A',
        '    1. Detalle 1',
        '    2. Detalle 2',
        '  - Subpunto B',
        '2. Segundo paso',
        '',
        'Ver [Artículo](https://es.wikipedia.org/wiki/Java_(lenguaje)) y [doble [interno](https://example.org)](https://example.org/outer).',
      ].join('\n');

      const container = win.document.createElement('div');
      win.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);

      await act(async () => {
        root.render(
          createElement(MarkdownPreview, {
            content: md,
            variant: 'document',
            onWikilinkClick: () => {},
          }),
        );
      });

      const rootOl = container.querySelector('ol');
      expect(rootOl).not.toBeNull();
      expect(rootOl?.querySelectorAll(':scope > li').length).toBe(2);
      const nestedUl = rootOl?.querySelector('li > ul') ?? null;
      expect(nestedUl).not.toBeNull();
      expect(nestedUl?.querySelectorAll(':scope > li').length).toBe(2);
      const nestedOl = nestedUl?.querySelector('li > ol') ?? null;
      expect(nestedOl).not.toBeNull();
      expect(nestedOl?.querySelectorAll(':scope > li').length).toBe(2);

      const anchors = Array.from(container.querySelectorAll('a'));
      const wikiAnchor = anchors.find((a) => a.textContent === 'Artículo');
      expect(wikiAnchor?.getAttribute('href')).toBe(
        'https://es.wikipedia.org/wiki/Java_(lenguaje)',
      );

      for (const anchor of anchors) {
        expect(anchor.querySelector('a, button')).toBeNull();
      }

      await act(async () => {
        root.unmount();
      });
    } finally {
      win.close();
      if (prevWindow) Object.defineProperty(g, 'window', prevWindow);
      else delete g.window;
      if (prevDocument) Object.defineProperty(g, 'document', prevDocument);
      else delete g.document;
      if (prevHtmlElement) Object.defineProperty(g, 'HTMLElement', prevHtmlElement);
      else delete g.HTMLElement;
      if (prevAct) Object.defineProperty(g, 'IS_REACT_ACT_ENVIRONMENT', prevAct);
      else delete g.IS_REACT_ACT_ENVIRONMENT;
    }
  });
});
