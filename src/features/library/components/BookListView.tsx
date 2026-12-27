import { useVirtualizer } from '@tanstack/react-virtual';
import { BookOpen, Check, Star } from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type RefObject,
} from 'react';
import { Badge } from '@/components/ui/badge';
import { CoverImage } from '@/components/ui/cover-image';
import {
  BookDropdownMenu,
  SharedBookContextMenu,
  type BookContextMenuState,
  type BookItemActions,
} from '@/features/library/components/BookItemMenu';
import { useAssetUrl } from '@/features/library/hooks/useAssetUrl';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { ITEM_STATUS_LABELS, ITEM_TYPE_SINGULAR } from '@/lib/text';
import { cn } from '@/lib/utils';
import { usePreferencesStore } from '@/store/preferencesStore';
import type {
  LibraryItemWithRelations,
  ShelfWithCount,
  TagWithCount,
} from '@/types/domain';

interface BookListViewProps {
  items: LibraryItemWithRelations[];
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
  bookActions: BookItemActions;
  selectedIdsSet: ReadonlySet<string>;
  selectionActive: boolean;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
}

interface BookListRowProps {
  item: LibraryItemWithRelations;
  shelfNameById: Map<string, string>;
  tagNameById: Map<string, string>;
  actions: BookItemActions;
  compactCover: boolean;
  selected: boolean;
  selectionActive: boolean;
  onOpenContextMenu: (item: LibraryItemWithRelations, x: number, y: number) => void;
}

interface ResolvedBadgeEntry {
  id: string;
  name: string;
}

function takeResolvedNames(
  ids: string[],
  nameMap: Map<string, string>,
  limit: number,
): ResolvedBadgeEntry[] {
  const result: ResolvedBadgeEntry[] = [];
  for (const id of ids) {
    const name = nameMap.get(id);
    if (name) {
      result.push({ id, name });
      if (result.length >= limit) break;
    }
  }
  return result;
}

const SINGLE_CLICK_DELAY_MS = 140;

