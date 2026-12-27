import { AlertTriangle, ExternalLink } from 'lucide-react';
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useImportTrigger } from '@/app/ImportHost';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useDeleteItem } from '@/features/library/hooks/useLibraryMutations';
import { useHasSampleItems } from '@/features/library/hooks/useSampleLibrary';
import { isSafeHttpUrl } from '@/lib/validation';
import { openExternalUrl } from '@/services/fileService';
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

const ExternalLinkConfirmDialogHost = memo(
  function ExternalLinkConfirmDialogHost() {
    const pendingExternalUrl = useNavigationStore((s) => s.pendingExternalUrl);
    const clearPendingExternalUrl = useNavigationStore(
      (s) => s.clearPendingExternalUrl,
    );

    const parsed = useMemo(() => {
      if (!pendingExternalUrl || !isSafeHttpUrl(pendingExternalUrl)) {
        return null;
      }
      try {
        const url = new URL(pendingExternalUrl);
        const isInsecureHttp = url.protocol === 'http:';
        const isCustomPort =
          url.port !== '' &&
          !(
            (url.protocol === 'https:' && url.port === '443') ||
            (url.protocol === 'http:' && url.port === '80')
          );
        const isPunycode = url.hostname.toLowerCase().includes('xn--');
        return {
          raw: pendingExternalUrl,
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port,
          isInsecureHttp,
          isCustomPort,
          isPunycode,
        };
      } catch {
        return null;
      }
    }, [pendingExternalUrl]);

    const handleConfirm = useCallback(() => {
      if (!parsed) {
        clearPendingExternalUrl();
        return;
      }
      const targetUrl = parsed.raw;
      clearPendingExternalUrl();
      if (isSafeHttpUrl(targetUrl)) {
        void openExternalUrl(targetUrl).catch(() => {});
      }
    }, [clearPendingExternalUrl, parsed]);

    if (!parsed) return null;

    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) clearPendingExternalUrl();
        }}
      >
        <DialogContent className="border-border bg-card sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <ExternalLink className="size-4 text-accent-brand" />
              <span>Abrir enlace externo</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              Este enlace se abrirá fuera de Librory en tu navegador
              predeterminado. Verifica el destino antes de continuar.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-md border border-border/80 bg-secondary/25 px-3 py-2 text-xs">
              <dt className="text-muted-foreground">Protocolo</dt>
              <dd className="flex flex-wrap items-center gap-1.5 font-mono text-foreground">
                <span>{parsed.protocol}</span>
                {parsed.isInsecureHttp ? (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-700 dark:text-amber-300">
                    conexión sin cifrar
                  </span>
                ) : null}
              </dd>

              <dt className="text-muted-foreground">Dominio</dt>
              <dd className="break-all font-mono text-foreground">
                {parsed.hostname}
              </dd>

              {parsed.isCustomPort ? (
                <>
                  <dt className="text-muted-foreground">Puerto</dt>
                  <dd className="font-mono text-amber-700 dark:text-amber-300">
                    {parsed.port} (no estándar)
                  </dd>
                </>
              ) : null}
            </dl>

            {parsed.isInsecureHttp || parsed.isCustomPort || parsed.isPunycode ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:border-amber-400/35 dark:bg-amber-400/10 dark:text-amber-200"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <div className="space-y-0.5">
                  {parsed.isInsecureHttp ? (
                    <p>Este enlace usa HTTP sin cifrar.</p>
                  ) : null}
                  {parsed.isCustomPort ? (
                    <p>El enlace apunta al puerto no estándar {parsed.port}.</p>
                  ) : null}
                  {parsed.isPunycode ? (
                    <p>
                      El dominio utiliza codificación punycode (caracteres
                      internacionales).
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="space-y-1">
              <p className="text-[11px] font-medium text-muted-foreground">
                URL completa
              </p>
              <div className="max-h-28 overflow-y-auto rounded-md border border-border bg-secondary/40 px-3 py-2 font-mono text-xs break-all text-foreground">
                {parsed.raw}
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={clearPendingExternalUrl}
            >
              Cancelar
            </Button>
            <Button type="button" size="sm" onClick={handleConfirm}>
              <ExternalLink className="size-3.5" />
              Abrir enlace externo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  },
);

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

      <ExternalLinkConfirmDialogHost />
    </>
  );
}
