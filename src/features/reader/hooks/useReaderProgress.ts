import { useCallback, useEffect, useRef } from 'react';
import { useSaveReadingProgress } from '@/features/library/hooks/useLibraryMutations';
import type { LibraryItem, SaveReadingProgressInput } from '@/types/domain';

const PROGRESS_DEBOUNCE_MS = 1500;

interface UseReaderProgressOptions {
  item: LibraryItem | null;
  enabled: boolean;
  ready: boolean;
  currentPage: number;
  pageCount: number;
}

/**
 * Shared debounced + unmount/pagehide reading-progress persistence hook for PDF and EPUB readers.
 */
export function useReaderProgress({
  item,
  enabled,
  ready,
  currentPage,
  pageCount,
}: UseReaderProgressOptions) {
  const saveReadingProgress = useSaveReadingProgress();

  const saveMutateRef = useRef(saveReadingProgress.mutate);
  const saveTimerRef = useRef<number | null>(null);
  const pendingProgressRef = useRef<SaveReadingProgressInput | null>(null);
  const persistedProgressRef = useRef<{
    itemId: string;
    page: number;
    pageCount: number;
  } | null>(
    item && item.last_opened_at !== null && item.page_count > 0
      ? {
          itemId: item.id,
          page: item.current_page,
          pageCount: item.page_count,
        }
      : null,
  );

  useEffect(() => {
    saveMutateRef.current = saveReadingProgress.mutate;
  }, [saveReadingProgress.mutate]);

  useEffect(() => {
    if (
      item &&
      item.last_opened_at !== null &&
      item.page_count > 0 &&
      (persistedProgressRef.current === null ||
        persistedProgressRef.current.itemId !== item.id)
    ) {
      persistedProgressRef.current = {
        itemId: item.id,
        page: item.current_page,
        pageCount: item.page_count,
      };
    }
  }, [item]);

  const clearTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const flushPendingProgress = useCallback(() => {
    clearTimer();
    const pending = pendingProgressRef.current;
    if (!pending) return;
    saveMutateRef.current(pending);
    persistedProgressRef.current = {
      itemId: pending.itemId,
      page: pending.currentPage,
      pageCount: pending.pageCount ?? pageCount,
    };
    pendingProgressRef.current = null;
  }, [clearTimer, pageCount]);

  useEffect(() => {
    if (!item || !enabled || !ready || pageCount <= 0) {
      return;
    }

    const needsImmediateSync =
      item.last_opened_at === null ||
      item.page_count !== pageCount ||
      item.status === 'inbox' ||
      item.status === 'to_read';

    const payload: SaveReadingProgressInput = {
      itemId: item.id,
      currentPage,
      pageCount,
    };

    const persisted = persistedProgressRef.current;
    const alreadySaved =
      persisted !== null &&
      persisted.itemId === item.id &&
      persisted.page === currentPage &&
      persisted.pageCount === pageCount &&
      !needsImmediateSync;

    if (alreadySaved) {
      pendingProgressRef.current = null;
      return;
    }

    pendingProgressRef.current = payload;
    clearTimer();

    if (needsImmediateSync) {
      flushPendingProgress();
      return;
    }

    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      flushPendingProgress();
    }, PROGRESS_DEBOUNCE_MS);

    return clearTimer;
  }, [
    item,
    enabled,
    ready,
    pageCount,
    currentPage,
    clearTimer,
    flushPendingProgress,
  ]);

  useEffect(() => {
    const handlePageHide = () => {
      flushPendingProgress();
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      flushPendingProgress();
    };
  }, [flushPendingProgress]);

  const toggleFinished = useCallback(() => {
    if (!item || pageCount <= 0) return;
    clearTimer();
    pendingProgressRef.current = null;
    persistedProgressRef.current = {
      itemId: item.id,
      page: currentPage,
      pageCount,
    };
    saveMutateRef.current({
      itemId: item.id,
      currentPage,
      pageCount,
      markFinished: item.status !== 'finished',
    });
  }, [item, pageCount, currentPage, clearTimer]);

  return {
    isSavingProgress: saveReadingProgress.isPending,
    flushPendingProgress,
    toggleFinished,
  };
}
