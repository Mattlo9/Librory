import { useVirtualizer } from '@tanstack/react-virtual';
import {
  BookOpen,
  Brain,
  Check,
  Copy,
  FileText,
  Highlighter,
  Layers,
  Loader2,
  Pencil,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { MarkdownPreview } from '@/components/ui/markdown-preview';
import { Skeleton } from '@/components/ui/skeleton';
import { HighlightEditorForm } from '@/features/highlights/components/HighlightEditorForm';
import type { FlashcardHighlightSource } from '@/features/flashcards/components/FlashcardEditorDialog';
import { useFlashcardHighlightIds } from '@/features/flashcards/hooks/useFlashcards';
import {
  useDeleteHighlight,
  useHighlightsList,
  useSearchHighlightsFts,
  useUpdateHighlight,
} from '@/features/highlights/hooks/useHighlights';
import { useCompileHighlightsToNote } from '@/features/notes/hooks/useCompileHighlightsToNote';
import { listHighlightsByItem } from '@/services/highlightRepository';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import {
  formatHighlightAsMarkdown,
  HIGHLIGHT_BORDER_CLASS,
  HIGHLIGHT_COLOR_LABELS,
  HIGHLIGHT_DOT_CLASS,
  HIGHLIGHT_SOFT_BG_CLASS,
} from '@/lib/highlights';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { cn } from '@/lib/utils';
import { useNavigationStore } from '@/store/navigationStore';
import { HIGHLIGHT_COLORS, type HighlightColor, type HighlightWithItem } from '@/types/domain';

const LazyFlashcardEditorDialog = lazy(() =>
  import('@/features/flashcards/components/FlashcardEditorDialog').then((m) => ({
    default: m.FlashcardEditorDialog,
  })),
);

interface HighlightsViewProps {
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number) => void;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
}

const EMPTY_HIGHLIGHTS: HighlightWithItem[] = [];

const RESOURCE_TITLE_COLLATOR = new Intl.Collator('es', {
  sensitivity: 'base',
});

const HIGHLIGHTS_LOADING_SKELETON = (
  <div
    role="status"
    aria-label="Cargando subrayados"
    className="mx-auto max-w-4xl space-y-4 px-6 py-8"
  >
    <Skeleton className="h-10 w-full rounded-lg" />
    <Skeleton className="h-36 w-full rounded-xl" />
    <Skeleton className="h-32 w-full rounded-xl" />
  </div>
);

interface HighlightItemCardProps {
  entry: HighlightWithItem;
  isCopied: boolean;
  hasFlashcard: boolean;
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number) => void;
  onCopy: (entry: HighlightWithItem) => void;
  onCreateFlashcard: (entry: HighlightWithItem) => void;
  onEdit: (id: string) => void;
  onDelete: (entry: HighlightWithItem) => void;
}

