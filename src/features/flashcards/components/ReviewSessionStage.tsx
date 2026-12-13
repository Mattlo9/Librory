import {
  BookOpen,
  CheckCircle2,
  Eye,
  FileText,
  Flame,
  Layers,
  PauseCircle,
  Pencil,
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
import { ClozeText } from '@/features/flashcards/components/ClozeText';
import {
  useReviewFlashcard,
  useUpdateFlashcard,
} from '@/features/flashcards/hooks/useFlashcards';
import {
  computeSm2Preview,
  formatIntervalShort,
} from '@/features/flashcards/lib/srs';
import {
  HIGHLIGHT_BORDER_CLASS,
  isItemReadableLocally,
} from '@/lib/highlights';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/store/uiStore';
import type {
  FlashcardState,
  FlashcardStatsSummary,
  FlashcardType,
  FlashcardWithItem,
  ReviewRating,
} from '@/types/domain';

interface ReviewSessionStageProps {
  localDate: string;
  dueCards: FlashcardWithItem[];
  isLoading: boolean;
  stats: FlashcardStatsSummary | undefined;
  selectedItemIdFilter: string | null;
  onEditCard: (card: FlashcardWithItem) => void;
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number) => void;
  onSwitchToDigest: () => void;
  onOpenBulkImport: () => void;
  onCreateNew: () => void;
}

const CARD_TYPE_BADGE: Record<FlashcardType, string> = {
  qa: 'Pregunta / Respuesta',
  cloze: 'Cloze',
  recall: 'Repaso de cita',
};

const CARD_STATE_BADGE: Record<FlashcardState, string> = {
  new: 'Nueva',
  learning: 'Aprendiendo',
  review: 'Repaso',
  relearning: 'Reaprendiendo',
};

