import { useVirtualizer } from '@tanstack/react-virtual';
import {
  BookOpen,
  FileText,
  Layers,
  PauseCircle,
  Pencil,
  PlayCircle,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ClozeText } from '@/features/flashcards/components/ClozeText';
import {
  useDeleteFlashcard,
  useResetFlashcardProgress,
  useSearchFlashcardsFts,
  useUpdateFlashcard,
} from '@/features/flashcards/hooks/useFlashcards';
import { formatIntervalShort } from '@/features/flashcards/lib/formatting';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { HIGHLIGHT_BORDER_CLASS } from '@/lib/highlights';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { cn } from '@/lib/utils';
import type { FlashcardType, FlashcardWithItem } from '@/types/domain';

interface FlashcardsDeckTableProps {
  localDate: string;
  cards: FlashcardWithItem[];
  isLoading: boolean;
  selectedItemIdFilter: string | null;
  onEditCard: (card: FlashcardWithItem) => void;
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number) => void;
  onOpenBulkImport: () => void;
  onCreateNew: () => void;
}

type DeckStatusFilter = 'all' | 'due' | 'new' | 'learning' | 'mature' | 'suspended';

const EMPTY_FLASHCARDS: FlashcardWithItem[] = [];

const STATUS_FILTER_OPTIONS: Array<{ value: DeckStatusFilter; label: string }> = [
  { value: 'all', label: 'Todas' },
  { value: 'due', label: 'Pendientes hoy' },
  { value: 'new', label: 'Nuevas' },
  { value: 'learning', label: 'Aprendiendo' },
  { value: 'mature', label: 'Dominadas' },
  { value: 'suspended', label: 'Suspendidas' },
];

const CARD_TYPE_LABELS: Record<FlashcardType, string> = {
  qa: 'Q&A',
  cloze: 'Cloze',
  recall: 'Cita',
};

function getDueBadge(
  card: FlashcardWithItem,
  localDate: string,
): { label: string; className: string } {
  if (card.is_suspended === 1) {
    return {
      label: 'Suspendida',
      className: 'border-border bg-secondary text-muted-foreground',
    };
  }
  if (card.due_date <= localDate) {
    return {
      label: card.state === 'new' ? 'Nueva · hoy' : 'Pendiente hoy',
      className: 'border-accent-brand/40 bg-accent-brand/12 text-accent-brand',
    };
  }
  if (card.state === 'review' && card.interval_days >= 21) {
    return {
      label: `Dominada · ${formatIntervalShort(card.interval_days)}`,
      className: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    };
  }
  return {
    label: `Próx. en ${formatIntervalShort(card.interval_days)}`,
    className: 'border-border bg-secondary/60 text-muted-foreground',
  };
}

