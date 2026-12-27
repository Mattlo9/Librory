import { Star, X } from 'lucide-react';
import { memo, useState } from 'react';
import { cn } from '@/lib/utils';

interface StarRatingInputProps {
  value: number | null;
  onChange: (next: number | null) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  showLabel?: boolean;
}

const STARS = [1, 2, 3, 4, 5] as const;

/**
 * Accessible 1–5 star rating control. Clicking the currently active star clears the rating.
 */
export const StarRatingInput = memo(function StarRatingInput({
  value,
  onChange,
  disabled = false,
  size = 'md',
  showLabel = true,
}: StarRatingInputProps) {
  const [hovered, setHovered] = useState<number | null>(null);
  const displayValue = hovered ?? value ?? 0;

  return (
    <div className="flex items-center gap-1.5">
      <fieldset
        aria-label="Calificación de 1 a 5 estrellas"
        className="m-0 flex items-center border-0 p-0"
      >
        {STARS.map((star) => {
          const isFilled = star <= displayValue;
          const isSelected = value === star;

          return (
            <button
              key={star}
              type="button"
              disabled={disabled}
              aria-label={
                isSelected
                  ? `Quitar calificación (${star} ${star === 1 ? 'estrella' : 'estrellas'})`
                  : `Calificar con ${star} ${star === 1 ? 'estrella' : 'estrellas'}`
              }
              aria-pressed={isSelected}
              onMouseEnter={() => {
                if (!disabled) setHovered(star);
              }}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => {
                if (!disabled) setHovered(star);
              }}
              onBlur={() => setHovered(null)}
              onClick={() => onChange(isSelected ? null : star)}
              className={cn(
                'inline-flex items-center justify-center rounded px-[3px] py-0.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
                isFilled
                  ? 'text-amber-500 dark:text-amber-400'
                  : 'text-muted-foreground/45 hover:text-amber-500/80 dark:hover:text-amber-400/80',
              )}
            >
              <Star
                className={cn(
                  size === 'sm' ? 'size-3.5' : 'size-4',
                  isFilled && 'fill-current',
                )}
              />
            </button>
          );
        })}
      </fieldset>

      {showLabel ? (
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {value !== null ? `${value}/5` : 'Sin calificar'}
        </span>
      ) : null}

      {value !== null && !disabled ? (
        <button
          type="button"
          aria-label="Limpiar calificación"
          title="Limpiar calificación"
          onClick={() => onChange(null)}
          className="inline-flex size-5 items-center justify-center rounded text-muted-foreground/70 outline-none transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3" />
        </button>
      ) : null}
    </div>
  );
});
