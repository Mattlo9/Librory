import { Trash2, X } from 'lucide-react';
import { memo, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useDeleteItem, useUpdateItem } from '@/features/library/hooks/useLibraryMutations';
import { formatHumanDateTime, isoTimestampToLocalDateKey, localDateKeyToIsoNoon } from '@/lib/date';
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
  isHydratingNotes?: boolean;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
}

export const InspectorMetadataForm = memo(function InspectorMetadataForm({
  item,
  isHydratingNotes = false,
  onClose,
  onPendingChange,
}: InspectorMetadataFormProps) {
  const updateItem = useUpdateItem();
  const deleteItem = useDeleteItem();

  const initialYearText = item.publication_year !== null ? String(item.publication_year) : '';
  const initialStartedKey = isoTimestampToLocalDateKey(item.started_at);
  const initialFinishedKey = isoTimestampToLocalDateKey(item.finished_at);

  const [title, setTitle] = useState(item.title);
  const [author, setAuthor] = useState(item.author);
  const [publicationYear, setPublicationYear] = useState(initialYearText);
  const [type, setType] = useState<ItemType>(item.type);
  const [status, setStatus] = useState<ItemStatus>(item.status);
  const [startedDate, setStartedDate] = useState(initialStartedKey);
  const [finishedDate, setFinishedDate] = useState(initialFinishedKey);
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
    publicationYear: initialYearText,
    type: item.type,
    status: item.status,
    startedDate: initialStartedKey,
    finishedDate: initialFinishedKey,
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

  const isFormSavingRef = useRef(false);
  const skipNextPropSyncRef = useRef(false);

  // Reconcile incoming external updates only for fields the user has not dirtied locally.
  useEffect(() => {
    const nextYearText = item.publication_year !== null ? String(item.publication_year) : '';
    const nextStartedKey = isoTimestampToLocalDateKey(item.started_at);
    const nextFinishedKey = isoTimestampToLocalDateKey(item.finished_at);
    const prev = lastSyncedRef.current;

    if (prev.id !== item.id) {
      isFormSavingRef.current = false;
      skipNextPropSyncRef.current = false;
      setTitle(item.title);
      setAuthor(item.author);
      setPublicationYear(nextYearText);
      setType(item.type);
      setStatus(item.status);
      setStartedDate(nextStartedKey);
      setFinishedDate(nextFinishedKey);
      setNotes(item.notes);
      lastSyncedRef.current = {
        id: item.id,
        title: item.title,
        author: item.author,
        publicationYear: nextYearText,
        type: item.type,
        status: item.status,
        startedDate: nextStartedKey,
        finishedDate: nextFinishedKey,
        notes: item.notes,
      };
      return;
    }

    // Do not let this form's own optimistic update or error rollback clobber user edits.
    if (isFormSavingRef.current) {
      return;
    }
    if (skipNextPropSyncRef.current) {
      skipNextPropSyncRef.current = false;
      return;
    }

    if (item.title !== prev.title) {
      setTitle((current) => (current.trim() === prev.title.trim() ? item.title : current));
    }
    if (item.author !== prev.author) {
      setAuthor((current) => (current.trim() === prev.author.trim() ? item.author : current));
    }
    if (nextYearText !== prev.publicationYear) {
      setPublicationYear((current) =>
        current.trim() === prev.publicationYear ? nextYearText : current,
      );
    }
    if (item.type !== prev.type) {
      setType((current) => (current === prev.type ? item.type : current));
    }
    if (item.status !== prev.status) {
      setStatus((current) => (current === prev.status ? item.status : current));
    }
    if (nextStartedKey !== prev.startedDate) {
      setStartedDate((current) => (current === prev.startedDate ? nextStartedKey : current));
    }
    if (nextFinishedKey !== prev.finishedDate) {
      setFinishedDate((current) => (current === prev.finishedDate ? nextFinishedKey : current));
    }
    if (item.notes !== prev.notes) {
      setNotes((current) => (isHydratingNotes || current === prev.notes ? item.notes : current));
    }

    lastSyncedRef.current = {
      id: item.id,
      title: item.title,
      author: item.author,
      publicationYear: nextYearText,
      type: item.type,
      status: item.status,
      startedDate: nextStartedKey,
      finishedDate: nextFinishedKey,
      notes: item.notes,
    };
  }, [
    item.id,
    item.title,
    item.author,
    item.publication_year,
    item.type,
    item.status,
    item.started_at,
    item.finished_at,
    item.notes,
    isHydratingNotes,
  ]);

  const trimmedYear = publicationYear.trim();
  const hasNotesChanges = !isHydratingNotes && notes !== item.notes;
  const hasMetadataChanges =
    title.trim() !== item.title ||
    author.trim() !== item.author ||
    trimmedYear !== initialYearText ||
    type !== item.type ||
    status !== item.status ||
    startedDate !== initialStartedKey ||
    finishedDate !== initialFinishedKey ||
    hasNotesChanges;

  async function handleSaveMetadata(event: FormEvent) {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;

    let parsedYear: number | null = null;
    if (trimmedYear !== '') {
      if (!/^\d{1,4}$/.test(trimmedYear)) {
        setSaveError('El año de publicación debe estar entre 1 y 2100.');
        return;
      }
      parsedYear = Number.parseInt(trimmedYear, 10);
      if (!Number.isInteger(parsedYear) || parsedYear < 1 || parsedYear > 2100) {
        setSaveError('El año de publicación debe estar entre 1 y 2100.');
        return;
      }
    }

    let startedPatch: string | null | undefined;
    if (startedDate !== initialStartedKey) {
      if (startedDate === '') {
        startedPatch = null;
      } else {
        const converted = localDateKeyToIsoNoon(startedDate);
        if (!converted) {
          setSaveError('La fecha de inicio no es válida.');
          return;
        }
        startedPatch = converted;
      }
    }

    let finishedPatch: string | null | undefined;
    if (finishedDate !== initialFinishedKey) {
      if (finishedDate === '') {
        finishedPatch = null;
      } else {
        const converted = localDateKeyToIsoNoon(finishedDate);
        if (!converted) {
          setSaveError('La fecha de finalización no es válida.');
          return;
        }
        finishedPatch = converted;
      }
    }

    setSaveError(null);
    isFormSavingRef.current = true;
    try {
      await updateItem.mutateAsync({
        id: item.id,
        patch: {
          title: trimmedTitle,
          author: author.trim(),
          publication_year: parsedYear,
          type,
          status,
          ...(startedPatch !== undefined ? { started_at: startedPatch } : {}),
          ...(finishedPatch !== undefined ? { finished_at: finishedPatch } : {}),
          ...(hasNotesChanges ? { notes } : {}),
        },
      });
      lastSyncedRef.current = {
        id: item.id,
        title: trimmedTitle,
        author: author.trim(),
        publicationYear: parsedYear !== null ? String(parsedYear) : '',
        type,
        status,
        startedDate,
        finishedDate,
        notes: hasNotesChanges ? notes : lastSyncedRef.current.notes,
      };
      setSavedNotice(true);
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = window.setTimeout(() => {
        setSavedNotice(false);
        savedTimerRef.current = null;
      }, 1800);
    } catch (err) {
      skipNextPropSyncRef.current = true;
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      isFormSavingRef.current = false;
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

        <div className="grid grid-cols-[1fr_104px] gap-3">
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

          <div className="space-y-1.5">
            <label
              htmlFor="inspector-year"
              className="block text-xs font-medium text-muted-foreground"
            >
              Año
            </label>
            <Input
              id="inspector-year"
              type="number"
              inputMode="numeric"
              min={1}
              max={2100}
              value={publicationYear}
              onChange={(e) => setPublicationYear(e.target.value)}
              placeholder="Ej. 2024"
              className="h-9 font-mono text-sm tabular-nums"
            />
          </div>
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
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="inspector-started-at"
                className="block text-xs font-medium text-muted-foreground"
              >
                Inicio de lectura
              </label>
              <div className="flex items-center gap-1">
                <Input
                  id="inspector-started-at"
                  type="date"
                  value={startedDate}
                  onChange={(e) => setStartedDate(e.target.value)}
                  className="h-9 text-xs tabular-nums"
                />
                {startedDate ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Limpiar fecha de inicio"
                    title="Limpiar fecha de inicio"
                    onClick={() => setStartedDate('')}
                    className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="inspector-finished-at"
                className="block text-xs font-medium text-muted-foreground"
              >
                Finalización
              </label>
              <div className="flex items-center gap-1">
                <Input
                  id="inspector-finished-at"
                  type="date"
                  value={finishedDate}
                  onChange={(e) => setFinishedDate(e.target.value)}
                  className="h-9 text-xs tabular-nums"
                />
                {finishedDate ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Limpiar fecha de finalización"
                    title="Limpiar fecha de finalización"
                    onClick={() => setFinishedDate('')}
                    className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
          {item.last_opened_at ? (
            <p className="font-mono text-[10.5px] text-muted-foreground">
              Última apertura: {formatHumanDateTime(item.last_opened_at)}
            </p>
          ) : null}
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
            value={isHydratingNotes ? '' : notes}
            disabled={isHydratingNotes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={
              isHydratingNotes ? 'Cargando notas...' : 'Resumen breve, ideas clave o contexto...'
            }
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
