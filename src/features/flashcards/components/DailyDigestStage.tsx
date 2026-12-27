import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  FileText,
  Highlighter,
  Layers,
  Plus,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Kbd } from '@/components/ui/kbd';
import { MarkdownPreview } from '@/components/ui/markdown-preview';
import { Skeleton } from '@/components/ui/skeleton';
import type { FlashcardHighlightSource } from '@/features/flashcards/components/FlashcardEditorDialog';
import {
  useCreateFlashcard,
  useFlashcardHighlightIds,
} from '@/features/flashcards/hooks/useFlashcards';
import {
  readDailyDigestState,
  selectDailyHighlightDigest,
  writeDailyDigestState,
  type DailyDigestState,
} from '@/features/flashcards/lib/dailyDigest';
import { useHighlightsList } from '@/features/highlights/hooks/useHighlights';
import {
  HIGHLIGHT_BORDER_CLASS,
  HIGHLIGHT_COLOR_LABELS,
  HIGHLIGHT_DOT_CLASS,
} from '@/lib/highlights';
import { hasOpenModalDialog, isEditableTarget } from '@/lib/dom';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { cn } from '@/lib/utils';
import { useNavigationStore } from '@/store/navigationStore';
import type { HighlightWithItem } from '@/types/domain';

interface DailyDigestStageProps {
  localDate: string;
  selectedItemIdFilter: string | null;
  onCreateCardFromHighlight: (source: FlashcardHighlightSource) => void;
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number) => void;
}

const EMPTY_HIGHLIGHTS: HighlightWithItem[] = [];

