import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clearEpubChapterCache } from '@/features/reader/lib/epubChapterCache';
import { isTauriRuntime } from '@/ipc/client';
import { queryKeys } from '@/query/keys';
import {
  backupDatabase,
  backupFullLibrary,
  gcOrphanFiles,
  getStorageUsage,
  openDataDirectory,
  pickAndInspectBackup,
  restoreBackup,
} from '@/services/fileService';
import { useNavigationStore } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useReaderWorkspaceStore } from '@/store/readerWorkspaceStore';
import { useSelectionStore } from '@/store/selectionStore';

export function useStorageUsage() {
  const tauriActive = isTauriRuntime();
  return useQuery({
    queryKey: queryKeys.storageUsage,
    queryFn: getStorageUsage,
    enabled: tauriActive,
    staleTime: 5 * 60_000,
  });
}

export function useSettingsBackupActions() {
  const queryClient = useQueryClient();

  const fullBackupMutation = useMutation({
    mutationFn: backupFullLibrary,
  });

  const sqliteBackupMutation = useMutation({
    mutationFn: backupDatabase,
  });

  const inspectBackupMutation = useMutation({
    mutationFn: pickAndInspectBackup,
  });

  const restoreBackupMutation = useMutation({
    mutationFn: (restoreToken: string) => restoreBackup(restoreToken),
    onSuccess: async () => {
      clearEpubChapterCache();
      useSelectionStore.getState().clearSelection();
      useNavigationStore.getState().setSelectedItemId(null);
      useNavigationStore.getState().closeReader();
      useReaderWorkspaceStore.getState().resetWorkspace();
      usePreferencesStore.getState().setLinkedBookPref(null);
      await queryClient.resetQueries();
      await Promise.all([
        queryClient.refetchQueries({ queryKey: queryKeys.storageUsage }),
        queryClient.refetchQueries({ queryKey: queryKeys.bookIndexSummary }),
      ]);
    },
  });

  const gcOrphansMutation = useMutation({
    mutationFn: gcOrphanFiles,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.storageUsage });
    },
  });

  const openDataDirMutation = useMutation({
    mutationFn: openDataDirectory,
  });

  return {
    fullBackupMutation,
    sqliteBackupMutation,
    inspectBackupMutation,
    restoreBackupMutation,
    gcOrphansMutation,
    openDataDirMutation,
  };
}
