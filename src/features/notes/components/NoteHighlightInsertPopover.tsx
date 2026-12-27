import { Highlighter } from 'lucide-react';
import { memo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useItemHighlights } from '@/features/highlights/hooks/useHighlights';
import { formatHighlightAsMarkdown } from '@/features/notes/lib/obsidianExport';

interface NoteHighlightInsertPopoverProps {
  itemId: string;
  onInsertSnippet: (snippet: string) => void;
}

export const NoteHighlightInsertPopover = memo(
  function NoteHighlightInsertPopover({
    itemId,
    onInsertSnippet,
  }: NoteHighlightInsertPopoverProps) {
    const [open, setOpen] = useState(false);
    const [openedForItemId, setOpenedForItemId] = useState<string | null>(null);
    const shouldLoad = open || openedForItemId === itemId;
    const linkedHighlightsQuery = useItemHighlights(shouldLoad ? itemId : null);
    const linkedHighlights = linkedHighlightsQuery.data ?? [];
    const hasLoadedCount = shouldLoad && linkedHighlightsQuery.data !== undefined;

    const handleOpenChange = (nextOpen: boolean) => {
      if (nextOpen) {
        setOpenedForItemId(itemId);
      }
      setOpen(nextOpen);
    };

    return (
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="xs" className="gap-1.5">
            <Highlighter className="size-3.5 text-amber-500" />
            <span className="hidden sm:inline">Insertar subrayados</span>
            {hasLoadedCount ? (
              <Badge
                variant="secondary"
                className="h-4 rounded px-1 font-mono text-[10px] tabular-nums"
              >
                {linkedHighlights.length}
              </Badge>
            ) : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 space-y-2.5 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              Subrayados del libro
            </span>
            {linkedHighlights.length > 0 ? (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                onClick={() => {
                  const block = linkedHighlights
                    .map(formatHighlightAsMarkdown)
                    .join('\n\n');
                  onInsertSnippet(`\n${block}\n`);
                  setOpen(false);
                }}
              >
                Insertar todos
              </Button>
            ) : null}
          </div>

          {linkedHighlightsQuery.isLoading ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              Cargando subrayados...
            </p>
          ) : linkedHighlights.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              Este libro aún no tiene subrayados guardados.
            </p>
          ) : (
            <div className="scrollbar-subtle max-h-64 space-y-1.5 overflow-y-auto pr-1">
              {linkedHighlights.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => {
                    onInsertSnippet(`\n${formatHighlightAsMarkdown(h)}\n`);
                    setOpen(false);
                  }}
                  className="w-full rounded-md border border-border/60 bg-secondary/40 p-2 text-left transition-colors hover:border-accent-brand/50 hover:bg-secondary"
                >
                  <p className="line-clamp-3 font-serif text-xs italic text-foreground">
                    “{h.quote_text}”
                  </p>
                  {h.page_number ? (
                    <p className="mt-1 font-mono text-[10px] text-muted-foreground">
                      pág. {h.page_number}
                    </p>
                  ) : null}
                </button>
              ))}
            </div>
          )}
        </PopoverContent>
      </Popover>
    );
  },
);
