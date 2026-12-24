import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { isTauriRuntime } from '@/ipc/client';
import { sanitizeFtsQuery } from '@/lib/text';
import { invalidateBookmarkMutation } from '@/query/invalidations';
import { FTS_GC_TIME, queryKeys } from '@/query/keys';
import {
  createBookmark,
  deleteBookmark,
  listBookmarksByItem,
  listBookmarksWithItems,
  searchBookmarksFts,
  type SearchBookmarksFtsOptions,
  updateBookmark,
} from '@/services/bookmarkRepository';
import type { CreateBookmarkInput, UpdateBookmarkInput } from '@/types/domain';

export function useBookmarksList(enabled: boolean) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.bookmarks,
    queryFn: listBookmarksWithItems,
    enabled: tauriActive && enabled,
  });
}

export function useItemBookmarks(itemId: string | null) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.itemBookmarks(itemId ?? ''),
    queryFn: () =>
      itemId ? listBookmarksByItem(itemId) : Promise.resolve([]),
    enabled: Boolean(tauriActive && itemId),
  });
}

export function useSearchBookmarksFts(
  query: string,
  enabled: boolean,
  options?: SearchBookmarksFtsOptions,
) {
  const tauriActive = isTauriRuntime();
  const normalized = sanitizeFtsQuery(query);
  const itemId = options?.itemId;
  const limit = options?.limit ?? 50;

  return useQuery({
    queryKey: queryKeys.searchBookmarksFts(normalized, itemId, limit),
    queryFn: () => searchBookmarksFts(query, { itemId, limit }),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: keepPreviousData,
    gcTime: FTS_GC_TIME,
  });
}

export function useCreateBookmark() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateBookmarkInput) => createBookmark(input),
    onSuccess: (_data, variables) => {
      void invalidateBookmarkMutation(queryClient, variables.item_id);
    },
  });
}

export function useUpdateBookmark() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      itemId: string;
      patch: UpdateBookmarkInput;
    }) => updateBookmark(id, patch),
    onSuccess: (_data, variables) => {
      void invalidateBookmarkMutation(queryClient, variables.itemId);
    },
  });
}

export function useDeleteBookmark() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; itemId?: string }) => deleteBookmark(id),
    onSuccess: (_data, variables) => {
      void invalidateBookmarkMutation(queryClient, variables.itemId);
    },
  });
}