const BookListRow = memo(function BookListRow({
  item,
  shelfNameById,
  tagNameById,
  actions,
  compactCover,
  selected,
  selectionActive,
  onOpenContextMenu,
}: BookListRowProps) {
  const assetUrl = useAssetUrl(item.cover_path);
  const shelfEntries = takeResolvedNames(item.shelf_ids, shelfNameById, 2);
  const tagEntries = takeResolvedNames(item.tag_ids, tagNameById, 2);
  const canReadLocally = isItemReadableLocally(item.file_path, item.file_format);
  const canDoubleClickRead = canReadLocally && Boolean(actions.onOpenReader);
  const unitSuffix = item.file_format === 'epub' ? 'c' : 'p';
  const isFavorite = item.is_favorite === 1;
  const readingPercent =
    item.page_count > 0 && item.current_page > 0
      ? Math.min(100, Math.round((item.current_page / item.page_count) * 100))
      : 0;
  const clickTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
    };
  }, []);

  const clearPendingClick = () => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  };

  const handleRowClick = (event: MouseEvent) => {
    if (
      (selectionActive || event.ctrlKey || event.metaKey || event.shiftKey) &&
      actions.onToggleSelect
    ) {
      clearPendingClick();
      event.preventDefault();
      actions.onToggleSelect(item.id, event.shiftKey);
      return;
    }

    if (event.detail === 0) {
      clearPendingClick();
      actions.onSelect(item.id);
      return;
    }

    if (event.detail >= 2) {
      clearPendingClick();
      return;
    }

    if (!canDoubleClickRead) {
      clearPendingClick();
      actions.onSelect(item.id);
      return;
    }

    clearPendingClick();
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      actions.onSelect(item.id);
    }, SINGLE_CLICK_DELAY_MS);
  };

  const handleDoubleClick = () => {
    clearPendingClick();
    if (selectionActive) return;
    if (canDoubleClickRead) {
      actions.onOpenReader?.(item.id);
    } else {
      actions.onSelect(item.id);
    }
  };

  const handlePrefetch = () => {
    actions.onPrefetchItem?.(item.id, canReadLocally);
  };

  return (
    <div
      onPointerEnter={handlePrefetch}
      onPointerDown={handlePrefetch}
      onContextMenu={(event) => {
        event.preventDefault();
        let x = event.clientX;
        let y = event.clientY;
        if (x === 0 && y === 0) {
          const rect = event.currentTarget.getBoundingClientRect();
          x = rect.left + rect.width / 2;
          y = rect.top + rect.height / 2;
        }
        onOpenContextMenu(item, x, y);
      }}
      className={cn(
        'group grid w-full grid-cols-[24px_var(--list-cover-w,56px)_minmax(0,2fr)_minmax(0,1.3fr)_120px_100px_110px_124px] items-center gap-4 rounded-lg px-3 py-2.5 text-left transition-colors',
        selected
          ? 'bg-accent-brand/10 ring-1 ring-inset ring-accent-brand/40 hover:bg-accent-brand/15'
          : 'hover:bg-secondary/70 focus-within:bg-secondary/70',
      )}
    >
      <div className="flex justify-center">
        {actions.onToggleSelect ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={selected}
            aria-label={
              selected
                ? `Deseleccionar ${item.title}`
                : `Seleccionar ${item.title}`
            }
            onClick={(e) => {
              e.stopPropagation();
              actions.onToggleSelect?.(item.id, e.shiftKey);
            }}
            className={cn(
              'flex size-5 items-center justify-center rounded border outline-none transition-[color,background-color,border-color,opacity] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
              selected
                ? 'border-accent-brand bg-accent-brand text-white opacity-100'
                : selectionActive
                  ? 'border-border bg-background text-transparent opacity-100 hover:border-accent-brand/70'
                  : 'border-border bg-background text-transparent opacity-0 hover:border-accent-brand/70 group-hover:opacity-100 group-focus-within:opacity-100',
            )}
          >
            <Check className="size-3 stroke-[2.5]" />
          </button>
        ) : null}
      </div>
      <button
        type="button"
        onClick={handleRowClick}
        onDoubleClick={
          selectionActive || !canDoubleClickRead ? undefined : handleDoubleClick
        }
        title={
          selectionActive
            ? 'Clic para seleccionar · Shift+Clic para rango'
            : canReadLocally
              ? `Clic para ver ficha · Doble clic para leer ${item.file_format.toUpperCase()}`
              : undefined
        }
        className="col-span-6 grid grid-cols-subgrid items-center gap-4 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex w-full shrink-0 items-center justify-center">
          <CoverImage
            id={item.id}
            title={item.title}
            author={item.author}
            type={item.type}
            fileFormat={item.file_format}
            assetUrl={assetUrl}
            coverPreset={item.cover_preset}
            compact={compactCover}
          />
        </div>

        <div className="min-w-0">
          <p className="truncate font-sans text-[13px] font-medium tracking-tight text-foreground transition-colors group-hover:text-accent-brand group-focus-within:text-accent-brand">
            {item.title}
          </p>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
            <p className="truncate font-serif text-[12px] italic text-muted-foreground">
              {item.author || 'Sin autor'}
            </p>
            {item.rating !== null ? (
              <span
                title={`Calificación: ${item.rating}/5`}
                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/12 px-1 py-px font-mono text-[10px] font-medium tabular-nums text-amber-700 dark:bg-amber-400/15 dark:text-amber-300"
              >
                <span className="sr-only">Calificación {item.rating} de 5</span>
                <Star aria-hidden="true" className="size-2.5 fill-current" />
                <span aria-hidden="true">{item.rating}</span>
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap gap-1">
          {shelfEntries.map((entry) => (
            <Badge
              key={entry.id}
              variant="secondary"
              className="max-w-[130px] truncate rounded-md px-1.5 py-0.5 text-[10.5px] font-normal text-secondary-foreground/90"
            >
              {entry.name}
            </Badge>
          ))}
          {tagEntries.map((entry) => (
            <Badge
              key={entry.id}
              variant="outline"
              className="max-w-[100px] truncate rounded-md px-1.5 py-0.5 font-mono text-[10px] font-normal text-muted-foreground"
            >
              #{entry.name}
            </Badge>
          ))}
        </div>

        <span className="truncate text-xs text-muted-foreground">
          {ITEM_TYPE_SINGULAR[item.type]}
        </span>

        <span className="truncate text-xs text-muted-foreground">
          {ITEM_STATUS_LABELS[item.status]}
        </span>

        <span className="text-right font-mono text-[11px] uppercase tabular-nums text-muted-foreground">
          {item.file_format}
          {readingPercent > 0
            ? ` · ${item.current_page}/${item.page_count}`
            : item.page_count > 0
              ? ` · ${item.page_count}${unitSuffix}`
              : ''}
        </span>
      </button>

      <div className="flex items-center justify-end gap-1">
        {canDoubleClickRead && !selectionActive ? (
          <button
            type="button"
            aria-label={`Leer ${item.title}`}
            title={`Leer ${item.file_format.toUpperCase()} ahora`}
            onClick={(e) => {
              e.stopPropagation();
              clearPendingClick();
              actions.onOpenReader?.(item.id);
            }}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 text-[11px] font-medium text-foreground opacity-0 shadow-xs outline-none transition-opacity hover:border-accent-brand/50 hover:bg-accent-brand hover:text-white focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 group-focus-within:opacity-100"
          >
            <BookOpen className="size-3" />
            <span>Leer</span>
          </button>
        ) : null}

        <button
          type="button"
          aria-label={
            isFavorite
              ? `Quitar ${item.title} de favoritos`
              : `Añadir ${item.title} a favoritos`
          }
          aria-pressed={isFavorite}
          title={isFavorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
          onClick={(e) => {
            e.stopPropagation();
            actions.onToggleFavorite(item);
          }}
          className={cn(
            'flex size-7 items-center justify-center rounded-md outline-none transition-opacity hover:bg-accent focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
            isFavorite
              ? 'text-amber-500 opacity-100 dark:text-amber-400'
              : 'text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100',
          )}
        >
          <Star className={cn('size-3.5', isFavorite && 'fill-current')} />
        </button>

        <BookDropdownMenu
          item={item}
          actions={actions}
          triggerClassName="flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100"
        />
      </div>
    </div>
  );
});

