import { describe, expect, test } from 'bun:test';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { isSecondarySection } from '@/app/sections';
import {
  buildSectionFilter,
  findCachedItemById,
  patchItemInCaches,
  patchNavCountsDelta,
  seedBootstrapCaches,
  seedViewSnapshotCaches,
} from '@/features/library/hooks/useLibraryQueries';
import {
  __clearCoverPresetCachesForTest,
  buildEffectiveCoverPalette,
  COVER_PRESET_PALETTE_SPECS,
  COVER_PRESET_STYLE_SPECS,
  formatCoverPreset,
  resolveCoverPreset,
} from '@/lib/coverPresets';
import {
  COVER_PRESET_PALETTES,
  COVER_PRESET_STYLES,
  FEATURED_COVER_PRESETS,
} from '@/lib/coverPresetsCatalog';
import {
  invalidateBookIndexed,
  invalidateFlashcardReview,
  invalidateItemsDelete,
  removeItemsFromCaches,
} from '@/query/invalidations';
import { queryKeys } from '@/query/keys';
import { useNavigationStore } from '@/store/navigationStore';
import { createDedupLocalStorage, flushDedupLocalStorageWrites } from '@/store/persistStorage';
import type {
  CommandPaletteSearchPayload,
  ItemStatus,
  ItemType,
  LibraryBootstrapPayload,
  LibraryItemWithRelations,
  NavigationCounts,
  ShelfWithCount,
  TagWithCount,
} from '@/types/domain';

function makeItem(
  overrides: Partial<LibraryItemWithRelations> & { id: string },
): LibraryItemWithRelations {
  return {
    title: `Libro ${overrides.id}`,
    author: 'Autor Prueba',
    type: 'book',
    status: 'reading',
    file_path: `books/${overrides.id}.pdf`,
    cover_path: null,
    cover_preset: null,
    file_format: 'pdf',
    file_hash: null,
    file_size: 1024,
    page_count: 100,
    current_page: 25,
    is_favorite: 0,
    notes: '',
    source_url: null,
    rating: null,
    publication_year: 2024,
    started_at: null,
    finished_at: null,
    last_opened_at: null,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    shelf_ids: [],
    tag_ids: [],
    ...overrides,
  };
}

function makeTypeCounts(
  overrides: Partial<Record<ItemType | 'all', number>> = {},
): Record<ItemType | 'all', number> {
  return {
    all: 0,
    book: 0,
    summary: 0,
    article: 0,
    paper: 0,
    course: 0,
    unsorted: 0,
    ...overrides,
  };
}

function makeStatusCounts(
  overrides: Partial<Record<ItemStatus | 'all', number>> = {},
): Record<ItemStatus | 'all', number> {
  return {
    all: 0,
    inbox: 0,
    to_read: 0,
    reading: 0,
    reference: 0,
    finished: 0,
    ...overrides,
  };
}

function makeNavCounts(overrides: Partial<NavigationCounts> = {}): NavigationCounts {
  return {
    inbox: 0,
    all: 0,
    favorites: 0,
    recent: 0,
    highlights: 0,
    notes: 0,
    due_flashcards: 0,
    ...overrides,
  };
}

