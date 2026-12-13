import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import { bumpCoverNonce } from '@/features/library/hooks/useAssetUrl';
import { formatLocalDateKey } from '@/lib/date';
import { collectDescendantShelfIds } from '@/lib/shelfTree';
import { sanitizeFtsQuery } from '@/lib/text';
import {
  bulkUpdateItemsStatus,
  createItem,
  getItemCountsByStatus,
  getItemCountsByType,
  getItemWithRelationsById,
  getNavigationCounts,
  hasSampleItems,
  listItemsWithRelations,
  saveReadingProgress,
  searchItemsFts,
  updateItem,
} from '@/services/bookRepository';
import { isTauriRuntime } from '@/services/db';
import { ensureStorageDirectories } from '@/services/fileService';
import {
  createHighlight,
  deleteHighlight,
  listHighlightsByItem,
  listHighlightsWithItems,
  searchHighlightsFts,
  type SearchHighlightsFtsOptions,
  updateHighlight,
} from '@/services/highlightRepository';
import {
  bulkAssignItemsToShelf,
  bulkRemoveItemsFromShelf,
} from '@/services/shelfRepository';
import { usePomodoroStore } from '@/store/pomodoroStore';
import { getNavigationSectionKey } from '@/store/uiStore';
import type {
  ActivityRange,
  CreateHighlightInput,
  CreateItemInput,
  ItemFilter,
  ItemStatus,
  ItemType,
  LibraryItem,
  LibraryItemWithRelations,
  NavigationSection,
  SaveReadingProgressInput,
  ShelfWithCount,
  SortOption,
  StudyEvolutionGranularity,
  StudyStatsRange,
  UpdateHighlightInput,
  UpdateItemInput,
} from '@/types/domain';

