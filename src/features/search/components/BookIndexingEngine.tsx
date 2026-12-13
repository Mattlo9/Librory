import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { libraryKeys } from '@/features/library/hooks/useLibraryData';
import {
  onItemIndexed,
  setReaderPaused,
  startAutoIndexing,
} from '@/services/bookIndexingService';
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
    setReaderPaused(isReading);
  }, [isReading]);

  useEffect(() => {
    if (!enabled) return;

    const unsubIndexed = onItemIndexed((itemId) => {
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

    const timer = window.setTimeout(() => {
      void startAutoIndexing(false).catch(() => {});
    }, STARTUP_INDEX_DELAY_MS);

    return () => {
      unsubIndexed();
      window.clearTimeout(timer);
    };
  }, [enabled, queryClient]);

  return null;
}
