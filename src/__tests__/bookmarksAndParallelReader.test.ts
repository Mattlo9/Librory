import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import {
  clearEpubCssHighlights,
  EPUB_CSS_HIGHLIGHT_ACTIVE_NAME,
  getEpubCssHighlightName,
  paintEpubHighlights,
  parseEpubBookmarkScrollRatio,
  serializeEpubBookmarkScrollRatio,
} from '@/features/reader/lib/highlightAnchors';
import { READER_WORKSPACE_STORAGE_KEY } from '@/lib/storageKeys';
import { createBookmark, updateBookmark } from '@/services/bookmarkRepository';
import { useNavigationStore } from '@/store/navigationStore';
import {
  DEFAULT_SPLIT_RATIO,
  MAX_READER_TABS,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  useReaderWorkspaceStore,
} from '@/store/readerWorkspaceStore';
import type { Highlight } from '@/types/domain';

describe('readerWorkspaceStore', () => {
  test('manages tabs, deduplication, cycling, closing, and max tab limit', () => {
    const store = useReaderWorkspaceStore.getState();
    store.resetWorkspace();

    const t1 = store.openTab('book-1', { page: 4 });
    expect(useReaderWorkspaceStore.getState().tabs.length).toBe(1);
    expect(useReaderWorkspaceStore.getState().activeTabId).toBe(t1.id);
    expect(t1.page).toBe(4);

    // Reopening the same item reuses the existing tab and bumps jumpNonce on explicit jump
    const t1Again = store.openTab('book-1', { page: 12 });
    expect(useReaderWorkspaceStore.getState().tabs.length).toBe(1);
    expect(t1Again.id).toBe(t1.id);
    expect(t1Again.page).toBe(12);
    expect(t1Again.jumpNonce > t1.jumpNonce).toBe(true);

    // Reopening the same item without explicit jump clears stale transient page
    const t1NoJump = store.openTab('book-1');
    expect(t1NoJump.page).toBeUndefined();
    expect(t1NoJump.searchQuery).toBeUndefined();

    // Re-apply explicit page jump, then switch away: transient page must clear
    store.openTab('book-1', { page: 12 });
    const t2 = store.openTab('book-2');
    const t3 = store.openTab('book-3');
    expect(useReaderWorkspaceStore.getState().tabs.length).toBe(3);
    expect(useReaderWorkspaceStore.getState().activeTabId).toBe(t3.id);

    // Cycle forward wraps to book-1, backward returns to book-3
    store.cycleTab(1);
    expect(useReaderWorkspaceStore.getState().activeTabId).toBe(t1.id);
    store.openTab('book-1', { page: 19 });
    expect(
      useReaderWorkspaceStore.getState().tabs.find((t) => t.id === t1.id)?.page,
    ).toBe(19);
    store.cycleTab(-1);
    expect(useReaderWorkspaceStore.getState().activeTabId).toBe(t3.id);
    expect(
      useReaderWorkspaceStore.getState().tabs.find((t) => t.id === t1.id)?.page,
    ).toBeUndefined();

    // Switching explicitly via setActiveTab clears previous tab's transient page
    store.openTab('book-3', { page: 25 });
    store.setActiveTab(t2.id);
    expect(
      useReaderWorkspaceStore.getState().tabs.find((t) => t.id === t3.id)?.page,
    ).toBeUndefined();

    // Close active tab selects neighbor
    const nextAfterClose = store.closeTab(t3.id);
    expect(nextAfterClose?.id).toBe(t2.id);
    expect(useReaderWorkspaceStore.getState().tabs.length).toBe(2);

    // Exceeding MAX_READER_TABS keeps bounded count and preserves active tab
    for (let i = 4; i <= MAX_READER_TABS + 5; i += 1) {
      store.openTab(`book-${i}`);
    }
    expect(useReaderWorkspaceStore.getState().tabs.length).toBe(MAX_READER_TABS);

    store.resetWorkspace();
  });

  test('manages split view, swap, ratio clamping, quotes, and deletion pruning', () => {
    const store = useReaderWorkspaceStore.getState();
    store.resetWorkspace();

    store.openTab('book-a', { page: 3 });
    store.openTab('book-b', { page: 8 });
    const firstTabId = useReaderWorkspaceStore.getState().tabs[0]?.id;
    expect(firstTabId !== undefined).toBe(true);
    if (firstTabId) {
      store.setActiveTab(firstTabId);
    }

    // Toggle split opens secondary note pane by default
    store.toggleSplit();
    expect(useReaderWorkspaceStore.getState().splitOpen).toBe(true);
    expect(useReaderWorkspaceStore.getState().splitPane).toEqual({
      kind: 'note',
      noteId: null,
    });

    // Sending a quote to split note stores ephemeral quote payload and consumes it
    store.sendQuoteToSplitNote({
      quote: 'Una cita importante',
      pageNumber: 3,
      unitLabel: 'pág.',
      itemTitle: 'Libro A',
    });
    const pendingQuote = useReaderWorkspaceStore.getState().pendingSplitNoteQuote;
    expect(pendingQuote?.quote).toBe('Una cita importante');
    expect(pendingQuote?.pageNumber).toBe(3);
    store.consumeSplitNoteQuote();
    expect(useReaderWorkspaceStore.getState().pendingSplitNoteQuote).toBeNull();

    // Open same document in split pane and verify swap is a no-op
    store.openSplitBook('book-a', { page: 20 });
    expect(useReaderWorkspaceStore.getState().splitPane?.kind).toBe('book');
    store.swapPanes();
    const afterSameSwap = useReaderWorkspaceStore.getState();
    expect(afterSameSwap.tabs.find((t) => t.id === afterSameSwap.activeTabId)?.itemId).toBe(
      'book-a',
    );

    // Open another book in split and swap panes cleanly
    store.openSplitBook('book-b', { page: 15 });
    store.swapPanes();
    const afterSwap = useReaderWorkspaceStore.getState();
    expect(afterSwap.tabs.find((t) => t.id === afterSwap.activeTabId)?.itemId).toBe(
      'book-b',
    );
    expect(afterSwap.splitPane?.kind).toBe('book');
    if (afterSwap.splitPane?.kind === 'book') {
      expect(afterSwap.splitPane.itemId).toBe('book-a');
    }

    // Clamp split ratio within [MIN_SPLIT_RATIO, MAX_SPLIT_RATIO]
    store.setSplitRatio(0.05);
    expect(useReaderWorkspaceStore.getState().splitRatio).toBe(MIN_SPLIT_RATIO);
    store.setSplitRatio(0.95);
    expect(useReaderWorkspaceStore.getState().splitRatio).toBe(MAX_SPLIT_RATIO);
    store.setSplitRatio(Number.NaN);
    expect(useReaderWorkspaceStore.getState().splitRatio).toBe(DEFAULT_SPLIT_RATIO);

    // Deleting a book prunes both primary tab and split pane references
    store.pruneDeletedItems(['book-a']);
    const afterDeleteBook = useReaderWorkspaceStore.getState();
    expect(afterDeleteBook.tabs.map((t) => t.itemId)).toEqual(['book-b']);
    expect(afterDeleteBook.splitOpen).toBe(false);
    expect(afterDeleteBook.splitPane).toBeNull();

    // Deleting an open note clears only splitPane.noteId
    store.openSplitNote('note-123');
    store.pruneDeletedNote('note-123');
    expect(useReaderWorkspaceStore.getState().splitPane).toEqual({
      kind: 'note',
      noteId: null,
    });

    store.resetWorkspace();
  });

  test('sanitizes persisted workspace state safely on rehydrate', async () => {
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
      storageMap.set(
        READER_WORKSPACE_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          state: {
            tabs: [
              { id: 't1', itemId: 'book-1', page: 5, jumpNonce: 2 },
              { id: 't-dup', itemId: 'book-1', page: 9, jumpNonce: 3 },
              { id: 't-bad', itemId: '', page: -1 },
              null,
            ],
            activeTabId: 'missing-id',
            splitOpen: true,
            splitPane: { kind: 'book', itemId: 'book-2', page: -4, jumpNonce: -2 },
            splitRatio: 5,
          },
        }),
      );

      await useReaderWorkspaceStore.persist.rehydrate();
      const hydrated = useReaderWorkspaceStore.getState();
      expect(hydrated.tabs.length).toBe(1);
      expect(hydrated.tabs[0]?.itemId).toBe('book-1');
      expect(hydrated.activeTabId).toBe('t1');
      expect(hydrated.splitOpen).toBe(true);
      expect(hydrated.splitRatio).toBe(MAX_SPLIT_RATIO);
      expect(hydrated.splitPane).toEqual({
        kind: 'book',
        itemId: 'book-2',
        jumpNonce: 0,
      });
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

describe('navigationStore parallel reader integration', () => {
  test('closeReader preserves tabs and resumeReader restores active reader view', () => {
    const nav = useNavigationStore.getState();
    const workspace = useReaderWorkspaceStore.getState();
    const prevNav = {
      readerTarget: nav.readerTarget,
      selectedItemId: nav.selectedItemId,
      commandPaletteOpen: nav.commandPaletteOpen,
    };

    try {
      workspace.resetWorkspace();
      nav.openReader('book-x', 7);
      expect(useNavigationStore.getState().readerTarget).toEqual({
        itemId: 'book-x',
        page: 7,
        searchQuery: undefined,
      });
      expect(useReaderWorkspaceStore.getState().tabs.map((t) => t.itemId)).toEqual([
        'book-x',
      ]);

      // Closing reader hides it, clears transient jump page, and keeps open tabs alive
      nav.closeReader();
      expect(useNavigationStore.getState().readerTarget).toBeNull();
      expect(useReaderWorkspaceStore.getState().tabs.length).toBe(1);
      expect(useReaderWorkspaceStore.getState().tabs[0]?.page).toBeUndefined();

      // Resume restores reader view
      nav.resumeReader();
      expect(useNavigationStore.getState().readerTarget?.itemId).toBe('book-x');

      // openReaderInSplit opens book beside active tab
      nav.openReaderInSplit({ kind: 'book', itemId: 'book-y', page: 2 });
      expect(useReaderWorkspaceStore.getState().splitOpen).toBe(true);
      expect(useReaderWorkspaceStore.getState().splitPane?.kind).toBe('book');

      // openReaderInSplit with note switches secondary pane to note
      nav.openReaderInSplit({ kind: 'note', noteId: 'note-77' });
      expect(useReaderWorkspaceStore.getState().splitPane).toEqual({
        kind: 'note',
        noteId: 'note-77',
      });
    } finally {
      workspace.resetWorkspace();
      useNavigationStore.setState(prevNav);
    }
  });
});

describe('EPUB bookmark scroll helpers and multi-instance CSS highlight isolation', () => {
  test('serializes and parses EPUB scroll ratios safely', () => {
    expect(serializeEpubBookmarkScrollRatio(0.423456)).toBe('scroll:0.4235');
    expect(serializeEpubBookmarkScrollRatio(-0.5)).toBe('scroll:0.0000');
    expect(serializeEpubBookmarkScrollRatio(2.2)).toBe('scroll:1.0000');

    const parsedRatio = parseEpubBookmarkScrollRatio('scroll:0.5123');
    expect(parsedRatio !== null && Math.abs(parsedRatio - 0.5123) < 0.0001).toBe(
      true,
    );
    expect(parseEpubBookmarkScrollRatio('scroll:1.4')).toBe(1);
    expect(parseEpubBookmarkScrollRatio('chapter:3')).toBeNull();
    expect(parseEpubBookmarkScrollRatio(null)).toBeNull();
  });

  test('keeps primary and secondary EPUB CSS highlights isolated', () => {
    const g = globalThis as Record<string, unknown>;
    const prevCss = g.CSS;
    const prevHighlight = g.Highlight;
    const prevNodeFilter = g.NodeFilter;
    const prevRange = g.Range;

    const registryMap = new Map<string, { ranges: AbstractRange[] }>();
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
          registryMap.set(name, hl);
        },
        delete: (name: string) => {
          registryMap.delete(name);
        },
      },
    };

    const win = new Window();
    g.NodeFilter = win.NodeFilter;
    g.Range = win.Range;
    try {
      const containerA = win.document.createElement('div') as unknown as HTMLDivElement;
      containerA.textContent = 'Primer libro con frase importante para subrayar.';
      const containerB = win.document.createElement('div') as unknown as HTMLDivElement;
      containerB.textContent = 'Segundo libro con otra cita relevante en paralelo.';

      const hlA: Highlight = {
        id: 'hl-a',
        item_id: 'item-a',
        quote_text: 'frase importante',
        note_markdown: '',
        page_number: 1,
        location_cfi: 'chapter:1',
        color: 'amber',
        created_at: '',
        updated_at: '',
      };
      const hlB: Highlight = {
        id: 'hl-b',
        item_id: 'item-b',
        quote_text: 'cita relevante',
        note_markdown: '',
        page_number: 1,
        location_cfi: 'chapter:1',
        color: 'amber',
        created_at: '',
        updated_at: '',
      };

      paintEpubHighlights(containerA, 1, [hlA], 'hl-a', 'primary');
      paintEpubHighlights(containerB, 1, [hlB], null, 'secondary');

      const amberName = getEpubCssHighlightName('amber');
      expect(registryMap.get(amberName)?.ranges.length).toBe(2);
      expect(registryMap.get(EPUB_CSS_HIGHLIGHT_ACTIVE_NAME)?.ranges.length).toBe(1);

      // Clearing secondary pane preserves primary pane's highlights
      clearEpubCssHighlights('secondary');
      expect(registryMap.get(amberName)?.ranges.length).toBe(1);
      expect(registryMap.get(EPUB_CSS_HIGHLIGHT_ACTIVE_NAME)?.ranges.length).toBe(1);

      // Clearing primary pane removes remaining highlights
      clearEpubCssHighlights('primary');
      expect(registryMap.has(amberName)).toBe(false);
      expect(registryMap.has(EPUB_CSS_HIGHLIGHT_ACTIVE_NAME)).toBe(false);
    } finally {
      void win.happyDOM.close();
      if (prevNodeFilter === undefined) {
        delete g.NodeFilter;
      } else {
        g.NodeFilter = prevNodeFilter;
      }
      if (prevRange === undefined) {
        delete g.Range;
      } else {
        g.Range = prevRange;
      }
      if (prevCss === undefined) {
        delete g.CSS;
      } else {
        g.CSS = prevCss;
      }
      if (prevHighlight === undefined) {
        delete g.Highlight;
      } else {
        g.Highlight = prevHighlight;
      }
    }
  });
});

describe('bookmark repository validation and migration 012 contract', () => {
  test('rejects invalid non-positive page numbers before IPC', async () => {
    const assertRejects = async (fn: () => Promise<unknown>) => {
      let threw = false;
      try {
        await fn();
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
    };

    await assertRejects(() =>
      createBookmark({ item_id: 'book-1', page_number: 0, title: 'Bad' }),
    );
    await assertRejects(() =>
      createBookmark({ item_id: 'book-1', page_number: -3, title: 'Bad' }),
    );
    await assertRejects(() => updateBookmark('bm-1', { page_number: 1.5 }));
  });

  test('migration 012 defines bookmarks table, cascade FK, FTS5, and triggers', () => {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const sqlPath = path.resolve(
      thisDir,
      '../../src-tauri/migrations/012_add_bookmarks.sql',
    );
    const sql = readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS bookmarks');
    expect(sql).toContain('REFERENCES items(id) ON DELETE CASCADE');
    expect(sql).toContain('CREATE VIRTUAL TABLE IF NOT EXISTS bookmarks_fts USING fts5');
    expect(sql).toContain('bookmarks_security_validate_insert');
    expect(sql).toContain('bookmarks_security_validate_update');
  });
});
