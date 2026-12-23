import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from 'react';
import { ImportDropOverlay } from '@/features/library/components/ImportDropOverlay';
import { ImportStatusBanner } from '@/features/library/components/ImportStatusBanner';
import { useImportBooks } from '@/features/library/hooks/useImportBooks';
import { useNavigationStore } from '@/store/navigationStore';

interface ImportContextValue {
  isImporting: boolean;
  importFromDialog: () => Promise<void>;
}

const ImportContext = createContext<ImportContextValue>({
  isImporting: false,
  importFromDialog: async () => {},
});

export function useImportTrigger(): ImportContextValue {
  return useContext(ImportContext);
}

interface ImportHostProps {
  enabled: boolean;
  children: ReactNode;
}

/**
 * Owns file drag-and-drop listeners, import batch progress, and status banner
 * without causing AppShell tree re-renders during file drags or progress ticks.
 */
export function ImportHost({ enabled, children }: ImportHostProps) {
  const readerTarget = useNavigationStore((s) => s.readerTarget);
  const coverEditorOpen = useNavigationStore(
    (s) => s.coverEditorItemId !== null,
  );
  const activeSection = useNavigationStore((s) => s.activeSection);
  const navigate = useNavigationStore((s) => s.navigate);

  const {
    isDraggingFiles,
    draggedCount,
    isImporting,
    progress,
    summary,
    importFromDialog,
    dismissSummary,
  } = useImportBooks(enabled && !coverEditorOpen);

  const handleGoToInbox = useCallback(() => navigate('inbox'), [navigate]);

  const contextValue = useMemo<ImportContextValue>(
    () => ({ isImporting, importFromDialog }),
    [isImporting, importFromDialog],
  );

  return (
    <ImportContext.Provider value={contextValue}>
      {children}
      <ImportDropOverlay
        visible={!readerTarget && isDraggingFiles}
        fileCount={draggedCount}
      />
      <div className="pointer-events-none fixed right-5 bottom-5 z-50 flex flex-col-reverse items-end gap-2.5">
        <ImportStatusBanner
          progress={progress}
          summary={summary}
          showGoToInbox={!readerTarget && activeSection !== 'inbox'}
          onGoToInbox={handleGoToInbox}
          onDismiss={dismissSummary}
        />
      </div>
    </ImportContext.Provider>
  );
}