const DeckCardRow = memo(function DeckCardRow({
  card,
  localDate,
  isPending,
  onEdit,
  onToggleSuspend,
  onReset,
  onDelete,
  onOpenItem,
  onOpenInReader,
}: {
  card: FlashcardWithItem;
  localDate: string;
  isPending: boolean;
  onEdit: (card: FlashcardWithItem) => void;
  onToggleSuspend: (card: FlashcardWithItem) => void;
  onReset: (card: FlashcardWithItem) => void;
  onDelete: (card: FlashcardWithItem) => void;
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number) => void;
}) {
  const dueBadge = getDueBadge(card, localDate);
  const canOpenLocally =
    Boolean(card.item_id) &&
    Boolean(card.item_file_path) &&
    Boolean(card.item_file_format) &&
    isItemReadableLocally(card.item_file_path!, card.item_file_format!);
  const unitLabel = card.item_file_format === 'epub' ? 'cap.' : 'pág.';

  return (
    <article
      className={cn(
        'rounded-xl border border-border border-l-2 bg-card p-4 transition-colors hover:border-border/80',
        card.highlight_color
          ? HIGHLIGHT_BORDER_CLASS[card.highlight_color]
          : 'border-l-accent-brand',
        card.is_suspended === 1 && 'opacity-70',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge
            variant="secondary"
            className="h-5 rounded px-1.5 font-mono text-[10.5px] font-medium"
          >
            {CARD_TYPE_LABELS[card.card_type]}
          </Badge>
          <span
            className={cn(
              'inline-flex h-5 items-center rounded-md border px-2 font-mono text-[10.5px] tabular-nums',
              dueBadge.className,
            )}
          >
            {dueBadge.label}
          </span>
          <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
            {card.repetitions} rep. · {card.ease_factor.toFixed(2)}×
          </span>
        </div>

        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Editar flashcard"
            aria-label="Editar flashcard"
            onClick={() => onEdit(card)}
            className="text-muted-foreground hover:text-foreground"
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={isPending}
            title={card.is_suspended === 1 ? 'Reactivar tarjeta' : 'Suspender tarjeta'}
            aria-label={card.is_suspended === 1 ? 'Reactivar tarjeta' : 'Suspender tarjeta'}
            onClick={() => onToggleSuspend(card)}
            className="text-muted-foreground hover:text-foreground"
          >
            {card.is_suspended === 1 ? (
              <PlayCircle className="size-3.5" />
            ) : (
              <PauseCircle className="size-3.5" />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={isPending || card.state === 'new'}
            title="Reiniciar progreso SM-2"
            aria-label="Reiniciar progreso SM-2"
            onClick={() => onReset(card)}
            className="text-muted-foreground hover:text-foreground"
          >
            <RotateCcw className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Eliminar flashcard"
            aria-label="Eliminar flashcard"
            onClick={() => onDelete(card)}
            className="text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {card.card_type === 'cloze' ? (
          <ClozeText
            text={card.front_markdown}
            revealed
            className="font-serif text-[15px] leading-relaxed text-foreground"
          />
        ) : (
          <p className="line-clamp-3 font-serif text-[15.5px] leading-relaxed text-foreground">
            {card.front_markdown}
          </p>
        )}

        {card.back_markdown.trim() ? (
          <p className="line-clamp-2 border-t border-border/60 pt-2 text-xs leading-relaxed text-muted-foreground">
            {card.back_markdown}
          </p>
        ) : null}
      </div>

      {card.item_id && card.item_title ? (
        <footer className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
          <button
            type="button"
            onClick={() =>
              canOpenLocally
                ? onOpenInReader(card.item_id!, card.page_number ?? undefined)
                : onOpenItem(card.item_id!)
            }
            className="inline-flex min-w-0 items-center gap-1.5 truncate transition-colors hover:text-accent-brand"
          >
            {canOpenLocally ? (
              <BookOpen className="size-3 shrink-0 text-accent-brand" />
            ) : (
              <FileText className="size-3 shrink-0" />
            )}
            <span className="truncate">{card.item_title}</span>
            {card.page_number ? (
              <span className="shrink-0 font-mono text-[10.5px]">
                {unitLabel} {card.page_number}
              </span>
            ) : null}
          </button>
        </footer>
      ) : null}
    </article>
  );
});

export const FlashcardsDeckTable = memo(function FlashcardsDeckTable({
  localDate,
  cards,
  isLoading,
  selectedItemIdFilter,
  onEditCard,
  onOpenItem,
  onOpenInReader,
  onOpenBulkImport,
  onCreateNew,
}: FlashcardsDeckTableProps) {
  const [statusFilter, setStatusFilter] = useState<DeckStatusFilter>('all');
  const [typeFilter, setTypeFilter] = useState<FlashcardType | 'all'>('all');
  const [searchText, setSearchText] = useState('');
  const debouncedQuery = useDebouncedValue(searchText, 150);
  const trimmedQuery = debouncedQuery.trim();
  const isFtsActive = trimmedQuery.length > 0;

  const ftsQuery = useSearchFlashcardsFts(trimmedQuery, isFtsActive, {
    itemId: selectedItemIdFilter,
    cardType: typeFilter,
    status: statusFilter,
    localDate,
  });
  const updateFlashcard = useUpdateFlashcard();
  const resetFlashcard = useResetFlashcardProgress();
  const deleteFlashcard = useDeleteFlashcard();
  const [cardToDelete, setCardToDelete] = useState<FlashcardWithItem | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [cardToReset, setCardToReset] = useState<FlashcardWithItem | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);

  const sourceList = isFtsActive ? (ftsQuery.data ?? EMPTY_FLASHCARDS) : cards;

  const filteredCards = useMemo(() => {
    return sourceList.filter((card) => {
      if (selectedItemIdFilter && card.item_id !== selectedItemIdFilter) {
        return false;
      }
      if (typeFilter !== 'all' && card.card_type !== typeFilter) {
        return false;
      }
      if (statusFilter === 'suspended') {
        return card.is_suspended === 1;
      }
      if (statusFilter === 'due') {
        return card.is_suspended === 0 && card.due_date <= localDate;
      }
      if (statusFilter === 'new') {
        return card.is_suspended === 0 && card.state === 'new';
      }
      if (statusFilter === 'learning') {
        return (
          card.is_suspended === 0 && (card.state === 'learning' || card.state === 'relearning')
        );
      }
      if (statusFilter === 'mature') {
        return card.is_suspended === 0 && card.state === 'review' && card.interval_days >= 21;
      }
      return true;
    });
  }, [sourceList, selectedItemIdFilter, typeFilter, statusFilter, localDate]);

  const virtualizer = useVirtualizer({
    count: filteredCards.length,
    getScrollElement: () => listScrollRef.current,
    getItemKey: (index) => filteredCards[index]!.id,
    estimateSize: () => 168,
    overscan: 5,
  });

  const handleToggleSuspend = useCallback(
    (card: FlashcardWithItem) => {
      setPendingId(card.id);
      updateFlashcard.mutate(
        {
          id: card.id,
          patch: { is_suspended: card.is_suspended !== 1 },
        },
        {
          onSettled: () => {
            setPendingId((prev) => (prev === card.id ? null : prev));
          },
        },
      );
    },
    [updateFlashcard],
  );

  const handleReset = useCallback((card: FlashcardWithItem) => {
    setCardToReset(card);
  }, []);

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-10 w-full rounded-lg" />
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-32 w-full rounded-xl" />
      </div>
    );
  }

  if (cards.length === 0) {
    return (
      <div className="py-10">
        <EmptyState
          icon={<Layers className="size-5" />}
          title="Tu mazo está vacío"
          description="Importa tus subrayados existentes o crea flashcards personalizadas para empezar a repasar."
          actions={
            <>
              <Button type="button" size="sm" onClick={onOpenBulkImport}>
                <Layers className="size-3.5" />
                Importar subrayados
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={onCreateNew}>
                Nueva flashcard
              </Button>
            </>
          }
        />
      </div>
    );
  }

  const hasActiveFilters =
    searchText.trim().length > 0 || statusFilter !== 'all' || typeFilter !== 'all';

  return (
    <div className="space-y-4">
      <section
        aria-label="Filtros y búsqueda del mazo"
        className="space-y-3 rounded-xl border border-border bg-card/80 p-4"
      >
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              maxLength={256}
              aria-label="Buscar flashcards con FTS5"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Buscar preguntas, respuestas o citas (FTS5)..."
              className="h-9 pr-8 pl-8.5 text-xs"
            />
            {searchText ? (
              <button
                type="button"
                aria-label="Limpiar búsqueda"
                onClick={() => setSearchText('')}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>

          <select
            aria-label="Filtrar por tipo de flashcard"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as FlashcardType | 'all')}
            className="h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring sm:w-48"
          >
            <option value="all">Todos los tipos</option>
            <option value="qa">Pregunta y respuesta</option>
            <option value="cloze">Ocultación (Cloze)</option>
            <option value="recall">Repaso de cita</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label="Filtrar por estado de repaso"
            className="flex flex-wrap items-center gap-1.5"
          >
            {STATUS_FILTER_OPTIONS.map((opt) => {
              const active = statusFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(opt.value)}
                  className={cn(
                    'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                    active
                      ? 'border-foreground/40 bg-secondary text-foreground'
                      : 'border-border bg-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <Badge
            variant="secondary"
            className="h-5 rounded-md px-2 font-mono text-[11px] font-normal tabular-nums text-muted-foreground"
          >
            {filteredCards.length} {filteredCards.length === 1 ? 'tarjeta' : 'tarjetas'}
          </Badge>
        </div>
      </section>

      {filteredCards.length === 0 ? (
        <div className="py-10">
          <EmptyState
            icon={<Layers className="size-5" />}
            title="No hay flashcards que coincidan"
            description="Ajusta los filtros o limpia el término de búsqueda."
            actions={
              hasActiveFilters ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSearchText('');
                    setStatusFilter('all');
                    setTypeFilter('all');
                  }}
                >
                  Limpiar filtros
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div
          ref={listScrollRef}
          className="scrollbar-subtle max-h-[calc(100vh-20rem)] min-h-[320px] overflow-y-auto pr-1"
        >
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const card = filteredCards[virtualRow.index];
              if (!card) return null;
              return (
                <div
                  key={card.id}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                    paddingBottom: virtualRow.index < filteredCards.length - 1 ? '12px' : undefined,
                  }}
                >
                  <DeckCardRow
                    card={card}
                    localDate={localDate}
                    isPending={pendingId === card.id}
                    onEdit={onEditCard}
                    onToggleSuspend={handleToggleSuspend}
                    onReset={handleReset}
                    onDelete={setCardToDelete}
                    onOpenItem={onOpenItem}
                    onOpenInReader={onOpenInReader}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(cardToDelete)}
        onOpenChange={(open) => {
          if (!open && !deleteFlashcard.isPending) {
            setCardToDelete(null);
            setDeleteError(null);
          }
        }}
        title="Eliminar flashcard"
        description="Se eliminará la tarjeta y su historial de repaso. El subrayado original en el libro no se verá afectado."
        errorMessage={deleteError}
        isPending={deleteFlashcard.isPending}
        onConfirm={async () => {
          if (!cardToDelete) return;
          setDeleteError(null);
          try {
            await deleteFlashcard.mutateAsync(cardToDelete.id);
            setCardToDelete(null);
          } catch (err) {
            setDeleteError(
              err instanceof Error ? err.message : 'No se pudo eliminar la flashcard.',
            );
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(cardToReset)}
        onOpenChange={(open) => {
          if (!open && !resetFlashcard.isPending) {
            setCardToReset(null);
            setResetError(null);
          }
        }}
        title="Reiniciar progreso SM-2"
        description="La tarjeta volverá a estado Nueva con intervalo, repeticiones y facilidad reiniciados para hoy. Esta acción no se puede deshacer."
        errorMessage={resetError}
        isPending={resetFlashcard.isPending}
        onConfirm={async () => {
          if (!cardToReset) return;
          const resetId = cardToReset.id;
          setPendingId(resetId);
          setResetError(null);
          try {
            await resetFlashcard.mutateAsync({ id: resetId, localDate });
            setCardToReset(null);
          } catch (err) {
            setResetError(
              err instanceof Error ? err.message : 'No se pudo reiniciar la flashcard.',
            );
          } finally {
            setPendingId((prev) => (prev === resetId ? null : prev));
          }
        }}
      />
    </div>
  );
});