const RATING_META: Array<{
  rating: ReviewRating;
  label: string;
  shortcut: string;
  className: string;
}> = [
  {
    rating: 1,
    label: 'Otra vez',
    shortcut: '1',
    className:
      'border-rose-500/30 hover:border-rose-500/60 hover:bg-rose-500/10 text-foreground',
  },
  {
    rating: 2,
    label: 'Difícil',
    shortcut: '2',
    className:
      'border-amber-500/30 hover:border-amber-500/60 hover:bg-amber-500/10 text-foreground',
  },
  {
    rating: 3,
    label: 'Bien',
    shortcut: '3',
    className:
      'border-accent-brand/45 bg-accent-brand/10 hover:border-accent-brand hover:bg-accent-brand/18 text-foreground',
  },
  {
    rating: 4,
    label: 'Fácil',
    shortcut: '4',
    className:
      'border-emerald-500/30 hover:border-emerald-500/60 hover:bg-emerald-500/10 text-foreground',
  },
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

interface SessionState {
  scopeKey: string;
  initialized: boolean;
  queue: FlashcardWithItem[];
  requeuedIds: string[];
  completedIds: string[];
  totalRated: number;
  passedCount: number;
}

function createEmptySession(scopeKey: string): SessionState {
  return {
    scopeKey,
    initialized: false,
    queue: [],
    requeuedIds: [],
    completedIds: [],
    totalRated: 0,
    passedCount: 0,
  };
}

export const ReviewSessionStage = memo(function ReviewSessionStage({
  localDate,
  dueCards,
  isLoading,
  stats,
  selectedItemIdFilter,
  onEditCard,
  onOpenItem,
  onOpenInReader,
  onSwitchToDigest,
  onOpenBulkImport,
  onCreateNew,
}: ReviewSessionStageProps) {
  const scopeKey = `${localDate}:${selectedItemIdFilter ?? 'all'}`;
  const reviewFlashcard = useReviewFlashcard();
  const updateFlashcard = useUpdateFlashcard();

  const [session, setSession] = useState<SessionState>(() =>
    createEmptySession(scopeKey),
  );
  const [revealed, setRevealed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const cardShownAtRef = useRef<number>(Date.now());
  const actionInFlightRef = useRef(false);

  useEffect(() => {
    if (isLoading) return;
    setSession((prev) => {
      if (prev.scopeKey !== scopeKey || !prev.initialized) {
        return {
          scopeKey,
          initialized: true,
          queue: dueCards,
          requeuedIds: [],
          completedIds: [],
          totalRated: 0,
          passedCount: 0,
        };
      }

      const dueById = new Map(dueCards.map((c) => [c.id, c]));
      const completedSet = new Set(prev.completedIds);
      const inQueueIds = new Set<string>();
      const nextQueue: FlashcardWithItem[] = [];

      for (const existing of prev.queue) {
        const refreshed = dueById.get(existing.id);
        nextQueue.push(refreshed ?? existing);
        inQueueIds.add(existing.id);
      }

      for (const card of dueCards) {
        if (!inQueueIds.has(card.id) && !completedSet.has(card.id)) {
          nextQueue.push(card);
        }
      }

      return {
        ...prev,
        queue: nextQueue,
      };
    });
  }, [dueCards, isLoading, scopeKey]);

  const currentCard = session.queue[0] ?? null;
  const currentCardId = currentCard?.id ?? null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset transient card UI state when active card or scope changes.
  useEffect(() => {
    setRevealed(false);
    setActionError(null);
    cardShownAtRef.current = Date.now();
  }, [currentCardId, scopeKey]);

  const requeuedSet = useMemo(
    () => new Set(session.requeuedIds),
    [session.requeuedIds],
  );

  const ratingPreviews = useMemo(() => {
    if (!currentCard) return null;
    return {
      1: computeSm2Preview(currentCard, 1, localDate),
      2: computeSm2Preview(currentCard, 2, localDate),
      3: computeSm2Preview(currentCard, 3, localDate),
      4: computeSm2Preview(currentCard, 4, localDate),
    };
  }, [currentCard, localDate]);

  const handleRate = useCallback(
    async (rating: ReviewRating) => {
      if (
        !currentCard ||
        actionInFlightRef.current ||
        reviewFlashcard.isPending ||
        updateFlashcard.isPending
      ) {
        return;
      }
      actionInFlightRef.current = true;
      const cardId = currentCard.id;
      const elapsedMs = Math.max(
        0,
        Math.min(3_600_000, Date.now() - cardShownAtRef.current),
      );
      setActionError(null);

      try {
        const result = await reviewFlashcard.mutateAsync({
          id: cardId,
          rating,
          local_date: localDate,
          review_duration_ms: elapsedMs,
        });

        setSession((prev) => {
          const idx = prev.queue.findIndex((c) => c.id === cardId);
          if (idx < 0) return prev;
          const rest = [
            ...prev.queue.slice(0, idx),
            ...prev.queue.slice(idx + 1),
          ];
          if (rating === 1) {
            const nextRequeued = prev.requeuedIds.includes(cardId)
              ? prev.requeuedIds
              : [...prev.requeuedIds, cardId];
            return {
              ...prev,
              queue: [...rest, result.card],
              requeuedIds: nextRequeued,
              totalRated: prev.totalRated + 1,
            };
          }

          return {
            ...prev,
            queue: rest,
            completedIds: [...prev.completedIds, cardId],
            totalRated: prev.totalRated + 1,
            passedCount: prev.passedCount + 1,
          };
        });
        setRevealed(false);
        cardShownAtRef.current = Date.now();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        actionInFlightRef.current = false;
      }
    },
    [currentCard, localDate, reviewFlashcard, updateFlashcard.isPending],
  );

  const handleSuspendCurrent = useCallback(async () => {
    if (
      !currentCard ||
      actionInFlightRef.current ||
      reviewFlashcard.isPending ||
      updateFlashcard.isPending
    ) {
      return;
    }
    actionInFlightRef.current = true;
    const cardId = currentCard.id;
    setActionError(null);
    try {
      await updateFlashcard.mutateAsync({
        id: cardId,
        patch: { is_suspended: true },
      });
      setSession((prev) => {
        if (!prev.queue.some((c) => c.id === cardId)) return prev;
        return {
          ...prev,
          queue: prev.queue.filter((c) => c.id !== cardId),
          completedIds: prev.completedIds.includes(cardId)
            ? prev.completedIds
            : [...prev.completedIds, cardId],
        };
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      actionInFlightRef.current = false;
    }
  }, [currentCard, reviewFlashcard.isPending, updateFlashcard]);

  const handleRestartQueue = useCallback(() => {
    setSession({
      scopeKey,
      initialized: true,
      queue: dueCards,
      requeuedIds: [],
      completedIds: [],
      totalRated: 0,
      passedCount: 0,
    });
    setRevealed(false);
    setActionError(null);
    cardShownAtRef.current = Date.now();
  }, [dueCards, scopeKey]);

  const openCurrentSource = useCallback(
    (card: FlashcardWithItem) => {
      if (!card.item_id) return;
      const canReadLocally =
        card.item_file_path &&
        card.item_file_format &&
        isItemReadableLocally(card.item_file_path, card.item_file_format);
      if (canReadLocally) {
        onOpenInReader(card.item_id, card.page_number ?? undefined);
      } else {
        onOpenItem(card.item_id);
      }
    },
    [onOpenInReader, onOpenItem],
  );

  const latestRef = useRef({
    currentCard,
    revealed,
    isPending: reviewFlashcard.isPending || updateFlashcard.isPending,
    handleRate,
    onEditCard,
    openCurrentSource,
  });

  useEffect(() => {
    latestRef.current = {
      currentCard,
      revealed,
      isPending: reviewFlashcard.isPending || updateFlashcard.isPending,
      handleRate,
      onEditCard,
      openCurrentSource,
    };
  }, [
    currentCard,
    revealed,
    reviewFlashcard.isPending,
    updateFlashcard.isPending,
    handleRate,
    onEditCard,
    openCurrentSource,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const ctx = latestRef.current;
      if (
        event.repeat ||
        actionInFlightRef.current ||
        !ctx.currentCard ||
        ctx.isPending
      ) {
        return;
      }
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return;
      }
      if (
        useUiStore.getState().commandPaletteOpen ||
        document.querySelector('[role="dialog"], [role="alertdialog"]') ||
        isEditableTarget(event.target)
      ) {
        return;
      }

      if (!ctx.revealed && (event.key === ' ' || event.key === 'Enter')) {
        if (
          event.target instanceof HTMLButtonElement ||
          event.target instanceof HTMLAnchorElement
        ) {
          return;
        }
        event.preventDefault();
        setRevealed(true);
        return;
      }

      if (
        ctx.revealed &&
        (event.key === '1' ||
          event.key === '2' ||
          event.key === '3' ||
          event.key === '4')
      ) {
        event.preventDefault();
        void ctx.handleRate(Number(event.key) as ReviewRating);
        return;
      }

      const lower = event.key.toLowerCase();
      if (lower === 'e') {
        event.preventDefault();
        ctx.onEditCard(ctx.currentCard);
      } else if (lower === 'o' && ctx.currentCard.item_id) {
        event.preventDefault();
        ctx.openCurrentSource(ctx.currentCard);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (isLoading && !session.initialized) {
    return (
      <div
        role="status"
        aria-label="Cargando sesión de repaso"
        className="mx-auto max-w-2xl space-y-4 py-6"
      >
        <Skeleton className="h-2 w-full rounded-full" />
        <Skeleton className="h-72 w-full rounded-2xl" />
      </div>
    );
  }

  if (!currentCard) {
    if (session.totalRated > 0) {
      const accuracyPct = Math.round(
        (session.passedCount / session.totalRated) * 100,
      );
      return (
        <div className="mx-auto max-w-xl py-8">
          <div className="rounded-2xl border border-border bg-card p-8 text-center">
            <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="size-5" />
            </div>
            <h2 className="font-sans text-lg font-semibold tracking-tight text-foreground">
              Sesión completada por hoy
            </h2>
            <p className="mt-1.5 text-sm text-muted-foreground">
              Has completado todas las tarjetas pendientes en esta vista.
            </p>

            <div className="mt-6 grid grid-cols-3 gap-3 rounded-xl border border-border bg-secondary/45 p-4">
              <div>
                <p className="font-mono text-lg font-semibold tabular-nums text-foreground">
                  {session.passedCount}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Tarjetas superadas
                </p>
              </div>
              <div>
                <p className="font-mono text-lg font-semibold tabular-nums text-foreground">
                  {accuracyPct}%
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Aciertos sesión
                </p>
              </div>
              <div>
                <p className="inline-flex items-center justify-center gap-1 font-mono text-lg font-semibold tabular-nums text-foreground">
                  <Flame className="size-4 text-amber-500" />
                  {stats?.reviewStreakDays ?? 1}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Racha de días
                </p>
              </div>
            </div>

            {stats && stats.dueTomorrow > 0 ? (
              <p className="mt-4 font-mono text-xs text-muted-foreground">
                Mañana te esperan {stats.dueTomorrow}{' '}
                {stats.dueTomorrow === 1 ? 'tarjeta' : 'tarjetas'}.
              </p>
            ) : null}

            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              <Button type="button" size="sm" onClick={onSwitchToDigest}>
                <Sparkles className="size-3.5" />
                Subrayados del día
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenBulkImport}
              >
                <Layers className="size-3.5" />
                Añadir desde subrayados
              </Button>
              {dueCards.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleRestartQueue}
                >
                  <RotateCcw className="size-3.5" />
                  Revisar pendientes ({dueCards.length})
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      );
    }

    const hasAnyCards = (stats?.totalCards ?? 0) > 0;
    return (
      <div className="py-10">
        <EmptyState
          icon={
            hasAnyCards ? (
              <CheckCircle2 className="size-5 text-emerald-500" />
            ) : (
              <Layers className="size-5" />
            )
          }
          title={
            hasAnyCards
              ? 'Estás al día con tus flashcards'
              : 'Crea tu primer mazo desde tus subrayados'
          }
          description={
            hasAnyCards
              ? stats && stats.dueTomorrow > 0
                ? `No tienes tarjetas pendientes ahora mismo. Mañana vuelven ${stats.dueTomorrow} ${stats.dueTomorrow === 1 ? 'tarjeta' : 'tarjetas'} al calendario SM-2.`
                : 'No tienes tarjetas vencidas ahora mismo. Puedes explorar el repaso diario de subrayados o añadir nuevas tarjetas.'
              : 'Convierte tus citas y notas de lectura en tarjetas de repetición espaciada (Q&A, Cloze o Repaso de cita) para fijar lo que lees.'
          }
          actions={
            <>
              <Button type="button" size="sm" onClick={onOpenBulkImport}>
                <Layers className="size-3.5" />
                Importar subrayados
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onSwitchToDigest}
              >
                <Sparkles className="size-3.5" />
                Subrayados del día
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onCreateNew}
              >
                <Plus className="size-3.5" />
                Nueva flashcard
              </Button>
            </>
          }
        />
      </div>
    );
  }

  const totalUnits = session.passedCount + session.queue.length;
  const currentStep = Math.min(totalUnits, session.passedCount + 1);
  const progressPct =
    totalUnits > 0 ? Math.round((session.passedCount / totalUnits) * 100) : 0;
  const canOpenLocally =
    Boolean(currentCard.item_id) &&
    Boolean(currentCard.item_file_path) &&
    Boolean(currentCard.item_file_format) &&
    isItemReadableLocally(
      currentCard.item_file_path!,
      currentCard.item_file_format!,
    );
  const unitLabel = currentCard.item_file_format === 'epub' ? 'cap.' : 'pág.';
  const isRequeued = requeuedSet.has(currentCard.id);

  return (
    <div className="mx-auto max-w-2xl space-y-5 py-2">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <div className="flex items-center gap-2 font-mono tabular-nums">
            <span>
              Tarjeta {currentStep} de {totalUnits}
            </span>
            {isRequeued ? (
              <Badge
                variant="secondary"
                className="h-5 rounded px-1.5 font-sans text-[10.5px] font-medium text-amber-600 dark:text-amber-400"
              >
                Refuerzo
              </Badge>
            ) : null}
          </div>

          <span className="font-mono text-[11px] tabular-nums">
            {session.queue.length}{' '}
            {session.queue.length === 1 ? 'restante' : 'restantes'}
          </span>
        </div>

        <div
          role="progressbar"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Progreso de la sesión de repaso"
          className="h-1.5 w-full overflow-hidden rounded-full bg-secondary"
        >
          <div
            className="h-full rounded-full bg-accent-brand transition-[width] duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      <article
        className={cn(
          'rounded-2xl border border-border border-l-4 bg-card shadow-xs',
          currentCard.highlight_color
            ? HIGHLIGHT_BORDER_CLASS[currentCard.highlight_color]
            : 'border-l-accent-brand',
        )}
      >
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-6 py-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              variant="secondary"
              className="h-5 rounded-md px-2 text-[11px] font-medium"
            >
              {CARD_TYPE_BADGE[currentCard.card_type]}
            </Badge>
            <Badge
              variant="outline"
              className="h-5 rounded-md px-2 text-[10.5px] font-normal text-muted-foreground"
            >
              {CARD_STATE_BADGE[currentCard.state]}
            </Badge>
            {currentCard.repetitions > 0 ? (
              <span className="ml-1 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                int. {formatIntervalShort(currentCard.interval_days)} ·{' '}
                {currentCard.ease_factor.toFixed(2)}×
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="Editar flashcard (E)"
              aria-label="Editar flashcard"
              onClick={() => onEditCard(currentCard)}
              className="text-muted-foreground hover:text-foreground"
            >
              <Pencil className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={updateFlashcard.isPending}
              title="Suspender tarjeta"
              aria-label="Suspender tarjeta"
              onClick={() => void handleSuspendCurrent()}
              className="text-muted-foreground hover:text-foreground"
            >
              <PauseCircle className="size-3.5" />
            </Button>
          </div>
        </header>

        <div className="space-y-5 px-6 py-7">
          {currentCard.card_type === 'cloze' ? (
            <ClozeText
              text={currentCard.front_markdown}
              revealed={revealed}
              className="font-serif text-[20px] leading-relaxed text-foreground"
            />
          ) : currentCard.card_type === 'recall' ? (
            <div className="space-y-3">
              <blockquote className="font-serif text-[20px] leading-relaxed text-foreground">
                &ldquo;{currentCard.front_markdown}&rdquo;
              </blockquote>
              {!revealed ? (
                <p className="text-xs text-muted-foreground">
                  Recuerda el contexto, la idea central o cómo aplicarla antes de
                  mostrar el reverso.
                </p>
              ) : null}
            </div>
          ) : (
            <MarkdownPreview
              content={currentCard.front_markdown}
              variant="document"
              className="text-[16px] leading-relaxed text-foreground"
            />
          )}

          {revealed ? (
            <div className="space-y-4 border-t border-border/70 pt-5">
              {currentCard.back_markdown.trim() ? (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                    {currentCard.card_type === 'qa'
                      ? 'Respuesta'
                      : 'Nota y contexto'}
                  </p>
                  <MarkdownPreview
                    content={currentCard.back_markdown}
                    variant="document"
                    className="text-[14.5px] leading-relaxed text-foreground/95"
                  />
                </div>
              ) : (
                <p className="text-xs italic text-muted-foreground">
                  {currentCard.card_type === 'cloze'
                    ? 'Hueco revelado en la cita superior.'
                    : 'Sin nota adicional guardada; evalúa si recordaste el contexto del pasaje.'}
                </p>
              )}

              {currentCard.card_type === 'qa' &&
              currentCard.source_quote.trim() &&
              currentCard.source_quote.trim() !==
                currentCard.back_markdown.trim() ? (
                <blockquote className="rounded-lg border border-border/80 bg-secondary/40 px-3.5 py-2.5 font-serif text-[14px] leading-relaxed text-muted-foreground">
                  &ldquo;{currentCard.source_quote}&rdquo;
                </blockquote>
              ) : null}
            </div>
          ) : null}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-secondary/25 px-6 py-3">
          {currentCard.item_id && currentCard.item_title ? (
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => openCurrentSource(currentCard)}
                title={
                  canOpenLocally
                    ? `Abrir en lector ${currentCard.item_file_format?.toUpperCase()} (O)`
                    : 'Abrir ficha del recurso (O)'
                }
                className="inline-flex min-w-0 items-center gap-1.5 truncate rounded text-xs font-medium text-muted-foreground transition-colors hover:text-accent-brand"
              >
                {canOpenLocally ? (
                  <BookOpen className="size-3.5 shrink-0 text-accent-brand" />
                ) : (
                  <FileText className="size-3.5 shrink-0" />
                )}
                <span className="truncate">{currentCard.item_title}</span>
                {currentCard.item_author ? (
                  <span className="hidden truncate font-serif italic sm:inline">
                    — {currentCard.item_author}
                  </span>
                ) : null}
                {currentCard.page_number ? (
                  <span className="ml-1 shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/80">
                    {unitLabel} {currentCard.page_number}
                  </span>
                ) : null}
              </button>

              {canOpenLocally ? (
                <button
                  type="button"
                  onClick={() => onOpenItem(currentCard.item_id!)}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-border/70 px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                >
                  <FileText className="size-2.5" />
                  <span>Ficha</span>
                </button>
              ) : null}
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              Tarjeta independiente
            </span>
          )}

          <div className="hidden items-center gap-2 font-mono text-[10.5px] text-muted-foreground sm:flex">
            <span>
              <Kbd className="border border-border bg-secondary px-1 text-[10px]">
                E
              </Kbd>{' '}
              editar
            </span>
            {currentCard.item_id ? (
              <span>
                <Kbd className="border border-border bg-secondary px-1 text-[10px]">
                  O
                </Kbd>{' '}
                abrir fuente
              </span>
            ) : null}
          </div>
        </footer>
      </article>

      {actionError ? (
        <p role="alert" className="text-center text-xs text-destructive">
          {actionError}
        </p>
      ) : null}

      {!revealed ? (
        <div className="flex flex-col items-center gap-2">
          <Button
            type="button"
            size="lg"
            onClick={() => setRevealed(true)}
            className="w-full max-w-xs gap-2"
          >
            <Eye className="size-4" />
            <span>Mostrar respuesta</span>
            <Kbd className="ml-1 border border-primary-foreground/25 bg-primary-foreground/15 px-1.5 font-mono text-[10px] text-primary-foreground">
              Espacio
            </Kbd>
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {RATING_META.map((opt) => {
            const preview = ratingPreviews?.[opt.rating];
            const intervalLabel = preview
              ? formatIntervalShort(preview.nextIntervalDays)
              : '—';
            return (
              <button
                key={opt.rating}
                type="button"
                disabled={reviewFlashcard.isPending}
                onClick={() => void handleRate(opt.rating)}
                className={cn(
                  'flex flex-col items-center justify-center gap-1 rounded-xl border bg-card px-3 py-3 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                  opt.className,
                )}
              >
                <div className="flex items-center gap-1.5">
                  <Kbd className="border border-border bg-secondary px-1.5 font-mono text-[10px]">
                    {opt.shortcut}
                  </Kbd>
                  <span className="text-xs font-semibold">{opt.label}</span>
                </div>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {intervalLabel}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