export const libraryKeys = {
  all: ['library'] as const,
  storageDirs: ['app', 'storage-dirs'] as const,
  navCounts: ['library', 'nav-counts'] as const,
  typeCountsRoot: ['library', 'type-counts'] as const,
  typeCounts: (sectionKey: string, statusFilter: string) =>
    ['library', 'type-counts', sectionKey, statusFilter] as const,
  statusCountsRoot: ['library', 'status-counts'] as const,
  statusCounts: (sectionKey: string, typeFilter: string) =>
    ['library', 'status-counts', sectionKey, typeFilter] as const,
  itemsRoot: ['library', 'items'] as const,
  items: (
    sectionKey: string,
    typeFilter: string,
    statusFilter: string,
    sortBy: string,
  ) => ['library', 'items', sectionKey, typeFilter, statusFilter, sortBy] as const,
  itemDetailRoot: ['library', 'item'] as const,
  itemDetail: (id: string) => ['library', 'item', id] as const,
  searchFtsRoot: ['library', 'search-fts'] as const,
  searchFts: (query: string) => ['library', 'search-fts', query] as const,
  shelves: ['library', 'shelves'] as const,
  tags: ['library', 'tags'] as const,
  highlights: ['library', 'highlights'] as const,
  itemHighlightsRoot: ['library', 'item-highlights'] as const,
  itemHighlights: (itemId: string) =>
    ['library', 'item-highlights', itemId] as const,
  searchHighlightsFtsRoot: ['library', 'search-highlights-fts'] as const,
  searchHighlightsFts: (
    query: string,
    color?: string | null,
    itemId?: string | null,
    limit?: number,
  ) =>
    [
      'library',
      'search-highlights-fts',
      query,
      color && color !== 'all' ? color : 'all',
      itemId && itemId !== 'all' ? itemId : 'all',
      limit ?? 50,
    ] as const,
  notes: ['library', 'notes'] as const,
  itemNotesRoot: ['library', 'item-notes'] as const,
  itemNotes: (itemId: string) => ['library', 'item-notes', itemId] as const,
  itemNotesCountRoot: ['library', 'item-notes-count'] as const,
  itemNotesCount: (itemId: string) =>
    ['library', 'item-notes-count', itemId] as const,
  searchNotesFtsRoot: ['library', 'search-notes-fts'] as const,
  searchNotesFts: (
    query: string,
    folder?: string | null,
    itemId?: string | null,
    unlinkedOnly?: boolean,
    limit?: number,
  ) =>
    [
      'library',
      'search-notes-fts',
      query,
      folder && folder !== 'all' ? folder : 'all',
      unlinkedOnly ? '__none__' : itemId && itemId !== 'all' ? itemId : 'all',
      limit ?? 50,
    ] as const,
  flashcardsRoot: ['library', 'flashcards'] as const,
  flashcards: ['library', 'flashcards', 'list'] as const,
  dueFlashcardsRoot: ['library', 'due-flashcards'] as const,
  dueFlashcards: (localDate: string, itemId: string | null) =>
    ['library', 'due-flashcards', localDate, itemId ?? 'all'] as const,
  flashcardHighlightIds: ['library', 'flashcard-highlight-ids'] as const,
  flashcardStatsRoot: ['library', 'flashcard-stats'] as const,
  flashcardStats: (localDate: string) =>
    ['library', 'flashcard-stats', localDate] as const,
  searchFlashcardsFtsRoot: ['library', 'search-flashcards-fts'] as const,
  searchFlashcardsFts: (
    query: string,
    itemId?: string | null,
    cardType?: string | null,
    status?: string | null,
    localDate?: string | null,
    limit?: number,
  ) =>
    [
      'library',
      'search-flashcards-fts',
      query,
      itemId && itemId !== 'all' ? itemId : 'all',
      cardType && cardType !== 'all' ? cardType : 'all',
      status && status !== 'all' ? status : 'all',
      status === 'due' ? (localDate ?? '') : '',
      limit ?? 50,
    ] as const,
  stats: ['library', 'stats'] as const,
  activityStatsRoot: ['library', 'activity-stats'] as const,
  activityStats: (range: ActivityRange) =>
    ['library', 'activity-stats', range] as const,
  studyStatsRoot: ['library', 'study-stats'] as const,
  studyStats: (range: StudyStatsRange) =>
    ['library', 'study-stats', range] as const,
  studyEvolution: (granularity: StudyEvolutionGranularity) =>
    ['library', 'study-stats', 'evolution', granularity] as const,
  pomodoroBookOptions: ['library', 'pomodoro-books'] as const,
  searchBookOptions: ['library', 'search-book-options'] as const,
  hasSample: ['library', 'has-sample'] as const,
  bookContentSearchRoot: ['library', 'book-content-search'] as const,
  bookContentSearch: (filterKey: string) =>
    ['library', 'book-content-search', filterKey] as const,
  bookIndexSummary: ['library', 'book-index-summary'] as const,
  itemIndexStatusRoot: ['library', 'item-index-status'] as const,
  itemIndexStatus: (itemId: string) =>
    ['library', 'item-index-status', itemId] as const,
};

function findCachedItemById(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string,
): LibraryItemWithRelations | undefined {
  const detail = queryClient.getQueryData<LibraryItemWithRelations | null>(
    libraryKeys.itemDetail(id),
  );
  if (detail) return detail;

  const lists = queryClient.getQueriesData<LibraryItemWithRelations[]>({
    queryKey: libraryKeys.itemsRoot,
  });
  for (const [, list] of lists) {
    const found = list?.find((entry) => entry.id === id);
    if (found) return found;
  }

  return undefined;
}

function patchItemInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  updated: LibraryItem,
): void {
  queryClient.setQueryData<LibraryItemWithRelations | null>(
    libraryKeys.itemDetail(updated.id),
    (prev) =>
      prev
        ? {
            ...prev,
            ...updated,
            shelf_ids: prev.shelf_ids,
            tag_ids: prev.tag_ids,
          }
        : prev,
  );

  queryClient.setQueriesData<LibraryItemWithRelations[]>(
    { queryKey: libraryKeys.itemsRoot },
    (prev) => {
      if (!prev) return prev;
      let changed = false;
      const next = prev.map((entry) => {
        if (entry.id !== updated.id) return entry;
        changed = true;
        return {
          ...entry,
          ...updated,
          shelf_ids: entry.shelf_ids,
          tag_ids: entry.tag_ids,
        };
      });
      return changed ? next : prev;
    },
  );
}

export function useIsTauriRuntime(): boolean {
  return isTauriRuntime();
}

