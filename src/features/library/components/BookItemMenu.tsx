import {
  BookOpen,
  CheckSquare,
  CircleDot,
  Columns2,
  ExternalLink,
  Globe,
  ImagePlus,
  MoreHorizontal,
  Pencil,
  Star,
  Trash2,
} from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { ITEM_STATUS_LABELS } from '@/lib/text';
import { isSafeHttpUrl, isSafeStoredBookPath } from '@/lib/validation';
import { openExternalUrl } from '@/services/fileService';
import { cn } from '@/lib/utils';
import {
  ITEM_STATUSES,
  type ItemStatus,
  type LibraryItemWithRelations,
} from '@/types/domain';

export interface BookItemActions {
  onSelect: (id: string) => void;
  onOpenReader?: (id: string) => void;
  onOpenReaderInSplit?: (id: string) => void;
  onOpenExternally: (item: LibraryItemWithRelations) => void;
  onEditCover?: (item: LibraryItemWithRelations) => void;
  onChangeStatus: (item: LibraryItemWithRelations, status: ItemStatus) => void;
  onToggleFavorite: (item: LibraryItemWithRelations) => void;
  onRequestDelete: (item: LibraryItemWithRelations) => void;
  onToggleSelect?: (id: string, shiftKey: boolean) => void;
}

export interface BookContextMenuState {
  item: LibraryItemWithRelations;
  x: number;
  y: number;
}

