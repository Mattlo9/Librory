import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { isTauriRuntime } from '@/ipc/client';
import { sanitizeFtsQuery } from '@/lib/text';
import { FTS_GC_TIME, queryKeys } from '@/query/keys';
import {
  getBookIndexSummary,
  getItemIndexStatus,
  searchBookContentFts,
} from '@/services/bookContentRepository';
import { listItems } from '@/services/bookRepository';
import type { BookContentSearchFilter } from '@/types/domain';

export function useBookContentSearch(filter: BookContentSearchFilter, enabled = true) {
  const tauriActive = isTauriRuntime();
  const normalizedQuery = sanitizeFtsQuery(filter.query);
  const itemIdKey = filter.itemId ?? 'all';
  const formatKey = filter.fileFormat ?? 'all';
  const typeKey = filter.itemType ?? 'all';
  const limitKey = filter.limit ?? 50;
  const offsetKey = filter.offset ?? 0;

  return useQuery({
    queryKey: queryKeys.bookContentSearch(
      `${normalizedQuery}|${itemIdKey}|${formatKey}|${typeKey}|${limitKey}|${offsetKey}`,
    ),
    queryFn: () => searchBookContentFts(filter),
    enabled: tauriActive && enabled && normalizedQuery.length > 0,
    placeholderData: normalizedQuery.length > 0 ? keepPreviousData : undefined,
    gcTime: FTS_GC_TIME,
  });
}

export const BOOK_SEARCH_PAGE_SIZE = 40;

export function useInfiniteBookContentSearch(
  filter: Omit<BookContentSearchFilter, 'limit' | 'offset'>,
  enabled = true,
) {
  const tauriActive = isTauriRuntime();
  const normalizedQuery = sanitizeFtsQuery(filter.query);
  const itemIdKey = filter.itemId ?? 'all';
  const formatKey = filter.fileFormat ?? 'all';
  const typeKey = filter.itemType ?? 'all';

  return useInfiniteQuery({
    queryKey: queryKeys.bookContentSearch(
      `${normalizedQuery}|${itemIdKey}|${formatKey}|${typeKey}|infinite|${BOOK_SEARCH_PAGE_SIZE}`,
    ),
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      searchBookContentFts({
        ...filter,
        limit: BOOK_SEARCH_PAGE_SIZE,
        offset: pageParam,
      }),
    getNextPageParam: (lastPage, allPages) => {
      if (lastPage.hits.length === 0) {
        return undefined;
      }
      const loaded = allPages.reduce((sum, page) => sum + page.hits.length, 0);
      return loaded < lastPage.totalHits ? loaded : undefined;
    },
    enabled: tauriActive && enabled && normalizedQuery.length > 0,
    placeholderData: normalizedQuery.length > 0 ? keepPreviousData : undefined,
    gcTime: FTS_GC_TIME,
  });
}

export function useBookIndexSummary(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.bookIndexSummary,
    queryFn: getBookIndexSummary,
    enabled: tauriActive && enabled,
  });
}

export function useItemIndexStatus(itemId: string | null) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.itemIndexStatus(itemId ?? ''),
    queryFn: () => (itemId ? getItemIndexStatus(itemId) : Promise.resolve(null)),
    enabled: Boolean(tauriActive && itemId),
  });
}

export function useSearchBookOptions(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.searchBookOptions,
    queryFn: () => listItems({ sortBy: 'title_asc' }),
    enabled: tauriActive && enabled,
  });
}
