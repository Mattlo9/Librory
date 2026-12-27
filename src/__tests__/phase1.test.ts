import { afterEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { extractUpdaterNotesFromMarkdown } from '../../.github/scripts/build-latest-json.mjs';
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
  onItemIndexed,
} from '@/services/bookIndexingService';
import { useIndexingStore } from '@/store/indexingStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useSelectionStore } from '@/store/selectionStore';
import type { BookIndexStatus } from '@/types/domain';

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

describe('Book indexing runGeneration cancellation', () => {
  afterEach(() => {
    cancelIndexing();
    __setIndexingDepsForTest(null);
  });

  test('cancelIndexing + immediate enqueueBooks supersedes stale worker generation cleanly', async () => {
    let resolveFirstIndex!: (status: BookIndexStatus) => void;
    const savedStatuses: Array<{ itemId: string; status: string }> = [];
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((res) => {
      firstStarted = res;
    });
    const unsubscribe = onItemIndexed((itemId, status) => {
      savedStatuses.push({ itemId, status });
    });

    try {
      __setIndexingDepsForTest({
        indexEpubBook: (itemId) => {
          if (itemId === 'book-1') {
            firstStarted();
            return new Promise<BookIndexStatus>((resolve) => {
              resolveFirstIndex = resolve;
            });
          }
          return Promise.resolve({
            item_id: itemId,
            status: 'indexed',
            section_count: 1,
            word_count: 12,
            error_message: '',
            indexed_at: '2026-12-13T00:00:00Z',
          });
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
      resolveFirstIndex({
        item_id: 'book-1',
        status: 'indexed',
        section_count: 1,
        word_count: 8,
        error_message: '',
        indexed_at: '2026-12-13T00:00:00Z',
      });

      for (let i = 0; i < 40; i += 1) {
        if (
          savedStatuses.some((s) => s.itemId === 'book-2') &&
          !useIndexingStore.getState().isRunning
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }

      expect(savedStatuses).toEqual([{ itemId: 'book-2', status: 'indexed' }]);
      expect(useIndexingStore.getState().isRunning).toBe(false);
      expect(useIndexingStore.getState().queuedCount).toBe(0);
    } finally {
      unsubscribe();
    }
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
      g.__TAURI_INTERNALS__ = (
        win as unknown as { __TAURI_INTERNALS__: unknown }
      ).__TAURI_INTERNALS__;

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
