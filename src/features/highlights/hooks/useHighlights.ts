import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { isTauriRuntime } from '@/ipc/client';
import { sanitizeFtsQuery } from '@/lib/text';
import {
  invalidateCreateHighlight,
  invalidateDeleteHighlight,
  invalidateUpdateHighlight,
} from '@/query/invalidations';
import { FTS_GC_TIME, queryKeys } from '@/query/keys';
import {
  createHighlight,
  deleteHighlight,
  listHighlightsByItem,
  listHighlightsWithItems,
  searchHighlightsFts,
  type SearchHighlightsFtsOptions,
  updateHighlight,
} from '@/services/highlightRepository';
import type { CreateHighlightInput, UpdateHighlightInput } from '@/types/domain';

export function useHighlightsList(enabled: boolean) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.highlights,
    queryFn: listHighlightsWithItems,
    enabled: tauriActive && enabled,
  });
}

export function useItemHighlights(itemId: string | null) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.itemHighlights(itemId ?? ''),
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
    queryKey: queryKeys.searchHighlightsFts(normalized, color, itemId, limit),
    queryFn: () => searchHighlightsFts(query, { color, itemId, limit }),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: keepPreviousData,
    gcTime: FTS_GC_TIME,
  });
}

export function useCreateHighlight() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateHighlightInput) => createHighlight(input),
    onSuccess: (_data, variables) => {
      void invalidateCreateHighlight(queryClient, variables.item_id);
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
      void invalidateUpdateHighlight(queryClient, variables.itemId);
    },
  });
}

export function useDeleteHighlight() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteHighlight(id),
    onSuccess: () => {
      void invalidateDeleteHighlight(queryClient);
    },
  });
}
