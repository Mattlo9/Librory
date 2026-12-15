import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Highlighter,
  MessageSquarePlus,
  NotebookPen,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ThemeMenu } from '@/components/ui/theme-menu';
import { PomodoroWidget } from '@/features/pomodoro/components/PomodoroWidget';
import type { ReaderHighlightDraft } from '@/features/reader/components/ReaderHighlightsPanel';
import type { ReaderNoteQuoteInsert } from '@/features/reader/components/ReaderNotesSection';
import {
  ReaderSidePanel,
  type ReaderSidePanelTab,
} from '@/features/reader/components/ReaderSidePanel';
import {
  HIGHLIGHT_COLOR_LABELS,
  HIGHLIGHT_DOT_CLASS,
} from '@/lib/highlights';
import { cn } from '@/lib/utils';
import {
  HIGHLIGHT_COLORS,
  type Highlight,
  type HighlightColor,
  type LibraryItem,
} from '@/types/domain';

export interface ReaderSelectionPromptState {
  quote: string;
  pageNumber: number;
  locationCfi?: string | null;
}

interface ReaderShellProps {
  item: LibraryItem;
  unitLabel: 'pág.' | 'cap.';
  currentPage: number;
  totalPages: number;
  headerControls?: ReactNode;
  leftDrawer?: ReactNode;
  sidePanelTab: ReaderSidePanelTab | null;
  onSidePanelTabChange: (tab: ReaderSidePanelTab | null) => void;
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
  pendingNoteQuote: ReaderNoteQuoteInsert | null;
  onConsumeQuoteInsert: () => void;
  selectionPrompt: ReaderSelectionPromptState | null;
  onQuickHighlight: (
    prompt: ReaderSelectionPromptState,
    color: HighlightColor,
  ) => void | Promise<void>;
  onHighlightWithNote: (
    prompt: ReaderSelectionPromptState,
    color: HighlightColor,
  ) => void;
  onSendSelectionToNote: (prompt: ReaderSelectionPromptState) => void;
  onDismissSelection: () => void;
  quickToast: string | null;
  onDismissQuickToastToPanel: () => void;
  isSavingProgress: boolean;
  onToggleFinished: () => void;
  onOpenExternal: () => void;
  externalActionLabel?: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Unified top bar, reading viewport container, floating selection bar, and Notes/Highlights
 * side panel shared across PDF and EPUB readers.
 */
export function ReaderShell({
  item,
  unitLabel,
  currentPage,
  totalPages,
  headerControls,
  leftDrawer,
  sidePanelTab,
  onSidePanelTabChange,
  highlights,
  notesCount,
  draft,
  onDraftChange,
  onHighlightCreated,
  onJumpToPage,
  onJumpToHighlight,
  pendingNoteQuote,
  onConsumeQuoteInsert,
  selectionPrompt,
  onQuickHighlight,
  onHighlightWithNote,
  onSendSelectionToNote,
  onDismissSelection,
  quickToast,
  onDismissQuickToastToPanel,
  isSavingProgress,
  onToggleFinished,
  onOpenExternal,
  externalActionLabel = 'Abrir en aplicación externa',
  onClose,
  children,
}: ReaderShellProps) {
  const progressPercent =
    totalPages > 0
      ? Math.min(100, Math.round((currentPage / totalPages) * 100))
      : 0;
  const isFinished = item.status === 'finished';

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2.5 border-b border-border bg-sidebar px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onClose}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            <span>Biblioteca</span>
          </Button>

          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />

          <div className="flex min-w-0 items-baseline gap-2">
            <p className="truncate font-sans text-xs font-medium tracking-tight text-foreground">
              {item.title}
            </p>
            {item.author ? (
              <p className="hidden truncate font-serif text-[11px] italic text-muted-foreground md:block">
                — {item.author}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {totalPages > 0 ? (
            <div
              title={
                unitLabel === 'cap.'
                  ? `Capítulo ${currentPage} de ${totalPages} (${progressPercent}%)`
                  : `Página ${currentPage} de ${totalPages} (${progressPercent}%)`
              }
              className="hidden items-center gap-2 md:flex"
            >
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {unitLabel} {currentPage} / {totalPages}
              </span>
              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-accent-brand transition-[width] duration-200"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <span className="w-8 font-mono text-[11px] tabular-nums text-muted-foreground">
                {progressPercent}%
              </span>
            </div>
          ) : null}

          {headerControls}

          <Button
            type="button"
            variant={isFinished ? 'secondary' : 'outline'}
            size="xs"
            disabled={isSavingProgress || totalPages === 0}
            onClick={onToggleFinished}
            className={cn(
              isFinished
                ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
                : '',
            )}
          >
            <CheckCircle2 className="size-3.5" />
            <span className="hidden xl:inline">
              {isFinished ? 'Terminado' : 'Marcar terminado'}
            </span>
          </Button>

          <PomodoroWidget variant="reader" />

          <ThemeMenu variant="ghost" size="icon-xs" />

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={externalActionLabel}
            title={externalActionLabel}
            onClick={onOpenExternal}
          >
            <ExternalLink className="size-3.5" />
          </Button>

          <Button
            type="button"
            variant={sidePanelTab === 'notes' ? 'secondary' : 'outline'}
            size="xs"
            aria-pressed={sidePanelTab === 'notes'}
            title="Notas del libro (N)"
            onClick={() =>
              onSidePanelTabChange(sidePanelTab === 'notes' ? null : 'notes')
            }
            className="gap-1.5"
          >
            <NotebookPen className="size-3.5 text-accent-brand" />
            <span className="hidden sm:inline">Notas</span>
            <Badge
              variant="secondary"
              className="h-4 rounded px-1 font-mono text-[10px] tabular-nums"
            >
              {notesCount}
            </Badge>
          </Button>

          <Button
            type="button"
            variant={sidePanelTab === 'highlights' ? 'secondary' : 'outline'}
            size="xs"
            aria-pressed={sidePanelTab === 'highlights'}
            title="Subrayados (H)"
            onClick={() =>
              onSidePanelTabChange(
                sidePanelTab === 'highlights' ? null : 'highlights',
              )
            }
            className="gap-1.5"
          >
            <Highlighter className="size-3.5 text-accent-brand" />
            <span className="hidden sm:inline">Subrayados</span>
            <Badge
              variant="secondary"
              className="h-4 rounded px-1 font-mono text-[10px] tabular-nums"
            >
              {highlights.length}
            </Badge>
          </Button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {leftDrawer}

        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {children}

          {selectionPrompt ? (
            <div
              role="toolbar"
              aria-label="Guardar selección en Highlights"
              className="absolute bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-popover/95 px-3 py-1.5 shadow-2xl backdrop-blur-md"
            >
              <span className="max-w-[160px] truncate pr-1 font-serif text-[11.5px] italic text-muted-foreground">
                &ldquo;{selectionPrompt.quote}&rdquo;
              </span>

              <span className="hidden text-[11px] font-medium text-foreground sm:inline">
                Guardar:
              </span>

              {HIGHLIGHT_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  title={`Subrayar en ${HIGHLIGHT_COLOR_LABELS[color]}`}
                  aria-label={`Guardar subrayado en ${HIGHLIGHT_COLOR_LABELS[color]}`}
                  onClick={() => void onQuickHighlight(selectionPrompt, color)}
                  className="flex size-5 items-center justify-center rounded-full border border-transparent outline-none transition-transform hover:scale-110 hover:border-foreground/50 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-3 rounded-full',
                      HIGHLIGHT_DOT_CLASS[color],
                    )}
                  />
                </button>
              ))}

              <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />

              <button
                type="button"
                title="Guardar subrayado con comentario"
                onClick={() => onHighlightWithNote(selectionPrompt, 'amber')}
                className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent-brand hover:text-primary-foreground"
              >
                <MessageSquarePlus className="size-3" />
                <span>+ Nota</span>
              </button>

              <button
                type="button"
                title="Enviar cita a una nota Markdown del libro"
                onClick={() => onSendSelectionToNote(selectionPrompt)}
                className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent-brand hover:text-primary-foreground"
              >
                <NotebookPen className="size-3" />
                <span>Enviar a nota</span>
              </button>

              <button
                type="button"
                aria-label="Descartar selección"
                onClick={onDismissSelection}
                className="ml-0.5 rounded-full p-0.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </div>
          ) : null}

          {quickToast ? (
            <div
              role="status"
              aria-live="polite"
              className="absolute bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-border bg-popover/95 px-4 py-1.5 text-xs text-foreground shadow-xl backdrop-blur-md"
            >
              <Highlighter className="size-3.5 text-accent-brand" />
              <span>{quickToast}</span>
              {!sidePanelTab ? (
                <button
                  type="button"
                  onClick={onDismissQuickToastToPanel}
                  className="font-medium text-accent-brand hover:underline"
                >
                  Ver panel
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {sidePanelTab ? (
          <ReaderSidePanel
            activeTab={sidePanelTab}
            onTabChange={onSidePanelTabChange}
            itemId={item.id}
            itemTitle={item.title}
            itemAuthor={item.author}
            currentPage={currentPage}
            numPages={totalPages}
            unitLabel={unitLabel}
            highlights={highlights}
            notesCount={notesCount}
            draft={draft}
            onDraftChange={onDraftChange}
            onHighlightCreated={onHighlightCreated}
            onJumpToPage={onJumpToPage}
            onJumpToHighlight={onJumpToHighlight}
            pendingQuoteInsert={pendingNoteQuote}
            onConsumeQuoteInsert={onConsumeQuoteInsert}
            onClose={() => onSidePanelTabChange(null)}
          />
        ) : null}
      </div>
    </div>
  );
}
