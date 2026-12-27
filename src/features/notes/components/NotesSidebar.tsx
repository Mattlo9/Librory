import { useVirtualizer } from '@tanstack/react-virtual';
import {
  BookOpen,
  ChevronDown,
  Copy,
  CopyPlus,
  Eye,
  FileDown,
  FileText,
  Folder,
  FolderOutput,
  Pencil,
  Pin,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { memo, type MouseEvent, useCallback, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import {
  NOTE_TEMPLATES,
  type NoteTemplateId,
} from '@/features/notes/lib/noteTemplates';
import { cn } from '@/lib/utils';
import type { NoteMetaWithItem, PomodoroBookOption } from '@/types/domain';

const SHORT_DATE_FMT = new Intl.DateTimeFormat('es', {
  day: 'numeric',
  month: 'short',
});

const SNIPPET_HEAD_CHARS = 300;
const CODE_BLOCK_RE = /```[\s\S]*?```/g;
const MARKDOWN_SYNTAX_RE = /[#>*`~[\]]/g;
const WHITESPACE_RE = /\s+/g;

export function formatNoteShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return SHORT_DATE_FMT.format(date).replace(/\.$/, '');
}

export function buildNoteSnippet(content: string): string {
  const head =
    content.length > SNIPPET_HEAD_CHARS
      ? content.slice(0, SNIPPET_HEAD_CHARS)
      : content;
  const clean = head
    .replace(CODE_BLOCK_RE, ' ')
    .replace(MARKDOWN_SYNTAX_RE, '')
    .replace(WHITESPACE_RE, ' ')
    .trim();
  return clean || 'Nota vacía';
}

interface NoteSidebarRowProps {
  note: NoteMetaWithItem;
  isSelected: boolean;
  displayTitle: string;
  snippet: string;
  dateLabel: string;
  displayFolder: string;
  onSelect: (id: string) => void;
}

const NoteSidebarRow = memo(function NoteSidebarRow({
  note,
  isSelected,
  displayTitle,
  snippet,
  dateLabel,
  displayFolder,
  onSelect,
}: NoteSidebarRowProps) {
  return (
    <button
      type="button"
      data-note-id={note.id}
      onClick={() => onSelect(note.id)}
      className={cn(
        'w-full rounded-lg border px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
        isSelected
          ? 'border-accent-brand/40 bg-accent-brand/10'
          : 'border-transparent hover:bg-secondary/60',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="truncate text-xs font-semibold text-foreground">
          {displayTitle}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {note.is_pinned === 1 ? (
            <Pin className="size-3 text-accent-brand" />
          ) : null}
          <span className="font-mono text-[10px] text-muted-foreground">
            {dateLabel}
          </span>
        </div>
      </div>

      <p className="mt-1 line-clamp-1 text-[11px] text-muted-foreground">
        {snippet}
      </p>

      {displayFolder || note.item_title ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {displayFolder ? (
            <span className="inline-flex max-w-[120px] items-center gap-1 truncate rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
              <Folder className="size-2.5 shrink-0" />
              <span className="truncate">{displayFolder}</span>
            </span>
          ) : null}
          {note.item_title ? (
            <span className="inline-flex max-w-[130px] items-center gap-1 truncate rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
              <BookOpen className="size-2.5 shrink-0" />
              <span className="truncate">{note.item_title}</span>
            </span>
          ) : null}
        </div>
      ) : null}
    </button>
  );
});

export interface ActiveNoteDraftSummary {
  id: string;
  title: string;
  snippet: string;
  folder: string;
  itemId: string | null;
}

interface NotesSidebarProps {
  totalCount: number;
  notes: NoteMetaWithItem[];
  selectedNoteId: string | null;
  draftOverride: ActiveNoteDraftSummary | null;
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  folderFilter: string;
  onFolderFilterChange: (folder: string) => void;
  uniqueFolders: string[];
  bookFilterId: string;
  onBookFilterIdChange: (itemId: string) => void;
  bookOptions: PomodoroBookOption[];
  createPending: boolean;
  onCreateNote: () => void;
  onCreateFromTemplate: (templateId: NoteTemplateId) => void;
  onExportVault: () => void;
  onSelectNote: (id: string) => void;
  onTogglePin: (note: NoteMetaWithItem) => void;
  onRename: (note: NoteMetaWithItem) => void;
  onDuplicate: (note: NoteMetaWithItem) => void;
  onExportSingle: (note: NoteMetaWithItem) => void;
  onCopyMarkdown: (note: NoteMetaWithItem) => void;
  onOpenReader: (itemId: string) => void;
  onOpenItem: (itemId: string) => void;
  onRequestDelete: (note: NoteMetaWithItem) => void;
}

export const NotesSidebar = memo(function NotesSidebar({
  totalCount,
  notes,
  selectedNoteId,
  draftOverride,
  searchQuery,
  onSearchQueryChange,
  folderFilter,
  onFolderFilterChange,
  uniqueFolders,
  bookFilterId,
  onBookFilterIdChange,
  bookOptions,
  createPending,
  onCreateNote,
  onCreateFromTemplate,
  onExportVault,
  onSelectNote,
  onTogglePin,
  onRename,
  onDuplicate,
  onExportSingle,
  onCopyMarkdown,
  onOpenReader,
  onOpenItem,
  onRequestDelete,
}: NotesSidebarProps) {
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const [contextMenuNoteId, setContextMenuNoteId] = useState<string | null>(
    null,
  );

  const { dateLabelsById, snippetsById, notesById } = useMemo(() => {
    const dates = new Map<string, string>();
    const snippets = new Map<string, string>();
    const byId = new Map<string, NoteMetaWithItem>();
    for (const n of notes) {
      dates.set(n.id, formatNoteShortDate(n.updated_at));
      snippets.set(n.id, buildNoteSnippet(n.snippet));
      byId.set(n.id, n);
    }
    return { dateLabelsById: dates, snippetsById: snippets, notesById: byId };
  }, [notes]);

  const contextMenuNote = contextMenuNoteId
    ? (notesById.get(contextMenuNoteId) ?? null)
    : null;
  const contextMenuLinkedBookId = contextMenuNote
    ? contextMenuNote.id === selectedNoteId && draftOverride !== null
      ? draftOverride.itemId
      : contextMenuNote.item_id
    : null;

  const handleListContextMenuCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target;
      const row =
        target instanceof Element ? target.closest('[data-note-id]') : null;
      const noteId = row?.getAttribute('data-note-id') ?? null;
      if (!noteId || !notesById.has(noteId)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      setContextMenuNoteId(noteId);
    },
    [notesById],
  );

  const virtualizer = useVirtualizer({
    count: notes.length,
    getScrollElement: () => listScrollRef.current,
    getItemKey: (index) => notes[index]!.id,
    estimateSize: () => 84,
    overscan: 6,
  });

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-border bg-sidebar/30">
      <div className="space-y-2.5 border-b border-border p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold tracking-tight text-foreground">
              Notas
            </span>
            <Badge
              variant="secondary"
              className="h-5 rounded-md px-1.5 font-mono text-[10.5px] font-normal tabular-nums text-muted-foreground"
            >
              {totalCount}
            </Badge>
          </div>

          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              title="Exportar todas las notas como bóveda Obsidian"
              aria-label="Exportar bóveda Obsidian"
              disabled={totalCount === 0}
              onClick={onExportVault}
            >
              <FolderOutput className="size-3.5" />
            </Button>
            <div className="inline-flex items-center">
              <Button
                type="button"
                size="xs"
                disabled={createPending}
                onClick={onCreateNote}
                className="gap-1 rounded-r-none pr-2"
              >
                <Plus className="size-3.5" />
                <span>Nueva</span>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="xs"
                    disabled={createPending}
                    aria-label="Crear nota desde plantilla"
                    title="Crear nota desde plantilla"
                    className="rounded-l-none border-l border-primary-foreground/20 px-1.5"
                  >
                    <ChevronDown className="size-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                    Plantillas de notas
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {NOTE_TEMPLATES.map((template) => (
                    <DropdownMenuItem
                      key={template.id}
                      onSelect={() => onCreateFromTemplate(template.id)}
                      className="flex items-start gap-2 py-2"
                    >
                      <FileText className="mt-0.5 size-3.5 shrink-0 text-accent-brand" />
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-foreground">
                          {template.name}
                        </p>
                        <p className="text-[10.5px] text-muted-foreground">
                          {template.description}
                        </p>
                      </div>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>

        {/* Search FTS5 */}
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            maxLength={256}
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="Buscar en notas..."
            aria-label="Buscar en notas"
            className="h-8 pr-7 pl-8 text-xs"
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label="Limpiar búsqueda"
              onClick={() => onSearchQueryChange('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>

        {/* Folder pills */}
        {uniqueFolders.length > 0 ? (
          <div className="scrollbar-subtle flex items-center gap-1 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => onFolderFilterChange('all')}
              className={cn(
                'shrink-0 rounded-md px-2 py-0.5 text-[11px] transition-colors',
                folderFilter === 'all'
                  ? 'bg-accent-brand/15 font-medium text-accent-brand'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              Todas
            </button>
            <button
              type="button"
              onClick={() => onFolderFilterChange('__root__')}
              className={cn(
                'shrink-0 rounded-md px-2 py-0.5 text-[11px] transition-colors',
                folderFilter === '__root__'
                  ? 'bg-accent-brand/15 font-medium text-accent-brand'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              Raíz
            </button>
            {uniqueFolders.map((folder) => (
              <button
                key={folder}
                type="button"
                onClick={() => onFolderFilterChange(folder)}
                className={cn(
                  'shrink-0 rounded-md px-2 py-0.5 text-[11px] transition-colors',
                  folderFilter === folder
                    ? 'bg-accent-brand/15 font-medium text-accent-brand'
                    : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                )}
              >
                {folder}
              </button>
            ))}
          </div>
        ) : null}

        {/* Book filter */}
        <select
          aria-label="Filtrar notas por libro"
          value={bookFilterId}
          onChange={(e) => onBookFilterIdChange(e.target.value)}
          className="h-7 w-full truncate rounded-md border border-input bg-background px-2 text-[11px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <option value="all">Todos los libros</option>
          <option value="__none__">Solo notas libres</option>
          {bookOptions.map((book) => (
            <option key={book.id} value={book.id}>
              {book.title}
            </option>
          ))}
        </select>
      </div>

      {/* Virtualized notes metadata list with a single shared ContextMenu */}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={listScrollRef}
            onContextMenuCapture={handleListContextMenuCapture}
            className="scrollbar-subtle flex-1 overflow-y-auto p-2"
          >
            {notes.length === 0 ? (
              <div className="px-3 py-10 text-center text-xs text-muted-foreground">
                {totalCount === 0
                  ? 'Crea tu primera nota en Markdown.'
                  : 'No hay notas que coincidan con el filtro.'}
              </div>
            ) : (
              <div
                style={{
                  height: `${virtualizer.getTotalSize()}px`,
                  width: '100%',
                  position: 'relative',
                }}
              >
                {virtualItems.map((virtualRow) => {
                  const note = notes[virtualRow.index];
                  if (!note) return null;

                  const isSelected = note.id === selectedNoteId;
                  const useDraft = isSelected && draftOverride !== null;
                  const displayTitle = useDraft
                    ? draftOverride.title || 'Nota sin título'
                    : note.title;
                  const snippet = useDraft
                    ? draftOverride.snippet
                    : (snippetsById.get(note.id) ?? 'Nota vacía');
                  const dateLabel = dateLabelsById.get(note.id) ?? '';
                  const displayFolder = useDraft
                    ? draftOverride.folder
                    : note.folder;

                  return (
                    <div
                      key={note.id}
                      data-index={virtualRow.index}
                      ref={virtualizer.measureElement}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        transform: `translateY(${virtualRow.start}px)`,
                        paddingBottom:
                          virtualRow.index < notes.length - 1 ? '4px' : undefined,
                      }}
                    >
                      <NoteSidebarRow
                        note={note}
                        isSelected={isSelected}
                        displayTitle={displayTitle}
                        snippet={snippet}
                        dateLabel={dateLabel}
                        displayFolder={displayFolder}
                        onSelect={onSelectNote}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </ContextMenuTrigger>

        {contextMenuNote ? (
          <ContextMenuContent
            className="w-56"
            onClick={(e) => e.stopPropagation()}
          >
            <ContextMenuItem
              className="text-xs"
              onSelect={() => onTogglePin(contextMenuNote)}
            >
              <Pin className="size-3.5" />
              <span>
                {contextMenuNote.is_pinned === 1
                  ? 'Desfijar nota'
                  : 'Fijar nota'}
              </span>
            </ContextMenuItem>
            <ContextMenuItem
              className="text-xs"
              onSelect={() => onRename(contextMenuNote)}
            >
              <Pencil className="size-3.5" />
              <span>Renombrar</span>
            </ContextMenuItem>
            <ContextMenuItem
              className="text-xs"
              onSelect={() => onDuplicate(contextMenuNote)}
            >
              <CopyPlus className="size-3.5" />
              <span>Duplicar</span>
            </ContextMenuItem>

            <ContextMenuSeparator />

            <ContextMenuItem
              className="text-xs"
              onSelect={() => onExportSingle(contextMenuNote)}
            >
              <FileDown className="size-3.5" />
              <span>Exportar nota (.md)</span>
            </ContextMenuItem>
            <ContextMenuItem
              className="text-xs"
              onSelect={() => onCopyMarkdown(contextMenuNote)}
            >
              <Copy className="size-3.5" />
              <span>Copiar Markdown (Obsidian)</span>
            </ContextMenuItem>

            {contextMenuLinkedBookId ? (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem
                  className="text-xs"
                  onSelect={() => onOpenReader(contextMenuLinkedBookId)}
                >
                  <BookOpen className="size-3.5" />
                  <span>Leer libro vinculado</span>
                </ContextMenuItem>
                <ContextMenuItem
                  className="text-xs"
                  onSelect={() => onOpenItem(contextMenuLinkedBookId)}
                >
                  <Eye className="size-3.5" />
                  <span>Ver ficha del libro</span>
                </ContextMenuItem>
              </>
            ) : null}

            <ContextMenuSeparator />

            <ContextMenuItem
              variant="destructive"
              className="text-xs"
              onSelect={() => onRequestDelete(contextMenuNote)}
            >
              <Trash2 className="size-3.5" />
              <span>Eliminar</span>
            </ContextMenuItem>
          </ContextMenuContent>
        ) : null}
      </ContextMenu>
    </aside>
  );
});
