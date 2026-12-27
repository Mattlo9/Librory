import { Check, Hash, Plus } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import {
  useCreateTag,
  useToggleItemShelf,
  useToggleItemTag,
} from '@/features/shelves/hooks/useShelvesAndTags';
import { getShelfBreadcrumb } from '@/lib/shelfTree';
import { cn } from '@/lib/utils';
import { isSafeHexColor } from '@/lib/validation';
import type { ShelfWithCount, TagWithCount } from '@/types/domain';

interface InspectorRelationsSectionProps {
  itemId: string;
  shelfIds: string[];
  tagIds: string[];
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
}

export const InspectorRelationsSection = memo(function InspectorRelationsSection({
  itemId,
  shelfIds,
  tagIds,
  shelves,
  tags,
}: InspectorRelationsSectionProps) {
  const toggleShelf = useToggleItemShelf();
  const toggleTag = useToggleItemTag();
  const createTag = useCreateTag();
  const [newTagName, setNewTagName] = useState('');
  const [tagError, setTagError] = useState<string | null>(null);

  const shelfOptions = useMemo(() => {
    const shelfById = new Map(shelves.map((shelf) => [shelf.id, shelf]));
    return shelves.map((shelf) => ({
      shelf,
      label: getShelfBreadcrumb(shelf.id, shelfById).join(' / '),
    }));
  }, [shelves]);

  const assignedShelfIds = useMemo(() => new Set(shelfIds), [shelfIds]);
  const assignedTagIds = useMemo(() => new Set(tagIds), [tagIds]);

  async function handleQuickCreateTag() {
    const trimmed = newTagName.trim();
    if (!trimmed) return;
    setTagError(null);
    try {
      const created = await createTag.mutateAsync({ name: trimmed });
      await toggleTag.mutateAsync({
        itemId,
        tagId: created.id,
        assigned: false,
      });
      setNewTagName('');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setTagError(
        message.toLowerCase().includes('unique')
          ? `Ya existe una etiqueta llamada "${trimmed}".`
          : message,
      );
    }
  }

  return (
    <>
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Estanterías ({assignedShelfIds.size})
          </h3>
        </div>

        {shelfOptions.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Crea una estantería en la barra lateral para organizar este recurso.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {shelfOptions.map(({ shelf, label }) => {
              const checked = assignedShelfIds.has(shelf.id);
              return (
                <button
                  key={shelf.id}
                  type="button"
                  aria-pressed={checked}
                  onClick={() =>
                    toggleShelf.mutate({
                      itemId,
                      shelfId: shelf.id,
                      assigned: checked,
                    })
                  }
                  className={cn(
                    'flex items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                    checked
                      ? 'border-accent-brand/50 bg-accent-brand/10 text-foreground'
                      : 'border-border bg-secondary/40 text-muted-foreground hover:bg-secondary hover:text-foreground',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex size-3.5 shrink-0 items-center justify-center rounded-sm border',
                      checked
                        ? 'border-accent-brand bg-accent-brand text-primary-foreground'
                        : 'border-border',
                    )}
                  >
                    {checked ? <Check className="size-2.5" /> : null}
                  </span>
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <Separator />

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Etiquetas ({assignedTagIds.size})
          </h3>
          <div className="flex items-center gap-1.5">
            <Input
              type="text"
              aria-label="Nombre de nueva etiqueta"
              aria-invalid={Boolean(tagError)}
              aria-describedby={tagError ? 'inspector-tag-error' : undefined}
              value={newTagName}
              onChange={(e) => {
                setNewTagName(e.target.value);
                if (tagError) setTagError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleQuickCreateTag();
                }
              }}
              placeholder="Nueva etiqueta..."
              className="h-7 w-36 text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label="Añadir etiqueta"
              disabled={!newTagName.trim() || createTag.isPending}
              onClick={() => void handleQuickCreateTag()}
            >
              <Plus className="size-3.5" />
            </Button>
          </div>
        </div>

        {tagError ? (
          <p id="inspector-tag-error" role="alert" className="text-xs text-destructive">
            {tagError}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-1.5">
          {tags.map((tag) => {
            const active = assignedTagIds.has(tag.id);
            return (
              <button
                key={tag.id}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  toggleTag.mutate({
                    itemId,
                    tagId: tag.id,
                    assigned: active,
                  })
                }
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'border-accent-brand/55 bg-accent-brand/15 text-foreground'
                    : 'border-border bg-secondary/40 text-muted-foreground hover:bg-secondary hover:text-foreground',
                )}
              >
                <Hash className="size-3 text-muted-foreground" />
                {tag.color ? (
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full"
                    style={{
                      backgroundColor: isSafeHexColor(tag.color)
                        ? tag.color
                        : '#6366f1',
                    }}
                  />
                ) : null}
                <span>{tag.name}</span>
              </button>
            );
          })}
          {tags.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              Sin etiquetas creadas aún.
            </span>
          ) : null}
        </div>
      </div>
    </>
  );
});
