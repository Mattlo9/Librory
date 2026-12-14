import { memo, useMemo } from 'react';
import { parseClozeSegments } from '@/features/flashcards/lib/cloze';
import { cn } from '@/lib/utils';

interface ClozeTextProps {
  text: string;
  revealed: boolean;
  className?: string;
}

/**
 * Pure React Cloze renderer supporting `{{answer}}`, `{{c1::answer}}`, and `{{c1::answer::hint}}`
 * with zero HTML injection.
 */
export const ClozeText = memo(function ClozeText({
  text,
  revealed,
  className,
}: ClozeTextProps) {
  const segments = useMemo(() => parseClozeSegments(text), [text]);

  return (
    <div className={cn('whitespace-pre-wrap', className)}>
      {segments.map((seg, idx) => {
        if (seg.kind === 'text') {
          return <span key={idx}>{seg.text}</span>;
        }
        if (revealed) {
          return (
            <mark
              key={idx}
              className="mx-0.5 rounded bg-accent-brand/18 px-1.5 py-0.5 font-semibold text-foreground ring-1 ring-accent-brand/35"
            >
              {seg.answer}
            </mark>
          );
        }
        return (
          <span
            key={idx}
            className="mx-0.5 inline-flex items-center rounded-md border border-accent-brand/40 bg-accent-brand/12 px-2 py-0.5 font-mono text-[0.82em] font-medium text-accent-brand"
          >
            [ {seg.hint ?? '...'} ]
          </span>
        );
      })}
    </div>
  );
});
