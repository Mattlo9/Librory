import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useLocalDateKey } from '@/hooks/useLocalDateKey';
import { isTauriRuntime } from '@/ipc/client';
import { collectDescendantShelfIds } from '@/lib/shelfTree';
import { sanitizeFtsQuery } from '@/lib/text';
import { FTS_GC_TIME, queryKeys } from '@/query/keys';
import {
  getItemCountsByStatus,
  getItemCountsByType,
  getItemWithRelationsById,
  getNavigationCounts,
  listItemsWithRelations,
  searchItemsFts,
} from '@/services/bookRepository';
import { ensureStorageDirectories } from '@/services/fileService';
import { getNavigationSectionKey } from '@/store/navigationStore';
import type {
  ItemFilter,
  ItemStatus,
  ItemType,
  LibraryItem,
  LibraryItemWithRelations,
  NavigationSection,
  ShelfWithCount,
  SortOption,
} from '@/types/domain';

export function useIsTauriRuntime(): boolean {
  return isTauriRuntime();
}

export function findCachedItemById(
  queryClient: ReturnType<typeof useQueryClient>,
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

  return undefined;
}

export function patchItemInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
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
) {
  const tauriActive = isTauriRuntime();
  const sectionKey = getNavigationSectionKey(section);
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
    queryKey: queryKeys.statusCounts(
      sectionKey,
      typeFilter,
      baseFilter.shelfIds,
    ),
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
