import {
  Bookmark as BookmarkIcon,
  BookmarkPlus,
  Check,
  List,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { memo, type ReactNode, useCallback, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  useCreateBookmark,
  useDeleteBookmark,
  useUpdateBookmark,
} from '@/features/bookmarks/hooks/useBookmarks';
import { cn } from '@/lib/utils';
import type { Bookmark } from '@/types/domain';

export type ReaderLeftDrawerTab = 'toc' | 'bookmarks';

interface ReaderNavigationDrawerProps {
  activeTab: ReaderLeftDrawerTab;
  onTabChange: (tab: ReaderLeftDrawerTab) => void;
  tocCount: number;
  tocContent: ReactNode;
  itemId: string;
  currentPage: number;
  unitLabel: 'pág.' | 'cap.';
  bookmarks: Bookmark[];
  defaultBookmarkTitle: string;
  getCurrentLocationCfi?: () => string | null;
  onJumpToBookmark: (bookmark: Bookmark) => void;
  onClose: () => void;
  compact?: boolean;
}

interface BookmarkItemRowProps {
  entry: Bookmark;
  unitLabel: 'pág.' | 'cap.';
  isCurrent: boolean;
  onJump: (bookmark: Bookmark) => void;
  onSave: (id: string, title: string, note: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

const BookmarkItemRow = memo(function BookmarkItemRow({
  entry,
  unitLabel,
  isCurrent,
  onJump,
  onSave,
  onDelete,
}: BookmarkItemRowProps) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(entry.title);
  const [note, setNote] = useState(entry.note);
  const [saving, setSaving] = useState(false);

  const fallbackLabel =
    unitLabel === 'cap.'
      ? `Capítulo ${entry.page_number}`
      : `Página ${entry.page_number}`;
  const displayTitle = entry.title.trim() || fallbackLabel;

  const startEdit = () => {
    setTitle(entry.title);
    setNote(entry.note);
    setEditing(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(entry.id, title.trim(), note.trim());
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <li className="rounded-lg border border-accent-brand/40 bg-background p-2.5">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Badge
              variant="secondary"
              className="rounded px-1.5 font-mono text-[10px] tabular-nums"
            >
              {unitLabel} {entry.page_number}
            </Badge>
            <button
              type="button"
              aria-label="Cancelar edición"
              onClick={() => setEditing(false)}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          </div>
          <Input
            autoFocus
            value={title}
            maxLength={512}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={fallbackLabel}
            aria-label="Etiqueta del marcador"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSave();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(false);
              }
            }}
            className="h-7 text-xs"
          />
          <textarea
            value={note}
            maxLength={2000}
            rows={2}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Nota breve opcional..."
            aria-label="Nota del marcador"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void handleSave();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(false);
              }
            }}
            className="scrollbar-subtle w-full resize-none rounded-md border border-input bg-background px-2 py-1.5 text-[11.5px] leading-snug text-foreground placeholder:text-muted-foreground/60 outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={saving}
              onClick={() => setEditing(false)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={saving}
              onClick={() => void handleSave()}
              className="gap-1"
            >
              <Check className="size-3" />
              Guardar
            </Button>
          </div>
        </div>
      </li>
    );
  }

  return (
    <li
      className={cn(
        'group rounded-lg border px-2.5 py-2 transition-colors',
        isCurrent
          ? 'border-accent-brand/45 bg-sidebar-accent'
          : 'border-transparent hover:border-border/80 hover:bg-sidebar-accent/60',
      )}
    >
      <div className="flex items-start justify-between gap-1.5">
        <button
          type="button"
          onClick={() => onJump(entry)}
          className="min-w-0 flex-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div className="flex items-center gap-1.5">
            <BookmarkIcon
              className={cn(
                'size-3 shrink-0',
                isCurrent
                  ? 'fill-accent-brand text-accent-brand'
                  : 'text-accent-brand/80',
              )}
            />
            <span className="truncate text-xs font-medium text-foreground">
              {displayTitle}
            </span>
          </div>
          {entry.note.trim() ? (
            <p className="mt-1 line-clamp-2 pl-[18px] text-[11px] leading-snug text-muted-foreground">
              {entry.note}
            </p>
          ) : null}
          <div className="mt-1.5 flex items-center gap-1.5 pl-[18px]">
            <Badge
              variant="secondary"
              className="h-4 rounded px-1 font-mono text-[10px] font-normal tabular-nums"
            >
              {unitLabel} {entry.page_number}
            </Badge>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Editar marcador ${displayTitle}`}
            title="Editar etiqueta o nota"
            onClick={(e) => {
              e.stopPropagation();
              startEdit();
            }}
            className="size-6 text-muted-foreground hover:text-foreground"
          >
            <Pencil className="size-3" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Eliminar marcador ${displayTitle}`}
            title="Eliminar marcador"
            onClick={(e) => {
              e.stopPropagation();
              void onDelete(entry.id);
            }}
            className="size-6 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
          >
            <Trash2 className="size-3" />
          </Button>
        </div>
      </div>
    </li>
  );
});