function withHappyDom<T>(
  fn: (ctx: {
    win: Window;
    invokedCommands: Array<{ cmd: string; args: Record<string, unknown> | undefined }>;
  }) => Promise<T> | T,
  invokeHandler?: (cmd: string, args: Record<string, unknown> | undefined) => unknown,
): Promise<T> {
  const win = new Window();
  const g = globalThis as unknown as Record<string, unknown>;
  const savedKeys = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'Element',
    'Node',
    'NodeFilter',
    'DocumentFragment',
    'SVGElement',
    'Event',
    'InputEvent',
    'FocusEvent',
    'MouseEvent',
    'KeyboardEvent',
    'CustomEvent',
    'MutationObserver',
    'ResizeObserver',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'IS_REACT_ACT_ENVIRONMENT',
  ];
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of savedKeys) {
    saved.set(key, Object.getOwnPropertyDescriptor(g, key));
  }

  const invokedCommands: Array<{
    cmd: string;
    args: Record<string, unknown> | undefined;
  }> = [];

  (win as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      invokedCommands.push({ cmd, args });
      if (invokeHandler) {
        return invokeHandler(cmd, args);
      }
      return null;
    },
    transformCallback: () => 0,
  };

  Object.defineProperty(g, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(g, 'document', { value: win.document, configurable: true, writable: true });
  Object.defineProperty(g, 'navigator', {
    value: win.navigator,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'HTMLElement', {
    value: win.HTMLElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'HTMLInputElement', {
    value: win.HTMLInputElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'Element', { value: win.Element, configurable: true, writable: true });
  Object.defineProperty(g, 'Node', { value: win.Node, configurable: true, writable: true });
  Object.defineProperty(g, 'NodeFilter', {
    value: win.NodeFilter,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'DocumentFragment', {
    value: win.DocumentFragment,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'SVGElement', {
    value: win.SVGElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'Event', { value: win.Event, configurable: true, writable: true });
  Object.defineProperty(g, 'InputEvent', {
    value: win.InputEvent,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'FocusEvent', {
    value: win.FocusEvent,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'MouseEvent', {
    value: win.MouseEvent,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'KeyboardEvent', {
    value: win.KeyboardEvent,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'CustomEvent', {
    value: win.CustomEvent,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'MutationObserver', {
    value: win.MutationObserver,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'ResizeObserver', {
    value:
      win.ResizeObserver ??
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'getComputedStyle', {
    value: win.getComputedStyle.bind(win),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'requestAnimationFrame', {
    value: (cb: FrameRequestCallback) => win.setTimeout(() => cb(Date.now()), 0),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'cancelAnimationFrame', {
    value: (id: number) => win.clearTimeout(id as unknown as ReturnType<typeof win.setTimeout>),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
    writable: true,
  });

  const cleanup = () => {
    win.close();
    for (const key of savedKeys) {
      const desc = saved.get(key);
      if (desc) {
        Object.defineProperty(g, key, desc);
      } else {
        delete g[key];
      }
    }
  };

  return Promise.resolve()
    .then(() => fn({ win, invokedCommands }))
    .finally(cleanup);
}

describe('Bootstrap & view snapshot cache seeding', () => {
  test('seedBootstrapCaches seeds all 7+ caches in one shot and excludes settings from library views', () => {
    const queryClient = new QueryClient();
    const shelves: ShelfWithCount[] = [
      {
        id: 's1',
        name: 'Arquitectura',
        parent_id: null,
        category: 'topic' as ShelfWithCount['category'],
        sort_order: 0,
        created_at: '',
        updated_at: '',
        direct_item_count: 1,
        item_count: 1,
      },
    ];
    const tags: TagWithCount[] = [
      { id: 't1', name: 'rust', color: null, created_at: '', item_count: 1 },
    ];
    const itemA = makeItem({ id: 'a', shelf_ids: ['s1'], tag_ids: ['t1'] });
    const payload: LibraryBootstrapPayload = {
      shelves,
      tags,
      nav_counts: makeNavCounts({ all: 1, favorites: 0, inbox: 0 }),
      has_sample: true,
      items: [itemA],
      counts_by_type: makeTypeCounts({ all: 1, book: 1 }),
      counts_by_status: makeStatusCounts({ all: 1, reading: 1 }),
    };

    seedBootstrapCaches(queryClient, payload, {
      section: 'all',
      typeFilter: 'all',
      statusFilter: 'all',
      sortBy: 'created_desc',
      localDate: '2026-12-26',
    });

    expect(queryClient.getQueryData(queryKeys.shelves)).toEqual(shelves);
    expect(queryClient.getQueryData(queryKeys.tags)).toEqual(tags);
    expect(queryClient.getQueryData(queryKeys.navCounts('2026-12-26'))).toEqual(payload.nav_counts);
    expect(queryClient.getQueryData(queryKeys.hasSample)).toBe(true);
    expect(
      queryClient.getQueryData(queryKeys.items('all', 'all', 'all', 'created_desc', undefined)),
    ).toEqual([itemA]);
    expect(queryClient.getQueryData(queryKeys.typeCounts('all', 'all', undefined))).toEqual(
      payload.counts_by_type,
    );
    expect(queryClient.getQueryData(queryKeys.statusCounts('all', 'all', undefined))).toEqual(
      payload.counts_by_status,
    );
    expect(
      queryClient.getQueryData(
        queryKeys.libraryViewSnapshot('all', 'all', 'all', 'created_desc', undefined),
      ),
    ).toEqual({
      items: [itemA],
      counts_by_type: payload.counts_by_type,
      counts_by_status: payload.counts_by_status,
    });

    // Settings is a secondary section so library view queries stay disabled.
    expect(isSecondarySection('settings')).toBe(true);

    // seedViewSnapshotCaches skips statusCounts for inbox.
    seedViewSnapshotCaches(
      queryClient,
      {
        items: [],
        counts_by_type: makeTypeCounts(),
        counts_by_status: makeStatusCounts(),
      },
      {
        section: 'inbox',
        shelves,
        typeFilter: 'all',
        statusFilter: 'all',
        sortBy: 'created_desc',
      },
    );
    expect(
      queryClient.getQueryData(queryKeys.statusCounts('inbox', 'all', undefined)),
    ).toBeUndefined();

    // Shelf descendant filter builds full descendant ID list.
    const childShelf: ShelfWithCount = {
      ...shelves[0]!,
      id: 's1-child',
      parent_id: 's1',
    };
    const filter = buildSectionFilter(
      { kind: 'shelf', shelfId: 's1' },
      [...shelves, childShelf],
      'all',
      'all',
      'created_desc',
    );
    expect(new Set(filter.shelfIds)).toEqual(new Set(['s1', 's1-child']));
  });

  test('findCachedItemById, patchItemInCaches, and patchNavCountsDelta keep snapshot & list caches synced', () => {
    const queryClient = new QueryClient();
    const itemA = makeItem({ id: 'a', is_favorite: 0, title: 'Original' });
    queryClient.setQueryData(
      queryKeys.libraryViewSnapshot('all', 'all', 'all', 'created_desc', undefined),
      {
        items: [itemA],
        counts_by_type: makeTypeCounts({ all: 1, book: 1 }),
        counts_by_status: makeStatusCounts({ all: 1, reading: 1 }),
      },
    );
    queryClient.setQueryData(
      queryKeys.navCounts('2026-12-26'),
      makeNavCounts({ all: 1, favorites: 0, inbox: 0 }),
    );

    expect(findCachedItemById(queryClient, 'a')?.title).toBe('Original');

    patchItemInCaches(queryClient, {
      ...itemA,
      title: 'Editado',
      is_favorite: 1,
    });
    expect(findCachedItemById(queryClient, 'a')?.title).toBe('Editado');
    expect(findCachedItemById(queryClient, 'a')?.is_favorite).toBe(1);

    patchNavCountsDelta(queryClient, { favorites: 1, inbox: -5 });
    expect(queryClient.getQueryData<NavigationCounts>(queryKeys.navCounts('2026-12-26'))).toEqual(
      makeNavCounts({ all: 1, favorites: 1, inbox: 0 }),
    );
  });
});

describe('Surgical delete invalidation (no queryKeys.all nuke)', () => {
  test('invalidateItemsDelete removes deleted IDs and marks secondary tabs stale-on-visit without refetching them', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });

    const itemA = makeItem({ id: 'del-1' });
    const itemB = makeItem({ id: 'keep-2' });

    queryClient.setQueryData(queryKeys.items('all', 'all', 'all', 'created_desc', undefined), [
      itemA,
      itemB,
    ]);
    queryClient.setQueryData(
      queryKeys.libraryViewSnapshot('all', 'all', 'all', 'created_desc', undefined),
      {
        items: [itemA, itemB],
        counts_by_type: makeTypeCounts({ all: 2, book: 2 }),
        counts_by_status: makeStatusCounts({ all: 2, reading: 2 }),
      },
    );
    queryClient.setQueryData(queryKeys.itemDetail('del-1'), itemA);
    queryClient.setQueryData(queryKeys.itemHighlights('del-1'), []);
    queryClient.setQueryData(queryKeys.itemBookmarks('del-1'), []);
    queryClient.setQueryData(queryKeys.itemNotes('del-1'), []);
    queryClient.setQueryData(queryKeys.itemNotesCount('del-1'), 0);
    queryClient.setQueryData(queryKeys.itemIndexStatus('del-1'), null);

    let secondaryFetches = 0;
    const secondaryKeys = [
      queryKeys.readingStats,
      queryKeys.notesMeta,
      queryKeys.flashcards,
      queryKeys.highlights,
      queryKeys.bookmarks,
      queryKeys.bookIndexSummary,
    ];
    for (const key of secondaryKeys) {
      await queryClient.fetchQuery({
        queryKey: key,
        queryFn: async () => {
          secondaryFetches += 1;
          return { ok: true };
        },
      });
    }
    const fetchesBeforeDelete = secondaryFetches;

    // Attach active observers on secondary keys to prove refetchType: 'none' prevents refetch storms.
    const unsubs = secondaryKeys.map((key) => {
      const observer = new QueryObserver(queryClient, {
        queryKey: key,
        queryFn: async () => {
          secondaryFetches += 1;
          return { ok: true };
        },
      });
      return observer.subscribe(() => {});
    });

    try {
      removeItemsFromCaches(queryClient, ['del-1']);
      expect(
        queryClient.getQueryData<LibraryItemWithRelations[]>(
          queryKeys.items('all', 'all', 'all', 'created_desc', undefined),
        ),
      ).toEqual([itemB]);
      expect(queryClient.getQueryData(queryKeys.itemDetail('del-1'))).toBeUndefined();
      expect(queryClient.getQueryData(queryKeys.itemHighlights('del-1'))).toBeUndefined();
      expect(queryClient.getQueryData(queryKeys.itemBookmarks('del-1'))).toBeUndefined();
      expect(queryClient.getQueryData(queryKeys.itemNotes('del-1'))).toBeUndefined();
      expect(queryClient.getQueryData(queryKeys.itemNotesCount('del-1'))).toBeUndefined();
      expect(queryClient.getQueryData(queryKeys.itemIndexStatus('del-1'))).toBeUndefined();

      await invalidateItemsDelete(queryClient, ['del-1']);

      // Zero background refetches triggered on secondary tabs!
      expect(secondaryFetches).toBe(fetchesBeforeDelete);

      // Every secondary query IS marked invalidated (stale-on-visit).
      for (const key of secondaryKeys) {
        expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      }

      // Backwards-compatible exports still work cleanly.
      await invalidateFlashcardReview(queryClient);
      await invalidateBookIndexed(queryClient, 'keep-2');
    } finally {
      for (const unsub of unsubs) unsub();
    }
  });
});

describe('Cover preset memo caches & catalog split', () => {
  test('resolveCoverPreset and buildEffectiveCoverPalette return memoized references and evict cleanly', () => {
    __clearCoverPresetCachesForTest();

    const rich = formatCoverPreset('collage', 'sand', {
      font: 'mono',
      size: 'lg',
      bg: '#F4EFE3',
      accent: '#D97706',
    });

    const r1 = resolveCoverPreset(rich);
    const r2 = resolveCoverPreset(rich);
    expect(r1).not.toBeNull();
    expect(r1).toBe(r2);

    expect(resolveCoverPreset('invalid:preset')).toBeNull();
    expect(resolveCoverPreset('invalid:preset')).toBeNull();

    const p1 = buildEffectiveCoverPalette('sand', '#F4EFE3', '#D97706');
    const p2 = buildEffectiveCoverPalette('sand', '#f4efe3', '#d97706');
    expect(p1).toBe(p2);

    // Populate beyond 512 entries to confirm bounded eviction stays safe.
    for (let i = 0; i < 600; i += 1) {
      const hex = `#${i.toString(16).padStart(6, '0')}`;
      expect(buildEffectiveCoverPalette('indigo', hex, '#eab308').bg).toBe(hex);
    }

    // Slim startup specs stay aligned with editor catalog.
    expect(COVER_PRESET_STYLE_SPECS.length).toBe(COVER_PRESET_STYLES.length);
    expect(COVER_PRESET_PALETTE_SPECS.length).toBe(COVER_PRESET_PALETTES.length);
    expect(FEATURED_COVER_PRESETS.length).toBe(8);
    for (const featured of FEATURED_COVER_PRESETS) {
      expect(featured.presetKey).toBe(
        formatCoverPreset(featured.style, featured.palette, featured.options),
      );
    }
  });
});

describe('ItemInspectorModal unmount-after-close cleanup', () => {
  test('clears lastLoadedItem 250ms after closing so sub-queries unmount cleanly', async () => {
    await withHappyDom(
      async ({ win }) => {
        const { ItemInspectorModal } =
          await import('@/features/library/components/ItemInspectorModal');
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
        });
        const item = makeItem({ id: 'insp-1', title: 'Libro Inspector' });
        queryClient.setQueryData(queryKeys.itemDetail('insp-1'), item);

        const container = win.document.createElement('div');
        win.document.body.appendChild(container);
        const root = createRoot(container as unknown as HTMLElement);

        try {
          await act(async () => {
            root.render(
              createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(ItemInspectorModal, {
                  itemId: 'insp-1',
                  shelves: [],
                  tags: [],
                  onClose: () => {},
                  onOpenReader: () => {},
                }),
              ),
            );
          });

          // Mounted inspector attaches item sub-query observers.
          expect(
            (queryClient
              .getQueryCache()
              .find({ queryKey: queryKeys.itemHighlights('insp-1') })
              ?.getObserversCount() ?? 0) >= 1,
          ).toBe(true);
          expect(
            (queryClient
              .getQueryCache()
              .find({ queryKey: queryKeys.itemBookmarks('insp-1') })
              ?.getObserversCount() ?? 0) >= 1,
          ).toBe(true);
          expect(
            (queryClient
              .getQueryCache()
              .find({ queryKey: queryKeys.itemNotes('insp-1') })
              ?.getObserversCount() ?? 0) >= 1,
          ).toBe(true);
          expect(
            (queryClient
              .getQueryCache()
              .find({ queryKey: queryKeys.itemIndexStatus('insp-1') })
              ?.getObserversCount() ?? 0) >= 1,
          ).toBe(true);

          await act(async () => {
            root.render(
              createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(ItemInspectorModal, {
                  itemId: null,
                  shelves: [],
                  tags: [],
                  onClose: () => {},
                  onOpenReader: () => {},
                }),
              ),
            );
          });

          await act(async () => {
            const deadline = Date.now() + 1500;
            while (Date.now() < deadline) {
              const hlObs =
                queryClient
                  .getQueryCache()
                  .find({ queryKey: queryKeys.itemHighlights('insp-1') })
                  ?.getObserversCount() ?? 0;
              if (hlObs === 0) break;
              await new Promise((resolve) => setTimeout(resolve, 40));
            }
          });

          expect(
            queryClient
              .getQueryCache()
              .find({ queryKey: queryKeys.itemHighlights('insp-1') })
              ?.getObserversCount() ?? 0,
          ).toBe(0);
          expect(
            queryClient
              .getQueryCache()
              .find({ queryKey: queryKeys.itemBookmarks('insp-1') })
              ?.getObserversCount() ?? 0,
          ).toBe(0);
          expect(
            queryClient
              .getQueryCache()
              .find({ queryKey: queryKeys.itemNotes('insp-1') })
              ?.getObserversCount() ?? 0,
          ).toBe(0);
          expect(
            queryClient
              .getQueryCache()
              .find({ queryKey: queryKeys.itemIndexStatus('insp-1') })
              ?.getObserversCount() ?? 0,
          ).toBe(0);
        } finally {
          await act(async () => {
            root.unmount();
          });
          queryClient.clear();
        }
      },
      (cmd) => {
        if (cmd === 'db_get_item_with_relations_by_id') {
          return makeItem({ id: 'insp-1', title: 'Libro Inspector' });
        }
        if (
          cmd === 'db_list_highlights_by_item' ||
          cmd === 'db_list_bookmarks_by_item' ||
          cmd === 'db_list_notes_by_item' ||
          cmd === 'db_list_note_backlinks'
        ) {
          return [];
        }
        return null;
      },
    );
  }, 15_000);
});

describe('CommandPalette single-IPC consolidated search', () => {
  test('uses db_command_palette_search once instead of 4 separate FTS IPCs', async () => {
    const mockPayload: CommandPaletteSearchPayload = {
      items: [
        {
          item: makeItem({ id: 'cp-1', title: 'Sistemas Distribuidos' }),
          rank: -1,
        },
      ],
      highlights: [],
      bookmarks: [],
      book_content: { hits: [], totalHits: 0, matchedBooks: 0 },
    };

    await withHappyDom(
      async ({ win, invokedCommands }) => {
        const { CommandPalette } = await import('@/features/library/components/CommandPalette');
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        useNavigationStore.setState({ commandPaletteOpen: true });

        const container = win.document.createElement('div');
        win.document.body.appendChild(container);
        const root = createRoot(container as unknown as HTMLElement);

        try {
          await act(async () => {
            root.render(
              createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(CommandPalette, {
                  shelves: [],
                  tags: [],
                  hasSample: false,
                  onCreateShelf: () => {},
                  onCreateTag: () => {},
                }),
              ),
            );
          });

          const input = win.document.querySelector('input') as unknown as HTMLInputElement | null;
          expect(input).not.toBeNull();
          if (!input) return;

          await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(
              win.HTMLInputElement.prototype,
              'value',
            )?.set;
            setter?.call(input, 'distribuidos');
            input.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
            // When react-dom is loaded before happy-dom exists, React caches
            // isInputEventSupported=false and skips native input events for onChange.
            const propsKey = Object.keys(input).find((k) => k.startsWith('__reactProps$'));
            if (propsKey) {
              const props = (
                input as unknown as Record<
                  string,
                  {
                    onChange?: (event: {
                      target: HTMLInputElement;
                      currentTarget: HTMLInputElement;
                    }) => void;
                  }
                >
              )[propsKey];
              props?.onChange?.({
                target: input,
                currentTarget: input,
              });
            }
          });

          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 220));
          });
          const deadline = Date.now() + 1500;
          while (
            Date.now() < deadline &&
            !(win.document.body.textContent ?? '').includes('Sistemas Distribuidos')
          ) {
            await act(async () => {
              await new Promise((resolve) => setTimeout(resolve, 35));
            });
          }

          const cmdNames = invokedCommands.map((c) => c.cmd);
          expect(cmdNames.filter((name) => name === 'db_command_palette_search').length).toBe(1);
          expect(cmdNames).not.toContain('db_search_items_fts');
          expect(cmdNames).not.toContain('db_search_highlights_fts');
          expect(cmdNames).not.toContain('db_search_bookmarks_fts');
          expect(cmdNames).not.toContain('db_search_book_content_fts');
          expect(win.document.body.textContent).toContain('Sistemas Distribuidos');
        } finally {
          useNavigationStore.setState({ commandPaletteOpen: false });
          await act(async () => {
            root.unmount();
          });
          queryClient.clear();
        }
      },
      (cmd) => {
        if (cmd === 'db_command_palette_search') {
          return mockPayload;
        }
        return null;
      },
    );
  });
});

describe('persistStorage optional write coalescing', () => {
  test('coalesces rapid writes when coalesceMs > 0 and flushes immediately on getItem', () => {
    const backing = new Map<string, string>();
    let setCalls = 0;
    const mockStorage: Storage = {
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => {
        setCalls += 1;
        backing.set(k, v);
      },
      removeItem: (k) => {
        backing.delete(k);
      },
      clear: () => backing.clear(),
      key: (idx) => Array.from(backing.keys())[idx] ?? null,
      get length() {
        return backing.size;
      },
    };

    const g = globalThis as unknown as {
      localStorage?: Storage;
      window?: { localStorage: Storage };
    };
    const prevLocal = Object.getOwnPropertyDescriptor(g, 'localStorage');
    const prevWin = Object.getOwnPropertyDescriptor(g, 'window');
    g.localStorage = mockStorage;
    g.window = { localStorage: mockStorage };

    try {
      const adapter = createDedupLocalStorage<{ count: number }>({
        coalesceMs: 100,
      });
      adapter.setItem('coalesced-key', { state: { count: 1 }, version: 1 });
      adapter.setItem('coalesced-key', { state: { count: 2 }, version: 1 });
      adapter.setItem('coalesced-key', { state: { count: 3 }, version: 1 });
      expect(setCalls).toBe(0);

      expect(adapter.getItem('coalesced-key')).toEqual({
        state: { count: 3 },
        version: 1,
      });
      expect(setCalls).toBe(1);

      adapter.setItem('coalesced-key', { state: { count: 4 }, version: 1 });
      expect(setCalls).toBe(1);
      flushDedupLocalStorageWrites();
      expect(setCalls).toBe(2);
      expect(backing.get('coalesced-key')).toBe(
        JSON.stringify({ state: { count: 4 }, version: 1 }),
      );
    } finally {
      if (prevLocal) Object.defineProperty(g, 'localStorage', prevLocal);
      else delete g.localStorage;
      if (prevWin) Object.defineProperty(g, 'window', prevWin);
      else delete g.window;
    }
  });
});
