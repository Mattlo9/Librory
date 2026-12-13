import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import { libraryKeys } from '@/features/library/hooks/useLibraryData';
import { formatLocalDateKey } from '@/lib/date';
import { sanitizeFtsQuery } from '@/lib/text';
import { isTauriRuntime } from '@/services/db';
import {
  bulkCreateFlashcardsFromHighlights,
  createFlashcard,
  deleteFlashcard,
  getFlashcardStats,
  listDueFlashcards,
  listFlashcardHighlightIds,
  listFlashcardsWithItems,
  resetFlashcardProgress,
  reviewFlashcard,
  searchFlashcardsFts,
  type SearchFlashcardsFtsOptions,
  updateFlashcard,
} from '@/services/flashcardRepository';
import type {
  BulkCreateFlashcardsInput,
  CreateFlashcardInput,
  ReviewFlashcardInput,
  UpdateFlashcardInput,
} from '@/types/domain';

const EMPTY_STRING_ARRAY: string[] = [];

function invalidateFlashcardQueries(
  queryClient: ReturnType<typeof useQueryClient>,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: libraryKeys.flashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: libraryKeys.dueFlashcardsRoot }),
    queryClient.invalidateQueries({ queryKey: libraryKeys.flashcardStatsRoot }),
    queryClient.invalidateQueries({
      queryKey: libraryKeys.flashcardHighlightIds,
    }),
    queryClient.invalidateQueries({
      queryKey: libraryKeys.searchFlashcardsFtsRoot,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
  ]);
}

export function useFlashcardsList(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.flashcards,
    queryFn: listFlashcardsWithItems,
    enabled: tauriActive && enabled,
  });
}

export function useDueFlashcards(
  localDate: string,
  itemId: string | null = null,
  enabled = true,
) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.dueFlashcards(localDate, itemId),
    queryFn: () => listDueFlashcards(localDate, itemId, 200),
    enabled: tauriActive && enabled,
  });
}

export function useFlashcardStats(localDate: string, enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: libraryKeys.flashcardStats(localDate),
    queryFn: () => getFlashcardStats(localDate),
    enabled: tauriActive && enabled,
  });
}

export function useFlashcardHighlightIds(enabled = true) {
  const tauriActive = isTauriRuntime();
  const query = useQuery({
    queryKey: libraryKeys.flashcardHighlightIds,
    queryFn: listFlashcardHighlightIds,
    enabled: tauriActive && enabled,
  });

  const ids = query.data ?? EMPTY_STRING_ARRAY;
  const idSet = useMemo(() => new Set(ids), [ids]);

  return {
    ...query,
    idSet,
  };
}

export function useSearchFlashcardsFts(
  query: string,
  enabled: boolean,
  options?: SearchFlashcardsFtsOptions,
) {
  const tauriActive = isTauriRuntime();
  const normalized = sanitizeFtsQuery(query);
  const itemId = options?.itemId;
  const cardType = options?.cardType;
  const status = options?.status;
  const localDate = options?.localDate;
  const limit = options?.limit ?? 50;

  return useQuery({
    queryKey: libraryKeys.searchFlashcardsFts(
      normalized,
      itemId,
      cardType,
      status,
      localDate,
      limit,
    ),
    queryFn: () =>
      searchFlashcardsFts(query, {
        itemId,
        cardType,
        status,
        localDate,
        limit,
      }),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: keepPreviousData,
  });
}

export function useCreateFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateFlashcardInput) => createFlashcard(input),
    onSuccess: () => {
      void invalidateFlashcardQueries(queryClient);
    },
  });
}

export function useBulkCreateFlashcardsFromHighlights() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (
      input: Omit<BulkCreateFlashcardsInput, 'due_date'> & {
        due_date?: string;
      },
    ) => bulkCreateFlashcardsFromHighlights(input),
    onSuccess: () => {
      void invalidateFlashcardQueries(queryClient);
    },
  });
}

export function useUpdateFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateFlashcardInput }) =>
      updateFlashcard(id, patch),
    onSuccess: () => {
      void invalidateFlashcardQueries(queryClient);
    },
  });
}

export function useResetFlashcardProgress() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      localDate = formatLocalDateKey(new Date()),
    }: {
      id: string;
      localDate?: string;
    }) => resetFlashcardProgress(id, localDate),
    onSuccess: () => {
      void invalidateFlashcardQueries(queryClient);
    },
  });
}

export function useDeleteFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteFlashcard(id),
    onSuccess: () => {
      void invalidateFlashcardQueries(queryClient);
    },
  });
}

export function useReviewFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ReviewFlashcardInput) => reviewFlashcard(input),
    onSuccess: () => {
      void invalidateFlashcardQueries(queryClient);
    },
  });
}
