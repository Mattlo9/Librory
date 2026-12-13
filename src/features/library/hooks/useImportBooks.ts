import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { libraryKeys } from '@/features/library/hooks/useLibraryData';
import {
  pickImportableFiles,
  subscribeToFileDrops,
} from '@/services/fileService';
import type { ImportBatchProgress, ImportBatchSummary } from '@/types/domain';

const IDLE_PROGRESS: ImportBatchProgress = {
  active: false,
  current: 0,
  total: 0,
  currentFilename: '',
};

export function useImportBooks(enabled: boolean) {
  const queryClient = useQueryClient();
  const isRunningRef = useRef(false);

  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [draggedCount, setDraggedCount] = useState(0);
  const [progress, setProgress] = useState<ImportBatchProgress>(IDLE_PROGRESS);
  const [summary, setSummary] = useState<ImportBatchSummary | null>(null);

  const importPaths = useCallback(
    async (paths: string[]) => {
      if (!enabled || paths.length === 0 || isRunningRef.current) {
        return;
      }

      isRunningRef.current = true;
      setSummary(null);
      setProgress({
        active: true,
        current: 0,
        total: paths.length,
        currentFilename: '',
      });

      try {
        const { importLocalFiles } = await import('@/services/importService');
        const result = await importLocalFiles(paths, (nextProgress) => {
          setProgress(nextProgress);
        });
        setSummary(result);

        if (result.imported.length > 0) {
          const { enqueueBooks } = await import('@/services/bookIndexingService');
          enqueueBooks(
            result.imported.map((item) => ({
              id: item.id,
              title: item.title,
              file_path: item.file_path,
              file_format: item.file_format,
              file_size: item.file_size,
            })),
            { resetNotice: true },
          );
          void Promise.all([
            queryClient.invalidateQueries({ queryKey: libraryKeys.itemsRoot }),
            queryClient.invalidateQueries({ queryKey: libraryKeys.navCounts }),
            queryClient.invalidateQueries({
              queryKey: libraryKeys.typeCountsRoot,
            }),
            queryClient.invalidateQueries({
              queryKey: libraryKeys.statusCountsRoot,
            }),
            queryClient.invalidateQueries({ queryKey: libraryKeys.stats }),
            queryClient.invalidateQueries({
              queryKey: libraryKeys.activityStatsRoot,
            }),
            queryClient.invalidateQueries({
              queryKey: libraryKeys.pomodoroBookOptions,
            }),
            queryClient.invalidateQueries({ queryKey: libraryKeys.shelves }),
            queryClient.invalidateQueries({ queryKey: libraryKeys.hasSample }),
            queryClient.invalidateQueries({
              queryKey: libraryKeys.bookIndexSummary,
            }),
            queryClient.invalidateQueries({
              queryKey: libraryKeys.searchBookOptions,
            }),
          ]);
        }
      } finally {
        isRunningRef.current = false;
        setProgress(IDLE_PROGRESS);
      }
    },
    [enabled, queryClient],
  );

  const importFromDialog = useCallback(async () => {
    if (!enabled || isRunningRef.current) {
      return;
    }

    const selectedPaths = await pickImportableFiles();
    if (selectedPaths.length > 0) {
      await importPaths(selectedPaths);
    }
  }, [enabled, importPaths]);

  const dismissSummary = useCallback(() => {
    setSummary(null);
  }, []);

  useEffect(() => {
    if (!enabled) return;

    let disposed = false;
    let unlisten: (() => void) | null = null;

    void subscribeToFileDrops({
      onEnter: (paths) => {
        setIsDraggingFiles(true);
        setDraggedCount(paths.length);
      },
      onLeave: () => {
        setIsDraggingFiles(false);
        setDraggedCount(0);
      },
      onDrop: (paths) => {
        setIsDraggingFiles(false);
        setDraggedCount(0);
        void importPaths(paths);
      },
    })
      .then((cleanup) => {
        if (disposed) {
          cleanup();
        } else {
          unlisten = cleanup;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enabled, importPaths]);

  return {
    isDraggingFiles,
    draggedCount,
    isImporting: progress.active,
    progress,
    summary,
    importPaths,
    importFromDialog,
    dismissSummary,
  };
}
