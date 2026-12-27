import { lazy, memo, Suspense, useCallback, useEffect, useState } from 'react';
import { useImportTrigger } from '@/app/ImportHost';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useDeleteItem } from '@/features/library/hooks/useLibraryMutations';
import { useHasSampleItems } from '@/features/library/hooks/useSampleLibrary';
import { useNavigationStore } from '@/store/navigationStore';
import type {
  LibraryItemWithRelations,
  ShelfWithCount,
  TagWithCount,
} from '@/types/domain';

export const loadCommandPalette = () =>
  import('@/features/library/components/CommandPalette').then((m) => ({
    default: m.CommandPalette,
  }));

export function preloadCommandPalette(): void {
  void loadCommandPalette();
}

const loadItemInspectorModal = () =>
  import('@/features/library/components/ItemInspectorModal').then((m) => ({
    default: m.ItemInspectorModal,
  }));

const loadCoverEditorDialog = () =>
  import('@/features/library/components/CoverEditorDialog').then((m) => ({
    default: m.CoverEditorDialog,
  }));

export function preloadItemInspectorModal(): void {
  void loadItemInspectorModal();
}

export function preloadCoverEditorDialog(): void {
  void loadCoverEditorDialog();
}

const LazyCommandPalette = lazy(loadCommandPalette);
const LazyItemInspectorModal = lazy(loadItemInspectorModal);
const LazyCoverEditorDialog = lazy(loadCoverEditorDialog);
const LazySaveArticleDialog = lazy(() =>
  import('@/features/library/components/SaveArticleDialog').then((m) => ({
    default: m.SaveArticleDialog,
  })),
);
const LazyShelfDialog = lazy(() =>
  import('@/features/shelves/components/ShelfDialog').then((m) => ({
    default: m.ShelfDialog,
  })),
);
const LazyTagDialog = lazy(() =>
  import('@/features/shelves/components/TagDialog').then((m) => ({
    default: m.TagDialog,
  })),
);

function useLatchedMount(active: boolean): boolean {
  const [hasActivated, setHasActivated] = useState(active);

  useEffect(() => {
    if (active) {
      setHasActivated(true);
    }
  }, [active]);

  return active || hasActivated;
}

const CommandPaletteHost = memo(function CommandPaletteHost({
  shelves,
  tags,
  hasSample,
  onCreateShelf,
  onCreateTag,
  onImportFiles,
  onSaveWebArticle,
}: {
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
  hasSample: boolean;
  onCreateShelf: () => void;
  onCreateTag: () => void;
  onImportFiles: () => void;
  onSaveWebArticle: () => void;
}) {
  const commandPaletteOpen = useNavigationStore((s) => s.commandPaletteOpen);
  const shouldMount = useLatchedMount(commandPaletteOpen);

  if (!shouldMount) return null;

  return (
    <Suspense fallback={null}>
      <LazyCommandPalette
        shelves={shelves}
        tags={tags}
        hasSample={hasSample}
        onCreateShelf={onCreateShelf}
        onCreateTag={onCreateTag}
        onImportFiles={onImportFiles}
        onSaveWebArticle={onSaveWebArticle}
      />
    </Suspense>
  );
});

const ItemInspectorHost = memo(function ItemInspectorHost({
  shelves,
  tags,
  onOpenReader,
}: {
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
  onOpenReader: (itemId: string, page?: number) => void;
}) {
  const selectedItemId = useNavigationStore((s) => s.selectedItemId);
  const setSelectedItemId = useNavigationStore((s) => s.setSelectedItemId);
  const shouldMount = useLatchedMount(Boolean(selectedItemId));
  const handleClose = useCallback(
    () => setSelectedItemId(null),
    [setSelectedItemId],
  );

  if (!shouldMount) return null;

  return (
    <Suspense fallback={null}>
      <LazyItemInspectorModal
        itemId={selectedItemId}
        shelves={shelves}
        tags={tags}
        onClose={handleClose}
        onOpenReader={onOpenReader}
      />
    </Suspense>
  );
});

const CoverEditorHost = memo(function CoverEditorHost() {
  const coverEditorItemId = useNavigationStore((s) => s.coverEditorItemId);
  const setCoverEditorItemId = useNavigationStore(
    (s) => s.setCoverEditorItemId,
  );
  const shouldMount = useLatchedMount(Boolean(coverEditorItemId));
  const handleClose = useCallback(
    () => setCoverEditorItemId(null),
    [setCoverEditorItemId],
  );

  if (!shouldMount) return null;

  return (
    <Suspense fallback={null}>
      <LazyCoverEditorDialog
        itemId={coverEditorItemId}
        onClose={handleClose}
      />
    </Suspense>
  );
});

