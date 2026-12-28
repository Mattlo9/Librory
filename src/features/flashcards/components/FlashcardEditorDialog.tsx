import { Check, Eye, EyeOff, Scissors, Sparkles } from 'lucide-react';
import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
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
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ClozeText } from '@/features/flashcards/components/ClozeText';
import { useCreateFlashcard, useUpdateFlashcard } from '@/features/flashcards/hooks/useFlashcards';
import { hasClozeTokens, wrapSelectionInCloze } from '@/features/flashcards/lib/cloze';
import { buildHighlightCardDraft } from '@/features/flashcards/lib/dailyDigest';
import { usePomodoroBookOptions } from '@/features/stats/hooks/useStudyStats';
import { HIGHLIGHT_BORDER_CLASS } from '@/lib/highlights';
import { cn } from '@/lib/utils';
import {
  FLASHCARD_TYPES,
  type FileFormat,
  type FlashcardType,
  type FlashcardWithItem,
  type HighlightColor,
} from '@/types/domain';

export interface FlashcardHighlightSource {
  id: string;
  item_id: string;
  quote_text: string;
  note_markdown: string;
  page_number: number | null;
  color: HighlightColor;
  item_title?: string;
  item_author?: string;
  item_file_format?: FileFormat;
}

interface FlashcardEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingCard?: FlashcardWithItem | null;
  sourceHighlight?: FlashcardHighlightSource | null;
  defaultItemId?: string | null;
  onSaved?: (card: FlashcardWithItem) => void;
}

const CARD_TYPE_LABELS: Record<FlashcardType, string> = {
  qa: 'Pregunta y respuesta',
  cloze: 'Ocultación (Cloze)',
  recall: 'Repaso de cita',
};

const CARD_TYPE_HINTS: Record<FlashcardType, string> = {
  qa: 'Formula una pregunta concreta en el anverso y deja la respuesta o cita en el reverso.',
  cloze:
    'Selecciona una frase en el anverso y pulsa «Ocultar selección» para crear huecos {{...}}.',
  recall:
    'Muestra la cita para recordar su contexto, idea central o aplicación práctica en el reverso.',
};

function getInitialFields(
  editingCard: FlashcardWithItem | null | undefined,
  sourceHighlight: FlashcardHighlightSource | null | undefined,
  defaultItemId: string | null | undefined,
): {
  cardType: FlashcardType;
  front: string;
  back: string;
  itemId: string;
  page: string;
} {
  if (editingCard) {
    return {
      cardType: editingCard.card_type,
      front: editingCard.front_markdown,
      back: editingCard.back_markdown,
      itemId: editingCard.item_id ?? '',
      page:
        editingCard.page_number !== null && editingCard.page_number > 0
          ? String(editingCard.page_number)
          : '',
    };
  }

  if (sourceHighlight) {
    const initialType: FlashcardType = sourceHighlight.note_markdown.trim() ? 'qa' : 'cloze';
    const draft = buildHighlightCardDraft(sourceHighlight, initialType);
    return {
      cardType: initialType,
      front: draft.front,
      back: draft.back,
      itemId: sourceHighlight.item_id,
      page:
        sourceHighlight.page_number !== null && sourceHighlight.page_number > 0
          ? String(sourceHighlight.page_number)
          : '',
    };
  }

  return {
    cardType: 'qa',
    front: '',
    back: '',
    itemId: defaultItemId ?? '',
    page: '',
  };
}

