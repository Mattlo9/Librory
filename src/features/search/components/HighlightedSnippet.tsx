import { memo, useMemo } from 'react';
import { parseHighlightedSnippet } from '@/features/search/lib/snippet';
import { cn } from '@/lib/utils';

interface HighlightedSnippetProps {
  snippet: string;
  className?: string;
  markClassName?: string;
}

export const HighlightedSnippet = memo(function HighlightedSnippet({
  snippet,
  className,
  markClassName,
}: HighlightedSnippetProps) {
  const segments = useMemo(() => parseHighlightedSnippet(snippet), [snippet]);

  return (
    <span className={className}>
      {segments.map((seg, idx) =>
        seg.highlighted ? (
          <mark
            key={idx}
            className={cn(
              'rounded-[3px] bg-accent-brand/18 px-0.5 font-semibold text-foreground dark:bg-accent-brand/28',
              markClassName,
            )}
          >
            {seg.text}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </span>
  );
});
