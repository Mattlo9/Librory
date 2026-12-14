import {
  BookOpen,
  FileText,
  PauseCircle,
  Pencil,
} from 'lucide-react';
import { memo } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { MarkdownPreview } from '@/components/ui/markdown-preview';
import { ClozeText } from '@/features/flashcards/components/ClozeText';
import { formatIntervalShort } from '@/features/flashcards/lib/formatting';
import { HIGHLIGHT_BORDER_CLASS } from '@/lib/highlights';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { cn } from '@/lib/utils';
import type {
  FlashcardState,
  FlashcardType,
  FlashcardWithItem,
} from '@/types/domain';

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

interface ReviewCardFaceProps {
  card: FlashcardWithItem;
  revealed: boolean;
  isUpdating: boolean;
  onEdit: (card: FlashcardWithItem) => void;
  onSuspend: () => void;
  onOpenSource: (card: FlashcardWithItem) => void;
  onOpenItem: (itemId: string) => void;
}

export const ReviewCardFace = memo(function ReviewCardFace({
  card,
  revealed,
  isUpdating,
  onEdit,
  onSuspend,
  onOpenSource,
  onOpenItem,
}: ReviewCardFaceProps) {
  const canOpenLocally =
    Boolean(card.item_id) &&
    Boolean(card.item_file_path) &&
    Boolean(card.item_file_format) &&
    isItemReadableLocally(card.item_file_path!, card.item_file_format!);
  const unitLabel = card.item_file_format === 'epub' ? 'cap.' : 'pág.';

  return (
    <article
      className={cn(
        'rounded-2xl border border-border border-l-4 bg-card shadow-xs',
        card.highlight_color
          ? HIGHLIGHT_BORDER_CLASS[card.highlight_color]
          : 'border-l-accent-brand',
      )}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-6 py-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge
            variant="secondary"
            className="h-5 rounded-md px-2 text-[11px] font-medium"
          >
            {CARD_TYPE_BADGE[card.card_type]}
          </Badge>
          <Badge
            variant="outline"
            className="h-5 rounded-md px-2 text-[10.5px] font-normal text-muted-foreground"
          >
            {CARD_STATE_BADGE[card.state]}
          </Badge>
          {card.repetitions > 0 ? (
            <span className="ml-1 font-mono text-[10.5px] tabular-nums text-muted-foreground">
              int. {formatIntervalShort(card.interval_days)} ·{' '}
              {card.ease_factor.toFixed(2)}×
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
            onClick={() => onEdit(card)}
            className="text-muted-foreground hover:text-foreground"
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={isUpdating}
            title="Suspender tarjeta"
            aria-label="Suspender tarjeta"
            onClick={onSuspend}
            className="text-muted-foreground hover:text-foreground"
          >
            <PauseCircle className="size-3.5" />
          </Button>
        </div>
      </header>

      <div className="space-y-5 px-6 py-7">
        {card.card_type === 'cloze' ? (
          <ClozeText
            text={card.front_markdown}
            revealed={revealed}
            className="font-serif text-[17px] leading-relaxed text-foreground"
          />
        ) : card.card_type === 'recall' ? (
          <div className="space-y-2.5">
            <blockquote className="font-serif text-[17px] leading-relaxed text-foreground">
              &ldquo;{card.front_markdown}&rdquo;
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
            content={card.front_markdown}
            variant="document"
            className="text-[16px] leading-relaxed text-foreground"
          />
        )}

        {revealed ? (
          <div className="space-y-4 border-t border-border/70 pt-5">
            {card.back_markdown.trim() ? (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                  {card.card_type === 'qa' ? 'Respuesta' : 'Nota y contexto'}
                </p>
                <MarkdownPreview
                  content={card.back_markdown}
                  variant="document"
                  className="text-[14.5px] leading-relaxed text-foreground/95"
                />
              </div>
            ) : (
              <p className="text-xs italic text-muted-foreground">
                {card.card_type === 'cloze'
                  ? 'Hueco revelado en la cita superior.'
                  : 'Sin nota adicional guardada; evalúa si recordaste el contexto del pasaje.'}
              </p>
            )}

            {card.card_type === 'qa' &&
            card.source_quote.trim() &&
            card.source_quote.trim() !== card.back_markdown.trim() ? (
              <blockquote className="rounded-lg border border-border/80 bg-secondary/40 px-3.5 py-2.5 font-serif text-[14px] leading-relaxed text-muted-foreground">
                &ldquo;{card.source_quote}&rdquo;
              </blockquote>
            ) : null}
          </div>
        ) : null}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-secondary/25 px-6 py-3">
        {card.item_id && card.item_title ? (
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenSource(card)}
              title={
                canOpenLocally
                  ? `Abrir en lector ${card.item_file_format?.toUpperCase()} (O)`
                  : 'Abrir ficha del recurso (O)'
              }
              className="inline-flex min-w-0 items-center gap-1.5 truncate rounded text-xs font-medium text-muted-foreground transition-colors hover:text-accent-brand"
            >
              {canOpenLocally ? (
                <BookOpen className="size-3.5 shrink-0 text-accent-brand" />
              ) : (
                <FileText className="size-3.5 shrink-0" />
              )}
              <span className="truncate">{card.item_title}</span>
              {card.item_author ? (
                <span className="hidden truncate font-serif italic sm:inline">
                  — {card.item_author}
                </span>
              ) : null}
              {card.page_number ? (
                <span className="ml-1 shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/80">
                  {unitLabel} {card.page_number}
                </span>
              ) : null}
            </button>

            {canOpenLocally ? (
              <button
                type="button"
                onClick={() => onOpenItem(card.item_id!)}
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
          {card.item_id ? (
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
  );
});