export function useEnsureStorageDirectories() {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.storageDirs,
    queryFn: ensureStorageDirectories,
    enabled: tauriActive,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function buildSectionFilter(
  section: NavigationSection,
  shelves: ShelfWithCount[],
  typeFilter: ItemType | 'all',
  statusFilter: ItemStatus | 'all',
  sortBy: SortOption,
): ItemFilter {
  const base: ItemFilter = { sortBy };

  if (typeFilter !== 'all') {
    base.type = typeFilter;
  }

  if (section === 'inbox') {
    base.status = 'inbox';
  } else {
    if (statusFilter !== 'all') {
      base.status = statusFilter;
    }
    if (section === 'favorites') {
      base.favoriteOnly = true;
    } else if (section === 'recent') {
      base.recentOnly = true;
    } else if (typeof section === 'object' && section.kind === 'shelf') {
      const descendantIds = collectDescendantShelfIds(shelves, section.shelfId);
      base.shelfIds = descendantIds.length > 0 ? descendantIds : [section.shelfId];
    } else if (typeof section === 'object' && section.kind === 'tag') {
      base.tagId = section.tagId;
    }
  }

  return base;
}

export function useNavigationCounts(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.navCounts,
    queryFn: () => getNavigationCounts(formatLocalDateKey(new Date())),
    enabled: tauriActive && enabled,
  });
}

export function useTypeCounts(
  section: NavigationSection,
  shelves: ShelfWithCount[],
  statusFilter: ItemStatus | 'all',
  enabled = true,
) {
  const tauriActive = isTauriRuntime();
  const sectionKey = getNavigationSectionKey(section);
  const baseFilter = useMemo(() => {
    const { type: _ignoredType, sortBy: _ignoredSort, ...rest } =
      buildSectionFilter(section, shelves, 'all', statusFilter, 'created_desc');
    return rest;
  }, [section, shelves, statusFilter]);

  return useQuery({
    queryKey: [
      ...libraryKeys.typeCounts(sectionKey, statusFilter),
      baseFilter.shelfIds ?? [],
    ],
    queryFn: () => getItemCountsByType(baseFilter),
    enabled:
      tauriActive &&
      enabled &&
      section !== 'highlights' &&
      section !== 'review' &&
      section !== 'search' &&
      section !== 'notes' &&
      section !== 'stats',
    placeholderData: keepPreviousData,
  });
}

export function useStatusCounts(
  section: NavigationSection,
  shelves: ShelfWithCount[],
  typeFilter: ItemType | 'all',
  enabled = true,
) {
  const tauriActive = isTauriRuntime();
  const sectionKey = getNavigationSectionKey(section);
  const baseFilter = useMemo(() => {
    const { status: _ignoredStatus, sortBy: _ignoredSort, ...rest } =
      buildSectionFilter(section, shelves, typeFilter, 'all', 'created_desc');
    return rest;
  }, [section, shelves, typeFilter]);

  return useQuery({
    queryKey: [
      ...libraryKeys.statusCounts(sectionKey, typeFilter),
      baseFilter.shelfIds ?? [],
    ],
    queryFn: () => getItemCountsByStatus(baseFilter),
    enabled:
      tauriActive &&
      enabled &&
      section !== 'highlights' &&
      section !== 'review' &&
      section !== 'search' &&
      section !== 'notes' &&
      section !== 'stats' &&
      section !== 'inbox',
    placeholderData: keepPreviousData,
  });
}

export function useLibraryItems(
  section: NavigationSection,
  shelves: ShelfWithCount[],
  typeFilter: ItemType | 'all',
  statusFilter: ItemStatus | 'all',
  sortBy: SortOption,
  enabled = true,
) {
  const tauriActive = isTauriRuntime();
  const sectionKey = getNavigationSectionKey(section);
  const filter = useMemo(
    () => buildSectionFilter(section, shelves, typeFilter, statusFilter, sortBy),
    [section, shelves, typeFilter, statusFilter, sortBy],
  );

  return useQuery({
    queryKey: [
      ...libraryKeys.items(sectionKey, typeFilter, statusFilter, sortBy),
      filter.shelfIds ?? [],
    ],
    queryFn: () => listItemsWithRelations(filter),
    enabled:
      tauriActive &&
      enabled &&
      section !== 'highlights' &&
      section !== 'review' &&
      section !== 'search' &&
      section !== 'notes' &&
      section !== 'stats',
    placeholderData: keepPreviousData,
  });
}

