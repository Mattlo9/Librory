import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { invalidateBookIndexed } from '@/query/invalidations';
import { useNavigationStore } from '@/store/navigationStore';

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
  const isReading = useNavigationStore((s) => s.readerTarget !== null);

  useEffect(() => {
    void import('@/services/bookIndexingService').then((mod) => {
      mod.setReaderPaused(isReading);
    });
  }, [isReading]);

  useEffect(() => {
    if (!enabled) return;

    let disposed = false;
    let unsubIndexed: (() => void) | null = null;
    let timer: number | null = null;

    void import('@/services/bookIndexingService').then((mod) => {
      if (disposed) return;

      unsubIndexed = mod.onItemIndexed((itemId) => {
        void invalidateBookIndexed(queryClient, itemId);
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
