import { memo, useMemo, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  useCreateShelf,
  useUpdateShelf,
} from '@/features/shelves/hooks/useShelvesAndTags';
import { collectDescendantShelfIds, getShelfBreadcrumb } from '@/lib/shelfTree';
import { SHELF_CATEGORY_LABELS } from '@/lib/text';
import {
  SHELF_CATEGORIES,
  type ShelfCategory,
  type ShelfWithCount,
} from '@/types/domain';

interface ShelfDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shelves: ShelfWithCount[];
  editingShelf?: ShelfWithCount | null;
  initialParentId?: string | null;
}

interface ShelfDialogFormProps extends Omit<ShelfDialogProps, 'open'> {
  isPending: boolean;
  onSubmitShelf: (payload: {
    name: string;
    category: ShelfCategory;
    parentId: string | null;
  }) => Promise<void>;
}

function ShelfDialogForm({
  onOpenChange,
  shelves,
  editingShelf,
  initialParentId,
  isPending,
  onSubmitShelf,
}: ShelfDialogFormProps) {
  const [name, setName] = useState(editingShelf?.name ?? '');
  const [category, setCategory] = useState<ShelfCategory>(
    editingShelf?.category ?? 'custom',
  );
  const [parentId, setParentId] = useState<string>(
    editingShelf ? (editingShelf.parent_id ?? '') : (initialParentId ?? ''),
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isEditing = Boolean(editingShelf);

  const availableParentOptions = useMemo(() => {
    const blockedIds = editingShelf
      ? new Set(collectDescendantShelfIds(shelves, editingShelf.id))
      : new Set<string>();
    const shelfById = new Map(shelves.map((shelf) => [shelf.id, shelf]));

    return shelves
      .filter((shelf) => !blockedIds.has(shelf.id))
      .map((shelf) => ({
        id: shelf.id,
        label: getShelfBreadcrumb(shelf.id, shelfById).join(' / '),
      }));
  }, [shelves, editingShelf]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMsg('Escribe un nombre para la estantería.');
      return;
    }

    setErrorMsg(null);
    try {
      await onSubmitShelf({
        name: trimmed,
        category,
        parentId: parentId || null,
      });
      onOpenChange(false);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      <div className="space-y-1.5">
        <label
          htmlFor="shelf-name"
          className="block text-xs font-medium text-muted-foreground"
        >
          Nombre
        </label>
        <Input
          id="shelf-name"
          type="text"
          autoFocus
          aria-invalid={Boolean(errorMsg)}
          aria-describedby={errorMsg ? 'shelf-form-error' : undefined}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (errorMsg) setErrorMsg(null);
          }}
          placeholder="Ej. Dialogic Studio, Filosofía, Sistemas..."
          className="h-9 text-sm"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label
            htmlFor="shelf-category"
            className="block text-xs font-medium text-muted-foreground"
          >
            Categoría
          </label>
          <select
            id="shelf-category"
            value={category}
            onChange={(e) => setCategory(e.target.value as ShelfCategory)}
            className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            {SHELF_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {SHELF_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="shelf-parent"
            className="block text-xs font-medium text-muted-foreground"
          >
            Estantería padre
          </label>
          <select
            id="shelf-parent"
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <option value="">Ninguna (raíz)</option>
            {availableParentOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {errorMsg ? (
        <p id="shelf-form-error" role="alert" className="text-xs text-destructive">
          {errorMsg}
        </p>
      ) : null}

      <DialogFooter className="pt-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isPending}
          onClick={() => onOpenChange(false)}
        >
          Cancelar
        </Button>
        <Button type="submit" size="sm" disabled={isPending}>
          {isPending
            ? 'Guardando...'
            : isEditing
              ? 'Guardar cambios'
              : 'Crear estantería'}
        </Button>
      </DialogFooter>
    </form>
  );
}

export const ShelfDialog = memo(function ShelfDialog({
  open,
  onOpenChange,
  shelves,
  editingShelf = null,
  initialParentId = null,
}: ShelfDialogProps) {
  const createShelf = useCreateShelf();
  const updateShelf = useUpdateShelf();
  const isPending = createShelf.isPending || updateShelf.isPending;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isPending) return;
    onOpenChange(nextOpen);
  };

  async function handleSubmitShelf(payload: {
    name: string;
    category: ShelfCategory;
    parentId: string | null;
  }) {
    if (editingShelf) {
      await updateShelf.mutateAsync({
        id: editingShelf.id,
        patch: {
          name: payload.name,
          category: payload.category,
          parent_id: payload.parentId,
        },
      });
    } else {
      await createShelf.mutateAsync({
        name: payload.name,
        category: payload.category,
        parent_id: payload.parentId,
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[460px]" showCloseButton={!isPending}>
        <DialogHeader>
          <DialogTitle className="tracking-tight">
            {editingShelf ? 'Editar estantería' : 'Nueva estantería'}
          </DialogTitle>
          <DialogDescription>
            Organiza tus recursos en jerarquías sin duplicar archivos físicos.
          </DialogDescription>
        </DialogHeader>
        <ShelfDialogForm
          key={`${editingShelf?.id ?? 'new'}:${initialParentId ?? 'root'}`}
          onOpenChange={handleOpenChange}
          shelves={shelves}
          editingShelf={editingShelf}
          initialParentId={initialParentId}
          isPending={isPending}
          onSubmitShelf={handleSubmitShelf}
        />
      </DialogContent>
    </Dialog>
  );
});