export function useItemDetail(id: string | null) {
  const tauriActive = isTauriRuntime();
  const queryClient = useQueryClient();

  return useQuery({
    queryKey: libraryKeys.itemDetail(id ?? ''),
    queryFn: () => (id ? getItemWithRelationsById(id) : Promise.resolve(null)),
    enabled: Boolean(tauriActive && id),
    placeholderData: () => (id ? findCachedItemById(queryClient, id) : undefined),
  });
}

export function useSearchItemsFts(query: string, enabled: boolean) {
  const tauriActive = isTauriRuntime();
  const normalized = sanitizeFtsQuery(query);

  return useQuery({
    queryKey: libraryKeys.searchFts(normalized),
    queryFn: () => searchItemsFts(query, 25),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: keepPreviousData,
  });
}

export function useHighlightsList(enabled: boolean) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.highlights,
    queryFn: listHighlightsWithItems,
    enabled: tauriActive && enabled,
  });
}

export function useItemHighlights(itemId: string | null) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.itemHighlights(itemId ?? ''),
    queryFn: () => (itemId ? listHighlightsByItem(itemId) : Promise.resolve([])),
    enabled: Boolean(tauriActive && itemId),
  });
}

export function useSearchHighlightsFts(
  query: string,
  enabled: boolean,
  options?: SearchHighlightsFtsOptions,
) {
  const tauriActive = isTauriRuntime();
  const normalized = sanitizeFtsQuery(query);
  const color = options?.color;
  const itemId = options?.itemId;
  const limit = options?.limit ?? 50;

  return useQuery({
    queryKey: libraryKeys.searchHighlightsFts(normalized, color, itemId, limit),
    queryFn: () => searchHighlightsFts(query, { color, itemId, limit }),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: keepPreviousData,
  });
}

export function useHasSampleItems(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.hasSample,
    queryFn: hasSampleItems,
    enabled: tauriActive && enabled,
  });
}

export function useCreateItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateItemInput) => createItem(input),
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.typeCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.statusCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.stats }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.activityStatsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.pomodoroBookOptions }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.searchFtsRoot,
          refetchType: 'active',
        }),
      ]);
    },
  });
}

export function useUpdateItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateItemInput }) =>
      updateItem(id, patch),
    onSuccess: (updated, variables) => {
      if (updated) {
        patchItemInCaches(queryClient, updated);
      }

      const patch = variables.patch;
      const hasTitleOrAuthor =
        patch.title !== undefined || patch.author !== undefined;
      const hasType = patch.type !== undefined;
      const hasStatus = patch.status !== undefined;
      const hasFavorite = patch.is_favorite !== undefined;
      const hasNotes = patch.notes !== undefined;
      const hasPages =
        patch.page_count !== undefined || patch.current_page !== undefined;
      const hasLastOpened = patch.last_opened_at !== undefined;
      const hasCover = patch.cover_path !== undefined;

      const invalidations: Array<Promise<void>> = [];

      if (
        hasTitleOrAuthor ||
        hasType ||
        hasStatus ||
        hasFavorite ||
        hasLastOpened
      ) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
        );
      }
      if (hasType || hasStatus || hasFavorite || hasLastOpened) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: libraryKeys.typeCountsRoot }),
          queryClient.invalidateQueries({ queryKey: libraryKeys.statusCountsRoot }),
        );
      }
      if (hasStatus || hasFavorite || hasLastOpened) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
        );
      }
      if (hasTitleOrAuthor || hasNotes) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: libraryKeys.searchFtsRoot,
            refetchType: 'active',
          }),
        );
      }
      if (hasTitleOrAuthor || hasType) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: libraryKeys.highlights }),
        );
      }
      if (hasTitleOrAuthor) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: libraryKeys.notes }),
          queryClient.invalidateQueries({ queryKey: libraryKeys.itemNotesRoot }),
          queryClient.invalidateQueries({ queryKey: libraryKeys.studyStatsRoot }),
        );
      }
      if (hasTitleOrAuthor || hasStatus) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: libraryKeys.pomodoroBookOptions,
          }),
        );
      }
      if (hasStatus) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: libraryKeys.activityStatsRoot,
          }),
        );
      }
      if (
        hasTitleOrAuthor ||
        hasType ||
        hasStatus ||
        hasPages ||
        hasLastOpened ||
        hasCover
      ) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: libraryKeys.stats }),
        );
      }

      if (!updated) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: libraryKeys.itemDetail(variables.id),
          }),
        );
      }

      if (hasTitleOrAuthor) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: libraryKeys.flashcardsRoot }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.dueFlashcardsRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.bookContentSearchRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.searchBookOptions,
          }),
        );
      } else if (hasType) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: libraryKeys.bookContentSearchRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.searchBookOptions,
          }),
        );
      }

      if (invalidations.length > 0) {
        void Promise.all(invalidations);
      }
    },
  });
}

