import { Bookmark as BookmarkIcon, Trash2 } from 'lucide-react';
import { memo } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  useDeleteBookmark,
  useItemBookmarks,
} from '@/features/bookmarks/hooks/useBookmarks';
import { isItemReadableLocally } from '@/lib/itemGuards';
import type { LibraryItemWithRelations } from '@/types/domain';

interface InspectorBookmarksSectionProps {
  item: LibraryItemWithRelations;
  onOpenReader: (itemId: string, page?: number) => void;
}

export const InspectorBookmarksSection = memo(
  function InspectorBookmarksSection({
    item,
    onOpenReader,
  }: InspectorBookmarksSectionProps) {
    const bookmarksQuery = useItemBookmarks(item.id);
    const deleteBookmark = useDeleteBookmark();
    const bookmarks = bookmarksQuery.data ?? [];
    const canReadLocally = isItemReadableLocally(
      item.file_path,
      item.file_format,
    );
    const unitLabel = item.file_format === 'epub' ? 'cap.' : 'pág.';

    return (
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Marcadores ({bookmarks.length})
          </h3>
        </div>

        {bookmarks.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Sin marcadores guardados aún. Pulsa{' '}
            <span className="font-mono font-medium">B</span> dentro del lector
            para marcar una referencia rápida.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {bookmarks.map((entry) => {
              const label =
                entry.title.trim() ||
                (unitLabel === 'cap.'
                  ? `Capítulo ${entry.page_number}`
                  : `Página ${entry.page_number}`);
              return (
                <li
                  key={entry.id}
                  className="group flex items-start gap-1.5 rounded-md border border-border bg-secondary/40 px-2.5 py-2 transition-colors hover:border-accent-brand/40 hover:bg-secondary/70"
                >
                  <button
                    type="button"
                    disabled={!canReadLocally}
                    onClick={() => onOpenReader(item.id, entry.page_number)}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                  >
                    <BookmarkIcon className="mt-0.5 size-3.5 shrink-0 fill-accent-brand/25 text-accent-brand" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-foreground">
                        {label}
                      </p>
                      {entry.note.trim() ? (
                        <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                          {entry.note}
                        </p>
                      ) : null}
                    </div>
                    <Badge
                      variant="outline"
                      className="shrink-0 rounded px-1.5 font-mono text-[10px] font-normal tabular-nums text-muted-foreground"
                    >
                      {unitLabel} {entry.page_number}
                    </Badge>
                  </button>

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Eliminar marcador ${label}`}
                    title="Eliminar marcador"
                    disabled={deleteBookmark.isPending}
                    onClick={() =>
                      void deleteBookmark.mutateAsync({
                        id: entry.id,
                        itemId: item.id,
                      })
                    }
                    className="size-6 shrink-0 text-muted-foreground opacity-60 transition-opacity hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100"
                  >
                    <Trash2 className="size-3" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  },
);
