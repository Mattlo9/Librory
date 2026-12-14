import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { Window } from 'happy-dom';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  extractUpdaterNotesFromMarkdown,
} from '../../.github/scripts/build-latest-json.mjs';
import {
  __resetAppDataDirSingletonForTest,
  useAssetUrl,
} from '@/features/library/hooks/useAssetUrl';
import { useGlobalShortcuts } from '@/features/library/hooks/useGlobalShortcuts';
import { formatLocalDateKey, parseLocalDateKey } from '@/lib/date';
import { hasOpenModalDialog } from '@/lib/dom';
import {
  __setIndexingDepsForTest,
  cancelIndexing,
  enqueueBooks,
} from '@/services/bookIndexingService';
import { extractEpubTextSections } from '@/services/bookTextExtractor';
import { useIndexingStore } from '@/store/indexingStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useSelectionStore } from '@/store/selectionStore';

describe('Date helpers (Phase 1 startup split & calendar guard)', () => {
  test('formatLocalDateKey formats local dates and parseLocalDateKey rejects calendar rollovers', () => {
    const sample = new Date(2026, 11, 5, 23, 59, 0);
    expect(formatLocalDateKey(sample)).toBe('2026-12-05');

    const leap = parseLocalDateKey('2024-02-29');
    expect(leap).not.toBeNull();
    expect(leap?.getMonth()).toBe(1);
    expect(leap?.getDate()).toBe(29);

    expect(parseLocalDateKey('2026-02-29')).toBeNull();
    expect(parseLocalDateKey('2026-02-31')).toBeNull();
    expect(parseLocalDateKey('2026-04-31')).toBeNull();
    expect(parseLocalDateKey('bad-date')).toBeNull();
  });
});

