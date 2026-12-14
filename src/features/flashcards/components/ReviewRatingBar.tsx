import { Eye } from 'lucide-react';
import { memo } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { formatIntervalShort } from '@/features/flashcards/lib/formatting';
import { cn } from '@/lib/utils';
import type { ReviewRating } from '@/types/domain';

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

interface ReviewRatingBarProps {
  revealed: boolean;
  ratingPreviewDays: [number, number, number, number] | null;
  isSubmitting: boolean;
  onReveal: () => void;
  onRate: (rating: ReviewRating) => void;
}

export const ReviewRatingBar = memo(function ReviewRatingBar({
  revealed,
  ratingPreviewDays,
  isSubmitting,
  onReveal,
  onRate,
}: ReviewRatingBarProps) {
  if (!revealed) {
    return (
      <div className="flex flex-col items-center gap-2">
        <Button
          type="button"
          size="lg"
          onClick={onReveal}
          className="w-full max-w-xs gap-2"
        >
          <Eye className="size-4" />
          <span>Mostrar respuesta</span>
          <Kbd className="ml-1 border border-primary-foreground/25 bg-primary-foreground/15 px-1.5 font-mono text-[10px] text-primary-foreground">
            Espacio
          </Kbd>
        </Button>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
      {RATING_META.map((opt) => {
        const previewDays = ratingPreviewDays?.[opt.rating - 1];
        const intervalLabel =
          previewDays !== undefined ? formatIntervalShort(previewDays) : '—';
        return (
          <button
            key={opt.rating}
            type="button"
            disabled={isSubmitting}
            onClick={() => onRate(opt.rating)}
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
  );
});
