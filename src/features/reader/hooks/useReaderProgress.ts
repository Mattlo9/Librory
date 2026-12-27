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

  const itemId = item?.id ?? null;
  const itemStatus = item?.status ?? null;
  const itemLastOpenedAt = item?.last_opened_at ?? null;
  const itemPageCount = item?.page_count ?? 0;
  const itemCurrentPage = item?.current_page ?? 0;

  const saveMutateRef = useRef(saveReadingProgress.mutate);
  const saveTimerRef = useRef<number | null>(null);
  const pendingProgressRef = useRef<SaveReadingProgressInput | null>(null);
  const persistedProgressRef = useRef<{
    itemId: string;
    page: number;
    pageCount: number;
  } | null>(
    itemId !== null && itemLastOpenedAt !== null && itemPageCount > 0
      ? {
          itemId,
          page: itemCurrentPage,
          pageCount: itemPageCount,
        }
      : null,
  );

  useEffect(() => {
    saveMutateRef.current = saveReadingProgress.mutate;
  }, [saveReadingProgress.mutate]);

  useEffect(() => {
    if (
      itemId !== null &&
      itemLastOpenedAt !== null &&
      itemPageCount > 0 &&
      (persistedProgressRef.current === null ||
        persistedProgressRef.current.itemId !== itemId)
    ) {
      persistedProgressRef.current = {
        itemId,
        page: itemCurrentPage,
        pageCount: itemPageCount,
      };
    }
  }, [itemId, itemLastOpenedAt, itemPageCount, itemCurrentPage]);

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
    if (itemId === null || !enabled || !ready || pageCount <= 0) {
      return;
    }

    const needsImmediateSync =
      itemLastOpenedAt === null ||
      itemPageCount !== pageCount ||
      itemStatus === 'inbox' ||
      itemStatus === 'to_read';

    const payload: SaveReadingProgressInput = {
      itemId,
      currentPage,
      pageCount,
    };

    const persisted = persistedProgressRef.current;
    const alreadySaved =
      persisted !== null &&
      persisted.itemId === itemId &&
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
    itemId,
    itemStatus,
    itemLastOpenedAt,
    itemPageCount,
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
    if (itemId === null || pageCount <= 0) return;
    clearTimer();
    pendingProgressRef.current = null;
    persistedProgressRef.current = {
      itemId,
      page: currentPage,
      pageCount,
    };
    saveMutateRef.current({
      itemId,
      currentPage,
      pageCount,
      markFinished: itemStatus !== 'finished',
    });
  }, [itemId, itemStatus, pageCount, currentPage, clearTimer]);

  return {
    isSavingProgress: saveReadingProgress.isPending,
    flushPendingProgress,
    toggleFinished,
  };
}