const HighlightItemCard = memo(function HighlightItemCard({
  entry,
  isCopied,
  hasFlashcard,
  onOpenItem,
  onOpenInReader,
  onCopy,
  onCreateFlashcard,
  onEdit,
  onDelete,
}: HighlightItemCardProps) {
  const canOpenLocally = isItemReadableLocally(entry.item_file_path, entry.item_file_format);
  const unitLabel = entry.item_file_format === 'epub' ? 'cap.' : 'pág.';

  return (
    <article
      className={cn(
        'rounded-xl border border-border border-l-2 bg-card p-5 transition-colors hover:border-border/80',
        HIGHLIGHT_BORDER_CLASS[entry.color],
      )}
    >
      <blockquote className="font-serif text-[17px] leading-relaxed text-foreground">
        &ldquo;{entry.quote_text}&rdquo;
      </blockquote>

      {entry.note_markdown ? (
        <div className="mt-3 border-t border-border/60 pt-3">
          <MarkdownPreview content={entry.note_markdown} />
        </div>
      ) : null}

      <footer className="mt-4 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() =>
              canOpenLocally
                ? onOpenInReader(entry.item_id, entry.page_number ?? undefined)
                : onOpenItem(entry.item_id)
            }
            title={
              canOpenLocally
                ? `Abrir en el lector ${entry.item_file_format.toUpperCase()}`
                : 'Abrir ficha del recurso'
            }
            className="inline-flex min-w-0 items-center gap-1.5 truncate rounded-sm text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-accent-brand focus-visible:text-accent-brand focus-visible:ring-2 focus-visible:ring-ring"
          >
            {canOpenLocally ? <BookOpen className="size-3.5 shrink-0 text-accent-brand" /> : null}
            <span className="truncate">{entry.item_title}</span>
            {entry.item_author ? (
              <span className="hidden truncate font-serif italic sm:inline">
                — {entry.item_author}
              </span>
            ) : null}
            {entry.page_number ? (
              <span className="ml-1 shrink-0 font-mono text-[11px] text-muted-foreground/80">
                {unitLabel} {entry.page_number}
              </span>
            ) : null}
          </button>

          {canOpenLocally ? (
            <button
              type="button"
              onClick={() => onOpenItem(entry.item_id)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/70 px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <FileText className="size-2.5" />
              <span>Ficha</span>
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={
              hasFlashcard
                ? 'Crear otra flashcard desde este subrayado'
                : 'Convertir subrayado en flashcard'
            }
            title={
              hasFlashcard
                ? 'En repaso SRS (clic para crear otra tarjeta)'
                : 'Crear flashcard para repaso SRS'
            }
            onClick={() => onCreateFlashcard(entry)}
            className={cn(
              'gap-1 px-2 text-[11px]',
              hasFlashcard
                ? 'text-accent-brand hover:bg-accent-brand/10 hover:text-accent-brand'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Layers className="size-3" />
            <span className="hidden sm:inline">{hasFlashcard ? 'En repaso' : 'Flashcard'}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Copiar subrayado como Markdown"
            title="Copiar como Markdown"
            onClick={() => onCopy(entry)}
            className="text-muted-foreground hover:text-foreground"
          >
            {isCopied ? (
              <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="size-3.5" />
            )}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Editar subrayado"
            title="Editar cita o nota"
            onClick={() => onEdit(entry.id)}
            className="text-muted-foreground hover:text-foreground"
          >
            <Pencil className="size-3.5" />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Eliminar subrayado"
            title="Eliminar subrayado"
            onClick={() => onDelete(entry)}
            className="text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </footer>
    </article>
  );
});

export function HighlightsView({
  onOpenItem,
  onOpenInReader,
  scrollContainerRef,
}: HighlightsViewProps) {
  const [searchText, setSearchText] = useState('');
  const debouncedQuery = useDebouncedValue(searchText, 150);
  const trimmedQuery = debouncedQuery.trim();
  const isFtsActive = trimmedQuery.length > 0;

  const [colorFilter, setColorFilter] = useState<HighlightColor | 'all'>('all');
  const [itemFilter, setItemFilter] = useState<string>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [highlightToDelete, setHighlightToDelete] = useState<HighlightWithItem | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [flashcardSource, setFlashcardSource] = useState<FlashcardHighlightSource | null>(null);

  const allHighlightsQuery = useHighlightsList(!isFtsActive);
  const ftsHighlightsQuery = useSearchHighlightsFts(trimmedQuery, isFtsActive, {
    color: colorFilter,
    itemId: itemFilter,
    limit: 200,
  });
  const { idSet: flashcardHighlightIds } = useFlashcardHighlightIds(true);
  const updateHighlight = useUpdateHighlight();
  const deleteHighlight = useDeleteHighlight();
  const {
    compileToNote,
    isPending: isCompilingNote,
    error: compileNoteError,
  } = useCompileHighlightsToNote();
  const navigate = useNavigationStore((s) => s.navigate);
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const lastLoadedHighlightsRef = useRef<HighlightWithItem[]>(EMPTY_HIGHLIGHTS);
  if (allHighlightsQuery.data) {
    lastLoadedHighlightsRef.current = allHighlightsQuery.data;
  }
  const allHighlights = isFtsActive
    ? lastLoadedHighlightsRef.current
    : (allHighlightsQuery.data ?? EMPTY_HIGHLIGHTS);

  const resourceOptions = useMemo(() => {
    const byId = new Map<string, { id: string; title: string }>();
    for (const h of allHighlights) {
      if (!byId.has(h.item_id)) {
        byId.set(h.item_id, { id: h.item_id, title: h.item_title });
      }
    }
    return Array.from(byId.values()).toSorted((a, b) =>
      RESOURCE_TITLE_COLLATOR.compare(a.title, b.title),
    );
  }, [allHighlights]);

  const activeSourceList = isFtsActive
    ? (ftsHighlightsQuery.data ?? EMPTY_HIGHLIGHTS)
    : allHighlights;

  const filteredHighlights = useMemo(() => {
    return activeSourceList.filter((entry) => {
      if (colorFilter !== 'all' && entry.color !== colorFilter) {
        return false;
      }
      if (itemFilter !== 'all' && entry.item_id !== itemFilter) {
        return false;
      }
      return true;
    });
  }, [activeSourceList, colorFilter, itemFilter]);

  const selectedBookHighlights = useMemo(() => {
    if (itemFilter === 'all') return [];
    return allHighlights.filter((entry) => entry.item_id === itemFilter);
  }, [allHighlights, itemFilter]);

  const hasActiveFilters =
    searchText.trim().length > 0 || colorFilter !== 'all' || itemFilter !== 'all';

  function resetFilters() {
    setSearchText('');
    setColorFilter('all');
    setItemFilter('all');
  }

  const handleCopyMarkdown = useCallback((entry: HighlightWithItem) => {
    const markdown = formatHighlightAsMarkdown({
      quote: entry.quote_text,
      note: entry.note_markdown,
      title: entry.item_title,
      author: entry.item_author,
      pageNumber: entry.page_number,
    });

    void navigator.clipboard
      .writeText(markdown)
      .then(() => {
        setCopiedId(entry.id);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedId(null);
          copyTimerRef.current = null;
        }, 1600);
      })
      .catch(() => {
        // Silenciar si el portapapeles no está disponible.
      });
  }, []);

  const handleStartEdit = useCallback((id: string) => {
    setEditingId(id);
  }, []);

  const handleRequestDelete = useCallback((entry: HighlightWithItem) => {
    setHighlightToDelete(entry);
  }, []);

  const handleCreateFlashcard = useCallback((entry: HighlightWithItem) => {
    setFlashcardSource({
      id: entry.id,
      item_id: entry.item_id,
      quote_text: entry.quote_text,
      note_markdown: entry.note_markdown,
      page_number: entry.page_number,
      color: entry.color,
      item_title: entry.item_title,
      item_author: entry.item_author,
      item_file_format: entry.item_file_format,
    });
  }, []);

  if (!isFtsActive && allHighlightsQuery.isLoading) {
    return HIGHLIGHTS_LOADING_SKELETON;
  }

  if (!isFtsActive && allHighlights.length === 0) {
    return (
      <div className="px-6 py-16">
        <EmptyState
          icon={<Highlighter className="size-5" />}
          title="Sin subrayados guardados"
          description="Abre cualquier documento PDF de tu biblioteca en el visor integrado y selecciona un fragmento para guardar citas, subrayados de color y notas en Markdown."
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-7">
      <section
        aria-label="Filtros y búsqueda de subrayados"
        className="space-y-3 rounded-xl border border-border bg-card/80 p-4"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              maxLength={256}
              aria-label="Buscar subrayados y notas con FTS5"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Buscar citas o notas Markdown (FTS5)..."
              className="h-9 pr-8 pl-8.5 text-xs"
            />
            {searchText ? (
              <button
                type="button"
                aria-label="Limpiar búsqueda"
                onClick={() => setSearchText('')}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>

          <select
            aria-label="Filtrar por recurso"
            value={itemFilter}
            onChange={(e) => setItemFilter(e.target.value)}
            className="h-9 max-w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 sm:w-56"
          >
            <option value="all">Todos los recursos ({resourceOptions.length})</option>
            {resourceOptions.map((res) => (
              <option key={res.id} value={res.id}>
                {res.title}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label="Filtrar por color"
            className="flex flex-wrap items-center gap-1.5"
          >
            <button
              type="button"
              aria-pressed={colorFilter === 'all'}
              onClick={() => setColorFilter('all')}
              className={cn(
                'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                colorFilter === 'all'
                  ? 'border-foreground/40 bg-secondary text-foreground'
                  : 'border-border bg-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              Todos
            </button>

            {HIGHLIGHT_COLORS.map((color) => {
              const active = colorFilter === color;
              return (
                <button
                  key={color}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setColorFilter((prev) => (prev === color ? 'all' : color))}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                    active
                      ? HIGHLIGHT_SOFT_BG_CLASS[color]
                      : 'border-border bg-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn('size-2 rounded-full', HIGHLIGHT_DOT_CLASS[color])}
                  />
                  <span>{HIGHLIGHT_COLOR_LABELS[color]}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            {isFtsActive && ftsHighlightsQuery.isFetching ? (
              <span className="font-mono text-[11px] text-muted-foreground">Buscando...</span>
            ) : null}
            <Badge
              variant="secondary"
              className="h-5 rounded-md px-2 font-mono text-[11px] font-normal tabular-nums text-muted-foreground"
            >
              {filteredHighlights.length}{' '}
              {filteredHighlights.length === 1 ? 'resultado' : 'resultados'}
            </Badge>
            {itemFilter !== 'all' && selectedBookHighlights.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={isCompilingNote}
                title={`Crear nota nueva con los ${selectedBookHighlights.length} subrayados ordenados de este libro`}
                onClick={() => {
                  const first = selectedBookHighlights[0];
                  if (!first) return;
                  const targetItemId = first.item_id;
                  const targetTitle = first.item_title;
                  const targetAuthor = first.item_author;
                  void (async () => {
                    const freshHighlights = await listHighlightsByItem(targetItemId).catch(
                      () => null,
                    );
                    const toCompile: HighlightWithItem[] =
                      freshHighlights && freshHighlights.length > 0
                        ? freshHighlights.map((h) => ({
                            ...h,
                            item_title: targetTitle,
                            item_author: targetAuthor,
                            item_type: first.item_type,
                            item_file_format: first.item_file_format,
                            item_file_path: first.item_file_path,
                          }))
                        : selectedBookHighlights;
                    if (freshHighlights && freshHighlights.length === 0) {
                      return;
                    }
                    await compileToNote({
                      itemId: targetItemId,
                      title: targetTitle,
                      author: targetAuthor,
                      highlights: toCompile,
                    });
                  })();
                }}
                className="h-6 gap-1 px-2 text-[11px]"
              >
                {isCompilingNote ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <FileText className="size-3 text-accent-brand" />
                )}
                <span>Compilar en nota</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => navigate('review')}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <Brain className="size-3 text-accent-brand" />
              <span>Ir a Repaso</span>
            </Button>
          </div>
        </div>
        {compileNoteError ? (
          <p role="alert" className="text-xs text-destructive">
            {compileNoteError}
          </p>
        ) : null}
      </section>

      {filteredHighlights.length === 0 ? (
        <div className="py-10">
          <EmptyState
            icon={<Highlighter className="size-5" />}
            title="No hay subrayados que coincidan"
            description="Prueba con otros términos en el buscador FTS5 o limpia los filtros de color y recurso."
            actions={
              hasActiveFilters ? (
                <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
                  Limpiar filtros
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <VirtualizedHighlightsList
          entries={filteredHighlights}
          editingId={editingId}
          copiedId={copiedId}
          flashcardHighlightIds={flashcardHighlightIds}
          updatePending={updateHighlight.isPending}
          scrollContainerRef={scrollContainerRef}
          listContainerRef={listContainerRef}
          onSaveEdit={async (entry, values) => {
            await updateHighlight.mutateAsync({
              id: entry.id,
              itemId: entry.item_id,
              patch: {
                quote_text: values.quote_text,
                note_markdown: values.note_markdown,
                color: values.color,
                page_number: values.page_number,
              },
            });
            setEditingId(null);
          }}
          onCancelEdit={() => setEditingId(null)}
          onOpenItem={onOpenItem}
          onOpenInReader={onOpenInReader}
          onCopy={handleCopyMarkdown}
          onCreateFlashcard={handleCreateFlashcard}
          onEdit={handleStartEdit}
          onDelete={handleRequestDelete}
        />
      )}

      <ConfirmDialog
        open={Boolean(highlightToDelete)}
        onOpenChange={(open) => {
          if (!open && !deleteHighlight.isPending) {
            setHighlightToDelete(null);
            setDeleteError(null);
          }
        }}
        title="Eliminar subrayado"
        description="Esta cita y su nota asociada se eliminarán permanentemente."
        errorMessage={deleteError}
        isPending={deleteHighlight.isPending}
        onConfirm={async () => {
          if (!highlightToDelete) return;
          setDeleteError(null);
          try {
            await deleteHighlight.mutateAsync(highlightToDelete.id);
            setHighlightToDelete(null);
          } catch (err) {
            setDeleteError(
              err instanceof Error ? err.message : 'No se pudo eliminar el subrayado.',
            );
          }
        }}
      />

      {flashcardSource ? (
        <Suspense fallback={null}>
          <LazyFlashcardEditorDialog
            open
            onOpenChange={(open) => {
              if (!open) setFlashcardSource(null);
            }}
            sourceHighlight={flashcardSource}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

const HIGHLIGHT_ROW_GAP_PX = 16;

function VirtualizedHighlightsList({
  entries,
  editingId,
  copiedId,
  flashcardHighlightIds,
  updatePending,
  scrollContainerRef,
  listContainerRef,
  onSaveEdit,
  onCancelEdit,
  onOpenItem,
  onOpenInReader,
  onCopy,
  onCreateFlashcard,
  onEdit,
  onDelete,
}: {
  entries: HighlightWithItem[];
  editingId: string | null;
  copiedId: string | null;
  flashcardHighlightIds: ReadonlySet<string>;
  updatePending: boolean;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  listContainerRef: RefObject<HTMLDivElement | null>;
  onSaveEdit: (
    entry: HighlightWithItem,
    values: {
      quote_text: string;
      note_markdown: string;
      color: HighlightColor;
      page_number: number | null;
    },
  ) => Promise<void>;
  onCancelEdit: () => void;
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number) => void;
  onCopy: (entry: HighlightWithItem) => void;
  onCreateFlashcard: (entry: HighlightWithItem) => void;
  onEdit: (id: string) => void;
  onDelete: (entry: HighlightWithItem) => void;
}) {
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () =>
      scrollContainerRef?.current ??
      (listContainerRef.current?.closest('.overflow-y-auto') as HTMLElement | null) ??
      null,
    getItemKey: (index) => entries[index]?.id ?? index,
    estimateSize: () => 185,
    overscan: 5,
  });

  const virtualRows = virtualizer.getVirtualItems();

  return (
    <div
      ref={listContainerRef}
      style={{
        height: `${virtualizer.getTotalSize()}px`,
        width: '100%',
        position: 'relative',
      }}
    >
      {virtualRows.map((virtualRow) => {
        const entry = entries[virtualRow.index];
        if (!entry) return null;

        return (
          <div
            key={entry.id}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${virtualRow.start}px)`,
              paddingBottom:
                virtualRow.index < entries.length - 1 ? `${HIGHLIGHT_ROW_GAP_PX}px` : undefined,
            }}
          >
            {editingId === entry.id ? (
              <HighlightEditorForm
                initialQuote={entry.quote_text}
                initialNote={entry.note_markdown}
                initialColor={entry.color}
                initialPageNumber={entry.page_number}
                submitLabel="Guardar cambios"
                isPending={updatePending}
                onSubmit={(values) => onSaveEdit(entry, values)}
                onCancel={onCancelEdit}
              />
            ) : (
              <HighlightItemCard
                entry={entry}
                isCopied={copiedId === entry.id}
                hasFlashcard={flashcardHighlightIds.has(entry.id)}
                onOpenItem={onOpenItem}
                onOpenInReader={onOpenInReader}
                onCopy={onCopy}
                onCreateFlashcard={onCreateFlashcard}
                onEdit={onEdit}
                onDelete={onDelete}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
