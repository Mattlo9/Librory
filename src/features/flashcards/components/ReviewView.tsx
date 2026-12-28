import { Brain, Check, Download, Flame, Layers, Plus, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { BulkImportHighlightsDialog } from '@/features/flashcards/components/BulkImportHighlightsDialog';
import { DailyDigestStage } from '@/features/flashcards/components/DailyDigestStage';
import {
  FlashcardEditorDialog,
  type FlashcardHighlightSource,
} from '@/features/flashcards/components/FlashcardEditorDialog';
import { FlashcardsDeckTable } from '@/features/flashcards/components/FlashcardsDeckTable';
import { ReviewSessionStage } from '@/features/flashcards/components/ReviewSessionStage';
import {
  useDueFlashcards,
  useFlashcardsList,
  useFlashcardStats,
} from '@/features/flashcards/hooks/useFlashcards';
import { exportFlashcardsToAnkiTsv } from '@/features/flashcards/lib/ankiExport';
import { usePomodoroBookOptions } from '@/features/stats/hooks/useStudyStats';
import { useLocalDateKey } from '@/hooks/useLocalDateKey';
import { cn } from '@/lib/utils';
import type { FlashcardWithItem } from '@/types/domain';

interface ReviewViewProps {
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number) => void;
}

type ReviewTab = 'session' | 'digest' | 'deck';

const TITLE_COLLATOR = new Intl.Collator('es', { sensitivity: 'base' });
const EMPTY_FLASHCARDS: FlashcardWithItem[] = [];

