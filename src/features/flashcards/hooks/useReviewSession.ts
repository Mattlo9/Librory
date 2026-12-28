import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { FlashcardWithItem, ReviewRating } from '@/types/domain';

export interface ReviewSessionState {
  scopeKey: string;
  initialized: boolean;
  queue: FlashcardWithItem[];
  requeuedIds: string[];
  completedIds: string[];
  totalRated: number;
  passedCount: number;
}

export interface RatingRollbackSnapshot {
  card: FlashcardWithItem;
  rating: ReviewRating;
  wasRequeued: boolean;
  wasCompleted: boolean;
}

type ReviewSessionAction =
  | { type: 'SYNC'; scopeKey: string; dueCards: FlashcardWithItem[] }
  | { type: 'RATE_AGAIN'; cardId: string; updatedCard?: FlashcardWithItem }
  | { type: 'RATE_PASS'; cardId: string }
  | { type: 'REFRESH_CARD'; updatedCard: FlashcardWithItem }
  | { type: 'ROLLBACK_RATING'; snapshot: RatingRollbackSnapshot }
  | { type: 'SUSPEND'; cardId: string }
  | { type: 'RESTART'; scopeKey: string; dueCards: FlashcardWithItem[] };

function createEmptySession(scopeKey: string): ReviewSessionState {
  return {
    scopeKey,
    initialized: false,
    queue: [],
    requeuedIds: [],
    completedIds: [],
    totalRated: 0,
    passedCount: 0,
  };
}

function reviewSessionReducer(
  state: ReviewSessionState,
  action: ReviewSessionAction,
): ReviewSessionState {
  switch (action.type) {
    case 'SYNC': {
      if (state.scopeKey !== action.scopeKey || !state.initialized) {
        return {
          scopeKey: action.scopeKey,
          initialized: true,
          queue: action.dueCards,
          requeuedIds: [],
          completedIds: [],
          totalRated: 0,
          passedCount: 0,
        };
      }

      const dueById = new Map(action.dueCards.map((c) => [c.id, c]));
      const completedSet = new Set(state.completedIds);
      const inQueueIds = new Set<string>();
      const nextQueue: FlashcardWithItem[] = [];

      const canPruneMissing = action.dueCards.length < 200;
      for (const existing of state.queue) {
        const refreshed = dueById.get(existing.id);
        if (!refreshed && canPruneMissing) {
          continue;
        }
        nextQueue.push(refreshed ?? existing);
        inQueueIds.add(existing.id);
      }

      for (const card of action.dueCards) {
        if (!inQueueIds.has(card.id) && !completedSet.has(card.id)) {
          nextQueue.push(card);
        }
      }

      return {
        ...state,
        queue: nextQueue,
      };
    }

    case 'RATE_AGAIN': {
      const idx = state.queue.findIndex((c) => c.id === action.cardId);
      if (idx < 0) return state;
      const targetCard = state.queue[idx]!;
      const rest = [...state.queue.slice(0, idx), ...state.queue.slice(idx + 1)];
      const refreshedCard = action.updatedCard ?? targetCard;
      const nextQueue = [...rest, refreshedCard];
      const nextRequeued = state.requeuedIds.includes(action.cardId)
        ? state.requeuedIds
        : [...state.requeuedIds, action.cardId];

      return {
        ...state,
        queue: nextQueue,
        requeuedIds: nextRequeued,
        totalRated: state.totalRated + 1,
      };
    }

    case 'RATE_PASS': {
      const idx = state.queue.findIndex((c) => c.id === action.cardId);
      if (idx < 0) return state;
      const rest = [...state.queue.slice(0, idx), ...state.queue.slice(idx + 1)];
      return {
        ...state,
        queue: rest,
        completedIds: state.completedIds.includes(action.cardId)
          ? state.completedIds
          : [...state.completedIds, action.cardId],
        totalRated: state.totalRated + 1,
        passedCount: state.passedCount + 1,
      };
    }

    case 'REFRESH_CARD': {
      const idx = state.queue.findIndex((c) => c.id === action.updatedCard.id);
      if (idx < 0) return state;
      const nextQueue = state.queue.slice();
      nextQueue[idx] = action.updatedCard;
      return {
        ...state,
        queue: nextQueue,
      };
    }

    case 'ROLLBACK_RATING': {
      const { card, rating, wasRequeued, wasCompleted } = action.snapshot;
      const filteredQueue = state.queue.filter((c) => c.id !== card.id);
      const nextQueue = [card, ...filteredQueue];
      return {
        ...state,
        queue: nextQueue,
        requeuedIds:
          rating === 1 && !wasRequeued
            ? state.requeuedIds.filter((id) => id !== card.id)
            : state.requeuedIds,
        completedIds:
          rating !== 1 && !wasCompleted
            ? state.completedIds.filter((id) => id !== card.id)
            : state.completedIds,
        totalRated: Math.max(0, state.totalRated - 1),
        passedCount: rating !== 1 ? Math.max(0, state.passedCount - 1) : state.passedCount,
      };
    }

    case 'SUSPEND': {
      if (!state.queue.some((c) => c.id === action.cardId)) return state;
      return {
        ...state,
        queue: state.queue.filter((c) => c.id !== action.cardId),
        completedIds: state.completedIds.includes(action.cardId)
          ? state.completedIds
          : [...state.completedIds, action.cardId],
      };
    }

    case 'RESTART': {
      return {
        scopeKey: action.scopeKey,
        initialized: true,
        queue: action.dueCards,
        requeuedIds: [],
        completedIds: [],
        totalRated: 0,
        passedCount: 0,
      };
    }
  }
}

export function useReviewSession(
  scopeKey: string,
  dueCards: FlashcardWithItem[],
  isLoading: boolean,
) {
  const [session, dispatch] = useReducer(reviewSessionReducer, scopeKey, createEmptySession);
  const cardShownAtRef = useRef<number>(Date.now());

  useEffect(() => {
    if (isLoading) return;
    dispatch({ type: 'SYNC', scopeKey, dueCards });
  }, [dueCards, isLoading, scopeKey]);

  const currentCard = session.queue[0] ?? null;
  const requeuedSet = useMemo(() => new Set(session.requeuedIds), [session.requeuedIds]);

  const applyRatingOutcome = useCallback(
    (cardId: string, rating: ReviewRating, updatedCard?: FlashcardWithItem) => {
      if (rating === 1) {
        dispatch({ type: 'RATE_AGAIN', cardId, updatedCard });
      } else {
        dispatch({ type: 'RATE_PASS', cardId });
      }
    },
    [],
  );

  const refreshCardInQueue = useCallback((updatedCard: FlashcardWithItem) => {
    dispatch({ type: 'REFRESH_CARD', updatedCard });
  }, []);

  const rollbackRatingOutcome = useCallback((snapshot: RatingRollbackSnapshot) => {
    dispatch({ type: 'ROLLBACK_RATING', snapshot });
  }, []);

  const removeSuspendedCard = useCallback((cardId: string) => {
    dispatch({ type: 'SUSPEND', cardId });
  }, []);

  const restartQueue = useCallback(() => {
    dispatch({ type: 'RESTART', scopeKey, dueCards });
    cardShownAtRef.current = Date.now();
  }, [dueCards, scopeKey]);

  return {
    session,
    currentCard,
    requeuedSet,
    cardShownAtRef,
    applyRatingOutcome,
    refreshCardInQueue,
    rollbackRatingOutcome,
    removeSuspendedCard,
    restartQueue,
  };
}