function BookMenuBody({
  item,
  actions,
}: {
  item: LibraryItemWithRelations;
  actions: BookItemActions;
}) {
  const canReadLocally = isItemReadableLocally(item.file_path, item.file_format);
  const hasLocalBookFile = isSafeStoredBookPath(item.file_path);
  const hasSourceUrl = Boolean(item.source_url && isSafeHttpUrl(item.source_url));
  const isFavorite = item.is_favorite === 1;

  return (
    <>
      {canReadLocally && actions.onOpenReader ? (
        <DropdownMenuItem
          className="text-xs"
          onSelect={() => actions.onOpenReader?.(item.id)}
        >
          <BookOpen className="size-3.5" />
          <span>Leer en lector integrado</span>
        </DropdownMenuItem>
      ) : null}

      {canReadLocally && actions.onOpenReaderInSplit ? (
        <DropdownMenuItem
          className="text-xs"
          onSelect={() => actions.onOpenReaderInSplit?.(item.id)}
        >
          <Columns2 className="size-3.5" />
          <span>Abrir en vista dividida</span>
        </DropdownMenuItem>
      ) : null}

      {hasLocalBookFile ? (
        <DropdownMenuItem
          className="text-xs"
          onSelect={() => actions.onOpenExternally(item)}
        >
          <ExternalLink className="size-3.5" />
          <span>Abrir en app externa</span>
        </DropdownMenuItem>
      ) : null}

      {hasSourceUrl && item.source_url ? (
        <DropdownMenuItem
          className="text-xs"
          onSelect={() => {
            void openExternalUrl(item.source_url ?? '');
          }}
        >
          <Globe className="size-3.5" />
          <span>Abrir enlace original</span>
        </DropdownMenuItem>
      ) : null}

      <DropdownMenuItem className="text-xs" onSelect={() => actions.onSelect(item.id)}>
        <Pencil className="size-3.5" />
        <span>Ver / editar ficha</span>
      </DropdownMenuItem>

      {actions.onEditCover ? (
        <DropdownMenuItem
          className="text-xs"
          onSelect={() => actions.onEditCover?.(item)}
        >
          <ImagePlus className="size-3.5" />
          <span>Cambiar portada…</span>
        </DropdownMenuItem>
      ) : null}

      <DropdownMenuItem
        className="text-xs"
        onSelect={() => actions.onToggleFavorite(item)}
      >
        <Star
          className={cn(
            'size-3.5',
            isFavorite &&
              'fill-amber-500 text-amber-500 dark:fill-amber-400 dark:text-amber-400',
          )}
        />
        <span>{isFavorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}</span>
      </DropdownMenuItem>

      {actions.onToggleSelect ? (
        <DropdownMenuItem
          className="text-xs"
          onSelect={() => actions.onToggleSelect?.(item.id, false)}
        >
          <CheckSquare className="size-3.5" />
          <span>Seleccionar</span>
        </DropdownMenuItem>
      ) : null}

      <DropdownMenuSeparator />

      <DropdownMenuSub>
        <DropdownMenuSubTrigger className="text-xs">
          <CircleDot className="size-3.5" />
          <span>Cambiar estado</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-44">
          <DropdownMenuRadioGroup
            value={item.status}
            onValueChange={(value) => {
              const nextStatus = value as ItemStatus;
              if (nextStatus !== item.status) {
                actions.onChangeStatus(item, nextStatus);
              }
            }}
          >
            {ITEM_STATUSES.map((status) => (
              <DropdownMenuRadioItem key={status} value={status} className="text-xs">
                {ITEM_STATUS_LABELS[status]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>

      <DropdownMenuSeparator />

      <DropdownMenuItem
        variant="destructive"
        className="text-xs"
        onSelect={() => actions.onRequestDelete(item)}
      >
        <Trash2 className="size-3.5" />
        <span>Eliminar</span>
      </DropdownMenuItem>
    </>
  );
}

/**
 * Single shared right-click context menu for an entire grid or list view.
 * Renders zero Radix Menu primitives until a user right-clicks a book item.
 */
export const SharedBookContextMenu = memo(function SharedBookContextMenu({
  state,
  actions,
  onClose,
}: {
  state: BookContextMenuState | null;
  actions: BookItemActions;
  onClose: () => void;
}) {
  const [closingState, setClosingState] = useState<BookContextMenuState | null>(null);
  const unmountTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (unmountTimerRef.current !== null) {
      window.clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
    if (state) {
      setClosingState(state);
    } else {
      unmountTimerRef.current = window.setTimeout(() => {
        unmountTimerRef.current = null;
        setClosingState(null);
      }, 220);
    }
  }, [state]);

  useEffect(() => {
    return () => {
      if (unmountTimerRef.current !== null) {
        window.clearTimeout(unmountTimerRef.current);
      }
    };
  }, []);

  const displayState = state ?? closingState;
  if (!displayState) {
    return null;
  }

  return (
    <DropdownMenu
      open={Boolean(state)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: `${displayState.x}px`,
            top: `${displayState.y}px`,
            width: 1,
            height: 1,
            pointerEvents: 'none',
          }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        key={`${displayState.item.id}:${displayState.x}:${displayState.y}`}
        align="start"
        side="bottom"
        sideOffset={2}
        className="w-52"
        onClick={(e) => e.stopPropagation()}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <BookMenuBody item={displayState.item} actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

/**
 * Hover/focus `...` dropdown button for a book item.
 * Lazily mounts Radix DropdownMenu only when opened, keeping idle cards free of menu fibers.
 */
export const BookDropdownMenu = memo(function BookDropdownMenu({
  item,
  actions,
  triggerClassName,
}: {
  item: LibraryItemWithRelations;
  actions: BookItemActions;
  triggerClassName: string;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const unmountTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (unmountTimerRef.current !== null) {
        window.clearTimeout(unmountTimerRef.current);
      }
    };
  }, []);

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    if (unmountTimerRef.current !== null) {
      window.clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
    setOpen(nextOpen);
    if (nextOpen) {
      setMounted(true);
    } else {
      unmountTimerRef.current = window.setTimeout(() => {
        unmountTimerRef.current = null;
        setMounted(false);
      }, 250);
    }
  }, []);

  if (!mounted) {
    return (
      <button
        type="button"
        aria-label={`Opciones de ${item.title}`}
        aria-haspopup="menu"
        aria-expanded={false}
        title="Opciones"
        onClick={(e) => {
          e.stopPropagation();
          handleOpenChange(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            e.stopPropagation();
            handleOpenChange(true);
          }
        }}
        className={triggerClassName}
      >
        <MoreHorizontal className="size-3.5" />
      </button>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Opciones de ${item.title}`}
          title="Opciones"
          onClick={(e) => e.stopPropagation()}
          className={triggerClassName}
        >
          <MoreHorizontal className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-52"
        onClick={(e) => e.stopPropagation()}
      >
        <BookMenuBody item={item} actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
