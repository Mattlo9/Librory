import {
  Bookmark as BookmarkIcon,
  BookOpen,
  FolderTree,
  Hash,
  Highlighter,
  TextSearch,
} from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import {
  CommandGroup,
  CommandItem,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command';
import { HighlightedSnippet } from '@/features/search/components/HighlightedSnippet';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { ITEM_TYPE_SINGULAR } from '@/lib/text';
import type {
  BookContentSearchHit,
  BookmarkWithItem,
  FtsSearchResult,
  HighlightWithItem,
  ShelfWithCount,
  TagWithCount,
} from '@/types/domain';

export interface PaletteQuickAction {
  id: string;
  label: string;
  searchable: string;
  shortcut?: string;
  icon: ReactNode;
  run: () => void;
}

export interface IndexedShelfEntry {
  shelf: ShelfWithCount;
  breadcrumb: string;
  normalizedBreadcrumb: string;
}

export interface IndexedTagEntry {
  tag: TagWithCount;
  normalizedName: string;
}

interface CommandPaletteGroupsProps {
  trimmedQuery: string;
  trimmedDebounced: string;
  isDebouncingFts: boolean;
  isSearchingItems: boolean;
  ftsResults: FtsSearchResult[];
  contentHits: BookContentSearchHit[];
  totalContentHits: number;
  highlightsFtsResults: HighlightWithItem[];
  bookmarksFtsResults: BookmarkWithItem[];
  matchingShelves: IndexedShelfEntry[];
  matchingTags: IndexedTagEntry[];
  quickActions: PaletteQuickAction[];
  onRunAndClose: (action: () => void) => void;
  onSelectItem: (itemId: string) => void;
  onOpenReader: (itemId: string, page?: number, highlightQuery?: string) => void;
  onOpenContentSearch: (query?: string, itemId?: string | null) => void;
  onSelectShelf: (shelfId: string) => void;
  onSelectTag: (tagId: string) => void;
}

export const CommandPaletteGroups = memo(function CommandPaletteGroups({
  trimmedQuery,
  trimmedDebounced,
  isDebouncingFts,
  isSearchingItems,
  ftsResults,
  contentHits,
  totalContentHits,
  highlightsFtsResults,
  bookmarksFtsResults,
  matchingShelves,
  matchingTags,
  quickActions,
  onRunAndClose,
  onSelectItem,
  onOpenReader,
  onOpenContentSearch,
  onSelectShelf,
  onSelectTag,
}: CommandPaletteGroupsProps) {
  const showLibraryLoading =
    (isDebouncingFts || isSearchingItems) && ftsResults.length === 0;
  const showLibraryGroup =
    trimmedQuery.length > 0 && (ftsResults.length > 0 || showLibraryLoading);

  return (
    <>
      {showLibraryGroup ? (
        <CommandGroup heading="Biblioteca (FTS5)">
          {showLibraryLoading ? (
            <div
              role="status"
              aria-live="polite"
              className="px-3 py-2 text-xs text-muted-foreground"
            >
              Buscando en índice FTS5...
            </div>
          ) : null}
          {ftsResults.map(({ item }) => (
            <CommandItem
              key={item.id}
              value={`item:${item.id}`}
              onSelect={() => onRunAndClose(() => onSelectItem(item.id))}
              className="cursor-pointer justify-between gap-3"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <BookOpen className="size-4 shrink-0 text-accent-brand" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">
                    {item.title}
                  </p>
                  {item.author ? (
                    <p className="truncate font-serif text-xs italic text-muted-foreground">
                      {item.author}
                    </p>
                  ) : null}
                </div>
              </div>
              <Badge
                variant="secondary"
                className="shrink-0 rounded-md font-mono text-[10px] font-normal"
              >
                {ITEM_TYPE_SINGULAR[item.type]}
              </Badge>
            </CommandItem>
          ))}
        </CommandGroup>
      ) : null}

      {trimmedDebounced.length >= 2 && contentHits.length > 0 ? (
        <>
          <CommandSeparator />
          <CommandGroup heading="Contenido de libros (FTS5)">
            {contentHits.map((hit) => {
              const canReadLocally = isItemReadableLocally(
                hit.item_file_path,
                hit.item_file_format,
              );
              const unitLabel =
                hit.item_file_format === 'epub' ? 'cap.' : 'pág.';
              return (
                <CommandItem
                  key={`content:${hit.section_id}`}
                  value={`content:${hit.section_id}`}
                  onSelect={() =>
                    onRunAndClose(() =>
                      canReadLocally
                        ? onOpenReader(
                            hit.item_id,
                            hit.page_number,
                            trimmedDebounced,
                          )
                        : onSelectItem(hit.item_id),
                    )
                  }
                  className="cursor-pointer justify-between gap-3"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <TextSearch className="size-4 shrink-0 text-accent-brand" />
                    <div className="min-w-0">
                      <p className="truncate font-serif text-[13px] text-foreground">
                        <HighlightedSnippet snippet={hit.snippet} />
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {hit.item_title}
                        {hit.section_title &&
                        hit.section_title !== `Página ${hit.page_number}`
                          ? ` · ${hit.section_title}`
                          : ''}
                      </p>
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className="shrink-0 rounded-md font-mono text-[10px] font-normal tabular-nums text-muted-foreground"
                  >
                    {unitLabel} {hit.page_number}
                  </Badge>
                </CommandItem>
              );
            })}
            {totalContentHits > 0 ? (
              <CommandItem
                value="content-view-all"
                onSelect={() =>
                  onRunAndClose(() => onOpenContentSearch(trimmedDebounced, null))
                }
                className="cursor-pointer justify-between text-xs text-accent-brand"
              >
                <span className="flex items-center gap-2">
                  <TextSearch className="size-3.5" />
                  <span>
                    Ver{' '}
                    {totalContentHits === 1
                      ? 'el resultado'
                      : `todos los ${totalContentHits} resultados`}{' '}
                    en Buscar en libros
                  </span>
                </span>
                <CommandShortcut>Ctrl+Shift+F</CommandShortcut>
              </CommandItem>
            ) : null}
          </CommandGroup>
        </>
      ) : null}

      {trimmedDebounced.length > 0 && highlightsFtsResults.length > 0 ? (
        <>
          <CommandSeparator />
          <CommandGroup heading="Subrayados (FTS5)">
            {highlightsFtsResults.slice(0, 8).map((entry) => {
              const canReadLocally = isItemReadableLocally(
                entry.item_file_path,
                entry.item_file_format,
              );
              const unitLabel =
                entry.item_file_format === 'epub' ? 'cap.' : 'pág.';
              return (
                <CommandItem
                  key={entry.id}
                  value={`highlight:${entry.id}`}
                  onSelect={() =>
                    onRunAndClose(() =>
                      canReadLocally
                        ? onOpenReader(
                            entry.item_id,
                            entry.page_number ?? undefined,
                          )
                        : onSelectItem(entry.item_id),
                    )
                  }
                  className="cursor-pointer justify-between gap-3"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Highlighter className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="min-w-0">
                      <p className="truncate font-serif text-[13px] text-foreground">
                        &ldquo;{entry.quote_text}&rdquo;
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {entry.item_title}
                      </p>
                    </div>
                  </div>
                  {entry.page_number ? (
                    <Badge
                      variant="outline"
                      className="shrink-0 rounded-md font-mono text-[10px] font-normal tabular-nums text-muted-foreground"
                    >
                      {unitLabel} {entry.page_number}
                    </Badge>
                  ) : null}
                </CommandItem>
              );
            })}
          </CommandGroup>
        </>
      ) : null}

      {trimmedDebounced.length > 0 && bookmarksFtsResults.length > 0 ? (
        <>
          <CommandSeparator />
          <CommandGroup heading="Marcadores (FTS5)">
            {bookmarksFtsResults.slice(0, 8).map((entry) => {
              const canReadLocally = isItemReadableLocally(
                entry.item_file_path,
                entry.item_file_format,
              );
              const unitLabel =
                entry.item_file_format === 'epub' ? 'cap.' : 'pág.';
              const label =
                entry.title.trim() ||
                (unitLabel === 'cap.'
                  ? `Capítulo ${entry.page_number}`
                  : `Página ${entry.page_number}`);
              return (
                <CommandItem
                  key={entry.id}
                  value={`bookmark:${entry.id}`}
                  onSelect={() =>
                    onRunAndClose(() =>
                      canReadLocally
                        ? onOpenReader(entry.item_id, entry.page_number)
                        : onSelectItem(entry.item_id),
                    )
                  }
                  className="cursor-pointer justify-between gap-3"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <BookmarkIcon className="size-4 shrink-0 fill-accent-brand/25 text-accent-brand" />
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-foreground">
                        {label}
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {entry.item_title}
                        {entry.note.trim() ? ` · ${entry.note.trim()}` : ''}
                      </p>
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className="shrink-0 rounded-md font-mono text-[10px] font-normal tabular-nums text-muted-foreground"
                  >
                    {unitLabel} {entry.page_number}
                  </Badge>
                </CommandItem>
              );
            })}
          </CommandGroup>
        </>
      ) : null}

      {matchingShelves.length > 0 ? (
        <CommandGroup heading="Estanterías">
          {matchingShelves.map(({ shelf, breadcrumb }) => (
            <CommandItem
              key={shelf.id}
              value={`shelf:${shelf.id}`}
              onSelect={() => onRunAndClose(() => onSelectShelf(shelf.id))}
              className="cursor-pointer justify-between"
            >
              <span className="flex min-w-0 items-center gap-2">
                <FolderTree className="size-4 shrink-0" />
                <span className="truncate">{breadcrumb}</span>
              </span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {shelf.item_count}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      ) : null}

      {matchingTags.length > 0 ? (
        <>
          <CommandSeparator />
          <CommandGroup heading="Etiquetas">
            {matchingTags.map(({ tag }) => (
              <CommandItem
                key={tag.id}
                value={`tag:${tag.id}`}
                onSelect={() => onRunAndClose(() => onSelectTag(tag.id))}
                className="cursor-pointer justify-between"
              >
                <span className="flex items-center gap-2">
                  <Hash className="size-4" />
                  <span>{tag.name}</span>
                </span>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {tag.item_count}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        </>
      ) : null}

      {quickActions.length > 0 ? (
        <>
          <CommandSeparator />
          <CommandGroup heading="Acciones">
            {quickActions.map((action) => (
              <CommandItem
                key={action.id}
                value={action.id}
                onSelect={() => onRunAndClose(action.run)}
                className="cursor-pointer"
              >
                {action.icon}
                <span>{action.label}</span>
                {action.shortcut ? (
                  <CommandShortcut>{action.shortcut}</CommandShortcut>
                ) : null}
              </CommandItem>
            ))}
          </CommandGroup>
        </>
      ) : null}
    </>
  );
});