export const DailyDigestStage = memo(function DailyDigestStage({
  localDate,
  selectedItemIdFilter,
  onCreateCardFromHighlight,
  onOpenItem,
  onOpenInReader,
}: DailyDigestStageProps) {
  const highlightsQuery = useHighlightsList(true);
  const { idSet: convertedIds, isLoading: convertedIdsLoading } =
    useFlashcardHighlightIds(true);
  const createFlashcard = useCreateFlashcard();

  const [digestState, setDigestState] = useState<DailyDigestState>(() =>
    readDailyDigestState(localDate),
  );
  const [snapshot, setSnapshot] = useState<{
    key: string;
    ids: string[];
  } | null>(null);
  const [quickAddError, setQuickAddError] = useState<string | null>(null);

  const allHighlights = highlightsQuery.data ?? EMPTY_HIGHLIGHTS;
  const scopedHighlights = useMemo(() => {
    if (!selectedItemIdFilter) return allHighlights;
    return allHighlights.filter((h) => h.item_id === selectedItemIdFilter);
  }, [allHighlights, selectedItemIdFilter]);

  const snapshotKey = `${localDate}:${digestState.dailySize}:${selectedItemIdFilter ?? 'all'}`;

  const activeReviewedIds = useMemo(
    () => (digestState.date === localDate ? digestState.reviewedIds : []),
    [digestState.date, digestState.reviewedIds, localDate],
  );

  useEffect(() => {
    if (highlightsQuery.isLoading || convertedIdsLoading) return;
    setSnapshot((prev) => {
      if (prev && prev.key === snapshotKey) {
        const existingSet = new Set(scopedHighlights.map((h) => h.id));
        const filtered = prev.ids.filter((id) => existingSet.has(id));
        if (filtered.length > 0 || scopedHighlights.length === 0) {
          return filtered.length === prev.ids.length
            ? prev
            : { key: snapshotKey, ids: filtered };
        }
      }
      const reviewedSet = new Set(activeReviewedIds);
      const selection = selectDailyHighlightDigest(
        scopedHighlights,
        localDate,
        reviewedSet,
        convertedIds,
        digestState.dailySize,
      );
      return {
        key: snapshotKey,
        ids: selection.items.map((h) => h.id),
      };
    });
  }, [
    highlightsQuery.isLoading,
    convertedIdsLoading,
    scopedHighlights,
    snapshotKey,
    localDate,
    digestState.dailySize,
    activeReviewedIds,
    convertedIds,
  ]);

  const highlightById = useMemo(
    () => new Map(scopedHighlights.map((h) => [h.id, h])),
    [scopedHighlights],
  );

  const digestItems = useMemo(() => {
    if (!snapshot || snapshot.key !== snapshotKey) return [];
    const out: HighlightWithItem[] = [];
    for (const id of snapshot.ids) {
      const h = highlightById.get(id);
      if (h) out.push(h);
    }
    return out;
  }, [snapshot, snapshotKey, highlightById]);

  const reviewedSet = useMemo(
    () => new Set(activeReviewedIds),
    [activeReviewedIds],
  );

  const pendingItems = useMemo(
    () => digestItems.filter((item) => !reviewedSet.has(item.id)),
    [digestItems, reviewedSet],
  );

  const currentHighlight = pendingItems[0] ?? null;

  const updateDigestState = useCallback(
    (updater: (prev: DailyDigestState) => DailyDigestState) => {
      setDigestState((prev) => {
        const base =
          prev.date === localDate
            ? prev
            : { date: localDate, reviewedIds: [], dailySize: prev.dailySize };
        const next = updater(base);
        writeDailyDigestState(next);
        return next;
      });
    },
    [localDate],
  );

  const markReviewedAndAdvance = useCallback(
    (highlightId: string) => {
      setQuickAddError(null);
      updateDigestState((prev) => {
        if (prev.reviewedIds.includes(highlightId)) return prev;
        return {
          ...prev,
          reviewedIds: [...prev.reviewedIds, highlightId],
        };
      });
    },
    [updateDigestState],
  );

  const handleChangeDailySize = useCallback(
    (size: 5 | 10) => {
      setSnapshot(null);
      updateDigestState((prev) => ({
        ...prev,
        dailySize: size,
      }));
    },
    [updateDigestState],
  );

  const handleResetToday = useCallback(() => {
    setQuickAddError(null);
    updateDigestState((prev) => ({
      ...prev,
      reviewedIds: [],
    }));
  }, [updateDigestState]);

  const handleQuickAddFlashcard = useCallback(
    async (entry: HighlightWithItem) => {
      if (createFlashcard.isPending) return;
      setQuickAddError(null);
      try {
        await createFlashcard.mutateAsync({
          highlight_id: entry.id,
          item_id: entry.item_id,
          card_type: 'recall',
          front_markdown: entry.quote_text.trim(),
          back_markdown: entry.note_markdown.trim(),
          source_quote: entry.quote_text.trim(),
          page_number: entry.page_number,
          highlight_color: entry.color,
          due_date: localDate,
        });
        markReviewedAndAdvance(entry.id);
      } catch (err) {
        setQuickAddError(err instanceof Error ? err.message : String(err));
      }
    },
    [createFlashcard, localDate, markReviewedAndAdvance],
  );

  const handleConvertWithEditor = useCallback(
    (entry: HighlightWithItem) => {
      onCreateCardFromHighlight({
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
    },
    [onCreateCardFromHighlight],
  );

  const latestRef = useRef({
    currentHighlight,
    markReviewedAndAdvance,
  });

  useEffect(() => {
    latestRef.current = { currentHighlight, markReviewedAndAdvance };
  }, [currentHighlight, markReviewedAndAdvance]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const ctx = latestRef.current;
      if (!ctx.currentHighlight) return;
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return;
      }
      if (
        useNavigationStore.getState().commandPaletteOpen ||
        hasOpenModalDialog() ||
        isEditableTarget(event.target)
      ) {
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        ctx.markReviewedAndAdvance(ctx.currentHighlight.id);
      } else if (event.key === ' ') {
        if (
          event.target instanceof HTMLButtonElement ||
          event.target instanceof HTMLAnchorElement
        ) {
          return;
        }
        event.preventDefault();
        ctx.markReviewedAndAdvance(ctx.currentHighlight.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (
    highlightsQuery.isLoading ||
    convertedIdsLoading ||
    snapshot === null ||
    snapshot.key !== snapshotKey
  ) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 py-6">
        <Skeleton className="h-8 w-64 rounded-lg" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }

  if (scopedHighlights.length === 0) {
    return (
      <div className="py-10">
        <EmptyState
          icon={<Highlighter className="size-5" />}
          title="No hay subrayados para el repaso diario"
          description={
            selectedItemIdFilter
              ? 'El recurso seleccionado aún no tiene subrayados guardados.'
              : 'Subraya pasajes en tus PDFs o EPUBs y volverán aquí cada día para refrescar ideas y crear flashcards.'
          }
        />
      </div>
    );
  }

  const totalDigest = digestItems.length;
  const completedToday = totalDigest - pendingItems.length;
  const progressPct =
    totalDigest > 0 ? Math.round((completedToday / totalDigest) * 100) : 0;

  return (
    <div className="mx-auto max-w-2xl space-y-5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-accent-brand" />
            <h2 className="text-sm font-semibold tracking-tight text-foreground">
              Selección diaria de subrayados
            </h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Relee citas clave de tu biblioteca y decide cuáles pasan a tu mazo
            SRS.
          </p>
        </div>

        <div
          role="group"
          aria-label="Cantidad de subrayados diarios"
          className="inline-flex items-center rounded-lg border border-border bg-secondary/45 p-0.5"
        >
          {([5, 10] as const).map((size) => (
            <button
              key={size}
              type="button"
              aria-pressed={digestState.dailySize === size}
              onClick={() => handleChangeDailySize(size)}
              className={cn(
                'rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition-colors',
                digestState.dailySize === size
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {size} / día
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-muted-foreground">
          <span>
            {completedToday} de {totalDigest} revisados hoy
          </span>
          <span>{progressPct}%</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full w-full origin-left rounded-full bg-accent-brand transition-transform duration-300"
            style={{ transform: `scaleX(${progressPct / 100})` }}
          />
        </div>
      </div>

      {!currentHighlight ? (
        <div className="rounded-2xl border border-border bg-card p-8 text-center">
          <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="size-5" />
          </div>
          <h3 className="text-base font-semibold tracking-tight text-foreground">
            Repaso diario de subrayados completado
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Mañana rotaremos automáticamente una nueva selección de tu
            biblioteca.
          </p>
          <div className="mt-5 flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleResetToday}
            >
              <RotateCcw className="size-3.5" />
              Volver a recorrer los de hoy
            </Button>
          </div>
        </div>
      ) : (
        <article
          className={cn(
            'rounded-2xl border border-border border-l-4 bg-card shadow-xs',
            HIGHLIGHT_BORDER_CLASS[currentHighlight.color],
          )}
        >
          <header className="flex items-center justify-between gap-2 border-b border-border/70 px-6 py-3">
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className={cn(
                  'size-2 rounded-full',
                  HIGHLIGHT_DOT_CLASS[currentHighlight.color],
                )}
              />
              <span className="text-xs font-medium text-muted-foreground">
                {HIGHLIGHT_COLOR_LABELS[currentHighlight.color]}
              </span>
              {convertedIds.has(currentHighlight.id) ? (
                <Badge
                  variant="secondary"
                  className="h-5 gap-1 rounded px-1.5 text-[10.5px] font-medium text-accent-brand"
                >
                  <Check className="size-3" />
                  Ya en tu mazo
                </Badge>
              ) : null}
            </div>

            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {completedToday + 1} / {totalDigest}
            </span>
          </header>

          <div className="space-y-4 px-6 py-7">
            <blockquote className="font-serif text-[20px] leading-relaxed text-foreground">
              &ldquo;{currentHighlight.quote_text}&rdquo;
            </blockquote>

            {currentHighlight.note_markdown ? (
              <div className="border-t border-border/70 pt-4">
                <MarkdownPreview
                  content={currentHighlight.note_markdown}
                  variant="document"
                />
              </div>
            ) : null}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 bg-secondary/25 px-6 py-3.5">
            <div className="flex min-w-0 items-center gap-2">
              {isItemReadableLocally(
                currentHighlight.item_file_path,
                currentHighlight.item_file_format,
              ) ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenInReader(
                        currentHighlight.item_id,
                        currentHighlight.page_number ?? undefined,
                      )
                    }
                    className="inline-flex min-w-0 items-center gap-1.5 truncate text-xs font-medium text-muted-foreground transition-colors hover:text-accent-brand"
                  >
                    <BookOpen className="size-3.5 shrink-0 text-accent-brand" />
                    <span className="truncate">
                      {currentHighlight.item_title}
                    </span>
                    {currentHighlight.page_number ? (
                      <span className="shrink-0 font-mono text-[11px]">
                        {currentHighlight.item_file_format === 'epub'
                          ? 'cap.'
                          : 'pág.'}{' '}
                        {currentHighlight.page_number}
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenItem(currentHighlight.item_id)}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-border/70 px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <FileText className="size-2.5" />
                    <span>Ficha</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenItem(currentHighlight.item_id)}
                  className="inline-flex min-w-0 items-center gap-1.5 truncate text-xs font-medium text-muted-foreground transition-colors hover:text-accent-brand"
                >
                  <FileText className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {currentHighlight.item_title}
                  </span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleConvertWithEditor(currentHighlight)}
              >
                <Layers className="size-3.5" />
                Crear flashcard
              </Button>

              {!convertedIds.has(currentHighlight.id) ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={createFlashcard.isPending}
                  onClick={() => void handleQuickAddFlashcard(currentHighlight)}
                  title="Añade como tarjeta de repaso de cita y avanza"
                >
                  <Plus className="size-3.5" />
                  Añadir rápido
                </Button>
              ) : null}

              <Button
                type="button"
                size="sm"
                onClick={() => markReviewedAndAdvance(currentHighlight.id)}
              >
                <span>Siguiente</span>
                <ArrowRight className="size-3.5" />
                <Kbd className="ml-0.5 hidden border border-primary-foreground/25 bg-primary-foreground/15 px-1 font-mono text-[10px] text-primary-foreground sm:inline-flex">
                  →
                </Kbd>
              </Button>
            </div>
          </footer>
        </article>
      )}

      {quickAddError ? (
        <p role="alert" className="text-center text-xs text-destructive">
          {quickAddError}
        </p>
      ) : null}
    </div>
  );
});
