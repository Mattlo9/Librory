import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { isTauriRuntime } from '@/ipc/client';
import { formatLocalDateKey } from '@/lib/date';
import { sanitizeFtsQuery } from '@/lib/text';
import { invalidateFlashcardMutation } from '@/query/invalidations';
import { FTS_GC_TIME, queryKeys } from '@/query/keys';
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
  FlashcardStatsSummary,
  FlashcardWithItem,
  NavigationCounts,
  ReviewFlashcardInput,
  UpdateFlashcardInput,
} from '@/types/domain';

function addDaysToLocalDate(localDate: string, days: number): string {
  const [y, m, d] = localDate.split('-').map((n) => Number.parseInt(n, 10));
  if (!y || !m || !d) return localDate;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function replaceCardInList(
  list: FlashcardWithItem[] | undefined,
  updated: FlashcardWithItem,
): FlashcardWithItem[] | undefined {
  if (!list) return list;
  const idx = list.findIndex((entry) => entry.id === updated.id);
  if (idx < 0) return list;
  const next = list.slice();
  next[idx] = updated;
  return next;
}

function reconcileStatsForCardTransition(
  prev: FlashcardStatsSummary,
  prevCard: FlashcardWithItem,
  nextCard: FlashcardWithItem,
  localDate: string,
): FlashcardStatsSummary {
  const tomorrow = addDaysToLocalDate(localDate, 1);
  const wasLearning = prevCard.state === 'learning' || prevCard.state === 'relearning';
  const isLearning = nextCard.state === 'learning' || nextCard.state === 'relearning';
  const wasMature = prevCard.state === 'review' && prevCard.interval_days >= 21;
  const isMature = nextCard.state === 'review' && nextCard.interval_days >= 21;
  const wasDueTomorrow = prevCard.due_date === tomorrow;
  const isDueTomorrow = nextCard.due_date === tomorrow;

  return {
    ...prev,
    newCards: Math.max(
      0,
      prev.newCards - (prevCard.state === 'new' ? 1 : 0) + (nextCard.state === 'new' ? 1 : 0),
    ),
    learningCards: Math.max(0, prev.learningCards - (wasLearning ? 1 : 0) + (isLearning ? 1 : 0)),
    matureCards: Math.max(0, prev.matureCards - (wasMature ? 1 : 0) + (isMature ? 1 : 0)),
    dueTomorrow: Math.max(0, prev.dueTomorrow - (wasDueTomorrow ? 1 : 0) + (isDueTomorrow ? 1 : 0)),
    reviewStreakDays: prev.reviewStreakDays > 0 ? prev.reviewStreakDays : 1,
  };
}

const EMPTY_STRING_ARRAY: string[] = [];

export function useFlashcardsList(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.flashcards,
    queryFn: listFlashcardsWithItems,
    enabled: tauriActive && enabled,
  });
}

export function useDueFlashcards(localDate: string, itemId: string | null = null, enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.dueFlashcards(localDate, itemId),
    queryFn: () => listDueFlashcards(localDate, itemId, 200),
    enabled: tauriActive && enabled,
  });
}

export function useFlashcardStats(localDate: string, enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.flashcardStats(localDate),
    queryFn: () => getFlashcardStats(localDate),
    enabled: tauriActive && enabled,
  });
}

export function useFlashcardHighlightIds(enabled = true) {
  const tauriActive = isTauriRuntime();
  const query = useQuery({
    queryKey: queryKeys.flashcardHighlightIds,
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
    queryKey: queryKeys.searchFlashcardsFts(normalized, itemId, cardType, status, localDate, limit),
    queryFn: () =>
      searchFlashcardsFts(query, {
        itemId,
        cardType,
        status,
        localDate,
        limit,
      }),
    enabled: tauriActive && enabled && normalized.length > 0,
    placeholderData: normalized.length > 0 ? keepPreviousData : undefined,
    gcTime: FTS_GC_TIME,
  });
}

export function useCreateFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateFlashcardInput) => createFlashcard(input),
    onSuccess: () => {
      void invalidateFlashcardMutation(queryClient);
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
      void invalidateFlashcardMutation(queryClient);
    },
  });
}

export function useUpdateFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateFlashcardInput }) =>
      updateFlashcard(id, patch),
    onSuccess: () => {
      void invalidateFlashcardMutation(queryClient);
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
      void invalidateFlashcardMutation(queryClient);
    },
  });
}

export function useDeleteFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteFlashcard(id),
    onSuccess: () => {
      void invalidateFlashcardMutation(queryClient);
    },
  });
}

let inFlightReviewCount = 0;
let reviewMutationSeq = 0;

