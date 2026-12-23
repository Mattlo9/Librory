import { BookOpen, NotebookPen } from 'lucide-react';
import { memo, useEffect, useRef } from 'react';
import type { WikilinkSuggestion } from '@/features/notes/lib/wikilinkAutocomplete';
import { cn } from '@/lib/utils';

interface NoteWikilinkMenuProps {
  id: string;
  query: string;
  suggestions: WikilinkSuggestion[];
  activeIndex: number;
  position: { top: number; left: number; openUpward?: boolean };
  onActiveIndexChange: (index: number) => void;
  onSelect: (suggestion: WikilinkSuggestion) => void;
}

/**
 * Floating autocomplete menu for inserting `[[wikilinks]]` pointing to existing notes or books.
 */
export const NoteWikilinkMenu = memo(function NoteWikilinkMenu({
  id,
  query,
  suggestions,
  activeIndex,
  position,
  onActiveIndexChange,
  onSelect,
}: NoteWikilinkMenuProps) {
  const activeOptionRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeOptionRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const trimmedQuery = query.trim();

  return (
    <div
      id={id}
      role="listbox"
      aria-label="Sugerencias de enlaces internos"
      style={{
        top: `${position.top}px`,
        left: `${position.left}px`,
        transform: position.openUpward ? 'translateY(-100%)' : undefined,
      }}
      className="scrollbar-subtle absolute z-30 max-h-64 w-80 max-w-[calc(100%-24px)] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
    >
      <div className="flex items-center justify-between px-2 py-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
        <span>Enlazar con [[...]]</span>
        <span className="font-mono font-normal normal-case">
          ↑↓ · Enter · Esc
        </span>
      </div>

      {suggestions.length === 0 ? (
        <p className="px-2.5 py-3 text-xs text-muted-foreground">
          {trimmedQuery
            ? `Sin notas ni libros para "${trimmedQuery}".`
            : 'Escribe el título de una nota o libro...'}
        </p>
      ) : (
        <div className="space-y-0.5">
          {suggestions.map((suggestion, index) => {
            const isActive = index === activeIndex;
            const isBook = suggestion.kind === 'book';
            return (
              <button
                key={suggestion.key}
                ref={isActive ? activeOptionRef : undefined}
                id={`${id}-option-${index}`}
                type="button"
                role="option"
                aria-selected={isActive}
                onMouseDown={(e) => {
                  // Keep focus and selection inside the textarea until replacement completes.
                  e.preventDefault();
                }}
                onMouseEnter={() => onActiveIndexChange(index)}
                onClick={() => onSelect(suggestion)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors',
                  isActive
                    ? 'bg-accent-brand/15 text-foreground'
                    : 'text-foreground hover:bg-secondary/70',
                )}
              >
                {isBook ? (
                  <BookOpen className="size-3.5 shrink-0 text-amber-500" />
                ) : (
                  <NotebookPen className="size-3.5 shrink-0 text-accent-brand" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium">
                    {suggestion.title}
                  </p>
                  {suggestion.subtitle ? (
                    <p className="truncate text-[10.5px] text-muted-foreground">
                      {suggestion.subtitle}
                    </p>
                  ) : null}
                </div>
                <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-mono text-[9.5px] text-muted-foreground">
                  {isBook ? 'Libro' : 'Nota'}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
