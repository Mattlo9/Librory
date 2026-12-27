import {
  Check,
  Copy,
  FileText,
  Highlighter,
  Layers,
  Loader2,
  Pencil,
  Plus,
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
} from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { MarkdownPreview } from '@/components/ui/markdown-preview';
import { ScrollArea } from '@/components/ui/scroll-area';
import { HighlightEditorForm } from '@/features/highlights/components/HighlightEditorForm';
import type { FlashcardHighlightSource } from '@/features/flashcards/components/FlashcardEditorDialog';
import { useFlashcardHighlightIds } from '@/features/flashcards/hooks/useFlashcards';

const LazyFlashcardEditorDialog = lazy(() =>
  import('@/features/flashcards/components/FlashcardEditorDialog').then(
    (m) => ({
      default: m.FlashcardEditorDialog,
    }),
  ),
);
import {
  useCreateHighlight,
  useDeleteHighlight,
  useUpdateHighlight,
} from '@/features/highlights/hooks/useHighlights';
import { useCompileHighlightsToNote } from '@/features/notes/hooks/useCompileHighlightsToNote';
import {
  formatHighlightAsMarkdown,
  HIGHLIGHT_BORDER_CLASS,
} from '@/lib/highlights';
import { cn } from '@/lib/utils';
import type { Highlight, HighlightColor } from '@/types/domain';

let nextHighlightDraftId = 1;

export function createHighlightDraftId(): number {
  return nextHighlightDraftId++;
}

export interface ReaderHighlightDraft {
  id: number;
  quote_text: string;
  color: HighlightColor;
  page_number: number;
  location_cfi?: string | null;
  fromSelection?: boolean;
}

interface ReaderHighlightsPanelProps {
  itemId: string;
  itemTitle: string;
  itemAuthor: string;
  currentPage: number;
  numPages: number;
  unitLabel?: string;
  highlights: Highlight[];
  draft: ReaderHighlightDraft | null;
  onDraftChange: (draft: ReaderHighlightDraft | null) => void;
  onHighlightCreated?: (
    color: HighlightColor,
    fromSelection: boolean,
  ) => void | Promise<void>;
  onJumpToPage: (page: number) => void;
  onJumpToHighlight?: (entry: Highlight) => void;
  onClose: () => void;
  embedded?: boolean;
  isActive?: boolean;
}

interface ReaderHighlightCardProps {
  entry: Highlight;
  unitLabel: string;
  isCurrentPage: boolean;
  isCopied: boolean;
  hasFlashcard: boolean;
  onJumpToPage: (page: number) => void;
  onJumpToHighlight?: (entry: Highlight) => void;
  onCopy: (entry: Highlight) => void;
  onCreateFlashcard: (entry: Highlight) => void;
  onEdit: (id: string) => void;
  onDelete: (entry: Highlight) => void;
}