/**
 * Unified left navigation drawer shared across PDF and EPUB readers:
 * Table of Contents (`Índice`) and Bookmarks (`Marcadores`).
 */
export const ReaderNavigationDrawer = memo(function ReaderNavigationDrawer({
  activeTab,
  onTabChange,
  tocCount,
  tocContent,
  itemId,
  currentPage,
  unitLabel,
  bookmarks,
  defaultBookmarkTitle,
  getCurrentLocationCfi,
  onJumpToBookmark,
  onClose,
  compact = false,
}: ReaderNavigationDrawerProps) {
  const createBookmark = useCreateBookmark();
  const { mutateAsync: updateBookmarkAsync } = useUpdateBookmark();
  const { mutateAsync: deleteBookmarkAsync } = useDeleteBookmark();

  const handleAddBookmarkHere = async () => {
    const locationCfi = getCurrentLocationCfi?.() ?? null;
    await createBookmark.mutateAsync({
      item_id: itemId,
      page_number: Math.max(1, currentPage),
      location_cfi: locationCfi,
      title:
        defaultBookmarkTitle.trim() ||
        (unitLabel === 'cap.'
          ? `Capítulo ${currentPage}`
          : `Página ${currentPage}`),
    });
  };

  const handleSaveBookmark = useCallback(
    async (id: string, title: string, note: string) => {
      await updateBookmarkAsync({
        id,
        itemId,
        patch: { title, note },
      });
    },
    [itemId, updateBookmarkAsync],
  );

  const handleDeleteBookmark = useCallback(
    async (id: string) => {
      await deleteBookmarkAsync({ id, itemId });
    },
    [deleteBookmarkAsync, itemId],
  );

  return (
    <aside
      aria-label="Navegación del documento"
      className={cn(
        'flex h-full shrink-0 flex-col border-r border-border bg-sidebar',
        compact ? 'w-56 xl:w-64' : 'w-72',
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-2">
        <div
          role="tablist"
          aria-label="Secciones de navegación"
          className="grid flex-1 grid-cols-2 rounded-lg border border-border/70 bg-secondary/50 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'toc'}
            onClick={() => onTabChange('toc')}
            className={cn(
              'inline-flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors',
              activeTab === 'toc'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <List className="size-3 shrink-0" />
            <span className="truncate">Índice</span>
            <Badge
              variant="secondary"
              className="h-4 rounded px-1 font-mono text-[9.5px] tabular-nums"
            >
              {tocCount}
            </Badge>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'bookmarks'}
            onClick={() => onTabChange('bookmarks')}
            className={cn(
              'inline-flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors',
              activeTab === 'bookmarks'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <BookmarkIcon className="size-3 shrink-0 text-accent-brand" />
            <span className="truncate">Marcad.</span>
            <Badge
              variant="secondary"
              className="h-4 rounded px-1 font-mono text-[9.5px] tabular-nums"
            >
              {bookmarks.length}
            </Badge>
          </button>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Cerrar panel de navegación"
          onClick={onClose}
        >
          <X className="size-3.5" />
        </Button>
      </div>

      {activeTab === 'toc' ? (
        <ScrollArea className="min-h-0 flex-1">{tocContent}</ScrollArea>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="border-b border-border/70 p-2.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={createBookmark.isPending}
              onClick={() => void handleAddBookmarkHere()}
              className="w-full justify-center gap-1.5"
            >
              <BookmarkPlus className="size-3.5 text-accent-brand" />
              <span>
                Añadir marcador ({unitLabel} {currentPage})
              </span>
            </Button>
          </div>

          <ScrollArea className="min-h-0 flex-1">
            {bookmarks.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <BookmarkIcon className="mx-auto size-5 text-muted-foreground/50" />
                <p className="mt-2 text-xs font-medium text-foreground">
                  Sin marcadores aún
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  Pulsa <span className="font-mono font-medium">B</span> o el
                  botón superior para guardar esta{' '}
                  {unitLabel === 'cap.' ? 'sección' : 'página'} sin crear un
                  subrayado.
                </p>
              </div>
            ) : (
              <ul className="space-y-1 p-2">
                {bookmarks.map((entry) => (
                  <BookmarkItemRow
                    key={entry.id}
                    entry={entry}
                    unitLabel={unitLabel}
                    isCurrent={entry.page_number === currentPage}
                    onJump={onJumpToBookmark}
                    onSave={handleSaveBookmark}
                    onDelete={handleDeleteBookmark}
                  />
                ))}
              </ul>
            )}
          </ScrollArea>
        </div>
      )}
    </aside>
  );
});