export function useDeleteItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { deleteItemAndFiles } = await import('@/services/importService');
      return deleteItemAndFiles(id);
    },
    onSuccess: (_data, id) => {
      usePomodoroStore.getState().clearDeletedBooks([id]);
      void queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
  });
}

export function useBulkUpdateItemsStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, status }: { ids: string[]; status: ItemStatus }) =>
      bulkUpdateItemsStatus(ids, status),
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemDetailRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.typeCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.statusCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.stats }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.activityStatsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.pomodoroBookOptions }),
      ]);
    },
  });
}

export function useBulkAssignItemsToShelf() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemIds, shelfId }: { itemIds: string[]; shelfId: string }) =>
      bulkAssignItemsToShelf(itemIds, shelfId),
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemDetailRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.shelves }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.typeCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.statusCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.stats }),
      ]);
    },
  });
}

export function useBulkRemoveItemsFromShelf() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemIds, shelfId }: { itemIds: string[]; shelfId: string }) =>
      bulkRemoveItemsFromShelf(itemIds, shelfId),
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemDetailRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.shelves }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.typeCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.statusCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.stats }),
      ]);
    },
  });
}

export function useBulkDeleteItems() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ids: string[]) => {
      const { bulkDeleteItemsAndFiles } = await import('@/services/importService');
      return bulkDeleteItemsAndFiles(ids);
    },
    onSuccess: (_data, ids) => {
      usePomodoroStore.getState().clearDeletedBooks(ids);
      void queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
  });
}

export function useToggleItemFavorite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isFavorite }: { id: string; isFavorite: boolean }) =>
      updateItem(id, { is_favorite: isFavorite ? 1 : 0 }),
    onMutate: async ({ id, isFavorite }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: libraryKeys.itemsRoot }),
        queryClient.cancelQueries({ queryKey: libraryKeys.itemDetail(id) }),
      ]);

      const previousLists = queryClient.getQueriesData<LibraryItemWithRelations[]>(
        { queryKey: libraryKeys.itemsRoot },
      );
      const previousDetail = queryClient.getQueryData<
        LibraryItemWithRelations | null
      >(libraryKeys.itemDetail(id));

      const nextFavorite = isFavorite ? 1 : 0;

      queryClient.setQueryData<LibraryItemWithRelations | null>(
        libraryKeys.itemDetail(id),
        (prev) => (prev ? { ...prev, is_favorite: nextFavorite } : prev),
      );
      queryClient.setQueriesData<LibraryItemWithRelations[]>(
        { queryKey: libraryKeys.itemsRoot },
        (prev) => {
          if (!prev) return prev;
          let changed = false;
          const next = prev.map((entry) => {
            if (entry.id !== id) return entry;
            changed = true;
            return { ...entry, is_favorite: nextFavorite };
          });
          return changed ? next : prev;
        },
      );

      return { previousLists, previousDetail };
    },
    onError: (_error, variables, context) => {
      if (!context) return;
      for (const [queryKey, data] of context.previousLists) {
        queryClient.setQueryData(queryKey, data);
      }
      if (context.previousDetail !== undefined) {
        queryClient.setQueryData(
          libraryKeys.itemDetail(variables.id),
          context.previousDetail,
        );
      }
    },
    onSuccess: (updated) => {
      if (updated) {
        patchItemInCaches(queryClient, updated);
      }
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.typeCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.statusCountsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
      ]);
    },
  });
}

