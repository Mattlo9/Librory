import { Trash2 } from 'lucide-react';
import { memo, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  useDeleteItem,
  useUpdateItem,
} from '@/features/library/hooks/useLibraryMutations';
import { ITEM_STATUS_LABELS, ITEM_TYPE_SINGULAR } from '@/lib/text';
import {
  ITEM_STATUSES,
  ITEM_TYPES,
  type ItemStatus,
  type ItemType,
  type LibraryItemWithRelations,
} from '@/types/domain';

interface InspectorMetadataFormProps {
  item: LibraryItemWithRelations;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
}

export const InspectorMetadataForm = memo(function InspectorMetadataForm({
  item,
  onClose,
  onPendingChange,
}: InspectorMetadataFormProps) {
  const updateItem = useUpdateItem();
  const deleteItem = useDeleteItem();

  const [title, setTitle] = useState(item.title);
  const [author, setAuthor] = useState(item.author);
  const [type, setType] = useState<ItemType>(item.type);
  const [status, setStatus] = useState<ItemStatus>(item.status);
  const [notes, setNotes] = useState(item.notes);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const savedTimerRef = useRef<number | null>(null);
  const lastSyncedRef = useRef({
    id: item.id,
    title: item.title,
    author: item.author,
    type: item.type,
    status: item.status,
    notes: item.notes,
  });

  const isMutating = updateItem.isPending || deleteItem.isPending;

  useEffect(() => {
    onPendingChange(isMutating);
    return () => {
      onPendingChange(false);
    };
  }, [isMutating, onPendingChange]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  // Reconcile incoming external updates only for fields the user has not dirtied locally.
  useEffect(() => {
    const prev = lastSyncedRef.current;
    if (prev.id !== item.id) {
      setTitle(item.title);
      setAuthor(item.author);
      setType(item.type);
      setStatus(item.status);
      setNotes(item.notes);
      lastSyncedRef.current = {
        id: item.id,
        title: item.title,
        author: item.author,
        type: item.type,
        status: item.status,
        notes: item.notes,
      };
      return;
    }

    if (item.title !== prev.title) {
      setTitle((current) =>
        current.trim() === prev.title.trim() ? item.title : current,
      );
    }
    if (item.author !== prev.author) {
      setAuthor((current) =>
        current.trim() === prev.author.trim() ? item.author : current,
      );
    }
    if (item.type !== prev.type) {
      setType((current) => (current === prev.type ? item.type : current));
    }
    if (item.status !== prev.status) {
      setStatus((current) => (current === prev.status ? item.status : current));
    }
    if (item.notes !== prev.notes) {
      setNotes((current) => (current === prev.notes ? item.notes : current));
    }

    lastSyncedRef.current = {
      id: item.id,
      title: item.title,
      author: item.author,
      type: item.type,
      status: item.status,
      notes: item.notes,
    };
  }, [item.id, item.title, item.author, item.type, item.status, item.notes]);

  const hasMetadataChanges =
    title.trim() !== item.title ||
    author.trim() !== item.author ||
    type !== item.type ||
    status !== item.status ||
    notes !== item.notes;

  async function handleSaveMetadata(event: FormEvent) {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;

    setSaveError(null);
    try {
      await updateItem.mutateAsync({
        id: item.id,
        patch: {
          title: trimmedTitle,
          author: author.trim(),
          type,
          status,
          notes,
        },
      });
      setSavedNotice(true);
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = window.setTimeout(() => {
        setSavedNotice(false);
        savedTimerRef.current = null;
      }, 1800);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <form onSubmit={(e) => void handleSaveMetadata(e)} className="space-y-3.5">
        <div className="space-y-1.5">
          <label
            htmlFor="inspector-title"
            className="block text-xs font-medium text-muted-foreground"
          >
            Título
          </label>
          <Input
            id="inspector-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-9 text-sm"
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="inspector-author"
            className="block text-xs font-medium text-muted-foreground"
          >
            Autor
          </label>
          <Input
            id="inspector-author"
            type="text"
            value={author}
            onChange={(e) => setAuthor(e.target.value)}
            placeholder="Sin autor"
            className="h-9 text-sm"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label
              htmlFor="inspector-type"
              className="block text-xs font-medium text-muted-foreground"
            >
              Tipo de recurso
            </label>
            <select
              id="inspector-type"
              value={type}
              onChange={(e) => setType(e.target.value as ItemType)}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              {ITEM_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ITEM_TYPE_SINGULAR[t]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="inspector-status"
              className="block text-xs font-medium text-muted-foreground"
            >
              Estado
            </label>
            <select
              id="inspector-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as ItemStatus)}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              {ITEM_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {ITEM_STATUS_LABELS[st]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="inspector-notes"
            className="block text-xs font-medium text-muted-foreground"
          >
            Notas (indexadas en FTS5)
          </label>
          <Textarea
            id="inspector-notes"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Resumen breve, ideas clave o contexto..."
            className="resize-none text-sm"
          />
        </div>

        {saveError ? (
          <p role="alert" className="text-xs text-destructive">
            {saveError}
          </p>
        ) : null}

        <div className="flex items-center justify-between pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isMutating}
            onClick={() => {
              setDeleteError(null);
              setConfirmDeleteOpen(true);
            }}
            className="text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
            Eliminar
          </Button>

          <div className="flex items-center gap-2.5">
            {savedNotice ? (
              <span
                role="status"
                aria-live="polite"
                className="font-mono text-xs text-emerald-600 dark:text-emerald-400"
              >
                Guardado
              </span>
            ) : null}
            <Button
              type="submit"
              size="sm"
              disabled={!hasMetadataChanges || !title.trim() || updateItem.isPending}
            >
              {updateItem.isPending ? 'Guardando...' : 'Guardar metadatos'}
            </Button>
          </div>
        </div>
      </form>

      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={(open) => {
          if (!open && !deleteItem.isPending) {
            setConfirmDeleteOpen(false);
            setDeleteError(null);
          }
        }}
        title="Eliminar recurso"
        description={`Se eliminará "${item.title}" de la biblioteca local y del índice de búsqueda.`}
        isPending={deleteItem.isPending}
        errorMessage={deleteError}
        onConfirm={async () => {
          setDeleteError(null);
          try {
            await deleteItem.mutateAsync(item.id);
            setConfirmDeleteOpen(false);
            onClose();
          } catch (err) {
            setDeleteError(err instanceof Error ? err.message : String(err));
          }
        }}
      />
    </>
  );
});