function FlashcardEditorForm({
  editingCard,
  sourceHighlight,
  defaultItemId,
  onClose,
  onSaved,
}: {
  editingCard?: FlashcardWithItem | null;
  sourceHighlight?: FlashcardHighlightSource | null;
  defaultItemId?: string | null;
  onClose: () => void;
  onSaved?: (card: FlashcardWithItem) => void;
}) {
  const initial = getInitialFields(editingCard, sourceHighlight, defaultItemId);
  const frontId = useId();
  const backId = useId();
  const itemSelectId = useId();
  const pageId = useId();

  const [cardType, setCardType] = useState<FlashcardType>(initial.cardType);
  const [frontMarkdown, setFrontMarkdown] = useState(initial.front);
  const [backMarkdown, setBackMarkdown] = useState(initial.back);
  const [selectedItemId, setSelectedItemId] = useState(initial.itemId);
  const [pageInput, setPageInput] = useState(initial.page);
  const [clozePeek, setClozePeek] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [clozeHint, setClozeHint] = useState<string | null>(null);

  const isDirtyRef = useRef(false);
  const frontTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const bookOptionsQuery = usePomodoroBookOptions(!editingCard && !sourceHighlight);
  const createFlashcard = useCreateFlashcard();
  const updateFlashcard = useUpdateFlashcard();
  const isPending = createFlashcard.isPending || updateFlashcard.isPending;

  const isEditing = Boolean(editingCard);
  const bookOptions = bookOptionsQuery.data ?? [];

  const sourceQuote = editingCard?.source_quote ?? sourceHighlight?.quote_text ?? '';
  const sourceTitle = editingCard?.item_title ?? sourceHighlight?.item_title ?? null;
  const sourceAuthor = editingCard?.item_author ?? sourceHighlight?.item_author ?? null;
  const sourceColor: HighlightColor | null =
    editingCard?.highlight_color ?? sourceHighlight?.color ?? null;

  function handleSelectType(nextType: FlashcardType) {
    setCardType(nextType);
    setErrorMessage(null);
    setClozeHint(null);
    if (!isEditing && sourceHighlight && !isDirtyRef.current) {
      const draft = buildHighlightCardDraft(sourceHighlight, nextType);
      setFrontMarkdown(draft.front);
      setBackMarkdown(draft.back);
    }
  }

  function handleWrapCloze() {
    const el = frontTextareaRef.current;
    if (!el) return;
    const result = wrapSelectionInCloze(
      frontMarkdown,
      el.selectionStart ?? 0,
      el.selectionEnd ?? 0,
    );
    if (!result) {
      setClozeHint('Selecciona primero una palabra o frase en el anverso para ocultarla.');
      return;
    }
    isDirtyRef.current = true;
    setClozeHint(null);
    setErrorMessage(null);
    setFrontMarkdown(result.nextText);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(result.cursorStart, result.cursorEnd);
    });
  }

  const submittingRef = useRef(false);

  async function submitForm() {
    if (submittingRef.current) return;
    const trimmedFront = frontMarkdown.trim();
    if (!trimmedFront) {
      setErrorMessage('Escribe el contenido del anverso de la flashcard.');
      return;
    }

    if (cardType === 'cloze' && !hasClozeTokens(trimmedFront)) {
      setErrorMessage('En modo Cloze debes ocultar al menos un fragmento con {{texto}}.');
      return;
    }

    let parsedPage: number | null = null;
    if (pageInput.trim()) {
      const candidate = Number.parseInt(pageInput.trim(), 10);
      if (!Number.isFinite(candidate) || candidate < 1) {
        setErrorMessage('El número de página debe ser mayor o igual a 1.');
        return;
      }
      parsedPage = candidate;
    }

    submittingRef.current = true;
    setErrorMessage(null);
    try {
      let saved: FlashcardWithItem | null = null;
      if (editingCard) {
        saved = await updateFlashcard.mutateAsync({
          id: editingCard.id,
          patch: {
            card_type: cardType,
            front_markdown: trimmedFront,
            back_markdown: backMarkdown.trim(),
            page_number: parsedPage,
          },
        });
      } else {
        saved = await createFlashcard.mutateAsync({
          highlight_id: sourceHighlight?.id ?? null,
          item_id: sourceHighlight?.item_id ?? (selectedItemId || null),
          card_type: cardType,
          front_markdown: trimmedFront,
          back_markdown: backMarkdown.trim(),
          source_quote: sourceHighlight?.quote_text ?? '',
          page_number: parsedPage,
          highlight_color: sourceHighlight?.color ?? null,
        });
      }
      if (saved && onSaved) {
        onSaved(saved);
      }
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      submittingRef.current = false;
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void submitForm();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.repeat) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void submitForm();
      return;
    }
    if (
      cardType === 'cloze' &&
      event.key.toLowerCase() === 'c' &&
      event.shiftKey &&
      (event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      handleWrapCloze();
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle className="tracking-tight">
          {isEditing
            ? 'Editar flashcard'
            : sourceHighlight
              ? 'Crear flashcard desde subrayado'
              : 'Nueva flashcard'}
        </DialogTitle>
        <DialogDescription>{CARD_TYPE_HINTS[cardType]}</DialogDescription>
      </DialogHeader>

      {sourceQuote ? (
        <div
          className={cn(
            'rounded-lg border border-border border-l-2 bg-secondary/40 px-3.5 py-2.5',
            sourceColor ? HIGHLIGHT_BORDER_CLASS[sourceColor] : 'border-l-accent-brand',
          )}
        >
          <p className="line-clamp-3 font-serif text-[13.5px] leading-relaxed text-foreground/90">
            &ldquo;{sourceQuote}&rdquo;
          </p>
          {sourceTitle ? (
            <p className="mt-1 truncate text-[11px] text-muted-foreground">
              {sourceTitle}
              {sourceAuthor ? ` — ${sourceAuthor}` : ''}
              {pageInput ? ` · pág. ${pageInput}` : ''}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="radiogroup"
          aria-label="Tipo de flashcard"
          className="inline-flex flex-wrap gap-1 rounded-lg border border-border bg-secondary/45 p-1"
        >
          {FLASHCARD_TYPES.map((typeOption, index) => {
            const active = cardType === typeOption;
            return (
              <button
                key={typeOption}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active ? 0 : -1}
                onClick={() => handleSelectType(typeOption)}
                onKeyDown={(event) => {
                  let nextIndex: number | null = null;
                  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                    nextIndex = (index + 1) % FLASHCARD_TYPES.length;
                  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                    nextIndex = (index - 1 + FLASHCARD_TYPES.length) % FLASHCARD_TYPES.length;
                  }
                  if (nextIndex !== null) {
                    event.preventDefault();
                    const nextType = FLASHCARD_TYPES[nextIndex]!;
                    handleSelectType(nextType);
                    const nextBtn =
                      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                        '[role="radio"]',
                      )[nextIndex];
                    nextBtn?.focus();
                  }
                }}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  active
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {CARD_TYPE_LABELS[typeOption]}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <label htmlFor={pageId} className="font-mono text-[11px] text-muted-foreground">
            pág./cap.
          </label>
          <Input
            id={pageId}
            type="number"
            min={1}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            placeholder="—"
            className="h-7 w-16 px-2 text-center font-mono text-xs tabular-nums"
          />
        </div>
      </div>

      {!isEditing && !sourceHighlight ? (
        <div className="space-y-1">
          <label
            htmlFor={itemSelectId}
            className="block text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
          >
            Recurso vinculado (opcional)
          </label>
          <select
            id={itemSelectId}
            value={selectedItemId}
            onChange={(e) => setSelectedItemId(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <option value="">Sin recurso específico</option>
            {bookOptions.map((book) => (
              <option key={book.id} value={book.id}>
                {book.title}
                {book.author ? ` — ${book.author}` : ''}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={frontId}
            className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
          >
            {cardType === 'cloze'
              ? 'Texto con huecos {{...}}'
              : cardType === 'recall'
                ? 'Cita o pasaje (Anverso)'
                : 'Pregunta / Estímulo (Anverso)'}
          </label>

          {cardType === 'cloze' ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={handleWrapCloze}
              title="Envuelve la selección en {{...}} (Ctrl+Shift+C)"
            >
              <Scissors className="size-3" />
              Ocultar selección
            </Button>
          ) : null}
        </div>

        <Textarea
          ref={frontTextareaRef}
          id={frontId}
          rows={cardType === 'qa' ? 3 : 4}
          value={frontMarkdown}
          onChange={(e) => {
            isDirtyRef.current = true;
            setFrontMarkdown(e.target.value);
            if (errorMessage) setErrorMessage(null);
            if (clozeHint) setClozeHint(null);
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            cardType === 'cloze'
              ? 'Ej.: En software local-first, la {{disponibilidad de los datos}} no depende de un servidor.'
              : cardType === 'recall'
                ? 'Pasaje o cita clave a recordar...'
                : '¿Qué pregunta concreta quieres recordar?'
          }
          className={cn(
            'resize-y leading-relaxed',
            cardType === 'qa' ? 'text-sm' : 'font-serif text-[15px]',
          )}
        />

        {clozeHint ? (
          <p className="text-[11px] text-amber-600 dark:text-amber-400">{clozeHint}</p>
        ) : null}

        {cardType === 'cloze' && frontMarkdown.trim() ? (
          <div className="space-y-1.5 rounded-lg border border-border bg-secondary/35 p-3">
            <div className="flex items-center justify-between">
              <Badge
                variant="secondary"
                className="h-5 gap-1 rounded px-1.5 text-[10px] font-normal"
              >
                <Sparkles className="size-2.5 text-accent-brand" />
                Vista previa Cloze
              </Badge>
              <button
                type="button"
                onClick={() => setClozePeek((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              >
                {clozePeek ? (
                  <>
                    <EyeOff className="size-3" />
                    Ocultar
                  </>
                ) : (
                  <>
                    <Eye className="size-3" />
                    Ver respuesta
                  </>
                )}
              </button>
            </div>
            <ClozeText
              text={frontMarkdown}
              revealed={clozePeek}
              className="font-serif text-[14.5px] leading-relaxed text-foreground"
            />
          </div>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={backId}
          className="block text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
        >
          {cardType === 'qa'
            ? 'Respuesta (Reverso)'
            : 'Nota / Contexto adicional (Reverso, opcional)'}
        </label>
        <Textarea
          id={backId}
          rows={3}
          value={backMarkdown}
          onChange={(e) => {
            isDirtyRef.current = true;
            setBackMarkdown(e.target.value);
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            cardType === 'qa'
              ? 'Respuesta breve o cita de respaldo...'
              : 'Contexto, ejemplo o reflexión personal...'
          }
          className="resize-y font-sans text-xs leading-relaxed"
        />
      </div>

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <DialogFooter className="items-center justify-between gap-2 sm:justify-between">
        <span className="font-mono text-[10.5px] text-muted-foreground">
          Ctrl+Enter para guardar
        </span>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" disabled={isPending} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" size="sm" disabled={isPending}>
            <Check className="size-3.5" />
            {isPending ? 'Guardando...' : isEditing ? 'Guardar cambios' : 'Crear flashcard'}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

export function FlashcardEditorDialog({
  open,
  onOpenChange,
  editingCard,
  sourceHighlight,
  defaultItemId,
  onSaved,
}: FlashcardEditorDialogProps) {
  const formKey = `${editingCard?.id ?? 'new'}:${sourceHighlight?.id ?? 'none'}:${defaultItemId ?? 'none'}:${open ? '1' : '0'}`;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[580px]">
        {open ? (
          <FlashcardEditorForm
            key={formKey}
            editingCard={editingCard}
            sourceHighlight={sourceHighlight}
            defaultItemId={defaultItemId}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