const SaveArticleDialogHost = memo(function SaveArticleDialogHost({
  shelves,
  tags,
}: {
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
}) {
  const saveArticleDialogOpen = useNavigationStore(
    (s) => s.saveArticleDialogOpen,
  );
  const shouldMount = useLatchedMount(saveArticleDialogOpen);

  if (!shouldMount) return null;

  return (
    <Suspense fallback={null}>
      <LazySaveArticleDialog shelves={shelves} tags={tags} />
    </Suspense>
  );
});

export interface ShelfDialogState {
  open: boolean;
  editingShelf: ShelfWithCount | null;
  parentId: string | null;
}

export interface TagDialogState {
  open: boolean;
  editingTag: TagWithCount | null;
}

interface GlobalModalsHostProps {
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
  libraryQueriesEnabled: boolean;
  shelfDialogState: ShelfDialogState;
  onShelfDialogOpenChange: (open: boolean) => void;
  tagDialogState: TagDialogState;
  onTagDialogOpenChange: (open: boolean) => void;
  itemPendingDelete: LibraryItemWithRelations | null;
  onClearPendingDelete: () => void;
  onCreateShelf: () => void;
  onCreateTag: () => void;
}

export function GlobalModalsHost({
  shelves,
  tags,
  libraryQueriesEnabled,
  shelfDialogState,
  onShelfDialogOpenChange,
  tagDialogState,
  onTagDialogOpenChange,
  itemPendingDelete,
  onClearPendingDelete,
  onCreateShelf,
  onCreateTag,
}: GlobalModalsHostProps) {
  const openReader = useNavigationStore((s) => s.openReader);
  const setSelectedItemId = useNavigationStore((s) => s.setSelectedItemId);
  const setSaveArticleDialogOpen = useNavigationStore(
    (s) => s.setSaveArticleDialogOpen,
  );
  const { importFromDialog } = useImportTrigger();
  const handleOpenSaveArticle = useCallback(
    () => setSaveArticleDialogOpen(true),
    [setSaveArticleDialogOpen],
  );
  const hasSampleQuery = useHasSampleItems(libraryQueriesEnabled);
  const deleteItem = useDeleteItem();
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const shouldMountShelfDialog = useLatchedMount(shelfDialogState.open);
  const shouldMountTagDialog = useLatchedMount(tagDialogState.open);
  const shouldMountDeleteDialog = useLatchedMount(Boolean(itemPendingDelete));

  return (
    <>
      <ItemInspectorHost
        shelves={shelves}
        tags={tags}
        onOpenReader={openReader}
      />

      <CoverEditorHost />

      <SaveArticleDialogHost shelves={shelves} tags={tags} />

      {shouldMountShelfDialog ? (
        <Suspense fallback={null}>
          <LazyShelfDialog
            open={shelfDialogState.open}
            onOpenChange={onShelfDialogOpenChange}
            shelves={shelves}
            editingShelf={shelfDialogState.editingShelf}
            initialParentId={shelfDialogState.parentId}
          />
        </Suspense>
      ) : null}

      {shouldMountTagDialog ? (
        <Suspense fallback={null}>
          <LazyTagDialog
            open={tagDialogState.open}
            onOpenChange={onTagDialogOpenChange}
            editingTag={tagDialogState.editingTag}
          />
        </Suspense>
      ) : null}

      <CommandPaletteHost
        shelves={shelves}
        tags={tags}
        hasSample={Boolean(hasSampleQuery.data)}
        onCreateShelf={onCreateShelf}
        onCreateTag={onCreateTag}
        onImportFiles={importFromDialog}
        onSaveWebArticle={handleOpenSaveArticle}
      />

      {shouldMountDeleteDialog ? (
        <ConfirmDialog
          open={Boolean(itemPendingDelete)}
          onOpenChange={(open) => {
            if (!open && !deleteItem.isPending) {
              onClearPendingDelete();
              setDeleteError(null);
            }
          }}
          title="Eliminar recurso"
          description={
            itemPendingDelete
              ? `Se eliminará "${itemPendingDelete.title}" de la biblioteca local y del índice de búsqueda.`
              : ''
          }
          isPending={deleteItem.isPending}
          errorMessage={deleteError}
          onConfirm={async () => {
            if (!itemPendingDelete) return;
            setDeleteError(null);
            const deletedId = itemPendingDelete.id;
            try {
              await deleteItem.mutateAsync(deletedId);
              onClearPendingDelete();
              if (useNavigationStore.getState().selectedItemId === deletedId) {
                setSelectedItemId(null);
              }
            } catch (err) {
              setDeleteError(err instanceof Error ? err.message : String(err));
            }
          }}
        />
      ) : null}
    </>
  );
}
