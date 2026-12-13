import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { libraryKeys } from '@/features/library/hooks/useLibraryData';
import { sanitizeFtsQuery } from '@/lib/text';
import {
  getBookIndexSummary,
  getItemIndexStatus,
  searchBookContentFts,
} from '@/services/bookContentRepository';
import { listItems } from '@/services/bookRepository';
import { isTauriRuntime } from '@/services/db';
import type { BookContentSearchFilter } from '@/types/domain';

export function useBookContentSearch(
  filter: BookContentSearchFilter,
  enabled = true,
) {
  const tauriActive = isTauriRuntime();
  const normalizedQuery = sanitizeFtsQuery(filter.query);
  const itemIdKey = filter.itemId ?? 'all';
  const formatKey = filter.fileFormat ?? 'all';
  const typeKey = filter.itemType ?? 'all';
  const limitKey = filter.limit ?? 50;
  const offsetKey = filter.offset ?? 0;

  return useQuery({
    queryKey: libraryKeys.bookContentSearch(
      `${normalizedQuery}|${itemIdKey}|${formatKey}|${typeKey}|${limitKey}|${offsetKey}`,
    ),
    queryFn: () => searchBookContentFts(filter),
    enabled: tauriActive && enabled && normalizedQuery.length > 0,
    placeholderData: keepPreviousData,
  });
}

export function useBookIndexSummary(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.bookIndexSummary,
    queryFn: getBookIndexSummary,
    enabled: tauriActive && enabled,
  });
}

export function useItemIndexStatus(itemId: string | null) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.itemIndexStatus(itemId ?? ''),
    queryFn: () =>
      itemId ? getItemIndexStatus(itemId) : Promise.resolve(null),
    enabled: Boolean(tauriActive && itemId),
  });
}

export function useSearchBookOptions(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.searchBookOptions,
    queryFn: () => listItems({ sortBy: 'title_asc' }),
    enabled: tauriActive && enabled,
  });
}