export const BookListView = memo(function BookListView({
  items,
  shelves,
  tags,
  bookActions,
  selectedIdsSet,
  selectionActive,
  scrollContainerRef,
}: BookListViewProps) {
  const listCoverSize = usePreferencesStore((s) => s.listCoverSize);
  const compactCover = listCoverSize < 64;
  const [contextMenu, setContextMenu] = useState<BookContextMenuState | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const handleOpenContextMenu = useCallback(
    (item: LibraryItemWithRelations, x: number, y: number) => {
      setContextMenu({ item, x, y });
    },
    [],
  );

  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const shelfNameById = useMemo(
    () => new Map(shelves.map((shelf) => [shelf.id, shelf.name])),
    [shelves],
  );
  const tagNameById = useMemo(
    () => new Map(tags.map((tag) => [tag.id, tag.name])),
    [tags],
  );

  const rowHeight = Math.round(listCoverSize * 1.5 + 22);

  const listStyle = useMemo(
    () =>
      ({
        '--list-cover-w': `var(--list-cover-w-live, ${listCoverSize}px)`,
        '--list-row-h': `var(--list-row-h-live, ${rowHeight}px)`,
      }) as CSSProperties,
    [listCoverSize, rowHeight],
  );

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () =>
      scrollContainerRef?.current ??
      (containerRef.current?.closest('.overflow-y-auto') as HTMLElement | null) ??
      null,
    getItemKey: (index) => items[index]!.id,
    estimateSize: () => rowHeight,
    overscan: 4,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: Re-measure virtualizer when committed row height changes.
  useLayoutEffect(() => {
    virtualizer.measure();
  }, [rowHeight, virtualizer]);

  const virtualRows = virtualizer.getVirtualItems();

  return (
    <div ref={containerRef} className="px-6 py-4" style={listStyle}>
      <div className="mb-1 grid grid-cols-[24px_var(--list-cover-w,56px)_minmax(0,2fr)_minmax(0,1.3fr)_120px_100px_110px_124px] gap-4 border-b border-border px-3 pb-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        <span />
        <span />
        <span>Título y autor</span>
        <span>Estanterías y etiquetas</span>
        <span>Tipo</span>
        <span>Estado</span>
        <span className="text-right">Formato</span>
        <span />
      </div>

      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: '100%',
          position: 'relative',
        }}
      >
        {virtualRows.map((virtualRow) => {
          const item = items[virtualRow.index];
          if (!item) return null;

          return (
            <div
              key={item.id}
              data-index={virtualRow.index}
              className="border-b border-border/50"
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              <BookListRow
                item={item}
                shelfNameById={shelfNameById}
                tagNameById={tagNameById}
                actions={bookActions}
                compactCover={compactCover}
                selected={selectedIdsSet.has(item.id)}
                selectionActive={selectionActive}
                onOpenContextMenu={handleOpenContextMenu}
              />
            </div>
          );
        })}
      </div>

      <SharedBookContextMenu
        state={contextMenu}
        actions={bookActions}
        onClose={handleCloseContextMenu}
      />
    </div>
  );
});
