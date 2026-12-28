import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { invalidateBookImport } from '@/query/invalidations';
import { pickImportableFiles, subscribeToFileDrops } from '@/services/fileService';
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
  const isPickingRef = useRef(false);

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
        const preIndexedIds = new Set<string>();
        const { importLocalFiles } = await import('@/services/importService');
        const result = await importLocalFiles(
          paths,
          (nextProgress) => {
            setProgress(nextProgress);
          },
          {
            onItemPreIndexed: (itemId) => {
              preIndexedIds.add(itemId);
            },
          },
        );
        setSummary(result);

        if (result.imported.length > 0) {
          const pendingToIndex = result.imported.filter((item) => !preIndexedIds.has(item.id));
          if (pendingToIndex.length > 0) {
            const { enqueueBooks } = await import('@/services/bookIndexingService');
            enqueueBooks(
              pendingToIndex.map((item) => ({
                id: item.id,
                title: item.title,
                file_path: item.file_path,
                file_format: item.file_format,
                file_size: item.file_size,
              })),
              { resetNotice: true },
            );
          }
          void invalidateBookImport(queryClient);
        }
      } finally {
        isRunningRef.current = false;
        setProgress(IDLE_PROGRESS);
      }
    },
    [enabled, queryClient],
  );

  const importFromDialog = useCallback(async () => {
    if (!enabled || isRunningRef.current || isPickingRef.current) {
      return;
    }

    isPickingRef.current = true;
    try {
      const selectedPaths = await pickImportableFiles();
      if (selectedPaths.length > 0) {
        await importPaths(selectedPaths);
      }
    } catch (err) {
      setSummary({
        imported: [],
        duplicates: [],
        unsupported: [],
        errors: [
          {
            filename: 'Importación',
            reason: err instanceof Error ? err.message : 'No se pudieron importar los archivos.',
          },
        ],
      });
    } finally {
      isPickingRef.current = false;
    }
  }, [enabled, importPaths]);

  const dismissSummary = useCallback(() => {
    setSummary(null);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setIsDraggingFiles(false);
      setDraggedCount(0);
      return;
    }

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
      setIsDraggingFiles(false);
      setDraggedCount(0);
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
