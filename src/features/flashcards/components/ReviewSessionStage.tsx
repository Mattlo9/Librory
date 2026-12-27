import {
  CheckCircle2,
  Flame,
  Layers,
  Plus,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { ReviewCardFace } from '@/features/flashcards/components/ReviewCardFace';
import { ReviewRatingBar } from '@/features/flashcards/components/ReviewRatingBar';
import {
  useReviewFlashcard,
  useUpdateFlashcard,
} from '@/features/flashcards/hooks/useFlashcards';
import { useReviewSession } from '@/features/flashcards/hooks/useReviewSession';
import { hasOpenModalDialog, isEditableTarget } from '@/lib/dom';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { useNavigationStore } from '@/store/navigationStore';
import type {
  FlashcardStatsSummary,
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

  const {
    session,
    currentCard,
    requeuedSet,
    cardShownAtRef,
    applyRatingOutcome,
    refreshCardInQueue,
    rollbackRatingOutcome,
    removeSuspendedCard,
    restartQueue,
  } = useReviewSession(scopeKey, dueCards, isLoading);

  const [revealed, setRevealed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [inFlightIds, setInFlightIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const inFlightCardIdsRef = useRef<Set<string>>(new Set());
  const suspendInFlightRef = useRef(false);

  const currentCardId = currentCard?.id ?? null;

  useEffect(() => {
    setRevealed(false);
    cardShownAtRef.current = Date.now();
  }, [currentCardId, scopeKey, cardShownAtRef]);

  useEffect(() => {
    setActionError(null);
  }, [scopeKey]);

  const ratingPreviews = currentCard?.rating_preview_days ?? null;

  const handleRate = useCallback(
    (rating: ReviewRating) => {
      if (
        !currentCard ||
        inFlightCardIdsRef.current.has(currentCard.id) ||
        suspendInFlightRef.current
      ) {
        return;
      }

      const cardId = currentCard.id;
      const elapsedMs = Math.max(
        0,
        Math.min(3_600_000, Date.now() - cardShownAtRef.current),
      );
      const rollbackSnapshot = {
        card: currentCard,
        rating,
        wasRequeued: requeuedSet.has(cardId),
        wasCompleted: session.completedIds.includes(cardId),
      };

      inFlightCardIdsRef.current.add(cardId);
      setInFlightIds(new Set(inFlightCardIdsRef.current));
      setActionError(null);

      // Advance queue & reset card face synchronously in 0 ms without waiting for IPC.
      applyRatingOutcome(cardId, rating);
      setRevealed(false);
      cardShownAtRef.current = Date.now();

      reviewFlashcard.mutate(
        {
          id: cardId,
          rating,
          local_date: localDate,
          review_duration_ms: elapsedMs,
        },
        {
          onSuccess: (result) => {
            if (rating === 1) {
              refreshCardInQueue(result.card);
            }
          },
          onError: (err) => {
            rollbackRatingOutcome(rollbackSnapshot);
            setActionError(
              err instanceof Error
                ? `No se pudo guardar el repaso: ${err.message}`
                : `No se pudo guardar el repaso: ${String(err)}`,
            );
          },
          onSettled: () => {
            inFlightCardIdsRef.current.delete(cardId);
            setInFlightIds(new Set(inFlightCardIdsRef.current));
          },
        },
      );
    },
    [
      applyRatingOutcome,
      cardShownAtRef,
      currentCard,
      localDate,
      refreshCardInQueue,
      requeuedSet,
      reviewFlashcard,
      rollbackRatingOutcome,
      session.completedIds,
    ],
  );

  const handleSuspendCurrent = useCallback(async () => {
    if (
      !currentCard ||
      inFlightCardIdsRef.current.has(currentCard.id) ||
      suspendInFlightRef.current
    ) {
      return;
    }
    suspendInFlightRef.current = true;
    const cardId = currentCard.id;
    setActionError(null);
    try {
      await updateFlashcard.mutateAsync({
        id: cardId,
        patch: { is_suspended: true },
      });
      removeSuspendedCard(cardId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      suspendInFlightRef.current = false;
    }
  }, [currentCard, removeSuspendedCard, updateFlashcard]);

  const handleRestartQueue = useCallback(() => {
    restartQueue();
    setRevealed(false);
    setActionError(null);
  }, [restartQueue]);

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

  const isCurrentCardInFlight =
    currentCard !== null && inFlightIds.has(currentCard.id);

  const latestRef = useRef({
    currentCard,
    revealed,
    isPending: isCurrentCardInFlight || updateFlashcard.isPending,
    handleRate,
    onEditCard,
    openCurrentSource,
  });

  useEffect(() => {
    latestRef.current = {
      currentCard,
      revealed,
      isPending: isCurrentCardInFlight || updateFlashcard.isPending,
      handleRate,
      onEditCard,
      openCurrentSource,
    };
  }, [
    currentCard,
    revealed,
    isCurrentCardInFlight,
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
        suspendInFlightRef.current ||
        !ctx.currentCard ||
        ctx.isPending ||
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
            className="h-full w-full origin-left rounded-full bg-accent-brand transition-transform duration-300"
            style={{ transform: `scaleX(${progressPct / 100})` }}
          />
        </div>
      </div>

      <ReviewCardFace
        card={currentCard}
        revealed={revealed}
        isUpdating={updateFlashcard.isPending}
        onEdit={onEditCard}
        onSuspend={() => void handleSuspendCurrent()}
        onOpenSource={openCurrentSource}
        onOpenItem={onOpenItem}
      />

      {actionError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2 text-xs text-destructive"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="shrink-0 rounded px-1.5 py-0.5 font-medium hover:bg-destructive/15"
          >
            Cerrar
          </button>
        </div>
      ) : null}

      <ReviewRatingBar
        revealed={revealed}
        ratingPreviewDays={ratingPreviews}
        isSubmitting={isCurrentCardInFlight}
        onReveal={() => setRevealed(true)}
        onRate={handleRate}
      />
    </div>
  );
});
