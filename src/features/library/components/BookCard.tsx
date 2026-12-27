import { BookOpen, Check, Star } from 'lucide-react';
import { memo, useEffect, useRef, type MouseEvent } from 'react';
import { CoverImage } from '@/components/ui/cover-image';
import {
  BookDropdownMenu,
  type BookItemActions,
} from '@/features/library/components/BookItemMenu';
import { useAssetUrl } from '@/features/library/hooks/useAssetUrl';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { cn } from '@/lib/utils';
import type { LibraryItemWithRelations } from '@/types/domain';

interface BookCardProps {
  item: LibraryItemWithRelations;
  actions: BookItemActions;
  selected?: boolean;
  selectionActive?: boolean;
  onOpenContextMenu?: (item: LibraryItemWithRelations, x: number, y: number) => void;
}

const SINGLE_CLICK_DELAY_MS = 140;

const COVER_BOX_STYLE = {
  height: 'calc(var(--cover-w, 158px) * 1.5 + 16px)',
} as const;

export const BookCard = memo(function BookCard({
  item,
  actions,
  selected = false,
  selectionActive = false,
  onOpenContextMenu,
}: BookCardProps) {
  const assetUrl = useAssetUrl(item.cover_path);
  const canReadLocally = isItemReadableLocally(item.file_path, item.file_format);
  const canDoubleClickRead = canReadLocally && Boolean(actions.onOpenReader);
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

  const handleOpenDetails = (event: MouseEvent) => {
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

  const hoverHint = selectionActive
    ? 'Clic para seleccionar · Shift+Clic para rango'
    : canReadLocally
      ? `Clic para ver ficha · Doble clic para leer ${item.file_format.toUpperCase()}`
      : undefined;

  const handlePrefetch = () => {
    actions.onPrefetchItem?.(item.id, canReadLocally);
  };

  return (
    <div
      onPointerEnter={handlePrefetch}
      onPointerDown={handlePrefetch}
      onContextMenu={
        onOpenContextMenu
          ? (event) => {
              event.preventDefault();
              let x = event.clientX;
              let y = event.clientY;
              if (x === 0 && y === 0) {
                const rect = event.currentTarget.getBoundingClientRect();
                x = rect.left + rect.width / 2;
                y = rect.top + rect.height / 2;
              }
              onOpenContextMenu(item, x, y);
            }
          : undefined
      }
      className="group relative flex w-full flex-col text-left"
    >
      <div
        className="flex w-full items-end justify-center py-2"
        style={COVER_BOX_STYLE}
      >
        <div className="relative w-full transition-transform duration-200 ease-out group-hover:-translate-y-1 group-focus-within:-translate-y-1">
          <button
            type="button"
            aria-label={item.title}
            onClick={handleOpenDetails}
            onDoubleClick={
              selectionActive || !canDoubleClickRead ? undefined : handleDoubleClick
            }
            title={hoverHint}
            className="block w-full rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <CoverImage
              id={item.id}
              title={item.title}
              author={item.author}
              type={item.type}
              fileFormat={item.file_format}
              assetUrl={assetUrl}
              coverPreset={item.cover_preset}
              readingPercent={readingPercent}
              className={cn(
                'transition-shadow duration-200 group-hover:ring-accent-brand/45 group-focus-within:ring-accent-brand/60',
                selected && 'ring-2 ring-accent-brand',
              )}
            />
          </button>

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
                'absolute top-2 left-2 z-10 flex size-6 items-center justify-center rounded-md border shadow-sm outline-none transition-[color,background-color,border-color,opacity] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
                selected
                  ? 'border-accent-brand bg-accent-brand text-white opacity-100'
                  : selectionActive
                    ? 'border-border/90 bg-popover/95 text-transparent opacity-100 hover:border-accent-brand/70'
                    : 'border-border/80 bg-popover/95 text-transparent opacity-0 hover:border-accent-brand/70 group-hover:opacity-100 group-focus-within:opacity-100',
              )}
            >
              <Check className="size-3.5 stroke-[2.5]" />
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
              'absolute top-2 right-10 z-10 flex size-7 items-center justify-center rounded-md border border-border/80 bg-popover/95 shadow-sm outline-none transition-opacity hover:bg-accent focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
              isFavorite
                ? 'text-amber-500 opacity-100 dark:text-amber-400'
                : 'text-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
            )}
          >
            <Star className={cn('size-3.5', isFavorite && 'fill-current')} />
          </button>

          <BookDropdownMenu
            item={item}
            actions={actions}
            triggerClassName="absolute top-2 right-2 z-10 flex size-7 items-center justify-center rounded-md border border-border/80 bg-popover/95 text-foreground shadow-sm opacity-0 outline-none transition-opacity hover:bg-accent focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100"
          />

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
              className="absolute bottom-2.5 left-2.5 z-10 inline-flex h-7 items-center gap-1 rounded-md border border-white/20 bg-zinc-950/88 px-2.5 text-[11px] font-medium text-white shadow-md opacity-0 outline-none transition-opacity hover:bg-accent-brand focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <BookOpen className="size-3" />
              <span>Leer</span>
            </button>
          ) : null}
        </div>
      </div>

      <div
        onClick={handleOpenDetails}
        onDoubleClick={
          selectionActive || !canDoubleClickRead ? undefined : handleDoubleClick
        }
        title={hoverHint}
        className="cursor-pointer space-y-0.5 pt-1"
      >
        <p className="line-clamp-2 font-sans text-[13px] font-medium leading-snug tracking-tight text-foreground transition-colors group-hover:text-accent-brand group-focus-within:text-accent-brand">
          {item.title}
        </p>
        {item.author || item.rating !== null ? (
          <div className="flex items-center justify-between gap-1.5">
            <p className="min-w-0 truncate font-serif text-[12px] italic text-muted-foreground">
              {item.author}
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
        ) : null}
      </div>
    </div>
  );
});