export function useRegenerateItemCover() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (item: LibraryItem) => {
      const { regenerateItemCover } = await import('@/services/importService');
      return regenerateItemCover(item);
    },
    onSuccess: (updated, item) => {
      bumpCoverNonce(updated?.cover_path ?? item.cover_path);
      if (updated) {
        patchItemInCaches(queryClient, updated);
        void queryClient.invalidateQueries({
          queryKey: libraryKeys.stats,
          refetchType: 'none',
        });
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.itemDetail(item.id),
          }),
        ]);
      }
    },
  });
}

export function useClearItemCover() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (item: LibraryItem) => {
      const { clearItemCover } = await import('@/services/importService');
      return clearItemCover(item);
    },
    onSuccess: (updated, item) => {
      bumpCoverNonce(item.cover_path);
      if (updated) {
        patchItemInCaches(queryClient, updated);
        void queryClient.invalidateQueries({
          queryKey: libraryKeys.stats,
          refetchType: 'none',
        });
      } else {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.itemDetail(item.id),
          }),
        ]);
      }
    },
  });
}

export function useOpenBookExternally() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (item: LibraryItem) => {
      const { openBookExternally } = await import('@/services/importService');
      return openBookExternally(item);
    },
    onSuccess: (_data, item) => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.itemDetail(item.id),
        }),
      ]);
    },
  });
}

export function useRevealBookInExplorer() {
  return useMutation({
    mutationFn: async (item: LibraryItem) => {
      const { revealBookInExplorer } = await import('@/services/importService');
      return revealBookInExplorer(item);
    },
  });
}

export function useSaveReadingProgress() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveReadingProgressInput) => saveReadingProgress(input),
    onSuccess: (updated, variables) => {
      const previous = findCachedItemById(queryClient, variables.itemId);

      if (updated) {
        patchItemInCaches(queryClient, updated);
      }

      const statusChanged =
        !previous || !updated || previous.status !== updated.status;
      const newlyOpened =
        !previous ||
        !updated ||
        (previous.last_opened_at === null && updated.last_opened_at !== null);

      const invalidations: Array<Promise<void>> = [
        queryClient.invalidateQueries({
          queryKey: libraryKeys.stats,
          refetchType: 'none',
        }),
      ];

      if (statusChanged || newlyOpened) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
          queryClient.invalidateQueries({ queryKey: libraryKeys.typeCountsRoot }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.statusCountsRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.pomodoroBookOptions,
          }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.activityStatsRoot,
          }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.itemsRoot,
            refetchType: 'active',
          }),
        );
      }

      void Promise.all(invalidations);
    },
  });
}

export function useCreateHighlight() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateHighlightInput) => createHighlight(input),
    onSuccess: (_data, variables) => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.highlights }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.itemHighlights(variables.item_id),
        }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.searchHighlightsFtsRoot,
          refetchType: 'active',
        }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.stats }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.activityStatsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.flashcardsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.dueFlashcardsRoot }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.flashcardHighlightIds,
        }),
      ]);
    },
  });
}

export function useUpdateHighlight() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      itemId: string;
      patch: UpdateHighlightInput;
    }) => updateHighlight(id, patch),
    onSuccess: (_data, variables) => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.highlights }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.itemHighlights(variables.itemId),
        }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.searchHighlightsFtsRoot,
          refetchType: 'active',
        }),
      ]);
    },
  });
}

export function useDeleteHighlight() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteHighlight(id),
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: libraryKeys.highlights }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.itemHighlightsRoot }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.searchHighlightsFtsRoot,
          refetchType: 'active',
        }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.stats }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.activityStatsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.flashcardsRoot }),
        queryClient.invalidateQueries({ queryKey: libraryKeys.dueFlashcardsRoot }),
        queryClient.invalidateQueries({
          queryKey: libraryKeys.flashcardHighlightIds,
        }),
      ]);
    },
  });
}

export function useSeedSampleLibrary() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { seedSampleLibrary } = await import('@/services/seedService');
      return seedSampleLibrary();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
  });
}

export function useClearSampleLibrary() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { clearSampleLibrary } = await import('@/services/seedService');
      return clearSampleLibrary();
    },
    onSuccess: (deletedIds) => {
      if (deletedIds.length > 0) {
        usePomodoroStore.getState().clearDeletedBooks(deletedIds);
      }
      void queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
  });
}
