import { useQuery } from '@tanstack/react-query';
import { BookOpen, Copy, Search } from 'lucide-react';
import { memo, type ReactNode, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { isTauriRuntime } from '@/ipc/client';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { normalizeForSearch } from '@/lib/text';
import { queryKeys } from '@/query/keys';
import { listItems } from '@/services/bookRepository';
import type { FileFormat, LibraryItem } from '@/types/domain';

interface ReaderBookPickerPopoverProps {
  trigger: ReactNode;
  openItemIds?: readonly string[];
  sameDocumentOption?: {
    itemId: string;
    title: string;
    fileFormat?: FileFormat;
  } | null;
  heading?: string;
  align?: 'start' | 'center' | 'end';
  onSelect: (item: { id: string; title: string; file_format?: FileFormat }) => void;
}

const EMPTY_ITEMS: LibraryItem[] = [];

/**
 * Searchable popover picking any locally readable PDF/EPUB for a new reader tab
 * or the secondary split pane.
 */
export const ReaderBookPickerPopover = memo(function ReaderBookPickerPopover({
  trigger,
  openItemIds = [],
  sameDocumentOption = null,
  heading = 'Documentos disponibles',
  align = 'start',
  onSelect,
}: ReaderBookPickerPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const tauriActive = isTauriRuntime();

  const itemsQuery = useQuery({
    queryKey: [...queryKeys.itemsRoot, 'reader-picker'] as const,
    queryFn: () => listItems({ sortBy: 'title_asc' }),
    enabled: tauriActive && open,
    staleTime: 15_000,
  });

  const openSet = useMemo(() => new Set(openItemIds), [openItemIds]);

  const readableItems = useMemo(() => {
    const all = itemsQuery.data ?? EMPTY_ITEMS;
    const normalized = normalizeForSearch(query);
    return all.filter((item) => {
      if (!isItemReadableLocally(item.file_path, item.file_format)) {
        return false;
      }
      if (!normalized) return true;
      return normalizeForSearch(`${item.title} ${item.author}`).includes(normalized);
    });
  }, [itemsQuery.data, query]);

  const handleSelect = (item: { id: string; title: string; file_format?: FileFormat }) => {
    setOpen(false);
    setQuery('');
    onSelect(item);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align={align} className="w-80 p-0">
        <div className="border-b border-border p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar PDF o EPUB..."
              className="h-7 pl-7 text-xs"
            />
          </div>
        </div>

        <ScrollArea className="max-h-72">
          <div className="space-y-1 p-1.5">
            {sameDocumentOption && !query.trim() ? (
              <div className="mb-1 border-b border-border/60 pb-1.5">
                <button
                  type="button"
                  onClick={() =>
                    handleSelect({
                      id: sameDocumentOption.itemId,
                      title: sameDocumentOption.title,
                      file_format: sameDocumentOption.fileFormat,
                    })
                  }
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                >
                  <Copy className="size-3.5 shrink-0 text-accent-brand" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground">
                      Mismo documento (vista independiente)
                    </p>
                    <p className="truncate text-[10.5px] text-muted-foreground">
                      {sameDocumentOption.title}
                    </p>
                  </div>
                </button>
              </div>
            ) : null}

            <p className="px-2 py-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
              {heading}
            </p>

            {itemsQuery.isLoading ? (
              <p className="px-3 py-5 text-center text-xs text-muted-foreground">
                Cargando biblioteca...
              </p>
            ) : readableItems.length === 0 ? (
              <p className="px-3 py-5 text-center text-xs text-muted-foreground">
                No hay documentos PDF/EPUB locales coincidentes.
              </p>
            ) : (
              readableItems.map((item) => {
                const isOpen = openSet.has(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      handleSelect({
                        id: item.id,
                        title: item.title,
                        file_format: item.file_format,
                      })
                    }
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                  >
                    <BookOpen className="size-3.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-foreground">{item.title}</p>
                      {item.author ? (
                        <p className="truncate font-serif text-[10.5px] italic text-muted-foreground">
                          {item.author}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {isOpen ? (
                        <Badge variant="secondary" className="h-4 rounded px-1 text-[9.5px]">
                          Abierto
                        </Badge>
                      ) : null}
                      <Badge
                        variant="outline"
                        className="h-4 rounded px-1 font-mono text-[9.5px] uppercase text-muted-foreground"
                      >
                        {item.file_format}
                      </Badge>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
});
