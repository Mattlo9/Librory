import { useVirtualizer } from '@tanstack/react-virtual';
import { Check, Layers } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  useBulkCreateFlashcardsFromHighlights,
  useFlashcardHighlightIds,
} from '@/features/flashcards/hooks/useFlashcards';
import { useHighlightsList } from '@/features/highlights/hooks/useHighlights';
import { HIGHLIGHT_BORDER_CLASS } from '@/lib/highlights';
import { cn } from '@/lib/utils';
import type { FlashcardType, HighlightWithItem } from '@/types/domain';

interface BulkImportHighlightsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultItemId?: string | null;
  onImported?: (count: number) => void;
}

const TITLE_COLLATOR = new Intl.Collator('es', { sensitivity: 'base' });
const EMPTY_HIGHLIGHTS: HighlightWithItem[] = [];

export function BulkImportHighlightsDialog({
  open,
  onOpenChange,
  defaultItemId,
  onImported,
}: BulkImportHighlightsDialogProps) {
  const formKey = `${open ? 'open' : 'closed'}:${defaultItemId ?? 'all'}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[640px]">
        {open ? (
          <BulkImportBody
            key={formKey}
            defaultItemId={defaultItemId}
            onClose={() => onOpenChange(false)}
            onImported={onImported}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function BulkImportBody({
  defaultItemId,
  onClose,
  onImported,
}: {
  defaultItemId?: string | null;
  onClose: () => void;
  onImported?: (count: number) => void;
}) {
  const highlightsQuery = useHighlightsList(true);
  const { idSet: convertedIds } = useFlashcardHighlightIds(true);
  const bulkCreate = useBulkCreateFlashcardsFromHighlights();

  const [itemFilter, setItemFilter] = useState<string>(defaultItemId ?? 'all');
  const [onlyUnconverted, setOnlyUnconverted] = useState(true);
  const [cardType, setCardType] = useState<Extract<FlashcardType, 'recall' | 'qa'>>(
    'recall',
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const allHighlights = highlightsQuery.data ?? EMPTY_HIGHLIGHTS;

  const itemOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const h of allHighlights) {
      if (!byId.has(h.item_id)) {
        byId.set(h.item_id, h.item_title);
      }
    }
    return Array.from(byId.entries())
      .map(([id, title]) => ({ id, title }))
      .sort((a, b) => TITLE_COLLATOR.compare(a.title, b.title));
  }, [allHighlights]);

  const visibleHighlights = useMemo(() => {
    return allHighlights.filter((h) => {
      if (itemFilter !== 'all' && h.item_id !== itemFilter) return false;
      if (onlyUnconverted && convertedIds.has(h.id)) return false;
      return true;
    });
  }, [allHighlights, itemFilter, onlyUnconverted, convertedIds]);

  const visibleIdSet = useMemo(
    () => new Set(visibleHighlights.map((h) => h.id)),
    [visibleHighlights],
  );

  const virtualizer = useVirtualizer({
    count: visibleHighlights.length,
    getScrollElement: () => scrollContainerRef.current,
    getItemKey: (index) => visibleHighlights[index]!.id,
    estimateSize: () => 82,
    overscan: 6,
  });

  const effectiveSelectedIds = useMemo(() => {
    const next: string[] = [];
    for (const id of selectedIds) {
      if (visibleIdSet.has(id)) {
        next.push(id);
      }
    }
    return next;
  }, [selectedIds, visibleIdSet]);

  function toggleId(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function selectAllVisible() {
    setSelectedIds(new Set(visibleHighlights.map((h) => h.id)));
  }

  function clearAll() {
    setSelectedIds(new Set());
  }

  async function handleConfirm() {
    if (effectiveSelectedIds.length === 0) return;
    setErrorMessage(null);
    try {
      const created = await bulkCreate.mutateAsync({
        highlight_ids: effectiveSelectedIds,
        card_type: cardType,
        skip_existing: onlyUnconverted,
      });
      onImported?.(created.length);
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 tracking-tight">
          <Layers className="size-4 text-accent-brand" />
          <span>Importar subrayados al mazo SRS</span>
        </DialogTitle>
        <DialogDescription>
          Convierte tus citas y notas guardadas en tarjetas de repaso espaciado.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Filtrar por libro"
          value={itemFilter}
          onChange={(e) => setItemFilter(e.target.value)}
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
        >
          <option value="all">
            Todos los libros ({itemOptions.length})
          </option>
          {itemOptions.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.title}
            </option>
          ))}
        </select>

        <select
          aria-label="Tipo de tarjeta generada"
          value={cardType}
          onChange={(e) => setCardType(e.target.value as 'recall' | 'qa')}
          className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
        >
          <option value="recall">Tipo: Repaso de cita</option>
          <option value="qa">Tipo: Pregunta y respuesta</option>
        </select>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <label className="inline-flex cursor-pointer items-center gap-2 text-muted-foreground select-none">
          <input
            type="checkbox"
            checked={onlyUnconverted}
            onChange={(e) => setOnlyUnconverted(e.target.checked)}
            className="size-3.5 accent-accent-brand"
          />
          <span>Ocultar subrayados que ya tienen flashcard</span>
        </label>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={selectAllVisible}
            disabled={visibleHighlights.length === 0}
            className="font-medium text-accent-brand hover:underline disabled:opacity-40"
          >
            Seleccionar visibles ({visibleHighlights.length})
          </button>
          {effectiveSelectedIds.length > 0 ? (
            <button
              type="button"
              onClick={clearAll}
              className="text-muted-foreground hover:text-foreground"
            >
              Limpiar
            </button>
          ) : null}
        </div>
      </div>

      <div
        ref={scrollContainerRef}
        className="scrollbar-subtle h-[300px] overflow-y-auto rounded-lg border border-border bg-background/50"
      >
        {highlightsQuery.isLoading ? (
          <div className="p-6 text-center text-xs text-muted-foreground">
            Cargando subrayados...
          </div>
        ) : visibleHighlights.length === 0 ? (
          <div className="p-8 text-center text-xs text-muted-foreground">
            {allHighlights.length === 0
              ? 'Todavía no tienes subrayados guardados.'
              : 'Todos los subrayados visibles ya forman parte de tu mazo.'}
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const hl = visibleHighlights[virtualRow.index];
              if (!hl) return null;
              const checked = selectedIds.has(hl.id);
              const alreadyInDeck = convertedIds.has(hl.id);
              const checkboxId = `bulk-hl-${hl.id}`;
              return (
                <div
                  key={hl.id}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <div
                    className={cn(
                      'flex items-start gap-3 border-b border-l-2 border-b-border/60 px-3.5 py-2.5 transition-colors hover:bg-secondary/45',
                      HIGHLIGHT_BORDER_CLASS[hl.color],
                      checked && 'bg-accent-brand/8',
                    )}
                  >
                    <input
                      id={checkboxId}
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleId(hl.id)}
                      className="mt-1 size-3.5 shrink-0 cursor-pointer accent-accent-brand"
                    />
                    <label
                      htmlFor={checkboxId}
                      className="min-w-0 flex-1 cursor-pointer space-y-1"
                    >
                      <p className="line-clamp-2 font-serif text-[13.5px] leading-snug text-foreground">
                        &ldquo;{hl.quote_text}&rdquo;
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                        <span className="truncate">{hl.item_title}</span>
                        {hl.page_number ? (
                          <span className="font-mono text-[10.5px]">
                            {hl.item_file_format === 'epub' ? 'cap.' : 'pág.'}{' '}
                            {hl.page_number}
                          </span>
                        ) : null}
                        {alreadyInDeck ? (
                          <Badge
                            variant="secondary"
                            className="h-4 px-1.5 text-[10px]"
                          >
                            En mazo
                          </Badge>
                        ) : null}
                      </div>
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={bulkCreate.isPending}
          onClick={onClose}
        >
          Cancelar
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={effectiveSelectedIds.length === 0 || bulkCreate.isPending}
          onClick={() => void handleConfirm()}
        >
          <Check className="size-3.5" />
          {bulkCreate.isPending
            ? 'Creando...'
            : `Crear ${effectiveSelectedIds.length} ${
                effectiveSelectedIds.length === 1 ? 'flashcard' : 'flashcards'
              }`}
        </Button>
      </DialogFooter>
    </div>
  );
}
