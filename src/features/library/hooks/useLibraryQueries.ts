import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import { isSecondarySection } from '@/app/sections';
import { useLocalDateKey } from '@/hooks/useLocalDateKey';
import { isTauriRuntime } from '@/ipc/client';
import { collectDescendantShelfIds } from '@/lib/shelfTree';
import { sanitizeFtsQuery } from '@/lib/text';
import { FTS_GC_TIME, queryKeys } from '@/query/keys';
import {
  bootstrapLibrary,
  commandPaletteSearch,
  getItemCountsByStatus,
  getItemCountsByType,
  getItemWithRelationsById,
  getLibraryViewSnapshot,
  getNavigationCounts,
  listItemsWithRelations,
  searchItemsFts,
} from '@/services/bookRepository';
import { ensureStorageDirectories } from '@/services/fileService';
import { getNavigationSectionKey } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import type {
  ItemFilter,
  ItemStatus,
  ItemType,
  LibraryBootstrapPayload,
  LibraryItem,
  LibraryItemWithRelations,
  LibraryViewSnapshotPayload,
  NavigationCounts,
  NavigationSection,
  ShelfWithCount,
  SortOption,
} from '@/types/domain';

export function useIsTauriRuntime(): boolean {
  return isTauriRuntime();
}

export function findCachedItemById(
  queryClient: QueryClient,
  id: string,
): LibraryItemWithRelations | undefined {
  const detail = queryClient.getQueryData<LibraryItemWithRelations | null>(
    queryKeys.itemDetail(id),
  );
  if (detail) return detail;

  const lists = queryClient.getQueriesData<LibraryItemWithRelations[]>({
    queryKey: queryKeys.itemsRoot,
  });
  for (const [, list] of lists) {
    const found = list?.find((entry) => entry.id === id);
    if (found) return found;
  }

  const snapshots = queryClient.getQueriesData<LibraryViewSnapshotPayload>({
    queryKey: queryKeys.libraryViewSnapshotRoot,
  });
  for (const [, snapshot] of snapshots) {
    const found = snapshot?.items.find((entry) => entry.id === id);
    if (found) return found;
  }

  return undefined;
}

export function patchItemInCaches(
  queryClient: QueryClient,
  updated: LibraryItem,
): void {
  queryClient.setQueryData<LibraryItemWithRelations | null>(
    queryKeys.itemDetail(updated.id),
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
    { queryKey: queryKeys.itemsRoot },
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

  queryClient.setQueriesData<LibraryViewSnapshotPayload>(
    { queryKey: queryKeys.libraryViewSnapshotRoot },
    (prev) => {
      if (!prev) return prev;
      let changed = false;
      const nextItems = prev.items.map((entry) => {
        if (entry.id !== updated.id) return entry;
        changed = true;
        return {
          ...entry,
          ...updated,
          shelf_ids: entry.shelf_ids,
          tag_ids: entry.tag_ids,
        };
      });
      return changed ? { ...prev, items: nextItems } : prev;
    },
  );
}

export function patchNavCountsDelta(
  queryClient: QueryClient,
  delta: Partial<Record<keyof NavigationCounts, number>>,
): void {
  queryClient.setQueriesData<NavigationCounts>(
    { queryKey: queryKeys.navCountsRoot },
    (prev) => {
      if (!prev) return prev;
      let changed = false;
      const next: NavigationCounts = { ...prev };
      for (const [key, diff] of Object.entries(delta) as Array<
        [keyof NavigationCounts, number | undefined]
      >) {
        if (!diff) continue;
        const clamped = Math.max(0, prev[key] + diff);
        if (clamped !== prev[key]) {
          next[key] = clamped;
          changed = true;
        }
      }
      return changed ? next : prev;
    },
  );
}

export interface LibraryViewCacheTarget {
  section: NavigationSection;
  shelves: ShelfWithCount[];
  typeFilter: ItemType | 'all';
  statusFilter: ItemStatus | 'all';
  sortBy: SortOption;
}

export function seedViewSnapshotCaches(
  queryClient: QueryClient,
  payload: LibraryViewSnapshotPayload,
  target: LibraryViewCacheTarget,
  options?: { seedSnapshotKey?: boolean },
): void {
  const sectionKey = getNavigationSectionKey(target.section);
  const filter = buildSectionFilter(
    target.section,
    target.shelves,
    target.typeFilter,
    target.statusFilter,
    target.sortBy,
  );

  queryClient.setQueryData<LibraryItemWithRelations[]>(
    queryKeys.items(
      sectionKey,
      target.typeFilter,
      target.statusFilter,
      target.sortBy,
      filter.shelfIds,
    ),
    payload.items,
  );
  queryClient.setQueryData<Record<ItemType | 'all', number>>(
    queryKeys.typeCounts(sectionKey, target.statusFilter, filter.shelfIds),
    payload.counts_by_type,
  );
  if (target.section !== 'inbox') {
    queryClient.setQueryData<Record<ItemStatus | 'all', number>>(
      queryKeys.statusCounts(sectionKey, target.typeFilter, filter.shelfIds),
      payload.counts_by_status,
    );
  }
  if (options?.seedSnapshotKey !== false) {
    queryClient.setQueryData<LibraryViewSnapshotPayload>(
      queryKeys.libraryViewSnapshot(
        sectionKey,
        target.typeFilter,
        target.statusFilter,
        target.sortBy,
        filter.shelfIds,
      ),
      payload,
    );
  }
}

export function seedBootstrapCaches(
  queryClient: QueryClient,
  payload: LibraryBootstrapPayload,
  target: Omit<LibraryViewCacheTarget, 'shelves'> & { localDate: string },
): void {
  usePreferencesStore
    .getState()
    .pruneExpandedShelfIds(payload.shelves.map((shelf) => shelf.id));

  queryClient.setQueryData(queryKeys.shelves, payload.shelves);
  queryClient.setQueryData(queryKeys.tags, payload.tags);
  queryClient.setQueryData(
    queryKeys.navCounts(target.localDate),
    payload.nav_counts,
  );
  queryClient.setQueryData(queryKeys.hasSample, payload.has_sample);

  if (!isSecondarySection(target.section)) {
    seedViewSnapshotCaches(
      queryClient,
      {
        items: payload.items,
        counts_by_type: payload.counts_by_type,
        counts_by_status: payload.counts_by_status,
      },
      {
        section: target.section,
        shelves: payload.shelves,
        typeFilter: target.typeFilter,
        statusFilter: target.statusFilter,
        sortBy: target.sortBy,
      },
      { seedSnapshotKey: true },
    );
  }
}

export function useEnsureStorageDirectories() {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.storageDirs,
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
      base.shelfIds =
        descendantIds.length > 0 ? descendantIds : [section.shelfId];
    } else if (typeof section === 'object' && section.kind === 'tag') {
      base.tagId = section.tagId;
    }
  }

  return base;
}