describe('Book indexing runGeneration & EPUB ZIP filtering', () => {
  afterEach(() => {
    cancelIndexing();
    __setIndexingDepsForTest(null);
  });

  test('cancelIndexing + immediate enqueueBooks supersedes stale worker generation cleanly', async () => {
    let resolveFirstRead!: (bytes: Uint8Array) => void;
    const savedStatuses: Array<{ itemId: string; status: string }> = [];
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((res) => {
      firstStarted = res;
    });

    __setIndexingDepsForTest({
      readStoredFileBytes: (path) => {
        if (path === 'books/book-1.epub') {
          firstStarted();
          return new Promise<Uint8Array>((resolve) => {
            resolveFirstRead = resolve;
          });
        }
        return Promise.resolve(new Uint8Array([1, 2, 3]));
      },
      extractEpubTextSections: async () => [
        { page_number: 1, section_title: 'Cap 1', content: 'Contenido válido.' },
      ],
      replaceBookContentIndex: async (input) => {
        savedStatuses.push({
          itemId: input.item_id,
          status: input.status ?? 'indexed',
        });
        return {
          item_id: input.item_id,
          status: input.status ?? 'indexed',
          section_count: input.sections.length,
          word_count: 2,
          error_message: '',
          indexed_at: '2026-12-13T00:00:00Z',
        };
      },
    });

    enqueueBooks([
      {
        id: 'book-1',
        title: 'Libro 1',
        file_path: 'books/book-1.epub',
        file_format: 'epub',
        file_size: 1024,
      },
    ]);

    await firstStartedPromise;
    cancelIndexing();

    // Immediately re-enqueue another book before first worker settles
    enqueueBooks([
      {
        id: 'book-2',
        title: 'Libro 2',
        file_path: 'books/book-2.epub',
        file_format: 'epub',
        file_size: 1024,
      },
    ]);

    // Stale read finally settles after cancel + re-enqueue
    resolveFirstRead(new Uint8Array([9, 9, 9]));

    for (let i = 0; i < 40; i += 1) {
      if (savedStatuses.some((s) => s.itemId === 'book-2') && !useIndexingStore.getState().isRunning) {
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }

    expect(savedStatuses).toEqual([{ itemId: 'book-2', status: 'indexed' }]);
    expect(useIndexingStore.getState().isRunning).toBe(false);
    expect(useIndexingStore.getState().queuedCount).toBe(0);
  });

  test('extractEpubTextSections skips non-text ZIP assets and parses adversarial NCX linearly', async () => {
    const entries: Record<string, Uint8Array> = {
      'META-INF/container.xml': strToU8(
        `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      ),
      'OEBPS/content.opf': strToU8(
        `<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="ch1"/></spine></package>`,
      ),
      'OEBPS/toc.ncx': strToU8(
        `<ncx><navMap><navPoint id="n1"><navLabel><text>Capítulo de prueba</text></navLabel><content src="ch1.xhtml"/></navPoint>${'<navPoint id="bad"><navLabel><text>Trap'.repeat(5_000)}</navMap></ncx>`,
      ),
      'OEBPS/ch1.xhtml': strToU8(
        `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Epistemología verificada en EPUB ilustrado.</p></body></html>`,
      ),
    };

    // Exceed default 2,000-entry limit with binary images that must be skipped pre-decompression
    const dummyImg = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    for (let i = 0; i < 2_100; i += 1) {
      entries[`OEBPS/images/fig-${i}.png`] = dummyImg;
    }

    const epubZip = zipSync(entries, { level: 0 });
    const start = performance.now();
    const sections = await extractEpubTextSections(epubZip);
    const elapsed = performance.now() - start;

    expect(sections.length).toBe(1);
    expect(sections[0]?.section_title).toBe('Capítulo de prueba');
    expect(sections[0]?.content).toContain('Epistemología verificada');
    expect(elapsed).toBeLessThan(1_000);
  });
});

describe('UI hooks hardening (useAssetUrl singleton & useGlobalShortcuts modal guard)', () => {
  test('useAssetUrl fetches appDataDir once globally across multiple consumers', async () => {
    const win = new Window();
    const g = globalThis as unknown as {
      window?: unknown;
      document?: unknown;
      HTMLElement?: unknown;
      IS_REACT_ACT_ENVIRONMENT?: boolean;
      __TAURI_INTERNALS__?: unknown;
    };
    const prevWindow = Object.getOwnPropertyDescriptor(g, 'window');
    const prevDocument = Object.getOwnPropertyDescriptor(g, 'document');
    const prevHtmlElement = Object.getOwnPropertyDescriptor(g, 'HTMLElement');
    const prevAct = Object.getOwnPropertyDescriptor(g, 'IS_REACT_ACT_ENVIRONMENT');
    const prevTauri = Object.getOwnPropertyDescriptor(g, '__TAURI_INTERNALS__');

    let loaderCalls = 0;
    const resolvedUrls: Array<string | null> = [];

    try {
      (win as unknown as { __TAURI_INTERNALS__: Record<string, unknown> }).__TAURI_INTERNALS__ = {
        convertFileSrc: (filePath: string) => `asset://localhost/${encodeURIComponent(filePath)}`,
      };
      g.window = win;
      g.document = win.document;
      g.HTMLElement = win.HTMLElement;
      g.IS_REACT_ACT_ENVIRONMENT = true;
      g.__TAURI_INTERNALS__ = (win as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__;

      __resetAppDataDirSingletonForTest(async () => {
        loaderCalls += 1;
        return 'C:\\Users\\Test\\AppData\\Roaming\\com.librory.app';
      });

      function CoverProbe({ idx }: { idx: number }) {
        const url = useAssetUrl(`covers/book_${idx}.webp`);
        resolvedUrls[idx] = url;
        return createElement('div', null, url ?? 'pending');
      }

      function GridProbe() {
        return createElement(
          'div',
          null,
          Array.from({ length: 12 }, (_, idx) => createElement(CoverProbe, { key: idx, idx })),
        );
      }

      const container = win.document.createElement('div');
      win.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);

      await act(async () => {
        root.render(createElement(GridProbe));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(loaderCalls).toBe(1);
      expect(resolvedUrls.length).toBe(12);
      expect(resolvedUrls.every((u) => typeof u === 'string' && u.startsWith('asset://'))).toBe(
        true,
      );

      await act(async () => {
        root.unmount();
      });
    } finally {
      __resetAppDataDirSingletonForTest();
      win.close();
      if (prevWindow) Object.defineProperty(g, 'window', prevWindow);
      else delete g.window;
      if (prevDocument) Object.defineProperty(g, 'document', prevDocument);
      else delete g.document;
      if (prevHtmlElement) Object.defineProperty(g, 'HTMLElement', prevHtmlElement);
      else delete g.HTMLElement;
      if (prevAct) Object.defineProperty(g, 'IS_REACT_ACT_ENVIRONMENT', prevAct);
      else delete g.IS_REACT_ACT_ENVIRONMENT;
      if (prevTauri) Object.defineProperty(g, '__TAURI_INTERNALS__', prevTauri);
      else delete g.__TAURI_INTERNALS__;
    }
  });

  test('useGlobalShortcuts blocks shortcuts while a modal dialog is open', async () => {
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

      useNavigationStore.setState({
        activeSection: 'inbox',
        readerTarget: null,
        selectedItemId: null,
        commandPaletteOpen: false,
      });
      useSelectionStore.setState({
        selectionMode: false,
        selectedItemIds: [],
      });

      let importCalls = 0;
      let selectAllCalls = 0;

      function ShortcutHarness() {
        useGlobalShortcuts(
          true,
          () => {
            importCalls += 1;
          },
          () => {
            selectAllCalls += 1;
          },
        );
        return createElement('div');
      }

      const container = win.document.createElement('div');
      win.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);

      await act(async () => {
        root.render(createElement(ShortcutHarness));
      });

      // Simulate an open dialog
      const modal = win.document.createElement('div');
      modal.setAttribute('role', 'dialog');
      win.document.body.appendChild(modal);
      expect(hasOpenModalDialog()).toBe(true);

      const fireKey = (init: {
        key: string;
        ctrlKey?: boolean;
        shiftKey?: boolean;
        altKey?: boolean;
      }) => {
        const HappyKeyboardEvent = win.KeyboardEvent as unknown as new (
          type: string,
          eventInit: Record<string, unknown>,
        ) => Parameters<typeof win.dispatchEvent>[0];
        win.dispatchEvent(
          new HappyKeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            ...init,
          }),
        );
      };

      fireKey({ key: 'a', ctrlKey: true });
      fireKey({ key: 'i', ctrlKey: true });
      fireKey({ key: 'f', ctrlKey: true, shiftKey: true });
      fireKey({ key: '3', altKey: true });
      fireKey({ key: 'k', ctrlKey: true });

      expect(selectAllCalls).toBe(0);
      expect(importCalls).toBe(0);
      expect(useNavigationStore.getState().activeSection).toBe('inbox');
      expect(useNavigationStore.getState().commandPaletteOpen).toBe(false);

      // Ctrl+K should still allow closing if Command Palette itself is open
      useNavigationStore.setState({ commandPaletteOpen: true });
      fireKey({ key: 'k', ctrlKey: true });
      expect(useNavigationStore.getState().commandPaletteOpen).toBe(false);

      // Removing modal restores shortcuts
      modal.remove();
      expect(hasOpenModalDialog()).toBe(false);

      fireKey({ key: 'a', ctrlKey: true });
      fireKey({ key: 'i', ctrlKey: true });
      fireKey({ key: '3', altKey: true });
      expect(selectAllCalls).toBe(1);
      expect(importCalls).toBe(1);
      expect(useNavigationStore.getState().activeSection).toBe('recent');

      await act(async () => {
        root.unmount();
      });
    } finally {
      useNavigationStore.setState({
        activeSection: 'all',
        readerTarget: null,
        selectedItemId: null,
        commandPaletteOpen: false,
      });
      useSelectionStore.setState({
        selectionMode: false,
        selectedItemIds: [],
      });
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

describe('Release notes updater summary extraction', () => {
  test('extracts clean single-paragraph plain text summary without headings or Markdown formatting', () => {
    const md = `## Novedades en Librory v0.4.2

Esta actualización mejora el **arranque**, añade filtros en \`SQLite FTS5\` y refuerza la cobertura de [pruebas](https://example.org).

### Rendimiento y arranque
- Arranque más rápido.`;

    expect(extractUpdaterNotesFromMarkdown(md)).toBe(
      'Esta actualización mejora el arranque, añade filtros en SQLite FTS5 y refuerza la cobertura de pruebas.',
    );
  });
});