const ReaderHighlightCard = memo(function ReaderHighlightCard({
  entry,
  unitLabel,
  isCurrentPage,
  isCopied,
  hasFlashcard,
  onJumpToPage,
  onJumpToHighlight,
  onCopy,
  onCreateFlashcard,
  onEdit,
  onDelete,
}: ReaderHighlightCardProps) {
  return (
    <article
      className={cn(
        'rounded-xl border border-border border-l-2 bg-background/60 p-3.5 transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_140px] hover:border-border/90',
        HIGHLIGHT_BORDER_CLASS[entry.color],
      )}
    >
      <blockquote className="font-serif text-[14.5px] leading-relaxed text-foreground">
        &ldquo;{entry.quote_text}&rdquo;
      </blockquote>

      {entry.note_markdown ? (
        <div className="mt-2.5 border-t border-border/60 pt-2.5">
          <MarkdownPreview content={entry.note_markdown} />
        </div>
      ) : null}

      <footer className="mt-3 flex items-center justify-between gap-2">
        {entry.page_number ? (
          <button
            type="button"
            onClick={() =>
              onJumpToHighlight
                ? onJumpToHighlight(entry)
                : onJumpToPage(entry.page_number!)
            }
            className={cn(
              'rounded-md border px-2 py-0.5 font-mono text-[10.5px] tabular-nums transition-colors',
              isCurrentPage
                ? 'border-accent-brand/50 bg-accent-brand/15 text-accent-brand'
                : 'border-border bg-secondary/50 text-muted-foreground hover:text-foreground',
            )}
          >
            {unitLabel} {entry.page_number}
          </button>
        ) : (
          <span className="font-mono text-[10.5px] text-muted-foreground/70">
            Nota general
          </span>
        )}

        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={
              hasFlashcard
                ? 'Crear otra flashcard desde este subrayado'
                : 'Convertir subrayado en flashcard'
            }
            title={
              hasFlashcard
                ? 'En repaso SRS (crear otra tarjeta)'
                : 'Crear flashcard SRS'
            }
            onClick={() => onCreateFlashcard(entry)}
            className={cn(
              hasFlashcard
                ? 'text-accent-brand hover:bg-accent-brand/10 hover:text-accent-brand'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Layers className="size-3" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Copiar como Markdown"
            title="Copiar como Markdown"
            onClick={() => onCopy(entry)}
            className="text-muted-foreground hover:text-foreground"
          >
            {isCopied ? (
              <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="size-3" />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Editar subrayado"
            title="Editar subrayado"
            onClick={() => onEdit(entry.id)}
            className="text-muted-foreground hover:text-foreground"
          >
            <Pencil className="size-3" />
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
            <Trash2 className="size-3" />
          </Button>
        </div>
      </footer>
    </article>
  );
});

export function ReaderHighlightsPanel({
  itemId,
  itemTitle,
  itemAuthor,
  currentPage,
  numPages,
  unitLabel = 'pág.',
  highlights,
  draft,
  onDraftChange,
  onHighlightCreated,
  onJumpToPage,
  onJumpToHighlight,
  onClose,
  embedded = false,
  isActive = true,
}: ReaderHighlightsPanelProps) {
  const createHighlight = useCreateHighlight();
  const updateHighlight = useUpdateHighlight();
  const deleteHighlight = useDeleteHighlight();
  const { idSet: flashcardHighlightIds } = useFlashcardHighlightIds(isActive);
  const {
    compileToNote,
    isPending: isCompilingNote,
    error: compileNoteError,
  } = useCompileHighlightsToNote();

  const [scope, setScope] = useState<'all' | 'page'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [highlightToDelete, setHighlightToDelete] = useState<Highlight | null>(
    null,
  );
  const [flashcardSource, setFlashcardSource] =
    useState<FlashcardHighlightSource | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const metaRef = useRef({ itemTitle, itemAuthor });

  useEffect(() => {
    metaRef.current = { itemTitle, itemAuthor };
  }, [itemTitle, itemAuthor]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const { currentPageCount, visibleHighlights } = useMemo(() => {
    let pageCount = 0;
    const pageMatches: Highlight[] = [];
    for (const h of highlights) {
      if (h.page_number === currentPage) {
        pageCount += 1;
        if (scope === 'page') {
          pageMatches.push(h);
        }
      }
    }
    return {
      currentPageCount: pageCount,
      visibleHighlights: scope === 'page' ? pageMatches : highlights,
    };
  }, [highlights, scope, currentPage]);

  const handleCopyMarkdown = useCallback((entry: Highlight) => {
    const markdown = formatHighlightAsMarkdown({
      quote: entry.quote_text,
      note: entry.note_markdown,
      title: metaRef.current.itemTitle,
      author: metaRef.current.itemAuthor,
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
        }, 1500);
      })
      .catch(() => {
        // Silenciar si el portapapeles no está disponible en el entorno actual.
      });
  }, []);

  const handleStartEdit = useCallback(
    (id: string) => {
      onDraftChange(null);
      setEditingId(id);
    },
    [onDraftChange],
  );

  const handleRequestDelete = useCallback((entry: Highlight) => {
    setHighlightToDelete(entry);
  }, []);

  const handleCreateFlashcard = useCallback(
    (entry: Highlight) => {
      setFlashcardSource({
        id: entry.id,
        item_id: itemId,
        quote_text: entry.quote_text,
        note_markdown: entry.note_markdown,
        page_number: entry.page_number,
        color: entry.color,
        item_title: metaRef.current.itemTitle,
        item_author: metaRef.current.itemAuthor,
        item_file_format: unitLabel === 'cap.' ? 'epub' : 'pdf',
      });
    },
    [itemId, unitLabel],
  );

  const openNewDraft = () => {
    setEditingId(null);
    onDraftChange({
      id: createHighlightDraftId(),
      quote_text: '',
      color: 'amber',
      page_number: currentPage,
    });
  };

  const content = (
    <>
      {embedded ? (
        <div className="flex items-center gap-2 border-b border-border/70 px-3.5 py-2">
          <div
            role="tablist"
            aria-label="Filtrar subrayados del documento"
            className="grid min-w-0 flex-1 grid-cols-2 rounded-lg border border-border bg-background/60 p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'all'}
              onClick={() => setScope('all')}
              className={cn(
                'truncate rounded-md px-1.5 py-1 text-xs font-medium transition-colors',
                scope === 'all'
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              Todo el libro ({highlights.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'page'}
              onClick={() => setScope('page')}
              className={cn(
                'truncate rounded-md px-1.5 py-1 text-xs font-medium transition-colors',
                scope === 'page'
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {unitLabel === 'cap.'
                ? `Cap. ${currentPage}`
                : `Pág. ${currentPage}`}{' '}
              ({currentPageCount})
            </button>
          </div>

          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={openNewDraft}
            className="shrink-0"
          >
            <Plus className="size-3" />
            Nuevo
          </Button>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <Highlighter className="size-4 text-accent-brand" />
              <h2 className="text-sm font-semibold tracking-tight text-foreground">
                Subrayados
              </h2>
              <Badge
                variant="secondary"
                className="h-5 rounded-md px-1.5 font-mono text-[10.5px] font-normal tabular-nums"
              >
                {highlights.length}
              </Badge>
            </div>

            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={openNewDraft}
              >
                <Plus className="size-3" />
                Nuevo
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Cerrar panel de subrayados"
                onClick={onClose}
              >
                <X className="size-3.5" />
              </Button>
            </div>
          </div>

          <div className="border-b border-border/70 px-4 py-2">
            <div
              role="tablist"
              aria-label="Filtrar subrayados del documento"
              className="grid grid-cols-2 rounded-lg border border-border bg-background/60 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'all'}
                onClick={() => setScope('all')}
                className={cn(
                  'rounded-md py-1 text-xs font-medium transition-colors',
                  scope === 'all'
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                Todo el libro ({highlights.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'page'}
                onClick={() => setScope('page')}
                className={cn(
                  'rounded-md py-1 text-xs font-medium transition-colors',
                  scope === 'page'
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {unitLabel === 'cap.'
                  ? `Cap. ${currentPage}`
                  : `Pág. ${currentPage}`}{' '}
                ({currentPageCount})
              </button>
            </div>
          </div>
        </>
      )}

      {highlights.length > 0 ? (
        <div className="border-b border-border/60 bg-secondary/25 px-4 py-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isCompilingNote}
            onClick={() => {
              void compileToNote({
                itemId,
                title: itemTitle,
                author: itemAuthor,
                highlights,
              });
            }}
            className="w-full justify-center gap-1.5 text-[11px]"
          >
            {isCompilingNote ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <FileText className="size-3 text-accent-brand" />
            )}
            <span>Compilar en nota ({highlights.length})</span>
          </Button>
          {compileNoteError ? (
            <p role="alert" className="mt-1 text-[11px] text-destructive">
              {compileNoteError}
            </p>
          ) : null}
        </div>
      ) : null}

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-3 p-4">
          {draft ? (
            <HighlightEditorForm
              key={`draft-${draft.id}`}
              initialQuote={draft.quote_text}
              initialColor={draft.color}
              initialPageNumber={draft.page_number}
              maxPage={numPages > 0 ? numPages : undefined}
              submitLabel="Crear subrayado"
              isPending={createHighlight.isPending}
              onSubmit={async (values) => {
                await createHighlight.mutateAsync({
                  item_id: itemId,
                  quote_text: values.quote_text,
                  note_markdown: values.note_markdown,
                  color: values.color,
                  page_number: values.page_number,
                  location_cfi: draft.location_cfi ?? null,
                });
                if (onHighlightCreated) {
                  await onHighlightCreated(
                    values.color,
                    Boolean(draft.fromSelection),
                  );
                }
                onDraftChange(null);
              }}
              onCancel={() => onDraftChange(null)}
            />
          ) : null}

          {visibleHighlights.length === 0 && !draft ? (
            <div className="rounded-xl border border-dashed border-border bg-background/40 px-4 py-8 text-center">
              <p className="text-xs font-medium text-foreground">
                {scope === 'page'
                  ? unitLabel === 'cap.'
                    ? `Sin subrayados en el capítulo ${currentPage}`
                    : `Sin subrayados en la página ${currentPage}`
                  : 'Sin subrayados en este documento'}
              </p>
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                Selecciona cualquier fragmento del texto para subrayarlo o pulsa
                &ldquo;Nuevo&rdquo; para anotar manualmente.
              </p>
            </div>
          ) : null}

          {visibleHighlights.map((entry) => {
            if (editingId === entry.id) {
              return (
                <HighlightEditorForm
                  key={`edit-${entry.id}`}
                  initialQuote={entry.quote_text}
                  initialNote={entry.note_markdown}
                  initialColor={entry.color}
                  initialPageNumber={entry.page_number}
                  maxPage={numPages > 0 ? numPages : undefined}
                  submitLabel="Guardar cambios"
                  isPending={updateHighlight.isPending}
                  onSubmit={async (values) => {
                    await updateHighlight.mutateAsync({
                      id: entry.id,
                      itemId,
                      patch: {
                        quote_text: values.quote_text,
                        note_markdown: values.note_markdown,
                        color: values.color,
                        page_number: values.page_number,
                      },
                    });
                    setEditingId(null);
                  }}
                  onCancel={() => setEditingId(null)}
                />
              );
            }

            return (
              <ReaderHighlightCard
                key={entry.id}
                entry={entry}
                unitLabel={unitLabel}
                isCurrentPage={entry.page_number === currentPage}
                isCopied={copiedId === entry.id}
                hasFlashcard={flashcardHighlightIds.has(entry.id)}
                onJumpToPage={onJumpToPage}
                onJumpToHighlight={onJumpToHighlight}
                onCopy={handleCopyMarkdown}
                onCreateFlashcard={handleCreateFlashcard}
                onEdit={handleStartEdit}
                onDelete={handleRequestDelete}
              />
            );
          })}
        </div>
      </ScrollArea>

      <ConfirmDialog
        open={Boolean(highlightToDelete)}
        onOpenChange={(open) => {
          if (!open) setHighlightToDelete(null);
        }}
        title="Eliminar subrayado"
        description="Esta cita y su nota asociada se eliminarán permanentemente."
        isPending={deleteHighlight.isPending}
        onConfirm={async () => {
          if (!highlightToDelete) return;
          await deleteHighlight.mutateAsync(highlightToDelete.id);
          setHighlightToDelete(null);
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
    </>
  );

  if (embedded) {
    return <div className="flex min-h-0 flex-1 flex-col">{content}</div>;
  }

  return (
    <aside
      aria-label="Subrayados y notas del documento"
      className="flex h-full w-[340px] shrink-0 flex-col border-l border-border bg-card lg:w-[376px]"
    >
      {content}
    </aside>
  );
}
