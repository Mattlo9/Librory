import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauriRuntime } from '@/ipc/client';
import { invalidateSampleLibraryMutation, removeItemsFromCaches } from '@/query/invalidations';
import { queryKeys } from '@/query/keys';
import { removeBooksFromQueue } from '@/services/bookIndexingService';
import { hasSampleItems } from '@/services/bookRepository';
import { useNavigationStore } from '@/store/navigationStore';
import { usePomodoroSessionStore } from '@/store/pomodoroSessionStore';
import { useSelectionStore } from '@/store/selectionStore';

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
        useSelectionStore.getState().pruneSelection(deletedIds);
        removeItemsFromCaches(queryClient, deletedIds);
        const nav = useNavigationStore.getState();
        const deletedSet = new Set(deletedIds);
        if (nav.selectedItemId && deletedSet.has(nav.selectedItemId)) {
          nav.setSelectedItemId(null);
        }
        if (nav.coverEditorItemId && deletedSet.has(nav.coverEditorItemId)) {
          nav.setCoverEditorItemId(null);
        }
      }
      void invalidateSampleLibraryMutation(queryClient);
    },
  });
}
