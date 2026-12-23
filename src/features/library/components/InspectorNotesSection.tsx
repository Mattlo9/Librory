import { FileText, Link2, Loader2, NotebookPen } from 'lucide-react';
import { memo, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { useItemHighlights } from '@/features/highlights/hooks/useHighlights';
import { useCompileHighlightsToNote } from '@/features/notes/hooks/useCompileHighlightsToNote';
import { useItemNotes, useNoteBacklinks } from '@/features/notes/hooks/useNotes';
import {
  type InspectorNoteEntry,
  mergeItemNotesAndBacklinks,
} from '@/features/notes/lib/itemNotes';
import { useNavigationStore } from '@/store/navigationStore';
import type { LibraryItemWithRelations } from '@/types/domain';

export { type InspectorNoteEntry, mergeItemNotesAndBacklinks };

interface InspectorNotesSectionProps {
  item: LibraryItemWithRelations;
}

export const InspectorNotesSection = memo(function InspectorNotesSection({
  item,
}: InspectorNotesSectionProps) {
  const openNote = useNavigationStore((s) => s.openNote);
  const itemNotesQuery = useItemNotes(item.id, true);
  const backlinksQuery = useNoteBacklinks('', item.title);
  const highlightsQuery = useItemHighlights(item.id);
  const { compileToNote, isPending, error } = useCompileHighlightsToNote();

  const highlights = highlightsQuery.data ?? [];

  const entries = useMemo(
    () =>
      mergeItemNotesAndBacklinks(
        itemNotesQuery.data ?? [],
        backlinksQuery.data ?? [],
      ),
    [itemNotesQuery.data, backlinksQuery.data],
  );

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Notas y menciones ({entries.length})
        </h3>
        {highlights.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isPending}
            title={`Crear una nota nueva con los ${highlights.length} subrayados ordenados`}
            onClick={() => {
              void compileToNote({
                itemId: item.id,
                title: item.title,
                author: item.author,
                highlights,
              });
            }}
            className="gap-1.5"
          >
            {isPending ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <FileText className="size-3 text-accent-brand" />
            )}
            <span>Compilar en nota</span>
          </Button>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {highlights.length > 0
            ? 'Sin notas vinculadas aún. Compila tus subrayados para crear la primera nota.'
            : `Sin notas vinculadas ni menciones [[${item.title}]] aún.`}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {entries.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => openNote(entry.id)}
                className="flex w-full items-center gap-2 rounded-md border border-border bg-secondary/40 px-2.5 py-2 text-left text-xs outline-none transition-colors hover:border-accent-brand/50 hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
              >
                {entry.source === 'mention' ? (
                  <Link2 className="size-3.5 shrink-0 text-accent-brand" />
                ) : (
                  <NotebookPen className="size-3.5 shrink-0 text-accent-brand" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-foreground">
                    {entry.title}
                  </p>
                  {entry.folder ? (
                    <p className="truncate text-[10.5px] text-muted-foreground">
                      {entry.folder}
                    </p>
                  ) : null}
                </div>
                <span className="shrink-0 rounded bg-background px-1.5 py-0.5 font-mono text-[9.5px] text-muted-foreground">
                  {entry.source === 'mention'
                    ? 'Mención'
                    : entry.source === 'both'
                      ? 'Vinculada · [[ ]]'
                      : 'Vinculada'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});
