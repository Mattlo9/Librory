import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { libraryKeys } from '@/features/library/hooks/useLibraryData';
import { useIndexingStore } from '@/store/indexingStore';
import { useUiStore } from '@/store/uiStore';

interface BookIndexingEngineProps {
  enabled: boolean;
}

const STARTUP_INDEX_DELAY_MS = 2500;

/**
 * Coordinates background full-text book indexing, invalidates TanStack Query caches
 * as each book finishes, and pauses automatically while the user is actively reading.
 */
export function BookIndexingEngine({ enabled }: BookIndexingEngineProps) {
  const queryClient = useQueryClient();
  const isReading = useUiStore((s) => s.readerTarget !== null);

  useEffect(() => {
    const storeState = useIndexingStore.getState();
    if (isReading) {
      if (!storeState.pausedForReader) {
        storeState.setProgressState({ pausedForReader: true });
      }
      return;
    }

    if (storeState.isRunning || storeState.queuedCount > 0) {
      void import('@/services/bookIndexingService').then((mod) => {
        mod.setReaderPaused(false);
      });
    } else if (storeState.pausedForReader) {
      storeState.setProgressState({ pausedForReader: false });
    }
  }, [isReading]);

  useEffect(() => {
    if (!enabled) return;

    let disposed = false;
    let unsubIndexed: (() => void) | null = null;
    let timer: number | null = null;

    void import('@/services/bookIndexingService').then((mod) => {
      if (disposed) return;

      unsubIndexed = mod.onItemIndexed((itemId) => {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: libraryKeys.bookIndexSummary }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.itemIndexStatus(itemId),
          }),
          queryClient.invalidateQueries({
            queryKey: libraryKeys.bookContentSearchRoot,
            refetchType: 'active',
          }),
        ]);
      });

      timer = window.setTimeout(() => {
        if (!disposed) {
          void mod.startAutoIndexing(false).catch(() => {});
        }
      }, STARTUP_INDEX_DELAY_MS);
    });

    return () => {
      disposed = true;
      unsubIndexed?.();
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [enabled, queryClient]);

  return null;
}