export function useReviewFlashcard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ReviewFlashcardInput) => reviewFlashcard(input),
    onMutate: (variables) => {
      inFlightReviewCount += 1;
      reviewMutationSeq += 1;
      const startedSeq = reviewMutationSeq;
      const statsKey = queryKeys.flashcardStats(variables.local_date);
      const navCountsKey = queryKeys.navCounts(variables.local_date);

      const previousStats = queryClient.getQueryData<FlashcardStatsSummary>(statsKey);
      const previousNavCounts = queryClient.getQueryData<NavigationCounts>(navCountsKey);
      const previousFlashcards = queryClient.getQueryData<FlashcardWithItem[]>(
        queryKeys.flashcards,
      );
      const previousDueQueries = queryClient.getQueriesData<FlashcardWithItem[]>({
        queryKey: queryKeys.dueFlashcardsRoot,
      });

      let prevCard: FlashcardWithItem | undefined = previousFlashcards?.find(
        (c) => c.id === variables.id,
      );
      if (!prevCard) {
        for (const [, cards] of previousDueQueries) {
          const hit = cards?.find((c) => c.id === variables.id);
          if (hit) {
            prevCard = hit;
            break;
          }
        }
      }

      const passed = variables.rating !== 1;
      if (previousStats) {
        queryClient.setQueryData<FlashcardStatsSummary>(statsKey, {
          ...previousStats,
          reviewedToday: previousStats.reviewedToday + 1,
          dueToday: passed ? Math.max(0, previousStats.dueToday - 1) : previousStats.dueToday,
          reviewStreakDays: previousStats.reviewStreakDays > 0 ? previousStats.reviewStreakDays : 1,
        });
      }

      if (previousNavCounts && passed) {
        queryClient.setQueryData<NavigationCounts>(navCountsKey, {
          ...previousNavCounts,
          due_flashcards: Math.max(0, previousNavCounts.due_flashcards - 1),
        });
      }

      if (passed) {
        queryClient.setQueriesData<FlashcardWithItem[]>(
          { queryKey: queryKeys.dueFlashcardsRoot },
          (prev) => prev?.filter((entry) => entry.id !== variables.id),
        );
      }

      return {
        startedSeq,
        previousStats,
        previousNavCounts,
        previousFlashcards,
        previousDueQueries,
        prevCard,
      };
    },
    onSuccess: (result, variables, context) => {
      const updatedCard = result.card;
      queryClient.setQueryData<FlashcardWithItem[]>(queryKeys.flashcards, (prev) =>
        replaceCardInList(prev, updatedCard),
      );

      if (result.nextDueDate > variables.local_date) {
        queryClient.setQueriesData<FlashcardWithItem[]>(
          { queryKey: queryKeys.dueFlashcardsRoot },
          (prev) => prev?.filter((entry) => entry.id !== variables.id),
        );
      } else {
        queryClient.setQueriesData<FlashcardWithItem[]>(
          { queryKey: queryKeys.dueFlashcardsRoot },
          (prev) => replaceCardInList(prev, updatedCard),
        );
      }

      const prevCard = context?.prevCard;
      if (prevCard) {
        const statsKey = queryKeys.flashcardStats(variables.local_date);
        queryClient.setQueryData<FlashcardStatsSummary>(statsKey, (prev) =>
          prev
            ? reconcileStatsForCardTransition(prev, prevCard, updatedCard, variables.local_date)
            : prev,
        );
      }

      void queryClient.invalidateQueries({
        queryKey: queryKeys.searchFlashcardsFtsRoot,
        refetchType: 'active',
      });
    },
    onError: (_err, variables, context) => {
      if (!context) return;
      // Avoid overwriting concurrent successful reviews with a stale pre-mutation snapshot.
      if (context.startedSeq !== reviewMutationSeq) {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.dueFlashcardsRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.flashcardStatsRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.navCountsRoot }),
          queryClient.invalidateQueries({ queryKey: queryKeys.flashcardsRoot }),
        ]);
        return;
      }
      if (context.previousStats !== undefined) {
        queryClient.setQueryData(
          queryKeys.flashcardStats(variables.local_date),
          context.previousStats,
        );
      }
      if (context.previousNavCounts !== undefined) {
        queryClient.setQueryData(
          queryKeys.navCounts(variables.local_date),
          context.previousNavCounts,
        );
      }
      if (context.previousFlashcards !== undefined) {
        queryClient.setQueryData(queryKeys.flashcards, context.previousFlashcards);
      }
      for (const [key, data] of context.previousDueQueries) {
        queryClient.setQueryData(key, data);
      }
    },
    onSettled: (_data, _error, variables) => {
      inFlightReviewCount = Math.max(0, inFlightReviewCount - 1);
      if (inFlightReviewCount === 0) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.flashcardStats(variables.local_date),
        });
      }
    },
  });
}
