import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauriRuntime } from '@/ipc/client';
import { invalidateSampleLibraryMutation } from '@/query/invalidations';
import { queryKeys } from '@/query/keys';
import { removeBooksFromQueue } from '@/services/bookIndexingService';
import { hasSampleItems } from '@/services/bookRepository';
import { usePomodoroSessionStore } from '@/store/pomodoroSessionStore';

export function useHasSampleItems(enabled = true) {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.hasSample,
    queryFn: hasSampleItems,
    enabled: tauriActive && enabled,
  });
}

export function useSeedSampleLibrary() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { seedSampleLibrary } = await import('@/services/seedService');
      return seedSampleLibrary();
    },
    onSuccess: () => {
      void invalidateSampleLibraryMutation(queryClient);
    },
  });
}

export function useClearSampleLibrary() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { clearSampleLibrary } = await import('@/services/seedService');
      return clearSampleLibrary();
    },
    onSuccess: (deletedIds) => {
      if (deletedIds.length > 0) {
        removeBooksFromQueue(deletedIds);
        usePomodoroSessionStore.getState().clearDeletedBooks(deletedIds);
      }
      void invalidateSampleLibraryMutation(queryClient);
    },
  });
}