export function useLibraryBootstrap(
  section: NavigationSection,
  typeFilter: ItemType | 'all',
  statusFilter: ItemStatus | 'all',
  sortBy: SortOption,
  enabled = true,
) {
  const tauriActive = isTauriRuntime();
  const queryClient = useQueryClient();
  const localDate = useLocalDateKey();

  return useQuery({
    queryKey: queryKeys.libraryBootstrap,
    queryFn: async () => {
      const filter = buildSectionFilter(
        section,
        [],
        typeFilter,
        statusFilter,
        sortBy,
      );
      if (typeof section === 'object' && section.kind === 'shelf') {
        delete filter.shelfIds;
        filter.shelfId = section.shelfId;
      }
      const payload = await bootstrapLibrary({
        filter,
        localDate,
        includeNotes: false,
      });
      seedBootstrapCaches(queryClient, payload, {
        section,
        typeFilter,
        statusFilter,
        sortBy,
        localDate,
      });
      return payload;
    },
    enabled: tauriActive && enabled,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
}

export function useLibraryViewSnapshot(
  section: NavigationSection,
  shelves: ShelfWithCount[],
  typeFilter: ItemType | 'all',
  statusFilter: ItemStatus | 'all',
  sortBy: SortOption,
  enabled = true,
  shelvesReady = true,
) {
  const tauriActive = isTauriRuntime();
  const queryClient = useQueryClient();
  const sectionKey = getNavigationSectionKey(section);
  const isShelfSection = typeof section === 'object' && section.kind === 'shelf';
  const shelfDescendantsReady = !isShelfSection || shelvesReady;

  const filter = useMemo(
    () => buildSectionFilter(section, shelves, typeFilter, statusFilter, sortBy),
    [section, shelves, typeFilter, statusFilter, sortBy],
  );

  return useQuery({
    queryKey: queryKeys.libraryViewSnapshot(
      sectionKey,
      typeFilter,
      statusFilter,
      sortBy,
      filter.shelfIds,
    ),
    queryFn: async () => {
      const snapshot = await getLibraryViewSnapshot({
        filter,
        includeNotes: false,
      });
      seedViewSnapshotCaches(
        queryClient,
        snapshot,
        { section, shelves, typeFilter, statusFilter, sortBy },
        { seedSnapshotKey: false },
      );
      return snapshot;
    },
    enabled:
      tauriActive &&
      enabled &&
      !isSecondarySection(section) &&
      shelfDescendantsReady,
    placeholderData: keepPreviousData,
  });
}

export function useNavigationCounts(enabled = true) {
  const tauriActive = isTauriRuntime();
  const localDate = useLocalDateKey();
  return useQuery({
    queryKey: queryKeys.navCounts(localDate),
    queryFn: () => getNavigationCounts(localDate),
    enabled: tauriActive && enabled,
  });
}

export function useTypeCounts(
  section: NavigationSection,
  shelves: ShelfWithCount[],
  statusFilter: ItemStatus | 'all',
  enabled = true,
  shelvesReady = true,
) {
  const tauriActive = isTauriRuntime();
  const sectionKey = getNavigationSectionKey(section);
  const isShelfSection = typeof section === 'object' && section.kind === 'shelf';
  const baseFilter = useMemo(() => {
    const { type: _ignoredType, sortBy: _ignoredSort, ...rest } =
      buildSectionFilter(section, shelves, 'all', statusFilter, 'created_desc');
    return rest;
  }, [section, shelves, statusFilter]);

  return useQuery({
    queryKey: queryKeys.typeCounts(
      sectionKey,
      statusFilter,
      baseFilter.shelfIds,
    ),
    queryFn: () => getItemCountsByType(baseFilter),
    enabled:
      tauriActive &&
      enabled &&
      !isSecondarySection(section) &&
      (!isShelfSection || shelvesReady),
    placeholderData: keepPreviousData,
  });
}

export function useStatusCounts(
  section: NavigationSection,
  shelves: ShelfWithCount[],
  typeFilter: ItemType | 'all',
  enabled = true,
  shelvesReady = true,
) {
  const tauriActive = isTauriRuntime();
  const sectionKey = getNavigationSectionKey(section);
  const isShelfSection = typeof section === 'object' && section.kind === 'shelf';
  const baseFilter = useMemo(() => {
    const { status: _ignoredStatus, sortBy: _ignoredSort, ...rest } =
      buildSectionFilter(section, shelves, typeFilter, 'all', 'created_desc');
    return rest;
  }, [section, shelves, typeFilter]);

  return useQuery({
    queryKey: queryKeys.statusCounts(
      sectionKey,
      typeFilter,
      baseFilter.shelfIds,
    ),
    queryFn: () => getItemCountsByStatus(baseFilter),
    enabled:
      tauriActive &&
      enabled &&
      !isSecondarySection(section) &&
      section !== 'inbox' &&
      (!isShelfSection || shelvesReady),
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
  shelvesReady = true,
) {
  const tauriActive = isTauriRuntime();
  const sectionKey = getNavigationSectionKey(section);
  const isShelfSection = typeof section === 'object' && section.kind === 'shelf';
  const filter = useMemo(
    () => buildSectionFilter(section, shelves, typeFilter, statusFilter, sortBy),
    [section, shelves, typeFilter, statusFilter, sortBy],
  );

  return useQuery({
    queryKey: queryKeys.items(
      sectionKey,
      typeFilter,
      statusFilter,
      sortBy,
      filter.shelfIds,
    ),
    queryFn: () => listItemsWithRelations(filter),
    enabled:
      tauriActive &&
      enabled &&
      !isSecondarySection(section) &&
      (!isShelfSection || shelvesReady),
    placeholderData: keepPreviousData,
  });
}

export function useItemDetail(id: string | null) {
  const tauriActive = isTauriRuntime();
  const queryClient = useQueryClient();

  return useQuery({
    queryKey: queryKeys.itemDetail(id ?? ''),
    queryFn: () => (id ? getItemWithRelationsById(id) : Promise.resolve(null)),
    enabled: Boolean(tauriActive && id),
    placeholderData: () => (id ? findCachedItemById(queryClient, id) : undefined),
  });
}

export function useSearchItemsFts(query: string, enabled: boolean) {
  const tauriActive = isTauriRuntime();
  const normalized = sanitizeFtsQuery(query);

  return useQuery({
    queryKey: queryKeys.searchFts(normalized),
    queryFn: () => searchItemsFts(query, 25),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: keepPreviousData,
    gcTime: FTS_GC_TIME,
  });
}

export function useCommandPaletteSearch(
  query: string,
  enabled: boolean,
  limits?: {
    itemsLimit?: number;
    highlightsLimit?: number;
    bookmarksLimit?: number;
    contentLimit?: number;
  },
) {
  const tauriActive = isTauriRuntime();
  const normalized = sanitizeFtsQuery(query);
  const itemsLimit = limits?.itemsLimit ?? 25;
  const highlightsLimit = limits?.highlightsLimit ?? 8;
  const bookmarksLimit = limits?.bookmarksLimit ?? 8;
  const contentLimit = limits?.contentLimit ?? 6;

  return useQuery({
    queryKey: queryKeys.commandPaletteSearch(
      normalized,
      itemsLimit,
      highlightsLimit,
      bookmarksLimit,
      contentLimit,
    ),
    queryFn: () =>
      commandPaletteSearch({
        query,
        itemsLimit,
        highlightsLimit,
        bookmarksLimit,
        contentLimit,
      }),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: keepPreviousData,
    gcTime: FTS_GC_TIME,
  });
}