export function ReviewView({ onOpenItem, onOpenInReader }: ReviewViewProps) {
  const localDate = useLocalDateKey();
  const [activeTab, setActiveTab] = useState<ReviewTab>('session');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<FlashcardWithItem | null>(null);
  const [sourceHighlight, setSourceHighlight] = useState<FlashcardHighlightSource | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [notice, setNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const showNotice = useCallback((kind: 'success' | 'error', text: string) => {
    setNotice({ kind, text });
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 4500);
  }, []);

  const statsQuery = useFlashcardStats(localDate, true);
  const allCardsQuery = useFlashcardsList(activeTab === 'deck');
  const dueCardsQuery = useDueFlashcards(localDate, selectedItemId, true);
  const allBooksQuery = usePomodoroBookOptions(true);

  const stats = statsQuery.data;
  const allCards = allCardsQuery.data ?? EMPTY_FLASHCARDS;
  const dueCards = dueCardsQuery.data ?? EMPTY_FLASHCARDS;
  const hasLoadedAllCards = allCardsQuery.data !== undefined;

  const bookOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const book of allBooksQuery.data ?? []) {
      if (book.id && book.title && !byId.has(book.id)) {
        byId.set(book.id, book.title);
      }
    }
    const cardSource = hasLoadedAllCards ? allCards : dueCards;
    for (const c of cardSource) {
      if (c.item_id && c.item_title && !byId.has(c.item_id)) {
        byId.set(c.item_id, c.item_title);
      }
    }
    return Array.from(byId.entries())
      .map(([id, title]) => ({ id, title }))
      .toSorted((a, b) => TITLE_COLLATOR.compare(a.title, b.title));
  }, [allBooksQuery.data, hasLoadedAllCards, allCards, dueCards]);

  const activeCardCountForAnki = useMemo(() => {
    if (!hasLoadedAllCards) {
      if (selectedItemId) return dueCards.filter((c) => c.is_suspended === 0).length || -1;
      return Math.max(0, (stats?.totalCards ?? 0) - (stats?.suspendedCards ?? 0));
    }
    const active = allCards.filter((c) => c.is_suspended === 0);
    if (!selectedItemId) return active.length;
    return active.filter((c) => c.item_id === selectedItemId).length;
  }, [
    hasLoadedAllCards,
    allCards,
    dueCards,
    selectedItemId,
    stats?.totalCards,
    stats?.suspendedCards,
  ]);

  const handleOpenCreateNew = useCallback(() => {
    setEditingCard(null);
    setSourceHighlight(null);
    setEditorOpen(true);
  }, []);

  const handleEditCard = useCallback((card: FlashcardWithItem) => {
    setEditingCard(card);
    setSourceHighlight(null);
    setEditorOpen(true);
  }, []);

  const handleCreateFromHighlight = useCallback((source: FlashcardHighlightSource) => {
    setEditingCard(null);
    setSourceHighlight(source);
    setEditorOpen(true);
  }, []);

  const handleExportAnki = useCallback(async () => {
    if (activeCardCountForAnki === 0 || isExporting) return;
    setIsExporting(true);
    try {
      const report = await exportFlashcardsToAnkiTsv({
        itemId: selectedItemId ?? null,
        suggestedFilename: 'librory-flashcards.tsv',
      });
      if (report) {
        showNotice(
          'success',
          `Exportadas ${report.exportedCount} flashcards a formato Anki (${report.path}).`,
        );
      }
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : String(err));
    } finally {
      setIsExporting(false);
    }
  }, [activeCardCountForAnki, isExporting, selectedItemId, showNotice]);

  const dueCountForTab = selectedItemId ? dueCards.length : (stats?.dueToday ?? dueCards.length);

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-7">
      <section
        aria-label="Resumen de repetición espaciada"
        className="grid grid-cols-2 gap-3 sm:grid-cols-4"
      >
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-[11px] font-medium text-muted-foreground">Pendientes hoy</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {stats?.dueToday ?? 0}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-[11px] font-medium text-muted-foreground">Repasadas hoy</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {stats?.reviewedToday ?? 0}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-[11px] font-medium text-muted-foreground">Racha actual</p>
          <p className="mt-1 inline-flex items-center gap-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            <Flame className="size-4 text-amber-500" />
            <span>{stats?.reviewStreakDays ?? 0} d</span>
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-[11px] font-medium text-muted-foreground">Retención (30 d)</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {stats ? `${stats.retentionRate30d}%` : '0%'}
          </p>
        </div>
      </section>

      <section
        aria-label="Controles del modo de repaso"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/80 p-3"
      >
        <div
          role="tablist"
          aria-label="Secciones de repaso"
          className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-secondary/45 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'session'}
            onClick={() => setActiveTab('session')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'session'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Brain className="size-3.5 text-accent-brand" />
            <span>Repasar</span>
            {dueCountForTab > 0 ? (
              <Badge
                variant="secondary"
                className="h-4 rounded px-1.5 font-mono text-[10px] tabular-nums"
              >
                {dueCountForTab}
              </Badge>
            ) : null}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'digest'}
            onClick={() => setActiveTab('digest')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'digest'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Sparkles className="size-3.5" />
            <span>Subrayados del día</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'deck'}
            onClick={() => setActiveTab('deck')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'deck'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Layers className="size-3.5" />
            <span>Mazo</span>
            <Badge
              variant="secondary"
              className="h-4 rounded px-1.5 font-mono text-[10px] tabular-nums"
            >
              {hasLoadedAllCards ? allCards.length : (stats?.totalCards ?? 0)}
            </Badge>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {bookOptions.length > 0 || selectedItemId !== null ? (
            <select
              aria-label="Filtrar repaso por libro"
              value={selectedItemId ?? 'all'}
              onChange={(e) => setSelectedItemId(e.target.value === 'all' ? null : e.target.value)}
              className="h-8 max-w-[200px] rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
            >
              <option value="all">Todos los libros</option>
              {selectedItemId && !bookOptions.some((b) => b.id === selectedItemId) ? (
                <option value={selectedItemId}>Libro seleccionado</option>
              ) : null}
              {bookOptions.map((book) => (
                <option key={book.id} value={book.id}>
                  {book.title}
                </option>
              ))}
            </select>
          ) : null}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setBulkOpen(true)}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            <Layers className="size-3.5" />
            <span className="hidden sm:inline">Desde subrayados</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={activeCardCountForAnki === 0 || isExporting}
            onClick={() => void handleExportAnki()}
            title="Exportar tarjetas activas en formato TSV compatible con Anki"
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            <Download className="size-3.5" />
            <span className="hidden md:inline">
              {isExporting ? 'Exportando...' : 'Anki (.tsv)'}
            </span>
          </Button>

          <Button
            type="button"
            size="sm"
            onClick={handleOpenCreateNew}
            className="h-8 gap-1.5 px-3 text-xs"
          >
            <Plus className="size-3.5" />
            <span>Nueva</span>
          </Button>
        </div>
      </section>

      {notice ? (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={cn(
            'flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs',
            notice.kind === 'error'
              ? 'border-destructive/40 bg-destructive/10 text-destructive'
              : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
          )}
        >
          {notice.kind === 'success' ? <Check className="size-3.5 shrink-0" /> : null}
          <span>{notice.text}</span>
        </div>
      ) : null}

      {activeTab === 'session' ? (
        <ReviewSessionStage
          localDate={localDate}
          dueCards={dueCards}
          isLoading={dueCardsQuery.isLoading}
          stats={stats}
          selectedItemIdFilter={selectedItemId}
          onEditCard={handleEditCard}
          onOpenItem={onOpenItem}
          onOpenInReader={onOpenInReader}
          onSwitchToDigest={() => setActiveTab('digest')}
          onOpenBulkImport={() => setBulkOpen(true)}
          onCreateNew={handleOpenCreateNew}
        />
      ) : activeTab === 'digest' ? (
        <DailyDigestStage
          localDate={localDate}
          selectedItemIdFilter={selectedItemId}
          onCreateCardFromHighlight={handleCreateFromHighlight}
          onOpenItem={onOpenItem}
          onOpenInReader={onOpenInReader}
        />
      ) : (
        <FlashcardsDeckTable
          localDate={localDate}
          cards={allCards}
          isLoading={allCardsQuery.isLoading}
          selectedItemIdFilter={selectedItemId}
          onEditCard={handleEditCard}
          onOpenItem={onOpenItem}
          onOpenInReader={onOpenInReader}
          onOpenBulkImport={() => setBulkOpen(true)}
          onCreateNew={handleOpenCreateNew}
        />
      )}

      <FlashcardEditorDialog
        open={editorOpen}
        onOpenChange={(nextOpen) => {
          setEditorOpen(nextOpen);
          if (!nextOpen) {
            setEditingCard(null);
            setSourceHighlight(null);
          }
        }}
        editingCard={editingCard}
        sourceHighlight={sourceHighlight}
        defaultItemId={selectedItemId}
        onSaved={() => {
          if (sourceHighlight) {
            showNotice('success', 'Flashcard creada y programada para repaso.');
          }
        }}
      />

      <BulkImportHighlightsDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        defaultItemId={selectedItemId}
        onImported={(count) => {
          if (count > 0) {
            showNotice(
              'success',
              `Se ${count === 1 ? 'añadió 1 flashcard' : `añadieron ${count} flashcards`} desde tus subrayados.`,
            );
          }
        }}
      />
    </div>
  );
}
