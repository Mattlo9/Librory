import { Highlighter, NotebookPen, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  ReaderHighlightsPanel,
  type ReaderHighlightDraft,
} from '@/features/reader/components/ReaderHighlightsPanel';
import {
  ReaderNotesSection,
  type ReaderNoteQuoteInsert,
} from '@/features/reader/components/ReaderNotesSection';
import { cn } from '@/lib/utils';
import type { Highlight, HighlightColor } from '@/types/domain';

export type ReaderSidePanelTab = 'highlights' | 'notes';

interface ReaderSidePanelProps {
  activeTab: ReaderSidePanelTab;
  onTabChange: (tab: ReaderSidePanelTab) => void;
  itemId: string;
  itemTitle: string;
  itemAuthor: string;
  currentPage: number;
  numPages: number;
  unitLabel?: string;
  highlights: Highlight[];
  notesCount: number;
  draft: ReaderHighlightDraft | null;
  onDraftChange: (draft: ReaderHighlightDraft | null) => void;
  onHighlightCreated?: (
    color: HighlightColor,
    fromSelection: boolean,
  ) => void | Promise<void>;
  onJumpToPage: (page: number) => void;
  onJumpToHighlight?: (entry: Highlight) => void;
  pendingQuoteInsert: ReaderNoteQuoteInsert | null;
  onConsumeQuoteInsert: () => void;
  onClose: () => void;
  compact?: boolean;
}

/**
 * Tabbed side panel for the PDF/EPUB reader combining book highlights and Markdown notes.
 * Keeps the notes editor mounted via CSS `hidden` once opened so switching to Highlights
 * never drops unsaved edits, cursor state, or selected note.
 */
export function ReaderSidePanel({
  activeTab,
  onTabChange,
  itemId,
  itemTitle,
  itemAuthor,
  currentPage,
  numPages,
  unitLabel = 'pág.',
  highlights,
  notesCount,
  draft,
  onDraftChange,
  onHighlightCreated,
  onJumpToPage,
  onJumpToHighlight,
  pendingQuoteInsert,
  onConsumeQuoteInsert,
  onClose,
  compact = false,
}: ReaderSidePanelProps) {
  const [notesMounted, setNotesMounted] = useState(activeTab === 'notes');

  useEffect(() => {
    if (activeTab === 'notes') {
      setNotesMounted(true);
    }
  }, [activeTab]);

  const showNotes = activeTab === 'notes' || notesMounted;

  return (
    <aside
      aria-label="Panel de subrayados y notas"
      className={cn(
        'flex h-full shrink-0 flex-col border-l border-border bg-card',
        compact ? 'w-[272px] xl:w-[312px]' : 'w-[340px] lg:w-[392px]',
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
        <div
          role="tablist"
          aria-label="Pestañas del panel del lector"
          className="grid flex-1 grid-cols-2 rounded-lg border border-border/70 bg-secondary/50 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'highlights'}
            onClick={() => onTabChange('highlights')}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors',
              activeTab === 'highlights'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Highlighter className="size-3.5 text-accent-brand" />
            <span>Subrayados</span>
            <Badge
              variant="secondary"
              className="h-4 rounded px-1 font-mono text-[10px] tabular-nums"
            >
              {highlights.length}
            </Badge>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'notes'}
            onClick={() => onTabChange('notes')}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors',
              activeTab === 'notes'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <NotebookPen className="size-3.5 text-accent-brand" />
            <span>Notas</span>
            <Badge
              variant="secondary"
              className="h-4 rounded px-1 font-mono text-[10px] tabular-nums"
            >
              {notesCount}
            </Badge>
          </button>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Cerrar panel lateral"
          onClick={onClose}
        >
          <X className="size-3.5" />
        </Button>
      </div>

      <div
        className={cn(
          'min-h-0 flex-1 flex-col',
          activeTab === 'highlights' ? 'flex' : 'hidden',
        )}
      >
        <ReaderHighlightsPanel
          embedded
          isActive={activeTab === 'highlights'}
          itemId={itemId}
          itemTitle={itemTitle}
          itemAuthor={itemAuthor}
          currentPage={currentPage}
          numPages={numPages}
          unitLabel={unitLabel}
          highlights={highlights}
          draft={draft}
          onDraftChange={onDraftChange}
          onHighlightCreated={onHighlightCreated}
          onJumpToPage={onJumpToPage}
          onJumpToHighlight={onJumpToHighlight}
          onClose={onClose}
        />
      </div>

      {showNotes ? (
        <div
          className={cn(
            'min-h-0 flex-1 flex-col',
            activeTab === 'notes' ? 'flex' : 'hidden',
          )}
        >
          <ReaderNotesSection
            itemId={itemId}
            itemTitle={itemTitle}
            currentPage={currentPage}
            unitLabel={unitLabel}
            pendingQuoteInsert={pendingQuoteInsert}
            onConsumeQuoteInsert={onConsumeQuoteInsert}
          />
        </div>
      ) : null}
    </aside>
  );
}
